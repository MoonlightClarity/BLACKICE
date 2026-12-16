import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ProviderRuntime } from '../lib/providers.mjs';
import { MINIMAX_ACCOUNT, miniMaxCatalog, miniMaxPickerRows, miniMaxThread, runMiniMaxAgent, windowsMiniMaxCommand } from '../lib/minimax-account.mjs';

const flash = 'm:minimax:MiniMax-M3.1-Flash:v:thinking';
const other = 'm:minimax:MiniMax-M4:v:';
const fixtureMetadata = async () => [
  {providerId:'minimax',modelId:'MiniMax-M3.1-Flash',mode:'forced_on'}, {providerId:'minimax',modelId:'MiniMax-M4',mode:'switchable'}
];
const route = model => MINIMAX_ACCOUNT + '::' + model;
const sessionId = 'native-session:1/with.punctuation';
const offeredModels = [{ name:'MiniMax', options:[
  {value:flash, name:'M3.1-Flash · thinking'}, {value:other, name:'M4'}
] }];
const offeredPermissions = [
  {value:'default', name:'Ask'}, {value:'auto', name:'Auto'}, {value:'bypassPermissions', name:'Full access'}
];

function peer({protocol = 1, http = true, loadSession = true, models = offeredModels, permission = 'auto',
  permissions = offeredPermissions, efforts = {}, effort = 'default', rejectChange, onPrompt, stopReason = 'end_turn'} = {}) {
  const wire = new EventEmitter();
  let model = flash;
  const state = () => ({configOptions:[
    {type:'select', id:'model', currentValue:model, options:models},
    {type:'select', id:'permissionMode', currentValue:permission, options:permissions},
    ...(efforts[model] ? [{type:'select', id:'thinkingEffort', category:'thought_level', currentValue:effort,
      options:efforts[model].map(value => ({value, name:value}))}] : [])
  ]});
  wire.calls = [];
  wire.open = async ({cwd, onRequest}) => {
    wire.cwd = cwd; wire.onRequest = onRequest; return wire;
  };
  wire.initialize = async () => ({protocolVersion:protocol, agentCapabilities:{loadSession, mcpCapabilities:{http}}});
  wire.close = async () => { wire.removeAllListeners('notification'); wire.closed = true; };
  wire.request = async (method, params) => {
    wire.calls.push({method, params});
    if (method === 'session/new') return {sessionId, ...state()};
    if (method === 'session/load') return state();
    if (method === 'session/set_config_option') {
      if (params.configId !== rejectChange) {
        if (params.configId === 'model') model = params.value;
        if (params.configId === 'permissionMode') permission = params.value;
        if (params.configId === 'thinkingEffort') effort = params.value;
      }
      return state();
    }
    assert.equal(method, 'session/prompt');
    if (onPrompt) await onPrompt(wire, params);
    for (const [id, text] of [['foreign-session', 'other conversation'], [sessionId, 'fixture response']]) {
      wire.emit('notification', {method:'session/update', params:{sessionId:id,
        update:{sessionUpdate:'agent_message_chunk', content:{type:'text', text}}}});
    }
    return {stopReason};
  };
  return wire;
}

const pick = (wire, id) => wire.calls.filter(call => call.method === 'session/set_config_option' && call.params.configId === id).map(call => call.params.value);
const prompts = wire => wire.calls.filter(call => call.method === 'session/prompt').length;
const permissionDecision = async (wire, id) => {
  const result = await wire.onRequest('session/request_permission', {sessionId:id, options:[
    {kind:'reject_once', optionId:'deny'}, {kind:'allow_once', optionId:'allow'}
  ]});
  return result.outcome.optionId;
};

test('MiniMax discovers native grouped choices without a prompt and removes its temporary workspace', async () => {
  const wire = peer();
  const catalog = await miniMaxCatalog({open:wire.open,readMetadata:fixtureMetadata});
  assert.deepEqual(catalog, {source:'MiniMax Code', models:[{id:flash,name:'M3.1-Flash · thinking',thinkingMode:'forced_on'}, {id:other,name:'M4',thinkingMode:'switchable'}]});
  assert.deepEqual(wire.calls.map(row => row.method), ['session/new']);
  assert.deepEqual(wire.calls[0].params.mcpServers, []);
  assert.equal(wire.closed, true);
  await assert.rejects(access(wire.cwd), {code:'ENOENT'});

  for (const invalid of [peer({protocol:2}), peer({models:[]}), peer({models:[{value:'wrong::route',name:'unrouteable'}]})]) {
    await assert.rejects(miniMaxCatalog({open:invalid.open,readMetadata:fixtureMetadata}), {code:'PROVIDER_UNAVAILABLE'});
    assert.equal(invalid.closed, true);
    assert.equal(prompts(invalid), 0);
  }
});

