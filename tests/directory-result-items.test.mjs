import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {TaskExternalContextStore} from '../lib/task-external-context.mjs';
import {directoryResultItems} from '../lib/directory-result-items.mjs';

const call = {name: 'relay_directory_action', arguments: {action: 'focus', id: 'next'}};
const state = {version: 1, taskId: 'directory-test', revision: 43, actionRevision: 4, focus: 'next',
  actions: [{id: 'next', state: 'active', objective: 'Check all results'}],
  steering: {authority: 'human', requiresReplan: false}, planningChoice: {focus: 'next'},
  receipts: Array.from({length: 95}, (_, i) => ({
    id: 'receipt-'+i, actionId: 'prior', tool: 'relay_workspace', state: i === 3 ? 'unknown' : 'returned',
    success: i === 2 ? false : i === 3 ? null : true, note: 'additional receipt facts '.repeat(9)
  }))};
const directory = {promptView() { return {view: 'bounded-active-context'}; }};
const issue = (externalContextStore, args = call.arguments, snapshot = state) => directoryResultItems({
  directory, state: snapshot, call: {...call, arguments: args}, args, externalContextStore});
async function store(t) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'directory-result-'));
  t.after(() => rm(dataDir, {recursive: true, force: true}));
  return new TaskExternalContextStore({dataDir, taskId: state.taskId});
}
test('a receipt-heavy mutation preserves controls and failures and archives the exact revised ledger', async t => {
  const archive = await store(t);
  const old = JSON.stringify(state);
  const [item] = await issue(archive, {action: 'note', id: 'next', receipts: ['receipt-1']});
  const {fullReceiptArchive, deferredReceiptCount, receipts, ...rest} = JSON.parse(item.text);
  const {receipts: original, ...originalRest} = state;
  assert.deepEqual(rest, originalRest);
  assert.deepEqual(receipts, [original[1], original[2], original[3], ...original.slice(-8)]);
  assert.equal(deferredReceiptCount, 84);
  assert(archive.exposedReferences.has(fullReceiptArchive.reference));
  assert.equal(await readFile(archive.file(fullReceiptArchive.reference, '.txt'), 'utf8'), old);
  assert.equal(JSON.stringify(state), old);
  assert(item.text.length < old.length / 3);
});
test('explicit reads, small mutations, no archive, and failed archives preserve exact text', async t => {
  const archive = await store(t);
  const small = {...state, receipts: state.receipts.slice(0,4)};
  for(const [adapter,args,snapshot] of [[archive,{action:'read'},state],[archive,{action:'read',id:'next'},state],
    [archive,call.arguments,small],[undefined,call.arguments,state],
    [{thresholdBytes: 12000, save: async()=>{ throw new Error('unavailable'); }},call.arguments,state]]) {
    const items = await issue(adapter,args,snapshot);
    assert.deepEqual(items,[{type:'inputText',text:JSON.stringify(snapshot)}]);
  }
});
test('a large subtree read archives only its own state; an unscoped large read retains the existing bounded view',async t=>{
  const archive = await store(t), large = {...state, receipts: Array.from({length:260},(_,i)=>({...state.receipts[0],id:'r'+i}))};
  const [pointer,...others] = await issue(archive,{action:'read',id:'next'},large);
  assert.deepEqual(others,[]);
  const {reference} = JSON.parse(pointer.text);
  assert.equal(await readFile(archive.file(reference,'.txt'),'utf8'),JSON.stringify(large));
  const items = await issue(archive,{action:'read'},large);
  assert.deepEqual(JSON.parse(items.at(-1).text),directory.promptView());
});
