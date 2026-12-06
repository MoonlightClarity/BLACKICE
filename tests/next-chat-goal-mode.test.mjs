import test from 'node:test';
import assert from 'node:assert/strict';
import {planningDOM} from './fixture-planning-dom.mjs';
import {projectConversationGoal,conversationGoalStatus,chatHeaderStatus} from '../public/next/chat/model.mjs';
import {projectFamily} from '../public/next/chat/reader-model.mjs';
import {createChatFrame,paintIndex} from '../public/next/chat/render.mjs';
import {createGoalControls,parseGoalCommand,goalPresentation,updateConversationGoal} from '../public/next/chat/goals.mjs';
import {submitChat} from '../public/next/chat/send.mjs';
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return{promise,resolve};};
function fixture(t){
  const dom=planningDOM(t),prototype=Object.getPrototypeOf(dom.mount);
  const type=Object.getOwnPropertyDescriptor(prototype,'type');
  Object.defineProperties(prototype,{childNodes:{get(){return this.children;}},lastChild:{get(){return this.children.at(-1)||null;}},type:{get:type.get,set(value){this.setAttribute('type',value);}}});
  prototype.showModal=function(){this.open=true;};prototype.close=function(){this.open=false;};
  const view=createChatFrame(dom.mount);
  return {dom,view};
}
const savedGoal=(changes={})=>({id:'goal-one',revision:2,objective:'Finish the implementation and verify it.',status:'active',turns:2,maxTurns:null,currentRunId:'run-one',...changes});

test('ordinary chats and active goals do not mount an uncertain-actions review task',async t=>{
  const {dom,view}=fixture(t),calls=[];
  const controls=createGoalControls({view,api:async(route)=>{calls.push(route);return {goal:savedGoal()};},getContext:()=>({})});
  t.after(()=>controls.destroy());
  assert.equal(dom.mount.querySelector('#next-chat-goal-effects'),null);
  assert.doesNotMatch(dom.mount.textContent,/Review uncertain|Inspect uncertain actions|Evidence checked/);
  assert.ok(calls.every(route=>!route.endsWith('/goal-effects')));
});

test('calibrate an existing chat, turn autonomy on, off, and on again without a new conversation',async t=>{
  const {view}=fixture(t),posts=[];
  let goal=null,createdRuns=0;
  const api=async(route,method,body)=>{
    if(method==='GET')return {goal};
    posts.push({route,body});
    if(body.action==='set')goal=savedGoal({objective:body.objective,status:'active',revision:1,turns:0});
    else if(body.action==='pause')goal={...goal,status:'paused',revision:goal.revision+1,running:false};
    else if(body.action==='resume')goal={...goal,status:'active',revision:goal.revision+1,running:false};
    else assert.fail('Unexpected Goal action: '+body.action);
    return {goal};
  };
  const controls=createGoalControls({view,api,
    getContext:()=>({runId:'run-one',draft:'Unsent chat note',calibration:{firstTask:'Audit the release process',turns:4}}),
    onStart:()=>{createdRuns++;assert.fail('Existing calibration must reuse the same conversation');}});
  t.after(()=>controls.destroy());
  controls.update({conversationId:'calibrated'});
  await tick();
  assert.equal(view.goalToggle.getAttribute('role'),'switch');
  assert.equal(view.goalToggle.getAttribute('aria-checked'),'false');
  assert.equal(view.goalToggle.textContent,'Goal: Off');
  await view.goalToggle.dispatch('click');
  assert.equal(view.goalDialog.open,true);
  assert.equal(view.goalTitle.textContent,'Create Goal');
  assert.equal(view.goalSave.textContent,'Start Goal','Creating an enabled Goal must not be labeled as a passive save');
  assert.match(view.goalInput.value,/^Audit the release process/);
  assert.match(view.goalInput.value,/corrections, constraints and decisions established later/);
  assert.match(view.goalContext.textContent,/4 saved turns/);
  view.goalInput.value+=' Check tests and release receipts.';
  view.goalLimit.value='';
  await view.goalForm.dispatch('submit');
  assert.equal(posts.length,1);
  assert.equal(posts[0].body.action,'set');
  assert.equal(posts[0].body.objective,view.goalObjective.textContent);
  assert.equal(posts[0].route,'/api/conversations/calibrated/goal');
  assert.equal(view.goalToggle.getAttribute('aria-checked'),'true');
  assert.equal(view.goalToggle.textContent,'Goal: On');
  assert.equal(view.goalDialog.open,false);
  await view.goalToggle.dispatch('click');
  assert.equal(posts[1].body.action,'pause');
  assert.equal(view.goalToggle.getAttribute('aria-checked'),'false');
  assert.equal(view.goalObjective.textContent,goal.objective);
  assert.equal(view.goalToggle.textContent,'Goal: Off');
  await view.goalToggle.dispatch('click');
  assert.equal(posts[2].body.action,'resume');
  assert.equal(view.goalToggle.getAttribute('aria-checked'),'true');
  assert.equal(goal.objective,posts[0].body.objective);
  assert.equal(createdRuns,0);
});

