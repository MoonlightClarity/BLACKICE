import test from 'node:test';
import assert from 'node:assert/strict';
import { executeBrowserForm } from '../lib/browser-form-execution.mjs';
import { browserFieldContext } from '../desktop/browser-field-context.mjs';

const args = {tabId:'tab1', expectedUrl:'https://forms.test/apply', expectedDocumentId:'doc1'};
const unpack = result => JSON.parse(result.contentItems[0].text);

function dynamicForm({duplicateName=false, staleOnce=false, uncertainStale=false, nativeInvalid=false} = {}) {
  const fields = [
    {id:'personal', domName:'candidate.address.country', value:'', label:'Country'},
    {id:'history0', domName:'candidate.history.0.country', value:'', label:'Country'},
    {id:'history1', domName:duplicateName?'candidate.history.0.country':'candidate.history.1.country', value:'', label:'Country'},
  ];
  let revision=0, staleIssued=false;
  const actions=[];
  const elements=()=>fields.map(field=>({
    ref:field.id+'-r'+revision, fieldContext:{domName:field.domName},
    name:field.label, tag:'input', type:'text', role:'textbox',
    formId:'application', disabled:false, value:field.value,
  }));
  const page=(extra={})=>({...args,url:args.expectedUrl,documentId:args.expectedDocumentId,
    frames:[{frame:'main',url:args.expectedUrl,elements:elements(),
      ...(nativeInvalid?{validation:[{name:'candidate.history.0.country',message:'The selection is not accepted.'}]}:{})}],...extra});
  const browserCall=async request=>{
    actions.push({action:request.action,ref:request.ref});
    if(request.action==='fill') {
      if(staleOnce && !staleIssued) {
        staleIssued=true;
        revision++; // The old DOM node was replaced before any input.
        const rejection={code:'BROWSER_REF_STALE',actionDispatched:false,inputDispatched:false,
          error:'Old node disconnected; no input dispatched'};
        return {success:false,code:rejection.code,
          ...(!uncertainStale?{actionDispatched:false,inputDispatched:false}:{}),
          contentItems:[{type:'inputText',text:JSON.stringify(rejection)}]};
      }
      const target=fields.find(field=>field.id+'-r'+revision===request.ref);
      assert.ok(target,'Never fill an unobserved or wrong field');
      target.value=request.text;
      target.label='Country '+request.text; // Accessible name changes with the value.
      revision++; // All prior opaque node refs rotate after an edit.
      return {success:true,actionDispatched:true,inputDispatched:true,
        contentItems:[{type:'inputText',text:JSON.stringify(page({
          receipt:{filled:true},actionDispatched:true,inputDispatched:true,
        }))}]};
    }
    assert.equal(request.action,'snapshot');
    return {success:true,contentItems:[{type:'inputText',text:JSON.stringify(page())}]};
  };
  return {fields,actions,browserCall};
}

test('named repeated form controls retain distinct identity through accessible-label changes and React remounts',async()=>{
  const form=dynamicForm();
  const result=await executeBrowserForm({...args,fields:[
    {ref:'history0-r0',text:'United States'},
    {ref:'personal-r0',text:'Canada'},
    {ref:'history1-r0',text:'Mexico'},
  ]},{browserCall:form.browserCall});
  assert.equal(result.success,true,JSON.stringify(unpack(result)));
  assert.equal(unpack(result).fields.length,3);
  assert.deepEqual(form.fields.map(field=>field.value),['Canada','United States','Mexico']);
  assert.deepEqual(form.actions.map(action=>action.action),['snapshot','fill','fill','fill']);
});

test('duplicate HTML names are rejected rather than silently cross-wiring identical labels',async()=>{
  const form=dynamicForm({duplicateName:true});
  const result=await executeBrowserForm({...args,fields:[
    {ref:'history0-r0',text:'United States'},
    {ref:'history1-r0',text:'Mexico'},
  ]},{browserCall:form.browserCall});
  assert.equal(result.success,false);
  assert.equal(result.code,'FORM_TARGET_CHANGED');
  assert.equal(form.actions.filter(action=>action.action==='fill').length,1);
  assert.equal(form.fields[2].value,'');
});

