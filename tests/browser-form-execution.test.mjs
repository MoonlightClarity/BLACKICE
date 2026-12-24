import test from 'node:test';
import assert from 'node:assert/strict';
import { executeBrowserForm, formFieldsSchema, browserFormFieldAnswerKinds } from '../lib/browser-form-execution.mjs';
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


test('field answer modes prefer native file and checkable controls over generic accessibility roles',()=>{
  assert.deepEqual(browserFormFieldAnswerKinds(unit('f','Document','input','file','textbox')),['paths']);
  assert.deepEqual(browserFormFieldAnswerKinds(unit('r','Choice','input','radio','textbox')),['checked']);
  assert.deepEqual(browserFormFieldAnswerKinds(unit('b','Answer','button','submit','button')),[]);
  assert.deepEqual(browserFormFieldAnswerKinds(unit('c','Location','input','text','combobox')),['option','text']);
  assert.deepEqual(browserFormFieldAnswerKinds(unit('s','Location','select','select-one','combobox')),['option']);
  assert.deepEqual(browserFormFieldAnswerKinds(unit('b','Location','button','submit','combobox')),['option']);
  assert.deepEqual(browserFormFieldAnswerKinds(unit('d','Location','div',undefined,'combobox')),['option']);
  assert.deepEqual(browserFormFieldAnswerKinds(unit('c','Location','input','text','combobox',{readOnly:true})),['option']);
});

// Some renderers identify an unowned HTML button by its default type=submit,
// even though the page uses it as one of several answers to a visible question.
async function choiceButtonCase(answer, {owned=false,duplicate=false,missingCaption=false,truncated=false} = {}) {
  const calls=[];
  let text='';
  const controls = [
    unit('name','Name','input','text','textbox',{formId:undefined}),
    unit('yes','Yes','button','submit','button',{formId:owned?'native-form':undefined}),
    unit('no',duplicate?'Yes':'No','button','submit','button',{formId:undefined}),
    unit('send','Send application','button','submit','button',{formId:undefined}),
  ];
  if (owned) for (const element of controls) element.formId='native-form';
  const structure = {truncated,reasons:truncated?['nodes']:[],nodes:[
    {kind:'element',id:'q',tag:'div',parentId:null},
    {kind:'element',id:'caption',parentId:'q',tag:missingCaption?'p':'label',text:'Available to attend?'},
    {kind:'element',id:'choices',parentId:'q',tag:'div'},
    {kind:'element',id:'a',parentId:'choices',tag:'button',ref:'yes'},
    {kind:'element',id:'b',parentId:'choices',tag:'button',ref:'no'},
  ]};
  const browserCall=async request=>{
    calls.push(request);
    assert.ok(['snapshot','fill'].includes(request.action),'A field mismatch must never dispatch a button click');
    if (request.action==='fill') text=request.text;
    const page={tabId:args.tabId,url:args.expectedUrl,documentId:args.expectedDocumentId,observationReceipt:'obs-current',
      frames:[{frame:'main',url:args.expectedUrl,elements:controls.map(el=>el.ref==='name'?{...el,value:text}:el),
        ...(request.view==='structure'?{structure}:{})}],
      ...(request.action==='fill'?{actionDispatched:true,receipt:{filled:true}}:{})};
    return {success:true,contentItems:[{type:'inputText',text:JSON.stringify(page)}]};
  };
  const result=await executeBrowserForm({...args,fields:[{ref:'name',text:'Example'},{ref:'yes',...answer}],submitRef:'send'},
    {browserCall});
  return {result,body:unpack(result),calls};
}
test('a non-field button gets a document-bound recovery click for an explicitly intended answer',async()=>{
  for (const answer of [{checked:true},{option:'Yes'}]) {
    const {result,body,calls}=await choiceButtonCase(answer);
    assert.equal(result.code,'FORM_CONTROL_TYPE');
    assert.deepEqual(calls.map(x=>[x.action,x.view]),[['snapshot',undefined],['fill',undefined],['snapshot','structure']]);
    assert.equal(body.status,'partial');
    assert.equal(body.fields.length,1);
    assert.equal(body.fields[0].status,'verified');
    assert.equal(body.submission,undefined);
    assert.deepEqual(body.stopped.answerKinds,[]);
    const next=body.stopped.recovery;
    assert.equal(next.frame,'main');
    assert.equal(next.question,'Available to attend?');
    assert.equal(next.label,'Yes');
    assert.equal(next.tool,'relay_browser');
    assert.deepEqual(next.nextCall,{action:'click',browser:'relay',tabId:args.tabId,ref:'yes',expectedUrl:args.expectedUrl,
      expectedDocumentId:args.expectedDocumentId,observationReceipt:'obs-current'});
  }
});
test('wrong answer, unclear question, native form ownership and incomplete groups cannot suggest a click',async()=>{
  for (const [answer,settings] of [[{checked:false},{}],[{option:'No'},{}],[{checked:true},{owned:true}],
    [{checked:true},{duplicate:true}],[{checked:true},{missingCaption:true}],[{checked:true},{truncated:true}]]) {
    const {result,body,calls}=await choiceButtonCase(answer,settings);
    assert.equal(result.code,'FORM_CONTROL_TYPE');
    assert.equal(body.stopped?.recovery,undefined);
    assert.ok(calls.every(call=>call.action!=='click'));
    assert.equal(body.submission,undefined);
  }
});


