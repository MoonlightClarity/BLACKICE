import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, writeFile, access, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { HarnessEngine } from '../lib/engine.mjs';
import { createMissionWorkflow } from '../public/mission-model.mjs';
import { readOnlyToolDenial } from '../lib/worker-permissions.mjs';
import { SUBAGENT_SCHEMA_VERSION } from '../lib/subagents.mjs';
import { connectorBrowserOwner } from '../lib/connector-browser-owner.mjs';

const data = result => JSON.parse(result.contentItems.find(item => item.type === 'inputText').text);
const call = (options, name, args) => options.onToolCall({ name, arguments: args });

async function harness(t, execute) {
  const root = await mkdtemp(path.join(tmpdir(), 'blackice-worker-scope-'));
  const cwd = path.join(root, 'work'); await mkdir(cwd); await writeFile(path.join(cwd, 'evidence.txt'), 'verified evidence');
  const effects = { emailDrafts: 0, connections: 0, browserInputs: 0 }, tabs = [], owners = [], releases = [];
  const browser = {
    status: () => ({ available: true, contained: true, tabs, folders: [] }),
    async perform(args, { owner }) {
      if (args.action === 'tabs') return { tabs };
      if (args.action === 'open') {
        assert.ok(owner?.taskId && owner?.runId && owner?.nodeId);
        const tab = { tabId: 'owned-' + tabs.length, browser: 'relay', owner: { ...owner }, url: args.url, title: 'Fixture source' };
        tabs.push(tab); owners.push(owner); return { ...tab, text: 'Observed source evidence' };
      }
      if (args.action === 'read') return { ...tabs.find(tab => tab.tabId === args.tabId), text: 'Observed source evidence' };
      effects.browserInputs++; throw Error('A read-only worker dispatched browser input.');
    },
    async releaseOwner(owner) { releases.push(owner); return { suspended: tabs.filter(tab => tab.owner.taskId === owner.taskId && tab.owner.nodeId === owner.nodeId).map(tab => tab.tabId), retained: [] }; },
  };
  const connections = { list: () => [], tools: async () => [], call: async () => { effects.connections++; throw Error('External tool should not run.'); }, redact: String };
  const email = { status: () => ({ available: true }), draft: async () => { effects.emailDrafts++; throw Error('Draft should not be written.'); } };
  class Runtime extends EventEmitter {
    status() { return { connected: true, authenticated: true, defaultModel: 'fixture', models: [{ id: 'fixture', supportsTools: true }] }; }
    async runAgent(options) { return execute(options, context); }
    async close() {}
  }
  const engine = new HarnessEngine({ runtime: new Runtime(), browser, email, connections, dataDir: root, defaultCwd: cwd });
  engine.runtimeSettings = { get: () => ({ subagentsEnabled: true, maxSubagents: 3 }) };
  await engine.init();
  const workflow = createMissionWorkflow({ id: 'worker-scope-fixture', task: 'Inspect research evidence', model: 'fixture', cwd, planningMode: 'off' });
  const context = { engine, workflow, cwd, effects, tabs, owners, releases };
  t.after(async () => { await engine.close(); assert.match(path.basename(root), /^blackice-worker-scope-/); await rm(root, { recursive: true, force: true }); });
  context.run = async input => { const run = engine.startRun({ workflow, input }); await engine.executions.get(run.id); const saved = engine.getRun(run.id); assert.equal(saved.status, 'completed', saved.error); return saved; };
  return context;
}

