import {readSavedDirectJobBytes} from './fixtures/read-direct-sqlite.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { BrowserWorkspace } from '../lib/browser.mjs';
import { DirectExecutionAPI, validDirectArguments } from '../lib/direct-execution-api.mjs';
import { ChatGPTConnector } from '../lib/chatgpt-connector.mjs';

const client = { id: 'browser-policy-connection', label: 'ChatGPT', kind: 'chatgpt', scopes: ['read', 'browser:read', 'browser:write'] };
const interactionId = 'browser_input_11111111-1111-4111-8111-111111111111';
const interaction = { id: interactionId, tabId: 'one', documentId: 'one:1', url: 'https://example.test/', kind: 'javascript_dialog', dialogType: 'prompt', status: 'pending' };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function fixture(t, { pending = null, inspect = false } = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'blackice-direct-browser-policy-')), calls = [];
  const tabs = [{ tabId: 'one', url: 'https://example.test/', folderId: 'personal' }, { tabId: 'other', url: 'https://other.test/', folderId: 'other', owner: { taskId: 'other', runId: 'other', nodeId: 'other' } }, { tabId: 'chat', url: 'https://chatgpt.com/c/caller', purpose: 'chat-mode', folderId: 'calling' }];
  let enabled = false;
  const driver = {
    status: () => ({ available: true, contained: true, tabs: structuredClone(tabs), activeTab: 'one', folders: [{ id: 'personal', kind: 'user' }, { id: 'other', kind: 'task', taskId: 'other' }, { id: 'calling', kind: 'user' }] }),
    async perform(args) {
      calls.push(structuredClone(args));
      if (['snapshot','read','screenshot'].includes(args.action)) return {tabId:args.tabId,url:args.tabId==='one'?'https://example.test/':'https://other.test/',documentId:args.tabId+':1',frames:[{frameId:'fixture-main',elements:[{ref:'name-field',role:'textbox'},{ref:'observed-control',role:'combobox'}]}],tabs:structuredClone(tabs)};
      if (args.action === 'interaction') {
        if (!pending || args.interactionId !== pending.id || args.expectedDocumentId !== pending.documentId || args.expectedUrl !== pending.url) throw Object.assign(new Error('The observed interaction changed.'), { code: 'BROWSER_INTERACTION_CHANGED' });
        pending = null;
        return { tabId: 'one', documentId: 'one:1', frames: [{ text: args.promptText }], receipt: { interactionId: args.interactionId, decision: args.decision, replayed: false } };
      }
      return { tabs: structuredClone(tabs), receipt: { action: args.action } };
    },
    protectionStatus: () => ({ available: true, ready: true, enabled, exemptOrigins: [], tabs: tabs.map(tab => ({ tabId: tab.tabId, enabled })) }),
    async configureProtection(args) { calls.push({ action: 'protection', ...structuredClone(args), operation: args.action }); if (args.action === 'global') enabled = args.enabled; return this.protectionStatus(); },
    async close() {},
  };
  const browser = new BrowserWorkspace({ driver }), api = new DirectExecutionAPI({ dataDir: directory, allowedRoot: directory, browser, ...(inspect ? { inspectBrowserInteraction: () => pending } : {}) });
  await api.init(); t.after(async () => { await api.close(); await browser.close(); await rm(directory, { recursive: true, force: true }); });
  return { api, browser, directory, calls, tabs };
}
async function waitJob(api, jobId, who = client) {
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) { const job = await api.getJob(jobId, who); if (job.settled || job.status === 'awaiting_input') return job; await delay(5); }
  throw new Error('The fixture job did not settle.');
}

