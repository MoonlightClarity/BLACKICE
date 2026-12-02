import test from 'node:test';
import assert from 'node:assert/strict';
import { projectBrowserFailureDiagnostic } from '../lib/browser-reference-diagnostic.mjs';
import { createBrowserToolHandler } from '../lib/browser.mjs';
import { toolResultEvent } from '../lib/tool-outcomes.mjs';
import { retainToolFailureHistory, projectToolFailureHistory, failureFingerprint } from '../public/next/chat/tool-failure.mjs';

const rect=(x=10,y=20)=>({x,y,width:80,height:24});
const reveal=()=>({alignment:'nearest',viewport:{width:1280,height:900},targetBefore:rect(10,920),targetAfter:rect(10,920),
  pageScrollBefore:{x:0,y:0},pageScrollAfter:{x:0,y:0},scrollContainers:[{overflowX:'hidden',overflowY:'auto',beforeX:0,beforeY:100,afterX:0,afterY:100,maxX:0,maxY:100,clippedX:false,clippedY:true}]});
const saved=event=>projectToolFailureHistory(JSON.parse(JSON.stringify(retainToolFailureHistory(undefined,{nodeId:'agent',at:'2026-11-28T01:00:00.000Z',data:event}))));
const runFailure=async(error,action='click')=>{
  const browser={status:()=>({available:true,contained:true,activeTab:'one',tabs:[{tabId:'one',url:'https://example.test/'}]}),perform:async()=>{throw error;}};
  const call={name:'relay_browser',callId:'diagnostic-call',arguments:{action,browser:'relay',tabId:'one',...(action==='press'?{key:'Enter'}:{ref:'observed-ref'})}};
  const result=await createBrowserToolHandler({browser})(call);
  return {result,event:toolResultEvent(call,result)};
};

test('bounded error envelope preserves only explicit dispatch facts',()=>{
  for(const flag of [false,true,undefined]){
    const raw={code:'BROWSER_INPUT_FOCUS_CHANGED',keyboardStage:'post-keydown',keyboardCheck:'native-input',keyboardFocus:{targetFocused:false,targetConnected:true,documentFocused:true},
      ...(flag===undefined?{}:{actionDispatched:flag,inputDispatched:flag}),message:'PRIVATE_PASSWORD',stack:'PRIVATE_STACK',contentItems:[{text:'PRIVATE_TEXT'}]};
    const safe=projectBrowserFailureDiagnostic(raw);
    assert.equal(safe.code,raw.code);assert.equal(safe.actionDispatched,flag);assert.equal(safe.inputDispatched,flag);
    assert.equal(safe.keyboardStage,'post-keydown');assert.equal(safe.keyboardFocus.targetConnected,true);
    assert.doesNotMatch(JSON.stringify(safe),/PRIVATE_/);
  }
  assert.deepEqual(projectBrowserFailureDiagnostic({code:'private error prose',inputDispatched:'false',actionDispatched:false}),{actionDispatched:false});
  const throwing={get code(){throw Error('private getter');},inputDispatched:false};
  assert.deepEqual(projectBrowserFailureDiagnostic(throwing),{inputDispatched:false});
});

test('bounded revealed geometry validates numbers and omits arbitrary node data',()=>{
  const raw={code:'BROWSER_TARGET_COVERED',pointerStage:'pre-pointer-identity',blocker:{modalPresent:true,viewportOverlay:false,private:'PRIVATE_MODAL'},
    revealDiagnostic:{...reveal(),selector:'PRIVATE_SELECTOR',targetBefore:{...rect(),x:Infinity},targetAfter:{...rect(12.345,22),text:'PRIVATE_TEXT'},scrollContainers:Array.from({length:8},()=>({...reveal().scrollContainers[0],id:'PRIVATE_NODE'}))},
    diagnosticFailures:[{stage:'reveal-before',category:'exception',message:'PRIVATE_ERROR'},{stage:'PRIVATE_STAGE',category:'exception'}]};
  const safe=projectBrowserFailureDiagnostic(raw);
  assert.equal(safe.revealDiagnostic.targetBefore,undefined);assert.equal(safe.revealDiagnostic.targetAfter.x,12.35);
  assert.equal(safe.revealDiagnostic.scrollContainers.length,4);assert.deepEqual(safe.diagnosticFailures,[{stage:'reveal-before',category:'exception'}]);
  assert.doesNotMatch(JSON.stringify(safe),/PRIVATE_/);
  assert.equal(projectBrowserFailureDiagnostic({...raw,code:'BROWSER_ACTION_FAILED'}).revealDiagnostic,undefined);
  assert.equal(projectBrowserFailureDiagnostic({...raw,pointerStage:'pre-pointer-capture'}).revealDiagnostic,undefined);
});