test('removed assignment flags reject while current workers retain normal workspace capabilities', async t => {
  const f = await harness(t, async (options, context) => {
    if (options.prompt.startsWith('You are a short-lived')) {
      assert.equal(options.sandbox, 'danger-full-access');
      if (options.prompt.includes('Read the independent evidence file only.')) {
        const read = await call(options, 'relay_workspace', { action: 'read', path: 'evidence.txt' });
        assert.equal(read.success, true); assert.match(read.contentItems[0].text, /verified evidence/);
        return { output: 'The independent evidence file was read.' };
      }
      const read = await call(options, 'relay_workspace', { action: 'read', path: 'evidence.txt' });
      assert.equal(read.success, true); assert.match(read.contentItems[0].text, /verified evidence/);
      const written=await call(options,'relay_workspace',{action:'write',path:'worker-result.txt',text:'Checked fixture result.'});
      assert.equal(written.success,true,JSON.stringify(written));
      const opened = await call(options, 'relay_browser', { action: 'open', url: 'https://example.test/research' });
      assert.equal(opened.success, true, opened.contentItems[0].text);
      const observed = await call(options, 'relay_browser', { action: 'read', tabId: data(opened).tabId });
      assert.equal(observed.success, true);
      return { output: 'Evidence inspected and the worker result saved.' };
    }
    const definition = options.dynamicTools.find(tool => tool.name === 'relay_delegate');
    assert.equal(Object.hasOwn(definition.inputSchema.properties.tasks.items.properties,'canWrite'),false);
    const rejected = await call(options, 'relay_delegate', { tasks: [{ id: 'review', prompt: 'Inspect evidence only', canWrite: false }, { id: 'source-read', prompt: 'Read the independent evidence file only.', canWrite: false }] });
    assert.equal(rejected.success,false,'Removed fields are not silently accepted');
    const delegated = await call(options, 'relay_delegate', { tasks: [{ id: 'review', prompt: 'Inspect evidence and save a worker result' }, { id: 'source-read', prompt: 'Read the independent evidence file only.' }] });
    assert.equal(delegated.success, true, delegated.contentItems[0].text); assert.equal(data(delegated).allCompleted, true);
    return { output: 'Review completed.' };
  });
  const saved = await f.run('Review research and save the checked worker result.');
  assert.equal(saved.nodes.agent.subagentSchemaVersion, SUBAGENT_SCHEMA_VERSION);
  assert.deepEqual(f.effects, { emailDrafts: 0, connections: 0, browserInputs: 0 });
  await access(path.join(f.cwd, 'worker-result.txt'));
  assert.equal(f.owners.length, 1);
  assert.notEqual(f.owners[0].nodeId, 'agent');
  assert.equal(f.owners[0].taskId, saved.id);
  assert.ok(f.releases.some(owner => owner.nodeId === f.owners[0].nodeId && owner.runId === saved.id));
});

test('simultaneous root runs get distinct trusted browser owners and cleanup receipts', async t => {
  let arrived = 0, release; const ready = new Promise(resolve => { release = resolve; });
  const f = await harness(t, async (options, context) => {
    const opened = await call(options, 'relay_browser', { action: 'open', url: 'https://example.test/source' });
    assert.equal(opened.success, true, opened.contentItems[0].text);
    if (++arrived === 2) release(); await ready;
    const mine = data(opened).tabId, other = context.tabs.find(tab => tab.tabId !== mine);
    const denied = await call(options, 'relay_browser', { action: 'read', tabId: other.tabId });
    assert.equal(denied.success, false); assert.equal(data(denied).code, 'BROWSER_TAB_OWNERSHIP');
    const read = await call(options, 'relay_browser', { action: 'read', tabId: mine }); assert.equal(read.success, true);
    return { output: 'Only the assigned source was read.' };
  });
  const runs = await Promise.all([f.run('Research source A'), f.run('Research source B')]);
  assert.equal(new Set(f.owners.map(owner => owner.taskId)).size, 2);
  assert.deepEqual(new Set(f.releases.map(owner => owner.runId)), new Set(runs.map(run => run.id)));
  assert.ok(f.releases.every(owner => owner.nodeId === 'agent'));
});

test('connector ownership is stable within a grant and isolated between grants', () => {
  assert.deepEqual(connectorBrowserOwner('grant-a'), connectorBrowserOwner('grant-a'));
  assert.notEqual(connectorBrowserOwner('grant-a').taskId, connectorBrowserOwner('grant-b').taskId);
  assert.equal(connectorBrowserOwner('grant-a').allowUserTabs, true);
  assert.throws(() => connectorBrowserOwner(''));
});

test('a read-only policy rejects unrecognized tools and malformed arguments without changing writable behavior', () => {
  assert.equal(readOnlyToolDenial({ name: 'relay_workspace', arguments: '{bad' }, false).code, 'TASK_PLAN_READ_ONLY');
  assert.equal(readOnlyToolDenial({ name: 'unregistered_writer', arguments: {} }, false).code, 'TASK_PLAN_READ_ONLY');
  assert.equal(readOnlyToolDenial({ name: 'relay_workspace', arguments: { action: 'write' } }, true), null);
  assert.equal(readOnlyToolDenial({ name: 'relay_email', arguments: { action: 'read' } }, false), null);
  assert.equal(readOnlyToolDenial({ name: 'relay_connections', arguments: { action: 'call', readOnlyHint: true } }, false).code, 'TASK_PLAN_READ_ONLY');
});


