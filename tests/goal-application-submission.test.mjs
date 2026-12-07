import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {BrowserWorkspace, createBrowserToolHandler} from '../lib/browser.mjs';

const prior = '11111111-1111-4111-8111-111111111111';
const fresh = '22222222-2222-4222-8222-222222222222';
const ats = id => 'https://jobs.ashbyhq.com/example/' + id;
const owner = {taskId:'applications',runId:'run',nodeId:'worker'};

async function attempt(t, {id=prior, state='confirmed', bound=true, label='Submit Application', corrupt=false}={}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'goal-submission-'));
  t.after(() => rm(dir, {recursive:true,force:true}));
  const file = path.join(dir, 'selected.json');
  await writeFile(file, corrupt ? '{' : JSON.stringify({entries:[{url:ats(prior),state}]}));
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
  return {result,dispatched};
}

test('the Goal refuses a confirmed embedded requisition in the native queue before driver dispatch', async t => {
  const {result,dispatched} = await attempt(t);
  assert.equal(result.code, 'GOAL_APPLICATION_ALREADY_CONFIRMED');
  assert.equal(result.actionDispatched, false);
  assert.equal(result.inputDispatched, false);
  assert.match(result.contentItems[0].text, /take the next eligible opening/i);
  assert.equal(dispatched, 0);
});

test('uncertain prior attempts and unreadable explicitly selected history explain what to recover', async t => {
  for (const [options,code] of [[{state:'attempted'},'GOAL_APPLICATION_PRIOR_ATTEMPT'],[{corrupt:true},'GOAL_APPLICATION_HISTORY_UNAVAILABLE']]) {
    const {result,dispatched} = await attempt(t,options);
    assert.equal(result.code,code);
    assert.equal(result.inputDispatched,false);
    assert.equal(dispatched,0);
  }
});

test('another requisition, a draft, an intermediate step, or an unbound browser can proceed', async t => {
  for (const options of [{id:fresh},{state:'draft'},{label:'Continue'},{bound:false}]) {
    const {result,dispatched} = await attempt(t,options);
    assert.equal(result.success,true,JSON.stringify(result.contentItems));
    assert.equal(dispatched,1);
  }
});
