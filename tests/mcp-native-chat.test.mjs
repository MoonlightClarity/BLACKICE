import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createHarnessServer} from '../server.mjs';
import {MCP_TOOL} from '../lib/mcp-tools.mjs';
import {connectionToolResult} from '../lib/mcp.mjs';
import {ATTACHMENT_LIMITS} from '../lib/attachments.mjs';
import {HarnessEngine} from '../lib/engine.mjs';
import {ToolConnectionManager} from '../lib/tool-connections.mjs';

const fixtureServer = String.raw`
const readline = require('node:readline');
let calls = 0;
const reply = (id, result) => process.stdout.write(JSON.stringify({jsonrpc:'2.0', id, result}) + '\n');
readline.createInterface({input:process.stdin}).on('line', line => {
  const request = JSON.parse(line);
  if (request.id === undefined) return;
  if (request.method === 'initialize') return reply(request.id, {protocolVersion:request.params.protocolVersion, capabilities:{tools:{}}, serverInfo:{name:'native-chat-fixture',version:'1'}});
  if (request.method === 'tools/list') return reply(request.id, {tools:[
    {name:'echo',description:'Echo a value.',inputSchema:{type:'object',properties:{value:{type:'string'}},required:['value']}},
    {name:'fail',description:'Return an actual tool error.',inputSchema:{type:'object'}}
  ]});
  if (request.method === 'tools/call') {
    calls++;
    return reply(request.id, {isError:request.params.name==='fail',content:[{type:'text',text:JSON.stringify({value:request.params.arguments.value || '',calls,pid:process.pid,credentialAccepted:process.env.BLACKICE_NATIVE_TEST==='synthetic-native-secret'})}]});
  }
  reply(request.id, {});
});
`;
const jsonItems = result => (result.contentItems || []).flatMap(item => {
  if (item.type !== 'inputText') return [];
  try { return [JSON.parse(item.text)]; } catch { return []; }
});
const payload = (result, predicate = () => true) => jsonItems(result).find(predicate);
const successful = result => { assert.equal(result.success, true, JSON.stringify(result)); return result; };
const graph = sandbox => ({
  id:'native-mcp-chat', name:'Native MCP chat',
  nodes:[{id:'in',type:'input'}, {id:'agent',type:'agent',name:'Agent',model:'native-mcp-fixture',prompt:'Complete the requested task.',...(sandbox?{sandbox}:{})}, {id:'out',type:'output'}],
  edges:[{source:'in',target:'agent'},{source:'agent',target:'out'}],
  settings:{planningMode:'off',maxParallel:1},
});
async function host(t, execute, {injectedEngine = false, toolFetch} = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'blackice-native-mcp-'));
  const trace = [];
  class Runtime extends EventEmitter {
    status() { return {connected:true,authenticated:true,defaultModel:'native-mcp-fixture',isolatedHistory:true,activeTurns:0,models:[{id:'native-mcp-fixture',supportsTools:true}]}; }
    async start() { return this.status(); }
    async close() {}
    async runAgent(options) {
      const attached = options.dynamicTools.find(tool => tool.name === MCP_TOOL.name);
      assert.deepEqual(attached, MCP_TOOL, 'The ordinary runtime must receive the published MCP tool.');
      assert.deepEqual(options.dynamicTools.filter(tool => tool.type !== 'function').map(tool => tool.name), [],
        'Codex rejects a canonical native function catalog containing a legacy tool without type.');
      let sequence = 0;
      const invoke = async arguments_ => {
        const result = await options.onToolCall({name:MCP_TOOL.name,arguments:arguments_,callId:'native-mcp-'+(++sequence)}, {signal:options.signal});
        trace.push({action:arguments_.action,connectionId:arguments_.connectionId || arguments_.connection?.id,success:result.success,receipt:result.receipt});
        return result;
      };
      const invokeTool = (name, arguments_) => options.onToolCall({name,arguments:arguments_,callId:'native-other-'+(++sequence)}, {signal:options.signal});
      await execute({options, invoke, invokeTool, trace});
      return {output:'Native MCP fixture completed.',threadId:options.threadId || 'native-mcp-thread'};
    }
  }
  const runtime = new Runtime();
  const dataDir = path.join(root,'data');
  const engine = injectedEngine ? new HarnessEngine({runtime,dataDir,defaultCwd:root}) : undefined;
  const toolConnections = toolFetch ? new ToolConnectionManager({dataDir,fetchImpl:toolFetch}) : undefined;
  const app = await createHarnessServer({runtime,...(engine?{engine}:{}),...(toolConnections?{toolConnections}:{}),port:0,dataDir,defaultCwd:root,remoteAccess:false});
  t.after(async () => { await app.close(); await rm(root,{recursive:true,force:true}); });
  const url = await app.listen();
  const response = await fetch(url), cookie = response.headers.get('set-cookie').split(';')[0];
  await response.text();
  const request = async (route, value) => {
    const result = await fetch(url+route,{method:value===undefined?'GET':'POST',headers:{Cookie:cookie,...(value===undefined?{}:{'Content-Type':'application/json'})},...(value===undefined?{}:{body:JSON.stringify(value)})});
    const body = await result.json();
    assert.ok(result.ok,JSON.stringify({route,status:result.status,body}));
    return body;
  };
  const settle = async run => {
    await app.engine.executions.get(run.id);
    for(let count=0; count<1200 && !app.engine.getRun(run.id).settled; count++) await delay(10);
    const saved = app.engine.getRun(run.id);
    assert.equal(saved.status,'completed',JSON.stringify({error:saved.error,nodeError:saved.nodes.agent?.error,nodeErrorCode:saved.nodes.agent?.errorCode}));
    return saved;
  };
  return {app,trace,request,
    run:async (message,sandbox) => settle(await request('/api/runs',{workflow:graph(sandbox),input:{task:message,planningMode:'off',directoryMode:'off'}})),
    continue:async (id,message) => settle(await request('/api/runs/'+id+'/continue',{nodeId:'agent',message,requestId:'native_mcp_'+Date.now()})),
  };
}

