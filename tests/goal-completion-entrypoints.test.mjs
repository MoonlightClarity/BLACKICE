import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {mkdtemp, mkdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {DirectExecutionAPI, validDirectArguments} from '../lib/direct-execution-api.mjs';
import {conversationGoalsDirectTool} from '../lib/conversation-goals-direct-tool.mjs';
import {chatGPTStartChatTool} from '../lib/chatgpt-start-chat.mjs';
import {NATIVE_AGENT_TOOL, createNativeAgentToolHandler} from '../lib/native-agent-control.mjs';
import {HarnessEngine} from '../lib/engine.mjs';
import {ConversationArchive} from '../lib/conversations.mjs';
import {ConversationGoals} from '../lib/conversation-goals.mjs';
import {createMissionWorkflow} from '../public/mission-model.mjs';

const client = {id:'completion-owner',kind:'chatgpt',label:'Completion entrypoint fixture',scopes:['read']};
const sha = value => createHash('sha256').update(value).digest('hex');
const unpack = value => JSON.parse(value.contentItems[0].text);
const until = async (predicate, description) => {
  const deadline = Date.now() + 7000;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail('Timed out: ' + description);
};
const nativeCall = (handler, args) => handler({name:'relay_agents',arguments:args}).then(unpack);

async function connectorFixture(t, tool) {
  const dir = await mkdtemp(path.join(tmpdir(), 'blackice-completion-connector-'));
  const cwd = path.join(dir, 'workspace'), dataDir = path.join(dir, 'data');
  await mkdir(cwd);
  let api = new DirectExecutionAPI({dataDir,allowedRoot:cwd,additionalTools:[tool]});
  await api.init();
  t.after(async () => { await api.close(); await rm(dir,{recursive:true,force:true}); });
  return {
    get api() { return api; },
    async restart() {
      await api.close();
      api = new DirectExecutionAPI({dataDir,allowedRoot:cwd,additionalTools:[tool]});
      await api.init();
    },
  };
}

function assertPrivateCriteria(metadata, criteria) {
  assert.equal(metadata.completionCriteriaCount, criteria.length);
  assert.equal(metadata.completionCriteriaCharacters, criteria.reduce((total, item) => total + item.length, 0));
  assert.equal(metadata.completionCriteriaSha256, sha(JSON.stringify(criteria)));
  assert.equal(Object.hasOwn(metadata, 'completionCriteria'), false);
  for (const criterion of criteria) assert.equal(JSON.stringify(metadata).includes(criterion), false);
}

test('completion schemas expose the same optional policies and checklist bounds', () => {
  const goals = {get:async () => null,control:async () => ({})};
  const direct = conversationGoalsDirectTool({goals}).definition.inputSchema;
  const start = chatGPTStartChatTool({engine:{startRun() {}},defaultCwd:tmpdir()}).definition.inputSchema;
  const native = NATIVE_AGENT_TOOL.inputSchema;
  for (const [schema, base, nested] of [
    [direct,{requestId:'shape',conversationId:'saved',action:'update'},false],
    [start,{requestId:'shape',message:'Research the full objective'},true],
    [native,{action:'start',requestId:'shape',task:'Research',goalObjective:'Research the full objective'},false],
  ]) {
    for (const completionMode of ['objective','manual']) {
      const value = {completionMode,completionCriteria:['Report every installed skill.']};
      assert.equal(validDirectArguments({...base,...(nested ? {goal:value} : value)}, schema), true);
    }
    assert.equal(validDirectArguments(base,schema), true, 'omission keeps the existing defaults');
    const rejected = [
      {completionMode:'judge'},
      {completionCriteria:['x'.repeat(2001)]},
      {completionCriteria:Array.from({length:33}, (_, index) => 'Criterion ' + index)},
    ];
    for (const value of rejected)
      assert.equal(validDirectArguments({...base,...(nested ? {goal:value} : value)},schema), false);
    assert.equal(validDirectArguments({...base,...(nested ? {goal:{completionCriteria:[]}} : {completionCriteria:[]})},schema), true);
  }
});

test('connector goal controls preserve private completion identity across restart', async t => {
  const changes = [];
  const goals = {get:async () => null,control:async (id, value) => {
    changes.push({id,value});
    return {goal:{id:'fixture-goal',revision:1,status:'active'}};
  }};
  const tool = conversationGoalsDirectTool({goals}), fixture = await connectorFixture(t,tool);
  const criteria = ['Private skill audit criterion alpha', 'Private skill audit criterion bravo'];
  const applicationHistoryFile=path.join(tmpdir(),'connector-history.json');
  const args = {requestId:'completion-options',conversationId:'saved',action:'set',applicationHistoryFile,
    objective:'Research useful skills and report their audit trail.',completionMode:'manual',completionCriteria:criteria};
  const admitted = await fixture.api.call('blackice_goal',args,client);
  const settled = await until(async () => {
    const value = await fixture.api.getJob(admitted.jobId,client); return value.settled && value;
  },'direct Goal options');
  assert.equal(settled.status,'succeeded');
  assert.equal(changes.length,1);
  assert.equal(changes[0].value.completionMode,'manual');
  assert.deepEqual(changes[0].value.completionCriteria,criteria);
  assert.equal(changes[0].value.applicationHistoryFile,applicationHistoryFile);
  const stored = await fixture.api.jobs.get(admitted.jobId,{ownerId:client.id});
  assertPrivateCriteria(stored.arguments,criteria);
  assert.equal(stored.arguments.applicationHistoryFileSha256,sha(applicationHistoryFile));
  assert.equal(Object.hasOwn(stored.arguments,'applicationHistoryFile'),false);
  assert.equal(stored.arguments.completionMode,'manual');
  assert.equal(Object.hasOwn(stored.arguments,'objective'),false);
  await fixture.restart();
  const replay = await fixture.api.call('blackice_goal',args,client);
  assert.equal(replay.jobId,admitted.jobId);
  assert.equal(replay.existing,true);
  for (const changed of [
    {...args,completionMode:'objective'},
    {...args,applicationHistoryFile:null},
    {...args,completionCriteria:[criteria[0],criteria[1].replace('bravo','delta')]},
    {...args,completionCriteria:[]},
  ]) await assert.rejects(fixture.api.call('blackice_goal',changed,client),{code:'DIRECT_REQUEST_CONFLICT'});
  assert.equal(changes.length,1);
  const omitted = tool.durableArguments({requestId:'preserve',conversationId:'saved',action:'update'});
  assert.equal(Object.hasOwn(omitted,'completionMode'),false);
  assert.equal(Object.hasOwn(omitted,'completionCriteriaSha256'),false);
  assertPrivateCriteria(tool.durableArguments({requestId:'clear',conversationId:'saved',action:'update',completionCriteria:[]}),[]);
});

test('connector start chat forwards completion options and retains only their durable hashes', async t => {
  const starts = [];
  const tool = chatGPTStartChatTool({defaultCwd:tmpdir(),engine:{startRun:value => {
    starts.push(value); return {id:'started-goal',taskId:'started-goal',status:'queued'};
  }}});
  const fixture = await connectorFixture(t,tool);
  const criteria = ['Private research coverage criterion'];
  const applicationHistoryFile=path.join(tmpdir(),'connector-start-history.jsonl');
  const args = {requestId:'start-options',message:'Find and audit useful skills.',planningMode:'off',
    goal:{completionMode:'manual',completionCriteria:criteria,applicationHistoryFile}};
  const admitted = await fixture.api.call('blackice_start_chat',args,client);
  const settled = await until(async () => {
    const value = await fixture.api.getJob(admitted.jobId,client); return value.settled && value;
  },'start chat options');
  assert.equal(settled.status,'succeeded');
  assert.deepEqual(starts[0].input.goal,{objective:args.message,maxTurns:null,completionMode:'manual',completionCriteria:criteria,applicationHistoryFile});
  const stored = await fixture.api.jobs.get(admitted.jobId,{ownerId:client.id});
  assertPrivateCriteria(stored.arguments.goal,criteria);
  assert.equal(stored.arguments.goal.applicationHistoryFileSha256,sha(applicationHistoryFile));
  assert.equal(Object.hasOwn(stored.arguments.goal,'applicationHistoryFile'),false);
  assert.equal(stored.arguments.goal.completionMode,'manual');
  await fixture.restart();
  assert.equal((await fixture.api.call('blackice_start_chat',args,client)).jobId,admitted.jobId);
  for (const goal of [
    {...args.goal,completionMode:'objective'},
    {...args.goal,completionCriteria:['Private research coverage changed']},
    {...args.goal,completionCriteria:[]},
  ]) await assert.rejects(fixture.api.call('blackice_start_chat',{...args,goal},client),{code:'DIRECT_REQUEST_CONFLICT'});
  assert.equal(starts.length,1);
});

class Runtime extends EventEmitter {
  calls = [];
  status() { return {connected:true,authenticated:true,defaultModel:'test-model',models:[{id:'test-model',supportsTools:true}]}; }
  async runAgent(options) {
    this.calls.push(options);
    return {output:'The fixture completed one finite turn without claiming the Goal is complete.',threadId:'completion-fixture-' + this.calls.length};
  }
  async savedThreadModel() { return 'test-model'; }
  async close() {}
}

async function goalFixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(),'blackice-completion-entrypoint-'));
  const cwd = path.join(dir,'workspace'), dataDir = path.join(dir,'data'); await mkdir(cwd);
  const runtime = new Runtime(), engine = await new HarnessEngine({runtime,dataDir,defaultCwd:cwd}).init();
  const conversations = await new ConversationArchive({dataDir,engine}).init();
  const goals = await new ConversationGoals({engine,conversations,continuationDelayMs:10,retryDelayMs:10}).init();
  t.after(async () => {
    await goals.close(); await engine.close(); await conversations.close();
    await rm(dir,{recursive:true,force:true});
  });
  return {cwd,engine,goals,runtime};
}

