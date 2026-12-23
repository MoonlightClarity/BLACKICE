import {goalBranchDocumentDigest} from './goal-branch-recovery.mjs';
import {CONTEXT_READ_ACTIONS} from './context-page-actions.mjs';
import {createHash} from 'node:crypto';
import {readWorkspaceCommandOutcome} from './workspace-command-outcome.mjs';
import {normalizeBrowserFillRequest} from './browser-operation-arguments.mjs';
import {browserWheelScroll, isBrowserRecordingRead} from './browser-action-contract.mjs';

const READ_ACTIONS = new Set(['read', 'snapshot', 'screenshot', 'tabs', 'list', 'get', 'status', 'search',
  'find', 'inspect', 'diagnostics', 'downloads', 'catalog', 'protection', 'history', 'describe']);
const POTENTIALLY_EFFECTFUL = new Set(['click', 'press', 'submit', 'send', 'create', 'delete', 'write',
  'patch', 'fill', 'select', 'upload', 'navigate', 'run', 'execute', 'approve', 'transfer', 'update',
  'post', 'publish', 'save', 'move', 'rename', 'type', 'interaction']);
const BLOCKER_CODES = /AUTH|DENIED|FORBIDDEN|NOT_ALLOWED|UNAVAILABLE|MISSING|UNSUPPORTED|SCOPE_REQUIRED/i;
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const parse = text => { try { return JSON.parse(text); } catch { return null; } };
const argsOf = call => {
  const args=typeof call?.arguments==='string' ? parse(call.arguments)||{} : call?.arguments||{};
  // Durable call arguments remain original. Canonicalize only the semantic
  // identity used by in-flight reservations and unknown-effect reconciliation.
  return ['relay_browser','blackice_browser_action'].includes(call?.name)
    ? normalizeBrowserFillRequest(args) : args;
};
const CONTROL_READS = new Set(['workflow_get','observe_get','execution_get','runtime_get','operations_list','schedule_preview','job_get']);
function passiveCall(call, requestedAction) {
  if (call.name === 'relay_context_page') {
    return !call.namespace && typeof requestedAction === 'string' && Object.hasOwn(CONTEXT_READ_ACTIONS, requestedAction);
  }
  if (!call.namespace && call.name === 'relay_history' && requestedAction === 'previous_turn_diagnostics') return true;
  if (!call.namespace && call.name === 'relay_mcp' && ['connections', 'tools'].includes(requestedAction)) return true;
  if (!call.namespace && call.name === 'relay_browser' && requestedAction === 'handoff') return true;
  const action = String(requestedAction || '').toLowerCase();
  return call.name === 'relay_find_files' || READ_ACTIONS.has(action)
    || !call.namespace && call.name === 'relay_tool_schema'
    || !call.namespace && call.name === 'relay_workspace' && action === 'stat'
    || !call.namespace && call.name === 'relay_files' && ['image', 'read_bytes'].includes(action)
    || !call.namespace && ['relay_browser','blackice_browser_read'].includes(call.name) && isBrowserRecordingRead(argsOf(call))
    || call.name === 'relay_browser' && action === 'wait'
    || call.name === 'relay_workspace' && action === 'patch_history'
    || call.name === 'relay_control' && CONTROL_READS.has(action);
}

// Compare complete delivered text, not the diagnostic preview. Browser capture
// identities may rotate without providing new evidence; visible text, values,
// control state and the remainder of the result must still participate.
function observationResultDigest(call, args, result, kind) {
  if (kind !== 'observation' || call.namespace || result?.success !== true) return null;
  const items = result.contentItems;
  if (!Array.isArray(items) || !items.length
      || items.some(item => item?.type !== 'inputText' || typeof item.text !== 'string')) return null;
  const browser = ['relay_browser', 'blackice_browser_read'].includes(call.name)
    && ['snapshot', 'read'].includes(args.action);
  const omit = (value, keys) => Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
  const control = value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    const projected = omit(value, ['ref']);
    if (Array.isArray(value.children)) projected.children = value.children.map(control);
    return projected;
  };
  const page = value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    if (typeof value.tabId !== 'string') return value;
    const projected = omit(value, ['observationReceipt', 'documentId', 'capturedAt', 'observedAt']);
    // Native tab ownership follows each continuation run. That execution ID
    // is not new page evidence; retain the task, node, conversation and all
    // other ownership state. Never strip runId from page/user content.
    if (Array.isArray(value.tabs)) projected.tabs = value.tabs.map(tab => {
      const owner = tab?.owner;
      if (typeof tab?.tabId !== 'string' || !owner || typeof owner !== 'object' || Array.isArray(owner)
          || typeof owner.taskId !== 'string' || typeof owner.nodeId !== 'string' || typeof owner.runId !== 'string') return tab;
      return {...tab, owner:omit(owner, ['runId'])};
    });
    if (Array.isArray(value.frames)) projected.frames = value.frames.map(frame => {
      if (!frame || typeof frame !== 'object') return frame;
      const projectedFrame = omit(frame, ['frame', 'frameId', 'documentId', 'capturedAt', 'observedAt']);
      if (Array.isArray(frame.elements)) projectedFrame.elements = frame.elements.map(control);
      return projectedFrame;
    });
    return projected;
  };
  const canonical = value => Array.isArray(value) ? value.map(canonical)
    : value && typeof value === 'object'
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
  const contents = items.map(item => {
    const data = parse(item.text);
    if (data === null) return item.text;
    return canonical(browser ? page(data) : data);
  });
  return sha([call.name, args.action || null, contents]);
}

