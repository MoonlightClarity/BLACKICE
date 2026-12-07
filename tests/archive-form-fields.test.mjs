import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {TaskExternalContextStore,browserFormFields,compactBrowserFieldReceipt,EXTERNAL_CONTEXT_TOOL} from '../lib/task-external-context.mjs';
import {ConversationGoals} from '../lib/conversation-goals.mjs';

const tabId='a9bf61dd-3e1f-40f8-89eb-f02db129edc1';
const fields=()=>Array.from({length:123},(_,i)=>({ref:'7-0-16-4:r832pmcw5s:'+i,tag:'input',
  type:i===1?'password':'text',name:'Field '+i+' 表😀'.repeat(i%5),required:i%2===0,
  disabled:false,formId:'profile',value:'private answer '+i}));
function observation(extra={}) {
  const elements=fields();
  return {browser:'relay',tabId,documentId:tabId+':24',url:'https://example.test/profile',
    observationReceipt:'obs-4f46673d-7898-4f66-a628-d738a878b4e7',frames:[
      {frame:'16-4',elements:elements.slice(0,28),text:'A'.repeat(16000)},
      {frame:'16-26',elements:elements.slice(28),text:'B'.repeat(16000)}],...extra};
}
async function fixture(t,options={}){
  const dataDir=await mkdtemp(path.join(os.tmpdir(),'form-fields-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));
  return new TaskExternalContextStore({dataDir,taskId:'form-task',...options});
}
const decode=r=>JSON.parse(r.contentItems[0].text);
const request=(s,args)=>s.handle({name:'relay_context_page',arguments:args});
const form=(s,reference,extra={})=>request(s,{action:'form_fields',reference,...extra});
const origin={name:'relay_browser',arguments:{action:'snapshot',tabId}};
const result=(page,success=true)=>({success,contentItems:[{type:'inputText',text:JSON.stringify(page)}]});

test('Goal form review preserves unknown custom choices and identifies unanswered native fields', async () => {
  const base={tag:'input',type:'text',required:true,disabled:false,formId:'application'};
  const custom={...base,role:'combobox'};
  const elements=[
    {...custom,ref:'chosen',name:'Employment restrictions',value:'',expanded:'false'},
    {...custom,ref:'typing',name:'Country',value:'partial query',expanded:'true'},
    {role:'option',tag:'div',name:'An option',ref:'option',selected:true},
    {...base,ref:'name',name:'First name',value:'recorded'},
    {...base,ref:'email',name:'Email',type:'email',value:''},
    {...base,ref:'unanswered',name:'Unanswered native choice',tag:'select',role:'combobox',type:'select-one',value:'',selectedIndex:0},
    {...base,ref:'answered',name:'Answered native choice',tag:'select',role:'combobox',type:'select-one',value:'recorded',selectedIndex:1},
  ];
  const page=observation({frames:[{frame:'f',elements,text:'Employment restrictions\nNo'}]});
  const byRef=new Map(browserFormFields(page).map(({field})=>[field.ref,field]));
  assert.equal(byRef.get('chosen').inputPopulated,false);
  assert.equal(byRef.get('typing').inputPopulated,true);
  for(const ref of ['chosen','typing'])assert.equal(Object.hasOwn(byRef.get(ref),'populated'),false);
  assert.equal(byRef.get('answered').populated,true);
  assert.equal(byRef.get('unanswered').populated,false);

  const goal={id:'goal',generation:1,status:'active',currentRunId:'run',objective:'Complete the application.'};
  const run={id:'run',taskId:'task',status:'running',goal:{...goal},nodes:{agent:{}},goalEvidence:[]};
  const goals=new ConversationGoals({engine:{runs:new Map([[run.id,run]])},conversations:{states:{task:{goal}}},autoStart:false});
  const observe=goals.wrapTools(run,'agent',async()=>result(page));
  await observe({name:'relay_browser',arguments:{action:'snapshot',browser:'relay',tabId}});
  assert.deepEqual(run.goalEvidence.at(-1).pendingForm.refs.map(row=>row.ref),['email','unanswered']);
});

test('native dense form pages preserve ordered field identity, encoded states, complete wire bound and copyable cursor',async t=>{
  const s=await fixture(t),raw=observation(),inline=decode(await s.archiveResult(origin,result(raw)));
  assert.equal(inline.externalContext,true);
  const expected=browserFormFields(raw);
  const restored=new TaskExternalContextStore({dataDir:path.dirname(path.dirname(s.root)),taskId:s.taskId});
  async function collect(args){
    const rows=[];
    for(let i=0;i<124;i++){
      const r=await request(restored,args);assert.equal(r.success,true);
      const p=decode(r);assert(Buffer.byteLength(r.contentItems[0].text)<=8192);
      assert(p.fields.length<=32);assert.equal(p.totalFields,123);
      assert.equal(p.documentId,raw.documentId);assert.equal(p.observationReceipt,raw.observationReceipt);
      assert.doesNotMatch(r.contentItems[0].text,/private answer/);
      rows.push(...p.fields);
      if(p.complete){assert.equal(p.nextFieldsCallTemplate,undefined);return rows;}
      assert(p.fields.length>0);
      assert.deepEqual(p.nextFieldsCallTemplate,{tool:'relay_context_page',arguments:{action:'form_fields',reference:inline.reference,startField:args.startField+p.fields.length}});
      args=p.nextFieldsCallTemplate.arguments;
    }
    assert.fail('paging did not finish');
  }
  assert.deepEqual(await collect({action:'form_fields',reference:inline.reference,startField:0}),expected);
  if(inline.formFieldsCallTemplate)assert.deepEqual(await collect(inline.formFieldsCallTemplate.arguments),expected.slice(inline.formFields.included));
  assert.deepEqual(decode(await form(s,inline.reference,{startField:123})).fields,[]);
  assert.equal((await form(s,inline.reference,{startField:124})).success,false);
  for(const invalid of [{startField:-1},{startField:1.5},{offset:2},{maxBytes:8192}])
    assert.equal((await form(s,inline.reference,invalid)).success,false);
  assert.equal((await request(s,{action:'form_fields'})).success,false);
  assert.equal((await form(new TaskExternalContextStore({dataDir:path.dirname(path.dirname(s.root)),taskId:'foreign'}),inline.reference)).success,false);
  assert.match(EXTERNAL_CONTEXT_TOOL.description,/Apply formFields.defaults, then the matching detailed element, then the inventory row/);
  const branch=EXTERNAL_CONTEXT_TOOL.inputSchema.oneOf.find(v=>v.properties.action.const==='form_fields');
  assert.deepEqual(branch.required,['action','reference']);
});

test('initial native form observations page completely without a mutation receipt',async t=>{
  const s=await fixture(t),raw=observation();
  delete raw.observationReceipt;
  const inline=decode(await s.archiveResult(origin,result(raw)));
  assert.equal(inline.externalContext,true);
  assert.ok(inline.formFieldsCallTemplate,'Initial observations expose the same field continuation.');
  assert.equal(Object.hasOwn(inline,'observationReceipt'),false);
  const restored=new TaskExternalContextStore({dataDir:path.dirname(path.dirname(s.root)),taskId:s.taskId});
  const collected=[];
  let args={action:'form_fields',reference:inline.reference,startField:0};
  while(args){
    const r=await request(restored,args);assert.equal(r.success,true);
    const page=decode(r);
    assert.equal(Object.hasOwn(page,'observationReceipt'),false,'Reading an archive cannot mint mutation capability.');
    assert.equal(page.tabId,raw.tabId);assert.equal(page.documentId,raw.documentId);
    assert.ok(page.fields.length>0);assert.ok(page.fields.length<=32);
    collected.push(...page.fields);
    assert.ok(collected.length<=123,'The continuation must advance.');
    args=page.complete?null:page.nextFieldsCallTemplate.arguments;
  }
  assert.deepEqual(collected,browserFormFields(raw));
  assert.equal((await form(s,(await s.archiveResult(origin,result(raw,false))).failureArchive.reference)).success,false);
});

test('archived native and custom fields retain distinct roles, states and a bounded cursor for observed options',async t=>{
  const s=await fixture(t),raw=observation();
  const widgets=[
    {ref:'combo-a',tag:'a',role:'combobox',name:'Country',required:true,expanded:'true'},
    {ref:'combo-input',tag:'input',type:'text',role:'combobox',name:'State',expanded:'false',value:'private answer',maxLength:255},
    {ref:'native-select',tag:'select',type:'select-one',role:'combobox',name:'Month',selectedIndex:1},
    {ref:'choice',tag:'div',role:'checkbox',name:'Consent',checked:'mixed',readOnly:true},
    {ref:'switch',tag:'div',role:'switch',name:'Verified',checked:false},
    {ref:'list',tag:'ul',role:'listbox',name:'States'},
    {ref:'opt1',tag:'li',role:'option',name:'One',selected:false,pointerObservation:{scope:'frame-local',state:'covered-at-sampled-points',points:[{x:200,y:210}]},value:'private option payload'},
    {ref:'unrelated',tag:'a',role:'link',name:'Navigation'},
  ];
  raw.frames[0].elements.push(...widgets);
  raw.frames[1].elements.push({ref:'opt2',tag:'div',role:'option',name:'Two',disabled:true,pointerObservation:{scope:'other',state:'sampled-hit'}});
  const inline=decode(await s.archiveResult(origin,result(raw))),fields=browserFormFields(raw);
  assert.equal(inline.formFields.total,131);assert.equal(inline.formFields.optionCount,2);
  assert.equal(inline.formFields.optionStartField,129);
  const byRef=new Map(fields.map(row=>[row.field.ref,row.field]));
  assert.equal(byRef.get('combo-a').tag,'a');assert.equal(byRef.get('combo-a').expanded,'true');
  assert.equal(byRef.get('combo-input').role,'combobox');
  assert.equal(byRef.get('combo-input').inputPopulated,true);
  assert.equal(Object.hasOwn(byRef.get('combo-input'),'populated'),false);
  assert.equal(byRef.get('combo-input').maxLength,255);
  assert.equal(byRef.get('native-select').tag,'select');assert.equal(byRef.get('native-select').selectedIndex,1);
  assert.equal(byRef.get('choice').checked,'mixed');assert.equal(byRef.get('choice').readOnly,true);
  assert.equal(byRef.get('switch').checked,false);assert.equal(byRef.has('unrelated'),false);
  const choices=decode(await form(s,inline.reference,{startField:inline.formFields.optionStartField}));
  assert.equal(choices.complete,true);
  assert.deepEqual(choices.fields,[{frame:'16-4',field:{ref:'opt1',name:'One',tag:'li',role:'option',frameLocalPointerState:'covered-at-sampled-points',selected:false}},
    {frame:'16-26',field:{ref:'opt2',name:'Two',tag:'div',role:'option',disabled:true}}]);
  assert.doesNotMatch(JSON.stringify(fields),/private answer|private option payload/);
  assert.match(EXTERNAL_CONTEXT_TOOL.description,/Only tag select accepts native select/);
});

test('successful and failed copies stay separate even with identical text; failure archive remains readable',async t=>{
  const s=await fixture(t),raw=observation();
  const failure=await s.archiveResult(origin,result(raw,false));
  const successful=decode(await s.archiveResult(origin,result(raw)));
  assert.notEqual(failure.failureArchive.reference,successful.reference);
  assert.equal((await form(s,failure.failureArchive.reference)).success,false);
  assert.equal((await form(s,successful.reference)).success,true);
  assert.equal((await request(s,{action:'read',reference:failure.failureArchive.reference})).success,true);
  assert.equal((await request(s,{action:'search',reference:failure.failureArchive.reference,needle:'Field 80'})).success,true);
});

test('foreign producers, malformed native identities, failed or protected data never produce a field page',async t=>{
  const s=await fixture(t),raw=observation();
  const wrong=await s.save(JSON.stringify(raw),'relay_workspace');
  assert.equal((await form(s,wrong.reference)).success,false);
  for(const obj of [observation({browser:'other'}),observation({documentId:'foreign:3'}),observation({observationReceipt:'invented'}),
    observation({pendingInteraction:{kind:'dialog'}}),observation({protectedContent:true}),observation({navigationUnsettled:true}),
    observation({error:'recovery'}),observation({success:false}),{error:'failure',recovery:raw},observation({frames:[null]})]){
    const archive=await s.save(JSON.stringify(obj),'relay_browser');
    assert.equal((await form(s,archive.reference)).success,false);
  }
  const invalid=await s.save('not a JSON page','relay_browser');
  assert.equal((await form(s,invalid.reference)).success,false);
});

test('legacy successful page verifies using content-addressed ref after reopen; same-size edits are detected',async t=>{
  const s=await fixture(t),raw=observation();
  const {reference}=await s.save(JSON.stringify(raw),'relay_browser');
  const metaPath=s.file(reference,'.json');
  const meta=JSON.parse(await readFile(metaPath,'utf8'));delete meta.sha256;
  await writeFile(metaPath,JSON.stringify(meta));
  assert.equal((await form(s,reference)).success,true);
  const file=s.file(reference,'.txt'),source=await readFile(file,'utf8');
  await writeFile(file,source.replace('Field 0','FieLd 0'));
  assert.equal((await form(s,reference)).code,'CONTEXT_ARCHIVE_CORRUPT');
});

test('unavailable sibling frames preserve usable archived form fields and explicit partial coverage',async t=>{
  const s=await fixture(t),raw=observation({frameErrors:[{frame:'16-27',error:'Script not run'}]});
  const inline=decode(await s.archiveResult(origin,result(raw)));
  assert.equal(inline.externalContext,true);
  assert.equal(inline.formFields.observationCoverage.complete,false);
  assert.equal(inline.formFields.observationCoverage.unavailableFrameCount,1);
  assert.ok(inline.formFieldsCallTemplate,'Observed fields remain pageable despite an unavailable sibling frame.');
  const rows=[];
  let args={action:'form_fields',reference:inline.reference};
  while(args){
    const r=await request(s,args);assert.equal(r.success,true);
    const page=decode(r);
    assert.ok(Buffer.byteLength(r.contentItems[0].text)<=8192);
    assert.deepEqual(page.observationCoverage,{
      complete:false,observedFrameCount:2,unavailableFrameCount:1,
      frameErrors:[{frame:'16-27',error:'Script not run'}],
      notice:'Only successfully observed frames are indexed. Complete marks the end of retained fields; unavailable frames may contain additional fields.'
    });
    rows.push(...page.fields);
    assert.equal(page.observationReceipt,raw.observationReceipt);
    assert.doesNotMatch(r.contentItems[0].text,/private answer/);
    args=page.complete?null:page.nextFieldsCallTemplate.arguments;
  }
  assert.deepEqual(rows,browserFormFields(raw));
});

test('partial coverage does not admit failed observed frames or conflicting and malformed frame identities',async t=>{
  const s=await fixture(t);
  for(const raw of [
    observation({frameErrors:[{frame:'16-4',error:'The observed frame also failed'}]}),
    observation({frameErrors:[{frame:'16-27',error:'Failed'},{frame:'16-27',error:'Duplicate identity'}]}),
    observation({frameErrors:[{error:'No frame identity'}]}),
    observation({frameErrors:'Failed'}),
    observation({frames:[{frame:'16-4',elements:fields(),error:'Failed observed frame'}],frameErrors:[{frame:'16-27',error:'Sibling failed'}]}),
  ]){
    const archive=await s.save(JSON.stringify(raw),'relay_browser');
    assert.equal((await form(s,archive.reference)).success,false);
  }
});

test('malformed frame containers return an invalid archive result without throwing',async t=>{
  const s=await fixture(t);
  for(const frames of [{},'not an array',true,null]){
    const archive=await s.save(JSON.stringify(observation({frames,frameErrors:[]})),'relay_browser');
    const response=await form(s,archive.reference);
    assert.equal(response.success,false);
    assert.equal(response.code,'CONTEXT_ARCHIVE_INVALID');
  }
});

test('partial frame diagnostics remain bounded while reporting all unavailable frames',async t=>{
  const s=await fixture(t),raw=observation({
    frameErrors:Array.from({length:20},(_,i)=>({frame:'missing-'+i,error:'failure detail '.repeat(100)}))
  });
  const {reference}=await s.save(JSON.stringify(raw),'relay_browser');
  const response=await form(s,reference);assert.equal(response.success,true);
  const page=decode(response);
  assert.ok(Buffer.byteLength(response.contentItems[0].text)<=8192);
  assert.equal(page.observationCoverage.unavailableFrameCount,20);
  assert.equal(page.observationCoverage.frameErrors.length,8);
  assert.equal(page.observationCoverage.omittedFrameErrors,12);
  assert.equal(page.observationCoverage.truncatedErrorText,true);
  assert.ok(page.fields.length>0);
});

test('observed field length limits survive archival paging without inventing malformed limits',async t=>{
  const s=await fixture(t),raw=observation();
  const limits=[0,255,-1,2.5,Number.MAX_SAFE_INTEGER+1];
  for(let i=0;i<limits.length;i++)raw.frames[0].elements[i].maxLength=limits[i];
  const {reference}=await s.save(JSON.stringify(raw),'relay_browser');
  const rows=browserFormFields(raw),byRef=new Map(rows.map(row=>[row.field.ref,row.field]));
  assert.equal(byRef.get(raw.frames[0].elements[0].ref).maxLength,0);
  assert.equal(byRef.get(raw.frames[0].elements[1].ref).maxLength,255);
  for(let i=2;i<limits.length;i++)assert.equal(Object.hasOwn(byRef.get(raw.frames[0].elements[i].ref),'maxLength'),false);
  const first=decode(await form(s,reference));
  assert.equal(first.fields.find(row=>row.field.ref===raw.frames[0].elements[0].ref).field.maxLength,0);
  const passwordOffset=rows.findIndex(row=>row.field.ref===raw.frames[0].elements[1].ref);
  const passwordPage=decode(await form(s,reference,{startField:passwordOffset}));
  assert.equal(passwordPage.fields[0].field.maxLength,255);
  assert.doesNotMatch(JSON.stringify(passwordPage),/private answer/);
});

test('compact field receipts retain explicit normalization and the observed length limit',async t=>{
  const s=await fixture(t,{compactFieldEdits:true});
  for(const [kind,text,value,type,role] of [
    ['telephone-formatting','2025550100','(202) 555-0100','tel','textbox'],
    ['spinbutton-integer-formatting','03','3','text','spinbutton'],
  ]){
    const page=observation(),ref=page.frames[0].elements[0].ref;
    page.frames[0].elements[0]={ref,name:'Observed field',tag:'input',type,role,value,maxLength:255};
    page.receipt={filled:true,characters:text.length,input:'browser'};
    page.fieldNormalization={kind,requestedCharacters:text.length,observedCharacters:value.length};
    const call={name:'relay_browser',arguments:{action:'fill',tabId,ref,text,expectedUrl:page.url,expectedDocumentId:page.documentId}};
    const compact=decode(await s.archiveResult(call,result(page)));
    assert.equal(compact.externalContext,true);
    assert.deepEqual(compact.fieldNormalization,page.fieldNormalization);
    assert.equal(compact.frames[0].elements[0].maxLength,255);
    assert.equal(compact.frames[0].elements[0].value,value);
    assert.equal(compact.receipt.filled,true);
    assert.doesNotMatch(JSON.stringify(compact),/private answer/);
    for(const bad of [{...page.fieldNormalization,kind:'unknown'},{...page.fieldNormalization,requestedCharacters:-1},
      {...page.fieldNormalization,observedCharacters:1.5},{...page.fieldNormalization,unboundedValue:'unexpected'}])
      assert.equal(compactBrowserFieldReceipt(call,JSON.stringify({...page,fieldNormalization:bad})),null);
  }
});

test('compact combobox fills preserve the edited field and its observed listbox options',async t=>{
  const s=await fixture(t,{compactFieldEdits:true}),page=observation();
  const frame=page.frames[1],ref=frame.elements[0].ref;
  const field={ref,tag:'input',role:'combobox',name:'Destination',value:'North',focused:true,expanded:'true'};
  const option=(ref,name,region='region-1')=>({ref,name,role:'option',interactionRegion:region,selected:false,disabled:false});
  const match=option('option-a','North Pier'),other=option('option-b','North Beach');
  frame.elements=[field,match,other,option('wrong-menu','South','region-2'),
    {...match,ref:'disabled',disabled:true},{...match,ref:'hidden',hidden:true}];
  page.frames[0].elements.push(option('wrong-frame','North'));
  frame.interactionContext={scope:'frame-local',focusedRef:ref,
    regions:[{id:'region-1',role:'listbox',source:'aria-controls'},{id:'region-2',role:'listbox',source:'aria-controls'}],
    relationships:[{controllerRef:ref,attribute:'aria-controls',region:'region-1'},
      {controllerRef:'another-field',attribute:'aria-controls',region:'region-2'}]};
  page.receipt={filled:true,characters:5,input:'browser'};
  const call={name:'relay_browser',arguments:{action:'fill',tabId,ref,text:'North',expectedDocumentId:page.documentId}};
  const edit=async()=>decode(await s.archiveResult(call,result(page)));
  const opened=await edit();
  assert.deepEqual(opened.receipt,page.receipt);
  assert.deepEqual(opened.frames[0].elements.map(e=>e.ref),[ref,'option-a','option-b']);
  assert.equal(opened.frames[0].elements[0].expanded,'true');
  assert.equal(opened.frames[0].elements[0].focused,true);
  assert.equal(opened.frames[0].elements[1].selected,false);
  assert.match(opened.nextAction,/matching.*option/i);
  assert.doesNotMatch(JSON.stringify(opened),/wrong-frame|wrong-menu|private answer/);
  const original=JSON.parse(await readFile(path.join(s.root,opened.reference+'.txt'),'utf8'));
  assert.deepEqual(original.frames[1].elements,frame.elements);
  frame.elements.push(...Array.from({length:12},(_,i)=>option('extra-'+i,'Destination '+i)));
  assert.equal((await edit()).frames[0].elements.length,9);
  frame.interactionContext.truncated=true;
  assert.deepEqual((await edit()).frames[0].elements.map(e=>e.ref),[ref]);
  delete frame.interactionContext.truncated;
  frame.interactionContext.relationships.push(...Array.from({length:16},()=>frame.interactionContext.relationships[1]));
  frame.interactionContext.relationships.push({controllerRef:'another-field',attribute:'aria-controls',region:'region-1'});
  assert.deepEqual((await edit()).frames[0].elements.map(e=>e.ref),[ref]);
  frame.interactionContext.relationships=[];
  assert.deepEqual((await edit()).frames[0].elements.map(e=>e.ref),[ref]);
  field.expanded='false';
  const closed=await edit();
  assert.equal(closed.frames[0].elements[0].expanded,'false');
  assert.match(closed.nextAction,/open the combobox/i);
});
