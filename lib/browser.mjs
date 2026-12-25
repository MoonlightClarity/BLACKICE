import { closestShapeAdvice } from './tool-schema-lookup.mjs';
import {browserFilterGuidance} from './browser-filter-guidance.mjs';
import {applicationLedgerNotices} from './goal-application-history.mjs';
import {agentTabs,agentActiveTab,ownsTab,browserOwnerKey,containedTab} from './browser-tab-selection.mjs';
import {validateTabMark,tabMarkChange,assertTabNotInUse} from './browser-in-use.mjs';
import {normalizeBrowserFillRequest} from './browser-operation-arguments.mjs';
import { browserPdfCursor, browserLocatorSchema, validateBrowserFillRequest, validateBrowserActionArguments, browserActionInputSchema, BROWSER_RECORDING_OPERATIONS, browserRecordingFields, BROWSER_VISION_OPERATIONS, browserVisionFields, BROWSER_DEPENDENT_ACTIONS, validateBrowserObservationLifecycle, browserWheelScroll, validateBrowserWheelScroll } from './browser-action-contract.mjs';
import { resolveBrowserActionContext, registerBrowserActionCorrection, correctedBrowserCallRecovery } from './browser-action-context.mjs';
import { projectBrowserFailureDiagnostic } from './browser-reference-diagnostic.mjs';
import { createBrowserRecoveryBinding, assertBrowserRecoveryBinding } from './browser-recovery-binding.mjs';
import { normalizeOperationalReceiptBinding } from './operational-receipts.mjs';
import {receiptBindingsForCriterion} from '../public/planning-contract-model.mjs';
import { EventEmitter } from 'node:events';
import {randomUUID} from 'node:crypto';
import { describeHostOperation, normalizeHostOperationResult, browserReceiptBindingKey } from './operation-descriptors.mjs';
import { ownershipAction, ownershipChange } from './browser-ownership.mjs';
import { sameBrowserOwner, conversationBrowserNode, browserConversationLookup, browserConversationStatus } from './browser-conversations.mjs';
import { browserCleanupScope, scopedBrowserTabs, browserCleanupPreview, browserCleanupSelection } from './browser-scoped-cleanup.mjs';
import { normalizeBrowserAddress } from '../public/browser-address.mjs';
import { providerKeyTarget } from './provider-key-contract.mjs';
import { browserPageCleanupEligible, NATIVE_BROWSER_CLEANUP_PROTOCOL } from './browser-cleanup-policy.mjs';

import { describeBrowserActionContract } from './browser-action-contract.mjs';

export const BROWSER_ACTIONS = ['describe','handoff','recording','vision','tab_mark','collection_create','collection_rename','collection_move','collection_remove','tab_collect','take_ownership', 'transfer_ownership', 'diagnostics', 'debug_reset', 'stop', 'tabs', 'password_manager', 'open', 'navigate', 'snapshot', 'read', 'click', 'hover', 'fill', 'type', 'select', 'press', 'scroll', 'wait', 'screenshot', 'upload', 'interaction', 'downloads', 'back', 'forward', 'reload', 'close', 'folder_create', 'folder_rename', 'folder_close', 'tab_move', 'tab_select', 'suspend', 'protection'];
// Private host proof: only synchronous field validation before queue admission
// can preserve an unused observation. Driver error codes do not establish this.
const browserFieldValidationRejections = new WeakSet();
// Only a fulfilled driver result can prove completed input. Keep that proof
// private when later observation/projection fails; raw page data must not escape.
const browserCompletedResults = new WeakMap();
const browserOutcomeCode = (value, fallback) =>
  typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,119}$/.test(value) ? value : fallback;
function browserCompletionFacts(result, action) {
  const facts = {};
  for (const key of ['actionDispatched','inputDispatched'])
    if (typeof result?.[key] === 'boolean') facts[key] = result[key];
  const openedTabId = action === 'open' ? result?.tabId : result?.openedTabId;
  if (typeof openedTabId === 'string' && openedTabId.length > 0 && openedTabId.length <= 200) {
    facts.openedTabId = openedTabId;
    facts.actionDispatched = true;
  }
  if (result?.success === false) {
    facts.success = false;
    facts.code = browserOutcomeCode(result.code, 'BROWSER_ACTION_FAILED');
    if (result.fieldValueState === 'different') facts.fieldValueState = 'different';
  }
  return facts;
}
export function preserveBrowserCompletion(reason, result, action) {
  const facts = browserCompletionFacts(result, action);
  const error = reason && typeof reason === 'object' ? reason
    : Object.assign(new Error('The post-action browser observation could not be delivered.'), {code:'BROWSER_POST_ACTION_OBSERVATION_FAILED'});
  browserCompletedResults.set(error, facts);
  for (const key of ['actionDispatched','inputDispatched'])
    if (typeof facts[key] === 'boolean') error[key] = facts[key];
  return error;
}
const fail = (message, code = 'BROWSER_ERROR') => Object.assign(new Error(message), { code });
const aborted = () => Object.assign(fail('Browser action cancelled. Inspect the page before repeating an action.', 'ABORT_ERR'), { name: 'AbortError' });
const recovery = () => fail('An earlier browser action has not stopped. Wait for it to finish, or close Relay and check the page before retrying. Repeating it could duplicate the action.', 'BROWSER_RECOVERY_REQUIRED');
function bounded(work, timeoutMs, timeoutError) {
  let timer;
  const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(timeoutError()), timeoutMs); });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}
export function browserURL(value) {
  try { return normalizeBrowserAddress(value); }
  catch (cause) { throw fail(cause.message, 'BROWSER_VALIDATION'); }
}

export function validateBrowserPreview(args, source) {
  if (args.preview === undefined || args.action === 'vision') return false;
  if (args.preview !== true || source !== 'user' || args.action !== 'screenshot' || args.browser !== 'relay' || typeof args.tabId !== 'string' || !args.tabId || args.tabId.length > 200 || args.tabId.startsWith('firefox:') || typeof args.expectedDocumentId !== 'string' || !args.expectedDocumentId || args.expectedDocumentId.length > 200 || typeof args.expectedUrl !== 'string' || !args.expectedUrl || args.expectedUrl.length > 20000 || Object.keys(args).some(key => !['action', 'browser', 'tabId', 'expectedUrl', 'expectedDocumentId', 'preview'].includes(key))) throw Object.assign(fail('Preview capture requires the local human view and its exact observed contained document.', 'BROWSER_VALIDATION'), { actionDispatched: false });
  browserURL(args.expectedUrl); return true;
}

export {browserWheelScroll, validateBrowserWheelScroll};

export function validateBrowserUploadRequest(args) {
  const invalid = message => Object.assign(fail(message, 'BROWSER_VALIDATION'), { actionDispatched: false });
  if (!Array.isArray(args.paths) || !args.paths.length || args.paths.length > 10 || args.paths.some(value => typeof value !== 'string' || !value.trim()))
    throw invalid('Upload requires paths as an array of 1–10 nonempty absolute local file path strings, including one file: paths:[absolutePath].');
  const targets = [args.ref, args.chooserId].filter(value => value !== undefined);
  if (targets.length !== 1 || typeof targets[0] !== 'string' || !targets[0].trim()) throw invalid('Choose exactly one current file-input ref or pending chooserId, not both. A chooserId also requires its observed expectedUrl and expectedDocumentId.');
}

export { validateBrowserFillRequest };

export { normalizeBrowserFillRequest };

// Only the host may bind this context. Tool JSON never grants ownership.
export function browserOwner(value) {
  if (value == null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !['taskId', 'runId', 'nodeId', 'label', 'allowUserTabs', 'conversationId'].includes(key))) throw fail('Invalid host browser ownership context.', 'BROWSER_OWNER_INVALID');
  for (const key of ['taskId', 'runId', 'nodeId']) if (typeof value[key] !== 'string' || !value[key] || value[key].length > 200 || /[\u0000-\u001f\u007f]/.test(value[key])) throw fail('Invalid host browser ownership context.', 'BROWSER_OWNER_INVALID');
  if (value.conversationId !== undefined && value.conversationId !== value.taskId) throw fail('Invalid host conversation ownership context.', 'BROWSER_OWNER_INVALID');
  if (value.label !== undefined && (typeof value.label !== 'string' || !value.label.trim() || value.label.length > 200 || /[\u0000-\u001f\u007f]/.test(value.label))) throw fail('Invalid browser task folder name.', 'BROWSER_OWNER_INVALID');
  if (value.allowUserTabs !== undefined && typeof value.allowUserTabs !== 'boolean') throw fail('Invalid host browser ownership context.', 'BROWSER_OWNER_INVALID');
  return { taskId: value.taskId, runId: value.runId, nodeId: value.nodeId, ...(value.conversationId ? { conversationId: value.conversationId } : {}), ...(value.label ? { label: value.label.trim() } : {}), ...(value.allowUserTabs === true ? { allowUserTabs: true } : {}) };
}
export {browserOwnerKey} from './browser-tab-selection.mjs';
const ownershipError = () => Object.assign(fail('This tab belongs to another task or to the person. Open a page in this task’s browser folder.', 'BROWSER_TAB_OWNERSHIP'), { status: 409, actionDispatched: false });

export function browserCredentialTarget(value) {
  const fields = ['browser', 'tabId', 'credentialId', 'revision', 'origin', 'expectedUrl', 'expectedDocumentId', 'passwordRef', 'confirmationRef', 'usernameRef'];
  const invalid = () => fail('Choose a saved credential and fresh password-field refs on its exact HTTPS page.', 'BROWSER_CREDENTIAL_VALIDATION');
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !fields.includes(key)) || value.browser !== 'relay' || !Number.isSafeInteger(value.revision) || value.revision < 1) throw invalid();
  for (const [key, limit] of [['tabId', 200], ['credentialId', 200], ['origin', 2000], ['expectedUrl', 20000], ['expectedDocumentId', 200], ['passwordRef', 500], ['confirmationRef', 500], ['usernameRef', 500]]) {
    if (['confirmationRef', 'usernameRef'].includes(key) && value[key] === undefined) continue;
    if (typeof value[key] !== 'string' || !value[key] || value[key].length > limit || /[\u0000-\u001f\u007f]/.test(value[key])) throw invalid();
  }
  let origin, page;
  try { origin = new URL(value.origin); page = new URL(value.expectedUrl); } catch { throw invalid(); }
  if (origin.protocol !== 'https:' || origin.username || origin.password || value.origin !== origin.origin || page.protocol !== 'https:' || page.username || page.password || page.origin !== origin.origin) throw invalid();
  const refs = [value.passwordRef, value.confirmationRef, value.usernameRef].filter(Boolean);
  if (new Set(refs).size !== refs.length) throw invalid();
  return { ...value };
}

const reservedTabError = () => Object.assign(fail('This ChatGPT tab belongs to the person calling BLACKICE. Choose an ordinary contained browser tab for tool work.', 'BROWSER_HUMAN_CHAT_RESERVED'), { status: 409, actionDispatched: false });
// An explicit reserved target is rejected from trusted host metadata before
// action-specific validation. This never chooses an implicit active tab.
function explicitAgentTab(args, status) {
  const explicit = typeof args?.tabId === 'string' && Array.isArray(status?.tabs)
    ? status.tabs.find(tab => containedTab(tab) && tab.tabId === args.tabId) : null;
  if (explicit?.purpose === 'chat-mode') throw reservedTabError();
  return explicit;
}
// A page keeps its document line while its revision moves (an embedded frame loading, a same-address history update). Only the revision differs.
const sameDocumentLine = (a, b) => typeof a === 'string' && typeof b === 'string' && a.lastIndexOf(':') > 0 && a.slice(0, a.lastIndexOf(':')) === b.slice(0, b.lastIndexOf(':'));
const readsByUrl = args => (args?.action === 'read' || args?.action === 'snapshot') && Object.hasOwn(args, 'url');

function bindReadUrl(args, tabs, explicit, owner) {
  if (typeof args.url !== 'string' || !args.url.trim() || args.url.length > 20000)
    throw Object.assign(fail('Supply the exact URL of an open tab.', 'BROWSER_VALIDATION'), {actionDispatched:false});
  const matches = (explicit ? [explicit] : tabs).filter(tab => tab.purpose !== 'chat-mode'
    && !tab.protectedContent && ownsTab(tab, owner) && tab.url === args.url);
  if (!matches.length)
    throw Object.assign(fail('The requested URL does not match a current available tab. Inspect tabs to choose the source.', 'BROWSER_TAB_NOT_FOUND'), {actionDispatched:false});
  if (matches.length > 1)
    throw Object.assign(fail('Several available tabs have this exact URL. Inspect tabs and supply the intended tabId.', 'BROWSER_TAB_URL_AMBIGUOUS'), {actionDispatched:false});
  const tab = matches[0];
  if (!tab.documentId || (args.expectedDocumentId !== undefined && args.expectedDocumentId !== tab.documentId && !sameDocumentLine(args.expectedDocumentId, tab.documentId))
      || (args.expectedUrl !== undefined && args.expectedUrl !== tab.url))
    throw Object.assign(fail('The selected page identity is unavailable or changed. Inspect current tabs before reading.', 'BROWSER_READ_TARGET_CHANGED'), {actionDispatched:false});
  return {...args, browser:'relay', tabId:tab.tabId, expectedUrl:tab.url, expectedDocumentId:tab.documentId};
}

/** Resolve a tool target from trusted adapter metadata, never caller-supplied purpose. */
export function agentBrowserRequest(args, status, context, destinationOwner = null) {
  const owner = browserOwner(context);
  if (Object.hasOwn(args, 'source') || Object.hasOwn(args, 'purpose') || Object.hasOwn(args, 'owner')) throw Object.assign(fail('Browser source, ownership and tab purpose belong to the host, not tool arguments.', 'BROWSER_VALIDATION'), { actionDispatched: false });
  if (args.browser !== undefined && args.browser !== 'relay' || String(args.tabId || '').startsWith('firefox:')) throw Object.assign(fail('External browser interaction is unavailable to task agents. Use the contained relay browser in Observe.', 'BROWSER_CONTAINED_ONLY'), { actionDispatched: false });
  if (args.action === 'recording') {
    validateBrowserActionArguments(args);
    // Captured ownership is checked by the recording service, even after a tab closes.
    if (args.operation !== 'start') return { ...args, browser: 'relay' };
  }
  const tabs = agentTabs(status);
  if (args.tabId != null && (typeof args.tabId !== 'string' || !args.tabId)) throw Object.assign(fail('Choose an observed browser tab ID.', 'BROWSER_VALIDATION'), { actionDispatched: false });
  const explicit = explicitAgentTab(args, status);
  if (ownershipAction(args.action)) { ownershipChange(args, status, owner, 'agent', destinationOwner); return { ...args, browser: 'relay' }; }
  if(args.action==='tab_mark'){tabMarkChange(args,explicit,{source:'agent',owner});return {...args,browser:'relay'};}
  if(args.action==='close'&&explicit)assertTabNotInUse(explicit);
  if (explicit && !ownsTab(explicit, owner)) throw ownershipError();
  if (args.action !== 'open' && args.tabId != null && !explicit) throw Object.assign(fail('No current tab matches the supplied tabId. Read current tabs and select an owned page by its exact URL or tabId. No input was dispatched.', 'BROWSER_TAB_NOT_FOUND'), { actionDispatched: false });
  if (readsByUrl(args)) return bindReadUrl(args, tabs, explicit, owner);
  const folderForAction = id => {
    const folder = status?.folders?.find(value => value.id === id);
    if (!folder) throw Object.assign(fail('Choose an observed browser folder.', 'BROWSER_FOLDER_NOT_FOUND'), { actionDispatched: false });
    if (owner && !(folder.kind === 'task' && folder.taskId === owner.taskId || owner.allowUserTabs && folder.kind === 'user')) throw ownershipError();
    return folder;
  };
  if (args.action.startsWith('collection_')) return { ...args, browser: 'relay' };
  if (args.action === 'folder_create') return { ...args, browser: 'relay' };
  if (['folder_rename', 'folder_close'].includes(args.action)) {
    const folder = folderForAction(args.folderId);
    if (args.action === 'folder_close') for (const tab of tabs.filter(value => value.folderId === folder.id)) {
      if (tab.purpose === 'chat-mode') throw reservedTabError();
      if (!ownsTab(tab, owner)) throw ownershipError();
      assertTabNotInUse(tab);
    }
    return { ...args, browser: 'relay' };
  }
  if (args.action === 'protection' && args.operation !== 'site') return { ...args, browser: 'relay' };
  if (args.action === 'open') {
    if (args.tabId != null) throw Object.assign(fail('Opening an ordinary browser tab does not accept an existing tab ID.', 'BROWSER_VALIDATION'), { actionDispatched: false });
    if (args.parentTabId != null) {
      const parent = tabs.find(tab => tab.tabId === args.parentTabId);
      if (!parent || parent.purpose === 'chat-mode' || !ownsTab(parent, owner)) throw ownershipError();
    }
    if (owner && args.folderId != null && !status?.folders?.some(folder => folder.id === args.folderId && folder.kind === 'task' && folder.taskId === owner.taskId)) throw ownershipError();
    return { ...args, browser: 'relay' };
  }
  if (['tabs', 'downloads'].includes(args.action)) return { ...args, browser: 'relay' };
  const target = explicit || agentActiveTab(status, tabs, owner);
  if (!target) throw Object.assign(fail('Choose an ordinary contained browser tab, or open a URL first.', 'BROWSER_TAB_NOT_FOUND'), { actionDispatched: false });
  if (target.purpose === 'chat-mode') throw reservedTabError();
  if(args.action==='close')assertTabNotInUse(target);
  if (args.action === 'tab_move') {
    if (args.folderId != null) folderForAction(args.folderId);
    if (args.parentTabId != null) {
      const parent = tabs.find(tab => tab.tabId === args.parentTabId);
      if (parent?.purpose === 'chat-mode') throw reservedTabError();
      if (!parent || !ownsTab(parent, owner)) throw ownershipError();
    }
    const branch = new Set([target.tabId]);
    for (let changed = true; changed;) {
      changed = false;
      for (const tab of tabs) if (branch.has(tab.parentTabId) && !branch.has(tab.tabId)) { branch.add(tab.tabId); changed = true; }
    }
    for (const tab of tabs.filter(value => branch.has(value.tabId))) {
      if (tab.purpose === 'chat-mode') throw reservedTabError();
      if (!ownsTab(tab, owner)) throw ownershipError();
    }
  }
  // A later active-tab change must not retarget work queued for this page.
  return { ...args, browser: 'relay', tabId: target.tabId };
}

