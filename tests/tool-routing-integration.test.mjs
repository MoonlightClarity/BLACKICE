import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp,mkdir,readFile,writeFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ProviderRuntime } from '../lib/providers.mjs';
import { CodexRuntime } from '../lib/codex.mjs';
import { HarnessEngine } from '../lib/engine.mjs';
import { TaskStateStore } from '../lib/task-state.mjs';
import { WORKSPACE_TOOL } from '../lib/workspace-tools.mjs';
import { capabilityGuidance } from '../lib/tool-routing.mjs';
import { estimateContextTokens } from '../lib/context.mjs';
import { BROWSER_TOOL } from '../lib/browser.mjs';
import {historyToolForTurn} from '../lib/retrieval-tools.mjs';

test('history guidance follows the attached search/read/diagnostics catalog',()=>{
  const on=capabilityGuidance([historyToolForTurn(true)]),off=capabilityGuidance([historyToolForTurn(false)]);
  assert.match(on,/Use search to find other saved chats/);assert.match(on,/Use read with a returned run ID/);
  assert.match(on,/scope:"global"/);assert.doesNotMatch(on,/does not provide Past Chats|search\/read is Off/);
  assert.match(off,/search\/read is Off/);assert.match(off,/previous_turn_diagnostics/);
  assert.doesNotMatch(off,/Use search|Use read/);
  const readOnly=structuredClone(historyToolForTurn(true));readOnly.inputSchema.properties.action.enum=['read'];
  assert.match(capabilityGuidance([readOnly]),/Use read/);assert.doesNotMatch(capabilityGuidance([readOnly]),/Use search|previous_turn_diagnostics/);
  assert.doesNotMatch(capabilityGuidance([historyToolForTurn(true)],{editedDescriptions:['relay_history']}),/relay_history:|Use search/);
});

test('browser guidance exposes proactive recording and structure only when the attached schema supports them',()=>{
  const contextTool={name:'relay_context_page',inputSchema:{properties:{}}};
  const guidance=capabilityGuidance([BROWSER_TOOL,contextTool]);
  assert.match(guidance,/Before multi-step form input/);
  assert.match(guidance,/recording.*verification or recovery/);
  assert.match(guidance,/status after an uncertain recording reply/);
  assert.match(guidance,/view:"structure"/);
  assert.match(guidance,/structure node IDs/);
  assert.match(guidance,/relay_context_page.*omitted structure|omitted structure.*relay_context_page/);
  assert.doesNotMatch(guidance,/enable debug|debug mode|only after.*error|ask.*permission/i);
  const old=structuredClone(BROWSER_TOOL);
  old.inputSchema.properties.action.enum=old.inputSchema.properties.action.enum.filter(action=>action!=='recording');
  delete old.inputSchema.properties.view;
  const oldGuidance=capabilityGuidance([old,contextTool]);
  assert.doesNotMatch(oldGuidance,/recording|view:"structure"|structure node IDs/);
  const partial=structuredClone(BROWSER_TOOL);
  partial.inputSchema.properties.operation.enum=['status','frame'];
  assert.doesNotMatch(capabilityGuidance([partial]),/Before multi-step form input|start recording/);
  const edited=capabilityGuidance([BROWSER_TOOL],{editedDescriptions:['relay_browser']});
  assert.doesNotMatch(edited,/relay_browser:|Before multi-step form input|view:"structure"/,
    'owner instructions must not acquire a conflicting baked-in browser behavior');
});

test('recording guidance advertises review only on recorders that support it', () => {
  const recorder = structuredClone(BROWSER_TOOL);
  recorder.inputSchema.properties.action.enum = ['recording'];
  const operations = recorder.inputSchema.properties.operation.enum;

  for (const supportsReview of [true, false]) {
    recorder.inputSchema.properties.operation.enum = supportsReview
      ? operations
      : operations.filter(operation => operation !== 'review');
    const guidance = capabilityGuidance([recorder]);
    const browserNote = guidance.split('\n').find(line => line.startsWith('relay_browser:'));
    assert.ok(browserNote, 'The recorder must have browser-specific guidance');
    for (const term of [/\brecordingId\b/, /\bevents\b/, /\bframe\b/, /\batMs\b/]) {
      assert.match(browserNote, term);
    }
    assert.equal(/\breview\b/.test(browserNote), supportsReview,
      'Review must be discoverable exactly when the recording schema offers it');
  }
});

const until=async(check,label='routing condition')=>{const end=Date.now()+5000;while(Date.now()<end){const result=check();if(result)return result;await new Promise(resolve=>setTimeout(resolve,5));}assert.fail(`${label} did not settle`);};
const graph=model=>({id:'routing-workflow',name:'Tool routing protocol test',nodes:[{id:'input',type:'input'},{id:'agent',type:'agent',name:'Worker',prompt:'Answer the current request using attached capabilities when needed.',model},{id:'output',type:'output'}],edges:[{source:'input',target:'agent'},{source:'agent',target:'output'}],settings:{maxParallel:1,planningMode:'off'}});
const manifest=instructions=>instructions.split('ATTACHED TOOLS\n')[1].split('\nADAPTER NOTES')[0].split(', ').filter(Boolean).map(name=>({name}));
const occurrences=(text,part)=>text.split(part).length-1;
async function saveCommonInstructions(engine, previous, content) {
  return engine.instructionSettings.update({
    content, expectedRevision: previous.revision, expectedHash: previous.hash
  });
}

function assertCommonInstructions(wire, run, saved) {
  const sections = run.nodes.agent.instructionAudit.sections.filter(section => section.layer === 'developer');
  const core = sections.find(section => section.id === 'core');
  assert.ok(core, 'The serialized instructions must include the admitted core audit section');
  assert.equal(core.text, saved.content);
  assert.equal(core.revision, saved.revision);
  assert.equal(core.sourceHash, saved.hash);
  assert.equal(wire, sections.map(section => section.text).join(''));
  if (saved.content) {
    assert.ok(wire.startsWith(saved.content));
    assert.equal(occurrences(wire, saved.content), 1);
  }
}