const receiptOf = result => (result?.contentItems || []).map(item => item?.type === 'inputText' ? parse(item.text) : null).find(row => row && typeof row === 'object') || {};

const searchSession = cursor => typeof cursor === 'string' && /^fs1:[a-f0-9-]{36}:[a-f0-9-]{36}$/.test(cursor) ? cursor.split(':')[1] : null;
function searchCoverageOf(call, args, receipt, success) {
  if (call.name !== 'relay_find_files' || !success || receipt.engine !== 'filesystem'
    || !Number.isSafeInteger(receipt.scannedEntries) || receipt.scannedEntries < 0
    || typeof receipt.query !== 'string' || !receipt.query.trim() || receipt.query.length > 256 || /[\r\n\0]/.test(receipt.query)
    || !Array.isArray(receipt.roots) || !receipt.roots.every(root => typeof root === 'string')
    || receipt.extensions !== undefined && (!Array.isArray(receipt.extensions) || !receipt.extensions.every(ext => typeof ext === 'string'))
    || typeof receipt.scanComplete !== 'boolean') return null;
  const inputCursor = args.cursor ?? null, nextCursor = receipt.cursor;
  const sessionId = searchSession(inputCursor) || searchSession(nextCursor);
  if (!sessionId || inputCursor !== null && !searchSession(inputCursor)
    || nextCursor !== null && searchSession(nextCursor) !== sessionId
    || inputCursor !== null && searchSession(inputCursor) !== sessionId
    || (nextCursor === null) !== receipt.scanComplete
    || args.query !== undefined && args.query !== receipt.query) return null;
  const caseSensitive = receipt.caseSensitive === true;
  const query = receipt.query.normalize('NFC');
  const roots = [...new Set(receipt.roots)].sort();
  const extensions = [...new Set((receipt.extensions || []).map(ext=>ext.toLowerCase()))].sort();
  const scope = sha([caseSensitive?query:query.toLowerCase(), roots, receipt.match, caseSensitive, extensions]);
  return {sessionId, inputCursor, nextCursor, scannedEntries:receipt.scannedEntries,
    scope, query:receipt.query, ...(Array.isArray(receipt.matches) && receipt.matches.length ? {hasCandidates:true} : {}), ...(typeof args.cwd === 'string' && args.cwd ? {cwd:args.cwd} : {}), scanComplete:receipt.scanComplete};
}
export function assessSearchCoverage(priorSearch, evidence) {
  const retained = new Map((priorSearch?.retained || []).slice(-16).map(row => [row.sessionId,row]));
  const eligible = priorSearch?.eligible ?? new Set(retained.keys());
  const watermarks = new Map((priorSearch?.watermarks || []).slice(-16));
  function recordCoverage(current) {
    const previous = watermarks.get(current.scope) ?? -1;
    watermarks.delete(current.scope);
    watermarks.set(current.scope,Math.max(previous,current.scannedEntries));
    if (watermarks.size > 16) watermarks.delete(watermarks.keys().next().value);
    return current.scannedEntries > previous;
  }
  let advanced = priorSearch?.advanced ?? false, pending = priorSearch?.pending ?? null;
  for (const row of evidence) {
    const current = row?.searchCoverage;
    if (row?.tool !== 'relay_find_files') {
      // A cursor is a capability, not an outstanding obligation. Later useful
      // work supersedes the automatic search suggestion; the saved frontier
      // remains available if additional discovery is actually needed.
      if (row?.success === true && row.kind !== 'candidate_blocker') pending = null;
      continue;
    }
    pending = null;
    if (row.kind !== 'observation' || !current) continue;
    const prior = retained.get(current.sessionId);
    if (!prior) {
      // An unseen cursor can seed recovery, but must not count as proven advancement.
      retained.set(current.sessionId,current);
      recordCoverage(current);
      if (retained.size > 16) retained.delete(retained.keys().next().value);
      if (current.nextCursor && !current.hasCandidates) pending = current;
      continue;
    }
    const continues = current.inputCursor !== null && prior.nextCursor === current.inputCursor
      && prior.scope === current.scope && current.nextCursor !== current.inputCursor
      && current.scannedEntries >= prior.scannedEntries;
    if (!continues) continue; // Reset, replay and terminal traversal restarts cannot advance a baseline.
    // Credit only a chain that continues from a prior turn, not a fresh restart inside this turn.
    const newCoverage = recordCoverage(current);
    advanced ||= eligible.has(current.sessionId) && newCoverage && current.scannedEntries > prior.scannedEntries;
    // Even an empty directory page may rotate its cursor. Retain that identity, but not progress.
    retained.delete(current.sessionId); retained.set(current.sessionId,current);
    if (current.nextCursor && !current.hasCandidates) pending = current;
  }
  return {advanced, pending, eligible, retained:[...retained.values()], watermarks:[...watermarks]};
}


export function inFlightEffectSignature(call) {
  const args = argsOf(call);
  if (call.name === 'relay_goal' || passiveCall(call, args.action)) return null;
  const canonical = Object.fromEntries(Object.entries(args).filter(([key]) => !['requestId','taskContext'].includes(key)).sort(([a],[b]) => a.localeCompare(b)));
  return sha([call.name, canonical]);
}