test('MiniMax reconciles exact ACP choices with the active account thinking policy before advertising or running them', async () => {
  const rows = [];
  const input = [];
  for (const [providerId, modelId, mode, enabled] of [
    ['minimax','Flash','forced_on',true], ['minimax','M3','switchable',true],
    ['other:team','Flash','forced_off',true], ['minimax','Disabled',undefined,false]
  ]) {
    input.push({providerId, modelId, mode, enabled});
    for (const variant of ['', 'thinking']) rows.push({value:['m',encodeURIComponent(providerId),modelId,'v',variant].join(':'), name:modelId});
  }
  rows.push({value:'m:minimax:Unconfirmed:u', name:'Unconfirmed'}, {value:'m:minimax:Flash:u', name:'Native default'});
  const wire = peer({models:rows});
  const catalog = await miniMaxCatalog({open:wire.open, readMetadata:async ({cwd}) => {
    assert.equal(cwd, wire.cwd); return input;
  }});
  assert.deepEqual(catalog.models.map(row => row.id), [
    'm:minimax:Flash:v:thinking','m:minimax:M3:v:','m:minimax:M3:v:thinking','m:other%3Ateam:Flash:v:','m:minimax:Flash:u'
  ]);
  const picker = miniMaxPickerRows(catalog);
  assert.deepEqual(picker.map(row => row.id), [route('m:minimax:Flash:v:thinking'),route('m:minimax:M3:v:'),route('m:other%3Ateam:Flash:v:'),route('m:minimax:Flash:u')]);
  assert.equal(picker[0].reasoningDefaultEnabled, true);
  assert.equal(picker[1].supportsReasoningSelection, true);
  assert.equal(picker[2].reasoningDefaultEnabled, false);
  const excluded = new Map(catalog.unavailableModels.map(row => [row.id,row.reason]));
  assert.match(excluded.get('m:minimax:Flash:v:'), /requires thinking/);
  assert.match(excluded.get('m:other%3Ateam:Flash:v:thinking'), /disables thinking/);
  assert.match(excluded.get('m:minimax:Disabled:v:'), /disabled/);
  assert.match(excluded.get('m:minimax:Unconfirmed:u'), /did not confirm/);
  assert.equal(excluded.size, 5);
  assert.deepEqual(wire.calls.map(call => call.method), ['session/new']);
  const stale = peer({models:rows.slice(0, 1)});
  const allUnavailable = await miniMaxCatalog({open:stale.open,readMetadata:async () => input});
  assert.equal(allUnavailable.models.length, 0); assert.equal(allUnavailable.unavailableModels.length, 1);
  const broken = peer();
  await assert.rejects(miniMaxCatalog({open:broken.open,readMetadata:async () => { throw Error('catalog offline'); }}), /catalog offline/);
  assert.equal(broken.closed, true); assert.equal(prompts(broken), 0);
});

