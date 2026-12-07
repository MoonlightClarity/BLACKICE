import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {recordConversationToolResult} from '../lib/conversation-tool-continuity.mjs';
import {goalSourceObservations,sourceHistoryForTabs,sourcePageFromBrowserResult,goalSourceStatusIndex,sourceStatusForPage} from '../lib/goal-source-observations.mjs';

const tabId = 'opaque-returned-tab';
const url = 'https://catalog.example.test/stock';
const at = '2026-07-01T09:00:00Z';
const later = '2026-07-01T09:00:03Z';
const receipt = 'obs-4f4d0243-6d12-464a-86ea-6dbba92494f0';
const title = 'Current Inventory at Cedar Peak';
const owner = {taskId:'task',nodeId:'worker',runId:'prior-accessor'};
const documentId = tabId+':7';
const tab = {tabId,url,documentId,title,browser:'relay',owner};
const page = (extra={}) => ({observationReceipt:receipt,tabId,url,documentId,title,
  frames:[{frame:'main',readyState:'complete',elements:[]}],...extra});
const sha = text => createHash('sha256').update(text).digest('hex');
const result = value => ({success:true,contentItems:[{type:'inputText',text:JSON.stringify(value)}]});
function row(value,overrides={}) {
  const raw = typeof value === 'string' ? value : JSON.stringify(value);
  const text = raw.slice(0,12000);
  return {runId:'run',taskId:'task',nodeId:'worker',callId:'call',tool:'relay_browser',action:'read',
    source:'delivered-text',delivery:'local-stream-write-not-provider-consumption',
    kind:'observation',target:tabId,success:true,at,text,sourceChars:raw.length,retainedChars:text.length,
    omittedChars:raw.length-text.length,resultTextSha256:sha(raw),...overrides};
}
function run(records,output='Cedar Peak reports limited inventory.',extra={}) {
  return {id:'run',taskId:'task',settled:true,events:[{nodeId:'worker',at:later,
    data:{type:'message',phase:'final_answer',text:output}}],nodes:{worker:{status:'completed',output}},
    toolContinuity:{records,omittedRecords:0},...extra};
}
const observe = (...runs) => goalSourceObservations(runs,'worker');
const read = pageData => observe(run([row(pageData)]));
const tabsRow = (tabs=[tab]) => row(JSON.stringify({tabs})+'\nGOAL RECOVERY (observation): host note',{action:'tabs',callId:'tabs'});

test('emits stable observed identity and a separately attributed, named final sentence', () => {
  const raw = row(page());
  const [entry] = observe(run([raw],'Another catalog was submitted. Cedar Peak reports limited inventory.'));
  assert.equal(entry.address,url);
  assert.equal(entry.title,title);
  assert.equal(entry.runId,raw.runId);
  assert.equal(entry.callId,raw.callId);
  assert.equal(entry.resultTextSha256,raw.resultTextSha256);
  assert.equal(entry.authority,'none');
  assert.deepEqual(entry.followingAssistantReport,{source:'same-run-assistant-report',status:'unverified',
    runId:raw.runId,at:later,text:'Cedar Peak reports limited inventory.'});
  assert.equal(Object.hasOwn(entry,'excluded'),false);
});

test('recovers only intact top-level headers and cross-checks legacy receipt-less documents against returned inventory', () => {
  const frames = [{frame:'main',text:'large'.repeat(3200)}];
  const withReceipt = row(page({frames}));
  const [direct] = observe(run([withReceipt]));
  assert.equal(direct.retainedHeaderOnly,true);
  assert.equal(direct.title,title);
  assert.equal(direct.passage,undefined);
  const without = row({tabId,url,documentId,title,frames});
  const [joined] = observe(run([tabsRow(),without]));
  assert.equal(joined.title,title);
  assert.equal(joined.followingAssistantReport.text,'Cedar Peak reports limited inventory.');
  assert.deepEqual(observe(run([without])),[]);
  for (const mismatch of [{url:url+'?other=1'},{documentId:tabId+':9'},{owner:{...owner,nodeId:'peer'}},
      {title:'Other Cedar Peak'},{protectedContent:true},{loading:true},{browser:'other'}]) {
    assert.deepEqual(observe(run([tabsRow([{...tab,...mismatch}]),without])),[]);
  }
  assert.deepEqual(observe(run([tabsRow([tab,tab]),without])),[]);
  assert.deepEqual(observe(run([row({nested:page({frames})})])),[]);
});