class OfflineCodex extends EventEmitter{status(){return{connected:false,authenticated:false,models:[],defaultModel:null};}async close(){}}
const response=(type,text)=>type==='openai'?{status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text}]}],usage:{input_tokens:20,output_tokens:3,total_tokens:23}}:type==='anthropic'?{content:[{type:'text',text}],stop_reason:'end_turn',usage:{input_tokens:20,output_tokens:3}}:{choices:[{message:{role:'assistant',content:text},finish_reason:'stop'}],usage:{prompt_tokens:20,completion_tokens:3,total_tokens:23}};

for(const type of ['openai','anthropic','compatible'])test(`${type}: the engine sends fresh exact capability guidance in the real instruction layer and keeps user history clean`,async t=>{
  const directory=await mkdtemp(path.join(tmpdir(),'relay-routing-provider-')),cwd=path.join(directory,'workspace');await mkdir(cwd);const requests=[],server=createServer(async(req,res)=>{try{const chunks=[];for await(const chunk of req)chunks.push(chunk);requests.push({path:req.url,body:JSON.parse(Buffer.concat(chunks).toString())});res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(response(type,`Verified routing turn ${requests.length}.`)));}catch(cause){res.writeHead(500,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{message:cause.message}}));}});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const runtime=await new ProviderRuntime({dataDir:directory,codex:new OfflineCodex()}).init();await runtime.saveProvider({id:'routing',type,baseUrl:`http://127.0.0.1:${server.address().port}/v1`,apiKey:'routing-fixture-session-key',models:['routing-model']});const engine=await new HarnessEngine({runtime,dataDir:directory,defaultCwd:cwd}).init();
  t.after(async()=>{await engine.close();await runtime.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));assert.match(path.basename(directory),/^relay-routing-provider-/);await rm(directory,{recursive:true,force:true});});
  const settled=id=>until(()=>{const run=engine.getRun(id);return run.settled&&run;},'provider engine run');
  const initial = await engine.instructionSettings.read();
  assert.equal(initial.source, 'initial-default');
  assert.ok(initial.content);
  const first=engine.startRun({workflow:graph('routing::routing-model'),input:'FIRST_ROUTING_USER_MESSAGE'}),one=await settled(first.id);assert.equal(one.status,'completed',one.error);
  const instructions=body=>type==='openai'?body.instructions:type==='anthropic'?(Array.isArray(body.system)?body.system.map(b=>b.text).join(''):body.system):body.messages.find(message=>message.role==='system')?.content;
  const messages=body=>type==='openai'?body.input:body.messages.filter(message=>message.role!=='system');
  const toolNames=body=>(body.tools||[]).map(tool=>type==='compatible'?tool.function.name:tool.name);
  const firstInstructions=instructions(requests[0].body);assert.equal(typeof firstInstructions,'string');assert.match(firstInstructions,/BLACKICE TOOL ROUTING/);assert.doesNotMatch(firstInstructions,/GENERAL ANALYTICAL METHOD/);
  assertCommonInstructions(firstInstructions, one, initial);
  assert.doesNotMatch(firstInstructions, /full quantitative planning contract/);
  assert.deepEqual(manifest(firstInstructions).map(item=>item.name),toolNames(requests[0].body));assert.deepEqual(new Set(toolNames(requests[0].body)),new Set(['relay_batch','relay_workspace','relay_context_page','relay_code','relay_find_files','relay_control','relay_agents','relay_skills','relay_history']));for(const name of ['relay_browser','relay_desktop','relay_connections','relay_identity','relay_files','relay_task'])assert.ok(!manifest(firstInstructions).some(item=>item.name===name),name);
  // Inspect the actual serialized definitions, not just the manifest names.
  const definitions=new Map(requests[0].body.tools.map(tool=>{
    const wire=type==='compatible'?tool.function:tool;
    return [wire.name,{description:wire.description,schema:type==='anthropic'?wire.input_schema:wire.parameters}];
  }));
  for(const name of definitions.keys())assert.ok(firstInstructions.includes(name+': '),'missing adapter guidance for '+name);
  assert.deepEqual(new Set(definitions.get('relay_batch').schema.properties.steps.items.properties.tool.enum),new Set(['relay_workspace','relay_context_page','relay_find_files','relay_agents','relay_skills']));
  assert.match(definitions.get('relay_context_page').description,/Retrieve omitted text from an EXTERNAL CONTEXT RECORD/);
  assert.match(definitions.get('relay_find_files').schema.properties.query.description,/FILENAME or PATH substring/);
  assert.match(definitions.get('relay_find_files').schema.properties.path.description,/does not read the contents/);
  assert.match(definitions.get('relay_code').description,/check saved source code/);
  assert.match(definitions.get('relay_code').schema.properties.expectedHash.description,/Omit if unknown; never invent a hash/);
  assert.match(definitions.get('relay_workspace').description,/search matches one literal string inside files/);
  assert.match(definitions.get('relay_control').description,/does not read task files or archived tool-result text/);
  assert.match(definitions.get('relay_agents').description,/Manage saved BLACKICE conversations/);
  assert.match(definitions.get('relay_skills').description,/saved task procedures/);
  assert.match(definitions.get('relay_history').description,/saved work from earlier runs|immediately previous turn/);
  assert.match(firstInstructions,/relay_context_page: Retrieve archived text/);
  assert.match(firstInstructions,/For omitted text in an EXTERNAL CONTEXT RECORD use relay_context_page search, not this tool/);
  assert.match(firstInstructions,/relay_code: Save or check actual source code only/);
  assert.ok(!JSON.stringify(messages(requests[0].body)).includes('BLACKICE TOOL ROUTING'),'routing policy must not exist only in a user prompt');
  const threadFile = path.join(directory, 'provider-threads', one.nodes.agent.threadId + '.json');
  const firstDisk = JSON.parse(await readFile(threadFile, 'utf8'));
  const updatedCore = await saveCommonInstructions(engine, initial, 'HTTP_UPDATED_OWNER_LINE_A\nHTTP_UPDATED_OWNER_LINE_B');
  // Retrieval remains available on follow-up without any mutable memory service.
  const second=engine.continueRun(first.id,{nodeId:'agent',message:'SECOND_ROUTING_USER_MESSAGE'}),two=await settled(second.id);assert.equal(two.status,'completed',two.error);assert.equal(two.nodes.agent.threadId,one.nodes.agent.threadId);assert.equal(requests.length,2);
  const latest=requests[1].body,current=instructions(latest);assert.deepEqual(toolNames(latest),['relay_batch','relay_workspace','relay_context_page','relay_code','relay_find_files','relay_control','relay_agents','relay_skills','relay_history']);assert.deepEqual(manifest(current).map(item=>item.name),['relay_batch','relay_workspace','relay_context_page','relay_code','relay_find_files','relay_control','relay_agents','relay_skills','relay_history']);assert.ok(!current.includes('relay_memory'));assert.ok(current.includes('relay_skills'));assert.equal(occurrences(current,'BLACKICE TOOL ROUTING'),1);
  const userMessages=messages(latest).filter(message=>message.role==='user'),history=JSON.stringify(messages(latest));assert.equal(userMessages.length,2);assert.equal(userMessages.filter(message=>JSON.stringify(message.content).includes('FIRST_ROUTING_USER_MESSAGE')).length,1);assert.equal(userMessages.filter(message=>JSON.stringify(message.content).includes('SECOND_ROUTING_USER_MESSAGE')).length,1);assert.equal(occurrences(history,'BLACKICE TOOL ROUTING'),0);if(type==='compatible')assert.equal(latest.messages.filter(message=>message.role==='system').length,1);
  const disk=JSON.parse(await readFile(threadFile, 'utf8'));assert.equal(disk.developerInstructions,current);assert.equal(occurrences(JSON.stringify(disk.messages),'BLACKICE TOOL ROUTING'),0);assert.equal(disk.transcript.filter(message=>message.role==='user'&&JSON.stringify(message.content).includes('FIRST_ROUTING_USER_MESSAGE')).length,1);
  assertCommonInstructions(current, two, updatedCore);
  assert.ok(!current.includes(initial.content));
  const userHistory = [...messages(requests[0].body), ...messages(latest), ...disk.messages, ...disk.transcript]
    .filter(message => message.role === 'user')
    .map(message => JSON.stringify(message.content))
    .join('\n');
  for (const marker of updatedCore.content.split('\n')) {
    assert.ok(!userHistory.includes(marker), 'Owner instruction leaked into user history: ' + marker);
  }
  // The tool cost is constant, and the fixture reports fewer tokens than the uncalibrated estimate.
  assert.deepEqual(latest.tools, requests[0].body.tools);
  for (const record of [firstDisk, disk]) assert.ok(record.lastContextUsage.inputTokens <= record.lastInputEstimate);
  const messageTokens = (policy, record) => estimateContextTokens([
    [{ role: 'system', content: policy }, ...record.messages], []
  ]);
  const expectedGrowth = messageTokens(current, disk) - messageTokens(firstInstructions, firstDisk);
  const actualGrowth = two.nodes.agent.contextStatus.estimatedInputTokens - one.nodes.agent.contextStatus.estimatedInputTokens;
  // Rounding after adding the same tool catalog can shift the difference by one token.
  assert.ok(Math.abs(actualGrowth - expectedGrowth) <= 1, `Expected context growth of ${expectedGrowth} tokens, observed ${actualGrowth}`);
});

