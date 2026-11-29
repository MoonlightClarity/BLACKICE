import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {TaskExternalContextStore,browserFormFields,EXTERNAL_CONTEXT_TOOL} from '../lib/task-external-context.mjs';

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
async function fixture(t){
  const dataDir=await mkdtemp(path.join(os.tmpdir(),'form-fields-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));
  return new TaskExternalContextStore({dataDir,taskId:'form-task'});
}
const decode=r=>JSON.parse(r.contentItems[0].text);
const request=(s,args)=>s.handle({name:'relay_context_page',arguments:args});
const form=(s,reference,extra={})=>request(s,{action:'form_fields',reference,...extra});
const origin={name:'relay_browser',arguments:{action:'snapshot',tabId}};
const result=(page,success=true)=>({success,contentItems:[{type:'inputText',text:JSON.stringify(page)}]});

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
    {ref:'combo-input',tag:'input',type:'text',role:'combobox',name:'State',expanded:'false',value:'private answer'},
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
  assert.equal(byRef.get('combo-input').role,'combobox');assert.equal(byRef.get('combo-input').populated,true);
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