test('new chats keep autonomy off until an explicit configuration is submitted',async t=>{
  const {view}=fixture(t),starts=[];
  const controls=createGoalControls({view,api:()=>assert.fail('No server request until enabled'),
    getContext:()=>({draft:'Review the architecture',calibration:{turns:0}}),
    onStart:async(goal,options)=>{starts.push({goal,options});return {run:{id:'first'}};}});
  t.after(()=>controls.destroy());
  assert.equal(view.goalToggle.getAttribute('aria-checked'),'false');
  assert.equal(starts.length,0);
  await view.goalToggle.dispatch('click');
  assert.equal(view.goalDialog.open,true);
  assert.equal(starts.length,0);
  assert.equal(globalThis.document.activeElement,view.goalInput,'Creating a Goal focuses the objective');
  assert.equal(view.goalInput.value,'Review the architecture');
  await view.goalCancel.dispatch('click');
  assert.equal(starts.length,0);
  await view.goalToggle.dispatch('click');
  await view.goalForm.dispatch('submit');
  assert.equal(starts.length,1);
  assert.equal(starts[0].goal.objective,'Review the architecture');
  assert.equal(starts[0].options.consumeDraft,false);
});


test('/goal commands are explicit and literal objectives preserve their full text',()=>{
  assert.deepEqual(parseGoalCommand('/goal'),{action:'status'});
  assert.deepEqual(parseGoalCommand(' /goal status '),{action:'status'});
  assert.deepEqual(parseGoalCommand('/goal pause'),{action:'pause'});
  assert.deepEqual(parseGoalCommand('/goal resume'),{action:'resume'});
  assert.deepEqual(parseGoalCommand('/goal continue'),{action:'resume'});
  assert.deepEqual(parseGoalCommand('/goal clear'),{action:'clear'});
  assert.deepEqual(parseGoalCommand('/goal -- pause'),{action:'set',objective:'pause'});
  assert.throws(()=>parseGoalCommand('/goal self-driving'),/retired/i);
  assert.deepEqual(parseGoalCommand('/goal -- self-driving'),{action:'set',objective:'self-driving'});
  assert.deepEqual(parseGoalCommand('/goal Build the UI\nand verify keyboard controls.'),{action:'set',objective:'Build the UI\nand verify keyboard controls.'});
  assert.equal(parseGoalCommand('/goals'),null);
  assert.equal(parseGoalCommand('Explain /goal'),null);
  assert.throws(()=>parseGoalCommand('/goal --'),/objective/);
});

test('Goal creation uses one editable objective and explicit completion settings',async t=>{
  const {view}=fixture(t),starts=[];
  const controls=createGoalControls({view,api:()=>assert.fail('No separate API is called for Goal creation'),
    getContext:()=>({draft:'Keep this specific objective available.'}),
    onStart:async(goal,options)=>{starts.push({goal,options});return {run:{id:'first'}};}});
  t.after(()=>controls.destroy());
  await view.goalToggle.dispatch('click');
  assert.equal(view.goalInput.value,'Keep this specific objective available.');
  assert.equal(view.goalSave.textContent,'Start Goal');
  assert.equal(starts.length,0);
  view.goalInput.value='Finish a specific documented outcome.';
  view.goalLimit.value='8';
  view.goalCompletionMode.value='manual';
  view.goalCriteriaInput.value='First observed result.\nSecond observed result.';
  await view.goalForm.dispatch('submit');
  assert.equal(starts.length,1);
  assert.deepEqual(starts[0],{goal:{objective:'Finish a specific documented outcome.',maxTurns:8,
    completionMode:'manual',completionCriteria:['First observed result.','Second observed result.']},
    options:{consumeDraft:false}});
  assert.equal(view.goalDialog.open,false);
});

test('saved exploratory objectives stay editable as ordinary Goals',async t=>{
  const {view}=fixture(t),posts=[];
  const original='Use the accessible workspace to identify and perform worthwhile, permitted work independently.';
  let goal=savedGoal({objective:original,status:'paused',maxTurns:7});
  const controls=createGoalControls({view,
    api:async(_route,method,body)=>{
      if(method==='GET')return {goal};
      posts.push(body);goal={...goal,...body,revision:goal.revision+1};return {goal};
    },getContext:()=>({runId:'run-one'}),
    onStart:()=>assert.fail('Editing an existing Goal must not create a conversation')});
  t.after(()=>controls.destroy());
  controls.update({conversationId:'one'});await tick();
  await view.goalEdit.dispatch('click');
  assert.equal(view.goalInput.value,original);
  assert.equal(view.goalSave.textContent,'Save Goal');
  assert.equal(view.goalLimit.value,'7');
  view.goalInput.value+=' Respect newer owner instructions.';
  await view.goalForm.dispatch('submit');
  assert.equal(posts.length,1);
  assert.equal(posts[0].action,'update');
  assert.equal(posts[0].maxTurns,7);
  assert.match(posts[0].objective,/Respect newer owner instructions/);
  assert.equal(view.goalDialog.open,false);
  assert.equal(view.goalStatus.textContent,'Paused');
  await view.goalEdit.dispatch('click');
  assert.match(view.goalInput.value,/Respect newer owner instructions/);
});