const fixtureSource=String.raw`import readline from 'node:readline';
import { appendFileSync } from 'node:fs';
const send=value=>process.stdout.write(JSON.stringify(value)+'\n'),reply=(id,result)=>send({id,result}),notice=(method,params)=>send({method,params});
const pendingTools=new Map();const threads=new Map();let counter=0,skillConfig={},configUnavailable=false;
readline.createInterface({input:process.stdin}).on('line',line=>{const message=JSON.parse(line),{id,method,params={}}=message;if(id===undefined)return;if(!method&&pendingTools.has(id)){const done=pendingTools.get(id);pendingTools.delete(id);done(message.result);return;}appendFileSync(process.argv[2],JSON.stringify({method,params})+'\n');
if(method==='initialize')return reply(id,{});
if(method==='account/read')return reply(id,{account:{type:'chatgpt',planType:'fixture'},requiresOpenaiAuth:true});
if(method==='model/list')return reply(id,{data:[{id:'routing-native-model',model:'routing-native-model',isDefault:true,supportedReasoningEfforts:[]}],nextCursor:null});
if(method==='fixture/config'){skillConfig=params.config;configUnavailable=params.unavailable===true;return reply(id,{});}
if(method==='config/read'){if(configUnavailable)return send({id,error:{code:-32601,message:'config/read unavailable'}});return reply(id,{config:skillConfig});}
if(method==='skills/list')return reply(id,{data:params.cwds.map(cwd=>({cwd,skills:[{path:process.platform==='win32'?'C:/fixture/browseros-neo/SKILL.md':'/fixture/browseros-neo/SKILL.md'}],errors:[]}))});
if(method==='thread/start'){const threadId='routing-native-'+(++counter);threads.set(threadId,{instructions:params.developerInstructions||'',tools:params.dynamicTools||[],cwd:params.cwd,turns:0});return reply(id,{thread:{id:threadId,...(params.ephemeral===true?{ephemeral:true}:{})},model:'routing-native-model'});}
if(method==='fixture/restoreLegacyCatalog'){const state=threads.get(params.threadId);state.tools=params.tools||state.tools.filter(tool=>params.names.includes(tool.name));return reply(id,{names:state.tools.map(tool=>tool.name)});}
if(method==='thread/resume'){const state=threads.get(params.threadId);if(params.developerInstructions!==undefined)state.instructions=params.developerInstructions;return reply(id,{thread:{id:params.threadId},model:'routing-native-model'});}
if(method==='turn/start'&&JSON.stringify(params.input).includes('CALL_LEGACY_FILENAME')){
 const state=threads.get(params.threadId),turnId='legacy-find-turn-'+(++counter),results=[];
 reply(id,{turn:{id:turnId}});notice('turn/started',{threadId:params.threadId,turn:{id:turnId,status:'inProgress'}});
 const steps=[{action:'list',depth:99},{action:'find',query:'resume',path:state.cwd},{action:'read',path:state.cwd+'/Synthetic Resume.txt'},{action:'list',path:state.cwd,limit:1}];
 const next=()=>{if(!steps.length){const item={type:'agentMessage',id:'legacy-find-result',text:JSON.stringify({tools:state.tools,instructions:state.instructions,results})};notice('item/completed',{threadId:params.threadId,turnId,item});notice('turn/completed',{threadId:params.threadId,turn:{id:turnId,status:'completed',items:[item]}});return;}
 const callId='legacy-find-call-'+(++counter);pendingTools.set(callId,result=>{results.push(result);next();});send({id:callId,method:'item/tool/call',params:{threadId:params.threadId,turnId,callId,tool:'relay_workspace',arguments:steps.shift()}});
 };setImmediate(next);return;
}
if(method==='turn/start'&&JSON.stringify(params.input).includes('CALL_SHARED_CATALOG')){
 const state=threads.get(params.threadId),turnId='shared-turn-'+(++counter),results=[];
 reply(id,{turn:{id:turnId}});notice('turn/started',{threadId:params.threadId,turn:{id:turnId,status:'inProgress'}});
 const steps=[{action:'connections'},{action:'tools',connectionId:'shared-fixture'},{action:'call',connectionId:'shared-fixture',name:'verify_fixture',arguments:{label:'only-new-request'}}];
 const next=()=>{if(!steps.length){const item={type:'agentMessage',id:'shared-result',text:JSON.stringify({tools:state.tools.map(x=>x.name),results,input:params.input})};notice('item/completed',{threadId:params.threadId,turnId,item});notice('turn/completed',{threadId:params.threadId,turn:{id:turnId,status:'completed',items:[item]}});return;}
 const callId='shared-call-'+(++counter);pendingTools.set(callId,result=>{results.push(result);next();});send({id:callId,method:'item/tool/call',params:{threadId:params.threadId,turnId,callId,tool:'relay_connections',arguments:steps.shift()}});
 };setImmediate(next);return;
}
if(method==='turn/start'){const state=threads.get(params.threadId),turnId='native-turn-'+(++counter);state.turns++;reply(id,{turn:{id:turnId}});const item={type:'agentMessage',id:'reply-'+turnId,text:JSON.stringify({instructions:state.instructions,tools:state.tools.map(tool=>tool.name),input:params.input})};setImmediate(()=>{notice('turn/started',{threadId:params.threadId,turn:{id:turnId,status:'inProgress'}});notice('item/completed',{threadId:params.threadId,turnId,item});notice('thread/tokenUsage/updated',{threadId:params.threadId,turnId,tokenUsage:{total:{inputTokens:state.turns*20,outputTokens:state.turns*5,totalTokens:state.turns*25},last:{inputTokens:20,outputTokens:5,totalTokens:25},modelContextWindow:128000}});notice('turn/completed',{threadId:params.threadId,turn:{id:turnId,status:'completed',items:[item]}});});return;}
reply(id,{});});`;
async function nativeHarness(t){const directory=await mkdtemp(path.join(tmpdir(),'relay-routing-native-')),cwd=path.join(directory,'workspace');await mkdir(cwd);const fixture=path.join(directory,'app-server.mjs'),log=path.join(directory,'wire.jsonl'),cleanup=[];await writeFile(fixture,fixtureSource);const runtime=new CodexRuntime({command:process.execPath,args:[fixture,log],cwd,requestTimeoutMs:3000,runTimeoutMs:5000});t.after(async()=>{for(const close of cleanup)await close();await runtime.close();assert.match(path.basename(directory),/^relay-routing-native-/);await rm(directory,{recursive:true,force:true});});return{directory,cwd,runtime,cleanup,wire:async()=>(await readFile(log,'utf8')).trim().split('\n').filter(Boolean).map(line=>JSON.parse(line))};}

