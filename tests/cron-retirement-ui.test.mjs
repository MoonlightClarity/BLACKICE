import test from 'node:test';
import assert from 'node:assert/strict';
import { createScheduleHistoryWorkspace } from '../public/next/workspaces/schedule-history.mjs';
import { initAdvancedUI } from '../public/advanced-ui.mjs';
import { planningDOM } from './fixture-planning-dom.mjs';

function savedHistory(){
  return {retired:true,readOnly:true,status:{retired:true,readOnly:true,paused:true,running:0,queued:0,enabled:0},
    deployments:[{id:'saved-schedule',name:'Saved search',input:'Original search instructions',enabled:false,savedEnabled:true,retired:true}],
    removedDeployments:[{id:'removed-schedule',name:'Removed search'}],
    jobs:Array.from({length:35},(_,i)=>({id:'saved-job-'+i,deploymentId:'saved-schedule',deploymentName:'Saved search',
      status:i===0?'running':'completed',createdAt:'2026-11-30T04:00:00Z',
      attempts:i===0?[{number:1,status:'failed',runId:'exact-older-run'},{number:2,status:'running',runId:'exact-saved-run'}]:[],
      ...(i===0?{delivery:{destination:'local-inbox',state:'available',sourceRunId:'exact-saved-run',preview:'Saved local result <script>not markup</script>'}}:{}),
      ...(i===30?{error:'needle saved failure'}:{})}))};
}

test('saved history labels original states, pages results, and opens only exact recorded runs without a write',async t=>{
  const f=planningDOM(t),snapshot=savedHistory(),before=JSON.stringify(snapshot),calls=[],navigation=[];
  const component=createScheduleHistoryWorkspace({mount:f.mount,api:async(path,...args)=>{calls.push({path,args});return snapshot;},onNavigate:(...args)=>navigation.push(args)});
  t.after(()=>component.destroy());await component.enter();
  assert.match(f.mount.textContent,/Cronjobs have been retired.*Goal/);
  assert.match(f.$('#schedule-history-schedules').textContent,/Saved state: enabled. Execution retired/);
  assert.match(f.$('#schedule-history-schedules').textContent,/Saved state: removed/);
  assert.equal(f.mount.querySelectorAll('[data-history-job]').length,25);
  await f.click('[data-history-job="saved-job-0"]');
  assert.match(f.$('#schedule-history-detail').textContent,/Saved status: running. Execution retired/);
  assert.match(f.$('#schedule-history-detail').textContent,/Saved local result <script>not markup<\/script>/);
  assert.equal(f.$('#schedule-history-detail').querySelector('script'),null);
  assert.equal(f.$('#schedule-history-detail').querySelectorAll('[data-history-run]').length,2);
  await f.click('[data-history-run="exact-saved-run"]');
  assert.deepEqual(navigation,[['chat',{conversationId:'exact-saved-run'}]]);
  await f.click('#schedule-history-next');
  assert.equal(f.mount.querySelectorAll('[data-history-job]').length,10);
  await f.input('#schedule-history-search','needle');
  assert.equal(f.mount.querySelectorAll('[data-history-job]').length,1);
  assert.equal(f.mount.querySelector('[data-history-job]').dataset.historyJob,'saved-job-30');
  assert.equal(JSON.stringify(snapshot),before);
  assert.deepEqual(calls,[{path:'/api/operations',args:[]}]);
});

test('an unavailable archive stays visibly unavailable and a successful refresh restores readable history',async t=>{
  const f=planningDOM(t);let fail=true;
  const component=createScheduleHistoryWorkspace({mount:f.mount,api:async()=>{if(fail)throw Error('Existing records were preserved.');return savedHistory();}});
  t.after(()=>component.destroy());await component.enter();
  assert.match(f.$('#schedule-history-error').textContent,/unavailable.*preserved/);
  assert.equal(f.$('#schedule-history-summary').textContent,'History could not be read.');
  assert.doesNotMatch(f.mount.textContent,/No saved jobs\./);
  fail=false;await f.click('#schedule-history-refresh');
  assert.equal(f.$('#schedule-history-error').textContent,'');
  assert.equal(f.mount.querySelectorAll('[data-history-job]').length,25);
});

