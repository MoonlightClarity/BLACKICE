import { livePageBudget } from './browser-page-budget.mjs';
import { createQuitWindowGate } from './quit-window-gate.mjs';
import { pickLocalModelFile } from './local-model-picker.mjs';
import { app, BrowserWindow, BaseWindow, WebContentsView, Menu, dialog, globalShortcut, ipcMain, nativeTheme, screen, shell, safeStorage, session, clipboard, crashReporter, powerSaveBlocker, Notification } from 'electron';
import { createAgentAttention } from './agent-attention.mjs';
import { spawn } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { promises as fs, constants } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVisualPreview } from './visual-preview.mjs';
import { createHarnessServer } from '../server.mjs';
import { createOwnerRecoveryHandlers } from './owner-recovery.mjs';
import { BrowserWorkspace } from '../lib/browser.mjs';
import { ElectronBrowserDriver } from './browser-driver.mjs';
import { BrowserRouter } from './browser-router.mjs';
import { createBrowserPersonalRuntime } from './browser-personal-runtime.mjs';
import { startBackgroundBrowser } from '../lib/browser-startup.mjs';
import { DiagnosticsStore } from '../lib/diagnostics.mjs';
import { startupPhase } from '../lib/startup-timing.mjs';
import { StartupCriticalTrace } from '../lib/startup-critical-trace.mjs';
import {recoverProfileRestore} from '../lib/profile-backup.mjs';
import {prepareProfileMaintenance,registerMaintenanceHelper,cancelPreparedMaintenance,awaitProfileMaintenance,readMaintenanceReceipt} from '../lib/profile-maintenance.mjs';
import { DesktopLifecycle, parseDesktopLaunchArgs, prepareDesktopProfile, buildDesktopRelaunchArgs } from './lifecycle.mjs';
import { DesktopRestartController } from './restart.mjs';
import { writeDesktopRuntimeRecord } from './runtime-record.mjs';
import { createClipboardHandler, isTrustedDesktopSender } from './clipboard.mjs';
import { desktopRemoteAccessArgs, runRemoteAccessCLI } from '../lib/remote-access-cli.mjs';
import { desktopBrowserArgs, runBrowserCLI } from '../lib/browser-cli.mjs';
import { desktopChatGPTArgs, runChatGPTCLI } from '../lib/chatgpt-cli.mjs';
import { desktopRestartArgs, runDesktopRestartCLI } from '../lib/desktop-restart-cli.mjs';
import { forceWindowsRestart, windowsProcessIdentity } from '../lib/desktop-hard-restart.mjs';
import { DESKTOP_RESTART_ORIGIN_ENV } from '../lib/desktop-restart-origin.mjs';
import { credentialTemporaryProtection } from '../lib/credential-temp-protection.mjs';
import { DesktopStartup, createStartupIndicator } from './startup.mjs';
import { createDesktopConnectionStartup } from './connection-startup.mjs';
import { maintainInstalledStartup } from './startup-install-maintenance.mjs';
import { createDesktopIdleInterruptions } from './idle-interruptions.mjs';
import { DesktopRendererRecovery } from './renderer-recovery.mjs';
import { electronExitReceipt } from './electron-exit-diagnostics.mjs';
import { createDesktopCrashLog } from '../lib/desktop-crash-log.mjs';
import { startDesktopExitObserver } from '../lib/desktop-exit-observer.mjs';
import { initializeLocalCrashReporting } from './local-crash-reporting.mjs';
import { nativeOwnershipPossible, assertNativeParentUnowned, createNativeParentRetainer, createNativeParentCloseHandler, createNativeSafeQuitHandler } from './native-parent-lifetime.mjs';
import { createLiveBrowserWindow, performBrowserSurface } from './browser-surface.mjs';
import { ConversationBrowserNavigation } from './conversation-browser-navigation.mjs';
import { resolveBrowserConversationOwner } from '../lib/browser-conversations.mjs';
import { requestBrowserHandoff } from './browser-handoff.mjs';
import { createFrontendDevtools } from './frontend-devtools.mjs';
import { BrowserTabRecorder } from './browser-recording.mjs';
import { createBrowserRecordingService } from './browser-recording-service.mjs';
import { createBrowserRecordingDevtools } from './browser-recording-devtools.mjs';
import { bindInterfaceReloadShortcuts } from './interface-reload-shortcut.mjs';
import { resolveDesktopIcon, repairDesktopShortcut } from './app-icon.mjs';

