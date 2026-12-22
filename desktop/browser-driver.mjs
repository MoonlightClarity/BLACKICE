import {tabMarkChange,restoredTabMark,assertTabNotInUse} from '../lib/browser-in-use.mjs';
import {restoreBrowserCollections,organizeBrowserCollection} from '../lib/browser-collections.mjs';
import { credentialAuthenticationForm } from './browser-credential-authentication.mjs';
import { preparePressRequest } from '../lib/browser-key-contract.mjs';
import { BrowserWindow, session } from 'electron';
import {routeContainedDialogs} from './browser-dialog-routing.mjs';
import { ownershipAction, ownershipChange } from '../lib/browser-ownership.mjs';
import { sameBrowserOwner, conversationBrowserNode } from '../lib/browser-conversations.mjs';
import { returnTerminalBrowserTab } from '../lib/browser-owner-recovery.mjs';
import { EventEmitter } from 'node:events';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { browserURL, browserCredentialTarget, browserOwner, browserOwnerKey, browserWheelScroll, validateBrowserWheelScroll, validateBrowserPreview, validateBrowserUploadRequest, validateBrowserFillRequest, normalizeBrowserFillRequest, preserveBrowserCompletion } from '../lib/browser.mjs';
import { captureHiddenPage } from './browser-capture.mjs';
import { pdfViewerPointerOwner } from './browser-pdf-pointer.mjs';
import {CHROMIUM_PDF_VIEWER_URL, topLevelPdfViewer, readViewedPdf} from './browser-pdf-observation.mjs';
import { captureTabNavigation, primeTabNavigation, resumeTabNavigation, restoreDocumentScroll, tabNavigationCheckpoint, savedPageURL } from './browser-suspended-navigation.mjs';
import { browserActionDiagnostics } from './browser-action-diagnostics.mjs';
import { NativePasswordManager, passwordManagerURL, passwordManagerPreload } from './native-password-manager.mjs';
import { prepareBrowserCompatibility } from './browser-compatibility.mjs';
import { projectBrowserControlBinding, projectPointerEvidence, projectBrowserFailureDiagnostic } from '../lib/browser-reference-diagnostic.mjs';
import { BrowserDiagnostics } from '../lib/browser-diagnostics.mjs';
import { browserFieldEditOutcome } from '../lib/browser-field-edit-outcome.mjs';
import { BrowserTabDiagnostics, diagnosticText } from '../lib/browser-tab-diagnostics.mjs';
import { BrowserProtection, protectionOrigin } from '../lib/browser-protection.mjs';
import { BrowserSurfaceHost } from './browser-surface.mjs';
import { browserCheckableLabel, browserVisuallyHiddenCheckable } from './browser-checkable-label.mjs';
import { captureAccessibilityElements } from './browser-ax-tree.mjs';
import { resolveLocatorInFrame, selectLocatorMatch, paintScreenshotMarksInFrame, clearScreenshotMarksInFrame } from './browser-locators.mjs';
import { browserEditingHost, browserControlRole, browserControlDescriptor, browserPointerHitMatches, browserAssociatedFileInput } from './browser-control-identity.mjs';
import { browserLinkDescription } from './browser-link-description.mjs';
import { privateLinkText, publicLinkDescription } from '../lib/browser-observed-links.mjs';
import { browserFieldContext } from './browser-field-context.mjs';
import { renderedTextObservation } from './browser-rendered-text.mjs';
import { incompleteBrowserTextCapture } from '../lib/browser-filter-guidance.mjs';
import { browserPageStructure, BROWSER_STRUCTURE_LIMITS } from './browser-page-structure.mjs';
import { performProviderKeySource } from './provider-key-source.mjs';
import { inspectObservedFormControl, observePageReceiptRecords } from './browser-operation-observation.mjs';
import { decorateStoppedTabAdoption } from '../lib/browser-stopped-adoption.mjs';
import { BrowserSubmissionObservations } from './browser-submission-observation.mjs';
import { inspectCleanupDOM } from './browser-cleanup-dom.mjs';
import { browserReceiptBindingKey, describeHostOperation } from '../lib/operation-descriptors.mjs';

const rendererLinkDescription = `(el => (${browserLinkDescription})(el, value => (${publicLinkDescription})(value, ${privateLinkText})))`;
const rendererControlRole = `(el => (${browserControlRole})(el, ${browserEditingHost}))`;
const rendererControlDescriptor = `((el, role = (${rendererControlRole})(el)) => (${browserControlDescriptor})(el, role, ${browserEditingHost}))`;

const error = message => new Error(message);
// Evidence for one protocol command, never a claim about an entire operation.
const commandDispatched = Symbol('commandDispatched');
const pointerIdentityGuard = Symbol('pointerIdentityGuard');
const pointerGeometryRecovery=Symbol('pointerGeometryRecovery');
// Only this private host marker can establish that the requested pointer
// input was not sent. It never claims that scrolling/hovering had no effects.
const preWheelInput = Object.freeze({ inputDispatched: false, wheelStage: 'pre-wheel-input' });
function preservePrePointerRefusal(reason, action) {
  if(reason?.[pointerIdentityGuard]===true && reason?.[commandDispatched]!==true){
    if (action === 'scroll') Object.assign(reason, preWheelInput);
    else { reason.inputDispatched=false;reason.pointerStage='pre-pointer-identity'; }
  }
  return reason;
}
const capacityAdmissionRejected = Symbol('capacityAdmissionRejected');
const DEFAULT_FOLDER = 'folder_user';
// Refs stay bound to the observed DOM node for the current document. Retain a
// bounded recent set so separate filtered reads can be used together.
const MAX_OBSERVED_REFS = 800;
const TOP_NAVIGATION_QUIET_MS = 300;
const TOP_NAVIGATION_MAX_MS = 1500;
const EMPTY_NAVIGATION_RENDER_MS = 2000;
function emptyNavigationSnapshot(page) {
  return !page.frameErrors?.length && !page.frameCoverage && !page.pendingInteraction
    && page.frames?.[0]?.observation === 'no-content-observed'
    && page.frames.every(frame => frame.observation === 'no-content-observed' || frame.observation === 'not-rendered');
}
const blankPageURL = value => /^about:blank(?:[?#]|$)/.test(value || '');
// A data document is eligible for automatic renderer reclamation only with
// host open/read provenance, exact live document identity and native MIME
// evidence. Never treat a generic HTML or limited DOM scan as proof of safety.
const reloadableDataTypes = new Set(['text/plain','application/json','text/xml','application/xml','application/rss+xml','application/atom+xml']);
function inspectReloadableDataDocument() {
  try {
    const type = document.contentType;
    const walker = document.createTreeWalker(document, NodeFilter.SHOW_PROCESSING_INSTRUCTION);
    for (let node; (node = walker.nextNode());) if (node.target?.toLowerCase() === 'xml-stylesheet') return {eligible:false};
    if (document.readyState !== 'complete' || document.querySelector('script,iframe,frame,object,embed,portal,svg,form,input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"]')) return {eligible:false};
    return {eligible:true,type};
  } catch { return {eligible:false}; }
}
// Chromium's pierced DOM tree includes closed shadow roots, unlike page JS.
// Require a complete current native tree before reclaiming untouched HTML.
function inspectNativeReadOnlyHtml(tree,url) {
  const root=tree?.root;
  if(root?.nodeType!==9||root.documentURL!==url||!Array.isArray(root.children))return false;
  const stack=[root],seen=new Set();
  let scanned=0,body=false;
  const editingTags=new Set(['form','input','textarea','select','iframe','frame','object','embed','portal','webview']);
  const editingRoles=new Set(['textbox','combobox','searchbox','spinbutton','slider','checkbox','radio','switch','listbox']);
  while(stack.length){
    const node=stack.pop();
    if(!node||typeof node!=='object'||!Number.isInteger(node.nodeType)||!Number.isInteger(node.nodeId)||node.nodeId<=0||seen.has(node.nodeId)||++scanned>30000)return false;
    seen.add(node.nodeId);
    if(node.contentDocument||node.importedDocument)return false;
    if(node.nodeType===1){
      if(typeof node.localName!=='string'||!node.localName||!Array.isArray(node.attributes)||node.attributes.length%2)return false;
      const tag=node.localName.toLowerCase(),attrs=new Map();
      for(let i=0;i<node.attributes.length;i+=2){
        if(typeof node.attributes[i]!=='string'||typeof node.attributes[i+1]!=='string')return false;
        attrs.set(node.attributes[i].toLowerCase(),node.attributes[i+1]);
      }
      if(tag==='body')body=true;
      if(editingTags.has(tag)||attrs.has('contenteditable')&&attrs.get('contenteditable').toLowerCase()!=='false'||
        (attrs.get('role')||'').toLowerCase().split(/\s+/).some(role=>editingRoles.has(role))||
        (attrs.get('aria-multiline')||'').toLowerCase()==='true')return false;
    }
    const children=node.children||[];
    if(!Array.isArray(children)||node.childNodeCount!==undefined&&
      (!Number.isSafeInteger(node.childNodeCount)||node.childNodeCount!==children.length))return false;
    for(const key of ['shadowRoots','pseudoElements']){
      if(node[key]!==undefined&&!Array.isArray(node[key]))return false;
      if(node[key])for(const child of node[key])stack.push(child);
    }
    if(node.templateContent)stack.push(node.templateContent);
    for(const child of children)stack.push(child);
    if(stack.length+scanned>30000)return false;
  }
  return body;
}
const externalProtocol = value => !['http:', 'https:', 'file:', 'about:', 'chrome:', 'chrome-extension:', 'data:', 'blob:', 'javascript:'].includes(new URL(value).protocol);
const validId = value => typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,200}$/.test(value);
const ownerRecord = owner => owner ? { taskId: owner.taskId, runId: owner.runId, nodeId: owner.nodeId, ...(owner.conversationId ? { conversationId: owner.conversationId } : {}) } : null;
const sameOwner = sameBrowserOwner;
const sameWorkerOwner = (left, right) => left?.taskId === right?.taskId && left?.nodeId === right?.nodeId;
const folderName = value => {
  if (typeof value !== 'string' || !value.trim() || value.length > 200 || /[\u0000-\u001f\u007f]/.test(value)) throw Object.assign(error('Use a folder name from 1 to 200 characters.'), { code: 'BROWSER_FOLDER_VALIDATION', actionDispatched: false });
  return value.trim();
};
const capacityError = (message, code) => Object.assign(error(message), { code, actionDispatched: false, [capacityAdmissionRejected]: true });
// Native code/number are evidence; error prose is never a network-stage proof.
const nativeNavigationCodes = new Map([[-105, 'ERR_NAME_NOT_RESOLVED'], [-102, 'ERR_CONNECTION_REFUSED'], [-3, 'ERR_ABORTED']]);
function nativeNavigationFailure(code, errno) {
  const number = Number.isSafeInteger(errno) && errno < 0 && errno >= -100000 ? errno : undefined;
  const named = typeof code === 'string' && /^ERR_[A-Z0-9_]{1,75}$/.test(code) ? code : nativeNavigationCodes.get(number);
  const expected = named === 'ERR_NAME_NOT_RESOLVED' ? -105 : named === 'ERR_CONNECTION_REFUSED' ? -102 : undefined;
  const consistent = expected !== undefined && (number === undefined || number === expected);
  return { ...(named ? { navigationErrorCode: named } : {}), ...(number !== undefined ? { navigationErrorNumber: number } : {}),
    navigationStage: consistent ? named === 'ERR_NAME_NOT_RESOLVED' ? 'resolve' : 'connect' : 'other' };
}
function retainNavigationFailure(tab, message, facts, failedUrl, attempt) {
  tab.loadError = message;
  tab.navigationFailureRecord = { message, facts, failedUrl, attempt };
}
function navigationFailure(tab, actionDispatched, action, inputCompleted = false) {
  const record = tab.navigationFailureRecord?.message === tab.loadError ? tab.navigationFailureRecord : null;
  const attempt = record?.attempt;
  const navigationSource = action === 'open' && attempt?.explicit && attempt.initialBlank ? 'fresh-open'
    : ['navigate', 'reload', 'back', 'forward'].includes(action) ? 'explicit-navigation'
    : ['click', 'fill', 'select', 'upload', 'type', 'press', 'scroll', 'interaction'].includes(action) ? 'page-input'
    : ['read', 'snapshot', 'screenshot', 'wait'].includes(action) ? 'observation' : 'other';
  const facts = { navigationSource, ...(record?.facts || { navigationStage: 'other' }),
    ...(attempt ? { navigationSettled: attempt.settled === true, navigationRedirected: attempt.redirected === true,
      navigationCommitted: attempt.committed === true } : {}),
    ...(attempt?.changed ? { navigationStage: 'other' } : {}),
    ...(navigationSource === 'fresh-open' ? { inputDispatched: false } : inputCompleted ? { inputDispatched: true } : {}) };
  const navigation = !tab.providerKeyProtected && tab.purpose !== 'chat-mode' ? {
    tabId: tab.id, documentId: inputDocumentId(tab), requestedUrl: attempt?.requestedUrl || record?.failedUrl || tab.url,
    currentUrl: tab.window?.webContents?.getURL() || '', ...(record?.failedUrl ? { failedUrl: record.failedUrl } : {}),
  } : undefined;
  return Object.assign(error(`The browser could not load the requested page: ${String(tab.loadError || 'navigation failed').slice(0, 1000)}`),
    { code: 'BROWSER_NAVIGATION_FAILED', actionDispatched: actionDispatched === true, ...facts, ...(navigation ? { navigation } : {}) });
}
const rendererFailure = (tab, actionDispatched = false) => Object.assign(error(`This browser page stopped unexpectedly (${tab.rendererFailure?.reason || 'unknown'}). Reload or navigate this tab explicitly, then inspect it before repeating any action.`), { code: 'BROWSER_RENDERER_GONE', actionDispatched });
const disposedFrame = reason => /\brender frame was disposed\b/i.test(String(reason?.message || reason));
// Match ordinary file-picker metadata without changing the selected bytes/name.
const uploadMimeTypes = new Map(Object.entries({
  '.pdf': 'application/pdf', '.txt': 'text/plain', '.csv': 'text/csv',
  '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.rtf': 'application/rtf', '.odt': 'application/vnd.oasis.opendocument.text',
  '.xls': 'application/vnd.ms-excel', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint', '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.zip': 'application/zip', '.json': 'application/json',
}));
const uploadRejected = () => Object.assign(error('Delivery of the selected files could not be verified at this file input. Inspect the page before another upload.'), { code: 'BROWSER_UPLOAD_REJECTED' });
const uploadMetadata = list => Array.isArray(list) && Array.from(list).every(file => file && typeof file.name === 'string' && typeof file.type === 'string' && Number.isSafeInteger(file.size) && file.size >= 0);
const sameUploadFiles = (actual, expected) => actual.length === expected.length && expected.every((file, index) => { const value = actual[index]; return value && value.name === file.name && value.size === file.size && value.type === file.type; });
function validateUploadReceipt(receipt, files) {
  if (!uploadMetadata(receipt?.delivered) || !sameUploadFiles(receipt.delivered, files) || receipt.eventsDispatched !== true || !uploadMetadata(receipt.uploaded)) throw uploadRejected();
  // Sites may consume a File into application state and reset the native input.
  // Neither retaining nor clearing that input proves server-side acceptance.
  const retained = receipt.uploaded, unchanged = sameUploadFiles(retained, files);
  const inputSelection = unchanged ? 'retained' : retained.length ? 'changed_by_page' : 'cleared_by_page';
  return { delivered: receipt.delivered, retained, deliveryVerified: true, inputSelection, siteAcceptance: 'unconfirmed', inspectBeforeContinuing: true,
    ...(unchanged ? { uploaded: retained } : { warning: 'The page changed or cleared the file input after delivery. Inspect the page for an attachment or rejection before continuing. Do not repeat the upload based on this receipt.' }) };
}
const inputDocumentId = tab => `${tab.id}:${tab.revision}`;
const browserTraceScope = new AsyncLocalStorage();
function nativeTrace(context, phase, detail = {}) {
  if (typeof context?.onTrace !== 'function') return;
  try {
    let captured;
    try { captured=structuredClone({type:'browser.trace',layer:'driver',phase,action:context.action,
      privateInput:context.privateInput,nativeTraceScopeId:context.nativeTraceScopeId,
      parentNativeTraceScopeId:context.parentNativeTraceScopeId||null,...detail}); }
    catch { captured={type:'browser.trace',layer:'driver',phase:'trace-capture-unavailable',action:context.action,
      privateInput:context.privateInput,nativeTraceScopeId:context.nativeTraceScopeId,
      captureUnavailable:true,reason:'payload-not-cloneable'}; }
    const pending=context.onTrace(captured);
    if(typeof pending?.catch==='function')pending.catch(()=>{});
  } catch { /* Tracing never changes native dispatch or its returned result. */ }
}
const interactionError = () => Object.assign(error('This page is waiting for an explicit local dialog decision.'), { code: 'BROWSER_INTERACTION_PENDING' });
const interactionChanged = () => Object.assign(error('This exact browser interaction is no longer current. Inspect the page before continuing.'), { code: 'BROWSER_INTERACTION_CHANGED' });
const interactionText = value => typeof value === 'string' ? value.slice(0, 4096) : '';
const hasPendingDialogDecision = tab => tab.pendingInteraction?.kind === 'javascript_dialog'
  && ['prompt', 'confirm'].includes(tab.pendingInteraction.dialogType)
  && tab.pendingInteraction.status === 'pending' && !tab.pendingInteraction.automatic;
const authenticationChanged = () => Object.assign(error('This website sign-in request is no longer current. Inspect the selected tab before signing in.'), { code: 'BROWSER_AUTHENTICATION_CHANGED', status: 409 });
const authenticationFields = (details, authInfo, fallback) => {
  let page;
  for (const value of [details?.url, fallback]) try { const candidate = new URL(value); if (['http:', 'https:'].includes(candidate.protocol)) { page = candidate; break; } } catch {}
  const origin = page?.origin || '';
  const host = String(authInfo?.host || page?.hostname || '').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 255);
  const port = Number.isSafeInteger(authInfo?.port) && authInfo.port >= 1 && authInfo.port <= 65535 ? authInfo.port : null;
  return { origin, realm: String(authInfo?.realm || '').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 512),
    isProxy: authInfo?.isProxy === true, host, port, scheme: String(authInfo?.scheme || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32).toLowerCase(),
    // A challenge needs its site identity, not query strings or URL credentials.
    url: origin ? origin + '/' : '' };
};

const containedWindowOptions = browserSession => ({
  width: 1280, height: 900, useContentSize: true, show: false, focusable: false, skipTaskbar: true,
  frame: false, fullscreenable: false, minimizable: false, maximizable: false, backgroundColor: '#000000', autoHideMenuBar: true, title: 'BLACKICE contained browser',
  webPreferences: { session: browserSession, offscreen: true, nodeIntegration: false, contextIsolation: true, sandbox: false, webSecurity: true, webviewTag: false, backgroundThrottling: false, spellcheck: true, paintWhenInitiallyHidden: true, disableDialogs: false },
});
const cancel = signal => { if (signal?.aborted) throw Object.assign(error('Browser action cancelled.'), { name: 'AbortError' }); };
const nativeWaitTimeout = Symbol('native browser wait timed out');
const bounded = (promise, signal, ms = 12000) => new Promise((resolve, reject) => {
  let timer;
  const done = (fn, value) => { clearTimeout(timer); signal?.removeEventListener('abort', abort); fn(value); };
  const abort = () => done(reject, Object.assign(error('Browser action cancelled; inspect before repeating an action.'), { name: 'AbortError' }));
  timer = setTimeout(() => done(reject, Object.assign(error('The page did not respond. Inspect or reload before repeating an action.'), { [nativeWaitTimeout]: true })), ms);
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  Promise.resolve(promise).then(value => done(resolve, value), reason => done(reject, reason));
});

// The same function executes inside each frame, including cross-origin frames.
// No Node APIs, keys or local application handles are exposed to the page.
function pageSnapshot(key, prefix, query, readContext = false, describeControl, associatedFileInput, pointerHitMatches, controlRole, editRead, structureOptions, collectStructure, observeRenderedText, pageRequest, observeFieldContext, checkableLabel, isEditingHost, describeLink, visuallyHiddenCheckable, snapshotOptions) {
  let editedField;
  let state = globalThis[key];
  if (!state || state.document !== document || state.prefix !== prefix) state = globalThis[key] = { document, prefix, documentId: Math.random().toString(36).slice(2), elements: new Map(), identities: new Map(), descriptors: new WeakMap(), ids: new WeakMap(), next: 0 };
  const items = [], text = [], requestedScope = snapshotOptions?.scope || 'all'; let scanned = 0, truncated = false, visibleControlsUnderHiddenAncestor = 0;
  // Closed native disclosures may retain descendant layout boxes. Only the
  // first summary subtree is rendered until details.open becomes true.
  const hiddenByClosedDetails = element => {
    let child = element;
    for (let depth = 0; child && depth < 128; depth++) {
      const parent = child.assignedSlot || child.parentNode || child.parentElement || child.host;
      if (!parent) return false;
      if (parent.tagName === 'DETAILS' && !parent.open) {
        const summary = [...(parent.children || [])].find(node => node.tagName === 'SUMMARY');
        if (child !== summary) return true;
      }
      child = parent;
    }
    return false;
  };
  const normalized = value => String(value || '').replace(/\s+/g, ' ').trim();
  const contextual = Boolean(readContext && query), needle = String(query || '').toLowerCase();
  let previousText, following = 0, matches = 0, textScanned = 0, textIndex = 0, textChars = 0, lastTextIndex = -1;
  // This optional passage follows visible text nodes in traversal order. It
  // records adjacency only; it never creates refs or reads control values.
  let firstMatch = '', matchedPassage, passageNodes = 0, passageClipped = false;
  function observePassageText(node) {
    if (++passageNodes > 16000) return;
    const value = normalized(node.textContent);
    if (!value) return;
    if (!firstMatch) {
      const index = value.toLowerCase().indexOf(needle);
      if (index < 0) return;
      const start = Math.max(0, index - Math.max(0, 256 - needle.length));
      firstMatch = value.slice(start, start + 256).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, '');
      passageClipped = firstMatch !== value;
    } else {
      const followingText = value.slice(0, 256).replace(/[\uD800-\uDBFF]$/, '');
      matchedPassage = {match:firstMatch, followingText, truncated:passageClipped || followingText !== value};
    }
  }
  const excerpt = (value, position) => {
    if (value.length <= 2000) return value;
    truncated = true;
    const start = position === 'before' ? value.length - 1998 : position === 'match' ? Math.max(0, value.toLowerCase().indexOf(needle) - 200) : 0;
    return `${start ? '…' : ''}${value.slice(start, start + 1998)}${start + 1998 < value.length ? '…' : ''}`;
  };
  const appendText = (value, index) => {
    if (index <= lastTextIndex) return;
    if (lastTextIndex >= 0 && index > lastTextIndex + 1 && textChars < 21998) { text.push('…'); textChars += 2; }
    const remaining = 22000 - textChars - (text.length ? 1 : 0);
    if (remaining <= 0) { truncated = true; return; }
    text.push(value.slice(0, remaining)); textChars += Math.min(value.length, remaining) + (text.length > 1 ? 1 : 0); lastTextIndex = index;
    if (value.length > remaining) truncated = true;
  };
  let textDestination = text;
  const collectText = node => {
    if (contextual && (++textScanned > 16000 || textChars >= 22000)) { truncated = true; return; }
    const value = normalized(node.textContent); if (!value) return;
    if (!contextual) { if ((!query || value.toLowerCase().includes(needle)) && nodeInTextScope(node)) textDestination.push(value); return; }
    const index = textIndex++;
    const matching = value.toLowerCase().includes(needle);
    if (matching && matches < 12) {
      if (previousText) appendText(previousText.value, previousText.index);
      appendText(excerpt(value, 'match'), index); following = 8; matches++;
    } else {
      if (matching) truncated = true;
      if (following > 0) { appendText(excerpt(value, 'after'), index); following--; }
    }
    previousText = { value: excerpt(value, 'before'), index };
  };
  // These are observations at bounded points in this frame, not dispatch
  // permission or proof about an embedding iframe's visibility.
  const dialogContext = element => {
    try {
      const seen = new Set(); let node = element;
      while (node && seen.size < 128 && !seen.has(node)) {
        seen.add(node);
        const role = node.getAttribute?.('role'), nativeDialog = node.tagName === 'DIALOG';
        if (nativeDialog || role === 'dialog' || role === 'alertdialog') {
          const name = describeControl(node, role || 'dialog')[3].slice(0, 120);
          const context = { state: 'within-dialog', tag: node.tagName.toLowerCase(), role: role || 'dialog', ...(name ? { name } : {}) };
          const ariaModal = node.getAttribute('aria-modal');
          if (nativeDialog) {
            if (typeof node.matches !== 'function') return { ...context, modal: null, modalSource: 'measurement-unavailable', diagnosticFailures: [{ stage: 'native-modal', category: 'api-unavailable' }] };
            try {
              if (node.matches(':modal')) return { ...context, modal: true, modalSource: 'native' };
            } catch {
              return { ...context, modal: null, modalSource: 'measurement-unavailable', diagnosticFailures: [{ stage: 'native-modal', category: 'exception' }] };
            }
          }
          const declaredModal = ariaModal === 'true' || ariaModal === 'false';
          return { ...context, modal: declaredModal ? ariaModal === 'true' : nativeDialog ? false : null, modalSource: declaredModal ? 'aria' : nativeDialog ? 'native' : 'not-declared' };
        }
        node = node.assignedSlot || node.parentNode || node.host || null;
      }
      return node ? { state: 'measurement-unavailable', diagnosticFailures: [{ stage: 'dialog-ancestors', category: seen.has(node) ? 'cycle' : 'depth-limit' }] } : { state: 'outside-dialog' };
    } catch {
      return { state: 'measurement-unavailable', diagnosticFailures: [{ stage: 'dialog-context', category: 'exception' }] };
    }
  };
  const observePointer = (el, box, labelSurface) => {
    const observation = { scope: 'frame-local', state: 'measurement-unavailable' };
    const failure = (stage, category) => {
      observation.diagnosticFailures ||= [];
      if (!observation.diagnosticFailures.some(item => item.stage === stage && item.category === category))
        observation.diagnosticFailures.push({ stage, category });
    };
    try {
      const bx = Number.isFinite(box?.left) ? box.left : box?.x, by = Number.isFinite(box?.top) ? box.top : box?.y;
      if (!Number.isFinite(box?.width) || !Number.isFinite(box?.height)) { failure('geometry', 'invalid-measurement'); return observation; }
      if (!(box.width > 0 && box.height > 0)) return { ...observation, state: 'no-area' };
      if (![bx, by, globalThis.innerWidth, globalThis.innerHeight].every(Number.isFinite) || !(innerWidth > 0 && innerHeight > 0)) { failure('viewport-geometry', 'invalid-measurement'); return observation; }
      const left = Math.max(0, bx), topEdge = Math.max(0, by);
      const right = Math.min(innerWidth, Number.isFinite(box.right) ? box.right : bx + box.width), bottom = Math.min(innerHeight, Number.isFinite(box.bottom) ? box.bottom : by + box.height);
      if (!(right > left && bottom > topEdge)) return { ...observation, state: 'offscreen' };
      if (typeof document.elementFromPoint !== 'function' || typeof pointerHitMatches !== 'function') { failure('hit-test', 'api-unavailable'); return observation; }
      const covererNodes = [], points = observation.points = [];
      let incomplete = false;
      // Keep the same bounded interior grid as prepare. Observation neither
      // reveals the target nor replaces the later independent native check.
      for (const [fx, fy] of [[.5,.5],[.22,.5],[.78,.5],[.5,.22],[.5,.78],[.22,.22],[.78,.22],[.22,.78],[.78,.78]]) {
        const x = left + (right - left) * fx, y = topEdge + (bottom - topEdge) * fy;
        const point = { x, y, hit: 'measurement-unavailable' }; points.push(point);
        try {
          const hit = document.elementFromPoint(x, y);
          if (!hit) { point.hit = 'none'; incomplete = true; failure('hit-test', 'no-hit'); continue; }
          const diagnostic = {};
          const matched = pointerHitMatches(el, hit, { x, y }, diagnostic)
            || (labelSurface && checkableLabel(el, hit) === labelSurface);
          for (const item of diagnostic.diagnosticFailures || []) failure(item.stage, item.category);
          if (matched) { point.hit = 'target'; observation.state = 'sampled-hit'; return observation; }
          if (!['unrelated', 'shadow-hit-unrelated'].includes(diagnostic.pointerHitRelationship)) {
            incomplete = true; failure('hit-relationship', diagnostic.pointerHitRelationship || 'unavailable'); continue;
          }
          point.hit = 'other';
          let coverer = covererNodes.indexOf(hit);
          if (coverer < 0 && covererNodes.length < 3) {
            const descriptor = describeControl(hit);
            const record = { tag: String(hit.tagName || '').toLowerCase(), role: descriptor[2], ...(descriptor[3] ? { name: descriptor[3].slice(0, 120) } : {}), dialogContext: dialogContext(hit) };
            coverer = covererNodes.push(hit) - 1;
            (observation.coverers ||= []).push(record);
          }
          if (coverer >= 0) point.coverer = coverer;
          else observation.coverersTruncated = true;
        } catch {
          incomplete = true; failure('hit-test', 'exception');
        }
      }
      if (!incomplete) observation.state = 'covered-at-sampled-points';
      return observation;
    } catch {
      failure('pointer-observation', 'exception'); return observation;
    }
  };

  // Focus and semantic regions describe this frame's current UI, not a guessed
  // popup/controller relationship. A standalone listbox is useful even when
  // the site declares no aria-expanded or aria-controls attribute.
  let focusedElement = document.activeElement;
  const interactionRoots = [document], interactionRegions = [], regionNodes = new Map();
  const declaredRegions = [], interactionFailures = [], regionCandidates = new Set();
  let interactionTruncated = false;
  const interactionFailure = (stage, category) => {
    if (!interactionFailures.some(item => item.stage === stage && item.category === category))
      interactionFailures.push({ stage, category });
  };
  try {
    const seen = new Set();
    while (focusedElement?.shadowRoot?.activeElement && seen.size < 16 && !seen.has(focusedElement)) {
      seen.add(focusedElement); interactionRoots.push(focusedElement.shadowRoot);
      focusedElement = focusedElement.shadowRoot.activeElement;
    }
    if (focusedElement?.shadowRoot?.activeElement) {
      interactionTruncated = true;
      interactionFailure('focused-element', seen.size >= 16 ? 'depth-limit' : 'cycle');
      focusedElement = null;
    }
    if (focusedElement === document.body || focusedElement === document.documentElement) focusedElement = null;
  } catch { interactionFailure('focused-element', 'exception'); }
  const regionSelector = 'dialog[open],[role="dialog"],[role="alertdialog"],[role="listbox"],[role="menu"],[popover]';
  const addRegion = (element, source) => {
    if (hiddenByClosedDetails(element)) return null;
    if (regionNodes.has(element)) return regionNodes.get(element);
    if (regionCandidates.has(element)) return null;
    if (regionCandidates.size >= 64 || interactionRegions.length >= 8) { interactionTruncated = true; return null; }
    regionCandidates.add(element);
    try {
      const style = getComputedStyle(element), box = element.getBoundingClientRect();
      if (style.display === 'none' || ['hidden','collapse'].includes(style.visibility) || style.opacity === '0') return null;
      const pointer = observePointer(element, box);
      for (const failure of pointer.diagnosticFailures || []) interactionFailure('region-' + failure.stage, failure.category);
      if (pointer.state !== 'sampled-hit') return null;
      const role = controlRole(element), name = describeControl(element, role)[3].slice(0, 120);
      const region = { id: 'region-' + (interactionRegions.length + 1), tag: element.tagName.toLowerCase(),
        ...(role ? { role } : {}), ...(name ? { name } : {}), source };
      interactionRegions.push(region); regionNodes.set(element, region);
      return region;
    } catch { interactionFailure('interaction-region', 'exception'); return null; }
  };
  const semanticRegion = element => {
    const role = element.getAttribute('role');
    if (element.tagName === 'DIALOG' && element.open) return addRegion(element, 'native-dialog');
    if (['dialog','alertdialog','listbox','menu'].includes(role)) return addRegion(element, 'role');
    if (element.hasAttribute('popover')) {
      try { if (element.matches(':popover-open')) return addRegion(element, 'native-popover'); }
      catch { interactionFailure('native-popover', 'measurement-unavailable'); }
    }
    return null;
  };
  try {
    // Prioritize the focused region before unrelated visible semantic regions.
    let ancestor = focusedElement;
    for (let depth = 0; ancestor && depth < 128; depth++, ancestor = ancestor.assignedSlot || ancestor.parentNode || ancestor.host)
      if (ancestor.nodeType === 1 && ancestor.matches(regionSelector)) semanticRegion(ancestor);
    const controllers = new Set(focusedElement ? [focusedElement] : []), semanticCandidates = [];
    let discovered = 0;
    // Do not materialize an unbounded selector result before applying limits.
    // Closed popovers count as candidates, and all discovery roots share one
    // element budget. Open shadow roots are limited to the observed focus path.
    for (const root of interactionRoots) {
      const stack = [{ children: root === document ? [document.documentElement] : root.children || [], index: 0 }];
      while (stack.length && discovered < 16000) {
        const branch = stack[stack.length - 1];
        if (branch.index >= branch.children.length) { stack.pop(); continue; }
        const element = branch.children[branch.index++];
        if (!element?.tagName || hiddenByClosedDetails(element)) continue;
        discovered++;
        if (element.getAttribute('aria-expanded') === 'true' &&
            (element.getAttribute('aria-controls') || element.getAttribute('aria-owns'))) {
          if (controllers.size < 16) controllers.add(element); else interactionTruncated = true;
        }
        if (element.matches(regionSelector)) {
          if (semanticCandidates.length < 64) semanticCandidates.push(element); else interactionTruncated = true;
        }
        if (element.shadowRoot?.children?.length) {
          if (stack.length < 128) stack.push({ children: element.shadowRoot.children, index: 0 }); else interactionTruncated = true;
        }
        if (element.children?.length) {
          if (stack.length < 128) stack.push({ children: element.children, index: 0 }); else interactionTruncated = true;
        }
      }
      if (stack.length) interactionTruncated = true;
    }
    for (const controller of controllers) for (const attribute of ['aria-controls','aria-owns']) {
      const ids = String(controller.getAttribute(attribute) || '').trim().split(/\s+/).filter(Boolean);
      if (ids.length > 8) interactionTruncated = true;
      for (const id of ids.slice(0, 8)) {
        const target = controller.getRootNode().getElementById?.(id);
        if (!target) continue;
        const region = addRegion(target, attribute);
        if (region && declaredRegions.length < 16) declaredRegions.push({ controller, attribute, region: region.id });
        else if (region) interactionTruncated = true;
      }
    }
    for (const element of semanticCandidates) semanticRegion(element);
  } catch { interactionFailure('interaction-regions', 'exception'); }
  const containingRegion = element => {
    const seen = new Set();
    for (let node = element; node && seen.size < 128 && !seen.has(node); node = node.assignedSlot || node.parentNode || node.host) {
      seen.add(node); if (regionNodes.has(node)) return regionNodes.get(node).id;
    }
    return null;
  };
  const nodeInTextScope = node => {
    if (requestedScope === 'all') return true;
    const targetEl = node?.nodeType === 1 ? node : node?.parentElement;
    if (!targetEl) return false;
    if (requestedScope === 'dialog') return dialogContext(targetEl)?.state === 'within-dialog' || Boolean(containingRegion(targetEl));
    if (requestedScope === 'main') return Boolean(targetEl.closest?.('main,[role="main"]')) || dialogContext(targetEl)?.state === 'within-dialog' || Boolean(containingRegion(targetEl));
    if (requestedScope === 'viewport') {
      const b = targetEl.getBoundingClientRect?.();
      return Boolean(b && b.right > 0 && b.bottom > 0 && b.left < innerWidth && b.top < innerHeight && (b.width > 0 || b.height > 0));
    }
    return true;
  };
  const visited = new Set(), priorityText = new Map();
  function walk(root, hiddenAncestor = false, passageEligible = true, readOwnText = true) {
    const includeText = query && !readContext && passageEligible && !items.length && !matchedPassage && passageNodes < 16000;
    const readTextNodes = includeText || (!query && readOwnText);
    for (const el of (readTextNodes ? root.childNodes || root.children : root.children) || []) {
      if (hiddenByClosedDetails(el)) continue;
      if (el.nodeType === 3) {
        if (!query) collectText(el);
        else if (!items.length && !matchedPassage && passageNodes < 16000) observePassageText(el);
        continue;
      }
      if (!el.tagName) continue;
      if (visited.has(el)) {
        const saved = priorityText.get(el);
        if (saved) {
          for (const value of saved) textDestination.push(value);
          priorityText.delete(el);
        }
        continue;
      }
      visited.add(el);
      if (++scanned > 16000 || items.length >= 300) { truncated = true; return; }
      if (['SCRIPT','STYLE','NOSCRIPT','TEMPLATE'].includes(el.tagName)) continue;
      const style = getComputedStyle(el);
      const associatedUpload = associatedFileInput?.(el) === true;
      if (style.display === 'none' && !associatedUpload) continue;
      // Unlike display:none, visibility is inherited and descendants can
      // override it. Keep walking without exposing the hidden node itself.
      if (style.visibility === 'hidden' && !associatedUpload) {
        if (el.shadowRoot) walk(el.shadowRoot, true, false, false);
        walk(el, true, false, false);
        continue;
      }
      const role = controlRole(el);
      const editor = isEditingHost?.(el) === true;
      const namedContainer = !!(el.getAttribute('aria-label') || el.getAttribute('aria-labelledby'));
      // Expose the real scroll containers in modern SPAs whose document root cannot scroll.
      // They receive ordinary document-bound refs; the agent can select one for scroll(ref).
      const scrollableY = ['auto','scroll','overlay'].includes(style.overflowY) && el.scrollHeight > el.clientHeight + 1;
      const scrollableX = ['auto','scroll','overlay'].includes(style.overflowX) && el.scrollWidth > el.clientWidth + 1;
      const scrollable = el !== document.documentElement && el !== document.body && (scrollableY || scrollableX);
      // Live announcements are text, not pointer targets solely because they have an ARIA role.
      const announcement = role === 'log' || role === 'status';
      const announcementControl = announcement && (['A','BUTTON','INPUT','SELECT','TEXTAREA','SUMMARY'].includes(el.tagName)
        || el.hasAttribute('tabindex') || typeof el.onclick === 'function'
        || (style.cursor === 'pointer' && style.pointerEvents !== 'none' && (!el.parentElement || getComputedStyle(el.parentElement).cursor !== 'pointer')));
      const control = (!!role && (!announcement || announcementControl) && (namedContainer || !/^(main|navigation|region|list|listitem|article|group|presentation|none|rowgroup|table|grid)$/.test(role))) || editor || el.tabIndex >= 0 || el.tagName === 'CANVAS' || scrollable;
      // Reading every ancestor's innerText/geometry can repeatedly lay out a
      // large feed. Only controls need boxes and accessible names.
      const nativeBox = control ? el.getBoundingClientRect() : null;
      const labelSurface = nativeBox && (visuallyHiddenCheckable ? visuallyHiddenCheckable(el) : !(nativeBox.width > 0 && nativeBox.height > 0)) ? checkableLabel?.(el) : null;
      const box = labelSurface ? labelSurface.getBoundingClientRect() : nativeBox;
      const uploadOnly = associatedUpload && (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || !box || !(box.width > 0 || box.height > 0));
      if (uploadOnly || box && (box.width > 0 || box.height > 0)) {
        const identity = describeControl(el, role), label = identity[3];
        const descriptor = JSON.stringify(identity);
        let ref = state.ids.get(el);
        if (!ref || state.descriptors.get(el) !== descriptor || (state.checkableLabels?.get(el) || null) !== (labelSurface || null)) {
          if (ref) { state.elements.delete(ref); state.identities.delete(ref); }
          if (labelSurface) (state.checkableLabels ||= new WeakMap()).set(el, labelSurface);
          else state.checkableLabels?.delete(el);
          ref = `${prefix}:${state.documentId}:${++state.next}`; state.ids.set(el, ref); state.descriptors.set(el, descriptor);
        }
        // An unlabeled control can still be found by its actual input type.
        const value = 'value' in el ? String(el.value) : editor ? el.textContent : undefined;
        const supportsMaxLength = el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' && ['text','search','tel','url','email','password'].includes(el.type);
        const maxLength = supportsMaxLength && Number.isSafeInteger(el.maxLength) && el.maxLength >= 0 ? el.maxLength : undefined;
        const fieldContext = observeFieldContext?.(el, label, isEditingHost);
        const matches = !query || `${label} ${value ?? ''}`.toLowerCase().includes(needle)
          || (fieldContext && Object.values(fieldContext).some(part => part.toLowerCase().includes(needle)))
          || (typeof el.type === 'string' && el.type.toLowerCase().includes(needle)) || (scrollable && /scroll|region/.test(needle));
        const dContext = matches ? dialogContext(el) : null;
        const interactionRegion = matches ? containingRegion(el) : null;
        const scopeOk = !matches || requestedScope === 'all'
          || (requestedScope === 'dialog' && (dContext?.state === 'within-dialog' || Boolean(interactionRegion)))
          || (requestedScope === 'main' && (Boolean(el.closest?.('main,[role="main"]')) || dContext?.state === 'within-dialog' || Boolean(interactionRegion)))
          || (requestedScope === 'viewport' && Boolean(box && box.right > 0 && box.bottom > 0 && box.left < innerWidth && box.top < innerHeight));
        if (matches && scopeOk) {
          // The native host consumes this one control's readback before publishing
          // frames. Only the opaque ref and length limit enter this renderer.
          if (ref === editRead?.ref && typeof value === 'string') {
            const observed = editor ? String(el.innerText ?? value) : value;
            editedField = { value: observed.slice(0, editRead.limit), length: observed.length,
              type: editor ? 'contenteditable' : el.tagName === 'TEXTAREA' ? 'textarea' : el.type,
              multiple: el.multiple === true, role,
              ...(maxLength === undefined ? {} : { maxLength }),
              ...(editor && value !== observed ? { textContent: value.slice(0, editRead.limit), textLength: value.length } : {}) };
          }
          state.elements.delete(ref); state.elements.set(ref, el); state.identities.set(ref, descriptor);
          if (hiddenAncestor) visibleControlsUnderHiddenAncestor++;
          // Only report browser-declared requirements, not label punctuation or inferred server rules.
          const ariaRequired = el.getAttribute('aria-required');
          const required = el.matches?.(':required') || ariaRequired === 'true' ? true
            : el.matches?.(':optional') || ariaRequired === 'false' ? false : undefined;
          const ariaChecked = ['checkbox','radio','switch'].includes(role) ? el.getAttribute('aria-checked') : null;
          const ariaSelected = role === 'option' ? el.getAttribute('aria-selected') : null;
          const ariaReadOnly = el.getAttribute('aria-readonly');
          const formOwner = 'form' in el ? el.form : el.closest?.('form');
          let formOwnerRef, valueRevision;
          if (formOwner) {
            state.formOwners ||= new WeakMap();
            formOwnerRef = state.formOwners.get(formOwner);
            if (!formOwnerRef) {
              state.nextFormOwner = (state.nextFormOwner || 0) + 1;
              formOwnerRef = 'form-' + state.documentId + '-' + state.nextFormOwner;
              state.formOwners.set(formOwner, formOwnerRef);
            }
          }
          // A long field is truncated in the public snapshot. An opaque per-control
          // revision lets a later observation prove its complete value stayed equal.
          if (typeof value === 'string' && value.length >= 300 && value.length <= 16384) {
            state.longFieldValues ||= new WeakMap();
            let observed = state.longFieldValues.get(el);
            if (!observed || observed.value !== value) {
              state.nextFieldRevision = (state.nextFieldRevision || 0) + 1;
              observed = {value, revision:state.nextFieldRevision};
              state.longFieldValues.set(el,observed);
            }
            valueRevision = observed.revision;
          } else state.longFieldValues?.delete(el);
          const linkDescription = el.tagName === 'A' ? describeLink?.(el) : undefined;
          items.push({ ref, ...(formOwnerRef ? { formOwnerRef } : {}), ...(valueRevision ? { valueRevision } : {}), ...(el === focusedElement ? { focused: true } : {}), ...(interactionRegion ? { interactionRegion } : {}), pointerObservation: observePointer(el, box, labelSurface), dialogContext: dContext || dialogContext(el), ...(uploadOnly ? { uploadOnly: true, hidden: true } : {}), role: role || (editor ? 'textbox' : el.tagName === 'CANVAS' ? 'canvas' : scrollable ? 'scroll-region' : 'element'), name: label, ...(fieldContext ? { fieldContext } : {}), ...(linkDescription ? { linkDescription } : {}), tag: el.tagName.toLowerCase(), ...(scrollable ? { scrollable: true, scroll: { x: el.scrollLeft, y: el.scrollTop, maxX: Math.max(0, el.scrollWidth - el.clientWidth), maxY: Math.max(0, el.scrollHeight - el.clientHeight) } } : {}), ...(el.type ? { type: el.type } : {}), ...(required === undefined ? {} : { required }), ...(value === undefined ? {} : { value: value.slice(0, 300) }), disabled: Boolean(el.disabled || el.matches?.(':disabled') || el.getAttribute('aria-disabled') === 'true'), ...(el.tagName === 'INPUT' && ['radio','checkbox'].includes(el.type) && typeof el.checked === 'boolean' ? { checked: el.checked } : {}),
            ...(el.tagName === 'INPUT' && ['checkbox','radio'].includes(el.type) && el.willValidate &&
              typeof el.validity?.valueMissing === 'boolean' ? {valueMissing:el.validity.valueMissing,
                ...(el.type === 'radio' && el.name && el.name.length <= 200 ? {radioGroup:el.name} : {})} : {}),
            ...(!(el.tagName==='INPUT' && ['checkbox','radio'].includes(el.type)) && ['true','false'].includes(ariaChecked) ? {checked:ariaChecked==='true'} : {}),
            ...(role==='checkbox' && ariaChecked==='mixed' && el.tagName!=='INPUT' ? {checked:'mixed'} : {}),
            ...(['true','false'].includes(ariaSelected) ? {selected:ariaSelected==='true'} : {}),
            ...(maxLength === undefined ? {} : { maxLength }),
            ...((['INPUT','TEXTAREA'].includes(el.tagName) && el.readOnly===true) || ariaReadOnly==='true' ? {readOnly:true} : ariaReadOnly==='false' ? {readOnly:false} : {}),
            ...(el.tagName === 'SELECT' && el.type === 'select-one' && Number.isSafeInteger(el.selectedIndex) ? { selectedIndex: el.selectedIndex } : {}),
            ...(['INPUT','SELECT','TEXTAREA','BUTTON'].includes(el.tagName) && el.form ?
              (el.form.id && el.form.id.length <= 200 ? { formId: el.form.id } : { hasFormOwner: true }) : {}), ...(el.getAttribute('aria-expanded') ? { expanded: el.getAttribute('aria-expanded') } : {}), ...(el.tagName === 'A' ? { href: el.href } : {}), ...(el.tagName === 'SELECT' ? { options: [...el.options].slice(0, 80).map(o => ({ value: o.value, label: o.label })) } : {}) });
        }
      }
      if (query) for (const node of el.childNodes) if (node.nodeType === 3 && !hiddenByClosedDetails(node)) {
        if (contextual && (textScanned >= 16000 || textChars >= 22000)) { truncated = true; break; }
        collectText(node);
      }
      const allowPassage = includeText && !items.length && !matchedPassage && !uploadOnly && !el.isContentEditable &&
        !['INPUT','TEXTAREA','SELECT','OPTION'].includes(el.tagName) && !el.hidden &&
        el.getAttribute('aria-hidden') !== 'true' && style.visibility !== 'collapse' &&
        style.contentVisibility !== 'hidden' && style.opacity !== '0';
      if (el.shadowRoot) walk(el.shadowRoot, hiddenAncestor, allowPassage);
      walk(el, hiddenAncestor, allowPassage);
    }
  }
  // Unfiltered observations visit the actual focus and sampled semantic regions
  // first, so a late portal survives the same 300-control/16000-node budget.
  // Save each priority subtree's text until its place in the document walk.
  // This preserves reading order without measuring or walking that subtree twice.
  const landmarkEditors = [];
  try {
    for (const node of document.querySelectorAll('main, [role="main"], [role="textbox"], [contenteditable]:not([contenteditable="false"]), textarea')) {
      landmarkEditors.push(node);
      if (landmarkEditors.length >= 16) break;
    }
  } catch {}
  const activePriority = focusedElement && focusedElement !== document.body && focusedElement !== document.documentElement ? focusedElement : null;
  for (const node of new Set([activePriority, ...regionNodes.keys(), ...landmarkEditors].filter(Boolean))) {
    if (visited.has(node)) continue;
    let hiddenAncestor = false, ancestor = node.parentElement;
    for (let depth = 0; ancestor && depth < 128; depth++, ancestor = ancestor.parentElement)
      if (getComputedStyle(ancestor).visibility === 'hidden') hiddenAncestor = true;
    if (!query) {
      textDestination = [];
      walk({ children: [node] }, hiddenAncestor, false);
      if (textDestination.length) priorityText.set(node, textDestination);
    } else {
      walk({ children: [node] }, hiddenAncestor, !readContext);
    }
  }
  textDestination = text;
  walk(document.documentElement);
  const deliveredRefs = new Set(items.map(item => item.ref));
  const focusedRef = focusedElement && state.ids.get(focusedElement);
  const relationships = declaredRegions.flatMap(({controller, attribute, region}) => {
    const controllerRef = state.ids.get(controller);
    return deliveredRefs.has(controllerRef) ? [{ controllerRef, attribute, region }] : [];
  });
  const interactionContext = interactionRegions.length || deliveredRefs.has(focusedRef) || interactionFailures.length || interactionTruncated
    ? { scope: 'frame-local', regions: interactionRegions, ...(deliveredRefs.has(focusedRef) ? { focusedRef } : {}),
      ...(relationships.length ? { relationships } : {}), ...(interactionTruncated ? { truncated: true } : {}),
      ...(interactionFailures.length ? { diagnosticFailures: interactionFailures } : {}) } : null;
  // Keep recently observed connected elements across filtered reads in this
  // exact renderer document. Never remap a ref to a replacement DOM node.
  for (const [ref, element] of state.elements) if (!element?.isConnected) { state.elements.delete(ref); state.identities.delete(ref); }
  while (state.elements.size > 800) { const ref = state.elements.keys().next().value; state.elements.delete(ref); state.identities.delete(ref); }
  const semanticRecords = [];
  let semanticChars = 0, semanticTruncated = false;
  for (const node of document.querySelectorAll('output,[role="status"],[role="alert"],tr')) {
    if (hiddenByClosedDetails(node)) continue;
    if (semanticRecords.length >= 40) { semanticTruncated = true; break; }
    const style = getComputedStyle(node), box = node.getBoundingClientRect();
    if (style.display === 'none' || style.visibility === 'hidden' || !(box.width || box.height)) continue;
    let selector;
    if (node.id && document.querySelectorAll('#' + CSS.escape(node.id)).length === 1) selector = '#' + CSS.escape(node.id);
    else {
      const pieces = []; let current = node;
      while (current?.nodeType === 1 && pieces.length < 8) {
        const siblings = current.parentElement ? [...current.parentElement.children].filter(value => value.tagName === current.tagName) : [current];
        pieces.unshift(current.tagName.toLowerCase() + ':nth-of-type(' + (siblings.indexOf(current) + 1) + ')'); current = current.parentElement;
      }
      selector = pieces.join(' > ');
    }
    if (document.querySelectorAll(selector).length !== 1) continue;
    const attributes = Object.fromEntries([...node.attributes].filter(attr => /^(?:data-[a-z0-9_.:-]+|id|role|class)$/.test(attr.name)).slice(0, 20).map(attr => [attr.name, attr.value.slice(0, 512)]));
    const record = { selector, tag: node.tagName.toLowerCase(), attributes, text: String(node.innerText || node.textContent || '').trim().slice(0, 1000) };
    semanticChars += JSON.stringify(record).length;
    if (semanticChars > 12000) { semanticTruncated = true; break; }
    semanticRecords.push(record);
  }
  const forms = [...document.forms].slice(0, 20).map(form => ({
    action: form.action, method: form.method, fields: [...form.elements].filter(field => field.name).slice(0, 100).map(field => ({ name: field.name.slice(0, 256), type: field.type || field.tagName.toLowerCase() }))
  }));
  const validation = [...document.querySelectorAll('input,select,textarea')].filter(field => (field.validity?.valid === false || field.getAttribute('aria-invalid') === 'true')).slice(0, 100)
    .map(field => ({ name: String(field.name || field.id || '').slice(0, 256), message: String(field.validationMessage || field.getAttribute('aria-errormessage') || '').slice(0, 1000) }));
  const joinedText = text.join('\n');
  let outputText = joinedText.slice(0, 22000), textPage, renderedMatch;
  if (outputText.length < joinedText.length) truncated = true;
  const needsPage = pageRequest && (pageRequest.after !== null || truncated);
  if (observeRenderedText && (pageRequest?.after != null || requestedScope === 'all') && (needsPage || query && !outputText.toLowerCase().includes(needle))) {
    const native = observeRenderedText(document.documentElement, query, pageRequest?.after ?? 0, readContext);
    if (native) {
      outputText = native.text;
      textPage = native.textPage;
      renderedMatch = native.match;
      if (textPage?.nextAfter != null) truncated = true;
    } else if (needsPage && pageRequest.after !== null) {
      outputText = '';
      textPage = { unavailable: true };
      truncated = true;
    }
  }
  const structure = structureOptions ? collectStructure(document.documentElement, { query, controls: items, refForElement: element => state.ids.get(element), limits: structureOptions }) : null;
  return { ...(interactionContext ? { interactionContext } : {}), ...(structure ? { structure } : {}), ...(editedField ? { editedField } : {}), title: document.title, url: location.href, elements: items, text: outputText, ...(textPage ? { textPage } : {}), truncated, ...(!items.length && matchedPassage ? {matchedPassage} : {}), ...(visibleControlsUnderHiddenAncestor ? { observationDiagnostics: { visibleControlsUnderHiddenAncestor } } : {}), ...(semanticRecords.length ? { semanticRecords, semanticTruncated } : {}), ...(forms.length ? { forms } : {}), ...(validation.length ? { validation } : {}), readyState: document.readyState, ...(contextual ? { textContext: renderedMatch ? { matches: 1, source: 'rendered-text', offset: renderedMatch.offset } : { matches, before: 1, after: 8 } } : {}) };
}

async function smoothPageScroll(target, top, left, inspectDiagnostics) {
  // A directional scroll must move the actual content, not just acknowledge
  // a request to a non-scrollable document root. Modern apps commonly keep
  // document scrolling disabled and host their feed inside a nested scroller.
  // Resolve from the visible viewport's hit-tested ancestry, not site names,
  // selectors, or a guessed application-specific DOM structure.
  const doc = target?.ownerDocument || globalThis.document;
  const root = doc?.scrollingElement || doc?.documentElement;
  const axis = top !== 0 ? 'y' : left !== 0 ? 'x' : null;
  let destination = target, scrollTarget;
  const rootExtent = axis === 'y' ? target?.scrollHeight - target?.clientHeight
    : axis === 'x' ? target?.scrollWidth - target?.clientWidth : 0;
  const rootPos = axis === 'y' ? target?.scrollTop : axis === 'x' ? target?.scrollLeft : 0;
  const rootDelta = axis === 'y' ? top : left;
  const rootAvailable = Number.isFinite(rootExtent) && Number.isFinite(rootPos) ? (rootDelta > 0 ? rootExtent - rootPos : rootPos) : 0;
  if (axis && target === root && Number.isFinite(rootExtent) && (rootExtent <= 1 || rootAvailable <= 0.5)
      && typeof doc?.elementFromPoint === 'function') {
    const view = doc.defaultView || globalThis;
    const x = view.innerWidth / 2, y = view.innerHeight / 2;
    if (Number.isFinite(x) && Number.isFinite(y) && x > 0 && y > 0) {
      const seen = new Set();
      let node = doc.elementFromPoint(x, y);
      for (let depth = 0; node && depth < 64 && !seen.has(node); depth++) {
        seen.add(node);
        if (node !== root && node !== doc.body && typeof node.scrollBy === 'function') {
          const style = view.getComputedStyle(node);
          const overflow = axis === 'y' ? style.overflowY : style.overflowX;
          const extent = axis === 'y' ? node.scrollHeight - node.clientHeight : node.scrollWidth - node.clientWidth;
          const position = axis === 'y' ? node.scrollTop : node.scrollLeft;
          const delta = axis === 'y' ? top : left;
          const available = delta > 0 ? extent - position : position;
          if (['auto','scroll','overlay'].includes(overflow) && Number.isFinite(extent)
              && Number.isFinite(available) && extent > 1 && available > 0.5) {
            destination = node;
            scrollTarget = { source: 'visible-scroll-ancestor', axis,
              tag: String(node.tagName || '').toLowerCase() };
            break;
          }
        }
        node = node.assignedSlot || node.parentElement || node.getRootNode?.()?.host || null;
      }
    }
  }
  // This method never claims movement unless the actual destination's measured
  // scroll offsets changed. Explicit scroll(ref) retains that exact target.
  const inspect = (kind, options) => {
    try { return inspectDiagnostics(kind, destination, options); }
    catch { return { diagnosticFailures: [{ stage: 'scroll-position', category: 'exception' }] }; }
  };
  const before = inspect('scroll-before');
  destination.scrollBy({top,left,behavior:'instant'});
  return {scrollTop:destination.scrollTop,scrollLeft:destination.scrollLeft,
    ...(scrollTarget ? {scrollTarget} : {}),...inspect('scroll-after',{before,top,left})};
}

// Typing reaches a segmented date or time field as nothing: Chromium ignores inserted text there and the
// caller would be told it succeeded. Evaluated in the page; null means the focused element is not such a field.
function typeIntoFocusedNativeInput(text) {
  const formats = {
    month: [/^\d{4}-(0[1-9]|1[0-2])$/, 'YYYY-MM'],
    date: [/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'YYYY-MM-DD'],
    time: [/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,3})?)?$/, 'HH:MM (24-hour)'],
    'datetime-local': [/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,3})?)?$/, 'YYYY-MM-DDTHH:MM'],
    week: [/^\d{4}-W(0[1-9]|[1-4]\d|5[0-3])$/, 'YYYY-Www'],
  };
  let doc = document, el = doc.activeElement;
  for (let depth = 0; depth < 8 && el; depth++) {
    if (el.shadowRoot?.activeElement) { el = el.shadowRoot.activeElement; continue; }
    if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') { try { const inner = el.contentDocument; if (!inner?.activeElement) break; doc = inner; el = inner.activeElement; continue; } catch { return null; } }
    break;
  }
  if (!el || el.tagName !== 'INPUT' || !Object.prototype.hasOwnProperty.call(formats, el.type)) return null;
  const type = el.type, [pattern, format] = formats[type];
  if (el.readOnly || el.disabled) return { error: { message: 'The ' + type + ' field is read only or disabled.', code: 'BROWSER_FIELD_NOT_EDITABLE' } };
  if (!pattern.test(text) || type !== 'time' && text.slice(0, 4) === '0000')
    return { error: { message: type + ' input requires ' + format + ' (typed text cannot be entered into its segments).', code: 'BROWSER_VALIDATION' } };
  const setter = Object.getOwnPropertyDescriptor(el.ownerDocument.defaultView.HTMLInputElement.prototype, 'value')?.set;
  if (typeof setter !== 'function') return { error: { message: 'Native ' + type + ' input is unavailable. Inspect the field before continuing.', code: 'BROWSER_ELEMENT_ACTION_FAILED' } };
  setter.call(el, text);
  if (el.value === '') return { error: { message: 'The ' + type + ' field did not retain its value. Inspect the field before continuing.', code: 'BROWSER_ELEMENT_ACTION_FAILED' } };
  el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
  return { input: 'browser-native-' + type };
}

function elementAction(key, ref, action, args, scrollPage, inspectOperation, describeControl, pointerHitMatches, associatedFileInput, inspectDiagnostics, checkableLabel, isEditingHost, visuallyHiddenCheckable) {
  // This function runs in the renderer, so reject malformed fill preparation
  // here as well as at the host boundary, before focus or selection can change.
  if (['fill', 'fill-ready'].includes(action) && (typeof args?.text !== 'string' || args.value !== undefined)) return { __blackiceElementError: { message: 'Fill requires an explicit text string and does not accept value. Use text:"" to intentionally clear a field; value is only for select.', code: 'BROWSER_VALIDATION', inputDispatched: false } };
  const state = globalThis[key], el = state?.elements.get(ref);
  if (!el?.isConnected) return { __blackiceElementError: { message: 'This element ref is stale. Take a new snapshot and choose its current ref.', code: 'BROWSER_REF_STALE', inputDispatched: false, controlBindingCause: 'control-disconnected' } };
  // Retaining a ref does not authorize a node that was hidden or repurposed
  // after observation. Reinspect rather than acting on changed semantics.
  const inspect = (kind, options) => {
    const stage = kind === 'focus' ? 'keyboard-focus' : kind === 'blocker' ? 'blocker-inspection' : kind;
    if (typeof inspectDiagnostics !== 'function') return { diagnosticFailures: [{ stage, category: 'unavailable' }] };
    try { return inspectDiagnostics(kind, el, options); }
    catch { return { diagnosticFailures: [{ stage, category: 'exception' }] }; }
  };
  const failures = (...sources) => [...new Map(sources.flatMap(source => source?.diagnosticFailures || [])
    .map(value => [value.stage + ':' + value.category, value])).values()].slice(0, 4);
  const labelSurface = state.checkableLabels?.get(el);
  const expected = state.identities?.get(ref);
  if (expected) {
    const style = getComputedStyle(el), box = el.getBoundingClientRect();
    const descriptor = describeControl(el);
    const uploadTarget = (action === 'upload' || action === 'host-inspect' && args.action === 'upload') && associatedFileInput?.(el) === true;
    const cause = !uploadTarget && (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') ? 'hidden'
      : labelSurface && (!(visuallyHiddenCheckable ? visuallyHiddenCheckable(el) : !(box.width > 0 && box.height > 0)) || checkableLabel?.(el) !== labelSurface) ? 'label-changed'
      : !uploadTarget && !labelSurface && !(box.width > 0 || box.height > 0) ? 'no-box'
      : JSON.stringify(descriptor) !== expected ? 'identity-changed' : undefined;
    if (cause) {
      let mismatch = {};
      if (cause === 'identity-changed') {
        // Report only which comparison failed, never either descriptor's content.
        try {
          const observed = JSON.parse(expected);
          if (Array.isArray(observed) && observed.length === 4) {
            for (const [index, key] of ['controlTagChanged','controlTypeChanged','controlRoleChanged','controlNameChanged'].entries()) {
              if (observed[index] !== descriptor[index]) mismatch[key] = true;
            }
          }
        } catch { /* malformed descriptors still reject */ }
      }
      return { __blackiceElementError: { message: 'This observed control changed. Take a fresh snapshot and choose its current ref.', code: 'BROWSER_REF_STALE', inputDispatched: false, controlBindingCause: cause, ...mismatch } };
    }
  }
  if (el.disabled || el.matches?.(':disabled') || el.getAttribute('aria-disabled') === 'true') {
    if (['fill','fill-ready'].includes(action)) return { __blackiceElementError: { message: 'The selected field is disabled. Inspect the form for its prerequisite.', code: 'BROWSER_FIELD_DISABLED', inputDispatched: false } };
    throw new Error('This element is disabled. Inspect what is required first.');
  }
  if (action === 'host-inspect') return inspectOperation(el, state, args);
  if (action === 'keyboard-verify') {
    // The browser may have advanced its whole-page revision for an unrelated
    // frame. Verify the exact still-observed target has focus before using a
    // frame-scoped keyboard guard. Raw keyboard input never takes this path.
    const focused=document.activeElement===el||el.getRootNode()?.activeElement===el;
    const documentFocused=typeof document.hasFocus!=='function'||document.hasFocus();
    return {focused,documentFocused,...inspect('focus')};
  }
  if (action === 'pointer-verify') {
    const diagnostic = {};
    try {
      if (state.document && el.ownerDocument) diagnostic.pointerStateDocumentMatches = state.document === el.ownerDocument;
    } catch { diagnostic.diagnosticFailures = [{ stage: 'pointer-evidence', category: 'exception' }]; }
    if (pointerHitMatches(el, args.hit, args.point, diagnostic)
      || (labelSurface && checkableLabel(el, args.hit) === labelSurface)) return { verified: true };
    // Compare the renderer's current topmost hit with the CDP hit. Evidence
    // here describes the refusal only and never permits pointer dispatch.
    diagnostic.pointerRendererHit = 'unavailable';
    try {
      diagnostic.pointerNativeHitKind = args.hit?.nodeType === 3 ? 'text'
        : ['IFRAME', 'FRAME'].includes(args.hit?.tagName) ? 'frame'
          : ['A', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'OPTION', 'LABEL'].includes(args.hit?.tagName) ? 'control'
            : args.hit?.nodeType === 1 ? 'other-element' : 'other-node';
      const { x, y } = args.point || {};
      if (Number.isFinite(x) && Number.isFinite(y) && typeof document.elementFromPoint === 'function') {
        const box = el.getBoundingClientRect();
        if ([box.x, box.y, box.width, box.height].every(Number.isFinite)) {
          diagnostic.pointerWithinTargetBox = x >= box.x && y >= box.y && x < box.x + box.width && y < box.y + box.height;
        }
        const hit = document.elementFromPoint(x, y);
        diagnostic.pointerRendererHit = hit ? (pointerHitMatches(el, hit, args.point) ? 'target' : 'other') : 'none';
      }
    } catch {
      diagnostic.diagnosticFailures = failures(diagnostic, { diagnosticFailures: [{ stage: 'pointer-evidence', category: 'exception' }] });
    }
    return { verified: false, reason: 'pointer-hit-mismatch', diagnostic };
  }
  if (action === 'prepare') {
    // A visible menu option, autocomplete result or similar transient control
    // can disappear merely because centering it scrolls the document. If its
    // center already hits the observed node, use nearest scrolling (also
    // retains native ancestor/iframe visibility handling). Offscreen or
    // covered targets retain the original centering and final hit checks.
    let alignment = 'center', alignmentFailure;
    try {
      const before = (labelSurface || el).getBoundingClientRect();
      const x = before.x + before.width / 2, y = before.y + before.height / 2;
      if (before.width > 0 && before.height > 0 && x >= 0 && y >= 0 && x < innerWidth && y < innerHeight) {
        const hit = document.elementFromPoint(x, y);
        let host = el, shadowMatch = false;
        while (host?.getRootNode()?.host) { host = host.getRootNode().host; if (host === hit) shadowMatch = true; }
        if (hit && (hit === el || el.contains(hit) || shadowMatch || (labelSurface && checkableLabel(el, hit) === labelSurface))) alignment = 'nearest';
      }
    } catch { alignmentFailure = { diagnosticFailures: [{ stage: 'reveal-before', category: 'exception' }] }; }
    const revealBefore = inspect('reveal-before');
    revealBefore.diagnosticFailures = failures(revealBefore, alignmentFailure);
    const surface = labelSurface || el;
    surface.scrollIntoView({ block: alignment, inline: alignment, behavior: 'instant' });
    const r = surface.getBoundingClientRect();
    // A centered point can be covered while an exposed part of the SAME
    // observed control is actionable (sticky headers, popovers, overlays).
    // Sample a bounded set of in-viewport interior points. The native CDP
    // hit-test must independently verify the exact observed control again
    // before dispatch; no overlay control is ever clicked as a substitute.
    const bx=Number.isFinite(r.left)?r.left:r.x,by=Number.isFinite(r.top)?r.top:r.y;
    const left=Math.max(0,bx),topEdge=Math.max(0,by),right=Math.min(innerWidth,Number.isFinite(r.right)?r.right:bx+r.width),bottom=Math.min(innerHeight,Number.isFinite(r.bottom)?r.bottom:by+r.height);
    let targetPoint=null;
    if(right>left&&bottom>topEdge)for(const [fx,fy] of [[.5,.5],[.22,.5],[.78,.5],[.5,.22],[.5,.78],[.22,.22],[.78,.22],[.22,.78],[.78,.78]]){
      const x=left+(right-left)*fx,y=topEdge+(bottom-topEdge)*fy;
      // A renderer-exposed point can disagree with Chromium's native hit
      // lookup. The one permitted in-call recovery may choose a different
      // exposed point on this SAME observed element. Native verification
      // must still independently approve that point before input.
      if (args?.avoidPoint && Number.isFinite(args.avoidPoint.x) && Number.isFinite(args.avoidPoint.y)
        && Math.hypot(x-args.avoidPoint.x,y-args.avoidPoint.y)<1) continue;
      const hit=document.elementFromPoint(x,y);
      let host=el,shadowMatch=false;
      while(host?.getRootNode()?.host){host=host.getRootNode().host;if(host===hit)shadowMatch=true;}
      if(hit&&(hit===el||el.contains(hit)||shadowMatch||(labelSurface && checkableLabel(el, hit) === labelSurface))){targetPoint={x,y};break;}
    }
    if(!targetPoint){
      // Scrolling may already have changed the page. No pointer input was
      // dispatched; leave genuinely covered controls blocked.
      // Optional inspection cannot replace this established dispatch refusal.
      const outOfViewport=!(right>left&&bottom>topEdge);
      const reveal=inspect('reveal-after',{alignment,before:revealBefore});
      let blockerFacts;
      try {
        const probeX=Math.max(0,Math.min(innerWidth-1,(left+right)/2));
        const probeY=Math.max(0,Math.min(innerHeight-1,(topEdge+bottom)/2));
        blockerFacts=inspect('blocker',{outOfViewport,blocker:outOfViewport?null:document.elementFromPoint(probeX,probeY)});
      } catch {
        blockerFacts={blocker:{outOfViewport},diagnosticFailures:[{stage:'blocker-inspection',category:'exception'}]};
      }
      const diagnosticFailures=failures(reveal,blockerFacts);
      return {__blackiceElementError:{message:outOfViewport
        ?'No part of this control is in the viewport after reveal. Inspect the current page and scroll position.'
        :blockerFacts.blocker?.modalPresent
          ?'No sampled point reaches this control. A visible modal dialog is also present; inspect the page before continuing.'
          :'Another element covers this target or no part is in view. Inspect the covering control or scroll.',
        code:'BROWSER_TARGET_COVERED',inputDispatched:false,blocker:blockerFacts.blocker,
        ...(reveal.revealDiagnostic?{revealDiagnostic:reveal.revealDiagnostic}:{}),
        ...(diagnosticFailures.length?{diagnosticFailures}:{})}};
    }
    return {...targetPoint,viewportWidth:innerWidth,viewportHeight:innerHeight};
  }
  if (action === 'click') { el.click(); return { clicked: true }; }
  if (action === 'focus') { el.focus({ preventScroll: true }); return { focused: document.activeElement === el || el.getRootNode()?.activeElement === el, ...inspect('focus') }; }
  if (action === 'fill-ready') {
    if (el.readOnly) return { __blackiceElementError: { message: 'This field is read only. Inspect the form instead of forcing a value.', code: 'BROWSER_FIELD_READ_ONLY', inputDispatched: false } };
    if (document.activeElement !== el && el.getRootNode()?.activeElement !== el) return { __blackiceElementError: { message: 'The fill target lost focus before text input. Take a fresh snapshot before trying again.', code: 'BROWSER_INPUT_FOCUS_CHANGED', inputDispatched: false, keyboardCheck: 'fill-ready', ...inspect('focus') } };
    // Selection is preparation only; Chromium delivers the single trusted edit.
    // A keyboard select-all acknowledgement does not prove selection completed.
    let selected;
    if (isEditingHost?.(el)) {
      const selection = el.ownerDocument.getSelection(), range = el.ownerDocument.createRange();
      range.selectNodeContents(el); selection.removeAllRanges(); selection.addRange(range);
      selected = selection.rangeCount === 1 && selection.getRangeAt(0).compareBoundaryPoints(Range.START_TO_START, range) === 0 && selection.getRangeAt(0).compareBoundaryPoints(Range.END_TO_END, range) === 0;
    } else {
      try { el.select(); }
      catch { return { __blackiceElementError: { message: 'This field did not support selection for trusted text replacement. Inspect its current control type.', code: 'BROWSER_INPUT_SELECTION_FAILED', inputDispatched: false } }; }
      // Email and number fields expose no selectionStart/End. Native select()
      // still selects their editing contents, including an invalid partial number.
      selected = typeof el.selectionStart !== 'number' || el.selectionStart === 0 && el.selectionEnd === el.value.length;
    }
    if (!selected || !el.isConnected || el.readOnly || el.disabled || el.matches?.(':disabled') || el.getAttribute('aria-disabled') === 'true' || document.activeElement !== el && el.getRootNode()?.activeElement !== el)
      return { __blackiceElementError: { message: 'The fill target could not be selected for replacement. Inspect the current field before trying again.', code: 'BROWSER_INPUT_SELECTION_FAILED', inputDispatched: false } };
    return { focused: true };
  }
  if (action === 'fill') {
    if (el.readOnly) return { __blackiceElementError: { message: 'This field is read only. Inspect the form instead of forcing a value.', code: 'BROWSER_FIELD_READ_ONLY', inputDispatched: false } };
    const nativeFormats = {
      month: [/^\d{4}-(0[1-9]|1[0-2])$/, 'YYYY-MM'],
      date: [/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'YYYY-MM-DD'],
      time: [/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,3})?)?$/, 'HH:MM (24-hour)'],
      'datetime-local': [/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,3})?)?$/, 'YYYY-MM-DDTHH:MM'],
      week: [/^\d{4}-W(0[1-9]|[1-4]\d|5[0-3])$/, 'YYYY-Www'],
    };
    if (el.tagName === 'INPUT' && Object.prototype.hasOwnProperty.call(nativeFormats, el.type)) {
      // Chromium's segmented date and time controls do not accept ordinary text
      // replacement. Set only canonical values through the native value setter;
      // unlike text fill, this path emits synthetic form events. Never report a
      // no-input failure after focus or a possible value write.
      const nativeType = el.type, [pattern, format] = nativeFormats[nativeType];
      if (args.text !== '' && (!pattern.test(args.text) || nativeType !== 'time' && args.text.slice(0, 4) === '0000')) {
        return { __blackiceElementError: { message: nativeType + ' input requires ' + format + ' (or an empty string to clear).', code: 'BROWSER_VALIDATION', inputDispatched: false } };
      }
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      if (typeof setter !== 'function') throw new Error('Native ' + nativeType + ' input is unavailable. Inspect the field before continuing.');
      el.focus({ preventScroll: true });
      if (!el.isConnected || el.type !== nativeType || document.activeElement !== el && el.getRootNode()?.activeElement !== el) throw new Error('The ' + nativeType + ' field changed before input. Take a fresh snapshot.');
      setter.call(el, args.text);
      // Chromium may normalize an accepted value (for example dropping zero
      // seconds), so check for retention rather than exact equality.
      if (args.text === '' ? el.value !== '' : el.value === '') throw new Error('The ' + nativeType + ' field did not retain its value. Inspect the field before continuing.');
      el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
      return { filled: true, characters: args.text.length, input: 'browser-native-' + nativeType };
    }
    if (!isEditingHost?.(el) && (!['INPUT', 'TEXTAREA'].includes(el.tagName) || el.tagName === 'INPUT' && !['text','search','tel','url','email','password','number'].includes(el.type)))
      return { __blackiceElementError: { message: 'Choose an editable text field to fill. Use the page controls for dates, colors, files or other non-text inputs.', code: 'BROWSER_FIELD_NOT_EDITABLE', inputDispatched: false } };
    el.focus({ preventScroll: true });
    if (!el.isConnected || document.activeElement !== el && el.getRootNode()?.activeElement !== el)
      return { __blackiceElementError: { message: 'This field could not be focused for text input. Take a fresh snapshot before trying again.', code: 'BROWSER_INPUT_FOCUS_CHANGED', inputDispatched: false, keyboardCheck: 'fill-focus', ...inspect('focus') } };
    return { needsTrustedTextInput: true };
  }
  if (action === 'select') {
    if (el.tagName !== 'SELECT') return { __blackiceElementError: { message: 'This is not a native select. Click it and inspect the available options.', code: 'BROWSER_SELECT_NOT_NATIVE', inputDispatched: false } };
    if (![...el.options].some(o => o.value === args.value)) return { __blackiceElementError: { message: 'Select value is not available. Inspect the current observed option values; do not invent a value.', code: 'BROWSER_SELECT_VALUE_UNAVAILABLE', inputDispatched: false } };
    el.value = args.value; el.dispatchEvent(new Event('input', { bubbles: true, composed: true })); el.dispatchEvent(new Event('change', { bubbles: true, composed: true })); return { selected: el.value };
  }
  if (action === 'upload') {
    if (el.tagName !== 'INPUT' || el.type !== 'file')
      return { __blackiceElementError: { message: 'Use the current file input ref, or click the upload control and observe its exact pending chooser.', code: 'BROWSER_UPLOAD_TARGET_NOT_FILE_INPUT', inputDispatched: false } };
    if (el.webkitdirectory || !el.multiple && args.files.length > 1)
      return { __blackiceElementError: { message: 'Choose files matching this input; directory selection is not supported.', code: 'BROWSER_UPLOAD_SELECTION_UNSUPPORTED', inputDispatched: false } };
    const transfer = new DataTransfer();
    for (const file of args.files) { const raw = atob(file.data); const bytes = Uint8Array.from(raw, c => c.charCodeAt(0)); transfer.items.add(new File([bytes], file.name, { type: file.type })); }
    el.files = transfer.files;
    const delivered = [...el.files].map(file => ({ name: file.name, size: file.size, type: file.type }));
    if (delivered.length !== args.files.length || args.files.some((file, index) => { const actual = delivered[index]; return !actual || actual.name !== file.name || actual.size !== file.size || actual.type !== file.type; })) return { delivered, uploaded: delivered, eventsDispatched: false };
    el.dispatchEvent(new Event('input', { bubbles: true, composed: true })); el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    return { delivered, uploaded: [...el.files].map(file => ({ name: file.name, size: file.size, type: file.type })), eventsDispatched: true };
  }
  if (action === 'scroll') return scrollPage(el, args.top, args.left, inspectDiagnostics);
  throw new Error('Unsupported element action.');
}

async function elementActionResult(run, scrollPage, key, ref, action, args, inspectOperation, describeControl, pointerHitMatches, associatedFileInput, inspectDiagnostics, checkableLabel, isEditingHost, visuallyHiddenCheckable) {
  try { return await run(key, ref, action, args, scrollPage, inspectOperation, describeControl, pointerHitMatches, associatedFileInput, inspectDiagnostics, checkableLabel, isEditingHost, visuallyHiddenCheckable); }
  catch (reason) {
    // Preserve non-enumerable Error.message before the renderer result crosses
    // Electron's process boundary. Unknown failures cannot prove no side effect.
    const message = typeof reason === 'string' ? reason : typeof reason?.message === 'string' ? reason.message : typeof reason?.description === 'string' ? reason.description : '';
    const code = typeof reason?.code === 'string' && reason.code.trim() ? reason.code.slice(0, 120) : typeof reason?.code === 'number' && Number.isFinite(reason.code) ? reason.code : 'BROWSER_ELEMENT_ACTION_FAILED';
    return { __blackiceElementError: { message: message.trim() ? message.slice(0, 1500) : 'The page could not complete this element action. Take a fresh snapshot and inspect before repeating it.', code } };
  }
}

// Host-only credential path. Validation runs once without a secret and again
// in the same renderer task as all writes. No page text or exception escapes.
async function evaluateProtectedCredential(frame, source) {
  try { return await frame.executeJavaScript(source); }
  catch {
    // Renderer rejection fields have no host provenance. Sanitize only this
    // promise, leaving pageWork, identity checks and submission markers intact.
    throw new Error('The protected browser evaluation could not be confirmed.');
  }
}
function credentialFields(key, args, secret) {
  try {
    const current = globalThis[key];
    if (!current || current.document !== document || globalThis.origin !== args.origin || location.origin !== args.origin || location.href !== args.frameUrl || window.top.location.href !== args.expectedUrl) return { valid: false };
    const visible = el => {
      if (!el?.isConnected || el.ownerDocument?.defaultView?.origin !== args.origin || el.closest?.('[inert],[hidden]')) return false;
      const box = el.getBoundingClientRect(), style = el.ownerDocument.defaultView.getComputedStyle(el);
      return box.width > 0 && box.height > 0 && style.display !== 'none' && !['hidden', 'collapse'].includes(style.visibility) && Number(style.opacity) !== 0 && el.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true, contentVisibilityAuto: true }) === true;
    };
    for (let view = window; view !== view.top; view = view.parent) if (view.parent.origin !== args.origin || !visible(view.frameElement)) return { valid: false };
    const selected = [{ ref: args.passwordRef, password: true }, ...(args.confirmationRef ? [{ ref: args.confirmationRef, password: true }] : []), ...(args.usernameRef ? [{ ref: args.usernameRef, password: false }] : [])].map(item => ({ ...item, element: current.elements.get(item.ref) }));
    const editable = item => item.element instanceof HTMLInputElement && item.element.ownerDocument === document && visible(item.element) && item.element.tagName === 'INPUT' && !item.element.disabled && !item.element.readOnly && !item.element.matches(':disabled') && item.element.getAttribute('aria-disabled') !== 'true' && (item.password ? item.element.type === 'password' : ['text', 'email', 'tel'].includes(item.element.type));
    if (new Set(selected.map(item => item.element)).size !== selected.length || !selected.every(editable)) return { valid: false };
    if (secret === undefined) return { valid: true };
    if (!secret || secret.origin !== args.origin || secret.credentialId !== args.credentialId || secret.revision !== args.revision || typeof secret.password !== 'string' || !secret.password || secret.password.length > 4096 || args.usernameRef && (typeof secret.username !== 'string' || !secret.username)) return { valid: false };
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (typeof setter !== 'function') return { valid: false };
    // All fields are checked before any secret write; values are assigned
    // before site event handlers run. This path never clicks or submits.
    for (const item of selected) {
      if (!editable(item) || globalThis.origin !== args.origin || window.top.location.href !== args.expectedUrl) return { valid: false };
      setter.call(item.element, item.password ? secret.password : secret.username);
    }
    for (const item of selected) {
      item.element.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: null }));
      item.element.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    }
    return { valid: true, filled: true };
  } catch { return { valid: false }; }
}

// CDP resolves the actual intercepted input, including display:none inputs.
// No local path or privileged application object is exposed to page JavaScript.
function assignChosenFiles(files) {
  if (!this.isConnected || this.tagName !== 'INPUT' || this.type !== 'file' || this.disabled || this.webkitdirectory) throw new Error('The selected file input changed or requires a directory. Choose files again on the current page.');
  if (!this.multiple && files.length > 1) throw new Error('This file input accepts only one file.');
  const transfer = new DataTransfer();
  for (const file of files) { const raw = atob(file.data); transfer.items.add(new File([Uint8Array.from(raw, c => c.charCodeAt(0))], file.name, { type: file.type })); }
  this.files = transfer.files;
  const delivered = [...this.files].map(file => ({ name: file.name, size: file.size, type: file.type }));
  if (delivered.length !== files.length || files.some((file, index) => { const actual = delivered[index]; return !actual || actual.name !== file.name || actual.size !== file.size || actual.type !== file.type; })) return { delivered, uploaded: delivered, eventsDispatched: false };
  this.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  this.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
  return { delivered, uploaded: [...this.files].map(file => ({ name: file.name, size: file.size, type: file.type })), eventsDispatched: true };
}

export class ElectronBrowserDriver extends EventEmitter {
  constructor({ dataDir, downloadDir, maxLiveTabs = 32, maxSavedTabs = 256, protection, liveSurface = false, createSurfaceWindow, handoffToUser, openExternal = async () => { throw error('The operating system link handler is unavailable.'); } } = {}) {
    super();
    if (liveSurface && typeof createSurfaceWindow !== 'function') throw error('A native browser view factory is required.');
    this.liveSurface = liveSurface === true; this.createSurfaceWindow = createSurfaceWindow; this.openExternal = openExternal; this.handoffToUser = handoffToUser;
    this.surface = this.liveSurface ? new BrowserSurfaceHost(this) : null;
    this.surfaces = new Set(this.surface ? [this.surface] : []);
    if (![maxLiveTabs, maxSavedTabs].every(value => Number.isSafeInteger(value) && value > 0 && value <= 1024)) throw error('Browser capacity limits must be positive whole numbers up to 1024.');
    this.collections = new Map(); this.dataDir = dataDir; this.downloadDir = downloadDir; this.maxLiveTabs = maxLiveTabs; this.maxSavedTabs = maxSavedTabs; this.tabs = new Map(); this.folders = new Map([[DEFAULT_FOLDER, { id: DEFAULT_FOLDER, name: 'Personal', kind: 'user', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }]]); this.ownerActiveTabs = new Map(); this.downloads = []; this.activeDownloadItems = new Map(); this.activeTab = null; this.key = `__relay_${randomUUID().replaceAll('-', '')}`; this.writeChain = Promise.resolve(); this.closed = false;
    // Retire the 2.4.2 partition that could contain transferred site credentials.
    // Preserve its files offline; never open it or replay its cookies again.
    this.session = session.fromPartition('persist:relay-agent-browser-v2');
    this.compatibilitySettled = false;
    this.compatibilityStatus = { state: 'loading', verified: false };
    this.compatibilityReady = prepareBrowserCompatibility(this.session).then(status => { this.compatibilityStatus = status; this.compatibilitySettled = true; });
    this.compatibilityReady.catch(() => {});
    this.protection = protection || new BrowserProtection({ dataDir });
    this.protectionListener = () => this.emit('changed'); this.protection.on('updated', this.protectionListener);
    // This dedicated partition owns one request interceptor. The app window's
    // independent default-session containment policy is left unchanged.
    this.beforeRequest = (details, callback) => {
      let blocked = false;
      try {
        const tab = [...this.tabs.values()].find(item => item.window && !item.window.isDestroyed() && item.window.webContents.id === details.webContentsId);
        const sourceUrl = tab ? tab.window.webContents.getURL() : details.initiator || details.referrer || '';
        const result = this.protection.match({ url: details.url, type: details.resourceType, sourceUrl, tabId: tab?.id });
        blocked = result.cancel === true;
        this.recordNetwork?.('started', details);
      } catch {}
      callback({ cancel: blocked });
    };
    this.session.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, this.beforeRequest);
    this.diagnostics = new BrowserDiagnostics();
    this.vision = null;
    this.cookieListener = (_event, cookie, cause, removed) => this.diagnostics.cookie(cookie, cause, removed);
    this.session.cookies.on('changed', this.cookieListener);
    const recordNetwork = (stage, details) => {
      const tab = [...this.tabs.values()].find(item => item.window && !item.window.isDestroyed() && item.window.webContents.id === details.webContentsId);
      if (details.resourceType === 'subFrame' && tab?.pendingChildNavigations?.size && Number.isSafeInteger(details.id)) {
        const node = details.frame?.frameTreeNodeId;
        const pending = tab.pendingChildNavigations.get(node);
        if (pending && stage === 'started' && pending.url === details.url) pending.requestId = details.id;
        // A cancelled navigation may never commit or emit Electron's load failure.
        // Match its exact request; a superseded request cannot release its successor.
        if (pending?.requestId === details.id && (stage === 'failed' && details.error === 'net::ERR_ABORTED' ||
            stage === 'completed' && [204,205].includes(details.statusCode))) tab.pendingChildNavigations.delete(node);
      }
      if (tab && tab.purpose !== 'chat-mode' && !tab.providerKeyProtected) (tab.debugEvidence ||= new BrowserTabDiagnostics()).network(stage, details);
    };
    this.recordNetwork = recordNetwork;
    this.session.webRequest.onResponseStarted?.(details => recordNetwork('response', details));
    this.session.webRequest.onCompleted(details => { this.diagnostics.request(details); recordNetwork('completed', details); });
    this.session.webRequest.onErrorOccurred(details => { this.diagnostics.request(details); recordNetwork('failed', details); });
    // BLACKICE grants web capabilities in this dedicated browsing profile without approval prompts.
    // OS permission checks and device selection remain separate.
    this.session.setPermissionRequestHandler((_wc, _permission, cb) => cb(true));
    this.session.setPermissionCheckHandler(() => true);
    this.session.setDevicePermissionHandler(() => true);
    this.session.setUSBProtectedClassesHandler(() => []);
    this.fileSystemAccessListener = (_event, _details, callback) => callback('allow');
    this.session.on('file-system-access-restricted', this.fileSystemAccessListener);
    this.downloadListener = (_event, item, contents) => this.download(item, contents);
    this.session.on('will-download', this.downloadListener);
  }
  dispatchExternal(tab, url) {
    const handoff = { url, status: 'pending' }; tab.externalHandoff = handoff;
    handoff.promise = Promise.resolve().then(() => this.openExternal(url)).then(() => { handoff.status = 'handed-to-os'; }, cause => {
      handoff.status = 'failed'; handoff.error = String(cause?.message || cause);
      tab.inputWarning = `The operating system could not open the external link: ${handoff.error}`; this.emit('changed');
    });
    return handoff;
  }
  async init() {
    await this.compatibilityReady;
    await fs.mkdir(this.downloadDir, { recursive: true });
    await this.protection.init();
    let saved; try { saved = JSON.parse(await fs.readFile(path.join(this.dataDir, 'browser-tabs.json'), 'utf8')); } catch {}
    const entries = Array.isArray(saved) ? saved : saved?.version === 2 && Array.isArray(saved.tabs) ? saved.tabs : [];
    if (saved?.version === 2 && Array.isArray(saved.folders)) for (const entry of saved.folders.slice(0, this.maxSavedTabs)) {
      try {
        if (!validId(entry.id) || !['user', 'task'].includes(entry.kind) || entry.id === DEFAULT_FOLDER && entry.kind !== 'user' || entry.kind === 'task' && (typeof entry.taskId !== 'string' || !entry.taskId || entry.taskId.length > 200)) continue;
        this.folders.set(entry.id, { id: entry.id, name: folderName(entry.name), kind: entry.kind, ...(entry.kind === 'task' ? { taskId: entry.taskId } : {}), createdAt: typeof entry.createdAt === 'string' ? entry.createdAt : new Date().toISOString(), updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : new Date().toISOString() });
      } catch {}
    }
    this.collections = restoreBrowserCollections(saved?.collections);
    this.restoring = true;
    try {
      for (const entry of entries) try {
        const priorOwner = entry.owner;
        // Older manual moves used an unreachable synthetic worker. Keep their pages in the conversation.
        const owner = priorOwner ? browserOwner(priorOwner.nodeId === 'user' && priorOwner.runId === 'user'
          ? { ...priorOwner, nodeId: conversationBrowserNode, conversationId: priorOwner.taskId } : priorOwner) : null;
        const restoredTab = this.newTab(browserURL(entry.url), { restore: true, id: validId(entry.tabId) && !this.tabs.has(entry.tabId) ? entry.tabId : undefined, title: typeof entry.title === 'string' ? entry.title : '', purpose: entry.purpose === 'chat-mode' ? 'chat-mode' : null, owner, humanCreated: entry.humanCreated === true, providerKeyProtected: entry.providerKeyProtected === true, folderId: this.folders.has(entry.folderId) ? entry.folderId : undefined });
        restoredTab.collectionId = this.collections.has(entry.collectionId) ? entry.collectionId : null;
        restoredTab.userPinned = entry.userPinned === true;
        restoredTab.suspendedNavigation = tabNavigationCheckpoint(entry.suspendedNavigation, restoredTab.url);
        Object.assign(restoredTab,restoredTabMark(entry));
        restoredTab.adoptionUncertainEffects = entry.adoptionUncertainEffects === true;
        if (entry.inheritedEffects && Array.isArray(entry.inheritedEffects.sources)) restoredTab.inheritedEffects = structuredClone(entry.inheritedEffects);
        if (entry.ownershipReceipt?.action === 'take_ownership' && entry.ownershipReceipt.tabId === restoredTab.id && entry.ownershipReceipt.adoption) restoredTab.ownershipReceipt = structuredClone(entry.ownershipReceipt);
        restoredTab.submissionObservations = new BrowserSubmissionObservations(entry.submissionObservations);
      } catch {}
      for (const entry of entries) {
        const tab = this.tabs.get(entry.tabId), parent = this.tabs.get(entry.parentTabId);
        if (tab && parent && tab.id !== parent.id && tab.folderId === parent.folderId && sameOwner(tab.owner, parent.owner)) {
          let ancestor = parent, cycle = false;
          for (const seen = new Set([tab.id]); ancestor; ancestor = this.tabs.get(ancestor.parentTabId)) { if (seen.has(ancestor.id)) { cycle = true; break; } seen.add(ancestor.id); }
          if (!cycle) tab.parentTabId = parent.id;
        }
      }
      this.activeTab = this.tabs.has(saved?.activeTab) ? saved.activeTab : this.tabs.keys().next().value || null;
    } finally { this.restoring = false; }
    return this;
  }
  liveTabContents(tab) {
    return tab?.window && !tab.window.isDestroyed?.() && tab.window.webContents && !tab.window.webContents.isDestroyed?.()
      ? tab.window.webContents : null;
  }
  tabURL(tab) {
    const actual = this.liveTabContents(tab)?.getURL();
    return tab.pendingURL || tab.preparingURL || (tab.loadError ? tab.url : savedPageURL(actual) ? actual : tab.url || actual);
  }
  tabTitle(tab) {
    if (tab.providerKeyProtected) return 'Provider API key setup';
    return blankPageURL(this.tabURL(tab)) ? 'New tab' : (tab.pendingURL ? tab.title : this.liveTabContents(tab)?.getTitle() || tab.title) || '';
  }
  liveTabs() { return [...this.tabs.values()].filter(tab => tab.window && !tab.window.isDestroyed?.()); }
  status() {
    const live = this.liveTabs();
    const status = { contained: true, canShow: false, backgroundAutomation: { requiresForeground: false, snapshot: true, screenshot: true, input: true }, canHandoff: this.liveSurface && typeof this.handoffToUser === 'function', compatibility: { ...this.compatibilityStatus }, protection: this.protection.status(), persistence: { healthy: !this.persistenceError, ...(this.persistenceError ? { error: 'Browser folders and pages could not be saved.' } : {}) }, collections: [...this.collections.values()].map(folder => ({ ...folder })), folders: [...this.folders.values()].map(folder => ({ ...folder })), capacity: { live: live.filter(tab => tab.purpose !== 'chat-mode').length, maxLive: this.maxLiveTabs, saved: this.tabs.size, maxSaved: this.maxSavedTabs }, ownerActiveTabs: Object.fromEntries(this.ownerActiveTabs), tabs: [...this.tabs.values()].map(t => { const wc = this.liveTabContents(t); return { tabId: t.id, documentId: inputDocumentId(t), inUse:t.inUse===true,inUseBy:t.inUse?structuredClone(t.inUseBy):null, collectionId: t.collectionId || null, folderId: t.folderId, parentTabId: t.parentTabId || null, ...(t.owner ? { owner: { ...t.owner } } : {}), ownershipKind: t.owner ? 'ai' : 'user', ...(t.inheritedEffects ? { inheritedEffects: structuredClone(t.inheritedEffects) } : {}), ...(t.externalHandoff?.status === 'pending' ? { effectInFlight: true } : {}), conversationId: t.owner?.conversationId || null, ...(t.humanCreated ? { humanCreated: true } : {}), ...(t.userPinned ? { userPinned: true } : {}), ...(t.adoptionUncertainEffects || t.submissionObservations?.pending?.size || t.externalHandoff && t.externalHandoff.status !== 'handed-to-os' ? { uncertainEffects: true } : {}), ...(t.purpose === 'chat-mode' ? { purpose: 'chat-mode' } : {}), ...(t.providerKeyProtected ? { protectedContent: true } : {}), url: this.tabURL(t), title: this.tabTitle(t), loading: !t.pendingURL && Boolean(wc?.isLoading()), canGoBack: t.pendingURL ? t.suspendedNavigation?.index > 0 : Boolean(wc?.navigationHistory?.canGoBack?.()), canGoForward: t.pendingURL ? Boolean(t.suspendedNavigation?.entries?.[t.suspendedNavigation.index + 1]) : Boolean(wc?.navigationHistory?.canGoForward?.()), visible: Boolean(t.window && !t.window.isDestroyed?.() && t.window.isVisible()), contained: true, canShow: false, canOperateInBackground: Boolean(wc && !t.pendingURL), protection: this.protection.tabStatus(t.id, this.tabURL(t)), suspended: !t.window || t.window.isDestroyed?.() || Boolean(t.pendingURL), interactionSettling: t.suspendedWork.size > 0, ...(t.rendererFailure ? { rendererFailure: { ...t.rendererFailure } } : {}), ...(t.siteNotices?.length ? { siteNotices: structuredClone(t.siteNotices) } : {}), ...(t.pendingInteraction ? { pendingInteraction: structuredClone(t.pendingInteraction) } : {}) }; }), activeTab: this.activeTab, downloads: this.downloads.filter((item, index) => item.status === 'downloading' || index >= this.downloads.length - 20), activeDownloads: this.downloads.filter(item => item.status === 'downloading').length, profile: 'BLACKICE contained browser · saved locally', ...(this.diagnostics ? { diagnostics: this.diagnostics.snapshot() } : {}) };
    return decorateStoppedTabAdoption(status, this.stoppedOwnerResolver);
  }
  setActiveOwnerResolver(resolve) { this.activeOwnerResolver = resolve; }
  setStoppedOwnerResolver(resolve, verifyEffects) { this.stoppedOwnerResolver = resolve; this.stoppedOwnerEffects = verifyEffects; }
  protectionStatus() { return { ...this.protection.status(), tabs: [...this.tabs.values()].map(tab => ({ tabId: tab.id, ...this.protection.tabStatus(tab.id, this.tabURL(tab)) })) }; }
  async configureProtection(options, { signal } = {}) {
    if (this.closed) throw Object.assign(error('The browser workspace is closing.'), { code: 'BROWSER_CLOSED' });
    await this.protection.configure(options, { signal, currentOrigin: id => { const tab = this.tabs.get(id); return tab ? protectionOrigin(this.tabURL(tab)) : null; } });
    return this.protectionStatus();
  }
  async clearSiteData() {
    if (this.closed) throw Object.assign(error('The browser workspace is closing.'), { code: 'BROWSER_CLOSED' });
    await this.session.clearStorageData();
    await this.session.clearCache();
    this.emit('changed');
    return { cleared: true };
  }
  persist() {
    if (this.restoring || this.closed) return;
    const entries = [...this.tabs.values()].filter(t => savedPageURL(this.tabURL(t))).map(t => ({ tabId: t.id, url: this.tabURL(t), title: this.tabTitle(t), ...(t.suspendedNavigation ? { suspendedNavigation: t.suspendedNavigation } : {}), inUse:t.inUse===true,inUseBy:t.inUse?structuredClone(t.inUseBy):null, collectionId: t.collectionId || null, folderId: t.folderId, parentTabId: t.parentTabId || null, ...(t.owner ? { owner: { ...t.owner } } : {}), ...(t.humanCreated ? { humanCreated: true } : {}), ...(t.userPinned ? { userPinned: true } : {}), ...(t.ownershipReceipt ? { ownershipReceipt: t.ownershipReceipt } : {}), ...(t.inheritedEffects ? { inheritedEffects: t.inheritedEffects } : {}), ...(t.adoptionUncertainEffects || t.submissionObservations?.pending?.size || t.externalHandoff && t.externalHandoff.status !== 'handed-to-os' ? { adoptionUncertainEffects: true } : {}), ...(t.providerKeyProtected ? { providerKeyProtected: true } : {}), ...(t.purpose === 'chat-mode' ? { purpose: 'chat-mode' } : {}), ...(t.submissionObservations?.completed.length ? { submissionObservations: t.submissionObservations.saved() } : {}) }));
    const saved = { version: 2, collections: [...this.collections.values()], folders: [...this.folders.values()].map(folder => ({ ...folder })), tabs: entries, activeTab: this.activeTab };
    // Navigation and title events can arrive faster than the disk can flush.
    // Retain one latest pending snapshot instead of an unbounded promise queue
    // of obsolete tab trees. The shared drain still backs every save receipt.
    this.pendingPersistence = saved;
    if (this.persistenceRunning) return;
    this.persistenceRunning = true;
    this.writeChain = this.writeChain.catch(() => {}).then(async () => {
      try {
        while (this.pendingPersistence) {
          const next = this.pendingPersistence; this.pendingPersistence = null;
          try {
            const file = path.join(this.dataDir, 'browser-tabs.json');
            await fs.writeFile(`${file}.tmp`, JSON.stringify(next)); await fs.rename(`${file}.tmp`, file);
            const recovered = Boolean(this.persistenceError); this.persistenceError = null;
            if (recovered) this.emit('changed');
          } catch (cause) {
            const changed = this.persistenceError !== cause.message; this.persistenceError = cause.message;
            if (changed) this.emit('changed');
          }
        }
      } finally { this.persistenceRunning = false; }
    });
  }
  async flushPersistence() {
    if (this.closed) throw Object.assign(error('The browser workspace is closing.'), { code: 'BROWSER_CLOSED' });
    this.persist();
    let saved;
    do { saved = this.writeChain; await saved; } while (saved !== this.writeChain);
    if (this.persistenceError) throw Object.assign(error('Browser folders and pages could not be saved. Keep the browser open and retry after storage is available.'), { code: 'BROWSER_SAVE_FAILED' });
    return this.status();
  }
  async savedStatus(extra = {}) {
    await this.writeChain;
    if (this.persistenceError) throw Object.assign(error('The browser changed in memory, but its folder and page state could not be saved. Inspect the current browser state before repeating the action.'), { code: 'BROWSER_SAVE_FAILED', actionDispatched: true });
    return { ...this.status(), ...extra };
  }
  async changeOwnership(args, source, caller, destinationOwner = null, signal) {
    // Verify durable effects first, then no await between the final lifecycle/owner check and changing ownership.
    // Resume admission is synchronous on this same host event loop: it either
    // wins before this check, or sees the new owner after this atomic mutation.
    let change = ownershipChange(args, this.status(), caller, source, destinationOwner), inheritedEffects;
    if (change.adoption) {
      try { inheritedEffects = await this.stoppedOwnerEffects?.(change.tab.owner); }
      catch { inheritedEffects = null; }
      inheritedEffects ||= { sourceOwner: { ...change.tab.owner }, uncertain: true, unavailable: true };
      inheritedEffects = { ...inheritedEffects, uncertain: Boolean(inheritedEffects.uncertain || change.tab.uncertainEffects) };
      cancel(signal);
      this.ownerAdmission?.(caller);
      change = ownershipChange(args, this.status(), caller, source, destinationOwner);
    }
    const tab = this.tab(args.tabId), family = source === 'user' && args.includeChildren === true;
    const branch = new Set([tab.id]);
    if (family) for (let changed = true; changed;) {
      changed = false;
      for (const child of this.tabs.values()) if (branch.has(child.parentTabId) && !branch.has(child.id)) { branch.add(child.id); changed = true; }
    }
    const moving = [...branch].map(id => this.tab(id));
    for (const moved of moving) {
      if (moved.purpose === 'chat-mode' || moved.providerKeyProtected) throw capacityError('This reserved tab cannot change ownership.', 'BROWSER_HUMAN_CHAT_RESERVED');
      // A local move only changes organization. Live downloads, dialogs and forms stay attached to the same tab.
      if (!family && (moved.pendingInteraction || moved.suspendedWork?.size || this.downloads.some(d => d.tabId === moved.id && d.status === 'downloading'))) throw capacityError('Finish pending input or downloads before transferring the tab.', 'BROWSER_TAB_BUSY');
    }
    const previousOwner = tab.owner ? { ...tab.owner } : null, folder = this.folderFor(change.owner, change.folderId);
    const receipt = { action: args.action, tabId: tab.id, documentId: inputDocumentId(tab), url: this.tabURL(tab), previousOwner, owner: change.owner, previousFolderId: tab.folderId, folderId: folder.id, at: new Date().toISOString(), ...(change.adoption ? { adoption: { ...change.adoption, inheritedEffects } } : {}), ...(family ? { movedTabIds: [...branch] } : {}) };
    if (!family) for (const child of this.tabs.values()) if (child.parentTabId === tab.id) child.parentTabId = null;
    for (const moved of moving) {
      moved.owner = change.owner ? { ...change.owner } : null; moved.folderId = folder.id;
      this.revokeMismatchedSurfaces(moved);
      moved.humanCreated = family || !change.owner; moved.userPinned = family || !change.owner;
      if (change.adoption) {
        // Explicit adoption carries the stopped owner's own protection with the page.
        // User marks and marks from another worker retain their attribution.
        if (moved.inUse === true && moved.inUseBy?.kind === 'task' &&
            moved.inUseBy.taskId === previousOwner?.taskId && moved.inUseBy.nodeId === previousOwner?.nodeId)
          moved.inUseBy = { kind: 'task', taskId: change.owner.taskId, nodeId: change.owner.nodeId };
        const prior = moved.inheritedEffects?.sources || [];
        moved.inheritedEffects = { uncertain: Boolean(moved.inheritedEffects?.uncertain || inheritedEffects.uncertain), sources: [...prior, inheritedEffects].slice(-64), omittedSources: (moved.inheritedEffects?.omittedSources || 0) + Math.max(0, prior.length + 1 - 64), instruction: 'Ownership transfer did not resolve or replay historical effects. Check only an outcome that could conflict with the next write before repeating it; reading and unrelated work can continue.' };
      }
      moved.ownershipReceipt = receipt;
    }
    tab.parentTabId = null;
    for (const [key, id] of this.ownerActiveTabs) if (branch.has(id)) {
      const next = [...this.tabs.values()].find(item => !branch.has(item.id) && browserOwnerKey(item.owner) === key);
      if (next) this.ownerActiveTabs.set(key, next.id); else this.ownerActiveTabs.delete(key);
    }
    if (change.owner && (!family || !this.ownerActiveTabs.has(browserOwnerKey(change.owner)))) this.ownerActiveTabs.set(browserOwnerKey(change.owner), tab.id);
    this.persist(); this.emit('changed');
    return this.savedStatus({ ownershipReceipt: receipt });
  }
  // Auto-created task folders are recyclable only when no saved page uses them.
  // User-created folders and folders containing pages are never reclaimed.
  reclaimEmptyGeneratedTaskFolder() {
    const occupied = new Set([...this.tabs.values()].map(tab => tab.folderId));
    for (const [id, folder] of this.folders) {
      if (folder?.kind !== 'task' || typeof folder.taskId !== 'string' || occupied.has(id)) continue;
      const expected = 'task_' + createHash('sha256').update(folder.taskId).digest('hex').slice(0, 32);
      if (id !== expected) continue;
      this.folders.delete(id);
      return id;
    }
    return null;
  }
  folderFor(owner, folderId) {
    if (folderId != null) {
      const folder = this.folders.get(folderId);
      if (!folder || owner && (folder.kind !== 'task' || folder.taskId !== owner.taskId)) throw capacityError('Choose a browser folder belonging to this task.', 'BROWSER_FOLDER_OWNERSHIP');
      return folder;
    }
    if (!owner) return this.folders.get(DEFAULT_FOLDER);
    const id = `task_${createHash('sha256').update(owner.taskId).digest('hex').slice(0, 32)}`;
    if (!this.folders.has(id)) {
      if (this.folders.size >= this.maxSavedTabs) this.reclaimEmptyGeneratedTaskFolder();
      if (this.folders.size >= this.maxSavedTabs) throw capacityError('The saved browser folder capacity is full. Remove an unneeded folder in the browser workspace.', 'BROWSER_FOLDER_LIMIT');
      const now = new Date().toISOString(); this.folders.set(id, { id, name: owner.label || `Task ${owner.taskId}`, kind: 'task', taskId: owner.taskId, createdAt: now, updatedAt: now });
    }
    const folder = this.folders.get(id);
    if (folder.kind !== 'task' || folder.taskId !== owner.taskId) throw capacityError('The task browser folder identity conflicts with saved data.', 'BROWSER_FOLDER_OWNERSHIP');
    return folder;
  }
  assertLiveCapacity(tab) {
    if (tab.purpose === 'chat-mode') return;
    const live = this.liveTabs().filter(item => item.purpose !== 'chat-mode');
    if (live.length >= this.maxLiveTabs) throw capacityError(`The browser has ${this.maxLiveTabs} live pages. Suspend a page in the browser workspace, or wait for another task to finish. Existing pages were preserved.`, 'BROWSER_LIVE_LIMIT');
  }
  // The live renderer budget is a cache, not a limit on observed resources.
  // Reclaim same-worker untouched documents only with fresh native proof.
  capacityCandidate(tab, owner, excluded) {
    if (!owner || !tab?.capacityReadOnlyOpen || !sameWorkerOwner(tab.owner, owner)
      || excluded.has(tab.id) || tab.parentTabId || [...this.tabs.values()].some(child => child.parentTabId === tab.id)
      || this.surface?.current === tab || this.surface?.pending === tab || tab.humanSurface || tab.protectedContent
      || tab.inheritedEffects || tab.adoptionUncertainEffects || tab.externalHandoff || tab.submissionObservations
      || this.downloads.some(item => item.tabId === tab.id)
      || this.cleanupRuntimeReason(tab) || this.persistenceError) return false;
    return tab.capacityReadOnlyOpen.documentId === inputDocumentId(tab)
      && tab.capacityReadOnlyOpen.url === this.tabURL(tab)
      && /^https?:\/\//i.test(tab.capacityReadOnlyOpen.url);
  }
  async reclaimLiveSlot(owner, { signal, excluded = new Set() } = {}) {
    if (!owner || this.closed || this.persistenceError) return null;
    const deadline = Date.now() + 2500;
    for (const tab of this.liveTabs()) {
      cancel(signal);
      if (Date.now() >= deadline) break;
      if (!this.capacityCandidate(tab, owner, excluded)) continue;
      const window = tab.window, wc = window.webContents, documentId = inputDocumentId(tab), url = this.tabURL(tab);
      const current = () => tab.window === window && inputDocumentId(tab) === documentId && this.tabURL(tab) === url
        && this.capacityCandidate(tab, owner, excluded);
      try {
        // No navigation, focus, input or debugger reattachment for this probe.
        if (!wc.debugger.isAttached()) continue;
        const history = wc.navigationHistory;
        const entries = history?.getAllEntries?.();
        if (!Array.isArray(entries) || !entries.length || entries.length > 2
          || entries.at(-1)?.url !== url || entries.slice(0,-1).some(entry => !blankPageURL(entry?.url))
          || history.canGoForward?.()) continue;
        const tree = await bounded(wc.debugger.sendCommand('Page.getFrameTree'), signal, Math.max(1, Math.min(600,deadline-Date.now())));
        cancel(signal);
        const frame = tree?.frameTree?.frame;
        if (!current() || !frame?.loaderId || frame.url !== url || tree.frameTree.childFrames?.length) continue;
        const dataType=reloadableDataTypes.has(frame.mimeType);
        const html=frame.mimeType==='text/html'&&tab.capacityReadOnlyOpen.inspectedHtml===true;
        if(!dataType&&!html)continue;
        if(dataType){
          const probe = await bounded(wc.executeJavaScript('(' + inspectReloadableDataDocument.toString() + ')()'), signal, Math.max(1,Math.min(600,deadline-Date.now())));
          cancel(signal);
          if (!current() || probe?.eligible !== true || !reloadableDataTypes.has(probe.type)) continue;
        }
        // Verify HTML after recording reading position; no intervening
        // asynchronous work between fresh proof and the suspension.
        const verify=html?async()=>{
          if(!current()||Date.now()>=deadline||!wc.debugger.isAttached())return false;
          const dom=await bounded(wc.debugger.sendCommand('DOM.getDocument',{depth:-1,pierce:true}),signal,Math.max(1,Math.min(900,deadline-Date.now())));
          cancel(signal);
          return current()&&inspectNativeReadOnlyHtml(dom,url);
        }:undefined;
        const result = await this.suspendAtPosition(tab, { automatic:true, current, signal, verify });
        if (!result.suspended || tab.window) continue;
        await this.savedStatus();
        return {tabId:tab.id,url,documentId,retainedDocumentId:inputDocumentId(tab),suspended:true,
          reason:html?'idle-inspected-read-only-html-renderer':'idle-read-only-data-renderer',documentState:'reload-on-wake',formValues:'not-saved'};
      } catch (cause) {
        cancel(signal);
        if (this.persistenceError) throw cause;
        // Incomplete native evidence is not an eligibility decision.
      }
    }
    return null;
  }
  setOwnerAdmission(check) { this.ownerAdmission = check; }
  setPasswordManager(options) { this.passwordManager = new NativePasswordManager(this, options); }
  newTab(url, { restore = false, title = '', window: suppliedWindow, purpose = null, owner: context, humanCreated = false, providerKeyProtected = false, folderId, parentTabId = null, id, passwordManagerContext = null } = {}) {
    if (this.closed) throw error('Browser workspace has closed.');
    if (url === passwordManagerURL && !passwordManagerContext) throw capacityError('Open Passwords from the browser toolbar or password_manager action.', 'PASSWORD_MANAGER_TARGET_REQUIRED');
    let owner = browserOwner(context);
    if (purpose !== null && purpose !== 'chat-mode') throw error('Use a supported contained browser tab purpose.');
    if (purpose === 'chat-mode' && owner) throw capacityError('The human ChatGPT tab cannot belong to an agent task.', 'BROWSER_HUMAN_CHAT_RESERVED');
    const parent = parentTabId ? this.tabs.get(parentTabId) : null;
    if (parentTabId && (!parent || parent.purpose === 'chat-mode' || owner && !sameOwner(parent.owner, owner))) throw capacityError('Choose a parent tab owned by this worker.', 'BROWSER_TAB_OWNERSHIP');
    if (parent && folderId != null && folderId !== parent.folderId) throw capacityError('A child tab must remain in its parent folder.', 'BROWSER_FOLDER_VALIDATION');
    if (!owner && parent?.owner) owner = { ...parent.owner };
    const folder = this.folderFor(owner, parent?.folderId || folderId);
    if (!owner && folder.kind === 'task') owner = { taskId: folder.taskId, runId: 'user', nodeId: conversationBrowserNode, conversationId: folder.taskId };
    // Popup adoption is outside BrowserWorkspace's operation queue. Recheck its
    // actual owner here so a delayed Chromium callback cannot resurrect a retired
    // conversation. Restoring saved metadata is read-only, not new page admission.
    if (!restore) this.ownerAdmission?.(owner);
    if (!suppliedWindow && !restore && this.tabs.size >= this.maxSavedTabs) throw capacityError('The saved browser page capacity is full. Close an unneeded page in the browser workspace.', 'BROWSER_SAVED_LIMIT');
    if (purpose === 'chat-mode' && [...this.tabs.values()].some(existing => existing.purpose === purpose)) throw capacityError('The dedicated human ChatGPT tab is already open.', 'BROWSER_CHAT_MODE_TAB_EXISTS');
    const tab = { passwordManagerContext, id: id || randomUUID(), url, title: blankPageURL(url) ? 'New tab' : title, purpose, folderId: folder.id, parentTabId: parent?.id || null, owner: ownerRecord(owner), humanCreated: humanCreated === true, providerKeyProtected: providerKeyProtected === true, pendingURL: restore && !suppliedWindow ? url : null, preparingURL: !restore && !suppliedWindow ? url : null, window: null, refs: new Map(), refContexts: new Map(), frameRevisions: new Map(), mainRevision: 0, revision: 0, interactionWaiters: new Set(), rendererWaiters: new Set(), suspendedWork: new Set(), loading: Promise.resolve() };
    if (!restore && !suppliedWindow) this.assertLiveCapacity(tab);
    this.tabs.set(tab.id, tab);
    if (owner) this.ownerActiveTabs.set(browserOwnerKey(owner), tab.id); else this.activeTab = tab.id;
    try { if (!restore || suppliedWindow) this.materialize(tab, suppliedWindow); }
    catch (cause) { this.removeTab(tab); throw cause; }
    if (!restore) { this.persist(); this.emit('changed'); }
    return tab;
  }
  materialize(tab, suppliedWindow, restoreHistory = false) {
    if (tab.rendererFailure) throw rendererFailure(tab);
    if (tab.window && !tab.window.isDestroyed()) return;
    if (this.surface?.pending === tab) tab.humanCreated = true;
    if (!suppliedWindow) this.assertLiveCapacity(tab);
    if (suppliedWindow && !this.compatibilitySettled) {
      suppliedWindow.destroy(); throw capacityError('The contained browser compatibility extension is not ready. No popup was adopted.', 'BROWSER_COMPATIBILITY_NOT_READY');
    }
    if (suppliedWindow && ((this.liveSurface ? suppliedWindow.liveSurface !== true : suppliedWindow.webContents.isOffscreen?.() !== true) || suppliedWindow.isVisible() || suppliedWindow.isFocusable())) {
      suppliedWindow.destroy(); throw error('The browser popup could not remain contained. Use the Observe view to inspect the original page.');
    }
    const windowOptions = containedWindowOptions(this.session);
    if (tab.passwordManagerContext) windowOptions.webPreferences.preload = passwordManagerPreload;
    const window = suppliedWindow || (this.liveSurface ? this.createSurfaceWindow(windowOptions, tab) : new BrowserWindow(windowOptions));
    window.removeMenu();
    tab.window = window; tab.suspending = false; tab.closing = false;
    tab.popupViewport = suppliedWindow ? { ready: false, resetRequired: false, pending: null } : null;
    const wc = window.webContents;
    this.emit('tab-materialized', tab);
    const dialogs = routeContainedDialogs(wc, () => tab.humanSurface === true && window.isVisible() && wc.isFocused() && Boolean(BrowserWindow.getFocusedWindow()),
      () => tab.dialogGeneration === tab.debuggerGeneration);
    // Every native lifetime owns its events and protocol readiness.
    const currentWindow = () => !this.closed && this.tabs.get(tab.id) === tab && tab.window === window && !tab.suspending && !tab.closing;
    tab.debuggerGeneration = (tab.debuggerGeneration || 0) + 1;
    tab.containmentReady = null;
    if (tab.passwordManagerContext) this.passwordManager.attach(tab, wc);
    tab.debugEvidence ||= new BrowserTabDiagnostics();
    const diagnostic = (kind, details) => { if (tab.window === window && tab.purpose !== 'chat-mode' && !tab.providerKeyProtected) tab.debugEvidence.lifecycle(kind, details); };
    wc.on('console-message', (_event, details, message, lineNumber, sourceId) => {
      if (tab.window !== window || tab.purpose === 'chat-mode' || tab.providerKeyProtected) return;
      tab.debugEvidence.console(details && typeof details === 'object' ? details : { level: details, message, lineNumber, sourceId });
    });
    for (const [event, kind] of [['did-start-loading', 'loading-started'], ['did-stop-loading', 'loading-stopped'], ['unresponsive', 'unresponsive'], ['responsive', 'responsive']]) wc.on(event, () => diagnostic(kind));
    wc.on('render-process-gone', (_event, details) => diagnostic('renderer-gone', { reason: details?.reason, code: details?.exitCode }));
    wc.on('did-fail-load', (_event, code, description) => diagnostic('navigation-failed', { code, reason: description }));
    wc.debugger.on('detach', (_event, reason) => diagnostic('debugger-detached', { reason }));
    wc.on('render-process-gone', (_event, details) => this.rendererGone(tab, window, details));
    wc.on('login', (event, details, authInfo, callback) => {
      event.preventDefault();
      if (!currentWindow()) { callback(); return; }
      if (this.liveSurface && !window.isDestroyed()) {
        this.beginAuthentication(tab, details, authInfo, callback); return;
      }
      callback();
      tab.inputWarning = 'HTTP authentication was cancelled. This contained browser does not accept credentials through a native login prompt.';
      this.setInteraction(tab, { kind: 'http_auth', status: 'blocked', message: tab.inputWarning, reason: 'http_auth_unsupported' });
    });
    if (this.liveSurface) wc.on('did-stop-loading', () => {
      if (!this.closed && tab.window === window && tab.surfaceNeedsSync && !tab.authenticationChallenge)
        void this.setHumanSurface(tab, tab.humanSurface).catch(() => {});
    });
    wc.debugger.on('message', (_event, method, params) => {
      if (!currentWindow()) return;
      if (!tab.providerKeyProtected) tab.submissionObservations?.observe(method, params);
      if (method === 'Page.fileChooserOpened' && tab.humanSurface) return;
      if (method === 'Page.javascriptDialogOpening' && dialogs.opensInForeground(params?.type)) return;
      if (method === 'Page.javascriptDialogClosed' && dialogs.closed()) return;
      if (method === 'Page.fileChooserOpened') {
        const supported = Number.isSafeInteger(params?.backendNodeId) && params.backendNodeId > 0;
        tab.inputWarning = supported ? 'This page requested files. Choose explicit file paths in BLACKICE, or cancel this selection.' : 'This file request does not expose a contained input. No native file picker was opened.';
        this.setInteraction(tab, { kind: 'file_chooser', status: supported ? 'pending' : 'blocked', message: tab.inputWarning, multiple: params?.mode === 'selectMultiple', ...(supported ? {} : { reason: 'file_input_unavailable' }) }, supported ? { backendNodeId: params.backendNodeId } : null);
      } else if (method === 'Page.javascriptDialogOpening') {
        // An observed native dialog is resolvable through CDP even when
        // Electron reports its own browser handler. A subsequent closed event
        // retires that exact decision if the page or browser resolves it first.
        const supported = ['alert', 'confirm', 'prompt', 'beforeunload'].includes(params?.type);
        const automatic = params?.type === 'alert' && this.canAcknowledgeSiteAlert(tab, window);
        const interaction = this.setInteraction(tab, { automatic, kind: 'javascript_dialog', status: supported ? 'pending' : 'blocked', dialogType: supported ? params.type : 'unknown', message: interactionText(params?.message), ...(params?.type === 'prompt' ? {defaultPrompt:interactionText(params.defaultPrompt)} : {}), ...(supported ? {} : { reason: 'dialog_type_unsupported' }) });
        // Alerts carry information, not a yes/no choice. Keep their message but
        // release the site's modal immediately for admitted agent-owned work.
        if (automatic) tab.alertAcknowledgement = this.acknowledgeSiteAlert(tab, window, interaction);
      } else if (method === 'Page.javascriptDialogClosed' && tab.pendingInteraction?.kind === 'javascript_dialog') {
        tab.pendingInteraction = { ...tab.pendingInteraction, status: 'blocked', reason: params?.result === true ? 'dialog_closed_elsewhere' : 'dialog_cancelled', closedAt: new Date().toISOString() };
        if (tab.surfaceNeedsSync) void this.setHumanSurface(tab, tab.humanSurface).catch(() => {});
        this.emit('changed');
      }
    });
    wc.debugger.on('detach', () => { if (!currentWindow()) return; tab.debuggerGeneration++; tab.containmentReady = null; for (const pending of tab.submissionObservations?.pending?.values() || []) pending.ambiguous = true; this.clearInteraction(tab, { preserveAuthentication: true }); });
    wc.setWindowOpenHandler(({ url }) => {
      if (tab.closing || this.tabs.get(tab.id) !== tab || tab.window !== window) return { action: 'deny' };
      try { this.ownerAdmission?.(tab.owner); } catch { return { action: 'deny' }; }
      const humanCreated = tab.humanCreated || tab.humanSurface === true;
      try { if (url && externalProtocol(url)) {
        this.dispatchExternal(tab, url);
        return { action: 'deny' };
      } } catch { /* Let Chromium handle invalid or relative popup URLs. */ }
      try { if (url && url !== 'about:blank') browserURL(url); if (this.closed || !this.compatibilitySettled) return { action: 'deny' }; }
      catch { return { action: 'deny' }; }
      // Preserve the OAuth opener relationship, but give each browser tab its own
      // lifetime. Closing the source page must not destroy its opened pages.
      if (this.liveSurface) return { action: 'allow', outlivesOpener: true, createWindow: options => {
        const child = this.createSurfaceWindow({ ...containedWindowOptions(this.session), ...options,
          webPreferences: { ...containedWindowOptions(this.session).webPreferences, ...options.webPreferences, session: this.session, offscreen: false } }, tab);
        try { this.recordClickPopup(tab, this.newTab(url || 'about:blank', { window: child, owner: tab.owner, humanCreated, providerKeyProtected: tab.providerKeyProtected === true, folderId: tab.folderId, parentTabId: tab.id })); }
        catch (cause) { child.destroy(); throw cause; }
        return child.webContents;
      } };
      return { action: 'allow', outlivesOpener: true, overrideBrowserWindowOptions: containedWindowOptions(this.session) };
    });
    wc.on('did-create-window', (child, details) => {
      const humanCreated = tab.humanCreated || tab.humanSurface === true;
      if (this.closed || !this.compatibilitySettled || tab.closing || this.tabs.get(tab.id) !== tab || tab.window !== window) child.destroy();
      else try { this.recordClickPopup(tab, this.newTab(details.url || 'about:blank', { window: child, owner: tab.owner, humanCreated, providerKeyProtected: tab.providerKeyProtected === true, folderId: tab.folderId, parentTabId: tab.id })); } catch { if (!child.isDestroyed()) child.destroy(); }
    });
    wc.on('will-attach-webview', event => event.preventDefault());
    // Chromium keeps the outgoing child document executable during a provisional
    // navigation. The event's renderer can already be the incoming renderer.
    // The browser-owned frameTreeNodeId identifies their shared embedding slot.
    const pendingChildNavigations = tab.pendingChildNavigations = new Map();
    wc.on('did-start-navigation', (event, _url, inPlace, isMainFrame, processId, routingId) => {
      if (!currentWindow()) return;
      const main = isMainFrame ?? event?.isMainFrame;
      if (main === true && (inPlace ?? event?.isSameDocument) !== true) {
        const attempt = tab.navigationAttempt, target = event?.url ?? _url;
        if (attempt && !attempt.settled && typeof target === 'string' && target !== attempt.requestedUrl && !attempt.redirected)
          attempt.changed = true;
        else if (!attempt || attempt.settled) tab.navigationFailureRecord = null;
      }
      if (main === true && this.liveSurface) this.cancelAuthentication(tab);
      if (main !== false || (inPlace ?? event?.isSameDocument) !== false) return;
      const frame = event?.frame;
      if (!frame || !Number.isInteger(frame.frameTreeNodeId)) return;
      pendingChildNavigations.set(frame.frameTreeNodeId, { incoming: `${processId ?? frame.processId}-${routingId ?? frame.routingId}`, url: event.url ?? _url });
    });
    // Includes cancellations, downloads and 204 responses with no document commit.
    wc.on('did-stop-loading', () => {
      if (currentWindow() && !wc.isLoading()) pendingChildNavigations.clear();
    });
    const finishChildNavigation = (processId, routingId) => {
      if (!pendingChildNavigations.size) return;
      const terminal = `${processId}-${routingId}`;
      for (const [node, pending] of pendingChildNavigations)
        if (pending.incoming === terminal) pendingChildNavigations.delete(node);
    };
    wc.on('did-redirect-navigation', (event, _url, _inPlace, isMainFrame) => {
      const attempt = tab.navigationAttempt;
      if (currentWindow() && (isMainFrame ?? event?.isMainFrame) === true && attempt && !attempt.settled)
        attempt.redirected = true;
    });
    wc.on('did-frame-navigate', (_event, _url, _responseCode, _statusText, isMainFrame, frameProcessId, frameRoutingId) => {
      if (!currentWindow()) return;
      if (isMainFrame === true && tab.navigationAttempt && !tab.navigationAttempt.settled)
        tab.navigationAttempt.committed = true;
      if (isMainFrame === true) pendingChildNavigations.clear();
      else if (isMainFrame === false) finishChildNavigation(frameProcessId, frameRoutingId);
      // Only a successful new top-level HTTP document can supersede an aborted
      // load. Neither an iframe nor an in-page URL change proves this.
      if (isMainFrame === true && /^https?:\/\//i.test(_url) && _responseCode >= 200 && _responseCode < 400) {
        tab.successfulPageCommit = (tab.successfulPageCommit || 0) + 1;
        if (tab.loadError && tab.abortedPageLoad === tab.loadError) tab.loadError = null;
        tab.abortedPageLoad = null;
      }
      this.navigationChanged(tab, isMainFrame, frameProcessId, frameRoutingId, _url, 'frame-navigation');
    });
    wc.on('did-navigate-in-page', (_event, _url, isMainFrame, frameProcessId, frameRoutingId) => { if (currentWindow()) this.navigationChanged(tab, isMainFrame, frameProcessId, frameRoutingId, _url, 'in-page-navigation'); });
    wc.on('did-fail-load', (_event, code, description, _url, isMainFrame, processId, routingId) => {
      if (!currentWindow()) return;
      if (isMainFrame === false) { if (code !== -3) finishChildNavigation(processId, routingId); }
      else if (code !== -3) {
        tab.abortedPageLoad = null;
        const attempt = tab.navigationAttempt && !tab.navigationAttempt.settled ? tab.navigationAttempt : undefined;
        retainNavigationFailure(tab, String(description || `Navigation failed (${code}).`),
          nativeNavigationFailure(undefined, code), _url, attempt);
        this.emit('changed');
      }
    });
    wc.on('page-title-updated', (_event, value) => { if (!currentWindow()) return; tab.title = value; this.persist(); this.emit('changed'); });
    const handoffExternal = (event, target) => {
      if (!currentWindow()) return;
      try {
        const url = browserURL(target); if (!externalProtocol(url)) return;
        event.preventDefault();
        this.dispatchExternal(tab, url);
      } catch (cause) { tab.inputWarning = `The browser could not open the link: ${cause.message}`; this.emit('changed'); }
    };
    wc.on('will-navigate', handoffExternal);
    wc.on('will-redirect', handoffExternal);
    window.on('close', event => {
      // A script-opened authentication window must be able to finish its own
      // native close lifecycle, so the opener observes window.closed normally.
      if (suppliedWindow) return;
      if (!this.closed && !tab.closing) { event.preventDefault(); window.hide(); this.emit('changed'); }
    });
    window.on('closed', () => {
      // An old renderer can finish closing after an explicit recovery created
      // its replacement. It must not remove that replacement's saved tab.
      if (tab.window !== window) return;
      this.cancelAuthentication(tab);
      this.revokeTabSurfaces(tab);
    tab.window = null;
      if (!tab.suspending) this.removeTab(tab);
      if (!this.closed) { this.persist(); this.emit('changed'); }
    });
    // A new offscreen WebContents needs an inert renderer before Page protocol
    // commands can complete. Never load a website until its native-picker guard
    // and session-wide document-start compatibility script are ready. Restored
    // website URLs remain suspended behind the same guards.
    tab.historyPrimed = false;
    tab.rendererReady = suppliedWindow ? Promise.resolve() : restoreHistory && tab.suspendedNavigation?.entries
      ? primeTabNavigation(wc, tab.suspendedNavigation, tab.url).then(primed => { if (tab.window === window) tab.historyPrimed = primed; })
      : wc.loadURL('about:blank');
    tab.rendererReady.catch(() => {});
    const containment = this.ensureContained(tab); containment.catch(() => {});
    tab.navigationDispatched = Boolean(suppliedWindow);
    tab.loading = suppliedWindow || tab.pendingURL ? Promise.resolve() : containment.then(async () => {
      if (tab.window !== window || tab.rendererFailure) throw rendererFailure(tab);
      tab.navigationDispatched = true;
      try { if (tab.url !== 'about:blank') await this.loadPage(tab, window, tab.url); }
      finally { if (tab.window === window) tab.preparingURL = null; }
    }).catch(reason => { if (tab.window === window) tab.loadError = reason.message; });
  }
  async loadPage(tab, window, url) {
    const commitBeforeLoad = tab.successfulPageCommit || 0;
    const initialUrl = window.webContents.getURL();
    const attempt = { explicit: true, requestedUrl: url, initialBlank: !initialUrl || initialUrl === 'about:blank',
      redirected: false, committed: false, changed: false, settled: false };
    tab.navigationAttempt = attempt; tab.navigationFailureRecord = null;
    try {
      const loading = window.webContents.loadURL(url);
      attempt.nativeLoadDispatched = true;
      await loading;
    }
    catch (reason) {
      if (tab.window !== window || tab.navigationAttempt !== attempt) return;
      const aborted = reason?.code === 'ERR_ABORTED' || reason?.errno === -3;
      if (aborted && (tab.successfulPageCommit || 0) > commitBeforeLoad) return;
      // An abort must not overwrite a separately reported hard load failure.
      if (aborted && tab.loadError && !tab.abortedPageLoad) return;
      const prior = tab.navigationFailureRecord?.attempt === attempt ? tab.navigationFailureRecord : null;
      let facts = nativeNavigationFailure(reason?.code, reason?.errno);
      if (!facts.navigationErrorCode && facts.navigationErrorNumber === undefined && prior) facts = prior.facts;
      else if (prior && (prior.facts.navigationErrorCode && facts.navigationErrorCode && prior.facts.navigationErrorCode !== facts.navigationErrorCode
        || prior.facts.navigationErrorNumber !== undefined && facts.navigationErrorNumber !== undefined && prior.facts.navigationErrorNumber !== facts.navigationErrorNumber))
        facts = { ...facts, navigationStage: 'other' };
      retainNavigationFailure(tab, reason?.message || String(reason), facts, prior?.failedUrl || url, attempt);
      tab.abortedPageLoad = aborted ? tab.loadError : null;
    } finally { attempt.settled = true; }
  }
  tab(id) { const tab = this.tabs.get(id || this.activeTab); if (!tab || tab.window?.isDestroyed()) throw error('Choose an existing browser tab, or open a URL first.'); return tab; }
  removeTab(tab) {
    this.cancelAuthentication(tab);
    this.revokeTabSurfaces(tab);
    this.tabs.delete(tab.id); this.protection.forgetTab(tab.id);
    for (const child of this.tabs.values()) if (child.parentTabId === tab.id) child.parentTabId = this.tabs.has(tab.parentTabId) ? tab.parentTabId : null;
    for (const [key, id] of this.ownerActiveTabs) if (id === tab.id) { const next = [...this.tabs.values()].find(item => browserOwnerKey(item.owner) === key); if (next) this.ownerActiveTabs.set(key, next.id); else this.ownerActiveTabs.delete(key); }
    if (this.activeTab === tab.id) this.activeTab = [...this.tabs.values()].find(item => !item.owner)?.id || this.tabs.keys().next().value || null;
  }
  /** Safety state must be checked both before and after asynchronous DOM inspection. */
  cleanupRuntimeReason(tab, webContents = null) {
    if(tab?.inUse===true)return 'This tab is explicitly marked in use.';
    if (!tab || this.tabs.get(tab.id) !== tab || this.closed || tab.closing)
      return 'The cleanup tab is no longer available.';
    if (tab.purpose === 'chat-mode' || tab.providerKeyProtected
      || tab.humanCreated || tab.userPinned)
      return 'This is a reserved or person-touched page.';
    if (tab.authenticationChallenge || tab.pendingInteraction || tab.suspendedWork?.size
      || this.downloads.some(item => item.tabId === tab.id && item.status === 'downloading')
      || tab.submissionObservations?.pending?.size || tab.externalHandoff && tab.externalHandoff.status !== 'handed-to-os'
      || tab.rendererFailure || tab.loadError)
      return 'This page has unsettled interaction, authentication, download or external effects.';
    if (!tab.window || tab.window.isDestroyed() || tab.pendingURL || tab.suspending)
      return 'This page is suspended or becoming unavailable.';
    const wc = tab.window.webContents;
    if (!wc || wc !== (webContents || wc) || wc.isDestroyed?.() || wc.isLoading?.())
      return 'This page is loading or its native renderer changed.';
    return null;
  }
  /** Inspect every reachable frame and shadow tree, without page navigation or input. */
  async cleanupInspection(tabId, { signal } = {}) {
    cancel(signal);
    const tab = this.tabs.get(tabId);
    if (!tab) return { state: 'gone' };
    const reason = this.cleanupRuntimeReason(tab);
    if (reason) return { state: 'unknown', reason };
    const wc = tab.window.webContents, window = tab.window;
    const beforeUrl = this.tabURL(tab), beforeDocument = inputDocumentId(tab);
    let timer;
    try {
      const result = await Promise.race([
        wc.executeJavaScript('(' + inspectCleanupDOM.toString() + ')(document)'),
        new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Inspection timed out.')), 1200); }),
      ]);
      cancel(signal);
      const after = this.cleanupRuntimeReason(tab, wc);
      if (after) return { state: 'unknown', reason: after };
      if (tab.window !== window || this.tabURL(tab) !== beforeUrl
        || inputDocumentId(tab) !== beforeDocument)
        return { state: 'unknown', reason: 'The inspected document or native window changed.' };
      // Never convert Boolean false, partial / error results, or absent roots
      // into evidence that the whole page was inspected.
      if (!result || typeof result !== 'object' ||
        !['clear', 'limited', 'interactive', 'unknown'].includes(result.state))
        return { state: 'unknown', reason: 'The page returned an incomplete inspection result.' };
      // No page-JS probe can see a closed shadow root on an ordinary div/span.
      // Treat any legacy 'clear' response as limited, not proof that the
      // entire native document contains no unfinished user content.
      return result.state === 'clear'
        ? { state: 'limited', coverage: 'reachable-dom-only',
            reason: 'No visible editable content detected; closed shadow roots on ordinary div/span elements can contain hidden forms.' }
        : result;
    } catch (cause) {
      if (signal?.aborted) cancel(signal);
      return { state: 'unknown', reason: 'The page did not confirm that its embedded scopes were inspected.' };
    } finally { clearTimeout(timer); }
  }
  closeTab(tab) {
    this.vision?.stopForTab(tab.id).catch(() => {});
    this.cancelAuthentication(tab);
    this.revokeTabSurfaces(tab);
    tab.closing = true; tab.suspending = false;
    if (tab.window && !tab.window.isDestroyed()) tab.window.destroy(); else this.removeTab(tab);
    this.persist(); this.emit('changed');
  }
  rendererGone(tab, window, details = {}) {
    if (this.closed || tab.closing || tab.suspending || tab.window !== window) return;
    this.vision?.stopForTab(tab.id).catch(() => {});
    // Preserve the page identity, but discard every renderer-owned target and
    // release the dead window's native resources. Never replay a website load
    // or input here: even a completed click may have lost its response.
    try { tab.url = this.tabURL(tab); tab.title = window.webContents.getTitle() || tab.title; } catch {}
    const reasons = ['clean-exit', 'abnormal-exit', 'killed', 'crashed', 'oom', 'launch-failed', 'integrity-failure'];
    tab.rendererFailure = { reason: reasons.includes(details.reason) ? details.reason : 'unknown', ...(Number.isInteger(details.exitCode) ? { exitCode: details.exitCode } : {}), at: new Date().toISOString() };
    tab.pendingURL = tab.url; tab.preparingURL = null; tab.revision++; this.retireAllReferences(tab, 'document-changed', undefined, 'renderer-gone');
    this.clearInteraction(tab); tab.suspendedWork.clear();
    tab.containmentReady = null; tab.rendererReady = null; tab.loading = Promise.resolve();
    for (const notify of tab.rendererWaiters || []) notify();
    tab.rendererWaiters?.clear();
    this.revokeTabSurfaces(tab);
    tab.window = null;
    // Chromium is still notifying renderer-process observers here. Destroying
    // a BrowserWindow synchronously can re-enter native renderer-host shutdown
    // (EXCEPTION_BREAKPOINT in affected Electron/Chromium versions). Retire
    // the tab immediately, but release the old native window on the next turn.
    setTimeout(() => {
      try { if (!window.isDestroyed()) window.destroy(); } catch {}
    }, 0);
    this.persist(); this.emit('changed');
  }
  async suspendAtPosition(tab, { automatic = false, current, signal, verify } = {}) {
    const window = tab.window, url = this.tabURL(tab), revision = tab.revision;
    let position;
    if (window && !tab.pendingInteraction && !tab.suspendedWork.size && !tab.authenticationChallenge) {
      try {
        position = await bounded(window.webContents.executeJavaScript('({url: location.href, x: window.scrollX, y: window.scrollY})'), signal, 800);
      } catch { cancel(signal); }
    }
    if (tab.window !== window || tab.revision !== revision || this.tabURL(tab) !== url || current && !current())
      return { suspended:false, reason:'The page changed while recording its reading position.' };
    if(verify){
      if(!await verify())return {suspended:false,reason:'The current native document is not verified read-only.'};
      cancel(signal);
      if(tab.window!==window||tab.revision!==revision||this.tabURL(tab)!==url||current&&!current())
        return {suspended:false,reason:'The verified document changed before suspension.'};
    }
    return this.suspendTab(tab, {automatic, position});
  }
  suspendTab(tab, { automatic = false, position } = {}) {
    if (!tab.window) return { suspended: true, alreadySuspended: true };
    if(automatic&&tab.inUse)return {suspended:false,reason:'This tab is explicitly marked in use.'};
    if (automatic && tab.userPinned) return { suspended: false, reason: 'The person interacted with this page; keep it open until they suspend or close it.' };
    if (tab.pendingInteraction || tab.suspendedWork.size) return { suspended: false, reason: 'A website interaction still requires inspection.' };
    if (this.downloads.some(item => item.tabId === tab.id && item.status === 'downloading')) return { suspended: false, reason: 'A download is still running.' };
    tab.url = this.tabURL(tab); tab.title = tab.window.webContents.getTitle() || tab.title; tab.pendingURL = tab.url; tab.preparingURL = null;
    tab.suspendedNavigation = captureTabNavigation(tab.window.webContents, tab.url, position);
    tab.revision++; this.retireAllReferences(tab, 'document-changed', undefined, 'tab-suspended'); this.revokeTabSurfaces(tab); tab.suspending = true; tab.userPinned = false; tab.containmentReady = null; tab.rendererReady = null; tab.loading = Promise.resolve();
    if (!tab.window.isDestroyed()) tab.window.destroy(); tab.window = null; this.persist(); this.emit('changed');
    return { suspended: true, historyEntries: tab.suspendedNavigation?.entries?.length ?? null,
      ...(tab.suspendedNavigation?.omittedEntries ? { omittedHistoryEntries:tab.suspendedNavigation.omittedEntries } : {}),
      scrollPosition: tab.suspendedNavigation?.position ?? null,
      documentState: 'reload-on-wake', formValues: 'not-saved' };
  }
  async releaseOwner(context, { status, retainForContinuation = false } = {}) {
    const owner = browserOwner(context), suspended = [], retained = [], released = [], closed = [], folders = new Set();
    if (!owner) throw capacityError('A host browser owner is required for cleanup.', 'BROWSER_OWNER_INVALID');
    for (const tab of [...this.tabs.values()]) if (tab.purpose !== 'chat-mode' && sameWorkerOwner(tab.owner, owner) && tab.owner.runId === owner.runId) {
      if(tab.inUse){retained.push({tabId:tab.id,reason:'This tab is explicitly marked in use; ownership and live state are retained.'});continue;}
      if (['paused', 'awaiting_input', 'running', 'queued'].includes(status)) { retained.push({ tabId: tab.id, reason: 'This task is not finished; preserve its live page state.' }); continue; }
      // Ending an engine run does not end its durable task. Preserve the live
      // document for a supported Continue, including uncertain external effects.
      // Explicit human handbacks and ordinary terminal cleanup keep their policy.
      if (retainForContinuation === true && (status === 'failed' || status === 'cancelled')) {
        retained.push({ tabId: tab.id, reason: 'This task may be continued; preserve its live page state and ownership.' }); continue;
      }
      if (status === 'completed') {
        // The conversation, not an individual worker run, owns its browser pages.
        // Preserve them for review and continuation until the person archives,
        // trashes, or explicitly closes tabs in the browser workspace.
        retained.push({ tabId: tab.id, reason: 'The conversation is still available; tabs close when it is archived, moved to Trash, or explicitly closed.' });
        continue;
      } else if (status === 'failed' || status === 'cancelled' || status === 'awaiting-user') {
        // A failed worker cannot transfer its own tab. Release the exact saved
        // page to the person for a future explicit take_ownership. Never replay
        // an uncertain input, interrupt an active dialog or stop a download.
        const busy = tab.pendingInteraction || tab.suspendedWork.size
          || this.downloads.some(item => item.tabId === tab.id && item.status === 'downloading');
        if (busy || tab.protectedContent) {
          retained.push({ tabId: tab.id, reason: 'An interaction, download or protected page still needs inspection.' }); continue;
        }
        // Preserve pages a person has interacted with; ordinary agent-only
        // tabs remain subject to the existing suspend-on-failure policy.
        // Preserve the live verification/login challenge for the person in Observe.
        // A terminal failure still suspends ordinary idle agent-only tabs.
        if (status !== 'awaiting-user' && !tab.userPinned && !tab.humanCreated) {
          const result = await this.suspendAtPosition(tab, { automatic: true, current: () => sameWorkerOwner(tab.owner, owner) && tab.owner.runId === owner.runId });
          if (!result.suspended) { retained.push({ tabId: tab.id, reason: result.reason }); continue; }
          suspended.push(tab.id);
        }
        folders.add(tab.folderId);
        const restored = returnTerminalBrowserTab(tab, { folderId: DEFAULT_FOLDER });
        if (!restored) { retained.push({ tabId: tab.id, reason: 'The tab cannot yet change ownership.' }); continue; }
        for (const child of this.tabs.values()) if (child.parentTabId === tab.id) child.parentTabId = null;
        for (const [key, id] of this.ownerActiveTabs) if (id === tab.id) this.ownerActiveTabs.delete(key);
        tab.ownershipReceipt = { action: 'terminal_owner_released', tabId: tab.id,
          previousOwner: restored.previousOwner, owner: null, status, at: new Date().toISOString() };
        released.push(tab.id);
      } else {
        const result = await this.suspendAtPosition(tab, { automatic: true, current: () => sameWorkerOwner(tab.owner, owner) && tab.owner.runId === owner.runId });
        if (result.suspended) suspended.push(tab.id); else retained.push({ tabId: tab.id, reason: result.reason });
      }
    }
    if (closed.length || released.length) {
      for (const id of folders) {
        const folder = this.folders.get(id);
        if (folder?.kind === 'task' && folder.taskId === owner.taskId && ![...this.tabs.values()].some(tab => tab.folderId === id)) this.folders.delete(id);
      }
      this.persist(); this.emit('changed');
    }
    await this.writeChain;
    if (this.persistenceError) throw Object.assign(error('Browser cleanup ran, but its saved folder state could not be confirmed.'), { code: 'BROWSER_SAVE_FAILED' });
    return { suspended, retained, released, ...(status === 'completed' ? { closed } : {}) };
  }
  async organize(args, source, context) {
    const owner = source === 'user' ? null : browserOwner(context);
    const assertFolder = folder => {
      if (owner && !(folder.kind === 'task' && folder.taskId === owner.taskId) && !(owner.allowUserTabs && folder.kind === 'user')) throw capacityError('Choose a browser folder belonging to this task.', 'BROWSER_FOLDER_OWNERSHIP');
    };
    const assertTab = tab => {
      if (source !== 'user' && tab.purpose === 'chat-mode') throw capacityError('The human ChatGPT tab is reserved for its caller.', 'BROWSER_HUMAN_CHAT_RESERVED');
      if (owner && !sameOwner(tab.owner, owner) && !(owner.allowUserTabs && !tab.owner)) throw capacityError('This browser tab belongs to another task.', 'BROWSER_TAB_OWNERSHIP');
    };
    if (args.action.startsWith('collection_') || args.action === 'tab_collect') {
      if(args.action === 'tab_collect') assertTab(this.tab(args.tabId));
      organizeBrowserCollection(this.collections,this.tabs,args);
      this.persist();this.emit('changed');return this.savedStatus();
    }
    if (args.action === 'folder_create') {
      if (this.folders.size >= this.maxSavedTabs) this.reclaimEmptyGeneratedTaskFolder();
      if (this.folders.size >= this.maxSavedTabs) throw capacityError('The browser folder capacity is full.', 'BROWSER_FOLDER_LIMIT');
      const now = new Date().toISOString(), folder = { id: `folder_${randomUUID()}`, name: folderName(args.name), kind: owner ? 'task' : 'user', ...(owner ? { taskId: owner.taskId } : {}), createdAt: now, updatedAt: now };
      this.folders.set(folder.id, folder); this.persist(); this.emit('changed'); return this.savedStatus({ folder: { ...folder } });
    }
    if (args.action === 'folder_rename' || args.action === 'folder_close') {
      const folder = this.folders.get(args.folderId); if (!folder) throw capacityError('Choose an existing browser folder.', 'BROWSER_FOLDER_NOT_FOUND');
      assertFolder(folder);
      if (args.action === 'folder_rename') { folder.name = folderName(args.name); folder.updatedAt = new Date().toISOString(); }
      else {
        const affected = [...this.tabs.values()].filter(tab => tab.folderId === folder.id);
        affected.forEach(assertTab);
        affected.forEach(assertTabNotInUse);
        for (const tab of affected) this.closeTab(tab);
        if (folder.id !== DEFAULT_FOLDER) this.folders.delete(folder.id);
      }
      this.persist(); this.emit('changed'); return this.savedStatus();
    }
    const tab = this.tab(args.tabId); assertTab(tab);
    if (args.action === 'suspend') { if(source!=='user')assertTabNotInUse(tab); const receipt = await this.suspendAtPosition(tab, { current: () => { assertTab(tab); if (source !== 'user') assertTabNotInUse(tab); return true; } }); return this.savedStatus({ receipt: { tabId: tab.id, ...receipt } }); }
    if (args.action === 'tab_move') {
      const parent = args.parentTabId == null ? null : this.tabs.get(args.parentTabId), folder = this.folders.get(args.folderId || parent?.folderId || tab.folderId);
      if (!folder || args.parentTabId != null && !parent) throw capacityError('Choose an existing browser folder and parent tab.', 'BROWSER_FOLDER_NOT_FOUND');
      assertFolder(folder); if (parent) assertTab(parent);
      if (tab.purpose === 'chat-mode' || parent?.purpose === 'chat-mode' || source !== 'user' && (tab.owner ? folder.kind !== 'task' || folder.taskId !== tab.owner.taskId : folder.kind !== 'user')) throw capacityError('Keep task-owned and personal tabs in their own folders.', 'BROWSER_FOLDER_OWNERSHIP');
      if (parent && (parent.folderId !== folder.id || source !== 'user' && !sameOwner(parent.owner, tab.owner))) throw capacityError('A parent tab must have the same folder and task owner.', 'BROWSER_TAB_OWNERSHIP');
      const branch = new Set([tab.id]); let changed = true;
      while (changed) { changed = false; for (const child of this.tabs.values()) if (branch.has(child.parentTabId) && !branch.has(child.id)) { branch.add(child.id); changed = true; } }
      if (parent && branch.has(parent.id)) throw capacityError('A tab cannot become a child of its own branch.', 'BROWSER_TAB_CYCLE');
      for (const id of branch) assertTab(this.tabs.get(id));
      const destinationOwner = source === 'user' ? folder.kind === 'user' ? null : parent?.owner ||
        (tab.owner?.taskId === folder.taskId ? tab.owner : { taskId: folder.taskId, runId: 'user', nodeId: conversationBrowserNode, conversationId: folder.taskId }) : tab.owner;
      for (const id of branch) {
        const moved = this.tabs.get(id); moved.folderId = folder.id;
        if (source === 'user') { moved.owner = ownerRecord(destinationOwner); moved.humanCreated = true; moved.userPinned = true; this.revokeMismatchedSurfaces(moved); }
      }
      if (source === 'user') {
        for (const [key, id] of this.ownerActiveTabs) if (browserOwnerKey(this.tabs.get(id)?.owner) !== key) {
          const next = [...this.tabs.values()].find(item => browserOwnerKey(item.owner) === key);
          if (next) this.ownerActiveTabs.set(key, next.id); else this.ownerActiveTabs.delete(key);
        }
        if (destinationOwner && !this.ownerActiveTabs.has(browserOwnerKey(destinationOwner))) this.ownerActiveTabs.set(browserOwnerKey(destinationOwner), tab.id);
      }
      tab.parentTabId = parent?.id || null; this.persist(); this.emit('changed'); return this.savedStatus();
    }
    throw capacityError('Choose a supported browser organization action.', 'BROWSER_VALIDATION');
  }
  setInteraction(tab, value, target = null) {
    if (tab.authenticationChallenge && value.kind !== 'http_auth') {
      this.cancelAuthentication(tab, { emit: false });
      if (tab.authenticationChallenge) return tab.pendingInteraction;
    }
    const interaction = { id: `browser_input_${randomUUID()}`, tabId: tab.id, url: tab.window.webContents.getURL() || tab.url, documentId: inputDocumentId(tab), createdAt: new Date().toISOString(), ...value };
    tab.pendingInteraction = interaction; tab.interactionTarget = target;
    if (['javascript_dialog', 'http_auth'].includes(interaction.kind) && interaction.status === 'pending' && !interaction.automatic) for (const notify of tab.interactionWaiters) notify();
    this.emit('changed'); return interaction;
  }
  canAcknowledgeSiteAlert(tab, window) {
    if (!tab.owner || tab.humanSurface || tab.userPinned || tab.providerKeyProtected || this.closed || tab.window !== window) return false;
    try { this.ownerAdmission?.(tab.owner); return this.activeOwnerResolver?.(tab.owner) === true; } catch { return false; }
  }
  async acknowledgeSiteAlert(tab, window, interaction) {
    if (tab.pendingInteraction?.id !== interaction.id || interaction.dialogType !== 'alert') return;
    const notice = { ...interaction, status: 'acknowledging', source: 'website-alert', automatic: true };
    tab.siteNotices = [...(tab.siteNotices || []), notice].slice(-20);
    try {
      // Do not rerun upload/input. This only releases the observed one-button alert.
      await bounded(window.webContents.debugger.sendCommand('Page.handleJavaScriptDialog', { accept: true }), undefined, 8000);
      notice.status = 'acknowledged'; notice.resolvedAt = new Date().toISOString();
      if (tab.window === window && tab.pendingInteraction?.id === interaction.id) this.clearInteraction(tab);
    } catch {
      notice.status = 'unresolved';
      if (tab.pendingInteraction?.id === interaction.id) {
        tab.pendingInteraction.automatic = false;
        for (const notify of tab.interactionWaiters) notify();
      }
      // Preserve the exact pending interaction for normal explicit recovery.
    }
    this.emit('site-notice', { tabId: tab.id, owner: { ...tab.owner }, notice: structuredClone(notice) });
    this.emit('changed');
  }
  clearInteraction(tab, { preserveAuthentication = false } = {}) {
    if (preserveAuthentication && tab.authenticationChallenge) return;
    this.cancelAuthentication(tab, { emit: false });
    if (tab.authenticationChallenge) return;
    tab.pendingInteraction = null; tab.interactionTarget = null; tab.inputWarning = null;
  }
  beginAuthentication(tab, details, authInfo, callback) {
    const previous = tab.authenticationChallenge;
    if (previous) { tab.authenticationChallenge = null; previous.active = false; }
    const id = `browser_auth_${randomUUID()}`, fields = authenticationFields(details, authInfo, this.tabURL(tab));
    const challenge = { id, callback, window: tab.window, revision: tab.revision, active: true };
    tab.authenticationChallenge = challenge;
    tab.surfaceNeedsSync = true;
    this.setInteraction(tab, { id, challengeId: id, kind: 'http_auth', status: 'pending', ...fields,
      message: fields.isProxy ? 'The network proxy requires a username and password.' : 'This website requires a username and password.' });
    // Install the new identity before releasing an older request: a native
    // callback may synchronously produce a subsequent authentication challenge.
    if (previous) { const finish = previous.callback; previous.callback = null; try { finish?.(); } catch {} }
    return id;
  }
  cancelAuthentication(tab, { emit = true } = {}) {
    const challenge = tab.authenticationChallenge;
    if (!challenge) return false;
    tab.authenticationChallenge = null; challenge.active = false;
    if (tab.pendingInteraction?.id === challenge.id) { tab.pendingInteraction = null; tab.interactionTarget = null; tab.inputWarning = null; }
    const finish = challenge.callback; challenge.callback = null;
    try { finish?.(); } catch {}
    if (emit) this.emit('changed');
    return true;
  }
  resolveAuthentication(request) {
    const cancelled = request?.action === 'cancel-auth';
    if (!cancelled && request?.action !== 'authenticate') throw error('Choose a website sign-in action.');
    const allowed = cancelled ? ['action', 'tabId', 'challengeId'] : ['action', 'tabId', 'challengeId', 'username', 'password'];
    if (Object.keys(request).some(key => !allowed.includes(key))) throw Object.assign(error('Use only the website sign-in fields.'), { code: 'BROWSER_AUTHENTICATION_VALIDATION', status: 400 });
    if (typeof request.tabId !== 'string' || !validId(request.tabId) || typeof request.challengeId !== 'string' || !validId(request.challengeId)) throw authenticationChanged();
    if (!cancelled && [request.username, request.password].some(value => typeof value !== 'string' || value.length > 4096 || value.includes('\0')))
      throw Object.assign(error('Enter a username and password of at most 4,096 characters each.'), { code: 'BROWSER_AUTHENTICATION_VALIDATION', status: 400 });
    const tab = this.tabs.get(request.tabId), challenge = tab?.authenticationChallenge;
    if (challenge?.id === request.challengeId && (!tab.window || tab.window !== challenge.window || tab.window.isDestroyed() || challenge.revision !== tab.revision)) this.cancelAuthentication(tab);
    if (!this.liveSurface || this.closed || !tab || !challenge?.active || challenge.id !== request.challengeId
        || !tab.window || tab.window !== challenge.window || tab.window.isDestroyed() || challenge.revision !== tab.revision) throw authenticationChanged();
    // Consume before invoking Chromium; repeated submissions and reentrant
    // challenges must never reuse this callback or receive old credentials.
    tab.authenticationChallenge = null; challenge.active = false;
    if (tab.pendingInteraction?.id === challenge.id) { tab.pendingInteraction = null; tab.interactionTarget = null; tab.inputWarning = null; }
    const finish = challenge.callback; challenge.callback = null;
    try { if (cancelled) finish(); else finish(request.username, request.password); }
    catch { this.emit('changed'); throw Object.assign(error('The website sign-in response could not be confirmed. Inspect the tab before trying again.'), { code: 'BROWSER_AUTHENTICATION_UNCERTAIN', status: 409 }); }
    this.emit('changed');
    return { tabId: tab.id, challengeId: challenge.id, submitted: !cancelled, cancelled };
  }
  interactionReceipt(tab, extra = {}) {
    return { tabId: tab.id, url: tab.window.webContents.getURL(), documentId: inputDocumentId(tab), ...(tab.pendingInteraction ? { pendingInteraction: structuredClone(tab.pendingInteraction) } : {}), ...extra };
  }
  currentInteraction(tab, args) {
    this.assertInputDocument(tab, args);
    const value = tab.pendingInteraction;
    if (!value || value.id !== (args.interactionId || args.chooserId) || value.tabId !== tab.id || value.documentId !== inputDocumentId(tab) || value.url !== tab.window.webContents.getURL()) throw interactionChanged();
    return value;
  }
  async pageWork(tab, promise, signal, ms = 12000) {
    const native = Promise.resolve(promise); native.catch(() => {});
    const window = tab.window;
    let interrupted = false, notify, rendererGone;
    const pending = new Promise((_, reject) => { notify = () => { interrupted = true; reject(interactionError()); }; rendererGone = () => reject(rendererFailure(tab, true)); });
    tab.interactionWaiters.add(notify);
    (tab.rendererWaiters ||= new Set()).add(rendererGone);
    if (tab.rendererFailure) rendererGone();
    if (['javascript_dialog', 'http_auth'].includes(tab.pendingInteraction?.kind) && tab.pendingInteraction.status === 'pending' && !tab.pendingInteraction.automatic) notify();
    try {
      const value = await bounded(Promise.race([native, pending]), signal, ms);
      if (tab.window !== window || window?.isDestroyed?.()) throw Object.assign(error('The native browser document was retired while an operation was in flight.'), { code: 'BROWSER_CONTAINMENT_LOST' });
      return value;
    }
    finally {
      tab.interactionWaiters.delete(notify);
      tab.rendererWaiters.delete(rendererGone);
      // A modal-suspended protocol operation is not a completed operation.
      // Keep it observed and reject unrelated input until an explicit decision
      // has released it; do not replay its original command on resolution.
      if (interrupted && !tab.rendererFailure && tab.window === window) { tab.suspendedWork.add(native); native.finally(() => { tab.suspendedWork.delete(native); this.emit('changed'); }).catch(() => {}); }
    }
  }
  async resolveInteraction(tab, args, signal) {
    const current = this.currentInteraction(tab, args);
    if (current.status === 'blocked') {
      if (args.decision !== 'acknowledge' || args.promptText !== undefined) throw Object.assign(error('This interaction was already closed or cancelled. Acknowledge this exact interaction, then inspect the page and choose your next action.'), { code: 'BROWSER_INTERACTION_STALE', actionDispatched: false, inputDispatched: false });
      this.clearInteraction(tab); this.emit('changed');
      return this.interactionReceipt(tab, { receipt: { interactionId: current.id, acknowledged: true, replayed: false } });
    }
    if (current.kind === 'file_chooser') {
      if (args.decision !== 'dismiss' || args.promptText !== undefined) throw error('Upload explicitly chosen files, or dismiss this file request.');
      const backendNodeId = tab.interactionTarget?.backendNodeId;
      if (!Number.isSafeInteger(backendNodeId)) throw interactionChanged();
      await this.ensureContained(tab, signal); this.currentInteraction(tab, args); cancel(signal);
      await this.cdp(tab, 'DOM.setFileInputFiles', { files: [], backendNodeId }, signal);
    } else if (current.kind === 'javascript_dialog') {
      const decision = args.decision === 'acknowledge' && current.dialogType === 'alert' ? 'accept' : args.decision;
      if (!['accept', 'dismiss'].includes(decision) || args.promptText !== undefined && (current.dialogType !== 'prompt' || decision !== 'accept')) throw error('Accept or dismiss this exact dialog; prompt text is only valid for accepting a prompt.');
      await this.ensureContained(tab, signal); this.currentInteraction(tab, args); cancel(signal);
      // This one command is deliberately outside pageWork: it releases the
      // modal that pageWork is observing, without queueing another DOM script.
      await this.cdp(tab, 'Page.handleJavaScriptDialog', { accept: decision === 'accept', ...(args.promptText !== undefined ? { promptText: args.promptText } : {}) }, signal);
    } else throw error('This interaction cannot be completed in the contained browser.');
    if (tab.pendingInteraction?.id === current.id) this.clearInteraction(tab);
    this.emit('changed');
    return this.interactionReceipt(tab, { receipt: { interactionId: current.id, decision: args.decision, replayed: false, inspectBeforeContinuing: true } });
  }
  async activate(tab, signal, { forHumanSurface = false, observeCurrentPopup = false } = {}) {
    if (tab.rendererFailure) throw rendererFailure(tab);
    if (!tab.window) this.materialize(tab, undefined, true);
    if (tab.authenticationChallenge || forHumanSurface && hasPendingDialogDecision(tab)) return;
    await this.ensureContained(tab, signal);
    if (tab.authenticationChallenge) return;
    if (tab.surfaceNeedsSync) await this.setHumanSurface(tab, tab.humanSurface);
    if (tab.authenticationChallenge) return;
    if (tab.pendingURL) {
      const url = tab.pendingURL; tab.pendingURL = null; tab.preparingURL = url; tab.loadError = null;
      const window = tab.window;
      const checkpoint = tab.suspendedNavigation, primed = tab.historyPrimed;
      tab.suspendedNavigation = null; tab.historyPrimed = false;
      tab.resumeObservation = { documentState:'reloaded', formValues:'not-restored', history:'unavailable', scroll:'unavailable' };
      tab.loading = (primed ? resumeTabNavigation(window.webContents, checkpoint.index)
        : url === 'about:blank' && window.webContents.getURL() === url ? Promise.resolve() : this.loadPage(tab, window, url))
        .then(async restored => {
          if (tab.window !== window || tab.loadError) return;
          if (primed) tab.resumeObservation.history = restored && !checkpoint.omittedEntries ? 'restored' : 'partial';
          if (checkpoint?.omittedEntries) tab.resumeObservation.omittedHistoryEntries = checkpoint.omittedEntries;
          if (!checkpoint?.position || window.webContents.getURL() !== url) return;
          const position = { url, ...checkpoint.position };
          try {
            const actual = await bounded(window.webContents.executeJavaScript('(' + restoreDocumentScroll.toString() + ')(' + JSON.stringify(position) + ')'), undefined, 800);
            if (tab.window === window && actual && Number.isFinite(actual.x) && Number.isFinite(actual.y)) {
              tab.resumeObservation.scroll = actual.x === position.x && actual.y === position.y ? 'restored' : 'clamped';
              tab.resumeObservation.position = { x:actual.x, y:actual.y };
            }
          } catch { /* The reloaded page remains usable when scroll inspection fails. */ }
        })
        .catch(reason => { if (tab.window === window) tab.loadError = reason.message; })
        .finally(() => { if (tab.window === window) tab.preparingURL = null; });
    }
    await this.pageWork(tab, tab.loading, signal, 20000);
    await this.ensureLiveViewport(tab, signal, { forHumanSurface, observeCurrentPopup });
  }
  async show() { throw Object.assign(error('Browser pages stay contained inside BLACKICE. Use the Observe view to inspect and control them.'), { code: 'BROWSER_CONTAINED' }); }
  async download(item, contents) {
    const fileName = path.basename(item.getFilename()).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || 'download';
    const target = path.join(this.downloadDir, `${Date.now()}-${randomUUID().slice(0,8)}-${fileName}`);
    item.setSavePath(target);
    const record = { id: randomUUID(), tabId: [...this.tabs.values()].find(t => t.window?.webContents === contents)?.id, name: fileName, path: target, status: 'downloading', receivedBytes: 0, totalBytes: item.getTotalBytes() };
    this.downloads.push(record); this.pruneDownloads();
    let finish; const settled = new Promise(resolve => { finish = resolve; });
    const active = { item, settled, requested: false }; this.activeDownloadItems.set(record.id, active);
    item.on('updated', () => { record.receivedBytes = item.getReceivedBytes(); record.totalBytes = item.getTotalBytes(); });
    item.once('done', (_event, state) => { record.status = state; this.activeDownloadItems.delete(record.id); finish(state); this.pruneDownloads(); this.emit('changed'); }); this.emit('changed');
  }
  // Called only after the restart admission gate has closed and the owned
  // BrowserWorkspace operation has physically settled. Never touch the
  // reserved human conversation, and never repeat a dispatched dismissal or
  // download cancellation whose result is unknown.
  async stopForRestart({ signal, onEffect } = {}) {
    const effects = { loads: [], interactions: [], downloads: [] };
    const report = () => { if (!signal?.aborted && typeof onEffect === 'function') onEffect(structuredClone(effects)); };
    try {
      cancel(signal);
      // An unresponsive tab must not prevent independent tabs or downloads
      // from receiving their own stop request before the restart deadline.
      // Each operation still records uncertainty before dispatch, is bounded
      // by the shared abort signal, and never replays an uncertain effect.
      const stopTab = async tab => {
        if (tab.purpose === 'chat-mode' || !tab.window || tab.window.isDestroyed()) return;
        const interaction = tab.pendingInteraction;
        if (interaction) {
          const item = { tabId: tab.id, kind: interaction.kind, outcome: 'uncertain' }; effects.interactions.push(item);
          report(); cancel(signal);
          if (tab.restartInteraction?.id !== interaction.id) {
            tab.restartInteraction = { id: interaction.id };
            try {
              if (interaction.kind === 'http_auth') {
                if (!this.cancelAuthentication(tab)) throw error('The authentication interaction changed.');
              } else {
                const args = { interactionId: interaction.id, expectedUrl: interaction.url, expectedDocumentId: interaction.documentId,
                  decision: interaction.status === 'blocked' ? 'acknowledge' : 'dismiss' };
                await this.resolveInteraction(tab, args, signal);
              }
              item.outcome = 'dismissed';
              report();
            } catch (reason) { if (signal?.aborted) throw reason; item.outcome = 'uncertain'; }
          }
        }
        cancel(signal);
        const wc = tab.window?.webContents;
        if (wc?.isLoading?.()) {
          const item = { tabId: tab.id, outcome: 'uncertain' }; effects.loads.push(item);
          report(); cancel(signal);
          if (!tab.restartLoadStop) {
            let finish; const stopped = new Promise(resolve => { finish = resolve; });
            const onStop = () => { wc.removeListener('did-stop-loading', onStop); finish(); };
            wc.once('did-stop-loading', onStop);
            tab.restartLoadStop = { stopped };
            try { wc.stop(); if (!wc.isLoading()) onStop(); }
            catch (reason) { wc.removeListener('did-stop-loading', onStop); finish(); throw reason; }
          }
          try {
            await bounded(tab.restartLoadStop.stopped, signal);
            // The native loading indicator may clear before loadURL's promise
            // and its cleanup handlers settle. Wait for both before handoff.
            await bounded(Promise.resolve(tab.loading), signal);
            if (!wc.isLoading()) item.outcome = 'stopped';
            report();
          }
          catch (reason) { if (signal?.aborted) throw reason; }
          if (item.outcome === 'stopped') tab.restartLoadStop = null;
        }
      };
      const stopDownload = async record => {
        if (record.status !== 'downloading') return;
        const tab = this.tabs.get(record.tabId), active = this.activeDownloadItems.get(record.id);
        // Unattributed downloads may belong to the caller. Leave them alone.
        if (!tab || tab.purpose === 'chat-mode' || !active) return;
        const item = { id: record.id, tabId: record.tabId, outcome: 'uncertain' }; effects.downloads.push(item);
        report(); cancel(signal);
        if (!active.requested) {
          cancel(signal); active.requested = true;
          try { active.item.cancel(); } catch { return; }
        }
        try { const state = await bounded(active.settled, signal); item.outcome = state === 'cancelled' ? 'cancelled' : state === 'completed' ? 'completed' : 'interrupted'; report(); }
        catch (reason) { if (signal?.aborted) throw reason; }
      };
      const stopped = await Promise.allSettled([
        ...[...this.tabs.values()].map(stopTab),
        ...this.downloads.map(stopDownload),
      ]);
      const failed = stopped.find(result => result.status === 'rejected');
      if (failed) throw failed.reason;
      this.emit('changed'); return effects;
    } catch (reason) { throw Object.assign(reason, { forceBrowserEffects: effects }); }
  }
  pruneDownloads() {
    // History is bounded; unfinished work is never history. Its source page
    // and restart admission must stay protected until Electron reports done.
    const cutoff = this.downloads.length - 100;
    this.downloads = this.downloads.filter((item, index) => index >= cutoff || item.status === 'downloading');
  }
  async frameEmbeddingVisibility(tab, frame, signal, cache, deadline) {
    const main = tab.window.webContents.mainFrame;
    const unknown = reason => ({ state: 'unknown', reason });
    const inspect = current => {
      if (cache.frames.has(current)) return cache.frames.get(current);
      const pending = (async () => {
        if (current === main) {
          const tree = (await this.cdp(tab, 'Page.getFrameTree', {}, signal)).frameTree;
          return tree?.frame?.url === this.tabURL(tab) ? { state: 'visible', branch: tree } : unknown('owner-unavailable');
        }
        const parent = current.parent;
        if (!parent) return unknown('owner-unavailable');
        const parentVisibility = await inspect(parent);
        if (parentVisibility.state === 'hidden') return parentVisibility;
        if (!parentVisibility.branch) return unknown(parentVisibility.reason || 'owner-unavailable');
        // URL/name must identify one child of this exact observed parent.
        // Ambiguous or unavailable ownership is reported, never guessed by order.
        let matches = (parentVisibility.branch.childFrames || []).filter(child =>
          child.frame.url === current.url && (child.frame.name || '') === (current.name || ''));
        if (!matches.length) {
          // Chromium omits cross-process children from the parent frame tree.
          // Target metadata has no frame name, so first exclude duplicate-URL
          // siblings, then require the exact proven parent and one child target.
          const siblings = parent.frames.filter(sibling => sibling.url === current.url);
          if (siblings.length !== 1 || siblings[0] !== current) return unknown(siblings.length ? 'owner-ambiguous' : 'owner-unavailable');
          const targets = (await (cache.targets ||= this.cdp(tab, 'Target.getTargets', {}, signal))).targetInfos || [];
          matches = targets.filter(target => target.type === 'iframe' && target.url === current.url
            && (target.parentFrameId || target.parentId) === parentVisibility.branch.frame.id)
            .map(target => ({ frame: { id: target.targetId, url: target.url } }));
        }
        if (matches.length !== 1) return unknown(matches.length ? 'owner-ambiguous' : 'owner-unavailable');
        const branch = matches[0];
        let objectId;
        try {
          if (Date.now() >= deadline) return unknown('inspection-unavailable');
          const owner = await this.cdp(tab, 'DOM.getFrameOwner', { frameId: branch.frame.id }, signal);
          if (!Number.isInteger(owner.backendNodeId)) return unknown('owner-unavailable');
          const resolved = await this.cdp(tab, 'DOM.resolveNode', { backendNodeId: owner.backendNodeId }, signal);
          objectId = resolved.object?.objectId;
          if (!objectId) return unknown('owner-unavailable');
          const checked = await this.cdp(tab, 'Runtime.callFunctionOn', { objectId, returnByValue: true,
            functionDeclaration: `function(){
              if(!this.isConnected||!['IFRAME','FRAME'].includes(this.tagName))return {state:'unknown',reason:'owner-unavailable'};
              const style=getComputedStyle(this),box=this.getBoundingClientRect();
              if(style.display==='none'||style.visibility==='hidden'||style.visibility==='collapse')return {state:'hidden',reason:'embedding-hidden'};
              if(!(box.width>0&&box.height>0))return {state:'hidden',reason:'embedding-zero-size'};
              if(this.checkVisibility?.({checkOpacity:true,checkVisibilityCSS:true})===false)return {state:'hidden',reason:'embedding-not-rendered'};
              return {state:'visible'};
            }` }, signal);
          const value = checked.result?.value;
          if (checked.exceptionDetails || !['visible','hidden','unknown'].includes(value?.state)) return unknown('inspection-unavailable');
          return { ...value, ...(value.state === 'visible' ? { branch } : {}) };
        } finally {
          if (objectId) void this.cdp(tab, 'Runtime.releaseObject', { objectId }).catch(() => {});
        }
      })();
      cache.frames.set(current, pending);
      return pending;
    };
    try {
      const value = await bounded(inspect(frame), signal, Math.max(1, Math.min(500, deadline - Date.now())));
      return { state: value.state, ...(value.reason ? { reason: value.reason } : {}) };
    } catch (reason) {
      cancel(signal);
      if (['BROWSER_INTERACTION_PENDING','BROWSER_RENDERER_GONE'].includes(reason?.code)) throw reason;
      return unknown('inspection-unavailable');
    }
  }
  async snapshot(tab, query, signal, { readContext = false, fieldEdit, view, scope = 'all', locator, after, deadline: captureUntil } = {}) {
    if (tab.pendingInteraction?.automatic && tab.alertAcknowledgement) await bounded(tab.alertAcknowledgement, signal, 8500);
    if (tab.providerKeyProtected) return { tabId: tab.id, url: this.tabURL(tab), documentId: inputDocumentId(tab), frames: [], protectedContent: true, hint: 'This API-key page is masked for tools. Use protected provider key inspection or the local human browser view.' };
    if (tab.pendingInteraction?.status === 'pending') return this.interactionReceipt(tab, { frames: [] });
    if (tab.popupViewport || tab.window?.liveSurface) await this.ensureLiveViewport(tab, signal);
    cancel(signal);
    if (locator) {
      return await this.locatorSnapshot(tab, locator, signal, { scope });
    }
    const deadline = captureUntil ?? Date.now() + 7000;
    let matchedMainDeadline;
    for (let attempt = 0; attempt < 2; attempt++) {
      cancel(signal);
      const frames = [], errors = [], captured = [], embeddingCache = { frames: new Map() }; let remainingElements = 400, remainingText = 24000, frameDisposed = false, mainFrame, allFrames;
      const structureBudget = view === 'structure' ? { ...BROWSER_STRUCTURE_LIMITS } : null;
      const observedDocumentId = inputDocumentId(tab), observedUrl = tab.window.webContents.getURL();
      let mainStamp, changedRead = false, captureDeadline = deadline, totalFrames = 0, skippedByTimeLimit = 0;
      try {
        mainFrame = tab.window.webContents.mainFrame;
        mainStamp = this.frameStamp(tab, mainFrame, { mainFrame, throwDisposed: true });
        if (!mainStamp) throw Object.assign(error('The main browser frame changed before observation. Take a fresh snapshot before acting.'), { code: 'BROWSER_SNAPSHOT_DOCUMENT_CHANGED' });
        // Electron does not promise subtree traversal order. Ad-heavy pages can
        // have more descendants than the cap; always inspect their main document.
        const orderedFrames = [mainFrame, ...mainFrame.framesInSubtree.filter(frame => frame !== mainFrame)];
        totalFrames = orderedFrames.length;
        allFrames = orderedFrames.slice(0, 30);
        const currentFrames = new Set(allFrames), actualFrames = new Set(orderedFrames);
        for (const [ref, frame] of tab.refs) if (!currentFrames.has(frame)) this.retireReference(tab, ref, { reason: actualFrames.has(frame) ? 'reference-evicted' : 'frame-changed' });
      } catch (reason) {
        cancel(signal);
        if (reason?.code === 'BROWSER_SNAPSHOT_DOCUMENT_CHANGED') {
          if (attempt === 0 && Date.now() < deadline) continue;
          throw reason;
        }
        if (!disposedFrame(reason)) throw reason;
        frameDisposed = true; allFrames = [];
        errors.push({ frame: 'main', error: String(reason?.message || reason) });
      }
      for (const [index, frame] of allFrames.entries()) {
        cancel(signal);
        if (Date.now() >= captureDeadline) { skippedByTimeLimit = allFrames.length - index; break; }
        let frameLabel = frame === mainFrame ? 'main' : 'subframe';
        try {
          frameLabel = `${frame.processId}-${frame.routingId}`;
          if (this.frameNavigationPending(tab, frame)) {
            errors.push({ frame: frameLabel, navigationUnsettled: true, error: 'An embedded document navigation is pending. Observe this frame again after it settles.' });
            continue;
          }
          const stamp = this.frameStamp(tab, frame, { mainFrame, throwDisposed: true });
          if (!stamp) {
            if (frame === mainFrame) { changedRead = true; break; }
            frameDisposed = true; errors.push({ frame: frameLabel, error: 'Child frame changed before inspection.' }); continue;
          }
          const embeddingVisibility = frame === mainFrame ? undefined
            : await this.frameEmbeddingVisibility(tab, frame, signal, embeddingCache, captureDeadline);
          if (embeddingVisibility?.state === 'hidden') {
            if (!this.frameStampCurrent(tab, stamp)) {
              frameDisposed = true; errors.push({ frame: frameLabel, ...(this.frameNavigationPending(tab, frame) ? { navigationUnsettled: true } : {}), error: 'Child frame changed during embedding inspection.' }); continue;
            }
            // A child document can report itself visible while its embedding
            // iframe (or an ancestor iframe) is hidden. Do not publish its
            // invisible controls as actionable challenge or form UI.
            for (const [ref, observedFrame] of tab.refs) if (observedFrame === frame)
              this.retireReference(tab, ref, { reason: 'control-changed' });
            captured.push({ stamp, elements: [] });
            frames.push({ frame: frameLabel, url: stamp.url, title: '', elements: [], text: '',
              ...(structureBudget ? { parentFrame: stamp.lineage[1]?.key ?? null, structure: { nodes: [], truncated: false, limits: { ...structureBudget, scope: 'remaining-page', depthRoot: 0, shadowRoots: 'open' }, used: { nodes: 0, bytes: 0, scanned: 0 } } } : {}),
              truncated: false, observation: 'not-rendered', embeddingVisibility });
            continue;
          }
          // Embedding visibility can use the last of the shared allowance. Do
          // not start a renderer inspection after that deadline has expired.
          if (Date.now() >= captureDeadline) { skippedByTimeLimit = allFrames.length - index; break; }
          const prefix = `${stamp.mainRevision}-${stamp.lineage.map(value => value.revision).join('_')}-${frameLabel}`;
          const editRead = fieldEdit && tab.refs.get(fieldEdit.ref) === frame
            ? { ref: fieldEdit.ref, limit: Math.min(16384, Math.max(300, fieldEdit.expected.length + 1)) } : null;
          const pageRequest = readContext && !query && frame === mainFrame ? { after: after ?? null } : null;
          let value;
          if (view === 'ax' && frame === mainFrame && !readContext && !fieldEdit) {
            try {
              const ax = await captureAccessibilityElements(this, tab, {
                prefix,
                key: this.key,
                rendererControlDescriptor,
                browserAssociatedFileInput,
                rendererControlRole,
                browserFieldContext,
                browserCheckableLabel,
                browserEditingHost,
                browserVisuallyHiddenCheckable,
                query: query || '',
                scope,
                maxControls: Math.min(200, remainingElements),
                signal,
              });
              if (ax?.axObserved && ax.elements?.length) {
                const textSummary = await this.pageWork(tab, frame.executeJavaScript(`(() => ({ title: document.title, url: location.href, readyState: document.readyState, text: String(document.body?.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 12000) }))()`), signal, Math.max(1, Math.min(captureDeadline - Date.now(), 2000)));
                value = {
                  title: textSummary.title || '',
                  url: textSummary.url || stamp.url,
                  readyState: textSummary.readyState || 'complete',
                  elements: ax.elements,
                  text: textSummary.text || '',
                  truncated: Boolean(ax.truncated),
                  axObserved: true,
                  axTotalNodes: ax.axTotalNodes,
                };
              }
            } catch { /* Fall back cleanly to DOM snapshot if AXTree is unavailable on this mock/page. */ }
          }
          if (!value) {
            value = await this.pageWork(tab, frame.executeJavaScript(`(${pageSnapshot.toString()})(${JSON.stringify(this.key)},${JSON.stringify(prefix)},${JSON.stringify(query || '')},${Boolean(readContext)},${rendererControlDescriptor},${browserAssociatedFileInput.toString()},${browserPointerHitMatches.toString()},${rendererControlRole},${JSON.stringify(editRead)},${JSON.stringify(structureBudget)},${structureBudget ? browserPageStructure.toString() : 'null'},${query || pageRequest ? renderedTextObservation.toString() : 'null'},${JSON.stringify(pageRequest)},${browserFieldContext.toString()},${browserCheckableLabel.toString()},${browserEditingHost.toString()},${rendererLinkDescription},${browserVisuallyHiddenCheckable.toString()},${JSON.stringify({ scope })})`), signal, Math.max(1, Math.min(captureDeadline - Date.now(), frame === mainFrame ? 5000 : 500)));
          }
          if (!this.frameStampCurrent(tab, stamp)) {
            if (frame === mainFrame) { changedRead = true; break; }
            frameDisposed = true; errors.push({ frame: frameLabel, ...(this.frameNavigationPending(tab, frame) ? { navigationUnsettled: true } : {}), error: 'Child frame changed during inspection.' }); continue;
          }
          if (value.elements.length > remainingElements || value.text.length > remainingText) value.truncated = true;
          value.elements = value.elements.slice(0, remainingElements); value.text = value.text.slice(0, remainingText);
          remainingElements -= value.elements.length; remainingText -= value.text.length;
          if (structureBudget && value.structure) {
            const delivered = new Set(value.elements.map(element => element.ref));
            for (const node of value.structure.nodes) if (node.ref && !delivered.has(node.ref)) delete node.ref;
            value.structure.used.bytes = value.structure.nodes.reduce((sum, node) => sum + Buffer.byteLength(JSON.stringify(node), 'utf8'), 0);
            structureBudget.maxNodes -= value.structure.nodes.length;
            structureBudget.maxBytes -= value.structure.used.bytes;
            structureBudget.maxScanned -= value.structure.used.scanned;
          }
          const editedField = value.editedField;
          delete value.editedField;
          captured.push({ stamp, elements: value.elements, editedField });
          // An embedded document URL is not evidence of rendered content. This
          // describes this capture only, not visibility of the embedding frame.
          const observation = query || value.readyState !== 'complete' ? 'unknown'
            : value.elements.length || value.text.trim() ? 'content-observed'
            : value.truncated ? 'unknown' : 'no-content-observed';
          frames.push({ frame: frameLabel, ...value, observation, ...(structureBudget ? { parentFrame: stamp.lineage[1]?.key ?? null } : {}), ...(embeddingVisibility ? { embeddingVisibility } : {}) });
          if (query && frame === mainFrame && value.elements.length) {
            // Duplicate labels can belong to different documents. Give fast
            // child reads the same chance to publish their own refs without
            // spending the whole seven-second budget on an ad-heavy page.
            matchedMainDeadline ??= Math.min(deadline, Date.now() + 1000);
            captureDeadline = matchedMainDeadline;
          }
        } catch (reason) {
          cancel(signal);
          if (['BROWSER_INTERACTION_PENDING', 'BROWSER_RENDERER_GONE'].includes(reason?.code)) throw reason;
          frameDisposed ||= disposedFrame(reason);
          // Frame metadata getters can throw after navigation too. Keep the
          // already captured label; never touch a disposed frame in this catch.
          errors.push({ frame: frameLabel, error: String(reason?.message || reason) });
        }
      }
      if (skippedByTimeLimit && captureDeadline === deadline) errors.push({ error: 'Snapshot time budget reached. Narrow the query to the controls you need.' });
      const skippedByFrameLimit = totalFrames - allFrames.length;
      const frameCoverage = skippedByTimeLimit || skippedByFrameLimit
        ? { totalFrames, skippedByTimeLimit, skippedByFrameLimit } : null;
      // Only the read is repeated, never the action that preceded it. Reacquire
      // current frames once, inside the original deadline, if none were readable.
      if (attempt === 0 && !frames.length && frameDisposed && Date.now() < deadline) continue;
      // A bounded failed read can report its disposal diagnostics without publishing
      // any stale observation. Successful frames still require current stamps.
      if (frames.length || !frameDisposed) changedRead ||= !this.frameStampCurrent(tab, mainStamp);
      // Retire the entire observation of each changed child document without
      // throwing away a still-current observation of an independent frame.
      for (let i = captured.length - 1; i >= 0; i--) {
        if (this.frameStampCurrent(tab, captured[i].stamp)) continue;
        if (captured[i].stamp.frame === mainFrame) { changedRead = true; break; }
        frameDisposed = true;
        errors.push({ frame: frames[i].frame, ...(this.frameNavigationPending(tab, captured[i].stamp.frame) ? { navigationUnsettled: true } : {}), error: 'Child frame changed before publication.' });
        captured.splice(i, 1); frames.splice(i, 1);
      }
      if (changedRead) {
        if (attempt === 0 && Date.now() < deadline) continue;
        // A snapshot may be the result read after consequential input. Do not
        // label the enclosing action undispatched merely because this read failed.
        throw Object.assign(error('An observed frame changed while the snapshot was read. Take a fresh snapshot before acting.'), { code: 'BROWSER_SNAPSHOT_DOCUMENT_CHANGED' });
      }
      // Publish refs only after every captured document is still current. Retain
      // the starting token: unrelated frame churn must not bless unobserved raw
      // keyboard/coordinate context with a newer whole-page document token.
      if (frameDisposed) for (const ref of tab.refs.keys()) if (!this.referenceCurrent(tab, ref)) this.retireReference(tab, ref, this.referenceDiagnostic(tab, ref));
      this.rememberReferences(tab, captured, observedDocumentId);
      if (fieldEdit) fieldEdit.observed = captured.find(entry => entry.editedField)?.editedField;
      // Keep the exact captured text budget and publish only one adjacent passage
      // for the entire snapshot, after checking all surviving frame results.
      let publishPassage = Boolean(query && !readContext && !frames.some(frame => frame.elements.length));
      for (const frame of frames) {
        const passage = frame.matchedPassage;
        if (!passage) continue;
        if (publishPassage && (!frame.embeddingVisibility || frame.embeddingVisibility.state === 'visible') &&
            passage.match.length + passage.followingText.length <= remainingText) publishPassage = false;
        else delete frame.matchedPassage;
      }
      return { ...(view === 'structure' ? { view, structureLimits: BROWSER_STRUCTURE_LIMITS } : view === 'ax' ? { view: 'ax' } : {}), ...(scope && scope !== 'all' ? { scope } : {}), tabId: tab.id, url: observedUrl, documentId: observedDocumentId, title: this.tabTitle(tab), frames, ...(frameCoverage ? { frameCoverage } : {}), ...(tab.siteNotices?.length ? { siteNotices: structuredClone(tab.siteNotices) } : {}), ...(frames.some(f => f.truncated) ? { hint: 'Large page: supply query to narrow the controls/text, use scope:"dialog"|"main"|"viewport", or use view:"ax" / locator.' } : {}), ...(errors.length ? { frameErrors: errors } : {}), ...(tab.loadError ? { navigationError: tab.loadError } : {}), ...(tab.inputWarning ? { inputWarning: tab.inputWarning } : {}), ...(tab.pendingInteraction ? { pendingInteraction: structuredClone(tab.pendingInteraction) } : {}) };
    }
  }
  async locatorSnapshot(tab, locator, signal, { scope = 'all' } = {}) {
    const effective = !locator.within && scope !== 'all' ? { ...locator, within: scope } : locator;
    const { frames, errors, captured, observedDocumentId, observedUrl } = await this.collectLocatorMatches(tab, effective, signal);
    this.rememberReferences(tab, captured, observedDocumentId);
    return {
      tabId: tab.id,
      url: observedUrl,
      documentId: observedDocumentId,
      title: this.tabTitle(tab),
      locator: effective,
      frames,
      ...(errors.length ? { frameErrors: errors } : {}),
      ...(tab.pendingInteraction ? { pendingInteraction: structuredClone(tab.pendingInteraction) } : {}),
    };
  }
  async collectLocatorMatches(tab, locator, signal) {
    if (locator?.within === 'viewport' && (tab.popupViewport || tab.window?.liveSurface)) {
      await this.ensureLiveViewport(tab, signal);
    }
    cancel(signal);
    const mainFrame = tab.window.webContents.mainFrame;
    const observedDocumentId = inputDocumentId(tab), observedUrl = tab.window.webContents.getURL();
    const allFrames = [mainFrame, ...mainFrame.framesInSubtree.filter(frame => frame !== mainFrame)].slice(0, 30);
    const embeddingCache = { frames: new Map() };
    const deadline = Date.now() + 5000;
    const frames = [], errors = [], captured = [], allMatches = [];
    for (const frame of allFrames) {
      cancel(signal);
      const frameLabel = `${frame.processId}-${frame.routingId}`;
      try {
        if (this.frameNavigationPending(tab, frame)) {
          errors.push({ frame: frameLabel, navigationUnsettled: true, error: 'Embedded frame navigating.' });
          continue;
        }
        const stamp = this.frameStamp(tab, frame, { mainFrame, throwDisposed: true });
        if (!stamp) continue;
        if (frame !== mainFrame) {
          const vis = await this.frameEmbeddingVisibility(tab, frame, signal, embeddingCache, deadline);
          if (vis?.state === 'hidden') continue;
        }
        const prefix = `${stamp.mainRevision}-${stamp.lineage.map(value => value.revision).join('_')}-${frameLabel}`;
        const matches = await this.pageWork(tab, frame.executeJavaScript(`(${resolveLocatorInFrame.toString()})(${JSON.stringify(this.key)},${JSON.stringify(prefix)},${JSON.stringify(locator)},${rendererControlDescriptor},${browserAssociatedFileInput.toString()},${rendererControlRole},${browserFieldContext.toString()},${browserCheckableLabel.toString()},${browserEditingHost.toString()},${browserVisuallyHiddenCheckable.toString()})`), signal, Math.max(1, Math.min(deadline - Date.now(), 4000)));
        if (!this.frameStampCurrent(tab, stamp)) continue;
        const list = Array.isArray(matches) ? matches : [];
        if (list.length) {
          captured.push({ stamp, elements: list });
          for (const item of list) allMatches.push({ ...item, frame: frameLabel, stamp });
        }
        frames.push({ frame: frameLabel, url: stamp.url, title: '', elements: list, text: '', truncated: false, observation: list.length ? 'content-observed' : 'no-content-observed' });
      } catch (reason) {
        cancel(signal);
        if (['BROWSER_INTERACTION_PENDING', 'BROWSER_RENDERER_GONE'].includes(reason?.code)) throw reason;
        errors.push({ frame: frameLabel, error: String(reason?.message || reason) });
      }
    }
    return { frames, errors, captured, allMatches, observedDocumentId, observedUrl };
  }
  async resolveLocator(tab, locator, signal) {
    const { captured, allMatches, observedDocumentId } = await this.collectLocatorMatches(tab, locator, signal);
    if (captured.length) this.rememberReferences(tab, captured, observedDocumentId);
    const chosen = selectLocatorMatch(allMatches, locator);
    if (chosen.error) {
      throw Object.assign(error(chosen.error.message), chosen.error);
    }
    return chosen.match;
  }
  async element(tab, args, action, signal, extra = {}) {
    if (typeof args.ref !== 'string' || !this.referenceCurrent(tab, args.ref)) {
      const diagnostic = this.referenceDiagnostic(tab, args.ref);
      if (typeof args.ref === 'string') this.retireReference(tab, args.ref, diagnostic);
      throw Object.assign(error('Take a fresh snapshot and choose an element ref.'), { code: 'BROWSER_REF_STALE', actionDispatched: false, browserReferenceDiagnostic: diagnostic });
    }
    const frame = tab.refs.get(args.ref);
    let result;
    try {
      const main = tab.window.webContents.mainFrame;
      if (frame !== main && !main.framesInSubtree.includes(frame)) throw Object.assign(error('The observed frame was replaced. Take a fresh snapshot and choose an element ref.'), { code: 'BROWSER_REF_STALE', actionDispatched: false, browserReferenceDiagnostic: this.referenceDiagnostic(tab, args.ref, 'frame-changed') });
      result = await this.pageWork(tab, frame.executeJavaScript(`(${elementActionResult.toString()})(${elementAction.toString()},${smoothPageScroll.toString()},${JSON.stringify(this.key)},${JSON.stringify(args.ref)},${JSON.stringify(action)},${JSON.stringify({ ...args, ...extra })},${inspectObservedFormControl.toString()},${rendererControlDescriptor},${browserPointerHitMatches.toString()},${browserAssociatedFileInput.toString()},${browserActionDiagnostics.toString()},${browserCheckableLabel.toString()},${browserEditingHost.toString()},${browserVisuallyHiddenCheckable.toString()})`), signal);
      if (action === 'prepare' && !tab.popupViewport && tab.window?.liveSurface && result?.__blackiceElementError?.code === 'BROWSER_TARGET_COVERED'
          && (result.__blackiceElementError.revealDiagnostic?.viewport?.width <= 0 || result.__blackiceElementError.revealDiagnostic?.viewport?.height <= 0)) {
        await this.ensureLiveViewport(tab, signal, { forceCheck: true });
        result = await this.pageWork(tab, frame.executeJavaScript(`(${elementActionResult.toString()})(${elementAction.toString()},${smoothPageScroll.toString()},${JSON.stringify(this.key)},${JSON.stringify(args.ref)},${JSON.stringify(action)},${JSON.stringify({ ...args, ...extra })},${inspectObservedFormControl.toString()},${rendererControlDescriptor},${browserPointerHitMatches.toString()},${browserAssociatedFileInput.toString()},${browserActionDiagnostics.toString()},${browserCheckableLabel.toString()},${browserEditingHost.toString()},${browserVisuallyHiddenCheckable.toString()})`), signal);
      }
    } catch (reason) {
      if (disposedFrame(reason)) {
        const diagnostic = this.referenceDiagnostic(tab, args.ref, 'frame-changed');
        this.retireReference(tab, args.ref, diagnostic);
        throw Object.assign(error('The observed frame was replaced. Take a fresh snapshot and choose an element ref.'), { code: 'BROWSER_REF_STALE', browserReferenceDiagnostic: diagnostic, ...(action==='prepare'?{inputDispatched:false,pointerStage:'pre-pointer-identity'}:{}) });
      }
      throw reason;
    }
    if (result?.__blackiceElementError) {
      const { message, code, inputDispatched } = result.__blackiceElementError;
      // Only fixed renderer guards return this metadata; the generic catch
      // strips page-supplied dispatch claims even when its code matches a guard.
      const textPreflight=['BROWSER_VALIDATION','BROWSER_FIELD_READ_ONLY','BROWSER_FIELD_DISABLED',
        'BROWSER_FIELD_NOT_EDITABLE','BROWSER_INPUT_FOCUS_CHANGED','BROWSER_INPUT_SELECTION_FAILED'].includes(code);
      const inputPrevented = inputDispatched === false
        && (action === 'select' || ['fill','fill-ready'].includes(action)&&textPreflight || action === 'prepare' && code === 'BROWSER_TARGET_COVERED');
      const uploadRefused = action === 'upload' && inputDispatched === false &&
        ['BROWSER_UPLOAD_TARGET_NOT_FILE_INPUT', 'BROWSER_UPLOAD_SELECTION_UNSUPPORTED'].includes(code);
      const known = result.__blackiceElementError;
      const failureFacts = inputPrevented ? projectBrowserFailureDiagnostic({
        code, inputDispatched: false,
        ...(action === 'prepare' ? { pointerStage: 'pre-pointer-identity' } : {}),
        ...(['fill','fill-ready'].includes(action) ? { keyboardStage: 'pre-key-input',
          keyboardCheck: known.keyboardCheck,
          keyboardFocus: { ...known.keyboardFocus, mainFrame: frame === tab.window.webContents.mainFrame,
            offscreenMain: !tab.window.liveSurface && frame === tab.window.webContents.mainFrame } } : {}),
        blocker: known.blocker, revealDiagnostic: known.revealDiagnostic, diagnosticFailures: known.diagnosticFailures,
      }) : {};
      throw Object.assign(error(message), {
        ...failureFacts,
        code,
        ...(code === 'BROWSER_REF_STALE' ? { browserReferenceDiagnostic: { ...this.referenceDiagnostic(tab, args.ref, 'control-changed'), ...projectBrowserControlBinding(result.__blackiceElementError, action) } } : {}),
        ...(code === 'BROWSER_REF_STALE' && inputDispatched === false ? { actionDispatched: false, refreshObservedControls: true, ...(action==='prepare'?{inputDispatched:false,pointerStage:'pre-pointer-identity'}:{}) }
          : uploadRefused ? { actionDispatched: false, inputDispatched: false }
           : inputPrevented ? { inputDispatched: false, ...(action==='prepare'?{pointerStage:'pre-pointer-identity'}:{}),
              ...(['fill','fill-ready'].includes(action)?{keyboardStage:'pre-key-input'}:{}) } : {}),
      });
    }
    // A native select has already assigned its value and delivered both events
    // when this receipt returns. Its change handler may update the route and
    // retire the observed ref; that cannot turn completed input into a stale
    // precondition failure. Keep the receipt and inspect the current destination.
    // Preparation and incomplete/failed renderer calls retain their guards.
    const completedSelection = action === 'select' && typeof result?.selected === 'string';
    if (!this.referenceCurrent(tab, args.ref) && !completedSelection) throw Object.assign(error('The target frame changed while the element action was running. Inspect its actual effects before another attempt.'), { code: 'BROWSER_REF_STALE', browserReferenceDiagnostic: this.referenceDiagnostic(tab, args.ref), ...(action==='prepare'?{inputDispatched:false,pointerStage:'pre-pointer-identity'}:{}) });
    return { frame, result };
  }
  async observeOperation(args,options={}) {
    const parentTrace=browserTraceScope.getStore();
    const onTrace=options.onTrace===undefined?parentTrace?.onTrace:options.onTrace;
    const traceContext=typeof onTrace==='function'?{onTrace,action:args?.action,
      privateInput:parentTrace?.privateInput===true||['fill','type','select','press','interaction'].includes(args?.action),commandSequence:0,nativeTraceScopeId:randomUUID(),
      parentNativeTraceScopeId:browserTraceScope.getStore()?.nativeTraceScopeId||null}:null;
    return browserTraceScope.run(traceContext,async()=>{
      nativeTrace(traceContext,'driver-observation-received',{arguments:args,recoveryInspection:options.recoveryInspection===true});
      try {
        const result=await this.observeOperationTraced(args,options);
        nativeTrace(traceContext,'driver-observation-result',{result});
        return result;
      } catch(reason) {
        nativeTrace(traceContext,'driver-observation-error',{error:{name:reason?.name,message:reason?.message,
          code:reason?.code,stack:reason?.stack,...projectBrowserFailureDiagnostic(reason)}});
        throw reason;
      }
    });
  }
  async observeOperationTraced(args, { signal, owner: context, receiptBindings = [], expectedDocumentId, expectedUrl, recoveryInspection = false } = {}) {
    cancel(signal);
    if (['collection_create','collection_rename','collection_move','collection_remove','open', 'tabs', 'downloads', 'folder_create', 'folder_rename', 'folder_close'].includes(args.action)) return this.status();
    const owner = browserOwner(context), tab = this.tab(args.tabId);
    if (ownershipAction(args.action)) {
      const change = ownershipChange(args, this.status(), owner);
      // Ownership transfer observes host metadata, not another task's DOM.
      // changeOwnership revalidates the same identity and lifecycle at dispatch.
      return { current: false, tabId: tab.id, documentId: change.tab.documentId, url: change.tab.url };
    }
    if (tab.purpose === 'chat-mode' || owner && !sameOwner(tab.owner, owner) && !(owner.allowUserTabs && !tab.owner))
      throw capacityError('The observed tab is unavailable to this task.', 'BROWSER_TAB_OWNERSHIP');
    // Explicit navigation replaces the old document; its descriptor needs only
    // the owned tab identity. A redirect or iframe load on the page being left
    // must not veto it or require DOM/receipt inspection. Recovery and receipt
    // callers still require the exact document through the path below.
    if (args.action === 'navigate' && !tab.providerKeyProtected && !recoveryInspection && receiptBindings.length === 0
      && expectedDocumentId === undefined && expectedUrl === undefined) {
      return { current: false, tabId: tab.id };
    }
    // A saved tab has an identity and URL, but no current DOM. Describe only
    // lifecycle/read scope here; perform() owns serialized lazy activation.
    // Never navigate during admission or let metadata become receipt/recovery
    // evidence, a form binding, or authorization for stale page input.
    if ((!tab.window || tab.pendingURL) && !tab.rendererFailure && !tab.providerKeyProtected
      && ['read', 'snapshot', 'screenshot', 'reload', 'navigate', 'close', 'diagnostics', 'suspend', 'tab_select'].includes(args.action)
      && !recoveryInspection && receiptBindings.length === 0 && expectedDocumentId === undefined && expectedUrl === undefined
      && args.expectedDocumentId === undefined && args.expectedUrl === undefined && args.ref === undefined) {
      return { current: false, suspended: true, tabId: tab.id, url: this.tabURL(tab), title: this.tabTitle(tab) };
    }
    if (!tab.window || tab.window.isDestroyed() || tab.pendingURL || tab.rendererFailure || tab.providerKeyProtected)
      throw capacityError('The current browser document cannot be inspected.', 'BROWSER_INPUT_DOCUMENT_CHANGED');
    if (expectedDocumentId !== undefined && (expectedDocumentId !== inputDocumentId(tab) || expectedUrl !== tab.window.webContents.getURL()))
      throw capacityError('The result document changed before receipt inspection.', 'BROWSER_INPUT_DOCUMENT_CHANGED');
    this.assertInputDocument(tab, args);
    const documentId = inputDocumentId(tab), url = tab.window.webContents.getURL();
    const pending = tab.pendingInteraction;
    if (pending?.kind === 'javascript_dialog' && pending.status === 'pending' && !pending.automatic
      && ['interaction', 'diagnostics', 'read', 'snapshot', 'screenshot'].includes(args.action)
      && !recoveryInspection && receiptBindings.length === 0) {
      // A modal suspends page inspection, including submission frame probes.
      // These actions need only its exact host identity before their normal
      // dispatch path; this metadata is not DOM, receipt or completion evidence.
      this.currentInteraction(tab, { ...args, interactionId: args.action === 'interaction' ? args.interactionId : pending.id });
      return { current: false, tabId: tab.id, documentId, url };
    }
    let control, buttonStamp;
    if (args.ref && ['click', 'hover', 'fill', 'select', 'upload', 'press'].includes(args.action)) {
      try {
        const selected = await this.element(tab, { ...args, hostRecoveryInspection: recoveryInspection === true }, 'host-inspect', signal);
        control = selected.result;
        const stamp = tab.refContexts?.get(args.ref)?.stamp;
        if (control?.buttonLabel && stamp && stamp.frame === selected.frame) buttonStamp = stamp;
      } catch (reason) { throw Object.assign(reason, { actionDispatched: false }); }
      if (control?.form) control = { ...control, form: { ...control.form, documentId } };
    }
    if(receiptBindings.length>320)throw capacityError('Receipt alternatives exceed the bounded host limit.','BROWSER_RECEIPT_CAPACITY');
    const bindings = receiptBindings.filter(value => value && ['dom', 'json', 'dom-text'].includes(value.format));
    let receipts = [];
    if (bindings.length) {
      const frame = tab.window.webContents.mainFrame, stamp = this.frameStamp(tab, frame);
      const observed = await this.pageWork(tab, frame.executeJavaScript(
        `(${observePageReceiptRecords.toString()})(${JSON.stringify(bindings)})`), signal);
      if (!this.frameStampCurrent(tab, stamp)) throw capacityError('The receipt frame changed during inspection.', 'BROWSER_INPUT_DOCUMENT_CHANGED');
      receipts = bindings.map((binding, index) => ({ bindingKey: browserReceiptBindingKey(binding), ...(observed?.[index] || { records: [], unavailable:true }) }));
    }
    const submission = await this.currentSubmissionObservations(tab, signal);
    cancel(signal);
    if (documentId !== inputDocumentId(tab) || url !== tab.window.webContents.getURL())
      throw capacityError('The observed document changed during inspection.', 'BROWSER_INPUT_DOCUMENT_CHANGED');
    if (buttonStamp && (tab.refs.get(args.ref) !== buttonStamp.frame || !this.frameStampCurrent(tab, buttonStamp)))
      throw capacityError('The selected control frame changed during inspection.', 'BROWSER_INPUT_DOCUMENT_CHANGED');
    const selectedButtonFrame = buttonStamp && { id: buttonStamp.lineage[0].key, url: buttonStamp.url };
    return { current: true, tabId: tab.id, documentId, url, title: String(tab.window.webContents.getTitle()).slice(0, 1000), ...(control ? { control } : {}), ...(selectedButtonFrame ? { selectedButtonFrame } : {}), ...(receipts.length ? { receipts } : {}), ...submission };
  }
  async armSubmissionObservation(tab, operationDescriptor, operationId, signal) {
    const commit = operationDescriptor?.commit;
    if (!operationId || !commit?.requestPayloadDigest || commit.method !== 'POST') return;
    try {
      await this.cdp(tab, 'Network.enable', { maxPostDataSize: 524288 }, signal);
      const tree = await this.cdp(tab, 'Page.getFrameTree', {}, signal), frame = tree?.frameTree?.frame;
      if (!frame || frame.url !== tab.window.webContents.getURL()) return;
      (tab.submissionObservations ||= new BrowserSubmissionObservations()).arm({
        operationId, commit, sourceFrameId: frame.id, sourceLoaderId: frame.loaderId, sourceDocumentId: inputDocumentId(tab),
      });
    } catch (cause) {
      if (signal?.aborted) throw cause;
      // An unavailable observer supplies no confirmation; it does not invent a failed dispatch.
    }
  }
  async currentSubmissionObservations(tab, signal) {
    if (!tab.submissionObservations) return {};
    const tree = await this.cdp(tab, 'Page.getFrameTree', {}, signal), frame = tree?.frameTree?.frame;
    if (!frame || frame.url !== tab.window.webContents.getURL()) return {};
    const previous = tab.submissionObservations.completed.at(-1)?.operationId;
    const submissionCorrelations = tab.submissionObservations.current({
      frameId: frame.id, loaderId: frame.loaderId, documentId: inputDocumentId(tab), url: frame.url,
    });
    if (previous !== tab.submissionObservations.completed.at(-1)?.operationId) {
      this.persist(); await this.savedStatus();
    }
    return { frameId: frame.id, loaderId: frame.loaderId, submissionCorrelations };
  }
  async assertOperationCommit(args, operationDescriptor, { signal, owner } = {}) {
    if (!operationDescriptor?.commit) return;
    const observation = await this.observeOperation(args, { signal, owner });
    const described = await describeHostOperation({ name: 'relay_browser', arguments: args }, { browserObservation: observation, signal });
    const expected = operationDescriptor.commit, actual = described.commit;
    if (!actual || ['effectKey', 'documentKey', 'formKey', 'payloadDigest', 'destinationKey', 'method', 'enctype', 'target', 'requestPayloadDigest'].some(key => actual[key] !== expected[key])
      || JSON.stringify(actual.attachmentDigests) !== JSON.stringify(expected.attachmentDigests))
      throw capacityError('The current form changed before input; inspect it before another attempt.', 'OPERATION_DESCRIPTOR_CHANGED');
  }
  providerKeySource(value, options) { return performProviderKeySource(this, value, options); }
  // A known, current password field makes the check about that field, so unrelated frames loading do not fail it.
  credentialScope(tab, args) { return this.referenceCurrent(tab, args.passwordRef) ? { ...args, action: 'fill', ref: args.passwordRef } : args; }
  async prepareCredentialFill(value, { signal, source = 'agent', owner: context } = {}) {
    const args = browserCredentialTarget({ browser: 'relay', ...value }), tab = this.tab(args.tabId);
    const owner = browserOwner(context);
    const unavailable = () => Object.assign(error('The protected password target changed or could not be verified.'), { code: 'BROWSER_CREDENTIAL_TARGET_CHANGED', credentialStage: 'target-inspection', credentialCause: 'target-invalid' });
    const assertDocument = () => {
      // Other frames loading bumps the revision; the same URL with the same password field still current is the same page.
      try { this.assertInputDocument(tab, this.credentialScope(tab, args)); }
      catch (cause) {
        if (cause?.code === 'BROWSER_INPUT_DOCUMENT_CHANGED') Object.assign(cause, { credentialStage: 'target-inspection', credentialCause: 'page-identity-changed' });
        throw cause;
      }
    };
    if (source !== 'agent' || tab.purpose === 'chat-mode' || owner && !sameOwner(tab.owner, owner) && !(owner.allowUserTabs && !tab.owner)) throw unavailable();
    if (owner && tab.owner) tab.owner.runId = owner.runId;
    tab.capacityReadOnlyOpen = null;
    await this.activate(tab, signal); assertDocument(); cancel(signal);
    const refs = [args.passwordRef, args.confirmationRef, args.usernameRef].filter(Boolean), frame = tab.refs.get(args.passwordRef);
    if (!frame || refs.some(ref => tab.refs.get(ref) !== frame) || new URL(frame.url).origin !== args.origin) throw unavailable();
    const frameUrl = frame.url, input = { ...args, frameUrl };
    const assertCurrent = () => {
      cancel(signal); assertDocument();
      if (this.closed || tab.window.isDestroyed() || tab.purpose === 'chat-mode' || owner && !sameOwner(tab.owner, owner) && !(owner.allowUserTabs && !tab.owner) || tab.pendingInteraction || tab.suspendedWork.size || frame.url !== frameUrl || refs.some(ref => tab.refs.get(ref) !== frame)) throw unavailable();
    };
    const evaluate = secret => evaluateProtectedCredential(frame,`(${credentialFields.toString()})(${JSON.stringify(this.key)},${JSON.stringify(input)}${secret === undefined ? '' : ',' + JSON.stringify(secret)})`);
    assertCurrent();
    const verified = await this.pageWork(tab, evaluate(), signal);
    assertCurrent(); if (verified?.valid !== true) throw unavailable();
    let used = false;
    return async secret => {
      if (used) throw unavailable(); used = true;
      try {
        await this.ensureContained(tab, signal); assertCurrent();
        const result = await this.pageWork(tab, evaluate(secret), signal);
        if (result?.filled !== true) throw unavailable();
        cancel(signal);
        return { filled: true, submissionRequested: false };
      } catch (cause) {
        // Raw renderer errors were sanitized at evaluateProtectedCredential.
        // Retain typed host guards without promoting them to a new outcome.
        const projected = projectBrowserFailureDiagnostic(cause);
        const failureDiagnostic = projected.failureDiagnostic || projected;
        throw Object.assign(error('Credential filling could not be confirmed. Inspect the page before trying again.'), {
          code: 'BROWSER_CREDENTIAL_FILL_UNCONFIRMED', credentialStage: 'field-fill', credentialCause: 'fill-unconfirmed',
          ...(failureDiagnostic.code ? { failureDiagnostic } : {}),
        });
      }
    };
  }
  async prepareCredentialAuthentication(value, options = {}) {
    const { intent, submitRef, requestId, ...fill } = value;
    if (!['login','signup'].includes(intent) || typeof submitRef !== 'string' || !submitRef || !/^[A-Za-z0-9_-]{1,100}$/.test(requestId))
      throw Object.assign(capacityError('Use an exact credential authentication target.', 'BROWSER_CREDENTIAL_TARGET_CHANGED'), { credentialStage: 'submit-validation', credentialCause: 'target-invalid' });
    const commitFill = await this.prepareCredentialFill(fill, options);
    const tab = this.tab(fill.tabId), frame = tab.refs.get(fill.passwordRef), args = { ...fill, intent, submitRef, requestId };
    const check = () => {
      cancel(options.signal);
      try { this.assertInputDocument(tab, this.credentialScope(tab, fill)); }
      catch (cause) {
        if (cause?.code === 'BROWSER_INPUT_DOCUMENT_CHANGED') Object.assign(cause, { credentialStage: 'submit-validation', credentialCause: 'page-identity-changed' });
        throw cause;
      }
      if (this.closed || tab.window.isDestroyed() || tab.refs.get(submitRef) !== frame || tab.refs.get(fill.passwordRef) !== frame)
        throw Object.assign(capacityError('The authentication target changed.', 'BROWSER_CREDENTIAL_TARGET_CHANGED'), { credentialStage: 'submit-validation', credentialCause: 'target-invalid' });
    };
    const inspect = dispatch => evaluateProtectedCredential(frame,`(${credentialAuthenticationForm.toString()})(${JSON.stringify(this.key)},${JSON.stringify(args)},${dispatch})`);
    check();
    if ((await this.pageWork(tab, inspect(false), options.signal))?.valid !== true)
      throw Object.assign(capacityError('This helper cannot submit this form. Use credential fill, then the ordinary browser controls; no submission was attempted.', 'BROWSER_CREDENTIAL_AUTH_UNSUPPORTED'), { credentialStage: 'submit-validation', credentialCause: 'unsupported-form' });
    check(); let used = false;
    return async (secret, beforeDispatch) => {
      if (used || typeof beforeDispatch !== 'function') throw capacityError('Authentication requires an unused authorized host operation.', 'BROWSER_CREDENTIAL_AUTH_AUTHORITY');
      used = true;
      await commitFill(secret);
      check();
      if ((await this.pageWork(tab, inspect(false), options.signal))?.valid !== true) throw Object.assign(capacityError('The authentication form changed.', 'BROWSER_CREDENTIAL_TARGET_CHANGED'), { credentialStage: 'submit-validation', credentialCause: 'form-changed' });
      await beforeDispatch(); check();
      // After this point a lost renderer reply is an uncertain dispatch. Never replay.
      const result = await this.pageWork(tab, inspect(true), options.signal);
      if (result?.submissionRequested !== true) throw Object.assign(capacityError('Authentication dispatch could not be confirmed.', 'BROWSER_CREDENTIAL_AUTH_UNCONFIRMED'), { credentialStage: 'submit-dispatch', credentialCause: 'submission-unconfirmed' });
      return { submissionRequested: true, authenticated: false };
    };
  }
  // Retain the cause of invalidation without holding old native frame objects or URLs.
  retireReference(tab, ref, { reason, topUrlChanged, frameUrlChanged, frameLineageChanged, bindingEvent }) {
    const context = tab.refContexts?.get(ref);
    if (context) {
      const retired = tab.retiredRefs ||= new Map();
      retired.delete(ref);
      retired.set(ref, { reason, observedRevision: context.stamp.revision, retiredAtRevision:tab.revision, topUrlChanged, frameUrlChanged, frameLineageChanged, ...(bindingEvent?{bindingEvent}:{}) });
      while (retired.size > MAX_OBSERVED_REFS) retired.delete(retired.keys().next().value);
    }
    tab.refs.delete(ref); tab.refContexts?.delete(ref);
  }
  referenceDiagnostic(tab, ref, fallback) {
    const currentRevision = tab.revision;
    if (typeof ref !== 'string' || !ref) return { reason: 'reference-missing', currentRevision };
    const stamp = tab.refContexts?.get(ref)?.stamp;
    if (!stamp) return { ...(tab.retiredRefs?.get(ref) || { reason: fallback || 'reference-unknown' }), currentRevision };
    const current = this.frameStamp(tab, stamp.frame);
    let topUrlChanged;
    try { topUrlChanged = tab.window.webContents.getURL() !== stamp.topUrl; } catch { /* no comparable top URL */ }
    const frameUrlChanged = current ? current.url !== stamp.url : undefined;
    const frameLineageChanged = current ? JSON.stringify(current.lineage) !== JSON.stringify(stamp.lineage) : undefined;
    const reason = stamp.window !== tab.window || stamp.mainRevision !== (tab.mainRevision || 0) || topUrlChanged
      ? 'document-changed' : !current || frameUrlChanged || frameLineageChanged ? 'frame-changed' : fallback || 'binding-mismatch';
    return { reason, observedRevision: stamp.revision, currentRevision, topUrlChanged, frameUrlChanged, frameLineageChanged };
  }
  retireAllReferences(tab, reason = 'document-changed', url, bindingEvent) {
    tab.mainRevision = (tab.mainRevision || 0) + 1;
    for (const [ref, context] of tab.refContexts || []) this.retireReference(tab, ref, {
      reason, bindingEvent, topUrlChanged: typeof url === 'string' ? url !== context.stamp.topUrl : undefined
    });
    tab.refs.clear(); tab.refContexts?.clear(); tab.frameRevisions?.clear();
  }
  navigationChanged(tab, isMainFrame, frameProcessId, frameRoutingId, url, bindingEvent) {
    tab.revision++;
    if (isMainFrame === true && typeof url === 'string') {
      const previous = tab.lastTopNavigation;
      tab.lastTopNavigation = { window: tab.window, url };
      // A same-document History API update can keep the URL and controls.
      // Raw page input still sees the new revision. Named controls must
      // pass the existing frame, node, focus and pointer checks at dispatch.
      if (bindingEvent === 'in-page-navigation' && previous?.window === tab.window && previous.url === url) {
        this.clearInteraction(tab);
        this.emit('changed');
        return;
      }
    } else if (isMainFrame !== false) tab.lastTopNavigation = null;
    if (isMainFrame !== false || !Number.isInteger(frameProcessId) || frameProcessId < 0 || !Number.isInteger(frameRoutingId) || frameRoutingId < 0) this.retireAllReferences(tab, isMainFrame === false ? 'frame-changed' : 'document-changed', isMainFrame === true ? url : undefined, bindingEvent);
    else {
      const key = `${frameProcessId}-${frameRoutingId}`, revisions = tab.frameRevisions ||= new Map();
      // Monotonic generation also prevents reuse after evicting frame history.
      revisions.delete(key); revisions.set(key, tab.revision);
      for (const [ref, context] of tab.refContexts || []) if (context.stamp.lineage.some(value => value.key === key)) this.retireReference(tab, ref, {
        reason: 'frame-changed', bindingEvent, frameLineageChanged: true, frameUrlChanged: context.stamp.lineage[0]?.key === key && typeof url === 'string' ? url !== context.stamp.url : undefined
      });
      // Bound embedded-frame generations without resetting unrelated main
      // document references. Retire only observations bound to evicted keys.
      while (revisions.size > MAX_OBSERVED_REFS) {
        const retiredKey = revisions.keys().next().value;
        revisions.delete(retiredKey);
        for (const [ref, context] of tab.refContexts || []) if (context.stamp.lineage.some(value => value.key === retiredKey)) this.retireReference(tab, ref, { reason: 'reference-evicted' });
      }
      // Native interaction decisions retain their existing whole-page guard.
      // Subframe revisions are not persisted; avoid rewriting the full tab
      // tree on every unrelated child commit. Coalesce only UI notifications.
      const interactionChanged = Boolean(tab.pendingInteraction || tab.authenticationChallenge || tab.inputWarning);
      this.clearInteraction(tab);
      if (interactionChanged) { this.emit('changed'); return; }
      if (!this.subframeChangeTimer) {
        this.subframeChangeTimer = setTimeout(() => {
          this.subframeChangeTimer = null;
          if (!this.closed) this.emit('changed');
        }, 50);
        this.subframeChangeTimer.unref?.();
      }
      return;
    }
    this.clearInteraction(tab); this.persist(); this.emit('changed');
  }
  frameStamp(tab, frame, { mainFrame, throwDisposed = false } = {}) {
    try {
      const main = mainFrame || tab.window.webContents.mainFrame, members = new Set([main, ...main.framesInSubtree]);
      if (!members.has(frame)) return null;
      const lineage = [], seen = new Set(); let cursor = frame;
      while (cursor) {
        if (seen.has(cursor) || !members.has(cursor)) return null;
        seen.add(cursor);
        const key = `${cursor.processId}-${cursor.routingId}`;
        lineage.push({ key, revision: tab.frameRevisions?.get(key) || 0 });
        if (cursor === main) return { frame, window: tab.window, mainRevision: tab.mainRevision || 0, revision: tab.revision, url: frame.url, topUrl: tab.window.webContents.getURL(), lineage };
        cursor = cursor.parent;
      }
    } catch (reason) { if (throwDisposed && disposedFrame(reason)) throw reason; }
    return null;
  }
  frameNavigationPending(tab, frame) {
    if (!tab.pendingChildNavigations?.size) return false;
    try {
      for (let cursor = frame; cursor; cursor = cursor.parent)
        if (tab.pendingChildNavigations.has(cursor.frameTreeNodeId)) return true;
    } catch (reason) { if (!disposedFrame(reason)) throw reason; }
    return false;
  }
  frameStampCurrent(tab, stamp) {
    if (!stamp || stamp.window !== tab.window || this.frameNavigationPending(tab, stamp.frame)) return false;
    const current = this.frameStamp(tab, stamp.frame);
    return Boolean(current && current.mainRevision === stamp.mainRevision && current.url === stamp.url && current.topUrl === stamp.topUrl && JSON.stringify(current.lineage) === JSON.stringify(stamp.lineage));
  }
  rememberReferences(tab, captured, documentId) {
    const contexts = tab.refContexts ||= new Map();
    for (const { stamp, elements } of captured) for (const item of elements) {
      const previous = contexts.get(item.ref), documents = previous && this.frameStampCurrent(tab, previous.stamp) ? new Set(previous.documents) : new Set();
      documents.add(documentId); while (documents.size > 8) documents.delete(documents.values().next().value);
      tab.refs.delete(item.ref); tab.refs.set(item.ref, stamp.frame);
      contexts.set(item.ref, { stamp, documents });
      tab.retiredRefs?.delete(item.ref);
    }
    while (tab.refs.size > MAX_OBSERVED_REFS) { const ref = tab.refs.keys().next().value; this.retireReference(tab, ref, { reason: 'reference-evicted' }); }
  }
  referenceCurrent(tab, ref, documentId) {
    const context = tab.refContexts?.get(ref);
    return Boolean(context && tab.refs.get(ref) === context.stamp.frame && this.frameStampCurrent(tab, context.stamp) && (documentId === undefined || context.documents.has(documentId)));
  }
  bindObservedUploadRef(args) {
    const tab = this.tab(args.tabId), context = tab.refContexts?.get(args.ref);
    if (!tab.window || tab.window.isDestroyed() || tab.pendingURL || tab.rendererFailure || tab.providerKeyProtected ||
        !this.referenceCurrent(tab, args.ref) || !context?.documents.size)
      throw Object.assign(error('The file input is no longer on its observed page. Take a fresh snapshot and choose the current file input.'), {
        code: 'BROWSER_REF_STALE', actionDispatched: false, browserReferenceDiagnostic: this.referenceDiagnostic(tab, args.ref),
      });
    const expected = { expectedDocumentId: [...context.documents].at(-1), expectedUrl: context.stamp.topUrl };
    this.assertInputDocument(tab, { ...args, ...expected });
    return expected;
  }
  scopedInputCurrent(tab, expected) {
    return Boolean(['click', 'hover', 'select', 'upload', 'fill', 'press', 'scroll'].includes(expected?.action) && typeof expected.ref === 'string' && this.referenceCurrent(tab, expected.ref, expected.expectedDocumentId));
  }
  assertInputDocument(tab, expected) {
    if (expected?.expectedDocumentId === undefined && expected?.expectedUrl === undefined) return;
    let reason;
    if (typeof expected.expectedDocumentId !== 'string' || typeof expected.expectedUrl !== 'string') reason = 'input-identity-invalid';
    else if (expected.expectedUrl !== tab.window.webContents.getURL()) reason = 'input-url-mismatch';
    else if (expected.expectedDocumentId !== inputDocumentId(tab) && !this.scopedInputCurrent(tab, expected)) reason = 'input-document-mismatch';
    else if (expected.ref && ['click', 'hover', 'fill', 'select', 'upload', 'press', 'scroll'].includes(expected.action) && !this.referenceCurrent(tab, expected.ref)) reason = 'input-reference-mismatch';
    if (!reason) return;
    // Report the first actual failed check, preserving the existing ordering and dispatch guard.
    const browserReferenceDiagnostic = { ...(expected.ref ? this.referenceDiagnostic(tab, expected.ref) : {}), reason, currentRevision: tab.revision };
    const prefix = tab.id + ':';
    const suffix = typeof expected.expectedDocumentId === 'string' && expected.expectedDocumentId.startsWith(prefix)
      ? expected.expectedDocumentId.slice(prefix.length) : '';
    if (/^\d{1,16}$/.test(suffix) && Number.isSafeInteger(Number(suffix)))
      browserReferenceDiagnostic.requestedRevision = Number(suffix);
    throw Object.assign(error(expected.action==='read'
      ? 'The observed page changed before this guarded read. Take a fresh snapshot, then retry the read with the current URL and document identity.'
      : 'The page changed before keyboard or pointer input, so nothing was sent. Take a fresh snapshot, then act on the field again with its new ref.'), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED', browserReferenceDiagnostic, [pointerIdentityGuard]:true });
  }
  async cdp(tab, method, params = {}, signal, expected, sessionId) {
    let dispatched = false;
    const traceContext=browserTraceScope.getStore();
    const commandId=typeof traceContext?.onTrace==='function'?'native-'+traceContext.nativeTraceScopeId+'-'+(++traceContext.commandSequence):null;
    const trace=(phase,detail={})=>{if(commandId)nativeTrace(traceContext,phase,{commandId,method,tabId:tab.id,
      documentId:inputDocumentId(tab),...(sessionId?{sessionId}:{}),...detail});};
    trace('native-command-received',{params,expected:expected||null});
    try {
    if (tab.rendererFailure) throw rendererFailure(tab);
    const window = tab.window, wc = window.webContents;
    let inputGeneration, inputReady;
    if (method.startsWith('Input.')) {
      await this.ensureContained(tab, signal);
      // A detach can invalidate the guard while the awaiting caller resumes.
      // Never reconnect and send this input under a fresh, unguarded session.
      if (tab.window !== window || !wc.debugger.isAttached() || !tab.containmentReady) throw Object.assign(error('The contained browser connection changed before input. Inspect the page and try the action again after it reconnects.'), { code: 'BROWSER_CONTAINMENT_LOST' });
      inputGeneration = tab.debuggerGeneration; inputReady = tab.containmentReady;
      // Raw keyboard input retains the whole-document guard. A reference-bound
      // edit can survive unrelated frame navigation only after the exact current
      // control is independently checked for focus in its own renderer.
      const keyboard = method === 'Input.insertText' || method === 'Input.dispatchKeyEvent';
      if (keyboard && expected && ['fill', 'press'].includes(expected.action) && typeof expected.ref==='string') {
        this.assertInputDocument(tab,expected);
        let proof=await this.element(tab,expected,'keyboard-verify',signal);
        const lease = tab.keyboardFocusLease;
        // The top-level lease may not reach a site-isolated renderer. Acquire
        // its own focus only while the browser itself still names this field's
        // frame as the input recipient. Recheck both after the asynchronous IPC.
        if (lease && lease.ref === expected.ref && lease.frame === proof.frame && wc.focusedFrame === proof.frame
            && proof.result?.focused === true && proof.result.documentFocused === false && await lease.acquireChild(this))
          proof = await this.element(tab,expected,'keyboard-verify',signal);
        // Offscreen top-level documents have a real active element even though
        // Chromium reports no OS document focus. Never grant that exception
        // to a child frame (whose focus might belong to a different frame).
        const offscreenMain=!tab.window.liveSurface&&proof.frame===wc.mainFrame;
        // An isolated renderer can report document focus under emulation even
        // after another frame takes input. Electron's browser-owned focus must
        // still agree with the exact observed field before every native key.
        const wrongFrame = proof.frame !== wc.mainFrame && 'focusedFrame' in wc && wc.focusedFrame !== proof.frame;
        if(wrongFrame||proof.result?.focused!==true||proof.result.documentFocused===false&&!offscreenMain)throw Object.assign(error('The observed keyboard target no longer has focus. Inspect that field before retrying.'),{code:'BROWSER_INPUT_FOCUS_CHANGED',inputDispatched:false,keyboardStage:'pre-key-input',keyboardCheck:'native-input',
          ...projectBrowserFailureDiagnostic({code:'BROWSER_INPUT_FOCUS_CHANGED',keyboardStage:'pre-key-input',keyboardCheck:'native-input',
            keyboardFocus:{...proof.result?.keyboardFocus,
              ...(typeof proof.result?.focused==='boolean'?{targetFocused:proof.result.focused}:{}),
              mainFrame:proof.frame===wc.mainFrame,offscreenMain},
            diagnosticFailures:proof.result?.diagnosticFailures})});
        this.assertInputDocument(tab,expected);
      } else this.assertInputDocument(tab, keyboard && expected ? { ...expected, action: undefined } : expected);
      if (method === 'Input.dispatchMouseEvent' && ['mouseMoved', 'mousePressed', 'mouseWheel'].includes(params.type) && expected?.ref) {
        await this.assertPointerReference(tab, expected, params, signal, sessionId);
        this.assertInputDocument(tab, expected);
      }
    } else if (!wc.debugger.isAttached()) { wc.debugger.attach('1.3'); tab.containmentReady = null; }
    cancel(signal);
    if (tab.window !== window || window.isDestroyed() || !wc.debugger.isAttached() || method.startsWith('Input.') && (!inputReady || tab.containmentReady !== inputReady || tab.debuggerGeneration !== inputGeneration)) throw Object.assign(error('The native browser connection changed before dispatch.'), { code: 'BROWSER_CONTAINMENT_LOST' });
    trace(method.startsWith('Input.')?'native-input-request':'native-command-request',
      {params,expected:expected||null,nativeCommandInvocationStarted:true});
    dispatched = true;
    // A newly opened click-handler modal can suspend the mouse-up acknowledgement.
    // Keep a cleanup release behind an already-open modal on its bounded path.
    const observeMouseRelease = params.type === 'mouseReleased' && !tab.pendingInteraction;
    const native = sessionId ? wc.debugger.sendCommand(method, params, sessionId) : wc.debugger.sendCommand(method, params);
    trace('native-command-invoked',{nativeCommandInvoked:true});
    const result=(method === 'Page.handleJavaScriptDialog' || method === 'DOM.setFileInputFiles' || (params.type === 'mouseReleased' && !observeMouseRelease) || params.type === 'keyUp')
      ? await bounded(native, signal) : await this.pageWork(tab, native, signal);
    trace(method.startsWith('Input.')?'native-input-result':'native-command-result',{result,nativeCommandAcknowledged:true});
    return result;
    } catch (reason) {
      if (reason && typeof reason === 'object') reason[commandDispatched] = dispatched;
      trace(method.startsWith('Input.')?'native-input-error':'native-command-error',{
        nativeCommandInvocationStarted:dispatched,error:{name:reason?.name,message:reason?.message,code:reason?.code,
          stack:reason?.stack,...projectBrowserFailureDiagnostic(reason)},
        ...(typeof reason?.inputDispatched==='boolean'?{inputDispatched:reason.inputDispatched}:{})});
      throw reason;
    }
  }
  async assertPointerReference(tab, expected, point, signal, sessionId) {
    let objectId,check='layout-metrics',geometryChanged=false,pointerVerification,pointerControlBinding;
    const observedLineage = tab.refContexts?.get(expected.ref)?.stamp?.lineage;
    const localPoint = expected.pointerLocalPoint || point;
    const diagnostic = { pointerCoordinateUnit: 'css-px', pointerLookupRoundingUnit: 'centi-css-px',
      pointerInputX: point.x, pointerInputY: point.y, pointerLocalX: localPoint.x, pointerLocalY: localPoint.y,
      pointerSession: sessionId ? 'child-target' : 'top-level',
      ...(observedLineage?.length ? { pointerObservedFrame: observedLineage.length === 1 ? 'main' : 'embedded' } : {}),
      pointerInputPhase: { mouseMoved: 'move', mousePressed: 'press', mouseWheel: 'wheel' }[point.type] };
    try {
      // Input coordinates are viewport CSS pixels. DOM hit lookup uses document
      // CSS pixels in this exact target session, including a scrolled OOP frame.
      const metrics = await this.cdp(tab, 'Page.getLayoutMetrics', {}, signal, undefined, sessionId);
      const viewport = metrics.cssLayoutViewport;
      if (!viewport || !['pageX', 'pageY', 'clientWidth', 'clientHeight'].every(key => Number.isFinite(viewport[key]))) throw error('The pointer viewport could not be verified.');
      const lookupX = point.x + viewport.pageX, lookupY = point.y + viewport.pageY;
      const x = Math.floor(lookupX), y = Math.floor(lookupY);
      diagnostic.pointerLookupX = x; diagnostic.pointerLookupY = y;
      diagnostic.pointerScrollX = Math.round(viewport.pageX);
      diagnostic.pointerScrollY = Math.round(viewport.pageY);
      diagnostic.pointerLookupRoundingX = Math.round((x - lookupX) * 100);
      diagnostic.pointerLookupRoundingY = Math.round((y - lookupY) * 100);
      check='hit-location';
      const hit = await this.cdp(tab, 'DOM.getNodeForLocation', { x, y }, signal, undefined, sessionId);
      if (!Number.isInteger(hit.backendNodeId)) throw error('The pointer hit node is unavailable.');
      check='resolve-hit';
      const resolved = await this.cdp(tab, 'DOM.resolveNode', { backendNodeId: hit.backendNodeId }, signal, undefined, sessionId);
      objectId = resolved.object?.objectId;
      const nativePseudo = resolved.object?.type === 'object' && resolved.object?.className === 'CSSPseudoElement';
      if (nativePseudo) {
        const { node } = await this.cdp(tab, 'DOM.describeNode', { backendNodeId: hit.backendNodeId, depth: 0 }, signal, undefined, sessionId);
        if (node?.backendNodeId !== hit.backendNodeId || node?.nodeType !== 1 || typeof node?.pseudoType !== 'string' || !node.pseudoType)
          throw error('The native pseudo-element hit identity could not be verified.');
      }
      if (!objectId) diagnostic.pointerResolvedObject = 'missing';
      else if (resolved.object?.subtype === 'node') diagnostic.pointerResolvedObject = 'node';
      else if (resolved.object?.type === 'object' && resolved.object?.className === 'CSSPseudoElement') diagnostic.pointerResolvedObject = 'other';
      else if (['function','undefined','string','number','boolean','symbol','bigint'].includes(resolved.object?.type)
        || ['array','null','regexp','date','map','set','weakmap','weakset','iterator','generator','error','proxy',
          'promise','typedarray','arraybuffer','dataview','webassemblymemory','wasmvalue'].includes(resolved.object?.subtype))
        diagnostic.pointerResolvedObject = 'other';
      else diagnostic.diagnosticFailures = [{ stage: 'pointer-evidence', category: 'unavailable' }];
      if (!objectId) throw error('The pointer hit document is unavailable.');
      check='verify-hit';
      const checked = await this.cdp(tab, 'Runtime.callFunctionOn', { objectId,
        // Chromium exposes a hit on ::before/::after as CSSPseudoElement,
        // an EventTarget without Node.isConnected or Node.ownerDocument. Only
        // a native CDP-classified pseudo hit may use its branded origin getter;
        // that exact originating node still passes every normal identity check.
        functionDeclaration: `function(key,ref,point,nativePseudo){let hit=this;if(nativePseudo){const getOrigin=typeof CSSPseudoElement==='function'&&Object.getOwnPropertyDescriptor(CSSPseudoElement.prototype,'element')?.get;if(typeof getOrigin!=='function')return {verified:false};hit=Reflect.apply(getOrigin,this,[]);}return (${elementAction.toString()})(key,ref,'pointer-verify',{hit,point},undefined,undefined,${rendererControlDescriptor},${browserPointerHitMatches.toString()},undefined,${browserActionDiagnostics.toString()},${browserCheckableLabel.toString()},${browserEditingHost.toString()},${browserVisuallyHiddenCheckable.toString()});}`,
        arguments: [{ value: this.key }, { value: expected.ref }, { value: expected.pointerLocalPoint || { x: point.x, y: point.y } },
          { value: nativePseudo }], returnByValue: true }, signal, undefined, sessionId);
      if (checked.exceptionDetails || checked.result?.value?.verified !== true) {
        const proof=checked.result?.value;
        const rejected=proof?.__blackiceElementError;
        pointerControlBinding=projectBrowserControlBinding(rejected);
        geometryChanged=!checked.exceptionDetails&&proof?.verified===false&&proof.reason==='pointer-hit-mismatch';
        if (geometryChanged && proof.diagnostic) {
          Object.assign(diagnostic, projectPointerEvidence(proof.diagnostic));
          const failures = projectBrowserFailureDiagnostic({
            code: 'BROWSER_REF_STALE', diagnosticFailures: proof.diagnostic.diagnosticFailures,
          }).diagnosticFailures || [];
          diagnostic.diagnosticFailures = [...(diagnostic.diagnosticFailures || []), ...failures];
        }
        pointerVerification=checked.exceptionDetails?'renderer-exception':geometryChanged?'hit-mismatch':
          ['control-disconnected','hidden','no-box','identity-changed'].includes(rejected?.controlBindingCause)
            ? rejected.controlBindingCause : 'no-verification';
        throw error('The pointer no longer hits the exact observed control in its document.');
      }
      check='viewport-recheck';
      const current = (await this.cdp(tab, 'Page.getLayoutMetrics', {}, signal, undefined, sessionId)).cssLayoutViewport;
      if (!current || ['pageX', 'pageY', 'clientWidth', 'clientHeight'].some(key => current[key] !== viewport[key])) {geometryChanged=Boolean(current);throw error('The pointer viewport changed during verification.');}
    } catch (cause) {
      if (cause?.name === 'AbortError' || ['BROWSER_CONTAINMENT_LOST', 'BROWSER_RENDERER_GONE', 'BROWSER_INTERACTION_PENDING'].includes(cause?.code)) throw cause;
      if(check==='hit-location'&&/No node found at given location/i.test(String(cause?.message||cause)))geometryChanged=true;
      const facts = projectBrowserFailureDiagnostic({ code: 'BROWSER_REF_STALE',
        browserReferenceDiagnostic: { ...this.referenceDiagnostic(tab, expected.ref), ...pointerControlBinding,
          pointerCheck: check, ...projectPointerEvidence(diagnostic), ...(pointerVerification ? { pointerVerification } : {}),
          diagnosticFailures: diagnostic.diagnosticFailures } });
      throw Object.assign(error('The pointer target changed or could not be verified ('+check+'). Take a fresh snapshot before acting.'),
        { ...facts, [pointerIdentityGuard]:true, [pointerGeometryRecovery]:geometryChanged });
    } finally {
      if (objectId) void this.cdp(tab, 'Runtime.releaseObject', { objectId }, undefined, undefined, sessionId).catch(() => {});
    }
  }
  async keyboardFocusSession(tab, frame, expected, signal, sessions) {
    const wc = tab.window.webContents, main = wc.mainFrame;
    if (!frame || !Number.isInteger(frame.processId)) return;
    // A same-process child shares its renderer target with its parent. Stop at
    // the nearest out-of-process ancestor that owns this field's renderer.
    let target = frame;
    while (target !== main && target.parent && target.processId === target.parent.processId) target = target.parent;
    if (target === main) return;
    const invalid = () => Object.assign(error('The embedded keyboard target could not be verified. Inspect the field again.'), {
      code:'BROWSER_INPUT_FOCUS_CHANGED', keyboardStage:'pre-key-input', keyboardCheck:'native-input', inputDispatched:false,
    });
    const lineage = [];
    for (let child = target; child !== main; child = child.parent) {
      if (!child?.parent || lineage.length >= 64) throw invalid();
      lineage.unshift(child);
    }
    const targets = (await this.cdp(tab, 'Target.getTargets', {}, signal)).targetInfos;
    let branch = (await this.cdp(tab, 'Page.getFrameTree', {}, signal)).frameTree, sessionId;
    if (!branch || branch.frame.url !== wc.getURL()) throw invalid();
    for (const child of lineage) {
      this.assertInputDocument(tab, expected);
      const parent = child.parent;
      if (!parent || !parent.frames.includes(child)) throw invalid();
      const siblings = parent.frames.filter(sibling => sibling.url === child.url);
      if (child.processId === parent.processId) {
        const named = siblings.filter(sibling => sibling.name === child.name);
        const matches = (branch.childFrames || []).filter(item => item.frame.url === child.url && (item.frame.name || '') === (child.name || ''));
        if (named.length !== 1 || named[0] !== child || matches.length !== 1) throw invalid();
        branch = matches[0];
        continue;
      }
      // The parent's frame tree omits a site-isolated child. Bind both native
      // hierarchies at each process boundary, including nested/duplicate URLs.
      const matches = targets.filter(item => item.type === 'iframe' && item.url === child.url
        && (item.parentFrameId || item.parentId) === branch.frame.id);
      if (siblings.length !== 1 || siblings[0] !== child || matches.length !== 1) throw invalid();
      const targetId = matches[0].targetId;
      // Account for the attachment before observing cancellation so its release
      // remains possible even if the caller was interrupted during native IPC.
      const attached = await wc.debugger.sendCommand('Target.attachToTarget', {targetId, flatten:true});
      if (!attached.sessionId) throw invalid();
      sessionId = attached.sessionId;
      sessions.push(sessionId);
      branch = (await this.cdp(tab, 'Page.getFrameTree', {}, signal, undefined, sessionId)).frameTree;
      if (branch?.frame.id !== targetId || branch.frame.url !== child.url) throw invalid();
    }
    this.assertInputDocument(tab, expected);
    if (!this.referenceCurrent(tab, expected.ref, expected.expectedDocumentId) || tab.refs.get(expected.ref) !== frame) throw invalid();
    return sessionId;
  }
  async focusForInput(tab, signal, expected) {
    // Offscreen child documents can retain an active field without native
    // document focus. Acquire the same scoped focus used by parked live views;
    // the exact-field keyboard guard still verifies the recipient before input.
    const embeddedInput = ['fill', 'press'].includes(expected?.action) && typeof expected.ref === 'string'
      && this.referenceCurrent(tab, expected.ref, expected.expectedDocumentId)
      && tab.refs.get(expected.ref) !== tab.window?.webContents.mainFrame;
    if (!tab.window?.liveSurface && !embeddedInput) return null;
    await this.ensureContained(tab, signal);
    this.assertInputDocument(tab, expected);
    const wc = tab.window.webContents, debugger_ = wc.debugger;
    // Parked native views can accept text while silently dropping editing keys.
    // Emulate page focus for this action only; never activate an OS window or
    // leave a background page focused after automation returns.
    const sessions = [], enabled = [], generation = tab.debuggerGeneration;
    const enable = async sessionId => {
      cancel(signal); enabled.push(sessionId);
      await bounded(debugger_.sendCommand('Emulation.setFocusEmulationEnabled', {enabled:true}, sessionId), signal);
    };
    const lease = embeddedInput && {
      frame:tab.refs.get(expected.ref), ref:expected.ref,
      async acquireChild(driver) {
        if (enabled.length > 1) return false;
        const sessionId = await driver.keyboardFocusSession(tab, this.frame, expected, signal, sessions);
        if (!sessionId) return false;
        await enable(sessionId);
        driver.assertInputDocument(tab, expected);
        return true;
      },
    };
    const release = async () => {
      if (lease && tab.keyboardFocusLease === lease) delete tab.keyboardFocusLease;
      if (wc.isDestroyed() || !debugger_.isAttached() || tab.debuggerGeneration !== generation) return;
      for (const sessionId of enabled.reverse()) {
        try { await bounded(debugger_.sendCommand('Emulation.setFocusEmulationEnabled', {enabled:false}, sessionId), undefined, 1500); }
        catch { tab.inputWarning = 'Browser input focus cleanup could not be confirmed. Inspect or reload before continuing.'; }
      }
      for (const sessionId of sessions.reverse()) {
        try { await bounded(debugger_.sendCommand('Target.detachFromTarget', {sessionId}), undefined, 1500); }
        catch { tab.inputWarning = 'Browser input focus cleanup could not be confirmed. Inspect or reload before continuing.'; }
      }
    };
    try {
      await enable();
      if (lease) tab.keyboardFocusLease = lease;
      this.assertInputDocument(tab, expected); cancel(signal);
      return release;
    } catch (reason) { await release(); throw reason; }
  }
  async ensureContained(tab, signal) {
    if (tab.rendererFailure) throw rendererFailure(tab);
    cancel(signal);
    const window = tab.window, wc = window?.webContents;
    const lost = () => Object.assign(error('The contained browser connection changed before input. Inspect the page and try the action again after it reconnects.'), { code: 'BROWSER_CONTAINMENT_LOST' });
    const current = () => {
      if (tab.rendererFailure) throw rendererFailure(tab);
      if (this.closed || !window || window.isDestroyed() || tab.window !== window || tab.suspending || tab.closing || !wc || wc.isDestroyed?.()) throw lost();
    };
    current();
    await bounded(this.compatibilityReady, signal); cancel(signal); current();
    await bounded(tab.rendererReady, signal, 8000); cancel(signal); current();
    if (!wc.debugger.isAttached()) {
      wc.debugger.attach('1.3');
      tab.debuggerGeneration = (tab.debuggerGeneration || 0) + 1;
      tab.containmentReady = null;
    }
    const generation = tab.debuggerGeneration;
    const currentConnection = () => {
      current();
      if (!wc.debugger.isAttached() || generation !== tab.debuggerGeneration) throw lost();
    };
    currentConnection();
    if (!tab.containmentReady) {
      let ready;
      ready = bounded((async () => {
        await wc.debugger.sendCommand('Page.enable'); currentConnection();
        tab.dialogGeneration = generation;
        await wc.debugger.sendCommand('Page.setInterceptFileChooserDialog', { enabled: tab.humanSurface !== true }); currentConnection();
      })(), undefined, 8000).catch(cause => {
        // A rejected handshake from a retired lifetime must not erase the
        // replacement renderer's completed handshake.
        if (tab.window === window && generation === tab.debuggerGeneration && tab.containmentReady === ready) tab.containmentReady = null;
        if (cause?.code === 'BROWSER_CONTAINMENT_LOST' || cause?.code === 'BROWSER_RENDERER_GONE') throw cause;
        throw error('The browser could not disable native file dialogs. No contained browser input was sent.');
      });
      tab.containmentReady = ready;
      ready.catch(() => {});
    }
    const ready = tab.containmentReady;
    await bounded(ready, signal, 8000); cancel(signal); currentConnection();
    if (tab.containmentReady !== ready) throw lost();
  }
  allSurfaces() {
    // The desktop may swap its host surface during renderer recovery; never
    // leave a current surface outside the revocation set.
    return new Set([this.surface, ...this.surfaces].filter(Boolean));
  }
  createConversationSurface(ownerTaskId) {
    if (!this.surface || this.closed || typeof ownerTaskId !== 'string' || !ownerTaskId || ownerTaskId.length > 200)
      throw error('A live conversation browser is unavailable.');
    const surface = new BrowserSurfaceHost(this, { ownerTaskId });
    this.surfaces.add(surface);
    return surface;
  }
  releaseConversationSurface(surface) {
    if (surface !== this.surface && this.surfaces.delete(surface)) surface.hide();
  }
  claimSurface(tab, claimant) {
    for (const surface of this.allSurfaces())
      if (surface !== claimant && (surface.current === tab || surface.pending === tab)) surface.hide();
  }
  revokeTabSurfaces(tab) {
    for (const surface of this.allSurfaces())
      if (surface.current === tab || surface.pending === tab) surface.hide();
  }
  revokeMismatchedSurfaces(tab) {
    // An ownership transfer must revoke the old conversation's native display
    // before its renderer can continue reading a page it no longer owns.
    for (const surface of this.allSurfaces())
      if (surface.ownerTaskId !== null && surface.ownerTaskId !== tab.owner?.taskId
        && (surface.current === tab || surface.pending === tab)) surface.hide();
  }
  setHostSurface(host, request) {
    if (!this.surface || this.closed) throw error('The live BLACKICE browser is unavailable.');
    return this.surface.perform(host, request);
  }
  async setHumanSurface(tab, enabled) {
    tab.humanSurface = enabled === true;
    if (tab.humanSurface) tab.humanCreated = true;
    // Moving the existing view must preserve an explicit prompt or confirm
    // decision. HTTP authentication can also pause DevTools and navigation.
    // Apply the latest input mode after that exact interaction is answered.
    if (tab.authenticationChallenge || hasPendingDialogDecision(tab)) { tab.surfaceNeedsSync = true; return; }
    const pending = (tab.surfaceTransition || Promise.resolve()).catch(() => {}).then(async () => {
      const wc = tab.window?.webContents;
      if (!wc || wc.isDestroyed()) return;
      if (tab.authenticationChallenge || hasPendingDialogDecision(tab)) { tab.surfaceNeedsSync = true; return; }
      if (tab.humanSurface && tab.pendingInteraction && tab.pendingInteraction.kind !== 'http_auth') {
        const interaction = tab.pendingInteraction;
        if (interaction.status === 'pending' && wc.debugger.isAttached()) {
          if (interaction.kind === 'javascript_dialog') await bounded(wc.debugger.sendCommand('Page.handleJavaScriptDialog', { accept: false }), undefined, 8000).catch(() => {});
          if (interaction.kind === 'file_chooser' && Number.isSafeInteger(tab.interactionTarget?.backendNodeId))
            await bounded(wc.debugger.sendCommand('DOM.setFileInputFiles', { files: [], backendNodeId: tab.interactionTarget.backendNodeId }), undefined, 8000).catch(() => {});
        }
        this.clearInteraction(tab);
      }
      const intercept = tab.humanSurface !== true;
      if (wc.debugger.isAttached()) {
        await bounded(wc.debugger.sendCommand('Page.setInterceptFileChooserDialog', { enabled: intercept }), undefined, 8000);
        if (!tab.authenticationChallenge && intercept === (tab.humanSurface !== true)) tab.surfaceNeedsSync = false;
      }
    });
    tab.surfaceTransition = pending;
    return pending;
  }
  async ensureLiveViewport(tab, signal, { forHumanSurface = false, observeCurrentPopup = false, forceCheck = false } = {}) {
    const popupViewport = tab.popupViewport;
    if (popupViewport) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          await this.ensurePopupViewport(tab, signal, { forHumanSurface });
          return;
        } catch (cause) {
          if (!observeCurrentPopup || !cause?.[pointerIdentityGuard] || tab.popupViewport !== popupViewport || popupViewport.resetRequired) throw cause;
          cancel(signal);
          if (attempt === 1) throw capacityError('The popup kept changing during viewport setup. Take a fresh snapshot after the redirect settles.', 'BROWSER_SNAPSHOT_DOCUMENT_CHANGED');
        }
      }
    }
    const window = tab.window, wc = window?.webContents;
    if (!window?.liveSurface || !wc || typeof wc.executeJavaScript !== 'function' || window.isDestroyed() || wc.isDestroyed() || tab.rendererFailure || tab.providerKeyProtected) return;
    if (!forceCheck && tab.liveViewportVerifiedRevision === tab.revision) return;
    cancel(signal);
    const size = await this.pageWork(tab, wc.executeJavaScript('({width:innerWidth,height:innerHeight})'), signal);
    if (Number.isFinite(size?.width) && size.width > 0 && Number.isFinite(size?.height) && size.height > 0) {
      tab.liveViewportVerifiedRevision = tab.revision;
      return;
    }
    let [width, height] = window.getContentSize?.() || [0, 0];
    if (![width, height].every(value => Number.isSafeInteger(value) && value > 0)) {
      width = 1280; height = 900;
      if (!window.isVisible?.()) window.position?.({ x: 0, y: 0, width, height });
    }
    if (!wc.debugger.isAttached()) await this.ensureContained(tab, signal);
    let failure;
    try {
      await this.pageWork(tab, wc.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 0, mobile: false, dontSetVisibleSize: false }), signal);
    } catch (reason) { failure = reason; }
    try {
      if (!wc.isDestroyed() && wc.debugger.isAttached())
        await bounded(wc.debugger.sendCommand('Emulation.clearDeviceMetricsOverride'), undefined, 1500);
    } catch (reason) { failure ||= reason; }
    if (failure) throw failure;
    const after = await this.pageWork(tab, wc.executeJavaScript('({width:innerWidth,height:innerHeight})'), signal);
    if (Number.isFinite(after?.width) && after.width > 0 && Number.isFinite(after?.height) && after.height > 0) {
      tab.liveViewportVerifiedRevision = tab.revision;
    }
  }
  async ensurePopupViewport(tab, signal, { forHumanSurface = false } = {}) {
    const state = tab.popupViewport;
    if (!state || state.ready) return;
    cancel(signal);
    if (!state.pending) {
      state.pending = (async () => {
        const window = tab.window, wc = window.webContents, containment = tab.containmentReady;
        const expected = { expectedUrl: wc.getURL(), expectedDocumentId: inputDocumentId(tab) };
        const current = () => {
          cancel(signal);
          if (tab.rendererFailure) throw rendererFailure(tab);
          if (this.closed || tab.window !== window || tab.popupViewport !== state || window.isDestroyed() || wc.isDestroyed()) throw Object.assign(error('The popup closed before its browser viewport was ready.'), { code: 'BROWSER_CLOSED' });
          if (!containment || tab.containmentReady !== containment || !wc.debugger.isAttached()) throw Object.assign(error('The contained popup connection changed before its viewport was ready. Inspect the page after it reconnects.'), { code: 'BROWSER_CONTAINMENT_LOST' });
          // Attaching a live view does not send page input. Redirects may change
          // its document while the same native widget is being sized. Actual
          // automation still uses the document guard here and at input dispatch.
          if (!forHumanSurface) this.assertInputDocument(tab, expected);
        };
        const clear = async () => {
          if (wc.isDestroyed() || !wc.debugger.isAttached()) throw Object.assign(error('The popup viewport reset could not be confirmed. Inspect the page after it reconnects.'), { code: 'BROWSER_CONTAINMENT_LOST' });
          // Cleanup uses the same debugger, even after Stop or a document change.
          // Do not reconnect or leave an unconfirmed override marked as ready.
          await bounded(wc.debugger.sendCommand('Emulation.clearDeviceMetricsOverride'), undefined, 1500);
          state.resetRequired = false;
        };
        const viewport = async () => {
          current();
          const size = await this.pageWork(tab, wc.executeJavaScript('({width:innerWidth,height:innerHeight})'), signal);
          current(); return size;
        };
        const usable = size => Number.isFinite(size?.width) && size.width > 0 && Number.isFinite(size?.height) && size.height > 0;
        const unavailable = () => Object.assign(error('The contained popup has no usable browser viewport. Inspect or reload it before acting.'), { code: 'BROWSER_VIEWPORT_UNAVAILABLE' });
        current();
        if (state.resetRequired) { await clear(); current(); }
        const before = await viewport();
        if (!usable(before)) {
          if (before?.width !== 0 || before?.height !== 0) throw unavailable();
          const [width, height] = window.getContentSize();
          if (![width, height].every(value => Number.isSafeInteger(value) && value > 0)) throw unavailable();
          // Electron's adopted offscreen popup can have a 0×0 render widget
          // despite nonzero native bounds. Chromium resizes that actual widget;
          // clearing immediately retains the initialized size without emulation.
          state.resetRequired = true;
          let failure;
          try {
            current();
            await this.pageWork(tab, wc.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 0, mobile: false, dontSetVisibleSize: false }), signal);
            current();
          } catch (reason) { failure = reason; }
          try { await clear(); } catch (reason) { failure ||= reason; }
          if (failure) throw failure;
          if (!usable(await viewport())) throw unavailable();
        }
        current(); state.ready = true;
      })().finally(() => { state.pending = null; });
      state.pending.catch(() => {});
    }
    await bounded(state.pending, signal);
  }
  async capture(tab, signal, revision, { beforeInput = false, expected } = {}) {
    const window = tab.window;
    return captureHiddenPage(window.webContents, { signal, assertCurrent: () => {
      if (this.closed || tab.window !== window || window.isDestroyed()) throw error('The native browser page was retired before capture completed.');
      if (beforeInput && expected) this.assertInputDocument(tab, expected);
      if (revision !== undefined && tab.revision !== revision && !(beforeInput && this.scopedInputCurrent(tab, expected))) {
        // This host-observed failure precedes pointer dispatch. Preparation may
        // have scrolled the page, so do not claim that the whole action had no effects.
        if (beforeInput) throw Object.assign(error('The page changed before the requested pointer input was dispatched. Take a fresh snapshot before acting.'), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED', inputDispatched: false, [pointerIdentityGuard]:true });
        throw Object.assign(error('The page changed while the screenshot was being captured. Take a fresh screenshot before acting.'), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED' });
      }
    } }).catch(reason => {
      // In click/hover preparation, the pointer routine has not been invoked.
      // Scroll/layout may already have changed; do not claim actionDispatched:false.
      if (beforeInput && reason?.[pointerIdentityGuard]===true)throw preservePrePointerRefusal(reason);
      if (beforeInput && reason?.code === 'BROWSER_CAPTURE_TIMEOUT')
        throw Object.assign(error(reason.message), {code: reason.code, pointerStage: 'pre-pointer-capture', ...(reason.captureStage ? {captureStage:reason.captureStage} : {})});
      throw reason;
    });
  }
  async releaseNativeInput(tab, method, params, confirmedInputEvents, primaryError, sessionId) {
    try {
      await this.cdp(tab, method, params, AbortSignal.timeout(5000), undefined, sessionId);
    } catch (releaseError) {
      if (!primaryError && params.type === 'mouseReleased' && releaseError?.[commandDispatched] === true
          && releaseError.code === 'BROWSER_INTERACTION_PENDING' && tab.pendingInteraction?.kind === 'javascript_dialog'
          && tab.pendingInteraction.status === 'pending') {
        throw Object.assign(releaseError, { inputDispatched: true });
      }
      const release = params.type;
      const eventList = confirmedInputEvents.length ? confirmedInputEvents.join(', ') + ' acknowledged.' : 'Initial input dispatch is unconfirmed.';
      const warning = eventList + ' ' + release + ' could not be confirmed. Inspect the current page before any further input. Do not replay the original input to release it.';
      tab.inputWarning = warning;
      throw Object.assign(new Error(warning, {cause:primaryError || releaseError}), {
        code:'BROWSER_INPUT_RELEASE_UNCONFIRMED', failedRelease:release, confirmedInputEvents,
        ...(primaryError?.code ? {priorInputCode:primaryError.code} : {}),
        ...(confirmedInputEvents.length ? {actionDispatched:true,inputDispatched:true} : {})
      });
    }
  }
  async clickPoint(tab, point, signal, expected, sessionId) {
    cancel(signal);
    let primaryError;
    try { await this.cdp(tab, 'Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 }, signal, expected, sessionId); }
    catch (reason) {
      primaryError = reason;
      throw reason?.[commandDispatched] === false ? preservePrePointerRefusal(reason) : reason;
    }
    finally {
      if (primaryError?.[commandDispatched] !== false)
        await this.releaseNativeInput(tab, 'Input.dispatchMouseEvent', {type:'mouseReleased', ...point, button:'left', clickCount:1},
          primaryError ? [] : ['mousePressed'], primaryError, sessionId);
    }
    try { cancel(signal); }
    catch (reason) { throw Object.assign(reason, {actionDispatched:true,inputDispatched:true}); }
  }
  async pointerTarget(tab, point, signal, expected) {
    const wc = tab.window.webContents, guard = expected?.expectedDocumentId === undefined
      ? { action: expected?.action, ref: expected?.ref, expectedDocumentId: [...(tab.refContexts?.get(expected?.ref)?.documents || [])].at(-1) || inputDocumentId(tab), expectedUrl: wc.getURL() } : expected;
    this.assertInputDocument(tab, guard);
    const sessions = [], close = async () => {
      for (const sessionId of sessions.reverse()) {
        try { await bounded(wc.debugger.sendCommand('Target.detachFromTarget', { sessionId }), undefined, 1500); } catch {}
      }
    };
    let sessionId, contextId, targetPoint = { x: point.x, y: point.y }, localPoint = targetPoint;
    // Ordinary documents retain the fast root-target path. Only a point that
    // actually hits an iframe needs child-frame inspection or attachment.
    if (!wc.mainFrame.framesInSubtree.some(frame => frame !== wc.mainFrame)) return { point: targetPoint, localPoint, guard, close };
    const command = (method, params = {}) => this.cdp(tab, method, params, signal, undefined, sessionId);
    try {
      for (let depth = 0; depth < 16; depth++) {
        cancel(signal); this.assertInputDocument(tab, guard);
        const hit = await command('Runtime.evaluate', { expression: `((x,y)=>{let el=document.elementFromPoint(x,y);while(el?.shadowRoot){const next=el.shadowRoot.elementFromPoint(x,y);if(!next||next===el)break;el=next;}return el&&['IFRAME','FRAME'].includes(el.tagName)?el:null;})(${JSON.stringify(localPoint.x)},${JSON.stringify(localPoint.y)})`, ...(contextId ? { contextId } : {}), returnByValue: false });
        if (hit.exceptionDetails) throw error('The current frame could not be inspected before pointer input.');
        const objectId = hit.result?.objectId;
        let nativePdfOwner;
        if (!objectId) {
          // Only a current reference in Chromium's top-level viewer can use the native iframe owner.
          const observed = depth === 0 && guard.action === 'click' && guard.ref && !tab.providerKeyProtected &&
            !tab.passwordManagerContext && this.referenceCurrent(tab, guard.ref, guard.expectedDocumentId) && tab.refs.get(guard.ref);
          if (observed && observed === topLevelPdfViewer(wc.mainFrame)) {
            nativePdfOwner = await pdfViewerPointerOwner(command, { documentUrl: guard.expectedUrl, viewerUrl: observed.url, point: targetPoint });
          }
          if (!nativePdfOwner) return { point: targetPoint, localPoint, guard, sessionId, close };
        }
        const locator = objectId ? { objectId } : { backendNodeId: nativePdfOwner.backendNodeId };
        let frameId, quad;
        try {
          const described = await command('DOM.describeNode', locator);
          frameId = described.node?.frameId;
          if (!frameId || !['IFRAME', 'FRAME'].includes(described.node.nodeName)) throw error('The iframe hit target changed before pointer input.');
          if (nativePdfOwner && (frameId !== nativePdfOwner.frameId || described.node.backendNodeId !== nativePdfOwner.backendNodeId))
            throw error('The native PDF viewer frame changed before pointer input.');
          quad = (await command('DOM.getBoxModel', locator)).model?.content;
        } finally { if (objectId) { try { await command('Runtime.releaseObject', { objectId }); } catch {} } }
        if (!Array.isArray(quad) || quad.length !== 8 || !quad.every(Number.isFinite)) throw error('The current iframe does not expose usable pointer geometry.');
        // DOM box quads belong to the current target viewport, even when the
        // owner element is in a same-process child document. Invert its affine
        // transform before switching to the child renderer's CSS coordinates.
        const ax = quad[2] - quad[0], ay = quad[3] - quad[1], bx = quad[6] - quad[0], by = quad[7] - quad[1], determinant = ax * by - ay * bx;
        if (Math.abs(determinant) < 0.000001 || Math.abs(quad[4] - quad[2] - quad[6] + quad[0]) > 0.5 || Math.abs(quad[5] - quad[3] - quad[7] + quad[1]) > 0.5) throw error('The iframe has unsupported pointer geometry. Inspect its page before another action.');
        const dx = targetPoint.x - quad[0], dy = targetPoint.y - quad[1], u = (dx * by - dy * bx) / determinant, v = (ax * dy - ay * dx) / determinant;
        // A border click remains on its owner document; it must not be moved
        // into an unrelated point inside the child document.
        if (u < 0 || u >= 1 || v < 0 || v >= 1) return { point: targetPoint, localPoint, guard, sessionId, close };
        const targets = (await command('Target.getTargets')).targetInfos || [];
        const target = targets.find(value => value.type === 'iframe' && value.targetId === frameId);
        if (nativePdfOwner && (!target || target.url !== nativePdfOwner.viewerUrl ||
            (target.parentFrameId || target.parentId) !== nativePdfOwner.parentId)) throw error('The native PDF viewer target changed before pointer input.');
        if (target) {
          const attached = await command('Target.attachToTarget', { targetId: frameId, flatten: true });
          if (!attached.sessionId) throw error('The exact iframe could not be attached for pointer input.');
          sessionId = attached.sessionId; sessions.push(sessionId); contextId = undefined;
          const frameTree = (await command('Page.getFrameTree')).frameTree;
          if (frameTree?.frame?.id !== frameId || (nativePdfOwner && frameTree.frame.url !== nativePdfOwner.viewerUrl)) throw error('The attached pointer target is not the observed iframe.');
        } else {
          // A same-process iframe needs no input redirect, but its descendant
          // may live in a different renderer. Inspect it without reading any
          // page values or changing its main-world application state.
          const world = await command('Page.createIsolatedWorld', { frameId, worldName: this.key + '_pointer' });
          if (!Number.isInteger(world.executionContextId)) throw error('The iframe document changed before pointer input.');
          contextId = world.executionContextId;
        }
        const viewport = await command('Runtime.evaluate', { expression: '({width:innerWidth,height:innerHeight})', ...(contextId ? { contextId } : {}), returnByValue: true });
        const size = viewport.result?.value;
        if (viewport.exceptionDetails || !Number.isFinite(size?.width) || !Number.isFinite(size?.height) || size.width <= 0 || size.height <= 0) throw error('The iframe viewport could not be inspected before pointer input.');
        localPoint = { x: u * size.width, y: v * size.height };
        if (target) targetPoint = localPoint;
      }
      throw error('The iframe nesting exceeds the supported pointer inspection depth.');
    } catch (cause) {
      await close();
      if (!cause.code) Object.assign(cause, { code: 'BROWSER_INPUT_FRAME_UNAVAILABLE', actionDispatched: false });
      throw cause;
    }
  }
  // Attribute only a Chromium popup observed inside one trusted click dispatch.
  // Unrelated or later popups have an opener but no proven click link.
  recordClickPopup(tab, childTab) {
    const active = tab.clickPopupObservers;
    if (active?.size !== 1 || tab.providerKeyProtected || childTab.providerKeyProtected) return;
    try { [...active][0].report?.(tab.id, childTab.id); }
    catch { /* Optional evidence is never part of the action outcome. */ }
  }
  async pointerInput(tab, point, action, signal, expected, reportClickPopup) {
    let target;
    try { target=await this.pointerTarget(tab,point,signal,expected); }
    catch(reason){throw preservePrePointerRefusal(reason, action);}
    // Frame-local hit coordinates are host-derived, not supplied by the model.
    const guard = { ...target.guard, pointerLocalPoint: target.localPoint || target.point };
    try {
      try { await this.cdp(tab, 'Input.dispatchMouseEvent', { type: 'mouseMoved', ...target.point, button: 'none' }, signal, guard, target.sessionId); }
      catch(reason){throw reason?.[commandDispatched]===false?preservePrePointerRefusal(reason, action):reason;}
      if (action === 'click') {
        const active = tab.clickPopupObservers ||= new Set();
        const click = { report: reportClickPopup };
        active.add(click);
        try { await this.clickPoint(tab, target.point, signal, guard, target.sessionId); }
        finally { active.delete(click); }
      }
      if (action === 'scroll') await this.cdp(tab, 'Input.dispatchMouseEvent', { type: 'mouseWheel', ...target.point, deltaX: expected.deltaX, deltaY: expected.deltaY, button: 'none' }, signal, guard, target.sessionId);
    } finally { await target.close(); }
  }
  async browserPoint(tab, frame, point, signal) {
    const main = tab.window.webContents.mainFrame;
    if (frame === main) return { x: point.x, y: point.y };
    const tree = (await this.cdp(tab, 'Page.getFrameTree', {}, signal)).frameTree;
    const indices = []; let current = frame;
    while (current && current !== main) { const parent = current.parent; if (!parent) throw error('Embedded frame changed. Take a fresh snapshot.'); indices.unshift(parent.frames.indexOf(current)); current = parent; }
    let branch = tree;
    for (const index of indices) branch = branch?.childFrames?.[index];
    if (!branch || branch.frame.url !== frame.url) {
      const matches = []; const walk = node => { if (node.frame.url === frame.url && (node.frame.name || '') === (frame.name || '')) matches.push(node); for (const child of node.childFrames || []) walk(child); }; walk(tree);
      if (matches.length === 1) branch = matches[0];
      else {
        const targets = (await this.cdp(tab, 'Target.getTargets', {}, signal)).targetInfos;
        const embedded = targets.filter(t => t.type === 'iframe' && t.url === frame.url && (frame.parent !== main || t.parentFrameId === tree.frame.id || t.parentId === tree.frame.id));
        // This host identity guard precedes pointer dispatch, but preparation
        // and capture may already have changed the page.
        if (embedded.length !== 1) throw Object.assign(error('Embedded frame identity is ambiguous. Refresh the snapshot or use screenshot coordinates for this control.'), { code: 'BROWSER_FRAME_IDENTITY_AMBIGUOUS', inputDispatched: false });
        branch = { frame: { id: embedded[0].targetId } };
      }
    }
    try {
      const owner = await this.cdp(tab, 'DOM.getFrameOwner', { frameId: branch.frame.id }, signal);
      const { model } = await this.cdp(tab, 'DOM.getBoxModel', { backendNodeId: owner.backendNodeId }, signal);
      const q = model.content, u = point.x / point.viewportWidth, v = point.y / point.viewportHeight;
      return { x: q[0] + (q[2] - q[0]) * u + (q[6] - q[0]) * v, y: q[1] + (q[3] - q[1]) * u + (q[7] - q[1]) * v };
    } catch { throw error('This embedded frame does not expose a page-level input target. Use its screenshot coordinates for a trusted browser click, or open the frame URL in a separate tab.'); }
  }
  async settle(tab, signal) {
    const wc = tab.window.webContents;
    if (!wc.isLoadingMainFrame()) return;
    await new Promise((resolve, reject) => {
      const done = () => { clearTimeout(timer); wc.removeListener('dom-ready', done); wc.removeListener('did-stop-loading', done); wc.removeListener('render-process-gone', done); signal?.removeEventListener('abort', abort); resolve(); };
      const abort = () => { done(); reject(Object.assign(error('Browser action cancelled.'), { name: 'AbortError' })); };
      const timer = setTimeout(done, 8000);
      wc.once('dom-ready', done); wc.once('did-stop-loading', done); wc.once('render-process-gone', done); signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort(); else if (!wc.isLoadingMainFrame()) done();
    });
    cancel(signal);
  }
  // A committed route can immediately redirect or be superseded by an SPA route.
  // Observe only top-level navigation; background requests and frames cannot
  // restart the quiet window. The hard cap never waits for network idle.
  waitForTopNavigationQuiet(tab, signal, { quietMs = TOP_NAVIGATION_QUIET_MS, maxMs = TOP_NAVIGATION_MAX_MS } = {}) {
    cancel(signal);
    const wc = tab.window.webContents;
    return new Promise((resolve, reject) => {
      let quietTimer, capTimer, finished = false;
      const reset = () => {
        clearTimeout(quietTimer);
        quietTimer = undefined;
        if (!wc.isLoadingMainFrame()) quietTimer = setTimeout(() => {
          quietTimer = undefined;
          if (!wc.isLoadingMainFrame()) done(true);
        }, quietMs);
      };
      const started = (event, _url, _inPlace, main) => { if ((main ?? event?.isMainFrame) === true) reset(); };
      const committed = (_event, _url, _code, _text, main) => { if (main === true) reset(); };
      const inPage = (_event, _url, main) => { if (main === true) reset(); };
      const finishedFrame = (_event, main) => { if (main === true) reset(); };
      const failedLoad = (_event, _code, _text, _url, main) => { if (main === true) reset(); };
      const interrupted = () => done(false);
      const abort = () => done(false, true);
      const listeners = {
        'did-start-navigation': started, 'did-frame-navigate': committed,
        'did-navigate-in-page': inPage, 'did-frame-finish-load': finishedFrame,
        'did-fail-load': failedLoad, 'did-stop-loading': () => {
          if (!quietTimer && !wc.isLoadingMainFrame()) reset();
        },
        'render-process-gone': interrupted, destroyed: interrupted,
      };
      const done = (stable, aborted = false) => {
        if (finished) return;
        finished = true;
        clearTimeout(quietTimer); clearTimeout(capTimer);
        for (const [event, listener] of Object.entries(listeners)) wc.removeListener(event, listener);
        signal?.removeEventListener('abort', abort);
        if (aborted) {
          try { cancel(signal); } catch (cause) { reject(cause); return; }
        }
        resolve(stable);
      };
      for (const [event, listener] of Object.entries(listeners)) wc.on(event, listener);
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) { abort(); return; }
      if (wc.isDestroyed()) { interrupted(); return; }
      capTimer = setTimeout(interrupted, maxMs);
      reset();
    });
  }
  watchNavigation(tab, signal) {
    const wc = tab.window.webContents; let started = false, wake, timer;
    let departingMainRevision;
    const listener = (event, url, inPlace, main) => {
      started = true;
      if ((main ?? event?.isMainFrame) === true && (inPlace ?? event?.isSameDocument) === false
        && /^https?:\/\//i.test(url ?? event?.url ?? '')) departingMainRevision = tab.mainRevision;
      wake?.();
    };
    wc.on('did-start-navigation', listener);
    return {
      wait: async () => {
        if (!started && !wc.isLoadingMainFrame()) await bounded(new Promise(resolve => { wake = resolve; timer = setTimeout(resolve, 200); }), signal, 1500);
        cancel(signal);
      },
      outgoingMainDocument: (page, captureRevision) => departingMainRevision !== undefined
        && departingMainRevision === captureRevision && Boolean(page.frames?.length)
        && !page.pendingInteraction && !page.protectedContent && !page.navigationUnsettled
        && ((tab.mainRevision === departingMainRevision && wc.isLoadingMainFrame())
          || page.documentId !== inputDocumentId(tab)),
      dispose: () => { clearTimeout(timer); wc.removeListener('did-start-navigation', listener); wake?.(); },
    };
  }
  async perform(args, options = {}) {
    const traceContext=typeof options.onTrace==='function'?{onTrace:options.onTrace,action:args?.action,
      privateInput:['fill','type','select','press','interaction'].includes(args?.action),commandSequence:0,nativeTraceScopeId:randomUUID(),
      parentNativeTraceScopeId:browserTraceScope.getStore()?.nativeTraceScopeId||null}:null;
    return browserTraceScope.run(traceContext,async()=>{
      nativeTrace(traceContext,'driver-action-received',{arguments:args,operationId:options.operationId||null});
      // Allocate the identity before admission so even a failure immediately after
      // registration can be tied to this call, independent of concurrent popups.
      const opening = args?.action === 'open' ? { id: randomUUID(), created: false } : null;
      try {
        const result=await this.performTraced(args, opening ? { ...options, opening } : options);
        nativeTrace(traceContext,'driver-action-result',{result});
        return result;
      } catch(reason) {
        if (opening && (opening.created || this.tabs.has(opening.id))) {
          if (!(reason instanceof Error)) reason = error(typeof reason === 'string' ? reason : 'The newly created browser tab could not be inspected.');
          reason.openedTabId = opening.id;
          reason.actionDispatched = true;
        }
        nativeTrace(traceContext,'driver-action-error',{error:{name:reason?.name,message:reason?.message,
          code:reason?.code,stack:reason?.stack,...projectBrowserFailureDiagnostic(reason)},
          ...(typeof reason?.actionDispatched==='boolean'?{actionDispatched:reason.actionDispatched}:{}),
          ...(typeof reason?.inputDispatched==='boolean'?{inputDispatched:reason.inputDispatched}:{})});
        throw reason;
      }
    });
  }
  async performTraced(args, { signal, source = 'agent', owner: context, destinationOwner, validateUploadPath, suppressResultSnapshot = false, operationDescriptor, operationId, recoveryInput, cleanupGuard, cleanupReviewed = false, protectInUse = false, settleRecoveryRead = false, onClickPopup, opening, onNavigationDispatch } = {}) {
    cancel(signal);
    args = normalizeBrowserFillRequest(args);
    const fillText = args.action === 'fill' ? validateBrowserFillRequest(args) : undefined;
    const pressPlan=args.action==='press'?preparePressRequest(args):null;
    if (args.action === 'upload') validateBrowserUploadRequest(args);
    if (recoveryInput) await recoveryInput({ signal });
    const preview = validateBrowserPreview({ ...args, browser: args.browser ?? 'relay' }, source);
    const wheel = browserWheelScroll(args);
    // The router removes its transport selector before entering this adapter.
    if (wheel) validateBrowserWheelScroll({ ...args, browser: args.browser ?? 'relay' });
    const owner = browserOwner(context);
    if(args.action==='tab_mark'){const tab=this.tabs.get(args.tabId),mark=tabMarkChange(args,tab,{source,owner});Object.assign(tab,mark);this.persist();this.emit('changed');return this.savedStatus({receipt:{tabId:tab.id,...mark}});}
    if (args.action === 'tabs') return this.status();
    if (args.action === 'downloads') return { downloads: this.downloads.slice(-30) };
    if (ownershipAction(args.action)) return this.changeOwnership(args, source, owner, browserOwner(destinationOwner), signal);
    if (['collection_create','collection_rename','collection_move','collection_remove','tab_collect','folder_create', 'folder_rename', 'folder_close', 'tab_move', 'suspend'].includes(args.action)) return this.organize(args, source, owner);
    if (args.action === 'reuse_session') throw error('Session transfer was removed because it can invalidate the source sign-in. Connect directly to the existing browser instead.');
    if (args.action === 'handoff' && (Object.keys(args).some(key => !['action','browser','tabId','expectedUrl','expectedDocumentId'].includes(key))
      || ['tabId','expectedUrl','expectedDocumentId'].some(key=>typeof args[key]!=='string' || !args[key])))
      throw capacityError('Handoff requires the current tab ID, URL and document identity.', 'BROWSER_VALIDATION');
    if (args.action === 'tab_select' && (Object.keys(args).some(key => !['action', 'browser', 'tabId'].includes(key)) || typeof args.tabId !== 'string' || !validId(args.tabId))) throw capacityError('Select one observed browser tab by its tab ID.', 'BROWSER_VALIDATION');
    const selected = args.tabId || (owner ? (this.ownerActiveTabs.get(browserOwnerKey(owner)) || this.ownerActiveTabs.get(browserOwnerKey({ ...owner, nodeId: conversationBrowserNode }))) : this.activeTab);
    if (['open', 'navigate'].includes(args.action)) {
      const url = browserURL(args.url);
      if (externalProtocol(url)) {
        if (args.action === 'navigate') {
          const existing = this.tab(selected);
          if (source !== 'user' && existing.purpose === 'chat-mode') throw capacityError('The human ChatGPT tab is reserved for its caller.', 'BROWSER_HUMAN_CHAT_RESERVED');
          if (owner && !sameOwner(existing.owner, owner) && !(owner.allowUserTabs && !existing.owner)) throw capacityError('This browser tab belongs to another task.', 'BROWSER_TAB_OWNERSHIP');
        }
        cancel(signal); await this.openExternal(url); cancel(signal);
        return { external: true, url, receipt: { handedToOperatingSystem: true } };
      }
    }
    let tab, capacityReclamation = null;
    if (args.action === 'open') {
      const create = () => this.newTab(browserURL(args.url), { id: opening?.id, owner, humanCreated: source === 'user', folderId: args.folderId, parentTabId: args.parentTabId });
      try { tab = create(); }
      catch (cause) {
        if (source !== 'agent' || !owner || cause?.[capacityAdmissionRejected] !== true
          || cause.code !== 'BROWSER_LIVE_LIMIT') throw cause;
        capacityReclamation = await this.reclaimLiveSlot(owner,{signal,excluded:new Set([args.parentTabId])});
        if (!capacityReclamation) throw cause;
        cancel(signal);
        tab = create();
      }
      if (opening) opening.created = true;
      onNavigationDispatch?.(() => this.tabs.get(tab.id) === tab && sameOwner(tab.owner, owner)
        && !tab.providerKeyProtected && tab.purpose !== 'chat-mode' ? { openedTabId: tab.id } : {});
    } else tab = this.tab(selected);
    const externalBefore = tab.externalHandoff;
    if (owner && !sameOwner(tab.owner, owner) && !(owner.allowUserTabs && !tab.owner)) throw capacityError('This browser tab belongs to another task.', 'BROWSER_TAB_OWNERSHIP');
    // Any non-observational action retires the untouched-open provenance,
    // even if later input is rejected. A failed action is not permission to
    // discard a document that may contain prepared or uncertain work.
    if (!['open','read','snapshot','screenshot','wait','vision'].includes(args.action)) tab.capacityReadOnlyOpen = null;
    if (args.action === 'vision') {
      if (source !== 'user' && tab.purpose === 'chat-mode') throw capacityError('The human ChatGPT tab is reserved for its caller.', 'BROWSER_HUMAN_CHAT_RESERVED');
      if (tab.providerKeyProtected) throw capacityError('Visual stream capture is unavailable while credential capture is protected.', 'BROWSER_VISION_PROTECTED');
      if (!this.vision) {
        const [{ BrowserVisionService }, electronMod] = await Promise.all([
          import('./browser-vision.mjs'),
          import('electron').catch(() => ({})),
        ]);
        this.vision = new BrowserVisionService({ driver: this, nativeImage: electronMod?.nativeImage || null });
      }
      return await this.vision.execute(args, { tab, signal });
    }
    if (args.action === 'handoff') {
      if (tab.purpose === 'chat-mode' || tab.providerKeyProtected) throw capacityError('This reserved tab cannot be handed to another surface.', 'BROWSER_HUMAN_CHAT_RESERVED');
      if (!this.liveSurface || typeof this.handoffToUser !== 'function' || !tab.window?.liveSurface || tab.window.isDestroyed() || tab.pendingURL)
        throw capacityError('A live BLACKICE Browser workspace is required for handoff.', 'BROWSER_HANDOFF_UNAVAILABLE');
      try{this.assertInputDocument(tab,args);}catch(cause){cause.message='The page changed before handoff. Inspect it and use its current URL and document identity.';throw Object.assign(cause,{actionDispatched:false,inputDispatched:false});}
      cancel(signal);
      const receipt=await this.handoffToUser(tab,args,{signal});
      if(tab.window?.webContents?.isDestroyed())throw Object.assign(error('The handed page closed.'),{code:'BROWSER_HANDOFF_CLOSED',actionDispatched:true,inputDispatched:false});
      try{this.assertInputDocument(tab,args);}catch(cause){throw Object.assign(cause,{actionDispatched:true,inputDispatched:false});}
      return receipt;
    }
    if (source === 'host-cleanup' && args.action === 'close') {
      if (!args.expectedUrl || !args.expectedDocumentId || this.tabURL(tab) !== args.expectedUrl
        || inputDocumentId(tab) !== args.expectedDocumentId)
        throw capacityError('The cleanup target changed document identity.', 'BROWSER_CLEANUP_STALE_TARGET');
      const safety = await this.cleanupInspection(tab.id, { signal });
      // Cancellation, person interaction, downloads and dialogs may arrive
      // while Chromium evaluates the probe. No await is allowed between this
      // final guard and the native close.
      cancel(signal);
      if (safety.state !== 'clear' && safety.state !== 'limited')
        throw capacityError(safety.reason || 'This page is not verified finished; inspect it individually.', 'BROWSER_CLEANUP_PROTECTED');
      if (safety.state === 'limited' && cleanupReviewed !== true)
        throw capacityError('Limited inspection cannot see closed shadow roots on ordinary elements. Review this page and select it explicitly before closing.', 'BROWSER_CLEANUP_REVIEW_REQUIRED');
      const reason = this.cleanupRuntimeReason(tab);
      if (reason) throw capacityError(reason, 'BROWSER_CLEANUP_PROTECTED');
      if (this.tabURL(tab) !== args.expectedUrl || inputDocumentId(tab) !== args.expectedDocumentId)
        throw capacityError('The cleanup target changed during inspection.', 'BROWSER_CLEANUP_STALE_TARGET');
      if (typeof cleanupGuard === 'function') cleanupGuard();
      cancel(signal);
      this.closeTab(tab);
      return this.savedStatus();
    }
    if (args.action === 'password_manager') {
      if (!this.passwordManager) throw capacityError('The local password manager is unavailable. Ordinary browsing remains available.', 'PASSWORD_MANAGER_UNAVAILABLE');
      const manager = await this.passwordManager.open(tab, owner);
      return { ...await this.snapshot(manager, undefined, signal), targetTabId: tab.id };
    }
    if (source === 'user') tab.humanCreated = true;
    if (['diagnostics', 'debug_reset', 'stop'].includes(args.action)) {
      if (source !== 'user' && tab.purpose === 'chat-mode') throw capacityError('The human ChatGPT tab is reserved for its caller.', 'BROWSER_HUMAN_CHAT_RESERVED');
      if (tab.providerKeyProtected) throw capacityError('Diagnostic content is unavailable while credential capture is protected.', 'BROWSER_DIAGNOSTICS_PROTECTED');
      const wc = tab.window && !tab.window.isDestroyed() ? tab.window.webContents : null;
      let receipt;
      if (args.action !== 'diagnostics') {
        if (!wc || !args.expectedUrl || !args.expectedDocumentId) throw capacityError('Use the exact live page identity for a debug control.', 'BROWSER_INPUT_DOCUMENT_CHANGED');
        this.assertInputDocument(tab, args);
        cancel(signal);
        if (args.action === 'stop') { wc.stop(); receipt = { stopDispatched: true }; }
        else receipt = (tab.debugEvidence ||= new BrowserTabDiagnostics()).clear();
      }
      return { tabId: tab.id, url: this.tabURL(tab), documentId: inputDocumentId(tab), suspended: !wc || Boolean(tab.pendingURL),
        loading: Boolean(wc?.isLoading()), loadingMainFrame: Boolean(wc?.isLoadingMainFrame?.()), rendererGone: Boolean(tab.rendererFailure),
        ...(tab.loadError ? { loadError: diagnosticText(tab.loadError) } : {}),
        ...(receipt ? { receipt } : {}), debug: (tab.debugEvidence ||= new BrowserTabDiagnostics()).snapshot({ after: args.after, limit: args.limit }) };
    }
    if (wheel || preview) {
      if (tab.rendererFailure) throw rendererFailure(tab);
      if (!tab.window || tab.window.isDestroyed()) throw Object.assign(error('The observed browser page is no longer active. Refresh its preview before scrolling.'), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED', actionDispatched: false, ...(wheel ? preWheelInput : {}) });
      try { this.assertInputDocument(tab, args); }
      catch (cause) { throw Object.assign(cause, { actionDispatched: false, stage: 'document', ...(wheel && cause[pointerIdentityGuard] ? preWheelInput : {}) }); }
    }
    if (owner) { this.ownerActiveTabs.set(browserOwnerKey(owner), tab.id); if (tab.owner) tab.owner.runId = owner.runId; }
    else this.activeTab = tab.id;
    if (args.action === 'tab_select') { this.persist(); this.emit('changed'); return this.savedStatus(); }
    if (source === 'user' && tab.owner && ['navigate', 'click', 'fill', 'type', 'select', 'press', 'scroll', 'upload', 'interaction', 'back', 'forward', 'reload'].includes(args.action)) tab.userPinned = true;
    if (args.action === 'close') {
      if (recoveryInput) await recoveryInput({ signal, prepared: true });
      if(source!=='user'||protectInUse)assertTabNotInUse(tab);
      if(source==='agent'&&(args.expectedUrl!==undefined||args.expectedDocumentId!==undefined)){
        // A compound inspection releases only its exact just-observed document.
        // The check and close are synchronous: a new document or user interaction
        // cannot be retired by a stale cleanup intent.
        if(!args.expectedUrl||!args.expectedDocumentId||this.tabURL(tab)!==args.expectedUrl||inputDocumentId(tab)!==args.expectedDocumentId)
          throw Object.assign(capacityError('The requested close target changed document identity.','BROWSER_CLEANUP_STALE_TARGET'),{actionDispatched:false,inputDispatched:false});
        const reason=this.cleanupRuntimeReason(tab) ||
          (tab.adoptionUncertainEffects||tab.inheritedEffects?.uncertain||tab.externalHandoff||tab.humanSurface||
            [...this.tabs.values()].some(child=>child.parentTabId===tab.id)?'This page has protected or dependent work.':null);
        if(reason)throw Object.assign(capacityError(reason,'BROWSER_CLEANUP_PROTECTED'),{actionDispatched:false,inputDispatched:false});
        cancel(signal);
      }
      this.closeTab(tab);return this.savedStatus();
    }
    if (args.action === 'navigate') browserURL(args.url);
    const cancelledAuthentication = ['navigate', 'reload', 'back', 'forward'].includes(args.action) && this.cancelAuthentication(tab);
    if (cancelledAuthentication) tab.window?.webContents.stop?.();
    const recoveringRenderer = tab.rendererFailure;
    if (tab.rendererFailure) {
      if (!['reload', 'navigate'].includes(args.action)) throw rendererFailure(tab);
      if (args.action === 'navigate') browserURL(args.url);
      // Only this explicit new navigation may recreate the renderer. Its
      // previous refs and uncertain actions remain retired.
      tab.rendererFailure = null; tab.loadError = null;
    }
    if (args.action === 'interaction') {
      return this.resolveInteraction(tab, args, signal);
    }
    // A previous action may have returned just before its site alert opened.
    // Await only that acknowledgement, never repeat the preceding page action.
    if (tab.pendingInteraction?.automatic && tab.alertAcknowledgement) await bounded(tab.alertAcknowledgement, signal, 8500);
    if (tab.pendingInteraction?.status === 'blocked') { this.clearInteraction(tab); this.emit('changed'); }
    const pending = tab.pendingInteraction;
    if (pending && !(args.action === 'upload' && pending.kind === 'file_chooser' && pending.status === 'pending' && args.chooserId === pending.id)) {
      if (pending.status === 'pending' || !['snapshot', 'read', 'screenshot', 'navigate', 'reload', 'back', 'forward'].includes(args.action)) return this.interactionReceipt(tab, { actionDispatched: false });
    }
    if (tab.suspendedWork.size && !cancelledAuthentication) throw Object.assign(error('The previous dialog action has not settled. Wait for its completion and inspect before continuing.'), { code: 'BROWSER_INTERACTION_SETTLING' });
    if (args.chooserId !== undefined) this.currentInteraction(tab, args);
    let activationMayAffectPage = false, fillPreparationCompleted = false;
    let inputCompleted = false, postInputObservation = false, observationFailure = null;
    let readNavigationTarget;
    try {
    if (!tab.window && source === 'agent' && owner && sameWorkerOwner(tab.owner,owner)) {
      try { this.assertLiveCapacity(tab); }
      catch (cause) {
        if (cause?.[capacityAdmissionRejected] !== true || cause.code !== 'BROWSER_LIVE_LIMIT') throw cause;
        capacityReclamation = await this.reclaimLiveSlot(owner,{signal,excluded:new Set([tab.id])});
        if (!capacityReclamation) throw cause;
        cancel(signal);
      }
    }
    const resumed = !!tab.pendingURL && args.action !== 'navigate';
    const currentNavigationFailure = () => navigationFailure(tab, inputCompleted || activationMayAffectPage
      || postInputObservation && ['fill', 'select', 'upload', 'scroll'].includes(args.action)
      || ['open', 'navigate', 'reload', 'back', 'forward'].includes(args.action), args.action,
      inputCompleted || postInputObservation && ['fill', 'select', 'upload', 'scroll'].includes(args.action));
    activationMayAffectPage = resumed || Boolean(tab.popupViewport || tab.surfaceNeedsSync) || !tab.window;
    const explicitIdentity = args.expectedUrl !== undefined || args.expectedDocumentId !== undefined;
    const guardedRead = args.action === 'read' && explicitIdentity;
    const observeCurrentPopup = !explicitIdentity && ['read', 'snapshot'].includes(args.action);
    if (args.action !== 'navigate') await this.activate(tab, signal, { observeCurrentPopup });
    else { if (!tab.window) this.materialize(tab); await this.ensureContained(tab, signal); }
    if (tab.authenticationChallenge) return this.interactionReceipt(tab, { frames: [], actionDispatched: args.action === 'open', inspectBeforeContinuing: true });
    // Reloading a saved page already dispatches its one navigation in activate.
    // A failed activation cannot be cleared by the no-op "already reloaded" arm.
    if (tab.loadError && (resumed && args.action === 'reload' || !['navigate', 'reload', 'back', 'forward'].includes(args.action))) throw currentNavigationFailure();
    // A guarded read is observational but must honor the caller's current
    // page identity instead of silently reading a new destination.
    if (guardedRead) this.assertInputDocument(tab, args);
    if (['type', 'press', 'click', 'hover', 'fill', 'select', 'upload'].includes(args.action)||args.action==='scroll'&&!wheel) {
      try { this.assertInputDocument(tab, args); }
      catch (cause) {
        // Restoring a suspended navigation or preparing a popup can already
        // affect the page, even though the requested input has not been sent.
        if (!activationMayAffectPage && !tab.popupViewport) cause.actionDispatched = false;
        if(['click','hover'].includes(args.action) && cause.code==='BROWSER_INPUT_DOCUMENT_CHANGED' && cause[pointerIdentityGuard]===true)preservePrePointerRefusal(cause);
        throw cause;
      }
    }
    if (args.action === 'type' && (typeof args.text !== 'string' || !args.text.length || args.text.length > 16384 || typeof args.expectedDocumentId !== 'string' || typeof args.expectedUrl !== 'string')) throw error('Type 1–16384 characters into a field on the current observed page.');
    if (Number.isInteger(args.mark) && ['click', 'hover'].includes(args.action)) {
      const saved = tab.screenshotMarks;
      if (!saved || saved.documentId !== args.expectedDocumentId || saved.url !== args.expectedUrl) {
        throw Object.assign(error('Screenshot marks are expired or do not match the current document. Take a fresh screenshot with marks:true before acting.'), {
          code: 'BROWSER_REF_STALE', actionDispatched: false, inputDispatched: false,
        });
      }
      const entry = saved.byMark.get(args.mark);
      if (!entry || !this.referenceCurrent(tab, entry.ref, saved.documentId)) {
        throw Object.assign(error(`Screenshot mark ${args.mark} is unavailable or stale on the current page. Capture a new marked screenshot or snapshot before acting.`), {
          code: 'BROWSER_REF_STALE', actionDispatched: false, inputDispatched: false,
        });
      }
      const { mark: _mark, ...restArgs } = args;
      args = { ...restArgs, ref: entry.ref };
    } else if (args.locator && ['click', 'hover', 'fill', 'select', 'scroll'].includes(args.action)) {
      const match = await this.resolveLocator(tab, args.locator, signal);
      const { locator: _locator, ...restArgs } = args;
      args = { ...restArgs, ref: match.ref };
    }
    const inputFrameKey = args.ref && tab.refContexts?.get(args.ref)?.stamp.lineage[0]?.key;
    const navigation = ['click','press','reload','back','forward'].includes(args.action) ? this.watchNavigation(tab, signal) : null;
    let releaseInputFocus;
    // Derive a reference-bound guard from actual observation provenance, not
    // from a newly invented document id. Do not change the public press result.
    const keyboardContext = args.ref && ['fill','press'].includes(args.action) ? tab.refContexts?.get(args.ref) : null;
    const keyboardGuard = args.expectedDocumentId !== undefined || args.expectedUrl !== undefined ? args
      : keyboardContext && this.referenceCurrent(tab, args.ref) && keyboardContext.documents.size
        ? { ...args, expectedDocumentId: [...keyboardContext.documents].at(-1), expectedUrl: keyboardContext.stamp.topUrl }
        : { expectedDocumentId: inputDocumentId(tab), expectedUrl: tab.window.webContents.getURL() };
    // Only these keyboard paths have no DOM focus/selection, popup resize,
    // restored navigation or recovery preparation before their first input.
    const unpreparedKeyboard = !activationMayAffectPage && !tab.window.liveSurface && !tab.popupViewport && !args.ref && !recoveryInput;
    try {
    if (['type', 'press', 'fill'].includes(args.action)) {
      releaseInputFocus = await this.focusForInput(tab, signal, keyboardGuard);
    }
    if (args.action === 'open') await this.pageWork(tab, tab.loading, signal, 20000);
    if (['navigate', 'reload', 'back', 'forward'].includes(args.action)) {
      if (recoveryInput) await recoveryInput({ signal, prepared: true });
      tab.loadError = null;
      const wc = tab.window.webContents;
      if (args.action === 'navigate') {
        const requestedUrl = browserURL(args.url);
        const window = tab.window;
        const previousUrl = wc.getURL(), previousDocumentId = inputDocumentId(tab);
        const priorAttempt = tab.navigationAttempt;
        const dispatchOwner = ownerRecord(tab.owner);
        const protectedAtDispatch = tab.providerKeyProtected || tab.purpose === 'chat-mode';
        tab.pendingURL = null;
        tab.suspendedNavigation = null;
        tab.url = requestedUrl;
        const loading = this.loadPage(tab, window, requestedUrl);
        const attempt = tab.navigationAttempt;
        if (attempt !== priorAttempt && attempt?.nativeLoadDispatched) {
          readNavigationTarget = () => {
            if (this.tabs.get(tab.id) !== tab || !sameOwner(tab.owner, dispatchOwner)
              || protectedAtDispatch || tab.providerKeyProtected || tab.purpose === 'chat-mode') return {};
            const navigation = {tabId:tab.id, requestedUrl:attempt.requestedUrl, previousUrl, previousDocumentId, nativeLoadSettled:attempt.settled};
            if (tab.window === window && !window.isDestroyed() && !window.webContents.isDestroyed()) {
              // Current identity can reflect a redirect or a separate navigation.
              navigation.documentId = inputDocumentId(tab);
              navigation.currentUrl = window.webContents.getURL();
            }
            return { navigation };
          };
          onNavigationDispatch?.(readNavigationTarget);
        }
        await this.pageWork(tab, loading, signal, 20000);
      }
      else if (args.action === 'reload' && !resumed) wc.reload();
      else if (args.action === 'reload') { /* Resuming the suspended URL already performs this reload. */ }
      else if (args.action === 'back' && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
      else if (args.action === 'forward' && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
      else throw error('There is no page in that direction.');
    }
    let receipt;
    if (args.action === 'type') {
      // A person's keystrokes are streamed without page work; only an agent's text needs the native-field check.
      const nativeField = source === 'user' ? null : await this.pageWork(tab, tab.window.webContents.executeJavaScript('(' + typeIntoFocusedNativeInput.toString() + ')(' + JSON.stringify(args.text) + ')'), signal).catch(() => null);
      if (nativeField?.error) throw Object.assign(error(nativeField.error.message), { code: nativeField.error.code, status: 400, actionDispatched: false, inputDispatched: false });
      if (nativeField?.input) { cancel(signal); return { ...this.interactionReceipt(tab), receipt: { typed: true, characters: args.text.length, input: nativeField.input } }; }
      try { await this.cdp(tab, 'Input.insertText', { text: args.text }, signal, args); }
      catch (reason) {
        if (unpreparedKeyboard && !releaseInputFocus && !tab.popupViewport && reason?.[commandDispatched] === false) reason.actionDispatched = false;
        throw reason;
      }
      cancel(signal);
      // Human typing is streamed in order. Do not scan the whole page or echo
      // input text (including passwords) into a per-keystroke response.
      return { ...this.interactionReceipt(tab), receipt: { typed: true, characters: args.text.length, input: 'browser protocol' } };
    }
    if (args.action === 'fill') {
      const text = fillText;
      const guard = keyboardGuard;
      if (recoveryInput) await recoveryInput({ signal, prepared: true });
      receipt = (await this.element(tab, { ...args, text }, 'fill', signal)).result;
      // Focus preparation can invoke page handlers. A later unsent renderer
      // operation proves only that later operation unsent, not the whole fill.
      fillPreparationCompleted = true;
      if (receipt.needsTrustedTextInput) {
        // The DOM setter bypasses trusted input and dirty-value/blur state in
        // controlled forms. Only focus/selection preparation runs in the page;
        // Chromium performs the replacement, including a trusted empty clear.
        await this.element(tab, args, 'fill-ready', signal);
        if (recoveryInput) await recoveryInput({ signal, prepared: true });
        if (text) await this.cdp(tab, 'Input.insertText', { text }, signal, guard);
        else {
          let primaryError;
          try { await this.cdp(tab, 'Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 }, signal, guard); }
          catch(cause){primaryError=cause;throw cause;}
          finally {
            if (primaryError?.[commandDispatched] !== false)
              await this.releaseNativeInput(tab, 'Input.dispatchKeyEvent', {type:'keyUp',key:'Backspace',code:'Backspace',windowsVirtualKeyCode:8},
                primaryError ? [] : ['keyDown'], primaryError);
          }
        }
        receipt = { filled: true, characters: text.length, input: 'browser' };
      }
    }
    if (args.action === 'select') { if (recoveryInput) await recoveryInput({ signal, prepared: true }); receipt = (await this.element(tab, args, 'select', signal)).result; }
    if (['click', 'hover'].includes(args.action)) {
      if (args.ref) {
        // A semantic target is verified against the native DOM and native hit
        // testing immediately before dispatch. A bitmap is neither its identity
        // nor its hit proof. Requiring a full compositor copy here unnecessarily
        // couples independent iframe loading/painting to an exact-control click.
        let { frame, result } = await this.element(tab, args, 'prepare', signal);
        // Adopted popups have a separate native widget initialization contract.
        // Preserve the real compositor-frame proof for that route.
        if (tab.popupViewport) {
          const revision = tab.revision;
          const { retries } = await this.capture(tab, signal, revision, { beforeInput: true, expected: args });
          if (retries || tab.revision !== revision) ({ frame, result } = await this.element(tab, args, 'prepare', signal));
        }
        const point = await this.browserPoint(tab, frame, result, signal);
        await this.assertOperationCommit(args, operationDescriptor, { signal, owner });
        await this.armSubmissionObservation(tab, operationDescriptor, operationId, signal);
        if (recoveryInput) await recoveryInput({ signal, prepared: true });
        try {await this.pointerInput(tab, point, args.action, signal, args, onClickPopup);}
        catch(cause){
          // One in-call geometry correction, only when the requested pointer
          // input has not been dispatched and the SAME observed node survives.
          // Never remap by label, retry a consequential input, or consume a
          // previously granted deliberate-retry permit a second time.
          if(cause?.[pointerGeometryRecovery]!==true||cause.inputDispatched!==false||cause.pointerStage!=='pre-pointer-identity')throw cause;
          const diagnostic = cause.browserReferenceDiagnostic;
          if(recoveryInput||tab.pendingInteraction||!this.referenceCurrent(tab,args.ref,args.expectedDocumentId)) {
            diagnostic.pointerRecovery = 'not-eligible';
            throw cause;
          }
          cancel(signal);
          let next, recoveryStage = 'document', recoveryCause;
          try {
            this.assertInputDocument(tab,args);
            recoveryStage='reveal';
            const alternative={...args,avoidPoint:result};
            const prepared=await this.element(tab,alternative,'prepare',signal);
            if(tab.popupViewport){recoveryStage='capture';await this.capture(tab,signal,tab.revision,{beforeInput:true,expected:args});}
            recoveryStage='reveal';
            const current=tab.popupViewport?await this.element(tab,alternative,'prepare',signal):prepared;
            if(current.frame!==prepared.frame||!this.referenceCurrent(tab,args.ref,args.expectedDocumentId)){recoveryCause='frame-identity';throw cause;}
            recoveryStage='frame-point';
            next=await this.browserPoint(tab,current.frame,current.result,signal);
            const distance = Math.hypot(next.x - point.x, next.y - point.y);
            if (Number.isFinite(distance)) diagnostic.pointerRecoveryDistance = Math.round(distance);
            if(!Number.isFinite(next.x)||!Number.isFinite(next.y)||distance<1) {
              if (Number.isFinite(distance)) diagnostic.pointerRecovery = 'same-point';
              throw cause;
            }
            recoveryStage='operation-commit';
            await this.assertOperationCommit(args,operationDescriptor,{signal,owner});
          }catch(nextError){
            if(signal?.aborted)throw nextError;
            if (!diagnostic.pointerRecovery) {
              diagnostic.pointerRecovery = 'preparation-failed';
              // A frame guard can rethrow the primary error; it has no new secondary measurements.
              const secondary = nextError === cause ? {} : projectBrowserFailureDiagnostic(nextError);
              const failure = {
                stage: recoveryStage,
                cause: recoveryCause || ({
                  BROWSER_TARGET_COVERED: 'target-covered', BROWSER_INPUT_DOCUMENT_CHANGED: 'document-changed',
                  BROWSER_REF_STALE: 'reference-stale', BROWSER_CONTAINMENT_LOST: 'containment-lost',
                  BROWSER_RENDERER_GONE: 'renderer-gone', BROWSER_INTERACTION_PENDING: 'interaction-pending',
                }[secondary.code] || 'other'),
                blocker: secondary.blocker, revealDiagnostic: secondary.revealDiagnostic,
                browserReferenceDiagnostic: secondary.browserReferenceDiagnostic,
                diagnosticFailures: secondary.diagnosticFailures,
              };
              diagnostic.pointerRecoveryFailure = projectBrowserFailureDiagnostic({
                code: cause.code, browserReferenceDiagnostic: { ...diagnostic, pointerRecoveryFailure: failure },
              }).browserReferenceDiagnostic?.pointerRecoveryFailure;
            }
            throw cause;
          }
          // No automatic repetition follows this second dispatch attempt.
          try { await this.pointerInput(tab,next,args.action,signal,args,onClickPopup); }
          catch (retryError) {
            if (retryError?.[pointerIdentityGuard] === true && retryError.browserReferenceDiagnostic) {
              Object.assign(retryError.browserReferenceDiagnostic, projectPointerEvidence({
                pointerRecovery: 'retry-failed', pointerRecoveryDistance: diagnostic.pointerRecoveryDistance,
                pointerFirstRendererHit: diagnostic.pointerRendererHit,
              }));
            }
            throw retryError;
          }
        }
        inputCompleted = true;
        receipt = { [args.action === 'click' ? 'clicked' : 'hovered']: args.ref, input: 'browser protocol' };
      } else {
        const viewport = await bounded(tab.window.webContents.executeJavaScript('({width:innerWidth,height:innerHeight})'), signal);
        if (![args.x, args.y].every(n => Number.isFinite(n) && n >= 0) || args.x >= viewport.width || args.y >= viewport.height) throw Object.assign(error(`Screenshot coordinates must be within the current ${viewport.width} × ${viewport.height} browser viewport.`), { inputDispatched: false });
        const { retries } = await this.capture(tab, signal, tab.revision, { beforeInput: true });
        if (retries) {
          const current = await bounded(tab.window.webContents.executeJavaScript('({width:innerWidth,height:innerHeight})'), signal);
          if (current.width !== viewport.width || current.height !== viewport.height) throw error('The browser viewport changed while preparing input. Take a fresh screenshot before acting.');
        }
        await this.pointerInput(tab, { x: args.x, y: args.y }, args.action, signal, args, onClickPopup);
        inputCompleted = true;
        receipt = { [args.action === 'click' ? 'clicked' : 'hovered']: true };
        // Human preview input shares a queue with typing. A completed guarded
        // click must not hold that queue for navigation settling or a DOM scan;
        // the preview refresh observes its result, as it does for typing/keys.
        if (args.action === 'click' && source === 'user' && args.expectedDocumentId !== undefined) {
          cancel(signal);
          return { ...this.interactionReceipt(tab), actionDispatched:true, inputDispatched:true, receipt: { ...receipt, input: 'browser protocol', ...(tab.externalHandoff !== externalBefore ? { externalHandoff: { status: tab.externalHandoff.status } } : {}) } };
        }
      }
    }
    if (args.action === 'press') {
      await this.assertOperationCommit(args, operationDescriptor, { signal, owner });
      await this.armSubmissionObservation(tab, operationDescriptor, operationId, signal);
      const {rawKey,key,modifiers,keys,printable}=pressPlan;
      if (args.ref) {
        const {frame,result:focus}=await this.element(tab,args,'focus',signal);
        if(focus?.focused!==true)throw Object.assign(error('The exact observed field did not retain focus. Reobserve it before pressing a key.'),
          projectBrowserFailureDiagnostic({code:'BROWSER_INPUT_FOCUS_CHANGED',inputDispatched:false,
            keyboardStage:'pre-key-input',keyboardCheck:'press-focus',
            keyboardFocus:{...focus?.keyboardFocus,
              ...(typeof focus?.focused==='boolean'?{targetFocused:focus.focused}:{}),
              mainFrame:frame===tab.window.webContents.mainFrame,
              offscreenMain:!tab.window.liveSurface&&frame===tab.window.webContents.mainFrame},
            diagnosticFailures:focus?.diagnosticFailures}));
      }
      if (recoveryInput) await recoveryInput({ signal, prepared: true });
      const eventKey = key === 'Space' ? ' ' : key === 'A' && !(modifiers & 8) ? 'a' : key;
      const down = printable || { key: eventKey, ...keys[key], modifiers };
      const { text: _text, unmodifiedText: _unmodifiedText, ...up } = down;
      let pressed = false, release = true, primaryError;
      const confirmedInputEvents = [];
      try {
        await this.cdp(tab, 'Input.dispatchKeyEvent', { type: 'keyDown', ...down }, signal, keyboardGuard);
        pressed = true;
        confirmedInputEvents.push('keyDown');
        if (key === 'Enter') {
          await this.cdp(tab, 'Input.dispatchKeyEvent', { type: 'char', text: '\r', key: 'Enter', ...keys[key], modifiers }, signal, keyboardGuard);
          confirmedInputEvents.push('char');
        }
      } catch (reason) {
        primaryError = reason;
        release = pressed || reason?.[commandDispatched] !== false;
        if (pressed) {
          // A later char/ref/focus refusal cannot erase the acknowledged keyDown.
          // The key sequence remains failed; these are only its completed events.
          Object.assign(reason, {actionDispatched:true,inputDispatched:true,
            keyboardStage:'post-keydown',confirmedInputEvents:[...confirmedInputEvents]});
        }
        if (!release && unpreparedKeyboard && !releaseInputFocus && !tab.popupViewport) reason.actionDispatched = false;
        throw reason;
      } finally {
        if (release) await this.releaseNativeInput(tab, 'Input.dispatchKeyEvent', {type:'keyUp', ...up}, confirmedInputEvents, primaryError);
      }
      inputCompleted = true;
      cancel(signal); receipt = { pressed: printable && rawKey !== 'Space' ? printable.key : key };
      if (args.expectedDocumentId !== undefined) return { ...this.interactionReceipt(tab), actionDispatched:true, inputDispatched:true, receipt: { ...receipt, ...(args.modifiers?.length ? { modifiers: [...args.modifiers] } : {}), input: 'browser protocol', ...(tab.externalHandoff !== externalBefore ? { externalHandoff: { status: tab.externalHandoff.status } } : {}) } };
    }
    if (args.action === 'scroll') {
      if (wheel) {
        const contents = tab.window.webContents;
        const viewport = await this.pageWork(tab, contents.executeJavaScript('({width:innerWidth,height:innerHeight})'), signal);
        cancel(signal);
        if (tab.window?.webContents !== contents) throw Object.assign(error('The observed browser page changed before scrolling.'), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED', actionDispatched: false, ...preWheelInput });
        try { this.assertInputDocument(tab, args); }
        catch (cause) { throw Object.assign(cause, { actionDispatched: false, stage: 'document', ...(cause[pointerIdentityGuard] ? preWheelInput : {}) }); }
        if (!Number.isFinite(viewport?.width) || !Number.isFinite(viewport?.height) || viewport.width <= 0 || viewport.height <= 0 || args.x >= viewport.width || args.y >= viewport.height) throw Object.assign(error('Scroll coordinates must be within the current browser viewport.'), { code: 'BROWSER_VALIDATION', actionDispatched: false, ...preWheelInput });
        // Native hit testing preserves nested panes, both axes and page handlers.
        // Keep the input queue available without a DOM scan or settling wait.
        await this.pointerInput(tab, { x: args.x, y: args.y }, 'scroll', signal, args);
        cancel(signal);
        try { this.assertInputDocument(tab, args); }
        catch (cause) {
          if (cause?.code === 'BROWSER_INPUT_DOCUMENT_CHANGED') {
            cause.message = 'The observed page changed after wheel input. Inspect its current state before scrolling again.';
            cause.documentStage = 'post-wheel-input'; cause.inputDispatched = true;
          }
          throw cause;
        }
        return { ...this.interactionReceipt(tab), receipt: { scrolled: true, deltaX: args.deltaX, deltaY: args.deltaY, input: 'browser protocol' } };
      }
      const amount = Math.min(2000, Math.max(1, Number(args.amount) || 450)), direction = args.direction || 'down';
      const movement = { top: ['up','down'].includes(direction) ? amount * (direction === 'up' ? -1 : 1) : 0, left: ['left','right'].includes(direction) ? amount * (direction === 'left' ? -1 : 1) : 0 };
      if (args.ref) receipt = (await this.element(tab, args, 'scroll', signal, movement)).result;
      else receipt = await bounded(tab.window.webContents.executeJavaScript(`(async()=>{const evidence=await (${smoothPageScroll.toString()})(document.scrollingElement||document.documentElement,${movement.top},${movement.left},${browserActionDiagnostics.toString()});return {scrollY,scrollX,...(evidence.scrollDiagnostic?{scrollDiagnostic:evidence.scrollDiagnostic}:{}),...(evidence.scrollTarget?{scrollTarget:evidence.scrollTarget,scrollTop:evidence.scrollTop,scrollLeft:evidence.scrollLeft}:{}),...(evidence.diagnosticFailures?{diagnosticFailures:evidence.diagnosticFailures}:{})};})()`), signal);
    }
    if (args.action === 'upload') {
      const invalid = message => capacityError(message, 'BROWSER_VALIDATION');
      const files = []; let total = 0;
      let chooser;
      try {
        chooser = args.chooserId ? this.currentInteraction(tab, args) : null;
        if (chooser && (chooser.kind !== 'file_chooser' || chooser.status !== 'pending' || !chooser.multiple && args.paths.length > 1)) throw invalid('Choose files matching this exact pending file input.');
        for (const file of args.paths) {
          if (typeof file !== 'string' || !path.isAbsolute(file)) throw invalid('Upload paths must be absolute.');
          cancel(signal); if (validateUploadPath) await validateUploadPath(file);
          const stat = await fs.lstat(file); total += stat.size;
          if (!stat.isFile() || total > 20 * 1024 * 1024) throw invalid('Upload regular files totalling at most 20 MB.');
          const handle = await fs.open(file, 'r'); let bytes;
          try {
            const opened = await handle.stat();
            if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino) throw invalid('An upload file changed before it could be opened. Choose its current contents explicitly.');
            const boundedBytes = Buffer.alloc(stat.size + 1); let length = 0;
            while (length < boundedBytes.length) { cancel(signal); const result = await handle.read(boundedBytes, length, boundedBytes.length - length, null); if (!result.bytesRead) break; length += result.bytesRead; }
            bytes = boundedBytes.subarray(0, length);
          } finally { await handle.close(); }
          const after = await fs.lstat(file);
          if (!after.isFile() || after.dev !== stat.dev || after.ino !== stat.ino || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || bytes.length !== stat.size) throw invalid('An upload file changed while it was being read. Choose its current contents explicitly.');
          if (validateUploadPath) await validateUploadPath(file); cancel(signal);
          files.push({ name: path.basename(file), size: bytes.length, type: uploadMimeTypes.get(path.extname(file).toLowerCase()) || 'application/octet-stream', data: bytes.toString('base64') });
        }
        this.assertInputDocument(tab, args);
      } catch (cause) {
        // No file input has been assigned and no page input event has fired.
        throw Object.assign(cause instanceof Error ? cause : error(String(cause)), { actionDispatched: false });
      }
      if (chooser) {
        this.currentInteraction(tab, args);
        const target = tab.interactionTarget, resolved = await this.cdp(tab, 'DOM.resolveNode', { backendNodeId: target.backendNodeId }, signal);
        if (typeof resolved?.object?.objectId !== 'string') throw interactionChanged();
        const objectId = resolved.object.objectId;
        try {
          this.currentInteraction(tab, args); cancel(signal);
          const value = await this.cdp(tab, 'Runtime.callFunctionOn', { objectId, functionDeclaration: assignChosenFiles.toString(), arguments: [{ value: files }], returnByValue: true }, signal);
          if (value?.exceptionDetails) throw uploadRejected();
          receipt = value?.result?.value;
        } finally {
          if (tab.pendingInteraction?.id === chooser.id) this.clearInteraction(tab);
          void this.cdp(tab, 'Runtime.releaseObject', { objectId }).catch(() => {});
          this.emit('changed');
        }
      } else receipt = (await this.element(tab, args, 'upload', signal, { files })).result;
      receipt = validateUploadReceipt(receipt, files);
    }
    if (args.action === 'screenshot') {
      const assertCredentialCapture = () => {
        if (source !== 'user' && tab.providerKeyProtected) throw Object.assign(error('This provider-key tab is protected. Use protected provider key inspection or the local human browser view.'), { code: 'BROWSER_CREDENTIAL_CAPTURE_BLOCKED' });
      };
      assertCredentialCapture();
      const guardScreenshot=preview||args.expectedDocumentId!==undefined||args.expectedUrl!==undefined;
      if(guardScreenshot) this.assertInputDocument(tab,args);
      const revision = tab.revision;
      const assertCaptureCurrent = () => {
        cancel(signal); assertCredentialCapture();
        if (tab.revision !== revision) throw Object.assign(error('The page changed while the screenshot was being captured. Take a fresh screenshot before acting.'), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED' });
      };
      const readViewport = async () => {
        let value = await this.pageWork(tab, tab.window.webContents.executeJavaScript('({width:innerWidth,height:innerHeight,devicePixelRatio:devicePixelRatio})'), signal);
        assertCaptureCurrent();
        if (![value?.width, value?.height, value?.devicePixelRatio].every(number => Number.isFinite(number) && number > 0) && tab.window?.liveSurface) {
          await this.ensureLiveViewport(tab, signal, { forceCheck: true });
          assertCaptureCurrent();
          value = await this.pageWork(tab, tab.window.webContents.executeJavaScript('({width:innerWidth,height:innerHeight,devicePixelRatio:devicePixelRatio})'), signal);
          assertCaptureCurrent();
        }
        if (![value?.width, value?.height, value?.devicePixelRatio].every(number => Number.isFinite(number) && number > 0))
          throw Object.assign(error('The screenshot CSS viewport could not be measured. Inspect or retry capture before using coordinates.'), { code: 'BROWSER_CAPTURE_GEOMETRY_UNAVAILABLE' });
        return { width: value.width, height: value.height, devicePixelRatio: value.devicePixelRatio };
      };
      // Image pixels can differ from CSS input coordinates because of display
      // scaling or page zoom. Bind their conversion to the captured viewport.
      const viewport = preview ? undefined : await readViewport();
      let marks, markStamp, markPrefix;
      const mainFrame = tab.window.webContents.mainFrame;
      if (!preview && args.marks === true && mainFrame) {
        markStamp = this.frameStamp(tab, mainFrame);
        if (markStamp) {
          markPrefix = `${markStamp.mainRevision}-${markStamp.lineage.map(v => v.revision).join('_')}-${mainFrame.processId}-${mainFrame.routingId}`;
          try {
            const rawMarks = await this.pageWork(tab, mainFrame.executeJavaScript(`(${paintScreenshotMarksInFrame.toString()})(${JSON.stringify(this.key)},${JSON.stringify(markPrefix)},${JSON.stringify(args.scope || 'all')},${rendererControlDescriptor},${browserAssociatedFileInput.toString()},${browserPointerHitMatches.toString()},${rendererControlRole},${browserCheckableLabel.toString()},${browserEditingHost.toString()},${browserVisuallyHiddenCheckable.toString()})`), signal, 2500);
            if (Array.isArray(rawMarks) && rawMarks.length) marks = rawMarks;
          } catch { marks = undefined; }
        }
      }
      let captureResult;
      try {
        captureResult = await this.capture(tab, signal, revision);
      } finally {
        if (!preview && args.marks === true && mainFrame && !tab.window?.isDestroyed?.()) {
          await bounded(mainFrame.executeJavaScript(`(${clearScreenshotMarksInFrame.toString()})()`), undefined, 1000).catch(() => {});
        }
      }
      const { image } = captureResult;
      assertCaptureCurrent();
      if (viewport) {
        const after = await readViewport();
        if (Object.keys(viewport).some(key => viewport[key] !== after[key]))
          throw Object.assign(error('The viewport changed during screenshot capture. Take a fresh screenshot before using coordinates.'), { code: 'BROWSER_CAPTURE_GEOMETRY_CHANGED' });
      }
      if(guardScreenshot) this.assertInputDocument(tab,args);
      const observedDocId = inputDocumentId(tab), observedShotUrl = tab.window.webContents.getURL();
      if (marks?.length && markStamp && this.frameStampCurrent(tab, markStamp)) {
        this.rememberReferences(tab, [{ stamp: markStamp, elements: marks }], observedDocId);
        tab.screenshotMarks = { documentId: observedDocId, url: observedShotUrl, byMark: new Map(marks.map(item => [item.mark, item])) };
      } else if (!preview && args.marks === true) {
        tab.screenshotMarks = null;
      }
      // The local live view favors small, quickly encoded frames. Tool screenshots
      // retain their original lossless PNG representation.
      const imageUrl = preview ? 'data:image/jpeg;base64,' + image.toJPEG(85).toString('base64') : image.toDataURL();
      const { width, height } = image.getSize();
      return { tabId: tab.id, url: observedShotUrl, documentId: observedDocId, width, height,
        ...(viewport ? { viewport, imageScale: { x: width / viewport.width, y: height / viewport.height } } : {}),
        ...(marks ? { marks } : {}),
        imageUrl, ...(tab.pendingInteraction ? { pendingInteraction: structuredClone(tab.pendingInteraction) } : {}) };
    }
    if (args.action === 'wait') {
      const expected = args.text || args.query;
      if (expected === undefined || expected === '') {
        // A no-text wait is a bounded pause followed by an actual observation,
        // not a successful text match or an unbounded network-idle wait.
        const duration = Math.min(20000, Math.max(100, Number(args.timeoutMs) || 500));
        await bounded(new Promise(resolve => setTimeout(resolve, duration)), signal, duration + 1000);
        cancel(signal);
        return { ...await this.snapshot(tab, undefined, signal), waitMode: 'observe', waitedMs: duration };
      }
      if (typeof expected !== 'string' || expected.length > 1000) throw error('Expected page text must contain 1 to 1000 characters.');
      const deadline = Date.now() + Math.min(20000, Math.max(100, Number(args.timeoutMs) || 10000));
      do {
        cancel(signal); const snapshot = await this.snapshot(tab, expected, signal);
        if (snapshot.frames.some(f => f.text.toLowerCase().includes(expected.toLowerCase()) || f.elements.length)) return { ...await this.snapshot(tab, undefined, signal), matched: expected };
        if (Date.now() >= deadline) {
          if (incompleteBrowserTextCapture(snapshot)) throw error('Wait timed out with incomplete page coverage. Read the main document with read and after:0, then use textPage.nextAfter for subsequent pages. Scroll and inspect a screenshot for visible embedded content.');
          throw error('Expected text did not appear. Inspect the page before choosing another action.');
        }
        await bounded(new Promise(resolve => setTimeout(resolve, 120)), signal, 1000);
      } while (true);
    }
    const fieldEdit = ['fill', 'select'].includes(args.action) && receipt
      ? { ref: args.ref, expected: args.action === 'select' ? args.value : fillText } : null;
    const quietRecovery = settleRecoveryRead && args.action === 'snapshot';
    postInputObservation = true;
    cancel(signal); await navigation?.wait();
    if (!quietRecovery) await this.settle(tab, signal);
    postInputObservation = false;
    if (tab.externalHandoff && tab.externalHandoff !== externalBefore) {
      const handoff = tab.externalHandoff; await bounded(handoff.promise, signal);
      if (handoff.status === 'failed') throw Object.assign(error(`The operating system could not open the external link: ${handoff.error}`), { actionDispatched: true });
      receipt = { ...(receipt || {}), externalHandoff: { status: handoff.status } };
    }
    postInputObservation = true;
    if (tab.loadError) throw currentNavigationFailure();
    if (suppressResultSnapshot === true) return { tabId: tab.id, documentId: inputDocumentId(tab), actionDispatched: true, protectedContent: true };
    const quietRequired = (quietRecovery || ['open', 'navigate'].includes(args.action)) && !tab.providerKeyProtected
      && !tab.authenticationChallenge && !tab.pendingInteraction && !blankPageURL(this.tabURL(tab));
    const navigationUnsettled = () => ({
      tabId: tab.id, documentId: inputDocumentId(tab), url: this.tabURL(tab), title: this.tabTitle(tab), frames: [],
      actionDispatched: !quietRecovery, navigationUnsettled: true,
      hint: 'The top-level page was still changing after navigation. Take a snapshot before choosing a control; do not repeat the navigation.',
    });
    const wc = quietRequired ? tab.window.webContents : null;
    let result, observedMainRevision;
    if (quietRequired && !await this.waitForTopNavigationQuiet(tab, signal)) {
      if (tab.rendererFailure) throw rendererFailure(tab, !quietRecovery);
      if (tab.loadError) throw currentNavigationFailure();
      result = tab.pendingInteraction ? this.interactionReceipt(tab, { frames: [], actionDispatched: !quietRecovery }) : navigationUnsettled();
    } else {
      if (tab.loadError) throw currentNavigationFailure();
      observedMainRevision = tab.mainRevision;
      try {
        result = await this.snapshot(tab, args.query, signal, { readContext: args.action === 'read', after: args.action === 'read' ? args.after : undefined, fieldEdit, ...(args.action === 'snapshot' && ['structure', 'ax', 'text'].includes(args.view) ? { view: args.view } : {}), ...(args.action === 'snapshot' && args.scope ? { scope: args.scope } : {}), ...(args.action === 'snapshot' && args.locator ? { locator: args.locator } : {}) });
        // A main-frame navigation can start during capture after the initial input wait expired.
        // Observe the destination once within a single budget, never replay the input.
        if (receipt && ['click', 'press'].includes(args.action) && navigation?.outgoingMainDocument(result, observedMainRevision)) {
          const deadline = Date.now() + TOP_NAVIGATION_MAX_MS;
          const stable = await this.waitForTopNavigationQuiet(tab, signal);
          if (tab.rendererFailure) throw rendererFailure(tab, true);
          if (tab.loadError) throw currentNavigationFailure();
          if (tab.pendingInteraction) {
            result = this.interactionReceipt(tab, { frames: [], actionDispatched: true });
          } else {
            if (stable) {
              observedMainRevision = tab.mainRevision;
              result = await this.snapshot(tab, args.query, signal, { deadline });
            }
            if (!stable || navigation.outgoingMainDocument(result, observedMainRevision)) {
              result = { ...navigationUnsettled(), hint: 'Input was dispatched and the top-level destination is still changing. Observe the current tab before acting again.' };
            }
          }
        }
        // A committed, quiet HTTP route can still be waiting for its first rendered data.
        // Only re-observe the same empty document, sharing one deadline across all captures.
        if (quietRequired && ['open', 'navigate'].includes(args.action) && !args.query
          && /^https?:\/\//i.test(result.url) && emptyNavigationSnapshot(result)) {
          const deadline = Date.now() + EMPTY_NAVIGATION_RENDER_MS;
          const { documentId, url } = result;
          for (const delayMs of [150, 350, 600, 650]) {
            if (Date.now() + delayMs >= deadline) break;
            await bounded(new Promise(resolve => setTimeout(resolve, delayMs)), signal, deadline - Date.now());
            if (tab.rendererFailure) throw rendererFailure(tab, true);
            if (tab.loadError) throw currentNavigationFailure();
            if (tab.mainRevision !== observedMainRevision || wc.isDestroyed() || wc.isLoadingMainFrame()
              || this.tabURL(tab) !== url || inputDocumentId(tab) !== documentId) {
              result = navigationUnsettled();
              break;
            }
            result = await this.snapshot(tab, undefined, signal, { deadline });
            if (result.documentId !== documentId || result.url !== url) {
              result = navigationUnsettled();
              break;
            }
            if (!emptyNavigationSnapshot(result)) break;
          }
          if (emptyNavigationSnapshot(result)) {
            result.hint = 'No rendered text or controls appeared during the bounded observation. If this source is needed, read the same tab again or inspect another available source.';
          }
        }
        if (args.action === 'read' && (args.pdfCursor || result.frames?.some(frame => frame.url === CHROMIUM_PDF_VIEWER_URL))) {
          const main = tab.window.webContents.mainFrame, viewer = topLevelPdfViewer(main);
          const assertCurrent = () => {
            if (tab.providerKeyProtected || tab.pendingInteraction || tab.window?.webContents.mainFrame !== main
                || result.documentId !== inputDocumentId(tab) || result.url !== this.tabURL(tab)
                || (args.pdfCursor && args.pdfCursor.documentId !== result.documentId) || topLevelPdfViewer(main) !== viewer)
              throw Object.assign(error('The PDF document changed. Read the current tab before requesting another page.'),
                {code:'BROWSER_SNAPSHOT_DOCUMENT_CHANGED'});
          };
          assertCurrent();
          const readFrame = (frame, expression) => this.pageWork(tab, frame.executeJavaScript(expression), signal);
          const isPdf = viewer && await readFrame(main, 'document.contentType') === 'application/pdf';
          assertCurrent();
          if (isPdf) {
            result.pdf = await readViewedPdf({viewer, url:result.url, documentId:result.documentId,
              cursor:args.pdfCursor, query:args.query, signal, assertCurrent, readFrame});
          } else if (args.pdfCursor) {
            throw error('This tab does not contain the observed top-level PDF.');
          }
        }
        if (guardedRead) this.assertInputDocument(tab, args);
      }
      catch (cause) {
        if(cause?.code!=='BROWSER_SNAPSHOT_DOCUMENT_CHANGED')throw cause;
        if(quietRequired)result=navigationUnsettled();
        else if(receipt&&['click','hover','fill','select','upload','scroll','press'].includes(args.action)){
          // The input returned; the following read did not. This is a native
          // input receipt, NOT proof that the requested external outcome occurred.
          result={tabId:tab.id,url:this.tabURL(tab),documentId:inputDocumentId(tab),title:this.tabTitle(tab),frames:[],actionDispatched:true,observationUnavailable:true,navigationUnsettled:true,hint:'Input returned, but the resulting document changed during inspection. Observe the current destination; do not repeat the input to obtain a receipt.'};
        }else throw cause;
      }
    }
    if (receipt && result.frameErrors?.some(frame => frame.navigationUnsettled && (!inputFrameKey || frame.frame === inputFrameKey))) {
      result = { ...result, actionDispatched: true, navigationUnsettled: true,
        hint: 'Input returned while an embedded document was navigating. Observe the destination before deciding the outcome. Do not repeat the input for a receipt.' };
    }
    if (['open', 'navigate', 'reload', 'back', 'forward'].includes(args.action)) { this.persist(); await this.savedStatus(); }
    if (quietRequired && !result.navigationUnsettled && !result.pendingInteraction
      && (wc.isDestroyed() || wc.isLoadingMainFrame() || result.url !== this.tabURL(tab)
        || observedMainRevision !== tab.mainRevision)) result = navigationUnsettled();
    if (source === 'agent' && owner && sameWorkerOwner(tab.owner,owner)
      && (args.action === 'open' || (tab.capacityReadOnlyOpen && ['read','snapshot'].includes(args.action) && tab.capacityReadOnlyOpen.url === result.url))
      && !result.navigationUnsettled && !result.pendingInteraction && !result.frameErrors?.length
      && result.frames?.length === 1 && result.frames[0].readyState === 'complete'
      && result.documentId === inputDocumentId(tab) && result.url === this.tabURL(tab)) {
      const previous=tab.capacityReadOnlyOpen,frame=result.frames[0];
      const inspectedHtml=args.action==='snapshot'&&args.view==='structure'&&
        !result.protectedContent&&!result.externalHandoff&&!result.frameCoverage&&
        !frame.truncated&&!frame.structure?.truncated&&!frame.textPage?.unavailable&&frame.textPage?.nextAfter==null&&
        Array.isArray(frame.elements)&&!frame.elements.some(el=>
          ['input','textarea','select','form'].includes(el?.tag)||el?.editable===true||el?.role==='textbox');
      tab.capacityReadOnlyOpen = {documentId:result.documentId,url:result.url,
        ...((inspectedHtml||previous?.inspectedHtml&&previous.documentId===result.documentId)?{inspectedHtml:true}:{})};
    }
    const editOutcome = fieldEdit && !result.protectedContent
      ? browserFieldEditOutcome(args.action, fieldEdit.expected, fieldEdit.observed, receipt) : {};
    if (fieldEdit?.observed && fieldEdit.expected.length >= 300 && !editOutcome.fieldValueState && !result.protectedContent)
      editOutcome.fieldValueVerified = true;
    return { ...result, ...(resumed && tab.resumeObservation ? { resume: tab.resumeObservation } : {}), ...(receipt ? { receipt } : {}),
      ...(args.action === 'scroll' && receipt?.scrollDiagnostic?.noMovement === true ? { scrollOutcome: { moved: false, next: 'The observed scroll container did not move. Inspect current frames[].elements[] for scrollable:true and scroll(ref) on the relevant container; alternatively use a wheel scroll at an observed point inside the content pane. Use a live screenshot or recording(status/frame) to locate the intended control. Do not repeat the identical no-effect scroll.' } } : {}), ...editOutcome,
      ...(inputCompleted ? {actionDispatched:true,inputDispatched:true} : {}),
      ...(capacityReclamation ? {capacityReclamation} : {}), tabs: this.status().tabs };
    } catch (reason) {
      if (inputCompleted && postInputObservation) observationFailure = reason;
      throw reason;
    } finally { navigation?.dispose(); await releaseInputFocus?.(); }
    } catch (reason) {
      // A leaf helper may prove its input was not sent. That cannot erase an
      // earlier navigation, surface synchronization or popup preparation.
      const activationNotStarted = reason?.[capacityAdmissionRejected] === true && !tab.window && !cancelledAuthentication;
      if ((fillPreparationCompleted || activationMayAffectPage && !activationNotStarted) && reason?.actionDispatched === false) delete reason.actionDispatched;
      const inputFacts = inputCompleted ? {actionDispatched:true,inputDispatched:true} : null;
      if (inputFacts) Object.assign(reason, inputFacts);
      const completedObservationFailed = inputFacts && reason === observationFailure;
      if (recoveringRenderer && !tab.window && !tab.rendererFailure) { tab.rendererFailure = recoveringRenderer; throw reason; }
      if (reason?.[nativeWaitTimeout] && readNavigationTarget) {
        const timeout = Object.assign(error('The native navigation request was dispatched, but the browser wait timed out. Inspect the current browser state before deciding the outcome.'), {
          code:'BROWSER_NAVIGATION_OBSERVATION_TIMEOUT', actionDispatched:true,
        });
        Object.assign(timeout, readNavigationTarget());
        throw timeout;
      }
      if (reason?.code === 'BROWSER_INPUT_RELEASE_UNCONFIRMED') throw reason;
      if (tab.rendererFailure) {
        const failure = Object.assign(rendererFailure(tab, true), inputFacts);
        throw completedObservationFailed ? preserveBrowserCompletion(failure, inputFacts) : failure;
      }
      if (reason?.code === 'BROWSER_INTERACTION_PENDING' && tab.pendingInteraction) return this.interactionReceipt(tab, { actionDispatched: true, ...(reason?.inputDispatched === true ? { inputDispatched: true } : {}), ...inputFacts, inspectBeforeContinuing: true });
      if (completedObservationFailed) throw preserveBrowserCompletion(reason, inputFacts);
      throw reason;
    }
  }
  close() {
    if (this.closePromise) return this.closePromise;
    this.vision?.stopAll().catch(() => {});
    this.personalBrowser?.dispose();
    for (const surface of this.allSurfaces()) surface.hide();
    this.persist(); this.closed = true;
    clearTimeout(this.subframeChangeTimer); this.subframeChangeTimer = null;
    const closingProtection = Promise.resolve().then(() => this.protection.close()); this.protection.off('updated', this.protectionListener);
    this.session.removeListener('will-download', this.downloadListener);
    this.session.removeListener('file-system-access-restricted', this.fileSystemAccessListener);
    this.session.cookies.removeListener('changed', this.cookieListener);
    this.session.webRequest.onCompleted(null); this.session.webRequest.onErrorOccurred(null); this.session.webRequest.onResponseStarted?.(null);
    for (const t of [...this.tabs.values()]) { this.cancelAuthentication(t, { emit: false }); t.closing = true; if (t.window && !t.window.isDestroyed()) t.window.destroy(); else this.removeTab(t); }
    this.session.webRequest.onBeforeRequest(null);
    this.closePromise = Promise.allSettled([closingProtection, this.writeChain, Promise.resolve().then(() => this.session.flushStorageData())]).then(results => {
      if (this.persistenceError) throw Object.assign(error('Browser shutdown could not confirm saved folders and pages.'), { code: 'BROWSER_SAVE_FAILED' });
      const failed = results.find(result => result.status === 'rejected'); if (failed) throw failed.reason;
    });
    return this.closePromise;
  }
}
