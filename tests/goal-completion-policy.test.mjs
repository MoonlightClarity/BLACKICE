import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeGoalCompletionOptions,
  goalCompletionChecklist,
  validateGoalCompletionReport,
  goalCompletionInstructions,
} from '../lib/goal-completion-policy.mjs';

const goal = completionCriteria => ({objective: 'Improve agent capabilities and report useful additions.', completionCriteria});
const evidenceFor = (value, evidence = 'The requested result was observed and reported.') =>
  goalCompletionChecklist(value).map(row => ({criterionId: row.id, evidence}));
const rejects = (fn, code, status = 400) => assert.throws(fn, error => {
  assert.equal(error.code, code);
  assert.equal(error.status, status);
  return true;
});

test('legacy and omitted settings default to objective mode without criteria', () => {
  assert.deepEqual(normalizeGoalCompletionOptions(), {completionMode: 'objective', completionCriteria: []});
  assert.deepEqual(normalizeGoalCompletionOptions({objective: 'A legacy goal.'}), {completionMode: 'objective', completionCriteria: []});
  assert.deepEqual(goalCompletionChecklist(), []);
  assert.deepEqual(normalizeGoalCompletionOptions({completionMode: undefined, completionCriteria: undefined}),
    {completionMode: 'objective', completionCriteria: []});
});

test('normalization preserves modes, trims requirements and does not mutate owner input', () => {
  const completionCriteria = Object.freeze(['  Report additions.  ', 'Explain\nrejected candidates.']);
  const input = Object.freeze({completionMode: 'manual', completionCriteria});
  const normalized = normalizeGoalCompletionOptions(input);
  assert.deepEqual(normalized, {completionMode: 'manual', completionCriteria: ['Report additions.', 'Explain\nrejected candidates.']});
  assert.notEqual(normalized.completionCriteria, completionCriteria);
  assert.equal(completionCriteria[0], '  Report additions.  ');
  assert.deepEqual(normalizeGoalCompletionOptions({completionCriteria: []}).completionCriteria, []);
});

test('invalid settings and unsupported modes fail visibly instead of choosing a default', () => {
  for (const input of [null, [], 'objective', 7])
    rejects(() => normalizeGoalCompletionOptions(input), 'GOAL_COMPLETION_INVALID');
  for (const completionMode of ['', 'automatic', 'ongoing', null, 1, false, {}])
    rejects(() => normalizeGoalCompletionOptions({completionMode}), 'GOAL_COMPLETION_INVALID');
});

test('criteria reject invalid entries and duplicates after trimming', () => {
  for (const completionCriteria of [null, 'Report additions.', {}, [''], ['   '], [null], [7], ['Bad\0requirement'], ['Same', ' Same ']])
    rejects(() => normalizeGoalCompletionOptions({completionCriteria}), 'GOAL_COMPLETION_INVALID');
  assert.deepEqual(normalizeGoalCompletionOptions({completionCriteria: ['Record A.', 'record A.']}).completionCriteria,
    ['Record A.', 'record A.'], 'distinct owner wording is not conflated by semantic normalization');
});

test('criterion limits allow their boundaries and reject count, per-entry and combined excess', () => {
  const maximumCount = Array.from({length: 32}, (_, index) => 'Requirement ' + index);
  assert.equal(normalizeGoalCompletionOptions({completionCriteria: maximumCount}).completionCriteria.length, 32);
  rejects(() => normalizeGoalCompletionOptions({completionCriteria: [...maximumCount, 'Another']}), 'GOAL_COMPLETION_INVALID');
  assert.equal(normalizeGoalCompletionOptions({completionCriteria: ['a'.repeat(2000)]}).completionCriteria[0].length, 2000);
  rejects(() => normalizeGoalCompletionOptions({completionCriteria: ['a'.repeat(2001)]}), 'GOAL_COMPLETION_INVALID');
  const maximumTotal = Array.from({length: 10}, (_, index) => String(index).repeat(2000));
  assert.equal(normalizeGoalCompletionOptions({completionCriteria: maximumTotal}).completionCriteria.join('').length, 20000);
  rejects(() => normalizeGoalCompletionOptions({completionCriteria: [...maximumTotal, 'x']}), 'GOAL_COMPLETION_INVALID');
});

test('checklist identity follows normalized text through reordering and changes on edits', () => {
  const original = goalCompletionChecklist(goal(['Report additions.', 'Verify the useful capability.']));
  const reordered = goalCompletionChecklist(goal([' Verify the useful capability. ', 'Report additions.']));
  assert.deepEqual(reordered, [original[1], original[0]]);
  assert.match(original[0].id, /^criterion_[a-f0-9]{64}$/);
  assert.equal(original[0].text, 'Report additions.');
  const edited = goalCompletionChecklist(goal(['Report additions and removal instructions.', 'Verify the useful capability.']));
  assert.notEqual(edited[0].id, original[0].id);
  assert.equal(edited[1].id, original[1].id);
});