test('stale editor cannot overwrite a concurrently changed Goal but retains its unsaved draft',async t=>{
  const {view}=fixture(t),posts=[];
  let goal=savedGoal({id:'same-goal',generation:2,status:'paused',objective:'Original owner goal.'});
  const controls=createGoalControls({view,
    api:async(_route,method,body)=>{if(method==='GET')return {goal};posts.push(body);return {goal};},
    getContext:()=>({runId:'run-one'}),onStart:()=>assert.fail('Existing Goal must not create a new run')});
  t.after(()=>controls.destroy());controls.update({conversationId:'one'});await tick();
  await view.goalEdit.dispatch('click');
  assert.equal(globalThis.document.activeElement,view.goalInput,'Editing a Goal focuses the current objective');
  assert.equal(view.goalSave.textContent,'Save Goal','Saving a paused Goal leaves it paused');
  view.goalInput.value='My unsaved changes.';
  // Revision-only progress updates are not competing edits to Goal settings.
  goal={...goal,revision:3,lastReason:'A background turn reported progress.'};
  controls.handleEvent({type:'goal.updated',data:{conversationId:'one',goal}});
  assert.equal(view.goalSave.disabled,false,'Routine progress must not invalidate the editor');
  goal={...goal,objective:'Newer goal from another window.',generation:3,revision:4};
  controls.handleEvent({type:'goal.updated',data:{conversationId:'one',goal}});
  assert.equal(view.goalSave.disabled,true);
  assert.equal(view.goalCompletionMode.disabled,true);
  assert.equal(view.goalError.hidden,false);
  assert.match(view.goalError.textContent,/changed while you were editing/i);
  assert.equal(view.goalInput.value,'My unsaved changes.','Unsaved text stays available for copying');
  await view.goalForm.dispatch('submit');
  assert.equal(posts.length,0,'A synthetic submit cannot overwrite another actor');
  await view.goalCancel.dispatch('click');
  await view.goalEdit.dispatch('click');
  assert.equal(view.goalInput.value,'Newer goal from another window.');
  assert.equal(view.goalSave.disabled,false);
});

test('read-only transition blocks an open Goal editor and forced submit',async t=>{
  const {view}=fixture(t),starts=[];
  const controls=createGoalControls({view,api:()=>assert.fail('New chat should not call Goal API'),
    getContext:()=>({draft:'Existing unsent note'}),
    onStart:async(...args)=>{starts.push(args);return {run:{id:'new'}};}});
  t.after(()=>controls.destroy());
  await view.goalToggle.dispatch('click');
  controls.update({conversationId:'new',readonly:true});
  assert.equal(view.goalSave.disabled,true);
  assert.equal(view.goalCompletionMode.disabled,true);
  assert.equal(view.goalInput.readOnly,true);
  assert.match(view.goalError.textContent,/read-only/i);
  await view.goalForm.dispatch('submit');
  assert.equal(starts.length,0,'No start admitted even on forced form submission');
  assert.equal(view.goalDialog.open,true,'Draft stays visible for copying');
  await view.goalCancel.dispatch('click');
});

test('Goal refresh racing Save cannot rebase a stale editor onto another Goal edit',async t=>{
  const {view}=fixture(t),pending=deferred(),posts=[];
  let goal=savedGoal({id:'goal-stable',generation:2,objective:'Original task',status:'paused'}),reads=0;
  const controls=createGoalControls({view,api:async(_route,method,body)=>{
    if(method==='GET')return ++reads===1?{goal}:pending.promise;
    posts.push(body);return {goal};
  },getContext:()=>({runId:'run-one'}),onStart:()=>assert.fail('No new conversation')});
  t.after(()=>controls.destroy());controls.update({conversationId:'one'});await tick();
  await view.goalEdit.dispatch('click');
  view.goalInput.value='Unsaved draft';
  const refreshing=controls.refresh();
  const submitting=view.goalForm.dispatch('submit');
  goal={...goal,revision:4,generation:3,objective:'Concurrent owner edit'};
  pending.resolve({goal});
  await Promise.all([refreshing,submitting]);
  assert.equal(posts.length,0);
  assert.equal(view.goalDialog.open,true);
  assert.equal(view.goalInput.value,'Unsaved draft');
  assert.match(view.goalError.textContent,/changed while you were editing/i);
  assert.equal(view.goalSave.disabled,true);
});

test('completion of an open Goal editor cannot change Save into an unintended new Goal',async t=>{
  const {view}=fixture(t),posts=[];
  let goal=savedGoal({id:'goal-complete-race',generation:4,status:'active',objective:'Original goal.'});
  const controls=createGoalControls({view,
    api:async(_route,method,body)=>{if(method==='GET')return {goal};posts.push(body);return {goal};},
    getContext:()=>({runId:'run-one'}),onStart:()=>assert.fail('Existing Goal never starts a new conversation')});
  t.after(()=>controls.destroy());
  controls.update({conversationId:'one'});await tick();
  await view.goalEdit.dispatch('click');
  assert.equal(view.goalSave.textContent,'Save & continue','An active Goal continues automatically after edits');
  view.goalInput.value='My in-progress revision.';
  goal={...goal,status:'completed',revision:goal.revision+1,lastReason:'Earlier objective finished.'};
  controls.handleEvent({type:'goal.updated',data:{conversationId:'one',goal}});
  assert.equal(view.goalSave.disabled,true,'Completion of the current Goal invalidates a previously open edit');
  assert.match(view.goalError.textContent,/changed while you were editing/i);
  await view.goalForm.dispatch('submit');
  assert.equal(posts.length,0,'Never convert an Edit into Set without fresh user intent');
  await view.goalCancel.dispatch('click');
  await view.goalEdit.dispatch('click');
  assert.equal(view.goalTitle.textContent,'Create Goal');
  assert.equal(view.goalSave.disabled,false,'A deliberately reopened dialog can start a new Goal');
});

