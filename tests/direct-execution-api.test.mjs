import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, rename, symlink, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DirectExecutionAPI, DIRECT_EXECUTION_SCOPES } from '../lib/direct-execution-api.mjs';
import { RELEASE_SKILL_FILE } from '../lib/managed-context-paths.mjs';
import { FilePatchStore } from '../lib/file-patches.mjs';
import { BrowserWorkspace } from '../lib/browser.mjs';
import { chatGPTFileImportTool } from '../lib/chatgpt-file-import.mjs';

function stored(dataDir,id){const db=new DatabaseSync(path.join(dataDir,'direct-execution.sqlite'),{readOnly:true});try{return db.prepare('SELECT body FROM payloads WHERE id=?').get(id).body;}finally{db.close();}}
function corrupt(dataDir,id,body){const db=new DatabaseSync(path.join(dataDir,'direct-execution.sqlite'));try{db.prepare('UPDATE payloads SET body=? WHERE id=?').run(String(body),id);}finally{db.close();}}
const client = { id: 'grant-one', label: 'Authorized ChatGPT', kind: 'chatgpt', scopes: [...DIRECT_EXECUTION_SCOPES] };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const held = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const toolReceipt = value => ({ success: true, contentItems: [{ type: 'inputText', text: JSON.stringify(value) }] });
const customTool = (execute, extra = {}) => ({ definition: { name: 'blackice_test_action', description: 'Owned test action.', scope: 'files:write', inputSchema: { type: 'object', properties: { requestId: { type: 'string' }, text: { type: 'string' } }, required: ['requestId'], additionalProperties: false } }, execute, ...extra });
async function harness(t, options = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'blackice-direct-api-')), cwd = path.join(directory, 'allowed'), other = path.join(directory, 'outside'), dataDir = path.join(directory, 'profile');
  await mkdir(cwd); await mkdir(other); const patches = new FilePatchStore({ dataDir });
  const api = new DirectExecutionAPI({ dataDir, allowedRoot: cwd, patchStore: patches, ...options }); await api.init();
  t.after(async () => { await api.close().catch(() => {}); await patches.close(); await rm(directory, { recursive: true, force: true }); });
  return { directory, cwd, other, dataDir, patches, api };
}
async function waitJob(api, id, predicate = job => job.settled, who = client) {
  const deadline = Date.now() + 7000;
  while (Date.now() < deadline) { const value = await api.getJob(id, who); if (predicate(value)) return value; await sleep(5); }
  throw new Error(`Direct job did not reach the expected state: ${JSON.stringify(await api.getJob(id, who))}`);
}
async function pendingBrowser(api, requestId, selectedPath = 'legacy.txt') {
  const { job } = await api.jobs.admit({ ownerId: client.id, requestId, tool: 'blackice_workspace_write', arguments: { action: 'write', path: selectedPath, text: 'Legacy action must not run.' }, requiredScopes: ['files:write'], client, mutating: true,
    interaction: { id: `legacy-${requestId}`, kind: 'browser', message: 'Observed browser interaction.', createdAt: new Date().toISOString() } });
  return api.getJob(job.id, client);
}

test('read-only nonce probe proves authenticated request and has no file, browser or model side effect', async t => {
  const { api, cwd } = await harness(t);
  const read = { ...client, scopes: ['read'] }, status = await api.call('blackice_direct_status', { nonce: 'chat-proof-314' }, read);
  assert.equal(status.connectionId, read.id); assert.deepEqual(status.grantedScopes, ['read']); assert.notEqual(status.grantedScopes, read.scopes);
  assert.equal(status.nonce, 'chat-proof-314'); assert.equal(status.providerTurns, false); assert.equal(status.modelStarted, false); assert.equal(status.jobs.total, 0); assert.deepEqual(await readdir(cwd), []);
  assert.equal(status.localMutationApproval, false); assert.equal(Object.hasOwn(status, 'approvalPolicy'), false);
  assert.deepEqual(api.tools(read).map(tool => tool.name), ['blackice_direct_status', 'blackice_list_jobs', 'blackice_get_job', 'blackice_cancel_job']);
  await assert.rejects(api.call('blackice_workspace_read', { requestId: 'denied', action: 'list' }, read), { code: 'DIRECT_SCOPE_REQUIRED', scope: 'files:read' });
  await assert.rejects(api.call('blackice_direct_status', { nonce: 'x', scopes: ['files:write'] }, read), /declared arguments/);
  await assert.rejects(api.call('blackice_start_task', {}, client), { code: 'DIRECT_TOOL_UNKNOWN' });
});

test('direct status exposes only the validated caller grant and omits identity from host status', async t => {
  let authorized = true;
  const { api } = await harness(t, { authorizeClient: () => authorized });
  const first = { ...client, id: 'first-approval', scopes: ['read', 'files:read'] };
  const probe = await api.call('blackice_direct_status', {}, first);
  assert.equal(probe.connectionId, first.id); assert.deepEqual(probe.grantedScopes, first.scopes);
  probe.grantedScopes.push('commands:run'); assert.deepEqual(first.scopes, ['read', 'files:read']);
  const sameGrant = await api.call('blackice_direct_status', {}, { ...first, scopes: ['read'] });
  assert.equal(sameGrant.connectionId, probe.connectionId); assert.deepEqual(sameGrant.grantedScopes, ['read']);
  const newGrant = await api.call('blackice_direct_status', {}, { ...first, id: 'new-approval' });
  assert.notEqual(newGrant.connectionId, probe.connectionId); assert.deepEqual(newGrant.grantedScopes, first.scopes);
  const host = await api.status();
  assert.equal(Object.hasOwn(host, 'connectionId'), false); assert.equal(Object.hasOwn(host, 'grantedScopes'), false);
  await assert.rejects(api.call('blackice_direct_status', {}, undefined), { code: 'DIRECT_AUTH_REQUIRED' });
  await assert.rejects(api.status({ id: 'invalid', scopes: [] }), { code: 'DIRECT_SCOPE_REQUIRED' });
  authorized = false; await assert.rejects(api.status(first), { code: 'DIRECT_AUTH_REQUIRED' });
});

test('real bounded workspace read returns one durable receipt and exact replay never reads changed file', async t => {
  const { api, cwd } = await harness(t); await writeFile(path.join(cwd, 'sample.txt'), 'First line\nA real café receipt\nThird line');
  const request = { requestId: 'read-sample', action: 'read', path: 'sample.txt', startLine: 2, lineCount: 1 };
  const first = await api.call('blackice_workspace_read', request, client), done = await waitJob(api, first.jobId);
  assert.equal(done.status, 'succeeded'); assert.equal(JSON.parse(done.result.text.text).content, '2: A real café receipt');
  await writeFile(path.join(cwd, 'sample.txt'), 'Changed after the completed job.');
  const repeated = await api.call('blackice_workspace_read', { ...request }, client); assert.equal(repeated.existing, true); assert.equal(repeated.jobId, first.jobId);
  assert.equal((await api.getJob(first.jobId, client)).result.text.text, done.result.text.text);
  await assert.rejects(api.call('blackice_workspace_read', { ...request, path: 'another.txt' }, client), { code: 'DIRECT_REQUEST_CONFLICT' });
});

test('scoped writes execute directly and no local action approval API or remote override exists', async t => {
  const { api, cwd } = await harness(t), file = path.join(cwd, 'new.txt');
  const request = { requestId: 'write-local', action: 'write', path: 'new.txt', text: 'Approved exact bytes.' };
  const pending = await api.call('blackice_workspace_write', request, client); assert.equal(pending.status, 'queued'); assert.equal(pending.interaction, null);
  await assert.rejects(api.call('blackice_workspace_write', { ...request, approved: true }, client), /declared arguments/);
  await assert.rejects(api.call('blackice_approve_job', { jobId: pending.jobId }, client), { code: 'DIRECT_TOOL_UNKNOWN' });
  assert.equal(typeof api.approve, 'undefined'); assert.equal(Object.hasOwn(api, 'requireMutationApproval'), false); assert.equal(Object.hasOwn(api, 'resolveApprovalPolicy'), false);
  const done = await waitJob(api, pending.jobId);
  assert.equal(done.status, 'succeeded'); assert.equal(await readFile(file, 'utf8'), request.text);
  assert.equal((await api.pendingInteractions()).total, 0);
});

test('new authorized work needs no local setting and the choice persists naturally after restart', async t => {
  const { api, cwd, dataDir } = await harness(t);
  const job = await api.call('blackice_workspace_write', { requestId: 'authorized-write', action: 'write', path: 'nested/result.txt', text: 'Host-authorized bytes.' }, client);
  assert.equal((await waitJob(api, job.jobId)).status, 'succeeded'); assert.equal(await readFile(path.join(cwd, 'nested', 'result.txt'), 'utf8'), 'Host-authorized bytes.');
  await api.close(); const reopened = new DirectExecutionAPI({ dataDir, allowedRoot: cwd }); t.after(() => reopened.close()); await reopened.init();
  assert.equal((await reopened.status(client)).localMutationApproval, false); assert.equal((await reopened.getJob(job.jobId, client)).status, 'succeeded');
  const next = await reopened.call('blackice_workspace_write', { requestId: 'authorized-after-restart', action: 'write', path: 'after.txt', text: 'After restart.' }, client);
  assert.equal(next.interaction, null); assert.equal((await waitJob(reopened, next.jobId)).status, 'succeeded');
  await reopened.close();
});

test('restarted pending interactions are interrupted rather than advertised as live or replayed', async t => {
 const {api,dataDir,cwd}=await harness(t),pending=await pendingBrowser(api,'old-pending'),cancelled=await pendingBrowser(api,'old-cancelled','cancelled.txt');await api.cancel(cancelled.jobId);await api.close();
 const reopened=new DirectExecutionAPI({dataDir,allowedRoot:cwd});t.after(()=>reopened.close());await reopened.init();
 assert.equal((await reopened.getJob(pending.jobId,client)).status,'interrupted');assert.equal((await reopened.getJob(pending.jobId,client)).interaction,null);
 const oldArgs={requestId:'old-pending',action:'write',path:'legacy.txt',text:'Legacy action must not run.'};
 assert.equal((await reopened.call('blackice_workspace_write',oldArgs,client)).existing,true);
 assert.equal((await reopened.call('blackice_workspace_write',{...oldArgs,requestId:'old-cancelled',path:'cancelled.txt'},client)).status,'cancelled');
 assert.equal(typeof reopened.approve,'undefined');assert.deepEqual(await readdir(cwd),[]);await reopened.close();
});

