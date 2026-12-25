import test from 'node:test';
import Ajv from 'ajv';
import {capabilityGuidance} from '../lib/tool-routing.mjs';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {promises as fs} from 'node:fs';
import {RETRIEVAL_TOOLS, createRetrievalToolHandler, skillsToolForTurn} from '../lib/retrieval-tools.mjs';
import {createSkillLibrary} from '../lib/skill-library.mjs';
import {createSkillsCatalog} from '../lib/skills-catalog.mjs';
import {inFlightEffectSignature,observeGoalToolOutcome} from '../lib/goal-recovery-policy.mjs';

const spec = RETRIEVAL_TOOLS.find(tool => tool.name === 'relay_skills');
const decode = result => JSON.parse(result.contentItems[0].text);
const invoke = (handler, args) => handler({name:'relay_skills', arguments:args});

test('Skills publishes closed lookup and mutation contracts and the actual returned-ID format', () => {
  assert.deepEqual(spec.inputSchema.properties.action.enum, ['search', 'read', 'create', 'save']);
  assert.equal(spec.inputSchema.additionalProperties, false);
  const branches = spec.inputSchema.oneOf;
  assert.equal(branches.length, 4);
  const search = branches.find(branch => branch.properties.action.const === 'search');
  const read = branches.find(branch => branch.properties.action.const === 'read');
  assert.equal(search.additionalProperties, false);
  assert.equal(read.additionalProperties, false);
  assert.deepEqual(Object.keys(search.properties).sort(), ['action','limit','offset','query']);
  assert.deepEqual(search.required, ['action']);
  assert.match(search.properties.query.description, /Optional/);
  assert.match(search.properties.query.description, /named skill or task/);
  assert.match(search.properties.query.description, /omit or use an empty string to browse/);
  assert.deepEqual(Object.keys(read.properties).sort(), ['action','id']);
  assert.deepEqual(read.required, ['action','id']);
  const pattern = new RegExp(read.properties.id.pattern);
  for (const id of ['builtin-decomposition','library-modular-development','A_b-9']) assert.ok(pattern.test(id));
  for (const id of ['modular development','../secret','saved:legacy','日本語','', 'a'.repeat(101)]) assert.equal(pattern.test(id), false);
  assert.equal(read.properties.id.pattern, spec.inputSchema.properties.id.pattern);
  assert.match(read.properties.id.description, /search results or an injected skill header/);
  assert.equal(RETRIEVAL_TOOLS.find(tool => tool.name === 'relay_history').inputSchema.properties.id.pattern, undefined);
});