test('pause or Resume elsewhere invalidates an editor instead of changing execution as a side effect',async t=>{
  const {view}=fixture(t),posts=[];
  let goal=savedGoal({id:'goal-pause-race',generation:3,status:'paused',objective:'Paused work'});
  const controls=createGoalControls({view,
    api:async(_route,method,body)=>{if(method==='GET')return {goal};posts.push(body);return {goal};},
    getContext:()=>({runId:'run-one'})});
  t.after(()=>controls.destroy());controls.update({conversationId:'one'});await tick();
  await view.goalEdit.dispatch('click');
  view.goalInput.value='Rewritten objective';
  goal={...goal,status:'active',revision:goal.revision+1};
  controls.handleEvent({type:'goal.updated',data:{conversationId:'one',goal}});
  assert.equal(view.goalSave.disabled,true);
  await view.goalForm.dispatch('submit');
  assert.equal(posts.length,0);
});

test('read-only interruption clears its explanation when editing is restored',async t=>{
  const {view}=fixture(t),starts=[];
  const controls=createGoalControls({view,api:()=>assert.fail('No saved conversation'),
    getContext:()=>({draft:'Preserve this note'}),
    onStart:async(goal)=>{starts.push(goal);return {run:{id:'first'}};}});
  t.after(()=>controls.destroy());
  await view.goalToggle.dispatch('click');
  controls.update({conversationId:'new',readonly:true});
  assert.equal(view.goalSave.disabled,true);
  assert.match(view.goalError.textContent,/read-only/);
  controls.update({conversationId:'new',readonly:false});
  assert.equal(view.goalSave.disabled,false);
  assert.equal(view.goalError.hidden,true);
  assert.equal(view.goalInput.value,'Preserve this note');
  await view.goalForm.dispatch('submit');
  assert.equal(starts.length,1);
});

test('opening an editor and switching conversations never submits the old draft',async t=>{
  const {view}=fixture(t),posts=[];
  let goal=savedGoal({id:'old-goal',generation:1});
  const controls=createGoalControls({view,api:async(_route,method,body)=>{
    if(method==='GET')return {goal};posts.push(body);return {goal};
  },getContext:()=>({runId:'run-one'}),onStart:()=>assert.fail('No new Goal')});
  t.after(()=>controls.destroy());controls.update({conversationId:'one'});await tick();
  await view.goalEdit.dispatch('click');
  view.goalInput.value='Stale old-chat draft';
  controls.update({conversationId:'two'});await tick();
  assert.equal(view.goalDialog.open,false);
  await view.goalForm.dispatch('submit');
  assert.equal(posts.length,0);
});

test('goal lifecycle is distinct from an actually running turn',()=>{
  assert.equal(goalPresentation(savedGoal()).label,'Ready to continue');
  assert.equal(goalPresentation(savedGoal(),{running:true}).label,'Running');
  assert.equal(goalPresentation(savedGoal({status:'paused'})).label,'Paused');
  assert.equal(goalPresentation(savedGoal({status:'paused'}),{running:true}).label,'Pausing after this turn');
  assert.equal(goalPresentation(savedGoal({status:'completed'}),{running:true}).label,'Completed');
  assert.equal(goalPresentation(savedGoal()).progress,'2 turns · No turn limit');
  assert.equal(goalPresentation(savedGoal({maxTurns:8})).progress,'2 turns / 8');
  assert.equal(goalPresentation(savedGoal({status:'budget_exhausted'})).canResume,true);
  assert.equal(goalPresentation(savedGoal({status:'interrupted'})).canResume,true);
  assert.equal(goalPresentation(savedGoal({status:'interrupted'})).label,'Interrupted');
  assert.equal(goalPresentation(savedGoal({running:false}),{running:true}).label,'Ready to continue');
  assert.equal(goalPresentation(null),null);
});

test('goal edits and controls use one revision-checked conversation endpoint',async()=>{
  const calls=[],api=async(route,method,body)=>{calls.push({route,method,body});return{goal:savedGoal({revision:3,status:'paused'})};};
  await updateConversationGoal({api,conversationId:'chat/one',goal:savedGoal(),action:'pause',executionOptions:{model:'different-model'}});
  assert.equal(calls.length,1);assert.equal(calls[0].route,'/api/conversations/chat%2Fone/goal');
  assert.equal(calls[0].body.expectedRevision,2);assert.equal(calls[0].body.model,undefined);
  assert.match(calls[0].body.requestId,/^goal_/);
  await updateConversationGoal({api,conversationId:'chat/one',goal:savedGoal(),action:'set',objective:' Next outcome ',maxTurns:null,executionOptions:{model:'chosen-model'}});
  assert.equal(calls[1].body.objective,'Next outcome');assert.equal(calls[1].body.maxTurns,null);
  assert.equal(calls[1].body.model,'chosen-model');
  await assert.rejects(updateConversationGoal({api,conversationId:'new',action:'set',objective:'Go'}),/Start a conversation/);
  await assert.rejects(updateConversationGoal({api,conversationId:'one',action:'set',objective:'Go',maxTurns:Number.MAX_SAFE_INTEGER+1}),/positive whole/);
  await assert.rejects(updateConversationGoal({api,conversationId:'one',action:'set',objective:'Go',maxTurns:0}),/positive whole/);
});

test('a new Goal is admitted with the initial run, with no attach-after-start race',async()=>{
  const calls=[],goal={objective:'Make every test pass',maxTurns:null,completionMode:'manual',completionCriteria:['All requested checks have an observed result.']};
  const result=await submitChat({api:async(route,method,body)=>{calls.push({route,body});return route==='/api/workflows'?body:{run:{id:'first',taskId:'first',status:'running'}};},
    runs:[],task:goal.objective,goal,model:'fixture',cwd:'C:\\fixture',planningMode:'off'});
  assert.deepEqual(calls.map(c=>c.route),['/api/workflows','/api/runs']);
  assert.deepEqual(calls[1].body.input.goal,goal);assert.notEqual(calls[1].body.input.goal,goal);
  assert.equal(result.run.id,'first');
  calls[1].body.input.goal.objective='Changed copy';
  assert.equal(goal.objective,'Make every test pass');
});