test('bounded native pointer evidence keeps measured units and one recovery level',()=>{
  const nested={reason:'control-changed',pointerCheck:'verify-hit',pointerVerification:'hit-mismatch',pointerRecovery:'preparation-failed',
    pointerCoordinateUnit:'css-px',pointerLookupRoundingUnit:'centi-css-px',pointerInputX:20.235,pointerInputY:50,pointerLocalX:4,pointerLookupX:20,
    pointerResolvedObject:'node',pointerNativeNodeType:1,pointerNativeConnected:true,pointerTargetConnected:true,pointerSameDocument:false,pointerStateDocumentMatches:true,
    target:'PRIVATE_TARGET',frameId:'PRIVATE_FRAME'};
  nested.pointerRecoveryFailure={stage:'reveal',cause:'target-covered',revealDiagnostic:reveal(),browserReferenceDiagnostic:{...nested,pointerRecoveryFailure:{stage:'reveal',cause:'other',secret:'PRIVATE_SECRET'}}};
  const safe=projectBrowserFailureDiagnostic({code:'BROWSER_REF_STALE',inputDispatched:false,browserReferenceDiagnostic:nested});
  assert.equal(safe.browserReferenceDiagnostic.pointerInputX,20.24);
  assert.equal(safe.browserReferenceDiagnostic.pointerSameDocument,false);
  assert.equal(safe.browserReferenceDiagnostic.pointerRecoveryFailure.browserReferenceDiagnostic.pointerRecoveryFailure,undefined);
  assert.doesNotMatch(JSON.stringify(safe),/PRIVATE_/);
  const invalid=projectBrowserFailureDiagnostic({code:'BROWSER_REF_STALE',browserReferenceDiagnostic:{...nested,pointerCoordinateUnit:'PRIVATE_UNIT',pointerNativeNodeType:99,pointerNativeConnected:'PRIVATE_BOOL'}});
  assert.equal(invalid.browserReferenceDiagnostic.pointerInputX,undefined);assert.equal(invalid.browserReferenceDiagnostic.pointerNativeNodeType,undefined);assert.equal(invalid.browserReferenceDiagnostic.pointerNativeConnected,undefined);
});

test('post-wheel document stage never supplies dispatch proof',()=>{
  const raw={code:'BROWSER_INPUT_DOCUMENT_CHANGED',documentStage:'post-wheel-input'};
  assert.equal(projectBrowserFailureDiagnostic(raw).documentStage,undefined);
  assert.equal(projectBrowserFailureDiagnostic({...raw,inputDispatched:false}).documentStage,undefined);
  assert.equal(projectBrowserFailureDiagnostic({...raw,inputDispatched:true}).documentStage,'post-wheel-input');
  assert.equal(projectBrowserFailureDiagnostic({...raw,inputDispatched:true,code:'BROWSER_REF_STALE'}).documentStage,undefined);
});

test('covered rejection survives the real wrapper, event and saved history',async()=>{
  const error=Object.assign(new Error('Target could not be reached.'),{code:'BROWSER_TARGET_COVERED',actionDispatched:false,inputDispatched:false,pointerStage:'pre-pointer-identity',
    blocker:{modalPresent:true,viewportOverlay:false,outOfViewport:true},revealDiagnostic:reveal(),diagnosticFailures:[{stage:'blocker-inspection',category:'unavailable'}]});
  const {result,event}=await runFailure(error);
  assert.equal(result.success,false);assert.equal(result.inputDispatched,false);
  const history=saved(event),evidence=history.receipts[0].evidence;
  assert.deepEqual(evidence.revealDiagnostic,reveal());assert.equal(evidence.outOfViewport,true);
  assert.deepEqual(evidence.diagnosticFailures,[{stage:'blocker-inspection',category:'unavailable'}]);
  assert.doesNotMatch(JSON.parse(result.contentItems[0].text).recovery?.hint||'',/A visible modal blocks/);
});

test('post-keydown focus comparison survives without an unsent claim',async()=>{
  const {result,event}=await runFailure(Object.assign(new Error('Focus changed after keydown.'),{code:'BROWSER_INPUT_FOCUS_CHANGED',inputDispatched:true,
    keyboardStage:'post-keydown',keyboardCheck:'native-input',keyboardFocus:{targetFocused:false,documentFocused:true,targetConnected:true,private:'PRIVATE_VALUE'}}),'press');
  assert.equal(result.inputDispatched,true);assert.equal(result.actionDispatched,undefined);
  const history=saved(event);assert.equal(history.receipts[0].inputDispatched,true);
  assert.equal(history.receipts[0].evidence.keyboardStage,'post-keydown');assert.equal(history.receipts[0].evidence.keyboardFocus.targetConnected,true);
  assert.doesNotMatch(JSON.stringify(history),/PRIVATE_/);
});

