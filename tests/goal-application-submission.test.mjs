import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile, mkdir} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {BrowserWorkspace, createBrowserToolHandler} from '../lib/browser.mjs';
import {applicationLedgerUnavailableNotice} from '../lib/goal-application-history.mjs';

const prior = '11111111-1111-4111-8111-111111111111';
const fresh = '22222222-2222-4222-8222-222222222222';
const ats = id => 'https://jobs.ashbyhq.com/example/' + id;
const owner = {taskId:'applications',runId:'run',nodeId:'worker'};

async function ledgerFile(t, {state='confirmed', corrupt=false, missing=false, directory=false}={}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'goal-submission-'));
  t.after(() => rm(dir, {recursive:true,force:true}));
  const file = path.join(dir, 'selected.json');
  if (missing) return file;
  if (directory) { await mkdir(file); return file; }
  await writeFile(file, corrupt ? '{' : JSON.stringify({entries:[{url:ats(prior),state}]}));
  return file;
}

async function attempt(t, {id=prior, state='confirmed', bound=true, label='Submit Application', corrupt=false,
  missing=false, directory=false, ledger=null}={}) {
  const file = ledger || await ledgerFile(t, {state, corrupt, missing, directory});
  const url = 'https://careers.example.test/openings/' + id;
  const tab = {tabId:'one',documentId:'one:1',url,contained:true,owner};
  let dispatched = 0;
  const browser = new BrowserWorkspace({driver:{
    status:() => ({available:true,contained:true,activeTab:'one',tabs:[tab]}),
    observeOperation:async args => ({...tab,current:true,control:{ref:args.ref,kind:'opaque',buttonLabel:label},
      selectedButtonFrame:{id:'child:5',url:ats(id)+'/application'}}),
    perform:async () => {
      dispatched++;
      return {...tab,frames:[{observation:'content-observed',elements:[]}]};
    },
  }});
  t.after(() => browser.close());
  const handler = createBrowserToolHandler({browser,owner,getApplicationHistoryFile:() => bound ? file : null});
  const result = await handler({name:'relay_browser',callId:'attempt',arguments:{action:'click',browser:'relay',tabId:'one',ref:'button'}});
  return {result,dispatched,file};
}

const notices = result => JSON.parse(result.contentItems[0].text).applicationLedgerNotices;

test('a confirmed embedded requisition submits with an advisory ledger notice instead of a host refusal', async t => {
  const {result,dispatched} = await attempt(t);
  assert.equal(result.success,true,JSON.stringify(result.contentItems));
  assert.equal(result.code,undefined);
  assert.equal(dispatched,1,'the submission is dispatched');
  const reported = notices(result);
  assert.equal(reported.length,1);
  assert.equal(reported[0].code,'GOAL_APPLICATION_LEDGER_PRIOR_CONFIRMATION');
  assert.equal(reported[0].blocking,false);
  assert.equal(reported[0].severity,'warning');
  assert.match(reported[0].message,/confirmation email/i);
});

test('an uncertain prior attempt still submits and only warns the agent', async t => {
  const {result,dispatched} = await attempt(t,{state:'attempted'});
  assert.equal(result.success,true,JSON.stringify(result.contentItems));
  assert.equal(dispatched,1);
  const reported = notices(result);
  assert.equal(reported[0].code,'GOAL_APPLICATION_LEDGER_PRIOR_ATTEMPT');
  assert.equal(reported[0].blocking,false);
});

test('a missing, corrupt or unreadable history file warns without stopping the submission', async t => {
  for (const options of [{missing:true},{corrupt:true},{directory:true}]) {
    const {result,dispatched} = await attempt(t,options);
    assert.equal(result.success,true,JSON.stringify(result.contentItems));
    assert.equal(dispatched,1);
    const reported = notices(result);
    assert.equal(reported.length,1);
    assert.equal(reported[0].code,'GOAL_APPLICATION_LEDGER_UNAVAILABLE');
    assert.equal(reported[0].blocking,false);
    assert.match(reported[0].message,/advisory only/i);
  }
});