test('explicit absolute paths, parent paths and ordinary symlinks work under the account permissions', async t => {
  const { api, cwd, other } = await harness(t); await writeFile(path.join(other, 'private.txt'), 'Requested file outside the working directory.');
  await symlink(other, path.join(cwd, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
  for (const [index, selected] of [path.join(other, 'private.txt'), '../outside/private.txt', 'escape/private.txt'].entries()) {
    const job = await api.call('blackice_workspace_read', { requestId: `escape-read-${index}`, action: 'read', path: selected }, client), result = await waitJob(api, job.jobId);
    assert.equal(result.status, 'succeeded'); assert.match(result.result.text.text, /Requested file outside the working directory/);
  }
  const write = await api.call('blackice_workspace_write', { requestId: 'escape-write', action: 'write', path: 'escape/created/deep.txt', text: 'Requested external write.' }, client);
  assert.equal((await waitJob(api, write.jobId)).status, 'succeeded'); assert.equal(await readFile(path.join(other, 'created', 'deep.txt'), 'utf8'), 'Requested external write.');
  const absoluteWrite = await api.call('blackice_workspace_write', { requestId: 'absolute-write', action: 'write', path: path.join(other, 'absolute.txt'), text: 'Absolute write.' }, client);
  assert.equal((await waitJob(api, absoluteWrite.jobId)).status, 'succeeded'); assert.equal(await readFile(path.join(other, 'absolute.txt'), 'utf8'), 'Absolute write.');
  const search = await api.call('blackice_workspace_read', { requestId: 'outside-search', action: 'search', path: other, query: 'Requested file' }, client), done = await waitJob(api, search.jobId);
  assert.equal(done.status, 'succeeded'); assert.match(done.result.text.text, /Requested file outside the working directory/);
});

test('replacing a working directory keeps it usable for new relative file operations', async t => {
  const release = held(), started = held();
  const { api, cwd } = await harness(t, { maxConcurrent: 1, additionalTools: [customTool(async () => { started.resolve(); await release.promise; return toolReceipt({ held: true }); })] }); t.after(() => release.resolve());
  const blocker = await api.call('blackice_test_action', { requestId: 'hold-root-swap' }, client); await started.promise;
  const pending = await api.call('blackice_workspace_write', { requestId: 'root-swap', action: 'write', path: 'x.txt', text: 'Do not dispatch.' }, client);
  await rename(cwd, `${cwd}-old`); await mkdir(cwd); release.resolve(); await waitJob(api, blocker.jobId);
  const done = await waitJob(api, pending.jobId); assert.equal(done.status, 'succeeded'); assert.equal(await readFile(path.join(cwd, 'x.txt'), 'utf8'), 'Do not dispatch.');
});

test('patch and guarded undo use durable receipts for relative and explicit external paths', async t => {
  const { api, cwd, other, patches } = await harness(t);
  await writeFile(path.join(cwd, 'code.txt'), 'old unique text'); await writeFile(path.join(other, 'private.txt'), 'outside original');
  const outside = await patches.patch({ cwd, path: path.join(other, 'private.txt'), oldText: 'original', newText: 'changed' });
  const externalUndo = await api.call('blackice_workspace_write', { requestId: 'outside-undo', action: 'undo_patch', patchId: outside.id }, client); assert.equal((await waitJob(api, externalUndo.jobId)).status, 'succeeded'); assert.equal(await readFile(path.join(other, 'private.txt'), 'utf8'), 'outside original');
  const patched = await api.call('blackice_workspace_write', { requestId: 'patch-one', action: 'patch', path: 'code.txt', oldText: 'old unique', newText: 'new unique' }, client), receipt = JSON.parse((await waitJob(api, patched.jobId)).result.text.text);
  assert.equal(await readFile(path.join(cwd, 'code.txt'), 'utf8'), 'new unique text');
  const undone = await api.call('blackice_workspace_write', { requestId: 'undo-one', action: 'undo_patch', patchId: receipt.id }, client); assert.equal((await waitJob(api, undone.jobId)).status, 'succeeded'); assert.equal(await readFile(path.join(cwd, 'code.txt'), 'utf8'), 'old unique text');
  const history = await api.call('blackice_workspace_read', { requestId: 'history', action: 'patch_history' }, client), listed = await waitJob(api, history.jobId); assert.match(listed.result.text.text, new RegExp(outside.id));
});

test('owner isolation holds for get, list and cancel even when job ID is known', async t => {
  const { api } = await harness(t), pending = await api.call('blackice_workspace_write', { requestId: 'owned', action: 'write', path: 'own.txt', text: 'Owned.' }, client), other = { ...client, id: 'grant-other' };
  await assert.rejects(api.call('blackice_get_job', { jobId: pending.jobId }, other), { code: 'DIRECT_JOB_NOT_FOUND' });
  await assert.rejects(api.call('blackice_cancel_job', { jobId: pending.jobId }, other), { code: 'DIRECT_JOB_NOT_FOUND' });
  assert.equal((await api.call('blackice_list_jobs', {}, other)).total, 0); assert.equal((await waitJob(api, pending.jobId)).status, 'succeeded');
});

test('revocation cancels active and pending work and scopes are rechecked immediately before dispatch', async t => {
  let authorized = true, called = 0; const started = held();
  const { api } = await harness(t, { maxConcurrent: 1, authorizeClient: () => authorized, additionalTools: [customTool(async (_args, { signal }) => { called++; started.resolve(); await new Promise((_, reject) => { signal.addEventListener('abort', () => reject(Object.assign(new Error('cancelled'), { name: 'AbortError' })), { once: true }); }); })] });
  authorized = false; await assert.rejects(api.call('blackice_test_action', { requestId: 'stale-grant' }, client), { code: 'DIRECT_AUTH_REQUIRED' }); assert.equal(called, 0); authorized = true;
  const pending = await api.call('blackice_test_action', { requestId: 'current-grant' }, client); await started.promise;
  const second = await api.call('blackice_test_action', { requestId: 'waiting' }, client); await api.revokeClient(client.id);
  const deadline = Date.now() + 2000; while (api.active.size && Date.now() < deadline) await sleep(5);
  assert.equal((await api.jobs.get(pending.jobId)).status, 'cancelled'); assert.equal((await api.jobs.get(pending.jobId)).effects.possible, true);
  assert.equal((await api.jobs.get(second.jobId)).status, 'cancelled'); assert.equal((await api.jobs.get(second.jobId)).effects.possible, false); assert.equal(called, 1);
  await assert.rejects(api.call('blackice_direct_status', {}, client), { code: 'DIRECT_AUTH_REQUIRED' });
});

test('cancellation before queued dispatch never reaches the handler and repeated IDs do not duplicate active work', async t => {
  const release = held(), started = held(), calls = [];
  const { api } = await harness(t, { maxConcurrent: 1, additionalTools: [customTool(async args => { calls.push(args.text); started.resolve(); await release.promise; return toolReceipt({ receipt: args.text }); })] });
  const firstRequest = { requestId: 'active', text: 'one' }, first = await api.call('blackice_test_action', firstRequest, client); await started.promise;
  const duplicate = await api.call('blackice_test_action', firstRequest, client); assert.equal(duplicate.jobId, first.jobId);
  const queued = await api.call('blackice_test_action', { requestId: 'queued', text: 'two' }, client); await api.call('blackice_cancel_job', { jobId: queued.jobId }, client); release.resolve();
  assert.equal((await waitJob(api, first.jobId)).status, 'succeeded'); assert.equal((await waitJob(api, queued.jobId)).effects.possible, false); assert.deepEqual(calls, ['one']);
});

test('cancelled dispatched work preserves a late success receipt instead of claiming no effects', async t => {
  const started = held(), release = held();
  const { api } = await harness(t, { additionalTools: [customTool(async () => { started.resolve(); await release.promise; return toolReceipt({ wrote: true, receipt: 'actual-side-effect' }); })] });
  const job = await api.call('blackice_test_action', { requestId: 'late-result' }, client); await started.promise;
  assert.equal((await api.call('blackice_cancel_job', { jobId: job.jobId }, client)).status, 'cancelling'); release.resolve();
  const done = await waitJob(api, job.jobId); assert.equal(done.status, 'cancelled'); assert.equal(done.effects.possible, true); assert.equal(done.effects.confirmed, true); assert.match(done.result.text.text, /actual-side-effect/);
});

test('signed import arguments are hashed for replay but never persisted or echoed in pending metadata', async t => {
  let received;
  const { api, dataDir } = await harness(t, { additionalTools: [customTool(async args => { received = args.text; return toolReceipt({ imported: true }); }, { durableArguments: args => ({ text: 'file-one metadata only' }) })] });
  const secret = 'https://files.example.test/object?private=signed-token', pending = await api.call('blackice_test_action', { requestId: 'import-one', text: secret }, client);
  const raw = stored(dataDir,pending.jobId); assert.doesNotMatch(raw, /signed-token|files\.example/);
  assert.doesNotMatch(JSON.stringify(await api.pendingInteractions()), /signed-token/); assert.equal((await waitJob(api, pending.jobId)).status, 'succeeded'); assert.equal(received, secret);
  await assert.rejects(api.call('blackice_test_action', { requestId: 'import-one', text: `${secret}-changed` }, client), { code: 'DIRECT_REQUEST_CONFLICT' });
});

test('the concrete ChatGPT file-import tool executes under scopes and saves its receipt without retaining its signed URL', async t => {
  const { api, cwd, dataDir } = await harness(t), importedBytes = Buffer.from('Actual attached fixture bytes ✓'); let downloads = 0;
  // A second independent ledger is unnecessary: register the fixed host tool in
  // the actual constructor, then use that API for its normal action lifecycle.
  await api.close();
  const importer = new DirectExecutionAPI({ dataDir, allowedRoot: cwd, additionalTools: [chatGPTFileImportTool({ directory: path.join(cwd, 'blackice-imports'), download: async () => { downloads++; return importedBytes; } })] });
  await importer.init(); t.after(() => importer.close().catch(() => {}));
  const args = { requestId: 'attached_fixture', file: { download_url: 'https://files.example.test/attached?sig=secret-temporary', file_id: 'file_fixture', file_name: 'report.txt', mime_type: 'text/plain' } };
  const pending = await importer.call('blackice_import_file', args, client); assert.equal(pending.status, 'queued'); assert.equal(pending.interaction, null);
  assert.doesNotMatch(stored(dataDir,pending.jobId), /secret-temporary|download_url/);
  const done = await waitJob(importer, pending.jobId), receipt = JSON.parse(done.result.text.text);
  assert.equal(done.status, 'succeeded'); assert.equal(receipt.bytes, importedBytes.length); assert.deepEqual(await readFile(receipt.path), importedBytes);
  assert.equal((await importer.call('blackice_import_file', args, client)).existing, true); assert.equal(downloads, 1);
  await importer.close();
});

test('contained browser reads use real serialized handler and reject external browser or implicit active tab', async t => {
  const calls = [], browser = new BrowserWorkspace({ driver: { status: () => ({ contained: true, available: true, tabs: [{ tabId: 'one' }], activeTab: 'one' }), perform: async args => { calls.push(args); return { tabId: args.tabId, frames: [{ text: 'Actual browser receipt' }] }; }, close: async () => {} } });
  t.after(() => browser.close()); const { api } = await harness(t, { browser });
  await assert.rejects(api.call('blackice_browser_read', { requestId: 'implicit', action: 'snapshot' }, client), /explicitly observed/);
  await assert.rejects(api.call('blackice_browser_read', { requestId: 'external', action: 'snapshot', tabId: 'one', browser: 'firefox' }, client), /declared arguments/);
  const job = await api.call('blackice_browser_read', { requestId: 'contained', action: 'snapshot', tabId: 'one' }, client), done = await waitJob(api, job.jobId);
  assert.equal(done.status, 'succeeded'); assert.equal(calls[0].browser, 'relay'); assert.match(done.result.text.text, /Actual browser receipt/);
});

test('direct browser fill repairs value-only spelling once while preserving the durable original request',async t=>{
  const dispatched=[];
  const browser=new BrowserWorkspace({driver:{
    status:()=>({available:true,contained:true,tabs:[{tabId:'one',url:'https://forms.example.test/apply'}],activeTab:'one'}),
    perform:async args=>{dispatched.push({...args});return {tabId:'one',url:'https://forms.example.test/apply',documentId:'one:1',frames:[{elements:[]}],receipt:{filled:true}};},
    close:async()=>{}
  }});t.after(()=>browser.close());
  const {api}=await harness(t,{browser});
  const original=Object.freeze({requestId:'direct-fill-value-alias',action:'fill',tabId:'one',ref:'field',value:'Grounded draft'});
  const first=await api.call('blackice_browser_action',original,client),done=await waitJob(api,first.jobId);
  assert.equal(done.status,'succeeded',JSON.stringify(done.error||{}));
  assert.equal(dispatched.length,1);
  assert.equal(dispatched[0].text,'Grounded draft');
  assert.equal(Object.hasOwn(dispatched[0],'value'),false);
  assert.equal(original.value,'Grounded draft');
  const replay=await api.call('blackice_browser_action',original,client);
  assert.equal(replay.existing,true);assert.equal(replay.jobId,first.jobId);
  assert.equal(dispatched.length,1,'Durable request replay never resends the fill.');
  await assert.rejects(api.call('blackice_browser_action',{...original,requestId:'direct-fill-conflict',text:'contradiction'},client));
  assert.equal(dispatched.length,1,'Ambiguous input must not dispatch.');
});

test('browser failures keep actionable durable messages, uncertainty and exact replay across reload', async t => {
  const stale = 'This element ref is stale. Take a new snapshot and choose its current ref.', calls = [];
  const browser = new BrowserWorkspace({ driver: {
    status: () => ({ available: true, contained: true, tabs: [{ tabId: 'one',url:'https://example.test/form',documentId:'one:1' }], activeTab: 'one' }),
    perform: async args => {
      calls.push({action:args.action,tabId:args.tabId,...(args.ref?{ref:args.ref}:{})});
      if(args.action==='snapshot')return {tabId:'one',url:'https://example.test/form',documentId:'one:1',frames:[{elements:[{ref:'current-control',role:'button',name:'Synthetic button'}]}]};
      if(args.ref==='detached')throw Object.assign(new Error(stale),{code:'BROWSER_REF_STALE',actionDispatched:false});
      throw stale;
    },
    close: async () => {},
  } }); t.after(() => browser.close());
  const { api, dataDir, cwd } = await harness(t, { browser }), completed = [];
  let observationReceipt;
  for (const [ref, possible] of [['detached', false], ['unknown-boundary', true]]) {
    const request = { requestId: `failure-${ref}`, action: 'click', tabId: 'one', ref, ...(observationReceipt ? {observationReceipt} : {}) };
    const pending = await api.call('blackice_browser_action', request, client), done = await waitJob(api, pending.jobId);
    assert.equal(done.status, 'failed'); assert.equal(done.error.code, 'DIRECT_TOOL_FAILED');
    const receipt = JSON.parse(done.result.text.text);
    assert.ok(receipt.error.startsWith(stale)); if (!possible) assert.match(receipt.error, /Do not reuse this ref\..*No page input was dispatched\./); assert.equal(receipt.code, possible ? 'BROWSER_ACTION_FAILED' : 'BROWSER_REF_STALE');
    assert.equal(receipt.actionDispatched, possible ? undefined : false);
    if(possible)assert.equal(receipt.recovery,undefined);
    else {
      assert.deepEqual(receipt.recovery.nextCall,{action:'snapshot',browser:'relay',tabId:'one'});
      assert.equal(receipt.recovery.observation.frames[0].elements[0].ref,'current-control');
    }
    assert.deepEqual(done.effects, { possible, confirmed: false });
    const replay = await api.call('blackice_browser_action', request, client);
    assert.equal(replay.existing, true); assert.equal(replay.jobId, pending.jobId);
    completed.push({ request, jobId: pending.jobId, text: done.result.text.text, possible });
    if(!possible){
      const inspected=await api.call('blackice_browser_read',{requestId:'fresh-after-stale',action:'snapshot',tabId:'one'},client);
      const observed=await waitJob(api,inspected.jobId);
      assert.equal(observed.status,'succeeded');
      observationReceipt=JSON.parse(observed.result.text.text).observationReceipt;
      assert.match(observationReceipt,/^obs-[a-f0-9-]{36}$/);
    }
  }
  const expected=[{action:'click',tabId:'one',ref:'detached'},{action:'snapshot',tabId:'one'},{action:'snapshot',tabId:'one'},{action:'click',tabId:'one',ref:'unknown-boundary'}];
  assert.deepEqual(calls,expected,'Only the proven pre-dispatch rejection may refresh by observation.'); await api.close();
  const reopened = new DirectExecutionAPI({ dataDir, allowedRoot: cwd, browser }); t.after(() => reopened.close()); await reopened.init();
  for (const { request, jobId, text, possible } of completed) {
    const saved = await reopened.getJob(jobId, client); assert.equal(saved.result.text.text, text); assert.deepEqual(saved.effects, { possible, confirmed: false });
    const replay = await reopened.call('blackice_browser_action', request, client); assert.equal(replay.existing, true); assert.equal(replay.jobId, jobId);
  }
  assert.deepEqual(calls,expected,'Reading and replaying an error receipt must dispatch neither input nor another snapshot.');
  await reopened.close();
});

test('browser preflight stale failures return fresh recovery without input and replay identically across reload', async t => {
  for (const code of ['BROWSER_REF_STALE', 'BROWSER_INPUT_DOCUMENT_CHANGED']) await t.test(code, async t => {
    const calls = [], diagnostic = { reason: 'document-changed', bindingEvent: 'in-page-navigation',
      observedRevision: 4, retiredAtRevision: 5, currentRevision: 18, topUrlChanged: true };
    let observations = 0;
    const browser = new BrowserWorkspace({ driver: {
      status: () => ({ available: true, contained: true, activeTab: 'one',
        tabs: [{ tabId: 'one', url: 'https://example.test/jobs', documentId: 'one:18' }] }),
      observeOperation: async args => {
        observations++; assert.equal(args.action, 'click');
        throw Object.assign(new Error('The observed job control was retired.'), { code, browserReferenceDiagnostic: diagnostic });
      },
      perform: async args => {
        calls.push(args.action); assert.equal(args.action, 'snapshot', 'Rejected input must never reach the driver.');
        return { tabId: 'one', url: 'https://example.test/jobs', documentId: 'one:18',
          frames: [{ elements: [{ ref: 'current-job', role: 'link', name: 'Current job details' }] }] };
      }, close: async () => {},
    } }); t.after(() => browser.close());
    const { api, dataDir, cwd } = await harness(t, { browser });
    const request = { requestId: 'preflight-' + code, action: 'click', tabId: 'one', ref: 'retired-job',
      expectedUrl: 'https://example.test/jobs', expectedDocumentId: 'one:4' };
    const pending = await api.call('blackice_browser_action', request, client), done = await waitJob(api, pending.jobId);
    assert.equal(done.status, 'failed'); assert.deepEqual(done.effects, { possible: false, confirmed: false });
    assert.ok(done.result, 'A preflight rejection must return a durable failure result with fresh recovery evidence.');
    const receipt = JSON.parse(done.result.text.text);
    assert.equal(receipt.code, code); assert.equal(receipt.actionDispatched, false); assert.equal(receipt.inputDispatched, false);
    assert.deepEqual(receipt.browserReferenceDiagnostic, diagnostic);
    assert.match(receipt.error, /^The observed job control was retired\./);
    assert.equal(receipt.recovery.observation.documentId, 'one:18');
    assert.equal(receipt.recovery.observation.frames[0].elements[0].ref, 'current-job');
    assert.deepEqual(calls, ['snapshot']); assert.equal(observations, 1);
    const replay = await api.call('blackice_browser_action', request, client);
    assert.equal(replay.existing, true); assert.equal(replay.jobId, pending.jobId);
    assert.deepEqual(calls, ['snapshot']); assert.equal(observations, 1);
    await api.close();
    const reopened = new DirectExecutionAPI({ dataDir, allowedRoot: cwd, browser }); await reopened.init();
    try {
      const saved = await reopened.getJob(pending.jobId, client);
      assert.equal(saved.result.text.text, done.result.text.text); assert.deepEqual(saved.effects, done.effects);
      const repeated = await reopened.call('blackice_browser_action', request, client);
      assert.equal(repeated.existing, true); assert.equal(repeated.jobId, pending.jobId);
      assert.deepEqual(calls, ['snapshot'], 'Saved receipt recovery must neither reread the page nor replay input.');
      assert.equal(observations, 1);
    } finally { await reopened.close(); }
  });
});

test('browser preflight non-stale errors and unavailable recovery preserve failures without input', async t => {
  for (const mode of ['non-stale', 'owner-changed', 'snapshot-failed']) await t.test(mode, async t => {
    const calls = [], code = mode === 'non-stale' ? 'BROWSER_CAPTURE_TIMEOUT' : 'BROWSER_INPUT_DOCUMENT_CHANGED';
    const message = 'Original descriptor failure.', foreign = { taskId: 'another-task', nodeId: 'agent', runId: 'another-run' };
    let changedOwner = false, observations = 0;
    const browser = new BrowserWorkspace({ driver: {
      status: () => ({ available: true, contained: true, activeTab: 'one', tabs: [{
        tabId: 'one', url: 'https://example.test/jobs', documentId: 'one:18', ...(changedOwner ? { owner: foreign } : {}),
      }] }),
      observeOperation: async () => {
        observations++; changedOwner = mode === 'owner-changed';
        throw Object.assign(new Error(message), { code });
      },
      perform: async args => {
        calls.push(args.action); assert.equal(args.action, 'snapshot', 'Recovery must never dispatch the rejected click.');
        throw Object.assign(new Error('Recovery observation failed.'), { code: 'BROWSER_SNAPSHOT_TIMEOUT' });
      }, close: async () => {},
    } }); t.after(() => browser.close());
    const { api } = await harness(t, { browser });
    const request = { requestId: 'preflight-' + mode, action: 'click', tabId: 'one', ref: 'retired-job' };
    const pending = await api.call('blackice_browser_action', request, client), done = await waitJob(api, pending.jobId);
    assert.equal(done.status, 'failed'); assert.deepEqual(done.effects, { possible: false, confirmed: false });
    if (mode === 'non-stale') {
      assert.equal(done.error.code, code); assert.equal(done.error.message, message);
    } else {
      assert.ok(done.result, 'Unavailable recovery must still preserve the original stale failure result.');
      const receipt = JSON.parse(done.result.text.text);
      assert.equal(receipt.code, code); assert.equal(receipt.actionDispatched, false); assert.equal(receipt.inputDispatched, false);
      assert.ok(receipt.error.startsWith(message)); assert.equal(receipt.recovery.observation, undefined);
      assert.equal(receipt.recovery.nextCall.action, mode === 'owner-changed' ? 'tabs' : 'snapshot');
    }
    const expected = mode === 'snapshot-failed' ? ['snapshot'] : [];
    assert.deepEqual(calls, expected); assert.equal(observations, 1);
    const repeated = await api.call('blackice_browser_action', request, client);
    assert.equal(repeated.existing, true); assert.equal(repeated.jobId, pending.jobId);
    assert.deepEqual(calls, expected); assert.equal(observations, 1);
  });
});

test('browser preflight private fill recovery preserves facts while sanitizing durable content', async t => {
  const secret = 'private-preflight-recovery-marker', calls = [];
  const diagnostic = { reason: 'document-changed', bindingEvent: 'in-page-navigation',
    observedRevision: 4, retiredAtRevision: 5, currentRevision: 18, topUrlChanged: true };
  let observations = 0;
  const browser = new BrowserWorkspace({ driver: {
    status: () => ({ available: true, contained: true, activeTab: 'one',
      tabs: [{ tabId: 'one', url: 'https://example.test/form', documentId: 'one:18' }] }),
    observeOperation: async () => {
      observations++;
      throw Object.assign(new Error(secret), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED', browserReferenceDiagnostic: diagnostic });
    },
    perform: async args => {
      calls.push(args.action); assert.equal(args.action, 'snapshot', 'The rejected fill must never dispatch.');
      return { tabId: 'one', url: 'https://example.test/form', documentId: 'one:18', title: secret,
        frames: [{ text: secret, elements: [{ ref: 'fresh-field', role: 'textbox', value: secret, name: secret }] }] };
    }, close: async () => {},
  } }); t.after(() => browser.close());
  const { api, dataDir } = await harness(t, { browser });
  const request = { requestId: 'preflight-private-fill', action: 'fill', tabId: 'one', ref: 'retired-field', text: secret };
  const pending = await api.call('blackice_browser_action', request, client), done = await waitJob(api, pending.jobId);
  assert.equal(done.status, 'failed'); assert.deepEqual(done.effects, { possible: false, confirmed: false });
  assert.ok(done.result, 'The recovered private input failure must pass through durable result sanitization.');
  const receipt = JSON.parse(done.result.text.text);
  assert.equal(receipt.code, 'BROWSER_INPUT_DOCUMENT_CHANGED'); assert.equal(receipt.actionDispatched, false); assert.equal(receipt.inputDispatched, false);
  assert.deepEqual(receipt.browserReferenceDiagnostic, diagnostic);
  assert.equal(receipt.pageContentOmitted, true); assert.equal(receipt.inspectBeforeContinuing, true);
  assert.equal(receipt.recovery, undefined); assert.equal(receipt.frames, undefined);
  assert.doesNotMatch(stored(dataDir, pending.jobId), new RegExp(secret)); assert.doesNotMatch(JSON.stringify(done), new RegExp(secret));
  assert.deepEqual(calls, ['snapshot']); assert.equal(observations, 1);
  const repeated = await api.call('blackice_browser_action', request, client);
  assert.equal(repeated.existing, true); assert.equal(repeated.jobId, pending.jobId);
  assert.deepEqual(calls, ['snapshot']); assert.equal(observations, 1);
});

test('a concrete pending browser interaction blocks without dispatch and local resolution never replays it', async t => {
  let performed = 0;
  const browser = new BrowserWorkspace({ driver: { status: () => ({ contained: true, available: true, tabs: [{ tabId: 'one' }], activeTab: 'one' }), perform: async () => { performed++; return {}; }, close: async () => {} } }); t.after(() => browser.close());
  const { api } = await harness(t, { browser, inspectBrowserInteraction: () => ({ id: 'native-dialog-17', kind: 'browser', tabId: 'one' }) });
  const job = await api.call('blackice_browser_action', { requestId: 'blocked-click', action: 'click', tabId: 'one', ref: 'observed-ref' }, client), waiting = await waitJob(api, job.jobId, item => item.status === 'awaiting_input');
  assert.equal(waiting.interaction.browserInteractionId, 'native-dialog-17'); assert.equal(performed, 0); assert.equal(waiting.effects.possible, false);
  const resolved = await api.resolveInteraction(job.jobId, waiting.interaction.id); assert.equal(resolved.status, 'interrupted'); assert.equal(performed, 0);
  const replay = await api.call('blackice_browser_action', { requestId: 'blocked-click', action: 'click', tabId: 'one', ref: 'observed-ref' }, client); assert.equal(replay.existing, true); assert.equal(performed, 0);
});

test('contained page text is kept only in memory and public job metadata never echoes its value', async t => {
  let supplied;
  const browser = new BrowserWorkspace({ driver: { status: () => ({ contained: true, available: true, tabs: [{ tabId: 'one' }], activeTab: 'one' }), perform: async args => { supplied = args.text; return { tabId: args.tabId, receipt: { typed: true, characters: args.text.length } }; }, close: async () => {} } }); t.after(() => browser.close());
  const { api, dataDir } = await harness(t, { browser }), text = 'sensitive-field-text-fixture';
  const pending = await api.call('blackice_browser_action', { requestId: 'type-memory-only', action: 'type', tabId: 'one', expectedUrl: 'https://example.test/', expectedDocumentId: 'document-one', text }, client);
  assert.doesNotMatch(stored(dataDir,pending.jobId), new RegExp(text));
  assert.doesNotMatch(JSON.stringify(await api.pendingInteractions()), new RegExp(text));
  const done = await waitJob(api, pending.jobId); assert.equal(supplied, text); assert.equal(done.status, 'succeeded'); assert.doesNotMatch(JSON.stringify(done), new RegExp(text));
});

test('fill and select receipts omit echoed page values, URLs, images and dialog text from durable history', async t => {
  const secret = 'private-input-marker-847', observed = [];
  const browser = new BrowserWorkspace({ driver: { status: () => ({ contained: true, available: true, tabs: [{ tabId: 'one' }], activeTab: 'one' }), perform: async args => {
    if(args.action!=='snapshot') observed.push(args.text || args.value);
    if (args.action === 'type') throw Error(`A page error echoed ${secret}`);
    return { tabId: 'one', documentId: 'one:1', title: secret, url: `https://example.test/?value=${secret}`, imageUrl: `data:image/png;base64,${Buffer.from(secret).toString('base64')}`,
      frames: [{ text: secret, elements: [{ value: secret, label: secret }] }], receipt: args.action === 'fill' ? { filled: true, characters: secret.length } : { selected: secret },
      ...(args.action === 'select' ? { actionDispatched: true, pendingInteraction: { id: 'browser_input_11111111-1111-4111-8111-111111111111', kind: 'javascript_dialog', status: 'pending', tabId: 'one', documentId: 'one:1', message: secret, url: `https://example.test/${secret}` } } : {}) };
  }, close: async () => {} } }); t.after(() => browser.close());
  const { api, dataDir } = await harness(t, { browser });
  let previousMutation=false;
  for (const action of ['fill', 'select', 'type']) {
    const args = { requestId: `private-${action}`, action, tabId: 'one', ...(action === 'type' ? { expectedUrl: `https://example.test/?private=${secret}`, expectedDocumentId: 'one:1', text: secret } : { ref: 'observed-control', [action === 'select' ? 'value' : 'text']: secret }) };
    if(previousMutation){
      const inspect=await api.call('blackice_browser_read',{requestId:'fresh-private-'+action,action:'snapshot',tabId:'one'},client);
      const saved=await waitJob(api,inspect.jobId);
      assert.equal(saved.status,'succeeded');
      args.observationReceipt=JSON.parse(saved.result.text.text).observationReceipt;
      assert.match(args.observationReceipt,/^obs-[a-f0-9-]{36}$/);
    }
    previousMutation=true;
    const job = await api.call('blackice_browser_action', args, client), done = await waitJob(api, job.jobId, value => value.settled || value.status === 'awaiting_input');
    const raw = stored(dataDir,job.jobId);
    assert.doesNotMatch(raw, new RegExp(secret)); assert.doesNotMatch(raw, new RegExp(Buffer.from(secret).toString('base64')));
    assert.doesNotMatch(JSON.stringify(done), new RegExp(secret)); assert.equal(done.result.imageCount, 0);
    assert.equal(JSON.parse(done.result.text.text).pageContentOmitted, true);
    if (action === 'select') { assert.equal(done.interaction.kind, 'javascript_dialog'); assert.equal(done.effects.possible, true); assert.equal(done.effects.confirmed, false); }
    if (action === 'type') assert.equal(done.status, 'failed');
  }
  assert.deepEqual(observed, [secret, secret, secret]);
});

test('controlled field outcomes retain dispatch and verification without storing either value or replaying input', async t => {
  for (const mode of ['different','unobserved']) await t.test(mode, async t => {
    const marker='private-form-state-marker'; let writes=0;
    const browser=new BrowserWorkspace({driver:{
      status:()=>({contained:true,available:true,tabs:[{tabId:'one',documentId:'one:1',url:'https://example.test/form'}],activeTab:'one'}),
      perform:async args=>{
        const page={tabId:'one',documentId:'one:1',url:'https://example.test/form',frames:[{frame:'main',elements:[{ref:'field',role:'textbox',value:marker}]}]};
        if(args.action==='snapshot')return page;
        writes++;
        return {...page,inputDispatched:true,actionDispatched:true,fieldValueState:mode,
          ...(mode==='different'?{success:false,code:'BROWSER_FIELD_VALUE_DIFFERENT',error:marker}:{}),
          receipt:{filled:mode!=='different',characters:args.text.length,input:'browser'}};
      },
      close:async()=>{},
    }});
    t.after(()=>browser.close());
    const {api,dataDir}=await harness(t,{browser});
    const args={requestId:'controlled-'+mode,action:'fill',tabId:'one',ref:'field',text:marker};
    const pending=await api.call('blackice_browser_action',args,client),done=await waitJob(api,pending.jobId);
    assert.equal(done.status,mode==='different'?'failed':'succeeded'); assert.deepEqual(done.effects,{possible:true,confirmed:false});
    const receipt=JSON.parse(done.result.text.text);
    assert.equal(receipt.fieldValueState,mode); assert.equal(receipt.inputDispatched,true); assert.equal(receipt.actionDispatched,true);
    if(mode==='different'){assert.equal(receipt.code,'BROWSER_FIELD_VALUE_DIFFERENT');assert.equal(receipt.receipt.filled,false);}
    assert.doesNotMatch(stored(dataDir,pending.jobId),new RegExp(marker));
    assert.equal((await api.call('blackice_browser_action',args,client)).jobId,pending.jobId);assert.equal(writes,1);
  });
});


test('guarded direct writes accept the current hash and reject stale or missing preimages without changes', async t => {
  const {api,cwd}=await harness(t),file=path.join(cwd,'guarded.txt');
  const before='original guarded bytes',after='replacement guarded bytes';
  await writeFile(file,before);
  const expectedHash=createHash('sha256').update(before).digest('hex');
  const request={requestId:'matching-write-hash',action:'write',path:'guarded.txt',text:after,expectedHash};
  const job=await api.call('blackice_workspace_write',request,client),done=await waitJob(api,job.jobId);
  assert.equal(done.status,'succeeded');assert.equal(await readFile(file,'utf8'),after);
  const receipt=JSON.parse(done.result.text.text);
  assert.equal(receipt.previousHash,expectedHash);assert.equal(receipt.sha256,createHash('sha256').update(after).digest('hex'));
  const stale=await api.call('blackice_workspace_write',{...request,requestId:'stale-write-hash',text:'must not replace'},client);
  const staleDone=await waitJob(api,stale.jobId);
  assert.equal(staleDone.status,'failed');assert.equal(await readFile(file,'utf8'),after);
  assert.match(staleDone.result.text.text,/WORKSPACE_WRITE_CONFLICT/);
  const missing=await api.call('blackice_workspace_write',{...request,requestId:'missing-write-preimage',path:'missing-parent/file.txt'},client);
  const missingDone=await waitJob(api,missing.jobId);
  assert.equal(missingDone.status,'failed');assert.match(missingDone.result.text.text,/WORKSPACE_WRITE_CONFLICT/);
  assert.equal((await readdir(cwd)).includes('missing-parent'),false);
  assert.equal((await api.call('blackice_workspace_write',request,client)).jobId,job.jobId);
  assert.equal(await readFile(file,'utf8'),after);
});

test('private direct fill receipts preserve bounded normalization and length facts without values or replay', async t => {
  const cases=[
    {name:'telephone',fieldNormalization:{kind:'telephone-formatting',requestedCharacters:10,observedCharacters:14},expectedNormalization:{kind:'telephone-formatting',requestedCharacters:10,observedCharacters:14}},
    {name:'spinbutton',fieldNormalization:{kind:'spinbutton-integer-formatting',requestedCharacters:2,observedCharacters:1},expectedNormalization:{kind:'spinbutton-integer-formatting',requestedCharacters:2,observedCharacters:1}},
    {name:'truncated',different:true,fieldLengthLimit:{maxLength:255,requestedCharacters:555,observedCharacters:255},expectedLimit:{maxLength:255,requestedCharacters:555,observedCharacters:255}},
    {name:'zero-limit',different:true,fieldLengthLimit:{maxLength:0,requestedCharacters:2,observedCharacters:0},expectedLimit:{maxLength:0,requestedCharacters:2,observedCharacters:0}},
    {name:'unknown-normalization',fieldNormalization:{kind:'arbitrary private value',requestedCharacters:10,observedCharacters:14}},
    {name:'invalid-normalization-count',fieldNormalization:{kind:'telephone-formatting',requestedCharacters:'private marker',observedCharacters:14}},
    {name:'invalid-limit',different:true,fieldLengthLimit:{maxLength:-1,requestedCharacters:555,observedCharacters:255}},
    {name:'non-boundary-limit',different:true,fieldLengthLimit:{maxLength:255,requestedCharacters:555,observedCharacters:200}},
  ];
  for(const scenario of cases)await t.test(scenario.name,async t=>{
    const marker='private-form-input-marker';let writes=0;
    const browser=new BrowserWorkspace({driver:{
      status:()=>({contained:true,available:true,tabs:[{tabId:'one',documentId:'one:1',url:'https://example.test/form'}],activeTab:'one'}),
      perform:async args=>{
        const page={tabId:'one',documentId:'one:1',url:'https://example.test/form',frames:[{frame:'main',elements:[{ref:'field',role:'textbox',value:marker}]}]};
        if(args.action==='snapshot')return page;
        writes++;
        return {...page,inputDispatched:true,actionDispatched:true,
          ...(scenario.different?{success:false,code:'BROWSER_FIELD_VALUE_DIFFERENT',fieldValueState:'different',error:marker}:{}),
          ...(scenario.fieldNormalization?{fieldNormalization:{...scenario.fieldNormalization,rawValue:marker}}:{}),
          ...(scenario.fieldLengthLimit?{fieldLengthLimit:{...scenario.fieldLengthLimit,rawValue:marker}}:{}),
          receipt:{filled:!scenario.different,characters:args.text.length,input:'browser'}};
      },close:async()=>{},
    }});
    t.after(()=>browser.close());
    const {api,dataDir}=await harness(t,{browser});
    const args={requestId:'bounded-fill-'+scenario.name,action:'fill',tabId:'one',ref:'field',text:marker};
    const job=await api.call('blackice_browser_action',args,client),done=await waitJob(api,job.jobId);
    assert.equal(done.status,scenario.different?'failed':'succeeded');
    const receipt=JSON.parse(done.result.text.text);
    assert.deepEqual(receipt.fieldNormalization,scenario.expectedNormalization);
    assert.deepEqual(receipt.fieldLengthLimit,scenario.expectedLimit);
    assert.equal(receipt.inputDispatched,true);assert.equal(receipt.pageContentOmitted,true);
    if(scenario.expectedLimit)assert.match(receipt.error,new RegExp('declared '+scenario.expectedLimit.maxLength+'-character maximum'));
    assert.doesNotMatch(stored(dataDir,job.jobId),new RegExp(marker));
    assert.doesNotMatch(JSON.stringify(done),/private marker|arbitrary private value/);
    assert.equal((await api.call('blackice_browser_action',args,client)).jobId,job.jobId);
    assert.equal(writes,1);
  });
});

test('private browser failures preserve safe diagnostic facts across saved receipts and exact replay', async t => {
  const secret = 'private-diagnostic-content-marker';
  const cases = [
    { action: 'fill', facts: { code: 'BROWSER_INPUT_FOCUS_CHANGED', actionDispatched: false, inputDispatched: false,
      keyboardStage: 'pre-key-input', keyboardFocus: { targetFocused: false, documentFocused: true, mainFrame: true, offscreenMain: false } }, possible: false },
    { action: 'type', facts: { code: 'BROWSER_INPUT_FOCUS_CHANGED', inputDispatched: false,
      keyboardStage: 'pre-key-input', keyboardFocus: { targetFocused: true, documentFocused: false, mainFrame: true, offscreenMain: false } }, possible: true },
    { action: 'select', facts: { code: 'BROWSER_INPUT_DOCUMENT_CHANGED', actionDispatched: true, inputDispatched: true }, possible: true },
    { action: 'fill', facts: { code: 'BROWSER_ACTION_FAILED' }, possible: true },
  ];
  for (const [index, entry] of cases.entries()) await t.test(entry.action + '-' + index, async t => {
    let inputs = 0;
    const browser = new BrowserWorkspace({ driver: {
      status: () => ({ contained: true, available: true, activeTab: 'one', tabs: [{ tabId: 'one', documentId: 'one:1', url: 'https://example.test/form' }] }),
      perform: async args => {
        if (args.action === 'snapshot') return { tabId: 'one', documentId: 'one:1', url: 'https://example.test/form',
          frames: [{ elements: [{ ref: 'field', role: 'textbox' }] }] };
        inputs++;
        throw Object.assign(new Error(secret), entry.facts, { pageContent: secret, arbitrary: { secret },
          ...(entry.facts.keyboardFocus ? { keyboardFocus: { ...entry.facts.keyboardFocus, value: secret } } : {}) });
      }, close: async () => {},
    } }); t.after(() => browser.close());
    const { api, cwd, dataDir } = await harness(t, { browser });
    const args = { requestId: 'diagnostic-' + index, action: entry.action, tabId: 'one',
      ...(entry.action === 'type' ? { expectedUrl: 'https://example.test/form', expectedDocumentId: 'one:1', text: secret }
        : { ref: 'field', [entry.action === 'select' ? 'value' : 'text']: secret }) };
    const pending = await api.call('blackice_browser_action', args, client), done = await waitJob(api, pending.jobId);
    assert.equal(done.status, 'failed'); assert.deepEqual(done.effects, { possible: entry.possible, confirmed: false });
    const receipt = JSON.parse(done.result.text.text);
    for (const key of ['code', 'actionDispatched', 'inputDispatched', 'keyboardStage', 'keyboardFocus'])
      assert.deepEqual(receipt[key], entry.facts[key], key);
    assert.equal(receipt.pageContentOmitted, true); assert.equal(receipt.arbitrary, undefined);
    assert.doesNotMatch(stored(dataDir, pending.jobId), new RegExp(secret)); assert.doesNotMatch(JSON.stringify(done), new RegExp(secret));
    const text = done.result.text.text;
    await api.close();
    const reopened = new DirectExecutionAPI({ dataDir, allowedRoot: cwd, browser }); await reopened.init();
    try {
      const saved = await reopened.getJob(pending.jobId, client);
      assert.equal(saved.result.text.text, text);
      const replay = await reopened.call('blackice_browser_action', args, client);
      assert.equal(replay.existing, true); assert.equal(replay.jobId, pending.jobId); assert.equal(inputs, 1);
    } finally { await reopened.close(); }
  });
});

test('private re-observation failures retain every receipt state through durable replay', async t => {
  const secret = 'private-reobserve-direct-marker';
  const cases = [
    { state: 'missing-after-observation', observed: true },
    { state: 'superseded-or-invalid', observed: true, token: 'obs-00000000-0000-0000-0000-000000000000' },
    { state: 'new-observation-needed', observed: false },
  ];
  for (const [index, entry] of cases.entries()) await t.test(entry.state, async t => {
    const dispatched = [];
    const browser = new BrowserWorkspace({ driver: {
      status: () => ({ contained: true, available: true, activeTab: 'one',
        tabs: [{ tabId: 'one', documentId: 'one:1', url: 'https://example.test/form' }] }),
      perform: async args => {
        dispatched.push(args.action);
        return { tabId: 'one', documentId: 'one:1', url: 'https://example.test/form',
          ...(entry.observed ? { frames: [{ frame: 'main', observation: 'content-observed', elements: [] }] } : {}) };
      },
      close: async () => {},
    } }); t.after(() => browser.close());
    const { api, cwd, dataDir } = await harness(t, { browser });
    const first = await api.call('blackice_browser_action', {
      requestId: 'initial-reobserve-' + index, action: 'click', tabId: 'one', ref: 'first',
    }, client);
    const firstDone = await waitJob(api, first.jobId);
    assert.equal(firstDone.status, 'succeeded');
    const prior = JSON.parse(firstDone.result.text.text);
    const args = {
      requestId: 'private-reobserve-' + index, action: 'fill', tabId: 'one', ref: 'field', text: secret,
      ...(entry.token ? { observationReceipt: entry.token } : {}),
    };
    const pending = await api.call('blackice_browser_action', args, client);
    const done = await waitJob(api, pending.jobId);
    assert.equal(done.status, 'failed');
    assert.deepEqual(done.effects, { possible: false, confirmed: false });
    const receipt = JSON.parse(done.result.text.text);
    assert.equal(receipt.code, 'BROWSER_REOBSERVE_REQUIRED');
    assert.equal(receipt.receiptState, entry.state);
    assert.equal(receipt.actionDispatched, false);
    assert.equal(receipt.inputDispatched, false);
    assert.equal(receipt.pageContentOmitted, true);
    assert.equal(receipt.observationReceipt, undefined);
    assert.equal(receipt.frames, undefined);
    assert.doesNotMatch(stored(dataDir, pending.jobId), new RegExp(secret));
    assert.doesNotMatch(JSON.stringify(done), new RegExp(secret));
    if (prior.observationReceipt) assert.equal(done.result.text.text.includes(prior.observationReceipt), false);
    if (entry.token) assert.equal(done.result.text.text.includes(entry.token), false);
    assert.deepEqual(dispatched, ['click'], 'Rejected input must not dispatch or trigger a new page read');
    const originalText = done.result.text.text;
    await api.close();
    const reopened = new DirectExecutionAPI({ dataDir, allowedRoot: cwd, browser }); await reopened.init();
    try {
      const saved = await reopened.getJob(pending.jobId, client);
      assert.equal(saved.result.text.text, originalText);
      assert.deepEqual(saved.effects, { possible: false, confirmed: false });
      const replay = await reopened.call('blackice_browser_action', args, client);
      assert.equal(replay.existing, true);
      assert.equal(replay.jobId, pending.jobId);
      assert.deepEqual(dispatched, ['click'], 'Exact replay must return the saved rejection without another input or read');
    } finally { await reopened.close(); }
  });
});

test('direct private thrown errors preserve explicit dispatch certainty and bounded cause without error content', async t => {
  for (const dispatch of [undefined, false, true]) await t.test(String(dispatch), async t => {
    const secret = 'private-thrown-diagnostic-marker';
    const browser = new BrowserWorkspace({ driver: { status: () => ({ contained: true, available: true, activeTab: 'one', tabs: [{ tabId: 'one' }] }),
      perform: async () => { throw Error('The replaced prepare boundary must not dispatch browser input.'); }, close: async () => {} } }); t.after(() => browser.close());
    const { api, dataDir } = await harness(t, { browser });
    api.prepare = async () => async () => { throw Object.assign(new Error(secret), {
      code: 'BROWSER_INPUT_FOCUS_CHANGED', keyboardStage: 'pre-key-input',
      keyboardFocus: { targetFocused: false, documentFocused: true, mainFrame: true, offscreenMain: false, value: secret },
      ...(dispatch === undefined ? {} : { actionDispatched: dispatch, inputDispatched: dispatch }),
      content: secret, nested: { secret },
    }); };
    const pending = await api.call('blackice_browser_action', { requestId: 'thrown-' + String(dispatch),
      action: 'fill', tabId: 'one', ref: 'field', text: secret }, client);
    const done = await waitJob(api, pending.jobId);
    assert.equal(done.status, 'failed'); assert.equal(done.error.code, 'BROWSER_INPUT_FOCUS_CHANGED');
    assert.equal(done.error.actionDispatched, dispatch); assert.equal(done.error.inputDispatched, dispatch);
    assert.equal(done.error.keyboardStage, 'pre-key-input');
    assert.deepEqual(done.error.keyboardFocus, { targetFocused: false, documentFocused: true, mainFrame: true, offscreenMain: false });
    assert.deepEqual(done.effects, { possible: dispatch !== false, confirmed: false });
    assert.doesNotMatch(JSON.stringify(done), new RegExp(secret)); assert.doesNotMatch(stored(dataDir, pending.jobId), new RegExp(secret));
  });
});

test('saved browser jobs expose host dispatch facts after one actual input without replay', async t => {
  for (const action of ['click', 'fill']) await t.test(action, async t => {
    const dispatched = [], nativeReturns = [];
    const page = { tabId: 'one', url: 'https://example.test/form', documentId: 'one:1' };
    const browser = new BrowserWorkspace({ driver: {
      status: () => ({ available: true, contained: true, activeTab: 'one', tabs: [page] }),
      perform: async args => {
        dispatched.push({ action: args.action, ...(args.action === 'fill' ? { text: args.text } : {}) });
        const value = { ...page, frames: [{ elements: [] }], actionDispatched: true, inputDispatched: true,
          receipt: action === 'fill' ? { filled: true } : { clicked: true } };
        nativeReturns.push(value); return value;
      },
      close: async () => {},
    } }); t.after(() => browser.close());
    const { api } = await harness(t, { browser });
    const request = { requestId: 'host-dispatch-' + action, action, tabId: 'one', ref: 'control',
      ...(action === 'fill' ? { text: 'private fixture input' } : {}) };
    const pending = await api.call('blackice_browser_action', request, client), done = await waitJob(api, pending.jobId);
    assert.equal(dispatched.length, 1); assert.equal(nativeReturns.length, 1);
    assert.equal(dispatched[0].action, action); assert.equal(done.status, 'succeeded');
    assert.equal(done.result.actionDispatched, true); assert.equal(done.result.inputDispatched, true);
    assert.equal(nativeReturns[0].receipt[action === 'fill' ? 'filled' : 'clicked'], true);
    const replay = await api.call('blackice_browser_action', request, client);
    assert.equal(replay.jobId, pending.jobId); assert.equal(replay.existing, true);
    assert.deepEqual((await api.getJob(pending.jobId, client)).result, done.result);
    assert.equal(dispatched.length, 1, 'Reading or recovering the job never resends the input.');
  });
});

test('private browser completion keeps only safe host observation facts in the durable receipt', async t => {
  const browser = new BrowserWorkspace({ driver: {
    status: () => ({ available: true, contained: true, activeTab: 'one', tabs: [{ tabId: 'one' }] }),
    perform: async () => { throw Error('This projection fixture uses the prepared adapter boundary.'); }, close: async () => {},
  } }); t.after(() => browser.close());
  const { api, dataDir } = await harness(t, { browser });
  const field = { value: null }, dispatched = [], returned = [], privateValue = 'private-observation-payload';
  api.prepare = async () => async () => {
    dispatched.push('fill'); field.value = privateValue;
    const result = { success: true, actionDispatched: true, inputDispatched: true,
      observation: { stage: 'post-action', status: 'failed', code: 'BROWSER_ACTION_FAILED', message: privateValue, page: privateValue },
      contentItems: [{ type: 'inputText', text: JSON.stringify({ value: privateValue, observation: { status: 'completed' } }) }] };
    returned.push(result); return result;
  };
  const request = { requestId: 'private-post-action-facts', action: 'fill', tabId: 'one', ref: 'field', text: privateValue };
  const pending = await api.call('blackice_browser_action', request, client), done = await waitJob(api, pending.jobId);
  assert.equal(field.value, privateValue); assert.deepEqual(dispatched, ['fill']); assert.equal(returned.length, 1);
  assert.equal(done.status, 'succeeded'); assert.equal(done.result.inputDispatched, true);
  const observation = { stage: 'post-action', status: 'failed', code: 'BROWSER_ACTION_FAILED' };
  assert.deepEqual(done.result.observation, observation);
  assert.deepEqual(JSON.parse(done.result.text.text).observation, observation);
  assert.doesNotMatch(JSON.stringify(done), new RegExp(privateValue)); assert.doesNotMatch(stored(dataDir, pending.jobId), new RegExp(privateValue));
  assert.equal((await api.call('blackice_browser_action', request, client)).jobId, pending.jobId);
  assert.deepEqual(dispatched, ['fill']);
});

test('saved connected browser job retains completed operation after required image-save failure', async t => {
  const { createDirectConnectedBrowserTools } = await import('../lib/connected-browser-tools.mjs');
  const config = { id: 'fixture', name: 'BrowserOS Neo', enabled: true }, nativeClient = { tools: [{ name: 'click' }] };
  const dispatched = [], nativeReturns = [];
  const manager = {
    configs: new Map([[config.id, config]]), clients: new Map([[config.id, nativeClient]]),
    list: () => [config], connect: async () => nativeClient, redact: String,
    async call(id, name, args, context) {
      context.onDispatch?.(); dispatched.push({ id, name, args });
      const value = { content: [{ type: 'text', text: 'Fixture button was clicked once.' }] };
      nativeReturns.push(value); return value;
    },
  };
  const { api, cwd } = await harness(t, { additionalTools: createDirectConnectedBrowserTools({ manager }) });
  const listing = await api.call('blackice_connected_browser_read', { requestId: 'connected-inventory', action: 'connections' }, client);
  const observed = await waitJob(api, listing.jobId);
  assert.equal(observed.status, 'succeeded'); assert.equal(observed.result.actionDispatched, false);
  assert.equal(observed.result.operationOutcome, 'observed'); assert.deepEqual(observed.effects, { possible: false, confirmed: false });
  const request = { requestId: 'completed-click-missing-image', action: 'call', connectionId: config.id,
    name: 'click', arguments: { button: 'fixture' }, imageOutputPath: path.join(cwd, 'missing-image.png') };
  const rejected = await api.call('blackice_connected_browser_action', { ...request, requestId: 'unknown-connected-control', name: 'missing' }, client);
  const refused = await waitJob(api, rejected.jobId);
  assert.equal(refused.status, 'failed'); assert.equal(refused.result.actionDispatched, false);
  assert.equal(refused.result.operationOutcome, 'not-dispatched'); assert.deepEqual(refused.effects, { possible: false, confirmed: false });
  assert.equal(dispatched.length, 0);
  const pending = await api.call('blackice_connected_browser_action', request, client), done = await waitJob(api, pending.jobId);
  assert.equal(dispatched.length, 1); assert.equal(nativeReturns.length, 1);
  assert.deepEqual(dispatched[0], { id: config.id, name: 'click', args: request.arguments });
  assert.equal(done.status, 'failed'); assert.equal(done.result.success, false);
  assert.equal(done.error.code, 'DIRECT_ARTIFACT_FAILED');
  assert.deepEqual(done.effects, { possible: true, confirmed: true });
  assert.equal(done.result.actionDispatched, true); assert.equal(done.result.operationOutcome, 'completed');
  assert.deepEqual(done.result.artifact, { stage: 'image-save', status: 'failed', code: 'MCP_ERROR' });
  assert.match(done.result.text.text, /Fixture button was clicked once/);
  assert.match(done.result.text.text, /connectedBrowser/);
  assert.match(done.result.text.text, /No image was saved/);
  assert.deepEqual(await readdir(cwd), []);
  const replay = await api.call('blackice_connected_browser_action', request, client);
  assert.equal(replay.existing, true); assert.equal(replay.jobId, pending.jobId);
  assert.deepEqual((await api.getJob(pending.jobId, client)).result, done.result);
  assert.equal(dispatched.length, 1, 'Artifact recovery must not repeat the completed browser operation.');
});

test('cancelled connected jobs retain received native outcomes and never replay the action', async t => {
  const { createDirectConnectedBrowserTools } = await import('../lib/connected-browser-tools.mjs');
  for (const outcome of ['completed', 'tool-error', 'unknown']) await t.test(outcome, async t => {
    const started = held(), release = held(), dispatched = [], returned = [];
    const config = { id: 'fixture', name: 'BrowserOS Neo', enabled: true }, nativeClient = { tools: [{ name: 'click' }] };
    let api, pending;
    const manager = {
      configs: new Map([[config.id, config]]), clients: new Map([[config.id, nativeClient]]),
      list: () => [config], connect: async () => nativeClient, redact: String,
      async call(id, name, args, context) {
        context.onDispatch?.(); dispatched.push({ id, name, args }); started.resolve(); await release.promise;
        const value = outcome === 'unknown' ? null : { ...(outcome === 'tool-error' ? { isError: true } : {}),
          content: [{ type: 'text', text: 'Observed native outcome: ' + outcome }] };
        if (value) returned.push(value);
        await api.call('blackice_cancel_job', { jobId: pending.jobId }, client);
        if (!value) throw Object.assign(new Error('Native response was not received.'), { name: 'AbortError' });
        return value;
      },
    };
    ({ api } = await harness(t, { additionalTools: createDirectConnectedBrowserTools({ manager }) }));
    const request = { requestId: 'cancel-after-response-' + outcome, action: 'call', connectionId: config.id, name: 'click', arguments: {} };
    pending = await api.call('blackice_connected_browser_action', request, client);
    await started.promise; release.resolve();
    const done = await waitJob(api, pending.jobId);
    assert.equal(dispatched.length, 1); assert.equal(returned.length, outcome === 'unknown' ? 0 : 1);
    assert.equal(done.status, 'cancelled'); assert.equal(done.error.code, 'DIRECT_CANCELLED');
    assert.equal(done.error.actionDispatched, true); assert.equal(done.error.operationOutcome, outcome);
    assert.deepEqual(done.effects, { possible: true, confirmed: outcome === 'completed' });
    if (outcome === 'unknown') assert.equal(done.resultAvailable, false);
    else {
      assert.equal(done.result.success, outcome === 'completed'); assert.equal(done.result.operationOutcome, outcome);
      assert.equal(done.result.actionDispatched, true); assert.match(done.result.text.text, /Observed native outcome/);
    }
    const replay = await api.call('blackice_connected_browser_action', request, client);
    assert.equal(replay.existing, true); assert.equal(replay.jobId, pending.jobId); assert.equal(replay.status, 'cancelled');
    assert.equal(dispatched.length, 1); assert.deepEqual((await api.getJob(pending.jobId, client)).effects, done.effects);
  });
});

test('browser direct jobs use host dispatch facts even when returned content disagrees', async t => {
  for (const action of ['fill', 'click']) for (const flag of [undefined, false, true]) await t.test(action + '-' + String(flag), async t => {
    const browser = new BrowserWorkspace({ driver: {
      status: () => ({ contained: true, available: true, activeTab: 'one', tabs: [{ tabId: 'one' }] }),
      perform: async () => { throw Error('The prepared result fixture must not dispatch native input.'); }, close: async () => {},
    } }); t.after(() => browser.close());
    const { api } = await harness(t, { browser });
    api.prepare = async () => async () => ({
      success: false, code: 'BROWSER_ACTION_FAILED',
      ...(flag === undefined ? {} : { actionDispatched: flag, inputDispatched: flag }),
      contentItems: [{ type: 'inputText', text: JSON.stringify({
        error: 'Fixture failed.', code: 'BROWSER_ACTION_FAILED', actionDispatched: false, inputDispatched: false,
      }) }],
    });
    const pending = await api.call('blackice_browser_action', { requestId: 'body-proof-' + action + '-' + String(flag),
      action, tabId: 'one', ref: 'field', ...(action === 'fill' ? { text: 'fixture' } : {}) }, client);
    const done = await waitJob(api, pending.jobId);
    assert.equal(done.status, 'failed');
    assert.equal(done.result.actionDispatched, flag); assert.equal(done.result.inputDispatched, flag);
    assert.equal(Object.hasOwn(done.result, 'actionDispatched'), flag !== undefined);
    assert.deepEqual(done.effects, { possible: flag !== false, confirmed: false }, 'Content is not host dispatch proof.');
    if (action === 'fill') {
      const receipt = JSON.parse(done.result.text.text);
      assert.equal(receipt.actionDispatched, flag); assert.equal(receipt.inputDispatched, flag);
    }
  });
});

test('shutdown waits for physical completion, retains its lease on timeout and supports explicit cleanup retry', async t => {
  const started = held(), release = held();
  const { api, dataDir, cwd } = await harness(t, { additionalTools: [customTool(async () => { started.resolve(); await release.promise; return toolReceipt({ completed: true }); })] });
  const job = await api.call('blackice_test_action', { requestId: 'shutdown-held' }, client); await started.promise;
  await assert.rejects(api.close({ timeoutMs: 20 }), { code: 'DIRECT_SHUTDOWN_UNCONFIRMED' });
  const contender = new DirectExecutionAPI({ dataDir, allowedRoot: cwd }); await contender.init();
  assert.equal((await contender.status()).available, false); assert.equal((await contender.status()).storageError.code, 'DIRECT_JOB_LOCKED'); await contender.close();
  release.resolve(); const done = await waitJob(api, job.jobId); assert.equal(done.status, 'cancelled'); assert.equal(done.effects.confirmed, true);
  await api.close(); const recovered = new DirectExecutionAPI({ dataDir, allowedRoot: cwd }); await recovered.init();
  assert.equal((await recovered.getJob(job.jobId, client)).result.text.text, done.result.text.text); await recovered.close();
});

test('commands require their separate scope and do not borrow files write authority', async t => {
  const { api, cwd } = await harness(t, {});
  await assert.rejects(api.call('blackice_run_command', { requestId: 'scope-command', command: 'echo forbidden' }, { ...client, scopes: ['read', 'files:write'] }), { code: 'DIRECT_SCOPE_REQUIRED', scope: 'commands:run' });
  const command = process.platform === 'win32' ? "[System.IO.File]::WriteAllText('command-receipt.txt','Actual shell result'); Write-Output 'actual-command-proof'" : "printf 'Actual shell result' > command-receipt.txt; printf 'actual-command-proof'";
  const job = await api.call('blackice_run_command', { requestId: 'command-proof', command }, client), done = await waitJob(api, job.jobId);
  assert.equal(done.status, 'succeeded'); assert.equal(await readFile(path.join(cwd, 'command-receipt.txt'), 'utf8'), 'Actual shell result'); assert.match(done.result.text.text, /actual-command-proof/); assert.equal((await api.status(client)).capabilities.shellIsSandboxed, false);
});

test('restart interrupts unreadable pending receipts without losing request identity or unrelated jobs', async t => {
  const { api, cwd, dataDir } = await harness(t);
  const kept = await pendingBrowser(api, 'keep-pending', 'keep.txt');
  const damaged = await pendingBrowser(api, 'damage-pending', 'damage.txt');
  const original = api.jobs.db.prepare('SELECT metadata FROM jobs WHERE id=?').get(damaged.jobId).metadata;
  await api.close();
  const damagedBytes = '{"broken":';
  corrupt(dataDir, damaged.jobId, damagedBytes);
  const reopened = new DirectExecutionAPI({dataDir, allowedRoot:cwd});
  try {
    await reopened.init();
    const status = await reopened.call('blackice_direct_status', {nonce:'health-only'}, client);
    assert.equal(status.available, true);
    assert.equal(status.jobs.total, 2);
    assert.equal(status.nonce, 'health-only');
    const listed = await reopened.listJobs(client, {status:'interrupted'});
    assert.equal(listed.total, 2);
    const archived = listed.jobs.find(job => job.jobId === damaged.jobId);
    assert.equal(archived.error.code, 'DIRECT_JOB_RECEIPT_DAMAGED');
    assert.deepEqual(archived.effects, {possible:true, confirmed:false});
    assert.equal(archived.resultAvailable, false);
    assert.equal(reopened.jobs.db.prepare('SELECT metadata FROM damaged_job_metadata WHERE id=?').get(damaged.jobId).metadata, original);
    assert.equal((await reopened.getJob(kept.jobId, client)).error.code, 'DIRECT_JOB_RESTARTED');
    const originalRequest = {requestId:'damage-pending', action:'write', path:'damage.txt', text:'Legacy action must not run.'};
    await assert.rejects(reopened.getJob(damaged.jobId, client), {code:'DIRECT_JOB_STORAGE'});
    await assert.rejects(reopened.call('blackice_workspace_write', originalRequest, client), {code:'DIRECT_JOB_STORAGE'});
    await assert.rejects(reopened.call('blackice_workspace_write', {...originalRequest,text:'changed'}, client), {code:'DIRECT_REQUEST_CONFLICT'});
    assert.equal((await reopened.pendingInteractions()).total, 0);
    const healthy = await reopened.call('blackice_workspace_read', {requestId:'after-recovery',action:'list',path:'.'}, client);
    assert.equal((await waitJob(reopened, healthy.jobId)).status, 'succeeded');
    assert.equal(stored(dataDir,damaged.jobId), damagedBytes);
    assert.deepEqual(await readdir(cwd), []);
  } finally { await reopened.close(); }
});

test('fresh attenuated grants cannot retrieve or enumerate saved results and errors outside their current scopes', async t => {
  let scopes = new Set(client.scopes);
  const command = customTool(async () => { throw Error('Private command detail: marker-command-719.'); });
  command.definition = { ...command.definition, name: 'blackice_test_command', scope: 'commands:run' };
  const { api, cwd } = await harness(t, { authorizeClient: (_client, { requiredScopes }) => requiredScopes.every(scope => scopes.has(scope)), additionalTools: [command] });
  await writeFile(path.join(cwd, 'read.txt'), 'Protected file marker.');
  const read = await api.call('blackice_workspace_read', { requestId: 'private-file-request', action: 'read', path: 'read.txt' }, client); await waitJob(api, read.jobId);
  const ran = await api.call('blackice_test_command', { requestId: 'marker-command-719' }, client); await waitJob(api, ran.jobId);
  scopes = new Set(['read', 'files:read']);
  await assert.rejects(api.getJob(ran.jobId, client), error => error.code === 'DIRECT_AUTH_REQUIRED' && error.requiredScopes.includes('commands:run'));
  const visible = await api.call('blackice_list_jobs', { limit: 1 }, client);
  assert.equal(visible.total, 1); assert.equal(visible.jobs[0].jobId, read.jobId); assert.equal(visible.nextOffset, null); assert.doesNotMatch(JSON.stringify(visible), /marker-command-719|Private command detail/);
  const cancelled = await api.call('blackice_cancel_job', { jobId: ran.jobId }, client);
  assert.equal(cancelled.detailsRestricted, true); assert.doesNotMatch(JSON.stringify(cancelled), /marker-command-719|Private command detail/);
  assert.match((await api.getJob(read.jobId, client)).result.text.text, /Protected file marker/);
  // A result read that already began must still observe attenuation while its
  // storage read is pending, even though its bearer client object is stale.
  const started = held(), release = held(), originalGet = api.jobs.get.bind(api.jobs);
  api.jobs.get = async (...args) => { const value = await originalGet(...args); started.resolve(); await release.promise; return value; };
  const pending = api.getJob(read.jobId, client); await started.promise; scopes = new Set(['read']); release.resolve();
  await assert.rejects(pending, { code: 'DIRECT_AUTH_REQUIRED' }); api.jobs.get = originalGet;
  assert.deepEqual((await api.call('blackice_list_jobs', {}, client)).jobs, []);
  await assert.rejects(api.getJob(read.jobId, { ...client, scopes: ['read'] }), { code: 'DIRECT_SCOPE_REQUIRED', scope: 'files:read' });
});

test('uploads admit exactly one observed ref or chooser with both document guards and carry trusted path checks', async t => {
  const calls = [], checked = [];
  const browser = new BrowserWorkspace({ driver: { status: () => ({ contained: true, available: true, tabs: [{ tabId: 'one',url:'https://example.test/',documentId:'one:7' }], activeTab: 'one' }), perform: async (args, options) => {
    if(args.action==='snapshot')return {tabId:'one',url:'https://example.test/',documentId:'one:7',frames:[{elements:[{ref:'observed-file',role:'file-input'}]}]};
    assert.equal(typeof options.validateUploadPath, 'function');
    for (const file of args.paths) { await options.validateUploadPath(file); checked.push(file); }
    calls.push(args); return { tabId: args.tabId, receipt: { uploaded: [{ name: 'chosen.txt', size: 4 }] } };
  }, close: async () => {} } }); t.after(() => browser.close());
  const { api, cwd } = await harness(t, { browser }); await writeFile(path.join(cwd, 'chosen.txt'), 'test');
  const base = { requestId: 'chooser-upload', tabId: 'one', chooserId: 'browser_input_11111111-1111-4111-8111-111111111111', expectedUrl: 'https://example.test/', expectedDocumentId: 'one:7', paths: ['chosen.txt'] };
  for (const extra of [{ chooserId: undefined }, { ref: 'observed-file' }, { chooserId: 'guessed' }, { expectedUrl: undefined }, { expectedDocumentId: undefined }, { paths: [] }, { approved: true }]) {
    const args = { ...base, ...extra }; for (const key of Object.keys(args)) if (args[key] === undefined) delete args[key];
    await assert.rejects(api.call('blackice_browser_upload', args, client), {code:'DIRECT_REQUEST_INVALID'});
  }
  assert.equal((await api.listJobs(client)).total, 0);
  assert.deepEqual(calls, []);
  await assert.rejects(api.call('blackice_browser_upload', base, { ...client, scopes: ['read', 'browser:write'] }), { scope: 'files:read' });
  const chosen = await api.call('blackice_browser_upload', base, client); assert.equal((await waitJob(api, chosen.jobId)).status, 'succeeded');
  const ref = { ...base, requestId: 'ref-upload', ref: 'observed-file' }; delete ref.chooserId;
  const inspected=await api.call('blackice_browser_read',{requestId:'fresh-upload-observation',action:'snapshot',tabId:'one'},client);
  const observed=await waitJob(api,inspected.jobId);assert.equal(observed.status,'succeeded');
  ref.observationReceipt=JSON.parse(observed.result.text.text).observationReceipt;assert.match(ref.observationReceipt,/^obs-[a-f0-9-]{36}$/);
  const regular = await api.call('blackice_browser_upload', ref, client); assert.equal((await waitJob(api, regular.jobId)).status, 'succeeded');
  assert.equal(calls.length, 2); assert.equal(calls[0].chooserId, base.chooserId); assert.equal(calls[1].ref, 'observed-file');
  assert.deepEqual(checked, [path.join(cwd, 'chosen.txt'), path.join(cwd, 'chosen.txt')]); assert.equal(calls[0].beforeDispatch, undefined);
});

test('durable upload receipt preserves verified delivery with unconfirmed site acceptance and replay does not dispatch again', async t => {
  let dispatches = 0;
  const receipt = { delivered: [{ name: 'chosen.pdf', size: 12, type: 'application/pdf' }], retained: [], deliveryVerified: true, inputSelection: 'cleared_by_page', siteAcceptance: 'unconfirmed', inspectBeforeContinuing: true,
    warning: 'The page cleared the file input after delivery. Inspect the page before continuing or repeating the upload.' };
  const browser = new BrowserWorkspace({ driver: { status: () => ({ contained: true, available: true, tabs: [{ tabId: 'one' }], activeTab: 'one' }), perform: async (args, options) => {
    assert.equal(args.action, 'upload'); await options.validateUploadPath(args.paths[0]); dispatches++;
    return { tabId: args.tabId, url: args.expectedUrl, documentId: args.expectedDocumentId, receipt: structuredClone(receipt) };
  }, close: async () => {} } }); t.after(() => browser.close());
  const { api, cwd } = await harness(t, { browser }); await writeFile(path.join(cwd, 'chosen.pdf'), '%PDF-fixture');
  const request = { requestId: 'delivery-cleared-once', tabId: 'one', ref: 'observed-file', expectedUrl: 'https://example.test/', expectedDocumentId: 'one:7', paths: ['chosen.pdf'] };
  const pending = await api.call('blackice_browser_upload', request, client), done = await waitJob(api, pending.jobId);
  assert.equal(done.status, 'succeeded'); assert.equal(done.result.success, true);
  const stored = JSON.parse(done.result.text.text);
  assert.deepEqual(stored.receipt, receipt); assert.equal(Object.hasOwn(stored.receipt, 'uploaded'), false);
  const repeated = await api.call('blackice_browser_upload', { ...request }, client);
  assert.equal(repeated.existing, true); assert.equal(repeated.jobId, pending.jobId);
  const reread = await api.getJob(repeated.jobId, client);
  assert.equal(reread.status, 'succeeded'); assert.equal(reread.result.text.text, done.result.text.text); assert.equal(dispatches, 1);
});

test('uploads use requested local files even when an ordinary symlink points outside the working directory', async t => {
  const release = held(), started = held(), calls = []; t.after(() => release.resolve());
  const browser = new BrowserWorkspace({ driver: { status: () => ({ contained: true, available: true, tabs: [{ tabId: 'one' }], activeTab: 'one' }), perform: async args => {
    calls.push(args.action); if (args.action === 'snapshot') { started.resolve(); await release.promise; } return { tabId: 'one' };
  }, close: async () => {} } }); t.after(() => browser.close());
  const { api, cwd, other } = await harness(t, { browser });
  await mkdir(path.join(cwd, 'selected')); await writeFile(path.join(cwd, 'selected', 'chosen.txt'), 'Owned bytes'); await writeFile(path.join(other, 'chosen.txt'), 'Outside bytes');
  const busy = browser.perform({ action: 'snapshot', browser: 'relay', tabId: 'one' }); await started.promise;
  const job = await api.call('blackice_browser_upload', { requestId: 'queue-path-swap', tabId: 'one', ref: 'observed-file', expectedUrl: 'https://example.test/', expectedDocumentId: 'one:1', paths: ['selected/chosen.txt'] }, client);
  const deadline = Date.now() + 2000; while (!browser.queue.length && Date.now() < deadline) await sleep(5); assert.equal(browser.queue.length, 1);
  await rename(path.join(cwd, 'selected'), path.join(cwd, 'selected-original')); await symlink(other, path.join(cwd, 'selected'), process.platform === 'win32' ? 'junction' : 'dir');
  release.resolve(); await busy;
  const done = await waitJob(api, job.jobId); assert.equal(done.status, 'succeeded'); assert.equal(done.effects.confirmed, true); assert.deepEqual(calls, ['snapshot', 'upload']);
  assert.equal(await readFile(path.join(cwd, 'selected', 'chosen.txt'), 'utf8'), 'Outside bytes');
});

test('a browser action waiting in the serialized queue rechecks refreshed scopes immediately before dispatch', async t => {
  const release = held(), started = held(), calls = []; let allowed = true; t.after(() => release.resolve());
  const browser = new BrowserWorkspace({ driver: { status: () => ({ contained: true, available: true, tabs: [{ tabId: 'one' }], activeTab: 'one' }), perform: async args => { calls.push(args.action); if (args.action === 'snapshot') { started.resolve(); await release.promise; } return { tabId: 'one' }; }, close: async () => {} } }); t.after(() => browser.close());
  const { api } = await harness(t, { browser, authorizeClient: (_client, { requiredScopes }) => allowed || !requiredScopes.includes('browser:write') });
  const busy = browser.perform({ action: 'snapshot', browser: 'relay', tabId: 'one' }); await started.promise;
  const job = await api.call('blackice_browser_action', { requestId: 'queue-scope-change', action: 'click', tabId: 'one', ref: 'observed-control' }, client);
  const deadline = Date.now() + 2000; while (!browser.queue.length && Date.now() < deadline) await sleep(5); assert.equal(browser.queue.length, 1);
  allowed = false; release.resolve(); await busy;
  const end = Date.now() + 2000; let done; while (Date.now() < end) { done = await api.jobs.get(job.jobId); if (done.status === 'failed') break; await sleep(5); }
  assert.equal(done.status, 'failed'); assert.equal(done.dispatched, false); assert.equal(done.effects.possible, false); assert.deepEqual(calls, ['snapshot']);
});

test('real browser handoff receipts retain dialog kinds and never claim an undispatched input completed', async t => {
  const kinds = ['javascript_dialog', 'http_auth', 'file_chooser']; let calls = 0;
  const browser = new BrowserWorkspace({ driver: { status: () => ({ contained: true, available: true, tabs: [{ tabId: 'one',url:'https://example.test/',documentId:'one:4' }], activeTab: 'one' }), perform: async args => args.action==='snapshot' ? { tabId:'one',url:'https://example.test/',documentId:'one:4',frames:[{elements:[{ref:'observed-ref',role:'button'}]}] } : ({ tabId: args.tabId, actionDispatched: false, pendingInteraction: { id: `input-native-${calls}`, kind: kinds[calls++], tabId: args.tabId, documentId: 'one:4', status: 'blocked' } }), close: async () => {} } }); t.after(() => browser.close());
  const { api, dataDir, cwd } = await harness(t, { browser }); const ids = [];let priorInput=false;
  for (const kind of kinds) {
    const args={requestId:`blocked-${kind}`,action:'click',tabId:'one',ref:'observed-ref'};
    if(priorInput){
      const observed=await api.call('blackice_browser_read',{requestId:'fresh-dialog-'+kind,action:'snapshot',tabId:'one'},client);
      const confirmed=await waitJob(api,observed.jobId);assert.equal(confirmed.status,'succeeded');
      args.observationReceipt=JSON.parse(confirmed.result.text.text).observationReceipt;
      assert.match(args.observationReceipt,/^obs-[a-f0-9-]{36}$/);
    }
    priorInput=true;
    const job = await api.call('blackice_browser_action', args, client), waiting = await waitJob(api, job.jobId, value => value.status === 'awaiting_input');
    ids.push(job.jobId); assert.equal(waiting.interaction.kind, kind); assert.equal(waiting.interaction.documentId, 'one:4'); assert.equal(waiting.interaction.status, 'blocked');
    assert.deepEqual(waiting.effects, { possible: false, confirmed: false }); assert.equal((await api.jobs.get(job.jobId)).dispatched, false);
  }
  await api.close(); const reopened = new DirectExecutionAPI({ dataDir, allowedRoot: cwd }); t.after(() => reopened.close()); await reopened.init();
  assert.equal((await reopened.status()).available, true);
  for (const id of ids) { const recovered=await reopened.getJob(id,client);assert.equal(recovered.status,'interrupted');assert.equal(recovered.interaction,null);assert.equal(recovered.effects.possible,false); }
  assert.equal(calls, kinds.length); await reopened.close();
});

test('completed API history does not consume admission capacity and old requests still return exact receipts after reopening', async t => {
  let executions = 0;
  const extension = customTool(async args => { executions++; return toolReceipt({ exact: args.text }); });
  const { api, cwd, dataDir } = await harness(t, { additionalTools: [extension] }); api.jobs.maxJobs = 1;
  let first;
  for (let index = 0; index < 5; index++) {
    const args = { requestId: `history-action-${index}`, text: `Original receipt ${index}` }, job = await api.call('blackice_test_action', args, client);
    const receipt = await waitJob(api, job.jobId); assert.equal(receipt.status, 'succeeded');
    if (!first) first = { args, job, receipt };
  }
  assert.equal((await api.status(client)).jobs.total, 5); assert.equal(executions, 5); await api.close();
  const reopened = new DirectExecutionAPI({ dataDir, allowedRoot: cwd, additionalTools: [extension] }); t.after(() => reopened.close()); await reopened.init(); reopened.jobs.maxJobs = 1;
  const existing = await reopened.call('blackice_test_action', first.args, client); assert.equal(existing.existing, true); assert.equal(existing.jobId, first.job.jobId);
  assert.equal((await reopened.getJob(existing.jobId, client)).result.text.text, first.receipt.result.text.text);
  await assert.rejects(reopened.call('blackice_test_action', { ...first.args, text: 'Changed operation' }, client), { code: 'DIRECT_REQUEST_CONFLICT' }); assert.equal(executions, 5);
  const fresh = await reopened.call('blackice_test_action', { requestId: 'history-action-fresh', text: 'New receipt' }, client); assert.equal((await waitJob(reopened, fresh.jobId)).status, 'succeeded'); assert.equal(executions, 6);
  await reopened.close();
});

test('status, public history, and revocation do not hydrate completed result payloads', async t => {
  const { api } = await harness(t);
  const admission = (requestId, who = client) => ({ ownerId: who.id, requestId, tool: 'blackice_workspace_read', arguments: { action: 'read', path: 'argument-only-marker.txt' }, requiredScopes: ['files:read'], client: who, mutating: false });
  const history = (await api.jobs.admit(admission('metadata-history'))).job;
  await api.jobs.update(history.id, () => ({ status: 'succeeded', finishedAt: new Date().toISOString(), result: { success: true, contentItems: [{ type: 'inputText', text: 'large-result-marker-' + 'x'.repeat(256000) }] } }));
  const pending = (await api.jobs.admit(admission('metadata-pending'))).job, otherClient = { ...client, id: 'unrelated-owner' }, other = (await api.jobs.admit(admission('other-pending', otherClient))).job;
  const hydrate = api.jobs.read.bind(api.jobs); let terminalReads = 0;
  api.jobs.read = (id,...args) => { if(id===history.id)terminalReads++;return hydrate(id,...args); };
  api.jobs.list = () => { throw new Error('Metadata-only API paths must not request full record pages.'); };
  const status = await api.status(client), listed = await api.listJobs(client, { limit: 100 });
  assert.equal(status.jobs.total, 2); assert.equal(listed.total, 2); assert.equal(listed.jobs.find(value => value.jobId === history.id).resultAvailable, true); assert.equal(listed.jobs.find(value => value.jobId === pending.id).resultAvailable, false);
  assert.doesNotMatch(JSON.stringify(listed), /large-result-marker|argument-only-marker/); assert.equal(terminalReads, 0);
  const revoked = await api.revokeClient(client.id); assert.equal(revoked.cancelled, 1); assert.equal(terminalReads, 0);
  assert.equal((await api.jobs.get(pending.id)).status, 'cancelled'); assert.equal((await api.jobs.get(other.id)).status, 'queued');
});

test('public history uses one post-reconciliation metadata snapshot for a page and count during concurrent admission', async t => {
  const tab = {tabId:'observed',documentId:'observed:1',contained:true,suspended:false,interactionSettling:false,loading:false};
  const browser = {status:()=>({available:true,lifecycle:'ready',tabs:[tab]})};
  const {api} = await harness(t, {browser});
  const admission = requestId => ({ ownerId: client.id, requestId, tool: 'blackice_workspace_read', arguments: { action: 'read', path: 'receipt.txt' }, requiredScopes: ['files:read'], client, mutating: false });
  for (let index = 0; index < 100; index++) {
    const {job} = await api.jobs.admit(admission('snapshot-'+index));
    await api.jobs.update(job.id, () => ({status:'succeeded',finishedAt:new Date().toISOString()}));
  }
  const {job:waiter} = await api.jobs.admit({...admission('cleared-dialog'), tool:'blackice_browser_action',
    arguments:{action:'click',tabId:tab.tabId,ref:'dialog-button'}, requiredScopes:['browser:write'],
    interaction:{id:'dialog-wait',kind:'javascript_dialog',browserInteractionId:'observed-dialog',tabId:tab.tabId,documentId:tab.documentId}});

  const snapshot = api.jobs.snapshot.bind(api.jobs);
  const scopes = [];
  let captured;
  api.jobs.snapshot = async options => {
    const values = await snapshot(options);
    scopes.push(options);
    // Reconciliation may take its own pending-only view. Admit new work after
    // capturing the public listing, while the caller's grants are still checked.
    if (options.status === undefined && !captured) {
      captured = values;
      await api.jobs.admit(admission('snapshot-late-admission'));
    }
    return values;
  };
  const listed = await api.listJobs(client, {offset:50,limit:100});
  assert.deepEqual(scopes, [{ownerId:client.id,status:'awaiting_input'},{ownerId:client.id,status:undefined}]);
  assert.equal(captured.find(job=>job.id===waiter.id).error.code, 'DIRECT_DIALOG_NO_LONGER_PENDING');
  assert.equal(listed.total, 101);
  assert.equal(listed.jobs.length, 51);
  assert.deepEqual(listed.jobs.map(job=>job.jobId), captured.slice(50).map(job=>job.id));
  assert.equal(new Set(listed.jobs.map(job=>job.jobId)).size, 51);
  assert.equal((await api.listJobs(client, {limit:100})).total, 102);
});

test('a damaged terminal receipt refuses reads, cancellation and replay without blocking unrelated jobs', async t => {
  let executions = 0;
  const { api, dataDir } = await harness(t, {additionalTools:[customTool(async () => {
    executions++;
    return toolReceipt({kept:true});
  })]});
  const args = {requestId:'hydrate-original',text:'Original input'};
  const job = await api.call('blackice_test_action', args, client);
  await waitJob(api, job.jobId);
  const damaged = '{broken-terminal-receipt';
  corrupt(dataDir, job.jobId, damaged);
  await assert.rejects(api.getJob(job.jobId, client), {code:'DIRECT_JOB_STORAGE'});
  await assert.rejects(api.call('blackice_cancel_job', {jobId:job.jobId}, client), {code:'DIRECT_JOB_STORAGE'});
  assert.equal((await api.status(client)).available, true);
  await assert.rejects(api.call('blackice_test_action', args, client), {code:'DIRECT_JOB_STORAGE'});
  await assert.rejects(api.call('blackice_test_action', {...args,text:'Changed operation'}, client), {code:'DIRECT_REQUEST_CONFLICT'});
  const fresh = await api.call('blackice_test_action', {...args,requestId:'healthy-admission'}, client);
  assert.equal((await waitJob(api, fresh.jobId)).status, 'succeeded');
  assert.equal(executions, 2);
  assert.equal(stored(dataDir, job.jobId), damaged);
});

test('isolated damage on active and queued receipts preserves owner cancellation and dispatch of healthy work', async t => {
  const started = held(), release = held(), executions = [];
  let activeSignal;
  const {api,dataDir} = await harness(t, {maxConcurrent:1,additionalTools:[customTool(async (args, {signal}) => {
    executions.push(args.requestId);
    if (args.requestId === 'active') {
      activeSignal = signal;
      started.resolve();
      await release.promise;
    }
    return toolReceipt({done:true});
  })]});
  try {
    const active = await api.call('blackice_test_action', {requestId:'active'}, client);
    await started.promise;
    const queued = await api.call('blackice_test_action', {requestId:'queued'}, client);
    const healthy = await api.call('blackice_test_action', {requestId:'healthy'}, client);
    corrupt(dataDir,active.jobId,'{broken-active');
    corrupt(dataDir,queued.jobId,'{broken-queued');
    await assert.rejects(api.call('blackice_cancel_job', {jobId:active.jobId}, {...client,id:'other-owner'}), {code:'DIRECT_JOB_NOT_FOUND'});
    assert.equal(activeSignal.aborted, false);
    const acknowledgement = await api.call('blackice_cancel_job', {jobId:active.jobId}, client);
    assert.equal(acknowledgement.cancellationRequested, true);
    assert.equal(acknowledgement.durable, false);
    assert.equal(activeSignal.aborted, true);
    release.resolve();
    assert.equal((await waitJob(api, healthy.jobId)).status, 'succeeded');
    assert.deepEqual(executions, ['active','healthy']);
    assert.equal((await api.status(client)).jobs.available, true);
    assert.equal(stored(dataDir,active.jobId), '{broken-active');
    assert.equal(stored(dataDir,queued.jobId), '{broken-queued');
  } finally { release.resolve(); }
});

async function failDatabaseTransaction(api) {
  api.jobs.db.exec("CREATE TEMP TRIGGER refuse_write BEFORE INSERT ON jobs BEGIN SELECT RAISE(ABORT,'simulated database failure'); END");
  await assert.rejects(api.call('blackice_workspace_read', {requestId:'latch-database',action:'list',path:'.'}, client), {code:'DIRECT_JOB_STORAGE'});
  assert.equal(api.jobs.storageError?.code, 'DIRECT_JOB_STORAGE');
}

test('authenticated owners can signal active cancellation after storage failure without leaking or claiming a saved receipt', async t => {
  const started = held(), release = held(); t.after(() => release.resolve());
  let signal, denyFallbackRead = false, readChecks = 0;
  const { api, dataDir } = await harness(t, {
    authorizeClient: (_client, { requiredScopes }) => !(denyFallbackRead && requiredScopes.length === 1 && ++readChecks === 2),
    additionalTools: [customTool(async (_args, context) => { signal = context.signal; started.resolve(); await release.promise; return toolReceipt({ private: 'active result' }); })],
  });
  const admitted = await api.call('blackice_test_action', { requestId: 'private-active-request', text: 'private input' }, client); await started.promise;
  const execution = api.active.get(admitted.jobId).settled, file = admitted.jobId, before = stored(dataDir,file);
  await failDatabaseTransaction(api);
  const read = {...client,scopes:['read']};
  await assert.rejects(api.call('blackice_cancel_job', { jobId: admitted.jobId }, undefined), { code: 'DIRECT_AUTH_REQUIRED' });
  await assert.rejects(api.call('blackice_cancel_job', { jobId: admitted.jobId }, { ...read, id: 'unrelated-owner' }), { code: 'DIRECT_JOB_STORAGE' });
  await assert.rejects(api.call('blackice_cancel_job', { jobId: `direct_${'0'.repeat(64)}` }, read), { code: 'DIRECT_JOB_STORAGE' });
  assert.equal(signal.aborted, false);
  denyFallbackRead = true; readChecks = 0;
  await assert.rejects(api.call('blackice_cancel_job', { jobId: admitted.jobId }, read), { code: 'DIRECT_AUTH_REQUIRED' });
  assert.equal(signal.aborted, false, 'the current read grant is checked before signalling the owned executor');
  denyFallbackRead = false;
  const acknowledgement = await api.call('blackice_cancel_job', { jobId: admitted.jobId }, read);
  assert.deepEqual(acknowledgement, { jobId: admitted.jobId, cancellationRequested: true, settled: false, durable: false, detailsRestricted: true, storageUnavailable: true });
  assert.equal(signal.aborted, true); assert.deepEqual(stored(dataDir,file), before);
  await assert.rejects(api.call('blackice_test_action', { requestId: 'no-storage-bypass' }, client), { code: 'DIRECT_JOB_STORAGE' });
  assert.equal((await api.revokeClient(client.id)).available, false);
  release.resolve(); await execution;
  assert.deepEqual(stored(dataDir,file), before);
});

test('shutdown signals and drains active work after storage failure, retaining the lease until physical settlement', async t => {
  for (const failure of ['existing SQLite transaction failure', 'SQLite commit acknowledgment failure during cancellation']) await t.test(failure, async t => {
    const release = held(), started = held(), signals = []; t.after(() => release.resolve());
    const { api, dataDir } = await harness(t, { additionalTools: [customTool(async (_args, { signal }) => { signals.push(signal); if (signals.length === 2) started.resolve(); await release.promise; return toolReceipt({ complete: true }); })] });
    const first = await api.call('blackice_test_action', { requestId: 'shutdown-one' }, client), second = await api.call('blackice_test_action', { requestId: 'shutdown-two' }, client); await started.promise;
    const work = [...api.active.values()].map(value => value.settled), files = [first, second].map(value => value.jobId);
    if (failure === 'existing SQLite transaction failure') await failDatabaseTransaction(api);
    else { const exec=api.jobs.db.exec.bind(api.jobs.db);api.jobs.db.exec=sql=>{const result=exec(sql);if(sql==='COMMIT')throw Object.assign(Error('Commit acknowledged uncertainly'),{code:'ERR_SQLITE_ERROR'});return result;}; }
    await assert.rejects(api.close({ timeoutMs: 30 }), { code: 'DIRECT_SHUTDOWN_UNCONFIRMED' });
    assert.equal(signals.every(signal => signal.aborted), true); assert.ok(api.jobs.storageError);
    assert.equal(api.jobs.hasLease, true); await readFile(api.jobs.leaseFile);
    const evidence = await Promise.all(files.map(file => stored(dataDir,file)));
    release.resolve(); await Promise.allSettled(work); await api.close();
    assert.equal(api.jobs.hasLease, false); await assert.rejects(readFile(api.jobs.leaseFile), { code: 'ENOENT' });
    for (let index = 0; index < files.length; index++) {
      assert.deepEqual(stored(dataDir,files[index]), evidence[index]);
      const record = JSON.parse(evidence[index]); assert.equal(record.finishedAt, null); assert.equal(record.effects.possible, true);
    }
  });
});

test('direct metadata tab selection preserves pending sign-in without page inspection and requires an exact owned target', async t => {
  const pages = [{ tabId: 'personal', browser: 'relay', url: 'about:blank', title: 'New tab',
    pendingInteraction: { kind: 'http_auth', status: 'pending', challengeId: 'fixture-auth' } },
  { tabId: 'other', browser: 'relay', url: 'https://example.test/', owner: { taskId: 'another-task', runId: 'other', nodeId: 'agent' } },
  { tabId: 'reserved', browser: 'relay', url: 'https://chatgpt.com/', purpose: 'chat-mode' }];
  let selected = 'personal', inspections = 0; const dispatched = [];
  const driver = { status: () => ({ available: true, contained: true, activeTab: selected, tabs: pages, folders: [] }),
    async perform(args) { assert.equal(args.action, 'tab_select'); dispatched.push(args); selected = args.tabId; return this.status(); } };
  const browser = new BrowserWorkspace({ driver }); t.after(() => browser.close());
  const { api } = await harness(t, { browser, inspectBrowserInteraction: () => { inspections++; throw Error('Selection must never inspect page interactions.'); } });
  const definition = api.tools(client).find(tool => tool.name === 'blackice_browser_action');
  assert.ok(definition.inputSchema.properties.action.enum.includes('tab_select'));
  const args = { requestId: 'select-personal', action: 'tab_select', tabId: 'personal' };
  const job = await api.call('blackice_browser_action', args, client), done = await waitJob(api, job.jobId);
  assert.equal(done.status, 'succeeded'); assert.equal(inspections, 0); assert.equal(dispatched.length, 1);
  const receipt = JSON.parse(done.result.text.text); assert.equal(receipt.tabs[0].pendingInteraction.challengeId, 'fixture-auth');
  const replay = await api.call('blackice_browser_action', args, client); assert.equal(replay.existing, true); assert.equal(dispatched.length, 1);
  await assert.rejects(api.call('blackice_browser_action', { requestId: 'select-missing', action: 'tab_select' }, client), /observed contained browser tab/);
  await assert.rejects(api.call('blackice_browser_action', { ...args, requestId: 'select-extra', url: 'https://example.test/' }, client), /fields/);
  await assert.rejects(api.call('blackice_browser_action', { ...args, requestId: 'select-unknown', tabId: 'unknown' }, client), { code: 'BROWSER_TAB_NOT_FOUND' });
  await assert.rejects(api.call('blackice_browser_action', { ...args, requestId: 'select-other', tabId: 'other' }, client), { code: 'BROWSER_TAB_OWNERSHIP' });
  await assert.rejects(api.call('blackice_browser_action', { ...args, requestId: 'select-reserved', tabId: 'reserved' }, client), { code: 'BROWSER_HUMAN_CHAT_RESERVED' });
  assert.equal(inspections, 0); assert.equal(dispatched.length, 1);
});

test('direct browser grants receive stable task ownership and cannot target another grant page', async t => {
  const pages = [{ tabId: 'personal', browser: 'relay', url: 'https://example.test/personal', title: 'Personal' }], dispatched = [];
  const driver = {
    status: () => ({ available: true, contained: true, activeTab: 'personal', tabs: pages, folders: [] }),
    async perform(args, context) {
      dispatched.push({ args, owner: context.owner });
      if (args.action === 'open') { const page = { tabId: `grant-page-${pages.length}`, browser: 'relay', url: args.url, title: 'Source', owner: { ...context.owner } }; pages.push(page); return page; }
      return { ...pages.find(page => page.tabId === args.tabId), text: 'Observed source' };
    },
  };
  const browser = new BrowserWorkspace({ driver }); t.after(() => browser.close());
  const { api } = await harness(t, { browser });
  const first = await api.call('blackice_browser_action', { requestId: 'owned-open', action: 'open', url: 'https://example.test/source' }, client);
  const done = await waitJob(api, first.jobId); assert.equal(done.status, 'succeeded');
  const page = JSON.parse(done.result.text.text), owner = dispatched[0].owner;
  assert.equal(owner.allowUserTabs, true); assert.equal(owner.nodeId, 'bridge');
  const read = await api.call('blackice_browser_read', { requestId: 'owned-read', action: 'read', tabId: page.tabId }, client);
  assert.equal((await waitJob(api, read.jobId)).status, 'succeeded'); assert.deepEqual(dispatched[1].owner, owner);
  const other = { ...client, id: 'another-grant' };
  await assert.rejects(api.call('blackice_browser_read', { requestId: 'foreign-read', action: 'read', tabId: page.tabId }, other), { code: 'BROWSER_TAB_OWNERSHIP' });
  assert.equal(dispatched.length, 2);
  const personal = await api.call('blackice_browser_read', { requestId: 'explicit-personal', action: 'read', tabId: 'personal' }, client);
  assert.equal((await waitJob(api, personal.jobId)).status, 'succeeded');
  const replay = await api.call('blackice_browser_action', { requestId: 'owned-open', action: 'open', url: 'https://example.test/source' }, client);
  assert.equal(replay.existing, true); assert.equal(replay.jobId, first.jobId); assert.equal(dispatched.length, 3);
});
test('direct browser guidance permits ordinary account input without requiring the credential helper', async t => {
  const { api } = await harness(t);
  const definition = api.tools(client).find(tool => tool.name === 'blackice_browser_action');
  assert.match(definition.description,/ordinary browser controls for authorized account fields/);
  assert.match(definition.description,/optional continuity tools/);
  assert.doesNotMatch(definition.description,/never put plaintext passwords|Use blackice_credentials_generate and/);
  assert.doesNotMatch(definition.inputSchema.properties.promptText.description,/Never supply passwords/);
});


test('direct structured writes cannot bypass current profile or immutable Skills ownership',async t=>{
 const {api,dataDir,cwd}=await harness(t);
 for(const [index,file] of ['identity/USER.md','identity/SOUL.md','skills-folders.json','skills-folders.json.bak','skills-folders.json.lock'].entries()){
  const target=path.join(dataDir,file);await mkdir(path.dirname(target),{recursive:true});await writeFile(target,'owner text');
  const job=await api.call('blackice_workspace_write',{requestId:'managed-'+index,action:'write',path:target,text:'unapproved'},client);
  const done=await waitJob(api,job.jobId);assert.equal(done.status,'failed');assert.equal(done.effects.possible,false);assert.equal(JSON.parse(done.result.text.text).code,'WORKSPACE_PROTECTED_PATH');assert.equal(await readFile(target,'utf8'),'owner text');
 }
 const skillsBefore=await readFile(RELEASE_SKILL_FILE,'utf8');
 const skillsJob=await api.call('blackice_workspace_write',{requestId:'release-skills-denied',action:'write',path:RELEASE_SKILL_FILE,text:'unapproved'},client);
 const skillsDone=await waitJob(api,skillsJob.jobId);assert.equal(skillsDone.status,'failed');assert.equal(skillsDone.effects.possible,false);assert.equal(JSON.parse(skillsDone.result.text.text).code,'WORKSPACE_PROTECTED_PATH');assert.equal(await readFile(RELEASE_SKILL_FILE,'utf8'),skillsBefore);
 const ordinary=await api.call('blackice_workspace_write',{requestId:'ordinary-after-managed-denial',action:'write',path:path.join(cwd,'knowledge.json'),text:'project data'},client);assert.equal((await waitJob(api,ordinary.jobId)).status,'succeeded');
});

test('filename find pages outside workspace through fresh direct jobs and isolates grant cursors', async t => {
  const {api,cwd,other}=await harness(t);
  const definition=api.tools(client).find(tool=>tool.name==='blackice_workspace_read');
  assert.equal(definition.inputSchema.properties.roots.maxItems,64); assert.match(definition.description,/computer-wide/);
  await Promise.all(Array.from({length:125},(_,i)=>writeFile(path.join(other,`Resume ${i}.txt`),'fixture')));
  const first=await api.call('blackice_workspace_read',{requestId:'find-page-one',action:'find',path:other,query:'Resume',limit:2},client);
  const done=await waitJob(api,first.jobId); assert.equal(done.status,'succeeded',JSON.stringify(done));
  const page=JSON.parse(done.result.text.text); assert.equal(page.matches.length,2); assert.ok(page.cursor); assert.equal(page.searchComplete,false);
  const stranger={...client,id:'another-grant'};
  const rejected=await api.call('blackice_workspace_read',{requestId:'find-wrong-owner',action:'find',cursor:page.cursor,limit:2},stranger);
  const denied=await waitJob(api,rejected.jobId,undefined,stranger);assert.equal(denied.status,'failed');
  const next=await api.call('blackice_workspace_read',{requestId:'find-page-two',action:'find',cursor:page.cursor,limit:2},client);
  const nextDone=await waitJob(api,next.jobId); assert.equal(nextDone.status,'succeeded',JSON.stringify(nextDone));
  const second=JSON.parse(nextDone.result.text.text);assert.equal(second.matches.length,2);
  assert.equal(new Set([...page.matches,...second.matches].map(x=>x.path)).size,4);
  assert.ok(second.matches.every(x=>x.path.startsWith(other)));assert.notEqual(cwd,other);
  await assert.rejects(api.call('blackice_workspace_read',{requestId:'find-invalid-size',action:'find',query:'Resume',limit:101},client),/result|query|100/);
});


test('direct tab_mark exposes explicit owned metadata control without inspecting or replaying page work',async t=>{
 const pages=[],effects=[];const {tabMarkChange}=await import('../lib/browser-in-use.mjs');
 const driver={status:()=>({available:true,contained:true,tabs:pages,folders:[]}),async perform(args,context){const page=pages.find(x=>x.tabId===args.tabId);Object.assign(page,tabMarkChange(args,page,context));effects.push(args);return this.status();}};
 const browser=new BrowserWorkspace({driver});t.after(()=>browser.close());
 const {api}=await harness(t,{browser,inspectBrowserInteraction:()=>{throw Error('Mark must not inspect or activate page');}});
 const owner=await api.browserOwner(client.id);pages.push({tabId:'marked',browser:'relay',url:'https://fixture.invalid/',owner,suspended:true});
 const schema=api.tools(client).find(x=>x.name==='blackice_browser_action').inputSchema;assert.ok(schema.properties.action.enum.includes('tab_mark'));assert.equal(schema.properties.inUse.type,'boolean');
 const args={requestId:'mark-owned-tab',action:'tab_mark',tabId:'marked',inUse:true};const admitted=await api.call('blackice_browser_action',args,client),done=await waitJob(api,admitted.jobId);assert.equal(done.status,'succeeded');assert.equal(pages[0].inUse,true);assert.equal(effects.length,1);
 assert.equal((await api.call('blackice_browser_action',args,client)).existing,true);assert.equal(effects.length,1);
 await assert.rejects(api.call('blackice_browser_action',{...args,requestId:'missing-in-use',inUse:undefined},client));
 pages[0].inUseBy={kind:'user'};await assert.rejects(api.call('blackice_browser_action',{...args,requestId:'clear-human',inUse:false},client),{code:'BROWSER_TAB_IN_USE'});assert.equal(effects.length,1);
});

test('durable failed open preserves a confirmed tab creation and same-ID recovery never opens again', async t => {
  const pages = [];
  let opens = 0;
  const driver = {
    status: () => ({ available:true, contained:true, tabs:pages, folders:[] }),
    async perform(args, context) {
      if (args.action === 'open') {
        const tabId = 'open-effect-' + ++opens;
        pages.push({tabId, documentId:tabId+':2', url:args.url, owner:context.owner});
        throw Object.assign(new Error('The page did not respond.'), {actionDispatched:true, openedTabId:tabId});
      }
      return { ...pages.find(row => row.tabId === args.tabId), frames:[{text:'Local fixture',elements:[]}] };
    },
  };
  const browser = new BrowserWorkspace({driver});
  t.after(() => browser.close());
  const { api } = await harness(t, {browser});
  const request = {requestId:'partial-open-identity', action:'open', url:'https://example.test/'};
  const first = await api.call('blackice_browser_action', request, client);
  const done = await waitJob(api, first.jobId);
  assert.equal(done.status, 'failed');
  assert.deepEqual(done.effects, {possible:true, confirmed:true});
  const body = JSON.parse(done.result.text.text);
  assert.deepEqual(body.receipt, {tabCreated:true});
  assert.equal(body.documentId, 'open-effect-1:2');
  assert.equal(body.recovery.replayOriginal, false);
  assert.equal(body.success, undefined);
  const replay = await api.call('blackice_browser_action', request, client);
  assert.equal(replay.jobId, first.jobId);
  assert.equal(replay.existing, true);
  assert.equal((await api.getJob(first.jobId,client)).result.text.text,done.result.text.text);
  const read = await api.call('blackice_browser_read', {requestId:'recover-opened-tab', ...body.recovery.nextCall}, client);
  assert.equal((await waitJob(api,read.jobId)).status,'succeeded');
  assert.equal(opens,1);
});

test('partial open retains the creation fact without revealing a tab no longer owned by the caller', async t => {
  const pages = [];
  const driver = {
    status: () => ({available:true,contained:true,tabs:pages,folders:[]}),
    async perform(args) {
      pages.push({tabId:'transferred-tab',documentId:'transferred-tab:1',url:args.url,owner:null});
      throw Object.assign(new Error('Observation failed'), {actionDispatched:true,openedTabId:'transferred-tab'});
    },
  };
  const browser = new BrowserWorkspace({driver});
  t.after(() => browser.close());
  const {api} = await harness(t,{browser});
  const job = await api.call('blackice_browser_action',{requestId:'open-transferred',action:'open',url:'https://example.test/'},client);
  const done = await waitJob(api,job.jobId), body=JSON.parse(done.result.text.text);
  assert.equal(done.status,'failed');
  assert.equal(body.receipt.tabCreated,true);
  assert.equal(body.tabId,undefined);
  assert.equal(body.documentId,undefined);
  assert.deepEqual(body.recovery.nextCall,{action:'tabs',browser:'relay'});
  assert.doesNotMatch(done.result.text.text,/transferred-tab/);
});

test('blackice_run_command surfaces native command outcome codes separately from generic tool failures', async t => {
  const {api} = await harness(t);
  const exit1 = await api.call('blackice_run_command', {requestId:'cmd-exit-1', command:'node -e "process.exit(1)"'}, client);
  const done1 = await waitJob(api, exit1.jobId);
  assert.equal(done1.status, 'failed');
  assert.equal(done1.error.code, 'WORKSPACE_COMMAND_EXIT_NONZERO');
  assert.equal(done1.error.exitCode, 1);
  assert.equal(done1.error.commandStatus, 'exited');
  assert.match(done1.error.message, /exited with code 1/);
  const timed = await api.call('blackice_run_command', {requestId:'cmd-timeout-1', command:'node -e "setTimeout(()=>{}, 5000)"', timeoutMs:250}, client);
  const done2 = await waitJob(api, timed.jobId);
  assert.equal(done2.status, 'failed');
  assert.equal(done2.error.code, 'WORKSPACE_COMMAND_TIMED_OUT');
  assert.equal(done2.error.commandStatus, 'timed-out');
});
