import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectBrowserPage} from '../lib/browser-page-inspection.mjs';

const identity = {tabId:'tab',documentId:'tab:4',url:'https://example.test/catalog',observationReceipt:'obs-123'};
const frame = {frame:'main',url:identity.url,title:'Catalog',elements:[],text:'Current catalog details.'};
const page = {...identity,frames:[frame]};
const native = data => ({success:true,contentItems:[{type:'inputText',text:JSON.stringify(data)}]});
const failure = (code,extra={}) => ({...native({code,actionDispatched:false,...extra}),success:false,code});
const body = result => JSON.parse(result.contentItems[0].text);

test('a single call returns every observed entry on a 90-item listing, including later candidates and pagination',async () => {
  const elements = Array.from({length:90},(_,i)=>({tag:'a',role:'link',name:'Catalog item '+i,
    href:'https://example.test/items/'+i,ref:'link-'+i,linkDescription:'Details '+i}));
  elements.push({tag:'a',role:'link',name:'Next page',href:'https://example.test/catalog?page=2',ref:'next'});
  const calls=[];
  const result=await inspectBrowserPage({tabId:'tab'}, {browserCall:async args=>{
    calls.push(args);return native({...page,frames:[{...frame,elements}]});
  }});
  assert(result.success);
  const data=body(result);
  const listings=data.records.filter(item=>item.kind==='listing');
  assert.equal(calls.length,1);
  assert.equal(calls[0].view,'structure');
  assert.equal(listings.length,90);
  assert.equal(listings.at(-1).href,'https://example.test/items/89');
  assert.equal(listings.at(-1).description,'Details 89');
  assert.equal(data.records.find(item=>item.pagination).ref,'next');
  assert.equal(data.coverage.omittedAfter,0);
  assert.equal(data.nextCall,undefined);
});

test('joins observed form controls, options, submit target and frame text without leaking stored answers',async () => {
  const child={...frame,frame:'child',url:'https://other.test/form',text:'Choose delivery and submit.',elements:[
    {tag:'input',type:'email',ref:'email',name:'Email',required:true,value:'private@example.test'},
    {tag:'input',type:'password',ref:'password',name:'Password',value:'stored-secret'},
    {tag:'input',role:'combobox',name:'Transport',ref:'transport',value:'',expanded:'true'},
    {tag:'div',role:'option',name:'Rail',ref:'rail',selected:true},
    {tag:'select',type:'select-one',ref:'frequency',name:'Frequency',selectedIndex:0,options:[{value:'once',label:'Once'}]},
    {tag:'input',type:'checkbox',ref:'policy',name:'Policy',checked:false},
    {tag:'input',type:'file',ref:'file',name:'Document',hidden:true,uploadOnly:true},
    {tag:'button',type:'submit',ref:'submit',name:'Send',formId:'main-form'}
  ]};
  const result=await inspectBrowserPage({tabId:'tab'}, {browserCall:async()=>native({...page,frames:[frame,child]})});
  const data=body(result);
  assert.equal(data.observationReceipt,identity.observationReceipt);
  const byRef=new Map(data.records.filter(row=>row.ref).map(row=>[row.ref,row]));
  assert.equal(byRef.get('email').frame,'child');
  assert.equal(byRef.get('transport').inputPopulated,false);
  assert.equal(byRef.get('transport').populated,undefined);
  assert.equal(byRef.get('rail').selected,true);
  assert.deepEqual(byRef.get('frequency').options,[{value:'once',label:'Once'}]);
  assert.equal(byRef.get('policy').checked,false);
  assert.equal(byRef.get('file').uploadOnly,true);
  assert.equal(byRef.get('submit').submitRef,'submit');
  assert(data.records.some(row=>row.text===child.text));
  assert.doesNotMatch(result.contentItems[0].text,/stored-secret|private@example/);
});

