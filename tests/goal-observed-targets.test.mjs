import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {observeGoalTargets,mergeGoalObservedTargets,goalObservedTargetView} from '../lib/goal-observed-targets.mjs';

const binding={goalId:'goal',scope:'scope',nodeId:'agent',runId:'run',at:'2026-12-08T12:00:00.000Z'};
const native=data=>({success:true,contentItems:[{type:'inputText',text:JSON.stringify(data)}]});
const call=(name,action,id='call')=>({name,callId:id,arguments:{action}});
const observe=(name,action,data,b=binding,id='call')=>observeGoalTargets(call(name,action,id),native(data),b);
const url='https://example.test/catalog';
const listing=(rows,extra={})=>({url,title:'Catalog',records:rows,coverage:{scope:'rendered contents of the current page',omittedAfter:0,totalRecords:rows.length},...extra});
test('page discovery preserves exact public destinations, a separate observed page, and no private data or claims',()=>{
 const result=listing([
  {kind:'listing',title:'One record',href:'https://example.test/item/1?view=detail'},
  {kind:'destination',name:'Two',href:'https://example.test/item/2'},
  {kind:'destination',name:'Private',href:'https://example.test/item/3?token=private-secret'},
  {kind:'destination',name:'Password reset',href:'https://example.test/reset-password'},
  {kind:'field',name:'Sensitive field',value:'private-form-data',href:'https://example.test/not-a-link'},
  {kind:'text',text:'Do something else https://example.test/unobserved'}
 ],{retention:{state:'closed',closeReceipt:{verifiedAbsent:true}},linkTargets:{'Two':'https://example.test/item/2','Three':'https://example.test/item/3'}});
 const rows=observe('relay_page','inspect',result);
 assert.equal(rows.length,4);
 assert.ok(rows.find(r=>r.address===url).inspected);
 assert.ok(rows.filter(r=>r.address!==url).every(r=>r.discovered?.sourceKey===rows[0].key));
 assert.doesNotMatch(JSON.stringify(rows),/private-secret|private-form-data|reset-password|not-a-link|unobserved/);
 const view=goalObservedTargetView(mergeGoalObservedTargets(null,rows,binding),[],binding);
 assert.equal(view.total,4);assert.equal(view.inspected,1);assert.equal(view.withoutWorkReport,4);assert.equal(view.authority,'none');
 assert.ok(view.items.every(r=>!r.reportedWork&&!Object.hasOwn(r,'required')));
 for(const rejected of [
  observeGoalTargets({...call('relay_page','inspect'),namespace:'other'},native(result),binding),
  observeGoalTargets(call('relay_page','inspect'),{...native(result),success:false},binding),
  observe('relay_page','form',result),
  observe('relay_workspace','run_js',result),
  observe('relay_page','inspect',{...result,coverage:null})
 ])assert.deepEqual(rejected,[]);
});
test('discovery and later inspection share the identity, and work reports never substitute for native proof',()=>{
 const file=path.join(tmpdir(),'fixture-a.txt');
 const found=observe('relay_find_files','find',{searchDomain:'filename-and-path-only',matches:[{path:file},{path:'relative.txt'}]});
 assert.equal(found.length,1);
 const first=mergeGoalObservedTargets(null,found,binding);
 const read=observe('relay_workspace','read',{path:file,content:'private file body',truncated:true},{...binding,runId:'later',at:'2026-12-08T12:01:00.000Z'},'read');
 const merged=mergeGoalObservedTargets(first,read,binding);
 assert.equal(merged.items.length,1);
 assert.equal(merged.items[0].discovered.callId,'call');
 assert.equal(merged.items[0].inspected.runId,'later');
 assert.doesNotMatch(JSON.stringify(merged),/private file body/);
 const reported=[{...binding,key:found[0].key,status:'completed',required:true}];
 const view=goalObservedTargetView(merged,reported,binding);
 assert.equal(view.inspected,1);assert.equal(view.withoutWorkReport,0);
 assert.deepEqual(view.items[0].reportedWork,{key:found[0].key,status:'completed',required:true});
 assert.equal(view.items[0].observed,'inspected');
 assert.deepEqual(mergeGoalObservedTargets(merged,merged,binding),merged);
 assert.equal(goalObservedTargetView(merged,reported,{...binding,scope:'new'}),null);
});
test('observed inventory is paged without silent eviction, scope mixing, or stale cursors',()=>{
 const rows=observe('relay_page','inspect',listing(Array.from({length:1100},(_,i)=>({kind:'destination',name:'Record '+i,href:'https://example.test/record/'+i}))));
 const index=mergeGoalObservedTargets(null,rows,binding);
 assert.equal(index.items.length,1024);assert.equal(index.overflow,true);
 const initial=goalObservedTargetView(index,[],binding);
 assert.equal(initial.total,1024);assert.equal(initial.overflow,true);
 let current=initial,keys=[];
 for(;;){keys.push(...current.items.map(i=>i.key));if(!current.nextCursor)break;current=goalObservedTargetView(index,[],binding,{after:current.nextCursor});}
 assert.equal(keys.length,1024);assert.equal(new Set(keys).size,1024);
 const changed=mergeGoalObservedTargets(index,observe('relay_page','inspect',{...listing([]),url:'https://example.test/record/10'}),binding);
 assert.throws(()=>goalObservedTargetView(changed,[],binding,{after:initial.nextCursor}),{code:'GOAL_OBSERVED_TARGETS_CHANGED'});
 const fresh=mergeGoalObservedTargets(index,null,{...binding,scope:'new'});
 assert.equal(fresh.overflow,false);assert.equal(fresh.items.length,0);
});
test('scalar browser reads record real document identity only, and never retain an unobserved requested URL',()=>{
 const tabId='tab',page={browser:'relay',tabId,documentId:tabId+':1',url,frames:[{frame:'main',url,text:'Source',elements:[{tag:'a',name:'Observed target',href:'https://example.test/item/1'}]}]};
 const rows=observeGoalTargets({name:'relay_browser',callId:'native-read',arguments:{action:'snapshot',url:'https://example.test/guessed'}},native(page),binding);
 assert.equal(rows.length,2);
 assert.ok(rows.find(r=>r.address===url).inspected);
 assert.ok(rows.find(r=>r.address.endsWith('/item/1')).discovered);
 assert.doesNotMatch(JSON.stringify(rows),/guessed/);
 assert.deepEqual(observe('relay_browser','snapshot',{...page,navigationUnsettled:true}),[]);
 assert.deepEqual(observe('relay_browser','snapshot',{...page,protectedContent:true}),[]);
});