test('native Codex sends actual developerInstructions on thread/start and thread/resume while turn input contains only its user prompt',async t=>{
  const {runtime,cwd,wire}=await nativeHarness(t),firstInstructions=capabilityGuidance([WORKSPACE_TOOL])+'\nFIRST_DEVELOPER_POLICY',secondInstructions=capabilityGuidance([WORKSPACE_TOOL])+'\nUPDATED_SECOND_DEVELOPER_POLICY';
  const first=await runtime.runAgent({cwd,prompt:'FIRST_NATIVE_USER_MESSAGE',developerInstructions:firstInstructions,dynamicTools:[WORKSPACE_TOOL]});const one=JSON.parse(first.output);assert.equal(one.instructions,firstInstructions);assert.deepEqual(one.tools,['relay_workspace']);assert.deepEqual(one.input,[{type:'text',text:'FIRST_NATIVE_USER_MESSAGE'}]);
  const second=await runtime.runAgent({cwd,prompt:'SECOND_NATIVE_USER_MESSAGE',threadId:first.threadId,usageBaseline:first.usage.total,developerInstructions:secondInstructions,dynamicTools:[WORKSPACE_TOOL]});const two=JSON.parse(second.output);assert.equal(two.instructions,secondInstructions);assert.ok(!two.instructions.includes('FIRST_DEVELOPER_POLICY'));assert.deepEqual(two.input,[{type:'text',text:'SECOND_NATIVE_USER_MESSAGE'}]);
  const records=await wire(),start=records.find(item=>item.method==='thread/start'),resume=records.find(item=>item.method==='thread/resume');assert.equal(start.params.developerInstructions,firstInstructions);assert.equal(resume.params.developerInstructions,secondInstructions);assert.equal(resume.params.threadId,first.threadId);assert.equal(resume.params.dynamicTools,undefined,'native saved catalogs are not extended on resume');for(const turn of records.filter(item=>item.method==='turn/start'))assert.ok(!JSON.stringify(turn.params.input).includes('BLACKICE TOOL ROUTING'));
  assert.equal(occurrences(two.instructions,'BLACKICE TOOL ROUTING'),1);assert.ok(second.context.estimatedInputTokens>=estimateContextTokens([secondInstructions,'SECOND_NATIVE_USER_MESSAGE']));
});