test('real Skills catalog supports browsing, paging, search and complete Unicode body reads', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'blackice-skills-action-contract-'));
  t.after(() => fs.rm(root, {recursive:true, force:true, maxRetries:5, retryDelay:50}));
  const entries = ['alpha','beta','gamma'].map(id => ({
    id:'library-contract-'+id, title:'Contract method '+id, description:'A complete modular method',
    tags:['contractfixture'], source:{kind:'first-party', revision:'contract-1'}, bodyFile:id+'.md',
  }));
  await fs.writeFile(path.join(root, 'index.json'), JSON.stringify({version:1, entries}));
  const fence = String.fromCharCode(96).repeat(3);
  const body = '# Contract method alpha\n\nInspect → write → verify.\n日本語 · café · 🙂\n\n'+fence+'js\nconst value = "résumé";\n'+fence+'\n';
  await fs.writeFile(path.join(root, 'alpha.md'), body);
  const catalog = createSkillsCatalog({library:createSkillLibrary({root}), dataDir:path.join(root,'data')});
  const handler = createRetrievalToolHandler({cwd:root, skillsCatalog:catalog});
  const browse = decode(await invoke(handler, {action:'search'}));
  assert.ok(browse.entries.length > 0);
  assert.match(browse.hint, /Unfiltered catalog page/);
  assert.doesNotMatch(browse.hint, /Next page:/, 'a final page does not invent a next page');
  const page = decode(await invoke(handler, {action:'search', limit:2}));
  const expected = await catalog.list({query:'', offset:0, limit:2});
  for (const key of ['entries','totalMatches','nextOffset','truncated']) assert.deepEqual(page[key], expected[key], 'browse keeps '+key);
  assert.equal(page.requestedLimit, 2); assert.equal(page.appliedLimit, 2);
  assert.ok(page.truncated && page.totalMatches > page.entries.length, 'the hint is exercised on a partial page');
  assert.match(page.hint, /Use query for a named skill or task/);
  assert.match(page.hint, /read an exact ID from an injected skill header/);
  const nextCall = JSON.parse(page.hint.match(/Next page: relay_skills (\{.*\})\.$/)[1]);
  assert.deepEqual(nextCall, {action:'search', limit:2, offset:page.nextOffset});
  const nextBrowse = decode(await invoke(handler, nextCall));
  assert.deepEqual(nextBrowse.entries, (await catalog.list({query:'', offset:page.nextOffset, limit:2})).entries);
  assert.deepEqual(decode(await invoke(handler, {action:'search', query:'   ', limit:2})), page, 'whitespace query keeps empty-query browse semantics');
  const first = decode(await invoke(handler, {action:'search', query:'contractfixture', limit:2, offset:0}));
  assert.equal(first.entries.length, 2); assert.equal(first.totalMatches, 3); assert.equal(first.nextOffset, 2);
  assert.equal(Object.hasOwn(first, 'hint'), false, 'named searches retain their result shape');
  assert.ok(first.entries.every(entry => !Object.hasOwn(entry,'content')));
  const next = decode(await invoke(handler, {action:'search', query:'contractfixture', limit:2, offset:first.nextOffset}));
  assert.equal(next.entries.length, 1); assert.equal(next.nextOffset, null);
  assert.equal(new Set([...first.entries,...next.entries].map(entry => entry.id)).size, 3);
  const found = decode(await invoke(handler, {action:'search', query:'Contract method alpha'}));
  assert.equal(found.entries[0].id, 'library-contract-alpha');
  const read = decode(await invoke(handler, {action:'read', id:found.entries[0].id}));
  assert.equal(read.entry.content, body);
  const save={action:'save',id:read.entry.id,expectedRevision:read.entry.revision,content:'# Revised method'};
  await invoke(handler,save);
  assert.equal(decode(await invoke(handler,{action:'read',id:save.id})).entry.content,save.content);
  await assert.rejects(invoke(handler,save),{status:409});
  const missing = await invoke(handler, {action:'read', id:'library-contract-absent'});
  assert.equal(missing.success,false);
  assert.equal(missing.code,'SKILL_NOT_FOUND');
  assert.equal(decode(missing).status,404);
  await assert.rejects(catalog.detail({id:'library-contract-absent'}),{status:404},'The underlying catalog API preserves its explicit not-found error.');
});

test('missing skill recovery keeps exact-ID authority and remains recoverable under Goal', async () => {
  const entry = {id:'user-current-method',title:'Current method',source:'user',revision:17,content:'# Current method\n\nCurrent owner-edited instructions.'};
  const calls = [], events = [];
  const handler = createRetrievalToolHandler({cwd:process.cwd(),onEvent:event=>events.push(event),skillsCatalog:{
    async detail({id}) {
      calls.push({action:'read',id});
      if(id === entry.id)return structuredClone(entry);
      throw Object.assign(new Error('Release skill not found.'),{status:404});
    },
    async list() {
      calls.push({action:'search'});
      const {content,...metadata} = entry;
      return {entries:[metadata],totalMatches:1,nextOffset:null,truncated:false};
    },
  }});
  await assert.rejects(invoke(handler,{action:'read'}),{status:400});
  assert.deepEqual(calls,[],'An absent ID must not reach the catalog.');
  const call = {name:'relay_skills',arguments:{action:'read',id:'library-missing-method'}};
  const missing = await handler(call), failure = decode(missing);
  assert.equal(missing.success,false);
  assert.equal(missing.code,'SKILL_NOT_FOUND');
  assert.equal(failure.status,404);
  assert.equal(failure.message,'Release skill not found.');
  assert.equal(Object.hasOwn(failure,'entry'),false);
  assert.deepEqual(calls,[{action:'read',id:'library-missing-method'}],
    'A failed exact lookup must not search or read a substitute implicitly.');
  assert.deepEqual(events.map(event=>event.status),['running','failed']);
  assert.deepEqual(failure.recovery.nextCall,{action:'search'});
  assert.equal(failure.recovery.replayOriginal,false);
  assert.match(failure.recovery.hint,/exact ID returned/);
  const validate = new Ajv({strict:false}).compile(skillsToolForTurn(false).inputSchema);
  assert.equal(validate(failure.recovery.nextCall),true,'Recovery must be available to a read-only caller.');
  assert.equal(inFlightEffectSignature(call),null);
  assert.equal(observeGoalToolOutcome(call,missing).kind,'recoverable_read_friction');
  const page = decode(await invoke(handler,failure.recovery.nextCall));
  assert.equal(Object.hasOwn(page.entries[0],'content'),false);
  const loaded = decode(await invoke(handler,{action:'read',id:page.entries[0].id}));
  assert.deepEqual(loaded.entry,entry,'The next explicit read uses the current owner document and revision.');
  assert.deepEqual(calls,[{action:'read',id:'library-missing-method'},{action:'search'},{action:'read',id:entry.id}]);
});

