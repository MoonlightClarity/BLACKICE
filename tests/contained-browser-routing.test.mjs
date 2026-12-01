import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {HarnessEngine} from '../lib/engine.mjs';
import {BROWSER_TOOL} from '../lib/browser.mjs';
import {validDirectArguments} from '../lib/direct-execution-api.mjs';
import {BLACKICE_HARNESS_INSTRUCTIONS} from '../lib/harness-identity.mjs';
import {createMissionWorkflow} from '../public/mission-model.mjs';

test('contained browser exposes screenshot-relative visual control input with its document guard', () => {
 const fields=BROWSER_TOOL.inputSchema.properties;
 assert.match(fields.x.description,/CSS pixels.*current page viewport/);
 assert.match(fields.x.description,/image X.*imageScale\.x/);
 assert.match(fields.y.description,/CSS pixels.*current page viewport/);
 assert.match(fields.y.description,/image Y.*imageScale\.y/);
 assert.match(fields.y.description,/never use physical desktop coordinates/);
 assert.ok(BROWSER_TOOL.description.includes('x=imageX/imageScale.x'));
 assert.ok(BROWSER_TOOL.description.includes('y=imageY/imageScale.y'));
 assert.match(BROWSER_TOOL.description,/expectedUrl, expectedDocumentId and x\/y in CSS pixels \(viewport\)/);
 assert.match(BROWSER_TOOL.description,/fresh screenshot after scrolling, zooming or resizing/);
 assert.match(fields.expectedDocumentId.description,/coordinate input.*current screenshot's documentId and matching URL/);
 for(const action of ['click','hover']){
  const request={action,browser:'relay',tabId:'observed-tab',x:12.5,y:24.5,
   expectedUrl:'https://example.test/visual',expectedDocumentId:'observed-document',observationMode:'initial'};
  assert.equal(validDirectArguments(request,BROWSER_TOOL.inputSchema),true);
  for(const key of ['expectedUrl','expectedDocumentId']){
   const incomplete={...request};delete incomplete[key];
   assert.equal(validDirectArguments(incomplete,BROWSER_TOOL.inputSchema),false,action+' requires '+key);
  }
 }
});

test('contained ownership and sign-in pause retain BLACKICE-only task browser routing',async t=>{
 const root=await mkdtemp(path.join(tmpdir(),'blackice-contained-routing-')),cwd=path.join(root,'workspace');await mkdir(cwd);
 let native=0,pages=0,refreshes=0,snapshots=0;
 const catalog=[{name:'tabs',inputSchema:{type:'object'}},{name:'run',description:'BrowserOS neo SDK: browser.pages.list() and browser.cdp().',inputSchema:{type:'object'}}];
 const config={id:'browseros-neo',name:'BrowserOS Neo',enabled:true,connected:true,toolCount:catalog.length},client={tools:catalog,connected:true};
 const connections={redact:String,signedBrowser:{available:true,connectionId:config.id},configs:new Map([[config.id,config]]),clients:new Map([[config.id,client]]),refreshSignedBrowser:async()=>{refreshes++;return{available:true};},list:()=>[config],status:()=>({}),connect:async()=>client,tools:async()=>({tools:catalog}),call:async(_id,name,args,options)=>{options.onDispatch?.();native++;return{content:[{type:'text',text:JSON.stringify({name,args})}]};},close:async()=>{}};
 let tabs=[{tabId:'personal-tab',url:'https://personal.example/'}];
 const browser={status:()=>({available:true,contained:true,tabs,activeTab:'personal-tab'}),perform:async(args,options)=>{assert.equal(args.browser,'relay');assert.ok(options.owner?.taskId);assert.ok(options.owner?.runId);assert.ok(options.owner?.nodeId);if(args.action==='snapshot'){snapshots++;assert.equal(args.tabId,'contained-tab');return{tabId:'contained-tab',url:'https://example.com/',text:'Password sign-in form'};}assert.equal(args.action,'open');pages++;tabs.push({tabId:'contained-tab',url:args.url,owner:{...options.owner}});return{tabId:'contained-tab',url:args.url};},close:async()=>{}};
 class Runtime extends EventEmitter{
  status(){return{connected:true,authenticated:true,defaultModel:'demo',models:[{id:'demo',model:'demo',available:true}]};}
  async runAgent(options){
   assert.match(options.prompt,/BACKGROUND WORKSPACE/);assert.match(options.developerInstructions,/contained (?:relay_browser|browser)/);
   assert.ok(options.developerInstructions.includes(BLACKICE_HARNESS_INSTRUCTIONS));
   const browserTool=options.dynamicTools.find(tool=>tool.name==='relay_browser');
   assert.equal(browserTool.description,BROWSER_TOOL.description);
   assert.match(browserTool.description,/foreign ownershipCandidates are not readable through this tool/);
   assert.match(browserTool.description,/take_ownership: pass its tabId/);
   assert.match(browserTool.description,/ownerKey to expectedOwnerKey, url to expectedUrl and documentId to expectedDocumentId from one eligible stopped-task ownershipCandidates row/);
   assert.match(browserTool.description,/tabs lists this task's pages; empty does not mean signed out/);
   assert.doesNotMatch(browserTool.description,/First decompose|critical-path|relevant job boards|known webmail service/);
   assert.doesNotMatch(options.prompt,/Do not call (?:host )?Chrome|Preserve an in-progress form/);
   assert.equal(options.dynamicTools.some(tool=>tool.name==='relay_connections'),false);
   const foreign=await options.onToolCall({name:'relay_browser',arguments:{action:'read',tabId:'personal-tab'}});assert.equal(foreign.success,false);assert.equal(foreign.code,'BROWSER_TAB_OWNERSHIP');assert.equal(pages,0);
   assert.equal((await options.onToolCall({name:'relay_browser',arguments:{action:'open',browser:'relay',url:'https://example.com/'}})).success,true);
   const report=await options.onToolCall({name:'relay_browser_signin',arguments:{site:'https://example.com/',reason:'sign-in',evidence:'login-form'}});assert.equal(report.success,true);assert.match(report.contentItems[0].text,/Observe/);
   const repeat=await options.onToolCall({name:'relay_browser',arguments:{action:'click',tabId:'contained-tab',ref:'submit'}});assert.equal(repeat.success,false);assert.match(repeat.contentItems[0].text,/actions are paused/);
   assert.equal(options.dynamicTools.some(tool=>tool.name==='relay_connections'),false);
   return{output:'Contained sign-in is paused; independent preparation can continue without a native browser.'};
  }
 }
 const engine=new HarnessEngine({runtime:new Runtime(),dataDir:path.join(root,'data'),defaultCwd:cwd,connections,browser});await engine.init();
 t.after(async()=>{await engine.close();await rm(root,{recursive:true,force:true});});
 const task='Inspect https://example.com/ using only the BLACKICE browser.';const started=engine.startRun({workflow:createMissionWorkflow({task,model:'demo',cwd,id:'contained-routing',planningMode:'off'}),input:task});
 await engine.executions.get(started.id);const result=engine.getRun(started.id);assert.equal(result.status,'completed',result.error);assert.equal(result.browserSignIn.browser,'relay');assert.equal(native,0);assert.equal(refreshes,0,'native work is dispatched only through explicit gateway calls');assert.equal(pages,1);assert.equal(snapshots,1);
});