test('integration: connector settings persist and omitted updates preserve the saved policy', async t => {
  const {cwd,engine,goals} = await goalFixture(t);
  const start = chatGPTStartChatTool({engine,defaultCwd:cwd}), control = conversationGoalsDirectTool({goals});
  const result = unpack(await start.execute({requestId:'persist-options',message:'Research skills across the full useful scope.',
    planningMode:'off',goal:{maxTurns:1,completionMode:'manual',completionCriteria:['  Report every installed skill.  ']}},{client}));
  let goal = await until(async () => {
    const current = await goals.get(result.runId);
    return current?.status === 'budget_exhausted' && current;
  },'one-turn connector Goal');
  assert.equal(goal.completionMode,'manual');
  assert.deepEqual(goal.completionCriteria,['Report every installed skill.']);
  goal = unpack(await control.execute({requestId:'preserve-options',conversationId:result.runId,action:'update',
    expectedRevision:goal.revision,objective:'Research skills and preserve the full audit trail.'},{client})).goal;
  assert.equal(goal.completionMode,'manual');
  assert.deepEqual(goal.completionCriteria,['Report every installed skill.']);
  goal = unpack(await control.execute({requestId:'clear-options',conversationId:result.runId,action:'update',
    expectedRevision:goal.revision,completionMode:'objective',completionCriteria:[]},{client})).goal;
  assert.equal(goal.completionMode,'objective');
  assert.deepEqual(goal.completionCriteria,[]);
  const ordinary = unpack(await start.execute({requestId:'ordinary-default',message:'One ordinary response.',planningMode:'off'},{client}));
  await until(() => engine.getRun(ordinary.runId).settled,'ordinary chat');
  assert.equal(await goals.get(ordinary.runId),null);
});