// The same observed browser fill can have an older persisted receipt recorded
// with value:string before the canonical text:string boundary was introduced.
// This is a finite compatibility set, not permission to rewrite or replay a
// saved effect. It is shared by refusal detection and *permit consumption*.
export function effectSignaturesForCall(call) {
  const current = inFlightEffectSignature(call);
  if (!current) return [];
  const signatures = [current], args = argsOf(call);
  if (['relay_browser', 'blackice_browser_action'].includes(call?.name)
      && args.action === 'fill' && typeof args.text === 'string' && args.value === undefined) {
    const legacy = {...args, value: args.text};
    delete legacy.text;
    const canonical = Object.fromEntries(Object.entries(legacy)
      .filter(([key]) => !['requestId','taskContext'].includes(key))
      .sort(([a],[b]) => a.localeCompare(b)));
    const old = sha([call.name, canonical]);
    if (old !== current) signatures.push(old);
  }
  // A prior engine version could retain an unresolved key-only or action:"key"
  // receipt before that browser intent was canonicalized to press. Compare
  // those exact historical signatures as well, without replaying the effect.
  if (['relay_browser', 'blackice_browser_action'].includes(call?.name)
      && args.action === 'press' && typeof args.key === 'string' && args.key.length > 0
      && typeof args.tabId === 'string' && args.tabId.length > 0
      && typeof args.expectedUrl === 'string' && args.expectedUrl.length > 0
      && typeof args.expectedDocumentId === 'string' && args.expectedDocumentId.length > 0) {
    const variants = [{ ...args, action: 'key' }, { ...args }];
    delete variants[1].action;
    for (const legacy of variants) {
      const canonical = Object.fromEntries(Object.entries(legacy)
        .filter(([key]) => !['requestId','taskContext'].includes(key))
        .sort(([a],[b]) => a.localeCompare(b)));
      const historical = sha([call.name, canonical]);
      if (!signatures.includes(historical)) signatures.push(historical);
    }
  }
  return signatures;
}