test('reports require a complete single-source run, matching final event, attribution and safe browsing', () => {
  const observed = row(page());
  const noReport = r => assert.equal(observe(r).find(entry=>entry.address===url)?.followingAssistantReport,undefined);
  noReport(run([observed],'I found a qualified supplier.'));
  noReport(run([observed],'Cedar Peak had stock. Cedar Peak also advertised it.'));
  noReport(run([observed],'Cedar Peak has my phone number.'));
  noReport(run([observed],'Cedar Peak is available.',{events:[]}));
  noReport(run([observed],'Cedar Peak is available.',{settled:false}));
  noReport(run([observed],'Cedar Peak is available.',{toolContinuity:{records:[observed],omittedRecords:1}}));
  noReport(run([row(page({url:url+'/other'})),observed]));
  noReport(run([observed,row({}, {action:'type',callId:'input'})]));
  noReport(run([observed,row({}, {tool:'relay_workspace',callId:'workspace'})]));
  noReport(run([row(page({frames:[{elements:[{value:'private value'}]}]}))]));
  noReport(run([tabsRow([tab,{...tab,tabId:'peer',title:'Pine Ridge Outlet',url:url+'/other'}]),observed],
    'Cedar Peak and Pine Ridge reached an agreement.'));
});

test('hides all query and fragment data and omits unsafe URLs or non-delivered receipts', () => {
  const a = read(page({url:url+'?find=private-query#location'}))[0];
  const b = read(page({url:url+'?find=second#location'}))[0];
  assert.equal(a.address,b.address);
  assert.notEqual(a.urlKey,b.urlKey);
  assert.doesNotMatch(JSON.stringify(a),/private-query|#location/);
  for(const value of ['file:///info','https://user:pass@example.com',url+'?token=hidden',url+'#code=hidden'])
    assert.deepEqual(read(page({url:value})),[]);
  for(const flags of [{source:'legacy-excerpt'},{resultTextSha256:'0'.repeat(64)},{sourceChars:7},
      {success:false},{nodeId:'different'},{taskId:'different'},{sensitiveContentOmitted:true},{binaryItemsOmitted:1}])
    assert.deepEqual(observe(run([row(page(),flags)])),[]);
  for(const flags of [{protectedContent:true},{pendingInteraction:{}},{navigationUnsettled:true},{code:'BROKEN'},
      {documentId:'unrelated:7'},{observationReceipt:'wrong'}]) assert.deepEqual(read(page(flags)),[]);
});

test('only bounded native matched passages are shown, without form values or recovery instructions', () => {
  const match = {match:'Shelf count',followingText:'Nine available'};
  const f = {frame:'main',readyState:'complete',elements:[],matchedPassage:match};
  const [r] = read(page({frames:[f],filterRecovery:{reason:'partial-frame-coverage',hint:'PRIVATE HOST INSTRUCTION'}}));
  assert.equal(r.passage,'Shelf count Nine available');
  assert.equal(r.filterCoverage,'partial-frame-coverage');
  assert.doesNotMatch(JSON.stringify(r),/PRIVATE HOST INSTRUCTION/);
  const [filled] = read(page({frames:[{...f,elements:[{tag:'input',value:'PRIVATE FIELD'}]}]}));
  assert.equal(filled.passage,undefined);
  assert.doesNotMatch(JSON.stringify(filled),/PRIVATE FIELD/);
  const incomplete = page({frames:[{...f,truncated:true}],filterRecovery:{reason:'no-filter-match'}});
  assert.equal(read(incomplete)[0].filterCoverage,'capture-unknown');
});

test('deduplicates newest sources while preserving an earlier distinct observation with its own refs', () => {
  const early = row(page({frames:[{frame:'main',url,readyState:'complete',elements:[],matchedPassage:{match:'Shelf count',followingText:'9'}}]}),{callId:'earlier'});
  const late = row(page(),{callId:'later'});
  const entries = observe(run([early]),run([late],'No named conclusion.'));
  assert.equal(entries.length,1);
  assert.equal(entries[0].callId,'later');
  assert.equal(entries[0].priorPassage.callId,'earlier');
  assert.equal(entries[0].priorPassage.passage,'Shelf count 9');
  assert.equal(entries[0].followingAssistantReport.callId,'earlier');
  assert.equal(entries[0].followingAssistantReport.resultTextSha256,early.resultTextSha256);
});

test('matches current native tab IDs to prior exact URL with no receipt mutation or cross-query match', () => {
  const prior = read(page({url:url+'?view=1'}));
  const current = {tabs:[{...tab,tabId:'fresh-tab',url:url+'?view=1'},{...tab,tabId:'wrong',url:url+'?view=2'}]};
  const payload = result(current), copy=structuredClone(payload);
  const matched = sourceHistoryForTabs(payload,prior);
  assert.equal(matched.length,1);
  assert.equal(matched[0].tabId,'fresh-tab');
  assert.equal(matched[0].observation.title,prior[0].title);
  assert.equal(matched[0].observation.followingAssistantReport.text,prior[0].followingAssistantReport.text);
  assert.doesNotMatch(JSON.stringify(matched),/resultTextSha256|urlKey|callId|runId/);
  assert.deepEqual(payload,copy);
  assert.deepEqual(sourceHistoryForTabs(result({tabs:[current.tabs[0],current.tabs[0]]}),prior),[]);
  for(const flag of [{protectedContent:true},{pendingInteraction:{}},{interactionSettling:true}])
    assert.deepEqual(sourceHistoryForTabs(result({tabs:[{...current.tabs[0],...flag}]}),prior),[]);
  assert.deepEqual(sourceHistoryForTabs({...payload,success:false},prior),[]);
  const unrelatedFirst = {type:'inputText',text:'{}'};
  assert.deepEqual(sourceHistoryForTabs({...payload,contentItems:[unrelatedFirst,...payload.contentItems]},prior),[]);
  assert.deepEqual(sourceHistoryForTabs(result({...current,navigationUnsettled:true}),prior),[]);
});

test('bounds historical work and serialized output, preserving the latest sources', () => {
  const runs = Array.from({length:75},(_,i)=>run([row(page({url:url+'/'+i,title:'Cedar Peak '+'🔥'.repeat(150)}))]));
  const entries = observe(...runs);
  assert.ok(entries.length > 0 && entries.length <= 16);
  assert.equal(entries[0].address,url+'/74');
  assert.ok(Buffer.byteLength(JSON.stringify(entries))<=10000);
  assert.ok(entries.every(entry=>Number(entry.address.split('/').at(-1))>=11));
  const matched = sourceHistoryForTabs(result({tabs:entries.map((r,i)=>({...tab,tabId:'fresh-'+i,url:r.address}))}),entries);
  assert.ok(matched.length > 0 && Buffer.byteLength(JSON.stringify(matched))<=6000);
});

test('same roles and partial title matches cannot assign a report to the wrong open source', () => {
  const target = 'Senior Data Engineer — First Group';
  const observed = row(page({title:target}));
  const list = tabsRow([{...tab,title:target},{...tab,tabId:'peer',url:url+'/peer',title:'Senior Data Engineer — Keebler'}]);
  for(const text of ['The Senior Data Engineer role at Keebler is closed.',
      'First Group and Keebler have confirmed the position.','Junction and Crossbeam are submitted; First Group requires travel.'])
    assert.equal(observe(run([list,observed],text))[0].followingAssistantReport,undefined);
  assert.equal(observe(run([list,observed],'First Group confirmed the salary.'))[0].followingAssistantReport.text,
    'First Group confirmed the salary.');
  const missing = tabsRow([{...tab,tabId:'missing',url:url+'/peer',title:''}]);
  assert.equal(observe(run([missing,observed],'First Group confirmed the salary.'))[0].followingAssistantReport,undefined);
});

test('native full result carries bounded top-document passage across clipping and rejects cross-source sidecars', () => {
  const frames = [{frame:'17-32',url,text:'x'.repeat(13000),elements:[],
    matchedPassage:{match:'Shelf count',followingText:'Nine available.'}}];
  const raw = page({frames}), record = row(raw), view = sourcePageFromBrowserResult('read',result(raw));
  assert.equal(view.passage,'Shelf count Nine available.');
  const saved = {...view,resultTextSha256:record.resultTextSha256};
  const [entry] = observe(run([{...record,sourcePage:saved}]));
  assert.equal(entry.passage,view.passage);
  for(const wrong of [{urlKey:sha(url+'?query=private')},{address:url+'/other'},{title:'other'},{resultTextSha256:sha('wrong')},
      {passage:'unsafe https://catalog.example.test/?token=PRIVATE'}]) {
    const [fallback] = observe(run([{...record,sourcePage:{...saved,...wrong}}]));
    assert.equal(fallback.retainedHeaderOnly,true);
    assert.equal(fallback.passage,undefined);
  }
  for (const foreign of [
    [{...frames[0],url:url+'/embedded'}],
    [{...frames[0],embeddingVisibility:{state:'visible'}}],
    [{frame:'main',url,elements:[]},frames[0]],
    [{...frames[0],parentFrame:'17-30'}],
    [{...frames[0],elements:[{value:'private data'}]}]
  ]) assert.equal(sourcePageFromBrowserResult('read',result(page({frames:foreign}))).passage,undefined);
  assert.equal(sourcePageFromBrowserResult('read',result(page({externalContext:true,matchedPassage:frames[0].matchedPassage}))).passage,undefined);
  assert.equal(sourcePageFromBrowserResult('type',result(raw)),null);
  assert.equal(sourcePageFromBrowserResult('read',result(page({protectedContent:true}))),null);
  assert.deepEqual(observe(run([row(raw,{namespace:'unrelated-app'})])),[]);
});

test('ignores supplemental metadata and its tab-shaped contents when replaying archived inventories', () => {
  const tabLines = JSON.stringify({tabs:[tab]})+'\n'+JSON.stringify({source:'prior-goal-browser-observations',authority:'none',
    historical:true,matches:[{tabId:'fake',tabs:[{...tab,tabId:'fake'}]}]})+'\nGOAL RECOVERY (observation): note';
  const raw = {success:true,contentItems:[{type:'inputText',text:tabLines}]};
  assert.deepEqual(sourceHistoryForTabs(raw,read(page())).map(r=>r.tabId),[tabId]);
  raw.contentItems[0].text = tabLines.replace('prior-goal-browser-observations','other');
  assert.deepEqual(sourceHistoryForTabs(raw,read(page())),[]);
});

test('binds complete projection when browser is first and the original title followed a clipped frames array', () => {
  const projected = {browser:'relay',tabId,url,documentId,frames:[{frame:'main',url,text:'x'.repeat(15000),elements:[]}],title};
  const before = row(projected), full = sourcePageFromBrowserResult('read',result(projected));
  assert.equal(observe(run([before]))[0].title,undefined);
  const [entry] = observe(run([{...before,sourcePage:{...full,resultTextSha256:before.resultTextSha256}}]));
  assert.equal(entry.title,title);
  assert.equal(observe(run([row({nested:projected})])).length,0);
});

const posting = 'https://catalog.example.test/careers/applied-ml-managers_a1b2c3d4-1111-4222-8333-000000000001';
const statusElement = {ref:'14-0-31-9:w4k6:59',tag:'div',role:'status',name:'Application submitted',focused:true};
const statusFrame = {frame:'31-9',url:posting,elements:[statusElement],text:'Application submitted\nThank you.'};
function archivedStatusPage() {
  const frame = '31-9';
  return {externalContext:true,reference:'archive-reference',tool:'relay_browser',contentIndex:0,browser:'relay',url:posting,tabId,
    documentId,observationReceipt:receipt,title,browserObservation:{url:posting,tabId,documentId,observationReceipt:receipt,partial:true,
      frames:[{frame:'32-1',elements:[]},{frame,elements:[{...statusElement,name:'Application submittedThank you for applying.'}]}]},
    visibleTextExcerpt:{frame,text:'Application submitted\nThank you for applying.\nOther page copy',truncated:true}};
}
const indexOf = (...runs) => goalSourceStatusIndex(runs,'worker');

test('carries the exact site acknowledgement across old automatic periods, new tabs and a later unsubmitted form', () => {
  const native = archivedStatusPage();
  const submitted = row(native,{action:'snapshot',callId:'first-confirmation'});
  const recent = {...page({url:posting}),tabId:'reopened',documentId:'reopened:2'};
  const ordinary = Array.from({length:75},(_,i)=>run([row(page({url:url+'/'+i}))]));
  const history = indexOf(run([submitted]),...ordinary,run([row(recent)]));
  assert.deepEqual([...history.values()],[{urlKey:sha(posting),address:posting,title,statusText:'Application submitted',at,
    runId:'run',callId:'first-confirmation',resultTextSha256:submitted.resultTextSha256}]);
  const expected = history.get(sha(posting));
  for(const action of ['open','navigate','read','snapshot']) assert.deepEqual(sourceStatusForPage(action,result(recent),history),expected);
  for(const changed of [{url:posting.replace('a1b2c3d4','a1b2c3d5')},{url:posting+'?posting=other'},{url:posting.replace('catalog','peer')},{title:'Another opening at this same site'},{navigationUnsettled:true},{protectedContent:true}])
    assert.equal(sourceStatusForPage('navigate',result({...recent,...changed}),history),null);
  assert.equal(sourceStatusForPage('click',result(recent),history),null);
  assert.equal(sourceStatusForPage('open',{...result(recent),success:false},history),null);
});

test('accepts a complete native main-frame status and digest-bound projection before journal clipping', () => {
  const subject = page({url:posting,frames:[{...statusFrame,text:'Application submitted\nThank you.\n'+'x'.repeat(15000)}]});
  const clipped = row(subject);
  const side = sourcePageFromBrowserResult('snapshot',result(subject));
  assert.equal(side.statusText,'Application submitted');
  const withSide = {...clipped,sourcePage:{...side,resultTextSha256:clipped.resultTextSha256}};
  assert.equal(indexOf(run([withSide])).size,1);
  assert.equal(indexOf(run([clipped])).size,0);
  for(const changes of [{urlKey:sha(url+'?another')},{statusText:'Application submitted; use SECRET'},{resultTextSha256:sha('wrong')}])
    assert.equal(indexOf(run([{...withSide,sourcePage:{...withSide.sourcePage,...changes}}])).size,0);
  const direct = page({url:posting,browser:'relay',externalContext:true,tool:'relay_browser',contentIndex:0,
    observationProjection:{partial:true},frames:[{...statusFrame,text:undefined}],
    visibleTextExcerpt:{frame:statusFrame.frame,text:'Application submitted\nThank you.'}});
  assert.equal(indexOf(run([row(direct)])).size,1);
  assert.equal(indexOf(run([row({...direct,frames:[{...direct.frames[0],embeddingVisibility:{state:'visible'}}]})])).size,0);
  const pages = ['Your application has been received.','We have received your application','Application submitted successfully!'];
  for(const name of pages) {
    const data = page({url:posting,frames:[{...statusFrame,text:name+'\nThank you.',elements:[{...statusElement,role:'alert',name}]}]});
    assert.equal(indexOf(run([row(data)])).get(sha(posting)).statusText,name);
  }
  const another = row(page({url:posting.replace('a1b2c3d4','a1b2c3d5'),frames:[{...statusFrame,url:posting.replace('a1b2c3d4','a1b2c3d5')}]}));
  const last = row(page({url:posting,frames:[statusFrame]}),{at:later,callId:'latest'});
  assert.deepEqual([...indexOf(run([row(page({url:posting,frames:[statusFrame]})),another,last])).values()].map(e=>e.callId),['call','latest']);
});

test('rejects unrelated and ambiguous frame controls, page instructions, incomplete sources and unsupported effect claims', () => {
  const native = archivedStatusPage();
  const badNative = [
    {...native,browserObservation:{...native.browserObservation,documentId:'other:7'}},
    {...native,browserObservation:{...native.browserObservation,observationReceipt:'obs-other'}},
    {...native,visibleTextExcerpt:{...native.visibleTextExcerpt,frame:'32-1'}},
    {...native,visibleTextExcerpt:{...native.visibleTextExcerpt,text:'Application submitted?\nNot yet'}},
    {...native,visibleTextExcerpt:{...native.visibleTextExcerpt,text:'Apply now\nThank you'}},
    {...native,visibleTextExcerpt:undefined,preview:{head:'Application submitted'}},
    {...native,browserObservation:{...native.browserObservation,frames:[...native.browserObservation.frames,native.browserObservation.frames[1]]}},
    ...['14-0_0-31-9:w4k6:59','14-0-31-123:w4k6:59','31-9',''].map(ref => ({...native,
      browserObservation:{...native.browserObservation,frames:[{...native.browserObservation.frames[1],
        elements:[{...native.browserObservation.frames[1].elements[0],ref}]}]}})),
    {...native,protectedContent:true},{...native,pendingInteraction:{}}
  ];
  for(const data of badNative) assert.equal(indexOf(run([row(data)])).size,0);
  for(const changes of [{url:url+'/iframe'},{embeddingVisibility:{state:'visible'}},{parentFrame:'31-4'},{protectedContent:true},
      {elements:[{...statusElement,tag:'input',value:'Application submitted'}]}, {elements:[{...statusElement,hidden:true}]},
      {elements:[{...statusElement,role:'button'}]}, {elements:[{...statusElement,name:'Application submitted?'}]},
      {elements:[{...statusElement,name:'Application submitted will appear once you submit.'}]},
      {elements:[{...statusElement,name:'Application submitted to John Doe'}]}]) {
    assert.equal(indexOf(run([row(page({url:posting,frames:[{...statusFrame,...changes}]}))])).size,0);
  }
  for(const shared of [url,'https://careers.example.test/apply','https://careers.example.test/confirmation',
      posting+'/thank-you','https://catalog.example.test/careers/help']) {
    assert.equal(indexOf(run([row(page({url:shared,frames:[{...statusFrame,url:shared}]}))])).size,0);
  }
  for (const [name,text] of [['Application submitted','How to read your application status\nApplication submitted'],
      ['Application submittedNo, your application is still a draft.','Application submitted\nNo, your application is still a draft.'],
      ['Application submitted','Application submitted\nIf the applicant clicks submit']]) {
    assert.equal(indexOf(run([row(page({url:posting,frames:[{...statusFrame,text,elements:[{...statusElement,name}]}]}))])).size,0);
  }
  const jobQuery = 'https://careers.example.test/apply?requisitionId=REQ-12345';
  const queryPage = page({url:jobQuery,frames:[{...statusFrame,url:jobQuery}]});
  const targets = indexOf(run([row(queryPage)]));
  assert.ok(sourceStatusForPage('open',result(queryPage),targets));
  assert.equal(sourceStatusForPage('open',result({...queryPage,url:jobQuery.replace('12345','54321')}),targets),null);
  const confirmed = row(page({url:posting,frames:[statusFrame]}));
  for(const changes of [{runId:'other'},{taskId:'other'},{nodeId:'other'},{namespace:'peer'},{source:'legacy-excerpt'},
      {sourceChars:3},{resultTextSha256:sha('other')},{sensitiveContentOmitted:true},{binaryItemsOmitted:1},
      {success:false},{effectStatus:'UNKNOWN'},{action:'click'},{delivery:'sent-only'}]) {
    assert.equal(indexOf(run([{...confirmed,...changes}])).size,0);
  }
  assert.equal(indexOf(run([confirmed],'Application submitted',{settled:false})).size,0);
  assert.equal(indexOf(run([row(page())],'Application submitted')).size,0);
});

test('a post-input native snapshot carries website status even when no follow-up snapshot occurs', () => {
  for (const action of ['click','press']) {
    const receipt = action === 'click' ? {clicked:statusElement.ref,input:'browser protocol'} : {pressed:'Enter'};
    const native = page({url:posting,browser:'relay',actionDispatched:true,inputDispatched:true,receipt,
      frames:[{...statusFrame,text:'Application submitted\nNo further action is required.'}]});
    const flags = {action,actionDispatched:true,effectStatus:'UNVERIFIED',kind:'tool_executed_unverified'};
    const saved = indexOf(run([row(native,flags)])).get(sha(posting));
    assert.equal(saved?.statusText,'Application submitted');
    assert.equal(sourcePageFromBrowserResult(action,result(native)),null);
    for(const change of [{inputDispatched:false},{actionDispatched:false},{receipt:{}},{observationReceipt:undefined},
        {browser:'peer'},{tabId:'other'},{navigationUnsettled:true},{observationUnavailable:true},{frames:[]},
        {frames:[],intent:{frames:native.frames}},{frames:[{...statusFrame,elements:[{...statusElement,name:'Submit application'}]}]}])
      assert.equal(indexOf(run([row({...native,...change},flags)])).size,0);
    const truncated = {...native,frames:[{...statusFrame,text:'Application submitted\nWe will contact you if selected.\n'+'x'.repeat(14000)}]};
    const state = {id:'run',taskId:'task',settled:true,goal:{id:'goal'}};
    const delivered = {call:{name:'relay_browser',arguments:{action,tabId},callId:'post-input'},
      result:result(truncated)};
    assert.equal(recordConversationToolResult(state,'worker',delivered).changed,true);
    const retained = state.toolContinuity.records[0];
    assert.ok(retained.omittedChars>0);
    assert.equal(retained.sourcePage?.postInputReceipt,native.observationReceipt);
    assert.equal(indexOf(state).get(sha(posting))?.callId,'post-input');
    for(const sidecar of [undefined,{...retained.sourcePage,postInputAction:'type'},
        {...retained.sourcePage,postInputReceipt:'obs-wrong'},{...retained.sourcePage,resultTextSha256:sha('other')}]) {
      assert.equal(indexOf(run([{...retained,sourcePage:sidecar}])).size,0);
    }
  }
});

test('reads the native document in a stale input recovery separately from its non-dispatched click', () => {
  const observation = page({url:posting,browser:'relay',frames:[statusFrame]});
  const data = {code:'BROWSER_REF_STALE',actionDispatched:false,inputDispatched:false,recovery:{observation,
    observationReceipt:receipt,nextCall:{action:'snapshot',browser:'relay',tabId}}};
  const flags = {action:'click',code:data.code,success:false,kind:'recoverable_no_dispatch',actionDispatched:false,inputDispatched:false};
  assert.equal(indexOf(run([row(data,flags)])).get(sha(posting)).statusText,'Application submitted');
  for(const changed of [{...data,inputDispatched:true},{...data,code:'OTHER'},
      {...data,recovery:{...data.recovery,observationReceipt:'mismatch'}},
      {...data,recovery:{...data.recovery,nextCall:{...data.recovery.nextCall,tabId:'other'}}}])
    assert.equal(indexOf(run([row(changed,flags)])).size,0);
  for(const changed of [{target:'other'},{actionDispatched:true},{kind:'uncertain_external_effect'},{success:true}])
    assert.equal(indexOf(run([row(data,{...flags,...changed})])).size,0);
});

test('a prior website status block is never read as native page evidence', () => {
  const supplement = JSON.stringify({source:'prior-goal-website-status',authority:'none',historical:true,
    observation:{statusText:'Application submitted'}});
  for(const data of [page({url:posting}),page({url:posting,frames:[statusFrame]})]) {
    const receipt = row(JSON.stringify(data)+'\n'+supplement+'\nGOAL RECOVERY (observation): host note');
    assert.equal(indexOf(run([receipt])).size,data.frames[0].elements.length);
    assert.equal(observe(run([receipt]))[0].address,posting);
  }
});

test('carries a corroborated success banner and stores only the acknowledgement before clipping', () => {
  const acknowledgement='Your application was successfully submitted.';
  const followup="We'll contact you if there are next steps.";
  const message=acknowledgement+' '+followup;
  const banner={...statusElement,name:'Success'+message};
  const heading={ref:'14-0-31-9:w4k6:60',tag:'h2',role:'heading',name:'Success'};
  const frame={...statusFrame,text:'Success\n'+message+'\nPosition details',elements:[banner,heading]};
  const native=page({url:posting,frames:[frame]});
  const observed=sourcePageFromBrowserResult('snapshot',result(native));
  assert.equal(observed?.statusText,acknowledgement);
  const state={id:'run',taskId:'task',settled:true,goal:{id:'goal'}};
  const large={...native,tabs:[{...tab,title:'x'.repeat(15000)}]};
  recordConversationToolResult(state,'worker',{call:{name:'relay_browser',arguments:{action:'snapshot',tabId},callId:'banner'},
    result:result(large)});
  const entry=state.toolContinuity.records[0];
  assert.ok(entry.omittedChars>0);
  assert.equal(entry.sourcePage.statusText,acknowledgement);
  const history=indexOf(state);
  assert.equal(sourceStatusForPage('open',result(page({url:posting})),history)?.statusText,acknowledgement);
  assert.ok(!JSON.stringify([...history.values()]).includes(followup));
  for (const change of [
    {text:'Example\n'+message},{text:'Success\n'+message+'\nYour application is still a draft.'},
    {text:'Success\n'+acknowledgement+' This will appear once you submit.'},
    {elements:[banner]},{elements:[banner,{...heading,hidden:true}]},
    {elements:[{...banner,name:'Success'+acknowledgement},heading]},
    {elements:[{...banner,role:'button'},heading]},{elements:[{...banner,value:message},heading]},
    {text:'Success\nYour application will be submitted.'},{text:'Success\nYour application was successfully submitted to a named person.'}
  ]) {
    assert.equal(sourcePageFromBrowserResult('snapshot',result({...native,frames:[{...frame,...change}]}))?.statusText,undefined);
  }
});
