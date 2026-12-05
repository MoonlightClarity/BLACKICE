import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DirectExecutionJobs } from '../lib/direct-execution-jobs.mjs';
import {
  decorateStoppedTabAdoption, stoppedBrowserOwnerStatus,
} from '../lib/browser-stopped-adoption.mjs';

test('owner snapshot merges unfinished and still-active jobs without reading another owner or duplicating rows', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'blackice-owner-snapshot-'));
  const jobs = new DirectExecutionJobs({dataDir: dir});
  t.after(async () => { await jobs.close(); await rm(dir, {recursive: true, force: true}); });
  await jobs.init();
  // Exercise the id tie-breaker on rows created within the same millisecond.
  t.mock.timers.enable({apis: ['Date'], now: Date.now()});
  const add = async (requestId, conversationId, browser = true) => (await jobs.admit({
    requestId, ownerId: 'test-client', client: {id: 'test-client', scopes: []},
    tool: browser ? 'blackice_browser_read' : 'blackice_workspace_read',
    arguments: browser ? {conversationId} : {}, requiredScopes: browser ? ['browser:read'] : ['files:read'],
    mutating: false,
  })).job;
  const older = await add('older', 'task-a');
  const pending = await add('pending', 'task-a');
  const settling = await add('settling', 'task-a');
  const foreign = await add('foreign', 'task-b');
  const file = await add('file', null, false);
  for (const job of [older, settling, foreign]) {
    await jobs.update(job.id, () => ({status: 'succeeded', result: {success: true}}));
  }
  const byOrder = rows => [...rows].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)).map(row => row.id);
  const ids = options => jobs.ownerSnapshot({ownerTaskId: 'task-a', ...options}).map(row => row.id);
  const activeIds = [pending.id, settling.id, settling.id, foreign.id, file.id, 'missing'];
  assert.deepEqual(ids({unfinishedOnly: true, activeIds}), byOrder([pending, settling]));
  assert.deepEqual(ids({unfinishedOnly: true, activeIds: []}), [pending.id]);
  assert.deepEqual(ids({unfinishedOnly: false, activeIds}), byOrder([older, pending, settling]));
  await jobs.update(pending.id, () => ({status: 'succeeded', result: {success: true}}));
  assert.deepEqual(ids({unfinishedOnly: true}), []);
  assert.deepEqual(ids({unfinishedOnly: true, activeIds: [pending.id]}), [pending.id]);
});

test('status resolves each complete owner once per projection while checking individual tabs and refreshing the next projection', () => {
  const owner = {taskId:'task', nodeId:'agent', runId:'run'};
  const other = {...owner, nodeId:'other'};
  const later = {...owner, runId:'later'};
  const status = {persistence: {healthy: true}, downloads: [], tabs: [
    {tabId:'one', owner}, {tabId:'two', owner:{...owner}}, {tabId:'other', owner:other},
    {tabId:'later', owner:later}, {tabId:'reserved', owner, userPinned:true},
  ]};
  let calls = 0;
  let available = true;
  const resolve = () => { calls++; return {eligible:available}; };
  assert.deepEqual(decorateStoppedTabAdoption(status, resolve).tabs.map(tab => tab.adoption.eligible), [true,true,true,true,false]);
  assert.equal(calls, 3);
  available = false;
  assert.deepEqual(decorateStoppedTabAdoption(status, resolve).tabs.map(tab => tab.adoption.eligible), [false,false,false,false,false]);
  assert.equal(calls, 6);
  assert.equal(decorateStoppedTabAdoption(status).tabs[0].adoption.eligible, false);
});

test('browser owner lifecycle ignores nonbrowser work but blocks an in-memory active terminal browser receipt', () => {
  const owner = {taskId:'chatgpt_' + 'a'.repeat(40), nodeId:'bridge'};
  owner.runId = owner.taskId;
  const active = new Map([['settling', {}]]);
  let rows = [{id:'settling', status:'succeeded', tool:'blackice_workspace_read', requiredScopes:['files:read']}];
  const direct = {active, jobs: {startup:{phase:'ready'}, ownerSnapshot: () => rows}};
  const engine = {runs:new Map()};
  assert.equal(stoppedBrowserOwnerStatus(owner, engine, direct).eligible, true);
  rows = [{...rows[0], tool:'blackice_browser_read', requiredScopes:['browser:read']}];
  assert.equal(stoppedBrowserOwnerStatus(owner, engine, direct).eligible, false);
  active.clear();
  assert.equal(stoppedBrowserOwnerStatus(owner, engine, direct).eligible, true);
});
