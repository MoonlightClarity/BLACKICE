import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHarnessServer } from '../server.mjs';
import { DesktopRestartController } from '../desktop/restart.mjs';
import { createQuitWindowGate } from '../desktop/quit-window-gate.mjs';
import { assertNativeParentUnowned } from '../desktop/native-parent-lifetime.mjs';

const held = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
class Runtime extends EventEmitter {
  async runAgent() { assert.fail('This server fixture must not execute a model.'); }
  status() { return { connected: false, authenticated: false, activeTurns: 0, models: [] }; }
  async start() { return this.status(); }
  async close() {}
}
async function fixture(t, { operationsArchive } = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'blackice-restart-browser-'));
  if (operationsArchive !== undefined) {
    const dataDir = path.join(directory, 'data');
    await mkdir(dataDir, { recursive: true });
    await writeFile(path.join(dataDir, 'operations.json'), operationsArchive, 'utf8');
  }
  const state = { available: true, contained: true, busy: false, lifecycle: 'ready', persistence: { healthy: true }, tabs: Array.from({ length: 8 }, (_, index) => ({ tabId: `saved-${index}`, url: `https://saved${index}.example/`, suspended: true })), downloads: [] };
  const effects = [], browser = new EventEmitter();
  browser.status = () => structuredClone(state);
  browser.flushPersistence = async () => { effects.push('flush'); return browser.status(); };
  browser.cancel = () => { effects.push('cancel'); };
  browser.close = async () => { effects.push('close'); };
  const desktop = new EventEmitter(); desktop.status = () => ({ available: false, enabled: false }); desktop.setEnabled = async () => desktop.status();
  const app = await createHarnessServer({ port: 0, runtime: new Runtime(), browser, desktop, dataDir: path.join(directory, 'data'), defaultCwd: path.join(directory, 'workspace'), autoAttachDesktop: false, remoteAccess: false, emailExecutableHint: null });
  t.after(async () => { app.endRestart(); await app.close(); await rm(directory, { recursive: true, force: true }); });
  return { app, browser, state, effects, directory };
}

test('restart browser drain saves retained pages under the gate without closing or cancelling them', async t => {
  const f = await fixture(t), entered = held(), finish = held(), before = structuredClone(f.state.tabs);
  f.browser.flushPersistence = async () => {
    assert.equal(f.app.engine.maintenanceRequested, true);
    f.effects.push('flush'); entered.resolve(); await finish.promise;
    return f.browser.status();
  };
  await f.app.assertRestartReady(); assert.deepEqual(f.effects, []);
  const pending = f.app.beginRestart(); await entered.promise;
  assert.deepEqual(f.effects, ['flush']); assert.deepEqual(f.state.tabs, before);
  finish.resolve(); await pending;
  assert.equal(f.app.engine.maintenanceRequested, true); assert.deepEqual(f.effects, ['flush']);
  f.app.endRestart(); assert.equal(f.app.engine.maintenanceRequested, false);
});

test('restart browser storage failure leaves the runtime open and a deliberate retry can save it', async t => {
  const f = await fixture(t), failure = Object.assign(new Error('Fixture browser write failed.'), { code: 'BROWSER_SAVE_FAILED' });
  f.browser.flushPersistence = async () => { f.effects.push('failed-flush'); throw failure; };
  await assert.rejects(f.app.beginRestart(), error => error === failure);
  assert.equal(f.app.engine.maintenanceRequested, false); assert.deepEqual(f.effects, ['failed-flush']);
  f.browser.flushPersistence = async () => { f.effects.push('saved'); return f.browser.status(); };
  await f.app.beginRestart(); assert.deepEqual(f.effects, ['failed-flush', 'saved']);
  f.app.endRestart(); assert.equal(f.state.tabs.length, 8);
});

