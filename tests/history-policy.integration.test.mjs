import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHarnessServer } from '../server.mjs';
import { ProviderRuntime } from '../lib/providers.mjs';

const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const waitFor = async (condition, label) => {
  const until = Date.now() + 5000;
  while (Date.now() < until) { const result = condition(); if (result) return result; await new Promise(resolve => setTimeout(resolve, 5)); }
  assert.fail(`${label} did not settle`);
};
// Session/history fixtures deliberately leave automatic Planning off. The task
// identity must still survive history-policy changes and host restarts.
const flow = (model = 'fixture-native') => ({ id: 'history-policy', name: 'History policy test', nodes: [{ id: 'input', type: 'input' }, { id: 'agent', type: 'agent', name: 'Verifier', prompt: 'Use only this conversation and report verified facts.', model }, { id: 'output', type: 'output' }], edges: [{ source: 'input', target: 'agent' }, { source: 'agent', target: 'output' }], settings: { maxParallel: 1, planningMode: 'off' } });

class NativeFixture extends EventEmitter {
  constructor(execute) { super(); this.calls = []; this.execute = execute; this.prefix = `native-${randomUUID()}`; }
  status() { return { connected: true, authenticated: true, defaultModel: 'fixture-native', models: [{ id: 'fixture-native', model: 'fixture-native', supportedReasoningEfforts: [] }], activeTurns: 0 }; }
  async start() { return this.status(); }
  async close() {}
  async runAgent(options) {
    this.calls.push(options);
    const index = this.calls.length, threadId = options.threadId || `${this.prefix}-${index}`, turnId = `turn-${index}`;
    if (this.execute) return this.execute(options, { index, threadId, turnId });
    const output = `ASSISTANT_HISTORY_MARKER_${index}`;
    options.onEvent({ type: 'thread', model: options.model, threadId, turnId, codexHistory: options.codexHistory });
    options.onEvent({ type: 'message', itemId: `message-${index}`, threadId, turnId, text: output, phase: 'final_answer' });
    return { output, threadId, turnId, codexHistory: options.codexHistory };
  }
}
class NoDesktop extends EventEmitter { status() { return { available: false, enabled: false }; } async setEnabled() { return this.status(); } }

