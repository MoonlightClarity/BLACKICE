import test from 'node:test';
import assert from 'node:assert/strict';
import { executeBrowserForm, formFieldsSchema } from '../lib/browser-form-execution.mjs';
import { BrowserWorkspace, createBrowserToolHandler } from '../lib/browser.mjs';

const args = {tabId:'tab1',expectedUrl:'https://fixture.test/form',expectedDocumentId:'doc1'};
const unpack = result => JSON.parse(result.contentItems[0].text);
const unit = (ref,name,tag='input',type='text',role='textbox',extra={}) => ({ref,name,tag,type,role,disabled:false,formId:'f',...extra});
function fixture(t, {rotating=false, before, after, initial, custom=false} = {}) {
  let tick=0, selected=''; const calls=[];
  const elements = initial || [
    unit('name','Full name','input','text','textbox',{value:''}),
    unit('region','Region','select','select-one','combobox',{value:'',options:[{label:'Remote',value:'r'},{label:'Onsite',value:'o'}]}),
    unit('consent','Agree','input','checkbox','checkbox',{checked:false}),
    unit('upload','Resume','input','file','button',{value:''}),
    unit('submit','Submit application','button','submit','button'),
  ];
  if (custom) elements.push(unit('combo','Country','input','text','combobox',{expanded:'false',value:''}));
  const keys = new Map(elements.map(el=>[el,el.ref]));
  const owner = {taskId:'form-task',runId:'form-run',nodeId:'agent'};
  const page = {tabId:args.tabId,url:args.expectedUrl,documentId:args.expectedDocumentId};
  const currentRef = (key) => rotating && tick ? key + '-' + tick : key;
  const byKey = key => [...keys].find(([,val])=>val===key)?.[0];
  const status = () => ({available:true,contained:true,activeTab:page.tabId,tabs:[{...page,owner,contained:true}]});
  const driver = {status,perform:async request=>{
    const {action,ref}=request;
    const el = elements.find(el=>currentRef(keys.get(el))===ref);
    const key = keys.get(el) || (ref===currentRef('choice')?'choice':null);
    calls.push([action,key,ref]);
    let receipt;
    if (before) await before({action,key,elements,page,calls,request});
    if (action === 'fill') {assert.ok(el);el.value=request.text;receipt={filled:true,characters:request.text.length,input:'browser'};}
    if (action === 'select') {assert.ok(el);el.value=request.value;receipt={selected:request.value};}
    if (action === 'upload') {assert.ok(el);el.value='C:\\fakepath\\resume.pdf';receipt={deliveryVerified:true,inputSelection:'retained',uploaded:[{name:'resume.pdf'}]};}
    if (action === 'click') {
      receipt={clicked:true};
      if (key==='consent') el.checked=!el.checked;
      if (key==='combo') el.expanded=el.expanded==='false'?'true':'false';
      if (key==='choice') {selected='Remote';byKey('combo').expanded='false';}
      if (key==='submit') {page.documentId='confirmation';page.url='https://fixture.test/thanks';}
    }
    if (action!=='snapshot') tick++;
    if (after) await after({action,key,elements,page,calls,request,receipt});
    for (const el of elements) if (!keys.has(el)) keys.set(el,el.ref);
    const rows=elements.map(el=>({...el,ref:currentRef(keys.get(el))}));
    const frame={frame:'main',url:page.url,text:key==='submit'?'Application received.':('Repeated page text. '.repeat(800)),elements:rows};
    if (custom && byKey('combo').expanded==='true') {
      frame.interactionContext={regions:[{id:'popup',role:'listbox'}],relationships:[{region:'popup',controllerRef:currentRef('combo')}]};
      rows.push(unit(currentRef('other'),'Remote','div',null,'option',{interactionRegion:'unrelated',selected:false}));
      rows.push(unit(currentRef('choice'),'Remote','div',null,'option',{interactionRegion:'popup',selected:selected==='Remote'}));
    }
    return {...page,frames:[frame],...(receipt?{receipt,actionDispatched:true,inputDispatched:true}:{})};
  }};
  const browser=new BrowserWorkspace({driver}); t.after(()=>browser.close());
  const handler=createBrowserToolHandler({browser,owner});
  const browserCall=child=>handler({name:'relay_browser',arguments:child});
  return {calls,elements,run:(fields,extra={},deps={})=>executeBrowserForm({...args,fields,...extra},{browserCall,...deps})};
}
test('one model invocation fills all supplied fields and clicks the explicit submit once, preserving rotating controls',async t=>{
  const f=fixture(t,{rotating:true});
  const out=await f.run([{ref:'name',text:'Applicant'},{ref:'region',option:'Remote'},{ref:'consent',checked:true}],{submitRef:'submit'});
  assert.equal(out.success,true,JSON.stringify(unpack(out)));
  assert.deepEqual(f.calls.map(([a,k])=>[a,k]),[['snapshot',null],['fill','name'],['select','region'],['click','consent'],['click','submit']]);
  assert.deepEqual(f.calls.slice(2).map(c=>c[2]),['region-1','consent-2','submit-3']);
  assert.equal(unpack(out).fields.length,3);assert.equal(unpack(out).submission.visibleText,'Application received.');
  assert.ok(out.contentItems[0].text.length<2500);
});
test('React-like combo activates only an option inside its bound listbox and verifies selected state after it closes',async t=>{
  const f=fixture(t,{rotating:true,custom:true});
  const result=await f.run([{ref:'combo',option:'Remote'}]);
  assert.equal(result.success,true,JSON.stringify(unpack(result)));
  assert.deepEqual(f.calls.map(c=>c[1]),[null,'combo','choice','combo','combo']);
  assert.equal(unpack(result).submission,undefined);
});
test('upload retains native verification and reaches explicit submission',async t=>{
  const f=fixture(t);
  const result=await f.run([{ref:'upload',paths:['C:\\docs\\resume.pdf']}],{submitRef:'submit'});
  assert.equal(result.success,true,JSON.stringify(unpack(result)));
  assert.deepEqual(f.calls.map(c=>c[0]),['snapshot','upload','click']);
});
test('unknown native failure after one edit preserves prefix and never replays or submits',async t=>{
  const f=fixture(t,{before:({key})=>{if(key==='region')throw Object.assign(new Error('Delivery interrupted'),{code:'PAGE_LOST'});}});
  const result=await f.run([{ref:'name',text:'Provided Name'},{ref:'region',option:'Remote'},{ref:'consent',checked:true}],{submitRef:'submit'});
  assert.equal(result.success,false);assert.equal(result.code,'PAGE_LOST');assert.equal(unpack(result).status,'unknown-effect');
  assert.equal(unpack(result).fields.length,1);assert.equal(unpack(result).stopped.index,1);
  assert.deepEqual(f.calls.map(c=>c[0]),['snapshot','fill','select']);
  assert.ok(!JSON.stringify(result).includes('Provided Name'));
});
test('document changes halt all following inputs',async t=>{
  const f=fixture(t,{after:({key,page})=>{if(key==='name')page.documentId='replaced';}});
  const result=await f.run([{ref:'name',text:'A'},{ref:'consent',checked:true}],{submitRef:'submit'});
  assert.equal(result.code,'FORM_DOCUMENT_CHANGED');assert.equal(result.actionDispatched,true);
  assert.deepEqual(f.calls.map(c=>c[0]),['snapshot','fill']);
});
test('cancellation before a subsequent operation preserves completed fields',async t=>{
  const controller=new AbortController();
  const f=fixture(t,{after:({key})=>{if(key==='name')controller.abort();}});
  const result=await f.run([{ref:'name',text:'A'},{ref:'consent',checked:true}],{submitRef:'submit'},{signal:controller.signal});
  assert.equal(result.code,'FORM_CANCELLED');assert.equal(unpack(result).fields.length,1);
  assert.deepEqual(f.calls.map(c=>c[0]),['snapshot','fill']);
});
test('changing an earlier answer prevents the final submit',async t=>{
  const f=fixture(t,{after:({key,elements})=>{if(key==='consent')elements[0].value='reset';}});
  const result=await f.run([{ref:'name',text:'A'},{ref:'consent',checked:true}],{submitRef:'submit'});
  assert.equal(result.code,'FORM_VALUE_CHANGED');assert.equal(unpack(result).stopped.stage,'before-submit');
  assert.deepEqual(f.calls.map(c=>c[1]),[null,'name','consent']);
});
test('ambiguous remount never redirects a subsequent input to another identically named control',async t=>{
  const f=fixture(t,{rotating:true,initial:[unit('first','A','input','text','textbox',{value:''}),
    unit('second','B','input','text','textbox',{value:''}),unit('third','B','input','text','textbox',{value:''})]});
  const result=await f.run([{ref:'first',text:'one'},{ref:'second',text:'two'}]);
  assert.equal(result.code,'FORM_TARGET_CHANGED');assert.deepEqual(f.calls.map(c=>c[1]),[null,'first']);
});
test('invalid field shape or repeated ref causes zero browser calls',async t=>{
  const f=fixture(t);
  for (const fields of [[],[{ref:'name',text:'a',checked:true}],[{ref:'name',text:'a'},{ref:'name',text:'b'}]]) {
    const result=await f.run(fields);assert.equal(result.code,'FORM_ARGUMENTS');assert.equal(result.actionDispatched,false);
  }
  assert.deepEqual(f.calls,[]);assert.equal(formFieldsSchema.items.additionalProperties,false);
});