test('a URL-only inspection opens exactly once after confirmed absence, and preserves changed tab identity failures',async () => {
  const calls=[];
  const result=await inspectBrowserPage({url:page.url},{browserCall:async args=>{
    calls.push(args);
    if (calls.length===1) return native({tabs:[]});
    return native(page);
  }});
  assert(result.success);
  assert.deepEqual(calls.map(c=>c.action),['tabs','open','snapshot']);
  assert.equal(calls.at(-1).expectedDocumentId,page.documentId);
  assert.equal(body(result).openedTabId,'tab');
  for (const code of ['BROWSER_TAB_URL_AMBIGUOUS','BROWSER_READ_TARGET_CHANGED']) {
    const calls=[];
    const result=await inspectBrowserPage({url:page.url},{browserCall:async args=>{calls.push(args);return args.action==='tabs'?native({tabs:[identity]}):failure(code);}});
    assert.equal(result.code,code);
    assert.deepEqual(calls.map(c=>c.action),['tabs','snapshot']);
  }
  const result2=await inspectBrowserPage({url:page.url,expectedUrl:page.url,expectedDocumentId:page.documentId},
    {browserCall:async args=>{assert.equal(args.action,'snapshot');return failure('BROWSER_TAB_NOT_FOUND');}});
  assert.equal(result2.code,'BROWSER_TAB_NOT_FOUND');
});

test('reports renderer coverage and pages large live inventories without mixing changed observations',async () => {
  const elements=Array.from({length:295},(_,i)=>({tag:'a',name:'Member '+i+' '+('あ'.repeat(135)),
    ref:'m'+i,href:'https://example.test/members/'+i}));
  const observed={...page,frameCoverage:{totalFrames:3,skippedByTimeLimit:1,skippedByFrameLimit:0},
    frameErrors:[{frame:'sub2',error:'frame detached'}],frames:[{...frame,elements,truncated:true}]};
  const deps={browserCall:async()=>native(observed)};
  let args={tabId:'tab'}, received=0;
  do {
    const result=await inspectBrowserPage(args,deps);
    assert(result.success);
    assert(Buffer.byteLength(result.contentItems[0].text)<=48*1024);
    const data=body(result);
    assert(data.coverage.sourceIssues.some(issue=>issue.frame==='sub2'));
    assert.equal(data.coverage.start,received);
    received+=data.records.length;
    assert.equal(data.coverage.omittedAfter,data.coverage.totalRecords-received);
    args=data.nextCall;
    if(args) assert.equal(args.start,received);
  } while(args);
  assert.equal(received,297);
  const cursor=body(await inspectBrowserPage({tabId:'tab'},deps)).nextCall;
  observed.frames[0].elements.shift();
  const changed=await inspectBrowserPage(cursor,deps);
  assert.equal(changed.code,'BROWSER_INSPECTION_CHANGED');
});

test('retains unavailable states, native failure receipts, and abort before navigation',async () => {
  for(const extra of [{protectedContent:true},{pendingInteraction:{kind:'file_chooser'}},{navigationUnsettled:true}]) {
    const r=await inspectBrowserPage({tabId:'tab'},{browserCall:async()=>native({...page,...extra})});
    assert.equal(r.success,false);assert.equal(body(r).records,undefined);
  }
  const uncertain=failure('BROWSER_POST_ACTION_OBSERVATION_FAILED',{receipt:{tabCreated:true}});
  const calls=[];
  const lost=await inspectBrowserPage({url:page.url},{browserCall:async args=>{
    calls.push(args);return calls.length===1?native({tabs:[]}):uncertain;
  }});
  assert.equal(lost,uncertain);
  assert.equal(calls.length,2);
  const aborted=new AbortController();
  aborted.abort();
  await assert.rejects(inspectBrowserPage({url:page.url},{signal:aborted.signal,browserCall:async()=>assert.fail()}),{name:'AbortError'});
});

const shell = {...page,frames:[{...frame,text:'Fetching application form…',observation:'content-observed',readyState:'complete'}]};
const readyForm = {...page,frames:[{...frame,text:'Applicant details',elements:[
  {tag:'input',type:'text',ref:'name',name:'Name',value:''}]}]};