async function application(t, runtimeFactory = async () => new NativeFixture()) {
  const directory = await mkdtemp(path.join(tmpdir(), 'relay-history-policy-')), dataDir = path.join(directory, 'data'), cwd = path.join(directory, 'workspace');
  let current;
  const close = async () => { if (current) { const owned = current; current = null; await owned.app.close(); } };
  const reopen = async () => {
    await close();
    const runtime = await runtimeFactory({ dataDir, cwd });
    const app = await createHarnessServer({ runtime, desktop: new NoDesktop(), port: 0, dataDir, defaultCwd: cwd, autoAttachDesktop: false });
    const url = await app.listen(), home = await fetch(url), cookie = home.headers.get('set-cookie').split(';', 1)[0]; await home.arrayBuffer();
    const api = async (route, { method = 'GET', body, authenticated = true } = {}) => {
      const response = await fetch(new URL(route, url), { method, headers: { ...(authenticated ? { Cookie: cookie } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const text = await response.text(); return { status: response.status, headers: response.headers, text, data: response.headers.get('content-type')?.includes('application/json') ? JSON.parse(text) : text };
    };
    const settled = id => waitFor(() => { const run = app.engine.getRun(id); return run.settled && run; }, 'history-policy run');
    current = { app, runtime, api, settled, url }; return current;
  };
  t.after(async () => { await close(); assert.match(path.basename(directory), /^relay-history-policy-/); await rm(directory, { recursive: true, force: true }); });
  return { ...await reopen(), reopen, close, directory, dataDir, cwd };
}
const start = async (session, input, model) => {
  const result = await session.api('/api/runs', { method: 'POST', body: { workflow: flow(model), input } }); assert.equal(result.status, 201, result.text); return session.settled(result.data.id);
};
const follow = async (session, run, message, model) => {
  const result = await session.api(`/api/runs/${run.id}/continue`, { method: 'POST', body: { nodeId: 'agent', message, ...(model ? { model } : {}) } }); assert.equal(result.status, 201, result.text); return session.settled(result.data.id);
};
const persistentDefaults = { codexHistory: 'codex', runTimeoutMs: null, providerIdleTimeoutMs: 300000, defaultEffort: 'default', defaultServiceTier: 'default', defaultContext: { preset: 'model', windowTokens: null, autoCompact: true }, subagentsEnabled: true, maxSubagents: 3, connectedGmail: false, executionGuardrails: false, planningOntology: { version: 2, modules: { inference: false, feasibility: false, decomposition: false, branching: false, replanning: false, metacognition: false, anti_overalignment: false, verification: false, time_management: false, subagents: true } }, hiddenModelProviders: [], promptGatewayProviders: [], promptGatewayConfig: {}, promptGatewayDefaultConfig: {}, promptGatewayCustomPresets: [], chatDefaults: { directoryActions: 'off', chatPlanning: 'off', pastChats: 'off' } };
// These session tests exercise the full operational tool catalog. Leave room for
// three turns so a growing catalog does not turn persistence checks into compaction tests.
const catalogResponse = () => new Response(JSON.stringify({data:[{id:'api-model',context_length:262144,max_output_tokens:8192}]}),{headers:{'Content-Type':'application/json'}});
async function recordLegacyHistory(session, id) {
  const run=session.app.engine.runs.get(id);
  // Emulate an actual saved record from before persistent history became the default.
  run.runtimeSettings={...run.runtimeSettings,codexHistory:'relay'};run.nodes.agent.codexHistory='relay';
  await session.app.engine.persist();await session.app.engine.persistConversation?.(session.app.engine.snapshot(run));
}

test('persistent native history is the default and follow-ups resume the same thread after reopening', async t => {
  const session = await application(t);
  assert.deepEqual((await session.api('/api/runtime/settings')).data, persistentDefaults);
  const first = await start(session, 'USER_HISTORY_MARKER_A: remember the copper rook.');
  const unrelated = await start(session, 'UNRELATED_CONVERSATION_MARKER: a different chat.');
  const second = await follow(session, first, 'USER_HISTORY_MARKER_B: what did I ask you to remember?');
  assert.equal(first.runtimeSettings.codexHistory, 'codex'); assert.equal(second.runtimeSettings.codexHistory, 'codex');
  assert.equal(session.runtime.calls[0].codexHistory, 'codex'); assert.equal(session.runtime.calls[2].codexHistory, 'codex');
  assert.equal(session.runtime.calls[2].threadId, first.nodes.agent.threadId); assert.equal(first.nodes.agent.threadId, second.nodes.agent.threadId);
  assert.equal(second.modelHandoff, undefined);
  assert.match(session.runtime.calls[2].prompt, /USER_HISTORY_MARKER_B/);
  assert.doesNotMatch(session.runtime.calls[2].prompt, /UNRELATED_CONVERSATION_MARKER|ASSISTANT_HISTORY_MARKER_2/);
  assert.equal(session.app.engine.getRun(unrelated.id).parentRunId, undefined);
  const reopened = await session.reopen();
  const third = await follow(reopened, second, 'USER_HISTORY_MARKER_C: continue after reopening.');
  assert.equal(reopened.runtime.calls[0].codexHistory, 'codex'); assert.equal(reopened.runtime.calls[0].threadId, first.nodes.agent.threadId);
  assert.equal(third.nodes.agent.threadId, first.nodes.agent.threadId);assert.match(reopened.runtime.calls[0].prompt, /USER_HISTORY_MARKER_C/);
  assert.doesNotMatch(reopened.runtime.calls[0].prompt, /UNRELATED_CONVERSATION_MARKER/); assert.equal(third.taskId, first.id);
});

test('legacy preference input is a no-op while an actual legacy conversation migrates once and then resumes persistently', async t => {
  const entered = deferred(), release = deferred();
  const native = new NativeFixture(async (options, { index, threadId, turnId }) => {
    options.onEvent({ type: 'thread', model: options.model, threadId, turnId, codexHistory: options.codexHistory });
    if (index === 1) { entered.resolve(); await release.promise; }
    const output = `Policy output ${index}`;
    options.onEvent({ type: 'message', threadId, turnId, text: output, phase: 'final_answer' });
    return { output, threadId, turnId, codexHistory: options.codexHistory };
  });
  const session = await application(t, async () => native);
  const begun = await session.api('/api/runs', { method: 'POST', body: { workflow: flow(), input: 'LEGACY_ORIGINAL_MARKER: preserve the recorded conversation.' } }); assert.equal(begun.status, 201);
  let first;
  try {
    await waitFor(() => native.calls.length === 1, 'first native start'); await entered.promise;
    const changed = await session.api('/api/runtime/settings', { method: 'POST', body: { codexHistory: 'relay' } }); assert.equal(changed.status, 200);assert.deepEqual(changed.data, persistentDefaults);
    assert.equal(native.calls[0].codexHistory, 'codex'); assert.equal(session.app.engine.getRun(begun.data.id).runtimeSettings.codexHistory, 'codex');
  } finally { release.resolve(); first = await session.settled(begun.data.id); }
  await recordLegacyHistory(session,first.id);
  const second = await follow(session, first, 'Continue the saved legacy conversation.');
  assert.equal(native.calls[1].codexHistory, 'codex'); assert.equal(native.calls[1].threadId, undefined); assert.equal(second.modelHandoff.reason, 'relay-history');
  assert.match(native.calls[1].prompt,/LEGACY_ORIGINAL_MARKER/);assert.match(native.calls[1].prompt,/Policy output 1/);
  const third = await follow(session, second, 'Resume that persistent session.');
  assert.equal(native.calls[2].threadId, second.nodes.agent.threadId); assert.equal(third.modelHandoff, undefined);
  const compatible=await session.api('/api/runtime/settings', { method: 'POST', body: { codexHistory: 'relay' } });assert.equal(compatible.status,200);assert.deepEqual(compatible.data, persistentDefaults);
  const fourth = await follow(session, third, 'Continue without changing the saved native history.');
  assert.equal(native.calls[3].codexHistory, 'codex'); assert.equal(native.calls[3].threadId, second.nodes.agent.threadId); assert.equal(fourth.modelHandoff, undefined);
  assert.match(native.calls[3].prompt, /Continue without changing/);
  assert.equal(session.app.engine.getRun(second.id).runtimeSettings.codexHistory, 'codex', 'old admitted snapshots remain unchanged');
  const reopened = await session.reopen(); assert.deepEqual((await reopened.api('/api/runtime/settings')).data, persistentDefaults);
});

test('API provider conversations retain their own durable sessions through Codex history changes and reopening', async t => {
  const requests = [], natives = [];
  const session = await application(t, async ({ dataDir }) => {
    const codex = new NativeFixture(); natives.push(codex);
    const runtime = await new ProviderRuntime({ codex, dataDir, fetchImpl: async (url, options) => { if(new URL(url).pathname.endsWith('/models'))return catalogResponse();requests.push({ url, body: JSON.parse(options.body) }); return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: `API result ${requests.length}` }, finish_reason: 'stop' }] }), { headers: { 'Content-Type': 'application/json' } }); } }).init();
    if (!runtime.store.get('api')) await runtime.saveProvider({ id: 'api', type: 'compatible', baseUrl: 'http://127.0.0.1:11434/v1', models: ['api-model'] });
    await runtime.setDefaultModel('api::api-model'); return runtime;
  });
  const first = await start(session, 'API original task.', 'api::api-model');
  assert.equal(first.status, 'completed', first.error);
  assert.match(first.nodes.agent.threadId, /^provider_/);
  await session.api('/api/runtime/settings', { method: 'POST', body: { codexHistory: 'codex' } });
  const second = await follow(session, first, 'API visible-policy follow-up.');
  assert.equal(second.status, 'completed', second.error);
  assert.equal(second.nodes.agent.threadId, first.nodes.agent.threadId); assert.equal(second.modelHandoff, undefined);
  await session.api('/api/runtime/settings', { method: 'POST', body: { codexHistory: 'relay' } });
  const reopened = await session.reopen(), third = await follow(reopened, second, 'API follow-up after reopening.');
  assert.equal(third.status, 'completed', third.error);
  assert.equal(third.nodes.agent.threadId, first.nodes.agent.threadId); assert.equal(third.modelHandoff, undefined);
  assert.equal(requests.length, 3); assert.equal(natives.reduce((sum, native) => sum + native.calls.length, 0), 0);
  const messages = JSON.stringify(requests[2].body.messages); assert.match(messages, /API original task/); assert.match(messages, /API visible-policy follow-up/); assert.match(messages, /API result 1/); assert.match(messages, /API result 2/);
});

