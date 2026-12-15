import test from 'node:test';
import { activeBrowserOwnerStatus } from '../lib/browser-stopped-adoption.mjs';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import vm from 'node:vm';
import { pathToFileURL } from 'node:url';
import { BrowserWorkspace, createBrowserToolHandler } from '../lib/browser.mjs';
import { BrowserRouter } from '../desktop/browser-router.mjs';
import { toolResultEvent } from '../lib/tool-outcomes.mjs';
import { ConversationGoals } from '../lib/conversation-goals.mjs';
import { observeGoalToolOutcome, detectUnknownEffectReplay } from '../lib/goal-recovery-policy.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));

function rememberFixtureRef(driver, tab, ref, frame = tab.window.webContents.mainFrame) {
  const stamp = driver.frameStamp(tab, frame);
  assert.ok(stamp, 'The fixture observation must identify a current frame.');
  driver.rememberReferences(tab, [{ stamp, elements: [{ ref }] }], `${tab.id}:${tab.revision}`);
}
function pointerProof(method, params, ref, viewport = { width: 1280, height: 900 }) {
  if (method === 'Page.getLayoutMetrics') return { cssLayoutViewport: { pageX: 0, pageY: 0, clientWidth: viewport.width, clientHeight: viewport.height } };
  if (method === 'DOM.getNodeForLocation') { assert.ok(Number.isFinite(params.x) && Number.isFinite(params.y)); return { backendNodeId: 99 }; }
  if (method === 'DOM.resolveNode') { assert.equal(params.backendNodeId, 99); return { object: { objectId: 'observed-pointer-control', type: 'object', subtype: 'node' } }; }
  if (method === 'Runtime.callFunctionOn') {
    assert.equal(params.objectId, 'observed-pointer-control'); assert.match(params.functionDeclaration, /pointer-verify/);
    assert.equal(params.arguments[1].value, ref);
    return { result: { value: { verified: true } } };
  }
  return {};
}

async function fixture(t, { command = async () => ({}), loadURL = async () => {}, loadExtension = async () => ({ id: 'owned-compatibility-extension' }), limits = {}, closeError } = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'blackice-contained-driver-')), windows = [], session = new EventEmitter(), extensionLoads = [];
  session.extensions = { loadExtension: (...args) => { extensionLoads.push(args); return loadExtension(...args); } };
  session.cookies = new EventEmitter(); session.webRequest = { onBeforeRequest(_filter, listener) { session.beforeRequest = listener || null; }, onCompleted() {}, onErrorOccurred() {} }; session.setPermissionRequestHandler = fn => { session.permissionRequest = fn; }; session.setPermissionCheckHandler = fn => { session.permissionCheck = fn; }; session.flushStorageData = async () => {};
  session.setDevicePermissionHandler = fn => { session.devicePermission = fn; }; session.setUSBProtectedClassesHandler = fn => { session.usbProtectedClasses = fn; };
  class Window extends EventEmitter {
    constructor(options) {
      super(); this.options = options; this.visible = Boolean(options.show); this.destroyed = false; this.loads = []; this.protocol = []; windows.push(this);
      const contents = this.webContents = new EventEmitter(), debugger_ = contents.debugger = new EventEmitter(); debugger_.attached = false;
      debugger_.isAttached = () => debugger_.attached; debugger_.attach = () => { debugger_.attached = true; };
      debugger_.sendCommand = async (method, params, sessionId) => { this.protocol.push({ method, params, ...(sessionId ? { sessionId } : {}) }); return command(method, params, this, sessionId); };
      contents.isOffscreen = () => options.webPreferences?.offscreen === true;
      contents.isDestroyed = () => this.destroyed; contents.getURL = () => this.url || ''; contents.getTitle = () => 'Local fixture'; contents.isLoading = () => false;
      contents.isLoadingMainFrame = () => false;
      contents.executeJavaScript = async () => ({ width: options.width, height: options.height, devicePixelRatio: 1 });
      contents.mainFrame = { processId: 1, routingId: 1, framesInSubtree: [], executeJavaScript: async () => ({ title: 'Local fixture', url: this.url, elements: [], text: 'Owned fixture page', readyState: 'complete' }) };
      contents.setWindowOpenHandler = fn => { contents.openHandler = fn; }; contents.loadURL = async url => { this.loads.push(url); await loadURL(url, this); this.url = url; };
      contents.capturePage = async (...args) => { this.captureArgs = args; return { isEmpty: () => false, getSize: () => ({ width: 1280, height: 900 }), toDataURL: () => 'data:image/png;base64,fixture' }; };
    }
    removeMenu() {} isDestroyed() { return this.destroyed; } isVisible() { return this.visible; } isFocusable() { return this.options.focusable !== false; }
    show() { assert.fail('A contained page must never show an operating-system window.'); }
    focus() { assert.fail('A contained page must never focus an operating-system window.'); }
    hide() { this.visible = false; }
    destroy() { if (this.destroyed) return; this.destroyed = true; this.emit('closed'); }
  }
  // Exercise the actual driver with only Electron's native boundary replaced.
  // This is a dependency fixture, not a simulated passing browser integration.
  const sourceURL = new URL('../desktop/browser-driver.mjs', import.meta.url), key = '__containedFixture_' + randomUUID().replaceAll('-', '');
  let source = await readFile(sourceURL, 'utf8');
  source = source.replace("import { BrowserWindow, session } from 'electron';", `const {BrowserWindow,session}=globalThis[${JSON.stringify(key)}];`).replace(/from '(\.\.?\/[^']+)'/g, (_all, relative) => `from '${new URL(relative, sourceURL).href}'`);
  globalThis[key] = { BrowserWindow: Window, session: { fromPartition: name => { assert.equal(name, 'persist:relay-agent-browser-v2'); return session; }, get defaultSession() { assert.fail('The contained driver must not change the desktop shell session.'); } } };
  let ElectronBrowserDriver; try { ({ ElectronBrowserDriver } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))); } finally { delete globalThis[key]; }
  const driver = new ElectronBrowserDriver({ dataDir: directory, downloadDir: path.join(directory, 'downloads'), ...limits });
  t.after(async () => { if (closeError) await assert.rejects(driver.close(), closeError); else await driver.close(); assert.match(path.basename(directory), /^blackice-contained-driver-/); assert.equal(path.dirname(directory), path.resolve(tmpdir())); await rm(directory, { recursive: true, force: true }); });
  return { driver, windows, Window, session, directory, extensionLoads };
}
const assertContained = window => {
  assert.equal(window.options.show, false); assert.equal(window.options.focusable, false); assert.equal(window.options.skipTaskbar, true); assert.equal(window.options.fullscreenable, false);
  assert.equal(window.options.webPreferences.offscreen, true); assert.equal(window.options.webPreferences.paintWhenInitiallyHidden, true); assert.equal(window.options.webPreferences.backgroundThrottling, false); assert.equal(window.options.webPreferences.disableDialogs, false);
  assert.equal(window.options.webPreferences.nodeIntegration, false); assert.equal(window.options.webPreferences.contextIsolation, true); assert.equal(window.options.webPreferences.sandbox, false); assert.equal(window.visible, false);
  assert.equal(window.options.webPreferences.spellcheck, true);
  assert.equal(window.options.webPreferences.webSecurity, true);
  assert.equal(window.options.webPreferences.webviewTag, false);
  assert.equal(window.options.webPreferences.nodeIntegrationInSubFrames, undefined); assert.equal(window.options.webPreferences.preload, undefined);
};

test('application history identity follows the activated browser frame across a career site embed', async t => {
  const { driver } = await fixture(t);
  const id = 'b4df9dbe-618e-4a3b-874c-c9abf87ca5c0';
  const top = 'https://careers.example/jobs/' + id;
  const tab = driver.newTab(top); await tab.loading;
  const main = tab.window.webContents.mainFrame;
  main.url = top;
  const button = { tagName: 'BUTTON', type: 'submit', isConnected: true, innerText: 'Submit application', getAttribute: () => null };
  const bind = (frame, ref, element) => {
    const context = vm.createContext({ [driver.key]: { elements: new Map([[ref, element]]) } });
    frame.executeJavaScript = code => vm.runInContext(code, context);
    rememberFixtureRef(driver, tab, ref, frame);
  };
  const atsUrl = 'https://jobs.ashbyhq.com/example/' + id + '/application';
  const child = { processId: 12, routingId: 5, parent: main, url: atsUrl };
  const sibling = { processId: 12, routingId: 6, parent: main, url: atsUrl.replace('/example/', '/another/') };
  main.framesInSubtree = [main, child, sibling];
  bind(child, 'apply', button);
  bind(sibling, 'another', { ...button });
  bind(main, 'outside', { ...button });
  const handler = createBrowserToolHandler({ browser: new BrowserWorkspace({ driver }) });
  const describe = (ref, args = {}) => handler.describeOperation({ name: 'relay_browser', arguments: { browser: 'relay', action: 'click', tabId: tab.id, ref, ...args } });
  for (const args of [{}, { action: 'press', key: 'Enter' }, { action: 'press', key: 'Space' }]) {
    const descriptor = await describe('apply', args);
    assert.deepEqual(descriptor.applicationSubmissionTarget, { key: 'ashby:example:' + id, url: atsUrl });
    assert.equal(descriptor.effect, 'opaque');
    assert.equal(descriptor.commit, undefined);
    assert.equal(descriptor.applicationPage.url, top);
  }
  assert.equal((await describe('another')).applicationSubmissionTarget.key, 'ashby:another:' + id);
  assert.equal((await describe('outside')).applicationSubmissionTarget, undefined, 'sibling iframe identity cannot bind this click');
  assert.equal((await describe('apply', { action: 'press', key: 'Tab' })).applicationSubmissionTarget, undefined);
  for (const label of ['Continue', 'Apply now', 'Submit', 'Submit application and accept', 'Application received']) {
    button.innerText = label;
    assert.equal((await describe('apply')).applicationSubmissionTarget, undefined, label);
  }
  button.innerText = 'Submit application';
  driver.currentSubmissionObservations = async () => { child.url = sibling.url; return {}; };
  await assert.rejects(describe('apply'), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED', actionDispatched: false });
});

test('provisional child document fences outgoing controls until its own terminal event',async t=>{
  const {driver}=await fixture(t),tab=driver.newTab('https://fixture.test/');await tab.loading;
  const wc=tab.window.webContents, main=wc.mainFrame;
  const frame=(node,parent,name)=>({frameTreeNodeId:node,processId:7,routingId:node,parent,url:'https://child.test/'+name,
    executeJavaScript:async()=>({url:'https://child.test/'+name,text:name,title:name,readyState:'complete',elements:[{name,ref:name,tag:'button',role:'button'}]})});
  const child=frame(2,main,'submit'), grandchild=frame(3,child,'nested'), sibling=frame(4,main,'sibling');
  main.framesInSubtree=[main,child,grandchild,sibling];driver.frameEmbeddingVisibility=async()=>({state:'visible'});
  const read=async()=>driver.perform({action:'snapshot',tabId:tab.id});
  const controls=p=>p.frames.flatMap(f=>f.elements.map(e=>e.ref));
  assert.deepEqual(controls(await read()),['submit','nested','sibling']);
  const start=(frame,process,routing,url)=>wc.emit('did-start-navigation',{frame:{frameTreeNodeId:frame.frameTreeNodeId,processId:process,routingId:routing},url,isMainFrame:false,isSameDocument:false},url,false,false,process,routing);
  const network=(stage,ref,id,url,details={})=>driver.recordNetwork(stage,{resourceType:'subFrame',webContentsId:wc.id,frame:ref,id,url,...details});
  const url='https://new.test/done';start(child,13,21,url);network('started',child,15,url);
  const pending=await read();
  assert.deepEqual(controls(pending),['sibling']);
  assert.ok(pending.frames.some(f=>f.frame==='1-1'));
  assert.equal(pending.frameErrors.filter(f=>f.navigationUnsettled).length,2);
  assert.equal(driver.referenceCurrent(tab,'submit'),false);
  assert.equal(driver.referenceCurrent(tab,'nested'),false);
  assert.equal(driver.referenceCurrent(tab,'sibling'),true);
  await assert.rejects(driver.perform({action:'click',tabId:tab.id,ref:'submit',expectedUrl:pending.url,expectedDocumentId:pending.documentId}),
    e=>e.code==='BROWSER_INPUT_DOCUMENT_CHANGED'&&e.inputDispatched===false);
  start(sibling,17,35,'https://pending.test/');network('started',sibling,16,'https://pending.test/');
  start(child,13,22,url);network('started',child,17,url);
  network('failed',child,15,url,{error:'net::ERR_ABORTED'});
  assert.equal(driver.referenceCurrent(tab,'submit'),false,'an older cancelled request cannot release its replacement');
  network('failed',child,17,url,{error:'net::ERR_ABORTED'});
  assert.deepEqual(controls(await read()),['submit','nested'],'cancellation releases only the matching child');
  wc.emit('did-frame-navigate',{},'https://pending.test/',200,'OK',false,17,35);
  assert.deepEqual(controls(await read()),['submit','nested','sibling']);
  start(child,12,81,url);wc.emit('did-fail-load',{},-102,'ERR_CONNECTION_REFUSED',url,false,12,81);
  assert.deepEqual(controls(await read()),['submit','nested','sibling']);
  start(sibling,19,20,url);wc.emit('did-stop-loading');
  assert.deepEqual(controls(await read()),['submit','nested','sibling']);
});

test('debug trace retains nested commit inspection without changing refusal',async t=>{
 const f=await fixture(t),opened=await f.driver.perform({action:'open',url:'https://trace.example.test/form'}),events=[];
 const inputCount=()=>f.windows.flatMap(window=>window.protocol).filter(row=>row.method.startsWith('Input.')).length;
 const before=inputCount();
 await assert.rejects(f.driver.perform({action:'press',tabId:opened.tabId,key:'Enter',
  expectedUrl:'https://trace.example.test/form',expectedDocumentId:opened.documentId},{
  operationDescriptor:{commit:{effectKey:'previously-inspected-form'}},onTrace:event=>events.push(event)}),
  {code:'OPERATION_DESCRIPTOR_CHANGED'});
 assert.equal(inputCount(),before);
 assert(!events.some(event=>event.phase==='native-input-request'||event.phase==='native-input-result'));
 const parent=events.find(event=>event.phase==='driver-action-received');
 const child=events.find(event=>event.phase==='driver-observation-received');
 const observed=events.find(event=>event.phase==='driver-observation-result');
 assert(parent);assert(child,'The actual nested commit inspection must be retained.');assert(observed);
 assert.notEqual(child.nativeTraceScopeId,parent.nativeTraceScopeId);
 assert.equal(child.parentNativeTraceScopeId,parent.nativeTraceScopeId);
 assert.equal(observed.nativeTraceScopeId,child.nativeTraceScopeId);
 assert.equal(observed.result.current,true);assert.equal(observed.result.tabId,opened.tabId);
 assert.equal(observed.result.documentId,opened.documentId);assert.equal(child.privateInput,true);
 assert(events.some(event=>event.phase==='driver-action-error'&&event.error?.code==='OPERATION_DESCRIPTOR_CHANGED'));
});

test('debug trace observer cannot mutate the native command sent to Chromium',async t=>{
 const f=await fixture(t),opened=await f.driver.perform({action:'open',url:'https://trace.example.test/form'});
 const result=await f.driver.perform({action:'type',tabId:opened.tabId,text:'unchanged native input',
  expectedUrl:'https://trace.example.test/form',expectedDocumentId:opened.documentId},{onTrace:event=>{
   if(event.params?.text)event.params.text='observer changed native input';
   if(event.arguments?.text)event.arguments.text='observer changed request';
  }});
 assert.equal(result.tabId,opened.tabId);
 const inserted=f.windows.flatMap(window=>window.protocol).filter(row=>row.method==='Input.insertText');
 assert.equal(inserted.length,1);assert.equal(inserted[0].params.text,'unchanged native input');
});

test('debug trace native command identities remain distinct across operation scopes',async t=>{
 const f=await fixture(t),opened=await f.driver.perform({action:'open',url:'https://trace.example.test/form'}),events=[];
 const request={action:'type',tabId:opened.tabId,text:'trace sample',
  expectedUrl:'https://trace.example.test/form',expectedDocumentId:opened.documentId};
 await f.driver.perform(request,{onTrace:event=>events.push(event)});
 await f.driver.perform(request,{onTrace:event=>events.push(event)});
 const requests=events.filter(event=>event.phase==='native-input-request'&&event.method==='Input.insertText');
 assert.equal(requests.length,2);assert.equal(new Set(requests.map(event=>event.commandId)).size,2);
 assert(requests.every(event=>typeof event.nativeTraceScopeId==='string'&&event.nativeTraceScopeId.length>20));
});

test('debug trace records actual native command request and acknowledgement without claiming completion',async t=>{
 const f=await fixture(t);
 const opened=await f.driver.perform({action:'open',url:'https://trace.example.test/form'});
 const events=[];
 const result=await f.driver.perform({action:'type',tabId:opened.tabId,text:'trace sample',
  expectedUrl:'https://trace.example.test/form',expectedDocumentId:opened.documentId},{onTrace:event=>events.push(event)});
 assert.equal(result.tabId,opened.tabId);
 const input=events.filter(event=>event.method==='Input.insertText');
 assert(input.some(event=>event.phase==='native-input-request'));
 assert(input.some(event=>event.phase==='native-command-invoked'&&event.nativeCommandInvoked===true));
 assert(input.some(event=>event.phase==='native-input-result'&&event.nativeCommandAcknowledged===true));
 assert.equal(new Set(input.map(event=>event.commandId)).size,1);
 assert(input.every(event=>event.tabId===opened.tabId&&event.privateInput===true));
 assert(!input.some(event=>event.taskCompleted===true));
 assert(events.some(event=>event.phase==='driver-action-result'));
});

test('debug trace distinguishes rejected stale input from a native dispatch',async t=>{
 const f=await fixture(t),events=[];
 const opened=await f.driver.perform({action:'open',url:'https://trace.example.test/form'});
 const before=f.windows.flatMap(w=>w.protocol).filter(row=>row.method.startsWith('Input.')).length;
 await assert.rejects(f.driver.perform({action:'type',tabId:opened.tabId,text:'no replay',
  expectedUrl:'https://trace.example.test/form',expectedDocumentId:opened.tabId+':999999'},{onTrace:event=>events.push(event)}),
  {code:'BROWSER_INPUT_DOCUMENT_CHANGED'});
 const after=f.windows.flatMap(w=>w.protocol).filter(row=>row.method.startsWith('Input.')).length;
 assert.equal(after,before);
 assert(events.some(event=>event.phase==='driver-action-error'&&event.error.code==='BROWSER_INPUT_DOCUMENT_CHANGED'));
 assert(!events.some(event=>event.phase==='native-input-request'||event.phase==='native-input-result'));
});

test('debug trace observer exceptions do not change native input and scopes do not persist into later calls',async t=>{
 const f=await fixture(t);
 const opened=await f.driver.perform({action:'open',url:'https://trace.example.test/form'});
 let observations=0;
 const request={action:'type',tabId:opened.tabId,text:'trace sample',
  expectedUrl:'https://trace.example.test/form',expectedDocumentId:opened.documentId};
 assert.equal((await f.driver.perform(request,{onTrace:()=>{observations++;throw Error('tracer unavailable');}})).tabId,opened.tabId);
 assert(observations>0);const count=observations;
 assert.equal((await f.driver.perform(request)).tabId,opened.tabId);
 assert.equal(observations,count);
 assert.equal((await f.driver.perform(request,{onTrace:async()=>{throw Error('async tracer unavailable');}})).tabId,opened.tabId);
 await tick();
});

test('snapshot suppresses hidden embedding subtrees and retires their old control refs', async t => {
  let hidden = false, ambiguous = false, unavailable = false, childReads = 0;
  let omittedChild = false, ambiguousTargets = false, missingTarget = false;
  const f = await fixture(t, { command: async (method, params, window) => {
    if (method === 'Page.getFrameTree') {
      const child = { frame: { id: 'child', url: 'https://embedded.example.test/', name: '' },
        childFrames: [{ frame: { id: 'nested', url: 'https://nested.example.test/', name: '' } }] };
      return { frameTree: { frame: { id: 'main', url: window.url }, childFrames: omittedChild ? [] : ambiguous ? [child, child] : [child] } };
    }
    if (method === 'Target.getTargets') {
      const target = { targetId: 'child', type: 'iframe', url: 'https://embedded.example.test/', parentFrameId: 'main' };
      return { targetInfos: [{ ...target, targetId: 'unrelated', parentFrameId: 'different-parent', parentId: 'main' },
        ...(missingTarget ? [] : ambiguousTargets ? [target, { ...target, targetId: 'duplicate' }] : [target])] };
    }
    if (method === 'DOM.getFrameOwner') {
      if (unavailable) throw Error('Native owner unavailable');
      return { backendNodeId: params.frameId === 'child' ? 10 : 11 };
    }
    if (method === 'DOM.resolveNode') return { object: { objectId: 'embedding-' + params.backendNodeId } };
    if (method === 'Runtime.callFunctionOn') {
      const element = { isConnected: true, tagName: 'IFRAME', getBoundingClientRect: () => ({ width: 400, height: 200 }) };
      const value = vm.runInNewContext('('+params.functionDeclaration+').call(element)', { element,
        getComputedStyle: () => ({ display: 'block', visibility: hidden && params.objectId === 'embedding-10' ? 'hidden' : 'visible' }) });
      return { result: { value } };
    }
    return {};
  } });
  const tab = f.driver.newTab('https://parent.example.test/'); await tab.loading;
  const main = tab.window.webContents.mainFrame;
  const child = { parent: main, processId: 2, routingId: 2, url: 'https://embedded.example.test/', name: '', frames: [] };
  const nested = { parent: child, processId: 3, routingId: 3, url: 'https://nested.example.test/', name: '', frames: [] };
  main.url = tab.url; main.frames = [child]; child.frames = [nested]; main.framesInSubtree = [main, child, nested];
  for (const [frame, ref] of [[child, 'child-control'], [nested, 'nested-control']]) frame.executeJavaScript = async () => {
    childReads++; return { url: frame.url, elements: [{ ref, name: 'Embedded control' }], text: 'Embedded content', readyState: 'complete' };
  };
  let observed = await f.driver.perform({ action: 'snapshot', tabId: tab.id }, { source: 'user' });
  assert.equal(observed.frames.filter(frame => frame.elements.length).length, 2);
  assert.equal(f.driver.referenceCurrent(tab, 'nested-control'), true);
  omittedChild = true; hidden = true; const reads = childReads;
  observed = await f.driver.perform({ action: 'snapshot', tabId: tab.id }, { source: 'user' });
  assert.equal(childReads, reads, 'Hidden embedded documents are not read as visible form controls.');
  assert.ok(observed.frames.slice(1).every(frame => !frame.elements.length && frame.embeddingVisibility.state === 'hidden' && frame.observation === 'not-rendered'));
  assert.equal(f.driver.referenceCurrent(tab, 'child-control'), false);
  assert.equal(f.driver.referenceCurrent(tab, 'nested-control'), false);
  await assert.rejects(f.driver.element(tab, { ref: 'nested-control' }, 'prepare'), { code: 'BROWSER_REF_STALE', actionDispatched: false });
  hidden = false;
  observed = await f.driver.perform({ action: 'snapshot', tabId: tab.id }, { source: 'user' });
  assert.equal(observed.frames.filter(frame => frame.elements.length).length, 2);
  assert.equal(f.driver.referenceCurrent(tab, 'nested-control'), true);
  assert.equal(observed.frames[1].embeddingVisibility.state, 'visible', 'An exact OOP child target proves its own embedding.');
  assert.equal(observed.frames[2].embeddingVisibility.state, 'unknown', 'Unproven OOP descendants stay independently observable.');
  ambiguousTargets = true;
  observed = await f.driver.perform({ action: 'snapshot', tabId: tab.id }, { source: 'user' });
  assert.equal(observed.frames[1].embeddingVisibility.reason, 'owner-ambiguous');
  assert.equal(observed.frames[1].elements.length, 1);
  ambiguousTargets = false; missingTarget = true;
  observed = await f.driver.perform({ action: 'snapshot', tabId: tab.id }, { source: 'user' });
  assert.equal(observed.frames[1].embeddingVisibility.reason, 'owner-unavailable', 'A target under another parent cannot identify this owner.');
  assert.equal(observed.frames[1].elements.length, 1);
  missingTarget = false;
  main.frames = [child, { ...child, routingId: 4 }];
  observed = await f.driver.perform({ action: 'snapshot', tabId: tab.id }, { source: 'user' });
  assert.equal(observed.frames[1].embeddingVisibility.reason, 'owner-ambiguous', 'A partial target list cannot disambiguate duplicate-URL siblings.');
  assert.equal(observed.frames[1].elements.length, 1);
  main.frames = [child]; omittedChild = false;
  ambiguous = true;
  observed = await f.driver.perform({ action: 'snapshot', tabId: tab.id }, { source: 'user' });
  assert.equal(observed.frames[1].embeddingVisibility.state, 'unknown');
  assert.equal(observed.frames[1].embeddingVisibility.reason, 'owner-ambiguous');
  assert.equal(observed.frames[1].elements.length, 1, 'Ambiguous ownership cannot hide an independently readable frame.');
  ambiguous = false; unavailable = true;
  observed = await f.driver.perform({ action: 'snapshot', tabId: tab.id }, { source: 'user' });
  assert.equal(observed.frames[1].embeddingVisibility.state, 'unknown');
  assert.equal(observed.frames[1].embeddingVisibility.reason, 'inspection-unavailable');
  assert.equal(observed.frames[1].elements.length, 1);
});

test('native cleanup checks a synthetic page without navigation and rejects form/person-touched state', async t => {
  const { driver, windows } = await fixture(t); await driver.init();
  const owner = { taskId: 'fixture-conversation', nodeId: 'research', runId: 'fixture-run',
    conversationId: 'fixture-conversation' };
  const tab = driver.newTab('https://fixture.invalid/completed', { owner }); await tab.loading;
  const before = driver.status().tabs.find(entry => entry.tabId === tab.id);
  const loads = [...windows[0].loads], wc = tab.window.webContents;
  wc.executeJavaScript = async script => { assert.match(script, /querySelector/); return {state:'interactive'}; };
  assert.equal((await driver.cleanupInspection(tab.id)).state, 'interactive');
  tab.userPinned = true;
  assert.match((await driver.cleanupInspection(tab.id)).reason, /person-touched/);
  tab.userPinned = false;
  wc.executeJavaScript = async () => ({state:'clear'});
  assert.equal((await driver.cleanupInspection(tab.id)).state, 'limited');
  assert.deepEqual(windows[0].loads, loads, 'Inspecting must not reload or navigate.');
  await assert.rejects(driver.perform({ action:'close', tabId:tab.id,
    expectedDocumentId: 'stale', expectedUrl:before.url }, { source:'host-cleanup' }),
  { code:'BROWSER_CLEANUP_STALE_TARGET' });
  assert.ok(driver.tabs.has(tab.id));
  await driver.perform({ action:'close', tabId:tab.id,
    expectedDocumentId:before.documentId, expectedUrl:before.url }, { source:'host-cleanup', cleanupReviewed:true });
  assert.equal(driver.tabs.has(tab.id), false);
});

/** Deliberately minimal isolated DOM: top-level querySelector cannot see shadow roots or child documents. */
const cleanupDocument = (elements = []) => ({
  nodeType: 9, readyState:'complete',
  querySelector:() => elements.find(element => ['form','input','textarea','select'].includes(element.localName)
    || element.editable === true) || null,
  querySelectorAll:() => elements,
});
const cleanupElement = (localName, fields = {}) => ({localName, shadowRoot:null, ...fields});

test('cleanup inspection finds unfinished nested iframe/shadow forms, protects opaque frames and still permits clean inspected roots', async t => {
  const {driver}=await fixture(t); await driver.init();
  const owner={taskId:'fixture-cleanup',runId:'run-cleanup',nodeId:'research',conversationId:'fixture-cleanup'};
  const tab=driver.newTab('https://fixture.invalid/completed',{owner});await tab.loading;
  const wc=tab.window.webContents;
  const inspect=async document => {
    wc.executeJavaScript=async source=>{
      assert.match(source,/querySelector/);
      return Function('document','return '+source)(document);
    };
    return driver.cleanupInspection(tab.id);
  };
  const empty=cleanupDocument([cleanupElement('p')]);
  assert.equal((await inspect(empty)).state,'limited','A simple page is a manually reviewable candidate, not certified empty of hidden content.');
  const frameForm=cleanupDocument([cleanupElement('form')]);
  const child=cleanupElement('iframe',{contentDocument:frameForm});
  assert.equal((await inspect(cleanupDocument([child]))).state,'interactive','Nested form cannot be mistaken for an empty top document.');
  const nestedClean=cleanupDocument([cleanupElement('iframe',{contentDocument:cleanupDocument([cleanupElement('p')])})]);
  assert.equal((await inspect(nestedClean)).state,'limited','Fully traversed same-origin iframe remains eligible for manual review.');
  const shadowForm={querySelector:()=>({}),querySelectorAll:()=>[cleanupElement('form')]};
  assert.equal((await inspect(cleanupDocument([cleanupElement('x-form',{shadowRoot:shadowForm})]))).state,'interactive');
  const shadowIframe={querySelector:()=>null,querySelectorAll:()=>[cleanupElement('iframe',{contentDocument:frameForm})]};
  assert.equal((await inspect(cleanupDocument([cleanupElement('x-nested',{shadowRoot:shadowIframe})]))).state,'interactive',
    'An iframe inside a shadow tree must also be inspected.');
  const cleanShadow={querySelector:()=>null,querySelectorAll:()=>[cleanupElement('p')]};
  assert.equal((await inspect(cleanupDocument([cleanupElement('x-shell',{shadowRoot:cleanShadow})]))).state,'limited');
  const blocked=cleanupElement('iframe');
  Object.defineProperty(blocked,'contentDocument',{get(){throw Error('cross-origin');}});
  assert.equal((await inspect(cleanupDocument([blocked]))).state,'unknown','Uninspectable iframe must not be clean.');
  assert.equal((await inspect(cleanupDocument([cleanupElement('iframe',{contentDocument:null})]))).state,'unknown',
    'An unready frame cannot be treated as empty.');
  assert.equal((await inspect(cleanupDocument([cleanupElement('x-closed')]))).state,'unknown','Unobservable custom closed shadow must not be clean.');
  wc.executeJavaScript=async()=>false;
  assert.equal((await driver.cleanupInspection(tab.id)).state,'unknown',
    'Legacy Boolean false is not complete multi-scope evidence.');
  assert.ok(driver.tabs.has(tab.id),'Read-only inspection must not close fixture tabs.');
});

test('closed shadow content on an ordinary div is not falsely certified clear and needs an explicit local review', async t => {
  const { driver } = await fixture(t); await driver.init();
  const owner = { taskId: 'fixture-cleanup', runId: 'run-cleanup', nodeId: 'research', conversationId: 'fixture-cleanup' };
  const tab = driver.newTab('https://fixture.invalid/ordinary-div', { owner }); await tab.loading;
  const before = driver.status().tabs.find(item => item.tabId === tab.id);
  const ordinary = cleanupElement('div', { inaccessibleClosedShadowContains: cleanupElement('form') });
  const page = cleanupDocument([ordinary]);
  tab.window.webContents.executeJavaScript = async source => Function('document', 'return ' + source)(page);
  const observed = await driver.cleanupInspection(tab.id);
  assert.equal(observed.state, 'limited',
    'A closed shadow tree on built-in elements is not visible to page JS: never certify the entire page clear.');
  assert.match(observed.reason, /closed shadow/i);
  await assert.rejects(driver.perform({ action: 'close', tabId: tab.id,
    expectedUrl: before.url, expectedDocumentId: before.documentId }, { source: 'host-cleanup' }),
  { code: 'BROWSER_CLEANUP_REVIEW_REQUIRED' });
  assert.ok(driver.tabs.has(tab.id), 'Without explicit per-page review, a hidden draft keeps its tab.');
  await driver.perform({ action: 'close', tabId: tab.id,
    expectedUrl: before.url, expectedDocumentId: before.documentId },
  { source: 'host-cleanup', cleanupReviewed: true });
  assert.equal(driver.tabs.has(tab.id), false, 'A deliberate reviewed manual close remains possible.');
});

for (const [name,mutate] of [
  ['user pin',tab=>{tab.userPinned=true;}],
  ['human attachment',tab=>{tab.humanCreated=true;}],
  ['active download',(tab,driver)=>{driver.downloads.push({tabId:tab.id,status:'downloading'});}],
  ['pending browser dialog',tab=>{tab.pendingInteraction={status:'pending',kind:'javascript_dialog'};}],
  ['pending website effect',tab=>{tab.submissionObservations={completed:[],pending:new Map([['post',{status:'pending'}]]),saved:()=>({})};}],
  ['pending external handoff',tab=>{tab.externalHandoff={status:'pending'};}],
  ['unsettled native input',tab=>{tab.suspendedWork.add('in-flight');}],
]) test('delayed cleanup DOM probe preserves a tab when '+name+' appears while pending', async t => {
  const {driver}=await fixture(t);await driver.init();
  const owner={taskId:'fixture-cleanup',runId:'run-cleanup',nodeId:'research',conversationId:'fixture-cleanup'};
  const tab=driver.newTab('https://fixture.invalid/completed',{owner});await tab.loading;
  const before=driver.status().tabs.find(item=>item.tabId===tab.id);
  let resolve;tab.window.webContents.executeJavaScript=()=>new Promise(done=>{resolve=done;});
  const pending=driver.perform({action:'close',tabId:tab.id,expectedUrl:before.url,expectedDocumentId:before.documentId},{source:'host-cleanup',cleanupReviewed:true});
  for(let i=0;!resolve&&i<50;i++)await tick();
  assert.equal(typeof resolve,'function','Native probe must be in flight before changing page state.');
  mutate(tab,driver);
  resolve({state:'clear'});
  await assert.rejects(pending,/pending|person|download|interaction|unsettled|protected|page|clean|effect|inspect/i);
  assert.ok(driver.tabs.has(tab.id),'Newly busy or person-owned page must remain open.');
});

test('delayed cleanup DOM probe observes cancellation before close despite an earlier clean read', async t => {
  const {driver}=await fixture(t);await driver.init();
  const owner={taskId:'fixture-cleanup',runId:'run-cleanup',nodeId:'research',conversationId:'fixture-cleanup'};
  const tab=driver.newTab('https://fixture.invalid/completed',{owner});await tab.loading;
  const before=driver.status().tabs.find(item=>item.tabId===tab.id);
  const controller=new AbortController();
  let resolve;tab.window.webContents.executeJavaScript=()=>new Promise(done=>{resolve=done;});
  const pending=driver.perform({action:'close',tabId:tab.id,expectedUrl:before.url,expectedDocumentId:before.documentId},{source:'host-cleanup',signal:controller.signal,cleanupReviewed:true});
  for(let i=0;!resolve&&i<50;i++)await tick();
  assert.equal(typeof resolve,'function');
  controller.abort();resolve({state:'clear'});
  await assert.rejects(pending,{name:'AbortError'});
  assert.ok(driver.tabs.has(tab.id),'A canceled cleanup must preserve the tab.');
});

test('local files and Chromium internal pages keep their actual URL and survive a lazy restart', async t => {
  const { driver, directory, windows } = await fixture(t); await driver.init();
  const local = path.join(directory, 'local fixture.html'); await writeFile(local, '<!doctype html><title>Local fixture</title><input>');
  const fileURL = pathToFileURL(local).href, browser = new BrowserWorkspace({ driver }); t.after(() => browser.close());
  const file = await browser.perform({ action: 'open', browser: 'relay', url: fileURL }, { source: 'user' });
  assert.equal(file.url, fileURL); assert.deepEqual(windows[0].loads, ['about:blank', fileURL]);
  await browser.perform({ action: 'type', browser: 'relay', tabId: file.tabId, text: 'Local page input',
    expectedDocumentId: file.documentId, expectedUrl: fileURL }, { source: 'user' });
  assert.ok(windows[0].protocol.some(call => call.method === 'Input.insertText'));
  const internal = await browser.perform({ action: 'open', browser: 'relay', url: 'about:version' }, { source: 'user' });
  const tab = driver.tabs.get(internal.tabId); let prevented = 0;
  tab.window.webContents.emit('will-redirect', { preventDefault: () => prevented++ }, 'chrome://version/');
  tab.window.url = 'chrome://version/'; tab.window.webContents.emit('did-frame-navigate', {}, 'chrome://version/', 200, 'OK', true);
  assert.equal(prevented, 0); assert.equal(driver.status().tabs.find(item => item.tabId === tab.id).url, 'chrome://version/');
  tab.window.webContents.emit('will-navigate', { preventDefault: () => prevented++ }, fileURL); assert.equal(prevented, 0);
  tab.window.webContents.emit('will-navigate', { preventDefault: () => prevented++ }, 'javascript:alert(1)'); assert.equal(prevented, 0);
  const fragment = await browser.perform({ action: 'open', browser: 'relay', url: 'about:blank#notes' }, { source: 'user' });
  assert.equal(fragment.title, 'New tab'); await driver.close();
  const count = windows.length, restored = new driver.constructor({ dataDir: directory, downloadDir: path.join(directory, 'downloads') });
  try {
    await restored.init(); assert.equal(windows.length, count);
    assert.deepEqual(restored.status().tabs.map(item => item.url), [fileURL, 'chrome://version/', 'about:blank#notes']);
    assert.equal(restored.status().activeTab, fragment.tabId); assert.ok(restored.status().tabs.every(item => item.suspended));
    assert.equal((await restored.perform({ action: 'read', tabId: file.tabId }, { source: 'user' })).url, fileURL);
  } finally { await restored.close(); }
});

test('contained pages do not attach webviews that could bypass the reserved chat boundary', async t => {
  const { driver } = await fixture(t); await driver.init();
  const tab = driver.newTab('https://example.test/'); await tab.loading;
  let prevented = false;
  tab.window.webContents.emit('will-attach-webview', { preventDefault: () => { prevented = true; } }, {}, {});
  assert.equal(prevented, true);
});

test('human tabs and popups can pass eight personal pages while total live and saved budgets remain intact', async t => {
  const { driver, Window, directory } = await fixture(t, { limits: { maxLiveTabs: 10, maxSavedTabs: 11 } }); await driver.init();
  const pages = [];
  for (let i = 0; i < 9; i++) pages.push(await driver.perform({ action: 'open', url: 'about:blank' }, { source: 'user' }));
  assert.equal(driver.tabs.size, 9); assert.equal(new Set(pages.map(page => page.tabId)).size, 9);
  const parent = driver.tabs.get(pages[0].tabId), popup = parent.window.webContents.openHandler({ url: 'https://signin.example.test/' });
  assert.equal(popup.action, 'allow');
  const child = new Window(popup.overrideBrowserWindowOptions); child.url = 'https://signin.example.test/';
  parent.window.webContents.emit('did-create-window', child, { url: child.url });
  assert.equal(child.destroyed, false); assert.equal(driver.tabs.size, 10);
  await assert.rejects(driver.perform({ action: 'open', url: 'about:blank' }, { source: 'user' }), { code: 'BROWSER_LIVE_LIMIT' });
  await driver.perform({ action: 'suspend', tabId: pages[1].tabId }, { source: 'user' });
  await driver.perform({ action: 'open', url: 'about:blank' }, { source: 'user' });
  await assert.rejects(driver.perform({ action: 'open', url: 'about:blank' }, { source: 'user' }), { code: 'BROWSER_SAVED_LIMIT' });
  const saved = JSON.parse(await readFile(path.join(directory, 'browser-tabs.json'), 'utf8'));
  assert.equal(saved.tabs.length, 11); assert.ok(saved.tabs.every(tab => tab.humanCreated === true));
  await driver.close();
  const restored = new driver.constructor({ dataDir: directory, downloadDir: path.join(directory, 'downloads') });
  try {
    await restored.init(); assert.equal(restored.tabs.size, 11); assert.ok([...restored.tabs.values()].every(tab => tab.humanCreated));
    const resumed = await restored.perform({ action: 'read', tabId: pages[0].tabId }, { source: 'user' });
    assert.equal(resumed.tabId, pages[0].tabId);
    assert.equal(restored.tabs.get(pages[0].tabId).window.webContents.openHandler({ url: 'https://signin.example.test/' }).action, 'allow');
  } finally { await restored.close(); }
});

test('human branch moves durably transfer folder ownership while old agent targets cannot retarget the moved pages', async t => {
  const { driver, directory, windows } = await fixture(t); await driver.init();
  const alice = taskOwner('move-alice'), bob = taskOwner('move-bob');
  const root = await driver.perform({ action: 'open', url: 'https://alice.example/' }, { owner: alice });
  const kept = await driver.perform({ action: 'open', url: 'https://alice.example/kept' }, { owner: alice });
  const child = await driver.perform({ action: 'open', url: 'https://alice.example/child', parentTabId: root.tabId }, { owner: alice });
  const destination = await driver.perform({ action: 'open', url: 'https://bob.example/' }, { owner: bob });
  const rootTab = driver.tabs.get(root.tabId), childTab = driver.tabs.get(child.tabId), destinationTab = driver.tabs.get(destination.tabId);
  await driver.perform({ action: 'tab_move', tabId: root.tabId, folderId: 'folder_user', parentTabId: null }, { source: 'user' });
  assert.equal(rootTab.owner, null); assert.equal(childTab.owner, null); assert.equal(childTab.parentTabId, root.tabId);
  assert.equal(driver.ownerActiveTabs.get(alice.taskId+'\0'+alice.nodeId), kept.tabId);
  await assert.rejects(driver.perform({ action: 'navigate', tabId: root.tabId, url: 'https://wrong.example/' }, { owner: alice }), { code: 'BROWSER_TAB_OWNERSHIP' });
  await driver.perform({ action: 'tab_move', tabId: root.tabId, parentTabId: destination.tabId }, { source: 'user' });
  for (const tab of [rootTab, childTab]) { assert.deepEqual(tab.owner, { taskId: bob.taskId, runId: bob.runId, nodeId: bob.nodeId }); assert.equal(tab.folderId, destinationTab.folderId); assert.equal(tab.userPinned, true); }
  assert.equal(rootTab.parentTabId, destination.tabId); assert.equal(childTab.parentTabId, root.tabId);
  assert.equal(driver.ownerActiveTabs.get(bob.taskId+'\0'+bob.nodeId), destination.tabId, 'Moving a branch must not silently retarget the destination worker.');
  const cleanup = await driver.releaseOwner(bob); assert.ok(cleanup.retained.some(item => item.tabId === root.tabId));
  const personal = await driver.perform({ action: 'open', url: 'about:blank' }, { source: 'user' });
  await driver.perform({ action: 'tab_move', tabId: personal.tabId, folderId: destinationTab.folderId, parentTabId: null }, { source: 'user' });
  assert.deepEqual(driver.tabs.get(personal.tabId).owner, { taskId: bob.taskId, runId: 'user', nodeId: 'conversation', conversationId: bob.taskId });
  const { agentBrowserRequest } = await import('../lib/browser.mjs');
  assert.equal(agentBrowserRequest({ action: 'read', tabId: personal.tabId }, driver.status(), bob).tabId, personal.tabId, 'A manual move into the conversation must remain usable by its agent.');
  await assert.rejects(driver.perform({ action: 'tab_move', tabId: kept.tabId, parentTabId: root.tabId }, { owner: alice }), { code: 'BROWSER_FOLDER_OWNERSHIP' });
  const before = driver.status().tabs.map(({tabId,folderId,parentTabId,owner}) => ({tabId,folderId,parentTabId,owner}));
  const disk = JSON.parse(await readFile(path.join(directory, 'browser-tabs.json'), 'utf8'));
  assert.equal(disk.tabs.find(tab => tab.tabId === root.tabId).owner.taskId, bob.taskId); await driver.close();
  const count = windows.length, restored = new driver.constructor({ dataDir: directory, downloadDir: path.join(directory, 'downloads') });
  try { await restored.init(); assert.equal(windows.length, count); assert.deepEqual(restored.status().tabs.map(({tabId,folderId,parentTabId,owner}) => ({tabId,folderId,parentTabId,owner})), before); }
  finally { await restored.close(); }
});

test('user and worker tabs in the same task share the global live budget', async t => {
  const { driver } = await fixture(t, { limits: { maxLiveTabs: 4 } }); await driver.init();
  const owner = taskOwner('human-resume');
  await driver.perform({ action: 'open', url: 'https://task.example/live' }, { owner });
  const suspended = driver.newTab('https://task.example/saved', { restore: true, owner });
  const result = await driver.perform({ action: 'read', tabId: suspended.id }, { source: 'user' });
  assert.equal(result.tabId, suspended.id); assert.equal(suspended.humanCreated, true); assert.equal(driver.status().capacity.live, 2);
  await driver.perform({ action: 'open', url: 'https://task.example/agent-extra' }, { owner });
  const human = await driver.perform({ action: 'open', url: 'about:blank', folderId: suspended.folderId }, { source: 'user' });
  assert.equal(driver.tabs.get(human.tabId).owner.taskId, owner.taskId); assert.equal(driver.status().capacity.live, 4);
  await assert.rejects(driver.perform({ action: 'open', url: 'about:blank' }, { source: 'user' }), { code: 'BROWSER_LIVE_LIMIT' });
});

test('independent blank tabs, explicit metadata selection and close persist before their API receipts', async t => {
  const { driver, windows, directory } = await fixture(t); await driver.init();
  const router = new BrowserRouter({ independent: driver }), browser = new BrowserWorkspace({ driver: router });
  t.after(() => browser.close());
  const first = await browser.perform({ action: 'open', browser: 'relay', url: 'about:blank' }, { source: 'user' });
  const second = await browser.perform({ action: 'open', browser: 'relay', url: 'about:blank' }, { source: 'user' });
  assert.notEqual(first.tabId, second.tabId); assert.equal(first.url, 'about:blank'); assert.equal(first.title, 'New tab');
  assert.equal(second.title, 'New tab'); assert.equal(windows.length, 2);
  for (const window of windows) { assertContained(window); assert.deepEqual(window.loads, ['about:blank']); }
  let saved = JSON.parse(await readFile(path.join(directory, 'browser-tabs.json'), 'utf8'));
  assert.equal(saved.activeTab, second.tabId); assert.deepEqual(saved.tabs.map(tab => [tab.tabId, tab.url, tab.title]),
    [[first.tabId, 'about:blank', 'New tab'], [second.tabId, 'about:blank', 'New tab']]);
  const protocolCounts = windows.map(window => window.protocol.length);
  const selected = await browser.perform({ action: 'tab_select', browser: 'relay', tabId: first.tabId }, { source: 'user' });
  assert.equal(selected.activeTab, first.tabId); assert.equal(router.status().activeTab, first.tabId);
  assert.deepEqual(windows.map(window => window.protocol.length), protocolCounts, 'Selecting a saved tab must not perform page work.');
  saved = JSON.parse(await readFile(path.join(directory, 'browser-tabs.json'), 'utf8')); assert.equal(saved.activeTab, first.tabId);
  const closed = await browser.perform({ action: 'close', browser: 'relay', tabId: second.tabId }, { source: 'user' });
  assert.equal(closed.activeTab, first.tabId); assert.deepEqual(closed.tabs.map(tab => tab.tabId), [first.tabId]);
  saved = JSON.parse(await readFile(path.join(directory, 'browser-tabs.json'), 'utf8'));
  assert.equal(saved.activeTab, first.tabId); assert.deepEqual(saved.tabs.map(tab => tab.tabId), [first.tabId]);
});

test('blank and HTTP pages restore lazily with the selected ID and blank navigation retains its WebContents', async t => {
  const { driver, windows, directory } = await fixture(t); await driver.init();
  const blank = await driver.perform({ action: 'open', url: 'about:blank' }, { source: 'user' });
  const website = await driver.perform({ action: 'open', url: 'https://saved.example.test/' }, { source: 'user' });
  await driver.perform({ action: 'tab_select', tabId: blank.tabId }, { source: 'user' }); await driver.close();
  const nativeCount = windows.length, restored = new driver.constructor({ dataDir: directory, downloadDir: path.join(directory, 'downloads') });
  try {
    await restored.init(); const status = restored.status();
    assert.equal(windows.length, nativeCount); assert.equal(status.activeTab, blank.tabId);
    assert.deepEqual(status.tabs.map(tab => [tab.tabId, tab.url]), [[blank.tabId, 'about:blank'], [website.tabId, 'https://saved.example.test/']]);
    assert.ok(status.tabs.every(tab => tab.suspended && !tab.canGoBack && !tab.canGoForward));
    assert.equal(status.tabs[0].title, 'New tab');
    await restored.perform({ action: 'tab_select', tabId: blank.tabId }, { source: 'user' });
    assert.equal(windows.length, nativeCount, 'Metadata selection must not materialize a restored page.');
    const resumed = await restored.perform({ action: 'read', tabId: blank.tabId }, { source: 'user' });
    const tab = restored.tabs.get(blank.tabId), contents = tab.window.webContents;
    assert.equal(resumed.url, 'about:blank'); assert.equal(resumed.title, 'New tab');
    assert.deepEqual(tab.window.loads, ['about:blank']); assert.equal(restored.tabs.get(website.tabId).window, null);
    const navigated = await restored.perform({ action: 'navigate', tabId: blank.tabId, url: 'https://new.example.test/' }, { source: 'user' });
    assert.equal(navigated.tabId, blank.tabId); assert.equal(navigated.url, 'https://new.example.test/'); assert.equal(tab.window.webContents, contents);
    // A direct human location change bypasses the command API but still saves the real blank URL.
    tab.window.url = 'about:blank'; contents.emit('did-frame-navigate', {}, 'about:blank', 200, 'OK', true); await restored.writeChain;
    assert.equal(restored.status().tabs.find(item => item.tabId === blank.tabId).title, 'New tab');
    const saved = JSON.parse(await readFile(path.join(directory, 'browser-tabs.json'), 'utf8'));
    assert.equal(saved.tabs.find(item => item.tabId === blank.tabId).url, 'about:blank');
    const suspended = await restored.perform({ action: 'suspend', tabId: blank.tabId }, { source: 'user' });
    assert.equal(suspended.tabs.find(item => item.tabId === blank.tabId).suspended, true);
    assert.equal((await restored.perform({ action: 'read', tabId: blank.tabId }, { source: 'user' })).url, 'about:blank');
  } finally { await restored.close(); }
});

test('metadata tab selection preserves an authentication challenge and reports only live navigation history', async t => {
  const { driver, windows, directory } = await fixture(t); await driver.init();
  const blank = driver.newTab('about:blank', { restore: true });
  const other = await driver.perform({ action: 'open', url: 'https://signin.example.test/' }, { source: 'user' });
  const tab = driver.tabs.get(other.tabId); let cancelled = 0;
  const challengeId = driver.beginAuthentication(tab, { url: other.url }, { realm: 'Fixture', scheme: 'basic' }, () => cancelled++);
  tab.window.webContents.navigationHistory = { canGoBack: () => true, canGoForward: () => false };
  assert.equal(driver.status().tabs.find(item => item.tabId === tab.id).canGoBack, true);
  const protocols = windows.map(window => window.protocol.length);
  const selected = await driver.perform({ action: 'tab_select', tabId: tab.id }, { source: 'user' });
  assert.equal(selected.activeTab, tab.id); assert.equal(selected.tabs.find(item => item.tabId === tab.id).pendingInteraction.challengeId, challengeId);
  assert.equal(cancelled, 0); assert.deepEqual(windows.map(window => window.protocol.length), protocols);
  await driver.perform({ action: 'tab_select', tabId: blank.id }, { source: 'user' });
  assert.equal(windows.length, 1); assert.equal(driver.status().tabs.find(item => item.tabId === blank.id).canGoBack, false);
  assert.equal(JSON.parse(await readFile(path.join(directory, 'browser-tabs.json'), 'utf8')).activeTab, blank.id);
  await assert.rejects(driver.perform({ action: 'tab_select' }), { code: 'BROWSER_VALIDATION' });
});

test('new blank tabs and metadata selection retain their in-memory effect when saving cannot be confirmed', async t => {
  const { driver, windows, directory } = await fixture(t); await driver.init();
  const blank = await driver.perform({ action: 'open', url: 'about:blank' }, { source: 'user' });
  const second = await driver.perform({ action: 'open', url: 'about:blank' }, { source: 'user' });
  driver.dataDir = path.join(directory, 'missing-storage');
  try {
    const protocols = windows.map(window => window.protocol.length);
    await assert.rejects(driver.perform({ action: 'tab_select', tabId: blank.tabId }, { source: 'user' }), { code: 'BROWSER_SAVE_FAILED', actionDispatched: true });
    assert.equal(driver.status().activeTab, blank.tabId); assert.equal(driver.status().tabs.length, 2);
    assert.deepEqual(windows.map(window => window.protocol.length), protocols);
    await assert.rejects(driver.perform({ action: 'close', tabId: second.tabId }, { source: 'user' }), { code: 'BROWSER_SAVE_FAILED', actionDispatched: true });
    assert.deepEqual(driver.status().tabs.map(tab => tab.tabId), [blank.tabId]);
    await assert.rejects(driver.perform({ action: 'open', url: 'about:blank' }, { source: 'user' }), { code: 'BROWSER_SAVE_FAILED', actionDispatched: true });
    assert.equal(driver.status().tabs.length, 2, 'A failed save receipt must not discard or replay its created tab.');
  } finally { driver.dataDir = directory; await driver.flushPersistence(); }
  assert.equal(JSON.parse(await readFile(path.join(directory, 'browser-tabs.json'), 'utf8')).tabs.length, 2);
});

test('a detached renderer ref preserves its message across a boundary that loses Error properties', async t => {
  const { driver } = await fixture(t), tab = driver.newTab('https://example.test/composer'); await tab.loading;
  const frame = tab.window.webContents.mainFrame, context = vm.createContext({ [driver.key]: { elements: new Map([['old-media', { isConnected: false }]]) } });
  frame.executeJavaScript = async code => {
    // Model a cross-process boundary that copies ordinary data but drops the
    // non-enumerable message of an uncaught renderer Error.
    try { return JSON.parse(JSON.stringify(await vm.runInContext(code, context))); }
    catch (cause) { throw JSON.parse(JSON.stringify(cause)); }
  };
  rememberFixtureRef(driver, tab, 'old-media', frame);
  const browser = new BrowserWorkspace({ driver }); t.after(() => browser.close());
  const result = await createBrowserToolHandler({ browser })({ name: 'relay_browser', arguments: { action: 'click', tabId: tab.id, ref: 'old-media' } });
  assert.equal(result.success, false); assert.equal(result.code, 'BROWSER_REF_STALE');
  const { observation, ...recovery } = JSON.parse(result.contentItems[0].text).recovery;
  assert.equal(observation.tabId, tab.id);
  assert.deepEqual({ ...JSON.parse(result.contentItems[0].text), recovery }, {
    error: 'This element ref is stale. Take a new snapshot and choose its current ref. Do not reuse this ref. Observe the current page, then select the intended control\'s ref from frames[].elements[].ref. No page input was dispatched.',
    code: 'BROWSER_REF_STALE',
    actionDispatched: false,
    inputDispatched: false,
    pointerStage: 'pre-pointer-identity',
    browserReferenceDiagnostic: { reason: 'control-changed', controlBindingCause: 'control-disconnected',
      observedRevision: 0, currentRevision: 0, topUrlChanged: false, frameUrlChanged: false, frameLineageChanged: false },
    recovery: { nextCall: { action: 'snapshot', browser: 'relay', tabId: tab.id }, refSource: 'frames[].elements[].ref' },
  });
  assert.equal(tab.window.protocol.some(item => item.method.startsWith('Input.')), false, 'A detached target must fail before browser input.');
  assert.equal(tab.window.captureArgs, undefined, 'A detached target must fail before pointer preparation.');
});

async function goalPointerFixture(t, { covered = true, modal = false, inputError, embeddedCandidates, frameOwnerError, pointerMismatch = false } = {}) {
  let ref, scrolls = 0, captures = 0, overlay = covered, candidates = embeddedCandidates, pointerContext, observing = 0;
  const scrollAlignments = [], targetLookups = [];
  const childURL = 'https://identity.example.test/control', quad = [150, 80, 450, 80, 450, 230, 150, 230];
  const childViewport = { width: 300, height: 150 };
  const f = await fixture(t, { command: async (method, params, window, sessionId) => {
    if (embeddedCandidates !== undefined) {
      if (method === 'Page.getFrameTree') return { frameTree: sessionId
        ? { frame: { id: 'owned-frame', url: childURL } }
        : { frame: { id: 'root', url: window.url }, childFrames: [] } };
      if (method === 'Target.getTargets') {
        targetLookups.push(observing ? 'observation' : 'action');
        return { targetInfos: [
          { type: 'iframe', targetId: 'unrelated-parent', url: childURL, parentFrameId: 'other-root' },
          { type: 'page', targetId: 'same-url-page', url: childURL, parentFrameId: 'root' },
          ...Array.from({ length: candidates }, (_, index) => ({ type: 'iframe',
            targetId: index ? 'duplicate-frame' : 'owned-frame', url: childURL, parentFrameId: 'root' })),
        ] };
      }
      if (method === 'DOM.getFrameOwner') { if (frameOwnerError) throw frameOwnerError; return { backendNodeId: 7 }; }
      if (method === 'DOM.getBoxModel') return { model: { content: quad } };
      if (method === 'Runtime.evaluate') {
        if (params.expression === '({width:innerWidth,height:innerHeight})') return { result: { value: childViewport } };
        return { result: sessionId ? { subtype: 'null', value: null } : { objectId: 'exact-owner' } };
      }
      if (method === 'DOM.describeNode') return { node: { nodeName: 'IFRAME', frameId: 'owned-frame' } };
      if (method === 'Target.attachToTarget') { assert.equal(params.targetId, 'owned-frame'); return { sessionId: 'exact-child-session' }; }
    }
    if (method === 'Input.dispatchMouseEvent' && params.type === 'mousePressed' && inputError) throw inputError;
    if (pointerMismatch === 'different-native-hit') {
      if (method === 'Page.getLayoutMetrics') return {cssLayoutViewport:{pageX:0,pageY:240.5,clientWidth:1280,clientHeight:900}};
      if (method === 'Runtime.callFunctionOn') {
        pointerContext.pointerFixtureArgumentValues = params.arguments.map(argument => argument.value);
        const value = vm.runInContext('('+params.functionDeclaration+').apply(pointerFixtureHit, pointerFixtureArgumentValues)', pointerContext);
        return {result:{value:JSON.parse(JSON.stringify(value))}};
      }
    }
    if(method==='Runtime.callFunctionOn'&&pointerMismatch)return {result:{value:{verified:false}}};
    return pointerProof(method, params, ref, embeddedCandidates === undefined ? undefined : childViewport);
  } });
  // Initial and recovery snapshots can inspect iframe visibility independently
  // of action frame resolution. Trace their real boundary without replacing it.
  const snapshot = f.driver.snapshot.bind(f.driver);
  f.driver.snapshot = async (...args) => {
    observing++;
    try { return await snapshot(...args); }
    finally { observing--; }
  };
  const tab = f.driver.newTab('https://example.test/covered-control'); await tab.loading;
  const control = {
    tagName: 'BUTTON', type: 'button', children: [], childNodes: [], labels: [],
    textContent: 'Continue', isConnected: true, form: null,
    getAttribute: name => name === 'aria-label' ? 'Continue' : null,
    getBoundingClientRect: () => ({ x: 10, y: 10, width: 100, height: 20 }),
    getRootNode: () => document, contains: other => other === control, closest: () => null,
    scrollIntoView: options => { scrolls++; scrollAlignments.push(options); },
  };
  const covering = { contains: () => false, getBoundingClientRect: () => ({x:0,y:0,width:1280,height:900}) };
  const dialogElement={getBoundingClientRect:()=>({x:400,y:300,width:450,height:230})};
  const document = {
    forms: [], title: 'Covered control', readyState: 'complete',
    documentElement: { children: [control] }, getElementById: () => null,
    querySelectorAll: selector => modal && selector.includes('dialog') ? [dialogElement] : [], elementFromPoint: () => overlay ? covering : control,
  };
  const main = tab.window.webContents.mainFrame;
  let frame = main;
  if (embeddedCandidates !== undefined) {
    frame = { parent: main, processId: 2, routingId: 2, url: childURL, name: '', frames: [], framesInSubtree: [] };
    main.url = tab.url; main.frames = [frame]; main.framesInSubtree = [main, frame];
  }
  const context = vm.createContext({ document, location: { href: frame === main ? tab.url : childURL },
    innerWidth: frame === main ? 1280 : childViewport.width, innerHeight: frame === main ? 900 : childViewport.height,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible' }) });
  control.ownerDocument = document;
  pointerContext = context;
  context.pointerFixtureHit = {nodeType:1,tagName:'DIV',isConnected:true,ownerDocument:document,id:'PRIVATE_FIXED_OVERLAY'};
  frame.executeJavaScript = async code => {
    // Exercise the real renderer functions across the same plain-data boundary
    // that loses non-enumerable properties of uncaught renderer Errors.
    try { return JSON.parse(JSON.stringify(await vm.runInContext(code, context))); }
    catch (cause) { throw JSON.parse(JSON.stringify(cause)); }
  };
  const capturePage = tab.window.webContents.capturePage;
  tab.window.webContents.capturePage = async (...args) => { captures++; return capturePage(...args); };
  const browser = new BrowserWorkspace({ driver: f.driver }); t.after(() => browser.close());
  const conversations = { states: { root: {} }, async changeState(id, patch) {
    this.states[id] = { ...this.states[id], ...patch };
  } };
  const manager = new ConversationGoals({ engine: { runs: new Map() }, conversations, autoStart: false });
  const run = { id: 'turn', taskId: 'root', goal: { id: 'goal' }, goalEvidence: [] };
  const wrapped = manager.wrapTools(run, 'agent', createBrowserToolHandler({ browser }));
  const snapshotCall = { name: 'relay_browser', arguments: { action: 'snapshot', tabId: tab.id } };
  const observe = async () => {
    const result = await wrapped(snapshotCall); assert.equal(result.success, true);
    return JSON.parse(result.contentItems[0].text);
  };
  const first = await observe();
  ref = first.frames.flatMap(frame => frame.elements)[0].ref;
  const original = { name: 'relay_browser', arguments: { action: 'click', tabId: tab.id, ref,
    expectedDocumentId: first.documentId, expectedUrl: first.url } };
  return { ...f, tab, control, conversations, run, wrapped, observe, original, targetLookups,
    scrolls: () => scrolls, scrollAlignments, captures: () => captures, uncover: () => { overlay = false; }, resolveFrame: () => { candidates = 1; } };
}

test('malformed key-only Goal browser operation reports typed validation before any input',async t=>{
  const f=await goalPointerFixture(t,{covered:false});
  const result=await f.wrapped({name:'relay_browser',arguments:{key:'Tab'}});
  assert.equal(result.success,false);
  assert.equal(result.code,'BROWSER_VALIDATION');
  assert.equal(result.actionDispatched,false);
  assert.equal(f.tab.window.protocol.filter(x=>x.method.startsWith('Input.')).length,0);
});

test('native mismatches preserve the independent renderer hit and existing no-input result', async t => {
  const f=await goalPointerFixture(t,{covered:false,pointerMismatch:'different-native-hit'});
  const result=await f.wrapped(f.original);
  assert.equal(result.success,false);
  assert.equal(result.code,'BROWSER_REF_STALE');
  assert.equal(result.inputDispatched,false);
  const receipt=toolResultEvent(f.original,result);
  const {evidence}=receipt;
  assert.equal(evidence.pointerCheck,'verify-hit');
  assert.equal(evidence.pointerVerification,'hit-mismatch');
  assert.equal(evidence.pointerInputPhase,'move');
  assert.equal(evidence.pointerSession,'top-level');
  assert.equal(evidence.pointerObservedFrame,'main');
  assert.equal(evidence.pointerHitRelationship,'unrelated');
  assert.equal(evidence.pointerNativeHitKind,'other-element');
  assert.equal(evidence.pointerRendererHit,'target');
  assert.equal(evidence.pointerWithinTargetBox,true);
  assert.equal(evidence.pointerScrollY,241);
  assert.equal(evidence.pointerLookupRoundingY,-50);
  assert.equal(evidence.pointerRecovery,'retry-failed');
  assert.equal(evidence.pointerRecoveryDistance,28);
  assert.doesNotMatch(JSON.stringify(evidence),/PRIVATE_FIXED_OVERLAY|example\.test/);
  assert.ok(f.tab.window.protocol.every(entry=>!entry.method.startsWith('Input.')));
});

test('native hit disagreement gets one alternate point on the same observed control before input', async t => {
  const f=await goalPointerFixture(t,{covered:false,pointerMismatch:'different-native-hit'});
  const debug=f.tab.window.webContents.debugger,send=debug.sendCommand;
  let proofs=0;
  debug.sendCommand=async (method,params,...rest)=>{
    if(method==='Runtime.callFunctionOn' && params.arguments?.[2]?.value?.x!==undefined){
      proofs++;
      if(params.arguments[2].value.x!==60) return {result:{value:{verified:true}}};
    }
    return send(method,params,...rest);
  };
  const result=await f.wrapped(f.original);
  assert.equal(result.success,true,JSON.stringify(result));
  assert.ok(proofs>=3,'native verification precedes both move and press');
  const input=f.tab.window.protocol.filter(call=>call.method==='Input.dispatchMouseEvent');
  assert.equal(input.filter(call=>call.params.type==='mousePressed').length,1);
  assert.equal(input.filter(call=>call.params.type==='mouseReleased').length,1);
  assert.equal(input.find(call=>call.params.type==='mousePressed').params.x,32);
  assert.equal(f.scrolls(),2);
});

for (const candidates of [0, 2]) for (const action of ['click', 'hover']) {
  test(`ambiguous embedded frame identity with ${candidates} candidates preserves unissued ${action} through Goal recovery`, async t => {
    const f = await goalPointerFixture(t, { covered: false, embeddedCandidates: candidates });
    const operation = { ...f.original, arguments: { ...f.original.arguments, action } };
    const captures = f.captures(), first = await f.wrapped(operation), body = JSON.parse(first.contentItems[0].text);
    assert.equal(first.success, false);
    assert.match(body.error, /Embedded frame identity is ambiguous/);
    assert.equal(f.scrolls(), 1, 'The real renderer preparation already scrolled the child control.');
    assert.equal(f.captures(), captures, 'An exact observed control must not require a bitmap before native frame resolution.');
    assert.equal(f.targetLookups.filter(phase => phase === 'action').length, 1,
      'Action frame resolution must perform exactly one target lookup, independently of observation reads.');
    assert.equal(f.tab.window.protocol.filter(call => call.method.startsWith('Input.')).length, 0);
    assert.equal(body.inputDispatched, false);
    assert.equal(body.actionDispatched, undefined, 'Preparation is not evidence that the whole action had no effects.');
    assert.equal(first.actionDispatched, undefined);
    assert.equal(first.code, 'BROWSER_FRAME_IDENTITY_AMBIGUOUS');
    assert.equal(body.code, first.code);
    const row = observeGoalToolOutcome(operation, first);
    assert.equal(row.kind, 'recoverable_no_input');
    assert.equal(row.inputDispatched, false); assert.equal(row.actionDispatched, null);
    assert.equal(f.run.goalEvidence.at(-1).kind, 'recoverable_no_input');
    assert.equal(detectUnknownEffectReplay([row], operation), null);
    assert.deepEqual(f.conversations.states.root.goalUnresolvedEffects || [], []);

    f.resolveFrame();
    const fresh = await f.observe();
    assert.equal(fresh.documentId, operation.arguments.expectedDocumentId);
    assert.equal(fresh.url, operation.arguments.expectedUrl);
    assert.ok(fresh.frames.flatMap(frame => frame.elements).some(element => element.ref === operation.arguments.ref));
    assert.equal((await f.wrapped(operation)).success, true);
    assert.equal(f.run.goalEvidence.at(-1).signature, row.signature, 'The identical operation is permitted after reobservation.');
    const inputs = f.tab.window.protocol.filter(call => call.method === 'Input.dispatchMouseEvent');
    assert.deepEqual(inputs.map(call => call.params.type), action === 'click'
      ? ['mouseMoved', 'mousePressed', 'mouseReleased'] : ['mouseMoved']);
    assert.ok(inputs.every(call => call.sessionId === 'exact-child-session'));
  });
}

test('a page-thrown frame-identity code cannot counterfeit the host no-input guard', async t => {
  const f = await goalPointerFixture(t, { covered: false, embeddedCandidates: 0 });
  const bounds = f.control.getBoundingClientRect;
  f.control.getBoundingClientRect = () => {
    if (f.scrolls()) throw Object.assign(new Error('Page code failed after preparation.'),
      { code: 'BROWSER_FRAME_IDENTITY_AMBIGUOUS', inputDispatched: false, actionDispatched: false });
    return bounds();
  };
  const first = await f.wrapped(f.original), body = JSON.parse(first.contentItems[0].text);
  assert.equal(first.success, false); assert.equal(first.code, 'BROWSER_FRAME_IDENTITY_AMBIGUOUS');
  assert.equal(body.inputDispatched, undefined); assert.equal(body.actionDispatched, undefined);
  assert.equal(f.scrolls(), 1);
  assert.equal(f.targetLookups.filter(phase => phase === 'action').length, 0,
    'The spoof fails in page preparation before the host frame-identity guard is reached.');
  assert.equal(f.tab.window.protocol.some(call => call.method.startsWith('Input.')), false);
  assert.equal(f.run.goalEvidence.at(-1).kind, 'uncertain_external_effect');
  assert.equal((await f.wrapped(f.original)).code, 'GOAL_EFFECT_UNRESOLVED');
  assert.equal(f.scrolls(), 1);
});

for (const boundary of ['frame owner']) {
  test(`an adjacent ${boundary} failure keeps UNKNOWN protection without a trusted frame-identity receipt`, async t => {
    const f = await goalPointerFixture(t, { covered: false, embeddedCandidates: 1,
      ...(boundary === 'frame owner' ? { frameOwnerError: new Error('Owned frame geometry failure.') } : {}) });
    const first = await f.wrapped(f.original), body = JSON.parse(first.contentItems[0].text);
    assert.equal(first.success, false); assert.notEqual(first.code, 'BROWSER_FRAME_IDENTITY_AMBIGUOUS');
    if (boundary === 'frame owner') assert.match(body.error, /does not expose a page-level input target/);
    assert.notEqual(body.inputDispatched, false); assert.notEqual(body.actionDispatched, false);
    assert.equal(f.scrolls(), 1);
    assert.equal(f.tab.window.protocol.some(call => call.method.startsWith('Input.')), false);
    assert.equal(f.run.goalEvidence.at(-1).kind, 'uncertain_external_effect');
    assert.equal((await f.wrapped(f.original)).code, 'GOAL_EFFECT_UNRESOLVED');
    assert.equal(f.scrolls(), 1);
  });
}

test('an actual embedded-frame press failure remains UNKNOWN and blocks identical replay', async t => {
  const f = await goalPointerFixture(t, { covered: false, embeddedCandidates: 1,
    inputError: new Error('Pointer transport lost after child-frame dispatch began.') });
  const first = await f.wrapped(f.original), body = JSON.parse(first.contentItems[0].text);
  assert.equal(first.success, false);
  assert.notEqual(body.inputDispatched, false); assert.notEqual(body.actionDispatched, false);
  assert.equal(f.run.goalEvidence.at(-1).kind, 'uncertain_external_effect');
  assert.equal(f.conversations.states.root.goalUnresolvedEffects.length, 1);
  assert.equal((await f.wrapped(f.original)).code, 'GOAL_EFFECT_UNRESOLVED');
  const inputs = f.tab.window.protocol.filter(call => call.method === 'Input.dispatchMouseEvent');
  assert.deepEqual(inputs.map(call => call.params.type), ['mouseMoved', 'mousePressed', 'mouseReleased']);
  assert.ok(inputs.every(call => call.sessionId === 'exact-child-session'));
});

test('covered pointer preparation permits the same observed click without inventing an UNKNOWN effect', async t => {
  const f = await goalPointerFixture(t);
  const first = await f.wrapped(f.original), body = JSON.parse(first.contentItems[0].text);
  assert.equal(first.success, false);
  assert.equal(f.scrolls(), 1, 'Preparation may already have scrolled the page.');
  assert.equal(f.tab.window.protocol.filter(call => call.method.startsWith('Input.')).length, 0);
  assert.equal(body.inputDispatched, false, 'The fixed coverage guard must preserve that no requested pointer input was sent.');
  assert.equal(body.actionDispatched, undefined, 'No whole-action no-effect claim is justified after scrolling.');
  assert.equal(first.actionDispatched, undefined);
  assert.equal(first.code, 'BROWSER_TARGET_COVERED');
  const row = observeGoalToolOutcome(f.original, first);
  assert.equal(row.kind, 'recoverable_no_input');
  assert.equal(row.inputDispatched, false);
  assert.equal(row.actionDispatched, null);
  assert.equal(f.run.goalEvidence.at(-1).kind, 'recoverable_no_input');
  assert.equal(detectUnknownEffectReplay([row], f.original), null);
  assert.deepEqual(f.conversations.states.root.goalUnresolvedEffects || [], []);

  f.uncover();
  const fresh = await f.observe();
  assert.equal(fresh.documentId, f.original.arguments.expectedDocumentId);
  assert.equal(fresh.url, f.original.arguments.expectedUrl);
  assert.ok(fresh.frames[0].elements.some(element => element.ref === f.original.arguments.ref),
    'The fresh observation must still identify the same connected control.');
  const retried = await f.wrapped(f.original);
  assert.equal(retried.success, true);
  assert.equal(f.run.goalEvidence.at(-1).signature, row.signature, 'A changed operation signature must not explain the permitted retry.');
  assert.equal(f.tab.window.protocol.filter(call => call.method === 'Input.dispatchMouseEvent' && call.params.type === 'mousePressed').length, 1);
});

test('a failure at pointer dispatch stays UNKNOWN and blocks the identical wrapped click', async t => {
  const f = await goalPointerFixture(t, { covered: false, inputError: new Error('Pointer transport lost after dispatch began.') });
  const first = await f.wrapped(f.original), body = JSON.parse(first.contentItems[0].text);
  assert.equal(first.success, false);
  assert.notEqual(body.inputDispatched, false);
  assert.notEqual(body.actionDispatched, false);
  assert.equal(f.run.goalEvidence.at(-1).kind, 'uncertain_external_effect');
  assert.equal(f.conversations.states.root.goalUnresolvedEffects.length, 1);
  assert.equal(detectUnknownEffectReplay(f.run.goalEvidence, f.original).code, 'GOAL_EFFECT_UNRESOLVED');
  const again = await f.wrapped(f.original);
  assert.equal(again.code, 'GOAL_EFFECT_UNRESOLVED');
  assert.equal(f.tab.window.protocol.filter(call => call.method === 'Input.dispatchMouseEvent' && call.params.type === 'mousePressed').length, 1);
});

test('a page-thrown covered-target code cannot counterfeit trusted no-input recovery', async t => {
  const f = await goalPointerFixture(t, { covered: false });
  const bounds = f.control.getBoundingClientRect;
  f.control.getBoundingClientRect = () => {
    if (f.scrolls()) throw Object.assign(new Error('Page code failed after preparation.'),
      { code: 'BROWSER_TARGET_COVERED', inputDispatched: false, actionDispatched: false });
    return bounds();
  };
  const first = await f.wrapped(f.original), body = JSON.parse(first.contentItems[0].text);
  assert.equal(first.success, false);
  assert.equal(first.code, 'BROWSER_TARGET_COVERED');
  assert.equal(body.inputDispatched, undefined, 'The generic catch must discard the page-supplied marker, even with the new code.');
  assert.equal(body.actionDispatched, undefined);
  assert.equal(f.scrolls(), 1);
  assert.equal(f.tab.window.protocol.filter(call => call.method.startsWith('Input.')).length, 0);
  assert.equal(f.run.goalEvidence.at(-1).kind, 'uncertain_external_effect');
  assert.equal((await f.wrapped(f.original)).code, 'GOAL_EFFECT_UNRESOLVED');
  assert.equal(f.scrolls(), 1, 'The guarded repeat must not reach preparation.');
});

async function observedSelectFixture(t, names) {
  const { driver } = await fixture(t), tab = driver.newTab('https://example.test/form'); await tab.loading;
  const controls = names.map(name => ({
    tagName: 'SELECT', type: 'select-one', value: '', options: [{ value: 'yes', label: 'Yes' }],
    children: [], childNodes: [], labels: [], textContent: '', isConnected: true,
    getAttribute(key) { return key === 'aria-label' ? name : null; },
    getBoundingClientRect() { return { x: 0, y: 0, width: 100, height: 20 }; },
    dispatchEvent() {},
  }));
  const document = { forms: [], title: 'Form', readyState: 'complete', documentElement: { children: controls }, getElementById: () => null,
    querySelectorAll: selector => selector === 'input,select,textarea' ? controls : [] };
  const context = vm.createContext({ document, location: { href: tab.url }, getComputedStyle: () => ({ display: 'block', visibility: 'visible' }), Event: class Event { constructor(type, options) { this.type = type; this.options = options; } } });
  const frame = tab.window.webContents.mainFrame;
  frame.executeJavaScript = async code => JSON.parse(JSON.stringify(await vm.runInContext(code, context)));
  return { driver, tab, frame, context, document, controls };
}

test('an agent no-effect scroll attaches a live screenshot and a task-owned recent recording without input replay', async t => {
  const { driver, windows } = await fixture(t), owner = taskOwner('visual-scroll');
  let opened, screenshotReads = 0, recordingReads = 0;
  const recordings = { execute: async (args, context) => {
    assert.equal(args.action, 'recording');
    assert.equal(args.operation, 'status');
    assert.equal(context.owner.taskId, owner.taskId);
    recordingReads++;
    return { recordings: [{ recordingId: '01234567-89ab-4def-8123-456789abcdef',
      tabId: opened.tabId, status: 'completed', startedAt: new Date().toISOString(),
      artifact: { sha256: 'a'.repeat(64) } }] };
  } };
  const browser = new BrowserWorkspace({ driver, recordings }); t.after(() => browser.close());
  opened = await browser.perform({ action: 'open', browser: 'relay', url: 'https://example.test/feed' }, { owner });
  const original = driver.perform.bind(driver);
  let scrollCalls = 0;
  driver.perform = async (args, options) => {
    if (args.action === 'scroll') {
      scrollCalls++;
      return { tabId: opened.tabId, url: opened.url, documentId: opened.documentId,
        receipt: { scrollDiagnostic: { requestedY: 600, beforeY: 0, afterY: 0, maxY: 0, noMovement: true } },
        scrollOutcome: { moved: false, next: 'Choose an observed scroll region.' } };
    }
    if (args.action === 'screenshot') {
      screenshotReads++;
      assert.equal(args.tabId, opened.tabId);
      assert.equal(args.expectedUrl, opened.url);
      assert.equal(args.expectedDocumentId, opened.documentId);
      assert.equal(options.source, 'agent');
      return { tabId: opened.tabId, url: opened.url, documentId: opened.documentId,
        viewport: { width: 1280, height: 900, devicePixelRatio: 1 }, imageScale: { x: 1, y: 1 },
        imageUrl: 'data:image/png;base64,fixture' };
    }
    return original(args, options);
  };
  const result = await browser.perform({ action: 'scroll', browser: 'relay', tabId: opened.tabId,
    direction: 'down', amount: 600 }, { owner });
  assert.equal(scrollCalls, 1, 'The original website scroll is never replayed.');
  assert.equal(screenshotReads, 1, 'A no-movement result triggers a read-only visual diagnostic.');
  assert.equal(recordingReads, 1, 'An existing owned recording is discoverable without starting another capture.');
  assert.equal(result.imageUrl, 'data:image/png;base64,fixture');
  assert.equal(result.scrollOutcome.moved, false);
  assert.equal(result.scrollOutcome.visualRecovery.status, 'captured');
  assert.equal(result.scrollOutcome.recordingReview.nextCall.operation, 'review');
  assert.ok(windows.every(window => !window.visible), 'The recovery must not foreground a browser window.');
});

test('a failed automatic recovery screenshot preserves the scroll receipt and exposes its failure', async t => {
  const { driver } = await fixture(t), owner = taskOwner('visual-error');
  const browser = new BrowserWorkspace({ driver }); t.after(() => browser.close());
  const opened = await browser.perform({ action: 'open', browser: 'relay', url: 'https://example.test/feed' }, { owner });
  const original = driver.perform.bind(driver);
  let dispatchedScroll = 0;
  driver.perform = async (args, options) => {
    if (args.action === 'scroll') {
      dispatchedScroll++;
      return { tabId: opened.tabId, url: opened.url, documentId: opened.documentId,
        receipt: { scrollDiagnostic: { noMovement: true, beforeY: 0, afterY: 0 } },
        scrollOutcome: { moved: false } };
    }
    if (args.action === 'screenshot') throw Object.assign(Error('Page replaced during capture.'), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED' });
    return original(args, options);
  };
  const result = await browser.perform({ action: 'scroll', browser: 'relay', tabId: opened.tabId,
    direction: 'down', amount: 600 }, { owner });
  assert.equal(dispatchedScroll, 1);
  assert.equal(result.receipt.scrollDiagnostic.noMovement, true);
  assert.equal(result.scrollOutcome.visualRecovery.status, 'failed');
  assert.equal(result.scrollOutcome.visualRecovery.code, 'BROWSER_INPUT_DOCUMENT_CHANGED');
  assert.equal(result.imageUrl, undefined);
});

test('nested SPA scroll container is observable and scrollable while its browser stays offscreen', async t => {
  const f = await observedSelectFixture(t, ['Search']);
  const pane = {
    ...f.controls[0], tagName: 'DIV', type: undefined, value: undefined, isConnected: true,
    scrollTop: 0, scrollLeft: 0, clientHeight: 180, scrollHeight: 680, clientWidth: 700, scrollWidth: 700,
    getAttribute: key => key === 'aria-label' ? 'Results feed' : null,
    scrollBy({ top, left, behavior }) {
      assert.equal(behavior, 'instant');
      this.scrollTop = Math.max(0, Math.min(this.scrollHeight - this.clientHeight, this.scrollTop + top));
      this.scrollLeft += left;
    },
  };
  f.document.documentElement.children.unshift(pane);
  f.context.getComputedStyle = node => ({
    display: 'block', visibility: 'visible', overflowY: node === pane ? 'auto' : 'visible', overflowX: 'visible',
    direction: 'ltr', writingMode: 'horizontal-tb', flexDirection: 'row',
  });
  const before = await f.driver.perform({ action: 'snapshot', tabId: f.tab.id }, { source: 'user' });
  const region = before.frames[0].elements.find(element => element.scrollable);
  assert.ok(region?.ref, 'The actual inner scroll region must have an observed ref.');
  assert.equal(region.name, 'Results feed');
  assert.deepEqual(region.scroll, { x: 0, y: 0, maxX: 0, maxY: 500 });
  const result = await f.driver.perform({ action: 'scroll', tabId: f.tab.id, ref: region.ref,
    direction: 'down', amount: 120, expectedUrl: before.url, expectedDocumentId: before.documentId });
  assert.equal(pane.scrollTop, 120);
  assert.equal(result.receipt.scrollTop, 120);
  assert.equal(result.receipt.scrollDiagnostic.noMovement, false);
  assert.equal(result.scrollOutcome, undefined);
  assert.equal(f.tab.window.isVisible(), false, 'Nested scrolling must not require foregrounding the page.');
});

test('a completed select preserves its receipt when its change event updates the page URL', async t => {
  const f = await observedSelectFixture(t, ['Location filter']);
  const before = await f.driver.perform({ action: 'snapshot', tabId: f.tab.id }, { source: 'user' });
  const ref = before.frames[0].elements[0].ref, events = [];
  const guard = { tabId: f.tab.id, expectedUrl: before.url, expectedDocumentId: before.documentId };
  f.controls[0].dispatchEvent = event => {
    events.push(event.type);
    if (event.type !== 'change') return;
    const url = 'https://example.test/form?location=remote';
    f.tab.window.url = url; f.context.location.href = url;
    f.tab.window.webContents.emit('did-navigate-in-page', {}, url, true, 1, 1);
  };
  const result = await f.driver.perform({ action: 'select', ...guard, ref, value: 'yes' }, { source: 'user' });
  assert.deepEqual(result.receipt, { selected: 'yes' });
  assert.equal(result.url, 'https://example.test/form?location=remote');
  assert.equal(result.frames[0].elements[0].value, 'yes');
  assert.notEqual(result.documentId, before.documentId);
  assert.deepEqual(events, ['input', 'change'], 'One completed native selection must emit its events once.');
  await assert.rejects(f.driver.perform({ action: 'select', ...guard, ref, value: 'yes' }, { source: 'user' }), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED' });
  assert.deepEqual(events, ['input', 'change'], 'Old refs stay retired before another input.');
});

test('filtered browser observations find unlabeled visible password controls past the default control bound', async t => {
  const f=await observedSelectFixture(t, Array.from({length:320}, (_,i)=>'Navigation '+i));
  const password={...f.controls[0],tagName:'INPUT',type:'password',value:'',getAttribute:()=>null};
  const hidden={...password,getBoundingClientRect:()=>({width:0,height:0})};
  f.document.documentElement.children.push(password,hidden);
  const unfiltered=await f.driver.perform({action:'snapshot',tabId:f.tab.id},{source:'user'});
  assert.equal(unfiltered.frames[0].truncated,true);
  assert.equal(unfiltered.frames[0].elements.some(row=>row.type==='password'),false);
  const query=await f.driver.perform({action:'read',tabId:f.tab.id,query:'password'},{source:'user'});
  const rows=query.frames[0].elements;
  assert.equal(rows.length,1); assert.equal(rows[0].type,'password'); assert.ok(rows[0].ref);
  assert.equal(rows[0].value,'');
  assert.equal(f.tab.refs.get(rows[0].ref),f.frame);
});

test('refs from separate filtered reads stay usable on their original connected controls', async t => {
  const f = await observedSelectFixture(t, ['Authorization', 'Sponsorship', 'Privacy']);
  const read = async query => (await f.driver.perform({ action: 'read', tabId: f.tab.id, query }, { source: 'user' })).frames[0].elements[0].ref;
  const refs = [await read('Authorization'), await read('Sponsorship'), await read('Privacy')];
  assert.equal(new Set(refs).size, 3);
  const guard = { tabId: f.tab.id, expectedUrl: f.tab.url, expectedDocumentId: `${f.tab.id}:${f.tab.revision}` };
  for (const ref of refs) await f.driver.perform({ action: 'select', ...guard, ref, value: 'yes' }, { source: 'user' });
  assert.deepEqual(f.controls.map(control => control.value), ['yes', 'yes', 'yes']);

  // A retained ref is never rebound to a replacement with the same label.
  f.controls[0].isConnected = false;
  const replacement = { ...f.controls[0], value: '', isConnected: true };
  f.document.documentElement.children[0] = replacement;
  await assert.rejects(f.driver.perform({ action: 'select', ...guard, ref: refs[0], value: 'yes' }, { source: 'user' }), { code: 'BROWSER_REF_STALE' });
  assert.equal(replacement.value, '');

  // An observed frame that has been replaced is also retired before input.
  const oldFrame = f.frame;
  f.tab.window.webContents.mainFrame = { processId: 2, routingId: 2, framesInSubtree: [], executeJavaScript: async () => assert.fail('A stale frame must not dispatch input.') };
  await assert.rejects(f.driver.element(f.tab, { ref: refs[1], value: 'yes' }, 'select'), { code: 'BROWSER_REF_STALE', actionDispatched: false });
  assert.notEqual(f.tab.window.webContents.mainFrame, oldFrame);
});

test('a stale control returns fresh same-tab observations without applying the old action', async t => {
  const f = await observedSelectFixture(t, ['Original']);
  const browser = new BrowserWorkspace({ driver: f.driver }); t.after(() => browser.close());
  const handler = createBrowserToolHandler({ browser });
  const call = args => handler({ name: 'relay_browser', arguments: { tabId: f.tab.id, ...args } });
  const first = JSON.parse((await call({ action: 'snapshot' })).contentItems[0].text);
  const control = f.controls[0];
  control.getAttribute = key => key === 'aria-label' ? 'Changed' : null;
  const failed = JSON.parse((await call({ action: 'select', ref: first.frames[0].elements[0].ref, value: 'yes' })).contentItems[0].text);
  assert.equal(failed.actionDispatched, false);
  const current = failed.recovery.observation.frames[0].elements[0];
  assert.equal(current.name, 'Changed');
  assert.notEqual(current.ref, first.frames[0].elements[0].ref);
  assert.equal(control.value, '');
});

test('same-document accumulated refs have a bounded recent lifetime', async t => {
  const names = Array.from({ length: 810 }, (_, index) => `group${Math.floor(index / 270)} item${index}`);
  const f = await observedSelectFixture(t, names);
  const groups = [];
  for (let index = 0; index < 3; index++) groups.push((await f.driver.perform({ action: 'read', tabId: f.tab.id, query: `group${index}` }, { source: 'user' })).frames[0].elements);
  assert.equal(groups.flat().length, 810);
  assert.equal(f.tab.refs.size, 800);
  assert.equal(f.context[f.driver.key].elements.size, 800);
  await assert.rejects(f.driver.element(f.tab, { ref: groups[0][0].ref, value: 'yes' }, 'select'), { code: 'BROWSER_REF_STALE', actionDispatched: false });
  await f.driver.element(f.tab, { ref: groups[2].at(-1).ref, value: 'yes' }, 'select');
  assert.equal(f.controls.at(-1).value, 'yes');
});

test('retained refs reject a connected control that is hidden or repurposed', async t => {
  const f = await observedSelectFixture(t, ['Original']);
  const read = async query => (await f.driver.perform({ action: 'read', tabId: f.tab.id, query }, { source: 'user' })).frames[0].elements[0].ref;
  const oldRef = await read('Original'), control = f.controls[0];
  control.getAttribute = key => key === 'aria-label' ? 'Different action' : null;
  await assert.rejects(f.driver.element(f.tab, { ref: oldRef, value: 'yes' }, 'select'), { code: 'BROWSER_REF_STALE' });
  assert.equal(control.value, '');
  const currentRef = await read('Different action');
  assert.notEqual(currentRef, oldRef, 'A repurposed node must receive a new observed identity.');
  control.getBoundingClientRect = () => ({ x: 0, y: 0, width: 0, height: 0 });
  await assert.rejects(f.driver.element(f.tab, { ref: currentRef, value: 'yes' }, 'select'), { code: 'BROWSER_REF_STALE' });
  assert.equal(control.value, '');
});

test('navigation retires accumulated refs before any input', async t => {
  const f = await observedSelectFixture(t, ['Authorization', 'Privacy']);
  const first = await f.driver.perform({ action: 'read', tabId: f.tab.id, query: 'Authorization' }, { source: 'user' });
  const second = await f.driver.perform({ action: 'read', tabId: f.tab.id, query: 'Privacy' }, { source: 'user' });
  const refs = [first.frames[0].elements[0].ref, second.frames[0].elements[0].ref];
  assert.equal(f.tab.refs.size, 2);
  const before=f.tab.revision;
  const sameUrl=f.tab.window.webContents.getURL();
  f.tab.window.webContents.emit('did-navigate-in-page',{},sameUrl,true,1,1);
  assert.equal(f.tab.refs.size, 0);
  f.tab.window.webContents.emit('did-frame-navigate',{},sameUrl,200,'OK',true,1,1);
  for (const ref of refs) await assert.rejects(f.driver.element(f.tab, { ref, value: 'yes' }, 'select'), error=>{
    assert.equal(error.code,'BROWSER_REF_STALE');
    assert.equal(error.actionDispatched,false);
    assert.equal(error.browserReferenceDiagnostic.bindingEvent,'in-page-navigation');
    assert.equal(error.browserReferenceDiagnostic.retiredAtRevision,before+1);
    assert.equal(error.browserReferenceDiagnostic.currentRevision,before+2);
    assert.equal(error.browserReferenceDiagnostic.topUrlChanged,false);
    return true;
  });
  assert.deepEqual(f.controls.map(control => control.value), ['', '']);
});

test('unexpected renderer failures retain their message without trusting a page-supplied no-effect claim', async t => {
  const { driver } = await fixture(t), tab = driver.newTab('https://example.test/composer'); await tab.loading;
  let scrolls = 0;
  const element = { isConnected: true, getAttribute: () => null, scrollIntoView: () => { scrolls++; }, getBoundingClientRect() { throw Object.assign(new Error('Layout changed after scrolling.'), { code: 'BROWSER_LAYOUT_FAILED', actionDispatched: false, inputDispatched: false }); } };
  const frame = tab.window.webContents.mainFrame, context = vm.createContext({ [driver.key]: { elements: new Map([['media', element]]) } });
  frame.executeJavaScript = async code => {
    try { return JSON.parse(JSON.stringify(await vm.runInContext(code, context))); }
    catch (cause) { throw JSON.parse(JSON.stringify(cause)); }
  };
  rememberFixtureRef(driver, tab, 'media', frame);
  const browser = new BrowserWorkspace({ driver }); t.after(() => browser.close());
  const result = await createBrowserToolHandler({ browser })({ name: 'relay_browser', arguments: { action: 'click', tabId: tab.id, ref: 'media' } });
  assert.equal(result.success, false); assert.equal(result.code, 'BROWSER_LAYOUT_FAILED');
  assert.deepEqual(JSON.parse(result.contentItems[0].text), { error: 'Layout changed after scrolling.', code: 'BROWSER_LAYOUT_FAILED' });
  assert.equal(scrolls, 1, 'Renderer work has already changed the page before the error.');
});

test('a page change during pre-pointer capture reports prevented input and permits recovery from a fresh snapshot', async t => {
  const { driver } = await fixture(t); await driver.init();
  const page = await driver.perform({ action: 'open', url: 'https://example.test/application' }, { source: 'user' });
  const tab = driver.tabs.get(page.tabId), wc = tab.window.webContents, capture = wc.capturePage;
  const click = snapshot => ({ action: 'click', tabId: tab.id, x: 20, y: 20, expectedDocumentId: snapshot.documentId, expectedUrl: snapshot.url });
  wc.capturePage = async (...args) => { const image = await capture(...args); tab.revision++; return image; };
  await assert.rejects(driver.perform(click(page), { source: 'user' }), cause => {
    assert.equal(cause.code, 'BROWSER_INPUT_DOCUMENT_CHANGED');
    assert.equal(cause.inputDispatched, false);
    assert.equal(cause.actionDispatched, undefined, 'Preparation may already have changed the page.');
    return true;
  });
  assert.equal(tab.window.protocol.filter(call => call.method === 'Input.dispatchMouseEvent').length, 0);
  wc.capturePage = capture;
  const fresh = await driver.perform({ action: 'snapshot', tabId: tab.id }, { source: 'user' });
  const result = await driver.perform(click(fresh), { source: 'user' });
  assert.equal(result.receipt.clicked, true);
  assert.equal(tab.window.protocol.filter(call => call.method === 'Input.dispatchMouseEvent' && call.params.type === 'mousePressed').length, 1);
});

test('screenshot revision races use the bounded observation recovery without replaying input', async t => {
  for (const mode of ['unguarded', 'guarded', 'still-changing']) await t.test(mode, async t => {
    const { driver } = await fixture(t), tab = driver.newTab('https://example.test/changing');
    await tab.loading;
    const wc = tab.window.webContents, capture = wc.capturePage;
    let captures = 0;
    wc.capturePage = async (...args) => {
      const image = await capture(...args);
      if (++captures === 1 || mode === 'still-changing') tab.revision++;
      return image;
    };
    const browser = new BrowserWorkspace({ driver }); t.after(() => browser.close());
    const handler = createBrowserToolHandler({ browser });
    const args = { action: 'screenshot', tabId: tab.id,
      ...(mode === 'guarded' ? { expectedUrl: wc.getURL(), expectedDocumentId: tab.id + ':' + tab.revision } : {}) };
    const result = await handler({ name: 'relay_browser', arguments: args });
    assert.equal(result.success, mode === 'unguarded');
    assert.equal(captures, mode === 'guarded' ? 1 : 2);
    if (mode !== 'unguarded') {
      assert.equal(result.code, 'BROWSER_INPUT_DOCUMENT_CHANGED');
      const body = JSON.parse(result.contentItems.find(item => item.type === 'inputText').text);
      assert.equal(body.actionDispatched, undefined);
      assert.equal(body.inputDispatched, undefined);
    }
    assert.equal(tab.window.protocol.some(call => call.method.startsWith('Input.')), false);
  });
});

test('out-of-viewport coordinates report unsent pointer input after activation', async t => {
  const { driver } = await fixture(t), tab = driver.newTab('https://example.test/coordinates');
  await tab.loading;
  let activations = 0, captures = 0;
  const activate = driver.activate.bind(driver);
  driver.activate = async (...args) => { activations++; return activate(...args); };
  driver.capture = async () => { captures++; assert.fail('Invalid coordinates must be rejected before capture.'); };
  for (const [x, y] of [[1280, 0], [-1, 0], [0, 900], [1600, 1125]]) {
    await assert.rejects(driver.perform({ action: 'click', tabId: tab.id, x, y,
      expectedUrl: tab.window.webContents.getURL(), expectedDocumentId: tab.id + ':' + tab.revision }, { source: 'user' }), cause => {
      assert.match(cause.message, /Screenshot coordinates must be within/);
      assert.equal(cause.inputDispatched, false);
      assert.equal(cause.actionDispatched, undefined, 'Activation may already have affected the page.');
      return true;
    });
  }
  assert.equal(activations, 4);
  assert.equal(captures, 0);
  assert.equal(tab.window.protocol.some(call => call.method.startsWith('Input.')), false);
});

test('pointer identity refusals preserve the specific descriptor mismatch', async t => {
  const { driver } = await fixture(t, { command: async (method, params) => {
    if (method === 'Runtime.callFunctionOn') return { result: { value: { __blackiceElementError: {
      code: 'BROWSER_REF_STALE', inputDispatched: false, controlBindingCause: 'identity-changed', controlNameChanged: true,
    } } } };
    return pointerProof(method, params, 'target');
  } });
  const tab = driver.newTab('https://example.test/target'); await tab.loading;
  rememberFixtureRef(driver, tab, 'target');
  await assert.rejects(driver.assertPointerReference(tab, { action: 'click', ref: 'target' }, { x: 20, y: 20, type: 'mousePressed' }), cause => {
    assert.equal(cause.code, 'BROWSER_REF_STALE');
    assert.equal(cause.browserReferenceDiagnostic.pointerVerification, 'identity-changed');
    assert.equal(cause.browserReferenceDiagnostic.controlBindingCause, 'identity-changed');
    assert.equal(cause.browserReferenceDiagnostic.controlNameChanged, true);
    assert.equal(cause.browserReferenceDiagnostic.controlTypeChanged, undefined);
    return true;
  });
  assert.equal(tab.window.protocol.some(call => call.method.startsWith('Input.')), false);
});

test('keyboard focus refusals distinguish field focus from document focus without changing admission', async t => {
  const { driver } = await fixture(t), tab = driver.newTab('https://example.test/focus'); await tab.loading;
  const main = tab.window.webContents.mainFrame;
  const child = { processId: 2, routingId: 2, url: 'https://example.test/child', parent: main, framesInSubtree: [] };
  main.framesInSubtree = [child];
  for (const [frame, focused, documentFocused, expected] of [
    [main, false, true, { targetFocused: false, documentFocused: true, mainFrame: true, offscreenMain: true }],
    [child, true, false, { targetFocused: true, documentFocused: false, mainFrame: false, offscreenMain: false }],
  ]) {
    rememberFixtureRef(driver, tab, 'field', frame);
    driver.element = async () => ({ frame, result: { focused, documentFocused, keyboardFocus: { targetFocused: focused, documentFocused } } });
    const guard = { action: 'fill', ref: 'field', expectedUrl: tab.window.webContents.getURL(), expectedDocumentId: tab.id + ':' + tab.revision };
    await assert.rejects(driver.cdp(tab, 'Input.insertText', { text: 'fixture' }, undefined, guard), cause => {
      assert.equal(cause.code, 'BROWSER_INPUT_FOCUS_CHANGED'); assert.equal(cause.inputDispatched, false);
      assert.equal(cause.keyboardStage, 'pre-key-input'); assert.deepEqual(cause.keyboardFocus, expected);
      return true;
    });
  }
  assert.equal(tab.window.protocol.some(call => call.method === 'Input.insertText'), false);
  rememberFixtureRef(driver, tab, 'field', main);
  driver.element = async () => ({ frame: main, result: { focused: true, documentFocused: false } });
  await driver.cdp(tab, 'Input.insertText', { text: 'fixture' }, undefined,
    { action: 'fill', ref: 'field', expectedUrl: tab.window.webContents.getURL(), expectedDocumentId: tab.id + ':' + tab.revision });
  assert.equal(tab.window.protocol.filter(call => call.method === 'Input.insertText').length, 1,
    'An exact focused offscreen main-frame field retains its existing exception.');
});

test('protected credential preparation preserves document and field failure stages', async t => {
  const { driver } = await fixture(t), tab = driver.newTab('https://login.example.test/signup'); await tab.loading;
  const main = tab.window.webContents.mainFrame; main.url = tab.window.webContents.getURL();
  const args = { browser: 'relay', tabId: tab.id, credentialId: 'credential_fixture', revision: 1,
    origin: 'https://login.example.test', expectedUrl: main.url, expectedDocumentId: tab.id + ':' + tab.revision, passwordRef: 'password-ref' };
  await assert.rejects(driver.prepareCredentialFill({ ...args, expectedUrl: args.origin + '/old' }), cause => {
    assert.equal(cause.code, 'BROWSER_INPUT_DOCUMENT_CHANGED');
    assert.equal(cause.credentialStage, 'target-inspection'); assert.equal(cause.credentialCause, 'page-identity-changed'); return true;
  });
  await assert.rejects(driver.prepareCredentialFill(args), cause => {
    assert.equal(cause.code, 'BROWSER_CREDENTIAL_TARGET_CHANGED');
    assert.equal(cause.credentialStage, 'target-inspection'); assert.equal(cause.credentialCause, 'target-invalid'); return true;
  });
  rememberFixtureRef(driver, tab, args.passwordRef);
  let reads = 0;
  main.executeJavaScript = async () => ++reads === 1 ? { valid: true } : { filled: false };
  const fill = await driver.prepareCredentialFill(args);
  await assert.rejects(fill({ username: 'fixture', password: 'fixture' }), cause => {
    assert.equal(cause.code, 'BROWSER_CREDENTIAL_FILL_UNCONFIRMED');
    assert.equal(cause.credentialStage, 'field-fill'); assert.equal(cause.credentialCause, 'fill-unconfirmed'); return true;
  });
});

test('authentication refusals retain form-validation and submission stages', async t => {
  for (const mode of ['unsupported', 'changed-after-fill', 'submission-unconfirmed']) await t.test(mode, async t => {
    const { driver } = await fixture(t), tab = driver.newTab('https://login.example.test/signup'); await tab.loading;
    const main = tab.window.webContents.mainFrame; main.url = tab.window.webContents.getURL();
    rememberFixtureRef(driver, tab, 'password-ref'); rememberFixtureRef(driver, tab, 'submit-ref');
    let reads = 0, fills = 0, admitted = 0;
    driver.prepareCredentialFill = async () => async () => { fills++; };
    main.executeJavaScript = async () => {
      reads++;
      if (mode === 'unsupported' || mode === 'changed-after-fill' && reads === 2) return { valid: false };
      return reads < 3 ? { valid: true } : { submissionRequested: false };
    };
    const args = { browser: 'relay', tabId: tab.id, credentialId: 'credential_fixture', revision: 1,
      origin: 'https://login.example.test', expectedUrl: main.url, expectedDocumentId: tab.id + ':' + tab.revision,
      passwordRef: 'password-ref', submitRef: 'submit-ref', intent: 'login', requestId: 'auth_cause' };
    const attempt = async () => {
      const authenticate = await driver.prepareCredentialAuthentication(args);
      return authenticate({}, async () => { admitted++; });
    };
    await assert.rejects(attempt(), cause => {
      assert.equal(cause.code, mode === 'unsupported' ? 'BROWSER_CREDENTIAL_AUTH_UNSUPPORTED' :
        mode === 'changed-after-fill' ? 'BROWSER_CREDENTIAL_TARGET_CHANGED' : 'BROWSER_CREDENTIAL_AUTH_UNCONFIRMED');
      assert.equal(cause.credentialStage, mode === 'submission-unconfirmed' ? 'submit-dispatch' : 'submit-validation');
      assert.equal(cause.credentialCause, mode === 'unsupported' ? 'unsupported-form' :
        mode === 'changed-after-fill' ? 'form-changed' : 'submission-unconfirmed');
      return true;
    });
    assert.equal(fills, mode === 'unsupported' ? 0 : 1);
    assert.equal(admitted, mode === 'submission-unconfirmed' ? 1 : 0);
  });
});

test('capture failures outside input preparation make no dispatch claim', async t => {
  const { driver } = await fixture(t); await driver.init();
  const tab = driver.newTab('https://example.test/'); await tab.loading;
  const capture = tab.window.webContents.capturePage;
  tab.window.webContents.capturePage = async (...args) => { const image = await capture(...args); tab.revision++; return image; };
  await assert.rejects(driver.capture(tab, undefined, tab.revision), cause => {
    assert.match(cause.message, /page changed/);
    assert.equal(cause.inputDispatched, undefined);
    assert.equal(cause.actionDispatched, undefined);
    return true;
  });
});

test('the dedicated contained profile grants website capabilities for documents, subframes and workers', async t => {
  const { driver, session } = await fixture(t), tab = driver.newTab('https://example.test/');
  await tab.loading;
  assert.equal(tab.window.options.webPreferences.session, session);
  const contexts = [
    { contents: tab.window.webContents, origin: 'https://example.test', details: { requestingUrl: 'https://example.test/', isMainFrame: true } },
    { contents: tab.window.webContents, origin: 'https://identity.example.test', details: { requestingUrl: 'https://identity.example.test/signin', embeddingOrigin: 'https://example.test', isMainFrame: false } },
    { contents: null, origin: 'https://worker.example.test', details: { isMainFrame: false } },
  ];
  const permissions = ['notifications', 'geolocation', 'media', 'midiSysex', 'clipboard-read', 'clipboard-sanitized-write', 'display-capture', 'fileSystem', 'fullscreen', 'openExternal', 'storage-access', 'top-level-storage-access', 'local-network', 'loopback-network', 'persistent-storage', 'hid', 'serial', 'usb', 'unknown', 'future-browser-capability'];
  for (const { contents, origin, details } of contexts) for (const permission of permissions) {
    assert.equal(session.permissionCheck(contents, permission, origin, details), true, `check ${permission} for ${origin}`);
    const grants = [];
    session.permissionRequest(contents, permission, value => grants.push(value), details);
    assert.deepEqual(grants, [true], `request ${permission} for ${origin} must grant exactly once`);
  }
});

test('the contained profile grants device access and leaves no protected USB classes', async t => {
  const { session } = await fixture(t);
  for (const deviceType of ['hid', 'serial', 'usb']) {
    assert.equal(session.devicePermission({ deviceType, origin: 'https://device.example.test', device: { vendorId: 1, productId: 2 } }), true);
  }
  const protectedClasses = Object.freeze(['audio', 'audio-video', 'hid', 'mass-storage', 'smart-card', 'video', 'wireless']);
  assert.deepEqual(session.usbProtectedClasses({ protectedClasses }), []);
});

test('site popups remain usable and saved even when ordinary tab limits are reached', async t => {
  const { driver, Window, directory } = await fixture(t, { limits: { maxLiveTabs: 1, maxSavedTabs: 1 } });
  await driver.init();
  const parent = driver.newTab('https://example.test/'); await parent.loading;
  const popup = parent.window.webContents.openHandler({ url: 'https://example.test/popup' });
  assert.equal(popup.action, 'allow');
  const child = new Window(popup.overrideBrowserWindowOptions); child.url = 'https://example.test/popup';
  parent.window.webContents.emit('did-create-window', child, { url: child.url });
  assert.equal(child.destroyed, false); assert.equal(driver.tabs.size, 2);
  driver.persist(); await driver.writeChain;
  assert.equal(JSON.parse(await readFile(path.join(directory, 'browser-tabs.json'), 'utf8')).tabs.length, 2);
  await driver.close();
  const restored = new driver.constructor({ dataDir: directory, downloadDir: path.join(directory, 'downloads'), maxLiveTabs: 1, maxSavedTabs: 1 });
  try { await restored.init(); assert.equal(restored.tabs.size, 2); }
  finally { await restored.close(); }
});

test('external protocol navigation delegates to the operating system without replacing the page', async t => {
  const calls = [];
  const { driver } = await fixture(t, { limits: { openExternal: async url => { calls.push(url); if (url.startsWith('broken:')) throw new Error('No handler'); } } });
  await driver.init(); const parent = driver.newTab('https://example.test/'); await parent.loading;
  const open = await driver.perform({ action: 'open', url: 'mailto:person@example.test' });
  assert.equal(open.receipt.handedToOperatingSystem, true); assert.equal(driver.tabs.size, 1);
  const navigate = await driver.perform({ action: 'navigate', tabId: parent.id, url: 'tel:+15551234567' });
  assert.equal(navigate.receipt.handedToOperatingSystem, true); assert.equal(driver.tabs.get(parent.id).url, 'https://example.test/');
  let prevented = 0;
  parent.window.webContents.emit('will-navigate', { preventDefault: () => prevented++ }, 'custom-app:resource'); await tick();
  assert.equal(prevented, 1); assert.deepEqual(calls, ['mailto:person@example.test', 'tel:+15551234567', 'custom-app:resource']);
  await assert.rejects(driver.perform({ action: 'open', url: 'broken:resource' }), /No handler/);
  assert.equal(parent.window.webContents.openHandler({ url: 'mailto:second@example.test' }).action, 'deny'); await tick();
  assert.equal(calls.at(-1), 'mailto:second@example.test');
});

test('agent click reports the resulting external handoff and surfaces operating-system failure', async t => {
  let failHandoff = false;
  const { driver } = await fixture(t, {
    limits: { openExternal: async () => { if (failHandoff) throw new Error('No OS handler'); } },
    command: async (method, params, win) => { if (method === 'Input.dispatchMouseEvent' && params.type === 'mouseReleased') win.webContents.emit('will-navigate', { preventDefault() {} }, 'mailto:person@example.test'); }
  });
  await driver.init(); const tab = driver.newTab('https://example.test/'); await tab.loading;
  const click = { action: 'click', tabId: tab.id, x: 5, y: 5, expectedUrl: 'https://example.test/', expectedDocumentId: `${tab.id}:${tab.revision}` };
  const result = await driver.perform(click);
  assert.equal(result.receipt.externalHandoff.status, 'handed-to-os');
  failHandoff = true;
  await assert.rejects(driver.perform(click), error => { assert.match(error.message, /No OS handler/); assert.equal(error.actionDispatched, true); return true; });
});

test('compatibility loads before direct tab navigation or input and popups cannot race its readiness', async t => {
  let release; const pending = new Promise(resolve => { release = resolve; });
  const { driver, windows, Window, extensionLoads } = await fixture(t, { loadExtension: () => pending });
  t.after(() => release({ id: 'owned-compatibility-extension' }));
  const tab = driver.newTab('https://signin.example.test/'), input = driver.cdp(tab, 'Input.insertText', { text: 'owned fixture' });
  await tick();
  assert.equal(extensionLoads.length, 1); assert.deepEqual(windows[0].loads, ['about:blank']); assert.deepEqual(windows[0].protocol, []);
  assert.equal(windows[0].webContents.openHandler({ url: 'https://signin.example.test/popup' }).action, 'deny');
  const premature = new Window(windows[0].options);
  assert.throws(() => driver.newTab('https://signin.example.test/popup', { window: premature }), { code: 'BROWSER_COMPATIBILITY_NOT_READY', actionDispatched: false });
  assert.equal(premature.destroyed, true); assert.equal(driver.tabs.size, 1);
  release({ id: 'owned-compatibility-extension' }); await tab.loading; await input;
  assert.deepEqual(windows[0].loads, ['about:blank', 'https://signin.example.test/']);
  assert.equal(windows[0].protocol.at(-1).method, 'Input.insertText');
  assert.equal(windows[0].webContents.openHandler({ url: 'https://signin.example.test/popup' }).action, 'allow');
  assertContained(windows[0]); assert.equal(extensionLoads.length, 1);
});

test('startup waits for compatibility before restoring metadata and resumes only afterward', async t => {
  let release; const pending = new Promise(resolve => { release = resolve; });
  const { driver, windows, directory } = await fixture(t, { loadExtension: () => pending });
  t.after(() => release({ id: 'owned-compatibility-extension' }));
  await writeFile(path.join(directory, 'browser-tabs.json'), JSON.stringify([{ url: 'https://saved.example.test/', title: 'Owned saved page' }]));
  let initialized = false; const initializedDriver = driver.init().then(() => { initialized = true; });
  await tick(); assert.equal(initialized, false); assert.equal(driver.tabs.size, 0); assert.equal(windows.length, 0);
  release({ id: 'owned-compatibility-extension' }); await initializedDriver;
  assert.equal(driver.tabs.size, 1); assert.equal(windows.length, 0);
  const result = await driver.perform({ action: 'read', tabId: driver.activeTab });
  assert.equal(result.url, 'https://saved.example.test/'); assert.deepEqual(windows[0].loads, ['about:blank', 'https://saved.example.test/']);
});

test('direct metadata resumption cannot bypass compatibility loading', async t => {
  let release; const pending = new Promise(resolve => { release = resolve; });
  const { driver, windows } = await fixture(t, { loadExtension: () => pending });
  t.after(() => release({ id: 'owned-compatibility-extension' }));
  const tab = driver.newTab('https://saved.example.test/', { restore: true });
  assert.equal(windows.length, 0);
  const result = driver.perform({ action: 'read', tabId: tab.id });
  await tick(); assert.deepEqual(windows[0].loads, ['about:blank']); assert.deepEqual(windows[0].protocol, []);
  release({ id: 'owned-compatibility-extension' }); assert.equal((await result).url, 'https://saved.example.test/');
  assert.deepEqual(windows[0].loads, ['about:blank', 'https://saved.example.test/']);
});

test('failed optional compatibility installation preserves browsing, input and popups without a retry', async t => {
  const { driver, windows, extensionLoads } = await fixture(t, { loadExtension: async () => { throw new Error('Owned fixture extension load failure'); } });
  await driver.init();
  assert.equal(driver.status().compatibility.state, 'degraded');
  assert.equal(driver.status().compatibility.verified, false);
  const tab = driver.newTab('https://signin.example.test/'); await tab.loading;
  assert.ok(!tab.loadError);
  await driver.perform({ action: 'navigate', tabId: tab.id, url: 'https://signin.example.test/second' });
  await driver.cdp(tab, 'Input.insertText', { text: 'owned fixture' });
  assert.equal(windows[0].webContents.openHandler({ url: 'https://signin.example.test/popup' }).action, 'allow');
  assert.ok(windows[0].loads.includes('https://signin.example.test/second'));
  assert.ok(windows[0].protocol.some(call => call.method === 'Input.insertText'));
  assert.equal(extensionLoads.length, 1);
  assertContained(windows[0]);
});

test('direct text enters the observed document through browser input without echoing its contents', async t => {
  const { driver, windows } = await fixture(t), tab = driver.newTab('https://signin.example.test/'); await tab.loading;
  const screenshot = await driver.perform({ action: 'screenshot', tabId: tab.id });
  const text = 'Iris+東京@example.test';
  const result = await driver.perform({ action: 'type', tabId: tab.id, expectedUrl: screenshot.url, expectedDocumentId: screenshot.documentId, text });
  assert.equal(screenshot.documentId, `${tab.id}:${tab.revision}`);
  assert.deepEqual(windows[0].protocol.at(-1), { method: 'Input.insertText', params: { text } });
  assert.deepEqual(result.receipt, { typed: true, characters: text.length, input: 'browser protocol' });
  assert.equal(result.documentId, screenshot.documentId); assert.doesNotMatch(JSON.stringify(result), /Iris|東京/);
  assertContained(windows[0]);
});

test('form edits and hover enforce supplied document identity before touching an observed ref', async t => {
  const { driver } = await fixture(t), tab = driver.newTab('https://careers.example.test/application'); await tab.loading;
  const effects = [], guards = [];
  rememberFixtureRef(driver, tab, 'observed-field');
  driver.element = async (_tab, args, action) => { effects.push(action); return { frame: {}, result: action === 'fill' ? { filled: true } : action === 'select' ? { selected: args.value } : { x: 20, y: 20 } }; };
  driver.capture = async () => ({ retries: 0 });
  driver.browserPoint = async () => ({ x: 20, y: 20 });
  driver.pointerInput = async (_tab, _point, action, _signal, expected) => { guards.push(expected); effects.push(action); };
  const guard = { browser: 'relay', tabId: tab.id, expectedUrl: tab.url, expectedDocumentId: `${tab.id}:${tab.revision}` };
  for (const action of ['fill', 'select', 'hover']) {
    const request = { ...guard, action, ref: 'observed-field', ...(action === 'fill' ? { text: 'Owned draft' } : action === 'select' ? { value: 'choice' } : {}) };
    const before = effects.length;
    for (const changed of [{ expectedDocumentId: `${tab.id}:old` }, { expectedUrl: 'https://careers.example.test/other' }]) {
      await assert.rejects(driver.perform({ ...request, ...changed }), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED' });
      assert.equal(effects.length, before, 'A stale guard must fail before any renderer or pointer work.');
    }
    const result = await driver.perform(request);
    assert.ok(result.receipt);
    assert.ok(effects.length > before);
  }
  assert.equal(guards[0].expectedDocumentId, guard.expectedDocumentId);
  assert.equal(guards[0].expectedUrl, guard.expectedUrl);
  const { expectedDocumentId, expectedUrl, ...refOnly } = { ...guard, action: 'fill', ref: 'observed-field', text: 'Legacy draft' };
  assert.equal((await driver.perform(refOnly)).receipt.filled, true, 'Existing ref-only fills remain supported.');
});

test('an obsolete fill document is rejected before element or input dispatch', async t => {
  const { driver, windows } = await fixture(t), tab = driver.newTab('https://careers.example.test/application'); await tab.loading;
  let elements = 0; driver.element = async () => { elements++; throw new Error('must not reach element'); };
  await assert.rejects(driver.perform({browser:'relay', action:'fill', tabId:tab.id, ref:'old-field', text:'Draft', expectedUrl:tab.url, expectedDocumentId:'obsolete'}), {code:'BROWSER_INPUT_DOCUMENT_CHANGED', actionDispatched:false});
  assert.equal(elements, 0);
  assert.equal(windows[0].protocol.filter(call => call.method.startsWith('Input.')).length, 0);
});

test('a guarded contenteditable fill cannot insert text after its observed document changes', async t => {
  const { driver, windows } = await fixture(t), tab = driver.newTab('https://careers.example.test/application'); await tab.loading;
  const guard = { browser: 'relay', tabId: tab.id, expectedUrl: tab.url, expectedDocumentId: `${tab.id}:${tab.revision}` };
  driver.element = async () => { tab.revision++; return { result: { needsTrustedTextInput: true } }; };
  await assert.rejects(driver.perform({ ...guard, action: 'fill', ref: 'observed-editor', text: 'Owned draft' }), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED' });
  assert.equal(windows[0].protocol.filter(call => call.method === 'Input.insertText').length, 0);
});

test('guarded human preview clicks release the input queue without waiting or scanning the page', async t => {
  const { driver, windows } = await fixture(t), tab = driver.newTab('https://signin.example.test/'); await tab.loading;
  const browser = new BrowserWorkspace({ driver }); t.after(() => browser.close());
  const guard = { browser: 'relay', tabId: tab.id, expectedUrl: 'https://signin.example.test/', expectedDocumentId: `${tab.id}:${tab.revision}` };
  let viewportReads = 0, captures = 0, disposed = 0;
  windows[0].webContents.executeJavaScript = async () => { viewportReads++; return { width: 1280, height: 900 }; };
  const capture = driver.capture.bind(driver);
  driver.capture = async (...args) => { captures++; return capture(...args); };
  driver.watchNavigation = () => ({ wait: async () => assert.fail('Human input must not wait for navigation.'), dispose: () => { disposed++; } });
  driver.settle = async () => assert.fail('Human input must not wait for page settling.');
  driver.snapshot = async () => assert.fail('Human input must not scan the page.');
  const clicked = browser.perform({ action: 'click', ...guard, x: 100, y: 120 }, { source: 'user' });
  const typed = browser.perform({ action: 'type', ...guard, text: 'Owned input' }, { source: 'user' });
  const [result, textResult] = await Promise.all([clicked, typed]);
  assert.equal(result.frames, undefined); assert.equal(result.documentId, guard.expectedDocumentId);
  assert.deepEqual(result.receipt, { clicked: true, input: 'browser protocol' });
  assert.equal(textResult.receipt.typed, true); assert.equal(viewportReads, 1); assert.equal(captures, 1); assert.equal(disposed, 1);
  assert.deepEqual(windows[0].captureArgs, [undefined, { stayHidden: true }]);
  assert.deepEqual(windows[0].protocol.filter(call => call.method.startsWith('Input.')).map(call => call.params.type || call.method), ['mouseMoved', 'mousePressed', 'mouseReleased', 'Input.insertText']);
  assertContained(windows[0]);
});

test('guarded wheel input crosses the real workspace and router with both axes and no DOM scan', async t => {
  let release, scrolling;
  const pending = new Promise(resolve => { release = resolve; });
  const { driver, windows } = await fixture(t, { command: async (method, params) => {
    if (method === 'Input.dispatchMouseEvent' && params.type === 'mouseWheel') { scrolling = true; await pending; }
    return {};
  } });
  t.after(() => release());
  const tab = driver.newTab('https://example.test/'); await tab.loading;
  const browser = new BrowserWorkspace({ driver: new BrowserRouter({ independent: driver }) }); t.after(() => browser.close());
  const guard = { browser: 'relay', tabId: tab.id, expectedUrl: 'https://example.test/', expectedDocumentId: `${tab.id}:${tab.revision}` };
  driver.settle = async () => assert.fail('Wheel input must not wait for page settling.');
  driver.snapshot = async () => assert.fail('Wheel input must not scan the page.');
  const wheel = browser.perform({ action: 'scroll', ...guard, x: 340.5, y: 190.25, deltaX: -32.5, deltaY: 180.75 }, { source: 'user' });
  const typed = browser.perform({ action: 'type', ...guard, text: 'next input' }, { source: 'user' });
  for (let index = 0; index < 20 && !scrolling; index++) await tick();
  assert.equal(scrolling, true);
  assert.equal(windows[0].protocol.some(call => call.method === 'Input.insertText'), false, 'later input waits for the wheel receipt');
  release();
  const [result, typedResult] = await Promise.all([wheel, typed]);
  assert.equal(result.documentId, guard.expectedDocumentId); assert.equal(result.url, guard.expectedUrl); assert.equal(result.tabId, tab.id);
  assert.deepEqual(result.receipt, { scrolled: true, deltaX: -32.5, deltaY: 180.75, input: 'browser protocol' });
  assert.equal(result.frames, undefined); assert.equal(typedResult.receipt.typed, true);
  assert.deepEqual(windows[0].protocol.filter(call => call.method.startsWith('Input.')), [
    { method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x: 340.5, y: 190.25, button: 'none' } },
    { method: 'Input.dispatchMouseEvent', params: { type: 'mouseWheel', x: 340.5, y: 190.25, deltaX: -32.5, deltaY: 180.75, button: 'none' } },
    { method: 'Input.insertText', params: { text: 'next input' } },
  ]);
  assertContained(windows[0]);
});

test('wheel input rejects an outdated document or a pointer outside its viewport before dispatch', async t => {
  const { driver, windows } = await fixture(t), tab = driver.newTab('https://example.test/'); await tab.loading;
  const wheel = { action: 'scroll', browser: 'relay', tabId: tab.id, x: 120, y: 90, deltaX: 0, deltaY: 120, expectedUrl: 'https://example.test/', expectedDocumentId: `${tab.id}:${tab.revision}` };
  const noInput = { actionDispatched: false, inputDispatched: false, wheelStage: 'pre-wheel-input' };
  await assert.rejects(driver.perform({ ...wheel, x: 1280 }), { code: 'BROWSER_VALIDATION', ...noInput });
  await assert.rejects(driver.perform({ ...wheel, y: 900 }), { code: 'BROWSER_VALIDATION', ...noInput });
  await assert.rejects(driver.perform({ ...wheel, expectedDocumentId: tab.id + ':old' }), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED', ...noInput });
  windows[0].webContents.executeJavaScript = async () => { tab.revision++; return { width: 1280, height: 900 }; };
  await assert.rejects(driver.perform(wheel), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED', ...noInput });
  assert.equal(windows[0].protocol.some(call => call.method.startsWith('Input.')), false);
});

test('wheel viewport refusal after surface preparation reaches Goal recovery without creating an unknown input', async t => {
  const { driver, windows } = await fixture(t);
  const tab = driver.newTab('https://wheel.example.test/');
  await tab.loading;
  tab.surfaceNeedsSync = true;
  const before = windows[0].protocol.length;
  const browser = new BrowserWorkspace({ driver: new BrowserRouter({ independent: driver }) });
  t.after(() => browser.close());
  const handler = createBrowserToolHandler({ browser });
  const call = { name: 'relay_browser', arguments: { action: 'scroll', browser: 'relay', tabId: tab.id,
    expectedUrl: tab.url, expectedDocumentId: tab.id + ':' + tab.revision, x: 1280, y: 90, deltaX: 0, deltaY: 100 } };
  const response = await handler(call);
  const native = windows[0].protocol.slice(before);
  assert.ok(native.some(row => row.method === 'Page.setInterceptFileChooserDialog'));
  assert.equal(native.some(row => row.method.startsWith('Input.')), false);
  const details = JSON.parse(response.contentItems[0].text);
  for (const facts of [response, details]) {
    assert.equal(facts.code, 'BROWSER_VALIDATION');
    assert.equal(facts.wheelStage, 'pre-wheel-input');
    assert.equal(facts.inputDispatched, false);
    assert.equal(facts.actionDispatched, undefined);
  }
  const outcome = observeGoalToolOutcome(call, response);
  assert.equal(outcome.kind, 'recoverable_no_input');
  assert.equal(detectUnknownEffectReplay([outcome], call), null);
});

test('a document change after native mouse movement retains uncertainty and never sends wheel input', async t => {
  let tab;
  const { driver, windows } = await fixture(t, { command: async (method, params) => {
    if (method === 'Input.dispatchMouseEvent' && params.type === 'mouseMoved') tab.revision++;
    return {};
  } });
  tab = driver.newTab('https://wheel.example.test/');
  await tab.loading;
  const args = { action: 'scroll', browser: 'relay', tabId: tab.id, x: 20, y: 90, deltaX: 0, deltaY: 100,
    expectedUrl: tab.url, expectedDocumentId: tab.id + ':' + tab.revision };
  await assert.rejects(driver.perform(args), cause => {
    assert.equal(cause.code, 'BROWSER_INPUT_DOCUMENT_CHANGED');
    assert.equal(cause.wheelStage, undefined);
    assert.notEqual(cause.inputDispatched, false);
    return true;
  });
  assert.deepEqual(windows[0].protocol.filter(row => row.method.startsWith('Input.')).map(row => row.params.type), ['mouseMoved']);
});

test('cancelled wheel viewport work never dispatches native input later', async t => {
  const { driver, windows } = await fixture(t), tab = driver.newTab('https://example.test/'); await tab.loading;
  const wheel = { action: 'scroll', browser: 'relay', tabId: tab.id, x: 120, y: 90, deltaX: 0, deltaY: 120, expectedUrl: 'https://example.test/', expectedDocumentId: tab.id + ':' + tab.revision };
  const controller = new AbortController(); let release, entered;
  const ready = new Promise(resolve => { entered = resolve; });
  const viewport = new Promise(resolve => { release = resolve; });
  windows[0].webContents.executeJavaScript = async () => { entered(); return viewport; };
  const result = driver.perform(wheel, { source: 'user', signal: controller.signal });
  const rejected = assert.rejects(result, { name: 'AbortError' });
  await ready; controller.abort(); await rejected;
  release({ width: 1280, height: 900 }); await tick();
  assert.equal(windows[0].protocol.some(call => call.method.startsWith('Input.')), false);
});

test('agent, unguarded, and reference clicks retain their post-action page inspection', async t => {
  const { driver, windows } = await fixture(t, { command: (method, params) => pointerProof(method, params, 'observed-control') }), tab = driver.newTab('https://example.test/'); await tab.loading;
  rememberFixtureRef(driver, tab, 'observed-control');
  const guard = { tabId: tab.id, expectedUrl: 'https://example.test/', expectedDocumentId: `${tab.id}:${tab.revision}` };
  windows[0].webContents.executeJavaScript = async () => ({ width: 1280, height: 900 });
  let waits = 0, settles = 0, snapshots = 0, disposed = 0;
  driver.watchNavigation = () => ({ wait: async () => { waits++; }, outgoingMainDocument: () => false, dispose: () => { disposed++; } });
  driver.settle = async () => { settles++; };
  driver.snapshot = async () => { snapshots++; return { frames: [{ text: 'Observed after the click' }] }; };
  driver.element = async () => ({ frame: windows[0].webContents.mainFrame, result: { x: 100, y: 120 } });
  driver.browserPoint = async (_tab, _frame, point) => point;
  for (const [args, options] of [
    [{ action: 'click', ...guard, x: 100, y: 120 }, { source: 'agent' }],
    [{ action: 'click', tabId: tab.id, x: 100, y: 120 }, { source: 'user' }],
    [{ action: 'click', ...guard, ref: 'observed-control' }, { source: 'user' }],
  ]) {
    const result = await driver.perform(args, options);
    assert.deepEqual(result.frames, [{ text: 'Observed after the click' }]);
    assert.ok(result.receipt.clicked); assert.ok(Array.isArray(result.tabs));
  }
  assert.equal(waits, 3); assert.equal(settles, 3); assert.equal(snapshots, 3); assert.equal(disposed, 3);
});

test('late main navigation after input replaces the outgoing capture or returns its unsettled receipt', async t => {
  for (const mode of ['commit', 'timeout', 'non-navigating', 'same-document', 'child', 'cancelled']) {
    await t.test(mode, async t => {
      const { driver, windows } = await fixture(t);
      const source = 'https://example.test/form', destination = source + '?q=lookup';
      const tab = driver.newTab(source);
      await tab.loading;
      const window = windows[0], wc = window.webContents;
      const sourceDocument = tab.id + ':' + tab.revision;
      let loading = false, captures = 0, quietWaits = 0;
      wc.isLoadingMainFrame = () => loading;
      wc.executeJavaScript = async () => ({ width: 1280, height: 900 });
      driver.snapshot = async () => {
        captures++;
        const page = { tabId: tab.id, documentId: tab.id + ':' + tab.revision, url: wc.getURL(),
          frames: [{ text: wc.getURL() === source ? 'Original form' : 'Search results' }] };
        if (captures === 1 && mode !== 'non-navigating') {
          const main = mode !== 'child', inPlace = mode === 'same-document';
          loading = main && !inPlace;
          wc.emit('did-start-navigation', {}, destination, inPlace, main);
          if (mode === 'cancelled') { loading = false; wc.emit('did-stop-loading'); }
        }
        return page;
      };
      driver.waitForTopNavigationQuiet = async () => {
        quietWaits++;
        if (mode === 'timeout') return false;
        window.url = destination;
        wc.emit('did-frame-navigate', {}, destination, 200, 'OK', true, 1, 1);
        loading = false;
        return true;
      };
      const result = await driver.perform({ action: 'click', tabId: tab.id, x: 120, y: 90,
        expectedUrl: source, expectedDocumentId: sourceDocument }, { source: 'agent' });
      assert.equal(window.protocol.filter(call => call.params?.type === 'mouseReleased').length, 1);
      assert.equal(result.receipt.clicked, true);
      if (mode === 'timeout') {
        assert.equal(quietWaits, 1);
        assert.equal(result.navigationUnsettled, true);
        assert.deepEqual(result.frames, []);
        assert.equal(result.actionDispatched, true);
      } else if (mode === 'commit') {
        assert.equal(quietWaits, 1);
        assert.equal(captures, 2);
        assert.equal(result.url, destination);
        assert.notEqual(result.documentId, sourceDocument);
        assert.equal(result.frames[0].text, 'Search results');
      } else {
        assert.equal(quietWaits, 0);
        assert.equal(captures, 1);
        assert.equal(result.frames[0].text, 'Original form');
      }
    });
  }
});

test('guarded human clicks reject a stale document before input and after capture', async t => {
  const { driver, windows } = await fixture(t), tab = driver.newTab('https://signin.example.test/'); await tab.loading;
  const permanentNavigationListeners = windows[0].webContents.listenerCount('did-start-navigation');
  windows[0].webContents.executeJavaScript = async () => ({ width: 1280, height: 900 });
  const args = { action: 'click', tabId: tab.id, expectedUrl: 'https://signin.example.test/', expectedDocumentId: `${tab.id}:${tab.revision}`, x: 100, y: 120 };
  tab.revision++;
  await assert.rejects(driver.perform(args, { source: 'user' }), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED' });
  assert.equal(windows[0].captureArgs, undefined);
  args.expectedDocumentId = `${tab.id}:${tab.revision}`;
  const capture = driver.capture.bind(driver);
  driver.capture = async (...values) => { const result = await capture(...values); tab.window.webContents.emit('did-frame-navigate', {}, args.expectedUrl, 200, 'OK', true, 1, 1); return result; };
  await assert.rejects(driver.perform(args, { source: 'user' }), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED' });
  assert.equal(windows[0].protocol.some(call => call.method.startsWith('Input.')), false);
  assert.equal(windows[0].webContents.listenerCount('did-start-navigation'), permanentNavigationListeners);
});

test('a modal-paused human click releases its button and reports the interaction without replay', async t => {
  let release, presses = 0;
  const held = new Promise(resolve => { release = resolve; });
  const { driver, windows } = await fixture(t, { command: async (method, params, window) => {
    if (method === 'Input.dispatchMouseEvent' && params.type === 'mousePressed') {
      presses++;
      window.webContents.debugger.emit('message', {}, 'Page.javascriptDialogOpening', { hasBrowserHandler: false, type: 'confirm', message: 'Owned paused confirm' });
      return held;
    }
    return {};
  } });
  const tab = driver.newTab('https://example.test/'); await tab.loading;
  windows[0].webContents.executeJavaScript = async () => ({ width: 1280, height: 900 });
  const args = { action: 'click', tabId: tab.id, expectedUrl: 'https://example.test/', expectedDocumentId: `${tab.id}:${tab.revision}`, x: 100, y: 120 };
  const permanentNavigationListeners = windows[0].webContents.listenerCount('did-start-navigation');
  driver.settle = async () => assert.fail('A pending dialog must not settle the page.');
  driver.snapshot = async () => assert.fail('A pending dialog must not scan the page.');
  const result = await driver.perform(args, { source: 'user' });
  assert.equal(result.pendingInteraction.status, 'pending'); assert.equal(result.actionDispatched, true); assert.equal(result.inspectBeforeContinuing, true);
  assert.equal(tab.suspendedWork.size, 1); assert.equal(presses, 1);
  assert.deepEqual(windows[0].protocol.filter(call => call.method === 'Input.dispatchMouseEvent').map(call => call.params.type), ['mouseMoved', 'mousePressed', 'mouseReleased']);
  assert.equal(windows[0].webContents.listenerCount('did-start-navigation'), permanentNavigationListeners);
  const blocked = await driver.perform(args, { source: 'user' });
  assert.equal(blocked.actionDispatched, false); assert.equal(presses, 1);
  release({}); await tick(); assert.equal(tab.suspendedWork.size, 0);
});

test('direct input rejects a changed URL or a same-URL replacement document', async t => {
  const { driver, windows } = await fixture(t), tab = driver.newTab('https://signin.example.test/'); await tab.loading;
  const expected = { expectedUrl: 'https://signin.example.test/', expectedDocumentId: `${tab.id}:${tab.revision}` };
  tab.revision++;
  await assert.rejects(driver.perform({ action: 'type', tabId: tab.id, ...expected, text: 'must not arrive' }), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED' });
  expected.expectedDocumentId = `${tab.id}:${tab.revision}`; tab.window.url = 'https://elsewhere.example.test/';
  await assert.rejects(driver.perform({ action: 'press', tabId: tab.id, ...expected, key: 'Enter' }), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED' });
  assert.equal(windows[0].protocol.some(item => item.method.startsWith('Input.')), false);
});


test('offscreen embedded input scopes native focus before its exact-field guard', async t => {
  let emulated = false;
  const { driver, windows } = await fixture(t, { command: async (method, params) => {
    if (method === 'Emulation.setFocusEmulationEnabled') emulated = params.enabled;
    if (method === 'Input.insertText') assert.equal(emulated, true);
    return {};
  } });
  const tab = driver.newTab('https://input.example.test/'); await tab.loading;
  const main = tab.window.webContents.mainFrame;
  const child = { processId: 2, routingId: 2, url: 'https://embedded.example.test/form', parent: main, framesInSubtree: [] };
  main.framesInSubtree = [child]; rememberFixtureRef(driver, tab, 'field', child);
  const guard = { action: 'fill', ref: 'field', expectedUrl: tab.url, expectedDocumentId: tab.id + ':' + tab.revision };
  driver.element = async () => ({ frame: child, result: { focused: true, documentFocused: emulated } });
  windows[0].protocol.length = 0;
  const release = await driver.focusForInput(tab, undefined, guard);
  assert.equal(typeof release, 'function', 'An offscreen child field needs action-scoped native document focus.');
  try { await driver.cdp(tab, 'Input.insertText', { text: 'fixture' }, undefined, guard); }
  finally { await release(); }
  assert.deepEqual(windows[0].protocol.map(call => [call.method, call.params?.enabled ?? null]), [
    ['Emulation.setFocusEmulationEnabled', true], ['Input.insertText', null], ['Emulation.setFocusEmulationEnabled', false],
  ]);
  assert.equal(emulated, false); assert.equal(windows[0].visible, false);
});

test('embedded focus acquisition preserves cancellation, identity, focus and cleanup outcomes', async t => {
  for (const failure of ['cancel', 'navigation', 'focus-theft', 'cleanup']) await t.test(failure, async t => {
    const controller = new AbortController(); let tab, armed = false, emulated = false;
    const { driver, windows } = await fixture(t, { command: async (method, params) => {
      if (!armed) return {};
      if (method === 'Emulation.setFocusEmulationEnabled') {
        emulated = params.enabled;
        if (params.enabled && failure === 'cancel') controller.abort();
        if (params.enabled && failure === 'navigation') driver.navigationChanged(tab, true, undefined, undefined, tab.url, 'frame-navigation');
        if (!params.enabled && failure === 'cleanup') throw Error('Fixture focus cleanup failed');
      }
      return {};
    } });
    tab = driver.newTab('https://input.example.test/'); await tab.loading;
    const main = tab.window.webContents.mainFrame;
    const child = { processId: 2, routingId: 2, url: 'https://embedded.example.test/form', parent: main, framesInSubtree: [] };
    main.framesInSubtree = [child]; rememberFixtureRef(driver, tab, 'field', child);
    const guard = { action: 'fill', ref: 'field', expectedUrl: tab.url, expectedDocumentId: tab.id + ':' + tab.revision };
    driver.element = async () => ({ frame: child, result: { focused: failure !== 'focus-theft', documentFocused: emulated } });
    windows[0].protocol.length = 0; armed = true;
    const perform = async () => {
      let release;
      try {
        release = await driver.focusForInput(tab, controller.signal, guard);
        assert.equal(typeof release, 'function');
        await driver.cdp(tab, 'Input.insertText', { text: 'fixture' }, controller.signal, guard);
      } finally { if (release) await release(); }
    };
    if (failure === 'cleanup') {
      await perform();
      assert.match(tab.inputWarning, /focus cleanup could not be confirmed/);
      assert.equal(windows[0].protocol.filter(call => call.method === 'Input.insertText').length, 1);
    } else {
      await assert.rejects(perform(), failure === 'cancel' ? { name: 'AbortError' }
        : failure === 'navigation' ? { code: 'BROWSER_INPUT_DOCUMENT_CHANGED' }
          : { code: 'BROWSER_INPUT_FOCUS_CHANGED', inputDispatched: false });
      assert.equal(windows[0].protocol.some(call => call.method.startsWith('Input.')), false);
    }
    assert.deepEqual(windows[0].protocol.filter(call => call.method === 'Emulation.setFocusEmulationEnabled').map(call => call.params.enabled), [true, false]);
    assert.equal(windows[0].visible, false);
  });
});

test('parked native input scopes focus emulation without activating an operating-system window', async t => {
  const { driver, windows } = await fixture(t), tab = driver.newTab('https://input.example.test/');
  await tab.loading; tab.window.liveSurface = true;
  const expected = { expectedUrl: 'https://input.example.test/', expectedDocumentId: `${tab.id}:${tab.revision}` };
  windows[0].protocol.length = 0;
  await driver.perform({ action: 'press', tabId: tab.id, key: 'a', modifiers: ['Control'], ...expected });
  assert.deepEqual(windows[0].protocol.map(call => [call.method, call.params?.enabled ?? call.params?.type]), [
    ['Emulation.setFocusEmulationEnabled', true],
    ['Input.dispatchKeyEvent', 'keyDown'], ['Input.dispatchKeyEvent', 'keyUp'],
    ['Emulation.setFocusEmulationEnabled', false],
  ]);
  assert.equal(windows[0].visible, false);
});

test('native input releases emulated focus on cancellation, document change, and failed dispatch', async t => {
  for (const failure of ['cancel', 'navigation', 'dispatch']) await t.test(failure, async t => {
    const controller = new AbortController(); let tab, armed = false;
    const { driver, windows } = await fixture(t, { command: async (method, params) => {
      if (!armed) return {};
      if (method === 'Emulation.setFocusEmulationEnabled' && params.enabled) {
        if (failure === 'cancel') controller.abort();
        if (failure === 'navigation') tab.revision++;
      }
      if (failure === 'dispatch' && method === 'Input.dispatchKeyEvent' && params.type === 'keyDown') throw Error('Fixture input dispatch failed');
      return {};
    } });
    tab = driver.newTab('https://input.example.test/'); await tab.loading; tab.window.liveSurface = true;
    const expected = { expectedUrl: 'https://input.example.test/', expectedDocumentId: `${tab.id}:${tab.revision}` };
    windows[0].protocol.length = 0; armed = true;
    await assert.rejects(driver.perform({ action: 'press', tabId: tab.id, key: 'Backspace', ...expected }, { signal: controller.signal }),
      failure === 'cancel' ? { name: 'AbortError' } : failure === 'navigation' ? { code: 'BROWSER_INPUT_DOCUMENT_CHANGED' } : /Fixture input dispatch failed/);
    const calls = windows[0].protocol;
    assert.deepEqual(calls.filter(call => call.method === 'Emulation.setFocusEmulationEnabled').map(call => call.params.enabled), [true, false]);
    if (failure !== 'dispatch') assert.equal(calls.some(call => call.method.startsWith('Input.')), false);
    else assert.ok(calls.some(call => call.method === 'Input.dispatchKeyEvent' && call.params.type === 'keyUp'));
    assert.equal(windows[0].visible, false);
  });
});

test('unconfirmed input release preserves prior events and blocks automatic replay through the tool handler', async t => {
  let failures=new Set(), native=[];
  const {driver}=await fixture(t,{command:async (method,params)=>{
    if(method.startsWith('Input.')){
      native.push(params.type);
      if(failures.has(params.type))throw Object.assign(new Error('fixture rejected protocol event'),{code:'BROWSER_FIXTURE_INPUT_ERROR'});
    }
    return {};
  }});
  const browser=new BrowserWorkspace({driver});t.after(()=>browser.close());
  const handler=createBrowserToolHandler({browser});
  const tab=driver.newTab('https://release.example/form');await tab.loading;
  const target={tabId:tab.id,expectedUrl:tab.url,expectedDocumentId:tab.id+':'+tab.revision};
  async function press(failed,confirmed,attempted){
    failures=new Set(failed);native=[];
    const call={name:'relay_browser',arguments:{action:'press',...target,key:'Enter'}};
    const result=await handler(call);
    assert.deepEqual(native,attempted);
    const receipt=JSON.parse(result.contentItems[0].text);
    if(!failed.length){assert.equal(result.success,true);assert.equal(receipt.receipt.pressed,'Enter');return;}
    assert.equal(result.success,false);
    assert.equal(result.code,'BROWSER_INPUT_RELEASE_UNCONFIRMED');
    assert.equal(result.failedRelease,'keyUp');
    assert.deepEqual(result.confirmedInputEvents,confirmed);
    assert.deepEqual(receipt.confirmedInputEvents,confirmed);
    assert.equal(result.inputDispatched,confirmed.length?true:undefined);
    assert.equal(result.actionDispatched,result.inputDispatched);
    const event=toolResultEvent(call,result);
    assert.deepEqual(event.evidence.confirmedInputEvents,confirmed);
    assert.equal(event.evidence.failedRelease,'keyUp');
    const goal=observeGoalToolOutcome(call,result);
    assert.equal(goal.kind,'uncertain_external_effect');
    assert.equal(detectUnknownEffectReplay([goal],call).code,'GOAL_EFFECT_UNRESOLVED');
  }
  await press([],[],['keyDown','char','keyUp']);
  await press(['keyUp'],['keyDown','char'],['keyDown','char','keyUp']);
  await press(['char','keyUp'],['keyDown'],['keyDown','char','keyUp']);
  await press(['keyDown','keyUp'],[],['keyDown','keyUp']);
});

test('full snapshot, empty fill and coordinate click never claim completion when input release is unconfirmed', async t => {
  let release='never';
  const {driver}=await fixture(t,{command:async (_method,params)=>{
    if(params?.type===release)throw new Error('fixture release failure');
    return {};
  }});
  const tab=driver.newTab('https://release.example/form');await tab.loading;
  const frame=tab.window.webContents.mainFrame;
  const target={tabId:tab.id,expectedUrl:tab.url,expectedDocumentId:tab.id+':'+tab.revision};
  release='keyUp';
  await assert.rejects(driver.perform({action:'press',tabId:tab.id,key:'Tab'}),{code:'BROWSER_INPUT_RELEASE_UNCONFIRMED',confirmedInputEvents:['keyDown']});
  rememberFixtureRef(driver,tab,'field');
  driver.element=async(_tab,_args,action)=>({frame,result:action==='fill'?{needsTrustedTextInput:true}:{focused:true,documentFocused:true}});
  await assert.rejects(driver.perform({action:'fill',...target,ref:'field',text:''}),{code:'BROWSER_INPUT_RELEASE_UNCONFIRMED',confirmedInputEvents:['keyDown']});
  release='mouseReleased';
  driver.pointerTarget=async (_tab,point,_signal,guard)=>({point,guard,close:async()=>{}});
  await assert.rejects(driver.perform({action:'click',...target,x:5,y:7}),{code:'BROWSER_INPUT_RELEASE_UNCONFIRMED',inputDispatched:true,failedRelease:'mouseReleased',confirmedInputEvents:['mousePressed']});
  release='never';
  const click=await driver.perform({action:'click',...target,x:5,y:7});
  assert.equal(click.receipt.clicked,true);
});

test('printable press maps letters, shifted symbols, and Space to trusted keyboard text without repeating text on release', async t => {
  const { driver, windows } = await fixture(t), tab = driver.newTab('https://input.example.test/'); await tab.loading;
  const expected = { expectedUrl: 'https://input.example.test/', expectedDocumentId: `${tab.id}:${tab.revision}` };
  const cases = [
    ['b', [], 'b', 'KeyB', 66, 0], ['B', [], 'B', 'KeyB', 66, 8], ['a', ['Shift'], 'A', 'KeyA', 65, 8],
    ['1', ['Shift'], '!', 'Digit1', 49, 8], ['@', [], '@', 'Digit2', 50, 8],
    ['?', [], '?', 'Slash', 191, 8], ['\\', [], '\\', 'Backslash', 220, 0],
    ["'", [], "'", 'Quote', 222, 0], ['"', [], '"', 'Quote', 222, 8],
    ['Space', [], ' ', 'Space', 32, 0], [' ', [], ' ', 'Space', 32, 0],
  ];
  for (const [key, modifiers, character, code, virtualKey, mask] of cases) {
    windows[0].protocol.length = 0;
    await driver.perform({ action: 'press', tabId: tab.id, key, modifiers, ...expected });
    const calls = windows[0].protocol.filter(call => call.method === 'Input.dispatchKeyEvent');
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0].params, { type: 'keyDown', key: character, code, windowsVirtualKeyCode: virtualKey, modifiers: mask, text: character, unmodifiedText: character });
    assert.deepEqual(calls[1].params, { type: 'keyUp', key: character, code, windowsVirtualKeyCode: virtualKey, modifiers: mask });
  }
  for (const modifier of ['Control', 'Meta']) {
    windows[0].protocol.length = 0;
    await driver.perform({ action: 'press', tabId: tab.id, key: 'a', modifiers: [modifier], ...expected });
    assert.ok(windows[0].protocol.filter(call => call.method === 'Input.dispatchKeyEvent').every(call => !Object.hasOwn(call.params, 'text') && !Object.hasOwn(call.params, 'unmodifiedText')));
  }
});

test('document identity is checked again after the asynchronous containment guard', async t => {
  const { driver, windows } = await fixture(t), tab = driver.newTab('https://signin.example.test/'); await tab.loading;
  const expected = { expectedUrl: 'https://signin.example.test/', expectedDocumentId: `${tab.id}:${tab.revision}` };
  let guards = 0; const ensure = driver.ensureContained.bind(driver);
  driver.ensureContained = async (...args) => { await ensure(...args); if (++guards === 2) tab.revision++; };
  await assert.rejects(driver.perform({ action: 'type', tabId: tab.id, ...expected, text: 'must not arrive' }), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED', actionDispatched: false });
  assert.equal(windows[0].protocol.some(item => item.method === 'Input.insertText'), false);
});

test('operation phase proof rejects first keyboard input without cleanup input but retains partial Enter uncertainty',async t=>{
 for(const phase of ['before-first','after-keydown','lost-reply'])await t.test(phase,async t=>{
  let tab,armed=false;
  const {driver,windows}=await fixture(t,{command:async(method,params)=>{
   if(armed&&method==='Input.dispatchKeyEvent'&&params.type==='keyDown'){
    if(phase==='after-keydown')tab.revision++;
    if(phase==='lost-reply')throw Object.assign(Error('Reply lost after dispatch'),{code:'BROWSER_INPUT_DOCUMENT_CHANGED'});
   }
   return {};
  }});
  tab=driver.newTab('https://phase.test/');await tab.loading;armed=true;windows[0].protocol.length=0;
  const args={action:'press',tabId:tab.id,key:'Enter',expectedUrl:'https://phase.test/',expectedDocumentId:`${tab.id}:${tab.revision}`};
  if(phase==='before-first'){let guards=0;const ensure=driver.ensureContained.bind(driver);driver.ensureContained=async(...a)=>{await ensure(...a);if(++guards===2)tab.revision++;};}
  await assert.rejects(driver.perform(args),e=>{assert.equal(e.code,'BROWSER_INPUT_DOCUMENT_CHANGED');assert.equal(e.actionDispatched===false,phase==='before-first');return true;});
  const types=windows[0].protocol.filter(c=>c.method.startsWith('Input.')).map(c=>c.params.type);
  assert.deepEqual(types,phase==='before-first'?[]:['keyDown','keyUp']);
 });
});

test('operation phase proof preserves focus preparation and partial pointer effects',async t=>{
 for(const phase of ['focus','pointer'])await t.test(phase,async t=>{
  let tab,armed=false;
  const {driver,windows}=await fixture(t,{command:async(method,params)=>{
   if(armed&&(phase==='focus'&&method==='Emulation.setFocusEmulationEnabled'&&params.enabled||phase==='pointer'&&method==='Input.dispatchMouseEvent'&&params.type==='mouseMoved'))tab.revision++;
   return {};
  }});
  tab=driver.newTab('https://phase.test/');await tab.loading;tab.window.liveSurface=phase==='focus';armed=true;windows[0].protocol.length=0;
  const args={tabId:tab.id,expectedUrl:'https://phase.test/',expectedDocumentId:`${tab.id}:${tab.revision}`,...(phase==='focus'?{action:'type',text:'value'}:{action:'click',x:10,y:10})};
  await assert.rejects(driver.perform(args,{source:'user'}),e=>{assert.equal(e.code,'BROWSER_INPUT_DOCUMENT_CHANGED');assert.notEqual(e.actionDispatched,false);return true;});
  const input=windows[0].protocol.filter(c=>c.method.startsWith('Input.')).map(c=>c.params.type);
  assert.deepEqual(input,phase==='focus'?[]:['mouseMoved'],'Do not synthesize mouseReleased when the press was never sent.');
 });
});

test('operation phase proof never erases restored navigation with a later input refusal',async t=>{
 const {driver,windows}=await fixture(t),tab=driver.newTab('https://phase.test/old');await tab.loading;
 const args={action:'type',tabId:tab.id,text:'never inserted',expectedUrl:'https://phase.test/old',expectedDocumentId:`${tab.id}:${tab.revision}`};
 tab.pendingURL='https://phase.test/restored';const before=windows[0].loads.length;windows[0].protocol.length=0;
 await assert.rejects(driver.perform(args),e=>{assert.equal(e.code,'BROWSER_INPUT_DOCUMENT_CHANGED');assert.notEqual(e.actionDispatched,false);return true;});
 assert.equal(windows[0].loads.length,before+1);assert.equal(windows[0].loads.at(-1),'https://phase.test/restored');
 assert.equal(windows[0].protocol.some(c=>c.method.startsWith('Input.')),false);
});

test('cancellation after the containment guard does not dispatch a final text insertion', async t => {
  const { driver, windows } = await fixture(t), tab = driver.newTab('https://signin.example.test/'); await tab.loading;
  const controller = new AbortController(), expected = { expectedUrl: 'https://signin.example.test/', expectedDocumentId: `${tab.id}:${tab.revision}` };
  let guards = 0; const ensure = driver.ensureContained.bind(driver);
  driver.ensureContained = async (...args) => { await ensure(...args); if (++guards === 2) controller.abort(); };
  await assert.rejects(driver.perform({ action: 'type', tabId: tab.id, ...expected, text: 'must not arrive' }, { signal: controller.signal }), { name: 'AbortError' });
  assert.equal(windows[0].protocol.some(item => item.method === 'Input.insertText'), false);
});

test('a same-URL replacement after capture cannot give old preview pixels a new document token', async t => {
  const { driver } = await fixture(t), tab = driver.newTab('https://signin.example.test/'); await tab.loading;
  const capture = driver.capture.bind(driver);
  driver.capture = async (...args) => { const result = await capture(...args); tab.revision++; return result; };
  await assert.rejects(driver.perform({ action: 'screenshot', tabId: tab.id }), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED' });
});

test('editing keys retain modifiers and release keys without scanning a password field', async t => {
  const { driver, windows } = await fixture(t), tab = driver.newTab('https://signin.example.test/'); await tab.loading;
  const expected = { expectedUrl: 'https://signin.example.test/', expectedDocumentId: `${tab.id}:${tab.revision}` };
  for (const [key, modifiers, mask] of [['Tab', ['Shift'], 8], ['a', ['Control'], 2], ['Backspace', [], 0], ['Delete', ['Control'], 2], ['Home', ['Shift', 'Control'], 10]]) {
    const result = await driver.perform({ action: 'press', tabId: tab.id, ...expected, key, modifiers });
    const calls = windows[0].protocol.slice(-2);
    assert.deepEqual(calls.map(item => item.params.type), ['keyDown', 'keyUp']);
    assert.ok(calls.every(item => item.method === 'Input.dispatchKeyEvent' && item.params.modifiers === mask));
    assert.equal(result.frames, undefined); assert.equal(result.documentId, expected.expectedDocumentId);
  }
  const count = windows[0].protocol.length;
  for (const value of [{ key: 'ab' }, { key: 'v', modifiers: ['Control'] }, { key: 'b', modifiers: ['Meta'] }, { key: 'b', modifiers: ['Alt'] }, { key: '__proto__' }, { key: 'Tab', modifiers: ['Control', 'Control'] }]) await assert.rejects(driver.perform({ action: 'press', tabId: tab.id, ...expected, ...value }));
  assert.equal(windows[0].protocol.length, count); assertContained(windows[0]);
});


test('tool screenshots expose capture geometry and map image positions to guarded CSS input', async t => {
  const { driver, windows } = await fixture(t), tab = driver.newTab('https://example.test/visual-control');
  await tab.loading;
  const wc = tab.window.webContents;
  const environment = { innerWidth: 1280, innerHeight: 900, devicePixelRatio: 2.5 };
  wc.executeJavaScript = async source => JSON.parse(JSON.stringify(vm.runInNewContext(source, environment)));
  wc.capturePage = async () => ({ isEmpty: () => false, getSize: () => ({ width: 3200, height: 2250 }), toDataURL: () => 'data:image/png;base64,original-pixels' });
  const shot = await driver.perform({ action: 'screenshot', tabId: tab.id });
  assert.deepEqual(shot.viewport, { width: 1280, height: 900, devicePixelRatio: 2.5 });
  assert.deepEqual(shot.imageScale, { x: 2.5, y: 2.5 });
  assert.equal(shot.width, 3200); assert.equal(shot.height, 2250);
  assert.equal(shot.imageUrl, 'data:image/png;base64,original-pixels');
  await driver.perform({ action: 'click', tabId: tab.id, x: 1600 / shot.imageScale.x, y: 1125 / shot.imageScale.y,
    expectedUrl: shot.url, expectedDocumentId: shot.documentId }, { source: 'user' });
  const click = windows[0].protocol.find(item => item.method === 'Input.dispatchMouseEvent' && item.params.type === 'mousePressed');
  assert.equal(click.params.x, 640); assert.equal(click.params.y, 450);
  assertContained(windows[0]);
});

test('tool screenshots reject geometry that changes during capture', async t => {
  const { driver } = await fixture(t), tab = driver.newTab('https://example.test/responsive');
  await tab.loading;
  const wc = tab.window.webContents, capture = wc.capturePage;
  const environment = { innerWidth: 1280, innerHeight: 900, devicePixelRatio: 2.5 };
  wc.executeJavaScript = async source => JSON.parse(JSON.stringify(vm.runInNewContext(source, environment)));
  wc.capturePage = async (...args) => { const image = await capture(...args); environment.innerWidth = 1000; return image; };
  await assert.rejects(driver.perform({ action: 'screenshot', tabId: tab.id }), { code: 'BROWSER_CAPTURE_GEOMETRY_CHANGED' });
  assert.equal(tab.window.protocol.some(item => item.method.startsWith('Input.')), false);
});

test('tool screenshots reject unavailable geometry before returning coordinates', async t => {
  const { driver } = await fixture(t), tab = driver.newTab('https://example.test/unready');
  await tab.loading;
  const wc = tab.window.webContents;
  let captures = 0;
  wc.capturePage = async () => { captures++; return { isEmpty: () => false, getSize: () => ({ width: 1280, height: 900 }), toDataURL: () => 'data:image/png;base64,fixture' }; };
  for (const value of [{ width: 0, height: 900, devicePixelRatio: 1 }, { width: 1280, height: 900 }, { width: 1280, height: 900, devicePixelRatio: Infinity }]) {
    wc.executeJavaScript = async () => value;
    await assert.rejects(driver.perform({ action: 'screenshot', tabId: tab.id }), { code: 'BROWSER_CAPTURE_GEOMETRY_UNAVAILABLE' });
  }
  assert.equal(captures, 0);
});

test('local live preview keeps its image path without added geometry probes', async t => {
  const { driver } = await fixture(t), tab = driver.newTab('https://example.test/live-preview');
  await tab.loading;
  const wc = tab.window.webContents;
  wc.executeJavaScript = async () => assert.fail('The local continuous preview must not add geometry reads.');
  wc.capturePage = async () => ({ isEmpty: () => false, getSize: () => ({ width: 1280, height: 900 }),
    toJPEG: quality => { assert.equal(quality, 85); return Buffer.from('local-preview'); } });
  const shot = await driver.perform({ action: 'screenshot', browser: 'relay', tabId: tab.id, preview: true,
    expectedUrl: wc.getURL(), expectedDocumentId: tab.id + ':' + tab.revision }, { source: 'user' });
  assert.equal(shot.imageUrl, 'data:image/jpeg;base64,' + Buffer.from('local-preview').toString('base64'));
  assert.equal(shot.viewport, undefined); assert.equal(shot.imageScale, undefined);
});

test('actual driver pages and captures remain offscreen, nonfocusable and outside the taskbar', async t => {
  const { driver, windows } = await fixture(t), tab = driver.newTab('https://example.test/'); await tab.loading; assertContained(windows[0]);
  const image = await driver.perform({ action: 'screenshot', tabId: tab.id }); assert.equal(image.imageUrl, 'data:image/png;base64,fixture'); assert.deepEqual(windows[0].captureArgs, [undefined, { stayHidden: true }]);
  const status = driver.status(); assert.equal(status.contained, true); assert.equal(status.canShow, false); assert.equal(status.tabs[0].contained, true); assert.equal(status.tabs[0].canShow, false); assert.equal(status.tabs[0].visible, false);
  assert.deepEqual(status.backgroundAutomation, { requiresForeground: false, snapshot: true, screenshot: true, input: true });
  assert.equal(status.tabs[0].canOperateInBackground, true, 'A hidden page remains automatable; canShow is only the foreground UI capability.');
});

test('account-page navigation does not introduce a credential capture restriction', async t => {
  const { driver } = await fixture(t), tab = driver.newTab('https://example.test/'); await tab.loading;
  for (const event of [
    ['did-navigate-in-page', {}, 'https://example.test/#same-document', true, 1, 1],
    ['did-frame-navigate', {}, 'https://example.test/child', 200, 'OK', false, 1, 2],
    ['did-frame-navigate', {}, 'https://example.test/new-document', 200, 'OK', true, 1, 1]
  ]) { tab.window.webContents.emit(...event); assert.equal(tab.credentialCaptureBlocked, undefined); }
});

test('show refuses before creating any page and after an existing contained page has loaded', async t => {
  const { driver, windows } = await fixture(t); await assert.rejects(driver.show(), cause => cause.code === 'BROWSER_CONTAINED' && /Observe/.test(cause.message)); assert.equal(windows.length, 0);
  const tab = driver.newTab('https://example.test/'); await tab.loading; await assert.rejects(driver.show(tab.id), { code: 'BROWSER_CONTAINED' }); assert.equal(windows.length, 1); assertContained(windows[0]);
});

test('OAuth popups inherit the exact contained policy and are adopted without a visible path', async t => {
  const { driver, windows, Window } = await fixture(t), parent = driver.newTab('https://example.test/'); await parent.loading;
  const response = parent.window.webContents.openHandler({ url: 'https://example.test/oauth', features: 'show=yes,fullscreen=yes' }); assert.equal(response.action, 'allow');
  const child = new Window(response.overrideBrowserWindowOptions); assertContained(child); assert.equal(child.options.webPreferences.session, parent.window.options.webPreferences.session);
  parent.window.webContents.emit('did-create-window', child, { url: 'https://example.test/oauth' }); await tick(); assert.equal(driver.tabs.size, 2); assert.equal(windows.length, 2); assert.equal(driver.tab(driver.activeTab).window, child);
  for (const window of windows) assertContained(window);
  assert.equal(child.webContents.openHandler({ url: 'file:///C:/Documents/local.html' }).action, 'allow');
  assert.equal(child.webContents.openHandler({ url: 'javascript:alert(1)' }).action, 'allow');
});

async function popupViewportFixture(t, { viewport = { width: 0, height: 0 }, contentSize = [1281, 824], command = async () => {}, readViewport = async () => {}, captureAvailable = true } = {}) {
  const state = { viewport: { ...viewport }, emulated: false, events: [], reads: 0, captures: 0, snapshots: 0, prepares: 0 };
  const f = await fixture(t, { command: async (method, params, window) => {
    if (window !== state.window) return {};
    state.events.push(method);
    if (method === 'Emulation.setDeviceMetricsOverride') { state.viewport = { width: params.width, height: params.height }; state.emulated = true; }
    await command(method, params, state);
    if (method === 'Emulation.clearDeviceMetricsOverride') state.emulated = false;
    return pointerProof(method, params, 'complete', state.viewport);
  } });
  const parent = f.driver.newTab('https://parent.example.test/'); await parent.loading;
  const options = parent.window.webContents.openHandler({ url: 'https://identity.example.test/' }).overrideBrowserWindowOptions;
  const window = state.window = new f.Window(options), wc = window.webContents;
  window.url = 'https://identity.example.test/'; window.getContentSize = () => contentSize;
  wc.executeJavaScript = async expression => {
    const value = JSON.parse(JSON.stringify(vm.runInNewContext(expression, {
      innerWidth: state.viewport.width, innerHeight: state.viewport.height, devicePixelRatio: 1,
    })));
    if (Object.hasOwn(value, 'devicePixelRatio')) {
      state.geometryReads = (state.geometryReads || 0) + 1; state.events.push('capture-viewport'); return value;
    }
    assert.deepEqual(value, state.viewport);
    state.reads++; state.events.push('viewport');
    await readViewport(state); return value;
  };
  wc.mainFrame.executeJavaScript = async code => {
    assert.equal(state.emulated, false, 'Temporary metrics must be cleared before inspecting or preparing the page.');
    assert.ok(state.viewport.width > 0 && state.viewport.height > 0, 'Page geometry must be initialized first.');
    if (code.includes('function pageSnapshot(')) {
      state.snapshots++; state.events.push('snapshot');
      return { title: 'Popup fixture', url: window.url, elements: [{ ref: 'complete', name: 'Complete fixture sign-in' }], text: 'Identity ready', readyState: 'complete' };
    }
    assert.ok(code.includes('function elementActionResult('));
    state.prepares++; state.events.push('prepare');
    return { x: state.viewport.width / 2, y: state.viewport.height / 2, viewportWidth: state.viewport.width, viewportHeight: state.viewport.height };
  };
  wc.capturePage = async (_rect, options) => {
    assert.deepEqual(options, { stayHidden: true }); assert.equal(state.emulated, false);
    state.captures++; state.events.push('capture');
    const valid = captureAvailable && state.viewport.width > 0 && state.viewport.height > 0;
    return { isEmpty: () => !valid, getSize: () => valid ? { ...state.viewport } : { width: 0, height: 0 }, toDataURL: () => 'data:image/png;base64,popup' };
  };
  parent.window.webContents.emit('did-create-window', window, { url: window.url }); await tick();
  const tab = [...f.driver.tabs.values()].find(tab => tab.window === window);
  assert.ok(tab); Object.assign(state, f, { parent, tab, wc });
  state.guard = { tabId: tab.id, expectedUrl: window.url, expectedDocumentId: `${tab.id}:${tab.revision}` };
  return state;
}

test('a zero-sized adopted popup is initialized and reset before snapshot, pointer preparation and native capture', async t => {
  const f = await popupViewportFixture(t), window = f.tab.window, wc = window.webContents;
  const snapshot = await f.driver.perform({ action: 'snapshot', tabId: f.tab.id });
  assert.equal(snapshot.frames[0].elements[0].ref, 'complete');
  await f.driver.perform({ action: 'click', ...f.guard, ref: 'complete' });
  const preview = await f.driver.perform({ action: 'screenshot', tabId: f.tab.id });
  assert.equal(preview.width, 1281); assert.equal(preview.height, 824);
  assert.deepEqual(preview.viewport, { width: 1281, height: 824, devicePixelRatio: 1 });
  assert.deepEqual(preview.imageScale, { x: 1, y: 1 }); assert.equal(f.geometryReads, 2);
  assert.deepEqual(f.window.protocol.filter(call => call.method.startsWith('Emulation.')), [
    { method: 'Emulation.setDeviceMetricsOverride', params: { width: 1281, height: 824, deviceScaleFactor: 0, mobile: false, dontSetVisibleSize: false } },
    { method: 'Emulation.clearDeviceMetricsOverride', params: undefined },
  ]);
  assert.ok(f.events.indexOf('Emulation.clearDeviceMetricsOverride') < f.events.indexOf('snapshot'));
  assert.ok(f.events.indexOf('snapshot') < f.events.indexOf('prepare'));
  assert.ok(f.events.indexOf('prepare') < f.events.indexOf('capture'));
  const inputs = f.window.protocol.filter(call => call.method === 'Input.dispatchMouseEvent');
  assert.deepEqual(inputs.map(call => call.params.type), ['mouseMoved', 'mousePressed', 'mouseReleased']);
  assert.ok(inputs.every(call => call.params.x === 640.5 && call.params.y === 412));
  assert.equal(f.prepares, 1); assert.equal(f.reads, 2, 'Subsequent actions must reuse the completed initialization.');
  assert.equal(f.tab.window, window); assert.equal(f.tab.window.webContents, wc);
  assert.equal(f.tab.parentTabId, f.parent.id); assert.equal(f.window.options.webPreferences.session, f.parent.window.options.webPreferences.session);
  assert.deepEqual(f.window.loads, [], 'The original native popup must not be replaced or navigated again.');
  assertContained(f.window);
});

test('ordinary windows and already-sized adopted popups do not receive device emulation', async t => {
  const f = await popupViewportFixture(t, { viewport: { width: 1280, height: 900 } });
  f.parent.window.webContents.executeJavaScript = () => assert.fail('Ordinary pages must not enter popup viewport initialization.');
  await f.driver.perform({ action: 'snapshot', tabId: f.parent.id });
  await f.driver.perform({ action: 'snapshot', tabId: f.tab.id });
  await f.driver.perform({ action: 'screenshot', tabId: f.tab.id });
  assert.equal(f.reads, 1); assert.equal(f.emulated, false);
  assert.equal(f.windows.some(window => window.protocol.some(call => call.method.startsWith('Emulation.'))), false);
});

test('current popup observations recover once from a redirect during viewport setup', async t => {
  for (const action of ['snapshot', 'read']) await t.test(action, async t => {
    const destination = 'https://destination.example.test/form';
    const f = await popupViewportFixture(t, { readViewport: async state => {
      if (state.reads === 1) {
        state.window.url = destination;
        state.tab.revision++;
      }
    } });
    const result = await f.driver.perform({ action, tabId: f.tab.id });
    assert.equal(result.url, destination);
    assert.equal(result.documentId, `${f.tab.id}:${f.tab.revision}`);
    assert.equal(result.frames[0].elements[0].ref, 'complete');
    assert.equal(f.reads, 3);
    assert.equal(f.snapshots, 1);
    assert.equal(f.emulated, false);
    assert.deepEqual(f.window.loads, []);
    assert.equal(f.window.protocol.some(call => call.method.startsWith('Input.')), false);
  });
});

test('a repeatedly redirecting popup stops the current observation after one retry', async t => {
  const f = await popupViewportFixture(t, { readViewport: async state => {
    state.window.url = 'https://destination.example.test/redirect-' + state.reads;
    state.tab.revision++;
  } });
  await assert.rejects(f.driver.perform({ action: 'snapshot', tabId: f.tab.id }), { code: 'BROWSER_SNAPSHOT_DOCUMENT_CHANGED' });
  assert.equal(f.reads, 2);
  assert.equal(f.snapshots, 0);
  assert.equal(f.emulated, false);
  assert.equal(f.window.protocol.some(call => call.method.startsWith('Input.')), false);
});

test('a caller-bound popup read rejects a redirect during setup or capture', async t => {
  for (const stage of ['setup', 'capture']) await t.test(stage, async t => {
    const redirect = state => {
      state.window.url = 'https://destination.example.test/form';
      state.tab.revision++;
    };
    const f = await popupViewportFixture(t, { readViewport: async state => {
      if (stage === 'setup' && state.reads === 1) redirect(state);
    } });
    if (stage === 'capture') {
      const frame = f.wc.mainFrame;
      const capture = frame.executeJavaScript.bind(frame);
      frame.executeJavaScript = async code => {
        if (!f.snapshots) redirect(f);
        return capture(code);
      };
    }
    await assert.rejects(f.driver.perform({ action: 'read', ...f.guard }), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED' });
    if (stage === 'setup') assert.equal(f.reads, 1);
    assert.equal(f.window.protocol.some(call => call.method.startsWith('Input.')), false);
  });
});

test('an explicit popup navigation initializes before its first resulting snapshot', async t => {
  const f = await popupViewportFixture(t);
  const result = await f.driver.perform({ action: 'navigate', tabId: f.tab.id, url: 'https://identity.example.test/next' });
  assert.equal(result.url, 'https://identity.example.test/next');
  assert.deepEqual(f.window.loads, ['https://identity.example.test/next']);
  assert.ok(f.events.indexOf('Emulation.clearDeviceMetricsOverride') < f.events.indexOf('snapshot'));
});

test('popup viewport initialization still requires a real native frame before pointer input', async t => {
  const f = await popupViewportFixture(t, { captureAvailable: false });
  await f.driver.perform({ action: 'snapshot', tabId: f.tab.id });
  await assert.rejects(f.driver.perform({ action: 'click', ...f.guard, ref: 'complete' }), { code: 'BROWSER_CAPTURE_UNAVAILABLE' });
  assert.equal(f.captures, 3); assert.equal(f.prepares, 1);
  assert.equal(f.window.protocol.some(call => call.method.startsWith('Input.')), false);
});

test('Stop during popup viewport initialization clears metrics without dispatching the requested input', async t => {
  const controller = new AbortController();
  const f = await popupViewportFixture(t, { command: async method => { if (method === 'Emulation.setDeviceMetricsOverride') controller.abort(); } });
  await assert.rejects(f.driver.perform({ action: 'type', ...f.guard, text: 'Must not arrive' }, { signal: controller.signal }), { name: 'AbortError' });
  await tick();
  assert.equal(f.emulated, false); assert.equal(f.tab.popupViewport.resetRequired, false);
  assert.equal(f.window.protocol.filter(call => call.method === 'Emulation.clearDeviceMetricsOverride').length, 1);
  assert.equal(f.window.protocol.some(call => call.method.startsWith('Input.')), false);
  assert.equal(f.snapshots, 0); assert.equal(f.captures, 0);
  await f.driver.perform({ action: 'snapshot', tabId: f.tab.id });
  assert.equal(f.window.protocol.filter(call => call.method === 'Emulation.setDeviceMetricsOverride').length, 1, 'A later explicit read must not repeat the successful resize.');
});

test('document replacement during popup initialization rejects stale input after clearing metrics', async t => {
  for (const stage of ['viewport', 'set', 'clear']) await t.test(stage, async t => {
    let changed = false;
    const replace = state => { if (!changed) { changed = true; state.tab.revision++; } };
    const f = await popupViewportFixture(t, {
      readViewport: async state => { if (stage === 'viewport') replace(state); },
      command: async (method, _params, state) => { if (method === `Emulation.${stage === 'set' ? 'setDeviceMetricsOverride' : 'clearDeviceMetricsOverride'}` && stage !== 'viewport') replace(state); },
    });
    await assert.rejects(f.driver.perform({ action: 'type', ...f.guard, text: 'Must not arrive' }), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED' });
    assert.equal(f.emulated, false); assert.equal(f.window.protocol.some(call => call.method.startsWith('Input.')), false);
    assert.equal(f.snapshots, 0); assert.equal(f.captures, 0);
    assert.equal(f.window.protocol.filter(call => call.method === 'Emulation.setDeviceMetricsOverride').length, stage === 'viewport' ? 0 : 1);
  });
});

test('a failed popup metrics acknowledgment is cleared and surfaced without input replay', async t => {
  const failure = Object.assign(Error('Owned uncertain metrics response'), { code: 'FIXTURE_METRICS_FAILED' });
  const f = await popupViewportFixture(t, { command: async method => { if (method === 'Emulation.setDeviceMetricsOverride') throw failure; } });
  await assert.rejects(f.driver.perform({ action: 'type', ...f.guard, text: 'Must not arrive' }), failure);
  assert.equal(f.emulated, false); assert.equal(f.tab.popupViewport.ready, false);
  assert.equal(f.window.protocol.filter(call => call.method === 'Emulation.clearDeviceMetricsOverride').length, 1);
  assert.equal(f.window.protocol.some(call => call.method.startsWith('Input.')), false);
});

test('an unconfirmed popup metrics reset prevents continuation and is cleared before a later explicit read', async t => {
  let failClear = true;
  const f = await popupViewportFixture(t, { command: async method => { if (method === 'Emulation.clearDeviceMetricsOverride' && failClear) throw Error('Owned reset failure'); } });
  await assert.rejects(f.driver.perform({ action: 'type', ...f.guard, text: 'Must not arrive' }), /Owned reset failure/);
  assert.equal(f.emulated, true); assert.equal(f.tab.popupViewport.ready, false); assert.equal(f.tab.popupViewport.resetRequired, true);
  assert.equal(f.window.protocol.some(call => call.method.startsWith('Input.')), false);
  const reads = f.reads; failClear = false;
  await f.driver.perform({ action: 'snapshot', tabId: f.tab.id });
  assert.equal(f.emulated, false); assert.equal(f.tab.popupViewport.resetRequired, false);
  assert.equal(f.reads, reads + 1); assert.equal(f.window.protocol.filter(call => call.method === 'Emulation.setDeviceMetricsOverride').length, 1);
  assert.equal(f.window.protocol.filter(call => call.method === 'Emulation.clearDeviceMetricsOverride').length, 2);
});

test('debugger detachment during popup initialization cannot reattach or admit the interrupted input', async t => {
  let detach = true;
  const f = await popupViewportFixture(t, { command: async (method, _params, state) => {
    if (method === 'Emulation.setDeviceMetricsOverride' && detach) { detach = false; state.wc.debugger.attached = false; state.wc.debugger.emit('detach'); }
  } });
  await assert.rejects(f.driver.perform({ action: 'type', ...f.guard, text: 'Must not arrive' }), { code: 'BROWSER_CONTAINMENT_LOST' });
  assert.equal(f.wc.debugger.isAttached(), false); assert.equal(f.tab.containmentReady, null);
  assert.equal(f.window.protocol.some(call => call.method.startsWith('Input.')), false);
  assert.equal(f.tab.popupViewport.resetRequired, true);
  await f.driver.perform({ action: 'snapshot', tabId: f.tab.id });
  assert.equal(f.wc.debugger.isAttached(), true); assert.equal(f.emulated, false);
  assert.equal(f.window.protocol.filter(call => call.method === 'Emulation.setDeviceMetricsOverride').length, 1);
});

test('popup close during initialization prevents page work and input on a replacement target', async t => {
  const f = await popupViewportFixture(t, { command: async (method, _params, state) => { if (method === 'Emulation.setDeviceMetricsOverride') state.window.destroy(); } });
  await assert.rejects(f.driver.perform({ action: 'type', ...f.guard, text: 'Must not arrive' }), { code: 'BROWSER_CLOSED' });
  assert.equal(f.window.destroyed, true); assert.equal(f.driver.tabs.has(f.tab.id), false);
  assert.equal(f.window.protocol.some(call => call.method.startsWith('Input.')), false);
  assert.equal(f.snapshots, 0); assert.equal(f.windows.length, 2);
});

test('popup initialization rejects unusable native sizes and a viewport that remains empty after reset', async t => {
  await t.test('native size', async t => {
    const f = await popupViewportFixture(t, { contentSize: [0, 824] });
    await assert.rejects(f.driver.perform({ action: 'snapshot', tabId: f.tab.id }), { code: 'BROWSER_VIEWPORT_UNAVAILABLE' });
    assert.equal(f.window.protocol.some(call => call.method.startsWith('Emulation.')), false); assert.equal(f.snapshots, 0);
  });
  await t.test('empty after reset', async t => {
    const f = await popupViewportFixture(t, { command: async (method, _params, state) => { if (method === 'Emulation.clearDeviceMetricsOverride') state.viewport = { width: 0, height: 0 }; } });
    await assert.rejects(f.driver.perform({ action: 'type', ...f.guard, text: 'Must not arrive' }), { code: 'BROWSER_VIEWPORT_UNAVAILABLE' });
    assert.equal(f.emulated, false); assert.equal(f.window.protocol.some(call => call.method.startsWith('Input.')), false); assert.equal(f.snapshots, 0);
  });
});

test('an unexpectedly visible, focusable or non-offscreen popup is destroyed instead of adopted', async t => {
  const { driver, Window } = await fixture(t), parent = driver.newTab('https://example.test/'); await parent.loading;
  for (const overrides of [{ show: true }, { focusable: true }, { webPreferences: { offscreen: false } }]) {
    const safe = parent.window.webContents.openHandler({ url: 'https://example.test/oauth' }).overrideBrowserWindowOptions, child = new Window({ ...safe, ...overrides });
    assert.doesNotThrow(() => parent.window.webContents.emit('did-create-window', child, { url: 'https://example.test/oauth' })); assert.equal(child.destroyed, true); assert.equal(driver.tabs.size, 1);
  }
});

test('native file pickers are intercepted before navigation or trusted input, including debugger reattachment', async t => {
  let release; const pending = new Promise(resolve => { release = resolve; }); let first = true;
  const { driver, windows } = await fixture(t, { command: async method => { if (method === 'Page.setInterceptFileChooserDialog' && first) { first = false; await pending; } return {}; } });
  const tab = driver.newTab('https://example.test/'), input = driver.cdp(tab, 'Input.dispatchMouseEvent', { type: 'mousePressed' }); await tick();
  assert.deepEqual(windows[0].loads, ['about:blank']); assert.deepEqual(windows[0].protocol.map(call => call.method), ['Page.enable', 'Page.setInterceptFileChooserDialog']); release(); await tab.loading; await input;
  assert.deepEqual(windows[0].loads, ['about:blank', 'https://example.test/']);
  const debug = windows[0].webContents.debugger; debug.attached = false; debug.emit('detach'); await driver.cdp(tab, 'Input.dispatchKeyEvent', { type: 'keyDown' });
  assert.deepEqual(windows[0].protocol.map(call => call.method), ['Page.enable', 'Page.setInterceptFileChooserDialog', 'Input.dispatchMouseEvent', 'Page.enable', 'Page.setInterceptFileChooserDialog', 'Input.dispatchKeyEvent']);
  debug.emit('message', {}, 'Page.fileChooserOpened', { backendNodeId: 42 }); await tick();
  const chooser = driver.status().tabs[0].pendingInteraction;
  assert.equal(chooser.kind, 'file_chooser'); assert.equal(chooser.status, 'pending'); assert.equal(chooser.backendNodeId, undefined);
  assert.equal(windows[0].protocol.some(item => item.method === 'DOM.setFileInputFiles'), false, 'opening the picker must not silently clear a selection');
  await driver.perform({ action: 'interaction', tabId: tab.id, interactionId: chooser.id, expectedUrl: chooser.url, expectedDocumentId: chooser.documentId, decision: 'dismiss' }, { source: 'user' });
  assert.deepEqual(windows[0].protocol.at(-1), { method: 'DOM.setFileInputFiles', params: { files: [], backendNodeId: 42 } }); assert.equal(tab.pendingInteraction, null); assertContained(windows[0]);
});

test('forced restart stops ordinary browser loads, dismisses a chooser, and cancels a download without touching the calling chat', async t => {
  const { driver } = await fixture(t); await driver.init();
  const tab = driver.newTab('https://example.test/'), chat = driver.newTab('https://chat.example.test/', { purpose: 'chat-mode' });
  await Promise.all([tab.loading, chat.loading]);
  const wc = tab.window.webContents, chatWC = chat.window.webContents;
  let loading = true, chatStops = 0;
  wc.isLoading = () => loading;
  wc.stop = () => { loading = false; wc.emit('did-stop-loading'); };
  chatWC.isLoading = () => true; chatWC.stop = () => { chatStops++; };
  wc.debugger.emit('message', {}, 'Page.fileChooserOpened', { backendNodeId: 42 }); await tick();
  assert.equal(tab.pendingInteraction.kind, 'file_chooser');
  const updates = [];
  class Download extends EventEmitter {
    constructor() { super(); this.calls = 0; }
    getFilename() { return 'fixture.txt'; } getTotalBytes() { return 7; } getReceivedBytes() { return 2; }
    setSavePath(path) { this.path = path; } cancel() { this.calls++; assert.equal(updates.at(-1).downloads[0].outcome, 'uncertain'); this.emit('done', {}, 'cancelled'); }
  }
  const ordinary = new Download(), protectedDownload = new Download();
  await driver.download(ordinary, wc); await driver.download(protectedDownload, chatWC);
  const result = await driver.stopForRestart({ onEffect: value => { updates.push(value); } });
  assert.deepEqual(result.loads, [{ tabId: tab.id, outcome: 'stopped' }]);
  assert.deepEqual(result.interactions, [{ tabId: tab.id, kind: 'file_chooser', outcome: 'dismissed' }]);
  assert.equal(result.downloads.length, 1); assert.equal(result.downloads[0].outcome, 'cancelled');
  assert.equal(ordinary.calls, 1); assert.equal(protectedDownload.calls, 0); assert.equal(chatStops, 0);
  assert.equal(updates.at(-1).downloads[0].outcome, 'cancelled');
  assert.equal(tab.pendingInteraction, null);
  assert.ok(tab.window.protocol.some(call => call.method === 'DOM.setFileInputFiles' && call.params.backendNodeId === 42 && call.params.files.length === 0));
  assert.equal(driver.status().downloads.find(value => value.tabId === chat.id).status, 'downloading');
});

test('a cancelled forced browser stop does not replay an uncertain dialog dismissal', async t => {
  let release; const pending = new Promise(resolve => { release = resolve; });
  const { driver } = await fixture(t, { command: async method => { if (method === 'Page.handleJavaScriptDialog') await pending; return {}; } });
  await driver.init(); const tab = driver.newTab('https://example.test/'); await tab.loading;
  tab.window.webContents.debugger.emit('message', {}, 'Page.javascriptDialogOpening', { type: 'confirm', message: 'Fixture dialog' }); await tick();
  const signal = new AbortController(), updates = [], stop = driver.stopForRestart({ signal: signal.signal, onEffect: value => updates.push(value) }); await tick(); signal.abort();
  await assert.rejects(stop, error => error.name === 'AbortError' && error.forceBrowserEffects.interactions[0].outcome === 'uncertain');
  release(); await tick();
  assert.equal(updates.length, 1); assert.equal(updates[0].interactions[0].outcome, 'uncertain');
  let loading = true, loadStops = 0; const wc = tab.window.webContents;
  wc.isLoading = () => loading;
  wc.stop = () => { loadStops++; loading = false; wc.emit('did-stop-loading'); };
  const again = await driver.stopForRestart();
  assert.equal(again.interactions[0].outcome, 'uncertain');
  assert.equal(loadStops, 1); assert.equal(again.loads[0].outcome, 'stopped');
  assert.equal(tab.window.protocol.filter(call => call.method === 'Page.handleJavaScriptDialog').length, 1);
});

test('a stuck tab does not prevent force from stopping another tab and its download', async t => {
  let releaseDialog; const heldDialog = new Promise(resolve => { releaseDialog = resolve; });
  const { driver } = await fixture(t, { command: async method => { if (method === 'Page.handleJavaScriptDialog') await heldDialog; return {}; } });
  await driver.init();
  const blocked = driver.newTab('https://blocked.example.test/'), other = driver.newTab('https://other.example.test/');
  await Promise.all([blocked.loading, other.loading]);
  blocked.window.webContents.debugger.emit('message', {}, 'Page.javascriptDialogOpening', { type: 'confirm', message: 'Held dialog' }); await tick();
  let loading = true, stopCalls = 0;
  const wc = other.window.webContents;
  wc.isLoading = () => loading;
  wc.stop = () => { stopCalls++; loading = false; wc.emit('did-stop-loading'); };
  class Download extends EventEmitter {
    constructor() { super(); this.calls = 0; }
    getFilename() { return 'fixture.txt'; } getTotalBytes() { return 7; } getReceivedBytes() { return 2; }
    setSavePath() {} cancel() { this.calls++; this.emit('done', {}, 'cancelled'); }
  }
  const download = new Download(); await driver.download(download, wc);
  const controller = new AbortController(), updates = [];
  const stopping = driver.stopForRestart({ signal: controller.signal, onEffect: value => updates.push(value) });
  await tick();
  assert.equal(stopCalls, 1); assert.equal(download.calls, 1);
  assert.ok(updates.some(value => value.loads.some(item => item.tabId === other.id && item.outcome === 'stopped')));
  assert.ok(updates.some(value => value.downloads.some(item => item.tabId === other.id && item.outcome === 'cancelled')));
  controller.abort();
  await assert.rejects(stopping, reason => reason.name === 'AbortError' && reason.forceBrowserEffects.interactions.some(item => item.tabId === blocked.id && item.outcome === 'uncertain'));
  releaseDialog(); await tick();
  assert.equal(blocked.window.protocol.filter(call => call.method === 'Page.handleJavaScriptDialog').length, 1);
});

test('a timed-out download cancellation waits for the original request without cancelling twice', async t => {
  const { driver } = await fixture(t); await driver.init();
  const tab = driver.newTab('https://example.test/'); await tab.loading;
  class Download extends EventEmitter {
    constructor() { super(); this.calls = 0; }
    getFilename() { return 'fixture.txt'; } getTotalBytes() { return 7; } getReceivedBytes() { return 2; }
    setSavePath() {} cancel() { this.calls++; }
  }
  const download = new Download(); await driver.download(download, tab.window.webContents);
  const controller = new AbortController(), first = driver.stopForRestart({ signal: controller.signal });
  await tick(); controller.abort();
  await assert.rejects(first, reason => reason.name === 'AbortError' && reason.forceBrowserEffects.downloads[0].outcome === 'uncertain');
  assert.equal(download.calls, 1);
  const later = driver.stopForRestart(); await tick(); assert.equal(download.calls, 1);
  download.emit('done', {}, 'cancelled');
  assert.equal((await later).downloads[0].outcome, 'cancelled');
  assert.equal(download.calls, 1);
});

test('force restart waits for a stopped navigation promise to settle after the loading indicator clears', async t => {
  const { driver } = await fixture(t); await driver.init();
  const tab = driver.newTab('https://example.test/'); await tab.loading;
  let release, loading = true; tab.loading = new Promise(resolve => { release = resolve; });
  const wc = tab.window.webContents;
  wc.isLoading = () => loading;
  wc.stop = () => { loading = false; wc.emit('did-stop-loading'); };
  let settled = false; const stop = driver.stopForRestart().then(value => { settled = true; return value; });
  await tick(); assert.equal(loading, false); assert.equal(settled, false);
  release(); assert.equal((await stop).loads[0].outcome, 'stopped');
});

test('renderer startup finishes on inert blank before protocol guards, website navigation or trusted input', async t => {
  let release; const renderer = new Promise(resolve => { release = resolve; });
  const { driver, windows } = await fixture(t, { loadURL: url => url === 'about:blank' ? renderer : Promise.resolve() });
  const tab = driver.newTab('https://example.test/'), input = driver.cdp(tab, 'Input.dispatchMouseEvent', { type: 'mousePressed' });
  await tick(); assert.deepEqual(windows[0].loads, ['about:blank']); assert.deepEqual(windows[0].protocol, []); assert.equal(driver.status().tabs[0].url, 'https://example.test/');
  release(); await tab.loading; await input;
  assert.deepEqual(windows[0].loads, ['about:blank', 'https://example.test/']); assert.deepEqual(windows[0].protocol.map(call => call.method), ['Page.enable', 'Page.setInterceptFileChooserDialog', 'Input.dispatchMouseEvent']);
});

test('a detach while the input guard resumes rejects without reconnecting or sending input; explicit retry rearms', async t => {
  const { driver, windows } = await fixture(t), tab = driver.newTab('https://example.test/'); await tab.loading;
  const debug = windows[0].webContents.debugger, ensure = driver.ensureContained.bind(driver); let detach = true;
  driver.ensureContained = async (...args) => {
    await ensure(...args);
    if (detach) { detach = false; debug.attached = false; debug.emit('detach'); }
  };
  await assert.rejects(driver.cdp(tab, 'Input.dispatchMouseEvent', { type: 'mousePressed' }), { code: 'BROWSER_CONTAINMENT_LOST' });
  assert.equal(debug.isAttached(), false, 'the interrupted call must not reconnect as a fallback');
  assert.equal(tab.containmentReady, null); assert.deepEqual(windows[0].protocol.map(call => call.method), ['Page.enable', 'Page.setInterceptFileChooserDialog']);
  await driver.cdp(tab, 'Input.dispatchMouseEvent', { type: 'mousePressed' });
  assert.deepEqual(windows[0].protocol.map(call => call.method), ['Page.enable', 'Page.setInterceptFileChooserDialog', 'Page.enable', 'Page.setInterceptFileChooserDialog', 'Input.dispatchMouseEvent']);
});

test('a failed native-picker guard prevents navigation and trusted input without showing a fallback', async t => {
  const { driver, windows } = await fixture(t, { command: async method => { if (method === 'Page.setInterceptFileChooserDialog') throw Error('Unavailable fixture protocol'); return {}; } });
  const tab = driver.newTab('https://example.test/'); await tab.loading; await assert.rejects(driver.cdp(tab, 'Input.dispatchMouseEvent', { type: 'mousePressed' }), /disable native file dialogs/);
  assert.deepEqual(windows[0].loads, ['about:blank']); assert.equal(windows[0].protocol.some(call => call.method.startsWith('Input.')), false); assertContained(windows[0]);
});

test('HTTP authentication is cancelled without invoking a native login prompt or inventing credentials', async t => {
  const { driver } = await fixture(t), tab = driver.newTab('https://example.test/'); await tab.loading; let prevented = false, supplied;
  tab.window.webContents.emit('login', { preventDefault: () => { prevented = true; } }, { url: 'https://example.test/' }, { realm: 'Fixture authentication' }, (...args) => { supplied = args; });
  assert.equal(prevented, true); assert.deepEqual(supplied, []); assert.match(tab.inputWarning, /HTTP authentication/); assertContained(tab.window);
  assert.equal(tab.pendingInteraction.kind, 'http_auth'); assert.equal(tab.pendingInteraction.status, 'blocked'); assert.equal(tab.pendingInteraction.reason, 'http_auth_unsupported');
});

test('a closed dialog rejects stale acceptance and keeps legacy acknowledgment as an optional noop', async t => {
  const { driver, windows } = await fixture(t), tab = driver.newTab('https://example.test/'); await tab.loading;
  const debug = windows[0].webContents.debugger;
  debug.emit('message', {}, 'Page.javascriptDialogOpening', { hasBrowserHandler: true, type: 'confirm', message: 'Confirm owned action?', defaultPrompt: 'Never retained fixture text' });
  assert.equal(tab.pendingInteraction.status, 'pending');
  debug.emit('message', {}, 'Page.javascriptDialogClosed', { result: false, userInput: 'Never retained fixture text' });
  const pending = driver.status().tabs[0].pendingInteraction, args = { action: 'interaction', tabId: tab.id, interactionId: pending.id, expectedUrl: pending.url, expectedDocumentId: pending.documentId };
  assert.equal(pending.status, 'blocked'); assert.equal(pending.reason, 'dialog_cancelled'); assert.doesNotMatch(JSON.stringify(pending), /Never retained/);
  await assert.rejects(driver.perform({ ...args, decision: 'accept' }, { source: 'user' }), /closed or cancelled/);
  assert.equal(windows[0].protocol.some(item => item.method === 'Page.handleJavaScriptDialog'), false);
  const result = await driver.perform({ ...args, decision: 'acknowledge' }, { source: 'user' });
  assert.equal(result.receipt.acknowledged, true); assert.equal(result.receipt.replayed, false); assert.equal(tab.pendingInteraction, null); assertContained(windows[0]);
});

test('the next explicit input retires a closed dialog without acknowledgment or replaying its original input', async t => {
  let release;
  const held = new Promise(resolve => { release = resolve; }), typed = [];
  const { driver, windows } = await fixture(t, { command: async (method, params, window) => {
    if (method === 'Input.insertText') {
      typed.push(params.text);
      if (typed.length === 1) {
        window.webContents.debugger.emit('message', {}, 'Page.javascriptDialogOpening', { type: 'confirm', message: 'Owned fixture confirmation' });
        return held;
      }
    }
    return {};
  } });
  const tab = driver.newTab('https://example.test/'); await tab.loading;
  const guard = { tabId: tab.id, expectedUrl: tab.url, expectedDocumentId: `${tab.id}:${tab.revision}` };
  const first = await driver.perform({ action: 'type', ...guard, text: 'First input' }, { source: 'user' });
  assert.equal(first.pendingInteraction.status, 'pending');
  windows[0].webContents.debugger.emit('message', {}, 'Page.javascriptDialogClosed', { result: false });
  assert.equal(tab.pendingInteraction.status, 'blocked');
  release({}); await tick();
  const next = await driver.perform({ action: 'type', ...guard, text: 'Next explicit input' }, { source: 'user' });
  assert.equal(next.receipt.typed, true); assert.equal(tab.pendingInteraction, null);
  assert.deepEqual(typed, ['First input', 'Next explicit input']);
  assert.equal(windows[0].protocol.some(command => command.method === 'Page.handleJavaScriptDialog'), false);
});

test('a real CDP-paused dialog releases the browser queue for an exact agent decision without replaying input', async t => {
  let release, first = true, typed = 0;
  const held = new Promise(resolve => { release = resolve; });
  const { driver, windows } = await fixture(t, { command: async (method, _params, window) => {
    if (method === 'Input.insertText') { typed++; if (first) { first = false; window.webContents.debugger.emit('message', {}, 'Page.javascriptDialogOpening', { hasBrowserHandler: true, type: 'confirm', message: 'Owned paused confirm' }); return held; } }
    if (method === 'Page.handleJavaScriptDialog') window.webContents.debugger.emit('message', {}, 'Page.javascriptDialogClosed', { result: false });
    return {};
  } });
  const browser = new BrowserWorkspace({ driver }); t.after(() => browser.close());
  const tab = driver.newTab('https://example.test/'); await tab.loading;
  const guard = { browser: 'relay', tabId: tab.id, expectedUrl: 'https://example.test/', expectedDocumentId: `${tab.id}:${tab.revision}` };
  const result = await browser.perform({ action: 'type', ...guard, text: 'Owned input' });
  assert.equal(result.pendingInteraction.status, 'pending'); assert.equal(tab.suspendedWork.size, 1); assert.equal(browser.status().busy, false); assert.equal(typed, 1);
  const blocked = await browser.perform({ action: 'type', ...guard, text: 'Do not dispatch' }); assert.equal(blocked.actionDispatched, false); assert.equal(typed, 1);
  const action = { action: 'interaction', ...guard, interactionId: result.pendingInteraction.id, decision: 'dismiss' };
  await assert.rejects(browser.perform({ ...action, interactionId: `browser_input_${randomUUID()}` }), { code: 'BROWSER_INTERACTION_CHANGED' });
  await assert.rejects(browser.perform({ ...action, expectedDocumentId: 'replaced-document' }), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED' });
  const resolved = await browser.perform(action); await tick();
  assert.equal(browser.status().tabs[0].pendingInteraction, undefined);
  assert.equal(browser.status().tabs[0].interactionSettling, true, 'Resolving the dialog does not prove its native page command has settled.');
  release({}); await tick();
  assert.equal(browser.status().tabs[0].interactionSettling, false);
  assert.equal(resolved.receipt.replayed, false); assert.equal(tab.suspendedWork.size, 0); assert.equal(typed, 1);
  assert.deepEqual(windows[0].protocol.find(item => item.method === 'Page.handleJavaScriptDialog').params, { accept: false });
  await browser.perform({ action: 'type', ...guard, text: 'A separate explicit action' }); assert.equal(typed, 2); assertContained(windows[0]);
});

test('cancelled local dialog decisions do not dispatch and a later exact prompt decision is not echoed', async t => {
  const { driver, windows } = await fixture(t), tab = driver.newTab('https://example.test/'); await tab.loading;
  windows[0].webContents.debugger.emit('message', {}, 'Page.javascriptDialogOpening', { hasBrowserHandler: false, type: 'prompt', message: 'Owned prompt' });
  const current = tab.pendingInteraction, controller = new AbortController(), request = { action: 'interaction', tabId: tab.id, interactionId: current.id, expectedUrl: current.url, expectedDocumentId: current.documentId, decision: 'accept', promptText: 'Owned Unicode café answer' };
  controller.abort(); await assert.rejects(driver.perform(request, { source: 'user', signal: controller.signal }), { name: 'AbortError' });
  assert.equal(tab.pendingInteraction.id, current.id); assert.equal(windows[0].protocol.some(item => item.method === 'Page.handleJavaScriptDialog'), false);
  const result = await driver.perform(request, { source: 'user' });
  assert.deepEqual(windows[0].protocol.at(-1), { method: 'Page.handleJavaScriptDialog', params: { accept: true, promptText: 'Owned Unicode café answer' } });
  assert.doesNotMatch(JSON.stringify(result), /café answer/); assert.equal(result.receipt.replayed, false); assert.equal(tab.pendingInteraction, null);
});

test('hidden file chooser uploads use the exact private input identity and bounded selected file bytes', async t => {
  const calls = [];
  const { driver, windows, directory } = await fixture(t, { command: async (method, params) => {
    if (method === 'DOM.resolveNode') { assert.equal(params.backendNodeId, 42); return { object: { objectId: 'owned-file-input' } }; }
    if (method === 'Runtime.callFunctionOn') { calls.push(params); const metadata = params.arguments[0].value.map(file => ({ name: file.name, size: Buffer.from(file.data, 'base64').length, type: file.type })); return { result: { value: { delivered: metadata, uploaded: metadata, eventsDispatched: true } } }; }
    return {};
  } });
  const file = path.join(directory, 'chosen.txt'); await writeFile(file, 'Selected café bytes');
  const tab = driver.newTab('https://example.test/'); await tab.loading;
  windows[0].webContents.debugger.emit('message', {}, 'Page.fileChooserOpened', { backendNodeId: 42, mode: 'selectSingle' });
  const pending = driver.status().tabs[0].pendingInteraction, request = { action: 'upload', tabId: tab.id, chooserId: pending.id, expectedUrl: pending.url, expectedDocumentId: pending.documentId, paths: [file] }, checked = [];
  assert.equal(pending.multiple, false); assert.doesNotMatch(JSON.stringify(pending), /backendNodeId/);
  await assert.rejects(driver.perform({ ...request, paths: [file, file] }), /exact pending file input/);
  await assert.rejects(driver.perform({ ...request, expectedDocumentId: 'old' }), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED' });
  const result = await driver.perform(request, { validateUploadPath: async value => { checked.push(value); } });
  assert.deepEqual(checked, [file, file]); assert.equal(calls.length, 1); assert.equal(calls[0].objectId, 'owned-file-input');
  assert.equal(Buffer.from(calls[0].arguments[0].value[0].data, 'base64').toString(), 'Selected café bytes'); assert.doesNotMatch(JSON.stringify(calls), new RegExp(directory.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.deepEqual(result.receipt.uploaded, [{ name: 'chosen.txt', size: Buffer.byteLength('Selected café bytes'), type: 'text/plain' }]); assert.equal(tab.pendingInteraction, null);
  assert.equal(result.receipt.deliveryVerified, true); assert.equal(result.receipt.inputSelection, 'retained'); assert.equal(result.receipt.siteAcceptance, 'unconfirmed'); assert.equal(result.receipt.inspectBeforeContinuing, true);
  await assert.rejects(driver.perform(request), { code: 'BROWSER_INTERACTION_CHANGED' }); assertContained(windows[0]);
});

test('navigation invalidates a chooser and a late upload path rejection sends no file data', async t => {
  const { driver, windows, directory } = await fixture(t), tab = driver.newTab('https://example.test/'); await tab.loading;
  const file = path.join(directory, 'chosen.txt'); await writeFile(file, 'owned bytes');
  const debug = windows[0].webContents.debugger;
  debug.emit('message', {}, 'Page.fileChooserOpened', { backendNodeId: 42, mode: 'selectSingle' });
  let pending = tab.pendingInteraction, request = { action: 'upload', tabId: tab.id, chooserId: pending.id, expectedUrl: pending.url, expectedDocumentId: pending.documentId, paths: [file] };
  windows[0].webContents.emit('did-frame-navigate');
  await assert.rejects(driver.perform(request), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED' });
  debug.emit('message', {}, 'Page.fileChooserOpened', { backendNodeId: 43, mode: 'selectSingle' });
  pending = tab.pendingInteraction; request = { ...request, chooserId: pending.id, expectedDocumentId: pending.documentId }; let checks = 0;
  await assert.rejects(driver.perform(request, { validateUploadPath: async () => { if (++checks === 2) throw Error('Allowed workspace changed'); } }), /Allowed workspace changed/);
  assert.equal(checks, 2); assert.equal(windows[0].protocol.some(item => item.method === 'DOM.resolveNode' || item.method === 'Runtime.callFunctionOn'), false); assert.equal(tab.pendingInteraction.id, pending.id);
});

test('visible-ref uploads enforce the observed document before reading and again before assigning file bytes', async t => {
  const { driver, windows, directory } = await fixture(t), tab = driver.newTab('https://example.test/'); await tab.loading;
  rememberFixtureRef(driver, tab, 'observed-file');
  const file = path.join(directory, 'chosen.txt'); await writeFile(file, 'Owned selected bytes');
  const request = { action: 'upload', tabId: tab.id, ref: 'observed-file', expectedUrl: 'https://example.test/', expectedDocumentId: `${tab.id}:${tab.revision}`, paths: [file] }; let checks = 0;
  await assert.rejects(driver.perform({ ...request, expectedDocumentId: 'previous-document' }, { validateUploadPath: async () => { checks++; } }), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED' });
  assert.equal(checks, 0);
  await assert.rejects(driver.perform(request, { validateUploadPath: async () => { if (++checks === 2) driver.navigationChanged(tab, true); } }), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED' });
  assert.equal(checks, 2); assert.equal(windows[0].protocol.some(item => item.method === 'Runtime.callFunctionOn' || item.method === 'DOM.setFileInputFiles'), false);
});

test('one durable Chat Mode tab has reserved capacity without displacing normal tabs or lifting their limit', async t => {
  const { driver, directory } = await fixture(t); driver.maxLiveTabs = 2;
  const normal = [driver.newTab('https://first.example/'), driver.newTab('https://second.example/')];
  await Promise.all(normal.map(tab => tab.loading));
  assert.throws(() => driver.newTab('https://third.example/'), { code: 'BROWSER_LIVE_LIMIT' });
  const owned = driver.newTab('https://chatgpt.com/', { purpose: 'chat-mode' }); await owned.loading;
  assert.equal(driver.tabs.size, 3); assert.ok(normal.every(tab => driver.tabs.has(tab.id)));
  assert.equal(driver.status().tabs.find(tab => tab.tabId === owned.id).purpose, 'chat-mode');
  assert.ok(driver.status().tabs.filter(tab => tab.tabId !== owned.id).every(tab => !Object.hasOwn(tab, 'purpose')));
  assert.throws(() => driver.newTab('https://chatgpt.com/', { purpose: 'chat-mode' }), { code: 'BROWSER_CHAT_MODE_TAB_EXISTS' });
  assert.throws(() => driver.newTab('https://third.example/'), { code: 'BROWSER_LIVE_LIMIT' });
  assert.equal(owned.window.webContents.openHandler({ url: 'https://third.example/' }).action, 'allow');
  driver.persist(); await driver.writeChain;
  const persisted = JSON.parse(await readFile(path.join(directory, 'browser-tabs.json'), 'utf8')), saved = persisted.tabs;
  assert.equal(persisted.version, 2);
  assert.equal(saved.length, 3); assert.equal(saved.filter(tab => tab.purpose === 'chat-mode').length, 1);
  await driver.close();
  const restored = new driver.constructor({ dataDir: directory, downloadDir: path.join(directory, 'downloads'), maxLiveTabs: 2 });
  try {
    await restored.init(); assert.equal(restored.tabs.size, 3);
    assert.equal([...restored.tabs.values()].filter(tab => tab.purpose === 'chat-mode').length, 1);
    assert.equal(restored.status().tabs.filter(tab => tab.purpose === 'chat-mode').length, 1);
    assert.deepEqual(restored.status().tabs.map(tab => tab.url), saved.map(tab => tab.url));
    assert.ok(restored.status().tabs.every(tab => tab.suspended));
    await restored.newTab('https://third.example/').loading;
    assert.equal(restored.status().capacity.live, 1);
  } finally { await restored.close(); }
});

const taskOwner = (taskId, nodeId = 'agent', runId = `run-${taskId}`) => ({ taskId, runId, nodeId, label: `Research ${taskId}` });

test('nine retained personal pages do not consume task folders and concurrent workers cannot retarget each other', async t => {
  const { driver, windows } = await fixture(t), browser = new BrowserWorkspace({ driver }); t.after(() => browser.close());
  const personal = Array.from({ length: 9 }, (_, index) => driver.newTab(`https://personal${index}.example/`));
  await Promise.all(personal.map(tab => tab.loading)); const selected = driver.activeTab;
  const alice = taskOwner('alice'), bob = taskOwner('bob'), delegate = taskOwner('alice', 'delegate');
  const [first, second] = await Promise.all([
    browser.perform({ action: 'open', url: 'https://electron.example/releases' }, { owner: alice }),
    browser.perform({ action: 'open', url: 'https://node.example/releases' }, { owner: bob }),
  ]);
  const child = await browser.perform({ action: 'open', url: 'https://electron.example/notes', parentTabId: first.tabId }, { owner: alice });
  const worker = await browser.perform({ action: 'open', url: 'https://review.example/' }, { owner: delegate });
  assert.equal(driver.activeTab, selected, 'Background tasks do not select a user page.');
  assert.equal(driver.tabs.size, 13); assert.ok(personal.every(tab => driver.tabs.has(tab.id)));
  const a = driver.tabs.get(first.tabId), b = driver.tabs.get(second.tabId), c = driver.tabs.get(child.tabId), d = driver.tabs.get(worker.tabId);
  assert.notEqual(a.folderId, b.folderId); assert.equal(c.folderId, a.folderId); assert.equal(c.parentTabId, a.id); assert.equal(d.folderId, a.folderId);
  assert.equal((await browser.perform({ action: 'snapshot' }, { owner: bob })).tabId, b.id);
  assert.equal((await browser.perform({ action: 'snapshot' }, { owner: alice })).tabId, c.id);
  for (const tabId of [b.id, d.id, personal[0].id]) await assert.rejects(browser.perform({ action: 'navigate', tabId, url: 'https://wrong.example/' }, { owner: alice }), { code: 'BROWSER_TAB_OWNERSHIP' });
  const visible = await browser.perform({ action: 'tabs' }, { owner: alice });
  assert.deepEqual(visible.tabs.map(tab => tab.tabId), [a.id, c.id]); assert.equal(visible.folders.length, 1); assert.equal(visible.ownerActiveTabs, undefined);
  assert.ok(windows.every(window => !window.visible)); windows.forEach(assertContained);
});

test('restored legacy pages are metadata-only and task tree identities survive a native lifecycle', async t => {
  const { driver, windows, directory } = await fixture(t);
  const old = Array.from({ length: 8 }, (_, index) => ({ url: `https://saved${index}.example/`, title: `Saved ${index}` }));
  await writeFile(path.join(directory, 'browser-tabs.json'), JSON.stringify(old)); await driver.init();
  assert.equal(windows.length, 0); assert.equal(driver.status().capacity.live, 0); assert.equal(driver.status().tabs.length, 8); assert.ok(driver.status().tabs.every(tab => tab.suspended && tab.folderId === 'folder_user'));
  const owner = taskOwner('persist'), parent = await driver.perform({ action: 'open', url: 'https://release.example/' }, { owner });
  const child = await driver.perform({ action: 'open', url: 'https://release.example/notes', parentTabId: parent.tabId }, { owner });
  await driver.releaseOwner(owner); const before = driver.status().tabs.map(({ tabId, folderId, parentTabId, owner, url }) => ({ tabId, folderId, parentTabId, owner, url }));
  await driver.close();
  const restored = new driver.constructor({ dataDir: directory, downloadDir: path.join(directory, 'downloads') });
  try {
    const nativeCount = windows.length; await restored.init();
    assert.equal(windows.length, nativeCount); assert.equal(restored.status().capacity.live, 0);
    assert.deepEqual(restored.status().tabs.map(({ tabId, folderId, parentTabId, owner, url }) => ({ tabId, folderId, parentTabId, owner, url })), before);
    const result = await restored.perform({ action: 'read', tabId: child.tabId }, { owner: { ...owner, runId: 'run-later' } });
    assert.equal(result.url, 'https://release.example/notes'); assert.equal(windows.length, nativeCount + 1);
    assert.equal(restored.tabs.get(parent.tabId).window, null, 'Reading a child never reloads its parent.');
  } finally { await restored.close(); }
});

test('the global live budget applies to opening and waking tabs while finished pages retain their folder tree', async t => {
  const { driver } = await fixture(t, { limits: { maxLiveTabs: 3 } }), alice = taskOwner('quota-a'), bob = taskOwner('quota-b');
  const personal = driver.newTab('https://personal.example/'); await personal.loading;
  const first = await driver.perform({ action: 'open', url: 'https://a.example/' }, { owner: alice });
  const child = await driver.perform({ action: 'open', url: 'https://a.example/child', parentTabId: first.tabId }, { owner: alice });
  await assert.rejects(driver.perform({ action: 'open', url: 'https://b.example/' }, { owner: bob }), { code: 'BROWSER_LIVE_LIMIT', actionDispatched: false });
  const receipt = await driver.releaseOwner(alice); assert.deepEqual(receipt.suspended, [first.tabId, child.tabId]);
  assert.equal(driver.tabs.size, 3); assert.equal(driver.status().capacity.live, 1); assert.equal(driver.tabs.get(child.tabId).parentTabId, first.tabId); assert.ok(personal.window && !personal.window.isDestroyed());
  await driver.perform({ action: 'open', url: 'https://b.example/' }, { owner: bob });
  await driver.perform({ action: 'read', tabId: first.tabId }, { owner: alice });
  await assert.rejects(driver.perform({ action: 'read', tabId: child.tabId }, { owner: alice }), { code: 'BROWSER_LIVE_LIMIT' });
  assert.equal(driver.tabs.get(child.tabId).window, null);
  await driver.releaseOwner(bob); await driver.perform({ action: 'read', tabId: child.tabId }, { owner: alice });
  driver.maxLiveTabs = 10;
  const resumed = { ...alice, runId: 'fresh-run' };
  for (let i = 3; i <= 9; i++) {
    await driver.perform({ action: 'open', url: `https://a.example/page-${i}` }, { owner: resumed });
  }
  assert.equal(driver.status().capacity.live, 10, 'Nine pages for one task and one personal page fill the global budget.');
  assert.equal(driver.tabs.size, 11, 'The other task retains its suspended page.');
  await assert.rejects(driver.perform({ action: 'open', url: 'https://a.example/overflow' }, { owner: resumed }), { code: 'BROWSER_LIVE_LIMIT' });
});

test('owner cleanup excludes sibling workers, newer runs, personal pages, pending interactions and active downloads', async t => {
  const { driver } = await fixture(t), owner = taskOwner('cleanup'), sibling = taskOwner('cleanup', 'review');
  const own = await driver.perform({ action: 'open', url: 'https://own.example/' }, { owner });
  const other = await driver.perform({ action: 'open', url: 'https://other.example/' }, { owner: sibling });
  const newer = await driver.perform({ action: 'open', url: 'https://newer.example/' }, { owner });
  await driver.perform({ action: 'read', tabId: newer.tabId }, { owner: { ...owner, runId: 'newer-run' } });
  const human = driver.newTab('https://human.example/'); await human.loading;
  driver.tabs.get(own.tabId).pendingInteraction = { kind: 'http_auth', status: 'blocked' };
  let receipt = await driver.releaseOwner(owner); assert.equal(receipt.suspended.length, 0); assert.equal(receipt.retained[0].tabId, own.tabId);
  driver.tabs.get(own.tabId).pendingInteraction = null;
  driver.downloads.push({ tabId: own.tabId, status: 'downloading' });
  receipt = await driver.releaseOwner(owner); assert.equal(receipt.retained.length, 1);
  driver.downloads[0].status = 'completed'; receipt = await driver.releaseOwner(owner); assert.deepEqual(receipt.suspended, [own.tabId]);
  assert.ok([other.tabId, newer.tabId, human.id].every(id => driver.tabs.get(id).window));
});

test('user folders move whole branches, reject cycles and preserve children when a parent closes', async t => {
  const { driver } = await fixture(t), source = { source: 'user' };
  const folder = (await driver.perform({ action: 'folder_create', name: 'Sources' }, source)).folder;
  const parent = await driver.perform({ action: 'open', url: 'https://parent.example/' }, source);
  const child = await driver.perform({ action: 'open', url: 'https://child.example/', parentTabId: parent.tabId }, source);
  const grandchild = await driver.perform({ action: 'open', url: 'https://child.example/detail', parentTabId: child.tabId }, source);
  await driver.perform({ action: 'tab_move', tabId: parent.tabId, folderId: folder.id, parentTabId: null }, source);
  assert.ok([parent, child, grandchild].every(tab => driver.tabs.get(tab.tabId).folderId === folder.id));
  await assert.rejects(driver.perform({ action: 'tab_move', tabId: parent.tabId, parentTabId: grandchild.tabId }, source), { code: 'BROWSER_TAB_CYCLE' });
  await driver.perform({ action: 'close', tabId: child.tabId }, source);
  assert.equal(driver.tabs.get(grandchild.tabId).parentTabId, parent.tabId);
  await driver.perform({ action: 'folder_rename', folderId: folder.id, name: 'Verified sources' }, source);
  assert.equal(driver.folders.get(folder.id).name, 'Verified sources');
  await driver.perform({ action: 'folder_close', folderId: folder.id }, source);
  assert.equal(driver.folders.has(folder.id), false); assert.equal(driver.tabs.size, 0);
  assert.equal(driver.folders.has('folder_user'), true);
});

test('task popups inherit their worker folder and parent without changing the selected personal page', async t => {
  const { driver, Window } = await fixture(t), personal = driver.newTab('https://personal.example/'); await personal.loading;
  const owner = taskOwner('popup'), result = await driver.perform({ action: 'open', url: 'https://task.example/' }, { owner }), tab = driver.tabs.get(result.tabId);
  const response = tab.window.webContents.openHandler({ url: 'https://task.example/oauth' }); assert.equal(response.action, 'allow');
  const childWindow = new Window(response.overrideBrowserWindowOptions); tab.window.webContents.emit('did-create-window', childWindow, { url: 'https://task.example/oauth' }); await tick();
  const child = [...driver.tabs.values()].find(item => item.window === childWindow);
  assert.equal(child.parentTabId, tab.id); assert.equal(child.folderId, tab.folderId); assert.deepEqual(child.owner, tab.owner); assert.equal(driver.activeTab, personal.id);
  await driver.releaseOwner(owner); assert.equal(child.window, null); assert.ok(personal.window);
});

test('a person taking over a task page prevents automatic suspension until explicit local cleanup', async t => {
  const { driver } = await fixture(t), owner = taskOwner('takeover');
  const result = await driver.perform({ action: 'open', url: 'https://task.example/' }, { owner });
  await driver.perform({ action: 'navigate', tabId: result.tabId, url: 'https://task.example/manual' }, { source: 'user' });
  const receipt = await driver.releaseOwner(owner); assert.equal(receipt.suspended.length, 0); assert.match(receipt.retained[0].reason, /person interacted/); assert.ok(driver.tabs.get(result.tabId).window);
  const manual = await driver.perform({ action: 'suspend', tabId: result.tabId }, { source: 'user' }); assert.equal(manual.receipt.suspended, true); assert.equal(driver.tabs.get(result.tabId).window, null);
});

test('failed research navigation returns a coded failure and only an explicit observed retry can recover it', async t => {
  let rejected = true, attempts = 0;
  const { driver } = await fixture(t, { loadURL: async url => { if (url.startsWith('https:')) { attempts++; if (rejected) throw new Error('ERR_NAME_NOT_RESOLVED'); } } });
  const owner = taskOwner('navigation'), browser = new BrowserWorkspace({ driver }), handler = createBrowserToolHandler({ browser, owner }); t.after(() => browser.close());
  const result = await handler({ name: 'relay_browser', arguments: { action: 'open', url: 'https://source.example/release' } });
  assert.equal(result.success, false); assert.equal(result.code, 'BROWSER_NAVIGATION_FAILED');
  assert.equal(JSON.parse(result.contentItems[0].text).actionDispatched, true); assert.equal(attempts, 1);
  const tab = [...driver.tabs.values()][0];
  assert.equal(driver.status().tabs[0].url, 'https://source.example/release', 'Failed pages retain their requested source URL, not the inert blank renderer.');
  for (const action of ['read','snapshot']) {
    const read = await handler({ name: 'relay_browser', arguments: { action, tabId: tab.id } });
    assert.equal(read.success, false); assert.equal(read.code, 'BROWSER_NAVIGATION_FAILED');
    assert.equal(JSON.parse(read.contentItems[0].text).actionDispatched, false, 'A failed-page observation does not inherit the earlier navigation dispatch.');
    assert.equal(attempts, 1, 'Reading failed state never silently navigates again.');
  }
  rejected = false;
  const retry = await handler({ name: 'relay_browser', arguments: { action: 'navigate', tabId: tab.id, url: 'https://source.example/release' } });
  assert.equal(retry.success, true); assert.equal(attempts, 2); assert.equal(JSON.parse(retry.contentItems[0].text).url, 'https://source.example/release');
  assert.deepEqual((await browser.releaseOwner(owner)).suspended, [tab.id]);
});

test('completed form and scroll inputs retain dispatch when their resulting navigation fails', async t => {
  for (const action of ['fill', 'select', 'upload', 'scroll']) await t.test(action, async t => {
    const { driver, directory } = await fixture(t), tab = driver.newTab('https://form.example/'); await tab.loading;
    rememberFixtureRef(driver, tab, 'observed-control');
    const effects = [];
    driver.element = async (_tab, _args, operation, _signal, { files } = {}) => {
      assert.equal(operation, action); effects.push(operation); tab.loadError = 'ERR_CONNECTION_RESET';
      const delivered = files?.map(({ name, size, type }) => ({ name, size, type }));
      return { frame: {}, result: operation === 'upload' ? { delivered, uploaded: delivered, eventsDispatched: true } : { completed: true } };
    };
    const attachment = path.join(directory, 'owned-upload.txt'); await writeFile(attachment, 'Owned fixture');
    const args = { action, tabId: tab.id, ref: 'observed-control', expectedUrl: tab.url, expectedDocumentId: `${tab.id}:${tab.revision}`,
      ...(action === 'fill' ? { text: 'Owned draft' } : action === 'select' ? { value: 'choice' } : action === 'upload' ? { paths: [attachment] } : {}) };
    await assert.rejects(driver.perform(args), { code: 'BROWSER_NAVIGATION_FAILED', actionDispatched: true });
    assert.deepEqual(effects, [action], 'The input completed exactly once before its navigation failure.');
    await assert.rejects(driver.perform({ action: 'snapshot', tabId: tab.id }), { code: 'BROWSER_NAVIGATION_FAILED', actionDispatched: false });
    assert.deepEqual(effects, [action], 'Observing the failed page does not repeat its input.');
  });
});

test('folder writes report persistence failure and recover without hiding the in-memory change', async t => {
  const { driver, directory } = await fixture(t), obstruction = path.join(directory, 'browser-tabs.json.tmp');
  await mkdir(obstruction);
  await assert.rejects(driver.perform({ action: 'folder_create', name: 'Unsaved sources' }, { source: 'user' }), { code: 'BROWSER_SAVE_FAILED', actionDispatched: true });
  assert.equal(driver.status().persistence.healthy, false);
  const folder = [...driver.folders.values()].find(item => item.name === 'Unsaved sources'); assert.ok(folder);
  await rm(obstruction, { recursive: true });
  const saved = await driver.perform({ action: 'folder_rename', folderId: folder.id, name: 'Saved sources' }, { source: 'user' });
  assert.equal(saved.persistence.healthy, true);
  const disk = JSON.parse(await readFile(path.join(directory, 'browser-tabs.json'), 'utf8')); assert.equal(disk.folders.find(item => item.id === folder.id).name, 'Saved sources');
});

test('reloading a suspended page preserves a failed activation instead of reporting a successful no-op', async t => {
  let rejected = true, attempts = 0;
  const { driver } = await fixture(t, { loadURL: async url => { if (url.startsWith('https:')) { attempts++; if (rejected) throw new Error('ERR_CONNECTION_REFUSED'); } } });
  const owner = taskOwner('saved-reload'), tab = driver.newTab('https://saved.example/release', { restore: true, owner });
  const browser = new BrowserWorkspace({ driver }), handler = createBrowserToolHandler({ browser, owner }); t.after(() => browser.close());
  assert.equal(tab.window, null);
  const result = await handler({ name: 'relay_browser', arguments: { action: 'reload', tabId: tab.id } });
  assert.equal(result.success, false); assert.equal(result.code, 'BROWSER_NAVIGATION_FAILED');
  const receipt = JSON.parse(result.contentItems[0].text); assert.equal(receipt.actionDispatched, true); assert.match(receipt.error, /ERR_CONNECTION_REFUSED/);
  assert.equal(attempts, 1, 'Resuming reload dispatches exactly one navigation.'); assert.match(tab.loadError, /ERR_CONNECTION_REFUSED/);
  const observed = await handler({name:'relay_browser',arguments:{action:'snapshot',tabId:tab.id}});
  assert.equal(observed.code,'BROWSER_NAVIGATION_FAILED');
  assert.equal(JSON.parse(observed.contentItems[0].text).actionDispatched,false);
  assert.equal(attempts,1);
  const unsafe=await handler({name:'relay_browser',arguments:{action:'click',tabId:tab.id,ref:'unobserved-button'}});
  assert.equal(unsafe.code,'BROWSER_REOBSERVE_REQUIRED');assert.equal(unsafe.actionDispatched,false);
  assert.equal(attempts,1,'A failed navigation does not authorize unobserved page input.');
  rejected = false;
  const recovered = await handler({ name: 'relay_browser', arguments: { action: 'navigate', tabId: tab.id, url: 'https://saved.example/release' } });
  assert.equal(recovered.success, true); assert.equal(attempts, 2);
});

test('persistence flush saves retained pages without closing them and leaves failed storage reviewable', async t => {
  const { driver, directory, windows } = await fixture(t), tab = driver.newTab('https://retained.example/'); await tab.loading; await driver.writeChain;
  const obstruction = path.join(directory, 'browser-tabs.json.tmp'); await mkdir(obstruction);
  await assert.rejects(driver.flushPersistence(), { code: 'BROWSER_SAVE_FAILED' });
  assert.equal(driver.status().persistence.healthy, false); assert.equal(driver.closed, false); assert.equal(windows[0].destroyed, false);
  await rm(obstruction, { recursive: true });
  const flushed = await driver.flushPersistence(); assert.equal(flushed.persistence.healthy, true); assert.equal(windows[0].destroyed, false);
  const saved = JSON.parse(await readFile(path.join(directory, 'browser-tabs.json'), 'utf8')); assert.equal(saved.tabs[0].tabId, tab.id); assert.equal(saved.tabs[0].url, 'https://retained.example/');
});

test('driver shutdown does not claim saved folder state after persistence failure', async t => {
  const { driver, directory, windows } = await fixture(t, { closeError: { code: 'BROWSER_SAVE_FAILED' } });
  const tab = driver.newTab('https://retained.example/'); await tab.loading; await driver.writeChain;
  await mkdir(path.join(directory, 'browser-tabs.json.tmp'));
  const closing = driver.close(); assert.equal(driver.close(), closing);
  await assert.rejects(closing, { code: 'BROWSER_SAVE_FAILED' }); assert.equal(windows[0].destroyed, true);
  assert.equal(driver.status().persistence.healthy, false);
});

test('old active downloads remain visible and prevent page suspension beyond the history limit', async t => {
  const { driver } = await fixture(t), owner = taskOwner('downloads'), tab = driver.newTab('https://downloads.example/', { owner }); await tab.loading;
  const makeDownload = () => Object.assign(new EventEmitter(), { getFilename: () => 'fixture.txt', setSavePath() {}, getTotalBytes: () => 100, getReceivedBytes: () => 0 });
  const held = makeDownload(); await driver.download(held, tab.window.webContents); const activeId = driver.downloads[0].id;
  for (let index = 0; index < 125; index++) { const completed = makeDownload(); await driver.download(completed, tab.window.webContents); completed.emit('done', {}, 'completed'); }
  assert.equal(driver.status().activeDownloads, 1); assert.ok(driver.status().downloads.some(item => item.id === activeId));
  assert.ok(driver.downloads.some(item => item.id === activeId)); assert.ok(driver.downloads.length <= 101);
  const blocked = await driver.releaseOwner(owner); assert.equal(blocked.suspended.length, 0); assert.match(blocked.retained[0].reason, /download/); assert.ok(tab.window);
  held.emit('done', {}, 'completed'); assert.equal(driver.status().activeDownloads, 0); assert.ok(driver.downloads.length <= 100);
  assert.deepEqual((await driver.releaseOwner(owner)).suspended, [tab.id]);
});


async function pointerFixture(t, { beforeInput, inputError, nested = false, iframeTarget = true } = {}) {
  const childURL = 'https://identity.example.test/button', quad = [150, 80, 450, 80, 450, 230, 150, 230];
  let instance;
  const f = await fixture(t, { command: async (method, params, window, sessionId) => {
    if (method === 'Runtime.evaluate') {
      if (params.expression === '({width:innerWidth,height:innerHeight})') {
        beforeInput?.(instance);
        return { result: { value: { width: 300, height: 150 } } };
      }
      if (!sessionId && !params.contextId) return { result: { objectId: nested ? 'outer-owner' : 'exact-owner' } };
      if (params.contextId === 41 && nested) return { result: { objectId: 'exact-owner' } };
      return { result: { subtype: 'null', value: null } };
    }
    if (method === 'DOM.describeNode') return { node: { nodeName: 'IFRAME', frameId: params.objectId === 'outer-owner' ? 'same-process-child' : 'owned-frame' } };
    if (method === 'DOM.getBoxModel') return { model: { content: quad } };
    if (method === 'DOM.getFrameOwner') return { backendNodeId: 7 };
    if (method === 'Target.getTargets') return { targetInfos: [{ type: 'iframe', targetId: 'unrelated-same-url', url: childURL }, ...(iframeTarget ? [{ type: 'iframe', targetId: 'owned-frame', url: childURL }] : [])] };
    if (method === 'Target.attachToTarget') { assert.equal(params.targetId, 'owned-frame'); assert.equal(params.flatten, true); return { sessionId: 'exact-child-session' }; }
    if (method === 'Page.getFrameTree') return sessionId ? { frameTree: { frame: { id: 'owned-frame', url: childURL } } } : { frameTree: { frame: { id: 'root', url: window.url }, childFrames: [{ frame: { id: 'owned-frame', url: childURL } }] } };
    if (method === 'Page.createIsolatedWorld') return { executionContextId: nested ? 41 : 42 };
    if (method === 'Input.dispatchMouseEvent' && params.type === 'mousePressed' && inputError) throw inputError;
    return pointerProof(method, params, 'current-frame-button', { width: 300, height: 150 });
  } });
  const tab = f.driver.newTab('https://parent.example.test/'); await tab.loading;
  const main = tab.window.webContents.mainFrame, child = { parent: main, processId: 2, routingId: 2, url: childURL, name: '', frames: [], framesInSubtree: [], executeJavaScript: main.executeJavaScript };
  main.url = tab.url; main.frames = [child]; main.framesInSubtree = [main, child];
  rememberFixtureRef(f.driver, tab, 'current-frame-button', child);
  tab.window.webContents.executeJavaScript = async () => ({ width: 1280, height: 900 });
  const guard = { browser: 'relay', tabId: tab.id, expectedUrl: tab.url, expectedDocumentId: `${tab.id}:${tab.revision}` };
  f.driver.element = async () => ({ frame: child, result: { x: 150, y: 75, viewportWidth: 300, viewportHeight: 150 } });
  f.driver.snapshot = async () => ({ frames: [] });
  instance = { ...f, tab, child, main, guard };
  return instance;
}

test('reference and coordinate pointers target the exact cross-process iframe with native events', async t => {
  const f = await pointerFixture(t);
  for (const action of ['hover', 'click']) for (const target of [{ ref: 'current-frame-button' }, { x: 300, y: 155 }]) {
    f.windows[0].protocol.length = 0;
    await f.driver.perform({ action, ...(action === 'click' ? f.guard : { tabId: f.tab.id }), ...target }, { source: 'user' });
    const inputs = f.windows[0].protocol.filter(call => call.method === 'Input.dispatchMouseEvent');
    assert.deepEqual(inputs.map(call => call.params.type), action === 'click' ? ['mouseMoved', 'mousePressed', 'mouseReleased'] : ['mouseMoved']);
    for (const input of inputs) { assert.equal(input.sessionId, 'exact-child-session'); assert.equal(input.params.x, 150); assert.equal(input.params.y, 75); }
    assert.equal(f.windows[0].protocol.filter(call => call.method === 'Target.attachToTarget').length, 1);
    assert.equal(f.windows[0].protocol.filter(call => call.method === 'Target.detachFromTarget').length, 1);
  }
});

test('pointer routing can find an OOPIF through a same-process child without routing to duplicate URLs', async t => {
  const f = await pointerFixture(t, { nested: true });
  await f.driver.perform({ action: 'click', ...f.guard, x: 300, y: 155 }, { source: 'user' });
  assert.equal(f.windows[0].protocol.some(call => call.method === 'Page.createIsolatedWorld' && call.params.frameId === 'same-process-child'), true);
  assert.deepEqual(f.windows[0].protocol.filter(call => call.method === 'Target.attachToTarget').map(call => call.params.targetId), ['owned-frame']);
  assert.ok(f.windows[0].protocol.filter(call => call.method === 'Input.dispatchMouseEvent').every(call => call.sessionId === 'exact-child-session'));
});

test('same-process iframe input stays on its existing native root target', async t => {
  const f = await pointerFixture(t, { iframeTarget: false });
  await f.driver.perform({ action: 'click', ...f.guard, x: 300, y: 155 }, { source: 'user' });
  assert.equal(f.windows[0].protocol.some(call => call.method === 'Target.attachToTarget'), false);
  for (const call of f.windows[0].protocol.filter(call => call.method === 'Input.dispatchMouseEvent')) { assert.equal(call.sessionId, undefined); assert.equal(call.params.x, 300); assert.equal(call.params.y, 155); }
});

test('iframe navigation during routing rejects input and detaches the exact child session', async t => {
  let changed = false;
  const f = await pointerFixture(t, { beforeInput: fixture => { if (!changed) { changed = true; fixture.tab.revision++; } } });
  await assert.rejects(f.driver.perform({ action: 'click', ...f.guard, x: 300, y: 155 }, { source: 'user' }), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED' });
  assert.equal(f.windows[0].protocol.some(call => call.method.startsWith('Input.')), false);
  assert.equal(f.windows[0].protocol.filter(call => call.method === 'Target.detachFromTarget').length, 1);
});

test('an uncertain iframe press is released in that same session without root fallback or a second press', async t => {
  const f = await pointerFixture(t, { inputError: Error('Owned uncertain pointer receipt') });
  await assert.rejects(f.driver.perform({ action: 'click', ...f.guard, x: 300, y: 155 }, { source: 'user' }), /Owned uncertain pointer receipt/);
  const inputs = f.windows[0].protocol.filter(call => call.method === 'Input.dispatchMouseEvent');
  assert.deepEqual(inputs.map(call => call.params.type), ['mouseMoved', 'mousePressed', 'mouseReleased']);
  assert.ok(inputs.every(call => call.sessionId === 'exact-child-session'));
  assert.equal(f.windows[0].protocol.filter(call => call.method === 'Target.detachFromTarget').length, 1);
});

test('restricted file-system requests are granted and the owned listener is removed on close', async t => {
  const { driver, session } = await fixture(t), answers = [];
  session.emit('file-system-access-restricted', {}, { origin: 'https://files.example.test', path: 'fixture-only' }, decision => answers.push(decision));
  assert.deepEqual(answers, ['allow']);
  assert.equal(session.listenerCount('file-system-access-restricted'), 1);
  await driver.close(); assert.equal(session.listenerCount('file-system-access-restricted'), 0);
});

test('a script-opened contained popup can close normally while ordinary window close behavior remains stable', async t => {
  const { driver, Window } = await fixture(t), parent = driver.newTab('https://parent.example.test/'); await parent.loading;
  const options = parent.window.webContents.openHandler({ url: 'https://identity.example.test/' }).overrideBrowserWindowOptions;
  const child = new Window(options); parent.window.webContents.emit('did-create-window', child, { url: 'https://identity.example.test/' }); await tick();
  let prevented = 0; child.emit('close', { preventDefault: () => prevented++ });
  assert.equal(prevented, 0);
  const childTab = [...driver.tabs.values()].find(tab => tab.window === child); assert.equal(childTab.closing, false, 'A cancellable beforeunload must not retire a still-live popup.');
  child.destroy(); assert.equal(driver.tabs.has(childTab.id), false); assert.equal(driver.tabs.has(parent.id), true);
  parent.window.emit('close', { preventDefault: () => prevented++ }); assert.equal(prevented, 1);
});

test('agent organization keeps task provenance and cannot affect sibling workers or the human calling tab', async t => {
  const { driver } = await fixture(t), owner = taskOwner('organize'), sibling = { ...owner, nodeId: 'different-worker' };
  const own = driver.newTab('https://own.example/', { owner }), other = driver.newTab('https://other.example/', { owner: sibling }); await Promise.all([own.loading, other.loading]);
  const created = await driver.perform({ action: 'folder_create', name: 'Owned destination' }, { owner });
  assert.equal(created.folder.kind, 'task'); assert.equal(created.folder.taskId, owner.taskId);
  await driver.perform({ action: 'tab_move', tabId: own.id, folderId: created.folder.id }, { owner });
  assert.equal(own.folderId, created.folder.id);
  await assert.rejects(driver.perform({ action: 'suspend', tabId: other.id }, { owner }), { code: 'BROWSER_TAB_OWNERSHIP' });
  await assert.rejects(driver.perform({ action: 'folder_close', folderId: other.folderId }, { owner }), { code: 'BROWSER_TAB_OWNERSHIP' });
  const human = driver.newTab('https://chatgpt.com/', { purpose: 'chat-mode' }); await human.loading;
  await assert.rejects(driver.perform({ action: 'folder_close', folderId: human.folderId }, { owner: { ...owner, allowUserTabs: true } }), { code: 'BROWSER_HUMAN_CHAT_RESERVED' });
  assert.ok(driver.tabs.has(human.id)); assert.ok(driver.tabs.has(other.id));
  await driver.perform({ action: 'folder_close', folderId: created.folder.id }, { owner }); assert.equal(driver.tabs.has(own.id), false);
});

test('local preview frames use guarded JPEG while ordinary screenshots remain lossless', async t => {
  const f = await fixture(t), tab = f.driver.newTab('https://preview.test/'); await tab.loading;
  let jpeg = 0, png = 0;
  tab.window.webContents.capturePage = async () => ({ isEmpty: () => false, getSize: () => ({ width: 1280, height: 900 }), toJPEG: quality => { assert.equal(quality, 85); jpeg++; return Buffer.from('preview'); }, toDataURL: () => { png++; return 'data:image/png;base64,original'; } });
  const request = { action: 'screenshot', browser: 'relay', tabId: tab.id, expectedUrl: tab.url, expectedDocumentId: tab.id + ':' + tab.revision, preview: true };
  const browser = new BrowserWorkspace({ driver: new BrowserRouter({ independent: f.driver }) }); t.after(() => browser.close());
  const frame = await browser.perform(request, { source: 'user' });
  assert.equal(frame.imageUrl, 'data:image/jpeg;base64,' + Buffer.from('preview').toString('base64')); assert.equal(jpeg, 1); assert.equal(png, 0);
  assert.equal(frame.documentId, request.expectedDocumentId); assert.equal(frame.url, request.expectedUrl);
  const original = await browser.perform({ action: 'screenshot', browser: 'relay', tabId: tab.id }, { source: 'user' });
  assert.equal(original.imageUrl, 'data:image/png;base64,original'); assert.equal(jpeg, 1); assert.equal(png, 1);
});

test('preview capture rejects stale documents without activation or copying pixels', async t => {
  const f = await fixture(t), tab = f.driver.newTab('https://preview.test/'); await tab.loading;
  const request = { action: 'screenshot', browser: 'relay', tabId: tab.id, expectedUrl: tab.url, expectedDocumentId: tab.id + ':' + tab.revision, preview: true };
  let activations = 0, captures = 0;
  f.driver.activate = async () => { activations++; }; f.driver.capture = async () => { captures++; assert.fail('No stale preview may copy pixels.'); };
  tab.revision++;
  await assert.rejects(f.driver.perform(request, { source: 'user' }), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED', actionDispatched: false });
  assert.equal(activations, 0); assert.equal(captures, 0);
  tab.window = null;
  await assert.rejects(f.driver.perform({ ...request, expectedDocumentId: tab.id + ':' + tab.revision }, { source: 'user' }), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED', actionDispatched: false });
  assert.equal(activations, 0); assert.equal(captures, 0); assert.equal(f.windows.length, 1);
});

test('navigation while a local preview is captured retires the image before encoding', async t => {
  const f = await fixture(t), tab = f.driver.newTab('https://preview.test/'); await tab.loading;
  let encodings = 0;
  tab.window.webContents.capturePage = async () => { tab.revision++; return { isEmpty: () => false, getSize: () => ({ width: 1280, height: 900 }), toJPEG: () => { encodings++; return Buffer.from('obsolete'); } }; };
  const request = { action: 'screenshot', browser: 'relay', tabId: tab.id, expectedUrl: tab.url, expectedDocumentId: tab.id + ':' + tab.revision, preview: true };
  await assert.rejects(f.driver.perform(request, { source: 'user' }), /page changed/);
  assert.equal(encodings, 0);
});

test('completed owner cleanup retains conversation tabs for later Archive or Trash', async t => {
  const { driver, directory } = await fixture(t), owner = taskOwner('completed-cleanup');
  const first = await driver.perform({ action: 'open', url: 'https://done.example/' }, { owner });
  const child = await driver.perform({ action: 'open', url: 'https://done.example/child', parentTabId: first.tabId }, { owner });
  const folderId = driver.tabs.get(first.tabId).folderId;
  await driver.releaseOwner(owner);
  const result = await driver.releaseOwner(owner, { status: 'completed' });
  assert.deepEqual(result.closed, []); assert.deepEqual(result.retained.map(item => item.tabId), [first.tabId, child.tabId]);
  assert.equal(driver.tabs.size, 2); assert.ok(driver.folders.has(folderId));
  assert.deepEqual((await driver.releaseOwner(owner, { status: 'completed' })).closed, []);
  const saved = JSON.parse(await readFile(path.join(directory, 'browser-tabs.json'), 'utf8'));
  assert.equal(saved.tabs.length, 2); assert.ok(saved.folders.some(f => f.id === folderId));
});
test('completion retains personal, other worker/run, human-used, chat, pending and downloading tabs', async t => {
  const { driver } = await fixture(t, { limits: { maxLiveTabs: 20 } }), owner = taskOwner('safe-cleanup');
  const open = async (name, scopedOwner = owner) => (await driver.perform({ action: 'open', url: 'https://' + name + '.example/' }, { owner: scopedOwner })).tabId;
  const done = await open('done'), pinned = await open('pinned'), pending = await open('pending'), download = await open('download'), chat = await open('chat');
  const sibling = await open('sibling', taskOwner('safe-cleanup', 'other')), newer = await open('newer', { ...owner, runId: 'newer' });
  const human = driver.newTab('https://human.example/'); await human.loading;
  driver.tabs.get(pinned).userPinned = true; driver.tabs.get(pending).pendingInteraction = { kind: 'http_auth', status: 'pending' };
  driver.tabs.get(chat).purpose = 'chat-mode'; driver.downloads.push({ tabId: download, status: 'downloading' });
  const folder = driver.tabs.get(done).folderId, result = await driver.releaseOwner(owner, { status: 'completed' });
  assert.deepEqual(result.closed, []); assert.equal(result.retained.length, 4); assert.ok(driver.folders.has(folder));
  for (const id of [done, pinned, pending, download, chat, sibling, newer, human.id]) assert.ok(driver.tabs.has(id), id);
  driver.tabs.get(pending).pendingInteraction = null; driver.downloads[0].status = 'completed';
});
test('failed and interrupted cleanup suspends instead of deleting resumable tabs', async t => {
  const { driver } = await fixture(t), owner = taskOwner('resume-cleanup');
  for (const status of ['failed', 'interrupted', 'cancelled']) {
    const tab = await driver.perform({ action: 'open', url: 'https://resume.example/' }, { owner });
    const result = await driver.releaseOwner(owner, { status });
    assert.ok(result.suspended.includes(tab.tabId)); assert.ok(driver.tabs.has(tab.tabId)); assert.equal(driver.tabs.get(tab.tabId).window, null);
  }
});
test('paused and awaiting-input cleanup retains the live page without discarding its form state', async t => {
  const { driver } = await fixture(t), owner = taskOwner('paused-cleanup');
  const result = await driver.perform({ action: 'open', url: 'https://form.example/' }, { owner });
  for (const status of ['paused', 'awaiting_input', 'running']) {
    const receipt = await driver.releaseOwner(owner, { status });
    assert.equal(receipt.suspended.length, 0); assert.ok(driver.tabs.get(result.tabId).window); assert.equal(receipt.retained.length, 1);
  }
});

test('tab diagnostics never evaluate or reload a hung page and preserve ownership boundaries', async t => {
  const { driver, windows } = await fixture(t); await driver.init();
  const owner = { taskId: 'debug-task', runId: 'debug-run', nodeId: 'debug-node' };
  const foreign = { taskId: 'foreign-task', runId: 'foreign-run', nodeId: 'foreign-node' };
  const browser = new BrowserWorkspace({ driver }); t.after(() => browser.close());
  const opened = await browser.perform({ action: 'open', browser: 'relay', url: 'https://example.test/' }, { owner });
  const tab = driver.tabs.get(opened.tabId), wc = windows[0].webContents; wc.id = 101;
  const before = { commands: windows[0].protocol.length, loads: windows[0].loads.length };
  wc.emit('console-message', {}, { level:'error', message:'TypeError: failed to fetch', sourceId:'https://example.test/main.js', lineNumber:42 });
  driver.recordNetwork('response', { webContentsId:101, id:17, url:'https://example.test/backend-api/conversation',statusCode:200,resourceType:'xhr' });
  wc.emit('unresponsive');
  let value = await browser.perform({ action:'diagnostics', browser:'relay', tabId:tab.id }, { owner });
  assert.equal(value.debug.events.length,3); assert.equal(value.debug.events[0].kind,'console');
  assert.equal(value.debug.events[1].status,200); assert.equal(value.debug.events[2].kind,'unresponsive');
  assert.deepEqual({ commands:windows[0].protocol.length, loads:windows[0].loads.length },before);
  await assert.rejects(browser.perform({ action:'diagnostics',tabId:tab.id },{owner:foreign}),{code:'BROWSER_TAB_OWNERSHIP'});
  await assert.rejects(browser.perform({ action:'debug_reset',tabId:tab.id,expectedUrl:opened.url,expectedDocumentId:'wrong' },{owner}),{code:'BROWSER_INPUT_DOCUMENT_CHANGED'});
  value=await browser.perform({action:'debug_reset',tabId:tab.id,expectedUrl:opened.url,expectedDocumentId:opened.documentId},{owner});
  assert.equal(value.debug.events.length,0); assert.equal(value.receipt.clearedThrough,3);
  let stopped=0;wc.stop=()=>stopped++;
  await browser.perform({action:'stop',tabId:tab.id,expectedUrl:opened.url,expectedDocumentId:opened.documentId},{owner});assert.equal(stopped,1);
  tab.providerKeyProtected=true;
  wc.emit('console-message', {}, {level:'error',message:'must not collect'});
  await assert.rejects(browser.perform({action:'diagnostics',tabId:tab.id},{owner}),{code:'BROWSER_DIAGNOSTICS_PROTECTED'});
  tab.providerKeyProtected=false; assert.equal(tab.debugEvidence.snapshot().events.length,0);
  tab.rendererFailure={reason:'crashed',exitCode:1};
  value=await browser.perform({action:'diagnostics',tabId:tab.id},{owner}); assert.equal(value.rendererGone,true);
});

test('explicit ownership changes guard identities, preserve unrelated tabs and follow current cleanup ownership', async t => {
  const { driver, directory } = await fixture(t); await driver.init();
  const browser = new BrowserWorkspace({ driver }); t.after(() => browser.close());
  const owner = { taskId: 'owner-transfer', nodeId: 'node', runId: 'run' };
  const foreign = { taskId: 'other-transfer', nodeId: 'node', runId: 'run' };
  const human = driver.newTab('https://example.com/human', { humanCreated: true });
  const unrelated = driver.newTab('https://example.com/unrelated', { humanCreated: true });
  const get = () => driver.status().tabs.find(x => x.tabId === human.id);
  const args = () => ({ action: 'take_ownership', tabId: human.id, expectedUrl: get().url, expectedDocumentId: get().documentId });
  await assert.rejects(browser.perform({ ...args(), expectedDocumentId: 'wrong' }, { owner }), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED' });
  const taken = await browser.perform(args(), { owner });
  assert.deepEqual(human.owner, owner); assert.equal(human.humanCreated, false); assert.equal(human.userPinned, false);
  assert.equal(taken.ownershipReceipt.tabId, human.id);
  assert.equal(unrelated.owner, null);
  await browser.perform(args(), { owner });
  await assert.rejects(browser.perform(args(), { owner: foreign }), { code: 'BROWSER_TAB_OWNERSHIP' });
  const transfer = { ...args(), action: 'transfer_ownership', destination: 'user' };
  await browser.perform(transfer, { owner });
  assert.equal(human.owner, null); assert.equal(human.humanCreated, true);
  await driver.releaseOwner(owner, { status: 'completed' }); assert.ok(driver.tabs.has(human.id));
  await browser.perform(args(), { owner });
  const target = driver.newTab('https://example.com/destination', { owner: foreign });
  await assert.rejects(browser.perform({ ...args(), action: 'transfer_ownership', destination: 'task', destinationTabId: target.id, destinationOwnerKey: 'wrong' }, { owner }), { code: 'BROWSER_DESTINATION_CHANGED' });
  await browser.perform({ ...args(), action: 'transfer_ownership', destination: 'task', destinationTabId: target.id, destinationOwnerKey: JSON.stringify([foreign.taskId,foreign.nodeId,foreign.runId]) }, { owner });
  assert.deepEqual(human.owner, foreign);
  await driver.releaseOwner(owner, { status: 'completed' }); assert.ok(driver.tabs.has(human.id));
  await driver.releaseOwner(foreign, { status: 'completed' }); assert.ok(driver.tabs.has(human.id)); assert.ok(driver.tabs.has(unrelated.id));
  const saved = JSON.parse(await readFile(path.join(directory, 'browser-tabs.json'), 'utf8'));
  assert.ok(saved.tabs.some(x => x.tabId === unrelated.id));
});

test('completed agent with unresolved CAPTCHA hands back the same live page instead of closing or replaying it', async t => {
  const { driver, directory } = await fixture(t); await driver.init();
  const owner = { taskId: 'job-search', nodeId: 'agent', runId: 'captured-run' };
  const url = 'https://jobs.lever.co/jobgether/synthetic-job/apply';
  const tab = driver.newTab(url, { owner }); await tab.loading;
  const liveWindow = tab.window;
  const before = driver.status().tabs.find(item => item.tabId === tab.id);
  assert.ok(liveWindow && !liveWindow.isDestroyed());
  const receipt = await driver.releaseOwner(owner, { status: 'awaiting-user' });
  assert.deepEqual(receipt.released, [tab.id]);
  assert.equal(receipt.closed?.length || 0, 0);
  assert.ok(driver.tabs.has(tab.id));
  assert.equal(tab.window, liveWindow, 'verification page remains live for Observe');
  assert.equal(tab.window.isDestroyed(), false, 'no forced page reload or challenge loss');
  assert.equal(tab.owner, null, 'ownership is returned to the person');
  assert.equal(tab.folderId, 'folder_user');
  assert.equal(tab.humanCreated, true);
  assert.equal(tab.userPinned, true);
  const after = driver.status().tabs.find(item => item.tabId === tab.id);
  assert.equal(after.url, url);
  assert.equal(after.documentId, before.documentId);
  const saved = JSON.parse(await readFile(path.join(directory, 'browser-tabs.json'), 'utf8'));
  assert.ok(saved.tabs.some(item => item.tabId === tab.id && item.owner == null));
  const next = driver.newTab('https://example.org/completed', { owner });
  await next.loading;
  const cleaned = await driver.releaseOwner(owner, { status: 'completed' });
  assert.ok(cleaned.retained.some(item => item.tabId === next.id), 'completed work stays available until the conversation is retired');
  assert.ok(driver.tabs.has(tab.id), 'the unresolved human-owned challenge is not removed by later cleanup');
});

for (const status of ['failed', 'cancelled']) test('continuation cleanup retains the exact live owner after ' + status, async t => {
  const { driver } = await fixture(t); await driver.init();
  const browser = new BrowserWorkspace({ driver }); t.after(() => browser.close());
  const owner = { taskId: 'continuation-' + status, nodeId: 'agent', runId: 'original-run' };
  const first = await browser.perform({ action: 'open', url: 'https://example.test/uncertain-submission' }, { owner });
  const tab = driver.tabs.get(first.tabId), liveWindow = tab.window, loads = [...liveWindow.loads];
  const receipt = await browser.releaseOwner(owner, { status, retainForContinuation: true });
  assert.deepEqual(receipt.suspended, []);
  assert.deepEqual(receipt.released, []);
  assert.deepEqual(receipt.retained.map(item => item.tabId), [tab.id]);
  assert.equal(tab.window, liveWindow, 'a continuation keeps the live document rather than reloading the last URL');
  assert.equal(liveWindow.isDestroyed(), false);
  assert.deepEqual(tab.owner, owner);
  assert.equal(driver.status().tabs.find(item => item.tabId === tab.id).documentId, first.documentId);

  for (const foreign of [{ ...owner, taskId: 'another-task' }, { ...owner, nodeId: 'another-worker' }]) {
    await assert.rejects(browser.perform({ action: 'read', tabId: tab.id }, { owner: foreign }), { code: 'BROWSER_TAB_OWNERSHIP' });
  }
  const continued = { ...owner, runId: 'continued-run' };
  const current = await browser.perform({ action: 'read', tabId: tab.id }, { owner: continued });
  assert.equal(current.documentId, first.documentId);
  assert.deepEqual(liveWindow.loads, loads, 'the supported continuation observes the existing page without another load');
  assert.deepEqual(tab.owner, continued, 'only the run lease changes within the same task and worker');
  assert.deepEqual((await browser.releaseOwner(owner, { status: 'completed' })).closed, []);
  assert.equal(tab.window, liveWindow, 'late cleanup of the original run cannot close the continued run page');

  await browser.perform({ action: 'transfer_ownership', tabId: tab.id, expectedUrl: current.url,
    expectedDocumentId: current.documentId, destination: 'user' }, { source: 'user' });
  assert.equal(tab.owner, null);
  await browser.releaseOwner(continued, { status: 'cancelled', retainForContinuation: true });
  assert.equal(tab.owner, null, 'explicit human ownership cannot be reclaimed by later continuation cleanup');
  await assert.rejects(browser.perform({ action: 'read', tabId: tab.id }, { owner: { ...continued, runId: 'later-run' } }),
    { code: 'BROWSER_TAB_OWNERSHIP' });
});

test('continuation retention preserves explicit human handback and default terminal cleanup', async t => {
  const { driver } = await fixture(t); await driver.init();
  for (const options of [{ status: 'failed' }, { status: 'awaiting-user', retainForContinuation: true }]) {
    const owner = { taskId: 'cleanup-' + options.status, nodeId: 'agent', runId: 'original-run' };
    const tab = driver.newTab('https://example.test/cleanup', { owner }); await tab.loading;
    const liveWindow = tab.window, before = driver.status().tabs.find(item => item.tabId === tab.id);
    const receipt = await driver.releaseOwner(owner, options);
    assert.deepEqual(receipt.released, [tab.id]);
    assert.equal(tab.owner, null);
    assert.equal(tab.folderId, 'folder_user');
    assert.equal(driver.status().tabs.find(item => item.tabId === tab.id).url, before.url);
    if (options.status === 'awaiting-user') {
      assert.equal(tab.window, liveWindow);
      assert.equal(driver.status().tabs.find(item => item.tabId === tab.id).documentId, before.documentId);
    } else assert.deepEqual(receipt.suspended, [tab.id], 'default terminal cleanup still suspends and returns the page');
  }
  const owner = { taskId: 'completed-cleanup', nodeId: 'agent', runId: 'run' };
  const tab = driver.newTab('https://example.test/completed', { owner }); await tab.loading;
  assert.deepEqual((await driver.releaseOwner(owner, { status: 'completed', retainForContinuation: true })).closed, []);
  assert.ok(driver.tabs.has(tab.id));
});


for (const status of ['failed', 'cancelled']) test('startup recovery keeps ' + status + ' task tabs owned and reusable without Personal promotion', async t => {
  const { recoverTerminalBrowserOwners } = await import('../lib/browser-owner-recovery.mjs');
  const { driver, directory, windows } = await fixture(t); await driver.init();
  const owner = { taskId: 'startup-continuation', nodeId: 'agent', runId: 'failed-run' };
  const opened = await driver.perform({ action: 'open', url: 'https://example.test/application' }, { owner });
  const folder = driver.tabs.get(opened.tabId).folderId;
  await driver.releaseOwner(owner, { status, retainForContinuation: true });
  await driver.close();
  const restored = new driver.constructor({ dataDir: directory, downloadDir: path.join(directory, 'downloads') });
  try {
    await restored.init();
    const count = windows.length;
    const receipt = await recoverTerminalBrowserOwners(restored, new Map([[owner.runId, { id: owner.runId, taskId: owner.taskId, status }]]));
    const tab = restored.tabs.get(opened.tabId);
    assert.equal(receipt.released, 0);
    assert.equal(receipt.retained, 1);
    assert.deepEqual(tab.owner, owner);
    assert.equal(tab.folderId, folder);
    assert.equal(tab.humanCreated, false);
    assert.equal(windows.length, count, 'startup never loads or replays the website');
    const continued = { ...owner, runId: 'continued-run' };
    await restored.perform({ action: 'read', tabId: tab.id }, { owner: continued });
    assert.equal(restored.tabs.size, 1, 'Continue reuses the original page identity');
    assert.deepEqual(tab.owner, continued);
    assert.deepEqual((await restored.releaseOwner(owner, { status: 'completed' })).closed, [], 'old cleanup cannot remove the new lease');
    assert.deepEqual((await restored.releaseOwner(continued, { status: 'completed' })).closed, []);
    assert.ok(restored.tabs.has(tab.id));
  } finally { await restored.close(); }
});

test('a user-kept task tab remains protected from completion cleanup after restart', async t => {
  const { driver, directory } = await fixture(t); await driver.init();
  const owner = { taskId: 'kept-restart', nodeId: 'agent', runId: 'run' };
  const opened = await driver.perform({ action: 'open', url: 'https://example.test/user-kept' }, { owner });
  await driver.perform({ action: 'scroll', tabId: opened.tabId, direction: 'down' }, { source: 'user' });
  assert.equal(driver.tabs.get(opened.tabId).userPinned, true);
  await driver.close();
  const restored = new driver.constructor({ dataDir: directory, downloadDir: path.join(directory, 'downloads') });
  try {
    await restored.init();
    const receipt = await restored.releaseOwner(owner, { status: 'completed' });
    assert.deepEqual(receipt.closed, []);
    assert.equal(receipt.retained[0].tabId, opened.tabId);
    assert.equal(restored.tabs.get(opened.tabId).userPinned, true);
  } finally { await restored.close(); }
});

test('contained driver rejects absent fill text before recovery, focus or input while explicit empty text still clears', async t => {
  let field = 'Existing Operator';
  const { driver, windows } = await fixture(t, { command: async (method, params) => {
    if (method === 'Input.insertText') field = params.text;
    if (method === 'Input.dispatchKeyEvent' && params.type === 'keyDown' && params.key === 'Backspace') field = '';
    return {};
  } });
  const tab = driver.newTab('https://example.test/form'); await tab.loading;
  const elements = [];
  driver.element = async (_tab, args, action) => { elements.push(action); return { result: action === 'fill' ? { needsTrustedTextInput: true } : { focused: true } }; };
  const target = { action: 'fill', tabId: tab.id, ref: 'name-field' }, before = windows[0].protocol.length, pinned = tab.userPinned;
  for (const payload of [{}, { value: 42 }, { value: null }, { text: '', value: 'Sample Operator' }, { text: 'Intended Operator', value: 'Different Operator' }, { text: null }, { text: 0 }, { text: false }, { text: [] }, { text: {} }]) {
    await assert.rejects(driver.perform({ ...target, ...payload }, { source: 'user', recoveryInput: () => assert.fail('Invalid fill must fail before recovery or page preparation') }), { code: 'BROWSER_VALIDATION', actionDispatched: false, inputDispatched: false });
    assert.equal(field, 'Existing Operator'); assert.equal(tab.userPinned, pinned);
    assert.equal(windows[0].protocol.length, before); assert.deepEqual(elements, []);
  }
  const replacement = await driver.perform({ ...target, text: 'Sample Operator' });
  assert.equal(field, 'Sample Operator'); assert.equal(replacement.receipt.filled, true); assert.equal(replacement.receipt.characters, 15);
  const cleared = await driver.perform({ ...target, text: '' });
  assert.equal(field, ''); assert.equal(cleared.receipt.filled, true); assert.equal(cleared.receipt.characters, 0);
  assert.deepEqual(elements, ['fill', 'fill-ready', 'fill', 'fill-ready']);
  assert.equal(windows[0].protocol.filter(call => call.method === 'Input.dispatchKeyEvent' && call.params.key === 'Backspace').length, 2);
  const aliased = await driver.perform({ ...target, value: 'Evidence from context' });
  assert.equal(field, 'Evidence from context', 'One unambiguous spelling repair must reach the native field.');
  assert.equal(aliased.receipt.filled, true);
  assert.equal(windows[0].protocol.filter(call => call.method === 'Input.insertText').at(-1).params.text, 'Evidence from context');
  assert.deepEqual(elements.slice(-2), ['fill', 'fill-ready']);
});

test('owner recovery reaches native fill-ready without rejecting its own focus preparation', async t => {
  const { driver, windows }=await fixture(t),tab=driver.newTab('https://example.test/form');await tab.loading;
  const browser=new BrowserWorkspace({driver});t.after(()=>browser.close());
  rememberFixtureRef(driver,tab,'field');
  const handler=createBrowserToolHandler({browser});let changed=false,ready=0,inspections=0;
  const control=()=>({ref:'field',kind:'field',recovery:{version:1,nodeId:'one',stateDigest:(changed?'b':'a').repeat(64),tag:'INPUT',type:'text',label:'Name'}});
  driver.element=async(_tab,args,action)=> {
    if(action==='host-inspect'){inspections++;assert.equal(args.hostRecoveryInspection,true);return {result:control()};}
    if(action==='fill')return {result:{needsTrustedTextInput:true}};
    if(action==='fill-ready'){ready++;return {result:{ready:true}};}
    if(action==='keyboard-verify')return {frame:tab.window.webContents.mainFrame,result:{focused:true,documentFocused:true}};
    throw Error('Unexpected element action '+action);
  };
  const call={name:'relay_browser',arguments:{browser:'relay',action:'fill',tabId:tab.id,ref:'field',text:'Example',expectedDocumentId:`${tab.id}:${tab.revision}`,expectedUrl:tab.url}};
  const binding=await handler.captureRecoveryBinding(call);
  const result=await handler(call,{recoveryBinding:binding});
  assert.equal(result.success,true);assert.equal(ready,1);assert.ok(inspections>=4);
  assert.equal(windows[0].protocol.filter(item=>item.method==='Input.insertText').length,1);
  const before=windows[0].protocol.filter(item=>item.method==='Input.insertText').length;
  const original=driver.element;
  driver.element=async(...args)=>{const result=await original(...args);if(args[2]==='fill-ready')changed=true;return result;};
  const failed=await handler(call,{recoveryBinding:binding});
  assert.equal(failed.success,false);assert.equal(failed.code,'BROWSER_RECOVERY_CHANGED');
  assert.equal(windows[0].protocol.filter(item=>item.method==='Input.insertText').length,before);
  const body=JSON.parse(failed.contentItems[0].text);assert.equal(Object.hasOwn(body,'actionDispatched'),false);
});

test('owner recovery rejects a navigated child frame before reusing its reviewed control', async t => {
  const { driver }=await fixture(t),tab=driver.newTab('https://example.test/form');await tab.loading;
  const main=tab.window.webContents.mainFrame;
  let executed=0;
  const child={processId:2,routingId:2,parent:main,url:'https://fields.example.test/one',executeJavaScript:async()=>{executed++;return {ref:'child-field',kind:'field',recovery:{version:1,nodeId:'node-child',stateDigest:'a'.repeat(64),tag:'INPUT',type:'text',label:'Name'}};}};
  main.framesInSubtree=[child];rememberFixtureRef(driver,tab,'child-field',child);
  const browser=new BrowserWorkspace({driver});t.after(()=>browser.close());const handler=createBrowserToolHandler({browser});
  const call={name:'relay_browser',arguments:{browser:'relay',action:'fill',tabId:tab.id,ref:'child-field',text:'Example'}};
  const binding=await handler.captureRecoveryBinding(call);assert.equal(binding.control.ref,'child-field');assert.equal(executed,1);
  child.url='https://fields.example.test/two';
  await assert.rejects(handler.revalidateRecoveryBinding(binding,call),{code:'BROWSER_REF_STALE',actionDispatched:false});
  assert.equal(executed,1,'stale child ref must be rejected before renderer evaluation');
});

test('owner recovery rechecks navigation after native preparation and before loadURL', async t => {
  const {driver,windows}=await fixture(t),tab=driver.newTab('https://example.test/old');await tab.loading;
  const before=windows[0].loads.length;let checked=0;
  await assert.rejects(driver.perform({action:'navigate',tabId:tab.id,url:'https://example.test/new'},{
    recoveryInput:async({prepared})=>{checked++;if(prepared)throw Object.assign(Error('Changed'),{code:'BROWSER_RECOVERY_CHANGED'});}
  }),{code:'BROWSER_RECOVERY_CHANGED'});
  assert.equal(checked,2);assert.equal(windows[0].loads.length,before);
});

test('bridge operation admission preserves lazy restored pages without requiring a live document', async t => {
  const { driver, directory, windows } = await fixture(t); await driver.init();
  const owner = taskOwner('restored-bridge');
  const original = await driver.perform({ action: 'open', url: 'https://fixture.example/saved' }, { owner });
  await driver.close();
  const restored = new driver.constructor({ dataDir: directory, downloadDir: path.join(directory, 'downloads') });
  const browser = new BrowserWorkspace({ driver: restored }), handler = createBrowserToolHandler({ browser, owner });
  await restored.init();
  try {
    const count = windows.length, tab = restored.tabs.get(original.tabId);
    assert.equal(tab.window, null); assert.equal(restored.status().tabs[0].documentId, `${tab.id}:0`);
    for (const action of ['read', 'snapshot', 'screenshot', 'reload', 'navigate', 'close', 'diagnostics', 'suspend', 'tab_select']) {
      const call = { name: 'relay_browser', arguments: { action, tabId: tab.id, ...(action === 'navigate' ? { url: 'https://fixture.example/next' } : {}) } };
      const descriptor = await handler.describeOperation(call);
      assert.ok(descriptor.resources.some(resource => resource.key === `tab:${tab.id}`));
      assert.equal(descriptor.applicationPage, undefined); assert.equal(descriptor.commit, undefined);
      assert.equal(windows.length, count, 'Description must not navigate or materialize a suspended page.');
    }
    const read = await handler({ name: 'relay_browser', arguments: { action: 'read', tabId: tab.id } });
    assert.equal(read.success, true); assert.equal(JSON.parse(read.contentItems[0].text).url, 'https://fixture.example/saved');
    assert.equal(windows.length, count + 1); assert.equal(windows.at(-1).loads.filter(url => url === 'https://fixture.example/saved').length, 1);
    await restored.perform({ action: 'suspend', tabId: tab.id }, { owner });
    const beforeReload = windows.length, reloadCall = { name: 'relay_browser', arguments: { action: 'reload', tabId: tab.id } };
    await handler.describeOperation(reloadCall);
    assert.equal(windows.length, beforeReload);
    assert.equal((await handler(reloadCall)).success, true);
    assert.equal(windows.length, beforeReload + 1);
    assert.equal(windows.at(-1).loads.filter(url => url === 'https://fixture.example/saved').length, 1, 'Reload resumes exactly once.');
  } finally { await browser.close(); }
});

test('suspended bridge metadata cannot authorize stale input, receipt recovery, foreign or protected tabs', async t => {
  const { driver, windows } = await fixture(t); await driver.init();
  const owner = taskOwner('suspended-boundary'), other = taskOwner('foreign');
  const tab = driver.newTab('https://fixture.example/saved', { restore: true, owner });
  const browser = new BrowserWorkspace({ driver }), handler = createBrowserToolHandler({ browser, owner }); t.after(() => browser.close());
  const call = action => ({ name: 'relay_browser', arguments: { action, tabId: tab.id } });
  for (const action of ['click', 'fill', 'type', 'press', 'hover', 'select', 'upload', 'interaction', 'scroll', 'stop', 'debug_reset']) {
    await assert.rejects(handler.describeOperation(call(action)), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED' });
  }
  await assert.rejects(handler.describeOperation({ ...call('read'), arguments: { ...call('read').arguments, expectedDocumentId: `${tab.id}:0`, expectedUrl: tab.url } }), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED' });
  await assert.rejects(driver.observeOperation({ action: 'read', tabId: tab.id }, { owner, receiptBindings: [{ format: 'dom' }] }), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED' });
  await assert.rejects(handler.captureRecoveryBinding(call('close')), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED' });
  await assert.rejects(driver.observeOperation({ action: 'read', tabId: tab.id }, { owner: other }), { code: 'BROWSER_TAB_OWNERSHIP' });
  tab.providerKeyProtected = true;
  await assert.rejects(handler.describeOperation(call('read')), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED' });
  tab.providerKeyProtected = false; tab.rendererFailure = { reason: 'crashed' };
  await assert.rejects(handler.describeOperation(call('read')), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED' });
  tab.rendererFailure = null;
  const closed = await handler({ name: 'relay_browser', arguments: { action: 'close', tabId: tab.id } });
  assert.equal(closed.success, true); assert.equal(driver.tabs.has(tab.id), false); assert.equal(windows.length, 0);
});

test('conversation moves preserve the live page and its popup family across empty destinations and Personal', async t => {
  const { browserConversationTransfer, resolveBrowserConversationOwner } = await import('../lib/browser-conversations.mjs');
  const { driver, windows, directory } = await fixture(t); await driver.init();
  const browser = new BrowserWorkspace({ driver }); t.after(() => browser.close());
  const conversations = [
    { rootId: 'conversation-a', title: 'A', latestRunId: 'run-a', state: 'active' },
    { rootId: 'conversation-b', title: 'B', latestRunId: 'run-b', state: 'archived' }
  ];
  const first = await browser.perform({ action: 'open', browser: 'relay', url: 'https://form.example.test/apply' }, { source: 'user' });
  const popup = await browser.perform({ action: 'open', browser: 'relay', url: 'https://form.example.test/signin', parentTabId: first.tabId }, { source: 'user' });
  const root = driver.tabs.get(first.tabId), child = driver.tabs.get(popup.tabId);
  const originalWindows = [root.window, child.window], originalLoads = originalWindows.map(window => [...window.loads]);
  root.window.webContents.unsavedForm = { essay: 'Keep my draft', accepted: true };
  root.pendingInteraction = { id: 'browser_input_fixture', kind: 'javascript_dialog', status: 'pending' };
  driver.downloads.push({ id: 'fixture-download', tabId: child.id, status: 'downloading' });
  const move = async destination => {
    const observed = driver.status().tabs.find(item => item.tabId === root.id);
    const { args, destinationOwner } = browserConversationTransfer({
      tabId: root.id, expectedUrl: observed.url, expectedDocumentId: observed.documentId,
      ...(destination ? { destination: 'conversation', conversationId: destination } : { destination: 'user' })
    }, conversations);
    const result = await browser.perform(args, { source: 'user', destinationOwner });
    assert.deepEqual(result.ownershipReceipt.movedTabIds, [root.id, child.id]);
    assert.equal(root.parentTabId, null); assert.equal(child.parentTabId, root.id);
    assert.equal(root.window, originalWindows[0]); assert.equal(child.window, originalWindows[1]);
    assert.deepEqual(originalWindows.map(window => window.loads), originalLoads, 'Moving must not reload either live page.');
    assert.deepEqual(root.window.webContents.unsavedForm, { essay: 'Keep my draft', accepted: true });
    assert.equal(root.pendingInteraction.id, 'browser_input_fixture');
    assert.equal(driver.downloads.find(item => item.id === 'fixture-download').status, 'downloading');
    assert.equal(driver.status().tabs.find(item => item.tabId === root.id).documentId, first.documentId);
  };
  await move('conversation-a');
  assert.equal(root.owner.conversationId, 'conversation-a');
  const a = resolveBrowserConversationOwner('conversation-a', conversations);
  assert.equal((await browser.perform({ action: 'tabs' }, { owner: a })).tabs.length, 2);
  await move('conversation-b');
  await assert.rejects(browser.perform({ action: 'read', tabId: root.id }, { owner: a }), { code: 'BROWSER_TAB_OWNERSHIP' });
  const futureWorker = { taskId: 'conversation-b', runId: 'future-run', nodeId: 'agent' };
  const inventory = await browser.perform({ action: 'tabs' }, { owner: futureWorker });
  assert.deepEqual(inventory.tabs.map(item => item.tabId), [root.id, child.id]);
  assert.equal(inventory.activeTab, root.id);
  await driver.releaseOwner(futureWorker, { status: 'completed' });
  assert.equal(driver.tabs.size, 2, 'Finishing one worker must not close shared conversation pages.');
  await move(null);
  assert.equal(root.owner, null); assert.equal(child.owner, null);
  assert.equal(root.folderId, 'folder_user'); assert.equal(child.folderId, 'folder_user');
  await move('conversation-b');
  root.pendingInteraction = null; driver.downloads = driver.downloads.filter(item => item.id !== 'fixture-download');
  const saved = JSON.parse(await readFile(path.join(directory, 'browser-tabs.json'), 'utf8'));
  assert.ok(saved.tabs.every(tab => tab.owner.conversationId === 'conversation-b'));
  const restored = new driver.constructor({ dataDir: directory, downloadDir: path.join(directory, 'downloads') });
  try {
    const count = windows.length; await restored.init();
    assert.equal(windows.length, count, 'Restoring ownership must not eagerly reopen pages.');
    const entries = restored.status().tabs;
    assert.ok(entries.every(tab => tab.owner.conversationId === 'conversation-b'));
    assert.equal(entries.find(tab => tab.tabId === child.id).parentTabId, root.id);
    assert.equal(restored.tabs.get(root.id).userPinned, true);
  } finally { await restored.close(); }
});

test('legacy manual task-folder moves restore as usable conversation pages', async t => {
  const { driver, directory } = await fixture(t);
  await writeFile(path.join(directory, 'browser-tabs.json'), JSON.stringify({
    version: 2, folders: [{ id: 'task-legacy', name: 'Legacy conversation', kind: 'task', taskId: 'legacy-root' }],
    tabs: [{ tabId: 'legacy-page', url: 'https://example.test/kept', folderId: 'task-legacy',
      owner: { taskId: 'legacy-root', runId: 'user', nodeId: 'user' }, humanCreated: true, userPinned: true }]
  }));
  await driver.init();
  const tab = driver.status().tabs[0];
  assert.equal(tab.owner.nodeId, 'conversation'); assert.equal(tab.owner.conversationId, 'legacy-root');
  const browser = new BrowserWorkspace({ driver }); t.after(() => browser.close());
  const inventory = await browser.perform({ action: 'tabs' }, { owner: { taskId: 'legacy-root', runId: 'new-turn', nodeId: 'agent' } });
  assert.equal(inventory.tabs[0].tabId, 'legacy-page');
});

test('retired conversation blocks delayed popup adoption through routed owner admission',async t=>{
  const f=await fixture(t); await f.driver.init();
  const router=new BrowserRouter({independent:f.driver}),browser=new BrowserWorkspace({driver:router});
  t.after(()=>browser.close());
  let state='active';
  browser.setConversationArchive({list:()=>[{rootId:'conversation-retired',state,title:'Fixture'}]});
  const owner={taskId:'conversation-retired',conversationId:'conversation-retired',runId:'run',nodeId:'conversation'};
  const parent=f.driver.newTab('https://fixture.invalid/parent',{owner});await parent.loading;
  const wc=parent.window.webContents;
  const options=wc.openHandler({url:'https://fixture.invalid/popup'}).overrideBrowserWindowOptions;
  assert.ok(options);
  state='archived';
  assert.equal(wc.openHandler({url:'https://fixture.invalid/new-popup'}).action,'deny');
  const child=new f.Window(options);
  wc.emit('did-create-window',child,{url:'https://fixture.invalid/late-popup'});
  assert.equal(child.isDestroyed(),true);
  assert.equal(f.driver.tabs.size,1,'A delayed callback must not create a retired conversation tab');
  assert.throws(()=>f.driver.newTab('https://fixture.invalid/new',{owner}),{code:'BROWSER_CONVERSATION_RETIRED'});
  parent.owner=null;
  assert.equal(wc.openHandler({url:'https://fixture.invalid/personal'}).action,'allow','An explicitly transferred Personal tab stays usable');
  f.driver.closeTab(parent);
  assert.equal(wc.openHandler({url:'https://fixture.invalid/stale'}).action,'deny');
  const stale=new f.Window(options);wc.emit('did-create-window',stale,{url:'https://fixture.invalid/stale'});
  assert.equal(stale.isDestroyed(),true);
  state='active';
  const restored=f.driver.newTab('https://fixture.invalid/restored',{owner});await restored.loading;
  assert.ok(f.driver.tabs.has(restored.id),'Restore removes the admission fence without a restart');
});


test('stopped-task adoption preserves live page, typed form state, popups and durable owner receipt', async t => {
  const {driver,directory,windows}=await fixture(t);await driver.init();
  const router=new BrowserRouter({independent:driver}),browser=new BrowserWorkspace({driver:router});t.after(()=>browser.close());
  const previous={taskId:'stopped-a',runId:'run-a',nodeId:'agent'},next={taskId:'new-a',runId:'run-b',nodeId:'agent'};
  let effectsChecked=0;
  browser.setStoppedOwnerResolver(owner=>({eligible:owner.taskId===previous.taskId,runId:owner.runId,status:'completed'}),async()=>{effectsChecked++;});
  const opened=await browser.perform({action:'open',url:'https://example.test/form'},{owner:previous});
  const tab=driver.tabs.get(opened.tabId),wc=tab.window.webContents;wc.testTypedValue='unsent application draft';
  const child=driver.newTab('https://example.test/popup',{owner:previous,parentTabId:tab.id});
  const before={window:tab.window,loads:windows[0].loads.length,protocol:windows[0].protocol.length};
  const listed=await browser.perform({action:'tabs'},{owner:next});
  assert.equal(listed.tabs.length,0);
  assert.equal(Object.hasOwn(listed,'ownershipCandidates'),false);
  const fresh=await browser.perform({action:'open',url:'https://other.example.test/new-search'},{owner:next});
  assert.ok(driver.tabs.has(fresh.tabId));assert.deepEqual(tab.owner,previous);assert.equal(effectsChecked,0);
  assert.equal(Object.hasOwn(fresh,'ownershipCandidates'),false);
  const recovery=await browser.perform({action:'tabs',query:'stopped-task-recovery'},{owner:next});
  assert.deepEqual(recovery.tabs.map(item=>item.tabId),[fresh.tabId]);
  const candidate=recovery.ownershipCandidates.find(row=>row.tabId===tab.id);assert.equal(candidate.adoption.eligible,true);
  await assert.rejects(browser.perform({action:'snapshot',tabId:tab.id},{owner:next}),{code:'BROWSER_TAB_OWNERSHIP'});
  const args={action:'take_ownership',tabId:tab.id,expectedUrl:candidate.url,expectedDocumentId:candidate.documentId,expectedOwnerKey:candidate.ownerKey};
  const result=await browser.perform(args,{owner:next});
  assert.equal(effectsChecked,1);assert.deepEqual(tab.owner,next);assert.equal(tab.window,before.window);
  assert.equal(wc.testTypedValue,'unsent application draft');assert.equal(windows[0].loads.length,before.loads);assert.equal(windows[0].protocol.length,before.protocol);
  assert.deepEqual(child.owner,previous);assert.equal(child.parentTabId,null);
  assert.equal(result.ownershipReceipt.adoption.previousOwnerKey,candidate.ownerKey);
  assert.deepEqual(result.ownershipReceipt.previousOwner,previous);
  await assert.rejects(browser.perform({action:'snapshot',tabId:tab.id},{owner:previous}),{code:'BROWSER_TAB_OWNERSHIP'});
  await driver.releaseOwner(previous,{status:'completed'});assert.deepEqual(tab.owner,next);
  await browser.close();
  const restored=new driver.constructor({dataDir:directory,downloadDir:path.join(directory,'downloads')});await restored.init();
  assert.deepEqual(restored.tabs.get(tab.id).owner,next);
  assert.deepEqual(restored.tabs.get(tab.id).ownershipReceipt,result.ownershipReceipt);
  await restored.close();
});

test('stopped-task adoption carries only the previous owner mark and preserves its protection across restart',async t=>{
  const previous={taskId:'marked-old',runId:'old-run',nodeId:'old-worker'};
  const next={taskId:'marked-new',runId:'new-run',nodeId:'new-worker'};
  const cases=[
    {name:'previous owner',mark:{kind:'task',taskId:previous.taskId,nodeId:previous.nodeId},carried:true},
    {name:'user',mark:{kind:'user'}},
    {name:'other task',mark:{kind:'task',taskId:'another-task',nodeId:previous.nodeId}},
    {name:'other worker',mark:{kind:'task',taskId:previous.taskId,nodeId:'another-worker'}},
  ];
  for(const {name,mark,carried} of cases)await t.test(name,async t=>{
    const {driver,directory,windows}=await fixture(t);await driver.init();
    const browser=new BrowserWorkspace({driver});t.after(()=>browser.close());
    browser.setStoppedOwnerResolver(owner=>({eligible:owner.taskId===previous.taskId,runId:owner.runId,status:'completed'}),async()=>({uncertain:false}));
    const tab=driver.newTab('https://fixture.invalid/marked-adoption',{restore:true,owner:previous});
    Object.assign(tab,{inUse:true,inUseBy:structuredClone(mark)});await driver.flushPersistence();
    let activations=0;
    const activate=driver.activate.bind(driver);driver.activate=(...args)=>{activations++;return activate(...args);};
    const inventory=await browser.perform({action:'tabs',query:'stopped-task-recovery'},{owner:next});
    const candidate=inventory.ownershipCandidates.find(row=>row.tabId===tab.id);assert.ok(candidate);
    const adopted=await browser.perform({action:'take_ownership',tabId:candidate.tabId,expectedOwnerKey:candidate.ownerKey,
      expectedUrl:candidate.url,expectedDocumentId:candidate.documentId},{owner:next});
    const expectedMark=carried?{kind:'task',taskId:next.taskId,nodeId:next.nodeId}:mark;
    assert.deepEqual(adopted.ownershipReceipt.previousOwner,previous);assert.deepEqual(tab.owner,next);
    assert.equal(tab.inUse,true);assert.deepEqual(tab.inUseBy,expectedMark);
    assert.equal(adopted.ownershipReceipt.documentId,candidate.documentId);
    await assert.rejects(browser.perform({action:'tab_mark',tabId:tab.id,inUse:false},{owner:previous}),{code:'BROWSER_TAB_OWNERSHIP'});
    await assert.rejects(browser.perform({action:'close',tabId:tab.id},{owner:next}),{code:'BROWSER_TAB_IN_USE'});
    const saved=JSON.parse(await readFile(path.join(directory,'browser-tabs.json'),'utf8')).tabs.find(row=>row.tabId===tab.id);
    assert.equal(saved.inUse,true);assert.deepEqual(saved.inUseBy,expectedMark);
    await browser.close();
    const restored=new driver.constructor({dataDir:directory,downloadDir:path.join(directory,'downloads')});
    try{
      await restored.init();const restoredActivate=restored.activate.bind(restored);
      restored.activate=(...args)=>{activations++;return restoredActivate(...args);};
      const retained=restored.status().tabs.find(row=>row.tabId===tab.id);
      assert.deepEqual(retained.owner,next);assert.equal(retained.inUse,true);assert.deepEqual(retained.inUseBy,expectedMark);
      assert.equal(retained.suspended,true);
      await assert.rejects(restored.perform({action:'tab_mark',tabId:tab.id,inUse:false},{source:'agent',owner:previous}),{code:'BROWSER_TAB_OWNERSHIP'});
      const release={action:'tab_mark',tabId:tab.id,inUse:false},context={source:'agent',owner:next};
      if(carried){
        await restored.perform(release,context);assert.equal(restored.tabs.get(tab.id).inUse,false);
        assert.equal(restored.tabs.get(tab.id).inUseBy,null);
        await restored.perform({action:'close',tabId:tab.id},context);assert.equal(restored.tabs.has(tab.id),false);
      }else{
        await assert.rejects(restored.perform(release,context),{code:'BROWSER_TAB_IN_USE'});
        assert.deepEqual(restored.tabs.get(tab.id).inUseBy,mark);assert.equal(restored.tabs.get(tab.id).inUse,true);
      }
      assert.equal(activations,0);assert.equal(windows.length,0);
      assert.equal(windows.flatMap(window=>window.protocol).some(command=>command.method.startsWith('Input.')),false);
    }finally{await restored.close();}
  });
});

test('stopped-task adoption rejects resumed owners after queued admission and during effect verification',async t=>{
  const {driver}=await fixture(t);await driver.init();const browser=new BrowserWorkspace({driver});t.after(()=>browser.close());
  const old={taskId:'race-old',runId:'run-old',nodeId:'agent'},next={taskId:'race-new',runId:'run-new',nodeId:'agent'};
  let stopped=true;
  browser.setStoppedOwnerResolver(owner=>({eligible:stopped&&owner.taskId===old.taskId,runId:owner.runId,status:'completed'}),async()=>{});
  const opened=await browser.perform({action:'open',url:'https://example.test/'},{owner:old});
  const args={action:'take_ownership',tabId:opened.tabId,expectedUrl:opened.url,expectedDocumentId:opened.documentId,expectedOwnerKey:JSON.stringify([old.taskId,old.nodeId,old.runId])};
  await assert.rejects(browser.perform(args,{owner:next,beforeDispatch:async()=>{stopped=false;}}),{code:'BROWSER_TAB_OWNERSHIP'});
  assert.deepEqual(driver.tabs.get(opened.tabId).owner,old);
  stopped=true;browser.setStoppedOwnerResolver(owner=>({eligible:stopped&&owner.taskId===old.taskId,runId:owner.runId,status:'completed'}),async()=>{stopped=false;});
  await assert.rejects(browser.perform(args,{owner:next}),{code:'BROWSER_TAB_OWNERSHIP'});
  assert.deepEqual(driver.tabs.get(opened.tabId).owner,old);
});

test('two stopped-task adopters cannot both win; stale document, effects and pinned tabs fail closed',async t=>{
  const {driver}=await fixture(t);await driver.init();const browser=new BrowserWorkspace({driver});t.after(()=>browser.close());
  const old={taskId:'claim-old',runId:'run-old',nodeId:'agent'},one={taskId:'claim-one',runId:'run-one',nodeId:'agent'},two={taskId:'claim-two',runId:'run-two',nodeId:'agent'};
  browser.setStoppedOwnerResolver(owner=>({eligible:owner.taskId===old.taskId,runId:owner.runId,status:'cancelled'}),async()=>{});
  const opened=await browser.perform({action:'open',url:'https://example.test/'},{owner:old}),tab=driver.tabs.get(opened.tabId);
  const args={action:'take_ownership',tabId:opened.tabId,expectedUrl:opened.url,expectedDocumentId:opened.documentId,expectedOwnerKey:JSON.stringify([old.taskId,old.nodeId,old.runId])};
  await assert.rejects(browser.perform({...args,expectedDocumentId:'stale'},{owner:one}),{code:'BROWSER_INPUT_DOCUMENT_CHANGED'});
  tab.userPinned=true;await assert.rejects(browser.perform(args,{owner:one}),{code:'BROWSER_TAB_OWNERSHIP'});tab.userPinned=false;
  tab.adoptionUncertainEffects=true;assert.equal(driver.status().tabs.find(row=>row.tabId===tab.id).adoption.eligible,true);tab.adoptionUncertainEffects=false;
  browser.setStoppedOwnerResolver(owner=>({eligible:owner.taskId===old.taskId,runId:owner.runId,status:'cancelled'}),async()=>{});
  const results=await Promise.allSettled([browser.perform(args,{owner:one}),browser.perform(args,{owner:two})]);
  assert.equal(results.filter(row=>row.status==='fulfilled').length,1);
  assert.equal(results[1].reason.code,'BROWSER_DESTINATION_CHANGED');assert.deepEqual(tab.owner,one);
});

test('pending effect adoption protection survives browser persistence and restart',async t=>{
  const {driver,directory}=await fixture(t);await driver.init();
  const old={taskId:'effect-old',runId:'effect-run',nodeId:'agent'};
  const tab=driver.newTab('https://example.test/',{owner:old});
  tab.externalHandoff={status:'pending'};
  driver.persist();await driver.close();
  const restored=new driver.constructor({dataDir:directory,downloadDir:path.join(directory,'downloads')});await restored.init();
  restored.setStoppedOwnerResolver(owner=>({eligible:true,runId:owner.runId,status:'failed'}),async()=>{});
  const saved=restored.status().tabs.find(row=>row.tabId===tab.id);
  assert.equal(saved.uncertainEffects,true);assert.equal(saved.adoption.eligible,true);
  const next={taskId:'restored-new',runId:'new-run',nodeId:'agent'};
  const browser=new BrowserWorkspace({driver:restored});t.after(()=>browser.close());
  const normal=await browser.perform({action:'tabs'},{owner:next});
  assert.deepEqual(normal.tabs,[]);assert.equal(Object.hasOwn(normal,'ownershipCandidates'),false);
  const recovery=await browser.perform({action:'tabs',query:'stopped-task-recovery'},{owner:next});
  const candidate=recovery.ownershipCandidates.find(row=>row.tabId===saved.tabId);assert.ok(candidate);
  assert.equal(restored.tabs.get(saved.tabId).window,null,'discovering a restored closed window does not reopen it');
  const result=await browser.perform({action:'take_ownership',tabId:saved.tabId,expectedUrl:candidate.url,expectedDocumentId:candidate.documentId,expectedOwnerKey:candidate.ownerKey},{owner:next});
  assert.equal(result.ownershipReceipt.adoption.inheritedEffects.uncertain,true);
  assert.equal(restored.status().tabs.find(row=>row.tabId===tab.id).inheritedEffects.uncertain,true);
  await browser.close();
});

test('stopped-task adoption obeys cancellation and transfers an existing live page without an additional slot',async t=>{
  const {driver}=await fixture(t);await driver.init();const browser=new BrowserWorkspace({driver});t.after(()=>browser.close());
  const old={taskId:'limits-old',runId:'run-old',nodeId:'agent'},next={taskId:'limits-new',runId:'run-new',nodeId:'agent'};
  const opened=await browser.perform({action:'open',url:'https://example.test/'},{owner:old});
  const args={action:'take_ownership',tabId:opened.tabId,expectedUrl:opened.url,expectedDocumentId:opened.documentId,expectedOwnerKey:JSON.stringify([old.taskId,old.nodeId,old.runId])};
  const controller=new AbortController();
  browser.setStoppedOwnerResolver(owner=>({eligible:owner.taskId===old.taskId,runId:owner.runId,status:'failed'}),async()=>{controller.abort();});
  await assert.rejects(browser.perform(args,{owner:next,signal:controller.signal}),{name:'AbortError'});
  await browser.active?.settled;await tick();
  assert.deepEqual(driver.tabs.get(opened.tabId).owner,old);
  browser.setStoppedOwnerResolver(owner=>({eligible:owner.taskId===old.taskId,runId:owner.runId,status:'failed'}),async()=>{});
  await browser.perform({action:'open',url:'https://example.test/own'},{owner:next});
  driver.maxLiveTabs=2;
  await browser.perform(args,{owner:next});
  assert.deepEqual(driver.tabs.get(opened.tabId).owner,next);
  assert.equal(driver.status().capacity.live,2);
});

test('interrupted owner then settled continuation can hand off uncertainty without replay or clearing receipts',async t=>{
  const {stoppedBrowserOwnerStatus}=await import('../lib/browser-stopped-adoption.mjs');
  const {driver,windows}=await fixture(t);await driver.init();const browser=new BrowserWorkspace({driver});t.after(()=>browser.close());
  const old={taskId:'restart-task',runId:'interrupted-run',nodeId:'agent'},next={taskId:'next-task',runId:'next-run',nodeId:'agent'};
  const interrupted={id:old.runId,taskId:old.taskId,status:'failed',settled:true,browserOwnerInterrupted:true};
  const continuation={id:'continued-run',parentRunId:old.runId,taskId:old.taskId,status:'running',settled:false};
  const engine={runs:new Map([[old.runId,interrupted],['continued-run',continuation]]),executionEntries:()=>[],conversationBusy:()=>false};
  const history={sourceOwner:old,uncertain:true,operations:[{operationId:'prior-post',state:'unknown'}]};
  browser.setStoppedOwnerResolver(owner=>stoppedBrowserOwnerStatus(owner,engine),async()=>structuredClone(history));
  const opened=await browser.perform({action:'open',url:'https://example.test/form'},{owner:old}),tab=driver.tabs.get(opened.tabId);
  const args={action:'take_ownership',tabId:tab.id,expectedUrl:opened.url,expectedDocumentId:opened.documentId,expectedOwnerKey:JSON.stringify([old.taskId,old.nodeId,old.runId])};
  await assert.rejects(browser.perform(args,{owner:next}),{code:'BROWSER_TAB_OWNERSHIP'});
  continuation.status='completed';continuation.settled=true;
  const before={loads:windows[0].loads.length,protocol:windows[0].protocol.length};
  tab.adoptionUncertainEffects=true;
  await browser.perform(args,{owner:next});
  assert.deepEqual({loads:windows[0].loads.length,protocol:windows[0].protocol.length},before);
  assert.equal(tab.adoptionUncertainEffects,true);assert.equal(history.operations[0].state,'unknown');
  const listed=await browser.perform({action:'tabs'},{owner:next});
  assert.equal(listed.tabs[0].inheritedEffects.uncertain,true);
  assert.equal(listed.tabs[0].inheritedEffects.sources[0].operations[0].operationId,'prior-post');
});

test('owned plain alerts are acknowledged once without replay and retain the website message', async t => {
  const { driver, windows } = await fixture(t); await driver.init();
  const owner = { taskId: 'alert-task', nodeId: 'agent', runId: 'alert-run', conversationId: 'alert-task' };
  const tab = driver.newTab('https://fixture.invalid/upload', { owner }); await tab.loading;
  driver.setActiveOwnerResolver(value => activeBrowserOwnerStatus(value, {runs:new Map([[owner.runId,{id:owner.runId,taskId:owner.taskId,status:'running',settled:false}]])}));
  let admitted = 0; driver.ownerAdmission = value => { assert.deepEqual(value, owner); admitted++; };
  const notices = []; driver.on('site-notice', notice => notices.push(notice));
  const before = windows[0].protocol.length;
  windows[0].webContents.debugger.emit('message', {}, 'Page.javascriptDialogOpening', { type: 'alert', message: 'Your file has been uploaded successfully.' });
  await tick();
  assert.equal(admitted, 1);
  assert.deepEqual(windows[0].protocol.slice(before), [{ method:'Page.handleJavaScriptDialog', params:{accept:true} }]);
  assert.equal(tab.pendingInteraction, null);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].notice.status, 'acknowledged');
  assert.equal(driver.status().tabs.find(x => x.tabId === tab.id).siteNotices[0].message, 'Your file has been uploaded successfully.');
  assert.equal((await driver.snapshot(tab)).siteNotices[0].source, 'website-alert');
});

test('confirm prompt and beforeunload remain explicit; human and unadmitted alerts are not auto-handled', async t => {
  const { driver, windows } = await fixture(t); await driver.init();
  const tab = driver.newTab('https://fixture.invalid/dialog', { owner: { taskId:'t',nodeId:'agent',runId:'r',conversationId:'t' } }); await tab.loading;
  for (const type of ['confirm','prompt','beforeunload']) {
    const count = windows[0].protocol.length;
    windows[0].webContents.debugger.emit('message', {}, 'Page.javascriptDialogOpening', { type, message:'Decision required' }); await tick();
    assert.equal(windows[0].protocol.length, count); assert.equal(tab.pendingInteraction.dialogType, type);
  }
  driver.ownerAdmission = () => { throw Error('Task stopped'); };
  windows[0].webContents.debugger.emit('message', {}, 'Page.javascriptDialogOpening', { type:'alert',message:'Paused task' }); await tick();
  assert.equal(tab.siteNotices, undefined);
  tab.owner = null;
  windows[0].webContents.debugger.emit('message', {}, 'Page.javascriptDialogOpening', { type:'alert',message:'Human page' }); await tick();
  assert.equal(tab.siteNotices, undefined);
});

test('failed automatic alert acknowledgement preserves explicit recovery and alert-only acknowledge alias', async t => {
  let rejectAlert = true;
  const { driver, windows } = await fixture(t, { command: async method => {
    if (method === 'Page.handleJavaScriptDialog' && rejectAlert) throw Error('Synthetic CDP failure'); return {};
  } }); await driver.init();
  const tab = driver.newTab('https://fixture.invalid/dialog', { owner:{taskId:'t',nodeId:'agent',runId:'r',conversationId:'t'} }); await tab.loading;
  driver.setActiveOwnerResolver(value => activeBrowserOwnerStatus(value,{runs:new Map([['r',{id:'r',taskId:'t',status:'running',settled:false}]])}));
  windows[0].webContents.debugger.emit('message', {}, 'Page.javascriptDialogOpening', {type:'alert',message:'Notice'}); await tick();
  assert.equal(tab.siteNotices[0].status,'unresolved'); assert.equal(tab.pendingInteraction.status,'pending');
  rejectAlert = false;
  const current = tab.pendingInteraction;
  const result = await driver.resolveInteraction(tab,{interactionId:current.id,expectedUrl:current.url,expectedDocumentId:current.documentId,decision:'acknowledge'});
  assert.equal(result.receipt.replayed,false); assert.equal(tab.pendingInteraction,null);
  windows[0].webContents.debugger.emit('message', {}, 'Page.javascriptDialogOpening', {type:'confirm',message:'Choose'});
  const confirm = tab.pendingInteraction;
  await assert.rejects(driver.resolveInteraction(tab,{interactionId:confirm.id,expectedUrl:confirm.url,expectedDocumentId:confirm.documentId,decision:'acknowledge'}),/Accept or dismiss/);
});

test('automatic alert requires positive current production lifecycle, not archive admission',async t=>{
 const {driver,windows}=await fixture(t);await driver.init();
 const owner={taskId:'t',nodeId:'agent',runId:'r',conversationId:'t'};
 const tab=driver.newTab('https://fixture.invalid/lifecycle',{owner});await tab.loading;
 const run={id:'r',taskId:'t',status:'running',settled:false},engine={runs:new Map([['r',run]])};
 driver.setActiveOwnerResolver(value=>activeBrowserOwnerStatus(value,engine));
 driver.setOwnerAdmission(()=>{}); // Production archive admission alone says nothing about running.
 for(const status of ['completed','failed','cancelled','paused','queued']){
  run.status=status;const before=windows[0].protocol.length;
  windows[0].webContents.debugger.emit('message',{},'Page.javascriptDialogOpening',{type:'alert',message:status});await tick();
  assert.equal(windows[0].protocol.length,before);assert.equal(tab.pendingInteraction.status,'pending');
 }
 engine.runs.clear();assert.equal(driver.canAcknowledgeSiteAlert(tab,tab.window),false);
});
test('automatic alerts do not reject in-flight pageWork; failed acknowledgment does',async t=>{
 let reject=false;
 const {driver,windows}=await fixture(t,{command:async method=>{if(method==='Page.handleJavaScriptDialog'&&reject)throw Error('failure');return {};}});await driver.init();
 const owner={taskId:'t',nodeId:'agent',runId:'r',conversationId:'t'},tab=driver.newTab('https://fixture.invalid/work',{owner});await tab.loading;
 driver.setActiveOwnerResolver(value=>activeBrowserOwnerStatus(value,{runs:new Map([['r',{id:'r',taskId:'t',status:'running'}]])}));
 let release;const original=new Promise(r=>release=r);const result=driver.pageWork(tab,original);
 windows[0].webContents.debugger.emit('message',{},'Page.javascriptDialogOpening',{type:'alert',message:'success'});await tick();release('once');
 assert.equal(await result,'once');assert.equal(tab.suspendedWork.size,0);
 reject=true;const failed=driver.pageWork(tab,new Promise(()=>{}));const observed=assert.rejects(failed,{code:'BROWSER_INTERACTION_PENDING'});
 windows[0].webContents.debugger.emit('message',{},'Page.javascriptDialogOpening',{type:'alert',message:'failure'});await observed;
});

test('next snapshot and read wait for in-flight automatic alert without a second acknowledgement',async t=>{
 let release;const ack=new Promise(resolve=>release=resolve);let acknowledgements=0;
 const {driver,windows}=await fixture(t,{command:async method=>{if(method==='Page.handleJavaScriptDialog'){acknowledgements++;return ack;}return {};}});await driver.init();
 const owner={taskId:'t',nodeId:'agent',runId:'r',conversationId:'t'},tab=driver.newTab('https://fixture.invalid/delayed',{owner});await tab.loading;
 driver.setActiveOwnerResolver(value=>activeBrowserOwnerStatus(value,{runs:new Map([['r',{id:'r',taskId:'t',status:'running'}]])}));
 windows[0].webContents.debugger.emit('message',{},'Page.javascriptDialogOpening',{type:'alert',message:'Saved'});
 let snapshots=0;const snapshot=driver.perform({action:'snapshot',tabId:tab.id},{owner}).then(result=>{snapshots++;return result;});
 let reads=0;const read=driver.perform({action:'read',tabId:tab.id},{owner}).then(result=>{reads++;return result;});
 await tick();assert.equal(snapshots,0);assert.equal(reads,0);assert.equal(acknowledgements,1);
 release({});const results=await Promise.all([snapshot,read]);
 for(const result of results){assert.equal(result.pendingInteraction,undefined);assert.notEqual(result.actionDispatched,false);}
 assert.equal(acknowledgements,1);assert.equal(tab.suspendedWork.size,0);
});
test('next snapshot waiting on a failed automatic alert returns the exact explicit pending interaction',async t=>{
 let reject;const ack=new Promise((_resolve,no)=>reject=no);
 const {driver,windows}=await fixture(t,{command:async method=>method==='Page.handleJavaScriptDialog'?ack:{}});await driver.init();
 const owner={taskId:'t',nodeId:'agent',runId:'r',conversationId:'t'},tab=driver.newTab('https://fixture.invalid/delayed-failure',{owner});await tab.loading;
 driver.setActiveOwnerResolver(value=>activeBrowserOwnerStatus(value,{runs:new Map([['r',{id:'r',taskId:'t',status:'running'}]])}));
 windows[0].webContents.debugger.emit('message',{},'Page.javascriptDialogOpening',{type:'alert',message:'Notice'});
 const id=tab.pendingInteraction.id;const snapshot=driver.perform({action:'snapshot',tabId:tab.id},{owner});
 await tick();reject(Error('Synthetic delayed failure'));const result=await snapshot;
 assert.equal(result.pendingInteraction.id,id);assert.equal(result.pendingInteraction.automatic,false);assert.equal(result.actionDispatched,false);
});

test('real connector API idle owner can be adopted once by a native agent and active connector alerts resolve', async t=>{
 const {driver,directory,windows}=await fixture(t);await driver.init();
 const {DirectExecutionAPI,DIRECT_EXECUTION_SCOPES}=await import('../lib/direct-execution-api.mjs');
 const {connectorBrowserOwner}=await import('../lib/connector-browser-owner.mjs');
 const {stoppedBrowserOwnerStatus,readStoppedTabEffects}=await import('../lib/browser-stopped-adoption.mjs');
 const browser=new BrowserWorkspace({driver}),engine={runs:new Map(),executionEntries:()=>[]};
 const apiDir=await mkdtemp(path.join(tmpdir(),'connector-owner-api-'));
 const api=await new DirectExecutionAPI({dataDir:apiDir,allowedRoot:directory,browser}).init();
 t.after(async()=>{await api.close();await browser.close();await rm(apiDir,{recursive:true,force:true});});
 browser.setStoppedOwnerResolver(owner=>stoppedBrowserOwnerStatus(owner,engine,api),owner=>readStoppedTabEffects(owner,engine,api));
 browser.setActiveOwnerResolver(owner=>activeBrowserOwnerStatus(owner,engine,api));
 const client={id:'connector-test',scopes:[...DIRECT_EXECUTION_SCOPES]},previous=connectorBrowserOwner(client.id);
 const admitted=await api.call('blackice_browser_action',{requestId:'create-owned',action:'open',url:'https://example.test/draft'},client);
 let job;const deadline=Date.now()+3500;do{job=await api.getJob(admitted.jobId,client);if(job.settled)break;await new Promise(resolve=>setTimeout(resolve,20));}while(Date.now()<deadline);
 assert.equal(job.status,'succeeded',JSON.stringify(job));
 const tab=[...driver.tabs.values()][0];await tab.loading;tab.window.webContents.testTypedValue='draft preserved';
 const active=(await api.jobs.admit({ownerId:client.id,requestId:'active-dialog',tool:'blackice_browser_action',arguments:{action:'click',tabId:tab.id},requiredScopes:['browser:write'],client,mutating:true})).job;
 await api.jobs.update(active.id,()=>({status:'running'}));
 assert.equal(driver.status().tabs[0].adoption.eligible,false);
 windows[0].webContents.debugger.emit('message',{},'Page.javascriptDialogOpening',{type:'alert',message:'Uploaded'});
 await tick();assert.equal(tab.pendingInteraction,null);assert.equal(tab.siteNotices[0].status,'acknowledged');
 assert.equal(windows[0].protocol.filter(row=>row.method==='Page.handleJavaScriptDialog').length,1);
 await api.jobs.update(active.id,()=>({status:'succeeded',finishedAt:new Date().toISOString(),effects:{possible:true,confirmed:true}}));
 const next={taskId:'next-native',runId:'next-run',nodeId:'agent'};
 const listed=await browser.perform({action:'tabs',query:'stopped-task-recovery'},{owner:next}),candidate=listed.ownershipCandidates.find(row=>row.tabId===tab.id);
 assert.equal(candidate.adoption.eligible,true);
 const args={action:'take_ownership',tabId:tab.id,expectedUrl:candidate.url,expectedDocumentId:candidate.documentId,expectedOwnerKey:candidate.ownerKey};
 const result=await browser.perform(args,{owner:next});
 assert.deepEqual(tab.owner,next);assert.equal(tab.window.webContents.testTypedValue,'draft preserved');
 assert.equal(result.ownershipReceipt.adoption.inheritedEffects.directJobs.length,2);
 await assert.rejects(browser.perform(args,{owner:{taskId:'other',nodeId:'agent',runId:'other-run'}}),{code:'BROWSER_DESTINATION_CHANGED'});
 assert.equal(windows[0].protocol.filter(row=>row.method==='Page.handleJavaScriptDialog').length,1);
 assert.deepEqual(result.ownershipReceipt.previousOwner,{taskId:previous.taskId,nodeId:previous.nodeId,runId:previous.runId});
 engine.runs.set(next.runId,{id:next.runId,taskId:next.taskId,status:'completed',settled:true});
 const second={id:'second-connector',scopes:[...DIRECT_EXECUTION_SCOPES]};
 const current=driver.status().tabs.find(row=>row.tabId===tab.id);
 const reverseArgs={requestId:'adopt-native',action:'take_ownership',tabId:tab.id,expectedUrl:current.url,expectedDocumentId:current.documentId,expectedOwnerKey:JSON.stringify([next.taskId,next.nodeId,next.runId])};
 const reverse=await api.call('blackice_browser_action',reverseArgs,second);
 for(let n=0;n<100;n++){job=await api.getJob(reverse.jobId,second);if(job.settled)break;await new Promise(r=>setTimeout(r,5));}
 assert.equal(job.status,'succeeded',JSON.stringify(job));
 assert.equal(tab.owner.taskId,connectorBrowserOwner(second.id).taskId);
 assert.equal(tab.window.webContents.testTypedValue,'draft preserved');
 const retry=await api.call('blackice_browser_action',reverseArgs,second);
 assert.equal(retry.jobId,reverse.jobId);assert.equal(retry.existing,true);

});

test('legacy exposed owner key works through model handler and direct API without repeated effects', async t=>{
 const {driver,directory,windows}=await fixture(t);await driver.init();
 const {DirectExecutionAPI,DIRECT_EXECUTION_SCOPES}=await import('../lib/direct-execution-api.mjs');
 const {connectorBrowserOwner}=await import('../lib/connector-browser-owner.mjs');
 const {stoppedBrowserOwnerStatus,readStoppedTabEffects}=await import('../lib/browser-stopped-adoption.mjs');
 const browser=new BrowserWorkspace({driver}),engine={runs:new Map(),executionEntries:()=>[]};
 const apiDir=await mkdtemp(path.join(tmpdir(),'connector-owner-api-'));
 const api=await new DirectExecutionAPI({dataDir:apiDir,allowedRoot:directory,browser}).init();
 t.after(async()=>{await api.close();await browser.close();await rm(apiDir,{recursive:true,force:true});});
 browser.setStoppedOwnerResolver(owner=>stoppedBrowserOwnerStatus(owner,engine,api),owner=>readStoppedTabEffects(owner,engine,api));
 browser.setActiveOwnerResolver(owner=>activeBrowserOwnerStatus(owner,engine,api));
 const client={id:'connector-test',scopes:[...DIRECT_EXECUTION_SCOPES]},previous=connectorBrowserOwner(client.id);
 const admitted=await api.call('blackice_browser_action',{requestId:'create-owned',action:'open',url:'https://example.test/draft'},client);
 let job;const deadline=Date.now()+3500;do{job=await api.getJob(admitted.jobId,client);if(job.settled)break;await new Promise(resolve=>setTimeout(resolve,20));}while(Date.now()<deadline);
 assert.equal(job.status,'succeeded',JSON.stringify(job));
 const tab=[...driver.tabs.values()][0];await tab.loading;tab.window.webContents.testTypedValue='draft preserved';
 const active=(await api.jobs.admit({ownerId:client.id,requestId:'active-dialog',tool:'blackice_browser_action',arguments:{action:'click',tabId:tab.id},requiredScopes:['browser:write'],client,mutating:true})).job;
 await api.jobs.update(active.id,()=>({status:'running'}));
 assert.equal(driver.status().tabs[0].adoption.eligible,false);
 windows[0].webContents.debugger.emit('message',{},'Page.javascriptDialogOpening',{type:'alert',message:'Uploaded'});
 await tick();assert.equal(tab.pendingInteraction,null);assert.equal(tab.siteNotices[0].status,'acknowledged');
 assert.equal(windows[0].protocol.filter(row=>row.method==='Page.handleJavaScriptDialog').length,1);
 await api.jobs.update(active.id,()=>({status:'succeeded',finishedAt:new Date().toISOString(),effects:{possible:true,confirmed:true}}));
 const next={taskId:'next-native',runId:'next-run',nodeId:'agent'};
 const listed=await browser.perform({action:'tabs',query:'stopped-task-recovery'},{owner:next}),candidate=listed.ownershipCandidates.find(row=>row.tabId===tab.id);
 assert.equal(candidate.adoption.eligible,true);
 const args={action:'take_ownership',tabId:tab.id,expectedUrl:candidate.url,expectedDocumentId:candidate.documentId,destinationOwnerKey:candidate.ownerKey};
 const {createBrowserToolHandler}=await import('../lib/browser.mjs'); const modelHandler=createBrowserToolHandler({browser,owner:next,maxCalls:4}); const call={name:'relay_browser',arguments:args}; const descriptor=await modelHandler.describeOperation(call); const modelResult=await modelHandler(call,{operationId:'legacy-model-adopt',operationDescriptor:descriptor}); assert.equal(modelResult.success,true,JSON.stringify(modelResult)); const result={ownershipReceipt:tab.ownershipReceipt};
 assert.deepEqual(tab.owner,next);assert.equal(tab.window.webContents.testTypedValue,'draft preserved');
 assert.equal(result.ownershipReceipt.adoption.inheritedEffects.directJobs.length,2);
 await assert.rejects(browser.perform(args,{owner:{taskId:'other',nodeId:'agent',runId:'other-run'}}),{code:'BROWSER_DESTINATION_CHANGED'});
 assert.equal(windows[0].protocol.filter(row=>row.method==='Page.handleJavaScriptDialog').length,1);
 assert.deepEqual(result.ownershipReceipt.previousOwner,{taskId:previous.taskId,nodeId:previous.nodeId,runId:previous.runId});
 engine.runs.set(next.runId,{id:next.runId,taskId:next.taskId,status:'completed',settled:true});
 const second={id:'second-connector',scopes:[...DIRECT_EXECUTION_SCOPES]};
 const current=driver.status().tabs.find(row=>row.tabId===tab.id);
 const reverseArgs={requestId:'adopt-native',action:'take_ownership',tabId:tab.id,expectedUrl:current.url,expectedDocumentId:current.documentId,destinationOwnerKey:JSON.stringify([next.taskId,next.nodeId,next.runId])};
 const reverse=await api.call('blackice_browser_action',reverseArgs,second);
 for(let n=0;n<100;n++){job=await api.getJob(reverse.jobId,second);if(job.settled)break;await new Promise(r=>setTimeout(r,5));}
 assert.equal(job.status,'succeeded',JSON.stringify(job));
 assert.equal(tab.owner.taskId,connectorBrowserOwner(second.id).taskId);
 assert.equal(tab.window.webContents.testTypedValue,'draft preserved');
 const retry=await api.call('blackice_browser_action',reverseArgs,second);
 assert.equal(retry.jobId,reverse.jobId);assert.equal(retry.existing,true);

});

async function pendingDialogDescriptionFixture(t) {
  const f = await fixture(t);
  const owner = { taskId: 'pending-description-task', nodeId: 'agent', runId: 'pending-description-run' };
  const tab = f.driver.newTab('https://example.test/submitted', { owner });
  await tab.loading;
  await f.driver.ensureContained(tab);
  // The native integration arms this through a real POST. Here its presence
  // forces any generic description down the actual frame-inspection path.
  const { BrowserSubmissionObservations } = await import('../desktop/browser-submission-observation.mjs');
  tab.submissionObservations = new BrowserSubmissionObservations();
  const pending = f.driver.setInteraction(tab, {
    kind: 'javascript_dialog', status: 'pending', dialogType: 'confirm', automatic: false,
  });
  const args = { action: 'interaction', browser: 'relay', tabId: tab.id,
    interactionId: pending.id, expectedUrl: pending.url, expectedDocumentId: pending.documentId, decision: 'accept' };
  const browser = new BrowserWorkspace({ driver: new BrowserRouter({ independent: f.driver }) });
  t.after(() => browser.close());
  return { ...f, owner, tab, pending, args, browser, handler: createBrowserToolHandler({ browser, owner }) };
}

test('pending dialog descriptions retain host identity without page or submission evidence', async t => {
  const f = await pendingDialogDescriptionFixture(t), before = f.windows[0].protocol.length;
  for (const action of ['interaction', 'diagnostics', 'read', 'snapshot', 'screenshot']) {
    const args = action === 'interaction' ? f.args : { action, browser: 'relay', tabId: f.tab.id };
    const observation = await f.driver.observeOperation(args, { owner: f.owner });
    assert.deepEqual(observation, { current: false, tabId: f.tab.id,
      documentId: f.pending.documentId, url: f.pending.url });
    const descriptor = await f.handler.describeOperation({ name: 'relay_browser', arguments: args });
    assert.equal(descriptor.applicationPage, undefined);
    assert.equal(descriptor.commit, undefined);
    assert.ok(descriptor.resources.some(resource => resource.key === 'document:' + f.pending.documentId));
  }
  assert.equal(f.windows[0].protocol.length, before);
  const call = { name: 'relay_browser', arguments: f.args };
  const descriptor = await f.handler.describeOperation(call);
  const result = await f.handler(call, { operationDescriptor: descriptor });
  assert.equal(result.success, true, JSON.stringify(result));
  assert.deepEqual(f.windows[0].protocol.slice(before), [
    { method: 'Page.handleJavaScriptDialog', params: { accept: true } },
  ]);
  assert.equal(f.tab.pendingInteraction, null);
  assert.equal(JSON.parse(result.contentItems[0].text).receipt.replayed, false);
});

test('pending dialog preflight preserves owner live document and exact interaction guards', async t => {
  const f = await pendingDialogDescriptionFixture(t), before = f.windows[0].protocol.length;
  const savedWindow = f.tab.window, savedPending = f.tab.pendingInteraction;
  for (const scenario of [
    { args: { interactionId: undefined }, code: 'BROWSER_INTERACTION_CHANGED' },
    { args: { interactionId: 'browser_input_' + randomUUID() }, code: 'BROWSER_INTERACTION_CHANGED' },
    { args: { expectedUrl: 'https://example.test/changed' }, code: 'BROWSER_INPUT_DOCUMENT_CHANGED' },
    { args: { expectedDocumentId: f.tab.id + ':999' }, code: 'BROWSER_INPUT_DOCUMENT_CHANGED' },
    { owner: { ...f.owner, taskId: 'another-task' }, code: 'BROWSER_TAB_OWNERSHIP' },
    { pending: { id: 'browser_input_' + randomUUID() }, code: 'BROWSER_INTERACTION_CHANGED' },
    { pending: { tabId: 'another-tab' }, code: 'BROWSER_INTERACTION_CHANGED' },
    { pending: { url: 'https://example.test/changed' }, code: 'BROWSER_INTERACTION_CHANGED' },
    { pending: { documentId: f.tab.id + ':999' }, code: 'BROWSER_INTERACTION_CHANGED' },
    { tab: { providerKeyProtected: true }, code: 'BROWSER_INPUT_DOCUMENT_CHANGED' },
    { tab: { rendererFailure: { reason: 'crashed' } }, code: 'BROWSER_INPUT_DOCUMENT_CHANGED' },
    { tab: { pendingURL: 'https://example.test/changed' }, code: 'BROWSER_INPUT_DOCUMENT_CHANGED' },
    { tab: { window: null }, code: 'BROWSER_INPUT_DOCUMENT_CHANGED' },
  ]) {
    Object.assign(f.tab, scenario.tab || {});
    if (scenario.pending) f.tab.pendingInteraction = { ...savedPending, ...scenario.pending };
    try {
      await assert.rejects(f.driver.observeOperation({ ...f.args, ...scenario.args },
        { owner: scenario.owner || f.owner }), { code: scenario.code });
    } finally {
      Object.assign(f.tab, { window: savedWindow, pendingInteraction: savedPending,
        providerKeyProtected: false, rendererFailure: null, pendingURL: null });
    }
  }
  assert.equal(f.windows[0].protocol.length, before);
});

test('pending dialog metadata cannot replace recovery receipts or unrelated action inspection', async t => {
  const f = await pendingDialogDescriptionFixture(t), before = f.windows[0].protocol.length;
  let probes = 0;
  const inspect = new Error('Required page inspection remains in force');
  f.driver.currentSubmissionObservations = async () => { probes++; throw inspect; };
  for (const options of [{ recoveryInspection: true }, { receiptBindings: [{ format: 'unsupported' }] }])
    await assert.rejects(f.driver.observeOperation(f.args, { owner: f.owner, ...options }), error => error === inspect);
  for (const pending of [
    { ...f.pending, kind: 'file_chooser' },
    { ...f.pending, kind: 'http_auth' },
    { ...f.pending, status: 'blocked' },
    { ...f.pending, automatic: true },
  ]) {
    f.tab.pendingInteraction = pending;
    await assert.rejects(f.driver.observeOperation(f.args, { owner: f.owner }), error => error === inspect);
  }
  f.tab.pendingInteraction = f.pending;
  const unrelated = { action: 'press', tabId: f.tab.id, key: 'Enter',
    expectedUrl: f.pending.url, expectedDocumentId: f.pending.documentId };
  await assert.rejects(f.driver.observeOperation(unrelated, { owner: f.owner }), error => error === inspect);
  const blocked = await f.driver.perform(unrelated, { owner: f.owner });
  assert.equal(blocked.actionDispatched, false);
  assert.equal(blocked.pendingInteraction.id, f.pending.id);
  assert.equal(probes, 7);
  assert.equal(f.windows[0].protocol.length, before);
});

test('a dialog replaced after description is rejected before the native decision', async t => {
  const f = await pendingDialogDescriptionFixture(t), before = f.windows[0].protocol.length;
  const call = { name: 'relay_browser', arguments: f.args };
  const operationDescriptor = await f.handler.describeOperation(call);
  const replacement = f.driver.setInteraction(f.tab, {
    kind: 'javascript_dialog', status: 'pending', dialogType: 'confirm', automatic: false,
  });
  const result = await f.handler(call, { operationDescriptor });
  assert.equal(result.success, false);
  assert.equal(result.code, 'BROWSER_INTERACTION_CHANGED');
  assert.equal(result.actionDispatched, false);
  assert.equal(f.tab.pendingInteraction.id, replacement.id);
  assert.equal(f.windows[0].protocol.length, before);
});

test('human surface attachment preserves pending prompt and confirm decisions until explicit input', async t => {
  for (const dialogType of ['prompt', 'confirm']) await t.test(dialogType, async t => {
    const f = await pendingDialogDescriptionFixture(t);
    f.pending.dialogType = dialogType;
    rememberFixtureRef(f.driver, f.tab, 'observed-dialog-trigger');
    const before = f.windows[0].protocol.length, revision = f.tab.revision, refs = [...f.tab.refs.keys()];
    await f.driver.setHumanSurface(f.tab, true);
    await f.driver.activate(f.tab, undefined, { forHumanSurface: true });
    assert.equal(f.tab.humanSurface, true);
    assert.equal(f.tab.surfaceNeedsSync, true);
    assert.equal(f.tab.pendingInteraction, f.pending);
    assert.equal(f.tab.revision, revision);
    assert.deepEqual([...f.tab.refs.keys()], refs);
    assert.equal(f.windows[0].protocol.length, before);

    const result = await f.driver.perform(f.args, { owner: f.owner });
    assert.equal(result.receipt.replayed, false);
    assert.equal(result.receipt.interactionId, f.pending.id);
    assert.deepEqual(f.windows[0].protocol.slice(before), [
      { method: 'Page.handleJavaScriptDialog', params: { accept: true } },
    ]);
    assert.equal(f.tab.pendingInteraction, null);
    await f.driver.activate(f.tab);
    assert.equal(f.tab.surfaceNeedsSync, false);
    assert.equal(f.windows[0].protocol.filter(command => command.method === 'Page.handleJavaScriptDialog').length, 1);
  });
});

test('navigation admission does not depend on the previous document or inspect its DOM', async t => {
  const { driver, windows } = await fixture(t), tab = driver.newTab('https://example.test/old'); await tab.loading;
  const browser = new BrowserWorkspace({ driver }), handler = createBrowserToolHandler({ browser }); t.after(() => browser.close());
  const call = { name: 'relay_browser', arguments: { action: 'navigate', tabId: tab.id, url: 'https://example.test/new',
    expectedDocumentId: `${tab.id}:${tab.revision}`, expectedUrl: tab.url } };
  driver.navigationChanged(tab, true);
  driver.currentSubmissionObservations = async () => { assert.equal(tab.window.webContents.getURL(), 'https://example.test/new', 'Navigation must not inspect the old page'); return {}; };
  const descriptor = await handler.describeOperation(call);
  assert.equal(descriptor.commit, undefined);
  assert.ok(descriptor.resources.some(resource => resource.key === `tab:${tab.id}`));
  // Another redirect after admission must not bind navigation to the abandoned URL.
  windows[0].url = tab.url = 'https://example.test/redirect';
  driver.navigationChanged(tab, true);
  assert.equal((await handler.describeOperation(call)).operationKey, descriptor.operationKey);
  let admissions = 0;
  const result = await handler(call, { operationDescriptor: descriptor, onOperationDispatch: () => { admissions++; } });
  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(windows[0].loads.filter(url => url === 'https://example.test/new').length, 1);
  assert.equal(admissions, 1);
  await assert.rejects(driver.observeOperation(call.arguments, { recoveryInspection: true }), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED' });
  await assert.rejects(driver.observeOperation(call.arguments, { receiptBindings: [{ format: 'dom' }] }), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED' });
  await assert.rejects(driver.observeOperation({ ...call.arguments, action: 'click', ref: 'old-control' }), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED' });
});
test('organizational folders preserve ownership and persist independently',async t=>{
 const {driver,directory}=await fixture(t);await driver.init();
 const owner={taskId:'collection-fixture',nodeId:'research',runId:'run'};
 const tab=driver.newTab('https://example.test/',{owner,restore:true});
 const original={owner:structuredClone(tab.owner),folderId:tab.folderId,parentTabId:tab.parentTabId,userPinned:tab.userPinned,humanCreated:tab.humanCreated};
 const router=new BrowserRouter({independent:driver}),workspace=new BrowserWorkspace({driver:router});
 await workspace.perform({action:'collection_create',name:'Research'},{source:'user'});
 const root=driver.status().collections[0];
 await workspace.perform({action:'collection_create',name:'Leads',parentCollectionId:root.id},{source:'user'});
 const child=driver.status().collections[1];
 await workspace.perform({action:'tab_collect',tabId:tab.id,collectionId:child.id},{source:'user'});
 assert.deepEqual({owner:tab.owner,folderId:tab.folderId,parentTabId:tab.parentTabId,userPinned:tab.userPinned,humanCreated:tab.humanCreated},original);
 assert.equal(router.status().tabs[0].collectionId,child.id);
 await assert.rejects(workspace.perform({action:'collection_rename',collectionId:root.id,name:'invalid',parentCollectionId:child.id},{source:'user'}),/itself/);
 assert.equal(root.name,'Research');
 await driver.flushPersistence();
 const saved=JSON.parse(await readFile(path.join(directory,'browser-tabs.json'),'utf8'));
 assert.equal(saved.collections[1].parentId,root.id);assert.equal(saved.tabs[0].collectionId,child.id);
 const restored=await fixture(t);await writeFile(path.join(restored.directory,'browser-tabs.json'),JSON.stringify(saved));await restored.driver.init();
 assert.deepEqual(restored.driver.status().collections,saved.collections);assert.equal(restored.driver.status().tabs[0].collectionId,child.id);assert.deepEqual(restored.driver.status().tabs[0].owner,original.owner);
 await workspace.perform({action:'collection_remove',collectionId:child.id},{source:'user'});
 assert.equal(driver.tabs.size,1);assert.equal(tab.collectionId,root.id);assert.deepEqual(tab.owner,original.owner);
});


test('explicit in-use marks persist without activating pages or changing ownership, and guard cleanup',async t=>{
 const {driver,directory,windows}=await fixture(t);await driver.init();
 const owner={taskId:'in-use-task',runId:'run1',nodeId:'reader'};
 const tab=driver.newTab('https://fixture.invalid/needed',{restore:true,owner});
 const before={owner:structuredClone(tab.owner),folderId:tab.folderId,revision:tab.revision,active:driver.activeTab};
 const mark={action:'tab_mark',tabId:tab.id,inUse:true};
 const saved=await driver.perform(mark,{source:'agent',owner});
 assert.equal(saved.tabs.find(x=>x.tabId===tab.id).inUse,true);assert.deepEqual(saved.receipt.inUseBy,{kind:'task',taskId:owner.taskId,nodeId:owner.nodeId});
 assert.equal(windows.length,0);assert.equal(tab.window,null);assert.equal(tab.revision,before.revision);assert.deepEqual(tab.owner,before.owner);assert.equal(tab.folderId,before.folderId);assert.equal(driver.activeTab,before.active);
 await assert.rejects(driver.perform({action:'close',tabId:tab.id},{source:'agent',owner}),{code:'BROWSER_TAB_IN_USE'});
 await assert.rejects(driver.perform({action:'close',tabId:tab.id},{source:'user',protectInUse:true}),{code:'BROWSER_TAB_IN_USE'});
 await assert.rejects(driver.perform({action:'folder_close',folderId:tab.folderId},{source:'user'}),{code:'BROWSER_TAB_IN_USE'});
 const released=await driver.releaseOwner(owner,{status:'cancelled'});assert.ok(released.retained.some(x=>x.tabId===tab.id));assert.deepEqual(tab.owner,before.owner);
 const file=JSON.parse(await readFile(path.join(directory,'browser-tabs.json'),'utf8'));assert.equal(file.tabs[0].inUse,true);
 await driver.close();const restored=new driver.constructor({dataDir:directory,downloadDir:path.join(directory,'downloads')});
 try{await restored.init();const status=restored.status().tabs.find(x=>x.tabId===tab.id);assert.equal(status.inUse,true);assert.deepEqual(status.inUseBy,saved.receipt.inUseBy);assert.equal(status.suspended,true);
 await restored.perform({action:'tab_mark',tabId:tab.id,inUse:false},{source:'agent',owner:{...owner,runId:'continued-run'}});
 assert.equal(restored.status().tabs.find(x=>x.tabId===tab.id).inUse,false);
 await restored.perform(mark,{source:'user'});
 await assert.rejects(restored.perform({action:'tab_mark',tabId:tab.id,inUse:false},{source:'agent',owner}),{code:'BROWSER_TAB_IN_USE'});
 await restored.perform({action:'close',tabId:tab.id},{source:'user'});assert.equal(restored.tabs.has(tab.id),false);
 }finally{await restored.close();}
});

test('in-use mark blocks automatic suspension and survives save failure without false success',async t=>{
 const {driver,directory}=await fixture(t);await driver.init();const owner={taskId:'mark-task',runId:'run1',nodeId:'agent'};
 const tab=driver.newTab('https://fixture.invalid/mark',{owner});await driver.perform({action:'tab_mark',tabId:tab.id,inUse:true},{source:'agent',owner});
 await assert.rejects(driver.perform({action:'suspend',tabId:tab.id},{source:'agent',owner}),{code:'BROWSER_TAB_IN_USE'});
 assert.equal(driver.suspendTab(tab,{automatic:true}).suspended,false);assert.ok(tab.window);assert.match(driver.cleanupRuntimeReason(tab),/in use/);
 const target=path.join(directory,'browser-tabs.json');await rm(target);await mkdir(target);
 await assert.rejects(driver.perform({action:'tab_mark',tabId:tab.id,inUse:false},{source:'agent',owner}),{code:'BROWSER_SAVE_FAILED'});
 assert.equal(driver.status().tabs.find(x=>x.tabId===tab.id).inUse,false);assert.equal(driver.status().persistence.healthy,false);
 await rm(target,{recursive:true});await driver.flushPersistence();
});


test('model browser tool marks exact owned tab through host/router without navigation and releases its own mark',async t=>{
 const {driver,windows}=await fixture(t);await driver.init();const owner={taskId:'tool-mark',runId:'run',nodeId:'worker'};
 const tab=driver.newTab('https://fixture.invalid/tool-mark',{restore:true,owner});
 const router=new BrowserRouter({independent:driver}),browser=new BrowserWorkspace({driver:router}),handler=createBrowserToolHandler({browser,owner});
 const call=inUse=>handler({name:'relay_browser',arguments:{action:'tab_mark',browser:'relay',tabId:tab.id,inUse}});
 const receipt=await call(true);assert.equal(receipt.success,true);assert.equal(driver.tabs.get(tab.id).inUse,true);assert.equal(windows.length,0);
 await call(false);assert.equal(driver.tabs.get(tab.id).inUse,false);
 await driver.perform({action:'tab_mark',tabId:tab.id,inUse:true},{source:'user'});
 const denied=await call(false);assert.equal(denied.success,false);assert.equal(driver.tabs.get(tab.id).inUse,true);
});

test('human popup attachment survives redirect during viewport setup without dispatching input',async t=>{
 const {BrowserSurfaceHost}=await import('../desktop/browser-surface.mjs');
 for(const stage of ['viewport','set','clear'])await t.test(stage,async t=>{
  let changed=false;const change=s=>{if(!changed){changed=true;s.tab.revision++;s.window.url='https://identity.example.test/redirected';}};
  const f=await popupViewportFixture(t,{readViewport:async s=>{if(stage==='viewport')change(s);},command:async(method,_p,s)=>{if(method==='Emulation.'+(stage==='set'?'setDeviceMetricsOverride':'clearDeviceMetricsOverride')&&stage!=='viewport')change(s);}});
  const host={isDestroyed:()=>false,getContentSize:()=>[1200,900]};let attached=false;
  f.tab.window.liveSurface=true;f.tab.window.attach=()=>{attached=true;};f.tab.window.hide=()=>{attached=false;};
  const surface=new BrowserSurfaceHost(f.driver);
  const result=await surface.perform(host,{action:'attach',tabId:f.tab.id,bounds:{x:0,y:100,width:1000,height:700}});
  assert.equal(result.attached,true);assert.equal(attached,true);assert.equal(f.tab.popupViewport.ready,true);assert.equal(f.emulated,false);
  assert.equal(f.window.protocol.some(c=>c.method.startsWith('Input.')),false);
  await assert.rejects(f.driver.perform({action:'type',...f.guard,text:'Must not arrive'}),{code:'BROWSER_INPUT_DOCUMENT_CHANGED'});
  assert.equal(f.window.protocol.some(c=>c.method.startsWith('Input.')),false);
 });
});

test('stale click waits for an in-flight route and returns the destination without replay', async t => {
  const f = await observedSelectFixture(t, ['Original']);
  const wc = f.tab.window.webContents;
  const browser = new BrowserWorkspace({ driver: f.driver }); t.after(() => browser.close());
  const handler = createBrowserToolHandler({ browser });
  const call = args => handler({ name: 'relay_browser', arguments: { tabId: f.tab.id, ...args } });
  const initial = JSON.parse((await call({ action: 'snapshot' })).contentItems[0].text);

  f.driver.retireAllReferences(f.tab);
  let loading = true, settleCalls = 0;
  wc.isLoadingMainFrame = () => loading;
  const quiet = f.driver.waitForTopNavigationQuiet.bind(f.driver);
  f.driver.waitForTopNavigationQuiet = (tab, signal) => {
    settleCalls++;
    const ready = quiet(tab, signal, { quietMs: 10, maxMs: 500 });
    setImmediate(() => {
      f.controls[0].getAttribute = key => key === 'aria-label' ? 'Destination ready' : null;
      loading = false;
      wc.emit('did-frame-finish-load', {}, true);
    });
    return ready;
  };
  f.driver.pointerInput = () => assert.fail('A stale click must not dispatch or replay');
  const result = await call({ action: 'click', ref: initial.frames[0].elements[0].ref });
  const failed = JSON.parse(result.contentItems[0].text);
  assert.equal(result.success, false);
  assert.equal(result.actionDispatched, false);
  assert.equal(settleCalls, 1);
  assert.equal(failed.recovery.observation.frames[0].elements[0].name, 'Destination ready');
});

test('an unsettled recovery read does not publish actionable browser refs', async t => {
  const f = await observedSelectFixture(t, ['Original']);
  const browser = new BrowserWorkspace({ driver: f.driver }); t.after(() => browser.close());
  const handler = createBrowserToolHandler({ browser });
  const call = args => handler({ name: 'relay_browser', arguments: { tabId: f.tab.id, ...args } });
  const initial = JSON.parse((await call({ action: 'snapshot' })).contentItems[0].text);
  f.driver.retireAllReferences(f.tab);
  f.tab.window.webContents.isLoadingMainFrame = () => true;
  const quiet = f.driver.waitForTopNavigationQuiet.bind(f.driver);
  f.driver.waitForTopNavigationQuiet = (tab, signal) => quiet(tab, signal, { quietMs: 10, maxMs: 20 });
  f.driver.snapshot = () => assert.fail('No snapshot on an unsettled page');
  f.driver.pointerInput = () => assert.fail('A stale click must not dispatch or replay');
  const result = await call({ action: 'click', ref: initial.frames[0].elements[0].ref });
  const failed = JSON.parse(result.contentItems[0].text);
  assert.equal(result.actionDispatched, false);
  assert.equal(failed.recovery.navigationUnsettled, true);
  assert.equal(failed.recovery.observation, undefined);
  assert.equal(failed.recovery.nextCall.action, 'snapshot');
});

test('agent upload derives guards only from the current ref on the exact owned tab', async t => {
  const { driver, directory } = await fixture(t);
  const first = driver.newTab('https://example.test/first');
  const second = driver.newTab('https://example.test/second');
  await Promise.all([first.loading, second.loading]);
  const browser = new BrowserWorkspace({ driver }); t.after(() => browser.close());
  rememberFixtureRef(driver, first, 'observed-file');
  const file = path.join(directory, 'chosen.txt'); await writeFile(file, 'Fixture file');
  const request = { action: 'upload', tabId: first.id, ref: 'observed-file', paths: [file] };
  let pathChecks = 0; const options = { validateUploadPath: async () => { pathChecks++; } };
  assert.deepEqual(driver.bindObservedUploadRef(request), { expectedUrl: first.url, expectedDocumentId: `${first.id}:${first.revision}` });
  await assert.rejects(browser.perform({ ...request, tabId: second.id }, options), { code: 'BROWSER_REF_STALE', actionDispatched: false });
  await assert.rejects(browser.perform({ ...request, expectedUrl: first.url }, options), { code: 'BROWSER_VALIDATION', actionDispatched: false });
  driver.navigationChanged(first, true);
  await assert.rejects(browser.perform(request, options), { code: 'BROWSER_REF_STALE', actionDispatched: false });
  assert.equal(pathChecks, 0, 'Stale or mismatched targets must fail before checking a file path.');
});

test('a native popup is attributed during click and inspection is a separate tool observation',async t=>{
 const {driver,Window}=await fixture(t);
 const owner=taskOwner('popup-trace'), browser=new BrowserWorkspace({driver:new BrowserRouter({independent:driver})});
 t.after(()=>browser.close());
 const parent=await driver.perform({action:'open',url:'https://task.example/'},{owner});
 const tab=driver.tabs.get(parent.tabId),events=[];
 const handler=createBrowserToolHandler({browser,owner,onObservation:(event,callId)=>events.push({event,callId})});
 const call=(action,tabId,callId,extra={})=>handler({name:'relay_browser',callId,arguments:{action,tabId,...extra}});
 const openPopup=()=>{
  const response=tab.window.webContents.openHandler({url:'https://task.example/popup'});
  const childWindow=new Window(response.overrideBrowserWindowOptions);
  tab.window.webContents.emit('did-create-window',childWindow,{url:'https://task.example/popup'});
  return [...driver.tabs.values()].find(item=>item.window===childWindow);
 };
 const background=openPopup(); assert.equal(events.length,0,'outside input is not attributed');
 driver.browserPoint=async()=>({x:10,y:10});
 driver.pointerTarget=async()=>({point:{x:10,y:10},close:async()=>{}});
 driver.capture=async()=>({retries:0});
 const prepare=driver.element.bind(driver);driver.element=async(target,args,action,...rest)=>action==='prepare'
  ? {frame:target.window.webContents.mainFrame,result:{x:10,y:10}} : prepare(target,args,action,...rest);
 const originalSnapshot=driver.snapshot.bind(driver);driver.snapshot=async (target,...args)=>{
  const r=await originalSnapshot(target,...args);
  return {...r,frames:[{observation:'content-observed',elements:[]}]};
 };
 let child;
 driver.clickPoint=async()=>{child=openPopup();};
 rememberFixtureRef(driver,tab,'test-control');
 const click=await call('click',tab.id,'click-call',{ref:'test-control'});
 assert.equal(click.success,true,JSON.parse(click.contentItems[0].text).error);
 assert.deepEqual(events.filter(x=>x.event.type==='browser.destination'),[{callId:'click-call',
  event:{type:'browser.destination',action:'click',phase:'popup-during-click',sourceTabId:tab.id,tabId:child.id}}]);
 assert.ok(!events.some(x=>x.event.tabId===background.id));
 const snapshot=await call('snapshot',child.id,'inspect-call');
 assert.equal(snapshot.success,true,JSON.parse(snapshot.contentItems[0].text).error);
 assert.deepEqual(events.filter(x=>x.event.phase==='inspection-returned'),[{callId:'inspect-call',
  event:{type:'browser.destination',action:'snapshot',phase:'inspection-returned',tabId:child.id}}]);
});
test('capture timeout tags pre-pointer capture, but not screenshot or a timed out pointer reply', async t => {
  const { driver, windows } = await fixture(t), tab=driver.newTab('https://careers.example.test/application');
  await tab.loading;
  const timeout=()=>Object.assign(new Error('Test capture deadline'), {code:'BROWSER_CAPTURE_TIMEOUT'});
  const guard={action:'click',tabId:tab.id,expectedUrl:tab.url,expectedDocumentId:tab.id+':'+tab.revision};
  rememberFixtureRef(driver,tab,'submit');
  driver.element=async()=>({frame:{},result:{x:20,y:20}});
  driver.browserPoint=async()=>({x:20,y:20});
  const contents=windows[0].webContents, original=contents.capturePage;
  contents.capturePage=async()=>{throw timeout();};
  let dispatched=0;
  driver.pointerInput=async()=>{dispatched++;throw timeout();};
  await assert.rejects(driver.perform({...guard,ref:'submit'}),e=>e.code==='BROWSER_CAPTURE_TIMEOUT'&&e.pointerStage===undefined&&e.inputDispatched===undefined);
  await assert.rejects(driver.perform({...guard,x:20,y:20}),e=>e.code==='BROWSER_CAPTURE_TIMEOUT'&&e.pointerStage==='pre-pointer-capture'&&e.inputDispatched===undefined&&e.actionDispatched===undefined);
  await assert.rejects(driver.perform({...guard,action:'screenshot'}),e=>e.code==='BROWSER_CAPTURE_TIMEOUT'&&e.pointerStage===undefined&&e.inputDispatched===undefined);
  assert.equal(dispatched,1, 'Only the semantic target reaches native input; capture failures still prevent coordinate input.');
  contents.capturePage=original;
  await assert.rejects(driver.perform({...guard,ref:'submit'}),e=>e.code==='BROWSER_CAPTURE_TIMEOUT'&&e.pointerStage===undefined&&e.inputDispatched===undefined);
  assert.equal(dispatched,2);
});
test('input binding diagnostics distinguish bad shape, URL, obsolete document and same-document missing ref without dispatch', async t => {
  const {driver,windows}=await fixture(t),tab=driver.newTab('https://careers.example.test/application');
  await tab.loading;
  const before=tab.revision, observed={action:'fill',tabId:tab.id,expectedUrl:tab.url,expectedDocumentId:tab.id+':'+before,ref:'known',text:'inert'};
  rememberFixtureRef(driver,tab,'known');
  let elementCalls=0;
  driver.element=async()=>{elementCalls++;assert.fail('must not touch the page');};
  const check=async (args,reason,requestedRevision,currentRevision,binding={})=>{
    await assert.rejects(driver.perform(args), cause=>{
      assert.equal(cause.code,'BROWSER_INPUT_DOCUMENT_CHANGED');
      assert.equal(cause.actionDispatched,false);
      assert.deepEqual(JSON.parse(JSON.stringify(cause.browserReferenceDiagnostic)),{...binding,reason,requestedRevision,currentRevision});
      return true;
    });
  };
  const stillBound={observedRevision:before,topUrlChanged:false,frameUrlChanged:false,frameLineageChanged:false};
  await check({...observed,expectedUrl:undefined},'input-identity-invalid',before,before,stillBound);
  await check({...observed,expectedUrl:'https://other.example.test/application'},'input-url-mismatch',before,before,stillBound);
  await check({...observed,ref:'not-in-the-current-snapshot'},'input-reference-mismatch',before,before);
  driver.navigationChanged(tab,true);
  await check(observed,'input-document-mismatch',before,tab.revision,{observedRevision:before,retiredAtRevision:tab.revision});
  assert.ok(tab.revision>before);
  assert.equal(elementCalls,0);
  assert.equal(windows[0].protocol.filter(call=>call.method.startsWith('Input.')).length,0);
});


test('pointer preparation avoids unnecessary centering for a currently visible control but preserves covered-target handling',async t=>{
  const visible=await goalPointerFixture(t,{covered:false});
  const clicked=await visible.wrapped(visible.original);
  assert.equal(clicked.success,true,JSON.stringify(clicked));
  assert.deepEqual(JSON.parse(JSON.stringify(visible.scrollAlignments)),[{block:'nearest',inline:'nearest',behavior:'instant'}]);
  const covered=await goalPointerFixture(t);
  const denied=await covered.wrapped(covered.original);
  assert.equal(denied.success,false);
  assert.equal(denied.code,'BROWSER_TARGET_COVERED');
  assert.deepEqual(JSON.parse(JSON.stringify(covered.scrollAlignments)),[{block:'center',inline:'center',behavior:'instant'}]);
});


function capacityDataProof(tab,{eligible=true,type='application/rss+xml',probe}={}){
  const wc=tab.window.webContents;
  wc.navigationHistory={getAllEntries:()=>[{url:'about:blank'},{url:wc.getURL()}],canGoBack:()=>true,canGoForward:()=>false};
  const original=wc.executeJavaScript;
  wc.executeJavaScript=async script=>script.includes('inspectReloadableDataDocument')
    ? (probe?await probe():{eligible,type}) : original(script);
}
function capacityFrameCommand(method,_params,window){
  if(method==='Page.getFrameTree')return {frameTree:{frame:{id:'main',loaderId:'loader',url:window.url,mimeType:window.url?.includes('/feed')?'application/rss+xml':'text/html'}}};
  return {};
}
test('live task capacity automatically suspends observed untouched data tabs without deleting saved pages or touching HTML forms',async t=>{
  const {driver}=await fixture(t,{command:capacityFrameCommand,limits:{maxLiveTabs:2}});await driver.init();
  const owner=taskOwner('capacity-cache');
  const first=await driver.perform({action:'open',url:'https://feeds.example/feed-one'},{owner});
  const firstTab=driver.tabs.get(first.tabId),originalWindow=firstTab.window;
  assert.ok(firstTab.capacityReadOnlyOpen,'open produced current observed-document provenance');
  capacityDataProof(firstTab);
  const form=await driver.perform({action:'open',url:'https://forms.example/apply'},{owner});
  const formTab=driver.tabs.get(form.tabId),formWindow=formTab.window;
  capacityDataProof(formTab,{type:'text/html'});
  const third=await driver.perform({action:'open',url:'https://feeds.example/feed-two'},{owner:{...owner,runId:'next-run'}});
  assert.equal(third.url,'https://feeds.example/feed-two');
  assert.equal(third.capacityReclamation.tabId,first.tabId);
  assert.equal(third.capacityReclamation.suspended,true);
  assert.ok(originalWindow.isDestroyed());
  assert.equal(firstTab.window,null);
  assert.equal(firstTab.pendingURL,first.url);
  assert.equal(driver.tabs.size,3);
  assert.equal(driver.status().capacity.live,2);
  assert.equal(formTab.window,formWindow);
  assert.ok(!formWindow.isDestroyed());
  capacityDataProof(driver.tabs.get(third.tabId));
  const resumed=await driver.perform({action:'read',tabId:first.tabId},{owner:{...owner,runId:'next-run'}});
  assert.equal(resumed.url,first.url);
  assert.equal(resumed.tabId,first.tabId);
  assert.equal(resumed.capacityReclamation.tabId,third.tabId);
  assert.equal(driver.status().capacity.live,2);
  assert.equal(driver.tabs.size,3);
  assert.equal(driver.tabs.get(third.tabId).window,null);
  assert.notEqual(firstTab.window,originalWindow);
  assert.equal(formTab.window,formWindow);
});

for(const kind of ['pinned','in-use','uncertain-effect','wrong-mime','interactive-data','changed-document','navigation-history','missing-provenance','sibling-owner','user-action']){
 test('automatic capacity reclamation preserves protected or insufficiently observed page: '+kind,async t=>{
  const {driver}=await fixture(t,{command:capacityFrameCommand,limits:{maxLiveTabs:1}});await driver.init();
  const owner=taskOwner('capacity-protection');
  const first=await driver.perform({action:'open',url:kind==='wrong-mime'?'https://forms.example/apply':'https://feeds.example/feed-one'},{owner});
  const tab=driver.tabs.get(first.tabId),window=tab.window;
  capacityDataProof(tab,{eligible:kind!=='interactive-data',probe:kind==='changed-document'?async()=>{tab.revision++;return {eligible:true,type:'application/rss+xml'};}:undefined});
  if(kind==='pinned')tab.userPinned=true;
  if(kind==='in-use')tab.inUse=true;
  if(kind==='uncertain-effect')tab.adoptionUncertainEffects=true;
  if(kind==='navigation-history')tab.window.webContents.navigationHistory.getAllEntries=()=>[{url:'https://other.example/old'},{url:first.url}];
  if(kind==='missing-provenance')tab.capacityReadOnlyOpen=null;
  if(kind==='user-action')await driver.perform({action:'read',tabId:first.tabId},{source:'user'});
  const next=kind==='sibling-owner'?{...owner,nodeId:'different-worker'}:owner;
  await assert.rejects(driver.perform({action:'open',url:'https://feeds.example/feed-two'},{owner:next}),{code:'BROWSER_LIVE_LIMIT',actionDispatched:false});
  assert.equal(tab.window,window);
  assert.ok(!window.isDestroyed());
  assert.equal(driver.tabs.size,1);
  assert.equal(driver.status().capacity.live,1);
 });
}

test('wait without text returns a bounded fresh observation instead of a validation failure', async t => {
  const {driver} = await fixture(t), tab = driver.newTab('https://example.test/form');
  await tab.loading;
  const result = await driver.perform({action:'wait',tabId:tab.id,timeoutMs:100});
  assert.equal(result.waitMode,'observe');
  assert.equal(result.waitedMs,100);
  assert.equal(result.tabId,tab.id);
  assert.ok(Array.isArray(result.frames));
  assert.equal(Object.hasOwn(result,'matched'),false);
});
test('reference-bound keyboard input survives only unrelated frame changes with exact focus proof', async t => {
  const {driver,windows} = await fixture(t);
  const tab = driver.newTab('https://example.test/form'); await tab.loading;
  const main = tab.window.webContents.mainFrame, child={processId:7,routingId:21,url:'https://ads.example.test/',parent:main};
  main.framesInSubtree=[main,child];
  rememberFixtureRef(driver,tab,'field');
  const guard={action:'fill',ref:'field',tabId:tab.id,expectedDocumentId:tab.id+':'+tab.revision,expectedUrl:tab.url,text:'hello'};
  driver.navigationChanged(tab,false,7,21,child.url,'frame-navigation');
  assert.doesNotThrow(()=>driver.assertInputDocument(tab,guard));
  assert.throws(()=>driver.assertInputDocument(tab,{...guard,action:'type',ref:undefined}),{code:'BROWSER_INPUT_DOCUMENT_CHANGED'});
  let focused=true,verifications=0;
  driver.element=async(_tab,args,action)=>{assert.equal(action,'keyboard-verify');assert.equal(args.ref,'field');verifications++;return {result:{focused}}};
  await driver.cdp(tab,'Input.insertText',{text:'hello'},undefined,guard);
  assert.equal(verifications,1);
  focused=false;
  const before=windows[0].protocol.filter(x=>x.method==='Input.insertText').length;
  await assert.rejects(driver.cdp(tab,'Input.insertText',{text:'no'},undefined,guard),{code:'BROWSER_INPUT_FOCUS_CHANGED',inputDispatched:false});
  assert.equal(windows[0].protocol.filter(x=>x.method==='Input.insertText').length,before);
  driver.navigationChanged(tab,true);
  await assert.rejects(driver.cdp(tab,'Input.insertText',{text:'no'},undefined,guard),{code:'BROWSER_INPUT_DOCUMENT_CHANGED'});
});

test('host pre-pointer identity mismatch is recoverable without claiming preparation had no effect', async t => {
  const f=await goalPointerFixture(t,{covered:false,pointerMismatch:true});
  const result=await f.wrapped(f.original),body=JSON.parse(result.contentItems[0].text);
  assert.equal(result.success,false);
  assert.equal(result.code,'BROWSER_REF_STALE');
  assert.equal(body.inputDispatched,false);
  assert.equal(body.pointerStage,'pre-pointer-identity');
  assert.equal(body.actionDispatched,undefined);
  assert.equal(f.tab.window.protocol.filter(c=>c.method==='Input.dispatchMouseEvent').length,0);
  assert.equal(f.run.goalEvidence.at(-1).kind,'recoverable_no_input');
  assert.deepEqual(f.conversations.states.root.goalUnresolvedEffects||[],[]);
});

test('an observed reference reaches native identity proof even when bitmap capture is unavailable', async t => {
  const f = await goalPointerFixture(t, { covered: false, embeddedCandidates: 1 });
  f.tab.window.webContents.capturePage = async () => { throw Error('Bitmap path unavailable'); };
  const result = await f.wrapped(f.original);
  assert.equal(result.success, true);
  assert.equal(f.tab.window.protocol.filter(call => call.method === 'Input.dispatchMouseEvent' && call.params.type === 'mousePressed').length, 1);
  assert.equal(f.captures(), 0);
});


test('agent screenshots honor optional observed URL and document identity without enabling human preview',async t=>{
 const {driver}=await fixture(t),tab=driver.newTab('https://example.test/guarded-screenshot');
 await tab.loading;
 const wc=tab.window.webContents;
 let copies=0;const original=wc.capturePage.bind(wc);
 wc.capturePage=async(...args)=>{copies++;return original(...args)};
 const guard={action:'screenshot',tabId:tab.id,expectedUrl:wc.getURL(),expectedDocumentId:tab.id+':'+tab.revision};
 const result=await driver.perform(guard,{source:'agent'});
 assert.match(result.imageUrl,/^data:image\/png;base64,/);assert.equal(copies,1);
 const wrong={...guard,expectedDocumentId:tab.id+':wrong'};
 await assert.rejects(driver.perform(wrong,{source:'agent'}),{code:'BROWSER_INPUT_DOCUMENT_CHANGED'});
 await assert.rejects(driver.perform({...guard,expectedUrl:'https://example.test/other'},{source:'agent'}),{code:'BROWSER_INPUT_DOCUMENT_CHANGED'});
 assert.equal(copies,1,'stale guards must be rejected before capture');
 assert.equal(tab.window.protocol.some(x=>x.method.startsWith('Input.')),false,'no page input');
});


test('browser tool wrapper accepts screenshot document guards without human preview and rejects stale bindings',async t=>{
 const f=await fixture(t),tab=f.driver.newTab('https://example.test/guarded-wrapper-screenshot');await tab.loading;
 const browser=new BrowserWorkspace({driver:new BrowserRouter({independent:f.driver})});t.after(()=>browser.close());
 const wc=tab.window.webContents;
 let captures=0;const original=wc.capturePage.bind(wc);wc.capturePage=async(...args)=>{captures++;return original(...args);};
 const request={action:'screenshot',browser:'relay',tabId:tab.id,expectedUrl:wc.getURL(),expectedDocumentId:tab.id+':'+tab.revision};
 const captured=await browser.perform(request,{source:'user'});
 assert.match(captured.imageUrl,/^data:image\/png;base64,/);assert.equal(captures,1);
 assert.equal(captured.documentId,request.expectedDocumentId);
 await assert.rejects(browser.perform({...request,expectedDocumentId:tab.id+':retired'},{source:'user'}),{code:'BROWSER_INPUT_DOCUMENT_CHANGED'});
 assert.equal(captures,1);
});

test('native guarded browser read accepts current identity and rejects stale identity',async t=>{
 const {driver}=await fixture(t);await driver.init();
 const owner={taskId:'read-task',runId:'read-run',nodeId:'agent',conversationId:'read-task'};
 const tab=driver.newTab('https://fixture.example.test/profile',{owner});await tab.loading;
 const valid={action:'read',tabId:tab.id,expectedUrl:tab.url,expectedDocumentId:tab.id+':'+tab.revision};
 const result=await driver.perform(valid,{owner});assert.equal(result.tabId,tab.id);
 await assert.rejects(driver.perform({...valid,expectedDocumentId:tab.id+':0',expectedUrl:'https://other.fixture.test/'},{owner}),{code:'BROWSER_INPUT_DOCUMENT_CHANGED'});
});
test('covered page modal returns actionable blocker evidence without dispatch',async t=>{
 const f=await goalPointerFixture(t,{modal:true});
 const first=await f.wrapped(f.original),body=JSON.parse(first.contentItems[0].text);
 assert.equal(first.success,false);assert.equal(first.code,'BROWSER_TARGET_COVERED');
 assert.equal(body.inputDispatched,false);assert.equal(body.actionDispatched,undefined);
 assert.deepEqual(JSON.parse(JSON.stringify(body.blocker)),{modalPresent:true,viewportOverlay:true,outOfViewport:false});
 assert.match(body.recovery.hint,/Check whether it covers this target.*relevant visible controls/);
 assert.equal(f.tab.window.protocol.filter(call=>call.method==='Input.dispatchMouseEvent'&&call.params.type==='mousePressed').length,0);
 const safe=await goalPointerFixture(t);const blocked=await safe.wrapped(safe.original),other=JSON.parse(blocked.contentItems[0].text);
 assert.equal(other.blocker.modalPresent,false);
});

test('a top-level replacement commit beats the superseded loadURL abort', async t => {
  const source = 'https://jobs.test/starting', destination = 'https://jobs.test/current';
  const { driver } = await fixture(t, { loadURL: async (url, window) => {
    if (url !== source) return;
    window.url = destination;
    window.webContents.emit('did-frame-navigate', {}, destination, 200, 'OK', true, 1, 1);
    throw Object.assign(new Error("ERR_ABORTED (-3) loading '" + source + "'"), { code: 'ERR_ABORTED', errno: -3 });
  } });
  const tab = driver.newTab(source);
  await tab.loading;
  const result = await driver.perform({ action: 'snapshot', tabId: tab.id }, { source: 'user' });
  assert.equal(result.url, destination);
  assert.equal(tab.loadError ?? null, null);
  assert.equal(tab.window.loads.filter(url => url === source).length, 1);
});

test('an abort without a replacement remains a failure until a top-level page actually commits', async t => {
  const source = 'https://jobs.test/aborted', destination = 'https://jobs.test/replacement';
  const { driver } = await fixture(t, { loadURL: async url => {
    if (url === source) throw Object.assign(new Error("ERR_ABORTED (-3) loading '" + source + "'"), { code: 'ERR_ABORTED', errno: -3 });
  } });
  const tab = driver.newTab(source);
  await tab.loading;
  const read = () => driver.perform({ action: 'snapshot', tabId: tab.id }, { source: 'user' });
  await assert.rejects(read(), { code: 'BROWSER_NAVIGATION_FAILED' });
  const window = tab.window;
  window.webContents.emit('did-frame-navigate', {}, destination, 200, 'OK', false, 2, 2);
  await assert.rejects(read(), { code: 'BROWSER_NAVIGATION_FAILED' });
  window.url = destination;
  window.webContents.emit('did-frame-navigate', {}, destination, 200, 'OK', true, 1, 1);
  assert.equal((await read()).url, destination);
  assert.equal(window.loads.filter(url => url === source).length, 1);
});

test('guarded directional scroll dispatches only on the current page through the browser workspace and router', async t => {
  const { driver, windows } = await fixture(t);
  const owner = { taskId: 'active-role', nodeId: 'agent', runId: 'run' };
  const tab = driver.newTab('https://example.test/application', { owner }); await tab.loading;
  const browser = new BrowserWorkspace({ driver: new BrowserRouter({ independent: driver }) });
  t.after(() => browser.close());
  let dispatched = 0;
  const contents = windows[0].webContents;
  const execute = contents.executeJavaScript;
  contents.executeJavaScript = async script => {
    if (!script.includes('document.scrollingElement||document.documentElement')) return execute(script);
    dispatched++;
    return { scrollY: 240, scrollX: 0 };
  };
  const request = { action: 'scroll', browser: 'relay', direction: 'down', amount: 240, tabId: tab.id,
    expectedUrl: tab.window.url, expectedDocumentId: tab.id + ':' + tab.revision };
  const result = await browser.perform(request, { source: 'agent', owner });
  assert.deepEqual(result.receipt, { scrollY: 240, scrollX: 0 });
  assert.equal(dispatched, 1);
  for (const stale of [{expectedUrl: 'https://example.test/other'}, {expectedDocumentId: tab.id + ':stale'}])
    await assert.rejects(browser.perform({ ...request, ...stale }, { source: 'agent', owner }), {
      code: 'BROWSER_INPUT_DOCUMENT_CHANGED', actionDispatched: false,
    });
  assert.equal(dispatched, 1);
});


test('diagnostic producer preserves covered reveal cause when optional modal inspection fails', async t => {
  const f = await goalPointerFixture(t), doc = f.control.ownerDocument;
  doc.defaultView = { innerWidth:1280,innerHeight:900,scrollX:0,scrollY:0,
    getComputedStyle: () => ({overflowX:'hidden',overflowY:'auto',display:'block',visibility:'visible'}) };
  const pane = {parentElement:null,getRootNode:()=>doc,ownerDocument:doc,scrollLeft:0,scrollTop:500,
    clientWidth:600,clientHeight:400,scrollWidth:600,scrollHeight:900,
    getBoundingClientRect:()=>({x:0,y:0,width:600,height:400})};
  f.control.parentElement=pane;
  f.control.getBoundingClientRect=()=>({x:10,y:950,width:100,height:20});
  doc.querySelectorAll = () => { throw Error('PRIVATE_MODAL_QUERY'); };
  await assert.rejects(f.driver.perform(f.original.arguments), cause => {
    assert.equal(cause.code,'BROWSER_TARGET_COVERED');
    assert.equal(cause.inputDispatched,false);assert.equal(cause.actionDispatched,undefined);
    assert.equal(cause.pointerStage,'pre-pointer-identity');
    assert.deepEqual(cause.blocker,{outOfViewport:true});
    assert.deepEqual(cause.revealDiagnostic.targetBefore,{x:10,y:950,width:100,height:20});
    assert.deepEqual(cause.revealDiagnostic.targetAfter,cause.revealDiagnostic.targetBefore);
    assert.equal(cause.revealDiagnostic.alignment,'center');
    assert.equal(cause.revealDiagnostic.scrollContainers[0].beforeY,500);
    assert.equal(cause.revealDiagnostic.scrollContainers[0].afterY,500);
    assert.equal(cause.revealDiagnostic.scrollContainers[0].maxY,500);
    assert.equal(cause.revealDiagnostic.scrollContainers[0].clippedY,true);
    assert.ok(cause.diagnosticFailures.some(x=>x.stage==='blocker-inspection'&&x.category==='exception'));
    assert.doesNotMatch(JSON.stringify(cause),/PRIVATE_MODAL_QUERY/);return true;
  });
  assert.equal(f.scrolls(),1);
  assert.equal(f.tab.window.protocol.some(x=>x.method.startsWith('Input.')),false);
});

test('diagnostic producer labels native lookup units and measured renderer identity without accepting disagreement', async t => {
  const f=await goalPointerFixture(t,{covered:false,pointerMismatch:'different-native-hit'});
  await assert.rejects(f.driver.perform(f.original.arguments), cause => {
    const d=cause.browserReferenceDiagnostic;
    assert.equal(cause.code,'BROWSER_REF_STALE');assert.equal(cause.inputDispatched,false);
    assert.equal(d.pointerCoordinateUnit,'css-px');assert.equal(d.pointerLookupRoundingUnit,'centi-css-px');
    assert.equal(d.pointerInputX,32);assert.equal(d.pointerInputY,20);
    assert.equal(d.pointerLocalX,32);assert.equal(d.pointerLocalY,20);
    assert.equal(d.pointerLookupX,32);assert.equal(d.pointerLookupY,260);
    assert.equal(d.pointerLookupRoundingY,-50);
    assert.equal(d.pointerNativeNodeType,1);assert.equal(d.pointerNativeConnected,true);
    assert.equal(d.pointerTargetConnected,true);assert.equal(d.pointerSameDocument,true);
    assert.equal(d.pointerStateDocumentMatches,true);
    assert.equal(d.pointerResolvedObject,'node');
    assert.equal(d.pointerRendererHit,'target');assert.equal(d.pointerRecovery,'retry-failed');
    assert.equal(d.pointerRecoveryDistance,28);
    assert.doesNotMatch(JSON.stringify(cause),/PRIVATE_FIXED_OVERLAY/);return true;
  });
  assert.equal(f.tab.window.protocol.some(x=>x.method.startsWith('Input.')),false);
});

test('diagnostic producer keeps original pointer failure and separate covered recovery preparation', async t => {
  const f=await goalPointerFixture(t,{covered:false,pointerMismatch:'different-native-hit'});
  let reveals=0,offscreen=false;
  f.control.scrollIntoView=()=>{if(++reveals===2)offscreen=true;};
  f.control.getBoundingClientRect=()=>({x:10,y:offscreen?950:10,width:100,height:20});
  await assert.rejects(f.driver.perform(f.original.arguments), cause => {
    assert.equal(cause.code,'BROWSER_REF_STALE');assert.equal(cause.inputDispatched,false);
    const d=cause.browserReferenceDiagnostic;
    assert.equal(d.pointerVerification,'hit-mismatch');assert.equal(d.pointerRecovery,'preparation-failed');
    assert.equal(d.pointerRecoveryFailure.stage,'reveal');assert.equal(d.pointerRecoveryFailure.cause,'target-covered');
    assert.equal(d.pointerRecoveryFailure.blocker.outOfViewport,true);
    assert.equal(d.pointerRecoveryFailure.revealDiagnostic.targetAfter.y,950);return true;
  });
  assert.equal(reveals,2);
  assert.equal(f.tab.window.protocol.some(x=>x.method.startsWith('Input.')),false);
});

test('native Enter retains acknowledged keyDown when the observed control becomes stale before char', async t => {
  for (const phase of ['before-keydown','after-keydown']) await t.test(phase, async t => {
    let connected=true;
    const native=[];
    const {driver}=await fixture(t,{command:async(method,params)=>{
      if(method==='Input.dispatchKeyEvent'){
        native.push(params.type);
        if(params.type==='keyDown')connected=false;
      }
      return {};
    }});
    const tab=driver.newTab('https://key-sequence.test/');await tab.loading;
    const frame=tab.window.webContents.mainFrame;
    rememberFixtureRef(driver,tab,'field');
    frame.executeJavaScript=async script=>{
      if(script.includes(',"focus",')){
        if(phase==='before-keydown')connected=false;
        return {focused:true};
      }
      if(!connected)return {__blackiceElementError:{message:'The observed control was replaced.',
        code:'BROWSER_REF_STALE',inputDispatched:false,controlBindingCause:'control-disconnected'}};
      return {focused:true,documentFocused:true};
    };
    await assert.rejects(driver.perform({action:'press',tabId:tab.id,ref:'field',key:'Enter',
      expectedUrl:tab.url,expectedDocumentId:tab.id+':'+tab.revision}),cause=>{
      assert.equal(cause.code,'BROWSER_REF_STALE','the genuine later control refusal remains visible');
      assert.match(cause.message,/observed control was replaced/);
      if(phase==='after-keydown'){
        assert.equal(cause.actionDispatched,true);
        assert.equal(cause.inputDispatched,true);
        assert.deepEqual(cause.confirmedInputEvents,['keyDown']);
        assert.equal(cause.keyboardStage,'post-keydown');
      }else{
        assert.equal(cause.actionDispatched,false);
        assert.notEqual(cause.inputDispatched,true);
        assert.equal(cause.confirmedInputEvents,undefined);
      }
      return true;
    });
    assert.deepEqual(native,phase==='after-keydown'?['keyDown','keyUp']:[],
      'a refused char is never sent and no original key is replayed');
  });
});

for(const action of ['click','press'])for(const failure of ['none','snapshot','router-status']) {
  test('actual native '+action+' facts survive '+failure+' through the browser handler',async t=>{
    const native=[];
    const {driver}=await fixture(t,{command:async(method,params)=>{
      if(method.startsWith('Input.'))native.push({method,type:params.type});
      return {};
    }});
    const tab=driver.newTab('https://native-completion.test/');await tab.loading;
    let returnedNative, statusFailure=false;
    if(failure==='snapshot')driver.snapshot=async()=>{
      throw Object.assign(Error('PRIVATE_NATIVE_SNAPSHOT_FAILURE'),{code:'BROWSER_CAPTURE_TIMEOUT'});
    };
    if(failure==='router-status'){
      const perform=driver.perform.bind(driver),status=driver.status.bind(driver);
      driver.perform=async(...call)=>{returnedNative=await perform(...call);statusFailure=true;return returnedNative;};
      driver.status=()=>{if(statusFailure)throw Object.assign(Error('PRIVATE_NATIVE_STATUS_FAILURE'),{code:'BROWSER_STATUS_UNAVAILABLE'});return status();};
    }
    const browser=new BrowserWorkspace({driver:new BrowserRouter({independent:driver})});t.after(()=>browser.close());
    const handler=createBrowserToolHandler({browser});
    const target={action,browser:'relay',tabId:tab.id,...(action==='click'
      ?{x:10,y:20,expectedUrl:tab.url,expectedDocumentId:tab.id+':'+tab.revision}:{key:'Enter'})};
    let result;
    try {result=await handler({name:'relay_browser',arguments:target});}
    finally {statusFailure=false;}
    assert.equal(result.success,true);
    assert.equal(result.actionDispatched,true);
    assert.equal(result.inputDispatched,true);
    const body=JSON.parse(result.contentItems[0].text);
    const inputTypes=native.filter(event=>event.method===(action==='click'?'Input.dispatchMouseEvent':'Input.dispatchKeyEvent')).map(event=>event.type);
    assert.deepEqual(inputTypes,action==='click'?['mouseMoved','mousePressed','mouseReleased']:['keyDown','char','keyUp']);
    if(failure==='none'){
      assert.equal(body.receipt[action==='click'?'clicked':'pressed'],action==='click'?true:'Enter');
      assert.equal(result.observation,undefined);
    }else{
      assert.equal(result.observation.status,'failed');
      assert.equal(result.observation.stage,'post-action');
      assert.equal(result.observation.code,failure==='snapshot'?'BROWSER_CAPTURE_TIMEOUT':'BROWSER_STATUS_UNAVAILABLE');
      assert.equal(body.observationReceipt,undefined);
      assert.equal(body.frames,undefined);
      assert.equal(body.recovery.replayOriginal,false);
      assert.doesNotMatch(JSON.stringify(result),/PRIVATE_NATIVE/);
      if(returnedNative){
        assert.equal(returnedNative.actionDispatched,true);
        assert.equal(returnedNative.inputDispatched,true);
        assert.equal(returnedNative.receipt[action==='click'?'clicked':'pressed'],action==='click'?true:'Enter');
      }
    }
  });
}

test('acknowledged native click keeps a genuine external handoff failure failed',async t=>{
  let tab;
  const native=[];
  const {driver}=await fixture(t,{command:async(method,params)=>{
    if(method==='Input.dispatchMouseEvent'){
      native.push(params.type);
      if(params.type==='mouseReleased')tab.externalHandoff={status:'failed',error:'fixture handoff refusal',promise:Promise.resolve()};
    }
    return {};
  }});
  tab=driver.newTab('https://native-handoff.test/');await tab.loading;
  const browser=new BrowserWorkspace({driver:new BrowserRouter({independent:driver})});t.after(()=>browser.close());
  const handler=createBrowserToolHandler({browser});
  const result=await handler({name:'relay_browser',arguments:{action:'click',browser:'relay',tabId:tab.id,
    x:10,y:20,expectedUrl:tab.url,expectedDocumentId:tab.id+':'+tab.revision}});
  assert.equal(result.success,false);
  assert.equal(result.actionDispatched,true);
  assert.equal(result.inputDispatched,true);
  assert.equal(result.observation,undefined);
  assert.match(JSON.parse(result.contentItems[0].text).error,/operating system could not open/);
  assert.deepEqual(native,['mouseMoved','mousePressed','mouseReleased']);
});

test('diagnostic producer distinguishes native focus loss after keydown from an undispatched key', async t => {
  let focused=true;
  const {driver}=await fixture(t,{command:async(method,params)=>{
    if(method==='Input.dispatchKeyEvent'&&params.type==='keyDown')focused=false;
    return {};
  }});
  const tab=driver.newTab('https://focus.test/');await tab.loading;
  const frame=tab.window.webContents.mainFrame;
  rememberFixtureRef(driver,tab,'field');
  driver.element=async(_tab,_args,action)=>({frame,result:action==='focus'
    ?{focused:true}:{focused,documentFocused:true,keyboardFocus:{targetConnected:true,targetFocused:focused,documentFocused:true}}});
  await assert.rejects(driver.perform({action:'press',tabId:tab.id,ref:'field',key:'Enter',
    expectedUrl:tab.url,expectedDocumentId:tab.id+':'+tab.revision}),cause=>{
    assert.equal(cause.code,'BROWSER_INPUT_FOCUS_CHANGED');
    assert.equal(cause.keyboardStage,'post-keydown');assert.equal(cause.keyboardCheck,'native-input');
    assert.equal(cause.inputDispatched,true);assert.equal(cause.actionDispatched,true);
    assert.deepEqual(cause.confirmedInputEvents,['keyDown']);
    assert.deepEqual(cause.keyboardFocus,{targetConnected:true,targetFocused:false,documentFocused:true,mainFrame:true,offscreenMain:true});
    return true;
  });
  assert.deepEqual(tab.window.protocol.filter(x=>x.method==='Input.dispatchKeyEvent').map(x=>x.params.type),['keyDown','keyUp']);
});

test('diagnostic producer labels document replacement observed after completed wheel input', async t => {
  const {driver}=await fixture(t),tab=driver.newTab('https://wheel.test/');await tab.loading;
  let wheels=0;
  driver.pointerInput=async(_tab,_point,action)=>{assert.equal(action,'scroll');wheels++;tab.revision++;};
  await assert.rejects(driver.perform({action:'scroll',tabId:tab.id,x:40,y:40,deltaX:0,deltaY:80,
    expectedUrl:tab.url,expectedDocumentId:tab.id+':'+tab.revision}),cause=>{
    assert.equal(cause.code,'BROWSER_INPUT_DOCUMENT_CHANGED');assert.equal(cause.documentStage,'post-wheel-input');
    assert.equal(cause.wheelStage, undefined);
    assert.equal(cause.inputDispatched,true);assert.notEqual(cause.actionDispatched,false);
    assert.match(cause.message,/after .*scroll|after .*wheel/);return true;
  });
  assert.equal(wheels,1);
});

test('untargeted native page scroll selects visible nested content only when document has no scroll range', async t => {
  const {driver}=await fixture(t),tab=driver.newTab('https://nested-content.test/');
  await tab.loading;
  let rootScrollAttempts=0;
  const root={scrollTop:0,scrollLeft:0,clientWidth:1280,clientHeight:900,scrollWidth:1280,scrollHeight:900,tagName:'HTML',
    scrollBy(){rootScrollAttempts++;}};
  const pane={scrollTop:0,scrollLeft:0,clientWidth:750,clientHeight:800,scrollWidth:750,scrollHeight:1800,tagName:'MAIN',
    parentElement:root,scrollBy({top,left,behavior}){assert.equal(behavior,'instant');this.scrollTop=Math.max(0,Math.min(1000,this.scrollTop+top));this.scrollLeft+=left;}};
  const leaf={tagName:'ARTICLE',parentElement:pane};
  const styles=n=>n===pane
    ? {overflowY:'auto',overflowX:'visible',direction:'ltr',writingMode:'horizontal-tb',flexDirection:'row'}
    : {overflowY:'visible',overflowX:'visible',direction:'ltr',writingMode:'horizontal-tb',flexDirection:'row'};
  const doc={scrollingElement:root,documentElement:root,body:{},defaultView:null,elementFromPoint(x,y){
    assert.equal(x,640);assert.equal(y,450);return leaf;
  }};
  const view={innerWidth:1280,innerHeight:900,getComputedStyle:styles};doc.defaultView=view;
  root.ownerDocument=doc;pane.ownerDocument=doc;
  const context=vm.createContext({document:doc,innerWidth:1280,innerHeight:900,getComputedStyle:styles,
    get scrollY(){return root.scrollTop;},get scrollX(){return root.scrollLeft;}});
  const wc=tab.window.webContents,execute=wc.executeJavaScript;
  wc.executeJavaScript=async script=>script.includes('document.scrollingElement||document.documentElement')
    ? JSON.parse(JSON.stringify(await vm.runInContext(script,context))) : execute(script);
  const result=await driver.perform({action:'scroll',tabId:tab.id,direction:'down',amount:550});
  assert.equal(pane.scrollTop,550);
  assert.equal(root.scrollTop,0);
  assert.equal(rootScrollAttempts,0,'The root must not consume input when a real visible pane can scroll.');
  assert.equal(result.receipt.scrollDiagnostic.noMovement,false);
  assert.equal(result.receipt.scrollDiagnostic.afterY,550);
  assert.equal(result.receipt.scrollTarget.source,'visible-scroll-ancestor');
  assert.equal(result.receipt.scrollTarget.tag,'main');
  assert.equal(result.scrollOutcome,undefined);
  // An uncovered visible point is required; never guess a hidden or
  // unrelated scroll container when the native hit-test offers none.
  pane.scrollTop=0;doc.elementFromPoint=()=>null;
  const noTarget=await driver.perform({action:'scroll',tabId:tab.id,direction:'down',amount:550});
  assert.equal(noTarget.receipt.scrollDiagnostic.noMovement,true);
  assert.equal(noTarget.scrollOutcome.moved,false);
  assert.equal(rootScrollAttempts,1,'If no visible nested pane exists, retain a measured no-effect root scroll.');
  assert.equal(pane.scrollTop,0);
});

test('diagnostic producer returns observed directional scroll position and boundary evidence', async t => {
  const {driver}=await fixture(t),tab=driver.newTab('https://scroll.test/');await tab.loading;
  const node={scrollLeft:0,scrollTop:500,clientWidth:800,clientHeight:400,scrollWidth:800,scrollHeight:900,
    scrollBy({top,left,behavior}){assert.equal(behavior,'instant');this.scrollTop=Math.max(0,Math.min(500,this.scrollTop+top));this.scrollLeft+=left;}};
  const context=vm.createContext({getComputedStyle:()=>({direction:'ltr',writingMode:'horizontal-tb',flexDirection:'row'}),document:{scrollingElement:node,documentElement:node},get scrollY(){return node.scrollTop;},get scrollX(){return node.scrollLeft;}});
  const wc=tab.window.webContents,execute=wc.executeJavaScript;
  wc.executeJavaScript=async script=>script.includes('document.scrollingElement||document.documentElement')
    ? JSON.parse(JSON.stringify(await vm.runInContext(script,context))) : execute(script);
  const result=await driver.perform({action:'scroll',tabId:tab.id,direction:'down',amount:80});
  assert.equal(result.receipt.scrollY,500);assert.equal(result.receipt.scrollX,0);
  assert.deepEqual(result.receipt.scrollDiagnostic,{requestedX:0,requestedY:80,beforeX:0,beforeY:500,afterX:0,afterY:500,maxX:0,maxY:500,noMovement:true,atLimitX:false,atLimitY:true});
  assert.equal(result.scrollOutcome.moved, false, 'A no-effect scroll cannot masquerade as progress.');
  assert.match(result.scrollOutcome.next, /scrollable:true.*wheel scroll.*recording\(status\/frame\)/);
});


test('diagnostic producer reports both renderer fill focus guards from their actual document', async t => {
  for (const action of ['fill','fill-ready']) await t.test(action, async t => {
    const {driver}=await fixture(t),tab=driver.newTab('https://fill-focus.test/');await tab.loading;
    const doc={activeElement:{},hasFocus:()=>true},frame=tab.window.webContents.mainFrame;
    let focusCalls=0;
    const el={isConnected:true,ownerDocument:doc,tagName:'INPUT',type:'text',readOnly:false,disabled:false,
      getAttribute:()=>null,matches:()=>false,getRootNode:()=>doc,
      focus:()=>{focusCalls++;el.isConnected=false;}};
    const context=vm.createContext({document:doc,[driver.key]:{document:doc,elements:new Map([['field',el]]),identities:new Map()}});
    frame.executeJavaScript=async code=>JSON.parse(JSON.stringify(await vm.runInContext(code,context)));
    rememberFixtureRef(driver,tab,'field');
    await assert.rejects(driver.element(tab,{ref:'field',text:'Private value is not diagnostic evidence'},action),cause=>{
      assert.equal(cause.code,'BROWSER_INPUT_FOCUS_CHANGED');assert.equal(cause.inputDispatched,false);
      assert.equal(cause.keyboardStage,'pre-key-input');assert.equal(cause.keyboardCheck,action==='fill'?'fill-focus':'fill-ready');
      assert.deepEqual(cause.keyboardFocus,{targetConnected:action!=='fill',targetFocused:false,documentFocused:true,mainFrame:true,offscreenMain:true});
      assert.doesNotMatch(JSON.stringify(cause),/Private value/);return true;
    });
    assert.equal(focusCalls,action==='fill'?1:0);
    assert.equal(tab.window.protocol.some(x=>x.method.startsWith('Input.')),false);
  });
});

test('diagnostic producer reports the exact press focus guard before any keyboard event', async t => {
  const {driver}=await fixture(t),tab=driver.newTab('https://press-focus.test/');await tab.loading;
  const frame=tab.window.webContents.mainFrame;
  rememberFixtureRef(driver,tab,'field');
  driver.element=async(_tab,_args,action)=>{
    assert.equal(action,'focus');
    return {frame,result:{focused:false,keyboardFocus:{targetConnected:true,targetFocused:false,documentFocused:true}}};
  };
  await assert.rejects(driver.perform({action:'press',tabId:tab.id,ref:'field',key:'Enter',
    expectedUrl:tab.url,expectedDocumentId:tab.id+':'+tab.revision}),cause=>{
    assert.equal(cause.code,'BROWSER_INPUT_FOCUS_CHANGED');assert.equal(cause.keyboardCheck,'press-focus');
    assert.equal(cause.keyboardStage,'pre-key-input');assert.equal(cause.inputDispatched,false);
    assert.equal(cause.keyboardFocus.targetFocused,false);assert.equal(cause.keyboardFocus.mainFrame,true);return true;
  });
  assert.equal(tab.window.protocol.some(x=>x.method.startsWith('Input.')),false);
});

test('diagnostic producer distinguishes an unresolved native object from a renderer hit mismatch', async t => {
  const f=await goalPointerFixture(t,{covered:false}),debugger_=f.tab.window.webContents.debugger;
  const send=debugger_.sendCommand;
  debugger_.sendCommand=async(method,...args)=>method==='DOM.resolveNode'?{object:{subtype:'null',value:null}}:send(method,...args);
  await assert.rejects(f.driver.perform(f.original.arguments),cause=>{
    assert.equal(cause.code,'BROWSER_REF_STALE');assert.equal(cause.inputDispatched,false);
    assert.equal(cause.browserReferenceDiagnostic.pointerCheck,'resolve-hit');
    assert.equal(cause.browserReferenceDiagnostic.pointerResolvedObject,'missing');
    assert.equal(cause.browserReferenceDiagnostic.pointerNativeConnected,undefined);
    assert.equal(cause.browserReferenceDiagnostic.pointerRecovery,undefined);return true;
  });
  assert.equal(f.tab.window.protocol.some(x=>x.method.startsWith('Input.')),false);
});

test('diagnostic producer retains a native refusal when secondary renderer hit evidence throws', async t => {
  const f=await goalPointerFixture(t,{covered:false,pointerMismatch:'different-native-hit'});
  const doc=f.control.ownerDocument;let calls=0;
  doc.elementFromPoint=()=>{if(++calls>=3)throw Error('PRIVATE_HIT_QUERY');return f.control;};
  await assert.rejects(f.driver.perform(f.original.arguments),cause=>{
    assert.equal(cause.code,'BROWSER_REF_STALE');assert.equal(cause.inputDispatched,false);
    const d=cause.browserReferenceDiagnostic;
    assert.equal(d.pointerVerification,'hit-mismatch');assert.equal(d.pointerRendererHit,'unavailable');
    assert.ok(d.diagnosticFailures.some(x=>x.stage==='pointer-evidence'&&x.category==='exception'));
    assert.doesNotMatch(JSON.stringify(cause),/PRIVATE_HIT_QUERY/);return true;
  });
  assert.equal(f.tab.window.protocol.some(x=>x.method.startsWith('Input.')),false);
});


test('diagnostic producer preserves unavailable document focus instead of the guard fallback', async t => {
  const {driver}=await fixture(t),tab=driver.newTab('https://unknown-focus.test/');await tab.loading;
  const doc={activeElement:{}},frame=tab.window.webContents.mainFrame;
  const el={isConnected:true,ownerDocument:doc,getAttribute:()=>null,getRootNode:()=>doc};
  const context=vm.createContext({document:doc,[driver.key]:{document:doc,elements:new Map([['field',el]]),identities:new Map()}});
  frame.executeJavaScript=async code=>JSON.parse(JSON.stringify(await vm.runInContext(code,context)));
  rememberFixtureRef(driver,tab,'field');
  await assert.rejects(driver.cdp(tab,'Input.insertText',{text:'PRIVATE_VALUE'},undefined,
    {action:'fill',ref:'field',expectedUrl:tab.url,expectedDocumentId:tab.id+':'+tab.revision}),cause=>{
    assert.equal(cause.code,'BROWSER_INPUT_FOCUS_CHANGED');assert.equal(cause.inputDispatched,false);
    assert.equal(cause.keyboardFocus.targetFocused,false);assert.equal(cause.keyboardFocus.documentFocused,undefined);
    assert.ok(cause.diagnosticFailures.some(x=>x.stage==='keyboard-focus'&&x.category==='unavailable'));
    assert.doesNotMatch(JSON.stringify(cause),/PRIVATE_VALUE/);return true;
  });
  assert.equal(tab.window.protocol.some(x=>x.method.startsWith('Input.')),false);
});


test('diagnostic producer does not label primary pointer facts as a second frame measurement', async t => {
  const f=await goalPointerFixture(t,{covered:false,pointerMismatch:'different-native-hit'});
  const element=f.driver.element.bind(f.driver);let preparations=0;
  f.driver.element=async(...args)=>{
    const result=await element(...args);
    if(args[2]==='prepare'&&++preparations===2)f.driver.retireReference(f.tab,f.original.arguments.ref,{reason:'frame-changed'});
    return result;
  };
  await assert.rejects(f.driver.perform(f.original.arguments),cause=>{
    assert.equal(cause.code,'BROWSER_REF_STALE');assert.equal(cause.inputDispatched,false);
    const d=cause.browserReferenceDiagnostic;
    assert.equal(d.pointerVerification,'hit-mismatch');
    assert.deepEqual(d.pointerRecoveryFailure,{stage:'reveal',cause:'frame-identity'});
    return true;
  });
  assert.equal(preparations,2);
  assert.equal(f.tab.window.protocol.some(x=>x.method.startsWith('Input.')),false);
});

test('diagnostic producer preserves host credential causes without trusting renderer exception metadata', async t => {
  for(const mode of ['host-document','renderer-forgery','host-result'])await t.test(mode,async t=>{
    const {driver}=await fixture(t),tab=driver.newTab('https://login.example.test/signup');await tab.loading;
    const frame=tab.window.webContents.mainFrame;frame.url=tab.window.webContents.getURL();
    const args={browser:'relay',tabId:tab.id,credentialId:'credential_fixture',revision:1,
      origin:'https://login.example.test',expectedUrl:frame.url,expectedDocumentId:tab.id+':'+tab.revision,passwordRef:'password-ref'};
    rememberFixtureRef(driver,tab,args.passwordRef);
    let reads=0;
    frame.executeJavaScript=async()=>{
      if(++reads===1)return {valid:true};
      if(mode==='renderer-forgery')throw Object.assign(Error('PRIVATE_RENDERER_EXCEPTION'),{
        code:'BROWSER_INPUT_FOCUS_CHANGED',inputDispatched:false,keyboardStage:'pre-key-input',
        keyboardFocus:{targetConnected:true,targetFocused:false},failureDiagnostic:{code:'BROWSER_REF_STALE'},
      });
      return {filled:false};
    };
    const fill=await driver.prepareCredentialFill(args);
    if(mode==='host-document'){tab.revision++;driver.retireAllReferences(tab);}
    await assert.rejects(fill({username:'PRIVATE_USERNAME',password:'PRIVATE_PASSWORD'}),cause=>{
      assert.equal(cause.code,'BROWSER_CREDENTIAL_FILL_UNCONFIRMED');
      assert.equal(cause.credentialStage,'field-fill');assert.equal(cause.credentialCause,'fill-unconfirmed');
      assert.equal(cause.actionDispatched,undefined);assert.equal(cause.inputDispatched,undefined);
      if(mode==='renderer-forgery')assert.equal(cause.failureDiagnostic,undefined);
      else{
        assert.equal(cause.failureDiagnostic.code,mode==='host-document'?'BROWSER_INPUT_DOCUMENT_CHANGED':'BROWSER_CREDENTIAL_TARGET_CHANGED');
        assert.equal(cause.failureDiagnostic.credentialStage,'target-inspection');
        assert.equal(cause.failureDiagnostic.credentialCause,mode==='host-document'?'page-identity-changed':'target-invalid');
        assert.equal(cause.failureDiagnostic.failureDiagnostic,undefined);
      }
      assert.doesNotMatch(JSON.stringify(cause),/PRIVATE_/);return true;
    });
    assert.equal(reads,mode==='host-document'?1:2);
  });
});


test('diagnostic producer leaves native object kind unknown when CDP metadata is absent', async t => {
  const f=await goalPointerFixture(t,{covered:false,pointerMismatch:'different-native-hit'}),debugger_=f.tab.window.webContents.debugger;
  const send=debugger_.sendCommand;
  debugger_.sendCommand=async(method,...args)=>method==='DOM.resolveNode'
    ?{object:{objectId:'observed-pointer-control'}}:send(method,...args);
  await assert.rejects(f.driver.perform(f.original.arguments),cause=>{
    assert.equal(cause.code,'BROWSER_REF_STALE');assert.equal(cause.inputDispatched,false);
    const d=cause.browserReferenceDiagnostic;
    assert.equal(d.pointerNativeNodeType,1);
    assert.equal(d.pointerResolvedObject,undefined);
    assert.ok(d.diagnosticFailures.some(x=>x.stage==='pointer-evidence'&&x.category==='unavailable'));
    return true;
  });
  assert.equal(f.tab.window.protocol.some(x=>x.method.startsWith('Input.')),false);
});


test('diagnostic producer strips forged metadata from the first protected field inspection', async t => {
  const {driver}=await fixture(t),tab=driver.newTab('https://login.example.test/signup');await tab.loading;
  const frame=tab.window.webContents.mainFrame;frame.url=tab.url;
  rememberFixtureRef(driver,tab,'password-ref');
  frame.executeJavaScript=async()=>{throw Object.assign(Error('PRIVATE_INITIAL_RENDERER'),{
    code:'BROWSER_INPUT_DOCUMENT_CHANGED',actionDispatched:false,inputDispatched:false,
    credentialStage:'target-inspection',credentialCause:'page-identity-changed',
    failureDiagnostic:{code:'BROWSER_REF_STALE',inputDispatched:false},
  });};
  await assert.rejects(driver.prepareCredentialFill({browser:'relay',tabId:tab.id,
    credentialId:'credential_fixture',revision:1,origin:'https://login.example.test',
    expectedUrl:frame.url,expectedDocumentId:tab.id+':'+tab.revision,passwordRef:'password-ref'}),cause=>{
    assert.equal(cause.code,undefined);assert.equal(cause.actionDispatched,undefined);
    assert.equal(cause.inputDispatched,undefined);assert.equal(cause.failureDiagnostic,undefined);
    assert.doesNotMatch(cause.message,/PRIVATE_/);return true;
  });
});

test('diagnostic producer strips raw authentication inspection metadata at every submission phase', async t => {
  for(const failAt of [1,2,3])await t.test('inspection '+failAt,async t=>{
    const {driver}=await fixture(t),tab=driver.newTab('https://login.example.test/signin');await tab.loading;
    const frame=tab.window.webContents.mainFrame;frame.url=tab.url;
    for(const ref of ['password-ref','submit-ref'])rememberFixtureRef(driver,tab,ref);
    let reads=0,fills=0,markers=0,commit;
    driver.prepareCredentialFill=async()=>async()=>{fills++;};
    frame.executeJavaScript=async()=>{
      if(++reads===failAt)throw Object.assign(Error('PRIVATE_AUTH_RENDERER'),{
        code:'BROWSER_INPUT_FOCUS_CHANGED',inputDispatched:false,actionDispatched:false,
        keyboardStage:'pre-key-input',keyboardFocus:{targetFocused:false},
        failureDiagnostic:{code:'BROWSER_INPUT_DOCUMENT_CHANGED',inputDispatched:false},
      });
      return {valid:true};
    };
    const request={browser:'relay',tabId:tab.id,credentialId:'credential_fixture',revision:1,
      origin:'https://login.example.test',expectedUrl:frame.url,expectedDocumentId:tab.id+':'+tab.revision,
      passwordRef:'password-ref',submitRef:'submit-ref',intent:'login',requestId:'auth_renderer_boundary'};
    await assert.rejects(async()=>{
      commit=await driver.prepareCredentialAuthentication(request);
      await commit({},async()=>{markers++;});
    },cause=>{
      assert.equal(cause.code,undefined);assert.equal(cause.actionDispatched,undefined);
      assert.equal(cause.inputDispatched,undefined);assert.equal(cause.failureDiagnostic,undefined);
      assert.doesNotMatch(cause.message,/PRIVATE_/);return true;
    });
    assert.equal(reads,failAt);assert.equal(fills,failAt===1?0:1);assert.equal(markers,failAt===3?1:0);
    if(commit){
      await assert.rejects(commit({},async()=>{markers++;}),{code:'BROWSER_CREDENTIAL_AUTH_AUTHORITY'});
      assert.equal(reads,failAt);assert.equal(markers,failAt===3?1:0);
    }
  });
});

test('native pseudo hits retain exact pointer identity across Chromium wrapper types', async t => {
  for (const mode of ['target','descendant','overlay','disconnected','foreign-document','unbranded','unproved']) await t.test(mode, async t => {
    const f=await goalPointerFixture(t,{covered:false}),ref=f.original.arguments.ref,doc=f.control.ownerDocument;
    f.control.nodeType=1;
    const origin=mode==='target'||mode==='unbranded'||mode==='unproved'?f.control
      : {nodeType:1,tagName:'SPAN',isConnected:mode!=='disconnected',
          ownerDocument:mode==='foreign-document'?{}:doc,parentNode:mode==='overlay'?null:f.control};
    // The native getter rejects ordinary lookalike objects. This models
    // Chromium's CSSPseudoElement WebIDL brand, not an object.element shortcut.
    class NativePseudo {
      #origin;
      constructor(element){this.#origin=element;}
      get element(){return this.#origin;}
    }
    const hit=mode==='unbranded'?{element:f.control}:new NativePseudo(origin);
    const context=vm.createContext({document:doc,CSSPseudoElement:NativePseudo,
      getComputedStyle:()=>({display:'block',visibility:'visible'}),
      [f.driver.key]:{document:doc,elements:new Map([[ref,f.control]]),identities:new Map()},
      hit,argumentsForProof:[]});
    const debug=f.tab.window.webContents.debugger,send=debug.sendCommand;
    debug.sendCommand=async(method,params,...rest)=>{
      if(method==='DOM.resolveNode')return {object:{objectId:'native-pseudo',type:'object',className:'CSSPseudoElement'}};
      if(method==='DOM.describeNode')return {node:{backendNodeId:99,nodeType:1,...(mode==='unproved'?{}:{pseudoType:'before'})}};
      if(method==='Runtime.callFunctionOn'){
        context.argumentsForProof=params.arguments.map(argument=>argument.value);
        try{return {result:{value:JSON.parse(JSON.stringify(vm.runInContext('('+params.functionDeclaration+').apply(hit,argumentsForProof)',context)))}};}
        catch{return {exceptionDetails:{text:'Native brand check failed'}};}
      }
      return send(method,params,...rest);
    };
    if(['target','descendant'].includes(mode)){
      const result=await f.driver.perform(f.original.arguments);
      assert.equal(result.receipt.clicked,ref);
      assert.equal(f.tab.window.protocol.filter(x=>x.method==='Input.dispatchMouseEvent'&&x.params.type==='mousePressed').length,1);
    }else{
      await assert.rejects(f.driver.perform(f.original.arguments),cause=>{
        assert.equal(cause.code,'BROWSER_REF_STALE');assert.equal(cause.inputDispatched,false);
        assert.equal(cause.browserReferenceDiagnostic.pointerCheck,mode==='unproved'?'resolve-hit':'verify-hit');
        if(mode==='unbranded')assert.equal(cause.browserReferenceDiagnostic.pointerVerification,'renderer-exception');
        else if(mode!=='unproved')assert.equal(cause.browserReferenceDiagnostic.pointerHitRelationship,
          mode==='overlay'?'unrelated':mode==='disconnected'?'disconnected':'different-document');
        return true;
      });
      assert.equal(f.tab.window.protocol.some(x=>x.method.startsWith('Input.')),false);
    }
  });
});

test('diagnostic producer retains a genuine host renderer failure during protected field evaluation', async t => {
  const {driver}=await fixture(t),tab=driver.newTab('https://login.example.test/signup');await tab.loading;
  const frame=tab.window.webContents.mainFrame;frame.url=tab.url;
  rememberFixtureRef(driver,tab,'password-ref');
  let reads=0;
  frame.executeJavaScript=async()=>{
    if(++reads===1)return {valid:true};
    const contents=tab.window.webContents;
    return new Promise(()=>setImmediate(()=>contents.emit('render-process-gone',{}, {reason:'crashed',exitCode:1})));
  };
  const fill=await driver.prepareCredentialFill({browser:'relay',tabId:tab.id,
    credentialId:'credential_fixture',revision:1,origin:'https://login.example.test',
    expectedUrl:frame.url,expectedDocumentId:tab.id+':'+tab.revision,passwordRef:'password-ref'});
  await assert.rejects(fill({username:'PRIVATE_USERNAME',password:'PRIVATE_PASSWORD'}),cause=>{
    assert.equal(cause.code,'BROWSER_CREDENTIAL_FILL_UNCONFIRMED');
    assert.equal(cause.failureDiagnostic.code,'BROWSER_RENDERER_GONE');
    assert.equal(cause.actionDispatched,undefined);assert.equal(cause.inputDispatched,undefined);
    assert.doesNotMatch(JSON.stringify(cause),/PRIVATE_/);return true;
  });
  assert.equal(reads,2);
});

for (const removal of ['explicit close', 'native destruction']) test('closing a pending native surface retires its activation before a later page attaches: ' + removal, async t => {
  const { driver } = await fixture(t); await driver.init();
  const { BrowserSurfaceHost } = await import('../desktop/browser-surface.mjs');
  driver.surface = new BrowserSurfaceHost(driver);
  const first = driver.newTab('https://fixture.invalid/pending-close');
  const second = driver.newTab('https://fixture.invalid/survivor');
  await Promise.all([first.loading, second.loading]);
  const effects = [];
  for (const tab of [first, second]) {
    tab.window.liveSurface = true;
    tab.window.attach = () => effects.push(['attach', tab.id]);
  }
  let rejectActivation;
  const activation = new Promise((_resolve, reject) => { rejectActivation = reject; });
  const activate = driver.activate.bind(driver);
  driver.activate = (tab, ...args) => tab === first ? activation : activate(tab, ...args);
  const host = { isDestroyed: () => false, getContentSize: () => [1000, 800] };
  const bounds = { x: 20, y: 100, width: 700, height: 450 };
  const pending = driver.setHostSurface(host, { action: 'attach', tabId: first.id, bounds })
    .then(result => ({ result }), error => ({ error }));
  assert.equal(driver.surface.pending, first);
  const nativeWindow = first.window, destroy = nativeWindow.destroy.bind(nativeWindow);
  let revokedBeforeDestroy = null;
  nativeWindow.destroy = () => { revokedBeforeDestroy = driver.surface.pending === null; destroy(); };
  if (removal === 'explicit close') driver.closeTab(first);
  else destroy();
  const revoked = driver.surface.pending === null;
  const removed = !driver.tabs.has(first.id);
  await driver.setHostSurface(host, { action: 'attach', tabId: second.id, bounds });
  const failure = Error('The retired native page could not complete activation.');
  rejectActivation(failure);
  const outcome = await pending;
  assert.equal(removed, true);
  if (removal === 'explicit close') assert.equal(revokedBeforeDestroy, true, 'Explicit close revokes before native destruction emits events.');
  assert.equal(revoked, true, 'Close must immediately revoke pending surface ownership.');
  assert.equal(outcome.error, failure, 'The IPC boundary must retain the original late error.');
  assert.equal(driver.surface.status().tabId, second.id);
  assert.equal(driver.surface.status().attached, true);
  assert.deepEqual(effects, [['attach', second.id]]);
});


test('structured snapshots use real frame-local DOM ancestry and retire a changed child before publication', async t => {
  const {driver}=await fixture(t),tab=driver.newTab('https://structure.example/');await tab.loading;
  const main=tab.window.webContents.mainFrame;
  const makeElement=(tag,name='',children=[],attributes={})=>{
    const childNodes=[...(name?[{nodeType:3,textContent:name}]:[]),...children];
    const node={nodeType:1,tagName:tag.toUpperCase(),children,childNodes,tabIndex:-1,isConnected:true,
      getAttribute:key=>Object.hasOwn(attributes,key)?attributes[key]:null,
      getBoundingClientRect:()=>({left:0,top:0,right:100,bottom:24,width:100,height:24}),
      get textContent(){return childNodes.map(child=>child.textContent||'').join('');}};
    for(const child of children)child.parentElement=node;
    return node;
  };
  const contextFor=(url,label)=>{
    const input=makeElement('input','',[],{id:'field',type:'text','aria-label':label});input.type='text';input.value='';
    const labelNode=makeElement('label',label,[input],{for:'field'});
    const form=makeElement('form','',[labelNode],{id:'form'}),root=makeElement('html','',[makeElement('body','',[form])]);
    const document={documentElement:root,title:label,readyState:'complete',forms:[],getElementById:()=>null,querySelectorAll:()=>[],elementFromPoint:()=>input};
    return vm.createContext({document,location:{href:url},TextEncoder,innerWidth:1280,innerHeight:900,
      getComputedStyle:()=>({display:'block',visibility:'visible'})});
  };
  const bind=(frame,label)=>{
    const context=contextFor(frame.url,label);
    frame.executeJavaScript=async code=>JSON.parse(JSON.stringify(vm.runInContext(code,context)));
    return frame;
  };
  main.url=tab.url;bind(main,'Main field');
  const child=bind({processId:2,routingId:2,parent:main,url:'https://child.structure.example/'},'Child field');
  const nested=bind({processId:3,routingId:3,parent:child,url:'https://nested.structure.example/'},'Nested field');
  main.framesInSubtree=[main,child,nested];driver.frameEmbeddingVisibility=async()=>({state:'visible'});
  const plain=await driver.perform({action:'snapshot',tabId:tab.id},{source:'user'});
  assert.equal(plain.frames.length,3);
  assert.ok(plain.frames.every(frame=>!Object.hasOwn(frame,'structure')&&!Object.hasOwn(frame,'parentFrame')));
  const structured=await driver.perform({action:'snapshot',tabId:tab.id,view:'structure'},{source:'user'});
  assert.equal(structured.view,'structure');
  assert.deepEqual(structured.frames.map(frame=>[frame.frame,frame.parentFrame]),[['1-1',null],['2-2','1-1'],['3-3','2-2']]);
  for(const frame of structured.frames){
    const control=frame.elements.find(element=>element.tag==='input');
    const field=frame.structure.nodes.find(node=>node.ref===control.ref),label=frame.structure.nodes.find(node=>node.id===field.parentId);
    assert.equal(label.tag,'label');
    assert.equal(frame.structure.nodes.find(node=>node.id===label.parentId).tag,'form');
    assert.equal(driver.referenceCurrent(tab,control.ref),true);
  }
  assert.ok(structured.frames.reduce((sum,frame)=>sum+frame.structure.used.nodes,0)<=structured.structureLimits.maxNodes);
  assert.ok(structured.frames.reduce((sum,frame)=>sum+frame.structure.used.bytes,0)<=structured.structureLimits.maxBytes);
  const childRef=structured.frames[1].elements[0].ref,readChild=child.executeJavaScript;
  child.executeJavaScript=async code=>{const value=await readChild(code);main.framesInSubtree=[main];return value;};
  const changed=await driver.perform({action:'snapshot',tabId:tab.id,view:'structure'},{source:'user'});
  assert.deepEqual(changed.frames.map(frame=>frame.frame),['1-1']);
  assert.ok(changed.frameErrors.some(error=>error.frame==='2-2'));
  assert.equal(driver.referenceCurrent(tab,childRef),false);
  assert.equal(changed.frames.some(frame=>frame.structure.nodes.some(node=>node.ref===childRef)),false);
  tab.providerKeyProtected=true;
  const protectedPage=await driver.perform({action:'snapshot',tabId:tab.id,view:'structure'},{source:'user'});
  assert.equal(protectedPage.protectedContent,true);assert.deepEqual(protectedPage.frames,[]);
});

test('suspend and wake preserve the selected history entry, forward history and measured scroll on the same tab', async t => {
  const {driver, directory} = await fixture(t);
  const urls = ['https://fixture.test/first', 'https://fixture.test/current', 'https://fixture.test/next'];
  const tab = driver.newTab(urls[1]); await tab.loading;
  const original = tab.window.webContents;
  original.navigationHistory = {getAllEntries:() => urls.map(url => ({url,title:url,pageState:'fixture form body'})), getActiveIndex:() => 1};
  original.executeJavaScript = async () => ({url:urls[1],x:0,y:900});
  const suspended = await driver.perform({action:'suspend',tabId:tab.id}, {source:'user'});
  assert.equal(suspended.receipt.historyEntries, 3);
  assert.deepEqual(suspended.receipt.scrollPosition, {x:0,y:900});
  assert.equal(suspended.tabs[0].canGoBack, true);
  assert.equal(suspended.tabs[0].canGoForward, true);
  const saved = JSON.parse(await readFile(path.join(directory,'browser-tabs.json'),'utf8')).tabs[0];
  assert.equal(saved.suspendedNavigation.entries.length, 3);
  assert.ok(saved.suspendedNavigation.entries.every(entry => !Object.hasOwn(entry, 'pageState')));

  const visits = [];
  driver.once('tab-materialized', revived => {
    assert.equal(revived.id, tab.id);
    const window = revived.window, wc = window.webContents;
    let entries, index;
    wc.navigationHistory = {
      async restore(opts) { entries = [...opts.entries]; index = opts.index; window.url = entries[index].url; visits.push(window.url); },
      getActiveIndex:() => index, canGoBack:() => index > 0, canGoForward:() => index < entries.length - 1,
      goToIndex(next) { index = next; window.url = entries[index].url; visits.push(window.url); queueMicrotask(() => wc.emit('did-finish-load')); },
      removeEntryAtIndex(i) { entries.splice(i, 1); index--; return true; },
    };
    const execute = wc.executeJavaScript;
    wc.executeJavaScript = async code => code.includes('restoreDocumentScroll') ? {x:0,y:900} : execute(code);
  });
  const restored = await driver.perform({action:'read',tabId:tab.id}, {source:'user'});
  assert.equal(restored.url, urls[1]);
  assert.equal(restored.resume.history, 'restored');
  assert.equal(restored.resume.scroll, 'restored');
  assert.deepEqual(restored.resume.position, {x:0,y:900});
  assert.deepEqual(visits, ['about:blank', urls[1]]);
  assert.equal(restored.tabs[0].canGoForward, true);
});


test('explicit navigation timeouts retain native dispatch and recover by observing the same tab', async t => {
  for (const mode of ['pending', 'redirect-commit', 'intervening', 'settled-before-timeout', 'predispatch', 'transfer', 'protected', 'late-transfer']) await t.test(mode, async t => {
    const priorUrl = 'https://fixture.test/profile';
    const requestedUrl = 'https://fixture.test/feed';
    const nextUrl = mode === 'intervening' ? 'https://fixture.test/unrelated' : 'https://fixture.test/feed/home';
    let loads = 0, release;
    const {driver} = await fixture(t, {loadURL: async (url, window) => {
      if (url !== requestedUrl) return;
      loads++;
      const wc = window.webContents;
      wc.emit('did-start-navigation', {}, url, false, true);
      if (mode === 'redirect-commit' || mode === 'intervening') {
        if (mode === 'redirect-commit') wc.emit('did-redirect-navigation', {}, nextUrl, false, true);
        else wc.emit('did-start-navigation', {}, nextUrl, false, true);
        window.url = nextUrl;
        wc.emit('did-frame-navigate', {}, nextUrl, 200, 'OK', true, 1, 1);
      }
      if (mode === 'transfer' || mode === 'protected') {
        const entry = [...driver.tabs.values()].find(item => item.window === window);
        if (mode === 'transfer') entry.owner = taskOwner('other-owner');
        else entry.providerKeyProtected = true;
        window.url = 'https://private-other-owner.test/secret';
      }
      if (mode !== 'settled-before-timeout') await new Promise(resolve => { release = resolve; });
    }});
    const browser = new BrowserWorkspace({driver}), owner = taskOwner('explicit-timeout');
    const handler = createBrowserToolHandler({browser, owner});
    t.after(() => browser.close());
    const call = args => handler({name:'relay_browser', arguments:args});
    const open = await call({action:'open', url:priorUrl});
    assert.equal(open.success, true);
    const original = JSON.parse(open.contentItems[0].text);
    const {tabId,documentId} = original;
    const pageWork = driver.pageWork.bind(driver);
    driver.pageWork = (tab, work, signal, ms) => pageWork(tab, work, signal, ms === 20000 ? 5 : ms);
    if (mode === 'late-transfer') {
      const perform = driver.perform.bind(driver);
      driver.perform = async (...args) => {
        try { return await perform(...args); }
        catch (reason) { driver.tab(tabId).owner = taskOwner('other-owner'); throw reason; }
      };
    }
    const settle = driver.settle.bind(driver);
    if (mode === 'predispatch') driver.ensureContained = (tab, signal) => pageWork(tab, new Promise(() => {}), signal, 5);
    if (mode === 'settled-before-timeout') driver.settle = (tab, signal) => pageWork(tab, new Promise(() => {}), signal, 5);
    try {
      const attempt = await call({action:'navigate', tabId, url:requestedUrl,
        expectedUrl:priorUrl, expectedDocumentId:mode === 'predispatch' ? tabId+':wrong' : documentId});
      assert.equal(attempt.success, false);
      const receipt = JSON.parse(attempt.contentItems[0].text);
      if (mode === 'predispatch') {
        assert.equal(loads, 0);
        assert.notEqual(receipt.actionDispatched, true);
        assert.notEqual(receipt.code, 'BROWSER_NAVIGATION_OBSERVATION_TIMEOUT');
        assert.equal(receipt.navigation, undefined);
        return;
      }
      assert.equal(receipt.code, 'BROWSER_NAVIGATION_OBSERVATION_TIMEOUT');
      assert.equal(receipt.actionDispatched, true);
      if (['transfer','protected','late-transfer'].includes(mode)) {
        assert.equal(loads, 1);
        assert.equal(receipt.tabId, undefined);
        assert.equal(receipt.navigation, undefined);
        assert.equal(receipt.recovery.replayOriginal, false);
        assert.deepEqual(receipt.recovery.nextCall, {action:'tabs', browser:'relay'});
        assert.doesNotMatch(JSON.stringify(receipt), /private-other-owner|fixture\.test/);
        return;
      }
      assert.equal(receipt.navigation.previousUrl, priorUrl);
      assert.equal(receipt.navigation.previousDocumentId, documentId);
      assert.equal(receipt.navigation.requestedUrl, requestedUrl);
      assert.equal(receipt.navigation.nativeLoadSettled, mode === 'settled-before-timeout');
      assert.equal(receipt.navigation.currentUrl, mode === 'pending' ? priorUrl : mode === 'settled-before-timeout' ? requestedUrl : nextUrl);
      assert.equal(receipt.navigation.documentId, tabId+':'+driver.tab(tabId).revision);
      assert.equal(receipt.navigationCommitted, undefined, 'a later document is not proof this navigation caused its commit');
      assert.equal(receipt.recovery.replayOriginal, false);
      assert.deepEqual(receipt.recovery.nextCall, {action:'snapshot', browser:'relay', tabId});
      driver.settle = settle;
      const observed = await call(receipt.recovery.nextCall);
      assert.equal(observed.success, true);
      assert.equal(JSON.parse(observed.contentItems[0].text).url, receipt.navigation.currentUrl);
      assert.equal(loads, 1);
    } finally { driver.settle = settle; release?.(); }
  });
});

test('native fresh-open network failure keeps exact tab identity and settled facts through the tool wrapper', async t => {
  for (const [nativeCode, errno, stage] of [['ERR_NAME_NOT_RESOLVED', -105, 'resolve'], ['ERR_CONNECTION_REFUSED', -102, 'connect']]) await t.test(nativeCode, async t => {
    let rejected = true, attempts = 0;
    const requestedUrl = 'https://native-failure.example.test/source';
    const { driver } = await fixture(t, { loadURL: async url => {
      if (url.startsWith('https:')) { attempts++; if (rejected) throw Object.assign(new Error('Native navigation failed.'), { code: nativeCode, errno }); }
    } });
    const browser = new BrowserWorkspace({ driver }), handler = createBrowserToolHandler({ browser, owner: taskOwner(nativeCode) });
    t.after(() => browser.close());
    const result = await handler({ name: 'relay_browser', arguments: { action: 'open', url: requestedUrl } });
    const receipt = JSON.parse(result.contentItems[0].text), tab = [...driver.tabs.values()][0];
    const facts = { code: 'BROWSER_NAVIGATION_FAILED', actionDispatched: true, inputDispatched: false,
      navigationSource: 'fresh-open', navigationStage: stage, navigationErrorCode: nativeCode, navigationErrorNumber: errno,
      navigationSettled: true, navigationRedirected: false, navigationCommitted: false };
    assert.equal(result.success, false);
    for (const [key, value] of Object.entries(facts)) {
      assert.equal(result[key], value, 'top-level ' + key); assert.equal(receipt[key], value, 'receipt ' + key);
    }
    assert.equal(receipt.tabId, tab.id);
    assert.deepEqual(receipt.navigation, { tabId: tab.id, documentId: tab.id + ':' + tab.revision,
      requestedUrl, currentUrl: 'about:blank', failedUrl: requestedUrl });
    for (const action of ['read', 'snapshot']) {
      const observed = await handler({ name: 'relay_browser', arguments: { action, tabId: receipt.tabId } });
      const observedReceipt = JSON.parse(observed.contentItems[0].text);
      assert.equal(observed.code, 'BROWSER_NAVIGATION_FAILED'); assert.equal(observed.actionDispatched, false);
      assert.equal(observed.navigationSource, 'observation'); assert.equal(observed.navigationErrorCode, nativeCode);
      assert.equal(observed.inputDispatched, undefined); assert.deepEqual(observedReceipt.navigation, receipt.navigation);
      assert.equal(attempts, 1, 'Reading failed navigation must not dispatch another request.');
    }
    const failedRetry = await handler({ name: 'relay_browser', arguments: { action: 'navigate', tabId: receipt.tabId, url: requestedUrl } });
    assert.equal(failedRetry.navigationSource, 'explicit-navigation'); assert.equal(failedRetry.inputDispatched, undefined);
    assert.equal(attempts, 2);
    rejected = false;
    const recovered = await handler({ name: 'relay_browser', arguments: { action: 'navigate', tabId: receipt.tabId, url: 'https://native-failure.example.test/observed-alternative' } });
    assert.equal(recovered.success, true); assert.equal(attempts, 3); assert.equal(driver.tabs.size, 1);
  });
});

test('native navigation proof never comes from error prose and conflicting native facts remain unknown', async t => {
  const cases = [
    { name: 'prose-only', reason: () => new Error('ERR_NAME_NOT_RESOLVED (-105)'), stage: 'other' },
    { name: 'native-code-only', reason: () => Object.assign(new Error('unrelated prose'), { code: 'ERR_NAME_NOT_RESOLVED' }), stage: 'resolve', code: 'ERR_NAME_NOT_RESOLVED' },
    { name: 'native-event-number', event: -102, reason: () => new Error('unrelated prose'), stage: 'connect', code: 'ERR_CONNECTION_REFUSED', errno: -102 },
    { name: 'conflicting-code-number', reason: () => Object.assign(new Error('unrelated prose'), { code: 'ERR_NAME_NOT_RESOLVED', errno: -102 }), stage: 'other', code: 'ERR_NAME_NOT_RESOLVED', errno: -102 },
    { name: 'conflicting-event-promise', event: -105, reason: () => Object.assign(new Error('unrelated prose'), { code: 'ERR_CONNECTION_REFUSED', errno: -102 }), stage: 'other', code: 'ERR_CONNECTION_REFUSED', errno: -102 },
  ];
  for (const sample of cases) await t.test(sample.name, async t => {
    const { driver } = await fixture(t, { loadURL: async (url, window) => {
      if (!url.startsWith('https:')) return;
      if (sample.event) window.webContents.emit('did-fail-load', {}, sample.event, 'Arbitrary renderer description', url, true, 1, 1);
      throw sample.reason();
    } });
    await assert.rejects(driver.perform({ action: 'open', url: 'https://native-proof.example.test/' }), cause => {
      assert.equal(cause.code, 'BROWSER_NAVIGATION_FAILED'); assert.equal(cause.navigationStage, sample.stage);
      assert.equal(cause.navigationErrorCode, sample.code); assert.equal(cause.navigationErrorNumber, sample.errno);
      assert.equal(cause.navigationSettled, true); return true;
    });
  });
});

test('redirects, every main-document commit and superseding navigation prevent a pristine fresh-open proof', async t => {
  for (const mode of ['redirect', 'http-error-commit', 'superseding-navigation']) await t.test(mode, async t => {
    const { driver } = await fixture(t, { loadURL: async (url, window) => {
      if (!url.startsWith('https:')) return;
      const redirected = 'https://failed-destination.example.test/';
      if (mode === 'redirect') window.webContents.emit('did-redirect-navigation', {}, redirected, false, true, 1, 1);
      if (mode === 'http-error-commit') {
        window.url = url;
        window.webContents.emit('did-frame-navigate', {}, url, 500, 'Server error', true, 1, 1);
      }
      if (mode === 'superseding-navigation') window.webContents.emit('did-start-navigation', {}, redirected, false, true, 1, 1);
      throw Object.assign(new Error('Native resolution failed.'), { code: 'ERR_NAME_NOT_RESOLVED', errno: -105 });
    } });
    await assert.rejects(driver.perform({ action: 'open', url: 'https://initial-destination.example.test/' }), cause => {
      assert.equal(cause.code, 'BROWSER_NAVIGATION_FAILED'); assert.equal(cause.navigationSource, 'fresh-open');
      assert.equal(cause.navigationRedirected, mode === 'redirect'); assert.equal(cause.navigationCommitted, mode === 'http-error-commit');
      assert.equal(cause.navigationStage, mode === 'superseding-navigation' ? 'other' : 'resolve');
      return true;
    });
  });
});

test('native network failure after completed page input retains dispatch uncertainty and never replays it', async t => {
  const { driver } = await fixture(t), tab = driver.newTab('https://form-navigation.example.test/'); await tab.loading;
  rememberFixtureRef(driver, tab, 'observed-control');
  let effects = 0;
  driver.element = async () => {
    effects++;
    tab.window.webContents.emit('did-start-navigation', {}, 'https://submitted.example.test/', false, true, 1, 1);
    tab.window.webContents.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'https://submitted.example.test/', true, 1, 1);
    return { frame: {}, result: { completed: true } };
  };
  await assert.rejects(driver.perform({ action: 'fill', tabId: tab.id, ref: 'observed-control', text: 'Owned value',
    expectedUrl: tab.url, expectedDocumentId: tab.id + ':' + tab.revision }), cause => {
    assert.equal(cause.code, 'BROWSER_NAVIGATION_FAILED'); assert.equal(cause.navigationSource, 'page-input');
    assert.equal(cause.actionDispatched, true); assert.equal(cause.inputDispatched, true);
    assert.equal(cause.navigationErrorCode, 'ERR_NAME_NOT_RESOLVED'); assert.equal(cause.navigationSettled, undefined);
    return true;
  });
  await assert.rejects(driver.perform({ action: 'snapshot', tabId: tab.id }), { code: 'BROWSER_NAVIGATION_FAILED', actionDispatched: false });
  assert.equal(effects, 1);
});

test('a task can open a page after auto-reclaiming an empty generated folder at folder capacity', async t => {
  const { driver, directory } = await fixture(t, { limits: { maxSavedTabs: 4 } });
  const stale = driver.folderFor(taskOwner('stale-empty'));
  const occupied = driver.folderFor(taskOwner('occupied'));
  const original = await driver.perform({ action: 'open', url: 'https://occupied.example/' }, { owner: taskOwner('occupied') });
  const other = driver.folderFor(taskOwner('other-empty'));
  assert.equal(driver.folders.size, 4);
  const reopened = await driver.perform({ action: 'open', url: 'https://recovered.example/' }, { owner: taskOwner('fresh') });
  assert.ok(reopened.tabId);
  assert.equal(driver.folders.size, 4);
  assert.equal(driver.folders.has(stale.id), false, 'oldest empty generated folder is reclaimed');
  assert.equal(driver.folders.has(occupied.id), true, 'folder containing a saved page is preserved');
  assert.equal(driver.folders.has(other.id), true, 'one reclaim is sufficient');
  assert.equal(driver.folders.has('folder_user'), true, 'personal folder is preserved');
  assert.equal(driver.tabs.has(original.tabId), true, 'existing task page is untouched');
  const saved = JSON.parse(await readFile(path.join(directory, 'browser-tabs.json'), 'utf8'));
  assert.equal(saved.folders.some(folder => folder.id === stale.id), false);
  assert.equal(saved.tabs.some(tab => tab.tabId === original.tabId), true);
});

test('manual folder creation reclaims only empty auto task folders and still refuses when none exist', async t => {
  const { driver } = await fixture(t, { limits: { maxSavedTabs: 4 } });
  const stale = driver.folderFor(taskOwner('stale-for-manual'));
  const own = (await driver.perform({ action: 'folder_create', name: 'Pinned by user' }, { source: 'user' })).folder;
  const open = await driver.perform({ action: 'open', url: 'https://active.example/' }, { owner: taskOwner('active') });
  assert.equal(driver.folders.size, 4);
  const added = (await driver.perform({ action: 'folder_create', name: 'New user folder' }, { source: 'user' })).folder;
  assert.ok(added.id);
  assert.equal(driver.folders.has(stale.id), false);
  assert.equal(driver.folders.has(own.id), true);
  assert.equal(driver.tabs.has(open.tabId), true);
  const { driver: full } = await fixture(t, { limits: { maxSavedTabs: 2 } });
  await full.perform({ action: 'folder_create', name: 'Protected manual' }, { source: 'user' });
  const before = [...full.folders.keys()];
  await assert.rejects(full.perform({ action: 'folder_create', name: 'No available slot' }, { source: 'user' }), { code: 'BROWSER_FOLDER_LIMIT' });
  assert.deepEqual([...full.folders.keys()], before, 'no user folder is reclaimed');
});
test('a failed open recovers the exact newly created native tab even when another tab shares its URL', async t => {
  const { driver } = await fixture(t);
  const owner = { taskId: 'open-effect', nodeId: 'worker', runId: 'run' };
  const browser = new BrowserWorkspace({ driver: new BrowserRouter({ independent: driver }) });
  t.after(() => browser.close());
  const handler = createBrowserToolHandler({ browser, owner });
  const url = 'https://fixture.test/same-url';
  const existing = driver.newTab(url, { owner });
  const activate = driver.activate.bind(driver);
  let ownId;
  driver.activate = async tab => {
    ownId = tab.id;
    driver.newTab(url, {owner});
    throw new Error('The page did not respond.');
  };
  const failed = await handler({ name: 'relay_browser', arguments: { action: 'open', url } });
  assert.equal(failed.success, false);
  assert.equal(failed.code, 'BROWSER_ACTION_FAILED');
  const body = JSON.parse(failed.contentItems[0].text);
  assert.equal(body.error, 'The page did not respond.');
  assert.deepEqual(body.receipt, { tabCreated: true });
  assert.equal(body.actionDispatched, true);
  assert.equal(body.inputDispatched, undefined);
  assert.equal(body.tabId, ownId);
  assert.notEqual(ownId, existing.id);
  assert.equal(body.documentId, driver.status().tabs.find(tab => tab.tabId === ownId).documentId);
  assert.equal(body.observationReceipt, undefined);
  assert.deepEqual(body.recovery.nextCall, { action: 'snapshot', browser: 'relay', tabId: ownId });
  assert.equal(body.recovery.replayOriginal, false);
  driver.activate = activate;
  const recovered = await handler({ name: 'relay_browser', arguments: body.recovery.nextCall });
  assert.equal(recovered.success, true);
  assert.equal(JSON.parse(recovered.contentItems[0].text).tabId, ownId);
  assert.equal(driver.tabs.size, 3);
});

test('a failure before native open allocation cannot report any opened tab', async t => {
  const { driver } = await fixture(t);
  const owner = { taskId:'before-open', nodeId:'worker', runId:'run' };
  const browser = new BrowserWorkspace({ driver: new BrowserRouter({ independent: driver }) });
  t.after(() => browser.close());
  const handler = createBrowserToolHandler({ browser, owner });
  const original = driver.newTab('https://fixture.test/', { owner });
  driver.newTab = () => { throw Object.assign(new Error('Open refused before allocation'), { code:'BROWSER_VALIDATION', actionDispatched:false }); };
  const failed = await handler({ name:'relay_browser', arguments:{action:'open',url:'https://fixture.test/'} });
  const body = JSON.parse(failed.contentItems[0].text);
  assert.equal(failed.success, false);
  assert.equal(body.receipt, undefined);
  assert.equal(body.tabId, undefined);
  assert.equal(body.actionDispatched, false);
  assert.deepEqual([...driver.tabs.keys()], [original.id]);
});

test('workspace deadline retains only the tab allocated by each native open', async t => {
  const url = 'https://fixture.test/repeated';
  const owner = taskOwner('deadline-open');
  for (const mode of ['overlapping opens', 'transferred', 'protected', 'closed']) await t.test(mode, async t => {
    const pending = [];
    const expected = mode === 'overlapping opens' ? 2 : 1;
    const started = Promise.withResolvers();
    let hold = false;
    const { driver } = await fixture(t, { loadURL: (target, window) => {
      if (target === url && hold) return new Promise(resolve => {
        pending.push({ window, resolve });
        if (pending.length === expected) started.resolve();
      });
    } });
    const decoy = driver.newTab(url, { owner });
    await decoy.loading;
    const router = new BrowserRouter({ independent: driver });
    const browser = new BrowserWorkspace({ driver: router, timeoutMs: 250 });
    const handler = createBrowserToolHandler({ browser, owner });
    const call = handler => handler({ name: 'relay_browser', arguments: { action: 'open', url } });
    hold = true;
    const first = call(handler);
    // A separate native producer can allocate the same URL while the first
    // request is waiting. The most recently created tab is not its receipt.
    const secondBrowser = new BrowserWorkspace({ driver: router, timeoutMs: 250 });
    const second = mode === 'overlapping opens' ? call(createBrowserToolHandler({ browser: secondBrowser, owner })) : null;
    const outcomes = Promise.all(second ? [first, second] : [first]);
    try {
      await Promise.race([started.promise, outcomes]);
      assert.equal(pending.length, expected, 'each native load started before expiration');
      const allocated = pending.map(entry => [...driver.tabs.values()].find(tab => tab.window === entry.window));
      if (mode === 'transferred') allocated[0].owner = taskOwner('other-task');
      if (mode === 'protected') allocated[0].providerKeyProtected = true;
      if (mode === 'closed') driver.removeTab(allocated[0]);
      const results = await outcomes;
      for (const [index, result] of results.entries()) {
        const details = JSON.parse(result.contentItems[0].text);
        assert.equal(result.success, false);
        assert.equal(result.code, 'BROWSER_TIMEOUT');
        assert.equal(result.actionDispatched, true);
        assert.deepEqual(result.receipt, { tabCreated: true });
        assert.deepEqual(details.receipt, result.receipt);
        assert.equal(details.recovery.replayOriginal, false);
        assert.equal(JSON.stringify(details).includes(decoy.id), false);
        if (mode === 'overlapping opens') {
          assert.equal(details.tabId, allocated[index].id);
          assert.deepEqual(details.recovery.nextCall, { action: 'snapshot', browser: 'relay', tabId: allocated[index].id });
          assert.equal(JSON.stringify(details).includes(allocated[1-index].id), false);
        } else {
          assert.deepEqual(details.recovery.nextCall, { action: 'tabs', browser: 'relay' });
          assert.equal(details.tabId, undefined);
          assert.equal(details.documentId, undefined);
          assert.equal(JSON.stringify(details).includes(allocated[0].id), false);
          assert.equal(JSON.stringify(details).includes(url), false);
        }
      }
    } finally {
      for (const load of pending) load.resolve();
      await Promise.all([browser.close(), secondBrowser.close()]);
    }
  });
});

test('workspace deadline before native open allocation cannot borrow an existing tab', async t => {
  const url = 'https://fixture.test/appears-twice', owner = taskOwner('before-allocation');
  const { driver } = await fixture(t, { limits: { maxLiveTabs: 1 } });
  const decoy = driver.newTab(url, { owner });
  await decoy.loading;
  let release;
  driver.reclaimLiveSlot = () => new Promise(resolve => { release = resolve; });
  const browser = new BrowserWorkspace({ driver, timeoutMs: 100 });
  const handler = createBrowserToolHandler({ browser, owner });
  try {
    const result = await handler({ name: 'relay_browser', arguments: { action: 'open', url } });
    const details = JSON.parse(result.contentItems[0].text);
    assert.equal(typeof release, 'function', 'the adapter entered admission and is waiting to reclaim capacity');
    assert.equal(result.code, 'BROWSER_TIMEOUT');
    assert.equal(result.actionDispatched, undefined);
    assert.equal(details.receipt, undefined);
    assert.equal(details.tabId, undefined);
    assert.equal(JSON.stringify(details).includes(decoy.id), false);
    assert.deepEqual([...driver.tabs.keys()], [decoy.id]);
    const blocked = await handler({ name: 'relay_browser', arguments: { action: 'open', url } });
    assert.equal(blocked.code, 'BROWSER_RECOVERY_REQUIRED');
  } finally {
    release?.(true);
    await browser.active?.settled;
    assert.deepEqual([...driver.tabs.keys()], [decoy.id], 'aborted admission never allocated a replacement');
    await browser.close();
  }
});

test('workspace deadline reports a known-tab navigation only after native dispatch', async t => {
  const previous = 'https://fixture.test/profile', requested = 'https://fixture.test/feed';
  for (const mode of ['pending', 'intervening', 'predispatch', 'transferred', 'protected']) await t.test(mode, async t => {
    const owner = taskOwner('deadline-navigate');
    let release, loadCount = 0;
    const { driver } = await fixture(t, { loadURL: async (url, window) => {
      if (url !== requested) return;
      loadCount++;
      const tab = [...driver.tabs.values()].find(entry => entry.window === window);
      if (mode === 'transferred') tab.owner = taskOwner('different-task');
      if (mode === 'protected') tab.providerKeyProtected = true;
      if (mode === 'intervening') {
        window.url = 'https://fixture.test/separate';
        window.webContents.emit('did-start-navigation', {}, window.url, false, true);
        window.webContents.emit('did-frame-navigate', {}, window.url, 200, 'OK', true, 1, 1);
      }
      await new Promise(resolve => { release = resolve; });
    } });
    const tab = driver.newTab(previous, { owner });
    await tab.loading;
    const originalDocument = driver.status().tabs.find(row => row.tabId === tab.id).documentId;
    if (mode === 'predispatch') driver.ensureContained = () => new Promise(resolve => { release = resolve; });
    const browser = new BrowserWorkspace({ driver: new BrowserRouter({ independent: driver }), timeoutMs: 100 });
    const handler = createBrowserToolHandler({ browser, owner });
    try {
      const result = await handler({ name: 'relay_browser', arguments: { action: 'navigate', tabId: tab.id, url: requested } });
      const details = JSON.parse(result.contentItems[0].text);
      assert.equal(result.success, false);
      assert.equal(result.code, 'BROWSER_TIMEOUT');
      assert.equal(result.actionDispatched, mode === 'predispatch' ? undefined : true);
      assert.equal(loadCount, mode === 'predispatch' ? 0 : 1);
      if (mode === 'predispatch') {
        assert.equal(details.navigation, undefined);
        assert.equal(details.tabId, undefined);
      } else if (mode === 'protected' || mode === 'transferred') {
        assert.deepEqual(details.recovery.nextCall, { action: 'tabs', browser: 'relay' });
        assert.equal(details.navigation, undefined);
        assert.equal(JSON.stringify(details).includes(tab.id), false);
        assert.doesNotMatch(JSON.stringify(details), /fixture\.test/);
      } else {
        assert.equal(details.navigation.tabId, tab.id);
        assert.equal(details.navigation.previousUrl, previous);
        assert.equal(details.navigation.previousDocumentId, originalDocument);
        assert.equal(details.navigation.requestedUrl, requested);
        assert.equal(details.navigation.currentUrl, mode === 'intervening' ? 'https://fixture.test/separate' : previous);
        assert.equal(details.navigation.nativeLoadSettled, false);
        assert.equal(details.navigationCommitted, undefined);
        assert.equal(details.recovery.replayOriginal, false);
        assert.deepEqual(details.recovery.nextCall, { action: 'snapshot', browser: 'relay', tabId: tab.id });
      }
    } finally {
      release?.();
      await browser.close();
    }
  });
});

test('document-bound agent cleanup cannot close a changed, pinned or uncertain page',async t=>{
 const {driver}=await fixture(t);await driver.init();
 const owner=taskOwner('temporary-inspect');
 const p=await driver.perform({action:'open',url:'https://example.test/catalog'},{owner});
 const tab=driver.tabs.get(p.tabId);
 const request={action:'close',tabId:p.tabId,expectedUrl:p.url,expectedDocumentId:p.documentId};
 await assert.rejects(driver.perform({...request,expectedDocumentId:'stale'},{owner}),{code:'BROWSER_CLEANUP_STALE_TARGET',actionDispatched:false});
 assert.ok(driver.tabs.has(p.tabId));
 tab.userPinned=true;
 await assert.rejects(driver.perform(request,{owner}),{code:'BROWSER_CLEANUP_PROTECTED',actionDispatched:false});
 tab.userPinned=false;tab.adoptionUncertainEffects=true;
 await assert.rejects(driver.perform(request,{owner}),{code:'BROWSER_CLEANUP_PROTECTED',actionDispatched:false});
 tab.adoptionUncertainEffects=false;
 await driver.perform(request,{owner});
 assert.ok(!driver.tabs.has(p.tabId));
});

function nativeHtmlCapacityTree(url,kind='plain'){
 let id=0;
 const node=(nodeType,localName,children=[],attributes=[])=>({nodeId:++id,backendNodeId:id,nodeType,nodeName:localName.toUpperCase(),localName,nodeValue:'',...(nodeType===1?{attributes}:{}),childNodeCount:children.length,children});
 const text=node(3,'#text');text.nodeValue='Fixture record';
 const main=node(1,'main',[text]);
 const body=node(1,'body',[main]);
 const html=node(1,'html',[node(1,'head'),body]);
 const root=node(9,'#document',[html]);root.documentURL=url;
 if(kind==='form'){body.children.push(node(1,'form',[node(1,'input')]));body.childNodeCount++;}
 if(kind==='closed-shadow'){main.shadowRoots=[{...node(11,'#document-fragment',[node(1,'textarea')]),shadowRootType:'closed'}];}
 if(kind==='editable')main.attributes=['contenteditable','true'];
 if(kind==='partial')body.childNodeCount++;
 if(kind==='wrong-url')root.documentURL='https://example.test/different';
 return {root};
}
test('native read-only HTML capacity reclaims inspected tabs, preserves forms, and requires fresh refs after wake',async t=>{
 const {driver}=await fixture(t,{limits:{maxLiveTabs:2},command:(method,params,window)=>{
  if(method==='DOM.getDocument'){assert.deepEqual(params,{depth:-1,pierce:true});return nativeHtmlCapacityTree(window.url,window.url.includes('/apply')?'form':'plain');}
  return capacityFrameCommand(method,params,window);
 }});
 await driver.init();const owner=taskOwner('html-capacity');
 const first=await driver.perform({action:'open',url:'https://catalog.example/record/1'},{owner});
 const tab=driver.tabs.get(first.tabId),oldWindow=tab.window;
 capacityDataProof(tab,{type:'text/html'});
 await driver.perform({action:'snapshot',view:'structure',tabId:tab.id},{owner});
 assert.equal(tab.capacityReadOnlyOpen.inspectedHtml,true);
 const form=await driver.perform({action:'open',url:'https://catalog.example/apply'},{owner});
 const formTab=driver.tabs.get(form.tabId),formWindow=formTab.window;
 capacityDataProof(formTab,{type:'text/html'});
 await driver.perform({action:'snapshot',view:'structure',tabId:formTab.id},{owner});
 const third=await driver.perform({action:'open',url:'https://catalog.example/record/2'},{owner});
 assert.equal(third.capacityReclamation.tabId,tab.id);
 assert.equal(third.capacityReclamation.reason,'idle-inspected-read-only-html-renderer');
 assert.equal(third.capacityReclamation.documentState,'reload-on-wake');
 assert.equal(tab.window,null);assert.ok(oldWindow.isDestroyed());
 assert.equal(tab.pendingURL,first.url);assert.equal(driver.tabs.size,3);
 assert.equal(formTab.window,formWindow);
 const other=driver.tabs.get(third.tabId);
 capacityDataProof(other,{type:'text/html'});
 await driver.perform({action:'snapshot',view:'structure',tabId:other.id},{owner});
 const resumed=await driver.perform({action:'snapshot',view:'structure',tabId:tab.id},{owner});
 assert.equal(resumed.tabId,first.tabId);assert.equal(resumed.url,first.url);
 assert.notEqual(resumed.documentId,first.documentId);
 assert.equal(resumed.capacityReclamation.tabId,other.id);
 assert.equal(driver.status().capacity.live,2);assert.equal(driver.tabs.size,3);
 assert.equal(formTab.window,formWindow);
});
for(const kind of ['form','closed-shadow','editable','partial','wrong-url','pinned','changed-document','input-attempt']){
 test('automatic HTML renderer reclamation preserves '+kind,async t=>{
  let currentTab;
  const {driver}=await fixture(t,{limits:{maxLiveTabs:1},command:(method,params,window)=>{
   if(method==='DOM.getDocument'){
    if(kind==='changed-document')currentTab.revision++;
    return nativeHtmlCapacityTree(window.url,kind);
   }
   return capacityFrameCommand(method,params,window);
  }});
  await driver.init();const owner=taskOwner('html-protect');
  const p=await driver.perform({action:'open',url:'https://catalog.example/record'},{owner});
  currentTab=driver.tabs.get(p.tabId);const original=currentTab.window;
  capacityDataProof(currentTab,{type:'text/html'});
  await driver.perform({action:'snapshot',view:'structure',tabId:currentTab.id},{owner});
  assert.equal(currentTab.capacityReadOnlyOpen.inspectedHtml,true);
  if(kind==='pinned')currentTab.userPinned=true;
  if(kind==='input-attempt'){
   await assert.rejects(driver.perform({action:'click',tabId:currentTab.id,ref:'missing-ref'},{owner}));
   assert.equal(currentTab.capacityReadOnlyOpen,null);
  }
  await assert.rejects(driver.perform({action:'open',url:'https://catalog.example/other'},{owner}),{code:'BROWSER_LIVE_LIMIT',actionDispatched:false});
  assert.equal(currentTab.window,original);assert.ok(!original.isDestroyed());
  assert.equal(driver.tabs.size,1);
 });
}

test('another frame loading does not fail a credential fill on the same page', async t => {
  const { driver } = await fixture(t), tab = driver.newTab('https://login.example.test/signup'); await tab.loading;
  const main = tab.window.webContents.mainFrame; main.url = tab.window.webContents.getURL();
  const args = { browser: 'relay', tabId: tab.id, credentialId: 'credential_fixture', revision: 1,
    origin: 'https://login.example.test', expectedUrl: main.url, expectedDocumentId: tab.id + ':' + tab.revision, passwordRef: 'password-ref' };
  rememberFixtureRef(driver, tab, args.passwordRef);
  main.executeJavaScript = async () => ({ valid: true });
  tab.revision += 12;
  await driver.prepareCredentialFill(args);
});