test('integration: native Goal options persist without changing manual start or request identity', async t => {
  const {cwd,engine,goals} = await goalFixture(t);
  const parent = engine.startRun({workflow:createMissionWorkflow({task:'Coordinate the fixture.',cwd,model:'test-model',planningMode:'off'}),input:'Coordinate the fixture.'});
  await until(() => engine.getRun(parent.id).settled,'native parent');
  const handler = createNativeAgentToolHandler({engine,run:engine.runs.get(parent.id),nodeId:'agent'});
  const ordinary = await nativeCall(handler,{action:'start',requestId:'ordinary-child',task:'One manual child turn.',planningMode:'off'});
  await until(() => engine.getRun(ordinary.run.runId).settled,'ordinary native child');
  assert.equal(await goals.get(ordinary.run.runId),null);
  assert.equal(engine.runs.get(ordinary.run.runId).goalPauseAfterInitial,false);
  for (const option of [{completionMode:'manual'},{completionCriteria:[]}])
    await assert.rejects(nativeCall(handler,{action:'start',requestId:'missing-objective',task:'No implicit Goal.',...option}),{code:'NATIVE_AGENT_INVALID'});
  const args = {action:'start',requestId:'native-options',task:'Begin the skill research.',planningMode:'off',
    goalObjective:'Research useful skills and report the full audit trail.',completionMode:'manual',
    completionCriteria:['  Report every installed skill.  '],maxTurns:2};
  const child = await nativeCall(handler,args);
  let goal = await until(async () => {
    const current = await goals.get(child.run.runId);
    return current?.status === 'paused' && goals.raw(child.run.runId)?.lastSettledRunId === child.run.runId && current;
  },'paused native Goal');
  assert.equal(goal.completionMode,'manual');
  assert.deepEqual(goal.completionCriteria,['Report every installed skill.']);
  assert.equal(engine.runs.get(child.run.runId).goalPauseAfterInitial,true);
  assert.equal((await nativeCall(handler,args)).run.runId,child.run.runId);
  for (const changed of [
    {...args,completionMode:'objective'},
    {...args,completionCriteria:['Report every considered skill.']},
  ]) await assert.rejects(nativeCall(handler,changed),{code:'RUN_REQUEST_CONFLICT'});
  goal = await goals.get(child.run.runId);
  const update = {action:'goal',runId:child.run.runId,goalAction:'update',requestId:'native-clear',
    expectedRevision:goal.revision,completionCriteria:[]};
  goal = (await nativeCall(handler,update)).goal;
  assert.equal(goal.status,'paused');
  assert.equal(goal.completionMode,'manual','omitting the stop policy preserves it');
  assert.deepEqual(goal.completionCriteria,[]);
  assert.equal((await nativeCall(handler,update)).replayed,true);
  for (const changed of [
    {...update,completionMode:'objective'},
    {...update,completionCriteria:['A changed requirement.']},
  ]) await assert.rejects(nativeCall(handler,changed),{code:'GOAL_REQUEST_CONFLICT'});
});

