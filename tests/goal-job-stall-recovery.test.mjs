import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkGoalApplicationHistory, applicationHistoryInstructions } from '../lib/goal-application-history.mjs';
import { assessGoalProgress } from '../lib/goal-recovery-policy.mjs';

const ats = 'https://jobs.ashbyhq.com/example/11111111-1111-4111-8111-111111111111';
const unsupported = 'https://jobs.twilio.com/careers/apply?pid=1099557072880';

test('unsupported ATS URL is reported as unrecognized without a misleading repeat-inspection prerequisite', async t => {
  const folder = await mkdtemp(path.join(tmpdir(), 'blackice-job-stall-'));
  t.after(() => rm(folder, {recursive:true, force:true}));
  const file = path.join(folder, 'application-history.json');
  await writeFile(file, JSON.stringify({entries:[{url:ats,status:'confirmed'}]}));
  const result = await checkGoalApplicationHistory(file, [unsupported, ats]);
  assert.equal(result.sourceBound, true);
  assert.deepEqual(result.results[0], {index:1,disposition:'unresolved',
    reason:'ats_requisition_not_recognized',retrySameUrl:false});
  assert.equal(result.results[1].disposition, 'confirmed');
  assert.match(result.guidance, /do not repeatedly retry an unchanged URL/);
  assert.match(applicationHistoryInstructions, /do not repeatedly inspect that same unchanged URL/);
});

test('cursor churn for an already-bound application-history file cannot masquerade as goal progress', () => {
  const priorSearch = {advanced:true,pending:{query:'application-history',nextCursor:'unused'},
    retained:[{sessionId:'stored'}],watermarks:[['scope',60000]]};
  const goal = {applicationHistoryFile:path.join(tmpdir(),'bound-applications.json')};
  const stalled = assessGoalProgress(goal, {goalEvidence:[{tool:'relay_find_files',
    searchCoverage:{query:'application-history'}}]}, priorSearch);
  assert.equal(stalled.progress,false);
  assert.equal(stalled.searchAdvanced,false);
  assert.equal(stalled.searchPending,null);
  assert.equal(stalled.progressKind,'unverified');
  assert.deepEqual(stalled.searchProgress,priorSearch.retained);
  assert.deepEqual(stalled.searchWatermarks,priorSearch.watermarks);

  const useful = assessGoalProgress(goal,{goalEvidence:[{tool:'relay_find_files',
    searchCoverage:{query:'resume'}}]},priorSearch);
  assert.equal(useful.searchAdvanced,true);
  assert.equal(useful.progressKind,'host_observed_search_coverage');

  const unbound = assessGoalProgress({}, {goalEvidence:[{tool:'relay_find_files',
    searchCoverage:{query:'application-history'}}]},priorSearch);
  assert.equal(unbound.searchAdvanced,true);
});
