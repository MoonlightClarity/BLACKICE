import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import vm from 'node:vm';
import { browserFieldContext } from '../desktop/browser-field-context.mjs';
import { browserEditingHost, browserControlRole, browserControlDescriptor, browserAssociatedFileInput, browserPointerHitMatches } from '../desktop/browser-control-identity.mjs';

// Exercise the production renderer function and public driver read path. Only
// Electron and DOM boundaries are fixtures; no website or native app is opened.
const sourceURL = new URL('../desktop/browser-driver.mjs', import.meta.url);
const source = await readFile(sourceURL, 'utf8');
const snapshotSource = source.slice(source.indexOf('function pageSnapshot('), source.indexOf('\nasync function smoothPageScroll('));
const importKey = '__read_context_' + randomUUID().replaceAll('-', '');
const importSource = source.replace("import { BrowserWindow, session } from 'electron';", `const {BrowserWindow,session}=globalThis[${JSON.stringify(importKey)}];`).replace(/from '(\.\.?\/[^']+)'/g, (_all, relative) => `from '${new URL(relative, sourceURL).href}'`);
globalThis[importKey] = { BrowserWindow: class {}, session: {} };
let ElectronBrowserDriver;
try { ({ ElectronBrowserDriver } = await import('data:text/javascript;base64,' + Buffer.from(importSource).toString('base64'))); } finally { delete globalThis[importKey]; }

const text = value => ({ nodeType: 3, textContent: value });
function element(tag, value = '', options = {}) {
  const attributes = options.attributes || {}, children = options.children || [], childNodes = options.childNodes || (value ? [text(value), ...children] : children);
  return {
    tagName: tag.toUpperCase(), children, childNodes, tabIndex: -1, isConnected: true,
    ...options, getAttribute: name => attributes[name] || null,
    getBoundingClientRect: () => ({ width: 100, height: 24 }),
    get textContent() { return childNodes.map(node => node.textContent || '').join(''); }
  };
}
function domFixture(children, protectedFields = []) {
  const descendants = nodes => nodes.flatMap(node => [node, ...descendants(node.children || [])]);
  const key = '__snapshot_fixture', document = { forms: [], title: 'Role fixture', readyState: 'complete', documentElement: { children: [element('body', '', { children })] }, getElementById: () => null,
    querySelectorAll: selector => selector === 'input,select,textarea' ? descendants(children).filter(node => ['INPUT', 'SELECT', 'TEXTAREA'].includes(node.tagName)) : [] };
  const linkParents = (node, parent = null) => {
    node.parentNode = parent; node.parentElement = parent?.tagName ? parent : null;
    for (const child of node.childNodes || node.children || []) linkParents(child, node);
    if (node.shadowRoot) { node.shadowRoot.host = node; linkParents(node.shadowRoot); }
  };
  linkParents(document.documentElement);
  const context = vm.createContext({ document, location: { href: 'https://jobs.example.test/role' }, getComputedStyle: el => ({ display: el.hidden ? 'none' : 'block', visibility: el.invisible ? 'hidden' : 'visible' }), [key]: { document, prefix: 'old', credentialFields: new WeakSet(protectedFields) } });
  const run = (query = '', readContext = false) => JSON.parse(JSON.stringify(vm.runInContext(`(${snapshotSource})(${JSON.stringify(key)},"current",${JSON.stringify(query)},${readContext},((el,role=(${browserControlRole})(el,${browserEditingHost}))=>(${browserControlDescriptor})(el,role,${browserEditingHost})),${browserAssociatedFileInput.toString()},${browserPointerHitMatches.toString()},(el=>(${browserControlRole})(el,${browserEditingHost})),null,null,null,null,null,${browserFieldContext.toString()},null,${browserEditingHost.toString()})`, context)));
  return { key, context, run };
}
test('rich editor formatting descendants supply content without becoming independent textbox references', () => {
  const editable = (tag, label, children = [], extra = {}) => element(tag, '', {
    isContentEditable: true, attributes: { 'aria-label': label, ...extra }, children
  });
  const host = editable('div','Composer',[
    editable('p','Composer',[editable('br','Formatting break')]),
    editable('span','Explicit editor',[],{contenteditable:'plaintext-only'}),
    element('span','',{attributes:{contenteditable:'false'},children:[editable('div','Island editor')]}),
    element('span','Format action',{isContentEditable:true,childElementCount:0,onclick() {}}),
    element('button','Keep button',{isContentEditable:true}),
    element('a','Keep link',{isContentEditable:true}),
  ],{contenteditable:'true'});
  const fixture = domFixture([host,editable('div','Separate editor')]);
  const result = fixture.run().elements;
  assert.deepEqual(result.filter(item => item.role === 'textbox').map(item => item.name),
    ['Composer','Explicit editor','Island editor','Separate editor']);
  assert.ok(result.some(item => item.role === 'clickable' && item.name === 'Format action'));
  assert.ok(result.some(item => item.role === 'button' && item.name === 'Keep button'));
  assert.ok(result.some(item => item.role === 'link' && item.name === 'Keep link'));
  assert.equal(fixture.run('Composer').elements.filter(item => item.role === 'textbox').length,1);
});

test('focusing a choice keeps its control first while the question and its answers stay in reading order', () => {
  const yes = element('button', 'Yes'), no = element('button', 'No');
  const question = element('label', 'Can you attend the meeting?');
  const fixture = domFixture([element('h1', 'Application'), question, yes, no, element('button', 'Submit')]);
  const expected = ['Application', 'Can you attend the meeting?', 'Yes', 'No', 'Submit'];
  const before = fixture.run();
  assert.deepEqual(before.text.split('\n'), expected);
  const yesRef = before.elements.find(control => control.name === 'Yes').ref;
  fixture.context.document.activeElement = yes;
  const after = fixture.run();
  assert.equal(after.elements[0].ref, yesRef);
  assert.equal(after.elements[0].focused, true);
  assert.deepEqual(after.text.split('\n'), expected);
});

test('unfiltered text keeps nested inline content between its surrounding text nodes', () => {
  const inline = element('strong', 'middle');
  const sentence = element('p', '', {children:[inline], childNodes:[text('Before'), inline, text('after')]});
  assert.deepEqual(domFixture([sentence]).run().text.split('\n'), ['Before','middle','after']);
});