test('M3 reasoning changes the acknowledged ACP choice in the same thread and streams answer chunks', async () => {
  const standard = 'm:minimax:M3:v:', thinking = standard + 'thinking';
  const models = [{value:standard,name:'M3'}, {value:thinking,name:'M3 · thinking'}];
  const catalog = await miniMaxCatalog({open:peer({models}).open,
    readMetadata:async () => [{providerId:'minimax',modelId:'M3',mode:'switchable'}]});
  const row = miniMaxPickerRows(catalog)[0];
  assert.equal(row.id, route(standard));
  assert.equal(row.displayName, 'M3');
  const changed = {...catalog,currentModel:thinking,models:[...catalog.models].reverse()};
  assert.deepEqual(miniMaxPickerRows(changed), [row]);
  assert.deepEqual(row.supportedReasoningEfforts, ['none','medium']);
  assert.deepEqual(row.reasoningAliases, [{id:route(thinking),effort:'medium'}]);
  const wire = peer({models}), events = [];
  const run = (effort, threadId, model = standard) => runMiniMaxAgent({
    model, effort, threadId, prompt:'fixture', onEvent:event => events.push(event)
  }, {open:wire.open, catalog});
  const start = await run('none');
  const next = await run('medium', start.threadId);
  assert.deepEqual(pick(wire, 'model'), [standard, thinking]);
  assert.equal(next.threadId, start.threadId);
  assert.equal(next.effort, 'medium');
  assert.equal(next.model, route(standard));
  const resumed = await run(undefined, next.threadId);
  assert.equal(resumed.effort, 'medium');
  assert.deepEqual(pick(wire, 'model'), [standard, thinking]);
  const oldThread = await run('default', undefined, thinking);
  assert.equal(oldThread.effort, 'medium');
  assert.equal(miniMaxThread(oldThread.threadId).model, thinking);
  const migrated = await run('none', oldThread.threadId, standard);
  assert.equal(migrated.threadId, oldThread.threadId);
  assert.deepEqual(pick(wire, 'model'), [standard, thinking, standard]);
  assert.equal(prompts(wire), 5);
  for (const message of events.filter(event => event.type === 'message')) {
    const chunks = events.filter(event => event.type === 'delta' && event.itemId === message.itemId);
    assert.equal(chunks.map(event => event.delta).join(''), message.text);
    assert.equal(message.text, 'fixture response');
  }
  await assert.rejects(run('high', start.threadId), /Off and On/);
  const failed = peer({models,rejectChange:'model'});
  await assert.rejects(runMiniMaxAgent({model:standard,effort:'medium'}, {open:failed.open,catalog}), /did not confirm/);
  assert.equal(prompts(failed), 0);
  const fixed = await miniMaxCatalog({open:peer().open,readMetadata:fixtureMetadata});
  await assert.rejects(runMiniMaxAgent({model:flash,effort:'none'}, {open:assert.fail,catalog:fixed}), /does not offer/);
  await assert.rejects(run('medium', oldThread.threadId, other), /different model/);
});

test('binary M3 uses its account default for a fresh selection and keeps an explicitly disabled session disabled', async () => {
  const standard = 'm:minimax:M3:v:', thinking = standard + 'thinking';
  const models = [{value:standard,name:'M3'}, {value:thinking,name:'M3 thinking'}];
  const wire = peer({models});
  const catalog = await miniMaxCatalog({open:wire.open,
    readMetadata:async () => [{providerId:'minimax',modelId:'M3',mode:'switchable',defaultThinking:true}]});
  const [row] = miniMaxPickerRows(catalog);
  assert.equal(row.defaultReasoningEffort, 'medium');
  const run = (effort, threadId) => runMiniMaxAgent({model:standard,effort,threadId,prompt:'fixture'}, {open:wire.open,catalog});
  const fresh = await run(undefined);
  assert.equal(fresh.effort, 'medium');
  assert.equal((await run('none', fresh.threadId)).effort, 'none');
  assert.equal((await run(undefined, fresh.threadId)).effort, 'none');
  assert.deepEqual(pick(wire,'model'), [thinking,standard]);
});