test('queryless Skills pages do not invent pagination for missing or invalid adapter offsets', async () => {
  for (const nextOffset of [undefined, null, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '5']) {
    const list = async () => ({entries:[], totalMatches:0, truncated:false,
      ...(nextOffset === undefined ? {} : {nextOffset})});
    const handler = createRetrievalToolHandler({cwd:process.cwd(), skillsCatalog:{list}});
    const result = decode(await invoke(handler, {action:'search'}));
    assert.match(result.hint, /Unfiltered catalog page/);
    assert.doesNotMatch(result.hint, /Next page:/, 'no next-page command for '+String(nextOffset));
  }
});

const invalidCalls = [
  ['create without content', {action:'create'}, /requires content/],
  ['create with a null document', {action:'create',content:null}, /Skill content must be/],
  ['create with an empty document', {action:'create',content:'   '}, /Skill content must be/],
  ['create with an oversized document', {action:'create',content:'# '+ 'x'.repeat(200000)}, /Skill content must be/],
  ['create without a top-level title', {action:'create',content:'## Only a subheading'}, /Start the skill with a Markdown title/],
  ['create with a chosen existing ID', {action:'create',content:'# New',id:'builtin-decomposition'}, /does not accept.*id/],
  ['create with a guessed revision', {action:'create',content:'# New',expectedRevision:0}, /does not accept.*expectedRevision/],
  ['save with revision zero', {action:'save',id:'builtin-decomposition',content:'# Existing',expectedRevision:0}, /expectedRevision must be an integer of at least 1/],
  ['save with a fractional revision', {action:'save',id:'builtin-decomposition',content:'# Existing',expectedRevision:1.5}, /expectedRevision must be an integer of at least 1/],

  ['search with a well-formed but irrelevant id', {action:'search', id:'library-modular-development'}, /does not accept.*id/],
  ['actual failed model search shape', {action:'search', id:'modular development', query:'modular development', limit:5}, /does not accept.*id/],
  ['read with a query', {action:'read', id:'builtin-decomposition', query:'text'}, /does not accept.*query/],
  ['read with a limit', {action:'read', id:'builtin-decomposition', limit:1}, /does not accept.*limit/],
  ['read with a search page', {action:'read', id:'builtin-decomposition', offset:0}, /does not accept.*offset/],
  ['read without its returned identifier', {action:'read'}, /requires.*id/],
  ['read with a path', {action:'read', id:'../secret'}, /Invalid retrieval entry ID/],
  ['read with an unreturned phrase', {action:'read', id:'modular development'}, /Invalid retrieval entry ID/],
  ['read with a null identifier', {action:'read', id:null}, /Invalid retrieval entry ID/],
  ['read with an empty identifier', {action:'read', id:''}, /Invalid retrieval entry ID/],
  ['search with null query', {action:'search', query:null}, /Search query must be/],
  ['search with an oversized query', {action:'search', query:'x'.repeat(257)}, /Search query must be/],
  ['search with an out-of-range limit', {action:'search', limit:51}, /Limit must be/],
  ['search with a negative page', {action:'search', offset:-1}, /offset/],
  ['search with a fractional page', {action:'search', offset:1.5}, /offset/],
  ['unknown action', {action:'publish', id:'builtin-decomposition'}, /Unknown knowledge action/],
];
for (const [name, args, expected] of invalidCalls) test('Skills rejects '+name+' before catalog dispatch', async () => {
  let calls = 0;
  const forbidden = () => { calls++; throw new Error('Catalog must not be called'); };
  const handler = createRetrievalToolHandler({cwd:process.cwd(), skillsCatalog:{list:forbidden, detail:forbidden, create:forbidden, save:forbidden}});
  await assert.rejects(invoke(handler,args), error => error.status === 400 && expected.test(error.message));
  assert.equal(calls, 0);
});