test('fresh native chat registers stdio, preserves its grant on continuation and rejects another chat', async t => {
  let pid;
  const fixture = await host(t, async ({options,invoke}) => {
    if (options.prompt.includes('MCP_OTHER_CHAT')) {
      assert.deepEqual(payload(successful(await invoke({action:'connections'})), data=>Array.isArray(data.connections)).connections,[]);
      const denied = await invoke({action:'call',connectionId:'native-echo',name:'echo',arguments:{value:'must-not-dispatch'}});
      assert.equal(denied.success,false);
      assert.equal(denied.actionDispatched,false);
      return;
    }
    if (options.prompt.includes('MCP_CONTINUATION')) {
      const echo = payload(successful(await invoke({action:'call',connectionId:'native-echo',name:'echo',arguments:{value:'continued'}})), data=>Object.hasOwn(data,'calls'));
      assert.equal(echo.calls,3,'The unrelated chat must not have dispatched a call.');
      assert.equal(echo.value,'continued');
      successful(await invoke({action:'revoke',connectionId:'native-echo'}));
      const denied = await invoke({action:'call',connectionId:'native-echo',name:'echo',arguments:{value:'revoked'}});
      assert.equal(denied.success,false); assert.equal(denied.actionDispatched,false);
      successful(await invoke({action:'grant',connectionId:'native-echo',tools:['echo']}));
      const restored = payload(successful(await invoke({action:'call',connectionId:'native-echo',name:'echo',arguments:{value:'explicitly-regranted'}})), data=>Object.hasOwn(data,'calls'));
      assert.equal(restored.calls,4,'Revoked invocation must not have reached the child.');
      successful(await invoke({action:'disconnect',connectionId:'native-echo'}));
      successful(await invoke({action:'remove',connectionId:'native-echo'}));
      return;
    }
    successful(await invoke({action:'save',connection:{id:'native-echo',transport:'stdio',command:process.execPath,args:['-e',fixtureServer],env:{BLACKICE_NATIVE_TEST:'synthetic-native-secret'}},tools:['echo','fail']}));
    const catalog = payload(successful(await invoke({action:'tools',connectionId:'native-echo'})), data=>Array.isArray(data.tools));
    assert.deepEqual(catalog.tools.map(tool=>tool.name).sort(),['echo','fail']);
    const echo = payload(successful(await invoke({action:'call',connectionId:'native-echo',name:'echo',arguments:{value:'native-first'}})), data=>Object.hasOwn(data,'calls'));
    assert.equal(echo.value,'native-first'); assert.equal(echo.calls,1); assert.equal(echo.credentialAccepted,true); pid=echo.pid;
    const failed = await invoke({action:'call',connectionId:'native-echo',name:'fail',arguments:{}});
    assert.equal(failed.success,false);
    assert.equal(failed.operationOutcome,'tool-error');
  });
  const first = await fixture.run('MCP_REGISTER_FIRST');
  assert.equal(fixture.app.toolConnections.connectionsForChat(first.taskId || first.id).length,1);
  await fixture.run('MCP_OTHER_CHAT');
  await fixture.continue(first.id,'MCP_CONTINUATION');
  assert.equal(fixture.app.toolConnections.list().length,0);
  assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
  assert.equal(fixture.app.connections.list().length,0,'Generic configuration must not enter the browser registry.');
});