test('closed native details omit body controls, text and semantic records while preserving the first summary', () => {
  const summaryChild = element('button', 'Summary action');
  const summary = element('summary', 'Disclosure', {children:[summaryChild]});
  const button = element('button', 'Collapsed action');
  const status = element('output', 'Collapsed status', {id:'collapsed-status'});
  status.attributes = [{name:'id',value:'collapsed-status'}];
  const laterSummary = element('summary', 'Later summary');
  const nestedButton = element('button', 'Nested collapsed action');
  const nested = element('details', '', {open:false,children:[element('summary','Nested disclosure'),nestedButton]});
  const details = element('details', 'Direct collapsed text', {open:false,children:[summary,button,status,laterSummary,nested]});
  const f = domFixture([details,element('p','Visible after disclosure')]);
  const originalQuery = f.context.document.querySelectorAll;
  f.context.document.querySelectorAll = selector =>
    selector === 'output,[role="status"],[role="alert"],tr' || selector === '#collapsed-status' ? [status] : originalQuery(selector);
  f.context.CSS = {escape:value=>value};
  // A focus/region priority pass must not bypass the disclosure visibility.
  f.context.document.activeElement = button;
  const closed = f.run();
  assert.ok(closed.elements.some(item=>item.tag==='summary'&&item.name.includes('Disclosure')));
  assert.ok(closed.elements.some(item=>item.name==='Summary action'));
  assert.ok(!closed.elements.some(item=>/Collapsed|Later summary|Nested/.test(item.name)));
  assert.doesNotMatch(closed.text,/Collapsed|Direct collapsed|Later summary|Nested/);
  assert.match(closed.text,/Visible after disclosure/);
  assert.equal(closed.semanticRecords,undefined);
  assert.deepEqual(f.run('Collapsed').elements,[]);
  assert.equal(f.run('Collapsed',true).text,'');
  details.open = true;
  const opened = f.run();
  assert.ok(opened.elements.some(item=>item.name==='Collapsed action'));
  assert.ok(opened.elements.some(item=>item.name==='Later summary'));
  assert.ok(opened.elements.some(item=>item.name==='Nested disclosure'));
  assert.ok(!opened.elements.some(item=>item.name==='Nested collapsed action'));
  assert.match(opened.text,/Direct collapsed text/);
  assert.deepEqual(opened.semanticRecords.map(item=>item.text),['Collapsed status']);
  nested.open = true;
  assert.ok(f.run().elements.some(item=>item.name==='Nested collapsed action'));
});

test('native snapshot distinguishes unchecked, selected and unknown controls in the observed form', () => {
  const form = {id:'app-form'};
  const fields = [element('input','',{type:'checkbox',checked:false,form,attributes:{'aria-label':'Consent'}}),
    element('input','',{type:'radio',checked:true,form,attributes:{'aria-label':'Choice'}}),
    element('select','',{type:'select-one',selectedIndex:1,options:[{label:'A',value:'a'},{label:'B',value:'b'}],form,attributes:{'aria-label':'Region'}}),
    element('div','',{tabIndex:0,checked:false,attributes:{role:'checkbox','aria-label':'Custom'}})];
  const records = domFixture(fields).run().elements;
  assert.equal(records.find(e=>e.name==='Consent').checked,false);
  assert.equal(records.find(e=>e.name==='Choice').checked,true);
  assert.equal(records.find(e=>e.name==='Region').selectedIndex,1);
  assert.equal(records.find(e=>e.name==='Region').formId,form.id);
  assert.equal(Object.hasOwn(records.find(e=>e.name==='Custom'),'checked'),false);
});

test('custom widget state comes from explicit ARIA and native checkbox remains authoritative', () => {
  const control=(tag,role,name,attrs={},extra={})=>element(tag,'',{...extra,attributes:{role,'aria-label':name,...attrs}});
  const nodes=[
    control('div','checkbox','Mixed',{'aria-checked':'mixed'}),control('div','checkbox','Unknown',{'aria-checked':'other'},{checked:true}),
    control('div','switch','Off',{'aria-checked':'false'}),control('li','option','Blue',{'aria-selected':'false'}),
    control('div','option','Absent'),control('a','combobox','Country',{'aria-expanded':'true','aria-readonly':'true'}),
    control('input','checkbox','Native',{'aria-checked':'true'},{type:'checkbox',checked:false})];
  const fields=new Map(domFixture(nodes).run().elements.map(e=>[e.name,e]));
  assert.equal(fields.get('Mixed').checked,'mixed');assert.equal(fields.get('Unknown').checked,undefined);
  assert.equal(fields.get('Off').checked,false);assert.equal(fields.get('Blue').selected,false);
  assert.equal(fields.get('Absent').selected,undefined);assert.equal(fields.get('Country').readOnly,true);
  assert.equal(fields.get('Country').expanded,'true');assert.equal(fields.get('Native').checked,false);
});

function roleFixture() {
  const password = element('input', '', { type: 'password', value: 'PASSWORD_VALUE_SECRET', attributes: { 'aria-label': 'Password' } });
  const opaque = element('textarea', 'OPAQUE_PASSWORD_SECRET', { type: 'text', value: 'OPAQUE_PASSWORD_SECRET', attributes: { 'aria-label': 'Protected field' } });
  const children = [
    element('p', 'Far unrelated content ' + 'unrelated '.repeat(12000)),
    element('p', 'Role summary'), element('h2', 'About the role'),
    element('p', 'Build resilient customer systems.'), element('h3', 'Requirements'),
    element('p', 'Three years of Python experience.'),
    element('div', '', { hidden: true, children: [element('p', 'HIDDEN_JOB_SECRET')] }),
    element('script', 'SCRIPT_JOB_SECRET'),
    element('p', 'Remote within the United States.'), element('p', 'Authorization to work is required.'),
    element('p', 'Salary range: $90,000 to $120,000.'), element('button', 'Apply now'),
    element('p', 'Eighth visible context line.'), password, opaque, element('p', 'OUTSIDE_CONTEXT_SECTION ' + 'huge '.repeat(10000))
  ];
  return domFixture(children, [opaque]);
}

test('queried read includes exactly eight following text nodes while snapshot keeps exact filtering and credentials remain readable', () => {
  const f = roleFixture();
  const all = f.run(); assert.ok(all.elements.some(item => item.name === 'Apply now'));
  const priorRefs = new Set(all.elements.filter(item => item.name !== 'About the role').map(item => item.ref));
  const snapshot = f.run('About the role');
  assert.equal(snapshot.text, 'About the role'); assert.equal(snapshot.textContext, undefined);
  assert.deepEqual(snapshot.elements.map(item => item.name), ['About the role']);
  const read = f.run('About the role', true);
  for (const wanted of ['Role summary', 'About the role', 'Build resilient customer systems.', 'Requirements', 'Three years of Python experience.', 'Remote within the United States.', 'Salary range:', 'Eighth visible context line.']) assert.ok(read.text.includes(wanted), wanted);
  assert.doesNotMatch(read.text, /Far unrelated content|OUTSIDE_CONTEXT_SECTION|HIDDEN_JOB_SECRET|SCRIPT_JOB_SECRET|PASSWORD_.*SECRET/);
  assert.deepEqual(read.elements, snapshot.elements, 'Text context must not grant refs to nearby unmatched controls.');
  assert.deepEqual(read.textContext, { matches: 1, before: 1, after: 8 });
  assert.ok(read.text.length <= 22000);
  for (const ref of priorRefs) assert.equal(f.context[f.key].elements.has(ref), true, 'Earlier observed controls remain available within the same document.');
  assert.ok(f.context[f.key].elements.size <= 800, 'Retained renderer references stay bounded.');
  const secretSearch = f.run('PASSWORD', true); assert.match(secretSearch.text, /OPAQUE_PASSWORD_SECRET/);
  assert.deepEqual(secretSearch.elements.map(item => item.name), ['Password', 'Protected field']);
  assert.deepEqual(secretSearch.elements.map(item => item.value), ['PASSWORD_VALUE_SECRET', 'OPAQUE_PASSWORD_SECRET'], 'Ordinary password and formerly opaque fields are observable after credential opacity removal.');
});