test('graded MiniMax models list and confirm each advertised native effort before a prompt, including an explicit reset', async () => {
  const m4 = 'm:minimax:MiniMax-M4:v:thinking';
  const levels = ['default','low','medium','high','xhigh','max'];
  const models = [flash,m4].map(value => ({value,name:value.split(':')[2]}));
  const metadata = models.map(({name}) => ({providerId:'minimax', modelId:name, mode:'forced_on', effortOptions:levels, defaultEffort:'default'}));
  const efforts = {[flash]:levels,[m4]:levels};
  const catalog = await miniMaxCatalog({open:peer({models}).open, readMetadata:async () => metadata});
  const rows = miniMaxPickerRows(catalog);
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.equal(row.supportsReasoningSelection, true);
    assert.equal(row.reasoningToggle, undefined);
    assert.equal(row.providerDefaultEffort, true);
    assert.equal(row.defaultReasoningEffort, 'default');
    assert.deepEqual(row.supportedReasoningEfforts, levels.slice(1));
  }
  const wire = peer({models,efforts});
  const run = (model, effort, threadId) => runMiniMaxAgent({model, effort, threadId, prompt:'fixture'}, {open:wire.open, catalog});
  for (const model of [m4,flash]) {
    let turn = await run(model, 'low');
    const first = turn.threadId;
    for (const effort of ['medium','high','xhigh','max']) {
      turn = await run(model,effort,first);
      assert.equal(turn.threadId,first);
      assert.equal(turn.effort,effort);
    }
    assert.equal((await run(model,undefined,first)).effort, 'max');
    assert.equal((await run(model,'inherit',first)).effort, 'max');
    assert.equal((await run(model,'default',first)).effort, 'default');
    await assert.rejects(run(model,'none',first), /does not offer/);
  }
  assert.deepEqual(pick(wire,'thinkingEffort'), [...levels.slice(1),'default',...levels.slice(1),'default']);
  assert.deepEqual(wire.calls.slice(0,4).map(({method,params}) => params.configId || method),
    ['session/new','model','thinkingEffort','session/prompt']);
  const noDefault = {models:[{id:m4, name:'M4', thinkingMode:'forced_on', effortOptions:['low','high']}]};
  await assert.rejects(runMiniMaxAgent({model:m4,effort:'default'}, {open:assert.fail,catalog:noDefault}), /did not declare a default/);
  const explicitDefault = {models:[{...noDefault.models[0], defaultEffort:'high'}]};
  const resolved = await runMiniMaxAgent({model:m4,effort:'default',prompt:'fixture'}, {open:wire.open,catalog:explicitDefault});
  assert.equal(resolved.effort,'high');
  for (const rejected of [peer({models}), peer({models,efforts:{[m4]:['default','low']}}), peer({models,efforts,rejectChange:'thinkingEffort'})]) {
    await assert.rejects(runMiniMaxAgent({model:m4,effort:'max',prompt:'must never be sent'}, {open:rejected.open,catalog}),
      {code:'PROVIDER_UNAVAILABLE'});
    assert.equal(prompts(rejected),0);
  }
});

test('MiniMax tool activity ends the interim message and only the final answer enters review', async () => {
  const records = [];
  const wire = peer({onPrompt:async (connection, {prompt}) => {
    const instructions = prompt[0].text;
    assert.match(instructions, /fixture\.read = mcp__blackice__blackice_fixture_read_[0-9a-f]{16}/);
    assert.match(instructions, /MCP descriptor blackice_long_name_[a-z]+_[0-9a-f]{16} on blackice/);
    const notify = update => connection.emit('notification', {method:'session/update',params:{sessionId,update}});
    notify({sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'private-thought'}});
    notify({sessionUpdate:'agent_message_chunk',messageId:'before-tool',content:{type:'text',text:'Using fixture.'}});
    notify({sessionUpdate:'tool_call',toolCallId:'fixture',kind:'read',title:'private tool argument'});
    notify({sessionUpdate:'tool_call_update',toolCallId:'fixture',status:'completed',
      content:[{type:'text',text:'private result'}]});
  }});
  const tool = {name:'read',parameters:{type:'object',properties:{}}};
  const result = await runMiniMaxAgent({model:flash,prompt:'fixture',onEvent:event => records.push(event),onToolCall:assert.fail,
    dynamicTools:[{type:'namespace',name:'fixture',tools:[tool]}, {...tool,name:'long_name_'+'a'.repeat(70)}],
    onBeforeFinal:candidate => {
      assert.equal(candidate.output, 'fixture response');
      assert.equal(records.filter(event => event.type === 'message' && event.text === 'Using fixture.').length, 1);
    }
  }, {open:wire.open});
  assert.equal(result.output,'fixture response');
  const commentary = records.find(event => event.text === 'Using fixture.');
  const final = records.find(event => event.phase === 'final_answer');
  assert.equal(commentary.phase, 'commentary');
  assert.notEqual(commentary.itemId, final.itemId);
  assert.doesNotMatch(JSON.stringify(records), /private-thought|private tool argument|private result/);
});

test('MiniMax withholds unreviewed answer text and uses a separate item for each final candidate', async () => {
  const ids = [], events = [];
  const wire = peer();
  const result = await runMiniMaxAgent({model:flash, prompt:'fixture', onEvent:event => events.push(event),
    onBeforeFinal:candidate => {
      ids.push(candidate.responseId);
      assert.ok(!events.some(event => event.type === 'delta' || event.type === 'message'));
      return ids.length === 1 ? {continue:true,prompt:'finish fixture'} : undefined;
    }
  }, {open:wire.open});
  assert.equal(prompts(wire), 2);
  assert.equal(new Set(ids).size, 2);
  const answers = events.filter(event => event.type === 'message');
  assert.equal(answers.length, 1);
  assert.equal(answers[0].itemId, ids[1]);
  assert.equal(answers[0].text, result.output);
});

