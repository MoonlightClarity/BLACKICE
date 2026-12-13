import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {HarnessEngine} from '../lib/engine.mjs';
import {ConversationArchive} from '../lib/conversations.mjs';

test('closing the engine does not turn a failed turn into a changed one',()=>{
  const run={id:'run',status:'failed',settled:true,nodes:{},workflow:{edges:[]}};
  const view=closed=>HarnessEngine.prototype.snapshot.call({closed,executionStatus:()=>({availableSlots:closed?0:1}),conversationBusy:()=>false},run);
  assert.equal(view(true).canRetry,view(false).canRetry);
});

test('saving during quit stays quiet and reports how far it got',async t=>{
  const dataDir=await mkdtemp(path.join(os.tmpdir(),'conversation-shutdown-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));
  const run={id:'run-one',status:'completed',settled:true,input:'hello',createdAt:'2026-01-01T00:00:00.000Z',nodes:{},workflow:{nodes:[],edges:[]},events:[]};
  const engine=Object.assign(new EventEmitter(),{listRuns:()=>[structuredClone(run)],getRun:()=>structuredClone(run)});
  const archive=await new ConversationArchive({dataDir,engine}).init();
  let updates=0;const steps=[];archive.on('updated',()=>updates++);run.input='changed';
  await archive.close({trace:step=>steps.push(step)});
  assert.equal(updates,0);
  assert.equal((await archive.readFile(run.id)).input,'changed');
  assert.deepEqual([...new Set(steps)],['conversations.backlog','conversations.snapshot','conversations.capture','conversations.drain']);
});
