import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {planningDOM} from './fixture-planning-dom.mjs';
import {createMcpAppsSettings,renderMcpApps} from '../public/next/workspaces/settings-mcp-apps.mjs';
const settle=()=>new Promise(resolve=>setImmediate(resolve));
const state=()=>({endpoint:'https://fixture.example/mcp/chatgpt',oauth:{requests:[{id:'r1',clientLabel:'Unlisted app',clientOrigin:'https://fixture.example',displayCode:'CODE',scopes:['read']}],grants:[{id:'g1',label:'Unlisted app',kind:'mcp'},{id:'g2',label:'ChatGPT',kind:'chatgpt'}]}});
async function fixture(t,initial=state()){const d=planningDOM(t),calls=[];let current=initial,wait=null;const api=async(route,method='GET',body)=>{calls.push({route,method,body});if(wait){const w=wait;wait=null;await w;}return current;};const panel=createMcpAppsSettings({mount:d.mount,api});t.after(()=>panel.destroy());panel.enter();await settle();return {...d,panel,calls,set:v=>{current=v;},wait:v=>{wait=v;}};}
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