test('HTTP native reconnect explicitly starts Codex while preserving a selected API default', async t => {
  const native = new NativeFixture(); let nativeStarts = 0;
  native.start = async () => { nativeStarts++; return native.status(); };
  const session = await application(t, async ({ dataDir }) => {
    const runtime = await new ProviderRuntime({ codex: native, dataDir, fetchImpl:async url=>{assert.ok(new URL(url).pathname.endsWith('/models'),'Reconnect does not generate a provider response.');return catalogResponse();} }).init();
    await runtime.saveProvider({ id: 'api', type: 'compatible', baseUrl: 'http://127.0.0.1:11434/v1', models: ['api-model'] });
    await runtime.setDefaultModel('api::api-model'); return runtime;
  });
  assert.equal(nativeStarts, 0, 'an API default does not start the unused native connection at application startup');
  const connected = await session.api('/api/runtime/reconnect', { method: 'POST', body: {} });
  assert.equal(connected.status, 200, connected.text); assert.equal(nativeStarts, 1);
  assert.equal(connected.data.defaultModelSelection, 'api::api-model'); assert.equal(connected.data.defaultModel, 'api::api-model'); assert.equal(connected.data.codex.connected, true);
});

test('a failure before native session creation can continue on a different provider using the saved user task', async t => {
  const requests = [], codex = new NativeFixture(async () => { throw Object.assign(new Error('Fixture authentication expired before thread creation.'), { code: 'PROVIDER_AUTH' }); });
  const session = await application(t, async ({ dataDir }) => {
    const runtime = await new ProviderRuntime({ codex, dataDir, fetchImpl: async (url, options) => { if(new URL(url).pathname.endsWith('/models'))return catalogResponse();requests.push(JSON.parse(options.body)); return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Recovered on the chosen API.' }, finish_reason: 'stop' }] }), { headers: { 'Content-Type': 'application/json' } }); } }).init();
    await runtime.saveProvider({ id: 'recovery', type: 'compatible', baseUrl: 'http://127.0.0.1:11434/v1', models: ['api-model'] }); return runtime;
  });
  const first = await start(session, 'PRE_SESSION_TASK_MARKER: generate a copper rook.');
  assert.equal(first.status, 'failed'); assert.equal(first.nodes.agent.threadId, undefined);
  const second = await follow(session, first, 'Continue using the chosen API.', 'recovery::api-model');
  assert.equal(second.status, 'completed', second.error); assert.equal(second.modelHandoff.reason, 'session-unavailable');
  assert.match(JSON.stringify(requests[0].messages), /PRE_SESSION_TASK_MARKER/); assert.match(JSON.stringify(requests[0].messages), /Continue using the chosen API/);
  assert.match(second.nodes.agent.threadId, /^provider_/); assert.equal(codex.calls.length, 1);
});

test('retrying a failed persistent continuation after legacy preference input resumes the recorded native thread', async t => {
  const native = new NativeFixture(async (options, { index, threadId, turnId }) => {
    options.onEvent({ type: 'thread', model: options.model, threadId, turnId, codexHistory: options.codexHistory });
    const output = index === 2 ? 'RETRY_PARTIAL_MARKER: first action was confirmed before the connection failed.' : `Retry fixture result ${index}`;
    options.onEvent({ type: 'message', threadId, turnId, text: output, phase: index === 2 ? 'commentary' : 'final_answer' });
    if (index === 2) throw Object.assign(new Error('Fixture connection lost after partial work.'), { code: 'PROVIDER_NETWORK' });
    return { output, threadId, turnId, codexHistory: options.codexHistory };
  });
  const session = await application(t, async () => native);
  await session.api('/api/runtime/settings', { method: 'POST', body: { codexHistory: 'codex' } });
  const first = await start(session, 'RETRY_ORIGINAL_MARKER: verify the existing artifact.');
  const failed = await follow(session, first, 'RETRY_FOLLOWUP_MARKER: verify the next change.');
  assert.equal(failed.status, 'failed'); assert.equal(native.calls[1].threadId, first.nodes.agent.threadId);
  const legacy=await session.api('/api/runtime/settings', { method: 'POST', body: { codexHistory: 'relay' } });assert.equal(legacy.data.codexHistory,'codex');
  const requested = await session.api(`/api/runs/${failed.id}/retry`, { method: 'POST', body: {} }); assert.equal(requested.status, 201, requested.text);
  const retried = await session.settled(requested.data.id);
  assert.equal(retried.status, 'completed', retried.error); assert.equal(retried.runtimeSettings.codexHistory, 'codex'); assert.equal(native.calls[2].threadId, first.nodes.agent.threadId);
  assert.equal(native.calls[2].codexHistory, 'codex');assert.match(native.calls[2].prompt,/RETRY_FOLLOWUP_MARKER/);
  assert.match(JSON.stringify(session.app.engine.getRun(failed.id).events),/RETRY_PARTIAL_MARKER/,'Confirmed partial work remains in the saved transcript.');
  assert.equal(retried.nodeHandoffs,undefined); assert.equal(retried.taskId, first.id);
});

test('a failed saved legacy turn retains all partial messages when Retry migrates to a persistent native session', async t => {
  const native = new NativeFixture(async (options, { index, threadId, turnId }) => {
    options.onEvent({ type: 'thread', model: options.model, threadId, turnId, codexHistory: options.codexHistory });
    if (index === 1) {
      options.onEvent({ type: 'message', threadId, turnId, text: 'INITIAL_PRIVATE_PARTIAL_MARKER: the first operation finished; inspect its result before repeating it.', phase: 'commentary' });
      throw Object.assign(new Error('Fixture stopped after the first confirmed action.'), { code: 'PROVIDER_NETWORK' });
    }
    return { output: 'Retried from saved private continuity.', threadId, turnId, codexHistory: options.codexHistory };
  });
  const session = await application(t, async () => native), first = await start(session, 'INITIAL_PRIVATE_TASK_MARKER: perform the requested checks.');
  assert.equal(first.status, 'failed'); assert.equal(first.nodes.agent.resumeThreadId, undefined); assert.ok(first.nodes.agent.threadId);
  await recordLegacyHistory(session,first.id);
  const requested = await session.api(`/api/runs/${first.id}/retry`, { method: 'POST', body: {} }); assert.equal(requested.status, 201, requested.text);
  const retried = await session.settled(requested.data.id);
  assert.equal(retried.status, 'completed', retried.error); assert.equal(native.calls[1].codexHistory, 'codex'); assert.equal(native.calls[1].threadId, undefined);
  assert.match(native.calls[1].prompt, /INITIAL_PRIVATE_TASK_MARKER/); assert.match(native.calls[1].prompt, /INITIAL_PRIVATE_PARTIAL_MARKER/);
  assert.equal(retried.nodeHandoffs.agent.reason, 'relay-history'); assert.equal(retried.taskId, first.id);
});

test('conversation exports use authenticated downloadable transcripts without native session or application configuration', async t => {
  const session = await application(t), first = await start(session, 'EXPORT_USER_MARKER: preserve this actual message.'), second = await follow(session, first, 'EXPORT_FOLLOWUP_MARKER: preserve the reply too.');
  const route = `/api/conversations/${first.id}/export`;
  assert.equal((await session.api(route, { authenticated: false })).status, 401);
  const json = await session.api(route); assert.equal(json.status, 200); assert.match(json.headers.get('content-disposition'), /^attachment; filename=".+\.json"$/); assert.equal(json.headers.get('cache-control'), 'no-store');
  assert.equal(json.data.format, 'relay-conversation'); assert.equal(json.data.conversation.resumable, false); assert.equal(json.data.turns.length, 2);
  assert.match(json.text, /EXPORT_USER_MARKER/); assert.match(json.text, /EXPORT_FOLLOWUP_MARKER/); assert.match(json.text, /ASSISTANT_HISTORY_MARKER_1/);
  assert.equal(json.text.includes(first.nodes.agent.threadId), false); assert.equal(json.text.includes(second.nodes.agent.threadId), false); assert.equal(json.text.includes('developerInstructions'), false); assert.equal(json.text.includes('runtimeSettings'), false);
  const markdown = await session.api(route + '?format=markdown'); assert.equal(markdown.status, 200); assert.match(markdown.headers.get('content-type'), /text\/markdown/); assert.match(markdown.headers.get('content-disposition'), /\.md"$/); assert.match(markdown.text, /EXPORT_USER_MARKER/); assert.match(markdown.text, /EXPORT_FOLLOWUP_MARKER/);
  assert.equal((await session.api(route + '?format=executable')).status, 400);
});

function isolatedFixture(execute) {
  const runtime=new NativeFixture(execute),status=runtime.status.bind(runtime);
  runtime.status=()=>({...status(),isolatedHistory:true});
  return runtime;
}

test('BLACKICE isolation rebuilds native follow-ups from its saved conversation across reopen and older persistent IDs',async t=>{
  const session=await application(t,async()=>isolatedFixture());
  const first=await start(session,'PRIVATE_APP_MARKER_A: remember the copper rook.');
  await start(session,'OTHER_PRIVATE_CHAT_MARKER: unrelated conversation.');
  // Emulate a BLACKICE conversation created before the isolation repair.
  const saved=session.app.engine.runs.get(first.id);
  saved.runtimeSettings.codexHistory='codex';saved.nodes.agent.codexHistory='codex';
  await session.app.engine.persist();
  const second=await follow(session,first,'PRIVATE_APP_MARKER_B: what did I ask you to remember?');
  assert.equal(second.runtimeSettings.codexHistory,'relay');
  assert.equal(session.runtime.calls[2].codexHistory,'relay');
  assert.equal(session.runtime.calls[2].threadId,undefined);
  assert.notEqual(second.nodes.agent.threadId,first.nodes.agent.threadId);
  assert.equal(second.modelHandoff.reason,'relay-history');
  assert.match(session.runtime.calls[2].prompt,/PRIVATE_APP_MARKER_A/);
  assert.match(session.runtime.calls[2].prompt,/ASSISTANT_HISTORY_MARKER_1/);
  assert.doesNotMatch(session.runtime.calls[2].prompt,/OTHER_PRIVATE_CHAT_MARKER/);
  const reopened=await session.reopen();
  const third=await follow(reopened,second,'PRIVATE_APP_MARKER_C: continue after restart.');
  assert.equal(reopened.runtime.calls[0].codexHistory,'relay');
  assert.equal(reopened.runtime.calls[0].threadId,undefined);
  assert.match(reopened.runtime.calls[0].prompt,/PRIVATE_APP_MARKER_A/);
  assert.match(reopened.runtime.calls[0].prompt,/PRIVATE_APP_MARKER_B/);
  assert.doesNotMatch(reopened.runtime.calls[0].prompt,/OTHER_PRIVATE_CHAT_MARKER/);
  assert.equal(third.taskId,first.id);
});

test('isolated Retry preserves partial evidence without resuming its expired or formerly persistent native thread',async t=>{
  const native=isolatedFixture(async(options,{index,threadId,turnId})=>{
    options.onEvent({type:'thread',threadId,turnId,model:options.model,codexHistory:options.codexHistory});
    if(index===1){
      options.onEvent({type:'message',threadId,turnId,text:'ISOLATED_PARTIAL_MARKER: a confirmed operation already finished.',phase:'commentary'});
      throw Object.assign(new Error('Interrupted fixture'),{code:'PROVIDER_NETWORK'});
    }
    return {output:'Recovered from app history.',threadId,turnId,codexHistory:options.codexHistory};
  });
  const session=await application(t,async()=>native),first=await start(session,'ISOLATED_TASK_MARKER: perform the requested checks.');
  assert.equal(first.status,'failed');
  session.app.engine.runs.get(first.id).nodes.agent.codexHistory='codex';
  const requested=await session.api(`/api/runs/${first.id}/retry`,{method:'POST',body:{}});
  assert.equal(requested.status,201,requested.text);
  const retried=await session.settled(requested.data.id);
  assert.equal(retried.status,'completed',retried.error);
  assert.equal(native.calls[1].codexHistory,'relay');assert.equal(native.calls[1].threadId,undefined);
  assert.match(native.calls[1].prompt,/ISOLATED_TASK_MARKER/);assert.match(native.calls[1].prompt,/ISOLATED_PARTIAL_MARKER/);
  assert.equal(retried.nodeHandoffs.agent.reason,'relay-history');
});

test('isolated history cannot adopt an old persistent compaction checkpoint or silently recreate one',async t=>{
  const session=await application(t,async()=>isolatedFixture()),run=await start(session,'ISOLATED_COMPACT_MARKER: preserve my original history.');
  const before=session.runtime.calls.length;
  await assert.rejects(session.app.engine.compactRun(run.id,{nodeId:'agent'}),{code:'CODEX_PRIVATE_COMPACTION_UNAVAILABLE'});
  assert.equal(session.runtime.calls.length,before);
  assert.equal(session.app.engine.getRun(run.id).nodes.agent.threadId,run.nodes.agent.threadId);
  assert.equal(session.app.engine.recoverNativeHistoryMigration,undefined);
  assert.equal(session.app.engine.readNativeHistoryMigration,undefined);
});

test('isolated tool result continuity retains opaque facts across fresh sessions and reopen without unrelated receipts', async t => {
  const fact = 'TOOL_ONLY_FACT_8947_copper_rook';
  const unrelatedFact = 'UNRELATED_TOOL_FACT_6418_silver_bishop';
  const body = 'Context detail. '.repeat(210) + fact + '\n' + 'Supporting detail. '.repeat(170);
  assert.ok(body.length > 6000 && body.indexOf(fact) > 1800);
  const session = await application(t, async () => isolatedFixture(async (options, {index, threadId, turnId}) => {
    options.onEvent({type:'thread', model:options.model, threadId, turnId, codexHistory:options.codexHistory, resumed:false});
    if (!options.prompt.includes('RELAY CONTINUITY')) {
      const unrelated = options.prompt.includes('READ_UNRELATED_TOOL_FACT');
      const file = path.join(options.cwd, unrelated ? 'unrelated-facts.txt' : 'saved-facts.txt');
      const call = {name:'relay_workspace', arguments:{action:'read',path:file}, callId:`continuity-read-${index}`};
      const result = await options.onToolCall(call);
      assert.equal(result.success,true,JSON.stringify(result));
      assert.ok(JSON.stringify(result).includes(unrelated ? unrelatedFact : fact),'The actual tool result must contain the fact.');
      assert.equal(typeof options.onToolResultDelivered,'function');
      options.onToolResultDelivered({call,result});
    }
    const output = 'The requested file was read. Continue using the saved facts.';
    options.onEvent({type:'message',threadId,turnId,text:output,phase:'final_answer'});
    return {output,threadId,turnId,codexHistory:options.codexHistory};
  }));
  await mkdir(session.cwd,{recursive:true});
  await writeFile(path.join(session.cwd,'saved-facts.txt'),body);
  await writeFile(path.join(session.cwd,'unrelated-facts.txt'),'Other detail. '.repeat(200)+unrelatedFact);
  const first = await start(session,'READ_TOOL_ONLY_FACT: read the saved facts file.');
  assert.equal(first.status,'completed',first.error);
  assert.ok(!first.output.includes(fact),'Final prose deliberately omits the tool-only fact.');
  await start(session,'READ_UNRELATED_TOOL_FACT: read the other facts file.');
  const second = await follow(session,first,'Continue from the observed facts without reading the file again.');
  assert.equal(second.status,'completed',second.error);
  const secondPrompt = session.runtime.calls[2].prompt;
  assert.equal(session.runtime.calls[2].threadId,undefined);
  assert.equal(session.runtime.calls[2].codexHistory,'relay');
  assert.notEqual(first.nodes.agent.threadId,second.nodes.agent.threadId);
  assert.ok(secondPrompt.includes(fact),'A fresh actual provider prompt must retain the full tool-only fact beyond legacy excerpts.');
  assert.ok(!secondPrompt.includes(unrelatedFact),'Another conversation must not leak its tool result.');
  assert.match(secondPrompt,/historical/i);
  const reopened = await session.reopen();
  const third = await follow(reopened,second,'Continue from the saved observations after reopening.');
  assert.equal(third.status,'completed',third.error);
  assert.equal(reopened.runtime.calls[0].threadId,undefined);
  assert.equal(reopened.runtime.calls[0].codexHistory,'relay');
  assert.ok(reopened.runtime.calls[0].prompt.includes(fact),'Persisted tool facts must survive application reopen.');
  assert.ok(!reopened.runtime.calls[0].prompt.includes(unrelatedFact));
});