const accessArgs = desktopRemoteAccessArgs(process.argv, { packaged: app.isPackaged });
const browserArgs = desktopBrowserArgs(process.argv, { packaged: app.isPackaged });
const chatGPTArgs = desktopChatGPTArgs(process.argv, { packaged: app.isPackaged });
const restartArgs = desktopRestartArgs(process.argv, { packaged: app.isPackaged });
if (accessArgs || browserArgs || chatGPTArgs || restartArgs) {
  // A CLI invocation must not initialize a profile, take its lock, show its
  // window, or log the code/credential in desktop diagnostics.
  const exitCode = await (chatGPTArgs ? runChatGPTCLI : browserArgs ? runBrowserCLI : accessArgs ? runRemoteAccessCLI : runDesktopRestartCLI)(chatGPTArgs || browserArgs || accessArgs || restartArgs, {
    defaultProfile: path.join(app.getPath('appData'), 'Relay'), expectedExecutable: process.execPath,
    appDirectory: app.isPackaged ? undefined : path.dirname(path.dirname(fileURLToPath(import.meta.url))),
    forceFallback: forceWindowsRestart,
  });
  app.exit(exitCode);
} else {
delete process.env[DESKTOP_RESTART_ORIGIN_ENV];
const DESKTOP_DIR = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_ICON = await resolveDesktopIcon(DESKTOP_DIR);
const APP_USER_MODEL_ID = 'com.agentdesk.workbench';
const APP_DIR = path.dirname(DESKTOP_DIR);
const ACTIVE = new Set(['queued', 'running', 'waiting']);
let agentAttention = null;
let mainWindow, harness, origin, shutdownPromise, didClose = false;
let conversationBrowserNavigation = null;
const browserRecordings = createBrowserRecordingDevtools({
  getDriver: () => liveBrowserDriver(), createRecorder: () => new BrowserTabRecorder({ BrowserWindow, session, ipcMain }),
  outputDirectory: () => path.join(app.getPath('userData'), 'data', 'frontend-development', 'recordings'),
});
const browserRecoveryRecordings = createBrowserRecordingService({
  getDriver: () => liveBrowserDriver(), createRecorder: () => new BrowserTabRecorder({ BrowserWindow, session, ipcMain }),
  outputDirectory: () => path.join(app.getPath('userData'), 'data', 'frontend-development', 'recordings', 'browser'),
});
const frontendDevtools = createFrontendDevtools({ getWindow: () => mainWindow, getAppMetrics: () => app.getAppMetrics(), browserRecording: browserRecordings });
app.on('will-quit', () => {
  void browserRecordings.close().catch(error => console.error('BLACKICE recording cleanup:', error.message));
  void browserRecoveryRecordings.close().catch(error => console.error('BLACKICE browser recording cleanup:', error.message));
  try { frontendDevtools.close(); } catch (error) { console.error('BLACKICE frontend developer cleanup:', error.message); }
});
// Native Applications was retired: no external window manager, COM host or
// operating-system application process is instantiated by BLACKICE.
const nativeApps = Object.freeze({
  attached: false, sessionActive: false, ownershipPossible: false, visible: false,
  async visibleState() { return { visible: false }; },
  async reposition() {},
  async close() {},
});
const nativeAppSurface = Object.freeze({ close() {} });
const liveBrowserDriver = () => harness?.browser?.driver?.drivers?.relay;
const hideBrowserSurface = () => { liveBrowserDriver()?.surface?.hide(); };
let rendererRecovery = null;
let windowState = {}, windowSaveTimer, windowWriteChain = Promise.resolve();
let maintenancePromise=null,maintenanceReceipt=null,maintenanceScheduled=false;
let runtimeRecord = null, runtimeWriteChain = Promise.resolve();
let hardRestartIdentity = null;
let desktopRestart = null, restartReady = false, restartClosing = false, plannedQuit = null;
let requestPlannedShutdown = () => app.quit();
const launch = parseDesktopLaunchArgs();
const processStartedAt = new Date(Date.now() - process.uptime() * 1000).toISOString();
// --headless controls BLACKICE's window, not Chromium's browser implementation.
// The contained browser and Electron safeStorage remain fully available.
app.commandLine.removeSwitch('headless');

app.setName('BLACKICE');
app.setAppUserModelId(APP_USER_MODEL_ID);
// Keep existing conversation data and encrypted settings under the historical
// Relay profile. Presentation can change without moving saved user data.
// A separate, verified profile migration can happen later if needed.
app.setPath('userData', await prepareDesktopProfile(launch, { defaultProfile: path.join(app.getPath('appData'), 'Relay') }));
if (!app.requestSingleInstanceLock({ headless: launch.headless, background: launch.background, quit: launch.quit, restart: launch.restart })) {
  app.quit();
} else if (launch.quit) {
  app.releaseSingleInstanceLock(); app.quit();
} else {
const profileDir = app.getPath('userData');
const version = app.getVersion();
const sessionId = randomUUID();
const crashLog = createDesktopCrashLog({ profileDir, version, sessionId });
const exitObserver = startDesktopExitObserver({ profileDir, version, sessionId,
  onError: () => console.warn('BLACKICE could not observe the desktop exit code.'),
});
const diagnostics = new DiagnosticsStore({ dataDir: profileDir, version });
let fatalFailure = false;
const failClosed = (error, event) => {
  if (fatalFailure) return;
  fatalFailure = true;
  crashLog.recordFatal(event, error);
  rendererRecovery?.stop();
  void diagnostics.recordError('desktop', event, error);
  void detachDesktop('BLACKICE stopped after a desktop error.').catch(() => {}).finally(() => app.quit());
};
process.on('uncaughtException', error => failClosed(error, 'uncaught_exception'));
process.on('unhandledRejection', error => {
  console.error('BLACKICE unhandled rejection:', error?.message || error);
  crashLog.recordFatal('unhandled_rejection', error);
  void Promise.resolve(diagnostics.recordError('desktop', 'unhandled_rejection', error)).catch(() => {});
});
nativeTheme.themeSource = 'dark';
const criticalStartupTrace = new StartupCriticalTrace({
  dataDir: app.getPath('userData'), profileDir: app.getPath('userData'),
  profileMode: launch.profileDir ? 'custom' : 'default',
  executable: process.execPath, version: app.getVersion(), processStartedAt,
  onFailure: ({ code }) => console.warn('BLACKICE startup critical trace unavailable (' + code + ').'),
});
diagnostics.startupTrace = criticalStartupTrace;
let profileTraceSpan = null;
// Record only bounded native process outcomes. Never mutate BrowserWindows or
// reload a renderer synchronously inside Chromium process-death callbacks.
const recordProcessGone = receipt => {
  if (receipt.reason === 'clean-exit') return;
  crashLog.recordProcessGone(receipt);
  setImmediate(() => {
    try { void Promise.resolve(diagnostics.record(receipt)).catch(() => {}); }
    catch { /* An unavailable diagnostics store must never break Electron recovery. */ }
  });
};
app.on('render-process-gone', (_event, webContents, details) =>
  recordProcessGone(electronExitReceipt('renderer', details, webContents?.id)));
app.on('child-process-gone', (_event, details) =>
  recordProcessGone(electronExitReceipt(details?.type, details)));
// Show the isolated, non-persistent indicator without taking focus before the
// restart receipt is read; a normal launch may activate it after that check.
const startup = new DesktopStartup({ headless: launch.headless || launch.background, createIndicator: () => createStartupIndicator({ BrowserWindow, activate: false, icon: DESKTOP_ICON, onQuit: () => app.quit() }) });
// Startup phase callbacks update the local indicator only; diagnostic storage
// and initialization remain authoritative even if the indicator is unavailable.
diagnostics.onStartupPhase = (phase, outcome) => startup.progress(phase, outcome);
const desktopLifecycle = new DesktopLifecycle({ headless: launch.headless, background: launch.background, showInactive: launch.showInactive, getWindow: () => mainWindow, createWindow, saveWindow: saveWindowState,
  beforeBackground:async()=>{if(nativeOwnershipPossible(nativeApps))await nativeApps.visibleState(false);},quit: () => app.quit(), restart: async () => {
  if (!desktopRestart) throw new Error('BLACKICE is still starting. Try restart after it is ready.');
  await desktopRestart.request({ requestId: randomUUID(), ownerId: 'local' });
  const receipt = await desktopRestart.waitForHandoff();
  if (!['restarting', 'completed'].includes(receipt?.status)) throw Object.assign(new Error(receipt?.error?.message || 'BLACKICE could not prepare the restart and remains open.'), { code: receipt?.error?.code || 'DESKTOP_RESTART_PREPARE_FAILED' });
} });
desktopLifecycle.on('updated', () => { if (runtimeRecord && !shutdownPromise) void saveRuntimeRecord(); });
const retainNativeParent=createNativeParentRetainer({host:nativeApps,background:()=>desktopLifecycle.background()});
const prepareQuit = createQuitWindowGate({ getWindow: () => mainWindow, onLateClose: () => reopenCancelledWindow() });
const launcherWindowClosed = window => { if (!didClose && !prepareQuit.ownsClose(window)) desktopLifecycle.windowClosed(); };

function reopenCancelledWindow() {
  if (shutdownPromise || didClose || restartClosing || plannedQuit || maintenanceScheduled || desktopLifecycle.stopped) return;
  desktopLifecycle.cancelQuit();
  if (desktopLifecycle.mode === 'window' && !mainWindow) void desktopLifecycle.show({ activate: desktopLifecycle.activateWindow }).catch(error => diagnostics.recordError('desktop', 'window_reopen_failed', error));
}

async function preparePlannedQuit(owner, signal) {
  const check = () => { if (signal?.aborted || plannedQuit && plannedQuit !== owner) throw Object.assign(new Error('The close negotiation was cancelled.'), { code: 'DESKTOP_RESTART_CANCELLED' }); };
  check(); plannedQuit = owner;
  if (!await prepareQuit({ signal })) throw Object.assign(new Error('The window declined closing. Save or discard unsaved edits before retrying.'), { code: 'DESKTOP_RESTART_QUIT_VETOED' });
  check(); await windowWriteChain; check();
}
function releasePlannedQuit(owner) {
  if (plannedQuit === owner) plannedQuit = null;
  reopenCancelledWindow();
}
function assertPlannedWindowClosed() {
  if (mainWindow && !mainWindow.isDestroyed()) throw Object.assign(new Error('A window reopened during close negotiation.'), { code: 'DESKTOP_RESTART_QUIT_VETOED' });
}

function saveRuntimeRecord() {
  if (!runtimeRecord) return runtimeWriteChain;
  const mode = desktopLifecycle.status().mode;
  const value = JSON.stringify({ ...runtimeRecord, lifecycle: desktopLifecycle.status(), restart: desktopRestart?.status(), ...(hardRestartIdentity ? { hardRestart: { identity: hardRestartIdentity, args: buildDesktopRelaunchArgs({ profileDir: launch.profileDir, mode, showInactive: true }) } } : {}), at: new Date().toISOString() });
  const file = path.join(app.getPath('userData'), 'desktop-runtime.json');
  runtimeWriteChain = runtimeWriteChain.catch(() => {}).then(() => writeDesktopRuntimeRecord(file, value)).catch(error => diagnostics.recordError('desktop', 'storage_failed', error));
  return runtimeWriteChain;
}

async function migrateHistory(dataDir) {
  const marker = path.join(dataDir, 'migration.json');
  try { await fs.access(marker); return; } catch {}
  const candidates = app.isPackaged
    ? [path.resolve(path.dirname(process.execPath), '..', 'relay-harness', 'data')]
    : [path.join(APP_DIR, 'data')];
  let migrated = false;
  for (const source of candidates) {
    for (const name of ['workflows.json', 'runs.json', 'knowledge.json']) {
      try {
        // Validate first; never overwrite history already created by the desktop app.
        JSON.parse(await fs.readFile(path.join(source, name), 'utf8'));
        await fs.copyFile(path.join(source, name), path.join(dataDir, name), constants.COPYFILE_EXCL);
        migrated = true;
      } catch (error) {
        if (!['ENOENT', 'EEXIST'].includes(error.code)) console.warn(`History migration skipped ${name}: ${error.message}`);
      }
    }
  }
  await fs.writeFile(marker, JSON.stringify({ version: 1, migrated, at: new Date().toISOString() }));
}

function trustedSender(event) {
  return isTrustedDesktopSender(event, mainWindow, origin);
}

function handle(channel, fn) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!trustedSender(event) || args.length !== 0) throw new Error('BLACKICE desktop request is not allowed.');
    return fn();
  });
}