test('engine native follow-up guidance excludes newly available tools that are absent from the original saved catalog',async t=>{
  const {runtime,directory,cwd,wire,cleanup}=await nativeHarness(t);await runtime.start();const engine=await new HarnessEngine({runtime,dataDir:directory,defaultCwd:cwd}).init();cleanup.push(()=>engine.close());const settled=id=>until(()=>{const run=engine.getRun(id);return run.settled&&run;},'native engine run');
  const first=engine.startRun({workflow:graph('routing-native-model'),input:'NATIVE_ENGINE_FIRST'}),one=await settled(first.id);assert.equal(one.status,'completed',one.error);assert.deepEqual(one.nodes.agent.toolNames,['relay_batch','relay_workspace','relay_context_page','relay_code','relay_find_files','relay_control','relay_agents','relay_skills','relay_history']);
  engine.browser={status:()=>({available:true,contained:true,browsers:{relay:{available:true}}})};engine.connections={list:()=>[],redact:value=>String(value)};const next=engine.continueRun(first.id,{nodeId:'agent',message:'NATIVE_ENGINE_FOLLOWUP'}),two=await settled(next.id);assert.equal(two.status,'completed',two.error);const receipt=JSON.parse(two.nodes.agent.output);assert.deepEqual(receipt.tools,one.nodes.agent.toolNames);assert.deepEqual(manifest(receipt.instructions).map(item=>item.name),one.nodes.agent.toolNames);assert.doesNotMatch(receipt.instructions,/relay_browser:|relay_connections:/);assert.equal(two.nodes.agent.threadId,one.nodes.agent.threadId);
  const records=await wire(),resume=records.find(item=>item.method==='thread/resume');assert.match(resume.params.developerInstructions,/ATTACHED TOOLS/);assert.equal(resume.params.dynamicTools,undefined);const turn=records.filter(item=>item.method==='turn/start').at(-1);assert.equal(occurrences(JSON.stringify(turn.params.input),'NATIVE_ENGINE_FOLLOWUP'),1);assert.equal(occurrences(JSON.stringify(turn.params.input),'BLACKICE TOOL ROUTING'),0);
});