test('complete criterion coverage returns trimmed evidence in current checklist order without mutation', () => {
  const value = goal(['Verify the useful capability.', 'Report the addition.']);
  const checklist = goalCompletionChecklist(value);
  const rows = Object.freeze([
    Object.freeze({criterionId: checklist[1].id, evidence: '  Report is visible in the conversation.  '}),
    Object.freeze({criterionId: checklist[0].id, evidence: '  Capability check completed successfully.  '}),
  ]);
  const args = Object.freeze({criteriaEvidence: rows});
  assert.deepEqual(validateGoalCompletionReport(value, args), {
    criteriaEvidence: [
      {criterionId: checklist[0].id, evidence: 'Capability check completed successfully.'},
      {criterionId: checklist[1].id, evidence: 'Report is visible in the conversation.'},
    ],
    scopeRationale: null,
  });
  assert.equal(rows[0].evidence, '  Report is visible in the conversation.  ');
});

test('missing criterion evidence identifies unmet coverage', () => {
  const value = goal(['Verify capability.', 'Report addition.']);
  const rows = evidenceFor(value);
  for (const args of [{}, {criteriaEvidence: []}, {criteriaEvidence: [rows[0]]}])
    rejects(() => validateGoalCompletionReport(value, args), 'GOAL_COMPLETION_CRITERIA_REQUIRED', 409);
  try {
    validateGoalCompletionReport(value, {criteriaEvidence: [rows[0]]});
    assert.fail('Incomplete coverage should fail.');
  } catch (error) {
    assert.deepEqual(error.missingCriterionIds, [rows[1].criterionId]);
  }
});

test('unknown, edited and removed criterion IDs cannot inherit earlier evidence', () => {
  const value = goal(['Report additions.']);
  const rows = evidenceFor(value);
  for (const args of [
    {criteriaEvidence: [{criterionId: 'criterion_unknown', evidence: 'Claim.'}]},
    {criteriaEvidence: [...rows, {criterionId: 'criterion_unknown', evidence: 'Claim.'}]},
  ]) rejects(() => validateGoalCompletionReport(value, args), 'GOAL_COMPLETION_CRITERIA_CHANGED', 409);
  rejects(() => validateGoalCompletionReport(goal(['Report additions and verification.']), {criteriaEvidence: rows}),
    'GOAL_COMPLETION_CRITERIA_CHANGED', 409);
  rejects(() => validateGoalCompletionReport(goal([]), {criteriaEvidence: rows, scopeRationale: 'The bounded objective is satisfied.'}),
    'GOAL_COMPLETION_CRITERIA_CHANGED', 409);
});

test('duplicate evidence cannot substitute for a missing criterion', () => {
  const value = goal(['Verify capability.', 'Report addition.']);
  const [row] = evidenceFor(value);
  rejects(() => validateGoalCompletionReport(value, {criteriaEvidence: [row, {...row}]}), 'GOAL_COMPLETION_REPORT_INVALID');
});

test('malformed reports and evidence fail visibly', () => {
  const value = goal(['Report addition.']);
  const [row] = evidenceFor(value);
  for (const args of [null, [], 'done'])
    rejects(() => validateGoalCompletionReport(value, args), 'GOAL_COMPLETION_REPORT_INVALID');
  for (const criteriaEvidence of [null, {}, 'done', [null], ['done'], [{evidence: 'Claim.'}], [{criterionId: '', evidence: 'Claim.'}]])
    rejects(() => validateGoalCompletionReport(value, {criteriaEvidence}), 'GOAL_COMPLETION_REPORT_INVALID');
  for (const evidence of ['', '   ', null, 7, {}, 'Bad\0evidence', 'x'.repeat(4001)])
    rejects(() => validateGoalCompletionReport(value, {criteriaEvidence: [{...row, evidence}]}), 'GOAL_COMPLETION_REPORT_INVALID');
});

test('evidence size limits allow full supported reports and reject combined excess', () => {
  const value = goal(Array.from({length: 5}, (_, index) => 'Criterion ' + index));
  const report = validateGoalCompletionReport(value, {criteriaEvidence: evidenceFor(value, 'x'.repeat(4000))});
  assert.equal(report.criteriaEvidence.reduce((total, row) => total + row.evidence.length, 0), 20000);
  const excessive = goal(Array.from({length: 6}, (_, index) => 'Criterion ' + index));
  rejects(() => validateGoalCompletionReport(excessive, {criteriaEvidence: evidenceFor(excessive, 'x'.repeat(4000))}),
    'GOAL_COMPLETION_REPORT_INVALID');
  rejects(() => validateGoalCompletionReport(value, {criteriaEvidence: Array.from({length: 33}, () => ({}))}),
    'GOAL_COMPLETION_REPORT_INVALID');
});