test('native delegates share their chat grant while independently read-only workers cannot mutate', async t => {
  let readWorkerObserved = false, writeWorkerObserved = false;
  const fixture = await host(t,async ({options,invoke,invokeTool}) => {
    if (options.prompt.includes('MCP_READ_ONLY_WORKER')) {
      readWorkerObserved = true;
      assert.equal(options.sandbox,'read-only','Exercise the supported independent worker boundary.');
      successful(await invoke({action:'connections'}));
      const catalog = payload(successful(await invoke({action:'tools',connectionId:'delegate-echo'})),data=>Array.isArray(data.tools));
      assert.deepEqual(catalog.tools.map(tool=>tool.name),['echo']);
      const attempts = [
        {action:'save',connection:{id:'unwanted',transport:'stdio',command:process.execPath}},
        {action:'call',connectionId:'delegate-echo',name:'echo',arguments:{value:'read-only-must-not-dispatch'}},
        ...['grant','revoke','disconnect','remove'].map(action=>({action,connectionId:'delegate-echo'})),
      ];
      for(const args of attempts){
        const denied = await invoke(args);
        assert.equal(denied.success,false);
        assert.equal(denied.code,'TASK_PLAN_READ_ONLY');
      }
      return;
    }
    if (options.prompt.includes('MCP_WRITABLE_WORKER')) {
      writeWorkerObserved = true;
      assert.equal(options.sandbox,'danger-full-access');
      const echo = payload(successful(await invoke({action:'call',connectionId:'delegate-echo',name:'echo',arguments:{value:'worker'}})),data=>Object.hasOwn(data,'calls'));
      assert.equal(echo.calls,1);
      const unavailable = await options.onToolCall({namespace:'remote',name:'relay_mcp',arguments:{action:'connections'},callId:'namespaced-worker'},{signal:options.signal});
      assert.equal(unavailable.success,false);
      assert.equal(unavailable.code,'MCP_UNAVAILABLE');
      assert.equal(unavailable.actionDispatched,false);
      assert.equal(unavailable.operationOutcome,'not-dispatched');
      return;
    }
    successful(await invoke({action:'save',connection:{id:'delegate-echo',transport:'stdio',command:process.execPath,args:['-e',fixtureServer]},tools:['echo']}));
    const delegated = successful(await invokeTool('relay_delegate',{tasks:[
      {id:'mcp_read_policy',prompt:'MCP_READ_ONLY_WORKER: independently inspect metadata and verify write denial.',readOnly:true},
      {id:'mcp_call_path',prompt:'MCP_WRITABLE_WORKER: independently verify the granted echo call and namespace boundary.'},
    ]}));
    assert.equal(payload(delegated,data=>typeof data.completed==='number').completed,2,JSON.stringify(delegated));
    const echo = payload(successful(await invoke({action:'call',connectionId:'delegate-echo',name:'echo',arguments:{value:'root'}})),data=>Object.hasOwn(data,'calls'));
    assert.equal(echo.calls,2,'Read-only and namespaced attempts must not dispatch to the child.');
    successful(await invoke({action:'disconnect',connectionId:'delegate-echo'}));
    successful(await invoke({action:'remove',connectionId:'delegate-echo'}));
  });
  await fixture.run('MCP_DELEGATE_ROOT');
  assert.equal(readWorkerObserved,true);
  assert.equal(writeWorkerObserved,true);
  assert.equal(fixture.app.toolConnections.list().length,0);
});