test('switching conversations discards late reads and preserves the exact owner',async t=>{
  const {view}=fixture(t),first=deferred(),second=deferred(),calls=[];
  let context={runId:'run-two'};
  const controls=createGoalControls({view,api:route=>{calls.push(route);return route.includes('/one/')?first.promise:second.promise;},getContext:()=>context,onStart:()=>{}});
  t.after(()=>controls.destroy());
  controls.update({conversationId:'one'});controls.update({conversationId:'two'});
  second.resolve({goal:savedGoal({id:'goal-two',objective:'Only this conversation',currentRunId:'run-two'})});await tick();
  first.resolve({goal:savedGoal({objective:'Stale first conversation'})});await tick();
  assert.equal(view.goalObjective.textContent,'Only this conversation');
  assert.equal(calls.length,2);
  controls.handleEvent({type:'goal.updated',data:{conversationId:'one',goal:savedGoal({revision:99})}});
  assert.equal(view.goalObjective.textContent,'Only this conversation');
  controls.update({conversationId:'new'});assert.equal(view.goalCard.hidden,true);
});

test('pause results invalidate an in-flight read and never start another run',async t=>{
  const {view}=fixture(t),read=deferred(),calls=[],followed=[];
  const controls=createGoalControls({view,api:async(route,method,body)=>{
    if(method==='GET')return read.promise;
    calls.push(body);return{goal:savedGoal({status:'paused',revision:4,lastReason:'Paused by user.'})};
  },getContext:()=>({runId:'run-one'}),onStart:()=>assert.fail('must not start'),onResult:result=>followed.push(result)});
  t.after(()=>controls.destroy());
  controls.update({conversationId:'one'});
  controls.handleEvent({type:'goal.updated',data:{conversationId:'one',goal:savedGoal({revision:3})}});
  await controls.command({action:'pause'});
  read.resolve({goal:savedGoal({status:'active',revision:2})});await tick();
  assert.equal(calls.length,1);assert.equal(calls[0].action,'pause');assert.equal(calls[0].expectedRevision,3);
  assert.equal(view.goalStatus.textContent,'Paused');assert.equal(view.goalPause.hidden,true);assert.equal(view.goalResume.hidden,false);
  assert.equal(followed.length,1);assert.equal(followed[0].run,undefined);
});

test('goal events follow a new run in the same conversation and ignore stale revisions',async t=>{
  const {view}=fixture(t),followed=[];
  const controls=createGoalControls({view,api:async()=>({goal:null}),getContext:()=>({runId:'run-one'}),onStart:()=>{},
    onResult:(result,owner)=>followed.push({result,owner})});
  t.after(()=>controls.destroy());controls.update({conversationId:'one'});await tick();
  controls.handleEvent({type:'goal.updated',data:{conversationId:'one',goal:savedGoal({revision:4,currentRunId:'run-two',running:true})}});
  assert.equal(followed.length,1);assert.equal(followed[0].owner,'one');assert.equal(followed[0].result.run.id,'run-two');
  assert.equal(view.goalStatus.textContent,'Running');
  controls.handleEvent({type:'goal.updated',data:{conversationId:'one',goal:savedGoal({revision:2,objective:'old'})}});
  assert.equal(view.goalObjective.textContent,savedGoal().objective);assert.equal(followed.length,1);
});

test('successive checkpoints share a pending transcript read while new runs and owner changes can follow immediately',async t=>{
  const {view}=fixture(t),reads=[],errors=[];
  let displayed='previous';
  const controls=createGoalControls({view,api:async()=>({goal:null}),getContext:()=>({runId:displayed}),
    onResult(result,owner){
      const pending=Promise.withResolvers();reads.push({owner,id:result.run.id,...pending});return pending.promise;
    },onError:error=>errors.push(error.message)});
  t.after(()=>controls.destroy());
  const checkpoint=(owner,id,revision)=>controls.handleEvent({type:'goal.updated',
    data:{conversationId:owner,goal:savedGoal({currentRunId:id,revision})}});
  controls.update({conversationId:'one'});await tick();
  checkpoint('one','a',3);checkpoint('one','a',4);checkpoint('one','b',5);
  reads[0].resolve();await tick();
  checkpoint('one','b',6);
  assert.deepEqual(reads.map(row=>row.id),['a','b']);
  controls.update({conversationId:'two'});await tick();
  checkpoint('two','c',7);
  controls.update({conversationId:'one'});await tick();
  checkpoint('one','b',8);
  reads[1].reject(Error('superseded'));reads[2].resolve();await tick();
  checkpoint('one','b',9);
  assert.deepEqual(reads.map(row=>[row.owner,row.id]),[['one','a'],['one','b'],['two','c'],['one','b']]);
  assert.deepEqual(errors,[]);
  reads[3].reject(Error('read failed'));await tick();
  assert.deepEqual(errors,['read failed']);
  checkpoint('one','b',10);
  assert.equal(reads.length,5,'the next checkpoint retries a failed read');
  displayed='b';reads[4].resolve();await tick();
  checkpoint('one','b',11);
  assert.equal(reads.length,5,'the displayed turn is current');
});