test('native hit and recovery classifications survive the actual failure event path',async()=>{
  const {event}=await runFailure(Object.assign(new Error('Native hit disagreed.'),{code:'BROWSER_REF_STALE',inputDispatched:false,browserReferenceDiagnostic:{
    reason:'control-changed',pointerCheck:'verify-hit',pointerVerification:'hit-mismatch',pointerRecovery:'preparation-failed',pointerCoordinateUnit:'css-px',
    pointerInputX:50,pointerLookupX:49.9,pointerResolvedObject:'node',pointerNativeNodeType:1,pointerSameDocument:false,
    pointerRecoveryFailure:{stage:'frame-point',cause:'frame-identity',browserReferenceDiagnostic:{reason:'frame-changed',frameLineageChanged:true}}}}));
  const evidence=saved(event).receipts[0].evidence;
  assert.equal(evidence.pointerCoordinateUnit,'css-px');assert.equal(evidence.pointerLookupX,49.9);assert.equal(evidence.pointerSameDocument,false);
  assert.equal(evidence.pointerRecoveryFailure.cause,'frame-identity');
  assert.equal(evidence.pointerRecoveryFailure.browserReferenceDiagnostic.reason,'frame-changed');
});

test('existing focus failure fingerprint remains byte-stable without newly measured facts',()=>{
  const row={"nodeId":"agent","tool":"relay_browser","action":"fill","code":"BROWSER_INPUT_FOCUS_CHANGED","evidence":{"keyboardStage":"pre-key-input","keyboardFocus":{"targetFocused":true,"documentFocused":false,"mainFrame":true,"offscreenMain":false}}};
  assert.equal(failureFingerprint(row),"[\"agent\",\"relay_browser\",\"fill\",\"BROWSER_INPUT_FOCUS_CHANGED\",null,null,null,null,null,\"pre-key-input\",null,null,null,null,null,null,null,null,null,null,null,[\"keyboard-focus\",true,false,true,false]]");
  assert.notEqual(failureFingerprint({...row,evidence:{...row.evidence,keyboardCheck:'fill-focus'}}),failureFingerprint(row));
  assert.equal(failureFingerprint({...row,evidence:{...row.evidence,pointerResolvedObject:'PRIVATE_UNTRUSTED'}}),failureFingerprint(row));
});

test('credential wrappers retain one bounded original cause and reject deeper or unrelated diagnostics',()=>{
 const source={code:'BROWSER_INPUT_FOCUS_CHANGED',inputDispatched:true,keyboardStage:'post-keydown',keyboardCheck:'native-input',
  keyboardFocus:{targetFocused:true,documentFocused:false,mainFrame:true,offscreenMain:true},message:'PRIVATE_CAUSE',text:'PRIVATE_TEXT'};
 const wrapped=projectBrowserFailureDiagnostic({code:'BROWSER_CREDENTIAL_FILL_UNCONFIRMED',credentialStage:'field-fill',credentialCause:'fill-unconfirmed',failureDiagnostic:source});
 assert.equal(wrapped.code,'BROWSER_CREDENTIAL_FILL_UNCONFIRMED');assert.equal(wrapped.failureDiagnostic.code,source.code);
 assert.equal(wrapped.failureDiagnostic.inputDispatched,true);assert.equal(wrapped.actionDispatched,undefined);
 assert.deepEqual(wrapped.failureDiagnostic.keyboardFocus,source.keyboardFocus);assert.ok(!JSON.stringify(wrapped).includes('PRIVATE_'));
 assert.equal(projectBrowserFailureDiagnostic({code:'BROWSER_VALIDATION',failureDiagnostic:source}).failureDiagnostic,undefined);
 const nested={...source,failureDiagnostic:source};const projected=projectBrowserFailureDiagnostic({code:'CREDENTIAL_USE_FAILED',failureDiagnostic:nested});
 assert.equal(projected.failureDiagnostic.failureDiagnostic,undefined);
 const cycle={code:'CREDENTIAL_USE_FAILED'};cycle.failureDiagnostic=cycle;
 assert.equal(projectBrowserFailureDiagnostic(cycle).failureDiagnostic,undefined);
 const changed=projectBrowserFailureDiagnostic({code:'BROWSER_INPUT_DOCUMENT_CHANGED',credentialStage:'submit-dispatch',credentialCause:'page-identity-changed'});
 assert.equal(changed.credentialStage,'submit-dispatch');assert.equal(changed.actionDispatched,undefined);
});