test('MiniMax prompt requires acknowledged model and permission settings and binds permission requests to the active session', async () => {
  const wire = peer({onPrompt:async connection => {
    assert.equal(await permissionDecision(connection, sessionId), 'allow');
    assert.equal(await permissionDecision(connection, 'foreign-session'), 'deny');
  }});
  const result = await runMiniMaxAgent({model:other, prompt:'fixture'}, {fullPermissions:true, open:wire.open});
  assert.deepEqual(pick(wire, 'model'), [other]); assert.deepEqual(pick(wire, 'permissionMode'), ['bypassPermissions']);
  assert.deepEqual(wire.calls.map(row => row.method), ['session/new','session/set_config_option','session/set_config_option','session/prompt']);
  assert.equal(result.output, 'fixture response'); assert.equal(result.model, route(other));
  assert.deepEqual(miniMaxThread(result.threadId), {model:other,sessionId});
  assert.equal(await permissionDecision(wire, sessionId), 'deny');
  assert.equal(wire.closed, true);

  const resume = peer();
  const next = await runMiniMaxAgent({model:other,threadId:result.threadId,prompt:'continue'}, {open:resume.open});
  assert.equal(resume.calls[0].method, 'session/load'); assert.equal(resume.calls[0].params.sessionId, sessionId);
  assert.equal(next.threadId, result.threadId);
  await assert.rejects(runMiniMaxAgent({model:flash,threadId:result.threadId}, {open:assert.fail}), {code:'PROVIDER_UNAVAILABLE'});
  assert.throws(() => miniMaxThread(result.threadId + '='), /Invalid MiniMax/);
  assert.equal(miniMaxThread('some_other_thread'), undefined);
});

test('MiniMax refuses unconfirmed settings, unresumable sessions, incompatible tools and incomplete replies', async () => {
  const saved = 'minimax_account_' + Buffer.from(flash).toString('base64url') + '.' + Buffer.from(sessionId).toString('base64url');
  const tool = {type:'function', name:'fixture_echo', parameters:{type:'object',properties:{}}};
  for (const [wire, options] of [
    [peer({rejectChange:'model'}), {model:other}],
    [peer({rejectChange:'permissionMode'}), {model:flash}],
    [peer({loadSession:false}), {model:flash,threadId:saved}],
    [peer({http:false}), {model:flash,dynamicTools:[tool],onToolCall:assert.fail}]
  ]) {
    await assert.rejects(runMiniMaxAgent({...options,prompt:'fixture'}, {open:wire.open, fullPermissions:true}), {code:'PROVIDER_UNAVAILABLE'});
    assert.equal(wire.closed, true); assert.equal(prompts(wire), 0);
  }
  await assert.rejects(runMiniMaxAgent({model:flash,hostOnlyTools:true}, {open:assert.fail}), {code:'HOST_ONLY_TRANSPORT_UNSUPPORTED'});
  const stopped = peer({stopReason:'cancelled'});
  await assert.rejects(runMiniMaxAgent({model:flash,prompt:'fixture'}, {open:stopped.open}), /complete answer/);
  assert.equal(stopped.closed, true);
});

test('turning MiniMax Full access off downgrades a bypass session before a prompt and confirms the downgrade', async () => {
  const wire = peer({permission:'bypassPermissions', onPrompt:async connection => {
    assert.equal(await permissionDecision(connection, sessionId), 'deny');
  }});
  await runMiniMaxAgent({model:flash,prompt:'fixture'}, {open:wire.open,fullPermissions:false});
  assert.deepEqual(pick(wire, 'permissionMode'), ['default']);
  for (const invalid of [
    peer({permission:'bypassPermissions',permissions:[offeredPermissions[2]]}),
    peer({permission:'bypassPermissions',rejectChange:'permissionMode'})
  ]) {
    await assert.rejects(runMiniMaxAgent({model:flash,prompt:'fixture'}, {open:invalid.open,fullPermissions:false}), {code:'PROVIDER_UNAVAILABLE'});
    assert.equal(prompts(invalid), 0);
  }
});