test('exact snapshot reports an adjacent visible text node without granting additional controls', () => {
  // Separate text nodes as observed in the OCHIN listing.
  const value = element('span', '74,500 - 111,000');
  const container = element('div', '', {children:[value], childNodes:[text('Salary Description'), value, text('Details')]});
  const f = domFixture([container]);
  const snapshot = f.run('salary');
  assert.equal(snapshot.text, 'Salary Description');
  assert.deepEqual(snapshot.elements, []);
  assert.deepEqual(snapshot.matchedPassage, {match:'Salary Description', followingText:'74,500 - 111,000', truncated:false});
  for (const result of [f.run(), f.run('salary', true), f.run('missing')]) assert.equal(result.matchedPassage, undefined);
  assert.equal(domFixture([container, element('button', 'Salary')]).run('salary').matchedPassage, undefined);
});

test('passages exclude hidden and field text, stop at the first pair and bound both strings', () => {
  const hidden=element('div', '', {hidden:true,children:[element('p','HIDDEN')]});
  const f=domFixture([element('p','a'.repeat(450)+' Salary'), hidden,
    element('textarea','PRIVATE'),element('p','UNRENDERED',{invisible:true}),element('span','x'.repeat(600)),
    element('p','Salary again'),element('p','later')]);
  const result=f.run('Salary');
  assert.equal(result.matchedPassage.truncated,true);
  assert(result.matchedPassage.match.endsWith(' Salary'));
  assert(result.matchedPassage.match.length<=256);
  assert.equal(result.matchedPassage.followingText,'x'.repeat(256));
  assert.equal(domFixture([element('p','Salary')]).run('Salary').matchedPassage,undefined);
});

test('a page publishes at most one passage within its text budget and none alongside matched controls', async () => {
  async function inspect(mainText, chosenChild) {
    const main=readableFrame(domFixture([element('p',mainText),element('p','main value')]));
    const child={...readableFrame(domFixture(chosenChild)),routingId:13,parent:main};
    main.framesInSubtree=[main,child];
    const f=frameFixture(()=>main);
    f.driver.frameEmbeddingVisibility=async()=>({state:'visible'});
    return (await f.driver.perform({action:'snapshot',tabId:f.tab.id,query:'Salary'})).frames;
  }
  const pair=[element('p','Salary'),element('p','child value')];
  const both=await inspect('Salary',pair);
  assert.equal(both.length,2);
  assert.deepEqual(both.map(f=>f.matchedPassage?.followingText),['main value',undefined]);
  const control=await inspect('Salary',[element('button','Salary')]);
  assert(control[1].elements.length>0);
  assert(control.every(f=>!f.matchedPassage));
  const full=await inspect('Salary'+'x'.repeat(22000),[element('p','Salary'+'y'.repeat(10000))]);
  assert.equal(full.reduce((sum,f)=>sum+f.text.length,0),24000);
  assert(full.every(f=>!f.matchedPassage));
});

test('a huge adjacent paragraph cannot bury the match and context stays within per-node and total caps', () => {
  const f = domFixture([element('p', 'Previous paragraph '.repeat(10000)), element('h2', 'About the role'), element('p', 'Required: Python and SQL.'), ...Array.from({ length: 20 }, (_, index) => element('p', `Large context ${index}: ` + 'details '.repeat(1500)))]);
  const read = f.run('About the role', true);
  assert.match(read.text, /About the role/); assert.match(read.text, /Required: Python and SQL/);
  assert.equal(read.truncated, true); assert.ok(read.text.length <= 22000);
  assert.ok(read.text.split('\n').every(value => value.length <= 2000));
  assert.doesNotMatch(read.text, /Large context 8:/);
  const giantMatch = domFixture([element('p', 'prefix '.repeat(10000) + 'About the role' + ' suffix'.repeat(10000))]).run('About the role', true);
  assert.match(giantMatch.text, /About the role/); assert.ok(giantMatch.text.length <= 2000);
});

test('queried read limits matching passages and text-node scans even inside one large element', () => {
  const children = Array.from({ length: 20 }, (_, index) => [element('h2', `Section needle ${index}`), ...Array.from({ length: 9 }, (_, line) => element('p', `Passage ${index} detail ${line}`))]).flat();
  const read = domFixture(children).run('Section needle', true);
  assert.equal(read.textContext.matches, 12); assert.equal(read.truncated, true);
  assert.match(read.text, /Section needle 11/); assert.doesNotMatch(read.text, /Section needle 12|Passage 12 detail/);
  let inspected = 0;
  const nodes = Array.from({ length: 17000 }, () => ({ nodeType: 3, get textContent() { inspected++; return 'No matching content'; } }));
  const bounded = domFixture([element('p', '', { childNodes: nodes })]).run('unseen query', true);
  assert.equal(inspected, 16000); assert.equal(bounded.truncated, true); assert.equal(bounded.text, '');
});

test('the actual public read path opts into context and retains observed same-document refs; no-query reads remain unchanged', async () => {
  const f = roleFixture(), frame = { processId: 1, routingId: 1, framesInSubtree: [], executeJavaScript: async code => JSON.parse(JSON.stringify(vm.runInContext(code, f.context))) };
  const tab = { id: 'tab-one', revision: 1, refs: new Map(), suspendedWork: new Set(), window: { isDestroyed: () => false, webContents: { mainFrame: frame, getURL: () => 'https://jobs.example.test/role', getTitle: () => 'Role fixture' } } };
  const driver = Object.create(ElectronBrowserDriver.prototype);
  Object.assign(driver, { key: f.key, tabs: new Map([[tab.id, tab]]), activeTab: tab.id, activate: async () => {}, settle: async () => {}, pageWork: async (_tab, work) => work, status: () => ({ tabs: [{ tabId: tab.id }] }) });
  const all = await driver.perform({ action: 'snapshot', tabId: tab.id });
  const oldApplyRef = all.frames[0].elements.find(item => item.name === 'Apply now').ref;
  assert.equal(tab.refs.has(oldApplyRef), true);
  const snapshot = await driver.perform({ action: 'snapshot', tabId: tab.id, query: 'About the role' });
  const read = await driver.perform({ action: 'read', tabId: tab.id, query: 'About the role' });
  assert.equal(snapshot.frames[0].text, 'About the role'); assert.match(read.frames[0].text, /Three years of Python/);
  assert.equal(tab.refs.has(oldApplyRef), true, 'A filtered read must not retire a control observed earlier on the same page.');
  assert.ok(read.frames[0].elements.every(item => tab.refs.has(item.ref)));
  assert.ok(tab.refs.size <= 800); assert.ok(f.context[f.key].elements.size <= 800);
  const unfilteredSnapshot = await driver.perform({ action: 'snapshot', tabId: tab.id });
  const unfilteredRead = await driver.perform({ action: 'read', tabId: tab.id });
  assert.deepEqual(unfilteredRead, unfilteredSnapshot); assert.equal(unfilteredRead.frames[0].textContext, undefined);
});

