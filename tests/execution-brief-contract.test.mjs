import test from 'node:test';
import assert from 'node:assert/strict';
import { projectExecutionSkill } from '../lib/execution-skill-brief.mjs';
import { skillApplicability } from '../lib/skills-catalog.mjs';
import { BROWSER_TOOL, createBrowserToolHandler } from '../lib/browser.mjs';
import { WORKSPACE_TOOL } from '../lib/workspace-tools.mjs';
import { FIND_FILES_TOOL } from '../lib/file-search-contract.mjs';
import {NATIVE_BROWSER_CLEANUP_PROTOCOL} from '../lib/browser-cleanup-policy.mjs';
import { normalizePlanningOntology } from '../public/planning-module-policy.mjs';

const skill=(id,content='# Method\n\nOwner context and examples.')=>({id,content,title:'Method',source:'user',revision:4});

test('on-demand skill previews derive from effective content and preserve explicit full revisions',()=>{
  const intro = 'Owner-specific context. '.repeat(3000) + 'END_OF_LONG_INTRO';
  const long = skill('library-job-search', '# Job Search\n\n' + intro + '\n\nDetailed owner procedure.');
  const projected=projectExecutionSkill(long);
  assert.equal(projected.mode,'brief');
  const { description } = skillApplicability(long.content, long);
  assert.ok(projected.text.includes(description), 'The brief should contain the effective catalog description.');
  const descriptionOnly = projectExecutionSkill({ ...long, content: description });
  assert.equal(projected.text, descriptionOnly.text, 'The unabridged method adds nothing to its metadata preview.');
  assert.match(projected.text,/Owner-specific context/);
  assert.doesNotMatch(projected.text,/actual duties and transferable skills/,'obsolete ID-specific instructions cannot override owner edits');
  assert.match(projected.text,/relay_skills/);
  const argumentsJson = projected.text.match(/\{[^{}]*\}/)?.[0];
  assert.ok(argumentsJson, 'The brief should supply the arguments for reading the full skill.');
  assert.deepEqual(JSON.parse(argumentsJson), { action: 'read', id: long.id });
  assert.doesNotMatch(projected.text, /END_OF_LONG_INTRO|Detailed owner procedure/);
  const explicit=projectExecutionSkill(long,{explicit:true});
  assert.equal(explicit.mode,'full');
  assert.equal(explicit.text,long.content,'an explicit read or method selection never loses owner content');
});

test('generic optional skill previews use metadata rather than unbounded prose',()=>{
  const user=skill('library-specialized-method','---\ndescription: Evaluate source documents once and verify actual outcomes.\n---\n# Method\n\n'+'Unrelated examples.\n'.repeat(1000));
  const brief=projectExecutionSkill(user);
  assert.equal(brief.mode,'brief');
  assert.match(brief.text,/Evaluate source documents once/);
  assert.ok(brief.text.includes(skillApplicability(user.content, user).description));
  assert.doesNotMatch(brief.text, /Unrelated examples/);
});

test('time management stays optional by default',()=>{
  assert.equal(normalizePlanningOntology().modules.time_management,false);
});

test('the native browser tool advertises its cleanup protocol exactly once',()=>{
  assert.equal(BROWSER_TOOL.description.split(NATIVE_BROWSER_CLEANUP_PROTOCOL).length-1,1);
});

test('workspace guidance names supported file and command actions and the separate filename finder',()=>{
  const actions=WORKSPACE_TOOL.inputSchema.properties.action.enum;
  const words=new Set(WORKSPACE_TOOL.description.toLowerCase().match(/[a-z_]+/g));
  for(const action of ['read','search','run','run_js']){
    assert.ok(actions.includes(action),action+' must be available in the workspace schema');
    assert.ok(words.has(action),action+' must be discoverable in the workspace description');
  }
  assert.ok(words.has(FIND_FILES_TOOL.name),'filename discovery must point to the available finder');
});

test('missing browser tab is a definite pre-dispatch failure with a recovery call, not an unknown site error',async()=>{
  const dispatched=[];
  const browser={status:()=>({available:true,contained:true,tabs:[],folders:[],activeTab:null,browsers:{relay:{available:true,contained:true,tabs:[]}}}),
    perform:async({action})=>{dispatched.push(action);assert.equal(action,'tabs');return {tabs:[]};}};
  const handler=createBrowserToolHandler({browser,owner:{taskId:'task',runId:'run',nodeId:'agent'}});
  const result=await handler({name:'relay_browser',arguments:{action:'snapshot',browser:'relay',tabId:'missing'}});
  assert.equal(result.success,false);
  assert.equal(result.code,'BROWSER_TAB_NOT_FOUND');
  assert.equal(result.actionDispatched,false);
  assert.deepEqual(dispatched,[]);
  const details=JSON.parse(result.contentItems[0].text);
  assert.equal(details.actionDispatched,false);
  assert.deepEqual(details.recovery.nextCall,{action:'tabs',browser:'relay'});
  assert.equal(details.recovery.replayOriginal,false);
  assert.match(details.recovery.nextStep,/current task-owned tab/);
  assert.ok(BROWSER_TOOL.description.includes(result.code),'the tool identifies its missing-tab error');
  assert.ok(BROWSER_TOOL.inputSchema.properties.action.enum.includes(details.recovery.nextCall.action));
  const recovered=await handler({name:BROWSER_TOOL.name,arguments:details.recovery.nextCall});
  assert.equal(recovered.success,true);
  assert.deepEqual(dispatched,['tabs']);
});
