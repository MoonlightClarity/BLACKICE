import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import {HarnessEngine} from '../lib/engine.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const marker = 'AUTOMATIC_DISPATCH_BOILERPLATE_8093';
const objective = 'Finish the requested local fixture work and verify its result.';
const event = (type, text, rest = {}) => ({nodeId: 'agent', data: {type, text, ...rest}});

function goalRun(index, overrides = {}) {
  return {
    id: 'goal-turn-' + index, taskId: 'root', kind: 'continuation',
    goalDispatch: {conversationId: 'root', goalId: 'goal', generation: 1, epoch: 1},
    goal: {id: 'goal', generation: 1, objective, automatic: true},
    input: marker + '\n' + objective + '\n' + ('Preserve scope and continue authorized work. '.repeat(65)) + '\nHost work period ' + index,
    events: [event('message', 'Work-period report ' + index)],
    ...overrides,
  };
}

function wireRecord(run, {unknown = false} = {}) {
  return {
    runId: run.id, taskId: run.taskId, nodeId: 'agent', callId: 'receipt-' + run.id,
    source: 'delivered-text', delivery: 'local-stream-write-not-provider-consumption',
    tool: 'relay_workspace', action: unknown ? 'run' : 'read',
    kind: unknown ? 'uncertain_external_effect' : 'observation', success: !unknown,
    ...(unknown ? {effectStatus: 'UNKNOWN', actionDispatched: true} : {}),
    text: unknown ? 'Original operation outcome is unknown.' : 'CURRENT_STATE_8429',
    resultTextSha256: hash('receipt-' + run.id),
  };
}

async function fixture(t) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'blackice-goal-history-'));
  t.after(() => rm(dataDir, {recursive: true, force: true}));
  const engine = Object.assign(Object.create(HarnessEngine.prototype), {
    dataDir, runtime: {supportsContinuityCompaction: true, runAgent() { assert.fail('Projection must not start a model.'); }},
    confirmedHandoffWindow: () => ({}), isolatedNativeHistory: () => true,
    handoffLimits: () => ({effectiveWindowTokens: 200000, inputBudgetTokens: 180000, compactAtTokens: 150000, autoCompact: true}),
  });
  return {engine, dataDir};
}

test('Goal checkpoint removes repeated host dispatch requests while preserving exact archive and current evidence', async t => {
  const {engine} = await fixture(t), node = {id: 'agent', model: 'test'};
  const runs = [{id: 'root', taskId: 'root', input: 'ACTUAL_USER_REQUEST_3841', events: []},
    ...Array.from({length: 40}, (_, i) => goalRun(i))];
  runs[9].events.push(event('steer', 'ACCEPTED_USER_CORRECTION_7521', {accepted: true}));
  runs[9].events.push(event('steer', 'REJECTED_USER_DIRECTION_1693', {accepted: false}));
  for (const run of [runs[1], runs.at(-1)]) {
    run.toolContinuity = {version: 1, records: [wireRecord(run, {unknown: run === runs[1]})], omittedRecords: 0};
  }
  const unchanged = JSON.stringify(runs);
  const handoff = {...engine.savedHandoff(runs, node, {}), to: node.model, sourceRunId: runs.at(-1).id};
  const original = handoff.context, projected = handoff.projectedContext;
  assert.equal(original.split(marker).length - 1, 40);
  assert.equal(projected.split(marker).length - 1, 2, 'Only the first and latest bound automatic request belong in the checkpoint.');
  assert(projected.length < original.length / 3);
  assert(projected.includes('ACTUAL_USER_REQUEST_3841'));
  assert(projected.includes('USER DIRECTION: ACCEPTED_USER_CORRECTION_7521'));
  assert(!projected.includes('REJECTED_USER_DIRECTION_1693'));
  for (let i = 0; i < 40; i++) assert(projected.includes('ASSISTANT REPORT: Work-period report ' + i));
  assert(projected.includes('receipt-goal-turn-0') && projected.includes('"effectStatus":"UNKNOWN"'));
  assert(projected.includes('CURRENT_STATE_8429'));
  const fitted = await engine.fitHandoff(handoff, node, {}, 'CURRENT_USER_REQUEST_5912', '',
    [{name: 'relay_workspace'}]);
  assert.equal(fitted.continuity.method, 'archived-tool-projection');
  assert.equal(fitted.runtimeContinuity, undefined);
  assert(fitted.prompt.includes('CURRENT_USER_REQUEST_5912') && fitted.prompt.includes(handoff.archivePath));
  assert.equal(await readFile(handoff.archivePath, 'utf8'), original);
  assert.equal(await readFile(handoff.checkpointPath, 'utf8'), projected);
  assert.equal(path.basename(handoff.archivePath), hash(original) + '.txt');
  assert.equal(path.basename(handoff.checkpointPath), hash(projected) + '.txt');
  assert.equal(fitted.continuity.sourceChars, original.length);
  assert.equal(fitted.continuity.retainedChars, projected.length);
  assert.equal(fitted.continuity.omittedChars, original.length - projected.length);
  assert.equal(fitted.continuity.truncated, true);
  assert.equal(JSON.stringify(runs), unchanged);
});

