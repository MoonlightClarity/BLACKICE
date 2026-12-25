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

test('a filename search for an advisory application-history file is ordinary goal progress', () => {
  const priorSearch = {advanced:true,pending:{query:'application-history',nextCursor:'unused'},
    retained:[{sessionId:'stored'}],watermarks:[['scope',60000]]};
  const goal = {applicationHistoryFile:path.join(tmpdir(),'bound-applications.json')};
  // The designated history is advisory, so scanning for it is ordinary work
  // like any other filename search and never required progress.
  const searched = assessGoalProgress(goal, {goalEvidence:[{tool:'relay_find_files',
    searchCoverage:{query:'application-history'}}]}, priorSearch);
  assert.equal(searched.progress,true);
  assert.equal(searched.searchAdvanced,true);
  assert.deepEqual(searched.searchPending,priorSearch.pending);
  assert.equal(searched.progressKind,'host_observed_search_coverage');
  assert.deepEqual(searched.searchProgress,priorSearch.retained);
  assert.deepEqual(searched.searchWatermarks,priorSearch.watermarks);

  const useful = assessGoalProgress(goal,{goalEvidence:[{tool:'relay_find_files',
    searchCoverage:{query:'resume'}}]},priorSearch);
  assert.equal(useful.searchAdvanced,true);
  assert.equal(useful.progressKind,'host_observed_search_coverage');

  const unbound = assessGoalProgress({}, {goalEvidence:[{tool:'relay_find_files',
    searchCoverage:{query:'application-history'}}]},priorSearch);
  assert.equal(unbound.searchAdvanced,true);
});

test('an unreadable or missing history file reports unavailable and refuses nothing', async t => {
  const folder = await mkdtemp(path.join(tmpdir(), 'blackice-job-unavailable-'));
  t.after(() => rm(folder, {recursive:true, force:true}));
  const corrupt = path.join(folder, 'corrupt.json');
  await writeFile(corrupt, '{');
  const missing = path.join(folder, 'missing.json');
  for (const file of [corrupt, missing]) {
    const result = await checkGoalApplicationHistory(file, [ats]);
    assert.equal(result.sourceBound, true);
    assert.equal(result.results[0].disposition, 'unavailable');
    assert.match(result.guidance, /never stops an application/i);
    assert.match(result.guidance, /No disposition here blocks, delays or skips an application/);
  }
});

test('checkGoalApplicationHistory surfaces per-employer cap and saturated employers', async t => {
  const folder = await mkdtemp(path.join(tmpdir(), 'blackice-emp-cap-'));
  t.after(() => rm(folder, {recursive:true, force:true}));
  const file = path.join(folder, 'applications.json');
  await writeFile(file, JSON.stringify({applications:[
    {company:'Affirm',url:'https://job-boards.greenhouse.io/affirm/jobs/1',status:'submitted'},
    {company:'Affirm',url:'https://job-boards.greenhouse.io/affirm/jobs/2',status:'submitted'},
    {company:'Affirm',url:'https://job-boards.greenhouse.io/affirm/jobs/3',status:'submitted'},
  ]}));
  const nextAffirm = 'https://job-boards.greenhouse.io/affirm/jobs/4';
  const freshCo = 'https://job-boards.greenhouse.io/freshcompany/jobs/10';
  const result = await checkGoalApplicationHistory(file, [nextAffirm, freshCo], { objective: 'apply to jobs' });
  assert.equal(result.results[0].disposition, 'none');
  assert.equal(result.results[0].employerAtCap, true);
  assert.equal(result.results[0].employerPriorApplications, 3);
  assert.equal(result.results[1].employerAtCap, undefined);
  assert.deepEqual(result.saturatedEmployers, [{ employer: 'Affirm', count: 3 }]);
  assert.match(result.guidance, /employerAtCap/);
});
