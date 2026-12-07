import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createSettingsWorkspace} from '../public/next/workspaces/settings.mjs';
import {planningDOM} from './fixture-planning-dom.mjs';
import {createMcpAppsSettings,renderMcpApps} from '../public/next/workspaces/settings-mcp-apps.mjs';
const settle=()=>new Promise(resolve=>setImmediate(resolve));
const state=()=>({endpoint:'https://fixture.example/mcp/chatgpt',oauth:{requests:[{id:'r1',clientLabel:'Unlisted app',clientOrigin:'https://fixture.example',displayCode:'CODE',scopes:['read']}],grants:[{id:'g1',label:'Unlisted app',kind:'mcp'},{id:'g2',label:'ChatGPT',kind:'chatgpt'}]}});
async function fixture(t,initial=state(),guide){const d=planningDOM(t),calls=[];let current=initial,wait=null;const api=async(route,method='GET',body)=>{calls.push({route,method,body});if(wait){const w=wait;wait=null;await w;}return current;};const panel=createMcpAppsSettings({mount:d.mount,api},guide);t.after(()=>panel.destroy());panel.enter();await settle();return {...d,panel,calls,set:v=>{current=v;},wait:v=>{wait=v;}};}
test('generic view exposes all apps without pretending universal compatibility',()=>{const html=renderMcpApps(state());assert.match(html,/Unlisted app/);assert.match(html,/ChatGPT/);assert.match(html,/RFC 7591/);assert.match(html,/CIMD\) recognized by BLACKICE/);assert.match(html,/callbacks currently require HTTPS/);assert.match(html,/arbitrary CIMD/);assert.match(html,/supplied by apps, not verified identities/);assert.doesNotMatch(renderMcpApps({endpoint:'<script>'}),/<script>/);});
test('navigation is read only; unlisted requests use current request and explicit action',async t=>{const f=await fixture(t);assert.equal(f.calls.length,1);await f.click('[data-mcp-action="approve"]');await settle();assert.deepEqual(f.calls.filter(x=>x.method==='POST'),[{route:'/api/chatgpt-connector/approve-access',method:'POST',body:{id:'r1',scopes:['read']}}]);});
test('Antigravity approval directs the owner from the matching request code to the browser code',async t=>{
 const current=state();
 Object.assign(current.oauth.requests[0],{clientLabel:'Google Antigravity',clientOrigin:'https://antigravity.google'});
 const f=await fixture(t,current);
 assert.match(f.mount.textContent,/Matching request code: CODE/);
 assert.match(f.mount.textContent,/After approval, your browser will show the authorization code to paste into Antigravity/);
 await f.click('[data-mcp-action="approve"]');
 await settle();
 assert.match(f.mount.textContent,/Request approved\. Return to your browser, copy the authorization code, and paste it into Antigravity/);
 assert.deepEqual(f.calls.filter(x=>x.method==='POST'),[{route:'/api/chatgpt-connector/approve-access',method:'POST',body:{id:'r1',scopes:['read']}}]);
});
test('Antigravity directions follow the callback origin even when another app uses its name',()=>{
 const current=state();
 current.oauth.requests[0].clientLabel='Google Antigravity';
 assert.doesNotMatch(renderMcpApps(current),/paste into Antigravity/);
});
test('stale request causes no mutation',async t=>{const f=await fixture(t);f.set({oauth:{requests:[],grants:[]}});await f.click('[data-mcp-action="approve"]');await settle();assert.equal(f.calls.filter(x=>x.method==='POST').length,0);assert.match(f.mount.textContent,/changed/);});
test('leaving while reread is pending cancels not-yet-dispatched action',async t=>{const f=await fixture(t);let done;f.wait(new Promise(r=>done=r));await f.click('[data-mcp-action="approve"]');f.panel.leave();done();await settle();assert.equal(f.calls.filter(x=>x.method==='POST').length,0);});
test('disconnect affects only clicked grant and duplicate clicks do not replay',async t=>{const f=await fixture(t);let done;f.wait(new Promise(r=>done=r));await f.click('[data-mcp-action="disconnect"]');await f.click('[data-mcp-action="disconnect"]');done();await settle();assert.deepEqual(f.calls.filter(x=>x.method==='POST'),[{route:'/api/chatgpt-connector/revoke',method:'POST',body:{id:'g1'}}]);});
test('new view is routed and explicitly served',async()=>{const settings=await readFile(new URL('../public/next/workspaces/settings.mjs',import.meta.url),'utf8');const server=await readFile(new URL('../server.mjs',import.meta.url),'utf8');assert.match(settings,/Other MCP apps/);assert.match(settings,/mcpapps:.*settings-mcp-apps/);assert.match(server,/'workspaces\/settings-mcp-apps.mjs'/);});

