import {ToolDescriptionOverrides} from './lib/tool-description-overrides.mjs';
import { getObservedProviderTools } from './lib/prompt-gateway.mjs';
import { AnalysisStore, searchMethods } from './lib/analysis-store.mjs';
import { analysisPicture } from './lib/analysis-picture.mjs';
import { ANALYSIS_SKILL, analysisDirectTool } from './lib/analysis-tool.mjs';
import {ExecutionLayerOverrides} from './lib/execution-layer-overrides.mjs';
import {handleTaskActionDirectoryHttp} from './lib/task-action-directory-http.mjs';
import {handleTurnReceiptsHttp} from './lib/turn-receipts-http.mjs';
import {BLACKICE_CLIENT_INFO} from './lib/harness-identity.mjs';
import { InstructionStore } from './lib/instruction-store.mjs';
import { handleInstructionSettingsHttp } from './lib/instruction-settings-http.mjs';
import { stoppedBrowserOwnerStatus, activeBrowserOwnerStatus, readStoppedTabEffects } from './lib/browser-stopped-adoption.mjs';
import {VisualArtifacts,visualTool,nativeVisualTools,handleVisualHttp} from './lib/visual-artifacts.mjs';
import {handleConversationActivityHttp} from './lib/conversation-activity-http.mjs';
import {sendConversationFamily} from './lib/conversation-family-http.mjs';
import {createNativePlanningTools} from './lib/native-planning-tools.mjs';
import {NativeTaskContextBridge,createNativeTaskContextTool} from './lib/native-task-context-bridge.mjs';
import http from 'node:http';
import { checkGitHubCli } from './lib/github-cli-status.mjs';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ConversationArchive } from './lib/conversations.mjs';
import { createConversationHistorySource } from './lib/conversation-history-source.mjs';
import { ConversationFolders } from './lib/conversation-folders.mjs';
import { ConversationGoals } from './lib/conversation-goals.mjs';
import { createShutdownSteps } from './lib/shutdown-steps.mjs';
import {handleNativeWriteRecoveryHttp} from './lib/native-write-recovery-http.mjs';
import { handleConversationGoalsHttp } from './lib/conversation-goals-http.mjs';
import { conversationGoalsDirectTool } from './lib/conversation-goals-direct-tool.mjs';
import { createActivityService } from './lib/activity.mjs';
import { createOperationsService, isRetiredCronRoute, cronRetiredError } from './lib/retired-operations.mjs';
import {ProjectStore} from './lib/projects.mjs';
import {MethodStore} from './lib/methods.mjs';
import {CapabilityStore} from './lib/capabilities.mjs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { HarnessEngine } from './lib/engine.mjs';
import { startupPhase } from './lib/startup-timing.mjs';
import { CodexRuntime } from './lib/codex.mjs';
import { RetiredDesktopController, DESKTOP_RETIRED_MESSAGE } from './lib/desktop-retired.mjs';
import { NativeWindowManager } from './lib/native-window-tools.mjs';
import {SkillFolderStore} from './lib/skill-folders.mjs';
import { createSkillsCatalog, skillIdFromRequestPath } from './lib/skills-catalog.mjs';
import { listStarterUserSkills, installStarterUserSkills } from './lib/starter-user-skills.mjs';
import { PlanningBrowserStore } from './lib/planning-browser.mjs';
import { PlanningBrowserRuntime } from './lib/planning-browser-runtime.mjs';
import { PlanningDiagnostics } from './lib/planning-diagnostics.mjs';
import { handlePlanningDiagnosticsHttp } from './lib/planning-diagnostics-api.mjs';
import { handlePlanningBrowserHttp, planningBrowserCatalog } from './lib/planning-browser-http.mjs';
import { ResponseCycleService } from './lib/response-cycle.mjs';
import { assertExecutablePlanningMode } from './public/response-cycle-model.mjs';
import { createDirectProviderSetupTools } from './lib/provider-setup-tools.mjs';

import { providerSetupHTTP, providerPreviewHTTP } from './lib/provider-setup-http.mjs';
import { LocalModelManager } from './lib/local-model-manager.mjs';
import { createMiniCPMLocalProfileSetup } from './lib/minicpm-local-profile.mjs';
import { localModelHTTP } from './lib/local-model-http.mjs';
import { RemoteGpuManager, remoteGpuHTTP } from './lib/remote-gpu.mjs';
import { connectorBrowserOwner } from './lib/connector-browser-owner.mjs';
import { browserConversationStatus, browserConversationTransfer, resolveBrowserConversationOwner } from './lib/browser-conversations.mjs';
import { createDirectPlanningExecutionTools } from './lib/direct-planning-execution-tools.mjs';
import { createDirectPlanningBrowserTools } from './lib/direct-planning-browser-tools.mjs';
import { PromptTemplateStore } from './lib/prompt-templates.mjs';
import { BrowserWorkspace } from './lib/browser.mjs';
import { recoverTerminalBrowserOwners } from './lib/browser-owner-recovery.mjs';
import { ProviderRuntime } from './lib/providers.mjs';
import { CHAT_MODE_RETIRED_MESSAGE } from './lib/retired-models.mjs';
import { IdentityStore } from './lib/identity.mjs';
import { ConnectionManager } from './lib/mcp.mjs';
import { ToolConnectionManager } from './lib/tool-connections.mjs';
import { AttachmentStore } from './lib/attachments.mjs';
import { TaskStateStore } from './lib/task-state.mjs';
import { TaskInbox } from './lib/inbox.mjs';
import { RuntimeSettingsStore } from './lib/runtime-settings.mjs';
import { handleIdleInterruptionsHttp } from './lib/idle-interruptions-http.mjs';
import { createMissionWorkflow } from './public/mission-model.mjs';
import { freshChatTaskRequest } from './lib/chat-fresh-tasks.mjs';
import {LiveEditJournal} from './lib/live-edits.mjs';
import { createSignedBrowserIntegration } from './lib/signed-browser.mjs';
import { chromeBrowserStatus, registerChromeBrowser } from './lib/chrome-browser.mjs';
import { revealBrowserOS } from './lib/browser-window.mjs';
import { BrowserImportBridge } from './lib/browser-import.mjs';
import { BrowserCredentialVault, credentialCheck, credentialError } from './lib/browser-credentials.mjs';
import { BrowserCredentialMirror } from './lib/browser-credential-mirror.mjs';
import { BrowserCredentialDestination } from './lib/browser-credential-destination.mjs';
import { createDirectBrowserCredentialTools } from './lib/browser-credential-tools.mjs';
import { createDirectConnectedBrowserTools, createDirectBrowserProfileTools } from './lib/connected-browser-tools.mjs';
import { BrowserProfileStore } from './lib/browser-profile.mjs';
import { DiagnosticsStore } from './lib/diagnostics.mjs';
import { writeEventStream } from './lib/event-stream.mjs';
import {ApplicationWorkspace} from './lib/application-workspace.mjs';
import { planningQuery, listPlanningWorkspace, editPlanningWorkspace, readPlanningAwareness, updatePlanningPresence, readPlanningOrganization, editPlanningOrganization, projectPlanningWorkspace, guardArchivedProjectExecution } from './lib/planning-workspace.mjs';
import { PlanningOrganizationStore } from './lib/planning-organization.mjs';
import { RemoteAccessManager } from './lib/remote-access.mjs';
import { RemoteAvailabilityHost } from './lib/remote-availability-host.mjs';
import { RemoteAgentAPI, isRemoteAgentPath } from './lib/remote-agent-api.mjs';
import { ChatGPTOAuth } from './lib/chatgpt-oauth.mjs';
import { ChatGPTConnector } from './lib/chatgpt-connector.mjs';
import { createDirectExecutionContextTool } from './lib/direct-execution-context.mjs';
import { ChatGPTSchedulesAPI } from './lib/chatgpt-schedules.mjs';
import { ChatGPTSetup, CHATGPT_SETUP_URL } from './lib/chatgpt-setup.mjs';
import { ChatGPTPlanningAPI } from './lib/chatgpt-planning.mjs';
import { DirectExecutionAPI } from './lib/direct-execution-api.mjs';
import { StorageReclaimer } from './lib/storage-reclaim.mjs';
import { desktopRestartTool } from './lib/desktop-restart-tool.mjs';
import { frontendDevtoolsTool } from './lib/frontend-devtools-tool.mjs';
import { createDesktopRestartBarrier } from './lib/desktop-restart-barrier.mjs';
import { StorageManager } from './lib/storage-management.mjs';
import { ContextArchiveRetention } from './lib/context-archive-retention.mjs';
import { createArchiveReferenceReader } from './lib/context-archive-references.mjs';
import { chatGPTFileImportTool } from './lib/chatgpt-file-import.mjs';
import { chatGPTStartChatTool } from './lib/chatgpt-start-chat.mjs';
import { planningOntologyDirectTool } from './lib/planning-ontology-direct-tool.mjs';
import { createOwnerRecovery } from './lib/owner-recovery.mjs';

const APP_DIR = path.dirname(fileURLToPath(import.meta.url));
const APP_VERSION = JSON.parse(await fs.readFile(path.join(APP_DIR, 'package.json'), 'utf8')).version;
const LOCAL_BROWSER_CLIENT = Object.freeze({ id: 'local-browser-tools', label: 'BLACKICE browser commands', kind: 'local-browser', scopes: ['read', 'browser:read', 'browser:write', 'files:read', 'files:write', 'commands:run'] });
const LOCAL_BROWSER_TOOLS = new Set(['blackice_browser_read', 'blackice_browser_action', 'blackice_connected_browser_read', 'blackice_connected_browser_action', 'blackice_profile_list', 'blackice_profile_import', 'blackice_profile_connect']);
const LOCAL_FRONTEND_CLIENT = Object.freeze({ id: 'local-frontend-tools', label: 'BLACKICE frontend development', kind: 'local-frontend', scopes: ['read', 'commands:run'] });
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ttf': 'font/ttf' };
const safeEqual = (a, b) => {
  if (typeof a !== 'string') return false;
  const first = Buffer.from(a), second = Buffer.from(b);
  return first.length === second.length && timingSafeEqual(first, second);
};