test('the Goal editor starts one new goal and keeps unrelated composer text',async t=>{
  const {view}=fixture(t),starts=[];
  const controls=createGoalControls({view,api:()=>assert.fail('new goal uses initial run'),getContext:()=>({draft:'Unsent draft'}),
    onStart:async(goal,options)=>{starts.push({goal,options});return{run:{id:'created'}};}});
  t.after(()=>controls.destroy());
  await view.goalToggle.dispatch('click');
  assert.equal(view.goalDialog.open,true);assert.equal(view.goalInput.value,'Unsent draft');
  view.goalInput.value='Deliver the full feature';view.goalLimit.value='';
  await view.goalForm.dispatch('submit');
  assert.equal(starts.length,1);assert.deepEqual(starts[0],{goal:{objective:'Deliver the full feature',maxTurns:null,completionMode:'objective',completionCriteria:[]},options:{consumeDraft:false}});
  assert.equal(view.goalDialog.open,false);
  await controls.command({action:'set',objective:'Finish the task'});
  assert.equal(starts.length,2);assert.equal(starts[1].options.consumeDraft,true);
});

test('editing a paused goal preserves its lifecycle; invalid limits never reach the server',async t=>{
  const {view}=fixture(t),posts=[];
  const goal=savedGoal({status:'paused',maxTurns:12});
  const controls=createGoalControls({view,api:async(route,method,body)=>{if(method==='GET')return{goal};posts.push(body);return{goal:{...goal,...body,revision:3}};},
    getContext:()=>({runId:'run-one'}),onStart:()=>assert.fail('existing goal must not create a new chat')});
  t.after(()=>controls.destroy());controls.update({conversationId:'one'});await tick();
  await view.goalEdit.dispatch('click');view.goalInput.value='Revised outcome';view.goalLimit.value='2.5';
  await view.goalForm.dispatch('submit');assert.equal(posts.length,0);assert.equal(view.goalError.hidden,false);
  view.goalLimit.value='9007199254740992';await view.goalForm.dispatch('submit');
  assert.equal(posts.length,0,'Unsafe numeric limits must be rejected before an API request');
  assert.equal(view.goalError.hidden,false);
  view.goalLimit.value='9';await view.goalForm.dispatch('submit');
  assert.equal(posts.length,1);assert.equal(posts[0].action,'update');assert.equal(posts[0].maxTurns,9);
  assert.equal(view.goalStatus.textContent,'Paused');assert.equal(view.goalDialog.open,false);
  controls.update({conversationId:'one',readonly:true});assert.equal(view.goalToggle.disabled,true);assert.equal(view.goalResume.disabled,true);
});


test('sidebar and header do not call an unfinished standing goal Finished',t=>{
  const {view}=fixture(t),run={id:'run-one',status:'completed',settled:true,createdAt:'2026-11-12T00:00:00Z'};
  for(const [status,label]of [['active','Goal ready'],['paused','Goal paused'],['completed','Goal completed'],['interrupted','Goal interrupted'],['waiting','Goal waiting'],['budget_exhausted','Goal turn limit reached']]){
    const goal=savedGoal({status,running:false});
    assert.equal(conversationGoalStatus(goal,run),label);
    assert.equal(chatHeaderStatus(run,goal),label);
    paintIndex(view,[{...run,taskId:'one',title:'One standing goal',goal}],'one',()=>{});
    assert.match(view.list.querySelector('.next-conversation-meta').textContent,new RegExp(label));
  }
  assert.equal(conversationGoalStatus(savedGoal({running:true}),run),'Running');
  assert.equal(conversationGoalStatus(savedGoal({running:false,runStatus:'queued'}),run),'Goal queued');
  assert.equal(conversationGoalStatus(savedGoal({running:false}),{...run,status:'running',settled:false}),'Goal ready','explicit host running=false wins over stale run state');
  assert.equal(conversationGoalStatus(null,run),null);
});

test('chat reader retains only compact goal metadata across worker projection',()=>{
  const goal={...savedGoal({running:false,runStatus:'completed'}),evidence:['large record'],privateWorkerData:{detail:'not needed in sidebar'}};
  const projected=projectFamily({rootId:'one',goal,runs:[]});
  assert.deepEqual(projected.goal,projectConversationGoal(goal));
  assert.equal(projected.goal.status,'active');
  assert.equal(projected.goal.objective,undefined);assert.equal(projected.goal.evidence,undefined);assert.equal(projected.goal.privateWorkerData,undefined);
  assert.equal(projectFamily({rootId:'one',runs:[]}).goal,undefined);
});
test('actual pause shows pending settlement and disables Resume',()=>{
 const p=goalPresentation(savedGoal({status:'paused',running:false,pauseRequest:{status:'pausing',settled:false}}));
 assert.equal(p.label,'Pausing current execution');assert.equal(p.canResume,false);
 assert.equal(goalPresentation(savedGoal({status:'paused',running:false,pauseRequest:{status:'paused',settled:true}})).canResume,true);
});

test('Pause and Resume send exact intent snapshots without retrying uncertain failures',async()=>{
 const goal=savedGoal({generation:4,running:true});
 for(const action of ['pause','resume']){
  const calls=[];await updateConversationGoal({api:async(...args)=>{calls.push(args);return {goal};},conversationId:'conversation',goal,action});
  assert.equal(calls.length,1);assert.deepEqual(calls[0][2].expectedControl,{goalId:goal.id,generation:4,status:goal.status,runId:goal.currentRunId});
 }
 let attempts=0;await assert.rejects(updateConversationGoal({api:async()=>{attempts++;throw Error('transport uncertain');},conversationId:'conversation',goal,action:'pause'}),/transport uncertain/);assert.equal(attempts,1);
});