import {oauthApprovalLocation,CHATGPT_OAUTH_CLIENT_ID,CLAUDE_OAUTH_CLIENT_ID} from '../lib/chatgpt-oauth.mjs';
test('generic OAuth guidance reaches the unfiltered app panel and preserves branded routes',()=>{assert.match(oauthApprovalLocation({clientId:'unlisted'}),/Other MCP apps/);assert.match(oauthApprovalLocation({clientId:CHATGPT_OAUTH_CLIENT_ID}),/ChatGPT/);assert.match(oauthApprovalLocation({clientId:CLAUDE_OAUTH_CLIENT_ID}),/Claude/);assert.match(oauthApprovalLocation({clientId:'google-client',clientLabel:'Google'}),/Gemini/);assert.match(renderMcpApps(state()),/Callback origin:/);});

const agyId='https://antigravity.google/oauth/client-metadata.json';
const miniId='https://agent.minimax.io/minimax-code/oauth/mcp-client.json';
const scopes=['read','files:read','files:write','commands:run','browser:read','browser:write','planning:write'];
function accounts(){
 const c=state();
 c.oauth.requests.push(
  {id:'agy',clientId:agyId,clientLabel:'Google Antigravity',clientOrigin:'https://antigravity.google',displayCode:'A12B34CD',scopes},
  {id:'mini',clientId:miniId,clientLabel:'MiniMax Code',clientOrigin:'http://127.0.0.1:48123',displayCode:'B34C56DE',scopes},
  {id:'lookalike',clientId:'unknown',clientLabel:'MiniMax Code',clientOrigin:'http://127.0.0.1:48123',displayCode:'WRONG'},
 );
 c.oauth.grants.push({id:'g-mini',clientId:miniId,label:'MiniMax Code'},{id:'g-agy',clientId:agyId,label:'Google Antigravity'});
 return c;
}
async function until(read){for(let i=0;i<200;i++){if(read())return;await new Promise(resolve=>setTimeout(resolve,2));}assert.fail('App settings did not load.');}

