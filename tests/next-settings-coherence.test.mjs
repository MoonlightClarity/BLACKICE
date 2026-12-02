import test from 'node:test';
import {renderMcpApps} from '../public/next/workspaces/settings-mcp-apps.mjs';
test('incoming app guidance does not point to removed Tools settings',()=>{assert.doesNotMatch(renderMcpApps(),/Settings → Tools/);});
import assert from 'node:assert/strict';
import {planningDOM} from './fixture-planning-dom.mjs';
import {createSettingsWorkspace} from '../public/next/workspaces/settings.mjs';
import {createSubscriptionModelSettings} from '../public/next/workspaces/settings-subscriptions.mjs';
const settle=()=>new Promise(resolve=>setImmediate(resolve));
async function fixture(t,requests=[],modelStatus={},checkFolder){
 const d=planningDOM(t),calls=[],status={connected:true,authenticated:true,models:[],execution:{activeCount:0},...modelStatus};
 const api=async(route,method='GET',body)=>{calls.push({route,method,body});if(route==='/api/runtime/working-folder'&&checkFolder)return checkFolder(body.cwd);if(route==='/api/status')return status;if(route==='/api/runtime/settings')return {providerIdleTimeoutMs:300000,...body};if(route==='/api/owner-recovery')return {localManagement:true,requests};if(route==='/api/codex/native-write-recovery')return {status:{},uncertain:[]};throw Error('Fixture does not expose '+route);};
 const workspace=createSettingsWorkspace({mount:d.mount,api,getStatus:()=>status,events:{subscribe:()=>()=>{}}});t.after(()=>workspace.destroy());workspace.enter();await settle();await settle();return {...d,workspace,calls,requests};
}
test('everyday settings separate app connections and hide empty action review without changing saved controls',async t=>{
 const f=await fixture(t);assert.equal(f.$('#next-settings-section-recovery'),null);assert.equal(f.$('#next-review-notice').hidden,true);
 assert.equal(f.$('#next-settings-section-apps').textContent,'App connections');assert.match(f.$('#next-settings-general').textContent,/Runtime/);assert.match(f.$('#next-settings-general').textContent,/Task limits and access/);
 assert.equal(f.$('#next-runtime-guardrails'),null);
 for(const id of ['next-runtime-effort','next-runtime-tier','next-runtime-verbosity'])assert.equal(f.$('#'+id),null);
 assert.equal(f.$('#next-runtime-idle').closest('details').open,false);
 for(const id of ['next-runtime-timeout','next-runtime-context'])assert.ok(f.$('#'+id),id+' remains available');
 assert.equal(f.$('#next-execution-limit'),null);assert.equal(f.$('#next-execution-legacy'),null);
 assert.equal(f.calls.some(x=>x.route==='/api/execution/settings'),false);
 assert.equal(f.calls.some(x=>x.method!=='GET'),false);
 assert.equal(f.$('#next-settings-connector').parentElement.id,'next-settings-apps');
 await f.click('#next-settings-section-apps');await settle();assert.equal(f.$('#next-settings-apps').hidden,false);assert.equal(f.$('#next-settings-general').hidden,true);assert.equal(f.$('#next-settings-section-apps').getAttribute('aria-selected'),'true');
 await f.click('#next-settings-section-general');assert.equal(f.$('#next-settings-apps').hidden,true);assert.equal(f.$('#next-settings-general').hidden,false);
});
test('action review appears only with pending reviews and never authorizes during navigation',async t=>{
 const f=await fixture(t,[{state:'pending',requestId:'fixture'}]);assert.equal(f.$('#next-review-notice').hidden,false);assert.match(f.$('#next-review-count').textContent,/1 paused/);await f.click('#next-review-open');await settle();await settle();assert.equal(f.$('#next-settings-recovery').hidden,false);assert.equal(f.$('#next-settings-section-general').tabIndex,0);assert.equal(f.$('#next-settings-general').hidden,true);
 await f.click('#next-settings-section-general');assert.equal(f.$('#next-settings-recovery').hidden,true);assert.equal(f.calls.some(x=>x.method!=='GET'),false);
});
test('interrupted result inspection is explicit and read-only',async t=>{
 const f=await fixture(t);assert.equal(f.calls.some(x=>x.route.includes('native-write-recovery')),false);const button=f.$('#next-native-recovery').querySelector('button');await button.dispatch('click');await settle();assert.equal(f.calls.filter(x=>x.route.includes('native-write-recovery')).length,1);assert.equal(f.calls.some(x=>x.method!=='GET'),false);
});