test('MCP discovery preserves complete browser fields and advertises transport scope without granting action scopes', async t => {
  const { api, directory, calls } = await fixture(t), connector = new ChatGPTConnector({ dataDir: directory, execution: api, planning: { tools: () => [], call: async () => { throw new Error('Discovery must not execute planning tools.'); } }, oauth: {} });
  for (const [name, scope] of [['blackice_browser_action', 'browser:write'], ['blackice_browser_read', 'browser:read']]) {
    const runtime = api.tools().find(tool => tool.name === name), exposed = connector.tools().find(tool => tool.name === name);
    const {oneOf, anyOf, ...completeFields} = runtime.inputSchema;
    assert.deepEqual(exposed.inputSchema, completeFields);
    assert.ok(oneOf?.length, 'Canonical action alternatives remain enforced by execution.');
    // MCP discovery advertises the shared OAuth transport authorization, not the action grant.
    assert.deepEqual(exposed.securitySchemes, [{ type: 'oauth2', scopes: ['read'] }]);
    assert.deepEqual(exposed._meta.securitySchemes, exposed.securitySchemes);
    const transportOnly={...client,scopes:['read']};
    const args={requestId:'transport-only-'+scope.replace(':','-'),action:name==='blackice_browser_read'?'tabs':'folder_create',...(name==='blackice_browser_action'?{name:'Denied folder'}:{})};
    await assert.rejects(api.call(name,args,transportOnly),error=>error.code==='DIRECT_SCOPE_REQUIRED'&&error.scope===scope&&JSON.stringify(error.requiredScopes)===JSON.stringify(['read',scope]));
  }
  assert.deepEqual(calls,[],'Transport-only discovery authorization must not dispatch browser actions.');
  assert.equal((await api.listJobs(client)).total,0,'Missing action scopes fail before durable admission.');
  const tool = api.tools().find(tool => tool.name === 'blackice_browser_action');
  for (const action of ['interaction', 'folder_create', 'folder_rename', 'folder_close', 'tab_move', 'suspend', 'protection']) assert.ok(tool.inputSchema.properties.action.enum.includes(action));
  assert.equal(tool.inputSchema.properties.password, undefined);
  assert.ok(tool.inputSchema.properties.observationReceipt,'Direct mutations must expose the shared host causality receipt.');
  const upload=api.tools().find(tool=>tool.name==='blackice_browser_upload');
  assert.ok(upload.inputSchema.properties.observationReceipt,'Direct uploads must support the same post-mutation observation contract.');
  assert.equal(validDirectArguments({requestId:'causal-click',action:'click',tabId:'one',ref:'observed-control',observationReceipt:'obs-11111111-1111-4111-8111-111111111111'},tool.inputSchema),true);
  assert.equal(validDirectArguments({requestId:'causal-click',action:'click',tabId:'one',ref:'observed-control',observationReceipt:''},tool.inputSchema),false);
  assert.equal(validDirectArguments({requestId:'causal-upload',tabId:'one',expectedUrl:'https://example.test/',expectedDocumentId:'one:1',ref:'observed-control',paths:['C:\\fixture.txt'],observationReceipt:'obs-11111111-1111-4111-8111-111111111111'},upload.inputSchema),true);
  assert.equal(validDirectArguments({ requestId: 'null-parent', action: 'tab_move', tabId: 'one', parentTabId: null }, tool.inputSchema), true);
  assert.equal(validDirectArguments({ requestId: 'bad-parent', action: 'tab_move', tabId: 'one', parentTabId: {} }, tool.inputSchema), false);
  assert.equal(validDirectArguments({ requestId: 'long-prompt', action: 'interaction', promptText: 'x'.repeat(4097) }, tool.inputSchema), false);
});