function frameFixture(mainFrame) {
  let activations = 0, settlements = 0, acquisitions = 0;
  const timeouts = [], contents = { getURL: () => 'https://jobs.example.test/role', getTitle: () => 'Role fixture', loadURL: () => assert.fail('Snapshot recovery must never navigate or replay input.') };
  Object.defineProperty(contents, 'mainFrame', { get() { acquisitions++; return mainFrame(); } });
  const tab = { id: 'tab-one', revision: 7, mainRevision: 7, frameRevisions: new Map(), refs: new Map([['stale-ref', {}]]), suspendedWork: new Set(), window: { isDestroyed: () => false, webContents: contents } };
  const driver = Object.create(ElectronBrowserDriver.prototype);
  Object.assign(driver, { key: '__snapshot_fixture', tabs: new Map([[tab.id, tab]]), activeTab: tab.id, activate: async () => { activations++; }, settle: async () => { settlements++; }, pageWork: async (_tab, work, _signal, timeout) => { timeouts.push(timeout); return work; }, status: () => ({ tabs: [{ tabId: tab.id }] }) });
  return { driver, tab, timeouts, get counts() { return { activations, settlements, acquisitions }; } };
}

const disposed = () => new Error('Render frame was disposed before WebFrameMain could be accessed');
const readableFrame = dom => ({ processId: 9, routingId: 12, url: 'https://jobs.example.test/role', framesInSubtree: [], executeJavaScript: async code => JSON.parse(JSON.stringify(vm.runInContext(code, dom.context))) });
const singleAdmission = f => { assert.equal(f.counts.activations, 1); assert.equal(f.counts.settlements, 1); };

for (const phase of ['enumeration', 'metadata', 'execution']) test(`a disposed frame during ${phase} is reacquired once for the current read without replaying the preceding action`, async () => {
  const dom = roleFixture(), fresh = readableFrame(dom); let current, disposals = 0, freshExecutions = 0;
  const executeFresh = fresh.executeJavaScript; fresh.executeJavaScript = async code => { freshExecutions++; return executeFresh(code); };
  const stale = { processId: 1, routingId: 2, framesInSubtree: [], executeJavaScript: async () => failDisposed() };
  const failDisposed = () => { disposals++; current = fresh; throw disposed(); };
  current = stale;
  Object.defineProperty(stale, 'url', { get() { assert.equal(current, stale, 'Error handling must not read the disposed frame URL.'); return 'https://jobs.example.test/role'; } });
  if (phase === 'enumeration') Object.defineProperty(stale, 'framesInSubtree', { get: failDisposed });
  if (phase === 'metadata') Object.defineProperty(stale, 'processId', { get: failDisposed });
  const f = frameFixture(() => current);
  const read = await f.driver.perform({ action: 'read', tabId: f.tab.id, query: 'About the role' });
  assert.match(read.frames[0].text, /Three years of Python/); assert.equal(read.frames[0].frame, '9-12');
  singleAdmission(f); assert.equal(disposals, 1); assert.equal(freshExecutions, 1);
  assert.equal(f.timeouts.length, phase === 'execution' ? 2 : 1, 'Only the failed read is retried.');
  assert.equal(f.tab.refs.has('stale-ref'), false); assert.equal(f.tab.refs.size, 1);
  assert.ok([...f.tab.refs.keys()].every(ref => ref.startsWith('7-0-9-12:')));
  assert.ok([...f.tab.refs.values()].every(frame => frame === fresh));
  assert.ok([...f.tab.refs.keys()].every(ref => f.driver.referenceCurrent(f.tab, ref, read.documentId)));
});

test('repeated disposal stays bounded, ordinary frame errors are not retried, and partial reads keep their successful frames', async () => {
  let executions = 0;
  const stale = { processId: 1, routingId: 2, url: 'https://jobs.example.test/child', framesInSubtree: [], executeJavaScript: async () => { executions++; throw disposed(); } };
  const repeated = frameFixture(() => stale), failed = await repeated.driver.perform({ action: 'snapshot', tabId: repeated.tab.id });
  assert.deepEqual(failed.frames, []); assert.equal(failed.frameErrors.length, 1); assert.match(failed.frameErrors[0].error, /disposed/);
  singleAdmission(repeated); assert.equal(executions, 2); assert.equal(repeated.timeouts.length, 2); assert.equal(repeated.tab.refs.size, 0);
  let ordinaryExecutions = 0;
  const ordinary = frameFixture(() => ordinaryFrame), ordinaryFrame = { processId: 1, routingId: 2, url: 'https://jobs.example.test/role', framesInSubtree: [], executeJavaScript: async () => { ordinaryExecutions++; throw new Error('Unrelated inspection failure'); } };
  const ordinaryFailure = await ordinary.driver.perform({ action: 'read', tabId: ordinary.tab.id });
  singleAdmission(ordinary); assert.equal(ordinaryExecutions, 1); assert.match(ordinaryFailure.frameErrors[0].error, /Unrelated inspection failure/);
  const dom = roleFixture(), fresh = readableFrame(dom); stale.parent = fresh; fresh.framesInSubtree = [fresh, stale];
  let mainExecutions = 0; const executeFresh = fresh.executeJavaScript;
  fresh.executeJavaScript = async code => { mainExecutions++; return executeFresh(code); };
  executions = 0;
  const partial = frameFixture(() => fresh), result = await partial.driver.perform({ action: 'read', tabId: partial.tab.id });
  assert.equal(result.frames.length, 1); assert.equal(result.frames[0].frame, '9-12'); assert.equal(result.frameErrors.length, 1);
  singleAdmission(partial); assert.equal(mainExecutions, 1); assert.equal(executions, 1, 'A successful partial observation is not replayed.');
});

