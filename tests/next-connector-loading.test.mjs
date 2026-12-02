import test from 'node:test';
import assert from 'node:assert/strict';
import {planningDOM} from './fixture-planning-dom.mjs';
import {createGeminiConnectorSettings} from '../public/next/workspaces/settings-gemini-connector.mjs';
import {createClaudeConnectorSettings} from '../public/next/workspaces/settings-claude-connector.mjs';
import {createMcpAppsSettings} from '../public/next/workspaces/settings-mcp-apps.mjs';

const settle=()=>new Promise(resolve=>setImmediate(resolve));
const until=async read=>{for(let i=0;i<100;i++){if(read())return;await settle();}throw Error('Connector UI did not settle.');};
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
const connected=()=>({available:true,endpoint:'https://fixture.example/mcp/chatgpt',oauth:{healthy:true,requests:[],grants:[
 {id:'google-live',kind:'mcp',label:'Google'},{id:'claude-live',kind:'mcp',label:'Claude'},{id:'chatgpt-live',kind:'chatgpt',label:'ChatGPT'}
]}});
const empty=()=>({available:true,oauth:{healthy:true,requests:[],grants:[]}});
const entries=[
 {name:'Gemini',create:createGeminiConnectorSettings,refresh:'[data-gemini-action="refresh"]',grant:'google-live',empty:/No active Google grant/},
 {name:'Claude',create:createClaudeConnectorSettings,refresh:'[data-claude-action="refresh"]',grant:'claude-live',empty:/No active Claude grant/},
 {name:'Other MCP apps',create:createMcpAppsSettings,refresh:'[data-mcp-action="refresh"]',grant:'google-live',empty:/No active connections/}
];
const falseEmpty=/No active (?:Google|Claude) grant|No active connections|No pending requests|currently has no active grant|Not prepared yet/;
function fixture(t,entry,initial){
 const dom=planningDOM(t),calls=[];let reply=initial;
 const api=async(route,method='GET',body)=>{calls.push({route,method,body});return reply();};
 const ui=entry.create({mount:dom.mount,api});t.after(()=>ui.destroy());ui.enter();
 return {...dom,ui,calls,setReply:value=>{reply=value;}};
}
for(const entry of entries){
 test(entry.name+' waits for observed grants and only shows empty state after a successful empty response',async t=>{
  const pending=deferred(),f=fixture(t,entry,()=>pending.promise);
  assert.match(f.mount.textContent,/Checking/);assert.doesNotMatch(f.mount.textContent,falseEmpty);
  assert.equal(f.$(entry.refresh).disabled,true);
  pending.resolve(connected());await until(()=>f.mount.textContent.includes(entry.grant));
  assert.equal(f.$(entry.refresh).disabled,false);
  f.setReply(()=>empty());await f.click(entry.refresh);await until(()=>entry.empty.test(f.mount.textContent));
  assert.match(f.mount.textContent,entry.empty);assert.ok(f.calls.every(call=>call.route==='/api/chatgpt-connector'&&call.method==='GET'));
 });

 test(entry.name+' reports a first read failure without inventing missing grants and supports retry',async t=>{
  const pending=deferred(),f=fixture(t,entry,()=>pending.promise);
  pending.reject(Error('Fixture status offline'));await until(()=>f.mount.textContent.includes('Fixture status offline'));
  assert.match(f.mount.textContent,/unavailable/i);assert.doesNotMatch(f.mount.textContent,falseEmpty);
  assert.doesNotMatch(f.mount.textContent,/Checking connection|Checking authorization/);
  assert.equal(f.$(entry.refresh).disabled,false);
  f.setReply(()=>connected());await f.click(entry.refresh);await until(()=>f.mount.textContent.includes(entry.grant));
  assert.doesNotMatch(f.mount.textContent,/Fixture status offline/);assert.ok(f.calls.every(call=>call.method==='GET'));
 });

 test(entry.name+' retains observed grants with a visible stale warning after refresh failure',async t=>{
  const f=fixture(t,entry,()=>connected());await until(()=>f.mount.textContent.includes(entry.grant));
  f.setReply(()=>{throw Error('Fixture refresh offline');});await f.click(entry.refresh);
  await until(()=>f.mount.textContent.includes('Fixture refresh offline'));
  assert.ok(f.mount.textContent.includes(entry.grant));assert.match(f.mount.textContent,/last checked/);
  assert.doesNotMatch(f.mount.textContent,entry.empty);
  f.setReply(()=>connected());await f.click(entry.refresh);await until(()=>!f.mount.textContent.includes('Fixture refresh offline'));
  assert.ok(f.mount.textContent.includes(entry.grant));assert.ok(f.calls.every(call=>call.method==='GET'));
 });

 test(entry.name+' does not treat unverified authorization data as an empty catalog',async t=>{
  const f=fixture(t,entry,()=>({available:true,oauth:{healthy:false,requests:[],grants:[]}}));
  await until(()=>!f.$(entry.refresh).disabled);
  assert.match(f.mount.textContent,/unavailable/i);assert.doesNotMatch(f.mount.textContent,falseEmpty);
  f.setReply(()=>({available:true}));await f.click(entry.refresh);await until(()=>!f.$(entry.refresh).disabled);
  assert.match(f.mount.textContent,/unavailable/i);assert.doesNotMatch(f.mount.textContent,falseEmpty);
  assert.ok(f.calls.every(call=>call.method==='GET'));
 });
}