test('a native button with role combobox still selects and verifies a linked option without submitting',async t=>{
  const f=fixture(t,{custom:true});
  Object.assign(f.elements.find(el=>el.ref==='combo'),{tag:'button',type:'submit'});
  const result=await f.run([{ref:'combo',option:'Remote'}]);
  assert.equal(result.success,true,JSON.stringify(unpack(result)));
  assert.equal(unpack(result).fields[0].status,'verified');
  assert.deepEqual(f.calls.map(c=>c[1]),[null,'combo','choice','combo','combo']);
  assert.equal(unpack(result).submission,undefined);
});

test('an already prepared form accepts a submit-only plan and never fabricates field verification',async t=>{
  const f=fixture(t);
  const completed=await f.run([],{submitRef:'submit'});
  assert.equal(completed.success,true);
  assert.equal(unpack(completed).status,'submit-click-returned');
  assert.deepEqual(unpack(completed).fields,[]);
  assert.deepEqual(f.calls.map(([action,key])=>[action,key]),[['snapshot',null],['click','submit']]);
  const invalid=fixture(t);
  assert.equal((await invalid.run([])).success,false);
  assert.deepEqual(invalid.calls,[]);
  assert.equal((await invalid.run([],{submitRef:'name'})).success,false);
  const choice=fixture(t,{initial:[unit('yes','Yes','button','submit','button',{formId:undefined,hasFormOwner:false})]});
  assert.equal((await choice.run([],{submitRef:'yes'})).success,false);
  assert.equal(choice.calls.some(([action])=>action==='click'),false);
  assert.equal(invalid.calls.some(([action])=>action==='click'),false);
});

test('editable combobox reports typed text independently of selected suggestions',async t=>{
  const f=fixture(t,{custom:true});
  const result=await f.run([{ref:'combo',text:'Remote'}]);
  const field=unpack(result).fields[0];
  assert.equal(result.success,true);
  assert.equal(field.verification,'text-entry-only');
  assert.equal(field.optionSelection,'unverified');
  assert.equal(f.calls.some(([action])=>action==='click'),false);
});