test('history responses cannot render after leaving or destroying their workspace',async t=>{
  const f=planningDOM(t);let resolve,count=0;
  const pending=new Promise(done=>{resolve=done;});
  const component=createScheduleHistoryWorkspace({mount:f.mount,api:()=>++count===1?pending:Promise.resolve(savedHistory())});
  const first=component.enter();component.leave();resolve(savedHistory());await first;
  assert.equal(f.mount.querySelectorAll('[data-history-job]').length,0);
  await component.enter();assert.equal(f.mount.querySelectorAll('[data-history-job]').length,25);
  component.destroy();assert.equal(f.mount.textContent,'');
});

test('legacy schedule entry points show the retired archive without creation controls, polling, or executor requests',async t=>{
  const f=planningDOM(t),calls=[],opened=[],snapshot=savedHistory();let intervalCalls=0;
  const oldInterval=globalThis.setInterval;globalThis.setInterval=()=>{intervalCalls++;return 1;};
  t.after(()=>{globalThis.setInterval=oldInterval;});
  const escape=value=>String(value??'').replace(/[<>&"]/g,char=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;'}[char]));
  const ui=initAdvancedUI({api:async(path,method='GET')=>{calls.push({path,method});return snapshot;},
    showModal:(_type,html)=>{f.mount.innerHTML='<div id="modal-root"><section class="modal">'+html+'</section></div>';},
    closeModal:()=>{},toast:()=>{},escape,icon:()=>'',getWorkflow:()=>assert.fail('Retirement must precede workflow capture.'),
    getCwd:()=>'',getModels:()=>[],onOpenRun:id=>opened.push(id)});
  t.after(()=>ui.cancel());await ui.openSchedule();
  const view=f.$('#operations-view');assert.ok(view);
  assert.match(view.textContent,/Cronjobs have been retired/);
  assert.match(view.textContent,/Saved status: running. Execution retired/);
  assert.equal(f.$('#deployment-form'),null);
  for(const action of ['schedule','deploy','edit','run','pause','resume','retry','webhook'])assert.equal(view.querySelector('[data-op="'+action+'"]'),null,action);
  await f.click('[data-op="open"]');assert.deepEqual(opened,['exact-saved-run']);
  await view.onclick({target:{closest:()=>({dataset:{op:'run',id:'saved-schedule'}})}});
  assert.equal(intervalCalls,0);
  assert.ok(calls.length>=1);assert.ok(calls.every(call=>call.path==='/api/operations'&&call.method==='GET'));
});

test('failed initial legacy history reads keep manual recovery without starting a polling timer',async t=>{
  const f=planningDOM(t),calls=[];let fail=true,intervalCalls=0;
  const oldInterval=globalThis.setInterval;globalThis.setInterval=()=>{intervalCalls++;return 1;};
  t.after(()=>{globalThis.setInterval=oldInterval;});
  const ui=initAdvancedUI({api:async(path,method='GET')=>{
      calls.push({path,method});
      if(fail)throw Object.assign(Error('Existing records were preserved.'),{code:'CRON_HISTORY_UNAVAILABLE',status:503});
      return savedHistory();
    },
    showModal:(_type,html)=>{f.mount.innerHTML='<div id="modal-root"><section class="modal">'+html+'</section></div>';},
    closeModal:()=>{},toast:()=>{},escape:value=>String(value??''),icon:()=>'',getWorkflow:()=>assert.fail('No workflow read.'),
    getCwd:()=>'',getModels:()=>[],onOpenRun:()=>{}});
  t.after(()=>ui.cancel());await ui.openOperations();
  assert.equal(intervalCalls,0);assert.equal(calls.length,1);
  assert.match(f.$('#operations-error').textContent,/preserved/);
  assert.ok(f.$('[data-op="refresh"]'));
  fail=false;await f.click('[data-op="refresh"]');
  assert.equal(calls.length,2);assert.equal(intervalCalls,0);
  assert.match(f.$('#operations-view').textContent,/Cronjobs have been retired/);
  assert.ok(calls.every(call=>call.path==='/api/operations'&&call.method==='GET'));
});