test('a newly enabled optional question on the target form returns the question and stops before submit',async t=>{
  const f=fixture(t,{after:({key,elements})=>{if(key==='consent')elements.push(unit('details','Prior occupation examples','textarea','textarea','textbox',{required:false}));}});
  const result=await f.run([{ref:'consent',checked:true}],{submitRef:'submit'});
  assert.equal(result.code,'FORM_NEW_FIELDS');assert.equal(unpack(result).stopped.newQuestions[0].name,'Prior occupation examples');
  assert.deepEqual(f.calls.map(c=>c[1]),[null,'consent']);
});
test('questions in a separate unnamed native form do not block its neighbor',async t=>{
  const native=(key,name,type,role,extra)=>unit(key,name,'input',type,role,{formId:undefined,formOwnerRef:'owner-A',...extra});
  const f=fixture(t,{initial:[native('consent','Agree','checkbox','checkbox',{checked:false}),native('submit','Submit','submit','button')],
    after:({key,elements})=>{if(key==='consent')elements.push(native('foreign','Unrelated','text','textbox',{formOwnerRef:'owner-B'}));}});
  const result=await f.run([{ref:'consent',checked:true}],{submitRef:'submit'});
  assert.equal(result.success,true,JSON.stringify(unpack(result)));assert.deepEqual(f.calls.map(c=>c[1]),[null,'consent','submit']);
});
test('a success-shaped missing receipt cannot complete a submit',async t=>{
  const f=fixture(t);
  const real=f.run;
  const starting={tabId:args.tabId,url:args.expectedUrl,documentId:args.expectedDocumentId,
    frames:[{frame:'main',elements:[unit('field','Name','input','text','textbox',{value:'A'}),unit('submit','Submit','button','submit','button')]}]};
  const result=await real([{ref:'field',text:'A'}],{submitRef:'submit'},{browserCall:async action=>({
    success:true,contentItems:[{type:'inputText',text:JSON.stringify(action.action==='click'?{}:starting)}]})});
  assert.equal(result.success,false);assert.equal(result.code,'FORM_CHILD_UNVERIFIED');assert.equal(unpack(result).status,'unknown-effect');
});
test('a long field requires positive full native readback even when the first 300 characters match',async t=>{
  const f=fixture(t,{after:({action,elements})=>{if(action==='fill'){elements[0].value='x'.repeat(300);elements[0].valueRevision=1;}}});
  const result=await f.run([{ref:'name',text:'x'.repeat(350)}],{submitRef:'submit'});
  assert.equal(result.code,'FORM_VALUE_UNVERIFIED');assert.deepEqual(f.calls.map(c=>c[1]),[null,'name']);
});
