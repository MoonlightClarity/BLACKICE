import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {goalSourceObservations,sourceHistoryForTabs,sourcePageFromBrowserResult} from '../lib/goal-source-observations.mjs';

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