test('repeated automatic Goal requests can be projected without tool records, but native isolation remains required', async t => {
  const {engine} = await fixture(t), runs = Array.from({length: 20}, (_, i) => goalRun(i));
  const node = {id: 'agent', model: 'test'};
  const handoff = engine.savedHandoff(runs, node, {});
  assert.equal(typeof handoff.projectedContext, 'string');
  assert.equal(handoff.projectedContext.split(marker).length - 1, 2);
  assert.equal(handoff.context.split(marker).length - 1, 20);
  engine.isolatedNativeHistory = () => false;
  assert.equal(engine.savedHandoff(runs, node, {}).projectedContext, undefined);
});

test('projection locators identify exact omitted inputs without modifying saved runs', async () => {
  const {goalDispatchInputProjection} = await import('../lib/goal-history-projection.mjs');
  const runs = Array.from({length: 4}, (_, i) => goalRun(i)), before = JSON.stringify(runs);
  const map = goalDispatchInputProjection(runs);
  assert.deepEqual([...map.keys()], ['goal-turn-1', 'goal-turn-2']);
  for (const run of runs.slice(1, -1)) {
    const text = map.get(run.id), locator = JSON.parse(text.slice(text.indexOf('{'), -1));
    assert.equal(locator.source, 'host-goal-dispatch');
    assert.equal(locator.authority, 'none');
    assert.equal(locator.runId, run.id);
    assert.equal(locator.goalId, run.goal.id);
    assert.equal(locator.conversationId, run.taskId);
    assert.equal(locator.generation, run.goal.generation);
    assert.equal(locator.originalChars, run.input.length);
    assert.equal(locator.inputSha256, hash(run.input));
    assert.match(text, /exact input remains in the linked original transcript/);
    assert(text.length < run.input.length);
  }
  assert.equal(JSON.stringify(runs), before);
});

test('each conversation, Goal, generation and changed objective retains its own first and latest request', async () => {
  const {goalDispatchInputProjection} = await import('../lib/goal-history-projection.mjs');
  const scopes = [
    {taskId: 'root', id: 'goal', generation: 1, objective},
    {taskId: 'other-root', id: 'goal', generation: 1, objective},
    {taskId: 'root', id: 'other-goal', generation: 1, objective},
    {taskId: 'root', id: 'goal', generation: 2, objective},
    {taskId: 'root', id: 'goal', generation: 1, objective: 'Changed owner objective.'},
  ];
  const runs = [];
  for (let i = 0; i < 3; i++) for (let j = 0; j < scopes.length; j++) {
    const scope = scopes[j];
    runs.push(goalRun(j + '-' + i, {taskId: scope.taskId,
      goal: {id: scope.id, generation: scope.generation, objective: scope.objective, automatic: true},
      goalDispatch: {conversationId: scope.taskId, goalId: scope.id, generation: scope.generation, epoch: 1}}));
  }
  assert.deepEqual([...goalDispatchInputProjection(runs).keys()], scopes.map((_, j) => 'goal-turn-' + j + '-1'));
});