const protectedOrigin = value => { try { return new URL(value).origin + '/'; } catch { return ''; } };
function protectedBrowserMetadata(value) {
  const interaction = value.pendingInteraction;
  return { ...Object.fromEntries(['tabId', 'browser', 'folderId', 'parentTabId', 'owner', 'documentId', 'contained', 'canShow', 'suspended', 'loading', 'canGoBack', 'canGoForward', 'visible', 'interactionSettling'].filter(key => Object.hasOwn(value, key)).map(key => [key, value[key]])),
    url: protectedOrigin(value.url), title: 'Provider API key setup', protectedContent: true,
    ...(interaction ? { pendingInteraction: Object.fromEntries(['id', 'tabId', 'documentId', 'kind', 'status'].filter(key => Object.hasOwn(interaction, key)).map(key => [key, interaction[key]])) } : {}) };
}

const detailedTabChoiceLimit = 12;
const recoveryTabIndexLimit = 32;
// Keep exact handles and URLs together before verbose per-tab metadata. Later
// rows in a large restored workspace can otherwise fall outside retained text.
function compactTabIndex(tabs) {
  return tabs.map(({tabId, url}) => ({tabId, url}));
}

// Models often retype a long tab id and splice pieces of two real ids together. The tab is
// still there: name the closest current one so the next call can copy it exactly.
function editDistance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0]; row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return row[b.length];
}
function closestTab(requested, tabs) {
  if (typeof requested !== 'string' || requested.length < 8 || requested.length > 80) return null;
  const wanted = requested.toLowerCase(), parts = wanted.split('-');
  let best = null;
  for (const tab of tabs) {
    if (typeof tab.tabId !== 'string') continue;
    const id = tab.tabId.toLowerCase(), distance = editDistance(wanted, id);
    const sharedParts = id.split('-').filter((part, index) => part === parts[index]).length;
    if (distance > 14 && sharedParts < 2) continue;
    const score = distance - sharedParts * 3;
    if (!best || score < best.score) best = { tab, score };
  }
  return best?.tab || null;
}

function tabLookupRecovery(args, status, owner) {
  const available = agentTabs(status).filter(tab => ownsTab(tab,owner) && tab.purpose !== 'chat-mode' && !tab.protectedContent);
  const intended = args?.tabId !== undefined && !available.some(tab => tab.tabId === args.tabId) ? closestTab(args.tabId, available) : null;
  const ownedTabs = available.slice(0,detailedTabChoiceLimit).map(tab => ({
    tabId:tab.tabId, url:tab.url, documentId:tab.documentId,
    ...(typeof tab.title === 'string' ? {title:tab.title.slice(0,200)} : {}),
    nextCall:{action:'snapshot',browser:'relay',tabId:tab.tabId},
  }));
  const requestedUrl = args?.action === 'snapshot' || args?.action === 'read' ? args.url ?? args.expectedUrl : null;
  const matches = requestedUrl ? available.filter(tab => tab.url === requestedUrl) : [];
  const exact = matches.length === 1 && (args.expectedUrl === undefined || args.expectedUrl === requestedUrl)
    && (args.expectedDocumentId === undefined || args.expectedDocumentId === matches[0].documentId);
  return {
    ...(intended ? { likelyIntended: { tabId: intended.tabId, url: intended.url, ...(typeof intended.title === 'string' ? { title: intended.title.slice(0, 200) } : {}) } } : {}),
    nextCall:exact ? {action:'snapshot',browser:'relay',url:requestedUrl,
      ...(args.expectedDocumentId !== undefined ? {expectedDocumentId:args.expectedDocumentId} : {})} : {action:'tabs',browser:'relay'},
    ...(available.length > ownedTabs.length ? {tabIndex:compactTabIndex(available.slice(0,recoveryTabIndexLimit)), tabCount:available.length} : {}),
    ownedTabs,
    nextStep:exact ? 'Use snapshot with the exact URL and omit the stale tabId.' : 'Use the current task-owned tab inventory to match the intended page by its exact URL. If several tabs have that URL, select the matching current tabId.',
    replayOriginal:false,
  };
}

/** Agent receipts omit the human calling tab and session-wide diagnostics. */
function agentBrowserResult(result, status, context, action, includeOwnershipCandidates = false, readTarget) {
  const owner = browserOwner(context), tabs = agentTabs(status), allowed = new Set(tabs.filter(tab => tab.purpose !== 'chat-mode' && ownsTab(tab, owner)).map(tab => tab.tabId));
  if (readsByUrl(readTarget)) {
    const current = tabs.find(tab => tab.tabId === readTarget.tabId);
    if (result?.tabId !== readTarget.tabId || result.url !== readTarget.url || result.documentId !== readTarget.expectedDocumentId
        || !current || current.protectedContent || current.url !== readTarget.url || current.documentId !== readTarget.expectedDocumentId)
      throw fail('The requested source changed during the observation. Inspect current tabs and read the intended source again.', 'BROWSER_READ_TARGET_CHANGED');
  }
  // A successful transfer intentionally removes the tab from this agent's allowed set.
  // Confirm the exact persisted destination and return only the effect receipt,
  // never the newly unowned tab's page content or unrelated browser inventory.
  const receipt = result?.ownershipReceipt;
  const transferred = action === 'transfer_ownership' && receipt?.action === 'transfer_ownership' && owner
    && sameBrowserOwner(receipt.previousOwner, owner) && (receipt.previousOwner?.runId === owner.runId || receipt.previousOwner?.nodeId === conversationBrowserNode || owner.nodeId === conversationBrowserNode)
    && tabs.some(tab => tab.tabId === receipt.tabId && tab.purpose !== 'chat-mode' && !tab.protectedContent
      && tab.documentId === receipt.documentId && tab.url === receipt.url && tab.folderId === receipt.folderId
      && (receipt.owner === null ? !tab.owner
        : !!tab.owner && tab.owner.taskId === receipt.owner?.taskId && tab.owner.nodeId === receipt.owner?.nodeId && tab.owner.runId === receipt.owner?.runId));
  if (transferred) return { transferred: true, tabId: receipt.tabId, documentId: receipt.documentId,
    url: receipt.url, folderId: receipt.folderId, ownershipReceipt: receipt };
  const protectedIds = new Set(tabs.filter(tab => tab.protectedContent === true).map(tab => tab.tabId));
  const value = protectedIds.has(result?.tabId) ? { ...protectedBrowserMetadata(result), frames: [], ...(typeof result.actionDispatched === 'boolean' ? { actionDispatched: result.actionDispatched } : {}) } : { ...result };
  if (value.purpose === 'chat-mode' || value.tabId != null && !allowed.has(value.tabId) || value.pendingInteraction?.tabId != null && !allowed.has(value.pendingInteraction.tabId)) throw Object.assign(fail('The browser result no longer belongs to an ordinary tool tab. Inspect the current tabs before continuing.', 'BROWSER_RESULT_TAB_CHANGED'), { status: 409 });
  const belongs = item => containedTab(item) && item.purpose !== 'chat-mode' && allowed.has(item.tabId);
  const safeTab = tab => protectedIds.has(tab.tabId) ? protectedBrowserMetadata(tab) : tab;
  // Recompute from current driver status when an earlier projection is delivered again.
  delete value.tabIndex;
  delete value.pageCleanup;
  delete value.cleanupGuidance;
  const cleanupEligible = tab => browserPageCleanupEligible(tab, owner, status);
  if (['open', 'navigate', 'click', 'snapshot', 'read'].includes(action)) {
    const page = tabs.find(tab => tab.tabId === (value.tabId ?? readTarget?.tabId) && allowed.has(tab.tabId));
    if (page && cleanupEligible(page)) value.pageCleanup = {
      when: 'Once you have recorded the result, close this finished page before moving on or replying. Keep requested review pages, unfinished forms and uncertain outcomes.',
      closeCall: { action: 'close', browser: 'relay', tabId: page.tabId },
    };
  }
  if (Array.isArray(value.tabs)) {
    value.tabs = value.tabs.filter(belongs).map(safeTab);
    if (action === 'tabs' && value.tabs.some(cleanupEligible)) {
      value.cleanupGuidance = 'Before moving on, save any result you still need and close task-created pages whose work is finished. Use the recorded result on later turns. Keep unfinished forms, uncertain submissions and pages still needed by the user.';
    }
    if (action === 'tabs' && includeOwnershipCandidates)
      value.ownershipCandidates = tabs.filter(t => t.purpose !== 'chat-mode' && !t.protectedContent && !allowed.has(t.tabId) && t.owner && t.adoption?.eligible === true)
        .map(t => ({ tabId: t.tabId, url: t.url, documentId: t.documentId, folderId: t.folderId, ownerKey: JSON.stringify([t.owner.taskId,t.owner.nodeId,t.owner.runId]), adoption: t.adoption }));
    else delete value.ownershipCandidates;
  }
  if (action === 'close' && typeof readTarget?.tabId === 'string') {
    // A change of owner can hide a page from the task list without closing it.
    if (tabs.some(tab => tab.tabId === readTarget.tabId))
      throw fail('The tab is still present after close. Read the current tab list before retrying.', 'BROWSER_CLOSE_UNCONFIRMED');
    value.closeReceipt = { tabId: readTarget.tabId, verifiedAbsent: true };
  }
  // The driver answers a close with its whole status. Repeating a long tab list after each one
  // buries the conversation in inventory; the tabs action is there for the list.
  if (action === 'close' && value.tabs?.length > detailedTabChoiceLimit) { value.tabCount = value.tabs.length; delete value.tabs; }
  // Unattributed and closed-tab downloads cannot prove an eligible page owner.
  if (Array.isArray(value.downloads)) value.downloads = value.downloads.filter(belongs);
  if (Array.isArray(value.exemptOrigins)) {
    const origins = new Set(tabs.filter(tab => allowed.has(tab.tabId)).flatMap(tab => { try { return [new URL(tab.url).origin]; } catch { return []; } }));
    value.exemptOrigins = value.exemptOrigins.filter(origin => origins.has(origin));
  }
  if (Object.hasOwn(value, 'activeTab')) { const active = agentActiveTab(status, tabs, owner); value.activeTab = active && allowed.has(active.tabId) ? active.tabId : null; }
  if (Array.isArray(value.folders) && owner) value.folders = value.folders.filter(folder => folder.taskId === owner.taskId || owner.allowUserTabs && folder.kind === 'user');
  delete value.ownerActiveTabs;
  delete value.diagnostics; delete value.protection;
  if (value.browsers) {
    const relay = { ...value.browsers.relay };
    delete relay.diagnostics; delete relay.protection;
    delete relay.ownerActiveTabs;
    if (Array.isArray(relay.folders) && owner) relay.folders = relay.folders.filter(folder => folder.taskId === owner.taskId || owner.allowUserTabs && folder.kind === 'user');
    if (Array.isArray(relay.tabs)) relay.tabs = relay.tabs.filter(belongs).map(safeTab);
    if (Array.isArray(relay.downloads)) relay.downloads = relay.downloads.filter(belongs);
    if (relay.activeTab != null && !allowed.has(relay.activeTab)) relay.activeTab = null;
    value.browsers = { relay };
  }
  if (action === 'tabs' && Array.isArray(value.tabs) && value.tabs.length > detailedTabChoiceLimit) {
    const visible = new Set(value.tabs.map(tab => tab.tabId));
    return {tabIndex:compactTabIndex(tabs.filter(tab => visible.has(tab.tabId) && !tab.protectedContent)), ...value};
  }
  return value;
}