test('hydration is observed in the original inspection without another open or any page input',async()=>{
  const calls=[];
  const result=await inspectBrowserPage({url:page.url},{browserCall:async (args,{signal}={})=>{
    calls.push(args);
    if(args.action==='tabs')return native({tabs:[]});
    if(calls.length<=3)return native(shell);
    assert(signal instanceof AbortSignal);
    assert.equal(args.expectedDocumentId,page.documentId);assert.equal(args.expectedUrl,page.url);
    return native(readyForm);
  }});
  assert.deepEqual(calls.map(c=>c.action),['tabs','open','snapshot','snapshot']);
  assert.equal(body(result).records.find(rec=>rec.kind==='field').ref,'name');
});
test('embedded loading forms wait despite unrelated page chrome, and hidden frames and ordinary content remain immediate',async()=>{
  const main={...frame,elements:[{tag:'a',role:'link',ref:'jobs',name:'Jobs',href:identity.url}]};
  const child={...shell.frames[0],frame:'child'};
  let count=0;
  const first=await inspectBrowserPage({tabId:'tab'},{browserCall:async()=>native({...page,frames:[main,
    ++count===1?child:{...readyForm.frames[0],frame:'child'}]})});
  assert.equal(first.success,true);assert.equal(count,2);
  for(const candidate of [
    {...page,frames:[main,{...child,embeddingVisibility:{state:'hidden'}}]},
    {...page,frames:[{...frame,text:'This job is no longer available.'}]},
    {...page,frames:[{...readyForm.frames[0],text:'Fetching application form…'}]},
    {...page,frames:[{...main,text:'Roles\nLoading results...\n10 matching roles'}]}
  ]){
    let calls=0;
    const result=await inspectBrowserPage({tabId:'tab'},{browserCall:async()=>{calls++;return native(candidate);}});
    assert.equal(result.success,true);assert.equal(calls,1);
  }
});
test('persistent explicit placeholder is reported as still loading, with an exact tab recovery',async()=>{
  const calls=[];
  const r=await inspectBrowserPage({tabId:'tab'},{browserCall:async args=>{calls.push(args);return native(shell);}});
  assert.equal(r.success,false);assert.equal(r.code,'BROWSER_PAGE_STILL_LOADING');
  assert.equal(body(r).readiness.state,'loading');assert.deepEqual(body(r).nextCall,{action:'inspect',tabId:'tab'});
  assert.equal(body(r).records,undefined);
  assert(calls.length<=9 && calls.every(c=>c.action==='snapshot'));
});
test('a replaced document and native read failure are preserved during hydration without another open',async()=>{
  for(const next of [native({...readyForm,documentId:'replacement'}),failure('BROWSER_READ_TARGET_CHANGED')]){
    let count=0;
    const r=await inspectBrowserPage({tabId:'tab'},{browserCall:async()=>++count===1?native(shell):next});
    assert.equal(r.success,false);assert.equal(r.code,'BROWSER_READ_TARGET_CHANGED');assert.equal(count,2);
  }
});
test('caller cancellation interrupts a readiness wait and a revision-bound cursor never waits for different contents',async()=>{
  const controller=new AbortController();let count=0;
  await assert.rejects(inspectBrowserPage({tabId:'tab'},{signal:controller.signal,browserCall:async()=>{
    count++;setImmediate(()=>controller.abort());return native(shell);
  }}),{name:'AbortError'});assert.equal(count,1);
  count=0;
  const r=await inspectBrowserPage({tabId:'tab',expectedDocumentId:page.documentId,expectedUrl:page.url,inspectionRevision:'a'.repeat(64),start:2},
    {browserCall:async()=>{count++;return native(shell);}});
  assert.equal(r.code,'BROWSER_INSPECTION_CHANGED');assert.equal(count,1);
});

