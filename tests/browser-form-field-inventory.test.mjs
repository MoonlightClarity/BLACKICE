import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {TaskExternalContextStore,browserFormFields} from '../lib/task-external-context.mjs';

const page = {tabId:'form-tab',documentId:'form-tab:1',url:'https://example.test',
  frames:[{frame:'main',text:'Job listing '.repeat(1300),elements:[{tag:'button',name:'Menu',ref:'menu',role:'button'}]},
    {frame:'child',text:'Form',elements:Array.from({length:43},(_,i)=>({ref:'field-'+i,name:'Field '+i,tag:'input',type:'text',
        required:i%2===0,disabled:false,formId:'profile',value:'',pointerObservation:{scope:'frame-local',state:'offscreen'}}))}]};
const child=page.frames[1].elements;
Object.assign(child[0],{type:'password',value:'pw-private'});
Object.assign(child[1],{name:'Verification code',value:'otp-private'});
Object.assign(child[2],{value:'private-answer'});
Object.assign(child[3],{type:'checkbox',checked:false});
Object.assign(child[4],{type:'checkbox'}); // older snapshot without explicit checked state
Object.assign(child[5],{type:'select-one',tag:'select',selectedIndex:1,value:'b',options:[{value:'a',label:'A'},{value:'b',label:'B'}]});
async function fixture(t){
  const dir=await mkdtemp(path.join(os.tmpdir(),'form-page-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return new TaskExternalContextStore({dataDir:dir,taskId:'form'});
}
async function issue(store,observed,action){
  const result=await store.archiveResult({name:'relay_browser',arguments:{action,tabId:observed.tabId}},
    {success:true,contentItems:[{type:'inputText',text:JSON.stringify(observed)}]});
  return JSON.parse(result.contentItems[0].text);
}
test('archived child-frame observations retain fields and observed state for snapshot and mutation',async t=>{
  for(const action of ['snapshot','click']){
    const store=await fixture(t),v=await issue(store,page,action),f=v.formFields;
    assert.equal(f.total,43);assert.equal(f.included,43);assert.equal(f.frames[0].frame,'child');
    const detail=(v.browserObservation||v).frames.find(x=>x.frame==='child').elements;
    const byRef=new Map(f.frames[0].fields.map(r=>[r.ref,{...f.defaults,...detail.find(e=>e.ref===r.ref),...r}]));
    for(const original of child){
      const r=byRef.get(original.ref);
      assert.equal(r.required,original.required);assert.equal(r.name,original.name);assert.equal(r.formId,'profile');
    }
    assert.equal(byRef.get('field-2').populated,true);assert.equal(byRef.get('field-7').populated,false);
    assert.equal(byRef.get('field-3').checked,false);assert.equal(byRef.get('field-4').checked,undefined);
    assert.equal(byRef.get('field-5').selectedIndex,1);
    for(const id of ['field-0','field-1'])assert.equal(byRef.get(id).populated,undefined);
    assert.doesNotMatch(JSON.stringify(f),/private-answer|pw-private|otp-private/);
    assert(Buffer.byteLength(JSON.stringify(v))<=12000);
    const archived=JSON.parse(await readFile(store.file(v.reference,'.txt'),'utf8'));
    assert.equal(archived.frames[1].elements[2].value,'private-answer');
    assert.equal(archived.frames[1].elements[0].value,undefined);
  }
});
test('dense unicode inventories are bounded and excluded when the page state prevents observation',async t=>{
  const store=await fixture(t),dense=structuredClone(page);
  dense.browser='relay';
  dense.tabId='a9bf61dd-3e1f-40f8-89eb-f02db129edc1';
  dense.documentId=dense.tabId+':24';
  dense.observationReceipt='obs-ef170b66-fbee-4182-876d-ca7e54e63861';
  dense.frames[1].elements=Array.from({length:280},(_,i)=>({...child[2],ref:'ref-'+i,name:'字段😀'.repeat(36),required:i>260}));
  const result=await issue(store,dense,'snapshot');
  assert(result.formFields.included>0);assert(result.formFields.included<result.formFields.total);
  assert(Buffer.byteLength(JSON.stringify(result))<=12000);
  assert(Number(result.formFields.frames[0].fields[0].ref.slice(4))>260);
  const cursor=result.formFieldsCallTemplate.arguments;
  assert.deepEqual(cursor,{action:'form_fields',reference:result.reference,startField:result.formFields.included});
  const prefix=browserFormFields(dense).slice(0,cursor.startField);
  assert.deepEqual(result.formFields.frames[0].fields.map(row=>row.ref),prefix.map(row=>row.field.ref));
  const ambiguous=structuredClone(dense);
  ambiguous.frames[1].elements[1].ref=ambiguous.frames[1].elements[0].ref;
  assert.equal(browserFormFields(ambiguous),null);
  for(const extra of [{protectedContent:true},{pendingInteraction:{kind:'chooser'}},{navigationUnsettled:true}]){
    const denied=await issue(store,{...dense,...extra},'snapshot');
    assert.equal(denied.formFields,undefined);
  }
});