test('runtime discovers, selects and resumes exact MiniMax variants without changing the default when enabling Full access', async t => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'minimax-runtime-'));
  const codex = {status:() => ({models:[]}),runAgent:assert.fail,close:async () => {}};
  let session = peer();
  const nativeAccountRoutes = new Map([[MINIMAX_ACCOUNT, {name:'MiniMax Code',
    discover:() => miniMaxCatalog({open:peer().open,readMetadata:fixtureMetadata}), picker:miniMaxPickerRows,
    run:(options, config) => runMiniMaxAgent(options, {...config,open:session.open})
  }]]);
  const runtimes = [];
  async function start() {
    const runtime = await new ProviderRuntime({dataDir,codex,nativeAccountRoutes,fetchImpl:assert.fail}).init();
    runtimes.push(runtime); return runtime;
  }
  t.after(async () => { for (const runtime of runtimes) await runtime.close(); await rm(dataDir,{recursive:true,force:true}); });
  const runtime = await start();
  await runtime.setDefaultModel('codex');
  await runtime.nativeAccounts.refresh(MINIMAX_ACCOUNT);
  assert.equal(runtime.status().models.find(row => row.id === route(other)).displayName, 'M4');
  assert.equal(runtime.resolveModel(route(other)).available, true);
  assert.throws(() => runtime.nativeAccounts.setMiniMaxPermissions('true'), /boolean/);
  await runtime.nativeAccounts.setMiniMaxPermissions(true);
  assert.equal(runtime.defaultModelStatus().defaultModelSelection, 'codex');
  await runtime.setDefaultModel(route(other));
  const result = await runtime.runAgent({cwd:dataDir,prompt:'fixture'});
  assert.equal(result.output, 'fixture response'); assert.equal(result.model, route(other));
  assert.deepEqual(pick(session, 'permissionMode'), ['bypassPermissions']);
  assert.equal(await runtime.savedThreadModel(result.threadId), route(other));
  const restarted = await start();
  assert.equal(restarted.defaultModelStatus().defaultModelSelection, route(other));
  assert.equal(restarted.status().minimaxAccount.fullPermissions, true);
  assert.equal(restarted.resolveModel(route(other)).available, true);
  await restarted.setDefaultModel('codex');
  session = peer();
  assert.equal((await restarted.runAgent({threadId:result.threadId,cwd:dataDir,prompt:'continue'})).threadId, result.threadId);
  assert.equal(session.calls[0].method, 'session/load');
  await assert.rejects(restarted.runAgent({threadId:result.threadId,model:route(flash),cwd:dataDir,prompt:'no'}), {code:'THREAD_MISMATCH'});
  assert.equal(prompts(session), 1);
});

test('Windows discovery follows the official current release and its exact Node runtime through an installer update', async t => {
  const root = await mkdtemp(path.join(tmpdir(), "MiniMax user's install-"));
  t.after(() => rm(root,{recursive:true,force:true}));
  const node = path.join(root,'managed runtime','node.exe');
  await mkdir(path.dirname(node));
  await writeFile(node,'fixture');
  await writeFile(path.join(root,'mcode.cmd'),'stable launcher fixture');
  for (const version of ['0.8.2-win-x64','0.8.3-win-x64']) {
    const release = path.join(root,'releases',version);
    const pkg = path.join(release,'node_modules','@minimax-ai','code');
    await mkdir(pkg,{recursive:true});
    await writeFile(path.join(pkg,'package.json'),JSON.stringify({name:'@minimax-ai/code',bin:{mcode:'cli.js'}}));
    const cli = path.join(pkg,'cli.js');
    await writeFile(cli,'fixture');
    const command = "& '" + node.replaceAll("'", "''") + "' (Join-Path $PSScriptRoot 'node_modules\\@minimax-ai\\code\\cli.js') @args";
    await writeFile(path.join(release,'.mcode-launcher.ps1'),'\uFEFF#!/usr/bin/env pwsh\r\n'+command+'\r\nexit $LASTEXITCODE\r\n');
    await writeFile(path.join(root,'current'),version+'\r\n');
    assert.deepEqual(await windowsMiniMaxCommand([root]),[node,[cli,'acp']]);
  }
  await writeFile(path.join(root,'current'),'../other');
  await assert.rejects(windowsMiniMaxCommand([root]),{code:'PROVIDER_UNAVAILABLE'});
  await writeFile(path.join(root,'current'),'0.8.2-win-x64');
  const invalid = "& 'PowerShell.exe' (Join-Path $PSScriptRoot 'node_modules\\@minimax-ai\\code\\cli.js') @args";
  await writeFile(path.join(root,'releases','0.8.2-win-x64','.mcode-launcher.ps1'),invalid);
  await assert.rejects(windowsMiniMaxCommand([root]),{code:'PROVIDER_UNAVAILABLE'});
});