test('real control conflicts refresh visible state but never replay the mutation',async t=>{
 const {view}=fixture(t);let reads=0,posts=0,errors=0;
 const controls=createGoalControls({view,api:async(route,method)=>{
  if(method==='GET')return {goal:savedGoal({generation:reads+1,revision:++reads,status:reads===1?'active':'paused',objective:reads===1?'Old intent':'New user intent'})};
  posts++;throw Object.assign(Error('Goal changed'),{code:'GOAL_REVISION_CONFLICT'});
 },getContext:()=>({runId:'run-one'}),onStart:()=>assert.fail('must not start'),onError:()=>errors++});
 t.after(()=>controls.destroy());controls.update({conversationId:'one'});await tick();
 await assert.rejects(controls.command({action:'pause'}),/Goal changed/);
 assert.equal(posts,1);assert.equal(reads,2);assert.equal(errors,1);assert.equal(view.goalObjective.textContent,'New user intent');
});

test('Goal form separates optional criteria from the objective and sends the selected stopping mode',async t=>{
  const {view}=fixture(t),starts=[];
  const controls=createGoalControls({view,api:()=>assert.fail('No saved Goal API for a new chat'),
    getContext:()=>({draft:'Research useful capabilities.'}),
    onStart:async(goal,options)=>{starts.push({goal,options});return {run:{id:'new-goal'}};}});
  t.after(()=>controls.destroy());
  await view.goalToggle.dispatch('click');
  assert.equal(view.goalCompletionMode.value,'objective');
  assert.equal(view.goalCriteriaInput.value,'');
  assert.equal(view.goalCriteriaInput.getAttribute('required'),null,'Criteria remain optional');
  assert.equal(view.goalCriteriaInput.getAttribute('aria-describedby'),'next-chat-goal-criteria-help');
  view.goalCriteriaInput.value='  Investigate promising additions.\r\n\r\nReport every saved change.  ';
  view.goalCompletionMode.value='manual';await view.goalCompletionMode.dispatch('change');
  assert.match(view.goalCriteriaInput.value,/Investigate promising additions/,'Changing stopping mode preserves the criteria draft');
  assert.equal(starts.length,0,'Changing criteria or mode does not start a Goal');
  await view.goalForm.dispatch('submit');
  assert.deepEqual(starts,[{goal:{objective:'Research useful capabilities.',maxTurns:null,completionMode:'manual',
    completionCriteria:['Investigate promising additions.','Report every saved change.']},options:{consumeDraft:false}}]);
  assert.equal(view.goalDialog.open,false);
});

test('saved criteria and stopping mode reopen, update and explicitly clear in the same Goal',async t=>{
  const {view}=fixture(t),posts=[];
  let goal=savedGoal({status:'paused',completionMode:'manual',completionCriteria:['Compare the alternatives.','Save the findings.']});
  const controls=createGoalControls({view,api:async(_route,method,body)=>{
    if(method==='GET')return {goal};
    posts.push(body);goal={...goal,...body,revision:goal.revision+1};return {goal};
  },getContext:()=>({runId:'run-one'}),onStart:()=>assert.fail('Editing stays in this chat')});
  t.after(()=>controls.destroy());controls.update({conversationId:'one'});await tick();
  assert.match(view.goalFinishMode.textContent,/until you stop it or a limit/);
  assert.deepEqual(view.goalCriteriaList.children.map(item=>item.textContent),goal.completionCriteria);
  await view.goalEdit.dispatch('click');
  assert.equal(view.goalCompletionMode.value,'manual');
  assert.equal(view.goalCriteriaInput.value,'Compare the alternatives.\nSave the findings.');
  view.goalCompletionMode.value='objective';await view.goalCompletionMode.dispatch('change');
  assert.equal(view.goalCriteriaInput.value,'Compare the alternatives.\nSave the findings.');
  await view.goalForm.dispatch('submit');
  assert.equal(posts[0].action,'update');assert.equal(posts[0].completionMode,'objective');
  assert.deepEqual(posts[0].completionCriteria,['Compare the alternatives.','Save the findings.']);
  assert.equal(view.goalStatus.textContent,'Paused');
  await view.goalEdit.dispatch('click');
  assert.equal(view.goalCompletionMode.value,'objective');
  view.goalCriteriaInput.value=' \n ';
  await view.goalForm.dispatch('submit');
  assert.deepEqual(posts[1].completionCriteria,[],'An explicit empty field clears saved criteria');
  assert.equal(view.goalCriteriaSummary.hidden,true);
  await view.goalEdit.dispatch('click');
  assert.equal(view.goalCriteriaInput.value,'');
});

for(const changed of [{completionMode:'manual'},{completionCriteria:['A newer completion requirement.']}]){
  test('a concurrent completion-policy edit invalidates the open Goal editor: '+Object.keys(changed)[0],async t=>{
    const {view}=fixture(t),posts=[];
    let goal=savedGoal({status:'paused',completionMode:'objective',completionCriteria:['Original requirement.']});
    const controls=createGoalControls({view,api:async(_route,method,body)=>{
      if(method==='GET')return {goal};posts.push(body);return {goal};
    },getContext:()=>({runId:'run-one'})});
    t.after(()=>controls.destroy());controls.update({conversationId:'one'});await tick();
    await view.goalEdit.dispatch('click');view.goalCriteriaInput.value='Unsaved criterion.';
    goal={...goal,revision:3,lastReason:'Ordinary progress only.'};
    controls.handleEvent({type:'goal.updated',data:{conversationId:'one',goal}});
    assert.equal(view.goalSave.disabled,false,'Progress does not discard the criteria draft');
    goal={...goal,...changed,revision:4};
    controls.handleEvent({type:'goal.updated',data:{conversationId:'one',goal}});
    assert.equal(view.goalSave.disabled,true);
    assert.equal(view.goalCompletionMode.disabled,true);
    assert.equal(view.goalCriteriaInput.value,'Unsaved criterion.');
    assert.match(view.goalError.textContent,/changed while you were editing/);
    await view.goalForm.dispatch('submit');assert.equal(posts.length,0);
  });
}