test('structural question context distinguishes a combobox with an icon button and standalone answer buttons',async()=>{
  const elements=[
    {ref:'city',name:'Start typing...',tag:'input',role:'combobox',type:'text',value:''},
    {ref:'icon',name:'',tag:'button',role:'button',type:'submit'},
    ...['Yes','No'].map(name=>({ref:name,name,tag:'button',role:'button',type:'submit'})),
  ];
  const node=(id,parentId,tag,extra={})=>({id,parentId,tag,kind:'element',...extra});
  const nodes=[node('s1',null,'main'),
    node('s2','s1','div'),node('s3','s2','label',{text:'Location',attributes:{for:'missing-location-input'}}),
    node('s4','s2','div'),node('s5','s4','input',{ref:'city'}),node('s6','s4','button',{ref:'icon'}),
    node('s7','s1','div'),node('s8','s7','label',{text:'Use the supplied contact details?',attributes:{for:'virtual-field'}}),
    node('s9','s7','div'),node('s10','s9','button',{ref:'Yes',attributes:{class:'_base_123 _option_456'}}),
    node('s11','s9','button',{ref:'No',attributes:{class:'_container_pjyt6_1 _option_1svni_32 _active_1svni_57 ashby-application-form-input-yesno-option'}})];
  const inspect=async structure=>body(await inspectBrowserPage({tabId:'tab'},{browserCall:async()=>native({...page,
    frames:[{...frame,elements,structure}]})}));
  const exact=await inspect({nodes,truncated:true,reasons:['field-length']});
  const field=exact.records.find(row=>row.ref==='city');
  assert.equal(field.name,'Start typing...');assert.equal(field.required,undefined);
  assert.deepEqual(field.questionContext,{question:'Location',refs:['city'],relation:'nearby-label'});
  assert.deepEqual(field.answerKinds,['option','text']);
  assert.equal(exact.records.find(row=>row.ref==='icon').questionContext,undefined);
  for(const name of ['Yes','No']){
    const button=exact.records.find(row=>row.ref===name);
    assert.deepEqual(button.questionContext,{question:'Use the supplied contact details?',refs:['Yes','No'],relation:'nearby-label',
      choices:[{ref:'Yes',name:'Yes'},{ref:'No',name:'No',classMarkers:['_active_1svni_57']}]});
    assert.equal(button.checked,undefined);assert.equal(button.selected,undefined);
    assert.equal(button.kind,'control');assert.equal(button.browserAction,'click');assert.equal(button.submitRef,undefined);
  }
  const declared=await inspect({nodes:nodes.map(node=>node.ref==='Yes'?{...node,attributes:{'aria-pressed':'false','data-state':'off',class:'focus-visible:active'}}:
    node.ref==='No'?{...node,attributes:{'aria-pressed':'true','data-state':'on',class:'is-active','data-private':'secret'}}:node),truncated:false});
  assert.deepEqual(declared.records.find(row=>row.ref==='Yes').questionContext.choices,[
    {ref:'Yes',name:'Yes',aria:{'aria-pressed':'false'},data:{'data-state':'off'}},
    {ref:'No',name:'No',aria:{'aria-pressed':'true'},data:{'data-state':'on'},classMarkers:['is-active']},
  ]);
  const incomplete=await inspect({nodes,truncated:true,reasons:['nodes']});
  assert(incomplete.records.every(row=>!row.questionContext));
  const ambiguous=await inspect({nodes:[...nodes,node('s12','s2','label',{text:'Alternate caption'})],truncated:false});
  assert.equal(ambiguous.records.find(row=>row.ref==='city').questionContext,undefined);
});

test('native button combobox is an option field, and a failed hydration read can omit contentItems',async()=>{
  const picker={tag:'button',role:'combobox',type:'submit',ref:'pick',name:'Location',formId:'application'};
  const inspected=await inspectBrowserPage({tabId:'tab'},{browserCall:async()=>native({...page,frames:[{...frame,elements:[picker]}]})});
  const rows=body(inspected).records.filter(row=>row.ref==='pick');
  assert.equal(rows.length,1);assert.equal(rows[0].kind,'field');assert.deepEqual(rows[0].answerKinds,['option']);
  assert.equal(rows[0].submitRef,undefined);
  let n=0;
  const failed=await inspectBrowserPage({tabId:'tab'},{browserCall:async()=>++n===1?native(shell):{success:false,code:'NATIVE_LOST'}});
  assert.equal(failed.code,'NATIVE_LOST');assert.equal(n,2);assert.equal(JSON.parse(failed.contentItems[0].text).nextCall.tabId,'tab');
});