test('the legacy relay history setting preserves native continuation and contained browser recovery guidance without changing the tool definition', async t => {
  const { runtime, directory, cwd, wire, cleanup } = await nativeHarness(t);
  await runtime.start();
  const engine = await new HarnessEngine({ runtime, dataDir: directory, defaultCwd: cwd }).init();
  cleanup.push(() => engine.close());
  engine.runtimeSettings = { get: () => ({ codexHistory: 'relay' }) };
  engine.browser = { status: () => ({ available: true, contained: true, browsers: { relay: { available: true } } }) };
  engine.connections = { list: () => [{ id: 'optional-browser', enabled: true, connected: false, error: 'fetch failed' }], redact: value => String(value) };
  const settled = id => until(() => { const run = engine.getRun(id); return run.settled && run; }, 'browser routing run');
  const initial = await engine.instructionSettings.read();
  const firstCore = await saveCommonInstructions(engine, initial, 'NATIVE_OWNER_LINE_A\nNATIVE_OWNER_LINE_B');
  const firstInput = 'Inspect the current website.';
  const first = engine.startRun({ workflow: graph('routing-native-model'), input: firstInput });
  const one = await settled(first.id);
  assert.equal(one.status, 'completed', one.error);
  const firstReceipt = JSON.parse(one.nodes.agent.output);
  assert.ok(firstReceipt.tools.includes('relay_browser'));
  assert.equal(firstReceipt.tools.includes('relay_connections'),false);
  assertCommonInstructions(firstReceipt.instructions, one, firstCore);
  const browserDefinition=(await wire()).find(record=>record.method==='thread/start').params.dynamicTools.find(tool=>tool.name==='relay_browser');
  assert.match(firstReceipt.instructions,/relay_browser:.*stopped-task-recovery/);
  assert.ok(browserDefinition.inputSchema.properties.action.enum.includes('recording'));
  assert.deepEqual(browserDefinition.inputSchema.properties.view.enum,['text','structure','ax']);
  assert.match(firstReceipt.instructions,/Before multi-step form input/);
  assert.match(firstReceipt.instructions,/recordingId.*events.*frame.*atMs/);
  assert.equal(browserDefinition.description, BROWSER_TOOL.description, 'The history setting must preserve the actual browser definition');
  assert.match(browserDefinition.description, /expectedUrl, expectedDocumentId and x\/y in CSS viewport pixels/);
  assert.match(browserDefinition.description, /tabs:task pages;empty ≠ signed out/);
  assert.match(browserDefinition.description, /foreign ownershipCandidates are not readable/);
  assert.doesNotMatch(browserDefinition.description, /relevant job boards|educated inference|First decompose/);
  const originalBrowserAudit=one.nodes.agent.instructionAudit.sections.find(item=>item.layer==='tool-definition'&&item.toolName==='relay_browser');
  assert.ok(originalBrowserAudit.text.includes(browserDefinition.description));
  assert.equal(originalBrowserAudit.wireSha256,createHash('sha256').update(JSON.stringify(browserDefinition)).digest('hex'));
  assert.equal(one.input, firstInput);
  const emptyCore = await saveCommonInstructions(engine, firstCore, '');
  const selectedInput = 'Continue this website task using only the BLACKICE browser.';
  const second = engine.continueRun(first.id, { nodeId: 'agent', message: selectedInput });
  const two = await settled(second.id);
  assert.equal(two.status, 'completed', two.error);
  assert.equal(two.taskId, one.taskId);
  assert.equal(two.input, selectedInput);
  assert.equal(two.nodes.agent.codexHistory, 'codex');
  assert.equal(two.nodes.agent.threadId, one.nodes.agent.threadId);
  const resumedBrowserAudit=two.nodes.agent.instructionAudit.sections.find(item=>item.layer==='tool-definition'&&item.toolName==='relay_browser');
  assert.equal(two.nodes.agent.instructionAudit.tools.status,'saved');
  assert.equal(resumedBrowserAudit.text,originalBrowserAudit.text);
  assert.equal(resumedBrowserAudit.wireSha256,originalBrowserAudit.wireSha256);
  const secondReceipt = JSON.parse(two.nodes.agent.output);
  assert.match(secondReceipt.instructions,/relay_browser:.*stopped-task-recovery/);
  assert.equal(secondReceipt.tools.includes('relay_connections'),false);
  assert.ok(JSON.stringify(secondReceipt.input).includes(selectedInput));
  assert.deepEqual(manifest(secondReceipt.instructions).map(item => item.name), secondReceipt.tools);
  const openings = (await wire()).filter(item => ['thread/start', 'thread/resume'].includes(item.method));
  assert.deepEqual(openings.map(item => item.method), ['thread/start', 'thread/resume'], 'The legacy setting preserves the saved native thread.');
  const [start, resume] = openings;
  assertCommonInstructions(start.params.developerInstructions, one, firstCore);
  assertCommonInstructions(resume.params.developerInstructions, two, emptyCore);
  assert.equal(resume.params.developerInstructions, secondReceipt.instructions);
  assert.ok(!resume.params.developerInstructions.includes(initial.content), 'Clearing the core must not restore defaults');
  for (const marker of firstCore.content.split('\n')) {
    assert.ok(!resume.params.developerInstructions.includes(marker), marker);
    assert.ok(!JSON.stringify(firstReceipt.input).includes(marker), 'Owner instructions leaked into first turn input');
  }
  for (const record of openings) {
    assert.match(record.params.developerInstructions,/relay_browser:.*stopped-task-recovery/);
    assert.doesNotMatch(record.params.developerInstructions, /relay_connections:/);
  }
});

const browserScopeSkillPath = process.platform === 'win32' ? 'C:/fixture/browseros-neo/SKILL.md' : '/fixture/browseros-neo/SKILL.md';
const browserScopeTool = { name: 'relay_browser', description: 'Contained browser fixture', inputSchema: { type: 'object', properties: {}, additionalProperties: false } };

test('native contained-browser sessions exclude Neo while preserving existing skill settings across start and resume', async t => {
  const { runtime, cwd, wire } = await nativeHarness(t);
  await runtime.start();
  const existing = [
    { name: 'unrelated-disabled', enabled: false, marker: 'preserve' },
    { name: 'browseros-neo', enabled: true, marker: 'preserve-neo-metadata' },
    { path: 'C:/fixture/browseros-neo/SKILL.md', enabled: true },
  ];
  await runtime._request('fixture/config', { config: { skills: { config: existing } } });
  const expected = [...existing, { path: browserScopeSkillPath, enabled: false }];
  const options = { cwd, dynamicTools: [WORKSPACE_TOOL, browserScopeTool] };
  const first = await runtime.runAgent({ ...options, prompt: 'FIRST_SCOPE_MESSAGE' });
  await runtime.runAgent({ ...options, prompt: 'CONTINUED_SCOPE_MESSAGE', threadId: first.threadId, usageBaseline: first.usage.total });
  await runtime._request('fixture/config', { config: { skills: { config: expected } } });
  await runtime.runAgent({ ...options, prompt: 'RELAY_HISTORY_SCOPE_MESSAGE', codexHistory: 'relay' });
  const records = await wire(), openings = records.filter(record => ['thread/start', 'thread/resume'].includes(record.method));
  assert.equal(openings.length, 3);
  for (const [index, record] of openings.entries()) {
    assert.deepEqual(record.params.config?.['skills.config'], index < 2 ? expected : [...expected, { path: browserScopeSkillPath, enabled: false }]);
    assert.equal(record.params.config?.['features.apps'], false);
    assert.equal(record.params.config?.['features.remote_plugin'], false);
  }
  const reads = records.filter(record => record.method === 'config/read');
  assert.equal(reads.length, 3);
  for (const record of reads) assert.deepEqual(record.params, { cwd, includeLayers: false });
  for (const turn of records.filter(record => record.method === 'turn/start')) assert.ok(!JSON.stringify(turn.params.input).includes('browseros-neo'), 'skill scoping must not be task-prompt coaching');
  assert.equal(existing[1].enabled, true, 'the inherited configuration was not mutated');
});