test('a native no-input focus refusal reobserves and fills the same requested field once, without another model call',async t=>{
 const calls=[],page={tabId:args.tabId,url:args.expectedUrl,documentId:args.expectedDocumentId};
 let value='',ref='name',attempts=0;
 const browserCall=async a=>{
  calls.push(a.action);
  if(a.action==='fill'&&++attempts===1){
   ref='name-fresh';
   const code='BROWSER_INPUT_FOCUS_CHANGED';
   return {success:false,code,inputDispatched:false,contentItems:[{type:'inputText',text:JSON.stringify({code,inputDispatched:false,keyboardStage:'pre-key-input',error:'Focus lost'})}]};
  }
  if(a.action==='fill'){assert.equal(a.ref,ref);value=a.text;}
  return {success:true,contentItems:[{type:'inputText',text:JSON.stringify({...page,
   frames:[{frame:'main',url:page.url,elements:[unit(ref,'Name','input','text','textbox',{value})]}],
   ...(a.action==='fill'?{actionDispatched:true,inputDispatched:true,receipt:{filled:true}}:{})})}]};
 };
 const result=await executeBrowserForm({...args,fields:[{ref:'name',text:'Requested'}]},{browserCall});
 assert.equal(result.success,true,JSON.stringify(result));
 assert.deepEqual(calls,['snapshot','fill','snapshot','fill']);
 assert.equal(value,'Requested');assert.equal(unpack(result).fields[0].status,'verified');
 assert.deepEqual(unpack(result).recoveries,[{ref:'name',code:'BROWSER_INPUT_FOCUS_CHANGED',state:'retry-returned'}]);
});
test('automatic form retry never replays uncertain input, changed documents, or an ambiguous replacement',async()=>{
 for(const variant of ['unknown','changed','ambiguous','second-refusal']){
  const calls=[];let reads=0;
  const browserCall=async a=>{
   calls.push(a.action);
   if(a.action==='fill'){
    const code='BROWSER_INPUT_FOCUS_CHANGED',inputDispatched=variant==='unknown'?undefined:false;
    return {success:false,code,inputDispatched,contentItems:[{type:'inputText',text:JSON.stringify({code,inputDispatched,keyboardStage:'pre-key-input',error:'Focus lost'})}]};
   }
   reads++;
   const fields=reads===1?[unit('name','Name','input','text','textbox',{value:''})]:
    [unit('fresh','Name','input','text','textbox',{value:''}),...(variant==='ambiguous'?[unit('duplicate','Name','input','text','textbox',{value:''})]:[])];
   return {success:true,contentItems:[{type:'inputText',text:JSON.stringify({tabId:args.tabId,url:args.expectedUrl,
    documentId:reads>1&&variant==='changed'?'another-document':args.expectedDocumentId,frames:[{frame:'main',url:args.expectedUrl,elements:fields}]})}]};
  };
  const result=await executeBrowserForm({...args,fields:[{ref:'name',text:'Requested'}]},{browserCall});
  assert.equal(result.success,false,variant);
  assert.equal(calls.filter(a=>a==='fill').length,variant==='second-refusal'?2:1,variant);
  if(variant==='unknown')assert.equal(unpack(result).status,'unknown-effect');
 }
});

test('same-ref checkable controls survive dynamic label/context changes without domId/domName',async t=>{
 const f=fixture(t,{
  initial:[
   unit('consent','Agree','input','checkbox','checkbox',{checked:false,fieldContext:{precedingText:'Original question'}}),
  ],
  after:({action,key,elements})=>{
   if(action==='click'&&key==='consent'){elements[0].name='Agree (Selected)';elements[0].fieldContext={precedingText:'Expanded question'};}
  },
 });
 const r1=await f.run([{ref:'consent',checked:true}]);
 assert.equal(r1.success,true,JSON.stringify(unpack(r1)));
 assert.deepEqual(unpack(r1).fields.map(x=>x.status),['verified']);
});

test('domName radio groups rebind cleanly across ref rotations while rejecting ambiguous duplicates',async()=>{
 let tick=0;
 const radios=[
  {ref:'r-yes',name:'Yes',tag:'input',type:'radio',role:'radio',formId:'f',disabled:false,checked:false,fieldContext:{domName:'auth'}},
  {ref:'r-no',name:'No',tag:'input',type:'radio',role:'radio',formId:'f',disabled:false,checked:false,fieldContext:{domName:'auth'}},
  {ref:'follow',name:'Sponsor',tag:'input',type:'text',role:'textbox',formId:'f',disabled:false,value:'',fieldContext:{domName:'sponsor'}},
 ];
 const browserCall=async req=>{
  if(req.action==='click'){const hit=radios.find(r=>r.ref+':'+tick===req.ref||r.ref===req.ref);hit.checked=true;tick++;}
  if(req.action==='fill'){const hit=radios.find(r=>r.ref+':'+tick===req.ref||r.ref===req.ref);hit.value=req.text;tick++;}
  return {success:true,contentItems:[{type:'inputText',text:JSON.stringify({tabId:args.tabId,url:args.expectedUrl,documentId:args.expectedDocumentId,
   frames:[{frame:'main',url:args.expectedUrl,elements:radios.map(r=>({...r,ref:tick?`${r.ref}:${tick}`:r.ref}))}],
   ...(req.action!=='snapshot'?{actionDispatched:true,inputDispatched:true,receipt:req.action==='click'?{clicked:true}:{filled:true}}:{})})}]};
 };
 const ok=await executeBrowserForm({...args,fields:[{ref:'follow',text:'Yes'},{ref:'r-yes',checked:true}]},{browserCall});
 assert.equal(ok.success,true,JSON.stringify(unpack(ok)));
});

