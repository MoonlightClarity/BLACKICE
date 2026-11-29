import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import {HarnessEngine} from '../lib/engine.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const source = 'USER: retain the source\n' + 'past tool observation\n'.repeat(5000);
const projected = 'USER: retain the source\n' + 'shortened observation\n'.repeat(50);
const workspace = [{name:'relay_workspace'}];

async function fixture(t, overrides={}) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'blackice-early-handoff-'));
  t.after(() => rm(dataDir,{recursive:true,force:true}));
  const limits = {effectiveWindowTokens:200000,inputBudgetTokens:180000,compactAtTokens:150000,autoCompact:true,...overrides};
  const engine = Object.assign(Object.create(HarnessEngine.prototype),{
    runtime:{supportsContinuityCompaction:true},dataDir,handoffLimits:()=>limits,
  });
  const handoff = {context:source,projectedContext:projected,sourceRunId:'original',to:'codex'};
  return {dataDir,handoff,fit:(tools=workspace,options={})=>engine.fitHandoff(handoff,{}, {},'continue','',tools,options)};
}

test('material under-budget history uses retrievable archives, including on retry', async t=>{
  const {handoff,fit} = await fixture(t);
  const first = await fit();
  assert.equal(first.continuity.method,'archived-tool-projection');
  assert.equal(first.continuity.nativeCompactionAvoided,false);
  assert.equal(first.runtimeContinuity,undefined);
  assert(first.prompt.includes(projected) && first.prompt.includes(handoff.archivePath));
  assert.equal(await readFile(handoff.archivePath,'utf8'),source);
  assert.equal(await readFile(handoff.checkpointPath,'utf8'),projected);
  assert.equal(path.basename(handoff.archivePath),hash(source)+'.txt');
  assert.equal(path.basename(handoff.checkpointPath),hash(projected)+'.txt');
  assert.equal((await fit()).prompt,first.prompt);
});

test('under-budget projection stays optional without retrieval, opt-in or material savings', async t=>{
  for (const scenario of ['no-tool','disabled','small-saving']) {
    const {fit,handoff,dataDir} = await fixture(t,{autoCompact:scenario!=='disabled'});
    if (scenario==='small-saving') handoff.projectedContext=source.slice(0,-80);
    const value=await fit(scenario==='no-tool'?[]:workspace);
    assert.equal(value.continuity.method,'saved-messages',scenario);
    assert(value.prompt.includes(source));
    assert.equal(value.runtimeContinuity,undefined);
    assert.deepEqual(await readdir(dataDir),[]);
  }
});

test('archive I/O failure leaves an under-budget turn runnable with exact history', async t=>{
  for (const stage of ['transcript','projection']) {
    const {dataDir,fit} = await fixture(t);
    const archive=path.join(dataDir,'context-archives');
    if (stage==='transcript') await writeFile(archive,'occupied');
    else await mkdir(path.join(archive,hash(projected)+'.txt'),{recursive:true});
    const value=await fit();
    assert.equal(value.continuity.method,'saved-messages');
    assert.equal(value.continuity.projectionFallback,stage+'-archive-unavailable');
    assert(value.prompt.includes(source));
    assert.equal(value.runtimeContinuity,undefined);
  }
});

test('explicit manual and oversized handoffs retain native compaction',async t=>{
  for(const manual of [false,true]){
    const {fit}=await fixture(t,manual?{}:{inputBudgetTokens:10000,compactAtTokens:8000});
    const value=await fit(manual?workspace:[],{manual});
    assert.equal(value.continuity.method,'automatic-compaction');
    assert.equal(value.runtimeContinuity.text,source);
  }
});
