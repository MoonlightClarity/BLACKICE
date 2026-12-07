import { app, BrowserWindow, BaseWindow, WebContentsView, dialog } from 'electron';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { ElectronBrowserDriver } from '../../desktop/browser-driver.mjs';
import { createLiveBrowserWindow } from '../../desktop/browser-surface.mjs';

const argument = name => process.argv.find(value => value.startsWith('--' + name + '='))?.slice(name.length + 3);
const dataDir = argument('fixture-data'), mode = argument('fixture-mode');
if (!dataDir || !path.isAbsolute(dataDir) || !['live', 'offscreen'].includes(mode)) throw Error('An isolated fixture directory and browser mode are required.');
const resultPath = path.join(dataDir, 'result.json'), checks = [], observations = [];
const emergencyExit = error => {
  fs.writeFileSync(resultPath, JSON.stringify({ ok: false, mode, checks, observations, error: String(error?.stack || error) }));
  app.exit(1);
};
process.on('uncaughtException', emergencyExit); process.on('unhandledRejection', emergencyExit);
dialog.showErrorBox = (title, message) => emergencyExit(Error(title + ': ' + message));
app.commandLine.appendSwitch('site-per-process');
app.setPath('userData', path.join(dataDir, 'profile'));
app.on('window-all-closed', () => {});
app.on('browser-window-created', (_event, window) => {
  window.setFocusable(false); window.setSkipTaskbar(true);
  window.on('show', () => { window.hide(); emergencyExit(Error('A fixture window became visible.')); });
});
const timer = setTimeout(() => emergencyExit(Error('Input focus fixture timed out.')), 75000);
const markup = '<!doctype html><title>Controlled input fixture</title><input aria-label="Connector title" id="name"><input aria-label="Server URL" id="url"><input aria-label="Keyboard-dependent title" id="keyboard"><p id="keyboard-state">Title required</p><button id="save" disabled>Save connector</button><p id="message">Connector title is required</p><script>' +
  'window.fixture={model:{name:"",url:""},events:[],focusEvents:0};' +
  'for(const el of document.querySelectorAll("input")){' +
  'for(const type of ["focus","focusin","blur","focusout","beforeinput","input","change","keydown","keypress","keyup"])el.addEventListener(type,e=>{fixture.events.push({id:el.id,type,key:e.key||"",trusted:e.isTrusted,focused:document.hasFocus(),value:el.value,active:document.activeElement.id});if(type==="focus")fixture.focusEvents++;});' +
  'el.addEventListener("input",e=>{fixture.model[el.id]=el.value;document.querySelector("#save").disabled=!(fixture.model.name&&fixture.model.url);document.querySelector("#message").textContent=fixture.model.name?"":"Connector title is required";});}' +
  'document.querySelector("#keyboard").addEventListener("keyup",e=>{document.querySelector("#keyboard-state").textContent=e.target.value||"Title required";});' +
  '</script>';

const embeddedFrameMarkup = kind => '<!doctype html><title>Embedded ' + kind + ' input</title>' +
  '<input id="target" aria-label="Embedded ' + kind + ' field"><input id="sentinel" aria-label="Embedded ' + kind + ' sentinel" value="' + kind + '-sentinel">' +
  '<script>window.embeddedFixture={events:[],stealFocus:false};' +
  'for(const el of document.querySelectorAll("input"))for(const type of ["focus","blur","beforeinput","input","change","keydown","keyup"])el.addEventListener(type,e=>embeddedFixture.events.push({id:el.id,type,trusted:e.isTrusted,value:el.value,focused:document.hasFocus()}));' +
  'document.querySelector("#target").addEventListener("focus",()=>{if(embeddedFixture.stealFocus)document.querySelector("#sentinel").focus()});</script>';
const embeddedMarkup = (origin, crossOrigin) => '<!doctype html><title>Embedded focus fixture</title><input id="top-sentinel" value="top-sentinel">' +
  '<iframe id="same" src="' + origin + '/frame?kind=same"></iframe><iframe id="cross" src="' + crossOrigin + '/frame?kind=cross"></iframe>' +
  '<iframe src="' + crossOrigin + '/middle"></iframe>';

