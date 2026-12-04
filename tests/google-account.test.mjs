import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ProviderRuntime } from '../lib/providers.mjs';
import { GOOGLE_ACCOUNT, googlePickerRows } from '../lib/google-account-chat.mjs';
import { MINIMAX_ACCOUNT } from '../lib/minimax-account.mjs';

const googleModel = 'gemini-3.8-flash-low';
const selection = GOOGLE_ACCOUNT + '::' + googleModel;
const oldThread = 'google_account_' + googleModel + '_00000000-0000-4000-8000-000000000000';
const googleCatalog = {source:'Google Antigravity', models:[{id:googleModel, name:'Gemini Flash Low'}]};

async function fixture(t, routes, config) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'google-account-'));
  await writeFile(path.join(dataDir,'providers.json'),JSON.stringify({version:1,defaultModel:'codex',providers:[],...config}));
  await writeFile(path.join(dataDir,'google-account-enabled.json'),'true');
  const codex = {status:() => ({models:[]}),runAgent:assert.fail,close:async () => {}};
  const runtime = await new ProviderRuntime({dataDir,codex,nativeAccountRoutes:routes,fetchImpl:assert.fail}).init();
  t.after(async () => { await runtime.close(); await rm(dataDir,{recursive:true,force:true}); });
  return {dataDir,runtime};
}

test('restored Antigravity retains an existing default, attributes historical sessions, and resumes the original model', async t => {
  const calls = [];
  const routes = new Map([[GOOGLE_ACCOUNT, {name:'Google Antigravity',discover:async () => googleCatalog,picker:googlePickerRows,
    run:async (options, permissions) => { calls.push({options,permissions}); return {threadId:options.threadId, output:'fixture'}; }}]]);
  const {dataDir,runtime} = await fixture(t,routes,{defaultModel:selection});
  assert.equal(runtime.store.defaultModel, selection);
  assert.equal(runtime.resolveModel(selection).available, true);
  assert.equal(runtime.status().models.find(row => row.id === selection).fixedEffort, 'low');
  assert.equal(await runtime.savedThreadModel(oldThread), selection);
  await runtime.setDefaultModel('codex');
  await runtime.nativeAccounts.setMiniMaxPermissions(true);
  assert.equal((await runtime.runAgent({threadId:oldThread,cwd:dataDir,prompt:'continue'})).threadId, oldThread);
  assert.equal(calls[0].options.model, googleModel);
  assert.equal(calls[0].permissions.fullPermissions, false);
  await assert.rejects(runtime.runAgent({threadId:oldThread,model:'codex',cwd:dataDir,prompt:'no'}), {code:'THREAD_MISMATCH'});
  assert.equal(calls.length, 1);
});

test('an unavailable Antigravity account preserves attribution and cannot fall back to Codex', async t => {
  const routes = new Map([[GOOGLE_ACCOUNT, {name:'Google Antigravity',discover:async () => { throw Error('CLI unavailable'); },
    picker:googlePickerRows,run:assert.fail}]]);
  const {dataDir,runtime} = await fixture(t,routes,{defaultModel:selection});
  assert.equal(runtime.store.defaultModel, selection);
  assert.equal(runtime.resolveModel(selection).available, false);
  assert.equal(await runtime.savedThreadModel(oldThread), selection);
  await assert.rejects(runtime.runAgent({threadId:oldThread,cwd:dataDir,prompt:'continue'}), /CLI unavailable/);
});

test('legacy API connections with a native provider ID never inherit native histories or get replaced during discovery', async t => {
  const miniModel = 'm:minimax:MiniMax-M4:v:';
  const miniThread = 'minimax_account_' + Buffer.from(miniModel).toString('base64url') + '.' + Buffer.from('test-session').toString('base64url');
  const routes = new Map([GOOGLE_ACCOUNT,MINIMAX_ACCOUNT].map(id => [id,{name:id,discover:assert.fail,picker:assert.fail,run:assert.fail}]));
  const providers = [...routes.keys()].map(id => ({id,type:'compatible',name:'Saved API',baseUrl:'http://127.0.0.1:11600/v1',enabled:true,models:[{id:'local'}]}));
  const {dataDir,runtime} = await fixture(t, routes, {providers});
  for (const [id, threadId, nativeModel] of [[GOOGLE_ACCOUNT,oldThread,selection], [MINIMAX_ACCOUNT,miniThread,MINIMAX_ACCOUNT+'::'+miniModel]]) {
    assert.equal(runtime.store.get(id).name, 'Saved API');
    assert.equal(await runtime.savedThreadModel(threadId), nativeModel);
    assert.equal(runtime.status().models.find(row => row.id === id+'::local').providerType, 'compatible');
    await assert.rejects(runtime.nativeAccounts.refresh(id), /saved API connection/i);
    await assert.rejects(runtime.runAgent({threadId,cwd:dataDir,prompt:'continue'}), {code:'PROVIDER_UNAVAILABLE'});
  }
});
