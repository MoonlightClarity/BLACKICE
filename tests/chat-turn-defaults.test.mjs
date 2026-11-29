import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {HarnessEngine} from '../lib/engine.mjs';
import {RuntimeSettingsStore} from '../lib/runtime-settings.mjs';
import {CHAT_DEFAULTS,NEW_CHAT_RECEIPT_DEPTH,chatTurnMode,ordinaryChatWorkflow,ordinaryChatPastChats} from '../public/chat-turn-defaults.mjs';
import {pastChatsWorkflowVisible} from '../lib/past-chats.mjs';
import {submitChat} from '../public/next/chat/send.mjs';
import {createMissionWorkflow} from '../public/mission-model.mjs';

test('compatibility mode resolution preserves saved defaults and local drafts',()=>{
 const enabled={directoryActions:'on',chatPlanning:'on',pastChats:'on'};
 for(const [key,value] of Object.entries(enabled)){
  assert.equal(chatTurnMode(key,{defaults:enabled}),value);
  assert.equal(chatTurnMode(key,{defaults:enabled,existing:true,saved:'off'}),'off');
  assert.equal(chatTurnMode(key,{defaults:enabled,draft:'off'}),'off');
 }
 assert.equal(chatTurnMode('pastChats',{existing:true,defaults:{pastChats:'off'}}),'on','historical unspecified policy is unchanged');
 assert.equal(chatTurnMode('pastChats',{existing:true,ordinary:true,defaults:{pastChats:'off'}}),'off');
 assert.equal(chatTurnMode('pastChats',{existing:true,ordinary:true,defaults:{pastChats:'on'}}),'on');
 assert.equal(NEW_CHAT_RECEIPT_DEPTH,'maximal');
});
test('ordinary Chat keeps controllers retired across saved defaults while preserving history choices and request replay',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'blackice-chat-defaults-'));
 const runtime=new class extends EventEmitter{
  status(){return{connected:true,authenticated:true,models:[{id:'fixture',supportsTools:true}]};}
  async runAgent(){return{output:'Fixture response'};}
 };
 const runtimeSettings=await new RuntimeSettingsStore({dataDir:root}).init();
 const engine=await new HarnessEngine({runtime,dataDir:root,defaultCwd:root}).init();
 engine.runtimeSettings=runtimeSettings;
 t.after(async()=>{await engine.close();await runtimeSettings.close();await fs.rm(root,{recursive:true,force:true});});
 const options=run=>Object.fromEntries([...Object.keys(CHAT_DEFAULTS),'directoryDiagnostics'].map(key=>[key,run[key]]));
 const shipped={...CHAT_DEFAULTS,directoryDiagnostics:'maximal'};
 let request;
 const api=async(route,_method,body)=>{
  if(route==='/api/workflows')return engine.saveWorkflow(body);
  if(route==='/api/runs'){request=body;return engine.startRun(body);}
  return engine.continueRun(route.split('/')[3],body);
 };
 const sent=await submitChat({api,runs:[],task:'First ordinary Chat',model:'fixture',cwd:root});
 await engine.executions.get(sent.run.id);
 const original=request;
 assert.equal(Object.hasOwn(original.input,'directoryActions'),false);
 assert.equal(Object.hasOwn(original.input,'chatPlanning'),false);
 assert.deepEqual(options(engine.getRun(sent.run.id)),shipped);
 await runtimeSettings.update({chatDefaults:{directoryActions:'on',chatPlanning:'on',pastChats:'on'}});
 assert.equal(engine.startRun(original).id,sent.run.id,'replay must match authored request despite later global edits');
 const continued=engine.continueRun(sent.run.id,{nodeId:'agent',message:'Keep original settings'});
 await engine.executions.get(continued.id);
 assert.deepEqual(options(engine.getRun(continued.id)),shipped);
 const next=await submitChat({api,runs:[],task:'New ordinary Chat',model:'fixture',cwd:root});
 await engine.executions.get(next.run.id);
 assert.deepEqual(options(engine.getRun(next.run.id)),{directoryActions:'off',chatPlanning:'off',directoryDiagnostics:'maximal',pastChats:'on'});
 const explicit=engine.continueRun(next.run.id,{nodeId:'agent',message:'Update just this conversation',pastChats:'off',directoryDiagnostics:'off'});
 await engine.executions.get(explicit.id);
 assert.deepEqual(options(engine.getRun(explicit.id)),{...CHAT_DEFAULTS,directoryDiagnostics:'off'});
 const afterExplicit=engine.continueRun(explicit.id,{nodeId:'agent',message:'Keep prior receipt depth'});
 await engine.executions.get(afterExplicit.id);
 assert.equal(engine.getRun(afterExplicit.id).directoryDiagnostics,'off');
 assert.deepEqual(options(engine.getRun(next.run.id)),{directoryActions:'off',chatPlanning:'off',directoryDiagnostics:'maximal',pastChats:'on'});
 const independent=engine.startRun({workflow:createMissionWorkflow({task:'Independent workflow',model:'fixture',cwd:root,id:'workflow-test'}),input:{task:'Independent workflow',cwd:root}});
 await engine.executions.get(independent.id);
 assert.equal(independent.pastChats,undefined,'configured Chat preferences do not reconfigure other workflow sources');
 const continuedWorkflow=engine.continueRun(independent.id,{nodeId:'agent',message:'Continue authored workflow'});
 await engine.executions.get(continuedWorkflow.id);
 assert.equal(engine.getRun(continuedWorkflow.id).pastChats,undefined);
 const workflow=createMissionWorkflow({task:'Fresh grouped task',model:'fixture',cwd:root,id:'mission_chat_fresh'});
 const grouped=engine.startRun({workflow,input:{task:'Fresh grouped task',cwd:root,pastChats:'off'}},
  {chatDisplayGroupId:'test-group',sourceTaskId:sent.run.taskId});
 await engine.executions.get(grouped.id);
 const continuedGroup=engine.continueRun(grouped.id,{nodeId:'agent',message:'Continue isolated fresh task'});
 await engine.executions.get(continuedGroup.id);
 assert.equal(engine.getRun(continuedGroup.id).pastChats,'off','Grouped fresh tasks retain their isolated Off choice even when new Chat defaults are On.');
});