app.whenReady().then(async () => {
  let driver, shell, server, crossServer, result;
  try {
    let origin, crossOrigin;
    const serve = (req, res) => {
      const url = new URL(req.url, 'http://fixture.test');
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(url.pathname === '/frame' ? embeddedFrameMarkup(url.searchParams.get('kind') === 'cross' ? 'cross' : 'same')
        : url.pathname === '/middle' ? '<!doctype html><iframe src="' + origin + '/nested-field"></iframe>'
        : url.pathname === '/nested-field' ? '<!doctype html><div id="editor" role="textbox" aria-label="Nested editor" contenteditable="true"></div><script>window.edits=[];editor.oninput=e=>edits.push(e.isTrusted)</script>'
        : url.pathname === '/embedded' ? embeddedMarkup(origin, crossOrigin) : markup);
    };
    crossServer = http.createServer(serve);
    await new Promise(resolve => crossServer.listen(0, '127.0.0.2', resolve));
    crossOrigin = 'http://127.0.0.2:' + crossServer.address().port;
    server = http.createServer(serve);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    origin = 'http://127.0.0.1:' + server.address().port;
    driver = await new ElectronBrowserDriver({ dataDir, downloadDir: path.join(dataDir, 'downloads'),
      ...(mode === 'live' ? { liveSurface: true, createSurfaceWindow: options => createLiveBrowserWindow({ BaseWindow, WebContentsView, options }) } : {}),
    }).init();
    let snapshot = await driver.perform({ action: 'open', url: origin + '/' });
    let tab = driver.tab(snapshot.tabId), wc = tab.window.webContents, interruptChildFocus;
    const focusCommands = [], childFocusCommands = new Map(), detachedSessions = new Set(), nativeInputs = [];
    const recordCommands = contents => {
      const sendCommand = contents.debugger.sendCommand.bind(contents.debugger);
      contents.debugger.sendCommand = async (method, params, ...rest) => {
        if (method === 'Emulation.setFocusEmulationEnabled') {
          const session = rest[0];
          if (session) {
            const flags = childFocusCommands.get(session) || [];
            flags.push(params.enabled); childFocusCommands.set(session, flags);
          } else focusCommands.push(params.enabled);
        }
        if (method === 'Target.detachFromTarget') detachedSessions.add(params.sessionId);
        if (method.startsWith('Input.')) nativeInputs.push({method,type:params.type||null});
        const result = await sendCommand(method, params, ...rest);
        if (method === 'Emulation.setFocusEmulationEnabled' && rest[0] && params.enabled) interruptChildFocus?.abort();
        return result;
      };
    };
    recordCommands(wc);
    const fresh = async () => snapshot = await driver.perform({ action: 'snapshot', tabId: tab.id });
    const ref = name => { const item = snapshot.frames.flatMap(frame => frame.elements).find(item => item.name === name); assert.ok(item, 'Missing field ' + name); return item.ref; };
    const guard = () => ({ expectedUrl: snapshot.url, expectedDocumentId: snapshot.documentId });
    const action = async args => { await fresh(); return driver.perform({ tabId: tab.id, ...args, ...guard() }); };
    const fill = async (name, text) => { await fresh(); return driver.perform({ action: 'fill', tabId: tab.id, ref: ref(name), text, ...guard() }); };
    const state = () => wc.executeJavaScript('({raw:{name:document.querySelector("#name").value,url:document.querySelector("#url").value},selection:[document.querySelector("#name").selectionStart,document.querySelector("#name").selectionEnd],active:document.activeElement.id,focused:document.hasFocus(),disabled:document.querySelector("#save").disabled,keyboard:{raw:document.querySelector("#keyboard").value,committed:document.querySelector("#keyboard-state").textContent},...structuredClone(fixture)})');
    observations.push({ stage: 'initial', state: await state() });
    await fill('Connector title', 'BLACKICE');
    await fill('Server URL', 'https://connector.example.test/mcp');
    observations.push({ stage: 'filled', state: await state() });
    await fresh(); await driver.perform({ action: 'press', tabId: tab.id, ref: ref('Connector title'), key: 'a', modifiers: ['Control'], ...guard() });
    observations.push({ stage: 'selected', state: await state() });
    await action({ action: 'press', key: 'Backspace' });
    observations.push({ stage: 'cleared', state: await state() });
    assert.equal(observations[1].state.model.name, 'BLACKICE', 'Trusted text input must update the application model.');
    assert.equal(observations[1].state.disabled, false, 'Required fields must enable the form.');
    assert.ok(observations[1].state.focusEvents >= 2, 'Hidden fields must receive native focus events.');
    assert.deepEqual(observations[2].state.selection, [0, 8], 'Control+A must select the input contents.');
    assert.equal(observations[3].state.raw.name, '', 'Backspace must clear the selected input.');
    assert.equal(observations[3].state.model.name, '', 'Deletion must update application state.');
    assert.ok(observations[3].state.events.some(event => event.type === 'keydown' && event.key === 'Backspace' && event.trusted));
    checks.push('hidden-fill-updates-model-and-focus', 'editing-keys-select-and-delete');
    await fill('Connector title', 'Clear this value'); await fill('Connector title', '');
    let current = await state();
    assert.equal(current.raw.name, ''); assert.equal(current.model.name, '');
    checks.push('empty-fill-delivers-trusted-deletion');
    await action({ action: 'type', text: 'BLACKICE α東京🚀' });
    current = await state();
    assert.equal(current.model.name, 'BLACKICE α東京🚀');
    await action({ action: 'press', key: 'Tab' });
    current = await state();
    assert.equal(current.active, 'url');
    assert.ok(current.events.some(event => event.id === 'name' && event.type === 'blur' && event.trusted));
    checks.push('unicode-typing-reaches-application-state', 'tab-delivers-native-blur-and-focus');
    await fill('Keyboard-dependent title', 'Bulk value');
    assert.equal((await state()).keyboard.committed, 'Title required', 'The fixture must require keyboard events, independently of DOM value.');
    await fill('Keyboard-dependent title', '');
    for (const key of 'bB1!:@_+?/') await action({ action: 'press', key });
    await action({ action: 'press', key: 'Space' });
    await action({ action: 'press', key: 'a', modifiers: ['Shift'] });
    await action({ action: 'press', key: '1', modifiers: ['Shift'] });
    current = await state();
    assert.equal(current.keyboard.raw, 'bB1!:@_+?/ A!');
    assert.equal(current.keyboard.committed, current.keyboard.raw);
    assert.ok(current.events.filter(event => event.id === 'keyboard' && event.type === 'keypress').length >= 13);
    assert.ok(current.events.filter(event => event.id === 'keyboard').every(event => event.trusted));
    await action({ action: 'press', key: 'a', modifiers: ['Control'] });
    await action({ action: 'press', key: 'Backspace' });
    current = await state();
    assert.equal(current.keyboard.raw, '');
    assert.equal(current.keyboard.committed, 'Title required');
    checks.push('printable-press-commits-key-dependent-validation-and-preserves-shortcuts');
    if (mode === 'live') {
      shell = new BrowserWindow({ width: 900, height: 700, show: false, focusable: false, skipTaskbar: true,
        webPreferences: { nodeIntegration: false, contextIsolation: true } });
      await shell.loadURL('data:text/html,<title>Hidden input fixture host</title>');
      await driver.setHostSurface(shell, { action: 'attach', tabId: tab.id, bounds: { x: 0, y: 100, width: 800, height: 500 } });
      await fill('Connector title', 'Attached view'); await fill('Connector title', '');
      assert.equal((await state()).model.name, '');
      await driver.setHostSurface(shell, { action: 'hide' });
      await fill('Connector title', 'Parked again'); await fill('Connector title', '');
      assert.equal((await state()).model.name, '');
      checks.push('attached-and-reparked-views-retain-working-input');
    }
    await fresh();
    const survivingRef=ref('Connector title'),currentUrl=snapshot.url,oldPageGuard=guard();
    const navigated=new Promise(resolve=>wc.once('did-navigate-in-page',resolve));
    await wc.executeJavaScript('history.pushState({fixtureRevision:2},"",location.href)');
    await navigated;
    assert.equal(wc.getURL(),currentUrl);
    const beforeStalePageInput=nativeInputs.length;
    await assert.rejects(driver.perform({action:'type',tabId:tab.id,text:'must-not-arrive',...oldPageGuard}),error=>{
      assert.equal(error.code,'BROWSER_INPUT_DOCUMENT_CHANGED');
      assert.equal(error.actionDispatched,false);
      return true;
    });
    assert.equal(nativeInputs.length,beforeStalePageInput);
    await driver.perform({action:'fill',tabId:tab.id,ref:survivingRef,text:'Same document'});
    assert.equal((await state()).model.name,'Same document');
    checks.push('same-url-history-rejects-old-page-input-and-preserves-exact-control');

    const mainFrameFocusCommands = focusCommands.length;
    if (mode === 'offscreen') assert.equal(mainFrameFocusCommands, 0, 'Main-frame offscreen input retains its existing focus path.');
    // Use a newly parked surface. Prior native input on the main test page
    // could otherwise supply the focus that the embedded field is meant to obtain.
    snapshot = await driver.perform({ action: 'open', url: origin + '/embedded' });
    tab = driver.tab(snapshot.tabId); wc = tab.window.webContents; recordCommands(wc);
    const childFrame = kind => {
      const frame = wc.mainFrame.framesInSubtree.find(frame => frame !== wc.mainFrame && frame.url === (kind === 'cross' ? crossOrigin : origin) + '/frame?kind=' + kind);
      assert.ok(frame, 'Missing native ' + kind + ' frame'); return frame;
    };
    const embeddedState = async () => ({
      top: await wc.executeJavaScript('document.querySelector("#top-sentinel").value'),
      same: await childFrame('same').executeJavaScript('({value:document.querySelector("#target").value,sentinel:document.querySelector("#sentinel").value,focused:document.hasFocus(),active:document.activeElement.id,events:structuredClone(embeddedFixture.events)})'),
      cross: await childFrame('cross').executeJavaScript('({value:document.querySelector("#target").value,sentinel:document.querySelector("#sentinel").value,focused:document.hasFocus(),active:document.activeElement.id,events:structuredClone(embeddedFixture.events)})'),
    });
    await fresh();
    const beforeInterruption = nativeInputs.length;
    interruptChildFocus = new AbortController();
    try {
      await assert.rejects(driver.perform({action:'fill',tabId:tab.id,ref:ref('Embedded cross field'),text:'must-not-arrive',...guard()},
        {signal:interruptChildFocus.signal}), {name:'AbortError'});
    } finally { interruptChildFocus = undefined; }
    assert.equal(nativeInputs.length,beforeInterruption);
    assert.equal((await embeddedState()).cross.value,'');
    checks.push('isolated-focus-interruption-delivers-no-input');
    for (const kind of ['cross', 'same']) {
      await fresh();
      const fieldRef = ref('Embedded ' + kind + ' field');
      observations.push({stage:'embedded-before-' + kind, state:await embeddedState()});
      const initialInputCount = nativeInputs.length;
      try {
        await driver.perform({action:'fill',tabId:tab.id,ref:fieldRef,text:kind + '-native-value',...guard()});
      } catch (error) {
        observations.push({stage:'embedded-refusal-' + kind,state:await embeddedState(),
          failure:{code:error.code,inputDispatched:error.inputDispatched,keyboardStage:error.keyboardStage,keyboardFocus:error.keyboardFocus}});
        throw error;
      }
      let state = await embeddedState();
      assert.equal(state[kind].value, kind + '-native-value');
      assert.equal(state[kind === 'same' ? 'cross' : 'same'].value, '');
      assert.equal(state.top, 'top-sentinel');
      for (const sibling of ['same','cross']) assert.equal(state[sibling].sentinel, sibling + '-sentinel');
      assert.equal(nativeInputs.slice(initialInputCount).filter(event => event.method === 'Input.insertText').length, 1);
      const edits = state[kind].events.filter(event => event.id === 'target' && event.type === 'input');
      assert.equal(edits.length, 1); assert.equal(edits[0].trusted, true);
      observations.push({stage:'embedded-filled-' + kind,state});
      await fill('Embedded ' + kind + ' field', '');
      state = await embeddedState();
      assert.equal(state[kind].value, '');
      assert.equal(state[kind === 'same' ? 'cross' : 'same'].value, '');
      assert.equal(state.top, 'top-sentinel');
      for (const sibling of ['same','cross']) assert.equal(state[sibling].sentinel, sibling + '-sentinel');
      const cleared = state[kind].events.filter(event => event.id === 'target' && event.type === 'input');
      assert.equal(cleared.length, 2); assert.ok(cleared.every(event => event.trusted));
      observations.push({stage:'embedded-cleared-' + kind,state});
      checks.push(kind + '-origin-iframe-fill-and-empty-clear-exact-target-once');
    }
    const nested = wc.mainFrame.framesInSubtree.find(frame => frame.url === origin + '/nested-field');
    assert.ok(nested && nested.parent.parent === wc.mainFrame);
    assert.notEqual(childFrame('cross').processId, wc.mainFrame.processId);
    assert.notEqual(nested.processId, nested.parent.processId);
    const editor = () => nested.executeJavaScript('({value:editor.textContent,edits:edits.slice()})');
    await fill('Nested editor','nested-native');
    assert.deepEqual(await editor(),{value:'nested-native',edits:[true]});
    const afterNested = await embeddedState();
    assert.equal(afterNested.top,'top-sentinel');
    assert.equal(afterNested.same.sentinel,'same-sentinel'); assert.equal(afterNested.cross.sentinel,'cross-sentinel');
    assert.equal(afterNested.same.value,''); assert.equal(afterNested.cross.value,'');
    checks.push('isolated-nested-editor-receives-one-trusted-edit');

    // The child's emulated document can still claim focus after the parent
    // selects another frame. Force that transition just before native input.
    const beforeAncestorTheft = nativeInputs.length, originalElement = driver.element;
    driver.element = async function(tab, args, action, ...rest) {
      const proof = await originalElement.call(this,tab,args,action,...rest);
      if (action === 'keyboard-verify' && proof.frame === nested)
        await wc.executeJavaScript('document.querySelector("#top-sentinel").focus()');
      return proof;
    };
    try {
      await assert.rejects(fill('Nested editor','must-not-arrive'),{code:'BROWSER_INPUT_FOCUS_CHANGED',inputDispatched:false});
    } finally { driver.element = originalElement; }
    assert.equal(nativeInputs.length,beforeAncestorTheft);
    assert.deepEqual(await editor(),{value:'nested-native',edits:[true]});
    assert.equal((await embeddedState()).top,'top-sentinel');
    checks.push('isolated-ancestor-focus-theft-refuses-native-input');
    await childFrame('same').executeJavaScript('document.querySelector("#sentinel").focus();embeddedFixture.stealFocus=true');
    await fresh();
    const beforeTheft = nativeInputs.length;
    await assert.rejects(driver.perform({action:'fill',tabId:tab.id,ref:ref('Embedded same field'),text:'must-not-arrive',...guard()}), error => {
      assert.equal(error.code,'BROWSER_INPUT_FOCUS_CHANGED'); assert.equal(error.inputDispatched,false); return true;
    });
    assert.equal(nativeInputs.length,beforeTheft);
    const afterTheft = await embeddedState();
    assert.equal(afterTheft.same.value,''); assert.equal(afterTheft.same.sentinel,'same-sentinel'); assert.equal(afterTheft.top,'top-sentinel');
    checks.push('embedded-focus-theft-does-not-dispatch-or-edit-sentinel');
    await fresh();
    const replacedRef=ref('Embedded same field'),replacedGuard=guard();
    const frameReplaced=new Promise(resolve=>wc.once('did-frame-navigate',resolve));
    await wc.executeJavaScript('document.querySelector("#same").src += "&replacement=1"');
    await frameReplaced;
    const beforeReplacement=nativeInputs.length;
    await assert.rejects(driver.perform({action:'fill',tabId:tab.id,ref:replacedRef,text:'must-not-arrive',...replacedGuard}), error => {
      assert.ok(['BROWSER_REF_STALE','BROWSER_INPUT_DOCUMENT_CHANGED'].includes(error.code));
      assert.notEqual(error.inputDispatched,true); return true;
    });
    assert.equal(nativeInputs.length,beforeReplacement);
    checks.push('embedded-frame-replacement-rejects-stale-input');

    assert.equal(focusCommands.length % 2, 0);
    assert.ok(focusCommands.every((enabled, index) => enabled === (index % 2 === 0)));
    assert.ok(focusCommands.length > mainFrameFocusCommands, 'Embedded native input must acquire and release document focus.');
    assert.ok(childFocusCommands.size > 0, 'Isolated field action sessions must acquire their own renderer focus.');
    for (const [session,flags] of childFocusCommands) {
      assert.deepEqual(flags,[true,false]); assert.ok(detachedSessions.has(session));
    }
    checks.push('isolated-native-focus-released-and-session-detached-after-success-and-refusal');
    checks.push('focus-emulation-is-released-after-each-native-action');
    assert.ok(BrowserWindow.getAllWindows().every(window => !window.isVisible()));
    result = { ok: true, mode, checks, observations, electron: process.versions.electron, onlyLoopback: true, liveProfileAccessed: false };
  } catch (error) { result = { ok: false, mode, checks, observations, error: error.stack || error.message, failure: {code:error.code,inputDispatched:error.inputDispatched,keyboardStage:error.keyboardStage,keyboardFocus:error.keyboardFocus} }; }
  try { await driver?.close(); shell?.destroy(); for (const ownedServer of [server,crossServer]) if (ownedServer) await new Promise(resolve => { ownedServer.closeAllConnections(); ownedServer.close(resolve); }); }
  catch (error) { result.ok = false; result.shutdownError = error.stack || error.message; }
  fs.writeFileSync(resultPath, JSON.stringify(result, null, 2)); clearTimeout(timer); app.exit(result.ok ? 0 : 1);
}).catch(emergencyExit);
