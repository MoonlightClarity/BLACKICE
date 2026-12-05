import test from 'node:test';
import assert from 'node:assert/strict';
import { validateBrowserActionArguments, validateBrowserObservationLifecycle } from '../lib/browser-action-contract.mjs';
import { browserValidationDiagnostic, projectBrowserValidationDiagnostic, projectBrowserFailureDiagnostic } from '../lib/browser-reference-diagnostic.mjs';
import { createBrowserToolHandler } from '../lib/browser.mjs';
import { toolResultEvent } from '../lib/tool-outcomes.mjs';
import { retainToolFailureHistory, projectToolFailureHistory, failureFingerprint } from '../public/next/chat/tool-failure.mjs';

function rejection(args, lifecycle) {
  try {
    if(lifecycle)validateBrowserObservationLifecycle(args,lifecycle);
    else validateBrowserActionArguments(args);
    assert.fail('Expected the existing input contract to reject this request');
  } catch(error) {
    assert.equal(error.code,'BROWSER_VALIDATION');
    assert.equal(error.actionDispatched,false);
    assert.equal(error.inputDispatched,false);
    return error;
  }
}
const saved=(call,result)=>projectToolFailureHistory(JSON.parse(JSON.stringify(retainToolFailureHistory(undefined,{
  nodeId:'agent',at:'2026-12-02T01:00:00.000Z',data:toolResultEvent(call,result),
}))));
async function throughHandler(input) {
  let dispatched=0;
  const browser={
    status:()=>({available:true,contained:true,activeTab:'one',tabs:[{tabId:'one',url:'https://example.test/'}]}),
    perform:async args=>{validateBrowserActionArguments(args);dispatched++;return {};},
  };
  const call={name:'relay_browser',callId:'validation-fixture',arguments:{browser:'relay',tabId:'one',...input}};
  const result=await createBrowserToolHandler({browser})(call);
  assert.equal(result.success,false);
  assert.equal(result.actionDispatched,false);
  assert.equal(result.inputDispatched,false);
  assert.equal(dispatched,0);
  return {result,history:saved(call,result)};
}

test('invalid view retains the supplied control word through handler, event, persistence and reload',async()=>{
  const {result,history}=await throughHandler({action:'snapshot',view:'html',text:'PRIVATE_TYPED_TEXT'});
  const detail=JSON.parse(result.contentItems[0].text);
  assert.equal(detail.validationDiagnostic.field,'view');
  assert.equal(detail.validationDiagnostic.providedValue,'html');
  assert.equal(detail.validationDiagnostic.acceptedForm,'omit-text-or-structure');
  assert.equal(detail.recovery.nextCall.action,'snapshot');
  const evidence=history.receipts[0].evidence;
  assert.deepEqual(evidence.validationDiagnostic,detail.validationDiagnostic);
  assert.equal(evidence.argumentTypes.view,'string');
  assert.doesNotMatch(JSON.stringify(history),/PRIVATE_TYPED_TEXT/);
});

test('unsupported named key and modifier syntax survive the same real failure path',async()=>{
  for(const [input,field,value] of [
    [{action:'press',key:'Control+V'},'key','Control+V'],
    [{action:'press',key:'F2'},'key','F2'],
    [{action:'press',key:'Enter',modifiers:['Super']},'modifiers',undefined],
    [{action:'press',key:'Ctrl+A',modifiers:['Control']},'key','Ctrl+A'],
  ]){
    const {result,history}=await throughHandler(input);
    assert.equal(result.stage,'validation');
    const diagnostic=history.receipts[0].evidence.validationDiagnostic;
    assert.equal(diagnostic.field,field);
    assert.equal(diagnostic.providedValue,value);
    if(input.modifiers)assert.deepEqual(diagnostic.modifiers.values,input.modifiers);
  }
});

test('recording operation and observation lifecycle rejection retain the actual bounded cause',()=>{
  const operation=projectBrowserFailureDiagnostic(rejection({action:'recording',operation:'read'})).validationDiagnostic;
  assert.equal(operation.field,'operation');
  assert.equal(operation.providedValue,'read');
  assert.equal(operation.acceptedForm,'recording-operation');
  const input={action:'fill',observationMode:'initial',text:'PRIVATE_VALUE'};
  const lifecycle=projectBrowserFailureDiagnostic(rejection(input,{tracked:true,current:{receipt:'PRIVATE_RECEIPT'}})).validationDiagnostic;
  assert.deepEqual({...lifecycle},{field:'observationMode',action:'fill',reason:'lifecycle-mismatch',
    providedType:'string',acceptedForm:'observation-lifecycle',valueKind:'named-control',providedValue:'initial',valueLength:7,
    taskTracked:true,precedingMutation:true,receiptProvided:false,failedNavigation:false});
  assert.doesNotMatch(JSON.stringify(lifecycle),/PRIVATE_/);
  const view=projectBrowserFailureDiagnostic(rejection({action:'read',view:'structure'})).validationDiagnostic;
  assert.equal(view.reason,'unsupported-for-action');
  assert.equal(view.acceptedForm,'omit');
});