test('compact discovery retains complete fields while canonical browser admission still rejects invalid combinations', async t => {
  const { api, directory, calls } = await fixture(t);
  const connector = new ChatGPTConnector({ dataDir: directory, execution: api,
    planning: { tools: () => [], call: async () => assert.fail('No planning action is expected.') }, oauth: {} });
  const action = connector.tools().find(tool => tool.name === 'blackice_browser_action');
  const read = connector.tools().find(tool => tool.name === 'blackice_browser_read');
  for (const tool of [action, read]) {
    const canonical = api.tools().find(item => item.name === tool.name).inputSchema;
    assert.equal(tool.inputSchema.type, 'object');
    assert.equal(tool.inputSchema.oneOf, undefined);
    assert.equal(tool.inputSchema.anyOf, undefined);
    assert.deepEqual(tool.inputSchema.required, canonical.required);
    assert.deepEqual(tool.inputSchema.properties, canonical.properties);
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.equal(tool.inputSchema.properties.requestId.maxLength, 120);
    assert.equal(tool.inputSchema.properties.tabId.maxLength, 200);
    assert.equal(tool.inputSchema.properties.taskContext.maxLength, 256);
    assert.ok(canonical.oneOf.length, 'Discovery does not remove canonical admission alternatives.');
  }
  assert.equal(action.inputSchema.properties.observationReceipt.maxLength, 80);
  assert.equal(action.inputSchema.properties.expectedUrl.maxLength, 20000);
  assert.equal(read.inputSchema.properties.limit.maximum, 256);
  assert.match(action.description, /Back, forward and reload.*omit expectedUrl and expectedDocumentId/); assert.match(action.description, /Close uses tabId and can optionally include both the current expectedUrl and expectedDocumentId/);
  const invalid = [
    ['blackice_browser_action', {action:'back',tabId:'one',expectedUrl:'https://example.test/',expectedDocumentId:'one:1'}],
    ['blackice_browser_action', {action:'fill',tabId:'one',ref:'name-field',text:'First',value:'Second'}],
    ['blackice_browser_action', {action:'click',tabId:'one',ref:'name-field',x:10,y:10,expectedUrl:'https://example.test/',expectedDocumentId:'one:1'}],
    ['blackice_browser_read', {action:'read',tabId:'one',view:'structure'}],
    ['blackice_browser_read', {action:'snapshot',tabId:'one',pdfCursor:{documentId:'one:1',startPage:1,startChar:0}}],
  ];
  for (const [index,[name,args]] of invalid.entries()) {
    await assert.rejects(api.call(name, {requestId:'canonical-rejection-'+index,...args}, client), {code:'DIRECT_REQUEST_INVALID'});
  }
  assert.deepEqual(calls, [], 'Invalid combinations never reach the browser driver.');
  assert.equal((await api.listJobs(client)).total, 0, 'Invalid combinations do not create durable jobs.');
  for (const [name,args] of [
    ['blackice_browser_action',{action:'back',tabId:'one'}],
    ['blackice_browser_action',{action:'fill',tabId:'one',ref:'name-field',text:''}],
    ['blackice_browser_read',{action:'snapshot',tabId:'one',view:'structure'}],
    ['blackice_browser_read',{action:'read',tabId:'one',pdfCursor:{documentId:'one:1',startPage:1,startChar:0}}],
  ]) assert.equal(validDirectArguments({requestId:'canonical-valid',...args}, api.tools().find(tool=>tool.name===name).inputSchema), true);
});

test('direct read discovery matches current-page observation while input actions retain their guards', async t => {
  const { api, calls } = await fixture(t), read = api.tools().find(tool => tool.name === 'blackice_browser_read');
  const action = api.tools().find(tool => tool.name === 'blackice_browser_action');
  assert.equal(read.inputSchema.properties.expectedUrl, undefined);
  assert.equal(read.inputSchema.properties.expectedDocumentId, undefined);
  assert.match(read.description, /snapshot returns [^.]*refs and page identity/i);
  assert.match(read.description, /Read actions do not accept expectedUrl or expectedDocumentId/);
  assert.ok(action.inputSchema.properties.expectedUrl);
  assert.ok(action.inputSchema.properties.expectedDocumentId);
  for (const operation of ['read', 'snapshot', 'screenshot']) {
    const request = { requestId: 'read-contract-' + operation, action: operation, browser: 'relay', tabId: 'one' };
    assert.equal(validDirectArguments(request, read.inputSchema), true);
    for (const guards of [{ expectedUrl: 'https://example.test/' }, { expectedDocumentId: 'one:1' }, { expectedUrl: 'https://example.test/', expectedDocumentId: 'one:1' }]) {
      assert.equal(validDirectArguments({ ...request, ...guards }, read.inputSchema), false);
      await assert.rejects(api.call('blackice_browser_read', { ...request, ...guards }, client), { code: 'DIRECT_REQUEST_INVALID' });
    }
  }
  assert.equal((await api.listJobs(client)).total, 0, 'Unsupported read guards are rejected before admission.');
  const request = { requestId: 'read-current-page', action: 'read', browser: 'relay', tabId: 'one', query: 'visible heading' };
  const job = await api.call('blackice_browser_read', request, client), result = await waitJob(api, job.jobId);
  assert.equal(result.status, 'succeeded', JSON.stringify(result));
  assert.deepEqual(result.effects, { possible: false, confirmed: false });
  assert.deepEqual(calls, [{ action: 'read', browser: 'relay', tabId: 'one', query: 'visible heading' }]);
  assert.equal((await api.call('blackice_browser_read', request, client)).existing, true);
  assert.equal(calls.length, 1);
});