test('native navigation facts are bounded and operational identities do not enter durable failure evidence', async () => {
  const facts = { code: 'BROWSER_NAVIGATION_FAILED', actionDispatched: true, inputDispatched: false,
    navigationSource: 'fresh-open', navigationStage: 'connect', navigationErrorCode: 'ERR_CONNECTION_REFUSED',
    navigationErrorNumber: -102, navigationSettled: true, navigationRedirected: false, navigationCommitted: false };
  const navigation = { tabId: 'failed-native-tab', documentId: 'failed-native-tab:2',
    requestedUrl: 'https://PRIVATE_REQUEST.test/', currentUrl: 'about:blank', failedUrl: 'https://PRIVATE_FAILED.test/' };
  const raw = { ...facts, navigation, tabId: navigation.tabId, requestedUrl: navigation.requestedUrl,
    message: 'PRIVATE_MESSAGE', stack: 'PRIVATE_STACK' };
  assert.deepEqual(projectBrowserFailureDiagnostic(raw), facts);
  const error = Object.assign(new Error('Navigation failed.'), raw);
  const browser = { status: () => ({ available: true, contained: true, tabs: [] }), perform: async () => { throw error; } };
  const call = { name: 'relay_browser', callId: 'native-navigation-diagnostic', arguments: { action: 'open', url: navigation.requestedUrl } };
  const result = await createBrowserToolHandler({ browser })(call), receipt = JSON.parse(result.contentItems[0].text);
  assert.equal(result.success, false); assert.equal(receipt.tabId, navigation.tabId); assert.deepEqual(receipt.navigation, navigation);
  for (const [key, value] of Object.entries(facts)) { assert.equal(result[key], value); assert.equal(receipt[key], value); }
  const history = saved(toolResultEvent(call, result)), retained = history.receipts[0];
  assert.equal(retained.code, facts.code); assert.equal(retained.actionDispatched, true); assert.equal(retained.inputDispatched, false);
  for (const [key, value] of Object.entries(facts).filter(([key]) => key.startsWith('navigation'))) assert.equal(retained.evidence[key], value);
  assert.doesNotMatch(JSON.stringify(retained.evidence), /PRIVATE_|failed-native-tab|about:blank/);
});

test('navigation projection rejects malformed metadata and does not infer any native stage', () => {
  assert.deepEqual(projectBrowserFailureDiagnostic({ code: 'BROWSER_NAVIGATION_FAILED',
    message: 'ERR_NAME_NOT_RESOLVED (-105)', navigationStage: 'PRIVATE_STAGE', navigationSource: 'PRIVATE_SOURCE',
    navigationErrorCode: 'ERR_NAME_NOT_RESOLVED: PRIVATE_TEXT', navigationErrorNumber: '-105',
    navigationSettled: 1, navigationRedirected: 'false', navigationCommitted: null }), { code: 'BROWSER_NAVIGATION_FAILED' });
  const absent = projectBrowserFailureDiagnostic({ code: 'BROWSER_NAVIGATION_FAILED', navigationErrorCode: 'ERR_NAME_NOT_RESOLVED' });
  assert.equal(absent.navigationStage, undefined); assert.equal(absent.navigationSettled, undefined);
  assert.equal(projectBrowserFailureDiagnostic({ code: 'BROWSER_ACTION_FAILED', navigationSource: 'fresh-open',
    navigationStage: 'resolve', navigationErrorCode: 'ERR_NAME_NOT_RESOLVED', navigationSettled: true }).navigationSource, undefined);
  for (const number of [0, 1, -100001, -1.5, Infinity, NaN]) assert.equal(projectBrowserFailureDiagnostic({
    code: 'BROWSER_NAVIGATION_FAILED', navigationErrorNumber: number }).navigationErrorNumber, undefined);
});

test('failed navigation operational identity is validated separately from native evidence', async () => {
  const { result } = await runFailure(Object.assign(new Error('Native navigation failed.'), {
    code: 'BROWSER_NAVIGATION_FAILED', navigationSource: 'observation', navigationStage: 'other',
    navigation: { tabId: 'native-tab', documentId: 'bad document id', requestedUrl: 'https://valid.example.test/',
      currentUrl: 'unsafe\nurl', failedUrl: 'x'.repeat(20001), private: 'PRIVATE_DATA' } }), 'snapshot');
  const receipt = JSON.parse(result.contentItems[0].text);
  assert.deepEqual(receipt.navigation, { tabId: 'native-tab', requestedUrl: 'https://valid.example.test/' });
  assert.equal(receipt.tabId, 'native-tab');
});