test('queried child reads share one post-match allowance and expose exact uninspected frame counts', async t => {
  let now = 0;
  t.mock.method(Date, 'now', () => now);
  const main = readableFrame(domFixture([element('button', 'Email')]));
  const children = Array.from({length:32}, (_, index) => ({
    processId:10, routingId:index, parent:main, url:'https://jobs.example.test/child-' + index,
    executeJavaScript:async () => { executed.push(index); return {elements:[], text:'', readyState:'complete'}; }
  }));
  main.framesInSubtree = [main, ...children];
  const f = frameFixture(() => main), executed = [], deadlines = [];
  f.driver.frameEmbeddingVisibility = async (_tab, _frame, _signal, _cache, deadline) => {
    deadlines.push(deadline); now += Math.min(400, deadline - now); return {state:'visible'};
  };
  const observed = await f.driver.perform({action:'snapshot', tabId:f.tab.id, query:'Email'});
  assert.deepEqual(deadlines, [1000,1000,1000], 'All child embedding and renderer probes share one absolute deadline.');
  assert.equal(now, 1000);
  assert.deepEqual(executed, [0,1], 'No renderer code starts after the remaining budget is spent on its embedding check.');
  assert.deepEqual(f.timeouts, [5000,500,200]);
  assert.deepEqual(observed.frameCoverage, {totalFrames:33, skippedByTimeLimit:27, skippedByFrameLimit:3});
  assert.equal(observed.frames.length, 3);
  assert.equal(observed.frames[0].elements[0].name, 'Email');

  // Without a main match the longer existing search budget remains available.
  now = 0; deadlines.length = 0; executed.length = 0;
  f.driver.frameEmbeddingVisibility = async (_tab, _frame, _signal, _cache, deadline) => {
    deadlines.push(deadline); return {state:'visible'};
  };
  const missing = await f.driver.perform({action:'read', tabId:f.tab.id, query:'No such label'});
  assert.equal(executed.length, 29);
  assert.ok(deadlines.every(limit => limit === 7000));
  assert.deepEqual(missing.frameCoverage, {totalFrames:33, skippedByTimeLimit:0, skippedByFrameLimit:3});
});

test('frame reacquisition shares the original read deadline and cancellation forbids its retry', async t => {
  let now = 0; t.mock.method(Date, 'now', () => now);
  const dom = roleFixture(), fresh = readableFrame(dom); let current;
  const stale = { processId: 1, routingId: 2, url: 'https://jobs.example.test/role', framesInSubtree: [], executeJavaScript: async () => { await Promise.resolve(); now = 6500; current = fresh; throw disposed(); } };
  current = stale;
  const f = frameFixture(() => current);
  const read = await f.driver.perform({ action: 'read', tabId: f.tab.id, query: 'About the role' });
  assert.equal(read.frames.length, 1); assert.deepEqual(f.timeouts, [5000, 500]); singleAdmission(f);
  const controller = new AbortController(), cancelledFrame = {};
  Object.defineProperty(cancelledFrame, 'framesInSubtree', { get() { controller.abort(); throw disposed(); } });
  const stopped = frameFixture(() => cancelledFrame);
  await assert.rejects(stopped.driver.perform({ action: 'snapshot', tabId: stopped.tab.id }, { signal: controller.signal }), { name: 'AbortError' });
  assert.equal(stopped.counts.acquisitions, 1);
  assert.equal(stopped.tab.refs.has('stale-ref'), true, 'Cancelling a read does not erase prior observations.');
  await assert.rejects(stopped.driver.element(stopped.tab, { ref: 'stale-ref' }, 'click'), { code: 'BROWSER_REF_STALE' });
  assert.equal(stopped.tab.refs.has('stale-ref'), false, 'A reference whose frame has since been disposed is retired before any action.');
});

test('replacement during a read publishes only a fresh observation and repeated churn stays bounded', async () => {
  const dom = roleFixture(), fresh = readableFrame(dom); let current, staleExecutions = 0;
  const stale = { ...readableFrame(dom), processId: 1, routingId: 2, executeJavaScript: async () => { staleExecutions++; current = fresh; return { elements: [{ ref: 'obsolete-observation' }], text: 'obsolete text' }; } };
  current = stale;
  const recovered = frameFixture(() => current), result = await recovered.driver.perform({ action: 'snapshot', tabId: recovered.tab.id });
  assert.equal(staleExecutions, 1); assert.equal(result.frames[0].frame, '9-12'); assert.equal(recovered.tab.refs.has('obsolete-observation'), false);
  let churn = 0;
  const replacement = () => ({ ...readableFrame(dom), processId: 10 + churn, executeJavaScript: async () => { churn++; current = replacement(); return { elements: [{ ref: 'never-publish' }], text: 'changing' }; } });
  current = replacement();
  const repeated = frameFixture(() => current);
  await assert.rejects(repeated.driver.perform({ action: 'snapshot', tabId: repeated.tab.id }), { code: 'BROWSER_SNAPSHOT_DOCUMENT_CHANGED' });
  assert.equal(churn, 2); assert.equal(repeated.tab.refs.has('never-publish'), false); singleAdmission(repeated);
});

test('snapshot traverses hidden visibility for visible overrides but never display-none subtrees', () => {
  const subject = element('input', '', { type: 'text', attributes: { 'aria-label': 'Subject' } });
  const body = element('div', 'Visible message text', { isContentEditable: true, attributes: { 'aria-label': 'Message Body' } });
  const displayNone = element('div', '', { hidden: true, children: [element('button', 'DISPLAY_NONE_TEXT')] });
  const hiddenInput = element('input', 'HIDDEN_TEXT', { invisible: true, type: 'text', attributes: { 'aria-label': 'HIDDEN_INPUT' } });
  const hidden = element('div', 'HIDDEN_WRAPPER_TEXT', { invisible: true, children: [
    hiddenInput, displayNone, element('div', 'HIDDEN_NESTED_TEXT', { invisible: true, children: [subject, body] }),
  ], shadowRoot: {children: [element('button', 'Attach files')]} });
  const f = domFixture([hidden]);
  const all = f.run();
  assert.deepEqual(all.elements.map(i => i.name), ['Attach files', 'Subject', 'Message Body']);
  assert.deepEqual(all.observationDiagnostics, {visibleControlsUnderHiddenAncestor:3});
  assert.match(all.text, /Visible message text/);
  assert.doesNotMatch(JSON.stringify(all), /HIDDEN_|DISPLAY_NONE_/);
  const matches = f.run('Subject');
  assert.deepEqual(matches.elements, all.elements.filter(item => item.name === 'Subject'));
  assert.deepEqual(matches.observationDiagnostics, {visibleControlsUnderHiddenAncestor:1});
  assert.equal(f.run('no match').observationDiagnostics, undefined);
  assert.equal(f.context[f.key].elements.get(matches.elements[0].ref), subject);
});


test('renderer observations report native and explicit ARIA requirements, not label guesses', () => {
  const field = (tag, name, selector, ariaRequired) => element(tag, '', {
    attributes: { 'aria-label': name, ...(ariaRequired === undefined ? {} : { 'aria-required': ariaRequired }) },
    matches: candidate => candidate === selector
  });
  const f = domFixture([
    field('input', 'Name', ':required', 'false'),
    field('input', 'LinkedIn URL', ':optional'),
    field('textarea', 'Describe your experience', ':optional', 'true'),
    field('div', 'Custom required', undefined, 'true'),
    field('div', 'Custom optional', undefined, 'false'),
    field('div', 'Unhandled ARIA token *', undefined, 'maybe'),
    field('button', 'Submit *')
  ].map(node => (node.tagName === 'DIV' ? { ...node, tabIndex: 0 } : node)));
  const all = f.run();
  assert.deepEqual(all.elements.map(({ name, required }) => [name, required]), [
    ['Name', true], ['LinkedIn URL', false], ['Describe your experience', true],
    ['Custom required', true], ['Custom optional', false], ['Unhandled ARIA token *', undefined], ['Submit *', undefined]
  ]);
  for (const mode of [false, true]) assert.equal(f.run('Describe your experience', mode).elements[0].required, true);
});