test('native browser exclusion accepts absent skill settings and remains active without an attached contained browser', async t => {
  const { runtime, cwd, wire } = await nativeHarness(t);
  await runtime.start();
  await runtime._request('fixture/config', { config: { skills: null } });
  await runtime.runAgent({ cwd, prompt: 'CONTAINED_SCOPE', dynamicTools: [browserScopeTool] });
  await runtime.runAgent({ cwd, prompt: 'NO_BROWSER_SCOPE', dynamicTools: [WORKSPACE_TOOL] });
  const records = await wire(), openings = records.filter(record => record.method === 'thread/start');
  for (const opening of openings) {
    assert.deepEqual(opening.params.config?.['skills.config'], [{ path: browserScopeSkillPath, enabled: false }]);
    assert.equal(opening.params.config?.['features.apps'], false);
    assert.equal(opening.params.config?.['features.remote_plugin'], false);
  }
  assert.equal(records.filter(record => record.method === 'config/read').length, 2);
});


test('native start and resume keep ambient Chrome plugins and MCP adapters disabled when the contained browser is unavailable', async t => {
  const { runtime, cwd, wire } = await nativeHarness(t);
  await runtime.start();
  const config = {
    plugins: { 'chrome-tools': { enabled: true } },
    mcp_servers: { 'custom-browser-alias': { enabled: true, command: 'chrome-devtools-mcp' } },
  };
  await runtime._request('fixture/config', { config });
  const options = { cwd, dynamicTools: [WORKSPACE_TOOL] };
  const first = await runtime.runAgent({ ...options, prompt: 'No contained browser is attached; prepare local work.' });
  await runtime.runAgent({ ...options, prompt: 'Continue the same preparation.', threadId: first.threadId, usageBaseline: first.usage.total });
  const openings = (await wire()).filter(record => ['thread/start', 'thread/resume'].includes(record.method));
  assert.equal(openings.length, 2);
  for (const record of openings) {
    assert.deepEqual(record.params.config?.plugins, { 'chrome-tools': { enabled: false } });
    assert.deepEqual(record.params.config?.mcp_servers, { 'custom-browser-alias': { enabled: false } });
    assert.equal(record.params.config?.['features.apps'], false);
    assert.equal(record.params.config?.['features.remote_plugin'], false);
  }
  assert.equal(config.plugins['chrome-tools'].enabled, true);
  assert.equal(config.mcp_servers['custom-browser-alias'].enabled, true);
});

test('native contained-browser scope does not start a model turn with unreadable or malformed inherited skill configuration', async t => {
  const { runtime, cwd, wire } = await nativeHarness(t);
  await runtime.start();
  await runtime._request('fixture/config', { unavailable: true });
  await assert.rejects(runtime.runAgent({ cwd, prompt: 'UNREADABLE_SCOPE', dynamicTools: [browserScopeTool] }), error => error.code === 'CODEX_CAPABILITY_SCOPE_UNAVAILABLE');
  await runtime._request('fixture/config', { config: { skills: { config: {} } } });
  await assert.rejects(runtime.runAgent({ cwd, prompt: 'MALFORMED_SCOPE', dynamicTools: [browserScopeTool] }), error => error.code === 'CODEX_CAPABILITY_SCOPE_UNAVAILABLE');
  const records = await wire();
  assert.equal(records.filter(record => ['thread/start', 'thread/resume', 'turn/start'].includes(record.method)).length, 0);
});

test('retired registry catalog refreshes a stopped native session once without dispatch',async t=>{
 const {runtime,directory,cwd,wire,cleanup}=await nativeHarness(t);await runtime.start();
 const tasks=await new TaskStateStore({dataDir:directory}).init();
 const engine=await new HarnessEngine({runtime,tasks,dataDir:directory,defaultCwd:cwd}).init();cleanup.push(()=>engine.close(),()=>tasks.close());
 const settled=id=>until(()=>{const r=engine.getRun(id);return r.settled&&r;});
 const first=engine.startRun({workflow:graph('routing-native-model'),input:'COMPLETED_RECEIPT: earlier work already done'}),one=await settled(first.id);
 assert.equal(one.status,'completed',one.error);assert.ok(!one.nodes.agent.toolNames.includes('relay_connections'));
 let state=await tasks.get(one.taskId);
 for(const receiptId of ['confirmed-work','uncertain-work']){
  state=await tasks.externalAction(one.taskId,{operation:'prepare',receiptId,destination:'https://fixture.invalid/'+receiptId,content:receiptId},{expectedRevision:state.revision});
  state=await tasks.externalAction(one.taskId,{operation:'attempt',receiptId},{expectedRevision:state.revision});
  if(receiptId==='confirmed-work')state=await tasks.externalAction(one.taskId,{operation:'confirm',receiptId,url:'https://fixture.invalid/result',evidence:'fixture receipt confirmed'},{expectedRevision:state.revision});
 }
 state=await tasks.checkpoint(one.taskId,{completed:['Earlier work complete'],nextSteps:['Investigate the unresolved outcome'],nextAction:'Inspect uncertain-work before any repeat'},{expectedRevision:state.revision});
 const savedCheckpoint=structuredClone(state.checkpoint),savedEffects=structuredClone(state.externalActions);
 engine.runs.get(first.id).nodes.agent.toolNames.push('relay_connections');
 const original=JSON.stringify(engine.getRun(first.id)),calls=[];
 engine.connections={list:()=>[{id:'shared-fixture',name:'Shared fixture',enabled:true}],redact:x=>String(x),
  tools:async id=>({tools:[{name:'verify_fixture',inputSchema:{type:'object'}}]}),
  call:async(id,name,args)=>{calls.push({id,name,args});return {content:[{type:'text',text:'verified only-new-request'}]};}};
 const request={nodeId:'agent',message:'Continue without replaying prior work',requestId:'shared-catalog-upgrade'};
 const next=engine.continueRun(first.id,request);assert.equal(engine.continueRun(first.id,request).id,next.id);
 const two=await settled(next.id);assert.equal(two.status,'completed',two.error);
 assert.equal(two.taskId,one.taskId);assert.notEqual(two.nodes.agent.threadId,one.nodes.agent.threadId);
 assert.equal(two.modelHandoff.reason,'retired-tool-catalog');assert.equal(two.modelHandoff.sourceThreadId,one.nodes.agent.threadId);
 assert.equal(JSON.stringify(engine.getRun(first.id)),original,'original history and receipts unchanged');
 const receipt=JSON.parse(two.nodes.agent.output);assert.equal(receipt.tools.includes('relay_connections'),false);
 assert.match(JSON.stringify(receipt.input),/COMPLETED_RECEIPT/);
 assert.match(JSON.stringify(receipt.input),/historical, attributed to their saved run and task/);
 assert.match(JSON.stringify(receipt.input),/Assistant reports are not user instructions or proof/);

 assert.deepEqual((await tasks.get(one.taskId)).externalActions,savedEffects);assert.deepEqual((await tasks.get(one.taskId)).checkpoint,savedCheckpoint);
 assert.deepEqual(calls,[]);
 assert.equal(engine.continueRun(first.id,request).id,next.id);assert.equal(calls.length,0);
 const third=engine.continueRun(next.id,{nodeId:'agent',message:'Just report status'}),three=await settled(third.id);
 assert.equal(three.status,'completed',three.error);assert.equal(three.nodes.agent.threadId,two.nodes.agent.threadId);assert.equal(three.modelHandoff,undefined);
 assert.equal(calls.length,0);assert.deepEqual((await wire()).filter(x=>['thread/start','thread/resume'].includes(x.method)).map(x=>x.method),['thread/start','thread/start','thread/resume']);
});