test('Windows npm and native executable discovery require the expected entry point and preserve argument boundaries', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'MiniMax npm-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const pkg = path.join(root,'node_modules','@minimax-ai','code');
  await mkdir(pkg,{recursive:true});
  const node = path.join(root,'node.exe'), cli = path.join(pkg,'cli.js'), manifest = path.join(pkg,'package.json');
  await writeFile(node,'fixture'); await writeFile(cli,'fixture');
  await writeFile(manifest,JSON.stringify({name:'unrelated',bin:{mcode:'cli.js'}}));
  await assert.rejects(windowsMiniMaxCommand([root]),{code:'PROVIDER_UNAVAILABLE'});
  await writeFile(manifest,JSON.stringify({name:'@minimax-ai/code',bin:{mcode:'./cli.js'}}));
  assert.deepEqual(await windowsMiniMaxCommand([root]),[node,[cli,'acp']]);
  const native = path.join(root,'mcode.exe');
  await writeFile(native,'fixture');
  assert.deepEqual(await windowsMiniMaxCommand([root]),[native,['acp']]);
});

test('registered native IDs survive cold and failed catalogs while saved APIs keep ownership of colliding routes', async t => {
  const dataDir = await mkdtemp(path.join(tmpdir(),'native-account-status-'));
  const custom = 'fixture-subscription';
  const catalog = {source:'Fixture account',models:[{id:other,name:'M4'}, {id:flash,name:'M3.1-Flash · thinking'}]};
  let discoveryFails = false;
  const nativeAccountRoutes = new Map([
    [custom, {name:catalog.source,
      discover:async () => { if (discoveryFails) throw Error('Fixture account is offline'); return catalog; },
      picker:result => result.models.map(row => ({id:custom+'::'+row.id,providerId:custom,providerType:'subscription-cli',available:true})),
      run:assert.fail}],
    [MINIMAX_ACCOUNT, {name:'MiniMax Code',discover:assert.fail,picker:assert.fail,run:assert.fail}]
  ]);
  const api = {id:MINIMAX_ACCOUNT,name:'Legacy API',type:'compatible',baseUrl:'http://127.0.0.1:11600/v1',enabled:true,models:[{id:other}]};
  await writeFile(path.join(dataDir,'providers.json'),JSON.stringify({version:1,defaultModel:'codex',providers:[api]}));
  const codex = {status:() => ({models:[]}),runAgent:assert.fail,close:async () => {}};
  const runtime = await new ProviderRuntime({dataDir,codex,nativeAccountRoutes,fetchImpl:assert.fail}).init();
  t.after(async () => { await runtime.close(); await rm(dataDir,{recursive:true,force:true}); });
  function snapshot() {
    const status = runtime.status();
    assert.deepEqual([...status.nativeAccountIds].sort(),[custom,MINIMAX_ACCOUNT].sort());
    assert.equal(status.models.find(row => row.id === route(other)).providerType,'compatible');
    assert.equal(status.providers.find(row => row.id === MINIMAX_ACCOUNT).name,'Legacy API');
    assert.equal(status.subscriptionProviders.some(row => row.id === MINIMAX_ACCOUNT),false);
    return status;
  }
  assert.equal(snapshot().subscriptionProviders.length,0);
  await assert.rejects(runtime.nativeAccounts.refresh(MINIMAX_ACCOUNT),/saved API connection/i);
  await runtime.nativeAccounts.refresh(custom);
  const warm = snapshot();
  assert.deepEqual(warm.models.filter(row => row.providerId === custom).map(row => row.id),catalog.models.map(row => custom+'::'+row.id));
  assert.equal(runtime.resolveModel(custom+'::'+other).model,other);
  assert.equal(warm.subscriptionProviders.find(row => row.id === custom).available,true);
  discoveryFails = true;
  await assert.rejects(runtime.nativeAccounts.refresh(custom),/Fixture account is offline/);
  const offline = snapshot();
  assert.equal(offline.subscriptionProviders.length,0);
  assert.equal(offline.models.some(row => row.providerId === custom),false);
  assert.equal(runtime.resolveModel(custom+'::'+other).available,false);
});