function fieldRow(caption, control, siblings = []) {
  return element('div', '', { children: [caption, element('div', '', { children: [control, ...siblings] })] });
}

test('unnamed fields expose literal nearby captions and DOM identifiers without changing native semantics', () => {
  const definitions = [
    ['First name*', 'first', 'input'], ['Last name*', 'last', 'input'],
    ['Email address*', 'email', 'input'], ['Phone*', 'phone', 'input'],
    ['What is your work authorization status?*', 'auth', 'select']
  ];
  const fields = definitions.map(([caption, key, tag]) => {
    const control = element(tag, '', { type: tag === 'select' ? 'select-one' : 'text',
      options: [], matches: value => value === ':optional', attributes: { id: 'field-' + key, name: key } });
    const label = element('div', '', { children: [element('span', caption.slice(0,-1)), element('sup','*')] });
    return fieldRow(label, control);
  });
  const f = domFixture([element('form', '', { children: fields })]);
  const observations = f.run().elements;
  assert.equal(observations.length, definitions.length);
  for (const [index, [caption, key]] of definitions.entries()) {
    const item = observations[index];
    assert.equal(item.name, '');
    assert.equal(item.required, false);
    assert.deepEqual(item.fieldContext, { domId: 'field-' + key, domName: key, precedingText: caption });
    for (const query of [caption.toUpperCase(), 'field-' + key]) {
      for (const read of [false, true]) assert.deepEqual(f.run(query, read).elements.map(row => row.ref), [item.ref]);
    }
  }
});

test('field context omits ambiguous, hidden and interactive captions and preserves native and ARIA labels', () => {
  const unnamed = id => element('input', '', { type:'text', attributes:{id} });
  const native = unnamed('native');
  native.labels = [element('label','Native label')];
  const declared = element('input','',{ type:'text', matches: value => value === ':required', attributes:{'aria-label':'Explicit label'} });
  const controls = domFixture([
    fieldRow(element('div','Shared caption*'), unnamed('a'), [unnamed('b')]),
    fieldRow(element('div','Hidden caption*', {hidden:true}), unnamed('hidden')),
    fieldRow(element('div','', {children:[element('button','Other action')]}), unnamed('interactive')),
    fieldRow(element('label','Wrong target*', {htmlFor:'other'}), unnamed('wrong-for')),
    fieldRow(element('div','x'.repeat(301)), unnamed('overlong')),
    fieldRow(element('div','Different caption*'), native),
    fieldRow(element('div','Different caption*'), declared),
    element('div','', {children:[element('div','Neighboring field*'), element('div','', {
      shadowRoot:{ children:[unnamed('shadow-child')] } })]})
  ]).run().elements;
  for (const id of ['a','b','hidden','interactive','wrong-for','overlong','shadow-child']) {
    assert.deepEqual(controls.find(item=>item.fieldContext?.domId===id).fieldContext,{domId:id});
  }
  // Native DOM identity must remain visible even when the input has a label:
  // dynamic forms may change the accessible label as values are entered.
  assert.deepEqual(controls.find(item=>item.name==='Native label').fieldContext,{domId:'native'});
  assert.deepEqual(controls.filter(item=>item.name==='Explicit label').map(item=>[item.required,item.fieldContext]), [[true,undefined]]);
  assert.ok(!controls.some(item=>item.fieldContext?.precedingText));
});

test('native tool and durable direct reads carry frame-local field context and scoped refs', async t => {
  const { BrowserWorkspace, createBrowserToolHandler } = await import('../lib/browser.mjs');
  const { DirectExecutionAPI } = await import('../lib/direct-execution-api.mjs');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const frameFor = (label, id) => readableFrame(domFixture([
    fieldRow(element('div', label), element('input','',{type:'text',attributes:{id}}))
  ]));
  const main = frameFor('Main contact*','field-contact');
  const child = { ...frameFor('Child contact*','field-contact'), routingId:13, parent:main };
  main.framesInSubtree = [main, child];
  const {driver,tab} = frameFixture(()=>main);
  driver.ownerActiveTabs = new Map();
  driver.frameEmbeddingVisibility = async () => ({state:'visible'});
  const browser = new BrowserWorkspace({ driver: {
    status: () => ({available:true,contained:true,tabs:[{tabId:tab.id, url:main.url, documentId:tab.id+':7'}],activeTab:tab.id}),
    perform: (...args) => driver.perform(...args), close: async () => {}
  } });
  const directory = await mkdtemp(join(tmpdir(), 'field-context-direct-'));
  const api = new DirectExecutionAPI({dataDir:directory,allowedRoot:directory,browser});
  t.after(async () => { await api.close(); await browser.close(); await rm(directory,{recursive:true,force:true}); });
  await api.init();
  const request = {action:'snapshot',tabId:tab.id,query:'contact*'};
  const native = await createBrowserToolHandler({browser})({name:'relay_browser',arguments:{...request,browser:'relay'}});
  assert.equal(native.success,true);
  const nativePage = JSON.parse(native.contentItems[0].text);
  const client = {id:'field-context-grant',kind:'chatgpt',label:'Field context',scopes:['read','browser:read']};
  const started = await api.call('blackice_browser_read',{...request,requestId:'field-context-read'},client);
  let job;
  const until = Date.now()+7000;
  do {
    job = await api.getJob(started.jobId,client);
    if (!job.settled) await new Promise(resolve=>setTimeout(resolve,10));
  } while (!job.settled && Date.now()<until);
  assert.equal(job.status,'succeeded', job.result?.text?.text || JSON.stringify(job.error));
  const directPage = JSON.parse(job.result.text.text);
  for(const page of [nativePage,directPage]) {
    assert.deepEqual(page.frames.map(frame=>frame.elements.map(item=>item.fieldContext)),
      [[{domId:'field-contact',precedingText:'Main contact*'}],[{domId:'field-contact',precedingText:'Child contact*'}]]);
    const [a,b] = page.frames.map(frame=>frame.elements[0].ref);
    assert.notEqual(a,b);
    assert.equal(tab.refs.get(a),main);
    assert.equal(tab.refs.get(b),child);
  }
});