test('authorized direct organization and filtering dispatch once without new grants or local approval', async t => {
  const { api, calls } = await fixture(t), writer = { ...client, scopes: ['read', 'browser:write'] };
  const actions = [
    { action: 'folder_create', name: 'Research' }, { action: 'folder_rename', folderId: 'personal', name: 'Sources' },
    { action: 'tab_move', tabId: 'one', parentTabId: null }, { action: 'suspend', tabId: 'one' },
    { action: 'folder_close', folderId: 'personal' }, { action: 'protection', operation: 'global', enabled: true },
    { action: 'protection', operation: 'site', tabId: 'one', origin: 'https://example.test', enabled: false }, { action: 'protection', operation: 'refresh' },
  ];
  for (const [index, action] of actions.entries()) {
    const args = { requestId: `supported-${index}`, ...action }, job = await api.call('blackice_browser_action', args, writer), done = await waitJob(api, job.jobId, writer);
    assert.equal(done.status, 'succeeded', JSON.stringify(done)); assert.deepEqual(done.requiredScopes, ['browser:write']); assert.equal(done.interaction, null);
    const repeated = await api.call('blackice_browser_action', args, writer); assert.equal(repeated.existing, true); assert.equal(repeated.jobId, job.jobId);
  }
  assert.equal(calls.length, actions.length);
  const reader = { ...client, scopes: ['read', 'browser:read'] }, read = await api.call('blackice_browser_read', { requestId: 'filter-status', action: 'protection' }, reader), status = await waitJob(api, read.jobId, reader);
  assert.equal(status.status, 'succeeded'); assert.equal(JSON.parse(status.result.text.text).enabled, true); assert.deepEqual(status.effects, { possible: false, confirmed: false });
  await assert.rejects(api.call('blackice_browser_action', { requestId: 'missing-write', action: 'protection', operation: 'global', enabled: false }, reader), { code: 'DIRECT_SCOPE_REQUIRED' });
});