test('direct Chat shares ordinary mode and history visibility without changing authored workflows or groups',()=>{
 const hidden={pastChats:'off',workflowId:'current-task'};
 for(const prefix of ['mission_chat_','chatgpt_mission_']){
  const workflow=createMissionWorkflow({task:'Ordinary task',model:'fixture',cwd:'C:/fixture',id:prefix+'fixture'});
  assert.equal(ordinaryChatWorkflow(workflow),true);
  assert.equal(ordinaryChatPastChats({workflow},{pastChats:'off'}),'off');
  assert.equal(ordinaryChatPastChats({workflow,pastChats:'on'},{pastChats:'off'}),'on','saved choice stays authoritative');
  assert.equal(pastChatsWorkflowVisible(hidden,workflow),false,'another ordinary conversation remains outside Past Chats Off');
  assert.equal(pastChatsWorkflowVisible({...hidden,workflowId:workflow.id},workflow),true,'the current conversation remains visible');
  assert.equal(ordinaryChatWorkflow(workflow,'display-group'),false,'display-group semantics are preserved');
  const authored={...workflow,description:'An explicitly authored workflow'};
  assert.equal(ordinaryChatWorkflow(authored),false);
  assert.equal(pastChatsWorkflowVisible(hidden,authored),true);
 }
 assert.equal(ordinaryChatWorkflow(createMissionWorkflow({task:'Authored task',model:'fixture',cwd:'C:/fixture',id:'authored-workflow'})),false);
});
