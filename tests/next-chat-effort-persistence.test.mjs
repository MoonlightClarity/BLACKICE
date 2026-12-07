import test from 'node:test';
import assert from 'node:assert/strict';
import {createChatEffortSelection,chatEffortRequest,createChatServiceTierSelection,chatServiceTierRequest} from '../public/next/chat/effort-selection.mjs';
import {submitChat} from '../public/next/chat/send.mjs';
import {projectFamily} from '../public/next/chat/reader-model.mjs';

const status={defaultModel:'test',models:[{id:'test',supportedReasoningEfforts:['low','medium','high']}],runtimeSettings:{defaultEffort:'medium'}};
const storage=legacy=>{
  const data=new Map([['blackice.next.chatOptions',JSON.stringify({effort:legacy})]]);
  return {getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,value)};
};


test('MiniMax chat renders binary settings and submits the selected or previously saved native variant', async () => {
  const {miniMaxPickerRows} = await import('../lib/minimax-account.mjs');
  const {paintModels} = await import('../public/next/chat/render.mjs');
  const rows = miniMaxPickerRows({models:[
    {id:'m:vendor:M3:v:', name:'M3', thinkingMode:'switchable'},
    {id:'m:vendor:M3:v:thinking', name:'M3 thinking', thinkingMode:'switchable'},
    {id:'m:vendor:M4:v:thinking', name:'M4', thinkingMode:'forced_on'},
  ]});
  const [m3, m4] = rows, legacy = m3.reasoningAliases[0].id;
  const status = {models:rows, defaultModel:m3.id, nativeAccountIds:['minimax-account']};
  const ownerDocument = {createElement:() => ({}), createDocumentFragment:() => ({children:[], append(node){this.children.push(node);}})};
  const effort = {ownerDocument, options:[], replaceChildren(fragment){this.options=fragment.children;}};
  const drafts = createChatEffortSelection(storage());
  for (const [rawModel, override, expected] of [[m3.id,'none','none'], [m3.id,'medium','medium'], [legacy,undefined,'medium']]) {
    if (override) drafts.choose('chat', override); else drafts.clear('chat');
    const saved=drafts.read('chat', [], status, rawModel);
    const painted=paintModels({effort}, status, {model:rawModel, effort:saved.effort});
    assert.equal(painted.selected.model, m3.id);
    assert.equal(effort.disabled, false);
    assert.deepEqual(effort.options.map(item=>item.textContent), ['Off','On']);
    assert.equal(effort.value, expected);
    assert.equal(chatEffortRequest(saved, status, painted.selected.model), expected);
  }
  paintModels({effort}, status, {model:m4.id});
  assert.equal(effort.disabled,true);
  assert.deepEqual(effort.options.map(item=>item.textContent), ['On (required)']);
});

test('MiniMax graded models paint all reported options and send the chosen grade or provider Default', async () => {
  const {miniMaxPickerRows} = await import('../lib/minimax-account.mjs');
  const {paintModels} = await import('../public/next/chat/render.mjs');
  const effortOptions = ['default','low','medium','high','xhigh','max'];
  const rows = miniMaxPickerRows({models:['M4','M3.1-Flash'].map(name => ({
    id:'m:vendor:'+name+':v:thinking', name, thinkingMode:'forced_on', effortOptions, defaultEffort:'default',
  }))});
  const graded = {models:rows, defaultModel:rows[0].id, runtimeSettings:{defaultEffort:'high'}};
  const ownerDocument = {createElement:() => ({}), createDocumentFragment:() => ({children:[], append(node){this.children.push(node);}})};
  const effort = {ownerDocument, options:[], replaceChildren(fragment){this.options=fragment.children;}};
  for (const row of rows) {
    const disk = storage();
    const drafts = createChatEffortSelection(disk);
    assert.equal(drafts.read('new',[],graded,row.id).effort,'high');
    for (const requested of [...effortOptions.slice(1),'default']) {
      drafts.choose('new',requested);
      const choice = createChatEffortSelection(disk).read('new',[],graded,row.id);
      const painted = paintModels({effort},graded,{model:row.id,effort:choice.effort});
      assert.equal(effort.disabled,false);
      assert.deepEqual(effort.options.map(option=>option.textContent),['Default','Low','Medium','High','Extra high','Max']);
      assert.equal(effort.value,requested);
      const writes = [];
      await submitChat({api:async(route,_method,body)=>{writes.push(body);return route==='/api/workflows'?body:{id:'new'};},
        runs:[],cwd:'C:/fixture',task:'Start a chat',model:painted.selected.model,
        effort:chatEffortRequest(choice,graded,painted.selected.model)});
      assert.equal(writes[0].nodes.find(node=>node.type==='agent').effort,requested);
    }
  }
});