test('explicitly un-dispatched stale input reobserves the same unique field and retries only once',async()=>{
  const form=dynamicForm({staleOnce:true});
  const result=await executeBrowserForm({...args,fields:[
    {ref:'history0-r0',text:'United States'},
  ]},{browserCall:form.browserCall});
  assert.equal(result.success,true,JSON.stringify(unpack(result)));
  assert.deepEqual(form.actions.map(action=>action.action),['snapshot','fill','snapshot','fill']);
  assert.equal(form.fields[1].value,'United States');
  assert.equal(unpack(result).recoveries[0].code,'BROWSER_REF_STALE');
});

test('without explicit native no-dispatch evidence, a stale input is never replayed',async()=>{
  const form=dynamicForm({staleOnce:true,uncertainStale:true});
  const result=await executeBrowserForm({...args,fields:[
    {ref:'history0-r0',text:'United States'},
  ]},{browserCall:form.browserCall});
  assert.equal(result.success,false);
  assert.deepEqual(form.actions.map(action=>action.action),['snapshot','fill']);
  assert.equal(form.fields[1].value,'');
});

test('a visible typed value with failed native validation is not silently presented as accepted',async()=>{
  const form=dynamicForm({nativeInvalid:true});
  const result=await executeBrowserForm({...args,fields:[
    {ref:'history0-r0',text:'United States'},
  ]},{browserCall:form.browserCall});
  assert.equal(result.success,true);
  assert.deepEqual(unpack(result).fields[0].nativeValidation,
    {state:'invalid',message:'The selection is not accepted.'});
});

test('a same-form ordinary button cannot be mistaken for an application submission',async()=>{
  const calls=[];
  const browserCall=async request=>{
    calls.push(request.action);
    const page={...args,url:args.expectedUrl,documentId:args.expectedDocumentId,
      frames:[{frame:'main',url:args.expectedUrl,elements:[
        {ref:'name',tag:'input',type:'text',role:'textbox',formId:'application',name:'Name',value:''},
        {ref:'share',tag:'button',type:'button',role:'button',formId:'application',name:'Share this page'},
      ]}]};
    return {success:true,contentItems:[{type:'inputText',text:JSON.stringify({
      ...page,
      ...(request.action==='click'?{actionDispatched:true,inputDispatched:true,receipt:{clicked:'submit'}}:{}),
    })}]};
  };
  const result=await executeBrowserForm({...args,fields:[{ref:'name',text:'Applicant'}],submitRef:'share'},
    {browserCall});
  assert.equal(result.success,false);
  assert.equal(result.code,'FORM_SUBMIT_TARGET');
  assert.deepEqual(calls,['snapshot']);
});

test('labeled input snapshots expose stable native id/name without reading unrelated DOM',()=>{
  const field={tagName:'INPUT',type:'text',
    getAttribute(name){return name==='name'?'candidate.history.0.country':null;}};
  assert.deepEqual(browserFieldContext(field,'Country'),{domName:'candidate.history.0.country'});
});

test('fields-empty submission accepts an unowned native submit button in an interactive form frame',async()=>{
  const calls=[];
  const browserCall=async request=>{
    calls.push(request.action);
    const page={...args,url:args.expectedUrl,documentId:args.expectedDocumentId,
      frames:[{frame:'main',url:args.expectedUrl,elements:[
        {ref:'name',tag:'input',type:'text',role:'textbox',name:'Full Name',value:'Applicant'},
        {ref:'submit',tag:'button',type:'submit',role:'button',name:'Submit Application'},
      ]}]};
    return {success:true,contentItems:[{type:'inputText',text:JSON.stringify({
      ...page,
      ...(request.action==='click'?{actionDispatched:true,inputDispatched:true,receipt:{clicked:'submit'}}:{}),
    })}]};
  };
  const result=await executeBrowserForm({...args,fields:[],submitRef:'submit'},{browserCall});
  assert.equal(result.success,true,JSON.stringify(result));
  assert.deepEqual(calls,['snapshot','click']);
});