test('Config App connections provides dedicated guides, live controls and keyboard navigation',async t=>{
 const d=planningDOM(t),current=accounts(),calls=[];
 const api=async(route,method='GET',body)=>{calls.push({route,method,body});return route==='/api/chatgpt-connector'?current:{};};
 const workspace=createSettingsWorkspace({mount:d.mount,api,getStatus:()=>({}),events:{subscribe:()=>()=>{}}});
 t.after(()=>workspace.destroy());workspace.enter();
 await d.click('#next-settings-section-apps');
 assert.deepEqual(d.$('#next-settings-apps').querySelectorAll('button[role="tab"]').map(b=>b.textContent),['ChatGPT','Gemini','Claude','Antigravity','MiniMax Code','Other MCP apps']);
 await d.click('#next-settings-section-antigravity');
 const agy=d.$('#next-settings-antigravity'),mini=d.$('#next-settings-minimax');
 await until(()=>agy.querySelector('[data-mcp-id="agy"]'));
 assert.equal(agy.hidden,false);assert.equal(mini.hidden,true);assert.equal(d.$('#next-settings-section-apps').getAttribute('aria-selected'),'true');
 assert.deepEqual(JSON.parse(agy.querySelector('pre code').textContent),{mcpServers:{BLACKICE:{serverUrl:current.endpoint}}});
 for(const term of ['Authenticate','https://antigravity.google/oauth-callback','Enter authorization code','A12B34CD','blackice_direct_status'])assert.ok(agy.textContent.includes(term),term);
 assert.doesNotMatch(agy.textContent,/Refresh Antigravity models|Use Antigravity models in BLACKICE/);
 assert.equal(agy.querySelector('[data-mcp-id="mini"]'),null);
 await d.$('#next-settings-section-antigravity').dispatch('keydown',{key:'ArrowRight'});
 await until(()=>mini.querySelector('[data-mcp-id="mini"]'));
 assert.equal(d.document.activeElement.id,'next-settings-section-minimax');assert.equal(mini.hidden,false);assert.equal(agy.hidden,true);
 assert.equal(d.$('#next-settings-section-minimax').getAttribute('aria-selected'),'true');
 for(const term of [current.endpoint,'Streamable HTTP','Advanced options','http://127.0.0.1:<port>/oauth/mcp/callback',scopes.join(' '),'B34C56DE','mcode-tools','Config → Models → Accounts','Refresh MiniMax Code models','README.md','blackice_direct_status'])assert.ok(mini.textContent.includes(term),term);
 const nativeDeletion='Settings → General → File deletion → Use native deletion';
 const deletionStep=mini.querySelectorAll('li').find(row=>row.textContent.includes(nativeDeletion));
 assert.ok(deletionStep);
 for(const term of ['skip MiniMax approval prompts','separate MiniMax profile setting that you enable manually','then confirm with','New system commands can permanently delete files','instructions on its next turn'])assert.ok(deletionStep.textContent.includes(term),term);
 assert.ok(deletionStep.querySelectorAll('strong').some(label=>label.textContent==='Enable native deletion'));
 assert.ok(!agy.textContent.includes(nativeDeletion));
 assert.equal(mini.querySelector('[data-mcp-id="lookalike"]'),null);assert.equal(mini.querySelector('[data-mcp-id="g-agy"]'),null);assert.ok(mini.querySelector('[data-mcp-id="g-mini"]'));
 assert.equal(calls.some(call=>call.method!=='GET'),false);
 await d.click(mini.querySelector('[data-mcp-action="approve"]'));await until(()=>calls.some(call=>call.method==='POST'));
 assert.deepEqual(calls.filter(call=>call.method==='POST'),[{route:'/api/chatgpt-connector/approve-access',method:'POST',body:{id:'mini',scopes}}]);
 await d.click('#next-settings-section-mcpapps');const generic=d.$('#next-settings-mcpapps');
 await until(()=>generic.querySelector('[data-mcp-id="lookalike"]'));
 for(const id of ['r1','agy','mini','lookalike','g1','g2','g-mini','g-agy'])assert.ok(generic.querySelector('[data-mcp-id="'+id+'"]'),id);
});

test('branded actions revalidate client identity and use only the supplied endpoint',async t=>{
 const current=accounts();delete current.endpoint;
 const f=await fixture(t,current,'antigravity');
 assert.equal(f.mount.querySelector('pre'),null);assert.match(f.mount.textContent,/prepare the shared endpoint/i);assert.deepEqual(f.calls.map(call=>call.method),['GET']);
 const spoof=structuredClone(current);spoof.oauth.requests.find(req=>req.id==='agy').clientId='unlisted';
 f.set(spoof);await f.click('[data-mcp-action="approve"]');await settle();
 assert.match(f.mount.textContent,/changed/);assert.equal(f.calls.some(call=>call.method==='POST'),false);
 current.setup={serverUrl:'https://fixture.example/mcp/chatgpt?x=<script>'};
 f.set(current);await f.click('[data-mcp-action="refresh"]');await settle();
 assert.equal(f.mount.querySelector('script'),null);assert.equal(JSON.parse(f.mount.querySelector('pre code').textContent).mcpServers.BLACKICE.serverUrl,current.setup.serverUrl);
});