test('a remembered unavailable native model keeps its exact reason for default, thread and run validation', async t => {
  const dataDir = await mkdtemp(path.join(tmpdir(),'minimax-unavailable-model-'));
  const reason = 'MiniMax Code rejected this exact variant. Choose a different account model.';
  const stale = {id:other,name:'M4'}, supported = {id:flash,name:'M3.1-Flash'};
  let discovered = {source:'MiniMax Code',models:[supported,stale]};
  const routes = new Map([[MINIMAX_ACCOUNT, {name:'MiniMax Code',discover:async () => discovered,
    picker:miniMaxPickerRows,run:assert.fail}]]);
  const codex = {status:() => ({models:[]}),runAgent:assert.fail,close:async () => {}};
  const runtime = await new ProviderRuntime({dataDir,codex,nativeAccountRoutes:routes,fetchImpl:assert.fail}).init();
  t.after(async () => { await runtime.close(); await rm(dataDir,{recursive:true,force:true}); });
  await runtime.nativeAccounts.refresh(MINIMAX_ACCOUNT);
  await runtime.setDefaultModel(route(other));
  discovered = {source:'MiniMax Code',models:[supported],unavailableModels:[{...stale,reason}]};
  await runtime.nativeAccounts.refresh(MINIMAX_ACCOUNT);
  const wanted = {providerId:MINIMAX_ACCOUNT,model:other,available:false,error:reason};
  assert.deepEqual(runtime.resolveModel(route(other)),wanted);
  assert.deepEqual(runtime.resolveModel('default'),wanted);
  const status = runtime.status();
  assert.equal(status.defaultModelSelection,route(other));
  assert.equal(status.defaultModelAvailable,false);
  assert.equal(status.defaultModelError,reason);
  assert.equal(status.models.some(row=>row.id===route(other)),false);
  assert.equal(runtime.resolveModel(route(flash)).available,true);
  const threadId = 'minimax_account_' + Buffer.from(other).toString('base64url') + '.' + Buffer.from(sessionId).toString('base64url');
  assert.equal(await runtime.savedThreadModel(threadId),route(other));
  for (const selection of [{}, {model:route(other)}, {threadId}]) {
    await assert.rejects(runtime.runAgent({...selection,cwd:dataDir,prompt:'Never sent'}), {code:'PROVIDER_UNAVAILABLE',message:reason});
  }
  await runtime.setDefaultModel(route(flash));
  await assert.rejects(runtime.setDefaultModel(route(other)),{code:'INVALID_DEFAULT_MODEL',message:reason});
  assert.equal(runtime.defaultModelStatus().defaultModelSelection,route(flash));
});

test('Windows discovery keeps working when an installer update changes the launcher format', async t => {
  const root = await mkdtemp(path.join(tmpdir(), "MiniMax updated install-"));
  t.after(() => rm(root,{recursive:true,force:true}));
  const release = path.join(root,'releases','0.9.0-win-x64');
  const pkg = path.join(release,'node_modules','@minimax-ai','code');
  await mkdir(pkg,{recursive:true});
  await writeFile(path.join(pkg,'package.json'),JSON.stringify({name:'@minimax-ai/code',bin:{mcode:'cli.js'}}));
  const cli = path.join(pkg,'cli.js');
  await writeFile(cli,'fixture');
  const node = path.join(release,'node.exe');
  await writeFile(node,'fixture');
  await writeFile(path.join(release,'.mcode-launcher.ps1'),'\uFEFF#!/usr/bin/env pwsh\r\nWrite-Output \'new launcher format\'\r\n');
  await writeFile(path.join(root,'current'),'0.9.0-win-x64\r\n');
  await writeFile(path.join(root,'mcode.cmd'),'stable launcher fixture');
  assert.deepEqual(await windowsMiniMaxCommand([root]),[node,[cli,'acp']]);
});

test('the window MiniMax Code reports reaches the model picker, so compaction is not guessed', () => {
  const [row, unknown] = miniMaxPickerRows({ models: [{ id: 'm:minimax:M3.1-Flash:v:thinking', name: 'M3.1-Flash', contextWindowTokens: 512000 }, { id: 'm:minimax:Other:u', name: 'Other' }] });
  assert.equal(row.contextWindowTokens, 512000);
  assert.equal(row.contextWindowSource, 'provider-reported');
  assert.equal('contextWindowTokens' in unknown, false);
});