test('a freshly opened page recovers one changed document on the same tab without another navigation',async()=>{
 const calls=[];
 const next={...page,documentId:'tab:5',url:'https://example.test/redirected',frames:[{...frame,text:'New document evidence'}]};
 const r=await inspectBrowserPage({url:page.url},{browserCall:async a=>{
  calls.push(a);
  if(a.action==='tabs')return native({tabs:[]});
  if(a.action==='open')return native(page);
  if(a.expectedDocumentId)return failure('BROWSER_READ_TARGET_CHANGED');
  assert.equal(a.tabId,page.tabId);assert.equal(a.url,undefined);
  return native(next);
 }});
 assert.equal(r.success,true,JSON.stringify(r));
 assert.deepEqual(calls.map(a=>a.action),['tabs','open','snapshot','snapshot']);
 assert.equal(body(r).url,next.url);assert.equal(body(r).documentId,next.documentId);
 assert.equal(body(r).inspectionRecovery[0].code,'BROWSER_READ_TARGET_CHANGED');
 assert.ok(body(r).records.some(row=>row.text==='New document evidence'));
});
test('newly opened hydration can recover a replaced document once but never read another tab',async()=>{
 const next={...readyForm,documentId:'tab:5'};
 for(const other of [false,true]){
  let reads=0,opens=0;
  const r=await inspectBrowserPage({url:page.url},{browserCall:async a=>{
   if(a.action==='tabs')return native({tabs:[]});
   if(a.action==='open'){opens++;return native(shell);}
   reads++;
   if(reads===1)return native(shell);
   if(reads===2)return failure('BROWSER_READ_TARGET_CHANGED');
   return native(other?{...next,tabId:'other'}:next);
  }});
  assert.equal(opens,1);assert.equal(reads,3);assert.equal(r.success,!other);
  if(!other){assert.equal(body(r).documentId,next.documentId);assert.equal(body(r).inspectionRecovery[0].stage,'hydration');}
 }
});
test('fresh-open recovery is bounded and never replaces an explicit old-document assertion',async()=>{
 for(const explicit of [false,true]){
  const calls=[];
  const args=explicit?{tabId:page.tabId,expectedUrl:page.url,expectedDocumentId:page.documentId}:{url:page.url};
  const result=await inspectBrowserPage(args,{browserCall:async a=>{
   calls.push(a);
   if(a.action==='tabs')return native({tabs:[]});
   if(a.action==='open')return native(page);
   return failure('BROWSER_READ_TARGET_CHANGED');
  }});
  assert.equal(result.code,'BROWSER_READ_TARGET_CHANGED');
  assert.equal(calls.length,explicit?1:4);
  assert.equal(calls.filter(a=>a.action==='open').length,explicit?0:1);
 }
});
const temporaryPage={...page,pageCleanup:{closeCall:{action:'close',browser:'relay',tabId:page.tabId}},frames:[{...frame,elements:[{tag:'a',role:'link',name:'Observed destination',href:'https://example.test/item',ref:'live-link'}]}]};
test('temporary URL inspection returns observed evidence and verifies release of only its newly opened tab',async()=>{
 const calls=[];
 const result=await inspectBrowserPage({url:page.url,temporary:true},{browserCall:async a=>{
  calls.push(a);
  if(a.action==='tabs')return native({tabs:[]});
  if(a.action==='close'){
   assert.deepEqual(a,{action:'close',browser:'relay',tabId:page.tabId,expectedUrl:page.url,expectedDocumentId:page.documentId,observationReceipt:page.observationReceipt});
   return native({closeReceipt:{tabId:page.tabId,verifiedAbsent:true}});
  }
  return native(temporaryPage);
 }});
 const view=body(result);
 assert.equal(result.success,true);
 assert.deepEqual(calls.map(a=>a.action),['tabs','open','snapshot','close']);
 assert.equal(view.retention.state,'closed');assert.equal(view.tabId,undefined);assert.equal(view.formCall,undefined);
 assert.ok(view.records.some(row=>row.href==='https://example.test/item'));
 assert.doesNotMatch(JSON.stringify(view.records),/live-link/);
});
test('temporary inspection retains prior tabs, forms, partial capture and missing native cleanup proof',async()=>{
 for(const kind of ['prior','form','partial','missing']){
  const calls=[];
  const result=await inspectBrowserPage({url:page.url,temporary:true},{browserCall:async a=>{
   calls.push(a);
   if(a.action==='tabs')return native({tabs:kind==='prior'?[identity]:[]});
   assert.notEqual(a.action,'close');
   if(kind==='form')return native({...temporaryPage,frames:readyForm.frames});
   if(kind==='partial')return native({...temporaryPage,frames:[{...frame,truncated:true}]});
   return native(kind==='missing'?page:temporaryPage);
  }});
  assert.equal(result.success,true,kind);assert.equal(body(result).retention.state,'kept',kind);
  if(kind==='prior')assert.ok(!calls.some(a=>a.action==='open'));
 }
});
test('temporary inspection exposes unverified cleanup separately from its preserved observations',async()=>{
 const r=await inspectBrowserPage({url:page.url,temporary:true},{browserCall:async a=>
   a.action==='tabs'?native({tabs:[]}):a.action==='close'?failure('BROWSER_CLEANUP_STALE_TARGET'):native(temporaryPage)});
 assert.equal(r.success,false);assert.equal(r.code,'BROWSER_CLEANUP_STALE_TARGET');
 assert.equal(body(r).retention.state,'close-unconfirmed');
 assert.ok(body(r).records.some(row=>row.href==='https://example.test/item'));
});