test('compact checkpoint rows resolve to the original dispatch through interleaved TURN and task headers', async t => {
  const {engine} = await fixture(t);
  const runs = [];
  const scopes = [
    {task: 'root', goal: 'goal', generation: 1, objective},
    {task: 'root', goal: 'goal', generation: 1, objective: 'Changed objective'},
    {task: 'root', goal: 'goal', generation: 2, objective},
    {task: 'other-task', goal: 'other-goal', generation: 1, objective},
  ];
  for (let turn = 0; turn < 20; turn++) {
    for (const [index, scope] of scopes.entries()) {
      const run = goalRun(index + '-' + turn, {taskId: scope.task,
        goal: {id: scope.goal, generation: scope.generation, objective: scope.objective, automatic: true},
        goalDispatch: {conversationId: scope.task, goalId: scope.goal, generation: scope.generation, epoch: 1}});
      run.events.unshift(event('message', 'Commentary for ' + run.id, {phase: 'commentary'}));
      runs.push(run);
    }
  }
  const {context, projectedContext} = engine.savedHandoff(runs, {id: 'agent', model: 'test'}, {});
  const legends = new Map(), turns = new Map(runs.map(run => [run.id, run]));
  let seen = 0;
  for (const block of projectedContext.split(/(?=^TURN )/m).filter(Boolean)) {
    const [, id, task] = /^TURN ([\w-]+) \(task ([\w-]+)\)/.exec(block);
    const run = turns.get(id);
    assert(block.includes('ASSISTANT REPORT: Commentary for ' + id));
    assert(block.includes('ASSISTANT REPORT: Work-period report ' + id.slice('goal-turn-'.length)));
    const legend = /\[(D\d+): archived host-goal-dispatch, authority none\..+? Goal ([\w-]+), generation (\d+), first TURN ([\w-]+)\./.exec(block);
    if (legend) {
      const [, label, goalId, generation, firstId] = legend;
      assert(!legends.has(label));
      legends.set(label, {goalId, generation: Number(generation), first: turns.get(firstId)});
    }
    const row = /\[(D\d+) (\d+) ([a-f0-9]{64})\]/.exec(block);
    if (!row) {
      assert(block.includes(run.input));
      continue;
    }
    const [, label, chars, digest] = row, scope = legends.get(label);
    assert.equal(scope.goalId, run.goal.id);
    assert.equal(scope.generation, run.goal.generation);
    assert.equal(scope.first.goal.objective, run.goal.objective);
    assert.equal(scope.first.taskId, task);
    assert.equal(task, run.goalDispatch.conversationId);
    assert.equal(Number(chars), run.input.length);
    assert.equal(digest, hash(run.input));
    assert(context.includes('TURN ' + id + ' (task ' + task + ')\nGOAL DISPATCH: ' + run.input));
    seen++;
  }
  assert.equal(legends.size, scopes.length);
  assert.equal(seen, 18 * scopes.length);
});

test('unbound, malformed, retried and user-owned inputs remain exact', async () => {
  const {goalDispatchInputProjection} = await import('../lib/goal-history-projection.mjs');
  const invalid = [
    run => { delete run.goalDispatch; },
    run => { delete run.goal; },
    run => { run.goal.automatic = false; },
    run => { run.goalDispatch.conversationId = 'another-task'; },
    run => { run.goalDispatch.goalId = 'another-goal'; },
    run => { run.goalDispatch.generation = 2; },
    run => { run.goal.generation = run.goalDispatch.generation = -1; },
    run => { run.goal.objective = ''; },
    run => { run.goal.id = '../not-an-id'; run.goalDispatch.goalId = run.goal.id; },
    run => { run.kind = 'start'; },
    run => { run.retryOf = 'original'; },
    run => { run.userRequestRunId = 'original'; },
    run => { run.input = null; },
    run => { run.id = '../invalid'; },
  ];
  for (const change of invalid) {
    const runs = Array.from({length: 3}, (_, i) => goalRun(i));
    change(runs[1]); const before = JSON.stringify(runs);
    assert.equal(goalDispatchInputProjection(runs).size, 0);
    assert.equal(JSON.stringify(runs), before);
  }
  assert.equal(goalDispatchInputProjection(null).size, 0);
  assert.equal(goalDispatchInputProjection([null, {}, 'not a run']).size, 0);
});

test('duplicate run identities and already short requests are never rewritten', async () => {
  const {goalDispatchInputProjection} = await import('../lib/goal-history-projection.mjs');
  const duplicate = [goalRun(0), goalRun(1), goalRun(1), goalRun(2)];
  assert.equal(goalDispatchInputProjection(duplicate).size, 0);
  const short = Array.from({length: 3}, (_, i) => goalRun(i, {input: 'Continue.'}));
  assert.equal(goalDispatchInputProjection(short).size, 0);
});

test('fresh Goal dispatch restores the working evidence and current request without replaying old status reports', async t => {
  const {engine} = await fixture(t);
  const node = {id: 'agent', model: 'test'};
  const runs = [{id:'root', taskId:'root', input:'Find the remaining candidates.', events:[]},
    ...Array.from({length:48}, (_, i) => goalRun(i))];
  runs[4].events.push(event('steer', 'Exclude already screened entries.', {accepted:true}));
  runs[6].events.push(event('steer', 'Rejected direction.', {accepted:false}));
  runs[8].toolContinuity = {version:1, records:[wireRecord(runs[8], {unknown:true})], omittedRecords:0};
  const last = runs.at(-1);
  runs.at(-2).events = [event('message','Selected candidate 46 before the next turn failed to open.',
    {phase:'commentary',source:'goal-continuation-start-failure'})];
  last.events.unshift(event('message','Checking the same source again.',{phase:'commentary'}));
  last.toolContinuity = {version:1, records:[wireRecord(last)], omittedRecords:0};
  const before = JSON.stringify(runs);
  const history = engine.savedHandoff(runs, node, {}, last.goalDispatch);
  const handoff = {...history, to:node.model, sourceRunId:last.id};
  const current = 'CURRENT GOAL DISPATCH\nChoose the next distinct candidate.';
  const fitted = await engine.fitHandoff(handoff,node,{},current,'',[{name:'relay_workspace'}],{activeGoal:true});
  assert.equal(fitted.continuity.method, 'archived-tool-projection');
  assert(fitted.prompt.endsWith(current));
  assert.match(fitted.prompt, /USER: Find the remaining candidates/);
  assert.match(fitted.prompt, /USER DIRECTION: Exclude already screened entries/);
  assert.doesNotMatch(fitted.prompt, /Rejected direction|Work-period report 10|Checking the same source again/);
  assert.match(fitted.prompt, /Selected candidate 46 before the next turn failed to open/);
  assert.match(fitted.prompt, /Work-period report 47/);
  assert.match(fitted.prompt, /"effectStatus":"UNKNOWN"/);
  assert.match(fitted.prompt, /CURRENT_STATE_8429/);
  assert.equal((fitted.prompt.match(/ASSISTANT REPORT:/g)||[]).length,2);
  assert.match(await readFile(handoff.archivePath,'utf8'), /Work-period report 10/);
  assert.equal(JSON.stringify(runs),before);
});

test('Goal recovery retains unrelated history and retried input provenance', async t => {
  const {engine}=await fixture(t), node={id:'agent',model:'test'};
  const runs=Array.from({length:10},(_,i)=>goalRun(i));
  const other=goalRun('other',{goal:{...runs[0].goal,id:'different'},
    goalDispatch:{...runs[0].goalDispatch,goalId:'different'}});
  const retry=goalRun('retry',{retryOf:runs[2].id});
  runs.splice(4,0,other,retry);
  const current=runs.at(-1).goalDispatch;
  runs.push({id:'human-followup',taskId:'root',input:'Use the two most recent sources.',events:[]});
  const active=engine.savedHandoff(runs,node,{},current).projectedContext;
  assert.match(active,/USER: Use the two most recent sources\./);
  assert.match(active,/ASSISTANT REPORT: Work-period report other/);
  assert.match(active,/input source goal-turn-2\nGOAL DISPATCH:/);
  assert.doesNotMatch(active,/ASSISTANT REPORT: Work-period report 0\n/);
  const dormant=engine.savedHandoff(runs,node,{}, {...current,generation:4}).projectedContext;
  assert.match(dormant,/ASSISTANT REPORT: Work-period report 0\n/);
});

test('the first and later dispatches after a verified resume keep historical boundaries and fold earlier reports', async t => {
  const {engine} = await fixture(t), node = {id:'agent', model:'test'};
  const resumed = {id:'goal', generation:3, objective:'Continue the owner’s current search.', status:'active'};
  engine.goals = {raw: root => root === 'root' ? resumed : null};
  const binding = {conversationId:'root', goalId:'goal', generation:3, epoch:1};
  const period = (generation, index, objective) => {
    const id = generation + '-' + index, run = goalRun(id);
    return {...run, goal:{...run.goal, generation, objective},
      goalDispatch:{...run.goalDispatch, generation},
      input:'Boundary ' + id + ': ' + objective + '\n' + run.input};
  };
  const first = Array.from({length:24}, (_, i) => period(1, i, 'Earlier owner objective.'));
  const second = Array.from({length:24}, (_, i) => period(2, i, resumed.objective));
  first[5].events.push(event('steer','Accepted human clarification.',{accepted:true}));
  second[6].events.push(event('steer','Direction without a recorded acceptance.'));
  second[7].events.push(event('steer','Rejected human clarification.',{accepted:false}));
  first[7].toolContinuity = {version:1, records:[wireRecord(first[7],{unknown:true})], omittedRecords:0};
  const retry = goalRun('retry',{retryOf:first[8].id, input:'Verbatim retry payload.'});
  const human = {id:'human', taskId:'root', input:'Manual request kept in chronological order.', events:[]};
  const other = goalRun('separate',{goal:{...first[0].goal,id:'other-goal'},
    goalDispatch:{...first[0].goalDispatch,goalId:'other-goal'}});
  const future = period(4, 0, 'Future scope.');
  const foreign = period(1, 'other-task', 'Foreign conversation.');
  foreign.taskId = foreign.goalDispatch.conversationId = 'unrelated';
  const malformed = period(1, 'malformed', 'Inconsistent metadata.');
  malformed.goalDispatch.generation = 9;
  const base = [...first, human, other, ...second, retry, foreign, future, malformed];
  for (const count of [0, 1, 4]) {
    const runs = [...base, ...Array.from({length:count},(_, i) => period(3, i, resumed.objective))];
    const before = JSON.stringify(runs);
    const history = engine.savedHandoff(runs, node, {}, binding);
    const original = history.context;
    const handoff = {...history, to:node.model, sourceRunId:runs.at(-1).id};
    const fitted = await engine.fitHandoff(handoff,node,{},'Live current dispatch','',[{name:'relay_workspace'}],{activeGoal:true});
    const text = fitted.prompt;
    assert.equal(fitted.continuity.method, 'archived-tool-projection');
    for (const group of [first, second]) {
      assert.ok(text.includes(group[0].input));
      assert.ok(text.includes(group.at(-1).input));
      assert.ok(text.includes('Work-period report ' + group.at(-2).id.slice('goal-turn-'.length)));
      assert.ok(!text.includes('Work-period report ' + group[12].id.slice('goal-turn-'.length)));
    }
    for (const evidence of [human.input, 'Accepted human clarification.', 'Direction without a recorded acceptance.',
      first[8].input, retry.input, 'Work-period report separate', 'Work-period report 1-other-task',
      'Work-period report 4-0', 'Work-period report 1-malformed', '"effectStatus":"UNKNOWN"']) assert.ok(text.includes(evidence), evidence);
    assert.doesNotMatch(text, /Rejected human clarification/);
    assert.ok(text.endsWith('Live current dispatch'));
    assert.equal(await readFile(handoff.archivePath,'utf8'), original);
    assert.equal(JSON.stringify(runs), before);
  }
});

test('a stale or unbound live goal cannot project a different generation’s reports', async () => {
  const {goalRecoveryHistory} = await import('../lib/goal-history-projection.mjs');
  const runs = Array.from({length:8}, (_, i) => goalRun(i));
  const binding = {...runs[0].goalDispatch, generation:3};
  const current = {id:'goal', generation:3, status:'active', objective};
  for (const candidate of [undefined, {...current, id:'unrelated'}, {...current, generation:1},
    {...current, status:'paused'}, {...current, objective:''}]) {
    assert.equal(goalRecoveryHistory(runs, 'agent', binding, candidate), null);
  }
  assert.equal(goalRecoveryHistory(runs, 'agent', {...binding,conversationId:'foreign'}, current), null);
  assert.equal(goalRecoveryHistory([...runs,runs[0]], 'agent', binding, current), null);
});