test('restart browser readiness blocks active work and requires a persistence drain for an available adapter', async t => {
  const f = await fixture(t);
  f.state.busy = true;
  await assert.rejects(f.app.assertRestartReady(), { code: 'DESKTOP_RESTART_BROWSER_BUSY' });
  await assert.rejects(f.app.beginRestart(), { code: 'DESKTOP_RESTART_BROWSER_BUSY' });
  assert.deepEqual(f.effects, []); assert.equal(Boolean(f.app.engine.maintenanceRequested), false);
  f.state.busy = false; delete f.browser.flushPersistence;
  await assert.rejects(f.app.beginRestart(), { code: 'DESKTOP_RESTART_STORAGE' });
  assert.deepEqual(f.effects, []); assert.equal(f.app.engine.maintenanceRequested, false);
  f.state.available = false; f.state.tabs = [];
  await f.app.beginRestart(); f.app.endRestart();
  assert.deepEqual(f.effects, [], 'An absent browser has no persistence work to drain.');
});

test('restart browser final native callback refuses a download that starts after asynchronous preparation', async t => {
  const f = await fixture(t), native = [], profileDir = path.join(f.directory, 'profile');
  const identity = { pid: 1234, startedAt: new Date().toISOString(), profileDir, mode: 'headless' };
  const main = await readFile(new URL('../desktop/main.mjs', import.meta.url), 'utf8');
  const callback = /relaunch:\s*(options\s*=>\s*\{[^{}]+\})/.exec(main)?.[1];
  assert.ok(callback, 'Exercise the desktop runtime’s actual native relaunch callback.');
  const relaunch = new Function('harness', 'app', 'assertNativeParentUnowned', 'nativeApps', 'assertPlannedWindowClosed', `let restartClosing = false; return (${callback});`)(f.app, { relaunch: () => native.push('relaunch') }, assertNativeParentUnowned, {}, () => {});
  const controller = new DesktopRestartController({
    profileDir, getIdentity: () => identity,
    checkReady: context => f.app.assertRestartReady(context),
    prepare: context => f.app.beginRestart(context),
    release: () => f.app.endRestart(),
    getLaunchOptions: async () => {
      f.state.downloads.push({ tabId: 'saved-0', status: 'downloading' });
      return { execPath: process.execPath, args: ['--headless'], profileDir, mode: 'headless' };
    },
    relaunch, quit: () => native.push('quit'),
  });
  const scheduled = await controller.request({ requestId: 'late-browser-download' });
  assert.equal(scheduled.status, 'scheduled');
  const result = await controller.waitForHandoff();
  assert.equal(result.status, 'failed'); assert.equal(result.error.code,'DESKTOP_RESTART_BROWSER_BUSY'); assert.deepEqual(native, []);
  assert.deepEqual(f.effects, ['flush']); assert.equal(f.app.engine.maintenanceRequested, false);
  assert.equal(f.state.downloads[0].status, 'downloading'); assert.equal(f.state.tabs.length, 8);
});

test('browser tree HTTP assets and the full app module import graph resolve through the served allowlist', async t => {
  const { app } = await fixture(t), origin = await app.listen();
  for (const pathname of ['/browser-tree-model.mjs', '/browser-tree.css', '/conversation-bulk-model.mjs', '/conversation-bulk.css']) {
    const response = await fetch(origin + pathname);
    assert.equal(response.status, 200, `${pathname} must be served`);
    assert.match(response.headers.get('content-type'), pathname.endsWith('.css') ? /^text\/css\b/ : /^text\/javascript\b/);
    assert.equal(await response.text(), await readFile(new URL('../public' + pathname, import.meta.url), 'utf8'));
  }
  const pending = ['/app.js'], visited = new Set();
  while (pending.length) {
    const pathname = pending.pop(); if (visited.has(pathname)) continue; visited.add(pathname);
    const response = await fetch(origin + pathname);
    assert.equal(response.status, 200, `Required module ${pathname} must be served`);
    assert.match(response.headers.get('content-type'), /^text\/javascript\b/);
    const source = await response.text();
    for (const match of source.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)['"]((?:\.{1,2}\/|\/)[^'"]+)['"]/g)) {
      const target = new URL(match[1], origin + pathname);
      assert.equal(target.origin, origin);
      if (/\.(?:m?js)$/.test(target.pathname)) pending.push(target.pathname);
    }
  }
  assert.ok(visited.has('/browser-tree-model.mjs'), 'The real app import graph reaches the new browser tree model.');
  assert.ok(visited.has('/browser-ui.mjs')); assert.ok(visited.has('/observe-ui.mjs'));
});