test('native MCP delivers complete boundary, multipart and error results through the chat and its context pager', async t => {
  const boundaryText = size => JSON.stringify('x'.repeat(size - 2));
  const richText = JSON.stringify({records: '漢字🌕'.repeat(9000), trailer: 'complete'});
  const structure = {title: 'structured result after the last block', authorization: 'Bearer fixture-token'};
  const fragments = Array.from({length: 170}, (_, index) => ({type: 'text', text: index + '🌕'.repeat(140)}));
  const toolResults = {
    below: {content: [{type: 'text', text: boundaryText(39999)}]},
    at: {content: [{type: 'text', text: boundaryText(40000)}]},
    above: {content: [{type: 'text', text: boundaryText(40001)}]},
    fragmented: {content: fragments},
    rich: {content: [{type: 'text', text: richText}, {type: 'text', text: 'next content block'}], structuredContent: structure},
    error: {isError: true, content: [{type: 'text', text: boundaryText(40001)}]},
  };
  const calls = [];
  const toolFetch = async (_url, options) => {
    const request = options.body && JSON.parse(options.body);
    if (!request || request.id === undefined) return new Response(null, {status: 202});
    let result;
    if (request.method === 'server/discover') {
      return Response.json({jsonrpc: '2.0', id: request.id, error: {code: -32601, message: 'Method not found'}});
    }
    if (request.method === 'initialize') {
      result = {protocolVersion: '2025-06-18', capabilities: {tools: {}}, serverInfo: {name: 'result-fixture', version: '1'}};
    } else if (request.method === 'tools/list') {
      result = {tools: [{name: 'records', inputSchema: {type: 'object', properties: {sample: {type: 'string'}}}}]};
    } else {
      assert.equal(request.method, 'tools/call');
      calls.push(request.params.arguments.sample);
      result = toolResults[request.params.arguments.sample];
      assert.ok(result);
    }
    return Response.json({jsonrpc: '2.0', id: request.id, result});
  };
  const fixture = await host(t, async ({invoke, invokeTool}) => {
    successful(await invoke({action: 'save', connection: {id: 'result-fixture', transport: 'http', url: 'https://fixture.invalid/mcp'}}));
    const call = sample => invoke({action: 'call', connectionId: 'result-fixture', name: 'records', arguments: {sample}});
    async function recover(item) {
      const value = JSON.parse(item.text);
      if (!value.externalContext) return item.text;
      let text = '', offset = 0;
      while (offset < value.bytes) {
        const page = payload(successful(await invokeTool('relay_context_page', {action: 'read', reference: value.reference, offset, maxBytes: 8192})));
        assert.equal(page.offset, offset);
        assert.ok(page.nextOffset > offset);
        text += page.text;
        offset = page.nextOffset;
      }
      assert.equal(Buffer.byteLength(text), value.bytes);
      return text;
    }
    for (const [sample, size] of [['below', 39999], ['at', 40000], ['above', 40001]]) {
      const result = successful(await call(sample));
      assert.equal(result.operationOutcome, 'completed');
      const original = await recover(result.contentItems[0]);
      assert.equal(original.length, size);
      assert.equal(original, boundaryText(size));
    }
    const rich = successful(await call('rich'));
    assert.equal(JSON.parse(rich.contentItems[0].text).externalContext, true);
    assert.equal(await recover(rich.contentItems[0]), richText);
    assert.equal(rich.contentItems[1].text, 'next content block');
    assert.deepEqual(JSON.parse(rich.contentItems[2].text), {...structure, authorization: 'Bearer [redacted]'});
    assert.equal(JSON.parse(rich.contentItems[3].text).connectedTool.outcome, 'completed');
    const fragmented = successful(await call('fragmented'));
    assert.equal(fragmented.contentItems.length, 2, 'The remote payload and host receipt stay distinguishable.');
    assert.equal(JSON.parse(fragmented.contentItems[0].text).externalContext, true);
    assert.deepEqual(JSON.parse(await recover(fragmented.contentItems[0])).mcpTextBlocks, fragments.map(item => item.text));
    assert.equal(JSON.parse(fragmented.contentItems[1].text).connectedTool.outcome, 'completed');
    const failed = await call('error');
    assert.equal(failed.success, false);
    assert.equal(failed.operationOutcome, 'tool-error');
    assert.equal(await recover(failed.contentItems[0]), boundaryText(40001));
  }, {toolFetch});
  await fixture.run('MCP_RESULT_BOUNDARIES');
  assert.deepEqual(calls, ['below', 'at', 'above', 'rich', 'fragmented', 'error']);
});

test('native MCP bounds unsupported, oversized and excess images without delivering their encoded bytes as text', async () => {
  const encodedLimit = Math.ceil(ATTACHMENT_LIMITS.fileBytes / 3) * 4;
  const image = (mimeType, data) => ({type: 'image', mimeType, data});
  const omitted = 'unused-image-payload';
  const value = await connectionToolResult({registryKind: 'tool', redact: String}, {content: [
    image('image/gif', omitted), image('image/png', 'Z'.repeat(encodedLimit + 1)),
    image('image/png', 'AAAA'), image('image/jpeg', 'BBBB'), image('image/webp', omitted),
    {type: 'text', text: 'tail'},
  ]});
  assert.deepEqual(value.contentItems.map(item => item.type), ['inputText', 'inputText', 'inputImage', 'inputImage', 'inputText', 'inputText']);
  for (const index of [0, 1, 4]) {
    const item = value.contentItems[index];
    assert.equal(JSON.parse(item.text).imageOmitted, true);
    assert.ok(item.text.length < 200);
    assert.ok(!item.text.includes(omitted));
  }
  assert.equal(JSON.parse(value.contentItems[1].text).encodedCharacters, encodedLimit + 1);
  assert.equal(JSON.parse(value.contentItems[4].text).reason, 'inline-image-count-limit');
  assert.equal(value.contentItems[5].text, 'tail');
});