async function detachDesktop(reason='Emergency stop requested.') {
  desktopRestart?.cancelPending();
  const pausingOperations=harness?.operations?.pause(reason);
  pausingOperations?.catch(()=>{});
  const pausingInbox = harness?.inbox?.pause(reason+' Resume the inbox when ready.');
  pausingInbox?.catch(() => {});
  harness?.browser?.cancel();
  const detaching = Promise.resolve().then(() => harness?.desktop?.setEnabled(false));
  let cancelled = 0;
  for (const run of harness?.engine.activeRuns() || []) {
    try { harness.engine.cancelRun(run.id); cancelled++; } catch (error) { console.warn(error.message); }
  }
  cancelled += harness?.engine.cancelCompactions() || 0;
  await harness?.learning?.cancelBackground(reason);
  await pausingInbox;
  await pausingOperations;
  await detaching;
  return { enabled: false, cancelled };
}

async function shutdown() {
  if (shutdownPromise) return shutdownPromise;
  shutdownPromise = (async () => {
    // Managed applications retain their real hidden parent in this same
    // instance. Ordinary quit never detaches them onto the Windows desktop.
    assertNativeParentUnowned(nativeApps);
    await nativeApps.close();
    rendererRecovery?.stop();
    restartReady = false;
    if (desktopRestart?.cancelPending()) await desktopRestart.waitForHandoff();
    desktopLifecycle.stop();
    startup.stop();
    void diagnostics.record({ component: 'desktop', event: 'stopping' });
    globalShortcut.unregisterAll();
    nativeAppSurface.close();
    conversationBrowserNavigation = null;
    clearTimeout(windowSaveTimer);
    const savingWindow=saveWindowState();
    // Normal shutdown drains queues and cancels active work through harness.close().
    // Persisting a pause is reserved for an explicit stop or a fatal failure.
    await savingWindow;
    for (const recordings of [browserRecoveryRecordings, browserRecordings]) {
      try { await recordings.close(); } catch (error) { await diagnostics.recordError('desktop', 'stop_failed', error); }
    }
    try { await startup.drainAfter(() => harness?.close()); session.defaultSession?.flushStorageData();await session.defaultSession?.cookies.flushStore().catch(()=>{});await diagnostics.record({ component: 'desktop', event: 'stopped' }); }
    catch (error) { await diagnostics.recordError('desktop', 'stop_failed', error); throw error; }
    finally { try { await runtimeWriteChain; runtimeRecord = null; await fs.rm(path.join(app.getPath('userData'), 'desktop-runtime.json'), { force: true }); } finally { await diagnostics.close(); } }
  })();
  return shutdownPromise;
}

