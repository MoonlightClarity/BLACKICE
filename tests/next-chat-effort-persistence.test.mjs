import test from 'node:test';
import assert from 'node:assert/strict';
import {createChatEffortSelection,chatEffortRequest} from '../public/next/chat/effort-selection.mjs';
import {submitChat} from '../public/next/chat/send.mjs';
import {projectFamily} from '../public/next/chat/reader-model.mjs';

const status={defaultModel:'test',models:[{id:'test',supportedReasoningEfforts:['low','medium','high']}],runtimeSettings:{defaultEffort:'medium'}};
const storage=legacy=>{
  const data=new Map([['blackice.next.chatOptions',JSON.stringify({effort:legacy})]]);
  return {getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,value)};
};

test('new chat previews the app preference and leaves the override absent on its workflow',async()=>{
  const selected=createChatEffortSelection(storage('default')).read('new',[],status,'test');
  assert.equal(selected.effort,'medium');
  const writes=[];
  await submitChat({api:async(route,_method,body)=>{writes.push(body);return route==='/api/workflows'?body:{id:'new'};},
    runs:[],cwd:'C:/fixture',task:'Start a new chat',effort:chatEffortRequest(selected,status,'test')});
  assert.equal(Object.hasOwn(writes[0].nodes.find(n=>n.type==='agent'),'effort'),false);
});
test('an existing concrete preference remains available for new chats without leaking into a legacy chat',()=>{
  const disk=storage('high');
  const drafts=createChatEffortSelection(disk);
  assert.equal(drafts.read('new',[],status,'test').effort,'high');
  assert.equal(drafts.read('other',[],status,'test').effort,'default');
  disk.setItem('blackice.next.chatOptions','{}');
  assert.equal(createChatEffortSelection(disk).read('new',[],status,'test').effort,'high');
});
test('saved reasoning uses the actual reply target and projects only supported values',()=>{
  const raw={id:'r',status:'failed',settled:true,workflow:{nodes:[
    {id:'failed',type:'agent',effort:'low'},{id:'other',type:'agent',effort:'high'},
    {id:'broken',type:'agent',effort:{data:'do not forward'}}]},
    nodes:{failed:{status:'failed'},other:{status:'completed'},broken:{status:'cancelled'}}};
  const {runs}=projectFamily({runs:[raw]});
  const choice=createChatEffortSelection(storage()).read('chat',runs,status,'test');
  assert.equal(choice.effort,'low');
  assert.equal(Object.hasOwn(runs[0].workflow.nodes[2],'effort'),false);
  assert.equal(chatEffortRequest(choice,status,'test'),undefined);
  assert.equal(chatEffortRequest(choice,{models:[{id:'fixed',supportsReasoningSelection:false}]},'fixed'),'default','Switching to a fixed route resets the incompatible retained effort');
});
test('acknowledgment only consumes the submitted reply draft, even on repeated edits to the same value',()=>{
  const draft=createChatEffortSelection(storage());
  const read=owner=>draft.read(owner,[],status,'test');
  draft.choose('a','high');
  const submitted=read('a');
  draft.choose('a','high');
  draft.choose('b','default');
  draft.consume(submitted);
  assert.equal(read('a').effort,'high');
  draft.consume(read('a'));
  assert.equal(read('a').draft,undefined);
  assert.equal(chatEffortRequest(read('b'),status,'test'),'default');
});