test('keyboard navigation stays within the appropriate app or primary tab row',async t=>{const f=await fixture(t);await f.$('#next-settings-section-general').dispatch('keydown',{key:'End'});await settle();assert.equal(f.document.activeElement.id,'next-settings-section-apps');await f.$('#next-settings-section-connector').dispatch('keydown',{key:'ArrowRight'});await settle();assert.equal(f.document.activeElement.id,'next-settings-section-gemini');assert.equal(f.$('#next-settings-apps').hidden,false);});

test('app setup explains shared endpoint and independent app connections',async t=>{
 const f=await fixture(t);

 assert.match(f.$('#next-settings-apps').textContent,/Each app has a separate grant/);
 assert.equal(f.$('#next-settings-section-connections'),null);assert.equal(f.$('#next-settings-connections'),null);
 assert.equal(f.calls.some(x=>x.method!=='GET'),false);
});

test('Config keeps troubleshooting out of General and opens it read-only',async t=>{const f=await fixture(t);assert.equal(f.mount.querySelector('h1').textContent,'Config');assert.equal(f.$('#next-native-recovery').closest('#next-settings-general'),null);await f.click('#next-settings-section-troubleshooting');await settle();assert.equal(f.$('#next-settings-troubleshooting').hidden,false);assert.equal(f.$('#next-settings-general').hidden,true);await f.click('#next-settings-section-general');assert.equal(f.$('#next-settings-troubleshooting').hidden,true);assert.ok(f.calls.every(x=>x.method==='GET'));});

test('runtime save cannot silently rewrite Chat response choices',async t=>{const f=await fixture(t);await f.$('#next-runtime-settings-form').dispatch('submit');await settle();const write=f.calls.find(x=>x.route==='/api/runtime/settings'&&x.method==='POST');assert.ok(write);for(const field of ['defaultEffort','defaultServiceTier','verbosity'])assert.equal(Object.hasOwn(write.body,field),false);});

test('Config retires controller defaults and saves only explicitly edited Past Chats',async t=>{
 const f=await fixture(t);
 f.workspace.updateStatus({runtimeSettings:{chatDefaults:{directoryActions:'on',chatPlanning:'on',pastChats:'off'}}});
 for(const key of ['directoryDiagnostics','directoryActions','chatPlanning'])assert.equal(f.$('#next-chat-default-'+key),null);
 const control=f.$('#next-chat-default-pastChats');assert.equal(control.value,'off');
 control.value='on';await control.dispatch('change');
 await f.$('#next-chat-defaults-form').dispatch('submit');await settle();
 const write=f.calls.find(x=>x.route==='/api/runtime/settings'&&x.method==='POST');
 assert.deepEqual(write.body,{chatDefaults:{pastChats:'on'}});
 assert.equal(f.$('#next-chat-defaults-feedback').textContent,'Saved.');assert.equal(control.value,'on');
 f.workspace.updateStatus({runtimeSettings:{chatDefaults:{directoryActions:'on',chatPlanning:'on',pastChats:'off'}}});
 assert.equal(control.value,'off');
 for(const key of ['directoryActions','chatPlanning'])assert.equal(f.$('#next-chat-default-'+key),null);
});

