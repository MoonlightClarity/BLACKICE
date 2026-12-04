import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ProviderRuntime } from '../lib/providers.mjs';
import { MINIMAX_ACCOUNT, miniMaxPickerRows } from '../lib/minimax-account.mjs';

test('a cold run reports the exact reason when its native account has zero selectable models', async t => {
  const dataDir = await mkdtemp(path.join(tmpdir(),'minimax-no-compatible-models-'));
  const id = 'm:minimax:fixture:v:none-thinking', selected = MINIMAX_ACCOUNT + '::' + id;
  const reason = 'This MiniMax Code installation cannot use the advertised non-thinking variant.';
  const unavailableModels = [{id,name:'Fixture non-thinking',reason}];
  let catalog = {source:'MiniMax Code',models:[],unavailableModels};
  let discoveries = 0;
  const routes = new Map([[MINIMAX_ACCOUNT,{name:'MiniMax Code',picker:miniMaxPickerRows,
    discover:async () => { discoveries++; return catalog; },run:assert.fail}]]);
  const codex = {status:() => ({models:[]}),runAgent:assert.fail,close:async () => {}};
  await writeFile(path.join(dataDir,'providers.json'),JSON.stringify({version:1,defaultModel:selected,providers:[]}));
  const runtimes = [];
  async function start() {
    const runtime = new ProviderRuntime({dataDir,codex,nativeAccountRoutes:routes,fetchImpl:assert.fail});
    runtimes.push(runtime);
    return runtime.init();
  }
  t.after(async () => { for (const runtime of runtimes) await runtime.close(); await rm(dataDir,{recursive:true,force:true}); });
  const first = await start();
  assert.equal(discoveries,0);
  await assert.rejects(first.runAgent({cwd:dataDir,prompt:'Never sent'}), {code:'PROVIDER_UNAVAILABLE',message:reason});
  assert.equal(discoveries,1);
  function verify(runtime) {
    const status = runtime.status(), account = status.subscriptionProviders.find(row => row.id === MINIMAX_ACCOUNT);
    assert.equal(account.installed,true);
    assert.equal(account.available,false);
    assert.deepEqual(account.models,[]);
    assert.deepEqual(account.unavailableModels,unavailableModels);
    assert.equal(status.models.some(row => row.providerId === MINIMAX_ACCOUNT),false);
    assert.equal(status.defaultModelSelection,selected);
    assert.equal(status.defaultModelAvailable,false);
    assert.equal(status.defaultModelError,reason);
    assert.equal(runtime.resolveModel(selected).error,reason);
  }
  verify(first);
  await first.close();
  const restarted = await start();
  assert.equal(discoveries,2);
  verify(restarted);
  await assert.rejects(restarted.setDefaultModel(selected), {code:'INVALID_DEFAULT_MODEL',message:reason});
  for (const invalid of [
    {source:'MiniMax Code',models:[]},
    {source:'MiniMax Code',models:[],unavailableModels:[{id,name:'broken',reason:' '}]},
    {source:'MiniMax Code',unavailableModels},
    {source:'A different provider',models:[],unavailableModels},
  ]) {
    catalog = invalid;
    await assert.rejects(restarted.nativeAccounts.refresh(MINIMAX_ACCOUNT), /load its account models/);
    assert.equal(restarted.status().subscriptionProviders.some(row => row.id === MINIMAX_ACCOUNT),false);
    assert.equal(restarted.defaultModelStatus().defaultModelSelection,selected);
  }
});