function profileMaintenance(mode){
  if(maintenancePromise)return maintenancePromise;
  if (restartClosing || ['scheduled', 'restarting'].includes(desktopRestart?.status().status)) return Promise.reject(new Error('BLACKICE is preparing a restart. Profile maintenance can start after it reopens.'));
  try{assertNativeParentUnowned(nativeApps);}catch(error){return Promise.reject(error);}
  maintenancePromise=(async()=>{
    const profileDir=app.getPath('userData');
    const chosen=await dialog.showOpenDialog(mainWindow,{title:mode==='backup'?'Choose where to save the BLACKICE backup':'Choose a BLACKICE backup folder to restore',properties:['openDirectory',...(mode==='backup'?['createDirectory']:[])]});
    if(chosen.canceled||!chosen.filePaths[0])return{cancelled:true};
    const backupDir=mode==='backup'?path.join(chosen.filePaths[0],`BLACKICE-${new Date().toISOString().replace(/[:.]/g,'-')}.relay-backup`):chosen.filePaths[0];
    let prepared, maintenanceBegan = false;
    try{
      assertNativeParentUnowned(nativeApps);
      await harness.beginMaintenance();
      maintenanceBegan = true;
      prepared=await prepareProfileMaintenance({mode,profileDir,backupDir,appVersion:app.getVersion(),allowForeignBinding:mode==='restore'});
      await preparePlannedQuit('profile');
      assertNativeParentUnowned(nativeApps);
      const args=[path.join(DESKTOP_DIR,'maintenance-helper.mjs'),prepared.requestFile,process.execPath,...(!app.isPackaged?[APP_DIR]:[])];
      const child=spawn(process.execPath,args,{detached:true,stdio:'ignore',windowsHide:true,env:{...process.env,ELECTRON_RUN_AS_NODE:'1'}});
      await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});
      await registerMaintenanceHelper(prepared.requestFile,prepared.request.id,child.pid);child.unref();
      void diagnostics.record({component:'maintenance',event:mode==='backup'?'backup_started':'restore_started'});
      maintenanceScheduled=true;setImmediate(requestPlannedShutdown);return{scheduled:true,restarting:true};
    }catch(error){if(prepared)await cancelPreparedMaintenance(prepared.requestFile,prepared.request.id).catch(()=>{});if(maintenanceBegan)harness?.endMaintenance();releasePlannedQuit('profile');void diagnostics.recordError('maintenance','maintenance_failed',error);throw new Error(`${error.message} Queued work stays paused if maintenance preparation began.`);}
  })().finally(()=>{if(!maintenanceScheduled)maintenancePromise=null;});
  return maintenancePromise;
}

function saveWindowState() {
  if (!mainWindow || mainWindow.isDestroyed()) return windowWriteChain;
  windowState = { bounds: mainWindow.getNormalBounds(), maximized: mainWindow.isMaximized() };
  const snapshot = JSON.stringify(windowState);
  const destination = path.join(app.getPath('userData'), 'window-state.json');
  windowWriteChain = windowWriteChain.catch(() => {}).then(async () => {
    await fs.writeFile(`${destination}.tmp`, snapshot);
    await fs.rename(`${destination}.tmp`, destination);
  }).catch(error => console.warn(`Window state could not be saved: ${error.message}`));
  return windowWriteChain;
}

async function loadWindowState() {
  try { windowState = JSON.parse(await fs.readFile(path.join(app.getPath('userData'), 'window-state.json'), 'utf8')); } catch { windowState = {}; }
  if (!windowState || typeof windowState !== 'object' || Array.isArray(windowState)) windowState = {};
  const bounds = windowState.bounds;
  if (!bounds || !['x', 'y', 'width', 'height'].every(key => Number.isSafeInteger(bounds[key])) || bounds.width < 1100 || bounds.height < 760 || bounds.width > 32768 || bounds.height > 32768) { windowState = {}; return; }
  windowState.maximized = windowState.maximized === true;
  const visible = screen.getAllDisplays().some(display => {
    const area = display.workArea;
    return Math.min(bounds.x + bounds.width, area.x + area.width) - Math.max(bounds.x, area.x) >= 200
      && Math.min(bounds.y + bounds.height, area.y + area.height) - Math.max(bounds.y, area.y) >= 100;
  });
  if (!visible) { windowState = {}; return; }
  const titleVisible = screen.getAllDisplays().some(({ workArea: area }) => bounds.y >= area.y && bounds.y + 36 <= area.y + area.height
    && Math.min(bounds.x + bounds.width, area.x + area.width) - Math.max(bounds.x, area.x) >= 200);
  if (!titleVisible) {
    const area = screen.getDisplayMatching(bounds).workArea;
    bounds.width = Math.max(1100, Math.min(bounds.width, area.width));
    bounds.height = Math.max(760, Math.min(bounds.height, area.height));
    bounds.x = Math.max(area.x, Math.min(bounds.x, area.x + area.width - bounds.width));
    bounds.y = Math.max(area.y, Math.min(bounds.y, area.y + area.height - bounds.height));
  }
}

