import test from 'node:test';
import assert from 'node:assert/strict';
import {planningDOM} from './fixture-planning-dom.mjs';
import {createActivityInspector} from '../public/next/chat/activity-inspector.mjs';
import {createTurnReceiptsInspector} from '../public/next/chat/turn-receipts-inspector.mjs';
import {projectTurnReceipts} from '../lib/turn-receipts.mjs';
import {searchTaskFailures} from '../lib/run-activity-view.mjs';
import {retainToolFailureHistory} from '../public/next/chat/tool-failure.mjs';
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(){
 let history;
 for(let n=1;n<=5;n++)history=retainToolFailureHistory(history,{
  at:new Date(Date.UTC(2026,10,26,15,30,n)).toISOString(),nodeId:'agent',runId:'turn-1',
  data:{type:'tool.result',tool:'relay_browser',action:'click',code:n<5?'BROWSER_REF_STALE':'BROWSER_CAPTURE_TIMEOUT',success:false,callId:'call-'+n}
 });
 return{id:'turn-1',taskId:'task',updatedAt:'2026-11-26T15:40:00.000Z',nodes:{agent:{}},events:[],toolFailureHistory:history};
}

function primary(t,f=fixture()){
 const d=planningDOM(t),head=d.element('div');head.className='next-chat-head-actions';d.mount.append(head);
 const urls=[],family={rootId:'task',runs:[f]};
 const inspector=createActivityInspector({frame:d.mount,getRunId:()=>f.id,
  api:async route=>{const u=new URL(route,'http://localhost');urls.push(u);return searchTaskFailures(family,{
   view:u.searchParams.get('view'),q:u.searchParams.get('q')||'',offset:Number(u.searchParams.get('offset')||0),
   limit:Number(u.searchParams.get('limit')||30),revision:u.searchParams.get('revision')||null,
   distinct:u.searchParams.get('distinct')==='1',group:u.searchParams.get('group')||null
  });},events:{subscribe(){return()=>{}}}});
 t.after(()=>inspector.destroy());
 return {d,urls,inspector,view:d.$('.next-activity-view')};
}
function turns(t,f=fixture()){
 const d=planningDOM(t),urls=[];
 const inspector=createTurnReceiptsInspector({frame:d.mount,getRuns:()=>[f],
  api:async route=>{const u=new URL(route,'http://localhost');urls.push(u);return projectTurnReceipts(f,{
   view:u.searchParams.get('view')||'context',q:u.searchParams.get('q')||'',
   offset:Number(u.searchParams.get('offset')||0),limit:Number(u.searchParams.get('limit')||30),
   revision:u.searchParams.get('revision')||null,distinct:u.searchParams.get('distinct')==='1',
   group:u.searchParams.get('group')||null
  });}});
 t.after(()=>inspector.destroy());
 return {d,urls,inspector,view:Array.from(d.mount.querySelectorAll('select')).find(e=>e.getAttribute('aria-label')==='Receipt category')};
}
const choose=async(view,value)=>{view.value=value;await view.dispatch('change');await tick();};
const findButton=(d,label)=>Array.from(d.mount.querySelectorAll('button')).find(b=>b.textContent===label);
function largeFixture(){
 const f=fixture();let history;
 for(let kind=0;kind<35;kind++)for(let n=0;n<3;n++)history=retainToolFailureHistory(history,{
  at:new Date(Date.UTC(2026,10,26,15,kind,n)).toISOString(),nodeId:'agent',runId:f.id,
  data:{type:'tool.result',tool:'relay_browser',action:'click',code:'BROWSER_CASE_'+kind,success:false,callId:'case-'+kind+'-'+n}
 });
 return {...f,toolFailureHistory:history};
}
test('primary Receipts exposes distinct tool failures directly and drills into original occurrences',async t=>{
 const {d,urls,inspector,view}=primary(t);await inspector.open();
 const option=Array.from(view.querySelectorAll('option')).find(o=>o.value==='distinct-failures');
 assert.equal(option?.textContent,'Distinct tool failures');
 await choose(view,'distinct-failures');
 assert.equal(urls.at(-1).searchParams.get('view'),'failures');
 assert.equal(urls.at(-1).searchParams.get('scope'),'task');
 assert.equal(urls.at(-1).searchParams.get('distinct'),'1');
 assert.match(d.$('.next-activity-status').textContent,/2 distinct categories/);
 assert.equal(d.mount.querySelectorAll('.next-activity-results li').length,2);
 await d.click('.next-activity-show-occurrences');await tick();
 assert.match(urls.at(-1).searchParams.get('group'),/^fg-[a-f0-9]{64}$/);
 assert.equal(urls.at(-1).searchParams.has('distinct'),false);
 assert.match(d.$('.next-activity-status').textContent,/retained occurrences?/);
 await d.click('.next-activity-back-groups');await tick();
 assert.equal(view.value,'distinct-failures');
 assert.equal(urls.at(-1).searchParams.get('distinct'),'1');
 await choose(view,'failures');
 assert.equal(urls.at(-1).searchParams.has('distinct'),false);
 assert.equal(urls.at(-1).searchParams.has('group'),false);
 assert.equal(d.mount.querySelectorAll('.next-activity-results li').length,5);
});
test('Turn receipts exposes distinct tool failures directly and exact individual drilldown',async t=>{
 const {d,urls,inspector,view}=turns(t);await inspector.open();
 assert.equal(Array.from(view.querySelectorAll('option')).find(o=>o.value==='distinct-failures')?.textContent,'Distinct tool failures');
 await choose(view,'distinct-failures');
 assert.equal(urls.at(-1).searchParams.get('view'),'failures');
 assert.equal(urls.at(-1).searchParams.get('distinct'),'1');
 assert.match(d.mount.textContent,/2 distinct categories on this page/);
 const inspect=Array.from(d.mount.querySelectorAll('button')).find(b=>b.textContent.startsWith('Inspect '));
 assert.ok(inspect);await inspect.dispatch('click');await tick();
 assert.match(urls.at(-1).searchParams.get('group'),/^fg-[a-f0-9]{64}$/);
 assert.equal(urls.at(-1).searchParams.has('distinct'),false);
 await findButton(d,'Back to distinct failures').dispatch('click');await tick();
 assert.equal(urls.at(-1).searchParams.get('distinct'),'1');
 await choose(view,'failures');
 assert.equal(urls.at(-1).searchParams.has('distinct'),false);
 assert.equal(urls.at(-1).searchParams.has('group'),false);
});
test('primary distinct filter survives paging refresh and search and clears on category change',async t=>{
 const {d,urls,inspector,view}=primary(t,largeFixture());await inspector.open();await choose(view,'distinct-failures');
 assert.equal(d.$('.next-activity-status').textContent,'Showing 30 of 35 distinct categories; 105 reported failure occurrences in these categories.');
 assert.equal(d.mount.querySelectorAll('.next-activity-results li').length,30);
 await d.click('.next-activity-more');await tick();
 assert.equal(urls.at(-1).searchParams.get('offset'),'30');
 assert.equal(urls.at(-1).searchParams.get('distinct'),'1');
 assert.ok(urls.at(-1).searchParams.get('revision'));
 assert.equal(d.mount.querySelectorAll('.next-activity-results li').length,35);
 assert.equal(d.$('.next-activity-status').textContent,'Showing 35 of 35 distinct categories; 105 reported failure occurrences in these categories.');
 await d.click('.next-activity-refresh');await tick();
 assert.equal(urls.at(-1).searchParams.get('offset'),'0');assert.equal(urls.at(-1).searchParams.get('distinct'),'1');
 assert.equal(d.$('.next-activity-status').textContent,'Showing 30 of 35 distinct categories; 105 reported failure occurrences in these categories.');
 d.$('.next-activity-search').value='BROWSER_CASE_34';
 await d.$('.next-activity-controls').dispatch('submit');await tick();
 assert.equal(urls.at(-1).searchParams.get('distinct'),'1');assert.equal(urls.at(-1).searchParams.get('q'),'BROWSER_CASE_34');
 assert.equal(d.$('.next-activity-status').textContent,'Showing 1 of 1 distinct category; 3 reported failure occurrences in this category.');
 await choose(view,'tools');
 assert.equal(urls.at(-1).searchParams.has('distinct'),false);assert.equal(urls.at(-1).searchParams.has('group'),false);assert.equal(urls.at(-1).searchParams.has('scope'),false);
});
test('Turn receipts distinct filter survives paging refresh and search and clears on category change',async t=>{
 const {d,urls,inspector,view}=turns(t,largeFixture());await inspector.open();await choose(view,'distinct-failures');
 assert.match(d.mount.textContent,/30 distinct categories on this page/);
 await findButton(d,'More actions').dispatch('click');await tick();
 assert.equal(urls.at(-1).searchParams.get('offset'),'30');assert.equal(urls.at(-1).searchParams.get('distinct'),'1');assert.ok(urls.at(-1).searchParams.get('revision'));
 await findButton(d,'Refresh').dispatch('click');await tick();
 assert.equal(urls.at(-1).searchParams.get('offset'),'0');assert.equal(urls.at(-1).searchParams.get('distinct'),'1');
 const search=Array.from(d.mount.querySelectorAll('input')).find(e=>e.getAttribute('aria-label')==='Filter receipts');
 assert.equal(search.hidden,false);search.value='BROWSER_CASE_34';await search.dispatch('keydown',{key:'Enter'});await tick();
 assert.equal(urls.at(-1).searchParams.get('distinct'),'1');assert.equal(urls.at(-1).searchParams.get('q'),'BROWSER_CASE_34');
 assert.match(d.mount.textContent,/1 distinct categories on this page/);
 await choose(view,'tools');
 assert.equal(urls.at(-1).searchParams.has('distinct'),false);assert.equal(urls.at(-1).searchParams.has('group'),false);
});