test('a supplied native engine receives the same server-owned MCP manager', async t => {
  const fixture = await host(t, async ({invoke}) => {
    successful(await invoke({action:'connections'}));
  }, {injectedEngine:true});
  assert.equal(fixture.app.engine.toolConnections,fixture.app.toolConnections);
  await fixture.run('MCP_INJECTED_ENGINE');
});

if (process.env.BLACKICE_LIVE_MCP === '1') test('live Microsoft Learn is discovered and searched through a fresh native chat, then revoked', {timeout:90000}, async t => {
  const outboundCalls = [];
  const toolFetch = (url, options = {}) => {
    const request = options.body ? JSON.parse(options.body) : null;
    if (request?.method === 'tools/call') outboundCalls.push({url,name:request.params.name});
    return fetch(url,options);
  };
  const proof = {endpoint:'https://learn.microsoft.com/api/mcp',runtime:'native chat engine with scripted provider; actual remote MCP transport'};
  const fixture = await host(t, async ({invoke}) => {
    successful(await invoke({action:'save',connection:{id:'microsoft-learn',name:'Microsoft Learn',transport:'http',url:proof.endpoint,timeoutMs:30000}}));
    const catalog = payload(successful(await invoke({action:'tools',connectionId:'microsoft-learn'})), data=>Array.isArray(data.tools));
    proof.tools = catalog.tools.map(tool=>tool.name).sort();
    assert.deepEqual(proof.tools,['microsoft_code_sample_search','microsoft_docs_fetch','microsoft_docs_search']);
    const result = successful(await invoke({action:'call',connectionId:'microsoft-learn',name:'microsoft_docs_search',arguments:{query:'PowerShell Get-ChildItem'}}));
    const search = payload(result, data=>Array.isArray(data.results));
    assert.ok(search?.results.length,JSON.stringify(result));
    assert.ok(search.results.some(row=>/Get-ChildItem/i.test(JSON.stringify(row))));
    proof.resultTitle = search.results[0].title;
    proof.searchReceipt = result.receipt;
    assert.equal(outboundCalls.length,1);
    successful(await invoke({action:'revoke',connectionId:'microsoft-learn'}));
    const denied = await invoke({action:'call',connectionId:'microsoft-learn',name:'microsoft_docs_search',arguments:{query:'must not dispatch'}});
    assert.equal(denied.success,false); assert.equal(denied.actionDispatched,false);
    proof.revokedReceipt = denied.receipt;
    assert.equal(outboundCalls.length,1,'Revoked native call must cause zero additional remote tools/call requests.');
    proof.remoteCallCount = outboundCalls.length;
    successful(await invoke({action:'grant',connectionId:'microsoft-learn'}));
    successful(await invoke({action:'disconnect',connectionId:'microsoft-learn'}));
    successful(await invoke({action:'remove',connectionId:'microsoft-learn'}));
    successful(await invoke({action:'save',connection:{id:'github-auth-challenge',transport:'http',url:'https://api.githubcopilot.com/mcp/',timeoutMs:15000}}));
    const challenge = await invoke({action:'tools',connectionId:'github-auth-challenge'});
    assert.equal(challenge.success,false);
    assert.equal(challenge.code,'MCP_AUTH_REQUIRED');
    assert.equal(challenge.authChallenge?.action,'sign_in');
    assert.equal(challenge.authChallenge?.statusCode,401);
    assert.ok(challenge.authChallenge?.resourceMetadataUrl);
    proof.authChallenge = challenge.authChallenge;
    successful(await invoke({action:'remove',connectionId:'github-auth-challenge'}));
  }, {toolFetch});
  const run = await fixture.run('MCP_LIVE_MICROSOFT_LEARN');
  proof.runId = run.id;
  proof.toolNames = run.nodes.agent.toolNames;
  proof.trace = fixture.trace;
  assert.equal(fixture.app.toolConnections.list().length,0);
  console.log('LIVE_MCP_PROOF '+JSON.stringify(proof));
});