test('frame observation distinguishes captured content, empty complete content and incomplete evidence', async () => {
  const main = readableFrame(roleFixture());
  const child = (id, state) => ({
    processId: 1, routingId: id, url: 'https://embedded.example.test/', parent: main,
    framesInSubtree: [], executeJavaScript: async () => ({ title: 'Embedded fixture', url: 'https://embedded.example.test/', elements: [], text: '', readyState: 'complete', ...state })
  });
  const blank = child(1, {});
  const visibleDescendant = child(2, { text: 'Embedded fixture instructions', elements: [{ ref: 'embedded-control', name: 'Continue' }] });
  const truncated = child(3, { truncated: true });
  const loading = child(4, { readyState: 'loading' });
  visibleDescendant.parent = blank;
  main.framesInSubtree = [main, blank, visibleDescendant, truncated, loading];
  const f = frameFixture(() => main);
  const snapshot = await f.driver.perform({ action: 'snapshot', tabId: f.tab.id });
  assert.deepEqual(snapshot.frames.map(v => [v.frame, v.observation]), [
    ['9-12', 'content-observed'], ['1-1', 'no-content-observed'], ['1-2', 'content-observed'], ['1-3', 'unknown'], ['1-4', 'unknown']
  ]);
  assert.equal(snapshot.frames[1].url, 'https://embedded.example.test/');
  assert.equal(snapshot.frames[2].elements[0].name, 'Continue', 'An empty parent capture must not suppress descendant controls.');
  const filtered = await f.driver.perform({ action: 'read', tabId: f.tab.id, query: 'not on the page' });
  assert.equal(filtered.frames.length, 5);
  assert.ok(filtered.frames.every(v => v.observation === 'unknown'));
});

function pointerNode(tag, name, x = 10, y = 10, width = 100, height = 24, options = {}) {
  const node = element(tag, '', { ...options, attributes: { 'aria-label': name, ...(options.attributes || {}) } });
  node.nodeType = 1;
  node.getBoundingClientRect = () => ({ x, y, left: x, top: y, right: x + width, bottom: y + height, width, height });
  for (const method of ['focus', 'click', 'scrollIntoView']) node[method] = () => assert.fail('Read-only pointer observation must not call ' + method);
  return node;
}
function pointerFixture(children, hitTest) {
  const fixture = domFixture(children), document = fixture.context.document;
  const attach = (node, parent, root) => {
    node.ownerDocument = document; node.parentNode = parent; node.getRootNode = () => root;
    for (const child of node.children || []) attach(child, node, root);
    if (node.shadowRoot) {
      node.shadowRoot.host = node;
      for (const child of node.shadowRoot.children || []) attach(child, node.shadowRoot, node.shadowRoot);
    }
  };
  attach(document.documentElement, document, document);
  document.elementFromPoint = hitTest;
  fixture.context.innerWidth = 800; fixture.context.innerHeight = 600;
  return fixture;
}

test('pointer observations report exposed samples and retain a blocked center without calling it wholly inaccessible', () => {
  const target = pointerNode('button', 'Continue'), cover = pointerNode('div', 'Popover');
  let centerCovered = false;
  const fixture = pointerFixture([target, cover], x => centerCovered && x > 45 && x < 75 ? cover : target);
  const exposed = fixture.run().elements.find(item => item.name === 'Continue');
  assert.deepEqual(exposed.pointerObservation, { scope: 'frame-local', state: 'sampled-hit', points: [{ x: 60, y: 22, hit: 'target' }] });
  assert.deepEqual(exposed.dialogContext, { state: 'outside-dialog' });
  centerCovered = true;
  const partial = fixture.run().elements.find(item => item.name === 'Continue');
  assert.equal(partial.ref, exposed.ref);
  assert.equal(partial.pointerObservation.state, 'sampled-hit');
  assert.deepEqual(partial.pointerObservation.points.map(point => point.hit), ['other', 'target']);
  assert.equal(partial.pointerObservation.coverers[0].name, 'Popover');
  assert.equal(partial.pointerObservation.points[0].coverer, 0);
});

test('pointer evidence failures remain visible when a later sample proves the control is reachable', () => {
  const target = pointerNode('button', 'Continue'), cover = pointerNode('div', 'Popover');
  const fixture = pointerFixture([target, cover], x => x > 45 && x < 75 ? cover : target);
  let reads = 0;
  Object.defineProperty(cover, 'ownerDocument', { get() {
    if (++reads === 1) throw Error('Synthetic diagnostic getter failure');
    return fixture.context.document;
  } });
  const observation = fixture.run('Continue').elements[0].pointerObservation;
  assert.equal(observation.state, 'sampled-hit');
  assert.deepEqual(observation.points.map(point => point.hit), ['other', 'target']);
  assert.deepEqual(observation.diagnosticFailures, [{ stage: 'pointer-evidence', category: 'exception' }]);
});

test('duplicate field names retain underlying and foreground refs with observed modal provenance', () => {
  const underlying = pointerNode('input', 'Email', 10, 10);
  const foreground = pointerNode('input', 'Email', 10, 110);
  const modal = pointerNode('div', 'Sign In', 0, 0, 600, 500, { attributes: { role: 'dialog', 'aria-modal': 'true' }, children: [foreground] });
  const fixture = pointerFixture([underlying, modal], (_x, y) => y >= 100 && y < 150 ? foreground : modal);
  const email = fixture.run('Email').elements;
  assert.equal(email.length, 2); assert.notEqual(email[0].ref, email[1].ref);
  assert.equal(email[0].pointerObservation.state, 'covered-at-sampled-points');
  assert.equal(email[0].pointerObservation.points.length, 9);
  assert.ok(email[0].pointerObservation.points.every(point => point.hit === 'other' && point.coverer === 0));
  assert.equal(email[0].pointerObservation.coverers.length, 1);
  assert.deepEqual(email[0].dialogContext, { state: 'outside-dialog' });
  assert.deepEqual(email[0].pointerObservation.coverers[0].dialogContext, { state: 'within-dialog', tag: 'div', role: 'dialog', name: 'Sign In', modal: true, modalSource: 'aria' });
  assert.equal(email[1].pointerObservation.state, 'sampled-hit');
  assert.deepEqual(email[1].dialogContext, email[0].pointerObservation.coverers[0].dialogContext);
  assert.deepEqual(fixture.run('Email', true).elements, email);
});

test('zero-area controls and hidden associated uploads remain observed without fabricated pointer reachability', () => {
  const zero = pointerNode('button', 'Zero width', 10, 10, 0, 44);
  const upload = pointerNode('input', 'Resume', 10, 10, 0, 0, { type: 'file', hidden: true, name: 'resume' });
  const form = pointerNode('form', '', 0, 0, 600, 500, { children: [upload] }); upload.form = form;
  const fixture = pointerFixture([zero, form], () => assert.fail('No-area observation must not hit-test'));
  const controls = fixture.run().elements;
  assert.deepEqual(controls.map(item => [item.name, item.pointerObservation.state]), [['Zero width', 'no-area'], ['Resume', 'no-area']]);
  assert.equal(controls[1].uploadOnly, true); assert.equal(controls[1].hidden, true);
  assert.equal(controls[0].pointerObservation.points, undefined);
});