test('new chat captures the concrete effort displayed in its workflow',async()=>{
  const selected=createChatEffortSelection(storage('default')).read('new',[],status,'test');
  assert.equal(selected.effort,'medium');
  const writes=[];
  await submitChat({api:async(route,_method,body)=>{writes.push(body);return route==='/api/workflows'?body:{id:'new'};},
    runs:[],cwd:'C:/fixture',task:'Start a new chat',effort:chatEffortRequest(selected,status,'test')});
  assert.equal(writes[0].nodes.find(n=>n.type==='agent').effort,'medium');
});
test('an existing concrete preference remains available for new chats without leaking into a legacy chat',()=>{
  const disk=storage('high');
  const drafts=createChatEffortSelection(disk);
  assert.equal(drafts.read('new',[],status,'test').effort,'high');
  assert.equal(drafts.read('other',[],status,'test').effort,'medium');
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
  assert.equal(chatEffortRequest(choice,status,'test'),'low');
  assert.equal(chatEffortRequest(choice,{models:[{id:'fixed',supportsReasoningSelection:false}]},'fixed'),'default','Switching to a fixed route resets the incompatible retained effort');
});
test('new chat speed previews eligible defaults and only writes an explicit workflow override',async()=>{
  const status={defaultModel:'native',runtimeSettings:{defaultServiceTier:'fast'},models:[{id:'native',serviceTiers:['priority']},{id:'other'}]};
  const disk=storage(),drafts=createChatServiceTierSelection(disk);
  assert.equal(drafts.read('new',[],status,'other').serviceTier,'default');
  assert.equal(drafts.read('older-chat',[],status,'native').serviceTier,'default');
  const start=async()=>{
    const choice=drafts.read('new',[],status,'native'),writes=[];
    await submitChat({api:async(route,_method,body)=>{writes.push(body);return route==='/api/workflows'?body:{id:'new'};},
      runs:[],cwd:'C:/fixture',task:'Start a chat',serviceTier:chatServiceTierRequest(choice,choice.serviceTier)});
    return writes[0].nodes.find(node=>node.type==='agent');
  };
  assert.equal(drafts.read('new',[],status,'native').serviceTier,'fast');
  assert.equal(Object.hasOwn(await start(),'serviceTier'),false);
  drafts.choose('new','default');assert.equal((await start()).serviceTier,'default');
  drafts.choose('new','fast');assert.equal((await start()).serviceTier,'fast');
});

test('legacy Fast migrates to the new chat draft without overriding another chat',()=>{
  const disk=storage();disk.setItem('blackice.next.chatOptions',JSON.stringify({serviceTier:'fast'}));
  const migrated=createChatServiceTierSelection(disk);
  assert.equal(migrated.read('new',[]).draft.serviceTier,'fast');
  assert.equal(migrated.read('a',[]).draft,undefined);
  disk.setItem('blackice.next.chatOptions','{}');
  assert.equal(createChatServiceTierSelection(disk).read('new',[]).draft.serviceTier,'fast');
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
  assert.equal(chatEffortRequest(read('b'),status,'test'),'medium');
});