test('direct browser bridge rejects malformed fills, normalizes value-only fills and preserves empty clears', async t => {
  const { api, calls } = await fixture(t);
  const target = { action: 'fill', browser: 'relay', tabId: 'one', ref: 'name-field' };
  for (const [index, payload] of [{}, { value: 9 }, { value: null }, { text: '', value: 'Sample Operator' }, { text: 'Intended Operator', value: 'Different Operator' }, { text: null }, { text: 0 }, { text: false }, { text: [] }, { text: {} }].entries()) {
    await assert.rejects(api.call('blackice_browser_action', { requestId: 'invalid-fill-' + index, ...target, ...payload }, client), { code: 'DIRECT_REQUEST_INVALID' });
  }
  assert.deepEqual(calls, []); assert.equal((await api.listJobs(client)).total, 0);
  const aliasedRequest = { requestId: 'valid-value-fill', ...target, value: 'Sample Operator' };
  const aliased = await api.call('blackice_browser_action', aliasedRequest, client);
  const aliasedResult = await waitJob(api, aliased.jobId);
  assert.equal(aliasedResult.status, 'succeeded');
  assert.deepEqual(calls, [{ ...target, text: 'Sample Operator' }]);
  const replay = await api.call('blackice_browser_action', aliasedRequest, client);
  assert.equal(replay.existing, true); assert.equal(replay.jobId, aliased.jobId);
  assert.equal(calls.length, 1, 'Replaying the original durable request must not dispatch another fill.');
  const observed=await api.call('blackice_browser_read',{requestId:'after-value-fill',action:'snapshot',tabId:'one'},client);
  const fresh=await waitJob(api,observed.jobId);
  assert.equal(fresh.status,'succeeded',JSON.stringify(fresh));
  const token=JSON.parse(fresh.result.text.text).observationReceipt;
  assert.match(token,/^obs-[a-f0-9-]{36}$/);
  const job = await api.call('blackice_browser_action', { requestId: 'intentional-empty-fill', ...target, text: '',observationReceipt:token }, client);
  const result = await waitJob(api, job.jobId);
  assert.equal(result.status, 'succeeded'); assert.deepEqual(calls, [{ ...target, text: 'Sample Operator' }, { action:'snapshot',browser:'relay',tabId:'one' }, { ...target, text: '' }]);
});

test('direct form fills, selections and hover retain complete optional guards and deduplicate execution', async t => {
  const { api, calls } = await fixture(t);
  const guard = { tabId: 'one', expectedUrl: 'https://example.test/', expectedDocumentId: 'one:1' };
  let mutationSeen=false;
  for (const action of ['fill', 'select', 'hover']) {
    const args = { requestId: `guarded-${action}`, ...guard, action, ref: 'observed-control', ...(action === 'fill' ? { text: 'Owned draft' } : action === 'select' ? { value: 'available-option' } : {}) };
    if(mutationSeen){
      const observation=await api.call('blackice_browser_read',{requestId:'reobserve-'+action,action:'snapshot',tabId:'one'},client);
      const observed=await waitJob(api,observation.jobId);
      assert.equal(observed.status,'succeeded',JSON.stringify(observed));
      args.observationReceipt=JSON.parse(observed.result.text.text).observationReceipt;
      assert.match(args.observationReceipt,/^obs-[a-f0-9-]{36}$/);
    }
    const job = await api.call('blackice_browser_action', args, client), done = await waitJob(api, job.jobId);
    assert.equal(done.status, 'succeeded', JSON.stringify(done));
    assert.deepEqual(calls.at(-1), { ...Object.fromEntries(Object.entries(args).filter(([key]) => !['requestId','observationReceipt'].includes(key))), browser: 'relay' });
    mutationSeen=true;
    const count = calls.length, repeated = await api.call('blackice_browser_action', args, client);
    assert.equal(repeated.jobId, job.jobId); assert.equal(repeated.existing, true); assert.equal(calls.length, count);
    for (const [index, missing] of ['expectedUrl', 'expectedDocumentId'].entries()) {
      const incomplete = { ...args, requestId: `incomplete-${action}-${index}` }; delete incomplete[missing];
      await assert.rejects(api.call('blackice_browser_action', incomplete, client), { code: 'DIRECT_REQUEST_INVALID' });
    }
  }
  assert.equal(calls.length, 5);
  assert.equal((await api.listJobs(client)).total, 5, 'Incomplete guards never create durable jobs; two fresh observations are counted.');
  await assert.rejects(api.call('blackice_browser_action', { requestId: 'guarded-foreign', action: 'fill', ...guard, tabId: 'other', ref: 'observed-control', text: 'Owned draft' }, client), { code: 'BROWSER_TAB_OWNERSHIP' });
  await assert.rejects(api.call('blackice_browser_action', { requestId: 'guarded-no-write', action: 'fill', ...guard, ref: 'observed-control', text: 'Owned draft' }, { ...client, scopes: ['read', 'browser:read'] }), { code: 'DIRECT_SCOPE_REQUIRED' });
  assert.equal(calls.length, 5);
});