async function startLocalHarness(dataDir, defaultCwd) {
  const idleInterruptions = createDesktopIdleInterruptions({ dataDir });
  const portFile = path.join(app.getPath('userData'), 'desktop-port.json');
  const connectionStartup = createDesktopConnectionStartup({ platform: process.platform, executable: process.execPath, profileDir: app.getPath('userData'), appDir: APP_DIR, packaged: app.isPackaged,
    loginItem: {
      // Electron 44 parses this lookup as a command line; quotes preserve paths with spaces.
      inspect: async ({ path, args }) => app.getLoginItemSettings({ path: `"${path}"`, args }),
      enable: async ({ path, args, name }) => app.setLoginItemSettings({ openAtLogin: true, enabled: true, path, args, name }),
    },
  });
  let port = 0;
  try { const saved = JSON.parse(await fs.readFile(portFile, 'utf8')); if (Number.isInteger(saved.port) && saved.port >= 1024 && saved.port <= 65535) port = saved.port; } catch {}
  const createInstance = async selectedPort => {
    const independent = await startupPhase(diagnostics, 'browser', () => new ElectronBrowserDriver({ dataDir, maxLiveTabs: livePageBudget(), maxSavedTabs: 1024, downloadDir: path.join(app.getPath('userData'), 'downloads'), liveSurface: true, handoffToUser: (tab,args,{signal}={}) => requestBrowserHandoff({driver:independent,host:mainWindow,tab,args,signal}), openExternal: url => shell.openExternal(url),
      createSurfaceWindow: (options, tab) => createLiveBrowserWindow({ WebContentsView, BaseWindow, options,
        homeHost: tab?.owner?.taskId ? mainWindow : null,
        onShortcut: (action, host) => {
          if (!host || host.isDestroyed()) return;
          if (host === mainWindow) {
            if (['address', 'new-tab', 'next-tab', 'previous-tab', 'find', 'bookmark', 'downloads'].includes(action)) host.webContents.focus();
            host.webContents.send('relay:browser-shortcut', action);
          }
        },
        onContextMenu: (contents, params, host) => {
          const template = params.isEditable ? [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { type: 'separator' }, { role: 'selectAll' }]
            : [{ role: 'copy', enabled: Boolean(params.selectionText) }, { role: 'selectAll' }];
          if (params.linkURL && /^https?:/i.test(params.linkURL)) template.unshift({ label: 'Open link in new tab', click: () => {
            const parent = [...independent.tabs.values()].find(tab => tab.window?.webContents === contents);
            if (parent) try { independent.newTab(params.linkURL, { parentTabId: parent.id, folderId: parent.folderId, owner: parent.owner }); }
            catch (error) { void diagnostics.recordError('browser', 'open_link_failed', error); }
          } }, { label: 'Copy link address', click: () => clipboard.writeText(params.linkURL) }, { type: 'separator' });
          Menu.buildFromTemplate(template).popup({ window: host, frame: contents.mainFrame });
        },
      }),
    }).init());
    const driver = new BrowserRouter({ independent });
    independent.personalBrowser = await createBrowserPersonalRuntime({ driver: independent, router: driver, dataDir, getHostWindow: () => mainWindow, shell, dialog });
    const browser = new BrowserWorkspace({ driver, recordings: browserRecoveryRecordings });
    const secretStorage = safeStorage.isEncryptionAvailable() ? {
      encryptSecret: value => safeStorage.encryptString(value).toString('base64'),
      decryptSecret: value => safeStorage.decryptString(Buffer.from(value, 'base64')),
    } : {};
    const credentialStorage = { ...secretStorage, storageBackend: () => process.platform === 'win32' ? 'dpapi' : process.platform === 'darwin' ? 'keychain' : safeStorage.getSelectedStorageBackend(), isEncryptionAvailable: () => safeStorage.isEncryptionAvailable() };
    try { return await createHarnessServer({ installPath: path.dirname(process.execPath), port: selectedPort, dataDir, defaultCwd, browser, secretStorage, credentialStorage, frontendDevtools, visualPreview:createVisualPreview({BrowserWindow,session}), nativeOwnerRecovery: true,
      protectCredentialTemporaryDirectory: credentialTemporaryProtection({ dataDir }), revealCredentialImportFile: filename => shell.showItemInFolder(filename),
      openWorkspaceFolder: async dirPath => { const error = await shell.openPath(dirPath); if (error) throw new Error(error); },
      openExternal: url => shell.openExternal(url), nativeWindows:null, tokenRuntimeExecutable: process.execPath, diagnostics, desktopLifecycle, desktopRestart, connectionStartup, idleInterruptions, maintenanceStatus:()=>maintenanceReceipt?{mode:maintenanceReceipt.mode,status:maintenanceReceipt.status,requiresReauthentication:maintenanceReceipt.result?.requiresReauthentication===true}:null, signedBrowser: true, startSignedBrowser: browserOptions => startBackgroundBrowser(browserOptions) }); }
    catch (error) { await browser.close(); throw error; }
  };
  let instance = await createInstance(port);
  let url;
  try { url = await instance.listen({ waitForRemote: false }); }
  catch (error) {
    await instance.close();
    if (error.code !== 'EADDRINUSE' || port === 0) throw error;
    instance = await createInstance(0);
    url = await instance.listen({ waitForRemote: false });
  }
  await fs.writeFile(portFile, JSON.stringify({ port: Number(new URL(url).port) }));
  return { instance, url };
}