test('the diagnostic change preserves accepted field forms and the existing rejection decisions',()=>{
  for(const args of [
    {action:'snapshot'},{action:'snapshot',view:'text'},{action:'snapshot',view:'structure'},
    {action:'press',key:'Enter'},{action:'press',key:'enter'},{action:'press',key:'a'},
    {action:'press',key:'Ctrl+A'},{action:'press',key:'Shift+Tab'},
    {action:'press',key:'Enter',modifiers:['Alt','Control','Meta','Shift']},
    {action:'recording',operation:'status'},
  ])assert.doesNotThrow(()=>validateBrowserActionArguments(args));
  for(const args of [
    {action:'snapshot',view:'html'},{action:'read',view:'structure'},
    {action:'press',key:'Control+V'},{action:'press',key:'c',modifiers:['Control']},
    {action:'press',key:'Enter',modifiers:['Shift','Shift']},
    {action:'press',key:1},{action:'press'},{action:'recording',operation:'read'},
  ])rejection(args);
  assert.doesNotThrow(()=>validateBrowserObservationLifecycle({action:'fill',observationMode:'initial'},{tracked:true}));
});

test('free-form text, credentials and single typed characters never enter validation evidence',()=>{
  const privateValue='PRIVATE_PASSWORD_secret_123';
  for(const field of ['view','key','operation','observationMode']){
    const evidence=browserValidationDiagnostic({action:'press',[field]:privateValue,text:privateValue,value:privateValue,password:privateValue},field);
    assert.equal(evidence.providedValue,undefined);
    assert.equal(evidence.valueKind,'unrecognized-string');
    assert.equal(evidence.valueLength,privateValue.length);
    assert.doesNotMatch(JSON.stringify(evidence),/PRIVATE_|secret_123/);
  }
  const printable=projectBrowserFailureDiagnostic(rejection({action:'press',key:'q',modifiers:['Control']})).validationDiagnostic;
  assert.equal(printable.providedValue,undefined);
  assert.equal(printable.valueKind,'single-printable-character');
  assert.deepEqual(printable.modifiers.values,['Control']);
  const source={field:'key',action:privateValue,reason:privateValue,providedType:'string',providedValue:privateValue,
    valueLength:Infinity,text:privateValue,password:privateValue,
    modifiers:{providedType:'array',itemCount:999999,values:['Control',privateValue,{password:privateValue}],privateValue}};
  const safe=projectBrowserValidationDiagnostic(source);
  assert.equal(safe.action,undefined);
  assert.equal(safe.valueLength,undefined);
  assert.equal(safe.modifiers.itemCount,undefined);
  assert.deepEqual(safe.modifiers.values,['Control']);
  assert.doesNotMatch(JSON.stringify(safe),/PRIVATE_|secret_123/);
});

test('bounded metadata tolerates throwing getters and overlong control-like payloads',()=>{
  const unsafe={action:'snapshot',get view(){throw Error('PRIVATE_GETTER')}};
  assert.doesNotThrow(()=>browserValidationDiagnostic(unsafe,'view'));
  assert.equal(browserValidationDiagnostic(unsafe,'view').providedType,'undefined');
  assert.equal(projectBrowserFailureDiagnostic({code:'BROWSER_VALIDATION',get validationDiagnostic(){throw Error('PRIVATE_GETTER')}}).validationDiagnostic,undefined);
  assert.equal(projectBrowserValidationDiagnostic({get field(){throw Error('PRIVATE_GETTER')}}),undefined);
  const long=browserValidationDiagnostic({action:'press',key:'Control+'.repeat(1000)+'Enter'},'key');
  assert.equal(long.providedValue,undefined);
  assert.equal(long.valueLength,8005);
  const modifiers=browserValidationDiagnostic({action:'press',modifiers:Array.from({length:100},()=> 'Control')},'modifiers');
  assert.equal(modifiers.modifiers.itemCount,100);
  assert.equal(modifiers.modifiers.values.length,16);
  assert.equal(modifiers.modifiers.unrecognizedItems,true);
});

test('new validation causes remain distinct without changing older receipt fingerprints',async()=>{
  const a=(await throughHandler({action:'snapshot',view:'html'})).history.receipts[0];
  const b=(await throughHandler({action:'snapshot',view:'full'})).history.receipts[0];
  assert.notEqual(failureFingerprint(a),failureFingerprint(b));
  const legacy={nodeId:'agent',tool:'relay_browser',action:'snapshot',code:'BROWSER_VALIDATION'};
  assert.equal(failureFingerprint({...legacy,evidence:{validationDiagnostic:{field:'PRIVATE_INVALID'}}}),failureFingerprint(legacy));
  assert.equal(projectBrowserFailureDiagnostic({code:'BROWSER_ACTION_FAILED',validationDiagnostic:{field:'view',providedValue:'text'}}).validationDiagnostic,undefined);
});