/** Serialized browser adapters. No operation dispatches operating-system input. */
export class BrowserWorkspace extends EventEmitter {
  constructor({ driver, recordings, timeoutMs = 30000, shutdownTimeoutMs = 15000 } = {}) {
    super(); this.driver = driver; this.recordings = recordings; this.timeoutMs = timeoutMs; this.shutdownTimeoutMs = shutdownTimeoutMs;
    this.pending = new Set(); this.queue = []; this.active = null; this.quarantine = null; this.closed = false;
    this.driverListener = () => this.emit('status', this.status()); driver?.on?.('changed', this.driverListener);
  }
  setActiveOwnerResolver(resolve) { this.driver?.setActiveOwnerResolver?.(resolve); }
  setStoppedOwnerResolver(resolve, verifyEffects) { this.driver?.setStoppedOwnerResolver?.(resolve, verifyEffects); }
  setPasswordManager(vault) { this.driver?.setPasswordManager?.({ vault, browser: this }); }
  setConversationArchive(conversations) {
    this.conversations = conversations;
    this.driver?.setOwnerAdmission?.(owner => this.assertConversationOpen(owner));
  }
  assertConversationOpen(owner) {
    if (!owner || !this.conversations) return;
    const status = browserConversationStatus({ tabs: [{ owner }] }, this.conversations);
    const id = status.tabs[0]?.conversationId;
    const state = id && this.conversations.list('all').find(item => (item.rootId || item.taskId || item.id) === id)?.state;
    if (state === 'archived' || state === 'deleted') throw Object.assign(fail('Restore this conversation before opening or moving browser tabs into it.', 'BROWSER_CONVERSATION_RETIRED'), { status: 409, actionDispatched: false });
  }
  status() {
    const metadata = this.driver?.status?.() || {};
    return { background: true, physicalInput: false, persistentSession: !!this.driver, actions: BROWSER_ACTIONS, ...metadata,
      available: !!this.driver && metadata.available !== false && !this.closed,
      lifecycle: this.closing ? 'closing' : this.closed ? 'closed' : this.disconnecting ? 'disconnecting' : this.quarantine ? 'recovering' : 'ready',
      acceptingActions: !!this.driver && !this.closed && !this.disconnecting && !this.quarantine,
      busy: !!this.active,
      ...(this.quarantine || this.shutdownError || this.disconnectError ? { recovery: { required: true, message: this.shutdownError?.message || this.disconnectError?.message || recovery().message } } : {}),
    };
  }
  async observeOperation(args, options = {}) {
    const trace=(phase,detail={})=>emitBrowserTrace(options.onTrace,{type:'browser.trace',layer:'workspace',phase,
      action:args?.action,privateInput:privateTraceInput(args?.action),...detail});
    trace('operation-observation-request',{arguments:args,receiptBindings:options.receiptBindings,
      expectedDocumentId:options.expectedDocumentId,expectedUrl:options.expectedUrl,recoveryInspection:options.recoveryInspection===true});
    try {
      const result=await this.observeOperationTraced(args,options);
      trace('operation-observation-result',{result});
      return result;
    } catch(reason) {
      trace('operation-observation-error',{error:{name:reason?.name,message:reason?.message,code:reason?.code,
        stack:reason?.stack,...projectBrowserFailureDiagnostic(reason)}});
      throw reason;
    }
  }
  recordingAvailable() { return !this.closed && typeof this.recordings?.execute === 'function'; }
  recordingEvent(event, options) { return this.recordings?.recordEvent?.(event, options); }
  async observeOperationTraced(args, { signal, owner, receiptBindings, expectedDocumentId, expectedUrl, recoveryInspection = false, onTrace } = {}) {
    if (args?.action === 'recording') {
      if (!this.recordingAvailable()) throw fail('Browser recording is unavailable.', 'BROWSER_RECORDING_UNAVAILABLE');
      if (signal?.aborted) throw aborted();
      agentBrowserRequest(args, this.status(), browserOwner(owner));
      return {}; // Capture control and historical evidence do not inspect a live document.
    }
    this.assertAdmission();
    if (signal?.aborted) throw aborted();
    const target = agentBrowserRequest(args, this.status(), browserOwner(owner));
    if (typeof this.driver?.observeOperation !== 'function') return this.status();
    const observed = await this.driver.observeOperation(target, { signal, owner, receiptBindings, expectedDocumentId, expectedUrl, recoveryInspection, ...(onTrace?{onTrace}:{}) });
    if (signal?.aborted) throw aborted();
    // Read-only inspection does not transfer ownership or start/resume a tab.
    agentBrowserRequest(target, this.status(), browserOwner(owner));
    return observed;
  }
  assertAdmission() {
    if (this.closed || !this.driver) throw fail('The browser workspace is available in the Relay desktop app. Open Relay.exe to use it.', 'BROWSER_UNAVAILABLE');
    if (this.disconnecting) throw fail('Firefox is disconnecting. Wait for shutdown to finish before starting another browser action.', 'BROWSER_DISCONNECTING');
    if (this.quarantine) throw recovery();
  }
  async perform(args, { signal, source = 'agent', owner: context, destinationOwner: destinationContext, validateUploadPath, beforeDispatch, operationDescriptor, operationId, receiptContext, recoveryInput, settleRecoveryRead = false, onClickPopup, onTrace } = {}) {
    const dispatchState = { dispatched: false, validated: false };
    const trace = (phase, detail = {}) => emitBrowserTrace(onTrace, {type:'browser.trace',layer:'workspace',phase,
      action:args?.action,privateInput:privateTraceInput(args?.action),...detail});
    trace('workspace-received',{arguments:args});
    try {
    const owner = browserOwner(context), destinationOwner = browserOwner(destinationContext);
    if (args?.action !== 'recording') this.assertAdmission();
    if (args?.action === 'reuse_session') throw fail('Session transfer was removed because it can invalidate the source sign-in. Connect directly to the existing browser instead.', 'BROWSER_VALIDATION');
    if (!args || !BROWSER_ACTIONS.includes(args.action)) throw fail('Choose a supported browser action.', 'BROWSER_VALIDATION');
    args = normalizeBrowserFillRequest(args);
    if (source !== 'user' && args.tabId != null) explicitAgentTab(args, this.status());
    validateBrowserActionArguments(args);
    if (args.action === 'recording') {
      if (!this.recordingAvailable()) throw fail('Browser recording is unavailable.', 'BROWSER_RECORDING_UNAVAILABLE');
      if (source !== 'user') args = agentBrowserRequest(args, this.status(), owner);
      if (beforeDispatch) await beforeDispatch({ signal, action: args.action, tabId: args.tabId });
      if (signal?.aborted) throw aborted();
      if (source !== 'user') args = agentBrowserRequest(args, this.status(), owner);
      dispatchState.validated = true; dispatchState.dispatched = true;
      // Recording stays available during an uncertain/blocked page operation and
      // never occupies the serialized page-input queue or retries its input.
      const result = await this.recordings.execute(args, { owner, signal, receiptContext });
      trace('workspace-result', { result });
      return result;
    }
    if(args.action==='tab_mark')validateTabMark(args);
    if (['diagnostics', 'debug_reset', 'stop'].includes(args.action)) {
      const fields = args.action === 'diagnostics' ? ['action', 'browser', 'tabId', 'after', 'limit'] : ['action', 'browser', 'tabId', 'expectedUrl', 'expectedDocumentId'];
      if (!args.tabId || Object.keys(args).some(key => !fields.includes(key)) || args.after !== undefined && (!Number.isSafeInteger(args.after) || args.after < 0) || args.limit !== undefined && (!Number.isSafeInteger(args.limit) || args.limit < 1 || args.limit > 256)) throw fail('Use an exact tab and supported diagnostic cursor/control fields.', 'BROWSER_VALIDATION');
      if (args.action !== 'diagnostics' && (!args.expectedUrl || !args.expectedDocumentId)) throw fail('Debug controls require the exact observed URL and document identity.', 'BROWSER_VALIDATION');
    }
    if (args.action === 'tab_select' && (Object.keys(args).some(key => !['action', 'browser', 'tabId'].includes(key)) || typeof args.tabId !== 'string' || !args.tabId || args.tabId.length > 200)) throw fail('Select one observed browser tab by its tab ID.', 'BROWSER_VALIDATION');
    if (args.action === 'protection') {
      if (source !== 'user') args = agentBrowserRequest(args, this.status(), owner);
      if (Object.keys(args).some(key => !['action', 'browser', 'operation', 'tabId', 'origin', 'enabled'].includes(key)) || args.browser !== undefined && args.browser !== 'relay' || !['status', 'global', 'site', 'refresh'].includes(args.operation || 'status')) throw fail('Choose a supported browser filtering operation.', 'BROWSER_VALIDATION');
      const { action: _action, browser: _browser, operation = 'status', ...options } = args;
      if (operation === 'status' && Object.keys(options).length || ['refresh', 'global'].includes(operation) && args.tabId !== undefined) throw fail('Choose only the fields needed for this browser filtering operation.', 'BROWSER_VALIDATION');
      dispatchState.dispatched = true;
      return await this.configureProtection({ action: operation, ...options }, { signal, source, owner, beforeDispatch });
    }
    if (args.action === 'interaction') {
      if (Object.keys(args).some(key => !['action', 'browser', 'tabId', 'interactionId', 'expectedUrl', 'expectedDocumentId', 'decision', 'promptText'].includes(key)) || args.browser !== 'relay' || typeof args.tabId !== 'string' || !args.tabId || typeof args.interactionId !== 'string' || !/^browser_input_[a-f0-9-]{36}$/.test(args.interactionId) || !['accept', 'dismiss', 'acknowledge'].includes(args.decision) || args.promptText !== undefined && (typeof args.promptText !== 'string' || args.promptText.length > 4096) || !args.expectedDocumentId || !args.expectedUrl) throw fail('Use the exact observed dialog, page and decision.', 'BROWSER_VALIDATION');
    }
    if (args.action === 'upload') validateBrowserUploadRequest(args);
    if (args.chooserId !== undefined && (args.action !== 'upload' || args.browser !== 'relay' || typeof args.tabId !== 'string' || !args.tabId || typeof args.chooserId !== 'string' || !/^browser_input_[a-f0-9-]{36}$/.test(args.chooserId) || !args.expectedDocumentId || !args.expectedUrl)) throw Object.assign(fail('Use a pending contained file chooser with its exact document and URL.', 'BROWSER_VALIDATION'), { actionDispatched: false });
    if (['open', 'navigate'].includes(args.action)) args = { ...args, url: browserURL(args.url) };
    // Navigation targets a tab and a new URL, never a control in the old DOM.
    // Models may carry observation metadata forward; it is not a navigation prerequisite.
    // Waiting observes the current tab over time; stale page metadata must not
    // prevent that read or pretend the eventual observation belongs to an old DOM.
    if (['navigate', 'wait'].includes(args.action)) { args = { ...args }; delete args.expectedDocumentId; delete args.expectedUrl; }
    const preview = validateBrowserPreview(args, source);
    const wheel = browserWheelScroll(args);
    if (wheel) validateBrowserWheelScroll(args);
    // A locator or screenshot mark names the target; the driver resolves it to a ref.
    const coordinatePointer = ['click', 'hover'].includes(args.action) && !args.ref && !args.locator && args.mark === undefined;
    if (coordinatePointer && (!Number.isFinite(args.x) || !Number.isFinite(args.y) || !args.expectedDocumentId || !args.expectedUrl)) throw fail('Coordinate input requires a freshly observed document identity and URL.', 'BROWSER_VALIDATION');
    const agent = source !== 'user';
    if (agent) args = agentBrowserRequest(args, this.status(), owner, destinationOwner);
    const bindUploadRef = agent && args.action === 'upload' && args.expectedDocumentId === undefined && args.expectedUrl === undefined;
    if (bindUploadRef && typeof this.driver.bindObservedUploadRef !== 'function') throw fail('Upload requires the current observed document identity and URL.', 'BROWSER_VALIDATION');
    if (agent && args.action === 'interaction' && args.promptText !== undefined && args.decision !== 'accept') throw fail('Prompt text is only valid when accepting an observed prompt.', 'BROWSER_VALIDATION');
    dispatchState.validated = true;
    trace('workspace-normalized',{arguments:args,owner,operationId});
    return await this.enqueue(async activeSignal => {
      // Host-owned admission checks belong inside this queue. A permitted action
      // can wait behind earlier page work while its grant or file paths change.
      if (agent) args = agentBrowserRequest(args, this.status(), owner, destinationOwner);
      if (beforeDispatch) try { await beforeDispatch({ signal: activeSignal, action: args.action, tabId: args.tabId }); }
      catch (error) { throw Object.assign(error, { actionDispatched: false }); }
      if (activeSignal.aborted) throw Object.assign(aborted(), { actionDispatched: false });
      if (agent) args = agentBrowserRequest(args, this.status(), owner, destinationOwner);
      if (bindUploadRef) args = { ...args, ...this.driver.bindObservedUploadRef(args) };
      // Check at dispatch, not only at admission: this operation may have waited
      // behind the Archive/Trash cleanup in the serialized browser queue.
      if (args.action === 'open') this.assertConversationOpen(owner);
      if (destinationOwner) this.assertConversationOpen(destinationOwner);
      if (settleRecoveryRead && args.action === 'snapshot') {
        const current = this.status().tabs?.find(tab => tab.tabId === args.tabId);
        if (!current || current.suspended || current.dormant || current.crashed) throw fail('Automatic recovery cannot restore an inactive tab.', 'BROWSER_RECOVERY_TAB_INACTIVE');
      }
      trace('driver-request',{arguments:args,owner,operationId,driverInvocationStarted:true});
      dispatchState.dispatched = true;
      // The workspace timer can fire before the driver's own catch runs. Keep
      // proven native progress only on this queued invocation.
      const navigationProgress = ['open', 'navigate'].includes(args.action)
        ? { onNavigationDispatch: readTarget => { dispatchState.readNavigationTarget = readTarget; } } : {};
      const result = await this.driver.perform(args, { signal: activeSignal, source, ...navigationProgress, ...(owner ? { owner } : {}), ...(destinationOwner ? { destinationOwner } : {}), ...(validateUploadPath ? { validateUploadPath } : {}), ...(operationDescriptor ? { operationDescriptor } : {}), ...(operationId ? { operationId } : {}), ...(recoveryInput ? { recoveryInput } : {}), ...(settleRecoveryRead && args.action === 'snapshot' ? { settleRecoveryRead: true } : {}), ...(onClickPopup && args.action === 'click' ? { onClickPopup } : {}), ...(onTrace ? {onTrace} : {}) });
      trace('driver-result',{result,driverInvoked:true});
      // A no-movement scroll is an observed browser-state problem, not progress.
      // Supply a live, task-owned screenshot as an image to the model without
      // repeating input or foregrounding the contained browser. Any capture
      // failure stays visible in the original scroll receipt.
      if (agent && owner && args.action === 'scroll' && result?.scrollOutcome?.moved === false
          && result.tabId === args.tabId && typeof result.url === 'string' && typeof result.documentId === 'string') {
        try {
          const shot = await this.driver.perform({
            action: 'screenshot', browser: 'relay', tabId: result.tabId,
            expectedUrl: result.url, expectedDocumentId: result.documentId,
          }, { signal: activeSignal, source, owner });
          if (shot?.tabId !== result.tabId || shot?.url !== result.url || shot?.documentId !== result.documentId
              || typeof shot?.imageUrl !== 'string' || !shot.imageUrl.startsWith('data:image/')) {
            throw Object.assign(Error('Recovery capture did not match the completed scroll document.'), { code: 'BROWSER_RECOVERY_IMAGE_CHANGED' });
          }
          result.imageUrl = shot.imageUrl;
          result.scrollOutcome.visualRecovery = { status: 'captured', source: 'live-screenshot',
            documentId: shot.documentId, viewport: shot.viewport, imageScale: shot.imageScale,
            note: 'The image is an observation of the page after a no-effect scroll. Use it with the matching top-level URL, documentId and observationReceipt for the next visible target, while the viewport is current.' };
          trace('no-movement-visual-recovery', { status: 'captured', tabId: result.tabId });
        } catch (error) {
          result.scrollOutcome.visualRecovery = { status: 'failed',
            code: String(error?.code || 'BROWSER_RECOVERY_CAPTURE_FAILED').slice(0, 100),
            message: String(error?.message || 'Recovery screenshot unavailable.').slice(0, 240) };
          trace('no-movement-visual-recovery', { status: 'failed', code: result.scrollOutcome.visualRecovery.code });
        }
        if (this.recordingAvailable()) {
          try {
            const recordings = await this.recordings.execute({ action: 'recording', operation: 'status' }, { owner, signal: activeSignal });
            const recent = (recordings.recordings || [])
              .filter(clip => clip?.tabId === result.tabId && ['recording', 'completed'].includes(clip.status)
                && Number.isFinite(Date.parse(clip.startedAt)) && Date.now() - Date.parse(clip.startedAt) < 300000)
              .sort((left, right) => Date.parse(right.startedAt) - Date.parse(left.startedAt))[0];
            if (recent) result.scrollOutcome.recordingReview = {
              recordingId: recent.recordingId, status: recent.status,
              nextCall: { action: 'recording', operation: 'review', recordingId: recent.recordingId },
              note: 'Recording frames are historical, not current input coordinates. Review the saved clip if it covers the failure; reobserve before acting.',
            };
          } catch (error) {
            result.scrollOutcome.recordingReviewError = { code: String(error?.code || 'BROWSER_RECORDING_STATUS_FAILED').slice(0, 100),
              message: String(error?.message || 'Recording status unavailable.').slice(0, 240) };
          }
        }
      }
      try {
        const projected = agent ? agentBrowserResult(result, this.status(), owner, args.action, args.action === 'tabs' && args.query === 'stopped-task-recovery', args) : result;
        trace('workspace-result',{result:projected});
        return projected;
      } catch (error) { throw preserveBrowserCompletion(error, result, args.action); }
    }, { signal, action: args.action, tabId: args.tabId, source, dispatchState,
      timeoutMs: args.action === 'vision' ? Math.max(this.timeoutMs, (Number(args.maxDurationMs || args.timeoutMs) || 5000) + 10000) : undefined });
    } catch (error) {
      // Only this boundary proves that neither the driver nor another effectful
      // route was called. Error names alone cannot establish non-dispatch.
      if (!dispatchState.dispatched && error && typeof error === 'object') {
        error.actionDispatched = false;
        if (!dispatchState.validated && error.code === 'BROWSER_VALIDATION') browserFieldValidationRejections.add(error);
      }
      trace(browserCompletedResults.has(error)?'workspace-observation-failed':'workspace-error',{driverInvoked:dispatchState.dispatched,validated:dispatchState.validated,
        error:{name:error?.name,message:error?.message,code:error?.code,stack:error?.stack,...projectBrowserFailureDiagnostic(error)},
        ...(typeof error?.actionDispatched==='boolean'?{actionDispatched:error.actionDispatched}:{}),
        ...(typeof error?.inputDispatched==='boolean'?{inputDispatched:error.inputDispatched}:{})});
      throw error;
    }
  }
  async fillCredential(value, { vault, signal, source = 'agent', owner: context, beforeDispatch } = {}) {
    const owner = browserOwner(context);
    this.assertAdmission();
    const args = browserCredentialTarget(value);
    const failureEvidence=cause=>{
      const projected=projectBrowserFailureDiagnostic(cause),{code:_code,failureDiagnostic:child,...facts}=projected;
      const original=child||projected;
      return {...facts,...(Object.keys(original).length?{failureDiagnostic:original}:{})};
    };
    if (source !== 'agent' || typeof vault?.withSecret !== 'function' || typeof this.driver.prepareCredentialFill !== 'function') throw fail('Protected credential filling is unavailable in this browser.', 'BROWSER_CREDENTIAL_UNAVAILABLE');
    const guard = async (activeSignal, beforePreparation = false) => {
      agentBrowserRequest({ action: 'fill', browser: 'relay', tabId: args.tabId }, this.status(), owner);
      if (beforeDispatch) await beforeDispatch({ signal: activeSignal, action: 'fillCredential', tabId: args.tabId });
      if (activeSignal?.aborted) throw aborted();
      const status = this.status(), target = agentBrowserRequest({ action: 'fill', browser: 'relay', tabId: args.tabId }, status, owner);
      const tab = status.tabs.find(tab => tab.tabId === target.tabId);
      // Only the initial host URL check precedes driver preparation and vault
      // access. A later mismatch must not erase possible preparation effects.
      if (tab.url !== args.expectedUrl) throw Object.assign(fail('The credential page changed. Inspect it again before filling.', 'BROWSER_CREDENTIAL_TARGET_CHANGED'), { credentialStage: 'target-inspection', credentialCause: 'page-identity-changed', ...(beforePreparation ? { actionDispatched: false, inputDispatched: false } : {}) });
    };
    agentBrowserRequest({ action: 'fill', browser: 'relay', tabId: args.tabId }, this.status(), owner);
    return this.enqueue(async activeSignal => {
      await guard(activeSignal, true);
      // Inspect actual field types and origin before opening the encrypted
      // vault. The host-only closure repeats those checks before any write.
      let commit;
      try { commit = await this.driver.prepareCredentialFill(args, { signal: activeSignal, source: 'agent', ...(owner ? { owner } : {}) }); }
      catch (cause) { throw Object.assign(fail('The credential target could not be verified. Take a fresh snapshot of the password fields.', 'BROWSER_CREDENTIAL_TARGET_CHANGED'), { credentialStage: 'target-inspection' }, failureEvidence(cause)); }
      if (typeof commit !== 'function') throw fail('Protected credential filling is unavailable in this browser.', 'BROWSER_CREDENTIAL_UNAVAILABLE');
      return (vault.withLoginSecret || vault.withSecret).call(vault, { credentialId: args.credentialId, revision: args.revision, origin: args.origin }, async secret => {
        await guard(activeSignal);
        if (args.usernameRef && !secret?.username)
          throw Object.assign(fail('The saved credential has no username.', 'BROWSER_CREDENTIAL_USERNAME_UNAVAILABLE'), { actionDispatched: false });
        try {
          const result = await commit(secret);
          if (activeSignal.aborted) throw aborted();
          agentBrowserRequest({ action: 'fill', browser: 'relay', tabId: args.tabId }, this.status(), owner);
          if (result?.filled !== true) throw new Error('No verified credential receipt.');
          return { credentialId: args.credentialId, revision: args.revision, origin: args.origin, tabId: args.tabId, documentId: args.expectedDocumentId, filled: true, passwordFilled: true, confirmationFilled: Boolean(args.confirmationRef), usernameFilled: Boolean(args.usernameRef), submissionRequested: false };
        } catch (cause) { throw Object.assign(fail('Credential filling could not be confirmed. Inspect the current page before trying again; no submission was requested.', 'BROWSER_CREDENTIAL_FILL_UNCONFIRMED'), { credentialStage: 'field-fill', credentialCause: 'fill-unconfirmed' }, failureEvidence(cause)); }
      }, { signal: activeSignal });
    }, { signal, action: 'fillCredential', tabId: args.tabId, source: 'agent' });
  }
  async authenticateCredential(value, { vault, signal, source = 'agent', owner: context, ownerId, beforeDispatch } = {}) {
    this.assertAdmission();
    const owner = browserOwner(context), { intent, submitRef, requestId, ...fill } = value;
    const target = browserCredentialTarget(fill), args = { ...target, intent, submitRef, requestId };
    if (source !== 'agent' || typeof beforeDispatch !== 'function' || typeof vault?.authenticateOnce !== 'function'
      || typeof this.driver.prepareCredentialAuthentication !== 'function' || !['login','signup'].includes(intent)
      || typeof submitRef !== 'string' || !submitRef || !/^[A-Za-z0-9_-]{1,100}$/.test(requestId))
      throw fail('Scoped authentication is unavailable.', 'BROWSER_CREDENTIAL_AUTH_AUTHORITY');
    const guard = async (activeSignal, credentialStage = 'target-inspection') => {
      agentBrowserRequest({ action:'fill', browser:'relay', tabId:args.tabId }, this.status(), owner);
      await beforeDispatch({ signal:activeSignal, action:'authenticate', intent, origin:args.origin, credentialId:args.credentialId, revision:args.revision, tabId:args.tabId, documentId:args.expectedDocumentId, submitRef });
      if (activeSignal?.aborted) throw aborted();
      const status = this.status(), target = agentBrowserRequest({ action:'fill', browser:'relay', tabId:args.tabId }, status, owner);
      if (status.tabs.find(tab=>tab.tabId===target.tabId)?.url !== args.expectedUrl) throw Object.assign(fail('Authentication target changed.', 'BROWSER_CREDENTIAL_TARGET_CHANGED'), { credentialStage, credentialCause: 'page-identity-changed' });
    };
    return this.enqueue(async activeSignal => {
      // The durable ledger checks prior attempts before opening or filling the page.
      return vault.authenticateOnce(args, async (secret, mark) => {
        await guard(activeSignal);
        const commit = await this.driver.prepareCredentialAuthentication(args,{signal:activeSignal,source:'agent',...(owner?{owner}:{})});
        return commit(secret, async()=>{ await guard(activeSignal, 'submit-validation'); await mark(); await guard(activeSignal, 'submit-dispatch'); });
      }, {ownerId,signal:activeSignal,beforeDispatch:()=>beforeDispatch({signal:activeSignal,action:'authenticate',intent,origin:args.origin,credentialId:args.credentialId,revision:args.revision,tabId:args.tabId,documentId:args.expectedDocumentId,submitRef})});
    }, {signal,action:'authenticateCredential',tabId:args.tabId,source:'agent'});
  }
  async providerKeySource(value, { signal, owner: context, beforeDispatch, consume } = {}) {
    this.assertAdmission();
    const owner = browserOwner(context), args = providerKeyTarget(value);
    if (typeof this.driver.providerKeySource !== 'function') throw Object.assign(fail('Protected provider key setup is unavailable in this browser.', 'PROVIDER_KEY_SOURCE_UNAVAILABLE'), { status: 503 });
    const guard = () => agentBrowserRequest({ action: args.action === 'click_inspect' ? 'click' : 'read', browser: 'relay', tabId: args.tabId }, this.status(), owner);
    guard();
    return this.enqueue(async activeSignal => {
      guard(); if (beforeDispatch) await beforeDispatch({ signal: activeSignal });
      if (activeSignal.aborted) throw aborted(); guard();
      return this.driver.providerKeySource(args, { signal: activeSignal, owner, beforeDispatch, consume });
    }, { signal, action: 'providerKeySource', tabId: args.tabId, source: 'agent' });
  }
  /** A manual close-all, or a conversation retirement, uses one serialized browser
   * operation so a queued ownership transfer cannot race its target selection.
   * Neither action is exposed as an agent tool. */
  async closeTabs({ conversationId = null, conversations, lifecycleToken, retirements } = {}) {
    if (conversationId !== null && (typeof conversationId !== 'string' || !conversationId))
      throw fail('Choose the exact conversation to retire.', 'BROWSER_CONVERSATION_INVALID');
    const scope = retirements ?? (conversationId === null ? null : new Map([[conversationId, lifecycleToken]]));
    this.assertAdmission();
    return this.enqueue(async signal => {
      const resolve = scope ? browserConversationLookup(conversations).conversationFor : null;
      const currentTabs = () => this.status().tabs || [];
      const eligible = tab => {
        if (!containedTab(tab) || tab.purpose === 'chat-mode') return false;
        if (!scope) return true;
        const id = resolve(tab.owner)?.id;
        return scope.has(id) && conversations.retirementCurrent(id, scope.get(id));
      };
      const targets = () => currentTabs().filter(eligible).map(tab => tab.tabId);
      const closedTabIds = [], failedTabs = [], skippedInUseIds = [], attempted = new Set();
      // Popups can be adopted outside this queue. Drain newly observed tabs, but
      // never spin on failures or an endlessly spawning page. Remaining IDs are
      // an explicit incomplete cleanup result, never a claim of success.
      for (let pass = 0; pass < 4; pass++) {
        const pending = targets().filter(id => !attempted.has(id));
        if (!pending.length) break;
        for (const tabId of pending) {
        attempted.add(tabId);
        if (signal.aborted) throw aborted();
        const tab = currentTabs().find(value => value.tabId === tabId);
        if (!tab || !eligible(tab)) continue;
        if(tab.inUse===true){skippedInUseIds.push(tabId);continue;}
        try {
          assertTabNotInUse(tab);
          await this.driver.perform({ action: 'close', browser: 'relay', tabId }, { source: 'user', signal, protectInUse:true });
          closedTabIds.push(tabId);
        } catch (error) {
          failedTabs.push({ tabId, message: error?.message || 'The tab could not be closed.' });
        }
      }
      }
      return { closed: closedTabIds.length, closedTabIds, failedTabs, skippedInUseIds, remainingTabIds: targets() };
    }, { action: scope ? 'closeConversationTabs' : 'closeAllTabs', source: 'host', finalizer: true });
  }
  /** A read-only exact-scope preview, serialized after pending browser effects. */
  async inspectScopedCleanup(scopeValue, { conversations, activeRunIds } = {}) {
    const scope = browserCleanupScope(scopeValue);
    const snapshot = browserConversationStatus(this.status(), conversations);
    if (!snapshot.conversations?.some(item => item.id === scope.conversationId && item.state !== 'deleted'))
      throw Object.assign(fail('This conversation is not a saved cleanup destination.', 'BROWSER_CLEANUP_CONVERSATION_MISSING'), { status: 404 });
    const inspections = new Map(await Promise.all(scopedBrowserTabs(snapshot, scope).map(async tab => {
      try {
        return [tab.tabId, typeof this.driver.cleanupInspection === 'function'
          ? await this.driver.cleanupInspection(tab.tabId) : { state: 'unknown' }];
      } catch (cause) {
        return [tab.tabId, { state: 'unknown', reason: 'Page safety inspection failed; retain for review.' }];
      }
    })));
    const active = typeof activeRunIds === 'function' ? activeRunIds() : activeRunIds;
    return browserCleanupPreview(snapshot, scope, { inspections,
      activeRunIds: active instanceof Set ? active : new Set(active || []) });
  }
  async previewScopedCleanup(scope, options = {}) {
    this.assertAdmission();
    return this.enqueue(() => this.inspectScopedCleanup(scope, options),
      { action: 'previewScopedCleanup', source: 'host', finalizer: true });
  }
  /** Only the named, eligible IDs in this preview may close; no popups are adopted after preview. */
  async executeScopedCleanup(value, options = {}) {
    const request = browserCleanupSelection(value);
    this.assertAdmission();
    return this.enqueue(async signal => {
      const preview = await this.inspectScopedCleanup(request.scope, options);
      if (preview.previewId !== request.previewId)
        throw Object.assign(fail('Browser tabs or task activity changed. Preview again before closing.', 'BROWSER_CLEANUP_STALE_PREVIEW'), { status: 409, actionDispatched: false });
      const eligible = new Map(preview.rows.filter(row => row.eligible).map(row => [row.tabId, row]));
      if (request.selectedTabIds.some(id => !eligible.has(id)))
        throw Object.assign(fail('The selection contains a protected or out-of-scope tab.', 'BROWSER_CLEANUP_PROTECTED'), { status: 409, actionDispatched: false });
      const reviewed = new Set(request.reviewedTabIds);
      if (request.selectedTabIds.some(id => eligible.get(id).manualReviewRequired && !reviewed.has(id)))
        throw Object.assign(fail('Some selected pages have limited DOM inspection. Review each page and explicitly select it before cleanup.', 'BROWSER_CLEANUP_REVIEW_REQUIRED'), { status: 409, actionDispatched: false });
      const closedTabIds = [], failedTabs = [];
      for (const tabId of request.selectedTabIds) {
        const recorded = eligible.get(tabId);
        const current = browserConversationStatus(this.status(), options.conversations);
        const actual = scopedBrowserTabs(current, request.scope).find(tab => tab.tabId === tabId);
        if (!actual || actual.url !== recorded.url || actual.documentId !== recorded.documentId
          || actual.owner?.taskId !== recorded.owner.taskId || actual.owner?.nodeId !== recorded.owner.nodeId
          || actual.owner?.runId !== recorded.owner.runId) {
          failedTabs.push({ tabId, reason: 'Ownership or document identity changed before close.' }); continue;
        }
        let inspected;
        try { inspected = typeof this.driver.cleanupInspection === 'function'
          ? await this.driver.cleanupInspection(tabId) : { state: 'unknown' }; }
        catch { inspected = { state: 'unknown' }; }
        const active = typeof options.activeRunIds === 'function' ? options.activeRunIds() : options.activeRunIds;
        const currentRow = browserCleanupPreview({ ...current, tabs: [actual] }, request.scope,
          { inspections: new Map([[tabId, inspected]]),
            activeRunIds: active instanceof Set ? active : new Set(active || []) }).rows[0];
        if (!currentRow?.eligible) {
          failedTabs.push({ tabId, reason: currentRow?.reason || 'The page became busy or its work is no longer verified finished.' }); continue;
        }
        if (currentRow.manualReviewRequired && !reviewed.has(tabId)) {
          failedTabs.push({ tabId, reason: 'Page inspection became limited; explicitly review and select this tab before cleanup.' }); continue;
        }
        try {
          await this.driver.perform({ action: 'close', browser: 'relay', tabId,
            expectedUrl: recorded.url, expectedDocumentId: recorded.documentId },
          { source: 'host-cleanup', signal, cleanupReviewed: reviewed.has(tabId), cleanupGuard: () => {
            // Runs may start while a Chromium DOM safety read is pending.
            // Recheck task activity synchronously immediately before native close.
            const activeNow = typeof options.activeRunIds === 'function'
              ? options.activeRunIds() : options.activeRunIds;
            const ids = activeNow instanceof Set ? activeNow : new Set(activeNow || []);
            if (ids.has(actual.owner.runId) || ids.has(actual.owner.taskId))
              throw Object.assign(fail('This task resumed before its tab could close.', 'BROWSER_CLEANUP_ACTIVE_WORK'), { status: 409 });
            const refreshed = scopedBrowserTabs(
              browserConversationStatus(this.status(), options.conversations), request.scope)
              .find(row => row.tabId === tabId);
            if (!refreshed || refreshed.owner?.taskId !== recorded.owner.taskId
              || refreshed.owner?.nodeId !== recorded.owner.nodeId
              || refreshed.owner?.runId !== recorded.owner.runId
              || refreshed.documentId !== recorded.documentId || refreshed.url !== recorded.url)
              throw Object.assign(fail('Ownership or document identity changed during cleanup.', 'BROWSER_CLEANUP_STALE_TARGET'), { status: 409 });
          } });
          if (this.status().tabs?.some(tab => tab.tabId === tabId))
            failedTabs.push({ tabId, reason: 'Close returned without removing this tab.' });
          else closedTabIds.push(tabId);
        } catch (cause) {
          const absent = !this.status().tabs?.some(tab => tab.tabId === tabId);
          if (absent) closedTabIds.push(tabId);
          failedTabs.push({ tabId, reason: absent
            ? 'Tab closed but its save/acknowledgment failed; verify persistence.'
            : String(cause?.message || 'Tab could not be closed.') });
        }
      }
      let finalPreview, remainingTabIds = null;
      try {
        finalPreview = await this.inspectScopedCleanup(request.scope, options);
        remainingTabIds = finalPreview.rows.map(row => row.tabId);
      } catch (cause) {
        failedTabs.push({ reason: 'Could not verify final scope: ' + cause.message });
        try {
          remainingTabIds = scopedBrowserTabs(
            browserConversationStatus(this.status(), options.conversations), request.scope).map(row => row.tabId);
        } catch { /* Unknown is not zero. */ }
      }
      const persistence = this.status()?.persistence;
      return { scope: request.scope, requested: request.selectedTabIds.length,
        closed: closedTabIds.length, closedTabIds, failedTabs,
        remaining: remainingTabIds === null ? null : remainingTabIds.length,
        remainingTabIds, lateTabIds: remainingTabIds === null ? null
          : remainingTabIds.filter(id => !preview.rows.some(row => row.tabId === id)),
        protected: finalPreview?.protected ?? null, persistenceVerified: persistence?.healthy === true };
    }, { action: 'executeScopedCleanup', source: 'host', finalizer: true });
  }
  async releaseOwner(context, options = {}) {
    const owner = browserOwner(context);
    if (!owner) throw fail('A host browser owner is required for cleanup.', 'BROWSER_OWNER_INVALID');
    if (this.closed || !this.driver) return { suspended: [], retained: [], unavailable: true };
    if (typeof this.driver.releaseOwner !== 'function') return { suspended: [], retained: [], unavailable: true };
    return this.enqueue(() => this.driver.releaseOwner(owner, options), { action: 'releaseOwner', source: 'host', finalizer: true });
  }
  async flushPersistence() {
    this.assertAdmission();
    if (typeof this.driver.flushPersistence !== 'function') throw fail('Browser storage cannot confirm that its current pages and folders were saved.', 'BROWSER_PERSISTENCE_UNAVAILABLE');
    await this.enqueue(() => this.driver.flushPersistence(), { action: 'flushPersistence', source: 'host', finalizer: true });
    return this.status();
  }
  async clearSiteData() {
    this.assertAdmission();
    if (typeof this.driver.clearSiteData !== 'function') throw fail('Clearing browser site data is unavailable.', 'BROWSER_UNAVAILABLE');
    const result = await this.enqueue(() => this.driver.clearSiteData(), { action: 'clearSiteData', source: 'user' });
    return { ...result, ...this.status() };
  }
  enqueue(invoke, { signal, action, tabId, source = 'user', finalizer = false, dispatchState, timeoutMs } = {}) {
    // Host cleanup is part of settling the task, not another timed page action.
    // It must remain behind physically unfinished work even after its caller
    // has timed out or cancelled that work.
    if (finalizer) signal = undefined;
    if (signal?.aborted) return Promise.reject(aborted());
    const record = { invoke, signal, action, tabId, source, finalizer, dispatchState, controller: new AbortController(), started: false, finished: false, workSettled: false };
    const result = new Promise((resolve, reject) => { record.resolve = resolve; record.reject = reject; });
    record.onAbort = () => this.interrupt(record, aborted());
    signal?.addEventListener('abort', record.onAbort, { once: true });
    const effectiveTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : this.timeoutMs;
    if (!finalizer) record.timer = setTimeout(() => this.interrupt(record, fail('Browser action timed out. Inspect the page before retrying; an action may already have completed.', 'BROWSER_TIMEOUT')), effectiveTimeout);
    this.pending.add(record); this.queue.push(record); this.drain(); return result;
  }
  finish(record, error, result) {
    if (record.finished) return;
    record.finished = true; clearTimeout(record.timer); record.signal?.removeEventListener('abort', record.onAbort); this.pending.delete(record);
    const index = this.queue.indexOf(record); if (index !== -1) this.queue.splice(index, 1);
    if (error) record.reject(error); else record.resolve(result);
  }
  interrupt(record, error) {
    if (record.finished) return;
    if (!record.started || record.dispatchState?.dispatched === false) error = Object.assign(error, { actionDispatched: false });
    // A native allocation or loadURL dispatch may precede physical completion.
    // Read its operation-local target while ownership is current, before abort.
    else if (error.code === 'BROWSER_TIMEOUT' && record.dispatchState?.readNavigationTarget) {
      error.actionDispatched = true;
      if (record.action === 'open') error.tabCreated = true;
      else error.navigationDispatched = true;
      try { Object.assign(error, record.dispatchState.readNavigationTarget()); }
      catch { /* The dispatch is still proven if its target is no longer readable. */ }
    }
    const unresolved = record.started && !record.workSettled;
    if (unresolved) this.quarantine = record;
    // The caller's result is independent of an adapter acknowledging abort.
    this.finish(record, error); record.controller.abort();
    if (unresolved) {
      for (const queued of [...this.pending]) if (queued !== record && !queued.started && !queued.finalizer) this.interrupt(queued, recovery());
      this.emit('status', this.status());
    }
  }
  drain() {
    if (this.active || this.closed || this.disconnecting || this.quarantine) return;
    const record = this.queue.shift(); if (!record) return;
    this.active = record;
    const work = Promise.resolve().then(() => {
      if (record.finished || this.closed || this.disconnecting) throw aborted();
      record.started = true; return record.invoke(record.controller.signal);
    });
    // This observes physical completion even after its caller has returned. No
    // next action can reach an adapter until this promise has actually settled.
    record.settled = work.then(result => this.complete(record, null, result), error => this.complete(record, error)).catch(error => this.finish(record, error));
  }
  complete(record, error, result) {
    record.workSettled = true; this.active = null;
    const recovered = this.quarantine === record; if (recovered) this.quarantine = null;
    try {
      if (!record.finished) {
        if (this.closed || this.disconnecting || record.controller.signal.aborted) this.finish(record, aborted());
        else {
          this.finish(record, error, result);
          if (!error) this.emit('action', { action: record.action, tabId: result?.tabId || record.tabId, source: record.source, at: new Date().toISOString() });
        }
      }
      if (recovered) this.emit('status', this.status());
    } finally { this.drain(); }
  }
  async show(tabId, { signal } = {}) {
    this.assertAdmission();
    return this.enqueue(() => this.driver.show(tabId), { signal, action: 'show', tabId });
  }
  protectionStatus() {
    const value = this.driver?.protectionStatus?.() || { available: false, enabled: false, ready: false, tabs: [] };
    return { ...value, available: !this.closed && value.available === true };
  }
  async configureProtection(options, { signal, source = 'user', owner: context, beforeDispatch } = {}) {
    this.assertAdmission();
    const owner = browserOwner(context), agent = source !== 'user';
    if (options?.action === 'status' && Object.keys(options).some(key => key !== 'action')) throw fail('Filtering status does not accept mutation fields.', 'BROWSER_VALIDATION');
    if (typeof this.driver.configureProtection !== 'function') throw fail('Browser protection is available in the contained BLACKICE browser.', 'BROWSER_PROTECTION_UNAVAILABLE');
    const guard = () => { if (agent) agentBrowserRequest({ action: 'protection', browser: 'relay', operation: options?.action, ...(options?.tabId !== undefined ? { tabId: options.tabId } : {}) }, this.status(), owner); };
    guard();
    return this.enqueue(async activeSignal => {
      guard();
      if (beforeDispatch) try { await beforeDispatch({ signal: activeSignal, action: 'protection', tabId: options?.tabId }); }
      catch (error) { throw Object.assign(error, { actionDispatched: false }); }
      if (activeSignal.aborted) throw aborted();
      guard();
      const result = options?.action === 'status' ? this.protectionStatus() : await this.driver.configureProtection(options, { signal: activeSignal });
      return agent ? agentBrowserResult(result, this.status(), owner) : result;
    }, { signal, action: 'protection', tabId: options?.tabId, source });
  }
  disconnectFirefox() {
    if (this.closed || !this.driver) return Promise.reject(fail('The browser workspace has closed.', 'BROWSER_UNAVAILABLE'));
    if (this.disconnectPromise && !this.disconnectSettled) return this.disconnectPromise;
    const firefox = this.driver?.drivers?.firefox;
    if (!firefox?.disconnect) return Promise.reject(fail('Firefox is not available in this browser workspace.', 'BROWSER_UNAVAILABLE'));
    this.disconnecting = true; this.disconnectSettled = false; this.cancel(); this.emit('status', this.status());
    const active = this.active?.settled;
    // Disconnect must be able to stop an in-progress Firefox startup/action.
    // Admission stays blocked until both the adapter and that action settle.
    const attempt = Promise.allSettled([active, Promise.resolve().then(() => firefox.disconnect())]).then(results => {
      const failed = results.find(result => result.status === 'rejected'); if (failed) throw failed.reason;
    });
    this.disconnectWork = attempt;
    const release = () => { if (this.disconnectWork !== attempt) return; this.disconnecting = false; this.disconnectPromise = null; this.disconnectWork = null; this.disconnectSettled = true; this.disconnectError = null; this.emit('status', this.status()); this.drain(); };
    // A failed disconnect does not prove that the profile is released. Keep
    // admission closed. A user can explicitly retry cleanup only after its
    // physical work has settled; a timeout alone never starts another attempt.
    attempt.then(release, () => { if (this.disconnectWork === attempt) this.disconnectSettled = true; }).catch(() => {});
    this.disconnectPromise = bounded(attempt, this.shutdownTimeoutMs, () => fail('Firefox shutdown has not finished. Its profile may still be in use. Wait for it to stop before reopening Firefox or starting another browser task.', 'BROWSER_DISCONNECT_TIMEOUT')).then(() => this.status()).catch(error => {
      if (this.disconnectWork === attempt) { this.disconnectError = fail('Firefox shutdown could not be confirmed. Its profile may still be in use. Retry Disconnect after cleanup stops, or close Relay and check Firefox before starting another browser task.', 'BROWSER_SHUTDOWN_UNCONFIRMED'); this.emit('status', this.status()); }
      throw error;
    });
    return this.disconnectPromise;
  }
  cancel() {
    const records = [...this.pending].filter(record => !record.finalizer);
    for (const record of records.filter(record => !record.started)) this.interrupt(record, aborted());
    for (const record of records.filter(record => record.started)) this.interrupt(record, aborted());
  }
  async stopForRestart({ signal, onEffect } = {}) {
    if (signal?.aborted) throw aborted();
    if (this.closed || this.active || this.pending.size || this.quarantine) throw fail('Wait for owned browser actions and cleanup to settle before stopping page activity.', 'BROWSER_RESTART_BUSY');
    if (typeof this.driver?.stopForRestart !== 'function') return { browsers: {} };
    return this.driver.stopForRestart({ signal, onEffect });
  }
  close() {
    if (this.closePromise) return this.closePromise;
    this.closed = true; this.closing = true; this.cancel();
    const work = Promise.allSettled([this.active?.settled, this.disconnectWork, Promise.resolve().then(() => this.driver?.close?.())]).then(results => {
      const failed = results.find(result => result.status === 'rejected'); if (failed) throw failed.reason;
    }).finally(() => {
      // Shutdown owns the resource lifetime now. Retire queued host work only
      // after physical work and adapter shutdown settle, never on an action
      // timeout; otherwise a task could report completion while work is alive.
      for (const record of [...this.pending]) if (record.finalizer && !record.started) this.finish(record, fail('The browser closed before its queued storage or cleanup operation could run.', 'BROWSER_UNAVAILABLE'));
    });
    this.closePromise = bounded(work, this.shutdownTimeoutMs, () => fail('Browser shutdown could not be confirmed. A browser action or profile may still be in use; inspect it before restarting Relay or repeating the task.', 'BROWSER_SHUTDOWN_TIMEOUT')).catch(error => { this.shutdownError = error; throw error; }).finally(() => {
      this.closing = false; this.driver?.removeListener?.('changed', this.driverListener); this.emit('status', this.status());
    });
    return this.closePromise;
  }
}