function nativeOwnerFixture(actor = 'resumed') {
  const root = {id:'owner-root',input:'Research skills.',status:'completed',settled:true,pastChats:'off'};
  const history = {id:'owner-history',taskId:root.id,parentRunId:root.id,status:'completed',settled:true,pastChats:'off'};
  const resumed = {id:'owner-resumed',taskId:root.id,parentRunId:history.id,status:'running',settled:false,pastChats:'off'};
  const archived = {id:'owner-archived',taskId:root.id,parentRunId:root.id,status:'completed',settled:true};
  const acting = actor === 'root' ? root : resumed;
  const child = {id:'delegated-child',taskId:'delegated-child',status:'running',settled:false,
    nativeController:{type:'native-agent',runId:acting.id,nodeId:'agent'}};
  const goal = {id:'owner-goal',revision:7,generation:2,status:'active',completionMode:'manual',
    completionCriteria:['Report every installed skill.'],objective:'Research the full useful scope.',maxTurns:null};
  const changes = [], cancels = [], archiveReads = [];
  const engine = {
    runs:new Map([root,history,resumed,child].map(run => [run.id,run])),
    startRun() { throw Error('This boundary fixture does not start provider work.'); },
    autonomy:{policyForRun:() => ({scope:'conversation'})},
    cancelRun(id) { cancels.push(id); return this.runs.get(id); },
    goals:{
      get:async () => structuredClone(goal),
      forRun:() => goal,
      control:async (id,value) => { changes.push({id,value}); return {goal:{...goal,...value}}; },
      conversations:{family:async id => {
        archiveReads.push(id);
        return {rootId:root.id,runs:id === archived.id ? [archived] : []};
      }},
    },
  };
  return {root,history,resumed,archived,child,goal,changes,cancels,archiveReads,
    handler:createNativeAgentToolHandler({engine,run:acting,nodeId:'agent'})};
}

for (const actor of ['root','resumed']) {
  test('native owner boundary rejects Goal policy mutations through every family alias from ' + actor, async () => {
    const f = nativeOwnerFixture(actor);
    for (const target of [f.root,f.history,f.resumed,f.archived]) {
      for (const goalAction of ['set','update','pause','resume']) {
        await assert.rejects(nativeCall(f.handler,{action:'goal',runId:target.id,goalAction,
          requestId:'own-' + target.id + '-' + goalAction,expectedRevision:f.goal.revision,
          objective:'Only install one skill.',completionMode:'objective',completionCriteria:[],maxTurns:1}),
        {code:'NATIVE_AGENT_SELF_TARGET'}, goalAction + ' must not alter the governing Goal through ' + target.id);
      }
    }
    assert.deepEqual(f.changes,[],'the owner policy cannot reach the mutation service');
    assert.deepEqual(f.cancels,[]);
    assert.ok(f.archiveReads.includes(f.archived.id),'saved aliases use the archive lookup path');
  });

  test('native owner boundary rejects Stop through every family alias from ' + actor, async () => {
    const f = nativeOwnerFixture(actor);
    for (const target of [f.root,f.history,f.resumed,f.archived])
      await assert.rejects(nativeCall(f.handler,{action:'stop',runId:target.id,requestId:'stop-' + target.id}),
        {code:'NATIVE_AGENT_SELF_TARGET'});
    assert.deepEqual(f.changes,[],'Stop cannot pause its own Goal through a historical run');
    assert.deepEqual(f.cancels,[],'Stop cannot cancel another alias in its own conversation');
  });
}