test('offscreen, failed hit testing, missing hit data and invalid geometry remain distinct observations', () => {
  const outside = pointerNode('button', 'Offscreen', 900, 10);
  const offscreen = pointerFixture([outside], () => assert.fail('Offscreen observation must not hit-test')).run().elements[0];
  assert.equal(offscreen.pointerObservation.state, 'offscreen');
  const target = pointerNode('button', 'Target');
  const throwing = pointerFixture([target], () => { throw Error('Synthetic measurement failure'); }).run().elements[0].pointerObservation;
  assert.equal(throwing.state, 'measurement-unavailable');
  assert.equal(throwing.points.length, 9);
  assert.ok(throwing.points.every(point => point.hit === 'measurement-unavailable'));
  assert.deepEqual(throwing.diagnosticFailures, [{ stage: 'hit-test', category: 'exception' }]);
  const absent = pointerFixture([target], () => null).run().elements[0].pointerObservation;
  assert.equal(absent.state, 'measurement-unavailable');
  assert.ok(absent.points.every(point => point.hit === 'none'));
  assert.deepEqual(absent.diagnosticFailures, [{ stage: 'hit-test', category: 'no-hit' }]);
  const unavailable = pointerFixture([target], undefined).run().elements[0].pointerObservation;
  assert.equal(unavailable.state, 'measurement-unavailable');
  assert.deepEqual(unavailable.diagnosticFailures, [{ stage: 'hit-test', category: 'api-unavailable' }]);
  const geometry = domFixture([target]).run().elements[0].pointerObservation;
  assert.equal(geometry.state, 'measurement-unavailable');
  assert.deepEqual(geometry.diagnosticFailures, [{ stage: 'viewport-geometry', category: 'invalid-measurement' }]);
});

test('shadow observations descend the topmost composed hit and report missing shadow measurements as unknown', () => {
  const target = pointerNode('input', 'Shadow Email'), cover = pointerNode('div', 'Shadow cover');
  let shadowHit = target;
  const root = { children: [target, cover], elementsFromPoint: () => [shadowHit] };
  const host = pointerNode('custom-field', '', 0, 0, 600, 500, { shadowRoot: root });
  const modal = pointerNode('div', 'Account', 0, 0, 600, 500, { attributes: { role: 'dialog', 'aria-modal': 'true' }, children: [host] });
  const fixture = pointerFixture([modal], () => host);
  const observed = () => fixture.run('Shadow Email').elements[0];
  assert.equal(observed().pointerObservation.state, 'sampled-hit');
  assert.equal(observed().dialogContext.name, 'Account');
  shadowHit = cover;
  assert.equal(observed().pointerObservation.state, 'covered-at-sampled-points', 'A shadow host rectangle alone must never establish reachability.');
  root.elementsFromPoint = undefined;
  const unknown = observed().pointerObservation;
  assert.equal(unknown.state, 'measurement-unavailable');
  assert.deepEqual(unknown.diagnosticFailures, [{ stage: 'hit-relationship', category: 'shadow-root-unavailable' }]);
});

test('undeclared custom dialog modality stays unknown while explicit and measured false remain false', () => {
  for (const [tag, role, ariaModal, expected, source] of [
    ['div', 'dialog', undefined, null, 'not-declared'],
    ['div', 'alertdialog', 'invalid', null, 'not-declared'],
    ['div', 'dialog', 'false', false, 'aria'],
    ['dialog', undefined, undefined, false, 'native']
  ]) {
    const field = pointerNode('input', 'Modal field');
    const dialog = pointerNode(tag, 'Account', 0, 0, 600, 500, {
      children: [field], matches: () => false,
      attributes: { ...(role ? { role } : {}), ...(ariaModal === undefined ? {} : { 'aria-modal': ariaModal }) }
    });
    const context = pointerFixture([dialog], () => field).run('Modal field').elements[0].dialogContext;
    assert.equal(context.modal, expected, JSON.stringify({ tag, role, ariaModal }));
    assert.equal(context.modalSource, source);
  }
});

test('native dialog modality is measured, and failures preserve an unknown modal state', () => {
  const field = pointerNode('input', 'Native Email');
  const dialog = pointerNode('dialog', 'Native account', 0, 0, 600, 500, { children: [field], matches: selector => selector === ':modal' });
  const fixture = pointerFixture([dialog], () => field);
  const measured = fixture.run('Native Email').elements[0].dialogContext;
  assert.equal(measured.modal, true); assert.equal(measured.modalSource, 'native');
  dialog.matches = selector => { if (selector === ':modal') throw Error('Synthetic modality failure'); return false; };
  const failed = fixture.run('Native Email').elements[0].dialogContext;
  assert.equal(failed.modal, null); assert.equal(failed.modalSource, 'measurement-unavailable');
  assert.deepEqual(failed.diagnosticFailures, [{ stage: 'native-modal', category: 'exception' }]);
});

test('child-frame hit observations remain frame-local and never inspect an ancestor document', async () => {
  const target = pointerNode('button', 'Embedded continue');
  const childDom = pointerFixture([target], () => target), main = readableFrame(roleFixture());
  Object.defineProperty(childDom.context, 'parent', { get: () => assert.fail('A local observation cannot inspect the ancestor page') });
  const child = { ...readableFrame(childDom), routingId: 13, parent: main, url: 'https://embedded.example.test/' };
  main.framesInSubtree = [main, child];
  const fixture = frameFixture(() => main);
  const result = await fixture.driver.perform({ action: 'snapshot', tabId: fixture.tab.id });
  const observed = result.frames.flatMap(frame => frame.elements).find(item => item.name === 'Embedded continue');
  assert.ok(observed);
  assert.equal(observed.pointerObservation.scope, 'frame-local');
  assert.equal(observed.pointerObservation.state, 'sampled-hit');
});

test('long document search, wait and text paging reach the footer beyond the DOM traversal limit', async () => {
  const count = 16010;
  const footer = 'Built with Sphinx [local].';
  const children = Array.from({length: count}, () => element('p', 'Section text.'));
  children.push(element('footer', footer));
  const dom = domFixture(children);
  const rendered = 'Section text.\n\n'.repeat(count) + footer;
  Object.assign(dom.context.document.documentElement, {innerText: rendered, getClientRects: () => [{}]});
  const frame = readableFrame(dom), {driver, tab} = frameFixture(() => frame);
  const run = (action, args = {}) => driver.perform({action, tabId: tab.id, ...args});
  const found = (await run('read', {query: 'SPHINX [local]'})).frames[0];
  assert.match(found.text, /Sphinx \[local\]/);
  assert.equal(found.textContext.offset, rendered.indexOf('Sphinx'));
  assert.equal((await run('wait', {text: 'Sphinx', timeoutMs: 100})).matched, 'Sphinx');
  await assert.rejects(run('wait', {text: 'not here', timeoutMs: 100}), /incomplete page coverage.*textPage.nextAfter/);
  const first = (await run('read')).frames[0];
  assert.equal(first.textPage.nextAfter, 22000);
  assert.equal(first.text, rendered.slice(0, 22000));
  const second = (await run('read', {after: first.textPage.nextAfter})).frames[0];
  assert.equal(second.text, rendered.slice(22000, 44000));
  const last = (await run('read', {after: rendered.length - footer.length})).frames[0];
  assert.equal(last.text, footer);
  assert.equal(last.textPage.nextAfter, null);
});