export const BROWSER_TOOL = {
  type: 'function', name: 'relay_browser',
  description: `Browser:"relay". describe(query:action) gives schema/examples
Real-time/canvas/game apps or any control needing held keys/mouse buttons or frame-rate tracking: use action:"vision" (NOT repeated single click/press/screenshot; call describe(query:"vision") for examples): start(tabId,fps,roi) -> watch(motion,colors,templates,regions,mask,scroll,preview:true) -> loop(controller:"JS(state,memory)=>{pointer,keys,tapKeys,buttons,wake,debug}" or rules,wakeOn,maxDurationMs,preview:true — returns annotated PNG + observationReceipt) -> stop.
tabs:task pages;empty ≠ signed out;BROWSER_TAB_NOT_FOUND:tabs
canShow:false still allows background snapshots and input
open:new; navigate:reuse tabId; back/forward/reload/suspend:tabId
snapshot/read:tabId or unique open url;omit view for text;view:ax for CDP accessibility controls (Shadow DOM/modals);view:structure for DOM/frame/shadow. scope:"dialog"|"main"|"viewport"|"all" narrows snapshots or marked screenshots.
Use current refs or semantic locator:{role,name,text,label,placeholder,within,exact,nth} on click/hover/fill/select/scroll/snapshot.
screenshot marks:true overlays numbered badges ([1],[2],...) and returns marks[]; click/hover mark:N with expectedUrl and expectedDocumentId targets that badge directly.
Use current refs. Missing controls ≠ empty.
fill/select/click/hover/upload/scroll:observed ref;no receipt
interaction:pending dialog ID,tabId,expectedUrl,expectedDocumentId
Screenshot coordinates with action:"click", "hover" or "scroll" require expectedUrl, expectedDocumentId and current observationReceipt (observationMode:initial before first mutation).
type:focused field;press:key
Use relay_page when attached to inspect an entire listing or complete related form steps in one call. Complete related form steps in the same turn. For individual browser actions, send dependent same-tab inputs sequentially using refs from each returned observation. Input can invalidate refs at the same URL. Snapshot again only when the returned observation lacks the next control.
Reobserve BROWSER_REF_STALE/BROWSER_INPUT_DOCUMENT_CHANGED with actionDispatched:false. Unknown effect:inspect outcome;avoid replay.
Live screenshot:expectedUrl, expectedDocumentId and x/y in CSS viewport pixels:x=imageX/imageScale.x,y=imageY/imageScale.y
action:"scroll":scroll(ref,direction[,amount]) or wheel x,y,deltaX,deltaY;page targets a visible scroll ancestor. scrollOutcome.moved:false? Inspect visualRecovery or recording and use a scrollable ref.
Get a fresh screenshot after scrolling, zooming or resizing.
Upload uses paths:[absolutePath], always an array, and exactly one file-input ref or chooserId
take_ownership:one eligible stopped-task ownershipCandidates row;pass its tabId,ownerKey to expectedOwnerKey,url to expectedUrl,documentId to expectedDocumentId;foreign ownershipCandidates are not readable
No silent tab switches. password_manager:optional saved-password interface;owned tab
Visible CAPTCHA:library-browser-captcha;model vision/native controls;no external solver APIs
Forms/transitions:reuse owned capture or action:"recording",operation:"start",tabId. operation:"status" without recordingId lists owned captures.
Known clip:operation:"review",recordingId[,eventSequence] for labeled frames around input;frame atMs=panel.actualTimeMs for detail. Use current page evidence for input. stop/events/frame/delete need recordingId. A recording alone cannot verify submission.` + ' ' + NATIVE_BROWSER_CLEANUP_PROTOCOL,
  inputSchema: browserActionInputSchema({ type: 'object', properties: {
    destination: { type: 'string', enum: ['user', 'task'] }, destinationTabId: { type: 'string' }, destinationOwnerKey: { type: 'string' }, expectedOwnerKey: { type: 'string', maxLength: 650, description: 'For take_ownership of a stopped task tab: exact ownerKey from ownershipCandidates. The host verifies stopped, settled ownership again at dispatch.' },
    inUse: {type:'boolean',description:'For tab_mark, explicitly protect an owned tab while needed (true), or release your own mark when finished (false). Does not transfer ownership or close the tab. Human marks cannot be cleared by agents.'},
    action: { type: 'string', enum: [...BROWSER_ACTIONS] }, browser: { type: 'string', enum: ['relay'], description: 'The contained BLACKICE browser. Every action remains on this driver.' }, collectionId: { type: ['string','null'] }, parentCollectionId: { type: ['string','null'] }, expectedName: { type:'string', maxLength:200, description:'Original folder name for conflict-checked collection_rename.' }, tabId: { type: 'string' }, folderId: { type: 'string', description: 'An observed folder available to this task; normally the host chooses it automatically.' }, parentTabId: { type: ['string', 'null'], description: 'An observed parent tab available to this worker. Use null with tab_move to make a root tab.' }, name: { type: 'string', maxLength: 200, description: 'Folder name for folder_create or folder_rename.' }, url: { type: 'string', description:'Destination for open/navigate. For read/snapshot, the exact URL of an already open task page selects its tab. Supply tabId for duplicate URLs.' }, ref: { type: 'string', description: 'Observed element ref. For upload, choose a current file input ref from this tab, or use a pending chooserId with explicit document and URL, exactly one.' }, chooserId: { type: 'string', description: 'Exact pending file chooser ID observed after opening the page control. Use for upload in place of ref with the same tab, expectedUrl and expectedDocumentId.' },
    interactionId: { type: 'string', description: 'Exact pending dialog ID from the same observed tab.' }, decision: { type: 'string', enum: ['accept', 'dismiss', 'acknowledge'] }, promptText: { type: 'string', maxLength: 4096, description: 'Response to the exact observed JavaScript prompt within the authorized task.' },
    operation: { type: 'string', enum: [...new Set(['status', 'global', 'site', 'refresh', ...BROWSER_RECORDING_OPERATIONS, ...BROWSER_VISION_OPERATIONS])], description: 'For recording: start, stop, status, events, frame, review, or delete. For vision: start, watch, state, wait_for, loop, or stop. For protection: status, global, site, or refresh.' }, enabled: { type: 'boolean' }, origin: { type: 'string', description: 'Exact observed HTTP(S) origin for a site filtering preference.' },
    ...browserRecordingFields,
    ...browserVisionFields,
    view: {type:'string',enum:['text','structure','ax'],description:'For snapshot only. Omit view or use text for ordinary page text and controls; structure adds a bounded DOM hierarchy; ax extracts interactive Chromium Accessibility Tree controls (works across complex React/Shadow-DOM pages and open dialogs).'},
    scope: {type:'string',enum:['all','viewport','dialog','main'],description:'For snapshot and screenshot: restrict observed controls or Set-of-Marks badges to all (default), viewport (on screen), dialog (open modal/popover), or main (primary content).'},
    locator: {...browserLocatorSchema, description:'Playwright-style semantic locator resolved against live elements (snapshot, click, hover, fill, select, scroll). Combine role, name, text, label, placeholder, within ("dialog"|"main"|"viewport"), exact, or nth.'},
    marks: {type:'boolean',description:'For screenshot: overlay numbered visual badges ([1],[2],...) on visible interactive controls and return marks[] for action:"click"|"hover" mark:N.'},
    mark: {type:'integer',minimum:1,maximum:500,description:'For click or hover: target numbered badge N from a current screenshot(marks:true), supplied with expectedUrl and expectedDocumentId.'},
    pdfCursor: browserPdfCursor,
    after: { type: 'integer', minimum: 0, description: 'For unfiltered read, a main-document character offset. Start at 0, then use frames[0].textPage.nextAfter. Also a diagnostic or recording event cursor.' }, limit: { type: 'integer', minimum: 1, maximum: 256, description: 'Maximum diagnostic or recording events.' },
    text: { type: 'string', description: 'Required for fill: exact replacement text, including text:"" for an intentional clear. For native HTML month, date, time, datetime-local and week inputs use the canonical value (YYYY-MM, YYYY-MM-DD, HH:MM, YYYY-MM-DDTHH:MM, YYYY-Www); the resulting input/change events are synthetic, so inspect the form to verify acceptance. Also used for type or expected page text for wait. type inserts 1–16384 characters into the already focused editable control; ref does not select a type target. First focus the intended control, then use its current observationReceipt or observed URL and document identity.' }, value: { type: 'string', description: 'Selection-only value of an observed native option for action:"select". For fill, supply text instead.' }, key: { type: 'string' }, modifiers: { type: 'array', items: { type: 'string', enum: ['Alt', 'Control', 'Meta', 'Shift'] }, maxItems: 4 }, expectedUrl: { type: 'string', description: 'Exact top-level url from the same observation as documentId (frames[].url identifies a frame). Use for handoff, guarded type, press, click, hover, fill, select, upload, interaction, wheel input, an optional identity-checked read, or an explicitly document-bound close. Supply expectedDocumentId with it.' }, expectedDocumentId: { type: 'string', description: 'Current documentId from the same tab\'s usable open, navigate, snapshot or read observation, or screenshot. For coordinate input, use the current screenshot\'s documentId and matching URL. Required with expectedUrl for coordinates, wheel input and chooser uploads; type may instead use a current observationReceipt. Optional as a pair for observed file input refs; the host binds those refs to their observed document.' }, query: { type: 'string', description: 'For describe, query selects one exact supported action name; omit it to list actions. For snapshot and read, query is a case-insensitive literal substring, not a semantic search. It filters visible text and controls by label, input type, or value. Use query:"password" to look for visible password inputs. read also includes bounded nearby visible text around matching passages. No matches do not show that the page is empty: omit query and inspect the same tab before concluding content is absent. Also accepted as expected text for wait.' },
    x: { type: 'number', description: 'For click, hover or coordinate scroll: CSS pixels from the left of the current page viewport. Divide screenshot image X by imageScale.x; use the observed tab, URL and document identity.' }, y: { type: 'number', description: 'CSS pixels from the top of the current page viewport. Divide screenshot image Y by imageScale.y; never use physical desktop coordinates.' },
    deltaX: { type: 'number', description: 'For action:"scroll": signed horizontal wheel movement in CSS pixels. Supply x/y, deltaX/deltaY, expectedUrl/expectedDocumentId and the current observationReceipt after a prior mutation.' }, deltaY: { type: 'number', description: 'Signed vertical wheel movement in CSS pixels. Do not combine wheel input with ref, direction or amount.' },
    observationReceipt: { type:'string', minLength:1, maxLength:80, description:'Optional for ref-based upload, fill, select, click, hover and scroll with a current returned control ref. An exact current observed pending dialog interaction with matching tab, expectedUrl and expectedDocumentId also needs no receipt. Explicit navigate with tabId and destination url needs no receipt. For other actions after a same-tab mutation, copy observationReceipt from its usable output or a later observation into the next mutation, including back, forward, reload, scroll and suspend. Not required for the initial mutation. The receipt proves the new observation was available and is consumed once; never invent or reuse it.' },
    observationMode: { type:'string', enum:['observed','initial','failed-navigation-recovery'], description:'Explicit lifecycle basis when a mutation has no observationReceipt: initial only before any mutation on this task/tab, including earlier turns; failed-navigation-recovery only for navigate after a confirmed failed navigation. These claims are checked by the host. Observed mode is optional with a current receipt. Never combine initial/recovery mode with a receipt.' },
    direction: { type: 'string', enum: ['up','down','left','right'] }, amount: { type: 'number' }, timeoutMs: { type: 'integer' },
    paths: { type: 'array', items: { type: 'string' }, maxItems: 10, description: 'Array of absolute local file paths for upload, including one file: paths:[absolutePath]. Use exactly one current file-input ref or pending chooserId; chooserId also requires expectedUrl and expectedDocumentId.' },
  }, required: ['action'], additionalProperties: false }, {observationLifecycle:true}),
};
// Compatibility export for older consumers; guidance is carried by BROWSER_TOOL only.
export const BROWSER_INSTRUCTIONS = '';