function createWindow() {
  if (plannedQuit || restartClosing || maintenanceScheduled || shutdownPromise) throw new Error('BLACKICE is negotiating or completing a close.');
  rendererRecovery?.stop();
  const window = mainWindow = new BrowserWindow({
    width: 1500, height: 980, minWidth: 780, minHeight: 560,
    ...(windowState.bounds || {}),
    title: 'BLACKICE', backgroundColor: '#000000', darkTheme: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#000000', symbolColor: '#eeeeee', height: 36 },
    show: false, autoHideMenuBar: true,
    icon: DESKTOP_ICON,
    webPreferences: {
      preload: path.join(DESKTOP_DIR, 'preload.cjs'),
      nodeIntegration: false, contextIsolation: true, sandbox: true,
      webSecurity: true, allowRunningInsecureContent: false,
      webviewTag: false, devTools: true,
      spellcheck: false,
      additionalArguments: [`--relay-version=${app.getVersion()}`],
    },
  });
  mainWindow.removeMenu();
  const contents = mainWindow.webContents;
  bindInterfaceReloadShortcuts(contents);
  contents.on('did-start-navigation', (_event, _url, _inPlace, isMainFrame) => { if (isMainFrame) hideBrowserSurface(); });
  contents.on('render-process-gone', () => { hideBrowserSurface(); });
  window.on('closed', () => { hideBrowserSurface(); });
  contents.setWindowOpenHandler(({ url }) => {
    try {
      const target = new URL(url);
      if (['https:', 'http:'].includes(target.protocol)) void shell.openExternal(target.href).catch(() => console.warn('The link could not be opened in the default browser.'));
    } catch {}
    return { action: 'deny' };
  });
  const preventNavigation = (event, target) => {
    try {
      const parsed = new URL(target);
      if (parsed.origin === origin && ['/', '/index.html'].includes(parsed.pathname)) return;
    } catch {}
    event.preventDefault();
  };
  contents.on('will-navigate', preventNavigation);
  contents.on('will-redirect', preventNavigation);
  contents.on('will-attach-webview', event => event.preventDefault());
  contents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(true));
  contents.session.setPermissionCheckHandler(() => true);
  contents.session.setDevicePermissionHandler(() => true);
  contents.session.setUSBProtectedClassesHandler(() => []);
  contents.session.webRequest.onBeforeRequest((details, callback) => {
    let allowed = false;
    try { allowed = new URL(details.url).origin === origin; } catch {}
    if (details.resourceType === 'image' && /^data:image\/(?:png|jpeg|webp|gif);base64,/i.test(details.url)) allowed = true;
    callback({ cancel: !allowed });
  });
  const recovery = rendererRecovery = new DesktopRendererRecovery({
    window, url: `${origin}/`,
    isClosing: () => Boolean(shutdownPromise || didClose || restartClosing || maintenanceScheduled || desktopLifecycle.stopped || desktopLifecycle.quitting),
    showRecovery: options => dialog.showMessageBox(window, options),
    onCrash: details => diagnostics.record({ component: 'desktop', event: 'renderer_gone', level: 'error', reason: details.reason, exitCode: details.exitCode }),
    onUnresponsive: () => diagnostics.record({ component: 'desktop', event: 'renderer_unresponsive', level: 'warning' }),
    onResponsive: () => diagnostics.record({ component: 'desktop', event: 'renderer_responsive' }),
    onError: error => diagnostics.recordError('desktop', 'window_reopen_failed', error),
    onUnavailable: () => {
      if (!startup.stopped && desktopLifecycle.mode === 'window' && !window.isDestroyed()) { if (desktopLifecycle.activateWindow) window.show(); else window.showInactive(); startup.indicator?.dispose(); }
    },
  });
  let readyToShow = false;
  const handoffStartup = () => startup.handoff(mainWindow, readyToShow);
  mainWindow.on('show', handoffStartup);
  mainWindow.once('ready-to-show', () => { criticalStartupTrace.mark('renderer-ready-to-show'); void criticalStartupTrace.checkpoint(); readyToShow = true; if (!startup.stopped && !desktopLifecycle.stopped && desktopLifecycle.mode === 'window') { if (desktopLifecycle.activateWindow) { if (windowState.maximized) mainWindow.maximize(); mainWindow.show(); } else mainWindow.showInactive(); } handoffStartup(); });
  for (const event of ['move', 'resize', 'maximize', 'unmaximize']) mainWindow.on(event, () => {
    clearTimeout(windowSaveTimer); windowSaveTimer = setTimeout(() => { void saveWindowState(); }, 350);
  });
  mainWindow.on('move', () => { void nativeApps.reposition().catch(error => diagnostics.recordError('native-apps', 'position_failed', error)); });
  const ordinaryClose=createNativeParentCloseHandler({host:nativeApps,retain:retainNativeParent,
    closeWindow:()=>{if(!window.isDestroyed())window.close();},
    onRetained:()=>desktopLifecycle.cancelQuit(),
    onError:error=>{void diagnostics.recordError('native-apps','detach_failed',error);},
    onAllowed:()=>{void saveWindowState();}
  });
  mainWindow.on('close', event => {
    // Only the owned negotiation may close the window during preparation.
    if (!prepareQuit.ownsClose(window) && (desktopRestart?.isPending() || maintenancePromise || plannedQuit)) { event.preventDefault(); return; }
    ordinaryClose(event);
  });
  mainWindow.on('closed', () => {
    if (mainWindow === window) { mainWindow = null; launcherWindowClosed(window); }
  });
  return recovery.loadInitial();
}

  app.on('second-instance', (_event, commandLine, _directory, extra) => {
    // Malformed secondary arguments must never reach the fatal-error quit path.
    try {
      const requested = extra && ['headless', 'background', 'quit', 'restart'].every(key => typeof extra[key] === 'boolean') ? extra : parseDesktopLaunchArgs(commandLine);
      if (plannedQuit || restartClosing || maintenanceScheduled || shutdownPromise) return;
      void desktopLifecycle.secondInstance(requested).then(async () => {
        // Reopening a settled failed shell is an explicit, bounded retry.
        if (!requested.quit && !requested.restart && !requested.headless && !requested.background) await rendererRecovery?.retry();
      }).catch(error => diagnostics.recordError('desktop', requested.restart ? 'restart_failed' : 'window_reopen_failed', error));
    } catch (error) { void diagnostics.recordError('desktop', 'lifecycle_request_failed', error); }
  });
  // The launcher window owns ordinary quit, not Electron's last-window event.
  // In particular, a prepared or retired close cannot implicitly quit.
  app.on('window-all-closed', () => {});
  const finishDesktopQuit = (code = 0) => {
    didClose = true;
    if (code === 0) app.once('quit', (_event, exitCode) => {
      if (exitCode === 0 && !fatalFailure) exitObserver.markClean();
    });
    // Once the renderer accepted and services settled, another native veto
    // must not strand the closed backend. Prefer normal Electron quit.
    const fallback = setTimeout(() => { if (!nativeOwnershipPossible(nativeApps)) app.exit(code || 1); }, 3000);
    fallback.unref?.();
    try { app.quit(); } catch { if (!nativeOwnershipPossible(nativeApps)) app.exit(code || 1); }
  };
  const handleSafeQuit = createNativeSafeQuitHandler({host:nativeApps,retain:retainNativeParent,shutdown,
    prepareQuit:async()=>{try{return await prepareQuit();}catch(error){void diagnostics.recordError('desktop','request_failed',error);return false;}},
    onReleased:()=>finishDesktopQuit(),
    onRetained:()=>{desktopLifecycle.cancelQuit();reopenCancelledWindow();},
    onBlocked:async error=>{shutdownPromise=null;desktopLifecycle.cancelQuit();void diagnostics.recordError('native-apps','parent_retained',error);if(nativeOwnershipPossible(nativeApps))await retainNativeParent().catch(hideError=>diagnostics.recordError('native-apps','hide_failed',hideError));},
    onFailure: error => {
      crashLog.recordFatal('shutdown_failed', error);
      console.error('BLACKICE shutdown:', error.message);
      finishDesktopQuit(1);
    },
    onTimeoutBlocked:()=>{void diagnostics.recordError('native-apps','detach_unconfirmed',new Error('Quit is waiting for the existing native application session to release.'));},
    onTimeout:async()=>{
      // A provider that fails to acknowledge cancellation must not keep the app alive.
      try {
        await Promise.race([
          Promise.resolve(harness?.runtime.close?.()),
          new Promise(resolve => setTimeout(resolve, 3_000)),
        ]);
      } catch (error) { void diagnostics.recordError('desktop', 'stop_failed', error); }
      finally {
        await Promise.race([diagnostics.flush(), new Promise(resolve => setTimeout(resolve, 1000))]);
        if (!nativeOwnershipPossible(nativeApps)) {
          crashLog.recordFatal('shutdown_timeout', new Error('BLACKICE timed out while shutting down.'));
          app.exit(1);
        }
      }
    }
  });
  requestPlannedShutdown = () => { void handleSafeQuit({ preventDefault() {} }); };
  app.on('before-quit', event => {
    if (didClose) return;
    // Pending preparation owns close negotiation. A second quit cannot
    // tear down its server or arm a second handoff.
    if (!restartClosing && !maintenanceScheduled && (desktopRestart?.isPending() || maintenancePromise || plannedQuit)) { event.preventDefault(); desktopLifecycle.cancelQuit(); return; }
    void handleSafeQuit(event);
  });
  process.on('SIGTERM', () => app.quit());
  process.on('SIGINT', () => app.quit());
  // Capture native Chromium/renderer/GPU failures without sending process memory
  // to a vendor or server. Never make app startup depend on Crashpad availability.
  let localCrashReportsEnabled = false;
  try { localCrashReportsEnabled = (await initializeLocalCrashReporting({ app, crashReporter })).localOnly; }
  catch { console.warn('BLACKICE local-only crash reporting could not initialize.'); }
  app.whenReady().then(async () => {
    // Begin best-effort tracing before profile recovery. Diagnostic source reads
    // or checkpoint I/O must never delay the startup indicator or profile work.
    // If the first checkpoint cannot persist, health reports the limitation.
    void criticalStartupTrace.start({ buildFiles: {
      package: path.join(APP_DIR, 'package.json'),
      desktop: path.join(APP_DIR, 'desktop', 'main.mjs'),
      server: path.join(APP_DIR, 'server.mjs'),
      directjobs: path.join(APP_DIR, 'lib', 'direct-execution-jobs.mjs'),
      ledgermetrics: path.join(APP_DIR, 'lib', 'ledger-startup-metrics.mjs'),
      criticaltrace: path.join(APP_DIR, 'lib', 'startup-critical-trace.mjs'),
    } }).catch(() => {});
    profileTraceSpan = criticalStartupTrace.begin('desktop-profile');
    await repairDesktopShortcut({ shell, appData: app.getPath('appData'), executable: process.execPath, iconPath: DESKTOP_ICON, appUserModelId: APP_USER_MODEL_ID })
      .catch(() => console.warn('BLACKICE could not refresh its Windows shortcut icon.'));
    await startup.showIndicator();
    startup.progress('profile', 'started');
    await startup.step(() => awaitProfileMaintenance({profileDir:app.getPath('userData')}));
    await startup.step(() => recoverProfileRestore({profileDir:app.getPath('userData')}));
    maintenanceReceipt=await startup.step(() => readMaintenanceReceipt(app.getPath('userData')));
    await startup.step(() => diagnostics.init());
    await startup.step(() => diagnostics.record({ component: 'electron-crashpad', event: localCrashReportsEnabled ? 'local_enabled' : 'unavailable', mode: 'local-only', uploadToServer: false }));
    await startup.step(() => diagnostics.record({ component: 'desktop', event: 'started' }));
    if (process.platform === 'win32' && app.isPackaged && process.argv.includes('--updated')) {
      try {
        const receipt = await maintainInstalledStartup({ executable: process.execPath, profileDir: app.getPath('userData'), packaged: app.isPackaged });
        await diagnostics.record({ component: 'connection-startup', event: 'install_maintenance', ...receipt });
      } catch (error) {
        void diagnostics.recordError('connection-startup', 'install_maintenance_failed', error).catch(() => console.warn('BLACKICE startup maintenance could not be recorded.'));
      }
    }
    if(maintenanceReceipt)void diagnostics.record({component:'maintenance',event:maintenanceReceipt.status==='completed'?(maintenanceReceipt.mode==='backup'?'backup_completed':'restore_completed'):'maintenance_failed',...(maintenanceReceipt.status==='failed'?{level:'error',code:maintenanceReceipt.code}:{})});
    Menu.setApplicationMenu(null);
    const userData = app.getPath('userData');
    const dataDir = path.join(userData, 'data');
    const defaultCwd = app.isPackaged || launch.profileDir ? path.join(userData, 'workspace') : path.join(APP_DIR, 'workspace');
    await startup.step(() => fs.mkdir(dataDir, { recursive: true }));
    if (!launch.profileDir) await startup.step(() => migrateHistory(dataDir));
    // The primary owns every receipt and native handoff. Normal --restart calls
    // use the acknowledged local protocol; only explicit legacy bootstrap uses
    // the old single-instance event.
    desktopRestart = new DesktopRestartController({
      profileDir: userData,
      getIdentity: () => ({ pid: process.pid, startedAt: processStartedAt, profileDir: userData, mode: desktopLifecycle.status().mode }),
      getLaunchOptions: () => ({ execPath: process.execPath, args: buildDesktopRelaunchArgs({ profileDir: launch.profileDir, mode: desktopLifecycle.status().mode, showInactive: true }), profileDir: userData, mode: desktopLifecycle.status().mode }),
      checkReady: async context => {
        if (!restartReady || shutdownPromise || maintenancePromise) throw Object.assign(new Error('BLACKICE is starting, closing, or preparing profile maintenance.'), { code: 'DESKTOP_RESTART_CLOSING' });
        assertNativeParentUnowned(nativeApps);
        if (context.jobId && !context.origin) throw Object.assign(new Error('The originating restart action has no owned binding.'), { code: 'DESKTOP_RESTART_ORIGIN_INVALID' });
        await harness.assertRestartReady(context);
      },
      prepare: async context => {
        if (!restartReady || shutdownPromise || maintenancePromise) throw Object.assign(new Error('BLACKICE is no longer ready to restart.'), { code: 'DESKTOP_RESTART_CLOSING' });
        assertNativeParentUnowned(nativeApps);
        const preparation = await harness.beginRestart(context);
        try {
          if (context.jobId) {
            const job = await harness.directExecution.validateRestartOrigin(context.origin, { requireFinished: true });
            if (job.jobId !== context.jobId || job.ownerId !== context.ownerId) throw Object.assign(new Error('The originating action does not match the restart receipt.'), { code: 'DESKTOP_RESTART_ORIGIN_INVALID' });
          }
          await saveWindowState();
          await runtimeWriteChain;
          await diagnostics.flush();
          if (context.signal.aborted) throw Object.assign(new Error('The restart was cancelled.'), { code: 'DESKTOP_RESTART_CANCELLED' });
          // Negotiate renderer close before writing restarting or arming Electron.
          await preparePlannedQuit('restart', context.signal);
          return preparation;
        } catch (error) {
          if (preparation?.forceEffects && error && typeof error === 'object') error.forceEffects = preparation.forceEffects;
          throw error;
        }
      },
      release: () => { harness?.endRestart(); releasePlannedQuit('restart'); },
      relaunch: options => { assertNativeParentUnowned(nativeApps); harness.assertRestartPrepared(); assertPlannedWindowClosed(); app.relaunch(options); restartClosing = true; },
      quit: requestPlannedShutdown,
    });
    await startup.step(() => desktopRestart.init());
    // A native restart can originate in an older process without the new flag.
    // Recognize its existing receipt before activating either desktop window.
    if (desktopRestart.isRestartStartup()) { launch.showInactive = true; desktopLifecycle.activateWindow = false; }
    else if (!launch.showInactive) startup.activateIndicator();
    startup.progress('profile', 'ready');
    criticalStartupTrace.end(profileTraceSpan, 'ready');
    const local = await startup.step(() => startupPhase(diagnostics, 'local-harness', () => startLocalHarness(dataDir, defaultCwd)), value => value.instance.close());
    harness = local.instance;
    agentAttention = createAgentAttention({ engine: harness.engine, conversations: harness.conversations, powerSaveBlocker, Notification,
      isWatching: () => Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused()),
      onOpen: () => { if (mainWindow && !mainWindow.isDestroyed()) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.show(); mainWindow.focus(); } },
      onError: error => { void diagnostics.recordError('desktop', 'request_failed', error); } });
    app.once('will-quit', () => agentAttention?.stop());
    // Live desktop UIA is retired. Starting the contained browser must not enable it.
    harness.server.on('relay.shutdown', () => app.quit());
    origin = local.url;
    conversationBrowserNavigation = new ConversationBrowserNavigation({driver: liveBrowserDriver(),getHost:()=>mainWindow});
    const ownerRecoveryHandlers = createOwnerRecoveryHandlers({ trustedSender, control: harness.ownerRecovery, showMessageBox: options => dialog.showMessageBox(mainWindow, options) });
    ipcMain.handle('relay:review-retained-effect', ownerRecoveryHandlers.review);
    ipcMain.handle('relay:cancel-retained-effect', ownerRecoveryHandlers.cancel);
    ipcMain.handle('relay:write-clipboard', createClipboardHandler({ trustedSender, writeText: text => clipboard.writeText(text) }));
    ipcMain.handle('relay:browser-surface', async (event, request) => {
      if (!trustedSender(event)) throw new Error('Browser surface requests must come from BLACKICE.');
      let result;
      try {
        result = await performBrowserSurface(harness?.browser?.driver, mainWindow, request);
      } catch (error) {
        // Keep the original surface error discoverable after a later UI retry.
        try { await diagnostics?.recordError('browser', 'browser_failed', error); } catch {}
        throw error;
      }
      liveBrowserDriver()?.personalBrowser?.synchronize();
      return result;
    });
    ipcMain.handle('relay:browser-conversation', (event, request) => {
      if (!trustedSender(event) || !request || typeof request !== 'object' || Array.isArray(request)
        || !['open','new-tab'].includes(request.action)
        || Object.keys(request).sort().join(',') !== 'action,conversationId'
        || typeof request.conversationId !== 'string') throw Error('Choose an active saved conversation.');
      const owner = resolveBrowserConversationOwner(request.conversationId, harness?.browser?.conversations);
      harness.browser.assertConversationOpen(owner);
      if (!conversationBrowserNavigation) throw Error('The native Browser workspace is unavailable.');
      return conversationBrowserNavigation.open(owner,{newTab:request.action==='new-tab'});
    });
    ipcMain.handle('relay:browser-personal', (event, request) => {
      if (!trustedSender(event)) throw new Error('Personal browser requests must come from BLACKICE.');
      const controls = liveBrowserDriver()?.personalBrowser;
      if (!controls) throw new Error('The personal browser controls are not available.');
      return controls.perform(request);
    });
    handle('relay:minimize', () => mainWindow.minimize());
    handle('relay:maximize', () => {
      if (mainWindow.isMaximized()) mainWindow.unmaximize(); else mainWindow.maximize();
      return mainWindow.isMaximized();
    });
    handle('relay:close', () => { mainWindow?.close(); });
    handle('relay:pick-folder', async () => {
      const result = await dialog.showOpenDialog(mainWindow, {
        title: 'Choose an agent workspace', properties: ['openDirectory', 'createDirectory'], defaultPath: defaultCwd,
      });
      return result.canceled ? null : result.filePaths[0];
    });
    handle('relay:pick-local-model-file', () => pickLocalModelFile(harness.runtime.localModels, options => dialog.showOpenDialog(mainWindow, options)));
    handle('relay:pick-files', async () => {
      const result = await dialog.showOpenDialog(mainWindow, {
        title: 'Attach files to your task', properties: ['openFile', 'multiSelections'], defaultPath: defaultCwd,
        filters: [{ name: 'All files', extensions: ['*'] }],
      });
      return result.canceled ? [] : result.filePaths;
    });
    ipcMain.handle('relay:open-artifact', async (event, reference) => {
      if (!trustedSender(event) || !reference || typeof reference !== 'object' || Array.isArray(reference)
        || Object.keys(reference).some(key => !['taskId','artifactId'].includes(key))
        || !/^[a-zA-Z0-9_-]{1,100}$/.test(reference.taskId || '') || !/^artifact_[a-f0-9-]{36}$/.test(reference.artifactId || '')) throw new Error('Choose a file registered for this task.');
      const artifact = await harness.tasks.verifyArtifact(reference.taskId, reference.artifactId);
      const error = await shell.openPath(artifact.path); if (error) throw new Error(error);
      return { opened: true, name: artifact.fileName };
    });
    handle('relay:detach-desktop', detachDesktop);
    handle('relay:backup-profile',()=>profileMaintenance('backup'));
    handle('relay:restore-profile',()=>profileMaintenance('restore'));
    const shortcutRegistered = globalShortcut.register('Control+Alt+Escape', () => {
      void diagnostics.record({ component: 'desktop', event: 'emergency_stop', level: 'warning' });
      void detachDesktop().catch(error => diagnostics.recordError('desktop', 'emergency_stop_failed', error));
    });
    if (!shortcutRegistered) console.warn('Ctrl+Alt+Escape is already reserved by another application. Use Detach desktop in BLACKICE.');
    runtimeRecord = {
      pid: process.pid, executable: process.execPath, url: origin, version: app.getVersion(), startedAt: processStartedAt, shortcutRegistered, at: new Date().toISOString(),
      profileMode: launch.profileDir ? 'custom' : 'default',
      capabilities: { electron: true, nativeRestart: true, encryptedSecretsAvailable: safeStorage.isEncryptionAvailable(), containedBrowser: true },
    };
    // Exact Windows kernel creation time prevents a stale PID from targeting a
    // different process. Startup remains available if identity capture fails.
    try { hardRestartIdentity = await windowsProcessIdentity(); } catch { hardRestartIdentity = null; }
    await startup.step(() => saveRuntimeRecord());
    await startup.step(() => startupPhase(diagnostics, 'window', async () => { await loadWindowState(); await desktopLifecycle.start(); }));
    liveBrowserDriver()?.personalBrowser?.synchronize();
    await startup.step(() => diagnostics.record({ component: 'desktop', event: 'ready' }));
    await startup.step(() => desktopRestart.confirmStartup());
    restartReady = true;
    criticalStartupTrace.mark('desktop-ready');
    await startup.step(() => saveRuntimeRecord());
    void criticalStartupTrace.finish('ready').catch(() => {});
  }).catch(async error => {
    criticalStartupTrace.end(profileTraceSpan, 'failed', error);
    void criticalStartupTrace.finish('failed').catch(() => {});
    if (startup.stopped || shutdownPromise || didClose) return;
    crashLog.recordFatal('start_failed', error);
    startup.progress('local-harness', 'failed');
    await diagnostics.recordError('desktop', 'start_failed', error);
    if (!launch.headless && !launch.background) dialog.showErrorBox('BLACKICE could not start', error.message);
    else console.error('BLACKICE could not start:', error.message);
    try{await shutdown();}catch(stopError){if(nativeOwnershipPossible(nativeApps)||stopError.nativeReleaseBlocked){shutdownPromise=null;desktopLifecycle.cancelQuit();await diagnostics.recordError('native-apps','parent_retained',stopError);await retainNativeParent().catch(()=>{});return;}}
    didClose = true; app.exit(1);
  });
}
}