test('complete page exposes stable exact label bindings, not ambiguous or private destinations',async()=>{
 const links=[
  {tag:'a',name:'Next section',ref:'next',href:'https://example.test/next'},
  {tag:'a',name:'Duplicate',ref:'one',href:'https://example.test/a'},
  {tag:'a',name:'Duplicate',ref:'two',href:'https://example.test/b'},
  {tag:'a',name:'Private',ref:'private',href:'https://example.test/login?token=secret'},
  {tag:'a',name:'Mixed',ref:'mix-a',href:'https://example.test/public'},
  {tag:'a',name:'Mixed',ref:'mix-b',href:'https://example.test/login?token=private'},
  {tag:'a',name:'__proto__',ref:'bad',href:'https://example.test/bad'},
  {tag:'a',name:'Next',ref:'generic',href:'https://example.test/generic'}
 ];
 const result=await inspectBrowserPage({tabId:'tab'},{browserCall:async()=>native({...page,frames:[{...frame,elements:links}]})});
 const targets=body(result).linkTargets;
 assert.deepEqual(targets,{'Next section':'https://example.test/next',Next:'https://example.test/generic'});
 assert.doesNotMatch(JSON.stringify(targets),/secret|private|__proto__/i);
 for(const issue of [{frameCoverage:{skippedByTimeLimit:1}},{frameErrors:[{frame:'x',error:'unavailable'}]}]){
  const incomplete=await inspectBrowserPage({tabId:'tab'},{browserCall:async()=>native({...page,...issue,frames:[{...frame,elements:links}]})});
  assert.equal(body(incomplete).linkTargets,undefined);
 }
 const truncated=await inspectBrowserPage({tabId:'tab'},{browserCall:async()=>native({...page,frames:[{...frame,truncated:true,elements:links}]})});
 assert.equal(body(truncated).linkTargets,undefined);
});