test('Runtime skill create publishes the closed document contract and positive save revision', async () => {
  const create = spec.inputSchema.oneOf.find(branch => branch.properties.action.const === 'create');
  assert.deepEqual(create.required, ['action','content']);
  assert.deepEqual(Object.keys(create.properties).sort(), ['action','content']);
  assert.equal(create.additionalProperties, false);
  assert.equal(spec.inputSchema.properties.expectedRevision.minimum, 1);
  const validate = new Ajv({strict:false}).compile(spec.inputSchema);
  assert.equal(validate({action:'create',content:'# A complete skill\n\nUse this method.'}), true);
  for (const args of [{action:'create'}, {action:'create',content:''},
    {action:'create',content:'# New',id:'user-chosen-id'},
    {action:'create',content:'# New',expectedRevision:0},
    {action:'create',content:'# New',query:'New'},
    {action:'save',id:'builtin-decomposition',content:'# Existing',expectedRevision:0}])
    assert.equal(validate(args), false, JSON.stringify(args));

  const content = '# Runtime Unicode Skill\r\n\r\nInspect → save → verify. 日本語 · café · 🙂\r\n';
  const calls = [], events = [];
  const entry = {id:'user-contract-fixture',revision:2,title:'Runtime Unicode Skill',content,source:'user'};
  const handler = createRetrievalToolHandler({cwd:process.cwd(),
    skillsCatalog:{create:async request => {calls.push(request);return entry;}},
    onEvent:event=>events.push(event)});
  assert.deepEqual(decode(await invoke(handler,{action:'create',content})),{entry});
  assert.deepEqual(calls,[{value:{content},createdBy:'agent'}]);
  assert.ok(events.some(event=>event.action==='create'&&event.status==='completed'&&event.id===entry.id&&event.revision===2));
});

test('read-only skill projection and routing expose only attached actions', () => {
  const original = structuredClone(spec);
  const readOnly = skillsToolForTurn(false);
  assert.deepEqual(readOnly.inputSchema.properties.action.enum,['search','read']);
  assert.deepEqual(readOnly.inputSchema.oneOf.map(branch=>branch.properties.action.const).sort(),['read','search']);
  assert.equal(Object.hasOwn(readOnly.inputSchema.properties,'content'),false);
  assert.equal(Object.hasOwn(readOnly.inputSchema.properties,'expectedRevision'),false);
  assert.doesNotMatch(readOnly.description,/\bcreate\b|\bsave\b/i);
  const validate = new Ajv({strict:false}).compile(readOnly.inputSchema);
  assert.equal(validate({action:'read',id:'builtin-decomposition'}),true);
  assert.equal(validate({action:'create',content:'# Forbidden'}),false);
  assert.equal(validate({action:'save',id:'builtin-decomposition',content:'# Forbidden',expectedRevision:1}),false);
  assert.deepEqual(spec,original,'capability projection must not mutate the full tool');
  assert.equal(skillsToolForTurn(true),spec);
  const guide = actions => capabilityGuidance([{...spec,inputSchema:{...spec.inputSchema,
    properties:{...spec.inputSchema.properties,action:{type:'string',enum:actions}}}}]);
  assert.match(guide(['search','read','create','save']),/Use create with content.*new Runtime skill/);
  assert.match(guide(['search','read','create','save']),/Use save with the existing skill ID and current revision/);
  assert.doesNotMatch(guide(['search','read']),/Use create with|Use save with/);
  assert.match(guide(['search','read','create']),/Use create with/);
  assert.doesNotMatch(guide(['search','read','create']),/Use save with/);
  assert.match(guide(['search','read','save']),/Use save with/);
  assert.doesNotMatch(guide(['search','read','save']),/Use create with/);
  assert.doesNotMatch(capabilityGuidance([spec],{editedDescriptions:['relay_skills']}),/Use create with|Use save with/,
    'owner-authored instructions retain their existing routing bypass');
});