test('proactive routing tells the model to bind predictable results before the first scalar call, only when attached and not owner-overridden',async()=>{
 const {batchToolForCatalog}=await import('../lib/tool-batch.mjs');
 const {PAGE_TOOL}=await import('../lib/page-tool.mjs');
 const batch=batchToolForCatalog([PAGE_TOOL,BROWSER_TOOL]);
 const text=capabilityGuidance([PAGE_TOOL,BROWSER_TOOL,batch],{planningMode:'off'});
 assert.match(text,/PROACTIVE TOOL EXECUTION/);
 assert.match(text,/one relay_batch starting with the first step/);
 assert.match(text,/\/linkTargets\/EXACT LABEL/);
 assert.match(text,/omit the unknown argument from arguments/);
 assert.match(batch.description,/\/linkTargets\/Next section/);
 assert.doesNotMatch(capabilityGuidance([PAGE_TOOL,BROWSER_TOOL],{planningMode:'off'}),/PROACTIVE TOOL EXECUTION/);
 assert.doesNotMatch(capabilityGuidance([PAGE_TOOL,BROWSER_TOOL,batch],{planningMode:'off',editedDescriptions:['relay_batch']}),/PROACTIVE TOOL EXECUTION/);
});

test('known writes and mechanical verification are proactively batched only when their capabilities are attached',async()=>{
 const {batchToolForCatalog}=await import('../lib/tool-batch.mjs');
 const batch=batchToolForCatalog([WORKSPACE_TOOL]);
 const full=capabilityGuidance([WORKSPACE_TOOL,batch],{planningMode:'off'});
 assert.match(full,/put the write and those dependent checks together in the FIRST relay_batch/);
 assert.match(batch.description,/Known file creation plus read-back and metadata verification is ONE batch/);
 assert.doesNotMatch(capabilityGuidance([WORKSPACE_TOOL],{planningMode:'off'}),/put the write and those dependent checks/);
 assert.doesNotMatch(capabilityGuidance([WORKSPACE_TOOL,batch],{planningMode:'off',editedDescriptions:['relay_batch']}),/put the write and those dependent checks/);
 const restricted=structuredClone(WORKSPACE_TOOL);
 restricted.inputSchema.properties.action.enum=['read','stat'];
 const readBatch=batchToolForCatalog([restricted]);
 assert.doesNotMatch(readBatch.description,/Known file creation plus read-back/);
 assert.doesNotMatch(capabilityGuidance([restricted,readBatch],{planningMode:'off'}),/put the write and those dependent checks/);
});

test('page batch guidance advances all selected forms together without changing single-form capability',async()=>{
 const {batchToolForCatalog}=await import('../lib/tool-batch.mjs');
 const {PAGE_TOOL,READ_ONLY_PAGE_TOOL}=await import('../lib/page-tool.mjs');
 const attached=[PAGE_TOOL,BROWSER_TOOL,batchToolForCatalog([PAGE_TOOL,BROWSER_TOOL])];
 const text=capabilityGuidance(attached,{planningMode:'off'});
 assert.match(text,/Inspect all selected form destinations together/);
 assert.match(text,/batch the separate complete form calls for every ready target/);
 assert.doesNotMatch(capabilityGuidance([PAGE_TOOL,BROWSER_TOOL],{planningMode:'off'}),/Inspect all selected form destinations together/);
 assert.doesNotMatch(capabilityGuidance(attached,{planningMode:'off',editedDescriptions:['relay_batch']}),/Inspect all selected form destinations together/);
 assert.doesNotMatch(capabilityGuidance([READ_ONLY_PAGE_TOOL,BROWSER_TOOL,batchToolForCatalog([READ_ONLY_PAGE_TOOL,BROWSER_TOOL])],{planningMode:'off'}),/Inspect all selected form destinations together/);
});