test('an exact direct dialog decision resolves the pending interaction without replaying its original click or storing prompt text', async t => {
  const { api, directory, calls } = await fixture(t, { pending: { ...interaction }, inspect: true });
  const blocked = await api.call('blackice_browser_action', { requestId: 'original-click', action: 'click', tabId: 'one', ref: 'observed' }, client), waiting = await waitJob(api, blocked.jobId);
  assert.equal(waiting.status, 'awaiting_input'); assert.equal(calls.length, 0);
  const promptText = 'private-prompt-fixture-812', args = { requestId: 'resolve-prompt', action: 'interaction', tabId: 'one', interactionId, expectedUrl: interaction.url, expectedDocumentId: interaction.documentId, decision: 'accept', promptText };
  const resolution = await api.call('blackice_browser_action', args, client), done = await waitJob(api, resolution.jobId);
  assert.equal(done.status, 'succeeded', JSON.stringify(done)); assert.equal(calls[0].promptText, promptText); assert.equal(calls.length, 1);
  const result = JSON.parse(done.result.text.text); assert.deepEqual(result.receipt, { replayed: false, decision: 'accept', interactionId });
  assert.doesNotMatch(JSON.stringify(done), new RegExp(promptText)); assert.doesNotMatch(readSavedDirectJobBytes(api.jobs.databaseFile,resolution.jobId), new RegExp(promptText));
  assert.equal((await api.call('blackice_browser_action', args, client)).existing, true); assert.equal(calls.length, 1);
  const original = await api.getJob(blocked.jobId, client);
  assert.equal(original.status, 'interrupted');
  assert.equal(original.settled, true);
  assert.equal(original.interaction, null);
  assert.equal(original.resolvedByJobId, resolution.jobId);
  assert.equal(original.error.code, 'DIRECT_REINSPECT_REQUIRED');
  assert.deepEqual(original.effects, {possible:false,confirmed:false});
  const replay = await api.call('blackice_browser_action', {requestId:'original-click',action:'click',tabId:'one',ref:'observed'}, client);
  assert.equal(replay.existing, true);
  assert.equal(replay.jobId, blocked.jobId);
  assert.deepEqual(calls.map(call=>call.action), ['interaction']);
});

test('new direct actions reject malformed fields and foreign or caller targets before admission', async t => {
  const { api, calls } = await fixture(t);
  const invalid = [
    { action: 'interaction', tabId: 'one', interactionId, decision: 'accept' },
    { action: 'interaction', tabId: 'one', interactionId, expectedUrl: interaction.url, expectedDocumentId: interaction.documentId, decision: 'dismiss', promptText: 'unexpected' },
    { action: 'folder_create', name: ' ' }, { action: 'folder_rename', name: 'Missing folder' },
    { action: 'protection', operation: 'global' }, { action: 'protection', operation: 'site', enabled: false },
    { action: 'protection', operation: 'refresh', enabled: true }, { action: 'click', tabId: 'one', ref: 'observed', promptText: 'irrelevant' },
  ];
  for (const [index, args] of invalid.entries()) await assert.rejects(api.call('blackice_browser_action', { requestId: `invalid-${index}`, ...args }, client), { code: 'DIRECT_REQUEST_INVALID' });
  await assert.rejects(api.call('blackice_browser_action', { requestId: 'foreign-folder', action: 'folder_close', folderId: 'other' }, client), { code: 'BROWSER_TAB_OWNERSHIP' });
  await assert.rejects(api.call('blackice_browser_action', { requestId: 'caller-folder', action: 'folder_close', folderId: 'calling' }, client), { code: 'BROWSER_HUMAN_CHAT_RESERVED' });
  await assert.rejects(api.call('blackice_browser_read', { requestId: 'read-mutation', action: 'protection', operation: 'global', enabled: true }, client), { code: 'DIRECT_REQUEST_INVALID' });
  assert.equal((await api.listJobs(client)).total, 0); assert.deepEqual(calls, []);
});