test('primary failure counts show retained occurrence totals and cumulative loaded rows',async t=>{
 const {d,urls,inspector,view}=primary(t,largeFixture());await inspector.open();await choose(view,'failures');
 assert.equal(d.$('.next-activity-status').textContent,'Showing 30 of 105 retained failure occurrences.');
 assert.equal(d.mount.querySelectorAll('.next-activity-results li').length,30);
 assert.match(d.$('.next-activity-coverage').textContent,/105 recorded failures/);
 for(const [offset,shown] of [[30,60],[60,90],[90,105]]){
  await d.click('.next-activity-more');await tick();
  assert.equal(urls.at(-1).searchParams.get('offset'),String(offset));
  assert.ok(urls.at(-1).searchParams.get('revision'));
  assert.equal(d.$('.next-activity-status').textContent,'Showing '+shown+' of 105 retained failure occurrences.');
  assert.equal(d.mount.querySelectorAll('.next-activity-results li').length,shown);
 }
 assert.equal(d.$('.next-activity-more').hidden,true);
 const ids=Array.from(d.mount.querySelectorAll('.next-activity-results li')).map(row=>row.dataset.activityId);
 assert.equal(new Set(ids).size,105,'Appended pages preserve every distinct receipt identity.');
 await d.click('.next-activity-refresh');await tick();
 assert.equal(urls.at(-1).searchParams.get('offset'),'0');
 assert.equal(d.$('.next-activity-status').textContent,'Showing 30 of 105 retained failure occurrences.');
 assert.equal(d.mount.querySelectorAll('.next-activity-results li').length,30);
});
test('primary failure search counts only matching retained occurrences and keeps overall coverage visible',async t=>{
 const {d,urls,inspector,view}=primary(t,largeFixture());await inspector.open();await choose(view,'failures');
 d.$('.next-activity-search').value='BROWSER_CASE_34';
 await d.$('.next-activity-controls').dispatch('submit');await tick();
 assert.equal(urls.at(-1).searchParams.get('q'),'BROWSER_CASE_34');
 assert.equal(d.$('.next-activity-status').textContent,'Showing 3 of 3 retained failure occurrences.');
 assert.match(d.$('.next-activity-coverage').textContent,/105 recorded failures/);
 assert.equal(d.mount.querySelectorAll('.next-activity-results li').length,3);
 d.$('.next-activity-search').value='NO_MATCHING_FAILURE';
 await d.$('.next-activity-controls').dispatch('submit');await tick();
 assert.equal(d.$('.next-activity-status').textContent,'Showing 0 of 0 retained failure occurrences. No matching records in this search scope.');
 assert.match(d.$('.next-activity-coverage').textContent,/105 recorded failures/);
 assert.equal(d.mount.querySelectorAll('.next-activity-results li').length,0);
 assert.equal(d.$('.next-activity-more').hidden,true);
});
test('primary failure group counts distinguish retained receipts from recorded occurrences after pruning',async t=>{
 const f=fixture();
 f.toolFailureHistory={...f.toolFailureHistory,receipts:f.toolFailureHistory.receipts.slice(-2),omitted:3};
 const {d,inspector,view}=primary(t,f);await inspector.open();await choose(view,'distinct-failures');
 assert.equal(d.$('.next-activity-status').textContent,'Showing 2 of 2 distinct categories; 5 reported failure occurrences in these categories.');
 assert.match(d.$('.next-activity-coverage').textContent,/3 older failure receipts omitted/);
 const stale=Array.from(d.mount.querySelectorAll('.next-activity-results li')).find(row=>row.textContent.includes('BROWSER_REF_STALE'));
 assert.ok(stale);
 await stale.querySelector('.next-activity-show-occurrences').dispatch('click');await tick();
 assert.equal(d.$('.next-activity-status').textContent,'Showing 1 of 1 retained occurrence; 4 reported in this category.');
 assert.equal(d.mount.querySelectorAll('.next-activity-results li').length,1);
 assert.match(d.$('.next-activity-coverage').textContent,/3 older failure receipts omitted/);
});