test('ordinary desktop quit closes the harness without persisting an emergency pause', async t => {
  const operationsArchive = JSON.stringify({ version: 1, settings: { paused: false, pauseReason: null }, deployments: [], jobs: [] }, null, 2) + '\n';
  const f = await fixture(t, { operationsArchive });
  const operationsFile = path.join(f.directory, 'data', 'operations.json');
  assert.equal(await readFile(operationsFile, 'utf8'), operationsArchive, 'Opening retired schedule history must preserve its saved bytes.');
  const main = await readFile(new URL('../desktop/main.mjs', import.meta.url),'utf8');
  const source = main.slice(main.indexOf('async function detachDesktop('), main.indexOf('function profileMaintenance('));
  assert.match(source,/conversationBrowserPanels\?\.closeAll\(\)/,'Desktop quit must close the in-app pane manager.');
  const diag={record:async()=>{},recordError:async()=>{},close:async()=>{}};
  const recordingCalls = [], recoveryStarted = held(), recoveryClosed = held(), developerStarted = held(), developerClosed = held();
  const browserRecoveryRecordings = { close: async () => { recordingCalls.push('recovery-start'); recoveryStarted.resolve(); await recoveryClosed.promise; recordingCalls.push('recovery-closed'); } };
  const browserRecordings = { close: async () => { recordingCalls.push('developer-start'); developerStarted.resolve(); await developerClosed.promise; recordingCalls.push('developer-closed'); } };
  const conversationPaneRegistry = { closeAll: () => recordingCalls.push('browser-panes-closed') };
  const {shutdown} = new Function('harness','diagnostics','profile','browserRecoveryRecordings','browserRecordings','conversationBrowserPanels',`
    let shutdownPromise, runtimeRecord, windowSaveTimer, restartReady, desktopRestart, rendererRecovery;
    const runtimeWriteChain=Promise.resolve(), restartClosing=false;
    const noop=()=>{};
    const nativeApps={close:async()=>{}}, assertNativeParentUnowned=noop;
    const desktopLifecycle={stop:noop}, startup={stop:noop, drainAfter:op=>op()};
    const globalShortcut={unregisterAll:noop}, nativeAppSurface={close:noop}, saveWindowState=noop;
    const fs={rm:async()=>{}}, path={join:(...parts)=>parts.join('/')};
    const app={getPath:()=>profile}, session={};
    ${source}
    return {shutdown};
  `)(f.app,diag,f.directory,browserRecoveryRecordings,browserRecordings,conversationPaneRegistry);
  const beforeOperations=f.app.operations.status(),beforeInbox=f.app.inbox.status();
  assert.equal(beforeOperations.retired,true);
  assert.equal(beforeOperations.readOnly,true);
  assert.equal(beforeOperations.paused,true,'The retired runtime is disabled independently of the saved archive settings.');
  assert.equal(beforeInbox.paused,false);
  let settled = false;
  const pending = shutdown();
  pending.then(() => { settled = true; }, () => { settled = true; });
  try {
    await recoveryStarted.promise;
    assert.equal(settled, false);
    assert.deepEqual(recordingCalls, ['browser-panes-closed', 'recovery-start']);
    assert.equal(f.effects.includes('close'), false, 'Harness close must wait for the ordinary recording service.');
    recoveryClosed.resolve();
    await developerStarted.promise;
    assert.equal(settled, false);
    assert.deepEqual(recordingCalls, ['browser-panes-closed', 'recovery-start', 'recovery-closed', 'developer-start']);
    assert.equal(f.effects.includes('close'), false, 'Harness close must also wait for developer recordings.');
  } finally {
    recoveryClosed.resolve(); developerClosed.resolve();
    await pending;
  }
  assert.deepEqual(recordingCalls, ['browser-panes-closed', 'recovery-start', 'recovery-closed', 'developer-start', 'developer-closed']);
  assert.equal(await readFile(operationsFile,'utf8'),operationsArchive,'Ordinary quit must not rewrite retired schedule history or persist an emergency pause.');
  const dir=path.join(f.directory,'data');
  for(const file of ['operations.json','inbox.json']){
    const {settings}=JSON.parse(await readFile(path.join(dir,file),'utf8'));
    assert.equal(settings.paused,false,file);
    assert.equal(settings.pauseReason,null,file);
  }
  assert.ok(f.effects.includes('cancel'),'The browser must still be cancelled on quit.');
});