test('a history file rewritten by another task is re-read and never blocks the submission', async t => {
  const file = await ledgerFile(t,{state:'confirmed'});
  const first = await attempt(t,{ledger:file});
  assert.equal(first.result.success,true);
  assert.equal(first.dispatched,1);
  assert.equal(notices(first.result)[0].code,'GOAL_APPLICATION_LEDGER_PRIOR_CONFIRMATION');
  await writeFile(file, JSON.stringify({entries:[{url:ats(prior),state:'attempted',note:'rewritten'}]}));
  const second = await attempt(t,{ledger:file});
  assert.equal(second.result.success,true);
  assert.equal(second.dispatched,1);
  assert.equal(notices(second.result)[0].code,'GOAL_APPLICATION_LEDGER_PRIOR_ATTEMPT',
    'the rewritten ledger is re-read instead of reusing the earlier record');
});

test('a source that changes while it is being read is reported as an advisory warning', () => {
  const notice = applicationLedgerUnavailableNotice(new Error('Source changed while being read: selected.json'));
  assert.equal(notice.code,'GOAL_APPLICATION_LEDGER_UNAVAILABLE');
  assert.equal(notice.blocking,false);
  assert.equal(notice.severity,'warning');
  assert.match(notice.message,/Source changed while being read/);
});

test('another requisition, a draft, an intermediate step, or an unbound browser can proceed', async t => {
  for (const options of [{id:fresh},{state:'draft'},{label:'Continue'},{bound:false}]) {
    const {result,dispatched} = await attempt(t,options);
    assert.equal(result.success,true,JSON.stringify(result.contentItems));
    assert.equal(dispatched,1);
    assert.equal(notices(result),undefined,'a prior record for another requisition raises no notice');
  }
});

test('the per-employer cap advises a fresh employer instead of refusing the submission', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'goal-employer-cap-'));
  t.after(() => rm(dir, {recursive:true,force:true}));
  const file = path.join(dir, 'selected.json');
  await writeFile(file, JSON.stringify({applications:[
    {url:'https://jobs.ashbyhq.com/example/11111111-1111-4111-8111-111111111111',company:'Example',status:'submitted'},
    {url:'https://jobs.ashbyhq.com/example/22222222-2222-4222-8222-222222222222',company:'Example',status:'submitted'},
    {url:'https://careers.example.com/jobs/custom-3',company:'Example Inc.',status:'submitted'},
  ]}));
  const freshId = '44444444-4444-4444-8444-444444444444';
  const tab = {tabId:'one',documentId:'one:1',url:'https://careers.example.test/openings/'+freshId,contained:true,owner};
  async function runWithObjective(objective) {
    let dispatched = 0;
    const browser = new BrowserWorkspace({driver:{
      status:() => ({available:true,contained:true,activeTab:'one',tabs:[tab]}),
      observeOperation:async args => ({...tab,current:true,control:{ref:args.ref,kind:'opaque',buttonLabel:'Submit Application'},
        selectedButtonFrame:{id:'child:5',url:ats(freshId)+'/application'}}),
      perform:async () => { dispatched++; return {...tab,frames:[{observation:'content-observed',elements:[]}]}; },
    }});
    t.after(() => browser.close());
    const handler = createBrowserToolHandler({browser,owner,getApplicationHistoryFile:() => file,getApplicationGoalObjective:() => objective});
    const result = await handler({name:'relay_browser',callId:'cap-check',arguments:{action:'click',browser:'relay',tabId:'one',ref:'button'}});
    return {result,dispatched};
  }
  const advised = await runWithObjective('apply to jobs');
  assert.equal(advised.result.success,true,JSON.stringify(advised.result.contentItems));
  assert.equal(advised.dispatched,1,'the cap never refuses a submission');
  const reported = notices(advised.result);
  assert.equal(reported.length,1);
  assert.equal(reported[0].code,'GOAL_APPLICATION_EMPLOYER_CAP_ADVISED');
  assert.equal(reported[0].blocking,false);
  assert.match(reported[0].message,/not refused/i);

  const named = await runWithObjective('apply to the Example role');
  assert.equal(named.result.success,true,JSON.stringify(named.result.contentItems));
  assert.equal(named.dispatched,1);
  assert.equal(notices(named.result),undefined,'an explicitly requested employer raises no cap notice');
});