test('verified upload whose dropzone unmounts file input without submit still completes remaining fields',async t=>{
 const f=fixture(t,{after:({key,elements})=>{
  if(key==='upload')elements.splice(elements.findIndex(e=>e.ref==='upload'),1);
 }});
 const result=await f.run([{ref:'upload',paths:['C:\\docs\\resume.pdf']},{ref:'name',text:'Applicant'}]);
 assert.equal(result.success,true,JSON.stringify(unpack(result)));
 assert.deepEqual(unpack(result).fields.map(x=>x.status),['verified','verified']);
});

test('form options match trimmed whitespace uniquely and expose availableOptions on mismatch',async t=>{
 const f=fixture(t,{custom:true,initial:[
  unit('region','Region','select','select-one','combobox',{value:'',options:[{label:'Remote (US)',value:'r'},{label:'Hybrid',value:'h'}]}),
 ]});
 const badSelect=await f.run([{ref:'region',option:'Remote'}]);
 assert.equal(badSelect.code,'FORM_OPTION_UNAVAILABLE');
 assert.deepEqual(unpack(badSelect).stopped.availableOptions,['Remote (US)','Hybrid']);
 const badCombo=await f.run([{ref:'combo',option:'Canada'}]);
 assert.equal(badCombo.code,'FORM_OPTION_UNAVAILABLE');
 assert.deepEqual(unpack(badCombo).stopped.availableOptions,['Remote']);
 const trimmed=await f.run([{ref:'region',option:'  Remote   (US) '},{ref:'combo',option:' Remote '}]);
 assert.equal(trimmed.success,true,JSON.stringify(unpack(trimmed)));
});

const R=n=>'2-0-1-8:docA:'+n;
const live=()=>[unit(R(1),'Full name','input','text','textbox',{value:''}),unit(R(2),'City','input','text','textbox',{value:''})];
test('unrelated frame navigation before the first field does not reject the form',async t=>{
  const f=fixture(t,{initial:live(),before:({action,page})=>{if(action==='snapshot')page.documentId='doc2';}});
  const out=await f.run([{ref:R(1),text:'A'},{ref:R(2),text:'B'}]);
  assert.equal(out.success,true,JSON.stringify(unpack(out)));assert.equal(unpack(out).fields.length,2);
});
test('unrelated frame navigation between fields does not reject the form',async t=>{
  let bumps=0;
  const f=fixture(t,{initial:live(),after:({action,page})=>{if(action==='fill')page.documentId='doc'+(++bumps+1);}});
  const out=await f.run([{ref:R(1),text:'A'},{ref:R(2),text:'B'}]);
  assert.equal(out.success,true,JSON.stringify(unpack(out)));assert.equal(unpack(out).fields.length,2);
});
test('a replaced document is still rejected with no input',async t=>{
  const f=fixture(t,{initial:live(),before:({action,page})=>{if(action==='snapshot')page.documentId='doc2';}});
  const out=await f.run([{ref:'2-0-1-8:oldDoc:1',text:'A'}]);
  assert.equal(out.code,'FORM_DOCUMENT_CHANGED');assert.deepEqual(f.calls.map(c=>c[0]),['snapshot']);
});
test('a changed URL is still rejected',async t=>{
  const f=fixture(t,{initial:live(),before:({action,page})=>{if(action==='snapshot'){page.documentId='doc2';page.url='https://fixture.test/other';}}});
  const out=await f.run([{ref:R(1),text:'A'}]);
  assert.equal(out.success,false);assert.ok(!f.calls.some(c=>c[0]==='fill'));
});