test('Enter retains native summary and select behavior and suppresses implicit numeric form submission',async t=>{
 const f=await fixture(t);
 for(const target of [f.$('#next-runtime-idle').closest('details').querySelector('summary'),f.$('#next-runtime-context-advanced').querySelector('summary'),f.$('#next-runtime-context-preset')]){
   assert.equal((await f.key(target,'Enter')).defaultPrevented,false,target.tagName);
 }
 for(const id of ['next-runtime-idle','next-runtime-context-trigger']){
   assert.equal((await f.key(f.$('#'+id),'Enter')).defaultPrevented,true,id);
 }
 assert.equal(f.calls.some(call=>call.method!=='GET'),false);
});

test('working folder saves only the currently edited and validated directory',async t=>{
 const saved=new Map([['blackice.next.cwd','old']]);
 const previous=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
 Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:key=>saved.get(key),setItem:(key,value)=>saved.set(key,value)}});
 t.after(()=>{if(previous)Object.defineProperty(globalThis,'localStorage',previous);else delete globalThis.localStorage;});
 let resume;
 const f=await fixture(t,[],{},async dir=>{
   if(dir==='missing')throw Error('Choose an existing working folder.');
   if(dir==='pending')await new Promise(resolve=>{resume=resolve;});
   return {cwd:dir};
 });
 await f.input('#next-settings-cwd','missing');await f.click('#next-settings-save-cwd');
 assert.equal(saved.get('blackice.next.cwd'),'old');assert.match(f.$('#next-settings-cwd-feedback').textContent,/existing/);
 await f.input('#next-settings-cwd','pending');const waiting=f.click('#next-settings-save-cwd');await settle();
 await f.input('#next-settings-cwd','valid');resume();await waiting;
 assert.equal(saved.get('blackice.next.cwd'),'old');assert.equal(f.$('#next-settings-cwd').value,'valid');
 await f.click('#next-settings-save-cwd');assert.equal(saved.get('blackice.next.cwd'),'valid');
 assert.match(f.$('#next-settings-cwd-feedback').textContent,/saved/i);
});

test('explicit Config section changes reveal the start while refresh and reentry preserve scroll',async t=>{
 const f=await fixture(t),panel=f.mount.querySelector('.next-panel');
 panel.scrollTop=640;f.workspace.updateStatus({connected:true,authenticated:true,models:[]});assert.equal(panel.scrollTop,640);
 await f.click('#next-settings-section-general');assert.equal(panel.scrollTop,640);
 await f.click('#next-settings-section-troubleshooting');assert.equal(panel.scrollTop,0);
 panel.scrollTop=420;f.workspace.leave();f.workspace.enter();assert.equal(panel.scrollTop,420);
 await f.click('#next-settings-section-general');assert.equal(panel.scrollTop,0);
 panel.scrollTop=300;await f.click('#next-settings-section-apps');assert.equal(panel.scrollTop,0);
 assert.ok(f.calls.every(call=>call.method==='GET'));
});

test('explicit model subsection navigation resets the containing Config panel only when changing sections',async t=>{
 const f=planningDOM(t);f.mount.innerHTML='<div class="next-panel"><div id="models-fixture"></div></div>';
 const panel=f.mount.querySelector('.next-panel');
 const ui=createSubscriptionModelSettings({mount:f.$('#models-fixture'),api:async()=>({connected:true,authenticated:true,models:[]})},()=>({enter(){},leave(){},destroy(){}}));
 t.after(()=>ui.destroy());ui.enter();await settle();
 panel.scrollTop=510;await f.click('#next-models-tab-api');assert.equal(panel.scrollTop,0);
 panel.scrollTop=270;await f.click('#next-models-tab-api');assert.equal(panel.scrollTop,270);
 ui.updateStatus({connected:true,authenticated:true});assert.equal(panel.scrollTop,270);
 ui.leave();ui.enter();assert.equal(panel.scrollTop,270);
 await f.click('#next-models-tab-accounts');assert.equal(panel.scrollTop,0);
 assert.equal(f.$('#next-models-tab-accounts').getAttribute('aria-selected'),'true');
});