export function operationScope(call) {
  const args = argsOf(call), action = String(args.action || '').toLowerCase();
  const mode = args.ref ? 'observed-ref' : Number.isFinite(args.x) || Number.isFinite(args.y)
    ? 'coordinates' : action === 'press' ? 'keyboard' : 'other';
  const anchor = args.recordingId || args.tabId || args.path || args.target || args.destination || args.url || '';
  const url = String(args.expectedUrl || args.url || '').split(/[?#]/, 1)[0];
  // Exclude ephemeral ref values so the same failed operation cannot evade
  // detection by refreshing a reference or changing its request ID.
  return sha([call.name, action, mode, anchor, url, ...(action === 'recording' ? [args.operation] : [])]);
}

export function detectUnknownEffectReplay(history = [], call) {
  const args = argsOf(call), action = String(args.action || '').toLowerCase();
  if (passiveCall(call, args.action) || !action || call.name === 'relay_goal') return null;
  // Exactly the same aliases must apply to replay prevention, permit
  // consumption, and pre-dispatch in-flight identity.
  const acceptedSignatures = new Set(effectSignaturesForCall(call));
  const pending = history.find(row => acceptedSignatures.has(row?.signature) && row.kind === 'uncertain_external_effect'
    && row.resolution?.outcome !== 'not_occurred');
  if (!pending) return null;
  // A refusal without a usable receipt identity caused repeated failed
  // reconciliation calls during real browser work. Retain the saved row's
  // exact observed identity; never make up an outcome or replay the effect.
  const reconcileIdentity = /^[a-f0-9]{64}$/.test(pending.signature || '') && typeof pending.at === 'string'
    ? {receiptId: pending.id || null, signature: pending.signature, observedAt: pending.at,
        expectedResolutionCount: Array.isArray(pending.resolutions) ? pending.resolutions.length : 0} : null;
  if (pending.resolution?.outcome === 'occurred') return {
    code:'GOAL_EFFECT_RECORDED_OCCURRED',actionDispatched:false,
    ...(reconcileIdentity ? {reconcileIdentity} : {}),
    guidance:'The saved reconciliation records that this exact earlier effect occurred. Do not replay the action or reconcile it again. Inspect relay_goal effects if needed.'
      + (reconcileIdentity ? ' Recorded receipt identity: ' + JSON.stringify(reconcileIdentity) + '.' : '')
      + ' Continue the next independent authorized work. This receipt is not independent re-verification of the destination.',
  };
  return {code:'GOAL_EFFECT_UNRESOLVED',actionDispatched:false,
    ...(reconcileIdentity ? {reconcileIdentity} : {}),
    guidance:'An earlier identical effectful operation had an UNKNOWN external effect (' + (pending.code || 'unknown tool failure')
      + '). Read relay_goal effects and inspect the destination. Use relay_goal reconcile with the exact receipt identity and evidence.'
      + (reconcileIdentity ? ' Saved identity for the matching receipt: ' + JSON.stringify(reconcileIdentity) + '. Confirm it remains current using relay_goal effects and obtain goalId from relay_goal read.' : '')
      + ' Keep genuinely unknown outcomes unknown; when a deliberate repeat is justified within the user objective, record retryReason instead of claiming absence. This permits one attempt in the current turn, not an automatic replay. Continue independent user-authorized work while checking.'};
}

export const browserFormDocumentBinding = (tabId, url, documentId) =>
  [tabId, url, documentId].every(value => typeof value === 'string' && value.length > 0)
    ? sha([tabId, url, documentId]) : null;

export const browserFormReferenceBinding = (tabId,url,documentId,ref) =>
  [tabId,url,documentId,ref].every(value=>typeof value==='string'&&value.length>0)
    ? sha([tabId,url,documentId,ref]):null;

// Ref-bound calls may omit document fields. Retain the exact refused target
// without changing the persisted full document/reference binding format.
const browserFormReferenceTarget = (tabId, ref) =>
  [tabId, ref].every(value => typeof value === 'string' && value.length > 0)
    ? sha([tabId, ref]) : null;

export function detectNoProgressDispatchLoop(history = [], call, {after = 0, threshold = 3, observedGeneration = null} = {}) {
  const args = argsOf(call), action = String(args.action || '').toLowerCase();
  if (passiveCall(call, args.action) || !action || call.name === 'relay_goal') return null;
  const scope = operationScope(call);
  // PATCH_CONFLICT rejects one patch candidate, not every future edit to its
  // path. Changed content or hash must reach the native preimage checks.
  const patchSignature = !call.namespace && call.name === 'relay_workspace' && action === 'patch'
    ? inFlightEffectSignature(call) : null;
  // A different reference is only evidence of a changed precondition when
  // it is present in an actual, current host snapshot. Never use it to clear
  // unknown effects or generic page-wide refusals.
  const observedUrl = observedGeneration?.url ?? args.expectedUrl;
  const observedDocumentId = observedGeneration?.documentId ?? args.expectedDocumentId;
  const currentRef = observedGeneration?.binding
    && observedGeneration.binding === browserFormDocumentBinding(args.tabId, observedUrl, observedDocumentId)
    && (!Object.hasOwn(args, 'expectedUrl') || args.expectedUrl === observedUrl)
    && (!Object.hasOwn(args, 'expectedDocumentId') || args.expectedDocumentId === observedDocumentId)
    && observedGeneration.refs?.has(args.ref);
  const observedRef = currentRef ? browserFormReferenceBinding(args.tabId, observedUrl, observedDocumentId, args.ref) : null;
  const observedTarget = currentRef ? browserFormReferenceTarget(args.tabId, args.ref) : null;
  const denied = history.filter(row => row?.scope === scope && row.success === false
    && row.actionDispatched === false && row.code && (!after || Date.parse(row.at || '') >= after)
    && !(patchSignature && row.code === 'PATCH_CONFLICT' && row.signature !== patchSignature)
    // A new driver-observed document satisfies the old document-binding refusal only.
    && !(observedGeneration && row.code === 'BROWSER_INPUT_DOCUMENT_CHANGED' && row.requestedDocumentBinding
      && row.requestedDocumentBinding !== observedGeneration.binding && Date.parse(row.at || '') < observedGeneration.at)
    && !(observedRef && row.code === 'BROWSER_REF_STALE'
      && (row.requestedReferenceBinding ? row.requestedReferenceBinding !== observedRef
        : row.requestedReferenceTarget && row.requestedReferenceTarget !== observedTarget)
      && Date.parse(row.at || '') < observedGeneration.at));
  const counts = new Map();
  for (const row of denied) counts.set(row.code, (counts.get(row.code) || 0) + 1);
  const repeated = [...counts].find(([, count]) => count >= threshold);
  if (!repeated) return null;
  return {code: 'GOAL_REPLAN_REQUIRED', actionDispatched: false, originalCode: repeated[0], repeated: repeated[1],
    guidance: 'The host refused this operation without dispatch at least ' + repeated[1]
      + ' times on this unchanged target (' + repeated[0] + '). Do not try another reference to the same action or bypass its precondition using coordinates or keys. Inspect the actual host refusal and current destination, satisfy its missing precondition, or pursue a DIFFERENT independently authorized operation. No new external effect was dispatched.'};
}

function hasBrowserArgumentCorrection(args, code, recovery) {
  const patch = recovery?.argumentPatch;
  if (!['BROWSER_VALIDATION', 'BROWSER_REOBSERVE_REQUIRED'].includes(code)
      || !['type', 'click', 'hover', 'scroll', 'press'].includes(args.action)
      || recovery?.observationReceiptPreserved !== true || recovery.replayOriginal !== false
      || patch?.browser !== 'relay' || patch.tabId !== args.tabId || !patch.tabId) return false;
  const routingKeys = ['browser', 'tabId', 'expectedUrl', 'expectedDocumentId', 'observationReceipt'];
  return Object.keys(patch).every(key => routingKeys.includes(key))
    && routingKeys.every(key => typeof patch[key] === 'string' && patch[key].length > 0
      && (args[key] === undefined || args[key] === patch[key]));
}

// The driver issues 'different' only after comparing the original ref's value.
// Require the delivered edit receipt and matching control, independent of page wording.
function observedFieldMismatch(args,result,page) {
  if (!['fill','select'].includes(args.action) || (args.browser !== undefined && args.browser !== 'relay')
      || page.browser !== 'relay' || page.success !== false || page.fieldValueState !== 'different'
      || result.actionDispatched !== true || result.inputDispatched !== true
      || page.actionDispatched !== true || page.inputDispatched !== true || page.protectedContent
      || page.navigationUnsettled || page.pendingInteraction || page.externalHandoff || page.observation?.status === 'failed'
      || typeof page.tabId !== 'string' || !page.tabId || (args.tabId !== undefined && args.tabId !== page.tabId)
      || (args.tabId === undefined && !(args.expectedDocumentId && args.expectedUrl))
      || typeof args.ref !== 'string' || !args.ref || typeof page.url !== 'string' || !page.url
      || typeof page.documentId !== 'string' || !page.documentId.startsWith(page.tabId + ':')
      || !/^\d+$/.test(page.documentId.slice(page.tabId.length + 1))
      || !/^obs-[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(page.observationReceipt || '')
      || (args.expectedDocumentId !== undefined && args.expectedDocumentId !== page.documentId)
      || (args.expectedUrl !== undefined && args.expectedUrl !== page.url) || !Array.isArray(page.frames)) return false;
  const targets = page.frames.flatMap(frame => Array.isArray(frame?.elements) && !frame.protectedContent && !frame.navigationUnsettled
    ? frame.elements.filter(control => control?.ref === args.ref) : []);
  if (targets.length !== 1) return false;
  const [control] = targets, edit = page.receipt;
  if (args.action === 'select')
    return control.tag === 'select' && typeof args.value === 'string' && typeof edit?.selected === 'string';
  if (typeof args.text !== 'string' || edit?.filled !== false || edit.characters !== args.text.length) return false;
  const nativeEdit = /^browser-native-(month|date|time|datetime-local|week)$/.exec(edit.input);
  if (nativeEdit) return control.tag === 'input' && control.type === nativeEdit[1];
  return edit.input === 'browser' && (control.tag === 'input'
    ? ['text','search','tel','url','email','password','number'].includes(control.type)
    : control.tag === 'textarea' || control.role === 'textbox');
}

export function observeGoalToolOutcome(call, result) {
  const args = argsOf(call), receipt = receiptOf(result), action = String(args.action || '').toLowerCase();
  const passive = passiveCall(call, args.action);
  const effectful = POTENTIALLY_EFFECTFUL.has(action) || (!passive && call.name !== 'relay_goal');
  const actionClaims = [result?.actionDispatched, receipt.actionDispatched].filter(value => typeof value === 'boolean');
  const inputClaims = [result?.inputDispatched, receipt.inputDispatched].filter(value => typeof value === 'boolean');
  const dispatchConflict = new Set(actionClaims).size > 1 || new Set(inputClaims).size > 1
    || actionClaims.includes(false) && inputClaims.includes(true);
  const actionDispatched = dispatchConflict ? null : actionClaims[0] ?? null;
  const inputDispatched = dispatchConflict ? null : inputClaims[0] ?? null;
  // Delivery of a durable UNKNOWN credential receipt succeeded, but the external effect is unresolved.
  const unknownAuthentication = !call.namespace && call.name === 'relay_credentials' && action === 'authenticate'
    && result?.success === true && receipt.outcome === 'unknown' && receipt.submissionRequested === null
    && receipt.authenticated === false && typeof args.requestId === 'string' && receipt.requestId === args.requestId
    && receipt.credentialId === args.credentialId && receipt.revision === args.revision && receipt.origin === args.origin;
  const success = result?.success !== false && !unknownAuthentication;
  const code = unknownAuthentication ? 'BROWSER_CREDENTIAL_AUTH_UNCONFIRMED'
    : String(result?.code || receipt.code || '').slice(0, 120);
  // Only these fixed host guards establish the pre-pointer boundary.
  // Generic errors and bare/page-supplied flags are not replay authority.
  const noPointerInput = !call.namespace && call.name === 'relay_browser' && ['click', 'hover'].includes(action)
    && (['BROWSER_TARGET_COVERED', 'BROWSER_FRAME_IDENTITY_AMBIGUOUS'].includes(code)||
      ['BROWSER_REF_STALE','BROWSER_INPUT_DOCUMENT_CHANGED'].includes(code)&&receipt.pointerStage==='pre-pointer-identity')
    && result?.code === code && receipt.code === code
    && receipt.inputDispatched === false && inputDispatched === false && actionDispatched !== true;
  const commandExecution=readWorkspaceCommandOutcome(call,result);
  // The native select guard rejects a non-SELECT control or unavailable
  // option before writing the value or dispatching any form events. The
  // renderer strips dispatch flags from generic thrown errors. Preserve
  // this trusted input boundary without claiming the entire call had no effects.
  const noSelectInput = !call.namespace && call.name === 'relay_browser' && action === 'select'
    && ['BROWSER_ELEMENT_ACTION_FAILED','BROWSER_SELECT_NOT_NATIVE','BROWSER_SELECT_VALUE_UNAVAILABLE'].includes(code) && result?.code === code && receipt.code === code
    && receipt.inputDispatched === false && inputDispatched === false && actionDispatched !== true;
  const noKeyboardInput=!call.namespace&&call.name==='relay_browser'&&['fill','press'].includes(action)&&['BROWSER_INPUT_FOCUS_CHANGED','BROWSER_INPUT_SELECTION_FAILED','BROWSER_FIELD_READ_ONLY','BROWSER_FIELD_DISABLED','BROWSER_FIELD_NOT_EDITABLE','BROWSER_VALIDATION'].includes(code)&&result?.code===code&&receipt.code===code&&receipt.keyboardStage==='pre-key-input'&&receipt.inputDispatched===false&&inputDispatched===false&&actionDispatched!==true;
  const nativeBrowserFailure = !call.namespace && call.name === 'relay_browser'
    && result?.success === false && result.code === code && receipt.code === code;
  const noWheelInput = nativeBrowserFailure && browserWheelScroll(args) && args.browser === 'relay'
    && ['BROWSER_VALIDATION', 'BROWSER_INPUT_DOCUMENT_CHANGED'].includes(code)
    && result.wheelStage === 'pre-wheel-input' && receipt.wheelStage === 'pre-wheel-input'
    && result.inputDispatched === false && receipt.inputDispatched === false && !dispatchConflict
    && actionDispatched !== true && result.documentStage !== 'post-wheel-input' && receipt.documentStage !== 'post-wheel-input';
  // A freshly created tab can fail before reaching any document. Only matching
  // native structured facts establish this boundary; prose, existing-page
  // navigation and absent or conflicting evidence remain unresolved.
  const initialNavigationError = receipt.navigationErrorCode === 'ERR_NAME_NOT_RESOLVED'
    ? {stage:'resolve', number:-105} : receipt.navigationErrorCode === 'ERR_CONNECTION_REFUSED'
      ? {stage:'connect', number:-102} : null;
  const settledFreshOpen = nativeBrowserFailure && action === 'open' && code === 'BROWSER_NAVIGATION_FAILED'
    && initialNavigationError && [
      ['actionDispatched', true], ['inputDispatched', false], ['navigationSource', 'fresh-open'],
      ['navigationStage', initialNavigationError.stage], ['navigationErrorCode', receipt.navigationErrorCode],
      ['navigationSettled', true], ['navigationRedirected', false], ['navigationCommitted', false],
    ].every(([key, value]) => result[key] === value && receipt[key] === value)
    && (result.navigationErrorNumber === undefined && receipt.navigationErrorNumber === undefined
      || result.navigationErrorNumber === initialNavigationError.number && receipt.navigationErrorNumber === initialNavigationError.number);
  const observedNoScroll = !call.namespace && call.name === 'relay_browser' && action === 'scroll'
    && result?.success === true && receipt.scrollOutcome?.moved === false
    && receipt.receipt?.scrollDiagnostic?.noMovement === true;
  const recovery = receipt.recovery;
  const page = recovery?.observation;
  const attachedPage = nativeBrowserFailure && typeof args.tabId === 'string' && page?.tabId === args.tabId
    && !recovery.navigationUnsettled && !page.navigationUnsettled && Array.isArray(page.frames) && page.frames.length > 0;
  const coveredTarget = attachedPage
    ? 'Inspect the attached observation for the covering control. Resolve it before selecting the target again if still needed. '
    : 'Take a fresh snapshot, inspect and resolve the covering control, then attempt the supported pointer action if still needed. ';
  let kind, guidance = '';
  if (success) {
    kind = observedNoScroll ? 'observed_no_effect' : passive ? 'observation' : 'tool_executed_unverified';
    if (observedNoScroll) guidance = 'The requested scroll did not move the observed container. This is not useful task progress. Use the returned scrollable controls to target the correct pane, or a wheel event at a verified point; inspect screenshot or recording frames if the page geometry is unclear. Do not repeat an identical no-effect scroll.';
  } else if (actionDispatched === false) {
    kind = 'recoverable_no_dispatch';
    const next = recovery?.nextCall;
    const observationStep = attachedPage ? ' Inspect the attached observation first.'
      : next && typeof next === 'object' ? ' The suggested recovery call is ' + JSON.stringify(next).slice(0, 600) + '.' : '';
    if (nativeBrowserFailure && receipt.actionDispatched === false && receipt.inputDispatched === false
        && hasBrowserArgumentCorrection(args, code, recovery)) {
      guidance = 'No input was dispatched. If the same intended action is still needed, keep its original input arguments, merge recovery.argumentPatch and submit the corrected call once. Observe again if the page changes.';
    } else if (noPointerInput && code === 'BROWSER_TARGET_COVERED') {
      guidance = 'No action was dispatched. ' + coveredTarget.trimEnd();
    } else if (/UNINSPECTED|UNCLASSIFIED|PRECONDITION|RECONCILE_REQUIRED|STALE/i.test(code)) {
      const refusal = typeof receipt.error === 'string' ? receipt.error : typeof receipt.error?.message === 'string'
        ? receipt.error.message : typeof receipt.message === 'string' ? receipt.message : '';
      guidance = 'The HOST refused the operation before dispatch (' + code + '). '
        + (refusal ? refusal.slice(0, 350) + ' ' : '')
        + 'Do not reinterpret a host error as a website CAPTCHA or bypass the refusal with coordinates or keyboard events. Observe the exact control or read the required history/state, satisfy the stated precondition, and then attempt a supported DIFFERENT next step.'
        + observationStep;
    } else {
      guidance = observationStep ? 'No action was dispatched.' + observationStep
        : 'The action was not dispatched. Reobserve the actual state, change the failed precondition or tool route, then try a supported next step.';
    }
  } else if (noWheelInput) {
    kind = 'recoverable_no_input';
    guidance = 'The browser rejected the wheel request before sending input. Tab preparation may have changed the page. Take a fresh screenshot, verify the document and viewport, and choose a point inside the intended scroll area.';
  } else if (noSelectInput) {
    kind = 'recoverable_no_input';
    guidance = 'The native select guard rejected the requested value before form input. Inspect the current control and its available options; use the native select only for a supported option, or the appropriate observed control for a custom dropdown. This does not prove the entire operation had no effects.';
  } else if(noKeyboardInput){
    kind='recoverable_no_input';
    guidance='The native field rejected input before trusted text dispatch. Reinspect its current type, disabled/read-only state and focus/selection before using the correct supported control. Prior focus or preparation may have changed the page; no external outcome is confirmed.';
  } else if (noPointerInput) {
    kind = 'recoverable_no_input';
    guidance = 'The requested pointer input was not dispatched. Preparation may already have scrolled or otherwise changed the page. '
      + (code === 'BROWSER_FRAME_IDENTITY_AMBIGUOUS'
        ? 'Take a fresh snapshot or screenshot, verify the embedded frame identity and intended control, then choose a supported pointer route if still needed. Do not guess between same-URL frames. '
        : code === 'BROWSER_TARGET_COVERED' ? coveredTarget
        : 'Use the returned fresh observation or reobserve the same page, choose the exact current control, and retry only if the requested click is still needed. ')
      + 'This is not proof that the whole operation had no effects.';
  } else if (nativeBrowserFailure && code === 'BROWSER_FIELD_VALUE_DIFFERENT' && observedFieldMismatch(args,result,receipt)) {
    kind = 'observed_field_value_different';
    guidance = 'The browser delivered the edit and observed a different value in the same control. Inspect its validation and available options. If it offers suggestions, choose the matching option and verify the resulting field. Change the input or method before trying again. This observation covers only this field and does not verify a submission or other external effect.';
  } else if(commandExecution?.status==='exited'&&commandExecution.exitCode!==0&&!dispatchConflict){
    // The command invocation is settled, unlike a missing or interrupted
    // delivery. This is not a claim that every possible side effect is absent.
    // Do not fabricate a new unresolved-execution hold from a nonzero status.
    // Existing unresolved effect receipts and operational guards still apply.
    kind='settled_command_failure';
    guidance='The native shell process returned exit code '+commandExecution.exitCode+'. Its execution receipt is complete, but command effects are NOT assessed. Inspect the actual stdout/stderr and correct the failure. Repeat a validation command when justified by the current task and changed evidence; check possible consequential effects before repeating an effectful command. No automatic retry or proof of effect absence is implied.';
  } else if (!call.namespace && ['relay_browser','blackice_browser_action','blackice_browser_read'].includes(call.name) && action === 'recording') {
    kind = 'recoverable_no_input';
    guidance = 'The recording operation failed without dispatching website input. Its local capture or storage state may still have changed. Inspect recording status before another capture control, preserve the original error, and use available page or recording evidence to assess the separate website action.';
  } else if (settledFreshOpen) {
    kind = 'recoverable_navigation_failure';
    guidance = 'The new tab was created and its initial navigation was attempted, then settled with '
      + receipt.navigationErrorCode + ' before a redirect, document commit or page input. Use the returned tab identity and native error to choose a corrected destination or another authorized route. This does not resolve any earlier unknown outcome or automatically repeat the navigation.';
  } else if (effectful) {
    kind = 'uncertain_external_effect';
    const prePointerCapture = !call.namespace && call.name === 'relay_browser' && ['click', 'hover'].includes(action)
      && code === 'BROWSER_CAPTURE_TIMEOUT' && result?.code === code && receipt.code === code
      && receipt.pointerStage === 'pre-pointer-capture';
    guidance = (prePointerCapture ? 'Frame capture timed out before pointer dispatch; preparation may have changed the page. The whole operation remains UNKNOWN. ' : '')
      + 'An external action may have taken effect. Do NOT replay it from this error. Inspect the destination and saved receipts read-only; if still unresolved record UNKNOWN. Continue any authorized step that does not depend on replaying this operation.';
  } else if (BLOCKER_CODES.test(code)) {
    kind = 'candidate_blocker';
    guidance = 'This capability reports unavailable or denied. Check whether an independently authorized alternate tool or path exists. Report a genuine blocker only for the affected operation after alternatives are assessed.';
  } else {
    kind = 'recoverable_read_friction';
    guidance = 'This observation failed, not the objective. Inspect the tool error and choose another evidence source or valid precondition; do not repeat an unchanged failing read.';
  }
  const canonicalArgs = Object.fromEntries(Object.entries(args).filter(([key]) => !['requestId', 'taskContext'].includes(key)).sort(([a], [b]) => a.localeCompare(b)));
  const excerpt = (result?.contentItems || []).filter(item => item?.type === 'inputText').map(item => String(item.text || '')).join('\n').slice(0, 1400);
  const observationDigest = observationResultDigest(call,args,result,kind);
  const branchDocumentDigest = observationDigest && call.name === 'relay_browser' && ['snapshot','read'].includes(action)
    && result.contentItems.length === 1 && (!args.tabId || args.tabId === receipt.tabId) ? goalBranchDocumentDigest(receipt) : null;
  const searchCoverage = searchCoverageOf(call,args,receipt,result?.success === true);
  const requestedDocumentBinding = !call.namespace && call.name === 'relay_browser' && ['fill', 'select'].includes(action)
    && code === 'BROWSER_INPUT_DOCUMENT_CHANGED' && !success && actionDispatched === false && args.ref
    ? browserFormDocumentBinding(args.tabId, args.expectedUrl, args.expectedDocumentId) : null;
  const staleReferenceRefusal = !call.namespace && call.name === 'relay_browser' && ['fill', 'select'].includes(action)
    && code === 'BROWSER_REF_STALE' && !success && actionDispatched === false;
  const requestedReferenceBinding = staleReferenceRefusal
    ? browserFormReferenceBinding(args.tabId, args.expectedUrl, args.expectedDocumentId, args.ref) : null;
  const requestedReferenceTarget = staleReferenceRefusal ? browserFormReferenceTarget(args.tabId, args.ref) : null;
  return {tool: call.name, action: action || null, kind, code: code || null,
    actionDispatched, ...(inputDispatched !== null ? {inputDispatched} : {}), scope: operationScope(call), signature: sha([call.name, canonicalArgs]),
    resultDigest: sha([success, code, excerpt]), ...(observationDigest ? {observationDigest} : {}),
    ...(branchDocumentDigest ? {branchDocumentDigest} : {}), success, guidance,
    ...(searchCoverage ? {searchCoverage} : {}), ...(requestedDocumentBinding ? {requestedDocumentBinding} : {}), ...(requestedReferenceBinding ? {requestedReferenceBinding} : {}), ...(requestedReferenceTarget ? {requestedReferenceTarget} : {}), ...(commandExecution?{commandExecution}:{})};
}

export function repeatedUnproductiveOperations(previous = [], current = []) {
  const earlier = new Set(previous.filter(row => row?.signature && row?.resultDigest && row.kind !== 'observation')
    .map(row => row.signature + ':' + row.resultDigest));
  // Older journals contain only a 1,400-character preview digest. It cannot
  // establish that a later field or paragraph in a successful read is unchanged.
  const observationKey = row => row?.kind === 'observation' && row.scope
    && /^[a-f0-9]{64}$/.test(row.observationDigest || '')
    ? row.scope + ':' + row.observationDigest : null;
  const observations = new Set(previous.map(observationKey).filter(Boolean));
  return current.filter(row => row?.kind === 'observation'
    ? observations.has(observationKey(row))
    : row?.signature && row?.resultDigest && earlier.has(row.signature + ':' + row.resultDigest))
    .map(row => ({tool: row.tool, action: row.action, kind: row.kind}));
}

export function assessGoalProgress(goal = {}, run = {}, searchObservedThisTurn, confirmedCommitKeys = [], nativeIntermediateKeys = []) {
  const report = run.goalProgress || null;
  const search = searchObservedThisTurn ?? assessSearchCoverage({retained:goal.searchProgress, watermarks:goal.searchWatermarks}, run.goalEvidence || []);
  const verifiedCommitKeys = [...new Set(confirmedCommitKeys)].filter(key=>typeof key==='string'&&/^[a-f0-9]{64}$/.test(key)&&!(goal.milestones||[]).includes(key));
  // Host-owned before/after field observations do not depend on an optional model report.
  const observedIntermediateKeys = [...new Set(Array.isArray(nativeIntermediateKeys) ? nativeIntermediateKeys : [])]
    .filter(key=>typeof key==='string'&&/^[a-f0-9]{64}$/.test(key)&&!(goal.milestones||[]).includes(key));
  const observedField = typeof report?.observedMilestone === 'string' && report.observedMilestone
    && !(goal.milestones || []).includes(report.observedMilestone) ? report.observedMilestone : null;
  const observed = verifiedCommitKeys[0] || observedIntermediateKeys[0] || observedField;
  // Agent-authored milestone strings and successful tool calls are not independent outcome evidence.
  // A wholly tool-free reasoning/writing turn may develop a new work product, but this is
  // provisional model-reported progress, not a destination-confirmed external effect.
  const reasoning = !run.goalEvidence?.length && Boolean(report?.evidence)
    && report.evidence !== goal.previousProgressEvidence;
  // A bound application-history file is already known. Repeated filename
  // scans for that same ledger can advance a filesystem cursor by thousands
  // of entries without making progress on any application or missing input.
  // Retain search watermarks for recovery, but do not credit these scans as
  // useful Goal progress. Other searches and real employer outcomes still count.
  const observedSearches = (run.goalEvidence || []).filter(row =>
    row?.tool === 'relay_find_files' && row.searchCoverage);
  const redundantBoundHistorySearch = Boolean(goal.applicationHistoryFile)
    && observedSearches.length > 0 && observedSearches.every(row =>
      /(?:application[-_ ]?history|goal[_-]?applications?)/i.test(row.searchCoverage.query || ''));
  const usefulSearchAdvance = search.advanced && !redundantBoundHistorySearch;
  const progress = verifiedCommitKeys.length>0 || observedIntermediateKeys.length>0
    || Boolean(report?.evidence && observedField) || usefulSearchAdvance;
  const repeated = repeatedUnproductiveOperations(goal.lastToolEvidence || [], run.goalEvidence || [])
    .filter(row => row.kind !== 'observation' || !progress);
  const newAction = (run.goalEvidence || []).some(row => row?.signature
    && !(goal.lastToolEvidence || []).some(old => old.signature === row.signature));
  const previousNext = String(goal.previousNextAction || '').trim().toLowerCase();
  const next = String(report?.nextAction || '').trim().toLowerCase();
  return {progress,
    provisionalReasoning: Boolean(reasoning),
    searchProgress: search.retained, searchWatermarks:search.watermarks, searchAdvanced: usefulSearchAdvance, searchPending:redundantBoundHistorySearch ? null : search.pending,
    progressKind: verifiedCommitKeys.length ? 'host_confirmed_commit' : observedIntermediateKeys.length || observedField ? 'host_observed_intermediate' : usefulSearchAdvance ? 'host_observed_search_coverage' : reasoning ? 'provisional_reasoning' : 'unverified',
    observedMilestone: observed, verifiedCommitKeys, observedIntermediateKeys, repeated, newAction,
    repeatedNextAction: Boolean(next && previousNext && next === previousNext)};
}