export function containedBrowserAvailable(status) {
  return status?.available === true && status.contained === true && (!status.browsers?.relay || status.browsers.relay.available === true);
}

const browserObservationControlTags = new Set(['input','textarea','select','button']);
const browserObservationControlRoles = new Set(['textbox','searchbox','combobox','checkbox','radio','switch','spinbutton','slider','listbox','button']);

function browserObservation(metadata, action) {
  if (!Array.isArray(metadata.frames) || !metadata.frames.length || metadata.protectedContent) return;
  const counts = { frameCount:0, contentFrameCount:0, emptyFrameCount:0, unknownFrameCount:0,
    frameErrorCount:Array.isArray(metadata.frameErrors) ? Math.min(31,metadata.frameErrors.length) : 0,
    enabledControlCount:0, disabledControlCount:0, unknownControlCount:0 };
  let remaining = 400;
  for (const frame of metadata.frames.slice(0,30)) {
    counts.frameCount++;
    if (frame?.observation === 'content-observed') counts.contentFrameCount++;
    else if (frame?.observation === 'no-content-observed') counts.emptyFrameCount++;
    else counts.unknownFrameCount++;
    if (!Array.isArray(frame?.elements)) continue;
    for (const element of frame.elements.slice(0,remaining)) {
      remaining--;
      if (element?.type === 'hidden' || !(browserObservationControlTags.has(element?.tag) || browserObservationControlRoles.has(element?.role))) continue;
      if (element.disabled === false) counts.enabledControlCount++;
      else if (element.disabled === true) counts.disabledControlCount++;
      else counts.unknownControlCount++;
    }
  }
  return { type:'browser.observation', tool:'relay_browser', action, phase:'returned', ...counts };
}

// Shared by all trusted agent handlers that operate on the same BrowserWorkspace.
// A model turn, worker, or provider switch does not erase pending observation
// requirements. Weak keys retire state when the host browser retires.
const taskBrowserCausality = new WeakMap();
function emitBrowserTrace(onTrace, event, callId) {
  if (typeof onTrace !== 'function') return;
  let captured;
  try { captured=structuredClone(event); }
  catch { captured={type:'browser.trace',layer:event?.layer,phase:'trace-capture-unavailable',action:event?.action,
    callId:event?.callId||callId||null,privateInput:event?.privateInput===true,captureUnavailable:true,reason:'payload-not-cloneable'}; }
  try { const pending = onTrace(captured, callId); if (typeof pending?.catch === 'function') pending.catch(() => {}); }
  catch { /* A diagnostic observer cannot change browser admission or effects. */ }
}
const privateTraceInput = action => ['fill','type','select','press','interaction'].includes(action);