test('criteria fields respect read-only and in-flight-save states without losing the draft',async t=>{
  const {view}=fixture(t),pending=deferred(),posts=[];
  let goal=savedGoal({status:'paused',completionMode:'objective',completionCriteria:[]});
  const controls=createGoalControls({view,api:async(_route,method,body)=>{
    if(method==='GET')return {goal};posts.push(body);return pending.promise;
  },getContext:()=>({runId:'run-one'})});
  t.after(()=>controls.destroy());controls.update({conversationId:'one'});await tick();
  await view.goalEdit.dispatch('click');view.goalCriteriaInput.value='Save the final artifact.';
  controls.update({conversationId:'one',readonly:true});
  assert.equal(view.goalCriteriaInput.readOnly,true);assert.equal(view.goalCompletionMode.disabled,true);
  await view.goalForm.dispatch('submit');assert.equal(posts.length,0);
  controls.update({conversationId:'one',readonly:false});
  assert.equal(view.goalCriteriaInput.readOnly,false);assert.equal(view.goalCompletionMode.disabled,false);
  const saving=view.goalForm.dispatch('submit');await tick();
  assert.equal(posts.length,1);assert.equal(view.goalCriteriaInput.readOnly,true);
  assert.equal(view.goalCompletionMode.disabled,true);assert.equal(view.goalSave.disabled,true);
  assert.equal(view.goalCriteriaInput.value,'Save the final artifact.');
  goal={...goal,...posts[0],revision:3};pending.resolve({goal});await saving;
  assert.equal(view.goalDialog.open,false);assert.equal(view.goalCriteriaInput.readOnly,false);
});

test('Goal completion details expose rationale and criterion evidence as plain text',async t=>{
  const {view}=fixture(t);
  const goal=savedGoal({status:'completed',completionMode:'objective',completionCriteria:['Compare <script>options</script>.'],
    completionChecklist:[{id:'criterion-a',text:'Compare <script>options</script>.'}],
    completionEvidence:{scopeRationale:'The requested comparison covers all supplied options.',
      criteriaEvidence:[{criterionId:'criterion-a',evidence:'Saved the comparison in <img src=x onerror=alert(1)>report.txt.'}]}});
  const controls=createGoalControls({view,api:async()=>({goal}),getContext:()=>({runId:'run-one'})});
  t.after(()=>controls.destroy());controls.update({conversationId:'one'});await tick();
  assert.equal(view.goalCompletionReport.hidden,false);
  assert.equal(view.goalCompletionRationale.textContent,goal.completionEvidence.scopeRationale);
  assert.match(view.goalCompletionProof.textContent,/Compare <script>options<\/script>/);
  assert.match(view.goalCompletionProof.textContent,/<img src=x/);
  assert.equal(view.goalCompletionProof.querySelector('img'),null);
  assert.equal(view.goalCriteriaList.querySelector('script'),null);
  controls.handleEvent({type:'goal.updated',data:{conversationId:'one',goal:{...goal,status:'active',revision:3,completionEvidence:null}}});
  assert.equal(view.goalCompletionReport.hidden,true,'An old report is not shown as current evidence for reopened work');
});

test('Goal requests distinguish omitted settings from explicit clearing and reject invalid values',async()=>{
  const calls=[],api=async(_route,_method,body)=>{calls.push(body);return {goal:savedGoal()};};
  const args={api,conversationId:'one',goal:savedGoal(),action:'update',objective:'Continue the same work.'};
  await updateConversationGoal(args);
  assert.equal(Object.hasOwn(calls[0],'completionMode'),false);
  assert.equal(Object.hasOwn(calls[0],'completionCriteria'),false);
  await updateConversationGoal({...args,completionMode:'manual',completionCriteria:[]});
  assert.equal(calls[1].completionMode,'manual');assert.deepEqual(calls[1].completionCriteria,[]);
  await assert.rejects(updateConversationGoal({...args,completionMode:'guess'}),/Choose when/);
  await assert.rejects(updateConversationGoal({...args,completionCriteria:'A paragraph'}),/each completion criterion/);
  await assert.rejects(updateConversationGoal({...args,completionCriteria:[' ']}),/each completion criterion/);
  assert.equal(calls.length,2,'Invalid settings never reach the server');
});

test('an unknown saved stopping mode is visible as a form error instead of silently allowing completion',async t=>{
  const {view}=fixture(t),posts=[];
  const goal=savedGoal({status:'paused',completionMode:'unrecognized',completionCriteria:[]});
  const controls=createGoalControls({view,api:async(_route,method,body)=>{
    if(method==='GET')return {goal};posts.push(body);return {goal};
  },getContext:()=>({runId:'run-one'})});
  t.after(()=>controls.destroy());controls.update({conversationId:'one'});await tick();
  await view.goalEdit.dispatch('click');await view.goalForm.dispatch('submit');
  assert.equal(posts.length,0);assert.match(view.goalError.textContent,/Choose when/);
  assert.equal(view.goalDialog.open,true);
});