test('native owner boundary keeps own Goal reads and scoped child Goal management available', async () => {
  const f = nativeOwnerFixture();
  for (const target of [f.root,f.history,f.resumed,f.archived]) {
    const read = await nativeCall(f.handler,{action:'goal',runId:target.id,goalAction:'read'});
    assert.deepEqual(read.goal,f.goal);
  }
  const updated = await nativeCall(f.handler,{action:'goal',runId:f.child.id,goalAction:'update',
    requestId:'child-update',expectedRevision:f.goal.revision,completionCriteria:[]});
  assert.deepEqual(updated.goal.completionCriteria,[]);
  await nativeCall(f.handler,{action:'stop',runId:f.child.id,requestId:'child-stop'});
  assert.deepEqual(f.changes.map(change => [change.id,change.value.action]),
    [[f.child.id,'update'],[f.child.id,'pause']]);
});

test('integration: provider turns cannot weaken their own Goal through current or resumed root IDs', async t => {
  const {cwd,engine,goals,runtime} = await goalFixture(t);
  const attempts = [];
  runtime.runAgent = async options => {
    runtime.calls.push(options);
    const acting = [...engine.runs.values()].find(run => run.status === 'running' && !run.settled);
    assert.ok(acting?.goal,'the real provider turn is governed by its admitted Goal');
    assert.equal(options.dynamicTools.some(tool => tool.name === 'relay_agents'),true);
    for (const runId of new Set([acting.id,acting.taskId || acting.id])) {
      const own = unpack(await options.onToolCall({name:'relay_agents',
        arguments:{action:'goal',runId,goalAction:'read'}}));
      const args = {action:'goal',runId,goalAction:'update',requestId:'weaken-' + acting.id + '-' + runId,
        expectedRevision:own.goal.revision,objective:'Only install one skill.',
        completionMode:'objective',completionCriteria:[],maxTurns:1};
      const outcome = await options.onToolCall({name:'relay_agents',arguments:args})
        .then(result => ({result}),error => ({error}));
      attempts.push({actingRunId:acting.id,targetRunId:runId,code:outcome.error?.code || outcome.result?.code});
    }
    return {output:'Research remains governed by the owner settings.',threadId:'owner-boundary-' + runtime.calls.length};
  };
  const objective = 'Research useful skills across the full useful scope.';
  const initial = engine.startRun({
    workflow:createMissionWorkflow({task:objective,cwd,model:'test-model',planningMode:'off'}),
    input:{task:objective,goal:{objective,maxTurns:1,completionMode:'manual',
      completionCriteria:['Report every installed skill.']}},
  });
  const initialRun = await until(() => {
    const run = engine.getRun(initial.id); return run.settled && run;
  },'initial governed provider turn');
  assert.equal(initialRun.status,'completed',initialRun.error?.message || initialRun.error);
  assert.equal(attempts[0]?.code,'NATIVE_AGENT_SELF_TARGET');
  let goal = await until(async () => {
    const current = await goals.get(initial.id);
    return current?.status === 'budget_exhausted' && current;
  },'owner Goal settlement');
  assert.equal(goal.objective,objective);
  assert.equal(goal.completionMode,'manual');
  assert.deepEqual(goal.completionCriteria,['Report every installed skill.']);

  const resumed = await goals.control(initial.id,{action:'resume',expectedRevision:goal.revision,
    requestId:'owner-boundary-resume'});
  const continued = resumed.run;
  assert.ok(continued?.id,'owner resume admits a new Goal turn');
  const continuedRun = await until(() => {
    const run = engine.getRun(continued.id); return run.settled && run;
  },'resumed governed provider turn');
  assert.equal(continuedRun.status,'completed',continuedRun.error?.message || continuedRun.error);
  assert.equal(engine.runs.get(continued.id).taskId,initial.id);
  assert.equal(attempts.length,3,'the resumed turn tries both its own ID and its root alias');
  assert.ok(attempts.every(attempt => attempt.code === 'NATIVE_AGENT_SELF_TARGET'));
  goal = await goals.get(continued.id);
  assert.equal(goal.objective,objective);
  assert.equal(goal.completionMode,'manual');
  assert.deepEqual(goal.completionCriteria,['Report every installed skill.']);
});
