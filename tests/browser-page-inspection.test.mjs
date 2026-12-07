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