export function createBrowserToolHandler({ browser, cwd, signal, owner: contextOwner, onEvent = () => {}, maxCalls = null, validateUploadPath, beforeDispatch, getApplicationHistoryFile, getApplicationGoalObjective, onObservation, onTrace }) {
  const owner = browserOwner(contextOwner);
  if (maxCalls !== null && (!Number.isSafeInteger(maxCalls) || maxCalls < 1)) throw fail('Browser action limit must be a positive whole number, or null for no application limit.');
  const observationKey = tabId => enforceCausality && tabId ? JSON.stringify([owner.taskId, tabId]) : null;
  const observedInteraction = page => {
    const pending = page?.pendingInteraction;
    return pending?.status === 'pending' && ['file_chooser', 'javascript_dialog'].includes(pending.kind) &&
      /^browser_input_[a-f0-9-]{36}$/.test(pending.id) && pending.tabId === page.tabId &&
      pending.documentId === page.documentId && pending.url === page.url ? pending : null;
  };
  const bindObservation = (key, prior, tabId, page) => {
    if (!key || !prior || prior.inFlight || causality.get(key) !== prior || page?.tabId !== tabId ||
        !page.documentId || !page.url || page.protectedContent || page.navigationUnsettled || page.externalHandoff) return page;
    const interaction = observedInteraction(page);
    if (!interaction && !(page.frames?.length || typeof page.imageUrl === 'string')) return page;

    // Several observations of the same current document can reach the model
    // in any order. One mutation consumes the generation, not the latest read.
    const interactionId = interaction?.id ?? null;
    const samePage = prior.documentId === page.documentId && prior.url === page.url && prior.interactionId === interactionId;
    if (!prior.receipt || !samePage) Object.assign(prior, {
      receipt: 'obs-' + randomUUID(), documentId: page.documentId, url: page.url, interactionId,
    });
    // Remember child URLs actually shown alongside this page identity so a rejected
    // guarded read can distinguish an embedded frame from an unrelated destination.
    if (Array.isArray(page.frames)) {
      prior.frameUrls = new Set(page.frames.slice(0,64).map(frame=>frame?.url)
        .filter(url=>typeof url==='string' && url.length<=20000 && url!==page.url));
    } else if (!samePage) delete prior.frameUrls;
    // A returned control is already a handle to a checked native target.
    // Retain handles for this observation generation, including concurrent filtered reads.
    if (!samePage) delete prior.correctedCalls;
    if (!samePage || !prior.controlRefs) prior.controlRefs = new Set();
    for (const frame of page.frames || []) for (const element of frame.elements || []) {
      if (typeof element.ref === 'string') prior.controlRefs.add(element.ref);
    }
    while (prior.controlRefs.size > 800) prior.controlRefs.delete(prior.controlRefs.values().next().value);
    return { ...page, observationReceipt: prior.receipt };
  };
  const openFailureRecovery = openedTabId => {
    const receipt = { tabCreated: true };
    const list = { action: 'tabs', browser: 'relay' };
    let tab;
    try {
      tab = openedTabId && browser.status().tabs?.find(row => row.tabId === openedTabId && (owner ? row.owner && ownsTab(row, owner) : !row.owner)
        && row.purpose !== 'chat-mode' && !row.protectedContent && !row.providerKeyProtected);
    } catch {
      return { receipt, recovery: { nextCall: list, replayOriginal: false,
        hint: 'The tab was created. Its current status is unavailable. List your tabs before continuing.' } };
    }
    if (!tab) return { receipt, recovery: { nextCall: list, replayOriginal: false,
      hint: 'The tab was created. List your current tabs to check which pages are available to this task.' } };
    return { receipt, tabId: tab.tabId, ...(typeof tab.documentId === 'string' ? { documentId: tab.documentId } : {}),
      recovery: { nextCall: { action: 'snapshot', browser: 'relay', tabId: tab.tabId }, replayOriginal: false,
        hint: 'The tab was created. Inspect this tab to determine what loaded.' } };
  };
  const enrichStaleReference = async (details, target, activeSignal, mayObserve, diagnostic, trace) => {
    const {code} = details;
    if (target?.action === 'read' && code === 'BROWSER_INPUT_DOCUMENT_CHANGED') {
      const nextCall = {action:'snapshot',browser:'relay',tabId:target.tabId};
      details.recovery = {nextCall,hint:'Inspect the current top-level page before retrying this read.'};
      if (diagnostic?.reason === 'input-url-mismatch')
        details.error = 'The supplied expectedUrl differs from the current top-level tab URL.';
      const observed = causality?.get(observationKey(target.tabId));
      if (diagnostic?.reason !== 'input-url-mismatch' || !observed?.receipt || observed.inFlight ||
          observed.documentId !== target.expectedDocumentId || !observed.frameUrls?.has(target.expectedUrl)) return;
      let tab;
      try { tab = browser.status()?.tabs?.find(row => row.tabId === target.tabId); }
      catch { return; } // Without current status, retain the fresh snapshot recovery.
      if (!tab || !ownsTab(tab,owner) || tab.purpose === 'chat-mode' || tab.protectedContent ||
          tab.suspended || tab.dormant || tab.rendererFailure || tab.loading || tab.pendingInteraction || tab.effectInFlight ||
          tab.documentId !== observed.documentId || tab.url !== observed.url) return;
      details.error = 'The supplied expectedUrl belongs to an embedded frame. A guarded read checks the URL of the top-level tab.';
      details.recovery = {nextCall:{...target,expectedUrl:observed.url,expectedDocumentId:observed.documentId},
        hint:'This read keeps the original query and checks the observed top-level page. Submit it to retry.'};
      return;
    }
    const staleRef = code === 'BROWSER_REF_STALE';
    const undispatchedDocumentChange = code === 'BROWSER_INPUT_DOCUMENT_CHANGED' && (details.actionDispatched === false || details.pointerStage==='pre-pointer-identity'&&details.inputDispatched===false);
    const knownInputRefusal=details.inputDispatched===false&&(['BROWSER_TARGET_COVERED','BROWSER_FRAME_IDENTITY_AMBIGUOUS'].includes(code)&&['click','hover'].includes(target?.action)||['BROWSER_ELEMENT_ACTION_FAILED','BROWSER_SELECT_NOT_NATIVE','BROWSER_SELECT_VALUE_UNAVAILABLE'].includes(code)&&target?.action==='select'||code==='BROWSER_INPUT_FOCUS_CHANGED'&&details.keyboardStage==='pre-key-input');
    const uploadRefusal = target?.action === 'upload' && details.inputDispatched === false &&
      ['BROWSER_UPLOAD_TARGET_NOT_FILE_INPUT', 'BROWSER_UPLOAD_SELECTION_UNSUPPORTED'].includes(code);
    if (staleRef || undispatchedDocumentChange || knownInputRefusal || uploadRefusal) {
      details.error = `${details.error.slice(0, 400)} ${knownInputRefusal||uploadRefusal?'Inspect the current control and correct the reported condition.':'Do not reuse this ref. Observe the current page, then select the intended control\'s ref from frames[].elements[].ref.'}${details.actionDispatched === false ? ' No page input was dispatched.' : knownInputRefusal||details.pointerStage==='pre-pointer-identity'?' Requested input was not dispatched; preparation may have changed the page.':' Inspect the page for effects before any retry.'}`;
      details.recovery = { nextCall: target?.tabId ? { action: 'snapshot', browser: 'relay', tabId: target.tabId } : { action: 'tabs', browser: 'relay' }, refSource: 'frames[].elements[].ref' };
      // Recovery may observe a still-owned tab once, waiting for an unstable
      // document to settle first. It must not navigate or replay input.
      if (mayObserve && (details.actionDispatched === false || knownInputRefusal || uploadRefusal || details.pointerStage==='pre-pointer-identity'&&details.inputDispatched===false) && target?.tabId) {
        const key = observationKey(target.tabId), prior = key && causality.get(key);
        const limit = AbortSignal.timeout(3000), refreshSignal = activeSignal ? AbortSignal.any([activeSignal, limit]) : limit;
        try {
          const status = browser.status(), current = status.tabs?.find(tab => tab.tabId === target.tabId);
          if (current && !current.suspended && !current.dormant && !current.crashed) {
            const snapshot = agentBrowserRequest(details.recovery.nextCall, status, owner);
            const settleRecoveryRead = undispatchedDocumentChange || ['document-changed', 'frame-changed'].includes(diagnostic?.reason);
            const observed = await bounded(browser.perform(snapshot, { signal: refreshSignal, source: 'agent', ...(owner ? { owner } : {}), ...(settleRecoveryRead ? { settleRecoveryRead: true } : {}), ...(trace ? {onTrace:event=>trace(event.phase,{...event,recovery:true})} : {}) }), 3000, () => fail('Fresh browser observation timed out.', 'BROWSER_SNAPSHOT_TIMEOUT'));
            if (!refreshSignal.aborted && observed?.tabId === target.tabId) {
              const latest = browser.status();
              agentBrowserRequest(snapshot, latest, owner);
              if (observed.navigationUnsettled) {
                details.recovery.navigationUnsettled = true;
                details.recovery.hint = 'The page was still changing after the bounded wait. Use nextCall if you still need this tab. Do not repeat the old click.';
              } else {
                const page = agentBrowserResult(observed, latest, owner, 'snapshot');
                details.recovery.observation = bindObservation(key, prior, target.tabId, page);
                if (details.recovery.observation.observationReceipt)
                  details.recovery.observationReceipt = details.recovery.observation.observationReceipt;
                if (settleRecoveryRead && details.recovery.observation.frames?.length)
                  details.recovery.hint = 'Read the attached observation first. If it already shows the intended destination, use it without clicking again. Use nextCall only if you still need a fresh read.';
              }
            }
          }
        } catch (refreshError) {
          if (activeSignal?.aborted) throw refreshError;
        }
        if (activeSignal?.aborted) throw aborted();
      }
    }
  };
  // A provider can emit several tool calls before consuming their answers.
  // The browser queue serializes physical work but cannot make an old form
  // observation valid for a later dependent mutation. Scope this admission
  // barrier to one agent handler/run; local human input is unaffected.
  const dependentInput = new Set(BROWSER_DEPENDENT_ACTIONS);
  const observationActions = new Set(['snapshot','read','screenshot','wait','navigate']);
  // The provider-independent task gate applies to host-bound agent owners.
  // Unowned developer tools and local human UI retain their existing controls.
  const enforceCausality = owner !== null;
  let causality=taskBrowserCausality.get(browser);
  if(enforceCausality&&!causality){causality=new Map();taskBrowserCausality.set(browser,causality);}
  // Only live host-owned tab metadata can complete a receipt-bound input.
  const actionContextTab = (request, status = browser.status()) => {
    const tab = status?.tabs?.find(row => row.tabId === request?.tabId);
    return owner && tab && ownsTab(tab, owner) ? tab : null;
  };
  let calls = 0;
  const traceForCall=(call,context={})=>{
    if(typeof onTrace!=='function')return undefined;
    let action;
    try { action=(typeof call?.arguments==='string'?JSON.parse(call.arguments):call?.arguments)?.action; } catch {}
    return event=>emitBrowserTrace(onTrace,{...event,callId:call?.callId||null,
      operationId:context.operationId||null,action:event.action||action,
      privateInput:event.privateInput===true||privateTraceInput(action)},call?.callId);
  };
  const handler = async (call, context = {}) => {
    const signals = [signal, context.signal].filter(Boolean), activeSignal = signals.length ? AbortSignal.any(signals) : undefined;
    if (activeSignal?.aborted) throw aborted();
    if (call.name !== 'relay_browser') throw fail('Unknown browser tool.');
    if (maxCalls !== null && ++calls > maxCalls) throw fail('The configured browser action limit was reached.');
    let args, target, knownTabs, performStarted = false, causalReservation = null, completedFacts = null, observationDelivery = null, correctedRecovery = null;
    const recordingWarnings = [];
    let applicationLedger = null;
    const recordEvent = async (phase, facts = {}) => {
      if (!args || args.action === 'recording' || typeof browser.recordingEvent !== 'function') return;
      try {
        await browser.recordingEvent({ phase, action: args.action, tabId: target?.tabId,
          callId: call.callId, operationId: context.operationId,
          requestId: context.requestId, jobId: context.jobId,
          ...Object.fromEntries(['success','actionDispatched','inputDispatched','code']
            .filter(key => facts[key] !== undefined).map(key => [key, facts[key]])) }, { owner });
      } catch (cause) {
        const warning = { code: cause?.code || 'BROWSER_RECORDING_EVENT_WRITE_FAILED',
          message: String(cause?.message || cause), phase };
        recordingWarnings.push(warning);
        try { onEvent({type:'browser.recording.error', ...warning}); } catch {}
      }
    };
    const forwardTrace = traceForCall(call,context)||(()=>{});
    const trace = (phase,detail={}) => forwardTrace({type:'browser.trace',layer:'handler',phase,...detail});
    trace('request',{request:{name:call.name,arguments:call.arguments}});
    try {
      args = typeof call.arguments === 'string' ? JSON.parse(call.arguments) : call.arguments;
      if (!args || typeof args !== 'object' || Array.isArray(args)) throw fail('Browser tool arguments must be an object.', 'BROWSER_VALIDATION');
      args = normalizeBrowserFillRequest(args);
      trace('normalized',{arguments:args});
      if (args.action === 'describe') {
        if (args.tabId != null) explicitAgentTab(args, browser?.status?.());
        if (Object.keys(args).some(key => !['action','browser','query'].includes(key)) || args.browser !== undefined && args.browser !== 'relay')
          throw Object.assign(fail('Describe accepts only action, optional browser:relay and an optional exact action name in query.', 'BROWSER_VALIDATION'), {actionDispatched:false,inputDispatched:false});
        const contract = describeBrowserActionContract(BROWSER_TOOL.inputSchema, args.query);
        return {success:true,actionDispatched:false,inputDispatched:false,contentItems:[{type:'inputText',text:JSON.stringify(contract)}]};
      }
      if (args.action === 'reuse_session') throw fail('Session transfer was removed. Use the contained browser and its own sign-in in Observe.', 'BROWSER_VALIDATION');
      // Models sometimes supply a key without naming action:"press".
      // Normalize only fully page-bound key intent; all other unsupported
      // action shapes are a definite pre-dispatch validation error.
      if (!BROWSER_ACTIONS.includes(args.action)) throw Object.assign(fail(
        'Unsupported browser action. For a screenshot point use action:"click" or action:"hover" with x and y. For wheel movement use action:"scroll" with x, y, deltaX and deltaY; keep current screenshot identity and any required observationReceipt. Use open with url for a new tab, navigate with tabId and url for an existing tab, or tabs to list pages. Supported actions: '+BROWSER_ACTIONS.join(', ')+'.',
        'BROWSER_VALIDATION'), { actionDispatched: false, inputDispatched: false });
      if (args.action === 'fill') validateBrowserFillRequest(args);
      if (args.browser !== undefined && args.browser !== 'relay' || String(args.tabId || '').startsWith('firefox:')) throw fail('External browser interaction is unavailable to task agents. Use the contained relay browser in Observe.', 'BROWSER_CONTAINED_ONLY');
      if (!containedBrowserAvailable(browser?.status?.()) && !(args.action === 'recording' && browser.recordingAvailable?.())) throw fail('The contained BLACKICE browser is unavailable. Open its workspace in the desktop app; no external browser was started.', 'BROWSER_UNAVAILABLE');
      const before = browser.status();
      target = agentBrowserRequest(args, before, owner);
      target = resolveBrowserActionContext(target, causality?.get(observationKey(target.tabId)), actionContextTab(target, before));
      if (args.action === 'click') knownTabs = new Set(agentTabs(before).map(tab => tab.tabId));
      if (target.action === 'snapshot' && !readsByUrl(target) && (target.expectedUrl !== undefined || target.expectedDocumentId !== undefined)) {
        // Snapshot observes the current document; read/screenshot can assert an old identity.
        // Strip only these two surplus fields, leaving ownership and all input guards intact.
        const { expectedUrl, expectedDocumentId, ...currentSnapshot } = target;
        target = currentSnapshot;
      }
      // Pure input errors cannot reserve or consume a usable observation.
      if (['handoff', 'fill', 'type', 'press', 'click', 'hover', 'scroll', 'recording', 'vision'].includes(target.action)) validateBrowserActionArguments(target);
      onEvent({ type: 'browser.action', action: args.action, message: `Browser · ${args.action}` });
      if (activeSignal?.aborted) throw aborted();
      if (!containedBrowserAvailable(browser?.status?.()) && !(args.action === 'recording' && browser.recordingAvailable?.())) throw fail('The contained BLACKICE browser is unavailable.', 'BROWSER_UNAVAILABLE');
      const owned = agentBrowserRequest(target, browser.status(), owner);
      const tabId = typeof owned.tabId === 'string' ? owned.tabId : null;
      await recordEvent('requested');
      const causalKey=observationKey(tabId);
      trace('observation-admission',{arguments:owned,tracked:Boolean(causalKey),
        current:causalKey?causality.get(causalKey):null});
      validateBrowserObservationLifecycle(owned,{tracked:Boolean(causalKey),current:causalKey?causality.get(causalKey):undefined});
      const { observationReceipt, observationMode: _observationMode, ...driverOwned } = owned;
      // A second same-tab mutation cannot be based on the observation from
      // before the preceding mutation. Reject before the browser driver and
      // never turn a locally refused operation into an uncertain page effect.
      if (causalKey && dependentInput.has(owned.action)) {
        const current=causality.get(causalKey);
        // A definite failed navigation can leave a tab without a renderable
        // document. Permit a new explicit navigate recovery, never a
        // click, form input, or automatic replay of the earlier navigation.
        const navigationRecovery=owned.action==='navigate'&&current?.failedNavigation===true
          && observationReceipt === undefined
          && (owned.observationMode === undefined || owned.observationMode === 'failed-navigation-recovery');
        // An explicit destination does not depend on controls in the old page.
        // It still reserves this tab below and cannot overtake unfinished input.
        const destinationNavigation = owned.action === 'navigate' && typeof target.tabId === 'string'
          && target.tabId === tabId && typeof owned.url === 'string' && owned.url.trim()
          && observationReceipt === undefined && owned.observationMode === undefined && !current?.inFlight;
        const boundControl = observationReceipt === undefined && owned.observationMode === undefined &&
          ['fill', 'select', 'click', 'hover', 'upload', 'scroll'].includes(owned.action) && owned.chooserId === undefined && owned.x === undefined && owned.y === undefined &&
          current?.receipt && current.controlRefs?.has(owned.ref);
        const pendingInteraction = actionContextTab(owned)?.pendingInteraction;
        const boundInteraction = observationReceipt === undefined && owned.observationMode === undefined &&
          owned.action === 'interaction' && current?.receipt && !current.inFlight &&
          current.interactionId === owned.interactionId && current.url === owned.expectedUrl && current.documentId === owned.expectedDocumentId &&
          pendingInteraction?.kind === 'javascript_dialog' && pendingInteraction.status === 'pending' &&
          pendingInteraction.id === owned.interactionId && pendingInteraction.tabId === tabId &&
          pendingInteraction.url === current.url && pendingInteraction.documentId === current.documentId;
        if (current && (!current.receipt || observationReceipt !== current.receipt) && !navigationRecovery && !destinationNavigation && !boundControl && !boundInteraction) {
          const code = 'BROWSER_REOBSERVE_REQUIRED';
          const receiptState = current.receipt ? (observationReceipt ? 'superseded-or-invalid' : 'missing-after-observation') : 'new-observation-needed';
          const suspendFields = owned.action === 'suspend' ? ['action', 'browser', 'tabId', 'observationReceipt'] : null;
          const hint = receiptState === 'missing-after-observation'
            ? 'Read the usable post-action observation already returned to you, if available, and copy its observationReceipt into the next intended mutation. Use nextCall only if that observation is unavailable; do not replay the preceding input.'
            : 'Inspect the new page and the previous effect. Copy the fresh observationReceipt from its tool result into the next intended mutation; never reuse the previous receipt.';
          const correction = registerBrowserActionCorrection(owned, current, actionContextTab(owned), {code,callId:call.callId,nodeId:owner.nodeId});
          await recordEvent('error', {success:false,code,actionDispatched:false,inputDispatched:false});
          trace('admission-refused',{code,receiptState,tabId,actionDispatched:false,inputDispatched:false});
          return { success: false, code, receiptState, actionDispatched: false, inputDispatched: false,
            contentItems: [{ type: 'inputText', text: JSON.stringify({
              code, actionDispatched: false, inputDispatched: false, receiptState,
              ...(recordingWarnings.length ? {recordingWarnings} : {}),
              error: 'A preceding mutation on this tab requires the observationReceipt returned with a usable observation after that mutation. The supplied receipt is missing or stale; the host has not dispatched another input.',
              recovery: { nextCall: { action: 'snapshot', browser: 'relay', tabId },
                ...(suspendFields ? { actionFields: suspendFields } : {}),
                hint: hint + (suspendFields ? ' For suspend, use only action, browser, tabId and observationReceipt; omit expectedUrl and expectedDocumentId.' : ''),
                ...correction }
            }) }] };
        }
        correctedRecovery = correctedBrowserCallRecovery(args, current, actionContextTab(owned), owner.nodeId);
        const reserved = {receipt:null,inFlight:true};
        causalReservation = { key: causalKey, prior: current, reserved };
        causality.set(causalKey, reserved);
      }
      const checkApplication = ['click', 'press'].includes(owned.action) && getApplicationHistoryFile;
      const validateAdmission = context.operationDescriptor || context.onOperationDispatch || checkApplication ? async dispatch => {
        if (beforeDispatch) await beforeDispatch(dispatch);
        const historyFile = checkApplication ? getApplicationHistoryFile() : null;
        if (!historyFile && !context.operationDescriptor && !context.onOperationDispatch) return;
        const current = await handler.describeOperation({...call,arguments:owned}, { ...context, signal: dispatch.signal });
        if (context.operationDescriptor && current.operationKey !== context.operationDescriptor.operationKey)
          throw Object.assign(fail('The browser document, control, or form payload changed after admission.', 'OPERATION_DESCRIPTOR_CHANGED'), { actionDispatched: false });
        if (historyFile && current.applicationSubmissionTarget) {
          // The designated application history is advisory. It may warn the agent
          // about a prior record, but it never gates this submission.
          try {
            const notices = await applicationLedgerNotices(historyFile, current.applicationSubmissionTarget, { objective: getApplicationGoalObjective?.() || '' });
            if (notices.length) applicationLedger = notices;
          } catch { /* An advisory ledger read never stops a submission. */ }
        }
        if (context.onOperationDispatch) await context.onOperationDispatch(current);
      } : beforeDispatch;
      const recoveryInput = context.recoveryBinding ? async ({ signal: dispatchSignal, prepared = false } = {}) => {
        try { await handler.revalidateRecoveryBinding(context.recoveryBinding, call, { ...context, signal: dispatchSignal || activeSignal }); }
        catch (reason) { if (prepared) { delete reason.actionDispatched; delete reason.inputDispatched; } throw reason; }
      } : undefined;
      const observationState = causalKey && causality.get(causalKey);
      trace('admitted',{arguments:driverOwned,tabId,driverInvocationStarted:false});
      performStarted = true;
      const emitObservation = event => { try { onObservation?.(event, call.callId); } catch { /* Diagnostics must not affect the browser outcome. */ } };
      const onClickPopup = onObservation && args.action === 'click' ? (sourceTabId, tabId) => {
        if (!activeSignal?.aborted) emitObservation({type:'browser.destination', action:'click', phase:'popup-during-click', sourceTabId, tabId});
      } : undefined;
      const perform = (request = driverOwned) => browser.perform(request,{ signal: activeSignal, source: 'agent', receiptContext: {callId:call.callId,operationId:context.operationId,requestId:context.requestId,jobId:context.jobId}, ...(owner ? { owner } : {}), ...(validateUploadPath ? { validateUploadPath } : {}), ...(validateAdmission ? { beforeDispatch: validateAdmission } : {}), ...(context.operationDescriptor ? { operationDescriptor: context.operationDescriptor } : {}), ...(context.operationId ? { operationId: context.operationId } : {}), ...(recoveryInput ? { recoveryInput } : {}), ...(onClickPopup ? { onClickPopup } : {}), ...(onTrace ? {onTrace:forwardTrace} : {}) });
      let performed, readTarget = owned;
      try { performed = await perform(); }
      catch (cause) {
        // Only a changed document is worth a second look; any other failure keeps
        // its own post-action facts and must not depend on the browser status.
        const moved = cause?.code === 'BROWSER_READ_TARGET_CHANGED' || cause?.code === 'BROWSER_INPUT_DOCUMENT_CHANGED';
        const current = moved && tabId && !activeSignal?.aborted ? browser.status().tabs?.find(tab => tab.tabId === tabId) : null;
        if (!current || current.suspended || current.dormant || current.crashed) throw cause;
        // A site can raise the document revision without leaving its address (an
        // embedded frame loading, a same-URL history update). When the caller
        // named only the URL, or pinned an earlier revision of this same page,
        // take that side-effect-free observation once more.
        if (cause?.code === 'BROWSER_READ_TARGET_CHANGED' && readsByUrl(owned) && (args.expectedDocumentId === undefined || sameDocumentLine(args.expectedDocumentId, current.documentId))
            && (args.expectedUrl === undefined || args.expectedUrl === current.url) && !current.protectedContent && current.url === owned.url
            && current.documentId && current.documentId !== owned.expectedDocumentId) {
          readTarget = {...owned, expectedDocumentId: current.documentId};
          trace('observation-retry',{reason:cause.code,tabId,action:owned.action,inputReplay:false});
          performed = await perform({...driverOwned, expectedDocumentId: current.documentId});
        } else {
          // A current-page screenshot can cross a renderer document change.
          // Retry that observation once on the same live tab. A guarded capture
          // must keep its original identity, and no page input is retried.
          if (owned.action !== 'screenshot' || owned.expectedDocumentId !== undefined ||
              owned.expectedUrl !== undefined || cause?.code !== 'BROWSER_INPUT_DOCUMENT_CHANGED') throw cause;
          trace('observation-retry',{reason:cause.code,tabId,action:'screenshot',inputReplay:false});
          performed = await perform();
        }
      }
      completedFacts = browserCompletionFacts(performed, args.action);
      if (causalReservation) causalReservation.reserved.inFlight = false;
      const status = browser.status();
      let result = agentBrowserResult(performed, status, owner, args.action, args.action === 'tabs' && args.query === 'stopped-task-recovery', readTarget);
      if(enforceCausality && args.action==='tabs' && Array.isArray(result?.tabs)) result={...result,tabs:result.tabs.map(tab=>{
        const current=causality.get(observationKey(tab.tabId));
        const usable=current?.receipt && !current.inFlight && !tab.protectedContent && !tab.suspended && !tab.dormant && !tab.crashed && current.url===tab.url && current.documentId===tab.documentId;
        return {...tab,...(usable?{observationReceipt:current.receipt}:{}),observationState:!current?'initial':current.failedNavigation===true?'failed-navigation-recovery':'receipt-required'};
      })};
      if (activeSignal?.aborted) throw aborted();
      // A fresh successful observation on the exact task-owned tab unlocks
      // its next dependent mutation. An empty, protected, or unsettled page
      // is not evidence the model has valid current controls to act upon.
      const visionPreview = owned.action === 'vision' && typeof result?.imageUrl === 'string' && result?.tabId;
      if (visionPreview && (!result.url || !result.documentId)) {
        const liveTab = status?.tabs?.find(t => t.tabId === result.tabId);
        if (liveTab && !liveTab.protectedContent && !liveTab.suspended && !liveTab.dormant && !liveTab.crashed) {
          result = { ...result, url: result.url || liveTab.url, documentId: result.documentId || liveTab.documentId };
        }
      }
      if (observationActions.has(owned.action) || dependentInput.has(owned.action) || visionPreview) {
        const obsKey = visionPreview ? (causalKey || observationKey(result.tabId)) : causalKey;
        const obsState = visionPreview ? (observationState || (obsKey ? causality.get(obsKey) : null)) : observationState;
        const previousReceipt = obsState?.receipt;
        result = bindObservation(obsKey, obsState, result?.tabId || tabId, result);
        if (result?.observationReceipt && result.observationReceipt !== previousReceipt)
          observationDelivery = {key:obsKey,state:obsState};
      }
      const { imageUrl, observationReceipt: nextObservationReceipt, ...rest } = result || {};
      const metadata = nextObservationReceipt ? { observationReceipt: nextObservationReceipt, ...rest } : rest;
      if (knownTabs && Array.isArray(metadata.tabs)) {
        const children = metadata.tabs.filter(tab => tab.parentTabId === target.tabId && !knownTabs.has(tab.tabId));
        if (children.length) metadata.newChildTabs = children.map(({tabId,parentTabId}) => ({tabId,parentTabId}));
      }
      const filterGuidance = browserFilterGuidance(owned, metadata);
      const interaction = !metadata.protectedContent && !metadata.navigationUnsettled && observedInteraction(metadata);
      const interactionFields = interaction ? {
        browser: 'relay', tabId: interaction.tabId, expectedDocumentId: interaction.documentId, expectedUrl: interaction.url,
        ...(nextObservationReceipt ? { observationReceipt: nextObservationReceipt } : {}),
      } : null;
      const chooserUpload = interaction?.kind === 'file_chooser'
        ? {
          nextCall: { action: 'upload', ...interactionFields, chooserId: interaction.id },
          hint: 'If an upload is authorized, copy these fields into the upload call and add the authorized absolute local paths. Do not supply ref or reopen the chooser.'
        } : null;
      const resolveDialog = interaction?.kind === 'javascript_dialog' ? {
        nextCall: { action: 'interaction', ...interactionFields, interactionId: interaction.id },
        hint: 'Add the intended decision for this exact dialog.',
      } : null;
      const fieldMismatch = ['fill','select'].includes(owned.action) && metadata.success === false
        && metadata.code === 'BROWSER_FIELD_VALUE_DIFFERENT' && metadata.fieldValueState === 'different'
        && metadata.actionDispatched === true && metadata.inputDispatched === true;
      await recordEvent('returned', {success:!fieldMismatch,actionDispatched:metadata.actionDispatched,inputDispatched:metadata.inputDispatched,code:metadata.code});
      if (recordingWarnings.length) metadata.recordingWarnings = recordingWarnings;
      if (applicationLedger) metadata.applicationLedgerNotices = applicationLedger;
      const response = { success: !fieldMismatch, ...(fieldMismatch ? { code: metadata.code } : {}),
        ...(!fieldMismatch && metadata.success !== false && correctedRecovery ? {browserRecovery:correctedRecovery} : {}),
        ...(typeof metadata.actionDispatched==='boolean'?{actionDispatched:metadata.actionDispatched}:{}),
        ...(typeof metadata.inputDispatched==='boolean'?{inputDispatched:metadata.inputDispatched}:{}),
        contentItems: [{ type: 'inputText', text: JSON.stringify(
        chooserUpload ? { chooserUpload, ...metadata } : resolveDialog ? { resolveDialog, ...metadata } :
          filterGuidance ? { ...filterGuidance, ...metadata } : metadata
      ) }, ...(imageUrl ? [{ type: 'inputImage', imageUrl }] : [])] };
      if (onObservation) {
        const observation = browserObservation(metadata, args.action);
        if (observation) emitObservation(observation);
        if (['read','snapshot','screenshot'].includes(args.action) && metadata.tabId && !metadata.protectedContent
          && !metadata.navigationUnsettled && (imageUrl || observation?.contentFrameCount > 0))
          emitObservation({type:'browser.destination', action:args.action, phase:'inspection-returned', tabId:metadata.tabId});
      }
      trace('handler-result',{result:response,observation:result});
      return response;
    } catch (error) {
      if (causalReservation) causalReservation.reserved.inFlight = false;
      const completed = completedFacts || browserCompletedResults.get(error);
      if (completed) {
        error = preserveBrowserCompletion(error, completed);
        // A page that was never delivered cannot make its controls usable. Keep
        // a newer concurrent generation, but revoke this call's unseen receipt.
        const undelivered = observationDelivery || causalReservation && {
          key:causalReservation.key,state:causalReservation.reserved,
        };
        if (undelivered && causality.get(undelivered.key) === undelivered.state)
          causality.set(undelivered.key, {receipt:null,inFlight:false});
        if (activeSignal?.aborted && !completed.openedTabId) {
          await recordEvent('error', {...completed,success:false,code:error.code || 'ABORT_ERR'});
          trace('handler-cancelled-after-action',{actionDispatched:error.actionDispatched,inputDispatched:error.inputDispatched});
          throw error;
        }
        const observation = {status:'failed',stage:'post-action',
          code:browserOutcomeCode(error?.code, 'BROWSER_POST_ACTION_OBSERVATION_FAILED')};
        const inputCompleted = dependentInput.has(args?.action) && completed.inputDispatched === true
          && completed.actionDispatched !== false && completed.success !== false;
        const code = completed.success === false ? completed.code : inputCompleted ? null : observation.code;
        const facts = Object.fromEntries(['actionDispatched','inputDispatched']
          .filter(key=>typeof completed[key] === 'boolean').map(key=>[key,completed[key]]));
        const tabId = typeof target?.tabId === 'string' ? target.tabId : null;
        const details = {...facts,...(code?{code}:{}),
          ...(completed.fieldValueState?{fieldValueState:completed.fieldValueState}:{}),observation,
          recovery:{nextCall:tabId && observation.code !== 'BROWSER_RESULT_TAB_CHANGED'
            ? {action:'snapshot',browser:'relay',tabId} : {action:'tabs',browser:'relay'},
            replayOriginal:false,
            hint:inputCompleted
              ? 'The input completed, but its resulting page could not be returned. Inspect the current page and effect before continuing; do not repeat the input.'
              : 'The resulting page could not be returned. Inspect the current page and previous effect before continuing; do not repeat the original input.'}};
        if (args?.action === 'open' && completed.openedTabId) Object.assign(details, openFailureRecovery(completed.openedTabId));
        await recordEvent('error', {success:inputCompleted,...facts,code:observation.code});
        if (recordingWarnings.length) details.recordingWarnings = recordingWarnings;
        if (applicationLedger) details.applicationLedgerNotices = applicationLedger;
        const response = {success:inputCompleted,...(code?{code}:{}),...facts,observation,
          ...(details.receipt?.tabCreated ? { receipt: details.receipt } : {}),
          ...(inputCompleted && correctedRecovery ? {browserRecovery:correctedRecovery} : {}),
          contentItems:[{type:'inputText',text:JSON.stringify(details)}]};
        trace('handler-observation-failed',{observation,...facts});
        trace('handler-result',{result:response});
        return response;
      }
      let validationStateRestored = false, validationReceiptPreserved = false;
      if (browserFieldValidationRejections.has(error) && causalReservation) {
        const { key, prior, reserved } = causalReservation;
        // A concurrent observation or action owns its newer generation. A
        // rejected request may restore only its untouched local reservation.
        if (causality.get(key) === reserved && !reserved.receipt) {
          if (prior) causality.set(key, prior);
          else causality.delete(key);
          validationStateRestored = true;
          validationReceiptPreserved = Boolean(prior?.receipt);
        }
      }
      if (!performStarted && error && typeof error === 'object') error.actionDispatched = false;
      trace('handler-error',{performStarted,error:{name:error?.name,message:error?.message,code:error?.code,
        stack:error?.stack,...projectBrowserFailureDiagnostic(error)},
        ...(typeof error?.actionDispatched==='boolean'?{actionDispatched:error.actionDispatched}:{}),
        ...(typeof error?.inputDispatched==='boolean'?{inputDispatched:error.inputDispatched}:{})});
      const openedTabId = args?.action === 'open' && error?.actionDispatched === true && typeof error.openedTabId === 'string'
        ? error.openedTabId : null;
      const tabCreated = Boolean(openedTabId || args?.action === 'open' && error?.code === 'BROWSER_TIMEOUT'
        && error.actionDispatched === true && error.tabCreated === true);
      if (activeSignal?.aborted && !tabCreated) {
        await recordEvent('error', {success:false,code:error?.code || 'ABORT_ERR',actionDispatched:error?.actionDispatched,inputDispatched:error?.inputDispatched});
        throw error;
      }
      // Renderer and protocol rejections are not guaranteed to be Error objects.
      // Keep diagnostic text without serializing arbitrary error objects or stacks.
      const message = typeof error === 'string' ? error : typeof error?.message === 'string' ? error.message : typeof error?.description === 'string' ? error.description : '';
      const code = typeof error?.code === 'string' && error.code.trim() ? error.code.slice(0, 120) : typeof error?.code === 'number' && Number.isFinite(error.code) ? error.code : 'BROWSER_ACTION_FAILED';
      if (enforceCausality && code==='BROWSER_NAVIGATION_FAILED' && error?.actionDispatched===true &&
          ['navigate','reload','back','forward'].includes(args?.action) && typeof target?.tabId==='string')
        causality.set(JSON.stringify([owner.taskId,target.tabId]),{receipt:null,failedNavigation:true});
      const failureFacts = projectBrowserFailureDiagnostic(error);
      const details = { ...failureFacts, error: message.trim() ? message.slice(0, 1500) : 'The browser action failed without error details. Inspect the current page before repeating it.', code, ...(typeof error?.actionDispatched === 'boolean' ? { actionDispatched: error.actionDispatched } : {}), ...(typeof error?.inputDispatched === 'boolean' ? { inputDispatched: error.inputDispatched } : {}) };
      // A rejected shape names what to change, so the next call can be right.
      if (code === 'BROWSER_VALIDATION' && error?.actionDispatched !== true) {
        const expected = closestShapeAdvice(BROWSER_TOOL, args);
        if (expected) details.expected = expected;
      }
      const navigationTimedOut = args?.action === 'navigate' && error?.actionDispatched === true
        && (code === 'BROWSER_NAVIGATION_OBSERVATION_TIMEOUT' || code === 'BROWSER_TIMEOUT' && error.navigationDispatched === true);
      let visibleTimeoutTarget = false;
      if (navigationTimedOut) {
        details.recovery = {nextCall:{action:'tabs', browser:'relay'}, replayOriginal:false,
          hint:'List the tabs currently available to this task before continuing.'};
        // Ownership or page protection can change between native dispatch,
        // native timeout and delivery of this receipt.
        try {
          visibleTimeoutTarget = error.navigation?.tabId === target?.tabId && browser.status().tabs?.some(tab =>
            tab.tabId === target.tabId && !tab.protectedContent && !tab.providerKeyProtected && tab.purpose !== 'chat-mode'
            && (owner ? ownsTab(tab, owner) : !tab.owner));
        } catch {
          details.recovery.hint = 'Browser status is unavailable. List current tabs after the browser is available again.';
        }
      }
      if ((code === 'BROWSER_NAVIGATION_FAILED' || visibleTimeoutTarget) && error?.navigation && typeof error.navigation === 'object') {
        // Operational recovery identity is separate from bounded history facts.
        // Never serialize the native error or navigation-attempt object wholesale.
        const raw = error.navigation, navigation = {};
        for (const key of (navigationTimedOut ? ['tabId', 'documentId', 'previousDocumentId'] : ['tabId', 'documentId']))
          if (typeof raw[key] === 'string' && /^[a-zA-Z0-9_.:-]{1,200}$/.test(raw[key])) navigation[key] = raw[key];
        for (const key of (navigationTimedOut ? ['requestedUrl', 'currentUrl', 'previousUrl'] : ['requestedUrl', 'currentUrl', 'failedUrl']))
          if (typeof raw[key] === 'string' && raw[key].length <= 20000 && !/[\u0000-\u001f]/.test(raw[key])) navigation[key] = raw[key];
        if (navigation.tabId) {
          details.tabId = navigation.tabId;
          details.navigation = navigation;
          if (navigationTimedOut && navigation.tabId === target?.tabId) {
            if (typeof raw.nativeLoadSettled === 'boolean') navigation.nativeLoadSettled = raw.nativeLoadSettled;
            details.recovery = {nextCall:{action:'snapshot', browser:'relay', tabId:navigation.tabId}, replayOriginal:false,
              hint:'Inspect the current document on this tab. Its URL can change through a redirect or a separate navigation.'};
          }
        }
      }
      if (code === 'BROWSER_VALIDATION' && target?.action === 'snapshot' && typeof target.tabId === 'string'
          && ['view', 'observationMode'].includes(error?.validationField) && details.actionDispatched === false && details.inputDispatched === false) {
        const nextCall = {action:'snapshot', browser:'relay', tabId:target.tabId};
        if (typeof target.query === 'string') nextCall.query = target.query;
        if (target.view === 'structure') nextCall.view = 'structure';
        details.recovery = error.validationField === 'view'
          ? {nextCall, structureCall:{...nextCall, view:'structure'}, replayOriginal:false,
              hint:'Use nextCall for ordinary page text and controls, or structureCall for a bounded DOM hierarchy.'}
          : {nextCall, replayOriginal:false, hint:'Snapshots do not accept observationMode. Use nextCall to observe this tab.'};
      }
      if (args?.action === 'recording') {
        const saved = error?.data?.recording;
        if (typeof saved?.recordingId === 'string' && /^[a-zA-Z0-9_.:-]{1,200}$/.test(saved.recordingId)) {
          const recording = {recordingId:saved.recordingId};
          for (const key of ['tabId','status','requestedAt','startedAt','stoppedAt','expiresAt'])
            if (typeof saved[key] === 'string') recording[key] = saved[key].slice(0,200);
          for (const key of ['durationMs','elapsedMs','bytes'])
            if (Number.isFinite(saved[key]) && saved[key] >= 0) recording[key] = saved[key];
          for (const key of ['error','storageError']) if (saved[key] && typeof saved[key] === 'object')
            recording[key] = {code:String(saved[key].code || 'BROWSER_RECORDING_FAILED').slice(0,120),
              message:String(saved[key].message || '').slice(0,1500)};
          details.recording = recording;
        }
        const recordingId = details.recording?.recordingId || args.recordingId;
        details.recovery = {nextCall:{action:'recording',operation:'status',browser:'relay',...(recordingId?{recordingId}:{})},
          replayOriginal:false,
          hint:code === 'BROWSER_RECORDING_ACTIVE' && details.recording ? 'Continue on the existing owned recording. Review it after the interaction completes.' : 'Inspect the saved capture state before repeating a recording control. This error does not establish the outcome of a separate website action.'};
      }
      if (code === 'BROWSER_CAPTURE_TIMEOUT' && ['render-boundary', 'bitmap-copy'].includes(error?.captureStage))
        details.captureStage = error.captureStage;
      if (browserFieldValidationRejections.has(error) && target?.action === 'suspend' &&
          (target.expectedUrl !== undefined || target.expectedDocumentId !== undefined)) {
        details.recovery = {
          actionFields: ['action', 'browser', 'tabId', 'observationReceipt'],
          omitFields: ['expectedUrl', 'expectedDocumentId'],
          observationReceiptPreserved: validationReceiptPreserved,
          hint: 'For suspend, use only action, browser, tabId and observationReceipt; omit expectedUrl and expectedDocumentId. ' +
            (validationReceiptPreserved ? 'The supplied observationReceipt was not consumed; keep it when correcting this call.' :
              validationStateRestored && !causalReservation.prior ? 'This rejected initial mutation created no observation requirement.' :
                'Use the current observationReceipt when a preceding mutation requires one.'),
        };
      }
      if (error?.pointerStage === 'pre-pointer-capture' && code === 'BROWSER_CAPTURE_TIMEOUT' && ['click', 'hover'].includes(target?.action))
        details.pointerStage = error.pointerStage;
      if(error?.pointerStage==='pre-pointer-identity'&&error.inputDispatched===false&&['BROWSER_REF_STALE','BROWSER_INPUT_DOCUMENT_CHANGED'].includes(code)&&['click','hover'].includes(target?.action))details.pointerStage=error.pointerStage;
      if(error?.keyboardStage==='pre-key-input'&&error.inputDispatched===false&&['BROWSER_INPUT_FOCUS_CHANGED','BROWSER_INPUT_SELECTION_FAILED','BROWSER_FIELD_READ_ONLY','BROWSER_FIELD_DISABLED','BROWSER_FIELD_NOT_EDITABLE','BROWSER_VALIDATION'].includes(code)&&['fill','press'].includes(target?.action))details.keyboardStage=error.keyboardStage;
      if (browserWheelScroll(target) && error?.wheelStage === 'pre-wheel-input' && error.inputDispatched === false
          && ['BROWSER_VALIDATION', 'BROWSER_INPUT_DOCUMENT_CHANGED'].includes(code)) details.wheelStage = error.wheelStage;
      if (!performStarted && details.actionDispatched === false && details.inputDispatched !== true && target) {
        const correction = registerBrowserActionCorrection(target, causality?.get(observationKey(target.tabId)), actionContextTab(target), {code,callId:call.callId,nodeId:owner?.nodeId});
        if (correction) details.recovery = {...details.recovery,...correction};
      }
      await enrichStaleReference(details, target, activeSignal, performStarted, error?.browserReferenceDiagnostic, onTrace?trace:undefined);
       if(code==='BROWSER_TARGET_COVERED'&&error?.inputDispatched===false&&error?.blocker){
         details.blocker={modalPresent:error.blocker.modalPresent===true,viewportOverlay:error.blocker.viewportOverlay===true,outOfViewport:error.blocker.outOfViewport===true};
         if(details.recovery){
           details.recovery.inspectVisualCall={action:'screenshot',browser:'relay',tabId:target.tabId};
           details.recovery.hint=details.blocker.modalPresent
             ?'A visible modal is present. Check whether it covers this target in the current observation, then use the relevant visible controls. Never click through a backdrop.'
             :details.blocker.outOfViewport?'Target is outside the viewport. Use the fresh observation and scroll before selecting it again.'
             :'Inspect the blocker in the current observation or with inspectVisualCall before selecting the target again. Never click through a covering element.';
         }
       }
      if (['BROWSER_TAB_NOT_FOUND', 'BROWSER_TAB_URL_AMBIGUOUS'].includes(code) && error?.actionDispatched === false) {
        details.recovery = tabLookupRecovery(args, browser.status(), owner);
        const intended = details.recovery.likelyIntended;
        if (intended && typeof details.error === 'string')
          details.error += ` That tabId is not a current tab id and looks mistyped; the tab still exists. The closest current tab is ${intended.tabId}${intended.title ? ' (' + intended.title + ')' : ''}. Copy tabId values exactly as returned instead of retyping them.`;
      }
      if (code === 'BROWSER_LIVE_LIMIT') {
        details.error = `${details.error.slice(0, 400)} Read current pages with the tabs action on the attached browser inspection tool. Use a returned owned tabId with navigate and the next url to reuse a page. For a finished owned page, suspend frees a live slot while keeping the page for later; close removes it. Keep unfinished forms, active downloads and unresolved effects open. Inspect current tabs after the action and retry open when a slot is available. Use the required fields from the attached tool schema; some catalogs expose inspection and mutation as separate tools.`;
        // A bounded, owner-scoped recovery recipe avoids a loop of new open
        // attempts. It observes first and never auto-closes an unfinished form.
        details.recovery = { nextCall: { action: 'tabs', browser: 'relay' },
          choose: 'Close a finished task page, reuse it with navigate, or suspend it if its URL is needed later.',
          replayOriginal: false, automaticCleanup: false };
      }
      if (tabCreated) Object.assign(details, openFailureRecovery(openedTabId));
      await recordEvent('error', {success:false,code,actionDispatched:details.actionDispatched,inputDispatched:details.inputDispatched});
      if (recordingWarnings.length) details.recordingWarnings = recordingWarnings;
      if (applicationLedger) details.applicationLedgerNotices = applicationLedger;
      trace('handler-failure-result',{details,validationStateRestored,validationReceiptPreserved});
      return { success: false, code, ...failureFacts, contentItems: [{ type: 'inputText', text: JSON.stringify(details) }],
        ...(tabCreated ? { receipt: details.receipt } : {}),
        ...(typeof details.actionDispatched==='boolean'?{actionDispatched:details.actionDispatched}:{}),
        ...(typeof details.inputDispatched==='boolean'?{inputDispatched:details.inputDispatched}:{}),
        ...(details.pointerStage?{pointerStage:details.pointerStage}:{}),
        ...(details.captureStage?{captureStage:details.captureStage}:{}),
        ...(details.wheelStage ? {wheelStage:details.wheelStage} : {}),
        ...(failureFacts.browserReferenceDiagnostic?{browserReferenceDiagnostic:failureFacts.browserReferenceDiagnostic}:{}) };
    }
  };
  const descriptorTabFailures = new WeakSet();
  handler.recoverStaleReference = async (call, error, context = {}) => {
    const missingTab = descriptorTabFailures.has(error) && error.inputDispatched === false;
    if ((!missingTab && !['BROWSER_REF_STALE','BROWSER_INPUT_DOCUMENT_CHANGED'].includes(error?.code)) || error.actionDispatched !== false) return null;
    const signals = [signal,context.signal].filter(Boolean), activeSignal = signals.length ? AbortSignal.any(signals) : undefined;
    if (activeSignal?.aborted) throw aborted();
    const args = normalizeBrowserFillRequest(typeof call.arguments === 'string' ? JSON.parse(call.arguments) : call.arguments);
    if (missingTab) {
      const details = {code:error.code, error:error.message, actionDispatched:false, inputDispatched:false,
        recovery:tabLookupRecovery(args, browser.status(), owner)};
      return {success:false, code:error.code, actionDispatched:false, inputDispatched:false,
        contentItems:[{type:'inputText',text:JSON.stringify(details)}]};
    }
    const diagnostic = projectBrowserFailureDiagnostic(error);
    const details = {...diagnostic,error: String(error.message || 'The browser observation changed before input.'), code: error.code, actionDispatched: false};
    let target; try { target = agentBrowserRequest(args, browser.status(), owner); } catch {}
    const callback=traceForCall(call,context);
    const trace=callback?(phase,detail={})=>callback({type:'browser.trace',layer:'handler',phase,...detail}):undefined;
    trace?.('recovery-request',{arguments:args,error:details});
    await enrichStaleReference(details, target, activeSignal, true, error.browserReferenceDiagnostic,trace);
    trace?.('recovery-result',{details});
    return {success:false,...diagnostic,code:details.code,actionDispatched:false,...(details.inputDispatched===false?{inputDispatched:false}:{}),contentItems:[{type:'inputText',text:JSON.stringify(details)}],
      ...(diagnostic.browserReferenceDiagnostic?{browserReferenceDiagnostic:diagnostic.browserReferenceDiagnostic}:{})};
  };
  const describeOperation = async (call, context = {}) => {
    const args = normalizeBrowserFillRequest(typeof call.arguments === 'string' ? JSON.parse(call.arguments) : call.arguments);
    if (args?.action === 'describe') {
      if (args.tabId != null) explicitAgentTab(args, browser?.status?.());
      return describeHostOperation({ ...call, arguments: args }, { signal: context.signal || signal });
    }
    if (!args || !BROWSER_ACTIONS.includes(args.action)) {
      // A named unsupported operation still has opaque host semantics. Classify
      // it without observing or dispatching it so a bound task retains its own
      // opaque-operation refusal; the handler validates it before any input.
      if (typeof args?.action === 'string' && args.action.trim() && args.action !== 'key')
        return describeHostOperation({ ...call, arguments: args }, { signal: context.signal || signal });
      throw Object.assign(fail(
        'Unsupported browser action. For a screenshot point use action:"click" or action:"hover" with x and y. For wheel movement use action:"scroll" with x, y, deltaX and deltaY; keep current screenshot identity and any required observationReceipt. Use open with url for a new tab, navigate with tabId and url for an existing tab, or tabs to list pages. Supported actions: '+BROWSER_ACTIONS.join(', ')+'.',
        'BROWSER_VALIDATION'), { actionDispatched: false, inputDispatched: false });
    }
    const status = browser.status();
    let owned;
    try {
      owned = agentBrowserRequest(args, status, owner);
    } catch (error) {
      // Only the native target check before operation description can attest
      // that this missing handle prevented the requested input from dispatching.
      if (error?.code === 'BROWSER_TAB_NOT_FOUND' && error.actionDispatched === false) descriptorTabFailures.add(error);
      throw error;
    }
    const resolved = resolveBrowserActionContext(owned, causality?.get(observationKey(owned.tabId)), actionContextTab(owned,status));
    const {observationReceipt: _observationReceipt, observationMode: _observationMode, ...target}=resolved;
    const observation = typeof browser.observeOperation === 'function'
      ? await browser.observeOperation(target, { signal: context.signal || signal, owner, ...(onTrace?{onTrace:traceForCall(call,context)}:{}) })
      : browser.status();
    const descriptor=await describeHostOperation({ ...call, arguments: target }, { browserObservation: observation, signal: context.signal || signal });
    traceForCall(call,context)?.({type:'browser.trace',layer:'handler',phase:'operation-described',descriptor});
    return descriptor;
  };
  handler.describeOperation = async (call, context = {}) => {
    try {
      return await describeOperation(call, context);
    } catch (cause) {
      // Description observes the page before the requested action is dispatched.
      const failure = cause instanceof Error ? cause : new Error(String(cause));
      throw Object.assign(failure, { actionDispatched: false, inputDispatched: false });
    }
  };
  const recoverySnapshot = async (call, context = {}) => {
    const args = normalizeBrowserFillRequest(typeof call.arguments === 'string' ? JSON.parse(call.arguments) : call.arguments);
    if (!containedBrowserAvailable(browser?.status?.())) throw Object.assign(fail('Contained browser recovery is unavailable.', 'BROWSER_UNAVAILABLE'), { actionDispatched: false });
    const {observationReceipt: _observationReceipt, observationMode: _observationMode, ...driverArgs}=args;
    const target = agentBrowserRequest(driverArgs, browser.status(), owner);
    const observation = typeof browser.observeOperation === 'function' ? await browser.observeOperation(target, { signal: context.signal || signal, owner, recoveryInspection: true, ...(onTrace?{onTrace:traceForCall(call,context)}:{}) }) : null;
    return { target, observation };
  };
  handler.captureRecoveryBinding = async (call, context = {}) => {
    const { target, observation } = await recoverySnapshot(call, context);
    const binding=createBrowserRecoveryBinding(call, target, observation);
    traceForCall(call,context)?.({type:'browser.trace',layer:'handler',phase:'recovery-bound',binding});
    return binding;
  };
  handler.revalidateRecoveryBinding = async (binding, call, context = {}) => {
    const { target, observation } = await recoverySnapshot(call, context);
    const result=assertBrowserRecoveryBinding(binding, call, target, observation);
    traceForCall(call,context)?.({type:'browser.trace',layer:'handler',phase:'recovery-revalidated',binding,result});
    return result;
  };
  handler.normalizeOperationResult = async (result, context = {}) => {
    let browserObservation;
    const args = typeof context.call?.arguments === 'string' ? JSON.parse(context.call.arguments) : context.call?.arguments;
    const bindings = [...new Map((context.criteria || []).flatMap(receiptBindingsForCriterion).map(binding => [browserReceiptBindingKey(binding), binding])).values()];
    if (result?.success === true && (bindings.length || context.descriptor?.commit || context.operationalReceipts === true && context.commitments?.length) && typeof browser.observeOperation === 'function') {
      let body;
      try { body = JSON.parse(result.contentItems?.find(item => item.type === 'inputText')?.text || '{}'); } catch {}
      if (body?.tabId && body?.documentId) try {
        const target = agentBrowserRequest({ action: 'read', tabId: body.tabId, browser: 'relay' }, browser.status(), owner);
        browserObservation = await browser.observeOperation(target, { signal: context.signal || signal, owner,
          expectedDocumentId: body.documentId, expectedUrl: body.url, receiptBindings: bindings, ...(onTrace?{onTrace:traceForCall(context.call,context)}:{}) });
      } catch { /* A changed or unavailable document supplies no confirmation. The actual tool result stays recorded. */ }
    }
    const normalized=await normalizeHostOperationResult(result, { ...context, browserObservation, signal: context.signal || signal });
    traceForCall(context.call,context)?.({type:'browser.trace',layer:'handler',phase:'operation-result-projection',original:result,result:normalized});
    return normalized;
  };
  handler.operationAdapter = 'relay_browser';
  handler.operationOwner = owner ? Object.freeze({ ...owner }) : null;
  handler.normalizeOperationalResult = (result, context = {}) => {
    const receiptBindings = (context.receiptBindings || []).map(normalizeOperationalReceiptBinding);
    // Independent receipt mappings reuse host extraction, not Planning admission.
    return handler.normalizeOperationResult(result, { ...context, operationalReceipts: true,
      criteria: receiptBindings.length ? [{ id: 'operational_receipt', kind: 'external-confirmation', receiptBindings }] : [] });
  };
  return handler;
}