function comboFixture(optionsByTick) {
  let selected = '', expanded = 'false', value = '', snapCount = 0;
  const calls = [];
  const browserCall = async req => {
    calls.push(req);
    if (req.action === 'click' && req.ref === 'combo') expanded = expanded === 'false' ? 'true' : 'false';
    if (req.action === 'fill' && req.ref === 'combo') { value = req.text; snapCount = 0; }
    if (req.action === 'snapshot' && value) snapCount++;
    const currentOptions = req.action === 'click' && req.ref.startsWith('opt-')
      ? optionsByTick.at(-1)
      : (value ? (optionsByTick[Math.min(snapCount, optionsByTick.length - 1)] || []) : (optionsByTick[0] || []));
    if (req.action === 'click' && req.ref.startsWith('opt-')) {
      const hit = currentOptions.find(o => o.ref === req.ref);
      selected = hit?.name || '';
      value = selected;
      expanded = 'false';
    }
    const frame = {
      frame: 'main',
      url: args.expectedUrl,
      elements: [
        unit('combo', 'Country', 'input', 'text', 'combobox', { expanded, value }),
        unit('submit', 'Submit', 'button', 'submit', 'button'),
      ],
    };
    if (expanded === 'true' && currentOptions.length) {
      frame.interactionContext = { regions: [{ id: 'lb', role: 'listbox' }], relationships: [{ region: 'lb', controllerRef: 'combo' }] };
      for (const opt of currentOptions) frame.elements.push(unit(opt.ref, opt.name, 'div', null, 'option', { interactionRegion: 'lb', selected: opt.name === selected }));
    }
    const page = {
      tabId: args.tabId, url: req.action === 'click' && req.ref === 'submit' ? 'https://fixture.test/thanks' : args.expectedUrl,
      documentId: req.action === 'click' && req.ref === 'submit' ? 'done' : args.expectedDocumentId,
      frames: [frame],
      ...(req.action !== 'snapshot' ? { actionDispatched: true, inputDispatched: true, receipt: req.action === 'click' ? { clicked: true } : { filled: true } } : {}),
    };
    return { success: true, contentItems: [{ type: 'inputText', text: JSON.stringify(page) }] };
  };
  return { calls, run: (fields, extra = {}) => executeBrowserForm({ ...args, fields, ...extra }, { browserCall }) };
}

test('combobox waits for delayed options, matches case-insensitively and unique word-boundary prefixes, reports selected label, and verifies before submit', async () => {
  const delayed = comboFixture([
    [],
    [],
    [{ ref: 'opt-1', name: 'United States of America' }, { ref: 'opt-2', name: 'Canada' }],
  ]);
  const res = await delayed.run([{ ref: 'combo', option: 'united states' }], { submitRef: 'submit' });
  const body = unpack(res);
  assert.equal(res.success, true, JSON.stringify(body));
  assert.equal(body.fields[0].requested, 'united states');
  assert.equal(body.fields[0].selected, 'United States of America');
  assert.equal(body.page.url, 'https://fixture.test/thanks');
});

test('combobox rejects ambiguous prefix matches and missing options with availableOptions', async () => {
  const ambig = comboFixture([[
    { ref: 'opt-1', name: 'No, I do not require sponsorship' },
    { ref: 'opt-2', name: 'No, I will need sponsorship later' },
  ]]);
  const r1 = await ambig.run([{ ref: 'combo', option: 'No' }]);
  assert.equal(r1.code, 'FORM_OPTION_UNAVAILABLE');
  assert.deepEqual(unpack(r1).stopped.availableOptions, [
    'No, I do not require sponsorship',
    'No, I will need sponsorship later',
  ]);
  const missing = comboFixture([[{ ref: 'opt-1', name: 'Norway' }]]);
  const r2 = await missing.run([{ ref: 'combo', option: 'No' }]);
  assert.equal(r2.code, 'FORM_OPTION_UNAVAILABLE');
  assert.deepEqual(unpack(r2).stopped.availableOptions, ['Norway']);
});