export async function createHarnessServer(options = {}) {
  const port = Number(options.port ?? process.env.RELAY_PORT ?? 4317);
  const defaultCwd = path.resolve(options.defaultCwd || process.env.RELAY_WORKSPACE || path.join(APP_DIR, 'workspace'));
  const dataDir = options.dataDir || path.join(APP_DIR, 'data');
  const storageManager = options.storageManager || new StorageManager({ dataDir: path.resolve(dataDir), workspaceDir: defaultCwd });
  // A queued deletion is applied before any durable store can hydrate or rewrite it.
  let storageStartupWarning = null;
  try { await storageManager.applyAtStartup(); }
  catch (error) { storageStartupWarning = error.message; }
  await fs.mkdir(defaultCwd, { recursive: true });
  const remoteAccess = options.remoteAccess === false ? null : options.remoteAccess || new RemoteAccessManager({ dataDir, availabilityFactory: options => new RemoteAvailabilityHost(options) });
  await remoteAccess?.init();
  const diagnostics=options.diagnostics||await new DiagnosticsStore({dataDir:path.resolve(dataDir),version:APP_VERSION}).init();
  const runtimeSettings = options.runtimeSettings || await new RuntimeSettingsStore({ dataDir,
    nativeHistoryOwner:!options.runtime||options.runtime.status().isolatedHistory===true?'relay':'codex' }).init();
  const showBrowserOS = options.showBrowserOS || revealBrowserOS;
  const runtime = options.runtime || new ProviderRuntime({ codex: new CodexRuntime({ isolatedHistory: true }), dataDir, ...options.secretStorage });
  runtime.getPromptGatewayEnabled = id => (runtimeSettings.get().promptGatewayProviders || []).includes(id);
  runtime.getPromptGatewayConfig = id => {
    const s = runtimeSettings.get();
    const def = s.promptGatewayDefaultConfig && typeof s.promptGatewayDefaultConfig === 'object' ? s.promptGatewayDefaultConfig : {};
    const routeCfg = (s.promptGatewayConfig || {})[id] || {};
    return Object.keys(def).length || Object.keys(routeCfg).length ? { ...def, ...routeCfg } : null;
  };
  await runtime.init?.();
  const localModels = options.localModels || new LocalModelManager({dataDir, diagnostics});
  await localModels.init?.();
  runtime.localModels = localModels;
  const remoteGpu = options.remoteGpu || new RemoteGpuManager({dataDir:path.resolve(dataDir), runtime});
  await remoteGpu.init?.();
  const localModelProfile = options.localModelProfile || createMiniCPMLocalProfileSetup({manager:localModels, runtime, dataDir:path.resolve(dataDir)});
  await localModelProfile.init();
  const desktop = new RetiredDesktopController();
  const nativeWindows = options.nativeWindowManager || (options.nativeWindows ? new NativeWindowManager({ ...options.nativeWindows, dataDir }) : null);
  const browser = options.browser || new BrowserWorkspace();
  const applicationWorkspace=options.applicationWorkspace||await new ApplicationWorkspace({dataDir,runtime:options.applicationRuntime,catalog:options.applicationCatalog}).init();
  const skillsCatalog=createSkillsCatalog({dataDir});
  const skillFolders=new SkillFolderStore({dataDir,skillExists:id=>skillsCatalog.has(id)});
  const planningBrowser = options.planningBrowser || await new PlanningBrowserStore({ dataDir: path.resolve(dataDir) }).init();
  const planningBrowserRuntime = options.planningBrowserRuntime || new PlanningBrowserRuntime({ store: planningBrowser, runtime, getSettings: () => runtimeSettings.get(), defaultCwd, onUpdated: event => sendEvent(event) });
  const prompts = options.prompts || new PromptTemplateStore({ dataDir }); await prompts.init();
  const identity = options.identity || new IdentityStore({ dataDir }); await identity.init();
  const instructionSettings = options.instructionSettings || options.engine?.instructionSettings || new InstructionStore({ dataDir }); await instructionSettings.init();
  const executionContext = createDirectExecutionContextTool({ instructionSettings, identity, skillsCatalog });
  const connections = options.connections || new ConnectionManager({ dataDir, ...options.secretStorage, persistenceDiagnostics:process.env.BLACKICE_PERSISTENCE_DIAGNOSTICS==='1'?event=>diagnostics.record(event):null }); await connections.init();
  const toolConnections = options.toolConnections || options.engine?.toolConnections || new ToolConnectionManager({ dataDir, ...options.secretStorage, persistenceDiagnostics:process.env.BLACKICE_PERSISTENCE_DIAGNOSTICS==='1'?event=>diagnostics.record(event):null }); await toolConnections.init();
  const browserProfiles = options.browserProfiles || await new BrowserProfileStore({ dataDir: path.resolve(dataDir) }).init();
  let browserProfileState = { sources: [], imports: [], loaded: false };
  const refreshBrowserProfiles = async () => { browserProfileState = { ...await browserProfiles.discover(), loaded: true }; return browserProfileState; };
  const signedIntegration=options.signedBrowser===true?createSignedBrowserIntegration({...options.signedBrowserOptions,connections,startBrowser:options.startSignedBrowser}):null;
  let notifySignedBrowser=()=>{};
  const refreshSignedBrowser=async options=>{if(!signedIntegration)return undefined;const value=await signedIntegration.refresh(options);notifySignedBrowser();return value;};
  if(signedIntegration){connections.signedBrowser=signedIntegration.status();connections.refreshSignedBrowser=refreshSignedBrowser;void refreshSignedBrowser().catch(()=>{});}
  let browserImport, browserCredentials, browserCredentialMirror, browserCredentialDestinations, browserConversations;
  const browserStatus = req => {
    const info = browserImport?.snapshot(), localManagement = Boolean(req && req.headers?.['x-blackice-remote'] !== '1');
    return { ...browserConversationStatus(browser.status(), browserConversations), browserProfiles: browserProfileState, ...(signedIntegration ? { signedBrowser:signedIntegration.status() } : {}), ...(options.signedBrowser === true ? { chromeBrowser: chromeBrowserStatus({ connections }), ...(info ? { neoImport: { ...info, localManagement, capabilities: { ...info.capabilities, open: localManagement && info.capabilities.open === true } } } : {}) } : {}) };
  };
  let chromeConnect;
  const attachments = options.attachments || new AttachmentStore({ dataDir }); await attachments.init();
  const tasks = options.tasks || new TaskStateStore({ dataDir: path.resolve(dataDir) }); await tasks.init();
  const planningOrganization = options.planningOrganization || new PlanningOrganizationStore({ dataDir: path.resolve(dataDir) }); await planningOrganization.init();
  // Native Thunderbird/Himalaya integration is retired. Existing on-disk email
  // data is preserved, but no mailbox adapter, OAuth flow, or CLI is started.
  // Explicit injected stores remain usable in legacy test harnesses only.
  const emailOAuth = options.emailOAuth || null;
  const email = options.email || null;
  const emailSnapshot = req => email ? ({ ...email.snapshot(), localManagement: req?.headers['x-blackice-remote'] !== '1', setupHints: {} }) : ({ available: false, retired: true });
  const ownerRecovery=createOwnerRecovery({enabled:options.nativeOwnerRecovery===true});
  const engine = options.engine || new HarnessEngine({ experimentalChatControllers:false, ownerRecovery, runtime, dataDir, defaultCwd, desktop, browser, identity, instructionSettings, connections, toolConnections, tasks, attachments, email, ...(options.maxConcurrentRuns !== undefined ? {maxConcurrentRuns:options.maxConcurrentRuns} : {}) });
  engine.toolConnections = toolConnections;
  engine.ownerRecovery=ownerRecovery;
  engine.instructionSettings=instructionSettings;
  const toolDescriptions=options.toolDescriptions||engine.toolDescriptions||new ToolDescriptionOverrides({dataDir});
  await toolDescriptions.init();
  engine.toolDescriptions=toolDescriptions;
  const executionLayers=options.executionLayers||engine.executionLayers||new ExecutionLayerOverrides({dataDir});
  await executionLayers.init();
  engine.executionLayers=executionLayers;
  const activeBrowserCleanupRunIds = () => {
    const ids = new Set(engine.executionStatus().activeRunIds || []);
    // Live/unsettled work protects the entire task. A *settled* failed or
    // cancelled run may be resumed, but does not freeze every tab in all other
    // runs of that conversation: guard its exact run ID instead.
    const running = new Set(['queued', 'running', 'waiting', 'paused', 'awaiting_input', 'awaiting-user']);
    for (const run of engine.runs?.values() || []) {
      const inFlight = running.has(run.status) || run.settled === false;
      if (!inFlight && !['failed', 'cancelled'].includes(run.status)) continue;
      ids.add(run.id);
      if (inFlight && run.taskId) ids.add(run.taskId);
    }
    return ids;
  };
  await startupPhase(diagnostics, 'history', () => engine.init());
  // The history loader has now marked interrupted runs terminal. Reconcile
  // their saved browser owners before accepting new tasks, without replaying
  // any page action or touching owners whose run state is unknown or active.
  const terminalBrowserRecovery = await startupPhase(diagnostics, 'browser-owner-recovery', () => recoverTerminalBrowserOwners(browser, engine.runs));
  for (const failure of terminalBrowserRecovery.failures) await diagnostics.recordError('browser', 'terminal_owner_recovery_failed', new Error(failure.message));
  engine.runtimeSettings = runtimeSettings;
  engine.prompts = prompts;
  engine.email = email;
  engine.applicationWorkspace=applicationWorkspace;
  engine.nativeWindows=nativeWindows;
  const conversations=await startupPhase(diagnostics, 'conversations', () => new ConversationArchive({dataDir,engine,store:tasks}).init());
  // A chat that is still running has no saved file yet. Its artifacts are not leftovers.
  const liveChatIds=()=>{const ids=new Set();try{const runs=engine.runs instanceof Map?[...engine.runs.values()]:engine.listRuns();for(const run of runs){if(typeof run?.taskId==='string')ids.add(run.taskId);if(typeof run?.id==='string')ids.add(run.id);}}catch{}return[...ids];};
  engine.historySource=createConversationHistorySource(conversations);
  const contextRetention = new ContextArchiveRetention({dataDir,
    getProtectedNames: createArchiveReferenceReader(conversations,engine,path.resolve(dataDir,'context-archives'))});
  const conversationFolders=await startupPhase(diagnostics, 'conversation-folders', () => new ConversationFolders({dataDir,conversations}).init());
  browserConversations = conversations;
  browser.setConversationArchive?.(conversations);
  engine.recallPastChat=(run,query)=>conversations.recallPastChat(run,query);
  engine.conversationAdmission=run=>conversations.assertRunAdmission(run);
  engine.persistConversation = run => conversations.capture(run);
  engine.debugTraceRunResolver = runId => conversations.get(runId);
  const goals = await new ConversationGoals({ engine, conversations, autoStart: false }).init();
  // Recent-run retention must not turn a repeated send into a new task.
  const recoverClientRequest = async value => {
    const id = engine.clientRequestRunId?.(value?.requestId);
    if (id && !engine.runs.has(id)) engine.restoreArchivedRun(await conversations.get(id));
  };
  const inbox = options.inbox || new TaskInbox({ dataDir, engine, createWorkflow: item => createMissionWorkflow({ id: `inbox-${item.id}`, task: item.input, cwd: item.cwd }) });
  const responseCycle=options.responseCycle===false?null:options.responseCycle||new ResponseCycleService({store:planningBrowser,runner:planningBrowserRuntime,engine,conversations,getSettings:()=>runtimeSettings.get(),onUpdated:event=>sendEvent(event)});
  engine.responseCycle=responseCycle;
  const planningDiagnostics=responseCycle?new PlanningDiagnostics({store:planningBrowser,cycles:responseCycle,runner:planningBrowserRuntime,getSettings:()=>runtimeSettings.get(),readRun:async id=>{try{return engine.getRun(id);}catch{return conversations.get(id);}}}):null;
  let providerStartupPending=true;
  const operations=options.operations||(options.operationsFactory||createOperationsService)({dataDir,inbox,engine,conversationArchive:conversations,providerStartupPending:()=>providerStartupPending});
  // Preserve saved schedule history without initializing the retired executor.
  // Goals own ongoing work; this service starts no scheduler or outbound delivery.
  engine.operations=operations;
  const projects=await new ProjectStore({dataDir,engine,isPaused:()=>Boolean(engine.maintenanceRequested)}).init();
  guardArchivedProjectExecution(projects, planningOrganization);
  const capabilities=await new CapabilityStore({dataDir,projects}).init();
  const methods=await new MethodStore({dataDir,projects}).init();
  engine.projects=projects;engine.capabilities=capabilities;engine.methods=methods;
  const pauseProjects=reason=>Promise.all(projects.list().filter(project=>project.status==='running').map(project=>projects.pause(project.id,reason)));
  const observers=new Map();
  const releaseObserver=(runId,response,group=observers.get(runId))=>{
    if(!group)return;group.clients.delete(response);
    if(!group.clients.size&&observers.get(runId)===group){observers.delete(runId);group.controller.abort();liveEdits.forget(runId).catch(()=>{});}
  };
  const writeObserver=(runId,response,text)=>{
    const accepted=writeEventStream(response,text);
    if(!accepted)releaseObserver(runId,response);
    return accepted;
  };
  const liveEdits=options.liveEdits||new LiveEditJournal({dataDir,onEvent:(runId,event)=>{const text=`data: ${JSON.stringify({type:'run.edit',runId,data:event})}\n\n`;for(const response of observers.get(runId)?.clients||[])writeObserver(runId,response,text);}});engine.liveEdits=liveEdits;
  const stopObserving=async(runId,reason)=>{const group=observers.get(runId);if(!group)return;observers.delete(runId);group.controller.abort();await liveEdits.forget(runId);for(const response of group.clients){if(writeEventStream(response,`data: ${JSON.stringify({type:'observe.stopped',runId,data:{reason}})}\n\n`))response.end();}group.clients.clear();};
  // Live Windows desktop access is retired; never auto-attach a UIA session.
  const session = randomBytes(32).toString('hex');
  const clients = new Set();
  const fileMutations = new Set();
  // Optional password-copy refreshes are not task/file mutations. A failed
  // background mirror queue must not govern the agent or desktop lifecycle.
  const credentialCopyRefreshes = new Set();
  const connectorStartupResponses = new Set();
  const connectorSetupResponses = new Set();
  let connectorStartupEnabling = null;
  const mutateStorage = async operation => {
    const pending = Promise.resolve().then(operation); fileMutations.add(pending);
    try { return await pending; } finally { fileMutations.delete(pending); }
  };
  let boundPort = port, closePromise, remoteStartup, maintenanceRequested=false, remoteAgentApi, chatGPTConnector, directExecution;
  const connectorPresence = () => ({ available: Boolean(remoteAccess && chatGPTConnector?.healthy), enabled: Boolean(chatGPTConnector?.enabled), localManagement: true });
  const beginMaintenance=async()=>{
    if(maintenanceRequested)throw Object.assign(new Error('Relay is already preparing profile maintenance.'),{status:409});
    if(engine.executionStatus().activeCount||planningBrowserRuntime.status().activeCount)throw Object.assign(new Error('Finish or stop active work before backing up or restoring Relay.'),{status:409});
    if(applicationWorkspace.status().sessions.some(item=>['starting','running','needs_attention'].includes(item.state)))throw Object.assign(new Error('End private application sessions before profile maintenance; they may contain unsaved work.'),{status:409});
    maintenanceRequested=true;engine.maintenanceRequested=true;
    try{if((await directExecution?.status())?.jobs.active || chatGPTConnector?.inflight.size)throw Object.assign(new Error('Finish or cancel active ChatGPT connector actions before profile maintenance.'),{status:409});await emailOAuth?.drain?.();await Promise.all([inbox.pause('Profile maintenance requested. Resume queued work when ready.'),operations.pause('Profile maintenance requested. Resume operations when ready.'),pauseProjects('Profile maintenance requested. Resume project work when ready.')]);
      // Finish admitted local writes before profile maintenance.
      await Promise.all([...fileMutations,prompts.writeChain,email?.writeChain,emailOAuth?.writeChain,connectorSetup.tail]);}
    catch(error){maintenanceRequested=false;engine.maintenanceRequested=false;throw error;}
  };
  const endMaintenance=()=>{maintenanceRequested=false;engine.maintenanceRequested=false;};
  const restartBarrier = createDesktopRestartBarrier({
    isClosing: () => Boolean(closePromise),
    isMaintenance: () => maintenanceRequested,
    getEngineStatus: () => { const state = engine.executionStatus(); return { ...state, activeCount: (state.activeCount || 0) + planningBrowserRuntime.status().activeCount }; },
    getApplicationSessions: () => {
      if (applicationWorkspace.storageError) throw Object.assign(new Error('Private application session history could not be safely saved. Inspect it before restarting.'), { code: 'DESKTOP_RESTART_STORAGE', status: 503 });
      return applicationWorkspace.status().sessions;
    },
    getBrowserStatus: () => browser.status(),
    getDirectJobs: async () => {
      if (!directExecution) return [];
      if (directExecution.storageError) throw new Error('Direct action storage needs recovery before restarting.');
      return directExecution.jobs.snapshot({ unfinishedOnly: true });
    },
    getOriginJob: origin => directExecution.validateRestartOrigin(origin),
    getPendingActions: () => Boolean(inbox.hasPendingWork() || operations.hasPendingWork() || projects.hasPendingWork() || emailOAuth?.flow || emailOAuth?.callbackOperations?.size || emailOAuth?.requests?.size || connectorStartupEnabling),
    setMaintenance: value => { maintenanceRequested = value; engine.maintenanceRequested = value; },
    stopWork: async ({ signal, onPrivateSessionStopped = () => {}, onBrowserEffects = () => {} }) => {
      const check = () => { if (signal.aborted) throw Object.assign(new Error('The forced restart preparation was stopped.'), { code: 'DESKTOP_RESTART_CANCELLED' }); };
      const reason = 'Forced restart requested. Automatic work remains paused; inspect stopped work before resuming.';
      check();
      // Pause admissions durably before signalling existing owners. These pauses
      // intentionally survive a failed restart; cancelled work is never replayed.
      await Promise.all([inbox.pause(reason), operations.pause(reason), pauseProjects(reason)]);
      check();
      const jobs = directExecution ? await directExecution.jobs.snapshot({ unfinishedOnly: true }) : [];
      check();
      const pending = [], attempt = operation => { try { pending.push(Promise.resolve(operation())); } catch (error) { pending.push(Promise.reject(error)); } };
      const sessions = applicationWorkspace.status().sessions.filter(value => ['starting', 'running', 'needs_attention'].includes(value.state) || value.restartCleanup?.outcome === 'uncertain');
      for (const session of sessions) attempt(async () => {
        if (typeof applicationWorkspace.endForRestart !== 'function') throw new Error('Owned private-session cleanup is unavailable.');
        try {
          const result = await applicationWorkspace.endForRestart(session.id, { signal, onEffect: onPrivateSessionStopped });
          if (['requested', 'confirmed'].includes(result?.restartCleanup?.outcome)) onPrivateSessionStopped({ sessionId: session.id, outcome: result.restartCleanup.outcome });
          return result;
        } catch (error) {
          // Surface a lost close response only if its uncertain intent was
          // durably saved; never replay the potentially completed cleanup.
          if (!applicationWorkspace.storageError) {
            const outcome = applicationWorkspace.status().sessions.find(value => value.id === session.id)?.restartCleanup?.outcome;
            if (outcome === 'uncertain') onPrivateSessionStopped({ sessionId: session.id, outcome });
          }
          throw error;
        }
      });
      for (const job of jobs) attempt(() => directExecution.cancel(job.id, { ownerId: job.ownerId, reason }));
      for (const run of engine.activeRuns()) attempt(() => engine.cancelRun(run.id));
      attempt(() => engine.cancelCompactions?.());
      attempt(() => planningBrowserRuntime.cancelAll(reason));
      // The browser caller can observe cancellation before the adapter has
      // physically stopped. Capture the owned action's settlement separately,
      // while the gate prevents new work from entering its queue.
      let browserSettlement;
      attempt(() => { const result = browser.cancel(); browserSettlement = browser.active?.settled; return result; });
      attempt(() => emailOAuth?.drain?.());
      if (connectorStartupEnabling) pending.push(connectorStartupEnabling);
      const stopped = await Promise.allSettled(pending);
      check();
      if (stopped.some(value => value.status === 'rejected')) throw Object.assign(new Error('Owned work could not be safely stopped for restart.'), { code: 'DESKTOP_RESTART_PREPARE_FAILED', status: 503 });
      // A cancellation request is not settlement. Keep the gate until every
      // actual executor acknowledges it, then persist the resulting run state.
      await Promise.allSettled([...engine.executions.values(), ...planningBrowserRuntime.activePromises(), ...(directExecution ? [...directExecution.active.values()].map(value => value.settled) : []), ...(browserSettlement ? [browserSettlement] : [])]);
      // Owner finalizers may start as soon as the cancelled browser operation
      // settles. They are admitted cleanup, so wait for each physical browser
      // operation that was already queued before checking readiness again.
      while (browser.active?.settled) { check(); await browser.active.settled; }
      check();
      if (typeof browser.stopForRestart === 'function') {
        try { onBrowserEffects(await browser.stopForRestart({ signal, onEffect: onBrowserEffects })); }
        catch (error) { if (error?.forceBrowserEffects) onBrowserEffects(error.forceBrowserEffects); throw error; }
      }
      check();
      await engine.persist();
      check();
    },
    drain: async () => {
      // Finish admitted writes without cancelling work or changing persisted
      // queue settings. The shared gate prevents new mutations while draining.
      await Promise.all([
        ...(chatGPTConnector?.inflight || []),  ...fileMutations, ...planningBrowserRuntime.activePromises(),
        prompts.writeChain, email?.writeChain, emailOAuth?.writeChain,
        connectorSetup.tail, inbox.tail, operations.tail, projects.tail, directExecution?.jobs.tail, engine.writeChain,
      ]);
      const browserState = browser.status();
      if (browserState.available === true || browserState.persistentSession === true || browserState.tabs?.length) {
        if (typeof browser.flushPersistence !== 'function') throw Object.assign(new Error('Browser persistence could not be verified before restarting BLACKICE.'), { code: 'DESKTOP_RESTART_STORAGE', status: 503 });
        await browser.flushPersistence();
      }
    },
  });
  const assertRestartReady = context => restartBarrier.assertReady(context);
  const assertRestartPrepared = () => restartBarrier.assertPrepared();
  const beginRestart = context => restartBarrier.begin(context);
  const endRestart = () => restartBarrier.end();
  const status = req => { const info = runtime.status(); return { ...info, localModelProfile:req?.headers?.['x-blackice-remote'] === '1' ? {available:false, offerSetup:false} : localModelProfile.summary(), remoteGpu: req?.headers?.['x-blackice-remote'] === '1' ? null : remoteGpu.summary?.() ?? null, chatGPTConnector: connectorPresence(), browserCredentials: { available: true, localManagement: req?.headers?.['x-blackice-remote'] !== '1' }, error: info.error || info.lastError || null, cwd: defaultCwd, app: 'relay-agent-harness', version: APP_VERSION, maintenance:options.maintenanceStatus?.()||null, diagnostics:diagnostics.status(), desktopApp: Boolean(options.installPath), ...(options.installPath ? { installPath: options.installPath } : {}), runtimeSettings: runtimeSettings.get(), promptGatewayObservedTools: getObservedProviderTools(), execution: engine.executionStatus(), planningBrowser: planningBrowserRuntime.status(), storage: engine.storageStatus(), prompts: prompts.status(), email: email?.status?.() || { available: false, retired: true }, browser: browserStatus(req), applicationSessions:applicationWorkspace.status(), nativeWindows:nativeWindows?.availability()||{available:false}, identity: identity.status(), connections: connections.status(), mcpConnections: toolConnections.status(), attachments: attachments.status(), inbox: inbox.status(), conversations:conversations.status(),conversationFolders:conversationFolders.status(),operations:operations.status(),projects:projects.status(),capabilities:capabilities.status(),methods:methods.status() }; };
  const diagnosticRunStates=new Map();
  const supportSnapshot=()=>{const value=status();return diagnostics.snapshot({version:APP_VERSION,counts:{savedRuns:engine.runCount(),activeRuns:value.execution.activeCount,conversations:value.conversations.conversations,providers:value.providers?.length||0,connections:value.connections?.connections?.length||value.connections?.count||0},health:{storageHealthy:value.storage.healthy,conversationStorageHealthy:value.conversations.healthy,identityHealthy:value.identity.healthy,attachmentsHealthy:value.attachments.healthy,promptsHealthy:value.prompts.healthy,browserAvailable:value.browser.available,desktopAvailable:value.desktop?.available,inboxPaused:value.inbox.paused,operationsPaused:value.operations.paused}});};
  const sendEvent = event => {
    remoteAgentApi?.publish(event);
    if(event.type==='run.updated'&&event.runId&&event.data?.status&&diagnosticRunStates.get(event.runId)!==event.data.status){diagnosticRunStates.set(event.runId,event.data.status);if(diagnosticRunStates.size>1000)diagnosticRunStates.delete(diagnosticRunStates.keys().next().value);void diagnostics.record({component:'engine',event:['completed','failed','cancelled'].includes(event.data.status)?'run_finished':'run_started',state:event.data.status});}
    const text = `data: ${JSON.stringify(event)}\n\n`;
    for (const res of clients) {
      if (!writeEventStream(res,text)) clients.delete(res);
    }
  };
  notifySignedBrowser=()=>sendEvent({type:'browser.updated',data:browserStatus(),at:new Date().toISOString()});
  const offPlanningAwareness = tasks.awareness?.subscribe(data => sendEvent({ type: 'planning.awareness', data, at: new Date().toISOString() }));
  remoteAccess?.on?.('updated', value => sendEvent({ type: 'remote-access.updated', data: value, at: new Date().toISOString() }));
  options.desktopLifecycle?.on?.('updated', value => sendEvent({ type: 'desktop.lifecycle', data: value, at: new Date().toISOString() }));
  engine.on('event', sendEvent);
  runtimeSettings.on('updated', value => sendEvent({type:'runtime.settings',data:value,at:new Date().toISOString()}));
  prompts.on?.('updated', value => sendEvent({ type: 'prompts.updated', data: value, at: new Date().toISOString() }));
  engine.on('event', event => { if (event.type === 'run.updated' || event.type === 'node.updated' || event.type === 'execution.settings') sendEvent({ type: 'execution.updated', data: engine.executionStatus(), at: new Date().toISOString() }); });
  engine.on('event',event=>{if(event.type==='run.updated'&&event.data?.settled&&observers.has(event.runId)){Promise.resolve(liveEdits.flush?.(event.runId)).finally(()=>stopObserving(event.runId,'Task finished.')).catch(()=>{});}});
  engine.on('storage.updated', value => sendEvent({ type: 'storage.updated', data: value, at: new Date().toISOString() }));
  desktop.on?.('status', value => {
    sendEvent({ type: 'desktop.updated', data: value, at: new Date().toISOString() });
    if (!value.enabled) for (const run of engine.activeRuns()) if (run.workflow?.nodes.some(n => n.desktop)) engine.cancelRun(run.id);
  });
  desktop.on?.('action', value => sendEvent({ type: 'desktop.action', data: value, at: new Date().toISOString() }));
  browser.on?.('status', value => sendEvent({ type: 'browser.updated', data: value, at: new Date().toISOString() }));
  connections.on?.('status', value => sendEvent({ type: 'connections.updated', data: value, at: new Date().toISOString() }));
  toolConnections.on?.('status', value => sendEvent({ type: 'mcp-connections.updated', data: value, at: new Date().toISOString() }));
  email?.on?.('updated', value => sendEvent({type:'email.updated',data:email.status(),at:new Date().toISOString()}));
  operations.on?.('updated',value=>sendEvent({type:'operations.updated',data:value,at:new Date().toISOString()}));
  projects.on?.('updated',value=>sendEvent({type:'projects.updated',data:value,at:new Date().toISOString()}));
  capabilities.on?.('updated',value=>sendEvent({type:'capabilities.updated',data:value,at:new Date().toISOString()}));
  applicationWorkspace.on?.('updated',value=>sendEvent({type:'application-sessions.updated',data:value,at:new Date().toISOString()}));
  conversations.on?.('updated',value=>sendEvent({type:'conversations.updated',data:value,at:new Date().toISOString()}));
  conversations.on?.('metadata.updated',value=>sendEvent({type:'conversations.changed',data:value,at:new Date().toISOString()}));
  inbox.on?.('updated', value => sendEvent({ type: 'inbox.updated', data: value, at: new Date().toISOString() }));
  engine.on('storage.error', error => {void diagnostics.recordError('storage','storage_failed',error);console.error('History save failed; see support diagnostics.');});
  const runtimeUpdate = () => sendEvent({ type: 'runtime.status', data: status(), at: new Date().toISOString() });
  runtime.on?.('status', runtimeUpdate);
  runtime.on?.('error', error => { void diagnostics.recordError('runtime','runtime_failed',error);console.error('Agent runtime failed; see support diagnostics.'); runtimeUpdate(); });
  function json(res, code, value) { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); }
  async function body(req, maxBytes = 1024 * 1024) {
    if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) { const e = new Error('Send application/json.'); e.status = 415; throw e; }
    const chunks = []; let size = 0;
    for await (const chunk of req) { size += chunk.length; if (size > maxBytes) { const e = new Error('Request is too large.'); e.status = 413; throw e; } chunks.push(chunk); }
    if (closePromise) { const error = new Error('Relay is shutting down. Try again after it reopens.'); error.status = 503; throw error; }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Error('Invalid JSON request.'); }
  }
  async function promptBody(req, keys) {
    const value = await body(req);
    if (maintenanceRequested) throw Object.assign(new Error('Relay is closing for maintenance. Try again after it reopens.'), { status: 503 });
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) throw Object.assign(new Error('Choose prompt fields from the supported request format.'), { status: 400 });
    return value;
  }
  async function emailBody(req, keys, maxBytes = 300000) {
    const value = await body(req, maxBytes);
    if (maintenanceRequested || closePromise) throw Object.assign(new Error('BLACKICE is closing for maintenance.'), { status: 503 });
    if (!value || Array.isArray(value) || typeof value !== 'object' || Object.keys(value).some(key => !keys.includes(key))) throw Object.assign(new Error('Use only the supported email fields.'), { status: 400 });
    return value;
  }
  async function emailOperation(operation) {
    if (maintenanceRequested || closePromise) throw Object.assign(new Error('BLACKICE is closing for maintenance.'), { status: 503 });
    const pending = Promise.resolve().then(operation); fileMutations.add(pending);
    try { const value = await pending; sendEvent({type:'email.updated',data:email.status(),at:new Date().toISOString()}); return value; }
    finally { fileMutations.delete(pending); }
  }
  remoteAgentApi = new RemoteAgentAPI({ engine, tasks, conversations, planningOrganization, runtime, defaultCwd, version: APP_VERSION, recoverClientRequest, onEvent: sendEvent, isClosing: () => Boolean(closePromise || maintenanceRequested) });
  const connectorChanged = () => sendEvent({ type: 'chatgpt-connector.updated', data: connectorPresence(), at: new Date().toISOString() });
  const chatGPTOAuth = options.chatGPTOAuth || await new ChatGPTOAuth({ dataDir: path.resolve(dataDir), ...options.credentialStorage }).init();
  const connectorClosing = () => Boolean(closePromise || maintenanceRequested);
  browserImport = options.browserImport || new BrowserImportBridge({ isClosing: connectorClosing });
  const credentialPresence = () => ({ available: true, localManagement: true });
  const credentialsChanged = () => {
    sendEvent({ type: 'browser-credentials.updated', data: credentialPresence(), at: new Date().toISOString() });
    if (browserCredentialMirror && !connectorClosing()) {
      // Background password-copy queue maintenance is a convenience feature.
      // It is not an authority gate for browser work or core shutdown. The
      // vault may reject a late read when shutdown starts, which is expected.
      const pending = Promise.resolve().then(() => connectorClosing() ? undefined : browserCredentialMirror.reconcile())
        .catch(error => {
          if (connectorClosing() && error?.code === 'CREDENTIAL_CLOSED') return;
          browserCredentialMirror.lastError = {
            code: 'CREDENTIAL_MIRROR_REFRESH_FAILED',
            message: 'The optional browser password-copy queue needs attention. Check its status to retry.'
          };
          void diagnostics.recordError('credentials','copy_queue_refresh_failed',
            new Error('Optional browser password-copy queue refresh failed.')).catch(() => {});
        });
      credentialCopyRefreshes.add(pending);
      pending.finally(() => credentialCopyRefreshes.delete(pending));
    }
  };
  browserCredentials = options.browserCredentials || await new BrowserCredentialVault({ dataDir: path.resolve(dataDir), ...options.credentialStorage, isClosing: connectorClosing, onChange: credentialsChanged }).init();
  browserCredentialDestinations = options.browserCredentialDestinations || new BrowserCredentialDestination({ isClosing: connectorClosing });
  browserCredentialMirror = options.browserCredentialMirror || await new BrowserCredentialMirror({ dataDir: path.resolve(dataDir), vault: browserCredentials, ...options.credentialStorage, isClosing: connectorClosing,
    protectTemporaryDirectory: options.protectCredentialTemporaryDirectory,
    beginImport: async ({ destination, filePath, signal }) => {
      const receipt = await browserCredentialDestinations.open(destination, { source: 'user', signal });
      credentialCheck(signal);
      if (connectorClosing()) throw credentialError('The browser import handoff is closing.', 'CREDENTIAL_CLOSED', 503);
      await options.revealCredentialImportFile?.(filePath);
      return receipt;
    },
    onChange: () => sendEvent({ type: 'browser-credentials.updated', data: credentialPresence(), at: new Date().toISOString() }),
  }).init();
  engine.credentials = browserCredentials;
  browser.setPasswordManager?.(browserCredentials);
  const drawFolders = await new ConversationFolders({ dataDir, file: 'draw-folders-v1.json' }).init();
  const visuals = new VisualArtifacts({renderPreview:options.visualPreview,dataDir:path.resolve(dataDir),folders:drawFolders,assertConversation:id=>conversations.get(id),onChange:sendEvent,isClosing:connectorClosing});
  engine.nativeVisualTools=nativeVisualTools(visuals,{isClosing:connectorClosing});
  const analysis = new AnalysisStore({ dataDir: path.resolve(dataDir), onChange: sendEvent });
  engine.analysis = analysis;
  engine.analysisGuide = async () => (await skillsCatalog.detail({ id: ANALYSIS_SKILL })).content;
  visuals.drawingGuide = async () => (await skillsCatalog.detail({ id: 'builtin-svg-assets' })).content;
  // Analyses are filed the same way chats are, in their own tree.
  const analysisFolders = await new ConversationFolders({ dataDir, file: 'analysis-folders-v1.json' }).init();
  engine.analysisFolders = analysisFolders;
  engine.onAnalysisFoldersChange = () => sendEvent({ type: 'analysis.updated', at: new Date().toISOString() });
  engine.renderPicture = options.visualPreview;
  const emailClient = options.emailClient || null;
  directExecution = options.directExecution || await startupPhase(diagnostics, 'direct-jobs', () => new DirectExecutionAPI({
    onStartupDiagnostics: value => diagnostics.record(value),
    startupTrace: diagnostics.startupTrace || null,
    dataDir: path.resolve(dataDir), managedStores:{identity,instructionSettings}, allowedRoot: defaultCwd, browser, patchStore: engine.filePatches, taskStore:tasks,
    isClosing: connectorClosing, onChange: connectorChanged,
    resolveBrowserConversationOwner: id => resolveBrowserConversationOwner(id, conversations),
    resolveDebugTraceRun: async owner => {
      const run = await conversations.get(owner.runId);
      return run?.id === owner.runId && (run.taskId || run.id) === owner.taskId && run.debugTrace === true
        ? { id: run.id, taskId: run.taskId || run.id, debugTrace: true } : null;
    },
    onDebugTrace: (runId, event) => engine.debugTraceEvent(runId, event),
    getBrowserConversations: () => browserConversationStatus(browser.status(), conversations).conversations,
    ...(options.desktopRestart ? { desktopRestart: options.desktopRestart, restartStatus: context => options.desktopRestart.status({ ownerId: context.canRestart ? context.ownerId : undefined }) } : {}),
    // Vault health can change between startups or recover during this process.
    // Keep its tool definitions stable; every credential action checks the store.
    additionalTools: [executionContext, visualTool(visuals,{isClosing:connectorClosing,authorizeWrite:client=>directExecution.require(client,['files:write'])}), analysisDirectTool({store:analysis,folders:analysisFolders,onFoldersChange:engine.onAnalysisFoldersChange,renderPicture:engine.renderPicture,guide:engine.analysisGuide,isClosing:connectorClosing,authorizeWrite:client=>directExecution.require(client,['files:write'])}), conversationGoalsDirectTool({ goals, isClosing: connectorClosing }), createNativeTaskContextTool({getBridge:()=>engine.nativeTaskContextBridge}), ...createDirectPlanningBrowserTools({ store: planningBrowser, getExecutionSnapshot: () => planningBrowserRuntime.status(), getCatalog: () => planningBrowserCatalog({ store: planningBrowser, conversations, runtime, runtimeSettings, runner: planningBrowserRuntime }), onChange: sendEvent }), ...createDirectPlanningExecutionTools({store:planningBrowser,runner:planningBrowserRuntime,onChange:sendEvent}), ...createDirectProviderSetupTools({ runtime, browser, reauthorize: (client, { scopes }) => directExecution.require(client, scopes), isEncryptionAvailable: () => options.credentialStorage?.isEncryptionAvailable?.() === true, browserOwnerForClient: client => client.id === LOCAL_BROWSER_CLIENT.id && client.kind === LOCAL_BROWSER_CLIENT.kind ? null : connectorBrowserOwner(client.id) }), chatGPTFileImportTool({ directory: path.join(defaultCwd, 'blackice-imports') }), chatGPTStartChatTool({ engine, attachments, defaultCwd, isClosing: connectorClosing }), planningOntologyDirectTool({runtimeSettings}), ...createDirectConnectedBrowserTools({ manager: connections, connectChrome: options.connectChromeBrowser }), ...createDirectBrowserProfileTools({ profiles: browserProfiles, manager: connections, onChange: refreshBrowserProfiles }), ...(options.desktopRestart ? [desktopRestartTool({ restart: options.desktopRestart, getJob: id => directExecution.jobs.get(id) })] : []), ...(options.frontendDevtools ? [frontendDevtoolsTool({ frontend: options.frontendDevtools, artifactDirectory: path.join(dataDir, 'frontend-development') })] : []), ...createDirectBrowserCredentialTools({ vault: browserCredentials, browser, resolveBrowserConversationOwner: id => resolveBrowserConversationOwner(id, conversations), reauthorize: (client, { scopes }) => directExecution.require(client, scopes) })],
    authorizeClient: async (client, { requiredScopes }) => {
      if (client.id === 'local-browser-tools' && client.kind === 'local-browser') return !connectorClosing() && requiredScopes.every(scope => LOCAL_BROWSER_CLIENT.scopes.includes(scope));
      if (client.id === LOCAL_FRONTEND_CLIENT.id && client.kind === LOCAL_FRONTEND_CLIENT.kind) return Boolean(options.frontendDevtools) && !connectorClosing() && requiredScopes.every(scope => LOCAL_FRONTEND_CLIENT.scopes.includes(scope));
      const current = await chatGPTOAuth.getClient(client.id);
      return Boolean(chatGPTConnector?.enabled && current && requiredScopes.every(scope => current.scopes.includes(scope)));
    },
  }).init());
  browser.setActiveOwnerResolver?.(owner => activeBrowserOwnerStatus(owner, engine, directExecution));
  browser.setStoppedOwnerResolver?.(owner => stoppedBrowserOwnerStatus(owner, engine, directExecution), owner => readStoppedTabEffects(owner, engine, directExecution));
  if(directExecution.taskRuntime)engine.nativeTaskContextBridge=new NativeTaskContextBridge({runtime:directExecution.taskRuntime,tasks,planSource:directExecution.planSource,canEnforceProtectedDispatch:async ({nativeTaskId,runId})=>{const selected=runId?engine.runs.get(runId):[...engine.runs.values()].filter(run=>(run.taskId||run.id)===nativeTaskId).at(-1);if(!selected)return false;for(const node of selected.workflow.nodes.filter(node=>node.type==='agent')){if(runtime.supportsHostOnlyToolDispatch?.({model:node.model,cwd:selected.cwd})!==true)await runtime.ensureHostOnlyToolDispatch?.({model:node.model,cwd:selected.cwd});if(runtime.supportsHostOnlyToolDispatch?.({model:node.model,cwd:selected.cwd})!==true)return false;}return true;},isActive:id=>[...engine.runs.values()].some(run=>(run.taskId||run.id)===id&&run.settled!==true),reauthorize:(client,scopes)=>directExecution.require(client,scopes)});
  const projectAttachedPlanningState = async state => {
    // A revoked/unavailable direct grant must not prevent reading the local saved plan.
    try { return await directExecution.planSource?.projectAttachedState(state) || state; } catch { return state; }
  };
  engine.nativePlanningTools = createNativePlanningTools({
    store: planningBrowser, getExecutionSnapshot: () => planningBrowserRuntime.status(), onChange: sendEvent,
    extraTools: createDirectPlanningExecutionTools({ store: planningBrowser, runner: planningBrowserRuntime, onChange: sendEvent,
      executionContext: (_args, context) => {
        if (!context.nativeContext?.clientRequestId) throw Object.assign(new Error('Native Planning needs its host execution context.'), { code: 'NATIVE_PLANNING_CONTEXT' });
        return { clientRequestId: context.nativeContext.clientRequestId };
      } }),
  });
  engine.projectPlanningState = state => directExecution.planSource?.projectAttachedState(state) || state;
  // Remote credential IDs are not OAuth grant IDs. The API still requires an explicit identity mapping.
  remoteAgentApi.planSource = directExecution.planSource;
  const activityService = createActivityService({ conversations, engine, directExecution });
  const chatGPTPlanning = new ChatGPTPlanningAPI({ tasks, conversations, engine, planningOrganization, projects, planSource: directExecution.planSource, onUpdated: sendEvent, isClosing: connectorClosing });
  const chatGPTSchedules = new ChatGPTSchedulesAPI({ operations, isClosing: connectorClosing });
  chatGPTConnector = await new ChatGPTConnector({ dataDir: path.resolve(dataDir), execution: directExecution, executionContext, planning: chatGPTPlanning, schedules: chatGPTSchedules, oauth: chatGPTOAuth, version: APP_VERSION, isClosing: connectorClosing, isRestartPending: () => options.desktopRestart?.isPending?.() === true, onChange: connectorChanged }).init();
  await inbox.init();
  await operations.init({preservePausedState:true});
  const connectorRevocations = new Map();
  chatGPTOAuth.on?.('updated', connectorChanged);
  chatGPTOAuth.on?.('revoked', ids => {
    for (const id of (Array.isArray(ids) ? ids : [ids])) {
      const pending = connectorRevocations.get(id) || directExecution.revokeClient(id);
      connectorRevocations.set(id, pending); fileMutations.add(pending);
      pending.catch(error => diagnostics.recordError('chatgpt-connector', 'revocation_cleanup_failed', error)).finally(() => { fileMutations.delete(pending); if (connectorRevocations.get(id) === pending) connectorRevocations.delete(id); });
    }
  });
  remoteAccess?.attachConnector?.(chatGPTConnector);
  const connectorSetup = options.chatGPTSetup || await new ChatGPTSetup({ dataDir: path.resolve(dataDir), connector: chatGPTConnector, remoteAccess, isClosing: connectorClosing }).init();
  chatGPTConnector.onAuthenticatedToolCall = receipt => Promise.resolve().then(() => connectorSetup.record?.(receipt)).catch(error => diagnostics.recordError('chatgpt-connector', 'setup_receipt_failed', error));
  let connectorOpening = null, connectorPreparing = null;
  const connectorStartupSnapshot = async () => {
    const unavailable = { available: false, ready: false, canEnable: false, busy: Boolean(connectorStartupEnabling), checks: [{ key: 'startup', label: 'Automatic startup', ok: false, detail: 'Open BLACKICE desktop on Windows to check automatic startup.' }] };
    if (typeof options.connectionStartup?.snapshot !== 'function') return unavailable;
    try {
      const value = await options.connectionStartup.snapshot();
      return { ...value, busy: Boolean(connectorStartupEnabling || value.busy), canEnable: value.canEnable === true && typeof options.connectionStartup.enable === 'function' };
    } catch { return { ...unavailable, checks: [{ key: 'startup', label: 'Automatic startup', ok: false, detail: 'Startup settings could not be verified. Check status again in BLACKICE on this computer.' }] }; }
  };
  const connectorSnapshot = async () => {
    const startup = await connectorStartupSnapshot(), setup = await connectorSetup.snapshot();
    if (!setup.ready && startup.checks?.some(check => check.key === 'tailscale' && check.installed === false)) {
      setup.checks = setup.checks?.map(check => check.key === 'https' && !check.ok ? { ...check, detail: 'Tailscale is not installed on this computer. Install Tailscale, sign in, and then retry ChatGPT connection setup.' } : check);
    }
    return { ...await chatGPTConnector.status(), localManagement: true, canOpenChatGPT: typeof options.openExternal === 'function',
      remoteAccess: { enabled: Boolean(remoteAccess?.status().enabled), state: remoteAccess?.status().state || 'unavailable', mode: remoteAccess?.status().mode || null },
      pending: await directExecution.pendingInteractions(), setup, startup, discoveryRequests: remoteAccess?.connectorDiscovery?.() || [] };
  };
  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'");
    const host = req.headers.host || '';
    const hosts = [`127.0.0.1:${boundPort}`, `localhost:${boundPort}`];
    if (!hosts.includes(host)) return json(res, 403, { error: 'Invalid local host.' });
    const origin = req.headers.origin;
    if (origin && origin !== `http://${host}`) return json(res, 403, { error: 'Cross-origin access is not allowed.' });
    if (req.headers['sec-fetch-site'] === 'cross-site') return json(res, 403, { error: 'Cross-site access is not allowed.' });
    let pathname;
    try { pathname = new URL(req.url, `http://${host}`).pathname; }
    catch { return json(res, 400, { error: 'Invalid request URL.' }); }
    if (isRemoteAgentPath(pathname)) {
      const client = remoteAccess?.authorizeForward?.(req);
      if (!client) { res.setHeader('WWW-Authenticate', 'Bearer realm="BLACKICE"'); return json(res, 401, { error: 'Connect through the configured remote endpoint with a valid agent credential or paired browser.', code: 'REMOTE_AUTH_REQUIRED' }); }
      const pending = Promise.resolve().then(() => remoteAgentApi.handle(req, res, client));
      if (req.method === 'POST') fileMutations.add(pending);
      try { return await pending; }
      catch (error) { if (!res.headersSent) return json(res, error.status || 500, { error: error.message || 'The remote request could not be completed.' }); res.destroy(); }
      finally { fileMutations.delete(pending); }
    }
    if (req.method === 'GET' && pathname === '/health') return json(res, 200, { app: 'relay-agent-harness', ok: true });
    const cookieName = `relay_session_${boundPort}`;
    const cookie = String(req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
    if (pathname.startsWith('/api/') && !safeEqual(cookie, session)) return json(res, 401, { error: 'Open Relay in this browser before using its API.' });
    const restartControl = options.desktopRestart?.isPending?.() === true && ['/api/runs/stop-all', '/api/chatgpt-connector/cancel-action', '/api/chatgpt-connector/revoke'].includes(pathname);
    if ((closePromise||maintenanceRequested) && pathname.startsWith('/api/') && !['GET', 'HEAD'].includes(req.method) && !restartControl && !['/api/desktop/restart', '/api/desktop/restart/status', '/api/desktop/restart/cancel'].includes(pathname)) return json(res, 503, { error: 'Relay is closing for maintenance. Try again after it reopens.' });
    try {
      const observeMatch=pathname.match(/^\/api\/runs\/([a-zA-Z0-9_-]+)\/observe$/);
      if(observeMatch&&req.method==='GET'){
        const run=engine.getRun(observeMatch[1]);
        res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store','Connection':'keep-alive'});res.write(': observe\n\n');
        if(!['queued','running','waiting'].includes(run.status)){res.write(`data: ${JSON.stringify({type:'observe.stopped',runId:run.id,data:{reason:'This task is finished. Choose a running task to watch live.'}})}\n\n`);return res.end();}
        let group=observers.get(run.id);
        if(!group){group={clients:new Set(),controller:new AbortController(),starting:null};observers.set(run.id,group);group.starting=liveEdits.start(run.id,{cwd:run.cwd,signal:group.controller.signal});}
        group.clients.add(res);
        const heartbeat=setInterval(()=>writeObserver(run.id,res,': observe heartbeat\n\n'),15000);heartbeat.unref();
        res.once('close',()=>{clearInterval(heartbeat);releaseObserver(run.id,res,group);});
        try{const snapshot=await group.starting;if(!res.destroyed&&!group.controller.signal.aborted)writeObserver(run.id,res,`data: ${JSON.stringify({type:'observe.ready',runId:run.id,data:{runId:run.id,sequence:snapshot.sequence,cwd:snapshot.cwd,coverage:snapshot.coverage,presentation:engine.getRun(run.id).observePresentation}})}\n\n`);}catch(error){if(!res.destroyed){if(writeObserver(run.id,res,`data: ${JSON.stringify({type:'observe.error',runId:run.id,data:{error:error.message}})}\n\n`))res.end();}}return;
      }
      if(isRetiredCronRoute(operations,pathname,req.method))throw cronRetiredError();
      const hookMatch=pathname.match(/^\/hooks\/([a-zA-Z0-9_-]+)$/);
      if(hookMatch&&req.method==='POST'){
        if(closePromise||maintenanceRequested)return json(res,503,{error:'Relay is closing for maintenance.'});
        const token=String(req.headers.authorization||'').replace(/^Bearer /i,'');
        if(!operations.verifyWebhook(hookMatch[1],token))return json(res,403,{error:'Webhook unavailable or token invalid.'});
        const payload=await body(req,65536),key=req.headers['idempotency-key'];
        return json(res,202,await operations.trigger(hookMatch[1],{source:'webhook',idempotencyKey:key,payload}));
      }
      if (pathname === '/api/activity' && req.method === 'GET') {
        const query = new URL(req.url, `http://${host}`).searchParams;
        return json(res, 200, await activityService.list({ source: query.get('source') || undefined, status: query.get('status') || undefined, q: query.get('q') || '', offset: query.has('offset') ? Number(query.get('offset')) : undefined, limit: query.has('limit') ? Number(query.get('limit')) : undefined }));
      }
      const activityMatch = pathname.match(/^\/api\/activity\/(runs|tools)\/([a-zA-Z0-9_-]+)$/);
      if (activityMatch && req.method === 'GET') {
        const query = new URL(req.url, `http://${host}`).searchParams;
        return json(res, 200, await activityService.detail(activityMatch[1], activityMatch[2], { offset: query.has('offset') ? Number(query.get('offset')) : undefined, limit: query.has('limit') ? Number(query.get('limit')) : undefined }));
      }
      if(pathname==='/api/conversations/search'&&req.method==='GET'){
        const params=new URL(req.url,'http://'+host).searchParams,options={};
        if([...params.keys()].some(key=>!['q','state','limit','offset'].includes(key)||params.getAll(key).length!==1))throw Object.assign(Error('Use the supported conversation search fields once each.'),{status:400});
        for(const key of ['q','state'])if(params.has(key))options[key]=params.get(key);
        for(const key of ['limit','offset'])if(params.has(key))options[key]=/^\d+$/.test(params.get(key))?Number(params.get(key)):NaN;
        return json(res,200,conversations.search(options));
      }
      if(pathname==='/api/conversations'&&req.method==='GET'){
        const items=conversations.list(new URL(req.url,'http://'+host).searchParams.get('state')||'active');
        return json(res,200,{conversations:conversationFolders.decorate(items),
          folderOrganization:{...conversationFolders.snapshot(),counts:conversationFolders.counts(items)}});
      }
      if(pathname==='/api/conversation-folders'&&req.method==='GET'){
        const items=conversations.list(new URL(req.url,'http://'+host).searchParams.get('state')||'active');
        return json(res,200,{folderOrganization:{...conversationFolders.snapshot(),counts:conversationFolders.counts(items)}});
      }
      if(pathname==='/api/conversations/bulk-archive'&&req.method==='POST'){
        const input=await body(req,8*1024*1024);
        if(closePromise||maintenanceRequested)return json(res,503,{error:'BLACKICE is closing.'});
        const pending=(async()=>{
          const {retirements,...saved}=await conversations.archiveSelected(input?.targets);
          if(!retirements.size)return saved;
          try{return {...saved,tabCleanup:await browser.closeTabs({retirements,conversations})};}
          catch(error){return {...saved,tabCleanup:{closed:0,closedTabIds:[],failedTabs:[],error:error.message}};}
        })();
        fileMutations.add(pending);
        try{return json(res,200,await pending);}finally{fileMutations.delete(pending);}
      }
      if(pathname==='/api/conversations/bulk-state'&&req.method==='POST'){
        const input=await body(req,8*1024*1024);
        if(closePromise||maintenanceRequested)return json(res,503,{error:'BLACKICE is closing.'});
        const targetState=input?.action==='archive'?'archived':input?.action==='delete'?'deleted':input?.action==='restore'?'active':null;
        if(!targetState)return json(res,400,{error:'Choose archive, restore, or delete.'});
        const pending=(async()=>{
          const {retirements,...saved}=await conversations.bulkChangeState(input?.targets,targetState);
          if(targetState==='active'||!retirements.size)return {...saved,action:input.action,state:targetState};
          try{return {...saved,action:input.action,state:targetState,tabCleanup:await browser.closeTabs({retirements,conversations})};}
          catch(error){return {...saved,action:input.action,state:targetState,tabCleanup:{closed:0,closedTabIds:[],failedTabs:[],error:error.message}};}
        })();
        fileMutations.add(pending);
        try{return json(res,200,await pending);}finally{fileMutations.delete(pending);}
      }
      if(pathname==='/api/conversations/bulk-purge'&&req.method==='POST'){
        const input=await body(req,8*1024*1024);
        if(closePromise||maintenanceRequested)return json(res,503,{error:'BLACKICE is closing.'});
        const pending=(async()=>{
          const saved=input?.emptyTrash===true
            ?await conversations.emptyTrash()
            :await conversations.purgeSelected(input?.targets);
          if(saved.purgedIds.length){
            try{await conversationFolders.removeAssignments(saved.purgedIds);}catch{}
          }
          return saved;
        })();
        fileMutations.add(pending);
        try{return json(res,200,await pending);}finally{fileMutations.delete(pending);}
      }
      const folderAction=pathname.match(/^\/api\/conversation-folders\/(fld_[a-zA-Z0-9_-]+)\/(archive|delete|restore)$/);
      if(folderAction&&req.method==='POST'){
        const input=await body(req,32768);
        if(closePromise||maintenanceRequested)return json(res,503,{error:'BLACKICE is closing.'});
        const pending=conversationFolders.lifecycle(folderAction[1],folderAction[2],input);
        fileMutations.add(pending);
        try{return json(res,200,await pending);}finally{fileMutations.delete(pending);}
      }
      if(pathname==='/api/conversation-folders/edit'&&req.method==='POST'){
        const input=await body(req,32768);
        // Root membership is metadata-only and never turns a browser folder or
        // task plan into shared memory or a conversation identity.
        // A newly accepted run may still be queued for durable catalog capture.
        // Validate against the settled catalog rather than racing that write.
        await conversations.chain;
        const roots=new Set(conversations.list('all').map(item=>item.rootId));
        const pending=conversationFolders.edit(input,{exists:id=>roots.has(id)});
        fileMutations.add(pending);
        try {return json(res,200,{folderOrganization:await pending});}
        finally {fileMutations.delete(pending);}
      }
      if(await handleVisualHttp({req,res,pathname,body,json,store:visuals,mutations:fileMutations}))return;
      if(await handleConversationGoalsHttp({req,res,pathname,goals,body,json,mutations:fileMutations}))return;
      if(/^\/api\/conversations\/[a-zA-Z0-9_-]+\/autonomy$/.test(pathname))return json(res,410,{code:'AUTONOMY_RETIRED',error:'Autonomy is retired. Use an explicit Goal or scheduled task.'});
      if(await handleTaskActionDirectoryHttp({req,res,pathname,engine,conversations,json,body}))return;
      if(pathname==='/api/conversations/archived-receipts/purge'&&req.method==='POST'){
        if(req.headers['x-blackice-remote']==='1')return json(res,403,{error:'Remove saved Receipts in BLACKICE on this computer.'});
        const input=await body(req,32*1024);
        return json(res,200,await conversations.purgeArchivedReceipts(input));
      }
      if(await handleTurnReceiptsHttp({req,res,pathname,conversations,json}))return;
      if(await handleConversationActivityHttp({req,res,pathname,conversations,json}))return;
      if (await handlePlanningDiagnosticsHttp({req,res,pathname,service:planningDiagnostics,body,json,fileMutations})) return;
      if (pathname === '/api/planning-browser' || pathname.startsWith('/api/planning-browser/')) {
        const client = remoteAccess?.authorizeForward?.(req);
        const actor = client?.kind === 'browser' ? { type: 'human', id: client.id, name: client.label } : { type: 'human', id: 'local' };
        if (await handlePlanningBrowserHttp({
          req, res, pathname, store: planningBrowser, runner: planningBrowserRuntime, conversations, runtime, runtimeSettings, operations, responseCycle,
          defaultCwd, body, json, fileMutations, onUpdated: sendEvent, isClosing: () => Boolean(maintenanceRequested || closePromise), actor
        })) return;
      }
      if (pathname === '/api/planning' && req.method === 'GET') {
        return json(res, 200, await listPlanningWorkspace({ tasks, conversations, engine, planningOrganization, ...(!Object.hasOwn(req.headers, 'x-blackice-remote') ? { projectAttachedPlanningState } : {}) }, planningQuery(new URL(req.url, 'http://' + host).searchParams)));
      }
      if (pathname === '/api/planning/organization' && req.method === 'GET') {
        const value = await readPlanningOrganization({ planningOrganization });
        return json(res, value.healthy ? 200 : 503, value);
      }
      if (pathname === '/api/planning/organization' && req.method === 'POST') {
        const value = await body(req, 128 * 1024);
        if (closePromise || maintenanceRequested) return json(res, 503, { error: 'Relay is closing for maintenance. Try again after it reopens.' });
        const client = remoteAccess?.authorizeForward?.(req);
        const actor = client?.kind === 'browser' ? { type: 'human-client', id: client.id, name: client.label } : undefined;
        const pending = editPlanningOrganization({ planningOrganization, tasks, conversations, engine, projects, onUpdated: sendEvent, actor }, value);
        fileMutations.add(pending);
        try { return json(res, 200, await pending); }
        catch (error) { return json(res, error.status || 400, { error: error.message, ...(typeof error.code === 'string' ? { code: error.code } : {}), ...(Number.isSafeInteger(error.currentRevision) ? { currentRevision: error.currentRevision } : {}) }); }
        finally { fileMutations.delete(pending); }
      }
      const planningAwareness = pathname.match(/^\/api\/tasks\/([a-zA-Z0-9_-]+)\/plan\/(awareness|presence)$/);
      if (planningAwareness && req.method === 'GET' && planningAwareness[2] === 'awareness') {
        return json(res, 200, await readPlanningAwareness({ tasks, conversations, engine }, planningAwareness[1]));
      }
      if (planningAwareness && ['POST', 'DELETE'].includes(req.method) && planningAwareness[2] === 'presence') {
        const value = await body(req, 4096);
        const client = remoteAccess?.authorizeForward?.(req);
        const actor = client?.kind === 'browser' ? { type: 'human-client', id: client.id, name: client.label } : undefined;
        const pending = updatePlanningPresence({ tasks, conversations, engine }, planningAwareness[1], value, { actor, release: req.method === 'DELETE' });
        fileMutations.add(pending);
        try { return json(res, 200, await pending); }
        finally { fileMutations.delete(pending); }
      }
      const planningEdit = pathname.match(/^\/api\/tasks\/([a-zA-Z0-9_-]+)\/plan\/edit$/);
      if (planningEdit && req.method === 'POST') {
        const value = await body(req, 128 * 1024);
        const client = remoteAccess?.authorizeForward?.(req);
        const actor = client?.kind === 'browser' ? { type: 'human-client', id: client.id, name: client.label } : undefined;
        const pending = editPlanningWorkspace({ tasks, conversations, engine, onUpdated: sendEvent, actor }, planningEdit[1], value);
        fileMutations.add(pending);
        try { return json(res, 200, await pending); }
        catch (error) { return json(res, error.status || 400, { error: error.message, ...(typeof error.code === 'string' ? { code: error.code } : {}), ...(Number.isSafeInteger(error.currentRevision) ? { currentRevision: error.currentRevision } : {}) }); }
        finally { fileMutations.delete(pending); }
      }
      const renameMatch=pathname.match(/^\/api\/conversations\/([a-zA-Z0-9_-]+)\/rename$/);
      if(renameMatch&&req.method==='POST'){const value=await body(req);return json(res,200,await conversations.rename(renameMatch[1],value.title));}
      const conversationAction=pathname.match(/^\/api\/conversations\/([a-zA-Z0-9_-]+)\/(archive|restore|delete)$/);
      if(conversationAction&&req.method==='POST'){
        await body(req);
        const state=conversationAction[2]==='archive'?'archived':conversationAction[2]==='delete'?'deleted':'active';
        // Commit conversation state first. A browser failure must not falsely report
        // that the archive/trash operation was rolled back.
        const saved=await conversations.setState(conversationAction[1],state);
        let tabCleanup;
        if(state==='archived'||state==='deleted'){
          try{tabCleanup=await browser.closeTabs({conversationId:saved.rootId,conversations,lifecycleToken:saved.lifecycleToken});}
          catch(error){tabCleanup={closed:0,closedTabIds:[],failedTabs:[],error:error.message};}
        }
        return json(res,200,{...saved,...(tabCleanup?{tabCleanup}:{}),conversations:conversations.list(state)});
      }
      const freshChatMatch=pathname.match(/^\/api\/conversations\/([a-zA-Z0-9_-]+)\/(display-group|fresh-task)$/);
      if(freshChatMatch){
        const [,sourceId,action]=freshChatMatch;
        if(action==='display-group'&&req.method==='GET')return json(res,200,await conversations.displayGroup(sourceId));
        if(action==='fresh-task'&&req.method==='POST'){
          const request=freshChatTaskRequest(await body(req,256*1024),{defaultCwd});
          const grouping=await conversations.displayGroup(sourceId);
          if(grouping.state!=='active')return json(res,409,{error:'Restore this task before starting a fresh task in its Chat.',code:'FRESH_CHAT_TASK_SOURCE_INACTIVE'});
          await recoverClientRequest(request);
          conversations.assertRunAdmission({id:grouping.selectedTaskId,taskId:grouping.selectedTaskId});
          const run=engine.startRun(request,{chatDisplayGroupId:grouping.groupId,sourceTaskId:grouping.selectedTaskId});
          // The display identity is committed in the same run row, not a
          // second mutable mapping that might disappear between retries.
          await conversations.chain;
          return json(res,201,{run,groupId:grouping.groupId});
        }
        return json(res,405,{error:'Use the supported Chat task method.'});
      }
      const conversationMatch=pathname.match(/^\/api\/conversations\/([a-zA-Z0-9_-]+)$/);
      if(conversationMatch&&req.method==='GET')return await sendConversationFamily(res,conversations,conversationMatch[1]);
      if(pathname==='/api/methods'&&req.method==='GET'){
        const params=new URL(req.url,'http://'+host).searchParams;
        if(params.get('compact')!=='true')return json(res,200,methods.snapshot({customOnly:params.get('custom')==='true'}));
        const options={};for(const key of ['query','domain','phase','output','effort','evidence','catalogRevision'])if(params.has(key))options[key]=params.get(key);
        for(const key of ['limit','offset'])if(params.has(key))options[key]=/^\d+$/.test(params.get(key))?Number(params.get(key)):NaN;
        return json(res,200,{...methods.search(options),ontology:methods.ontology()});
      }
      if(pathname==='/api/methods'&&req.method==='POST')return json(res,201,await methods.create(await body(req)));
      const methodMatch=pathname.match(/^\/api\/methods\/([a-zA-Z0-9_-]+)(?:\/(preview|use))?$/);
      if(methodMatch){const id=methodMatch[1],action=methodMatch[2];
        if(req.method==='GET'&&!action)return json(res,200,methods.get(id));
        if(req.method==='PUT'&&!action)return json(res,200,await methods.update(id,await body(req)));
        if(req.method==='POST'&&action){const value=await body(req);return json(res,action==='use'?201:200,action==='use'?await methods.use(id,value):methods.preview(id,value));}
      }
      if(pathname==='/api/method-types'&&req.method==='POST')return json(res,201,await methods.createType(await body(req)));
      const methodTypeMatch=pathname.match(/^\/api\/method-types\/([a-zA-Z0-9_-]+)$/);
      if(methodTypeMatch&&req.method==='PUT')return json(res,200,await methods.updateType(methodTypeMatch[1],await body(req)));
      if (/^\/api\/subscriptions\/mistral-vibe(?:\/|$)/.test(pathname)) return json(res,410,{code:'SUBSCRIPTION_PROVIDER_RETIRED',error:'The Mistral Vibe Code integration has been retired.'});
      if (pathname === '/api/codex/native-write-recovery') { await handleNativeWriteRecoveryHttp({req,res,pathname,runtime,engine,body,json}); return; }
      if(pathname==='/api/codex/models/check'&&req.method==='POST'){
        const value=await body(req);
        if(!value||Array.isArray(value)||Object.keys(value).length!==1||typeof value.model!=='string')return json(res,400,{error:'Supply one exact model ID as {model}.'});
        if(typeof runtime.checkCodexModel!=='function')return json(res,503,{error:'Native Codex model checks are unavailable in this runtime.',code:'CODEX_MODEL_CHECK_UNAVAILABLE'});
        // A caller can detach without replaying or cancelling another caller's
        // coalesced check. The owned native operation has its own 45s deadline.
        const result=await runtime.checkCodexModel(value.model);runtimeUpdate();return json(res,200,result);
      }
      if(pathname==='/api/codex/models'&&['GET','POST','DELETE'].includes(req.method)){
        if(typeof runtime.codexModelCatalog!=='function')return json(res,503,{error:'The native Codex model catalog is unavailable in this runtime.'});
        if(req.method==='GET'){
          if(new URL(req.url,`http://${host}`).searchParams.get('refresh')==='true'){
            await runtime.start({connectCodex:true});runtimeUpdate();
          }
          return json(res,200,runtime.codexModelCatalog());
        }
        const value=await body(req);
        if(!value||Array.isArray(value)||Object.keys(value).length!==1||typeof value.model!=='string')return json(res,400,{error:'Supply one exact model ID as {model}.'});
        const result=req.method==='POST'?await runtime.addCodexModel(value.model):await runtime.removeCodexModel(value.model);
        runtimeUpdate();return json(res,200,result);
      }
      if(pathname==='/api/swarm'||pathname.startsWith('/api/swarm/'))return json(res,410,{code:'SWARM_RETIRED',error:'Swarm is retired.'});
      if(pathname==='/api/projects'&&req.method==='GET')return json(res,200,await projectPlanningWorkspace({projects,planningOrganization}));
      if(pathname==='/api/projects'&&req.method==='POST')return json(res,201,await projectPlanningWorkspace({projects,planningOrganization},await projects.create(await body(req))));
      const projectMatch=pathname.match(/^\/api\/projects\/([a-zA-Z0-9_-]+)(?:\/(start|pause|retry-task|review-task))?$/);
      if(projectMatch){const id=projectMatch[1],action=projectMatch[2];
        if(req.method==='GET'&&!action)return json(res,200,await projectPlanningWorkspace({projects,planningOrganization},projects.get(id)));
        if(req.method==='PUT'&&!action)return json(res,200,await projectPlanningWorkspace({projects,planningOrganization},await projects.update(id,await body(req))));
        if(req.method==='POST'&&action){const value=await body(req);return json(res,200,await projectPlanningWorkspace({projects,planningOrganization},action==='start'?await projects.start(id):action==='pause'?await projects.pause(id,value.reason):action==='review-task'?await projects.reviewTask(id,value.taskId):await projects.retryTask(id,value.taskId)));}
      }
      if(pathname==='/api/capabilities'&&req.method==='GET')return json(res,200,{status:capabilities.status(),capabilities:capabilities.list()});
      if(pathname==='/api/capabilities'&&req.method==='POST')return json(res,201,await capabilities.save(await body(req)));
      const capabilityMatch=pathname.match(/^\/api\/capabilities\/([a-zA-Z0-9_-]+)\/use$/);
      if(capabilityMatch&&req.method==='POST')return json(res,201,await capabilities.use(capabilityMatch[1],await body(req)));
      if(pathname==='/api/operations'&&req.method==='GET')return json(res,200,operations.snapshot());
      if(pathname==='/api/operations/folders'&&req.method==='POST')return json(res,200,await operations.organizeSchedules(await body(req)));
      if(pathname==='/api/operations/schedule-preview'&&req.method==='POST')return json(res,200,operations.previewSchedule(await body(req)));
      if(pathname==='/api/operations/pause'&&req.method==='POST'){const value=await body(req);return json(res,200,await operations.pause(value.reason||'Paused by you.'));}
      if(pathname==='/api/operations/resume'&&req.method==='POST')return json(res,200,await operations.resume(await body(req)));
      const readinessMatch=/^\/api\/operations\/deployments\/([A-Za-z0-9_-]+)\/readiness$/.exec(pathname);
      if(readinessMatch&&req.method==='POST')return json(res,410,{code:'TASK_VIABILITY_RETIRED',error:'The mandatory schedule readiness gate is retired; use modular Planning when useful.'});
      if(pathname==='/api/operations/deployments'&&req.method==='POST'){const value=await body(req);attachments.validateIds(value.attachmentIds||[]);if(typeof value.cwd!=='string'||!(await fs.stat(value.cwd)).isDirectory())throw new Error('Choose an existing working folder.');return json(res,201,await operations.create(value,{actor:'local-session'}));}
      const deploymentMatch=pathname.match(/^\/api\/operations\/deployments\/([a-zA-Z0-9_-]+)(?:\/(trigger|webhook|rotate))?$/);
      if(deploymentMatch){const id=deploymentMatch[1],action=deploymentMatch[2];
        if(req.method==='GET'&&!action)return json(res,200,operations.getDeployment(id));
        if(req.method==='GET'&&action==='webhook')return json(res,200,{...operations.getWebhook(id),url:'http://127.0.0.1:'+boundPort+'/hooks/'+id});
        if(req.method==='POST'&&action==='trigger'){const value=await body(req);return json(res,202,await operations.trigger(id,{source:'manual',payload:value.payload,idempotencyKey:value.idempotencyKey}));}
        if(req.method==='POST'&&action==='rotate'){await body(req);return json(res,200,await operations.rotateWebhook(id));}
        if(req.method==='PUT'&&!action){const value=await body(req);if(value.attachmentIds)attachments.validateIds(value.attachmentIds);if(value.cwd!==undefined&&(typeof value.cwd!=='string'||!(await fs.stat(value.cwd)).isDirectory()))throw new Error('Choose an existing working folder.');return json(res,200,await operations.update(id,value,{actor:'local-session'}));}
        if(req.method==='DELETE'&&!action){const value=await body(req);return json(res,200,await operations.remove(id,{expectedRevision:value?.expectedRevision,actor:'local-session'}));}
      }
      const jobMatch=pathname.match(/^\/api\/operations\/jobs\/([a-zA-Z0-9_-]+)(?:\/(retry|acknowledge|redeliver))?$/);
      if(jobMatch&&req.method==='GET'&&!jobMatch[2])return json(res,200,operations.getJob(jobMatch[1]));
      if(jobMatch&&req.method==='POST'&&jobMatch[2]==='retry'){await body(req);return json(res,201,await operations.retryJob(jobMatch[1]));}
      if(jobMatch&&req.method==='POST'&&jobMatch[2]==='redeliver'){
        const value=await body(req);
        if(!value||!Number.isSafeInteger(value.expectedRevision)
          ||Object.keys(value).some(key=>!['expectedRevision','confirmPossibleDuplicate'].includes(key))
          ||value.confirmPossibleDuplicate!==undefined&&typeof value.confirmPossibleDuplicate!=='boolean')
          return json(res,400,{error:'Supply expectedRevision and an optional explicit duplicate-risk confirmation.'});
        return json(res,200,await operations.retryOutbound(jobMatch[1],value));
      }
      if(jobMatch&&req.method==='POST'&&jobMatch[2]==='acknowledge'){
        const value=await body(req);
        if(!value||!Number.isSafeInteger(value.expectedRevision)||Object.keys(value).some(key=>key!=='expectedRevision'))
          return json(res,400,{error:'Supply the exact expected result revision.'});
        return json(res,200,await operations.acknowledgeResult(jobMatch[1],{expectedRevision:value.expectedRevision}));
      }
      if (await handleIdleInterruptionsHttp({ req, res, pathname, manager: options.idleInterruptions, body, json, fileMutations, isClosing: () => Boolean(maintenanceRequested || closePromise) })) return;
      if (pathname === '/api/status' && req.method === 'GET') {
        if (options.signedBrowser === true) await browserImport.status();
        const remote = req.headers['x-blackice-remote'] === '1';
        return json(res, 200, { ...status(req), remoteAccess: { ...(remoteAccess?.status() || { available: false, enabled: false }), client: remote ? 'remote' : 'local', localManagement: !remote }, desktopLifecycle: { ...(options.desktopLifecycle?.status?.() || { available: false }), localManagement: !remote } });
      }
      if (pathname === '/api/github-cli/status' && req.method === 'GET') {
        return json(res, 200, await checkGitHubCli());
      }
      if (pathname === '/api/chat-mode' || pathname.startsWith('/api/chat-mode/')) return json(res, 410, { error: CHAT_MODE_RETIRED_MESSAGE, code: 'CHAT_MODE_RETIRED' });
      if (pathname === '/api/chatgpt-connector' || pathname.startsWith('/api/chatgpt-connector/')) {
        if (req.headers['x-blackice-remote'] === '1') return json(res, 403, { error: 'Review ChatGPT connector access and actions in BLACKICE on this computer.' });
        if (pathname === '/api/chatgpt-connector' && req.method === 'GET') return json(res, 200, await connectorSnapshot());
        const action = pathname.slice('/api/chatgpt-connector/'.length);
        if (req.method !== 'POST' || !['enable', 'disable', 'approve-access', 'reject-access', 'revoke', 'reject-action', 'resolve-action', 'cancel-action', 'open-chatgpt', 'prepare', 'check-connection', 'confirm-connection', 'enable-startup'].includes(action)) return json(res, 404, { error: 'Unknown connector management action.' });
        if (['open-chatgpt', 'prepare', 'check-connection', 'confirm-connection', 'enable-startup'].includes(action) && req.url.includes('?')) return json(res, 400, { error: 'Connection setup does not accept URL parameters.' });
        const value = await body(req, 8192);
        if ((maintenanceRequested || closePromise) && !restartControl) return json(res, 503, { error: 'BLACKICE is closing for maintenance.' });
        const keys = action === 'prepare' ? ['confirmPublic', 'httpsPort'] : action === 'confirm-connection' ? ['nonce'] : action === 'approve-access' ? ['id', 'scopes'] : ['reject-access', 'revoke', 'cancel-action'].includes(action) ? ['id'] : ['reject-action', 'resolve-action'].includes(action) ? ['id', 'interactionId'] : [];
        if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key)) || keys.includes('id') && (typeof value.id !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(value.id)) || keys.includes('interactionId') && (typeof value.interactionId !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(value.interactionId)) || action === 'approve-access' && (!Array.isArray(value.scopes) || value.scopes.some(scope => typeof scope !== 'string'))) return json(res, 400, { error: 'Use the exact pending request and permissions shown in BLACKICE.' });
        if (action === 'prepare' && (typeof value.confirmPublic !== 'boolean' || value.httpsPort !== undefined && ![443, 8443, 10000].includes(value.httpsPort)) || action === 'confirm-connection' && (typeof value.nonce !== 'string' || !/^[A-Za-z0-9_.:-]{1,120}$/.test(value.nonce))) return json(res, 400, { error: 'Use the confirmation fields shown in connection setup.' });
        if (action === 'enable-startup') {
          if (typeof options.connectionStartup?.enable !== 'function') return json(res, 409, { error: 'Automatic startup setup is available in BLACKICE desktop on Windows.' });
          if (!connectorStartupEnabling) {
            const pending = Promise.resolve().then(async () => {
              if (connectorClosing()) throw Object.assign(new Error('BLACKICE is closing for maintenance.'), { status: 503 });
              await options.connectionStartup.enable();
            });
            connectorStartupEnabling = pending; fileMutations.add(pending);
            const settled = () => { if (connectorStartupEnabling === pending) connectorStartupEnabling = null; fileMutations.delete(pending); };
            pending.then(settled, settled);
          }
          const response = connectorStartupEnabling.then(() => connectorSnapshot());
          connectorStartupResponses.add(response); fileMutations.add(response);
          try { return json(res, 200, await response); }
          finally { connectorStartupResponses.delete(response); fileMutations.delete(response); }
        }
        if (action === 'prepare') {
          if (!remoteAccess) return json(res, 503, { error: 'Public HTTPS is unavailable in this runtime.' });
          if (connectorPreparing && (connectorPreparing.confirmPublic !== value.confirmPublic || connectorPreparing.httpsPort !== value.httpsPort)) return json(res, 409, { error: 'Connection preparation is already in progress. Wait for its result before changing the publication choice.' });
          if (!connectorPreparing) {
            const confirmPublic = value.confirmPublic, requestedHttpsPort = value.httpsPort;
            const pending = Promise.resolve().then(async () => {
              const requireOpen = () => { if (connectorClosing()) throw Object.assign(new Error('BLACKICE is closing for maintenance.'), { status: 503 }); };
              requireOpen();
              await remoteAccess.refresh(); requireOpen();
              let remote = remoteAccess.status();
              if (remote.enabled && requestedHttpsPort !== undefined && remote.transport.httpsPort !== requestedHttpsPort) throw Object.assign(new Error('Disable the existing HTTPS route before choosing another port.'), { status: 409 });
               if (!remote.enabled || remote.mode !== 'public' || remote.state !== 'ready') {
                if (!confirmPublic) throw Object.assign(new Error('Confirm public HTTPS publication before preparing this connection.'), { status: 409 });
                await remoteAccess.enable({ mode: 'public', confirmPublic: true, ...(requestedHttpsPort === undefined ? {} : { httpsPort: requestedHttpsPort }) });
                requireOpen(); remote = remoteAccess.status();
              }
              let owned = false;
              try { const origin = new URL(remote.url); owned = origin.protocol === 'https:' && origin.origin === remote.url && !origin.username && !origin.password && chatGPTConnector.origin === remote.url; } catch {}
              if (!remote.enabled || remote.mode !== 'public' || remote.state !== 'ready' || !owned) throw Object.assign(new Error('The owned public HTTPS route is not ready. Check Remote access, then prepare again.'), { status: 409 });
              requireOpen();
              if (!chatGPTConnector.enabled) await chatGPTConnector.setEnabled(true);
              requireOpen(); return connectorSnapshot();
            });
            connectorPreparing = { confirmPublic, httpsPort: requestedHttpsPort, pending }; fileMutations.add(pending);
            const settled = () => { if (connectorPreparing?.pending === pending) connectorPreparing = null; fileMutations.delete(pending); };
            pending.then(settled, settled);
          }
          return json(res, 200, await connectorPreparing.pending);
        }
        if (action === 'check-connection' || action === 'confirm-connection') {
          const pending = Promise.resolve().then(async () => {
            if (connectorClosing()) throw Object.assign(new Error('BLACKICE is closing for maintenance.'), { status: 503 });
            if (action === 'check-connection') await connectorSetup.check(); else await connectorSetup.confirm(value.nonce);
            return connectorSnapshot();
          });
          fileMutations.add(pending); connectorSetupResponses.add(pending);
          try { return json(res, 200, await pending); } finally { fileMutations.delete(pending); connectorSetupResponses.delete(pending); }
        }
        if (action === 'open-chatgpt') {
          if (typeof options.openExternal !== 'function') return json(res, 409, { error: 'Open the BLACKICE plugin in your normal browser; this host cannot launch it.' });
          if (!connectorOpening) {
            const pending = Promise.resolve().then(async () => {
              if (maintenanceRequested || closePromise) throw Object.assign(new Error('BLACKICE is closing for maintenance.'), { status: 503 });
              const setup = await connectorSetup.snapshot();
              if (setup.ready !== true) throw Object.assign(new Error('Prepare the BLACKICE connection before opening setup in ChatGPT.'), { status: 409 });
              if (connectorClosing()) throw Object.assign(new Error('BLACKICE is closing for maintenance.'), { status: 503 });
              try { await options.openExternal(CHATGPT_SETUP_URL); }
              catch { throw Object.assign(new Error('The normal browser could not be opened. Try again from BLACKICE.'), { status: 503 }); }
              return { requested: true, connectionVerified: false };
            });
            connectorOpening = pending; fileMutations.add(pending);
            const settled = () => { if (connectorOpening === pending) connectorOpening = null; fileMutations.delete(pending); };
            pending.then(settled, settled);
          }
          return json(res, 200, await connectorOpening);
        }
        if (action === 'enable' && (!remoteAccess?.status().enabled || remoteAccess?.status().mode !== 'public' || !chatGPTConnector.origin)) return json(res, 409, { error: 'Enable the authenticated public HTTPS route under Remote access before connecting ChatGPT. Private tailnet addresses cannot be reached by the ChatGPT service.' });
        const pending = Promise.resolve().then(async () => {
          if ((maintenanceRequested || closePromise) && !restartControl) throw Object.assign(new Error('BLACKICE is closing for maintenance.'), { status: 503 });
          if (action === 'enable' || action === 'disable') await chatGPTConnector.setEnabled(action === 'enable');
          else if (action === 'approve-access') await chatGPTOAuth.approve(value.id, { scopes: value.scopes });
          else if (action === 'reject-access') await chatGPTOAuth.reject(value.id);
          else if (action === 'revoke') { await chatGPTOAuth.revoke(value.id); await connectorRevocations.get(value.id); }
          else if (action === 'cancel-action') await directExecution.cancel(value.id);
          else await directExecution[action === 'reject-action' ? 'reject' : 'resolveInteraction'](value.id, value.interactionId);
          return connectorSnapshot();
        });
        fileMutations.add(pending);
        try { return json(res, 200, await pending); } finally { fileMutations.delete(pending); }
      }
      if(pathname==='/api/owner-recovery'&&req.method==='GET'){
        if(req.headers['x-blackice-remote']==='1')return json(res,403,{error:'Native local owner review only.'});
        return json(res,200,{localManagement:true,nativeConfirmationAvailable:ownerRecovery.enabled,requests:ownerRecovery.list()});
      }
      if (pathname === '/api/remote-access' && req.method === 'GET') return json(res, 200, { ...(remoteAccess?.status() || { available: false, enabled: false }), client: 'local', localManagement: req.headers['x-blackice-remote'] !== '1' });
      const remoteAction = pathname.match(/^\/api\/remote-access\/(refresh|enable|disable|pair|cancel-code|create-code|revoke-code|revoke|create-agent)$/);
      if (remoteAction && req.method === 'POST') {
        if (req.headers['x-blackice-remote'] === '1') return json(res, 403, { error: 'Manage remote access from BLACKICE on this computer.' });
        if (!remoteAccess) return json(res, 503, { error: 'Remote access is unavailable in this runtime.' });
        const value = await body(req, 4096), action = remoteAction[1];
        const keys = action === 'enable' ? ['mode', 'confirmPublic', 'httpsPort'] : action === 'create-agent' ? ['label', 'scopes'] : action === 'pair' ? ['kind', 'scopes'] : ['revoke', 'revoke-code'].includes(action) ? ['id'] : action === 'create-code' ? ['note', 'recipient', 'expiresInHours'] : [];
        if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key)) || action === 'enable' && value.httpsPort !== undefined && ![443, 8443, 10000].includes(value.httpsPort) || ['revoke', 'revoke-code'].includes(action) && (typeof value.id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(value.id))) return json(res, 400, { error: 'Use the fields shown in the remote-access action.' });
        const method = { 'create-agent': 'createAgent', 'cancel-code': 'cancelCode', 'create-code': 'createCode', 'revoke-code': 'revokeCode' }[action] || action;
        const pending = Promise.resolve().then(() => remoteAccess[method](...(['revoke', 'revoke-code'].includes(action) ? [value.id] : ['enable', 'create-agent', 'pair', 'create-code'].includes(action) ? [value] : [])));
        fileMutations.add(pending);
        try { return json(res, 200, await pending); }
        finally { fileMutations.delete(pending); }
      }
      const nativeRestartAction = pathname.match(/^\/api\/desktop\/restart(?:\/(status|cancel))?$/);
      if (nativeRestartAction && req.method === 'POST') {
        if (req.headers['x-blackice-remote'] === '1') return json(res, 403, { error: 'Use the authenticated direct restart tool for a remote request.', code: 'DESKTOP_RESTART_LOCAL_REQUIRED' });
        const value = await body(req, 2048);
        if (new URL(req.url, `http://${host}`).search || !value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !['requestId', 'originToken', 'force'].includes(key)) || value.force !== undefined && (typeof value.force !== 'boolean' || nativeRestartAction[1])) return json(res, 400, { error: 'Use one stable restart request ID, its inherited origin if present, and a boolean force choice only for restart.', code: 'DESKTOP_RESTART_ARGUMENTS' });
        let acknowledge, rejectAcknowledgement;
        const acknowledged = new Promise((resolve, reject) => { acknowledge = resolve; rejectAcknowledgement = reject; });
        acknowledged.catch(() => {});
        res.once('finish', acknowledge);
        res.once('close', () => { if (!res.writableFinished) rejectAcknowledgement(new Error('The native reply closed before acknowledgement.')); });
        const result = await directExecution.nativeRestart({ ...value, action: nativeRestartAction[1] || 'restart' }, { waitForAcknowledgement: () => acknowledged });
        if (result.receipt?.status === 'failed') void diagnostics.recordError('desktop', 'restart_failed', result.receipt.error);
        return json(res, 200, { protocol: 1, acknowledged: true, ...result });
      }
      const desktopAction = pathname.match(/^\/api\/desktop\/(background|show)$/);
      if (desktopAction && req.method === 'POST') {
        if (req.headers['x-blackice-remote'] === '1') return json(res, 403, { error: 'Change the desktop window from this computer.' });
        const value = await body(req, 4096);
        if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length) return json(res, 400, { error: 'Send an empty desktop action.' });
        if (typeof options.desktopLifecycle?.[desktopAction[1]] !== 'function') return json(res, 503, { error: 'This runtime has no BLACKICE desktop window.' });
        const result = await options.desktopLifecycle[desktopAction[1]]();
        sendEvent({ type: 'desktop.lifecycle', data: options.desktopLifecycle.status(), at: new Date().toISOString() });
        return json(res, 200, result);
      }
      if (pathname.startsWith('/api/browser-credentials')) {
        if (req.headers['x-blackice-remote'] === '1') return json(res, 403, { error: 'Manage saved passwords from BLACKICE on this computer.' });
        if (new URL(req.url, `http://${host}`).search) return json(res, 400, { error: 'Password-manager actions do not accept URL parameters.' });
        if (pathname === '/api/browser-credentials' && req.method === 'GET') {
          // Saved-login management must remain usable if optional browser-copy
          // queue state or the destination-browser discovery is unavailable.
          const vault = await browserCredentials.status();
          let mirror;
          try { mirror = await browserCredentialMirror.status(); }
          catch {
            mirror = {
              available: false, healthy: false, revision: null,
              settings: { enabled: false, destination: 'chrome' }, entries: [], batches: [],
              lastError: { code: 'CREDENTIAL_MIRROR_UNAVAILABLE', message: 'Optional browser password copying is unavailable. Saved logins are unaffected.' },
              capabilities: { configure: false, queue: false, beginImport: false }
            };
            void diagnostics.recordError('credentials','copy_queue_status_failed',
              new Error('Optional browser password-copy status failed.')).catch(() => {});
          }
          let destinations;
          try { destinations = await browserCredentialDestinations.status(); }
          catch {
            destinations = [];
            void diagnostics.recordError('credentials','copy_destinations_failed',
              new Error('Optional browser password-copy destination lookup failed.')).catch(() => {});
          }
          return json(res, 200, { vault, mirror, destinations, localManagement: true });
        }
        res.setHeader('Cache-Control', 'no-store');
        const credentialActions = {
          '/api/browser-credentials/reveal': [browserCredentials, 'reveal', ['credentialId', 'revision', 'origin']],
          '/api/browser-credentials/save': [browserCredentials, 'save', ['origin', 'username', 'password', 'label', 'credentialId', 'revision', 'requestId']],
          '/api/browser-credentials/associate': [browserCredentials, 'associate', ['origin', 'username', 'credentialId', 'revision', 'loginOrigin', 'operation', 'requestId']],
          '/api/browser-credentials/delete': [browserCredentials, 'delete', ['credentialId', 'revision', 'requestId']],
          '/api/browser-credentials/import': [browserCredentials, 'importCSV', ['csv', 'requestId']],
          '/api/browser-credentials/mirror/configure': [browserCredentialMirror, 'configure', ['enabled', 'destination']],
          '/api/browser-credentials/mirror/queue': [browserCredentialMirror, 'queue', ['credentials', 'destination', 'requestId']],
          '/api/browser-credentials/mirror/begin': [browserCredentialMirror, 'beginImport', ['ids', 'requestId']],
          '/api/browser-credentials/mirror/confirm': [browserCredentialMirror, 'confirm', ['batchId']],
          '/api/browser-credentials/mirror/cancel': [browserCredentialMirror, 'cancel', ['batchId']],
        };
        const operation = credentialActions[pathname];
        if (!operation || req.method !== 'POST') return json(res, 404, { error: 'Choose a supported password-manager action.' });
        const value = await body(req, pathname.endsWith('/import') ? 512000 : 32768);
        if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => ![...operation[2], 'expectedRevision'].includes(key))) return json(res, 400, { error: 'Use only the fields shown in the password manager.' });
        const { expectedRevision, ...args } = value;
        const pending = Promise.resolve().then(() => {
          if (connectorClosing()) throw Object.assign(new Error('BLACKICE is closing.'), { status: 503 });
          return operation[0][operation[1]](args, { source: 'user', expectedRevision, signal: AbortSignal.timeout(20000) });
        });
        fileMutations.add(pending);
        try { return json(res, 200, await pending); } finally { fileMutations.delete(pending); }
      }
      if ((pathname === '/api/email' || pathname.startsWith('/api/email/')) && !email) return json(res,410,{error:'The built-in email adapter has been retired. Use the browser for email.',code:'EMAIL_RETIRED'});
      if (pathname === '/api/email' && req.method === 'GET') return json(res,200,emailSnapshot(req));
      if (pathname === '/api/email/client' && req.method === 'GET') return json(res, 200, { ...await emailClient.status(), localManagement: req.headers['x-blackice-remote'] !== '1' });
      if (pathname === '/api/email/client/open' && req.method === 'POST') {
        if (req.headers['x-blackice-remote'] === '1') return json(res, 403, { error: 'Open Thunderbird from BLACKICE on this computer.' });
        const value = await emailBody(req, ['action']);
        if (!['open', 'compose'].includes(value.action)) return json(res, 400, { error: 'Choose Open Thunderbird or New message.' });
        return json(res, 200, await emailOperation(() => {
          if (connectorClosing()) throw Object.assign(new Error('BLACKICE is closing for maintenance.'), { status: 503 });
          return emailClient.open(value, { signal: AbortSignal.timeout(10000) });
        }));
      }
      if (pathname === '/api/email/oauth/status' && req.method === 'GET') return json(res, 200, { ...emailOAuth.status(), localManagement: req.headers['x-blackice-remote'] !== '1' });
      if (pathname === '/api/email/oauth/config' && req.method === 'PUT') {
        if (req.headers['x-blackice-remote'] === '1') return json(res, 403, { error: 'Manage email sign-in from BLACKICE on this computer.' });
        const value = await emailBody(req, ['config', 'expectedRevision']);
        if (!Number.isSafeInteger(value.expectedRevision) || value.expectedRevision < 0) return json(res, 400, { error: 'Read the current email registration before saving.', code: 'EMAIL_REVISION_REQUIRED' });
        return json(res, 200, await emailOperation(() => emailOAuth.configure(value.config, { expectedRevision: value.expectedRevision })));
      }
      const emailOAuthAction = pathname.match(/^\/api\/email\/oauth\/(begin|cancel|disconnect)$/);
      if (emailOAuthAction && req.method === 'POST') {
        if (req.headers['x-blackice-remote'] === '1') return json(res, 403, { error: 'Manage email sign-in from BLACKICE on this computer.' });
        const action = emailOAuthAction[1], value = await emailBody(req, action === 'begin' ? ['expectedRevision'] : []);
        if (action === 'begin' && (!Number.isSafeInteger(value.expectedRevision) || value.expectedRevision < 0)) return json(res, 400, { error: 'Read the current email registration before signing in.', code: 'EMAIL_REVISION_REQUIRED' });
        return json(res, 200, await emailOperation(() => emailOAuth[action](value)));
      }
      if (pathname === '/api/email/config' && req.method === 'PUT') {
        if (req.headers['x-blackice-remote'] === '1') return json(res, 403, { error: 'Manage email setup from BLACKICE on this computer.' });
        const value = await emailBody(req,['config','expectedRevision']);
        if (!Number.isSafeInteger(value.expectedRevision) || value.expectedRevision < 0) return json(res,400,{error:'Read the current email revision before saving setup.',code:'EMAIL_REVISION_REQUIRED'});
        await emailOperation(() => email.configure(value.config,{expectedRevision:value.expectedRevision}));
        return json(res,200,emailSnapshot(req));
      }
      if (pathname === '/api/email/check' && req.method === 'POST') {
        await emailBody(req,[]); await emailOperation(() => email.check({signal:AbortSignal.timeout(40000)}));
        return json(res,200,emailSnapshot(req));
      }
      if (pathname === '/api/email/action' && req.method === 'POST') {
        const value = await emailBody(req,['action','folder','query','limit','page','id']);
        if (!['mailboxes','list','read'].includes(value.action)) return json(res,400,{error:'Use this endpoint for folder discovery, message listing, search and preview. Use /api/email/compose and /api/email/send for background sending.',code:'EMAIL_ACTION_UNAVAILABLE'});
        const {action,...args}=value;
        return json(res,200,await emailOperation(() => email[action](args,{signal:AbortSignal.timeout(40000)})));
      }
      if (pathname === '/api/email/drafts' && req.method === 'GET') return json(res,200,{drafts:email.listDrafts()});
      if (pathname === '/api/email/drafts' && req.method === 'POST') {
        const value = await emailBody(req,['requestId','to','subject','body']);
        return json(res,201,{draft:await emailOperation(() => email.draft(value))});
      }
      const emailDraftMatch=pathname.match(/^\/api\/email\/drafts\/([a-zA-Z0-9_-]+)$/);
      if (emailDraftMatch && req.method === 'GET') return json(res,200,{draft:await email.getDraft(emailDraftMatch[1])});
      if (pathname === '/api/email/compose' && req.method === 'POST') {
        const value = await emailBody(req, ['requestId', 'from', 'to', 'cc', 'bcc', 'subject', 'body', 'attachments'], 4 * 1024 * 1024);
        return json(res, 201, { delivery: await emailOperation(() => email.compose(value, { signal: AbortSignal.timeout(40000) })) });
      }
      if (pathname === '/api/email/send' && req.method === 'POST') {
        const value = await emailBody(req, ['id', 'requestId']);
        return json(res, 200, { delivery: await emailOperation(() => email.send(value, { signal: AbortSignal.timeout(40000) })) });
      }
      if (pathname === '/api/email/deliveries' && req.method === 'GET') return json(res, 200, { deliveries: await email.listDeliveries() });
      const emailDeliveryMatch = pathname.match(/^\/api\/email\/deliveries\/([a-zA-Z0-9_-]+)$/);
      if (emailDeliveryMatch && req.method === 'GET') return json(res, 200, { delivery: await email.getDelivery(emailDeliveryMatch[1]) });
      if (pathname === '/api/chatgpt-bridge' || pathname.startsWith('/api/chatgpt-bridge/')) return json(res,410,{error:'The ChatGPT Bridge is not offered because end-to-end operation has not been verified.',code:'FEATURE_NOT_OFFERED'});
      if (pathname === '/api/browseros/show' && req.method === 'POST') {
        const value=await body(req);
        if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length)throw Object.assign(new Error('This action takes no arguments; it only opens the existing browser window.'),{status:400});
        return json(res,200,await showBrowserOS());
      }
      if (pathname === '/api/diagnostics/export' && req.method === 'GET') {await diagnostics.record({component:'server',event:'support_exported'});return json(res,200,await supportSnapshot());}
      if (pathname.startsWith('/api/storage/') && req.headers['x-blackice-remote'] === '1') return json(res, 403, { error: 'Manage saved data in BLACKICE on this computer.', code: 'STORAGE_LOCAL_REQUIRED' });
      if (pathname === '/api/storage/context-retention/preview' && req.method === 'POST') return json(res, 200, await contextRetention.preview(await body(req, 8192)));
      if (pathname === '/api/storage/context-retention/apply' && req.method === 'POST') return json(res, 200, await mutateStorage(async () => contextRetention.apply(await body(req, 8192))));
      if (pathname === '/api/storage/workspace/open' && req.method === 'POST') {
        await body(req, 8192);
        const target = storageManager.workspaceDir || path.join(path.dirname(path.resolve(dataDir)), 'workspace');
        await fs.mkdir(target, { recursive: true });
        if (typeof options.openWorkspaceFolder === 'function') {
          await options.openWorkspaceFolder(target);
        } else if (process.platform === 'win32') {
          const { spawn } = await import('node:child_process');
          const child = spawn('explorer.exe', [target], { detached: true, stdio: 'ignore', windowsHide: false });
          child.unref();
        } else {
          return json(res, 503, { error: 'Opening folders in the desktop file manager is unavailable here.', code: 'WORKSPACE_OPEN_UNAVAILABLE' });
        }
        return json(res, 200, { opened: true, path: target });
      }
      if (pathname === '/api/storage/workspace' && req.method === 'GET') return json(res, 200, await storageManager.workspaceItems({ parent: new URL(req.url, 'http://' + host).searchParams.get('parent') || null, offset: new URL(req.url, 'http://' + host).searchParams.get('offset') || 0 }));
      if (pathname === '/api/storage/overview' && req.method === 'GET') return json(res, 200, { ...await storageManager.overview(), startupWarning: storageStartupWarning });
      if (pathname === '/api/storage/cleanup' && req.method === 'POST') return json(res, 202, await mutateStorage(async () => storageManager.schedule(await body(req, 8192))));
      if (pathname === '/api/storage/cleanup/cancel' && req.method === 'POST') { const outcome = await mutateStorage(async () => { await body(req, 8192); return storageManager.cancel(); }); storageStartupWarning = null; return json(res, 200, outcome); }
      if (pathname === '/api/storage/policy' && req.method === 'POST') return json(res, 200, await mutateStorage(async () => storageManager.configurePolicy(await body(req, 8192))));
      if (pathname === '/api/storage/reclaim' && req.method === 'GET') return json(res, 200, await new StorageReclaimer({ dataDir: path.resolve(dataDir), jobs: directExecution?.jobs || null, liveIds: liveChatIds(), store: tasks }).overview());
      if (pathname === '/api/storage/reclaim' && req.method === 'POST') { const value = await body(req, 8192); return json(res, 200, await mutateStorage(async () => new StorageReclaimer({ dataDir: path.resolve(dataDir), jobs: directExecution?.jobs || null, liveIds: liveChatIds(), store: tasks }).apply(value?.scope))); }
      if (pathname === '/api/execution/settings' && req.method === 'GET') return json(res, 200, engine.executionSettings());
      if (pathname === '/api/execution/settings' && req.method === 'POST') return json(res, 200, await engine.updateExecutionSettings(await body(req)));
      if (pathname === '/api/attachments' && req.method === 'GET') return json(res, 200, await attachments.list());
      if (['/api/attachments/import','/api/attachments/upload'].includes(pathname) && req.method === 'POST') {
        const value = await body(req, pathname.endsWith('/upload') ? 15 * 1024 * 1024 : 1024 * 1024);
        const pending = pathname.endsWith('/import') ? attachments.importPath(value.path) : attachments.importBytes({ name: value.name, dataBase64: value.dataBase64 });
        fileMutations.add(pending); try { const result = await pending; sendEvent({ type: 'attachments.updated', data: attachments.status(), at: new Date().toISOString() }); return json(res, 201, result); } finally { fileMutations.delete(pending); }
      }
      const attachmentMatch = pathname.match(/^\/api\/attachments\/(file_[a-zA-Z0-9_-]+)$/);
      if (attachmentMatch && req.method === 'GET') return json(res, 200, await attachments.get(attachmentMatch[1]));
      if (pathname === '/api/inbox' && req.method === 'GET') { const params = new URL(req.url, `http://${host}`).searchParams; return json(res, 200, inbox.snapshot({ cwd: params.get('cwd') || undefined, includeItems: params.get('items') !== 'false' })); }
      if (pathname === '/api/inbox' && req.method === 'POST') { const value = await body(req,Infinity); attachments.validateIds(value.attachmentIds || []); return json(res, 201, await inbox.add(value)); }
      if (pathname === '/api/inbox/queue' && req.method === 'POST') { const value = await body(req,Infinity); attachments.validateIds(value.attachmentIds || []); return json(res, 201, await inbox.queue(value)); }
      if (pathname === '/api/inbox/settings' && req.method === 'POST') return json(res, 200, await inbox.configure(await body(req)));
      if (pathname === '/api/inbox/pause' && req.method === 'POST') { const value = await body(req); return json(res, 200, await inbox.pause(value.reason || 'Paused by you.')); }
      if (pathname === '/api/inbox/resume' && req.method === 'POST') { await body(req); return json(res, 200, await inbox.resume()); }
      if (pathname === '/api/inbox/reorder' && req.method === 'POST') { const value = await body(req); return json(res, 200, await inbox.reorder(value.ids)); }
      const inboxMatch = pathname.match(/^\/api\/inbox\/([a-zA-Z0-9_-]+)(?:\/(run|retry|restore))?$/);
      if (inboxMatch && ['PUT','PATCH'].includes(req.method) && !inboxMatch[2]) { const value = await body(req,Infinity); if (value.attachmentIds) attachments.validateIds(value.attachmentIds); return json(res, 200, await inbox.update(inboxMatch[1], value)); }
      if (inboxMatch && req.method === 'DELETE' && !inboxMatch[2]) { await body(req); return json(res, 200, await inbox.remove(inboxMatch[1])); }
      if (inboxMatch?.[2] && req.method === 'POST') { await body(req); return json(res, 200, inboxMatch[2] === 'run' ? await inbox.runNow(inboxMatch[1]) : inboxMatch[2] === 'retry' ? await inbox.retry(inboxMatch[1]) : await inbox.restore(inboxMatch[1])); }
      const taskMethodMatch = pathname.match(/^\/api\/tasks\/([a-zA-Z0-9_-]+)\/(method-draft|method)$/);
      if (taskMethodMatch && req.method === 'POST') {
        const value = await body(req), taskId = taskMethodMatch[1], saving = taskMethodMatch[2] === 'method';
        const allowed = ['expectedRevision','name','description','catalog','methodSteps'];
        if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key)) || !Number.isSafeInteger(value.expectedRevision) || value.expectedRevision < 1) return json(res,400,{error:'Supply the saved task expectedRevision and optional method name, description, catalog and action definitions.',code:'TASK_METHOD_INVALID'});
        const options = Object.fromEntries(['name','description','catalog','methodSteps'].filter(key => Object.hasOwn(value,key)).map(key => [key,value[key]]));
        if (saving) {
          const existing = await methods.findSavedTaskMethod(taskId,value.expectedRevision,options);
          if (existing) return json(res,200,{taskId,taskRevision:value.expectedRevision,method:existing.method,reused:true});
        }
        const taskState = await tasks.get(taskId);
        if (taskState.revision !== value.expectedRevision) return json(res,409,{error:'The task outline changed. Reopen Save as method to review its current steps.',code:'TASK_STATE_CONFLICT',revision:taskState.revision});
        if (!saving) return json(res,200,{taskId,taskRevision:taskState.revision,method:methods.draftTaskMethod(taskState,options)});
        const saved = await methods.saveTaskMethod(taskState,options);
        return json(res,saved.created?201:200,{taskId,taskRevision:taskState.revision,method:saved.method,reused:saved.created===false});
      }
      const taskMatch = pathname.match(/^\/api\/tasks\/([a-zA-Z0-9_-]+)(?:\/(history))?$/);
      if (taskMatch && req.method === 'GET') {
        if (taskMatch[2]) return json(res, 200, await tasks.history(taskMatch[1]));
        const state = await tasks.get(taskMatch[1]);
        // A failed/expired one-shot forwarding credential is never a local reader.
        return json(res, 200, Object.hasOwn(req.headers, 'x-blackice-remote') ? state : await projectAttachedPlanningState(state));
      }
      const artifactMatch = pathname.match(/^\/api\/tasks\/([a-zA-Z0-9_-]+)\/artifacts\/(artifact_[a-f0-9-]{36})\/(preview|content)$/);
      if (artifactMatch && req.method === 'GET') {
        if (artifactMatch[3] === 'preview') { const value = await tasks.previewArtifact(artifactMatch[1], artifactMatch[2]); if (value.previewKind === 'image') return json(res, 200, { artifact: value.artifact, previewKind: 'image', imageUrl: `data:${value.contentType};base64,${value.buffer.toString('base64')}` }); return json(res, 200, value); }
        const value = await tasks.readArtifact(artifactMatch[1], artifactMatch[2], { maxBytes: 128 * 1024 * 1024 }); res.writeHead(200, { 'Content-Type': value.contentType || 'application/octet-stream', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(value.fileName)}`, 'Cache-Control': 'no-store', 'Content-Length': value.buffer.length }); return res.end(value.buffer);
      }
      if (pathname === '/api/analysis/folders' && req.method === 'POST') {
        const ids = new Set((await analysis.list()).map(item => item.id));
        return json(res, 200, { folderOrganization: await analysisFolders.edit(await body(req, 32768), { exists: id => ids.has(id) }) });
      }
      if (pathname === '/api/analysis/delete' && req.method === 'POST') {
        const payload = await body(req, 256 * 1024);
        const all = payload?.all === true;
        const targetIds = all
          ? (await analysis.list()).map(item => item.id)
          : (Array.isArray(payload?.ids) ? [...new Set(payload.ids.filter(id => typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id)))] : []);
        if (!all && !targetIds.length) return json(res, 400, { error: 'Select at least one analysis to delete.' });
        const deletedIds = [];
        for (const targetId of targetIds) {
          try { await analysis.delete(targetId); deletedIds.push(targetId); }
          catch (error) { if (error?.code !== 'ENOENT' && error?.status !== 404) throw error; }
        }
        if (deletedIds.length) await analysisFolders.removeAssignments(deletedIds).catch(() => {});
        return json(res, 200, { deletedIds, deletedCount: deletedIds.length });
      }
      if (pathname === '/api/analysis/import' && req.method === 'POST') return json(res, 200, await analysis.import((await body(req, 40 * 1024 * 1024)).json));
      // Methods the user keeps for later, apart from any one workspace.
      const methodLibraryMatch = /^\/api\/analysis-methods(?:\/([0-9a-f-]{36})(?:\/(use))?)?$/.exec(pathname);
      if (methodLibraryMatch) {
        const [, savedId, useAction] = methodLibraryMatch;
        if (req.method === 'GET' && !savedId) return json(res, 200, { methods: await analysis.library() });
        if (req.method === 'POST' && !savedId) return json(res, 200, await analysis.saveMethod(await body(req, 256000)));
        if (req.method === 'POST' && savedId && useAction === 'use') return json(res, 200, await analysis.useSavedMethod((await body(req)).workspace, savedId));
        if (req.method === 'DELETE' && savedId) return json(res, 200, await analysis.removeSavedMethod(savedId));
      }
      const analysisMatch = /^\/api\/analysis(?:\/([0-9a-f-]{36})(?:\/(ops|undo|picture|sources|sources\/(\d+)\/(\d+)|methods|export|checkpoints|restore|copy))?)?$/.exec(pathname);
      if (analysisMatch) {
        const [, analysisId, analysisPart, sourceNumber, pageNumber] = analysisMatch;
        if (req.method === 'GET') {
          if (pathname === '/api/analysis') return json(res, 200, { workspaces: (await analysis.list()).map(item => ({ ...item, folderId: analysisFolders.forConversation(item.id).folderId })), folderOrganization: analysisFolders.snapshot() });
          if (analysisPart === 'export') {
            const format = new URL(req.url, 'http://local').searchParams.get('format') === 'json' ? 'json' : 'markdown';
            const file = await analysis.export(analysisId, format);
            res.writeHead(200, { 'Content-Type': (format === 'json' ? 'application/json' : 'text/markdown') + '; charset=utf-8', 'Content-Disposition': 'attachment; filename="' + file.name + '"', 'Cache-Control': 'no-store' });
            return res.end(file.body);
          }
          if (!analysisPart) return json(res, 200, await analysis.get(analysisId, { ids: true }));
          if (sourceNumber) return json(res, 200, await analysis.readSource(analysisId, sourceNumber, Number(pageNumber)));
          if (analysisPart === 'picture') return json(res, 200, analysisPicture(await analysis.get(analysisId)));
          if (analysisPart === 'checkpoints') return json(res, 200, { checkpoints: await analysis.checkpoints(analysisId) });
          if (analysisPart === 'methods') { const term = new URL(req.url, 'http://local').searchParams.get('q') || ''; return json(res, 200, searchMethods(term, Infinity)); }
        }
        if (req.method === 'POST' && pathname === '/api/analysis') return json(res, 200, await analysis.create((await body(req)).title));
        if (req.method === 'POST' && analysisPart === 'checkpoints') return json(res, 200, await analysis.checkpoint(analysisId, (await body(req)).label));
        if (req.method === 'POST' && analysisPart === 'restore') return json(res, 200, await analysis.restore(analysisId, (await body(req)).checkpoint));
        if (req.method === 'POST' && analysisPart === 'copy') return json(res, 200, await analysis.copy(analysisId, { title: (await body(req)).title }));
        if (req.method === 'POST' && analysisPart === 'undo') return json(res, 200, await analysis.undo(analysisId));
        if (req.method === 'POST' && analysisPart === 'ops') return json(res, 200, await analysis.apply(analysisId, await body(req)));
        if (req.method === 'POST' && analysisPart === 'sources') {
          const value = await body(req, 15 * 1024 * 1024);
          return json(res, 200, await analysis.addSource(analysisId, { name: value.name, content: value.text, ...(typeof value.pdfBase64 === 'string' ? { pdf: Buffer.from(value.pdfBase64, 'base64') } : {}) }));
        }
        if (req.method === 'DELETE' && analysisId && !analysisPart) {
          const removed = await analysis.delete(analysisId);
          await analysisFolders.removeAssignments([analysisId]).catch(() => {});
          return json(res, 200, removed);
        }
      }
      if (pathname === '/api/identity' && req.method === 'GET') return json(res, 200, await identity.readAll());
      const identityMatch = pathname.match(/^\/api\/identity\/(soul|user)(?:\/(versions|restore))?$/);
      if (identityMatch && req.method === 'GET' && identityMatch[2] !== 'restore') return json(res, 200, identityMatch[2] === 'versions' ? await identity.versions(identityMatch[1]) : await identity.read(identityMatch[1]));
      if (identityMatch && (req.method === 'PUT' && !identityMatch[2] || req.method === 'POST' && identityMatch[2] === 'restore')) { const value = await body(req); const result = identityMatch[2] === 'restore' ? await identity.restore({ ...value, kind: identityMatch[1], provenance: { source: 'user' } }) : await identity.update({ ...value, kind: identityMatch[1], provenance: { source: 'user' } }); sendEvent({ type: 'identity.updated', data: identity.status(), at: new Date().toISOString() }); return json(res, 200, result); }
      if (pathname === '/api/local-models' || /^\/api\/local-models\/(?:load|unload|import|downloads|config|activate|discover|missing-files|remove|default|profile)$/.test(pathname)) {
        const controller = new AbortController();
        const abortLocalSetup = () => controller.abort();
        const localSetupClosed = () => { if (!res.writableEnded) abortLocalSetup(); };
        const cancellable = pathname === '/api/local-models/profile' && req.method === 'POST';
        if (cancellable) { req.once('aborted', abortLocalSetup); res.once('close', localSetupClosed); }
        try {
          const result = await localModelHTTP({
            manager:localModels, runtime, profileSetup:localModelProfile, pathname, method:req.method,
            remote:req.headers['x-blackice-remote'] === '1', signal:cancellable ? controller.signal : undefined,
            value:req.method === 'POST' ? await body(req, 15000) : undefined,
          });
          if (result?.status === 200 && req.method === 'POST') runtimeUpdate();
          return json(res, result.status, result.status === 200 && pathname === '/api/local-models/remove' ? {...result.body, status:status(req)} : result.body);
        } finally {
          if (cancellable) { req.off('aborted', abortLocalSetup); res.off('close', localSetupClosed); }
        }
      }
      if (pathname === '/api/remote-gpu' || pathname.startsWith('/api/remote-gpu/')) {
        const result = await remoteGpuHTTP({manager:remoteGpu, pathname, method:req.method,
          remote:req.headers['x-blackice-remote'] === '1', value:req.method === 'POST' ? await body(req, 15000) : undefined});
        if (result?.status === 200 && req.method === 'POST') runtimeUpdate();
        if (result) return json(res, result.status, result.body);
      }
      if (pathname === '/api/providers/setup' || /^\/api\/providers\/setup\/jobs\/direct_[a-f0-9]{64}$/.test(pathname)) {
        const result = await providerSetupHTTP({
          directExecution, client: LOCAL_BROWSER_CLIENT, pathname, method: req.method,
          remote: req.headers['x-blackice-remote'] === '1',
          value: req.method === 'POST' ? await body(req, 150000) : undefined,
          query: new URL(req.url, `http://${host}`).searchParams
        });
        return json(res, result.status, result.body);
      }
      if (pathname === '/api/providers/minimax-account/permissions' ||
          pathname === '/api/providers/minimax-account/models' && !runtime.store?.get('minimax-account')) {
        if (req.headers['x-blackice-remote'] === '1') return json(res, 403, {error:'Local account access required.'});
        if (req.method !== 'POST') return json(res, 405, {error:'Use POST for MiniMax account settings.'});
        if (!runtime.nativeAccounts) return json(res, 503, {error:'MiniMax Code is unavailable.'});
        try {
          if (pathname.endsWith('/permissions')) {
            const value = await body(req, 4096);
            return json(res, 200, await runtime.nativeAccounts.setMiniMaxPermissions(value?.fullPermissions));
          }
          return json(res, 200, await runtime.nativeAccounts.refresh('minimax-account'));
        } catch (cause) { return json(res, cause.status || 503, {error:cause.message}); }
      }
      if ((pathname === '/api/providers/gemini-account/models' && !runtime.store?.get('gemini-account') && !runtime.store?.get('google-account')) ||
          (pathname === '/api/providers/google-account/models' && !runtime.store?.get('google-account'))) {
        if (req.headers['x-blackice-remote'] === '1') return json(res, 403, {error:'Local account access required.'});
        if (req.method !== 'POST') return json(res, 405, {error:'Use POST for Antigravity account models.'});
        if (!runtime.nativeAccounts) return json(res, 503, {error:'Google Antigravity is unavailable.'});
        try { return json(res, 200, await runtime.nativeAccounts.refresh('google-account')); }
        catch (cause) { return json(res, cause.status || 503, {error:cause.message}); }
      }
      if (pathname === '/api/providers/claude-code-account/models' && !runtime.store?.get('claude-code-account')) {
        if (req.headers['x-blackice-remote'] === '1') return json(res, 403, {error:'Local account access required.'});
        if (req.method !== 'POST') return json(res, 405, {error:'Use POST for Claude Code account models.'});
        if (!runtime.nativeAccounts) return json(res, 503, {error:'Claude Code is unavailable.'});
        try { return json(res, 200, await runtime.nativeAccounts.refresh('claude-code-account')); }
        catch (cause) { return json(res, cause.status || 503, {error:cause.message}); }
      }
      if (pathname === '/api/providers/preview') {
        const controller = new AbortController();
        const abort = () => controller.abort(Object.assign(new Error('Provider connection check cancelled.'), { code: 'ABORT_ERR', name: 'AbortError' }));
        const closed = () => { if (!res.writableEnded) abort(); };
        req.once('aborted', abort); res.once('close', closed);
        try {
          const result = await providerPreviewHTTP({
            runtime, method: req.method,
            value: req.method === 'POST' ? await body(req, 150000) : undefined, signal: controller.signal,
          });
          return json(res, result.status, result.body);
        } finally { req.removeListener('aborted', abort); res.removeListener('close', closed); }
      }
      if (pathname === '/api/providers' && req.method === 'GET') return json(res, 200, runtime.listProviders?.() || []);
      if (pathname === '/api/providers' && req.method === 'POST') { if (!runtime.saveProvider) throw new Error('Provider connections are unavailable.'); const value = await runtime.saveProvider(await body(req)); runtimeUpdate(); return json(res, 200, value); }
      // Retired native subscription plugins must never spawn a process, discover
      // models, or modify saved history. Keep the API tombstone explicit for
      // existing clients rather than silently activating a different provider.
      if ((pathname==='/api/subscriptions/models/refresh'||pathname==='/api/subscriptions/models') &&
          ['GET','POST','DELETE'].includes(req.method))
        return json(res,410,{error:'The Antigravity and Qwen Code integrations have been retired from BLACKICE. Existing conversations are preserved, but these providers cannot run.'});
      if (pathname === '/api/models/default' && req.method === 'POST') { if (!runtime.setDefaultModel) throw new Error('Default model settings are unavailable.'); const value = await body(req); await runtime.setDefaultModel(value.model); runtimeUpdate(); return json(res, 200, status(req)); }
      const enableProviderMatch = pathname.match(/^\/api\/providers\/([a-z][a-z0-9_-]{0,39})\/enable$/);
      if (enableProviderMatch && req.method === 'POST') {
        const value = await body(req);
        if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => key !== 'expectedUpdatedAt') || typeof value.expectedUpdatedAt !== 'string' || !value.expectedUpdatedAt)
          return json(res, 400, { error: 'Use the saved connection revision to enable it.' });
        if (!runtime.enableProvider) throw new Error('Provider connections are unavailable.');
        const saved = await runtime.enableProvider(enableProviderMatch[1], { expectedUpdatedAt: value.expectedUpdatedAt });
        runtimeUpdate(); return json(res, 200, saved);
      }
      const providerMatch = pathname.match(/^\/api\/providers\/([a-zA-Z0-9_-]+)(\/(?:test|models))?$/);
      if (providerMatch && req.method === 'DELETE' && !providerMatch[2]) { await body(req); const value = await runtime.removeProvider(providerMatch[1]); runtimeUpdate(); return json(res, 200, value); }
      if (providerMatch?.[2] && req.method === 'POST') { const value = await body(req); const result = providerMatch[2] === '/test' ? await runtime.testProvider(providerMatch[1]) : await runtime.discoverModels(providerMatch[1], value); runtimeUpdate(); return json(res, 200, result); }
      if (pathname === '/api/browser/status' && req.method === 'GET') {
        // The contained preview polls while typing. Native profile discovery
        // performs disk reads and belongs to the browser-management refresh.
        if (new URL(req.url, `http://${host}`).searchParams.get('view') !== 'contained') {
          if (options.signedBrowser === true) await browserImport.status();
          await refreshBrowserProfiles();
        }
        return json(res, 200, browserStatus(req));
      }
      if (pathname === '/api/browser/cleanup-preview' && req.method === 'POST') {
        if (req.headers['x-blackice-remote'] === '1') return json(res, 403, { error: 'Preview tab cleanup in the local browser workspace.' });
        const scope = await body(req, 20000);
        return json(res, 200, await browser.previewScopedCleanup(scope,
          { conversations: browserConversations, activeRunIds: activeBrowserCleanupRunIds }));
      }
      if (pathname === '/api/browser/cleanup' && req.method === 'POST') {
        if (req.headers['x-blackice-remote'] === '1') return json(res, 403, { error: 'Close only previewed tabs from the local browser workspace.' });
        const value = await body(req, 30000);
        return json(res, 200, await browser.executeScopedCleanup(value,
          { conversations: browserConversations, activeRunIds: activeBrowserCleanupRunIds }));
      }
      if (pathname === '/api/browser/close-all' && req.method === 'POST') {
        if (req.headers['x-blackice-remote'] === '1') return json(res, 403, { error: 'Close all tabs from the browser workspace on this computer.' });
        await body(req);
        return json(res, 200, await browser.closeTabs());
      }
      if (pathname === '/api/browser/clear-data' && req.method === 'POST') {
        if (req.headers['x-blackice-remote'] === '1') return json(res, 403, { error: 'Clear browser site data from this computer.' });
        await body(req);
        return json(res, 200, await browser.clearSiteData());
      }
      if (pathname === '/api/browser/ownership' && req.method === 'POST') {
        if (req.headers['x-blackice-remote'] === '1') return json(res, 403, { error: 'Move tabs from the browser workspace on this computer.' });
        const { args, destinationOwner } = browserConversationTransfer(await body(req), conversations);
        const result = await browser.perform(args, { source: 'user', destinationOwner,
          beforeDispatch: () => { if (args.destination === 'conversation') resolveBrowserConversationOwner(args.conversationId, conversations); } });
        return json(res, 200, { ...browserStatus(req), ownershipReceipt: result.ownershipReceipt });
      }
      if (pathname === '/api/browser/commands' && req.method === 'POST') {
        if (req.headers['x-blackice-remote'] === '1') return json(res, 403, { error: 'Use the authenticated ChatGPT browser tools for a remote connection.' });
        const value = await body(req, 150000);
        if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !['tool', 'arguments'].includes(key)) || !LOCAL_BROWSER_TOOLS.has(value.tool)) return json(res, 400, { error: 'Choose a supported BLACKICE browser command.' });
        return json(res, 200, await directExecution.call(value.tool, value.arguments, LOCAL_BROWSER_CLIENT));
      }
      if (pathname === '/api/development/frontend' && req.method === 'POST') {
        if (req.headers['x-blackice-remote'] === '1') return json(res, 403, { error: 'Use blackice_frontend through the authenticated connector for remote development.' });
        return json(res, 200, await directExecution.call('blackice_frontend', await body(req), LOCAL_FRONTEND_CLIENT));
      }
      const frontendJob = pathname.match(/^\/api\/development\/frontend\/jobs\/(direct_[a-f0-9]{64})$/);
      if (frontendJob && req.method === 'GET') {
        if (req.headers['x-blackice-remote'] === '1') return json(res, 403, { error: 'Read remote development results with blackice_get_job.' });
        const query = new URL(req.url, `http://${host}`).searchParams;
        return json(res, 200, await directExecution.getJob(frontendJob[1], LOCAL_FRONTEND_CLIENT, { offset: Number(query.get('offset') || 0), limit: Number(query.get('limit') || 50000), includeImages: query.get('includeImages') !== 'false' }));
      }
      const browserCommandJob = pathname.match(/^\/api\/browser\/commands\/(direct_[a-f0-9]{64})$/);
      if (browserCommandJob && req.method === 'GET') {
        if (req.headers['x-blackice-remote'] === '1') return json(res, 403, { error: 'Read remote browser results with blackice_get_job.' });
        const paging = new URL(req.url, `http://${host}`).searchParams, offset = Number(paging.get('offset') || 0), limit = Number(paging.get('limit') || 50000);
        if ([...paging.keys()].some(key => !['offset', 'limit'].includes(key)) || !Number.isSafeInteger(offset) || offset < 0 || offset > 10000000 || !Number.isSafeInteger(limit) || limit < 1 || limit > 50000) return json(res, 400, { error: 'Use a valid browser result offset and limit.' });
        return json(res, 200, await directExecution.getJob(browserCommandJob[1], LOCAL_BROWSER_CLIENT, { offset, limit }));
      }
      if (pathname === '/api/browser/neo/import' && req.method === 'POST') {
        if (req.headers['x-blackice-remote'] === '1') return json(res, 403, { error: 'Open Neo import settings from BLACKICE on this computer.' });
        const value = await body(req, 1024);
        if (connectorClosing()) return json(res, 503, { error: 'BLACKICE is closing for maintenance.' });
        if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length || new URL(req.url, `http://${host}`).search) return json(res, 400, { error: 'Neo import accepts an empty request only. Choose the source and data in Neo.' });
        if (options.signedBrowser !== true) return json(res, 409, { error: 'Open Neo import settings from the BLACKICE desktop app.' });
        const pending = Promise.resolve().then(() => {
          if (connectorClosing()) throw Object.assign(new Error('BLACKICE is closing for maintenance.'), { status: 503 });
          return browserImport.open(value, { source: 'user' });
        });
        fileMutations.add(pending);
        try { return json(res, 200, await pending); }
        finally { fileMutations.delete(pending); }
      }
      if (pathname === '/api/browser/protection' && req.method === 'GET') return json(res, 200, browser.protectionStatus?.() || { available: false, enabled: false, ready: false, tabs: [] });
      if (pathname === '/api/browser/protection' && req.method === 'POST') {
        const value = await body(req, 8192);
        if (!value || typeof value !== 'object' || Array.isArray(value)) return json(res, 400, { error: 'Choose a browser protection action.' });
        const fields = value.action === 'global' ? ['action', 'enabled'] : value.action === 'site' ? ['action', 'tabId', 'origin', 'enabled'] : value.action === 'refresh' ? ['action'] : null;
        if (!fields || Object.keys(value).some(key => !fields.includes(key)) || fields.some(key => !Object.hasOwn(value, key)) || value.action !== 'refresh' && typeof value.enabled !== 'boolean') return json(res, 400, { error: 'Use only the supported browser protection fields.' });
        if (typeof browser.configureProtection !== 'function') return json(res, 409, { error: 'Browser protection is available in the contained BLACKICE browser.' });
        const pending = browser.configureProtection(value, { source: 'user' }); fileMutations.add(pending);
        try { const result = await pending; sendEvent({ type: 'browser.updated', data: browserStatus(), at: new Date().toISOString() }); return json(res, 200, result); }
        finally { fileMutations.delete(pending); }
      }
      if(pathname==='/api/application-sessions/status'&&req.method==='GET')return json(res,200,applicationWorkspace.status());
      if(pathname==='/api/application-sessions/action'&&req.method==='POST'){
        if(maintenanceRequested)throw Object.assign(new Error('Profile maintenance is in progress.'),{status:409});
        const value=await body(req);
        if(!value||typeof value!=='object'||Array.isArray(value))throw Object.assign(new Error('Choose an application session action.'),{status:400});
        if(value.action==='read_document'){const {action,...args}=value;return json(res,200,await applicationWorkspace.readDocument(args));}
        if(value.action==='create'){const {action,...args}=value;return json(res,200,await applicationWorkspace.create(args));}
        if(value.action==='close'){
          if(Object.keys(value).some(key=>!['action','sessionId'].includes(key)))throw Object.assign(new Error('End a session by its sessionId only.'),{status:400});
          return json(res,200,await applicationWorkspace.end(value.sessionId));
        }
        return json(res,200,await applicationWorkspace.perform(value));
      }
      if (pathname === '/api/browser/chrome/connect' && req.method === 'POST') {
        await body(req);
        if (options.signedBrowser !== true) return json(res, 400, { error: 'Connect Chrome from the Relay desktop app.' });
        chromeConnect ||= (options.connectChromeBrowser || registerChromeBrowser)({ connections, signal: AbortSignal.timeout(65000) }).finally(() => { chromeConnect = null; });
        await chromeConnect;
        sendEvent({ type: 'browser.updated', data: browserStatus(), at: new Date().toISOString() });
        return json(res, 200, browserStatus(req));
      }
      if (pathname === '/api/browser/reconnect' && req.method === 'POST') {
        await body(req);
        if (options.signedBrowser !== true) return json(res, 400, { error: 'Existing-browser discovery is available in the desktop app.' });
        await refreshSignedBrowser();
        return json(res, 200, browserStatus(req));
      }
      if (pathname === '/api/browser/start' && req.method === 'POST') {
        await body(req);
        if (!signedIntegration || typeof options.startSignedBrowser !== 'function') return json(res, 400, { error: 'Manual external-browser startup is available in the desktop app.' });
        const connected=await refreshSignedBrowser({startIfNeeded:true});
        if(!connected.available)return json(res,503,{error:connected.reason||'BrowserOS Neo is not ready. Task agents use the contained browser.'});
        return json(res, 200, browserStatus(req));
      }
      if (pathname === '/api/browser/action' && req.method === 'POST') return json(res, 200, await browser.perform(await body(req), { source: 'user' }));
      if (pathname === '/api/browser/show' && req.method === 'POST') { const value = await body(req); return json(res, 200, await browser.show(value.tabId)); }
      if (pathname === '/api/prompts' && req.method === 'GET') {
        const query = new URL(req.url, `http://${host}`).searchParams;
        if (query.has('includeDeleted') && !['true', 'false'].includes(query.get('includeDeleted'))) throw Object.assign(new Error('includeDeleted must be true or false.'), { status: 400 });
        return json(res, 200, { templates: prompts.list({ query: query.get('query') || '', includeDeleted: query.get('includeDeleted') === 'true' }), status: prompts.status() });
      }
      if (pathname === '/api/prompts/save' && req.method === 'POST') { const value = await promptBody(req, ['template', 'expectedRevision']); return json(res, 200, { template: await prompts.save(value.template, { expectedRevision: value.expectedRevision }) }); }
      if (pathname === '/api/prompts/render' && req.method === 'POST') return json(res, 200, prompts.render(await promptBody(req, ['template', 'id', 'values'])));
      if (pathname === '/api/prompts/import' && req.method === 'POST') { const value = await promptBody(req, ['document']); return json(res, 201, { template: await prompts.import(value.document) }); }
      const promptAction = pathname.match(/^\/api\/prompts\/([A-Za-z0-9_-]+)\/(history|delete|restore|export)$/);
      if (promptAction && req.method === 'GET' && promptAction[2] === 'history') return json(res, 200, prompts.history(promptAction[1]));
      if (promptAction && req.method === 'GET' && promptAction[2] === 'export') return json(res, 200, { document: prompts.export(promptAction[1]) });
      if (promptAction && req.method === 'POST' && ['delete', 'restore'].includes(promptAction[2])) { const value = await promptBody(req, promptAction[2] === 'delete' ? ['expectedRevision'] : ['expectedRevision', 'revision']); return json(res, 200, { template: await (promptAction[2] === 'delete' ? prompts.remove(promptAction[1], { expectedRevision: value.expectedRevision }) : prompts.restore(promptAction[1], { expectedRevision: value.expectedRevision, revision: value.revision })) }); }
      const promptMatch = pathname.match(/^\/api\/prompts\/([A-Za-z0-9_-]+)$/);
      if (promptMatch && req.method === 'GET') return json(res, 200, { template: prompts.get(promptMatch[1]) });
      if(pathname==='/api/runtime/organization'||pathname==='/api/skills/folders'){
        if(req.method==='GET')return json(res,200,await skillFolders.read());
        if(req.method==='POST'){
          if(req.headers['x-blackice-remote']==='1')return json(res,403,{error:'Organize Runtime in BLACKICE on this computer.'});
          const saved=await skillFolders.mutate(await body(req));sendEvent({type:'skills.folders.updated'});return json(res,200,saved);
        }
      }
      if(pathname==='/api/skills/starters'&&req.method==='GET'){
        return json(res,200,{starters:listStarterUserSkills()});
      }
      if(pathname==='/api/skills/starters/install'&&req.method==='POST'){
        if(req.headers['x-blackice-remote']==='1')return json(res,403,{error:'Install starter skills in BLACKICE on this computer.'});
        const payload=await body(req);
        const result=await installStarterUserSkills(skillsCatalog,{ids:Array.isArray(payload?.ids)?payload.ids:undefined});
        if(result.installed.length)sendEvent({type:'skills.updated',count:result.installed.length});
        return json(res,200,result);
      }
      if(pathname==='/api/skills'&&req.method==='GET'){
        const query=new URL(req.url,`http://${host}`).searchParams;
        const offset=query.has('offset')?Number(query.get('offset')):0,limit=query.has('limit')?Number(query.get('limit')):200;
        if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>500
          ||query.has('offset')&&!/^\d+$/.test(query.get('offset'))||query.has('limit')&&!/^\d+$/.test(query.get('limit')))
          return json(res,400,{error:'Supply a nonnegative integer offset and a page limit from 1 to 500.'});
        return json(res,200,await skillsCatalog.list({query:query.get('query')||'',source:query.get('source')||'active',offset,limit}));
      }
      if(pathname==='/api/skills'&&req.method==='POST'){
        if(req.headers['x-blackice-remote']==='1')return json(res,403,{error:'Create skills in BLACKICE on this computer.'});
        const created=await skillsCatalog.create({value:await body(req),createdBy:'user'});sendEvent({type:'skills.updated',id:created.id});return json(res,201,created);
      }
      const restoreSkillId=pathname.endsWith('/restore')?skillIdFromRequestPath(pathname.slice(0,-8)):null;
      if(restoreSkillId&&req.method==='POST'){
        if(req.headers['x-blackice-remote']==='1')return json(res,403,{error:'Edit skills in BLACKICE on this computer.'});
        const saved=await skillsCatalog.restore({id:restoreSkillId,value:await body(req)});sendEvent({type:'skills.updated',id:restoreSkillId});return json(res,200,saved);
      }
      const archiveSkillId=pathname.endsWith('/archive')?skillIdFromRequestPath(pathname.slice(0,-8)):null;
      if(archiveSkillId&&req.method==='POST'){
        if(req.headers['x-blackice-remote']==='1')return json(res,403,{error:'Edit skills in BLACKICE on this computer.'});
        const saved=await skillsCatalog.archive({id:archiveSkillId,value:await body(req)});sendEvent({type:'skills.updated',id:archiveSkillId});return json(res,200,saved);
      }
      const unarchiveSkillId=pathname.endsWith('/unarchive')?skillIdFromRequestPath(pathname.slice(0,-10)):null;
      if(unarchiveSkillId&&req.method==='POST'){
        if(req.headers['x-blackice-remote']==='1')return json(res,403,{error:'Edit skills in BLACKICE on this computer.'});
        const saved=await skillsCatalog.unarchive({id:unarchiveSkillId,value:await body(req)});sendEvent({type:'skills.updated',id:unarchiveSkillId});return json(res,200,saved);
      }
      const promoteSkillId=pathname.endsWith('/promote')?skillIdFromRequestPath(pathname.slice(0,-8)):null;
      if(promoteSkillId&&req.method==='POST'){
        if(req.headers['x-blackice-remote']==='1')return json(res,403,{error:'Edit skills in BLACKICE on this computer.'});
        const saved=await skillsCatalog.promote({id:promoteSkillId,value:await body(req)});sendEvent({type:'skills.updated',id:promoteSkillId});return json(res,200,saved);
      }
      const skillId=skillIdFromRequestPath(pathname);
      if(skillId&&req.method==='DELETE'){
        if(req.headers['x-blackice-remote']==='1')return json(res,403,{error:'Edit skills in BLACKICE on this computer.'});
        const deleted=await skillsCatalog.delete({id:skillId,value:await body(req)});sendEvent({type:'skills.updated',id:skillId});return json(res,200,deleted);
      }
      if(skillId&&req.method==='POST'){
        if(req.headers['x-blackice-remote']==='1')return json(res,403,{error:'Edit skills in BLACKICE on this computer.'});
        const saved=await skillsCatalog.save({id:skillId,value:await body(req)});sendEvent({type:'skills.updated',id:skillId});return json(res,200,saved);
      }
      if(skillId&&req.method==='GET'){
        const query=new URL(req.url,`http://${host}`).searchParams;
        return json(res,200,await skillsCatalog.detail({id:skillId,cwd:query.get('cwd')||undefined}));
      }
      if(pathname==='/api/file-patches'&&req.method==='GET'){const query=new URL(req.url,`http://${host}`).searchParams;return json(res,200,await engine.filePatches.list({...(query.get('cwd')?{cwd:query.get('cwd')}:{}),...(query.get('runId')?{runId:query.get('runId')}:{}),...(query.has('q')?{q:query.get('q')}:{}),...(query.has('action')?{action:query.get('action')}:{}),...(query.has('source')?{source:query.get('source')}:{}),...(query.has('status')?{status:query.get('status')}:{}),...(query.get('undoable')==='true'?{undoable:true}:{}),...(query.has('order')?{order:query.get('order')}:{}),...(query.has('offset')?{offset:Number(query.get('offset'))}:{}),...(query.has('limit')?{limit:Number(query.get('limit'))}:{})}));}
      const filePatchMatch=pathname.match(/^\/api\/file-patches\/([a-zA-Z0-9_-]+)(?:\/(undo))?$/);
      if(filePatchMatch&&req.method==='GET'&&!filePatchMatch[2])return json(res,200,await engine.filePatches.get(filePatchMatch[1]));
      if(filePatchMatch&&req.method==='POST'&&filePatchMatch[2]){await body(req);const pending=engine.filePatches.undo(filePatchMatch[1],{source:'user'});fileMutations.add(pending);try{const value=await pending;sendEvent({type:'workspace.patch',data:value,at:new Date().toISOString()});return json(res,200,value);}finally{fileMutations.delete(pending);}}
      if (pathname === '/api/desktop/status' && req.method === 'GET') return json(res, 200, desktop.status());
      if (['/api/desktop/attach', '/api/desktop/frame', '/api/desktop/windows'].includes(pathname)) return json(res, 410, { code: 'DESKTOP_RETIRED', error: DESKTOP_RETIRED_MESSAGE, actionDispatched: false });
      if (pathname === '/api/desktop/detach' && req.method === 'POST') { await body(req); await desktop.setEnabled(false); return json(res, 200, desktop.status()); }
      if (pathname === '/api/shutdown' && req.method === 'POST' && server.listenerCount('relay.shutdown')) {
        await body(req); json(res, 200, { ok: true }); setImmediate(() => server.emit('relay.shutdown')); return;
      }
      if (pathname === '/api/runtime/settings/model-provider-visibility' && req.method === 'POST') {
        const value = await body(req);
        if (!value || Array.isArray(value) || Object.keys(value).length !== 2) return json(res, 400, { error: 'Supply providerId and hidden.' });
        const saved = await runtimeSettings.setProviderHidden(value.providerId, value.hidden);
        runtimeUpdate();
        return json(res, 200, saved);
      }
      if (pathname === '/api/runtime/settings/prompt-gateway' && req.method === 'POST') {
        const value = await body(req);
        if (!value || Array.isArray(value) || typeof value.providerId !== 'string' || typeof value.enabled !== 'boolean') {
          return json(res, 400, { error: 'Supply providerId and enabled.' });
        }
        if (value.enabled === true && value.acknowledgedRisk !== true) {
          return json(res, 400, { error: 'Explicit risk confirmation (acknowledgedRisk: true) is required before enabling Prompt Gateway.' });
        }
        const saved = await runtimeSettings.setPromptGateway(value.providerId, value.enabled);
        runtimeUpdate();
        return json(res, 200, saved);
      }
      if (pathname === '/api/runtime/settings/prompt-gateway/config' && req.method === 'POST') {
        const value = await body(req);
        if (!value || Array.isArray(value) || typeof value.providerId !== 'string' || (!Object.hasOwn(value, 'config') || (value.config !== null && (typeof value.config !== 'object' || Array.isArray(value.config))))) {
          return json(res, 400, { error: 'Supply providerId and config object (or null to reset).' });
        }
        const saved = await runtimeSettings.setPromptGatewayConfig(value.providerId, value.config);
        runtimeUpdate();
        return json(res, 200, saved);
      }
      if (pathname === '/api/runtime/settings/prompt-gateway/default-config' && req.method === 'POST') {
        const value = await body(req);
        if (!value || Array.isArray(value) || (!Object.hasOwn(value, 'config') || (value.config !== null && (typeof value.config !== 'object' || Array.isArray(value.config))))) {
          return json(res, 400, { error: 'Supply a config object (or null to clear the global default).' });
        }
        const saved = await runtimeSettings.setPromptGatewayDefaultConfig(value.config);
        runtimeUpdate();
        return json(res, 200, saved);
      }
      if (pathname === '/api/runtime/settings/prompt-gateway/presets' && req.method === 'POST') {
        const value = await body(req);
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
          return json(res, 400, { error: 'Supply a custom preset object with label and cfg.' });
        }
        const saved = await runtimeSettings.savePromptGatewayCustomPreset(value);
        runtimeUpdate();
        return json(res, 200, saved);
      }
      const presetDeleteMatch = pathname.match(/^\/api\/runtime\/settings\/prompt-gateway\/presets\/([a-zA-Z0-9_-]{1,64})$/);
      if (presetDeleteMatch && req.method === 'DELETE') {
        const saved = await runtimeSettings.deletePromptGatewayCustomPreset(presetDeleteMatch[1]);
        runtimeUpdate();
        return json(res, 200, saved);
      }
      if (pathname === '/api/runtime/working-folder' && req.method === 'POST') {
        const value=await body(req);
        const cwd=typeof value?.cwd==='string'?value.cwd.trim():'';
        if(!path.isAbsolute(cwd))return json(res,400,{error:'Enter the full path to an existing working folder.'});
        try {
          if((await fs.stat(cwd)).isDirectory())return json(res,200,{cwd:path.resolve(cwd)});
        } catch {}
        return json(res,400,{error:'Choose an existing, accessible working folder.'});
      }
      if (pathname === '/api/runtime/settings' && req.method === 'GET') return json(res, 200, runtimeSettings.get());
      if (pathname === '/api/runtime/settings' && req.method === 'POST') return json(res, 200, await runtimeSettings.update(await body(req)));
      if (pathname === '/api/runtime/reconnect' && req.method === 'POST') {
        await body(req);
        await runtime.start({connectCodex:true});
        runtimeUpdate();
        // A saved explicit queue can be waiting after the initial connection
        // failed. Its existing pause, capacity and intent rules own admission.
        inbox.kick();
        return json(res, 200, status(req));
      }
      const exportMatch = pathname.match(/^\/api\/conversations\/([a-zA-Z0-9_-]+)\/export$/);
      if (exportMatch && req.method === 'GET') {
        const file = await conversations.export(exportMatch[1], {format:new URL(req.url,`http://${host}`).searchParams.get('format') || 'json',attachments});
        res.writeHead(200, {'Content-Type':file.contentType,'Content-Disposition':`attachment; filename="${file.filename.replace(/[^a-zA-Z0-9._-]/g,'_')}"`,'Cache-Control':'no-store'});
        return res.end(file.body);
      }
      if (pathname === '/api/events' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
        res.write(`data: ${JSON.stringify({ type: 'runtime.status', data: status(req), at: new Date().toISOString() })}\n\n`);
        clients.add(res); res.on('close', () => clients.delete(res)); return;
      }
      if (pathname === '/api/workflows' && req.method === 'GET') {
        const view=new URL(req.url,`http://${host}`).searchParams.get('view');
        return json(res,200,view==='index'?engine.listWorkflowSummaries():engine.listWorkflows());
      }
      if (pathname === '/api/workflows' && req.method === 'POST') return json(res, 200, await engine.saveWorkflow(await body(req)));
      const workflowMatch = pathname.match(/^\/api\/workflows\/([a-zA-Z0-9_-]+)$/);
      if (workflowMatch && req.method === 'GET') { const w = engine.getWorkflow(workflowMatch[1]); return json(res, w ? 200 : 404, w || { error: 'Workflow not found.' }); }
      if (workflowMatch && req.method === 'DELETE') { await body(req); await engine.deleteWorkflow(workflowMatch[1]); return json(res, 200, { ok: true }); }
      if (pathname === '/api/runs' && req.method === 'GET') {
        // The bounded catalog keeps the chat list cheap on a long profile.
        // The complete turn is still readable from the single-run read.
        const catalog = new URL(req.url, 'http://'+host).searchParams.get('catalog') === '1';
        return json(res, 200, catalog ? engine.runCatalog() : engine.listRuns());
      }
      if (pathname === '/api/runs' && req.method === 'POST') { const value=await body(req,Infinity);assertExecutablePlanningMode(value?.planningExecutionMode);assertExecutablePlanningMode(value?.input?.planningExecutionMode);assertExecutablePlanningMode(value?.workflow?.settings?.planningExecutionMode);await recoverClientRequest(value);return json(res,201,engine.startRun(value)); }
      if(pathname==='/api/runs/stop-all'&&req.method==='POST'){
        await body(req);
        // Invoke every stop independently, even if one adapter throws synchronously.
        const pending=[],attempt=action=>{try{pending.push(Promise.resolve(action()));}catch(error){pending.push(Promise.reject(error));}};
        const restartCancellationRequested = options.desktopRestart?.cancelPending?.() === true;
        if (restartCancellationRequested) attempt(() => options.desktopRestart.waitForHandoff());
        attempt(()=>goals.pauseAll('All chats stopped.'));
        attempt(()=>inbox.pause('All chats stopped. Resume queued starts when ready.'));
        attempt(()=>operations.pause('All chats stopped.'));
        attempt(()=>pauseProjects('All work stopped. Resume the project when ready.'));
        let cancelled=0;
        for(const run of engine.activeRuns()){attempt(()=>engine.cancelRun(run.id));cancelled++;}
        attempt(()=>{cancelled+=engine.cancelCompactions?.()||0;});
        attempt(()=>browser.cancel());
        const results=await Promise.allSettled(pending),failures=results.filter(result=>result.status==='rejected').map(result=>String(result.reason?.message||result.reason));
        return json(res,failures.length?500:200,{cancelled,...(restartCancellationRequested?{restartCancellationRequested:true}:{}),...(failures.length?{error:'Some stop actions need attention.',details:failures}:{})});
      }
      if(pathname==='/api/execution-layers'){
        if(Object.hasOwn(req.headers,'x-blackice-remote')&&req.method!=='GET')
          return json(res,403,{error:'Edit execution layers locally in Runtime.'});
        // The historical instruction endpoint retains immutable per-run receipts.
        // The editor lists current delivery sources only, never historical copies.
        const definitions=await engine.executionLayerDefinitions();
        if(req.method==='GET')return json(res,200,executionLayers.list(definitions));
        if(req.method==='PUT'){
          const input=await body(req);
          const result=await mutateStorage(()=>executionLayers.save(input,definitions));
          sendEvent({type:'execution-layers.updated',data:{revision:result.revision,affected:result.affected},at:new Date().toISOString()});
          return json(res,200,result);
        }
        return json(res,405,{error:'Use GET or PUT.'});
      }
      if(pathname==='/api/tool-descriptions'){
        if(Object.hasOwn(req.headers,'x-blackice-remote')&&req.method!=='GET')
          return json(res,403,{error:'Edit tool descriptions locally in Runtime.'});
        const definitions=engine.nativeToolDefinitions?.()||[];
        if(req.method==='GET')return json(res,200,toolDescriptions.list(definitions));
        if(req.method==='PUT'){
          const value=await body(req);
          const updated=await mutateStorage(()=>toolDescriptions.save(value,definitions));
          sendEvent({type:'tool-descriptions.updated',data:{revision:updated.revision,name:value?.name},at:new Date().toISOString()});
          return json(res,200,updated);
        }
        return json(res,405,{error:'Use GET or PUT.'});
      }
      if(await handleInstructionSettingsHttp({req,res,pathname,store:instructionSettings,body,json,mutate:mutateStorage,onChange:data=>sendEvent({type:'instructions.updated',data,at:new Date().toISOString()})}))return;
      if(pathname==='/api/instructions'&&req.method==='GET'){
        const runs=conversations.list('active').slice(0,80).map(row=>{
          const id=row.lastRunId||row.runId||row.id,live=engine.runs.get(id);
          return{id,title:row.title||live?.workflowName||'Agent turn',createdAt:live?.createdAt||row.updatedAt||row.createdAt,
            status:live?.status||row.status,captured:live?Object.values(live.nodes||{}).some(node=>node?.instructionAudit?.version===1):null};
        });
        return json(res,200,{version:BLACKICE_CLIENT_INFO.version,
          core:await instructionSettings.read(),runs});
      }
      const debugTraceMatch = pathname.match(/^\/api\/runs\/([a-zA-Z0-9_-]+)\/debug-trace$/);
      if (debugTraceMatch && req.method === 'GET') {
        const runId = debugTraceMatch[1], run = await conversations.get(runId);
        if (run.debugTrace !== true) return json(res, 409, { error: 'Debug trace was not enabled for this run.' });
        const trace = await engine.debugTraceExport(runId);
        if (trace?.schema !== 'blackice.debug-trace.v1' || trace.runId !== runId || !Array.isArray(trace.records) || !Array.isArray(trace.artifacts) || !trace.coverage)
          return json(res, 409, { error: 'A matching debug trace is not available for this run.' });
        const lines = [
          { type: 'manifest', schema: trace.schema, runId, coverage: trace.coverage, recordCount: trace.records.length, artifactCount: trace.artifacts.length },
          ...trace.records.map(record => ({ type: 'event', runId, record })),
          ...trace.artifacts.map(artifact => ({ type: 'artifact', runId, artifact })),
        ];
        const content = lines.map(line => JSON.stringify(line)).join('\n') + '\n';
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8',
          'Content-Disposition': 'attachment; filename="blackice-debug-trace-' + runId + '.jsonl"', 'Cache-Control': 'no-store' });
        return res.end(content);
      }
      const instructionAuditMatch=pathname.match(/^\/api\/runs\/([a-zA-Z0-9_-]+)\/instructions$/);
      if(instructionAuditMatch&&req.method==='GET'){
        const run=await conversations.get(instructionAuditMatch[1]);
        const names=new Map((run.workflow?.nodes||[]).map(node=>[node.id,node.name||node.id]));
        return json(res,200,{runId:run.id,status:run.status,nodes:Object.entries(run.nodes||{}).map(([nodeId,node])=>({
          nodeId,name:names.get(nodeId)||nodeId,status:node.status,audit:node.instructionAudit||null
        }))});
      }
      const runMatch = pathname.match(/^\/api\/runs\/([a-zA-Z0-9_-]+)(\/(?:cancel|retry|continue|steer|compact))?$/);
      if (runMatch && req.method === 'GET' && !runMatch[2]) return json(res, 200, await conversations.get(runMatch[1]));
      if (runMatch?.[2] && req.method === 'POST') {
        const releaseGoalInput = goals.holdForUserInput(runMatch[1]);
        try {
        const value = await body(req,['/continue','/steer'].includes(runMatch[2])?Infinity:undefined);
        if(runMatch[2]==='/continue'){assertExecutablePlanningMode(value.planningExecutionMode);await recoverClientRequest(value);}
        if (runMatch[2] === '/compact') {const family=await conversations.family(runMatch[1]);return json(res,200,await engine.compactRun(runMatch[1],value,{historyRuns:family.runs}));}
        if(['/continue','/retry'].includes(runMatch[2])&&!engine.runs.has(runMatch[1]))engine.restoreArchivedRun(await conversations.get(runMatch[1]));
        if(runMatch[2]==='/retry'&&(await conversations.family(runMatch[1])).state!=='active')throw Error('Restore this conversation before retrying.');
        if (runMatch[2] === '/continue') {const family=await conversations.family(runMatch[1]);if(family.state!=='active')throw Error('Restore this conversation before replying.');const prior=engine.getRun(runMatch[1]).nodes[value.nodeId],threadModel=await runtime.savedThreadModel?.(prior?.threadId);return json(res, 201, engine.continueRun(runMatch[1], value,{historyRuns:family.runs,threadModel}));}
        if (runMatch[2] === '/steer') return json(res, 200, await engine.steerRun(runMatch[1], value));
        if (runMatch[2] === '/cancel') return json(res, 200, engine.cancelRun(runMatch[1]));
        return json(res, 201, engine.retryRun(runMatch[1], {historyRuns:(await conversations.family(runMatch[1])).runs,...(value.context !== undefined ? {context:value.context} : {}),...(value.planningMode !== undefined ? {planningMode:value.planningMode} : {}),...(value.planningExecutionMode !== undefined ? {planningExecutionMode:assertExecutablePlanningMode(value.planningExecutionMode)} : {})}));
        } finally { releaseGoalInput(); }
      }
      if (pathname.startsWith('/api/')) return json(res, 404, { error: 'Endpoint not found.' });
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Method not allowed.' });
      if (['/legacy', '/legacy/', '/legacy/index.html'].includes(pathname)) {
        res.writeHead(302, { 'Location': '/', 'Cache-Control': 'no-store' });
        return res.end();
      }
      const files = Object.fromEntries(['coordination-navigation.mjs','coordination-navigation.css','gui-resilience.js','gui-resilience.css','browser-credentials-ui.mjs','browser-credentials.css','chatgpt-connector-ui.mjs','chatgpt-connector.css','model-routes.mjs','clipboard.mjs','email-oauth-ui.mjs','planning-awareness.mjs','planning-workspace-ui.mjs','planning-workspace-model.mjs','planning-browser-model.mjs','planning-user-agency.mjs','user-cost-decision.mjs','planning-program-xml.mjs','task-viability-model.mjs','response-cycle-model.mjs','planning-workspace.css','remote-access-ui.mjs','remote-access.css','icon-symbols.mjs','task-plan-map.mjs','planning-mode.mjs','planning-ontology.mjs','planning-module-policy.mjs','assets/blackice-field.svg','assets/blackice-depth.png','assets/blackice-wordmark.svg','workspace-integrations.mjs','email-ui.mjs', 'email-reader.mjs','email.css','task-plan-model.mjs','task-plan-ui.mjs','task-plan.css','task-method-ui.mjs','task-method.css','blackice-material.css','conversation-layout.css','blackice-information.css','blackice-experience.css','process-model.mjs','process-ui.mjs','assets/blackice-sheet.svg','assets/blackice-slab.svg','application-session-ui.mjs','application-session-model.mjs','application-session.css','project-view-model.mjs','operations-view-model.mjs','workflow-map.mjs','workflow-map.css','projects-ui.mjs','projects.css','tool-outcomes-model.mjs','response-defaults.mjs','repeat-task-model.mjs','task-title.mjs','prompt-template-model.mjs','prompts-ui.mjs','prompts.css','reasoning-model.mjs','service-tier-model.mjs','provider-catalog.mjs','provider-output-settings.mjs','model-browser.mjs','connection-models.mjs','connections.css','draft-store.mjs','svg-preview.mjs','api-client.mjs','run-index-client.mjs','run-index-model.mjs','run-index-worker.mjs','renderer-scheduler.mjs','artifact-ui.mjs','conversation-attention.mjs','conversation-search.mjs','index.html','app.js','editor-model.mjs','mission-ui.mjs','mission-model.mjs','connections-ui.mjs','browser-ui.mjs','browser-address.mjs','browser-tree-model.mjs','browser-tree.css','identity-ui.mjs','identity.css','context-ui.mjs','context.css','agent-workspace.css','styles.css','brand.css','ux.css','relay-surface.css','agentdesk-noir.css','blackice-components.css','blackice-type.css','file-patches.css','file-patches-ui.mjs','sidebar.css','sidebar-model.mjs','conversation-bulk-model.mjs','conversation-bulk.css','model-picker.css','model-picker.mjs','workspace.css','attachments-ui.mjs','attachments.css','inbox-ui.mjs','inbox.css','task-state-ui.mjs','task-state.css','conversation-model.mjs','composer-helpers.mjs','run-state-model.mjs','conversation.css','observe-stream.mjs','observe-ui.mjs','observe-model.mjs','observe.css','swarm-model.mjs','schedule-model.mjs','conversation-menu.mjs','advanced-ui.mjs','advanced.css','modes.css','configure-ui.mjs','configure.css','assets/fonts/Oxanium-Variable.ttf','assets/fonts/IBMPlexMono-Regular.ttf','assets/fonts/IBMPlexMono-Medium.ttf','assets/fonts/ShareTechMono-Regular.ttf','assets/blackice-panel-ice.svg','assets/blackice-control-ice.svg','assets/relay-mark.svg','assets/agentdesk-noir-city.svg','assets/relay-field.svg','assets/identity.svg','assets/context.svg','assets/connections.svg'].map(file => [`/${file}`, file])); files['/'] = 'next/index.html'; files['/index.html'] = 'next/index.html';
      files['/scheduled-history-order.mjs'] = 'scheduled-history-order.mjs';
      files['/idle-interruptions-ui.mjs'] = 'idle-interruptions-ui.mjs';
      files['/owner-recovery-ui.mjs'] = 'owner-recovery-ui.mjs';
      files['/owner-recovery.css'] = 'owner-recovery.css';
      for (const file of ['planning-contract-view.mjs', 'planning-contract-ui.mjs', 'planning-contract-model.mjs', 'planning-contract-cycle-model.mjs']) files[`/${file}`] = file;
      // The current interface is the only served app shell.
      // Explicit file registration retains the static path boundary.
      files['/assets/blackice-dark-ice.png'] = 'assets/blackice-dark-ice.png';
      files['/assets/blackice-v2-mark.svg'] = 'assets/blackice-v2-mark.svg';
      files['/visual-layout.mjs'] = 'visual-layout.mjs';
      files['/visual-label-layout.mjs'] = 'visual-label-layout.mjs';
      files['/visual-edits.mjs'] = 'visual-edits.mjs';
      files['/visual-document.mjs'] = 'visual-document.mjs';
      files['/visual-document-svg.mjs'] = 'visual-document-svg.mjs';
      files['/draw-prompt-templates.mjs'] = 'draw-prompt-templates.mjs';
      files['/visual-paint.mjs'] = 'visual-paint.mjs';
      files['/token-usage.mjs'] = 'token-usage.mjs';
      files['/provider-availability.mjs'] = 'provider-availability.mjs';
      files['/chat-turn-defaults.mjs'] = 'chat-turn-defaults.mjs';
      const nextFiles = ['schedule-folders.css','visuals.css','index.html','base.css','chat.css','chat-management.css','brand.css','work-visual.css','intelligence-planning.css','intelligence-map.css','controls.css','layout-fixes.css','planning-ontology.css','planning-browser.css','planning-current.css','guard.js','app.mjs',
        'core/api.mjs','core/workspace-navigation.mjs','core/dom.mjs','core/events.mjs','core/model-picker.mjs','core/context-controls.mjs','model-picker.css',
        'chat/chat.mjs','chat/folders.mjs','chat/visuals.mjs','chat/chat-analysis.mjs','chat/model.mjs','chat/model-context-options.mjs','chat/render.mjs','chat/svg-previews.mjs','chat/send.mjs','chat/goals.mjs','chat/planning-timeline.mjs',
        'chat/activity-inspector.mjs','chat/turn-receipts-inspector.mjs','chat/action-directory.mjs','chat/effort-selection.mjs','chat/options-model.mjs','chat/artifacts.mjs','parity.css',
        'chat/reader-model.mjs','chat/reader-worker.mjs','chat/reader-client.mjs','chat/tool-failure.mjs','chat/browser-failure-diagnostic.mjs',
        'chat/prompt-templates.mjs',
        // Native hosting UI assets are registered at the public root below.
        'workspaces/planning.mjs','workspaces/planning-browser.mjs','workspaces/planning-current.mjs','workspaces/planning-current-model.mjs','workspaces/response-cycle-ui.mjs','workspaces/tradecraft-timeline.mjs','workspaces/planning-visual.mjs','workspaces/intelligence-planning-model.mjs','workspaces/intelligence-planning-ui.mjs','workspaces/intelligence-map-model.mjs','workspaces/intelligence-map-ui.mjs','workspaces/tasks.mjs','workspaces/schedule-history.mjs','workspaces/schedule-folders.mjs','workspaces/schedule-inspection-model.mjs','workspaces/tasks-visual-model.mjs','workspaces/task-lifecycle.mjs','workspaces/workflow-execution.mjs',
        'workspaces/workflow-editor.mjs','workspaces/workflow-edit-model.mjs',
        'workspaces/workflow-overview-model.mjs','workspaces/workflow-canvas-model.mjs','workspaces/workflow-canvas.mjs','workspaces/workflow-graph-author.mjs',
        'workspaces/workflow-graph-edit.mjs','workspaces/browser-folders.mjs','workspaces/browser-model.mjs','workspaces/browser-ownership-ui.mjs','workspaces/browser-usage-ui.mjs','workspaces/browser-scoped-cleanup-ui.mjs','workspaces/browser-native.mjs','workspaces/browser-native-prompt.mjs','workspaces/browser-personal.mjs',
        'browser.css','skills.css','runtime.css','workspaces/runtime.mjs','core/folder-tree.mjs',
        'workspaces/browser.mjs','workspaces/activity.mjs','workspaces/activity-overview.mjs','workspaces/activity-model.mjs','activity.css','workspaces/settings.mjs','workspaces/instruction-audit.mjs','instruction-audit.css','workspaces/settings-passwords.mjs','workspaces/settings-storage.mjs','workspaces/settings-context-cleanup.mjs','workspaces/settings-gemini-connector.mjs','workspaces/settings-claude-connector.mjs','workspaces/settings-mcp-apps.mjs','workspaces/settings-restart.mjs',
        'settings.css','settings-passwords.css','settings-identity.css','settings-providers.css',
        'workspaces/settings-identity.mjs','workspaces/applications.mjs','workspaces/settings-subscriptions.mjs','workspaces/settings-prompt-gateway.mjs','workspaces/prompt-gateway-ui.mjs','workspaces/settings-local-models.mjs','workspaces/settings-remote-gpu.mjs','workspaces/llama-launch-settings.mjs','workspaces/settings-providers.mjs','workspaces/settings-github.mjs','workspaces/native-write-recovery.mjs',
        'workspaces/settings-remote-access.mjs','workspaces/settings-file-changes.mjs',
        'workspaces/settings-diagnostics.mjs','workspaces/analysis.mjs','analysis.css','workspaces/draw.mjs','draw.css'];
      for (const file of nextFiles) files['/next/' + file] = 'next/' + file;
      files['/next'] = 'next/index.html'; files['/next/'] = 'next/index.html';
      files['/browser-personal-address.mjs'] = 'browser-personal-address.mjs';
      files['/native-apps-ui.mjs'] = 'native-apps-ui.mjs';
      files['/native-apps.css'] = 'native-apps.css';
      if (pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
      if (!files[pathname]) return json(res, 404, { error: 'Page not found.' });
      const content = await fs.readFile(path.join(APP_DIR, 'public', files[pathname]));
      if (files[pathname] === 'index.html' || files[pathname] === 'next/index.html') res.setHeader('Set-Cookie', `${cookieName}=${session}; HttpOnly; SameSite=Strict; Path=/`);
      res.writeHead(200, { 'Content-Type': MIME[path.extname(files[pathname])], 'Cache-Control': 'no-store' });
      res.end(req.method === 'HEAD' ? undefined : content);
    } catch (error) {
      if (pathname.startsWith('/api/desktop/restart')) {
        void diagnostics.recordError('desktop', 'restart_failed', error);
        if (!res.headersSent) return json(res, error.status || 400, { error: error.message, code: typeof error.code === 'string' && /^DESKTOP_RESTART_[A-Z_]+$/.test(error.code) ? error.code : 'DESKTOP_RESTART_PREPARE_FAILED' });
        return res.end();
      }
      if (pathname.startsWith('/api/browser-credentials')) {
        void diagnostics.recordError('credentials', 'request_failed', new Error('A password-manager operation could not complete.'));
        const code = typeof error.code === 'string' && /^CREDENTIAL_[A-Z_]+$/.test(error.code) ? error.code : 'CREDENTIAL_OPERATION_FAILED';
        if (!res.headersSent) return json(res, error.status || 400, { error: 'The password-manager operation could not complete. Refresh its status before retrying.', code });
        return res.end();
      }
      void diagnostics.recordError('server','request_failed',error);
      // The registration form needs an explicit conflict receipt to offer a
      // deliberate reload. Do not expose arbitrary internal/provider codes.
      const emailRegistrationConflict = error.status === 409 && error.code === 'EMAIL_OAUTH_REVISION_CONFLICT' && ['/api/email/oauth/config', '/api/email/oauth/begin'].includes(pathname);
      const emailDeliveryError = /^\/api\/email\/(?:compose|send|deliveries(?:\/[a-zA-Z0-9_-]+)?)$/.test(pathname) && typeof error.code === 'string' && /^[A-Z0-9_]{1,100}$/.test(error.code);
      const scheduleReadinessError = /^\/api\/operations\/deployments(?:\/[A-Za-z0-9_-]+(?:\/(?:readiness|trigger))?)?$/.test(pathname) && /^TASK_VIABILITY_[A-Z_]+$/.test(error.code || '');
      const planningRetirementError = ['PLANNING_CYCLE_RETIRED', 'PLANNING_EXECUTION_MODE_RETIRED'].includes(error.code);
      const cronError = (pathname.startsWith('/hooks/') || pathname === '/api/operations' || pathname.startsWith('/api/operations/')) && ['CRONJOBS_RETIRED', 'CRON_HISTORY_UNAVAILABLE'].includes(error.code);
      const swarmError = pathname.startsWith('/api/swarm') && /^SWARM_[A-Z_]+$/.test(error.code || '');
      if (!res.headersSent) json(res, error.status || (/not found/i.test(error.message) ? 404 : 400), { error: error.message, ...(emailRegistrationConflict ? { code: 'EMAIL_OAUTH_REVISION_CONFLICT' } : emailDeliveryError || scheduleReadinessError || planningRetirementError || cronError || swarmError || pathname === '/api/chatgpt-connector/prepare' && error.code === 'REMOTE_TAILSCALE_MISSING' ? { code: error.code } : {}), ...(cronError && error.actionDispatched === false ? { actionDispatched: false } : {}), ...(swarmError && Number.isSafeInteger(error.currentRevision) ? { currentRevision: error.currentRevision } : {}) });
      else res.end();
    }
  });
  server.requestTimeout = 30000;
  server.headersTimeout = 15000;
  const heartbeat = setInterval(() => { for (const res of clients) if(!writeEventStream(res,': heartbeat\n\n'))clients.delete(res); }, 15000);
  heartbeat.unref();
  return {
    server, engine, goals, ownerRecovery, runtime, runtimeSettings, desktop, prompts, browser,browserProfiles,browserCredentials,browserCredentialMirror,browserCredentialDestinations,applicationWorkspace,nativeWindows, identity, connections, toolConnections, tasks, planningOrganization, planningBrowser, planningBrowserRuntime, responseCycle, attachments, email, emailOAuth, emailClient, inbox, conversations, operations,projects,capabilities,liveEdits,diagnostics,supportSnapshot,beginMaintenance,endMaintenance,assertRestartReady,assertRestartPrepared,beginRestart,endRestart,remoteAccess,remoteAgentApi,chatGPTConnector,chatGPTOAuth,directExecution,chatGPTPlanning,connectorSetup,
    async listen({ waitForRemote = true } = {}) {
      if (typeof waitForRemote !== 'boolean') throw new TypeError('Choose whether to wait for remote startup.');
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
      boundPort = server.address().port;
      diagnostics.startupTrace?.mark('http-listening');
      remoteStartup = remoteAccess ? startupPhase(diagnostics, 'remote-route', () => remoteAccess.attach({ origin: `http://127.0.0.1:${boundPort}`, sessionCookie: `relay_session_${boundPort}=${session}` })) : Promise.resolve();
      // The desktop can open its local workspace while the saved HTTPS route
      // reconnects. RemoteAccessManager continues to own admission and cleanup.
      if (waitForRemote) await remoteStartup;
      else void remoteStartup.catch(() => {});
      await diagnostics.record({component:'server',event:'ready'});
      // Listening is independent of provider startup so connection errors are visible in the UI.
      Promise.resolve().then(() => runtime.start()).then(() => {
        if (!runtime.codex?.status?.().connected && runtime.cachedCodexCatalog?.models?.length > 0 && typeof runtime.codex?.start === 'function') {
          void Promise.resolve().then(() => runtime.codex.start()).then(() => {
            runtime.persistCodexCatalog?.();
            runtimeUpdate();
          }).catch(() => {});
        }
        return inbox.kick();
      }).finally(() => {
        providerStartupPending=false;
        goals.start();
        operations.kick?.();
        runtimeUpdate();
      }).catch(error => { void diagnostics.recordError('runtime','runtime_failed',error);console.error('Agent connection failed; see support diagnostics.'); });
      return `http://127.0.0.1:${boundPort}`;
    },
    async close() {
      if (closePromise) return closePromise;
      closePromise = (async () => {
        clearInterval(heartbeat);
        ownerRecovery.close();
        offPlanningAwareness?.();
        let firstError;
        const { cleanup, settleStragglers } = createShutdownSteps({ diagnostics, onError: error => { firstError ||= error; } });
        // Admitted startup responses still read connector services after the
        // Windows helper settles. Wait for every response, including failures,
        // before teardown; other mutations retain their cancellation order.
        await Promise.allSettled([...connectorStartupResponses]);
       await cleanup(() => connectorSetup.close());
        // Setup close cancels probes; admitted responses still need their connector snapshot.
        await Promise.allSettled([...connectorSetupResponses]);
        await cleanup(() => remoteAccess?.close());
        await cleanup(() => remoteStartup?.catch(() => {}));
        remoteAgentApi.close();
        await cleanup(() => chatGPTConnector.close());
        await cleanup(()=>Promise.all([...observers.keys()].map(id=>stopObserving(id,'Relay is closing.'))));
        await cleanup(()=>liveEdits.close());
        await cleanup(() => goals.close());
        await cleanup(() => methods.close());
        await cleanup(() => projects.close());
        await cleanup(() => capabilities.close());
        await cleanup(() => operations.close());
        await cleanup(() => inbox.close());
        await cleanup(() => desktop.setEnabled(false));
        await cleanup(() => browser.cancel());
        await cleanup(() => signedIntegration?.close());
        await cleanup(() => planningDiagnostics?.close());
        await cleanup(() => planningBrowserRuntime.close());
        await cleanup(() => engine.close());
        await cleanup(() => nativeWindows?.close());
        await cleanup(() => applicationWorkspace.close());
        await cleanup(() => conversations.close({ trace: (step, durationMs, count) => { void Promise.resolve(diagnostics?.record({ component: 'server', event: 'shutdown_step', level: 'info', step, outcome: 'finished', durationMs, count })).catch(() => {}); } }));
        await cleanup(() => Promise.all([...fileMutations]));
        // Await optional copy refreshes for orderly disposal without making a
        // failed sync a failure of BLACKICE's core shutdown.
        await Promise.allSettled([...credentialCopyRefreshes]);
        await cleanup(() => planningOrganization.close());
        await cleanup(() => responseCycle?.close?.());
        await cleanup(() => planningBrowser.close());
        await cleanup(() => runtimeSettings.close());
        await cleanup(() => prompts.close());
        await cleanup(() => skillFolders.close());
        await cleanup(() => skillsCatalog.close());
        await cleanup(() => email?.close?.());
        await cleanup(() => emailOAuth?.close?.());
        await cleanup(() => emailClient?.close?.());
        await cleanup(() => browserCredentialMirror.close());
        await cleanup(() => browserCredentialDestinations.close());
        await cleanup(() => browserCredentials.close());
        await cleanup(() => browserImport.close());
        await cleanup(() => browserProfiles.close());
        await cleanup(() => toolConnections.close());
        await cleanup(() => connections.close());
        await cleanup(() => identity.close());
        await cleanup(() => instructionSettings.close());
        await cleanup(() => tasks.close());
        await cleanup(() => attachments.close());
        await cleanup(() => browser.close());
        await cleanup(() => localModelProfile.close());
        // Stopped before the provider store closes; a runtime left running keeps billing.
        await cleanup(() => remoteGpu.close?.());
        await cleanup(() => runtime.close?.());
        await cleanup(() => localModels.close?.());
        for (const res of clients) await cleanup(() => res.end());
        clients.clear();
        await cleanup(() => server.closeAllConnections());
        if (server.listening) await cleanup(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
        await settleStragglers();
        await diagnostics.record({component:'server',event:firstError?'stop_failed':'stopped',...(firstError?{level:'error',code:firstError.code}:{})});
        if(!options.diagnostics)await diagnostics.close();
        if (firstError) throw firstError;
      })();
      return closePromise;
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  let app;
  try {
    app = await createHarnessServer();
    const url = await app.listen();
    await fs.writeFile(path.join(APP_DIR, 'data', 'server.pid'), String(process.pid));
    console.log(`Relay is running at ${url}\nWorkspace: ${(app.runtime.status()).cwd || process.env.RELAY_WORKSPACE || path.join(APP_DIR, 'workspace')}\nPress Ctrl+C to stop.`);
    const shutdown = async () => { await app.close(); await fs.rm(path.join(APP_DIR, 'data', 'server.pid'), { force: true }); process.exit(0); };
    process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
    app.server.on('relay.shutdown', shutdown);
  } catch (error) { console.error("Relay could not start. Inspect local profile recovery and support diagnostics."); await app?.diagnostics.recordError("server","start_failed",error);await app?.close(); process.exitCode = 1; }
}