test('compound inspection preserves automatic renderer suspension receipts from its internal open',async()=>{
 const reclaim={tabId:'older',url:'https://example.test/old',documentId:'older:1',retainedDocumentId:'older:2',suspended:true,reason:'idle-inspected-read-only-html-renderer'};
 const r=await inspectBrowserPage({url:page.url},{browserCall:async a=>{
  if(a.action==='tabs')return native({tabs:[]});
  if(a.action==='open')return native({...page,capacityReclamation:reclaim});
  return native(page);
 }});
 assert.equal(r.success,true);
 assert.deepEqual(body(r).capacityReclamations,[reclaim]);
});

test('dense listing pages surface text and destinations before repeated card buttons and close temporary directory tabs',async()=>{
 const filterControls=[
  {tag:'button',type:'button',role:'button',name:'Departments',ref:'btn-dept'},
  {tag:'button',type:'button',role:'button',name:'Date Posted',ref:'btn-date'},
 ];
 const repeatedButtons=Array.from({length:45},(_,i)=>[
  {tag:'button',type:'button',role:'button',name:'Save job',ref:'save-'+i},
  {tag:'button',type:'button',role:'button',name:'Show job '+(i+1),ref:'show-'+i},
  {tag:'a',role:'link',name:'Job Posting',href:'https://example.test/job/ops-role-'+i,ref:'job-'+i},
 ]).flat();
 const directoryPage={
  ...identity,
  url:'https://example.test/jobs',
  pageCleanup:{closeCall:{action:'close',browser:'relay',tabId:identity.tabId}},
  frames:[{
   frame:'main',
   url:'https://example.test/jobs',
   title:'Jobs',
   text:'Research Operations Lead - Acme Corp - Remote US - $140K-$180K\n'.repeat(40),
   structure:{nodes:[],truncated:true,reasons:['nodes']},
   elements:[
    {tag:'input',type:'text',role:'combobox',name:'Job title or keyword',ref:'kw',value:''},
    {tag:'select',type:'select-one',role:'combobox',name:'Department',ref:'dept',options:[{label:'All',value:''}]},
    ...filterControls,
    ...repeatedButtons,
   ],
  }],
 };
 const calls=[];
 const result=await inspectBrowserPage({url:directoryPage.url,temporary:true},{browserCall:async a=>{
  calls.push(a);
  if(a.action==='tabs')return native({tabs:[]});
  if(a.action==='close')return native({closeReceipt:{tabId:identity.tabId,verifiedAbsent:true}});
  return native(directoryPage);
 }});
 assert.equal(result.success,true,JSON.stringify(result));
 const view=body(result);
 assert.equal(view.retention.state,'closed');
 assert.ok(calls.some(a=>a.action==='close'));
 assert.ok(view.records.some(row=>row.kind==='control'&&row.name==='Departments'));
 assert.ok(view.records.some(row=>row.kind==='text'&&row.text.includes('Research Operations Lead')));
 assert.ok(view.records.some(row=>row.kind==='destination'&&row.href==='https://example.test/job/ops-role-0'));
 assert.equal(view.records.some(row=>row.kind==='control'&&row.name==='Save job'),false);
});

test('a page opened by inspection is closed once read, unless asked to stay or it holds a form',async()=>{
 const searchBox={...page,frames:[{...frame,elements:[{tag:'input',type:'text',ref:'q',name:'',value:'remote jobs'}]}]};
 for(const [label,source,args,closes] of [['default',temporaryPage,{},true],['search box',{...temporaryPage,frames:searchBox.frames},{},true],
   ['kept on request',temporaryPage,{temporary:false},false],['form',{...temporaryPage,frames:readyForm.frames},{},false]]){
  const calls=[];
  const result=await inspectBrowserPage({url:page.url,...args},{browserCall:async a=>{
   calls.push(a.action);
   if(a.action==='tabs')return native({tabs:[]});
   if(a.action==='close')return native({closeReceipt:{tabId:a.tabId,verifiedAbsent:true}});
   return native(source);
  }});
  assert.equal(result.success,true,label);assert.equal(calls.includes('close'),closes,label);
 }
});