test('renderer veto or unanswered close releases the real restart gate before a clean retry',async t=>{
 const f=await fixture(t), profileDir=path.join(f.directory,'close-negotiation'), events=[];
 const w=new EventEmitter();w.webContents=new EventEmitter();w.isDestroyed=()=>false;let behavior='veto', late=0;
 w.close=()=>{w.emit('close',{});if(behavior==='veto')w.webContents.emit('will-prevent-unload',{});else if(behavior==='accepted')w.emit('closed');};
 const gate=createQuitWindowGate({getWindow:()=>w,timeoutMs:35,onLateClose:()=>late++});
 const main=await readFile(new URL('../desktop/main.mjs',import.meta.url),'utf8');
 const hooks=main.slice(main.indexOf('function reopenCancelledWindow()'),main.indexOf('function assertPlannedWindowClosed()'));
 assert.ok(hooks.includes('await prepareQuit({ signal })'));
 const state=new Function('prepareQuit','desktopLifecycle','diagnostics','mainWindow',`
   let plannedQuit=null,shutdownPromise=null,didClose=false,restartClosing=false,maintenanceScheduled=false;
   const windowWriteChain=Promise.resolve();
   ${hooks}
   return {preparePlannedQuit,releasePlannedQuit,planned:()=>plannedQuit};
 `)(gate,{stopped:false,mode:'window',cancelQuit(){},show:async()=>assert.fail('Vetoed live window must not be replaced')},{recordError:async()=>{}},w);
 const controller=new DesktopRestartController({profileDir,getIdentity:()=>({pid:1234,startedAt:new Date().toISOString(),profileDir,mode:'window'}),getLaunchOptions:()=>({execPath:process.execPath,args:[],profileDir,mode:'window'}),checkReady:context=>f.app.assertRestartReady(context),prepare:async context=>{await f.app.beginRestart(context);await state.preparePlannedQuit('restart',context.signal);},release:()=>{f.app.endRestart();state.releasePlannedQuit('restart');},relaunch:()=>{f.app.assertRestartPrepared();events.push('relaunch')},quit:()=>events.push('quit')});
 for(const [requestId,mode,code] of [['veto','veto','DESKTOP_RESTART_QUIT_VETOED'],['no-response','silent','DESKTOP_RESTART_QUIT_TIMEOUT']]){
  behavior=mode;await controller.request({requestId});const receipt=await controller.waitForHandoff();
  assert.equal(receipt.status,'failed');assert.equal(receipt.error.code,code);assert.equal(receipt.durable,true);
  assert.equal(f.app.engine.maintenanceRequested,false);assert.equal(state.planned(),null);assert.deepEqual(events,[]);
  assert.equal((await controller.request({requestId})).status,'failed','same ID cannot replay a failed handoff');
 }
 w.emit('closed');await Promise.resolve();assert.equal(late,1);assert.deepEqual(events,[]);
 behavior='accepted';await controller.request({requestId:'clean-retry'});const receipt=await controller.waitForHandoff();
 assert.equal(receipt.status,'restarting');assert.deepEqual(events,['relaunch','quit']);assert.equal(f.app.engine.maintenanceRequested,true);
 assert.equal(f.state.tabs.length,8,'ordinary restart preserves browser pages');
});
