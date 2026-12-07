import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ProviderRuntime } from '../lib/providers.mjs';
import { GOOGLE_ACCOUNT } from '../lib/google-account-chat.mjs';
import { MINIMAX_ACCOUNT } from '../lib/minimax-account.mjs';

const googleModel = 'gemini-4-hydrogen-low';
const selection = GOOGLE_ACCOUNT + '::' + googleModel;
const oldThread = 'google_account_' + googleModel + '_00000000-0000-4000-8000-000000000000';

async function fixture(t, config) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'google-account-'));
  await writeFile(path.join(dataDir,'providers.json'),JSON.stringify({version:1,defaultModel:'codex',providers:[],...config}));
  await writeFile(path.join(dataDir,'google-account-enabled.json'),'true');
  const codex = {status:() => ({models:[]}),runAgent:assert.fail,close:async () => {}};
  const runtime = await new ProviderRuntime({dataDir,codex,fetchImpl:assert.fail}).init();
  t.after(async () => { await runtime.close(); await rm(dataDir,{recursive:true,force:true}); });
  return {dataDir,runtime};
}

test('retiring a previously enabled Antigravity account preserves saved attribution and prevents new or resumed model turns', async t => {
  const {dataDir,runtime} = await fixture(t, {defaultModel:selection});
  assert.equal(runtime.store.defaultModel, selection);
  assert.equal(runtime.resolveModel(selection).code, 'SUBSCRIPTION_PROVIDER_RETIRED');
  const status = runtime.status();
  assert.equal(status.defaultModelAvailable, false);
  assert.equal(status.subscriptionProviders.some(provider => provider.id === GOOGLE_ACCOUNT), false);
  assert.equal(status.nativeAccountIds.includes(GOOGLE_ACCOUNT), false);
  assert.equal(status.models.some(row => row.id.startsWith(GOOGLE_ACCOUNT + '::')), false);
  assert.equal(await runtime.savedThreadModel(oldThread), selection);
  await assert.rejects(runtime.setDefaultModel(selection), {code:'SUBSCRIPTION_PROVIDER_RETIRED'});
  for (const route of [{model:selection}, {model:'default'}, {threadId:oldThread}]) {
    await assert.rejects(runtime.runAgent({...route, cwd:dataDir, prompt:'continue'}), {code:'SUBSCRIPTION_PROVIDER_RETIRED'});
  }
});

test('legacy API connections with a native provider ID never inherit native histories or get replaced during discovery', async t => {
  const miniModel = 'm:minimax:MiniMax-M4:v:';
  const miniThread = 'minimax_account_' + Buffer.from(miniModel).toString('base64url') + '.' + Buffer.from('test-session').toString('base64url');
  const providers = [GOOGLE_ACCOUNT, MINIMAX_ACCOUNT].map(id => ({id,type:'compatible',name:'Saved API',baseUrl:'http://127.0.0.1:11600/v1',enabled:true,models:[{id:'local'}]}));
  const {dataDir,runtime} = await fixture(t, {providers});
  for (const [id, threadId, nativeModel] of [[GOOGLE_ACCOUNT,oldThread,selection], [MINIMAX_ACCOUNT,miniThread,MINIMAX_ACCOUNT+'::'+miniModel]]) {
    assert.equal(runtime.store.get(id).name, 'Saved API');
    assert.equal(await runtime.savedThreadModel(threadId), nativeModel);
    assert.equal(runtime.status().models.find(row => row.id === id+'::local').providerType, 'compatible');
    assert.equal(runtime.resolveModel(id+'::local').available, true);
    if (id === MINIMAX_ACCOUNT) await assert.rejects(runtime.nativeAccounts.refresh(id), /saved API connection/i);
    await assert.rejects(runtime.runAgent({threadId,cwd:dataDir,prompt:'continue'}), {code:'PROVIDER_UNAVAILABLE'});
  }
});