test('ongoing mode refuses completion even with otherwise complete evidence and never mutates state', () => {
  const value = Object.freeze({...goal(Object.freeze(['Report addition.'])), completionMode: 'manual', status: 'active'});
  rejects(() => validateGoalCompletionReport(value, {
    criteriaEvidence: evidenceFor(value),
    scopeRationale: 'Everything selected in this batch is finished.',
  }), 'GOAL_COMPLETION_MANUAL', 409);
  rejects(() => validateGoalCompletionReport({completionMode: 'manual'}, {
    scopeRationale: 'No useful step remains.',
  }), 'GOAL_COMPLETION_MANUAL', 409);
  assert.equal(value.status, 'active');
});

test('goals without criteria require an explicit nonblank scope rationale', () => {
  for (const args of [{}, {scopeRationale: null}, {scopeRationale: ''}, {scopeRationale: '  '}, {criteriaEvidence: []}])
    rejects(() => validateGoalCompletionReport({objective: 'Research useful skills.'}, args), 'GOAL_COMPLETION_SCOPE_REQUIRED', 409);
  const report = validateGoalCompletionReport({objective: 'Investigate the bounded question.'}, {
    scopeRationale: '  The requested comparison is complete, and the available results resolve the question.  ',
  });
  assert.deepEqual(report, {criteriaEvidence: [], scopeRationale: 'The requested comparison is complete, and the available results resolve the question.'});
});

test('scope rationale has a bounded text contract and is optional with explicit criteria', () => {
  assert.equal(validateGoalCompletionReport({}, {scopeRationale: 'x'.repeat(4000)}).scopeRationale.length, 4000);
  for (const scopeRationale of [7, {}, [], 'Bad\0rationale', 'x'.repeat(4001)])
    rejects(() => validateGoalCompletionReport({}, {scopeRationale}), 'GOAL_COMPLETION_REPORT_INVALID');
  const value = goal(['Find and report one suitable skill.']);
  for (const scopeRationale of [undefined, null, '', '  '])
    assert.equal(validateGoalCompletionReport(value, {criteriaEvidence: evidenceFor(value), scopeRationale}).scopeRationale, null);
  assert.equal(validateGoalCompletionReport(value, {
    criteriaEvidence: evidenceFor(value), scopeRationale: '  The owner requested one suitable result.  ',
  }).scopeRationale, 'The owner requested one suitable result.');
});

test('a finite owner-defined criterion can complete without invented counts or a generic scope hurdle', () => {
  const value = goal(['Find and report one suitable skill.']);
  const report = validateGoalCompletionReport(value, {
    criteriaEvidence: evidenceFor(value, 'One suitable addition was checked and its location and purpose were reported.'),
  });
  assert.equal(report.criteriaEvidence.length, 1);
  assert.equal(report.scopeRationale, null);
});

test('validation records claims without pretending to judge their semantics', () => {
  const arbitraryClaim = 'This is an agent rationale; structural validation does not establish its truth.';
  assert.equal(validateGoalCompletionReport({}, {scopeRationale: arbitraryClaim}).scopeRationale, arbitraryClaim);
  const value = goal(['A plainly stated owner condition.']);
  const evidence = 'The caller remains responsible for the factual support of this claim.';
  assert.equal(validateGoalCompletionReport(value, {criteriaEvidence: evidenceFor(value, evidence)}).criteriaEvidence[0].evidence, evidence);
});

test('instructions retain the objective, explain current report fields and distinguish stop modes', () => {
  const value = goal(['Report the addition.']);
  const instructions = goalCompletionInstructions(value);
  assert.ok(instructions.includes('supplement that objective; they do not replace or narrow it'));
  assert.ok(instructions.includes(goalCompletionChecklist(value)[0].id));
  assert.ok(instructions.includes('scopeRationale is optional'));
  assert.ok(instructions.includes('not independent verification'));
  const defaultInstructions = goalCompletionInstructions({});
  assert.ok(defaultInstructions.includes('include a nonblank scopeRationale'));
  assert.ok(defaultInstructions.includes('agent-selected limits'));
  assert.ok(defaultInstructions.includes('failed approach'));
  assert.ok(defaultInstructions.includes('do not invent minimum counts, required categories or sources'));
  const ongoingInstructions = goalCompletionInstructions({...value, completionMode: 'manual'});
  const completionStep = 'call relay_goal complete with the observed evidence before your final reply';
  assert.ok(instructions.includes(completionStep));
  assert.ok(defaultInstructions.includes(completionStep));
  assert.ok(!ongoingInstructions.includes(completionStep));
  assert.ok(ongoingInstructions.includes('Do not call relay_goal complete'));
  assert.ok(ongoingInstructions.includes('This mode adds no action approvals'));
  assert.ok(ongoingInstructions.includes('do not invent busywork'));
});