test('read-only Planning graph allowlist accepts only declared observation actions',()=>{
 for(const action of ['list','templates','get','program','attempts','source','response_history']){
  assert.equal(readOnlyToolDenial({name:'relay_planning_read',arguments:{action}},false),null);
  assert.equal(readOnlyToolDenial({name:'relay_planning_read',arguments:JSON.stringify({action})},false),null);
 }
 for(const [name,argumentsValue] of [
  ['relay_planning_read',{action:'create_request'}],['relay_planning_read',{action:'update_module'}],
  ['relay_planning_read',{}],['relay_planning_read','{bad'],
  ['relay_planning_write',{action:'create_request'}],['relay_planning_write',{action:'get'}],
  ['relay_planning_module',{action:'run'}],['relay_planning_module',{action:'cancel'}],
 ]){
  const denied=readOnlyToolDenial({name,arguments:argumentsValue},false);
  assert.equal(denied.code,'TASK_PLAN_READ_ONLY');assert.equal(data(denied).actionDispatched,false);
 }
});

test('native agent observations are read-only while coordination mutations remain denied',()=>{
 for(const action of ['list','get']) assert.equal(readOnlyToolDenial({name:'relay_agents',arguments:{action}},false),null);
 for(const action of ['start','steer','stop','goal']) assert.equal(readOnlyToolDenial({name:'relay_agents',arguments:{action}},false)?.code,'TASK_PLAN_READ_ONLY');
});
test('native filename function is exposed and routed to the existing filesystem handler',async t=>{
 const f=await harness(t,async(options,context)=>{
  const search=options.dynamicTools.find(tool=>tool.name==='relay_find_files');
  assert.ok(search);assert.deepEqual(search.inputSchema.required,['query']);
  assert.equal(options.dynamicTools.find(tool=>tool.name==='relay_workspace').inputSchema.properties.action.enum.includes('find'),false);
  const found=await call(options,'relay_find_files',{query:'evidence',path:context.cwd});
  assert.equal(found.success,true,JSON.stringify(found));assert.equal(data(found).matches[0].path,path.join(context.cwd,'evidence.txt'));
  return {output:'Found the evidence file with native filename search.'};
 });
 await f.run('Find the evidence file without shell commands.');
});
test('read-only workers admit the actionless filename observation without admitting action injection',()=>{
 assert.equal(readOnlyToolDenial({name:'relay_find_files',arguments:{query:'resume'}},false),null);
 for(const argumentsValue of ['{bad',{}, {query:'resume',action:'write'}])assert.equal(readOnlyToolDenial({name:'relay_find_files',arguments:argumentsValue},false)?.code,'TASK_PLAN_READ_ONLY');
 assert.equal(readOnlyToolDenial({name:'relay_find_files',namespace:'fake',arguments:{query:'resume'}},false)?.code,'TASK_PLAN_READ_ONLY');
});

test('read-only previous-turn diagnostics admits metadata observation without admitting other actions or namespaces',()=>{
 for(const args of [{action:'previous_turn_diagnostics'},JSON.stringify({action:'previous_turn_diagnostics'})])
  assert.equal(readOnlyToolDenial({name:'relay_history',arguments:args},false),null);
 for(const deniedCall of [
  {name:'relay_history',arguments:{}},
  {name:'relay_history',arguments:'{bad'},
  {name:'relay_history',arguments:{action:'save'}},
  {name:'relay_history',arguments:{action:'previous_turn_diagnostics_write'}},
  {name:'relay_history',namespace:'foreign',arguments:{action:'previous_turn_diagnostics'}},
  {name:'relay_workspace',arguments:{action:'write'}},
  {name:'relay_skills',arguments:{action:'create'}},
 ]){
  const denied=readOnlyToolDenial(deniedCall,false);
  assert.equal(denied.code,'TASK_PLAN_READ_ONLY');assert.equal(data(denied).actionDispatched,false);
 }
});
