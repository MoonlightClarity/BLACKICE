import {createHash} from 'node:crypto';

const digest = /^[a-f0-9]{64}$/;
const deliveries = new Set(['provider-request-accepted-not-provider-consumption','local-stream-write-not-provider-consumption']);
const supportTools = new Set(['relay_goal','relay_skills','relay_context_page']);
const reads = new Set(['read','snapshot']);
const methods = new Set(['click','fill','type','select','press','upload','scroll','drag']);
const unchanged = 'UNCHANGED_BROWSER_OBSERVATION';
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const structural = value => Array.isArray(value) ? value.map(structural)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key=>[key,structural(value[key])])) : value;
const without = (value,keys) => Object.fromEntries(Object.entries(value).filter(([key])=>!keys.includes(key)));

// A second digest for exact-destination branch comparisons. The regular capture digest keeps its tab,
// inventory and observation identity. Here only known native transport fields and control locators may vary.
export function goalBranchDocumentDigest(page) {
  if (!page || page.browser !== 'relay' || typeof page.tabId !== 'string' || !page.tabId ||
      typeof page.documentId !== 'string' || !page.documentId.startsWith(page.tabId + ':') ||
      !/^https?:\/\//i.test(page.url || '') || page.externalContext || page.partial || page.observationProjection ||
      page.frameErrors?.length || page.protectedContent || page.loading || page.error || page.navigationError ||
      page.navigationUnsettled || page.pendingInteraction || page.interactionSettling || page.frameCoverage ||
      !Array.isArray(page.frames) || page.frames.length !== 1) return null;
  const frame = page.frames[0];
  if (!frame || frame.url !== page.url || frame.parentFrame || frame.embeddingVisibility ||
      frame.truncated || frame.protectedContent || frame.error || !Array.isArray(frame.elements)) return null;
  const view = without(page,['tabId','documentId','observationReceipt','capturedAt','observedAt','tabs','frames','pageCleanup']);
  if (page.tabs !== undefined) {
    if (!Array.isArray(page.tabs)) return null;
    const matching = page.tabs.filter(tab=>tab?.tabId === page.tabId);
    if (matching.length !== 1 || matching[0].url !== page.url || matching[0].documentId !== page.documentId) return null;
    // Retain current-tab ownership/protection and all other properties. Other open tabs and local navigation
    // history do not describe this document's controls, values, text, validation, or access rights.
    view.currentTab = without(matching[0],['tabId','documentId','canGoBack','canGoForward']);
    if (view.currentTab.owner) view.currentTab.owner = without(view.currentTab.owner,['runId']);
  }
  if (page.pageCleanup) {
    const close = page.pageCleanup.closeCall;
    if (close?.tabId !== page.tabId || close.action !== 'close') return null;
    view.pageCleanup = {...page.pageCleanup,closeCall:without(close,['tabId'])};
  }
  const controls = new Map();
  for (const [index,el] of frame.elements.entries()) {
    if (!el || typeof el !== 'object') return null;
    if (typeof el.ref !== 'string') continue;
    if (controls.has(el.ref)) return null;
    controls.set(el.ref,index);
  }
  const observed = without(frame,['frame','frameId','documentId','capturedAt','observedAt']);
  observed.elements = frame.elements.map(el=>without(el,['ref']));
  const focused = frame.interactionContext?.focusedRef;
  if (typeof focused === 'string') {
    if (!controls.has(focused)) return null;
    observed.interactionContext = {...frame.interactionContext,focusedRef:controls.get(focused)};
  }
  return hash(structural({...view,frames:[observed]}));
}


// The producer creates sourcePage from the native browser document before clipping the delivered result.
// The public address omits its query; urlKey preserves exact query and fragment identity.
function sourceTarget(row) {
  const page = row.sourcePage;
  if (!page || !digest.test(page.urlKey) || !digest.test(row.resultTextSha256) ||
      page.resultTextSha256 !== row.resultTextSha256 || typeof page.address !== 'string' ||
      page.address.length > 2048) return null;
  let url;
  try { url = new URL(page.address); } catch { return null; }
  if (!['http:','https:'].includes(url.protocol) || url.username || url.password ||
      url.origin + url.pathname !== page.address) return null;

  return {address:page.address,urlKey:page.urlKey};
}

function pageState(row,evidence) {
  const target = sourceTarget(row);
  if (!target || typeof row.target !== 'string' || !row.target) return null;
  // A whole-observation digest removes volatile receipts/refs. Bind it to the delivered call,
  // its actual native result prefix and its node, never to a matching URL in an assistant report.
  const matching = evidence.filter(entry => entry.tool === row.tool && entry.action === row.action &&
    entry.kind === 'observation' && entry.success === true && entry.signature === row.operationKey &&
    digest.test(entry.observationDigest) && entry.at <= row.at && typeof entry.summary === 'string' &&
    entry.summary.length && row.text.startsWith(entry.summary));

  const states = new Set(matching.map(entry => entry.observationDigest));
  const comparable = new Set(matching.map(entry=>entry.branchDocumentDigest));
  if (comparable.size === 1 && digest.test(matching[0]?.branchDocumentDigest))
    return {target,state:matching[0].branchDocumentDigest,basis:'native-document',tab:row.target};
  const captured = states.size === 1;
  const basis = (captured ? 'capture:' : 'bytes:') + hash([row.target,row.action]);
  return {target,state:captured ? matching[0].observationDigest : row.resultTextSha256,basis,tab:row.target};
}

function refusal(row) {
  if (!methods.has(row.action) || row.success !== false) return false;
  if (row.code === 'BROWSER_FIELD_VALUE_DIFFERENT' && row.kind === 'observed_field_value_different') return true;
  return row.kind === 'recoverable_no_dispatch' && row.actionDispatched === false &&
    /^(?:BROWSER_[A-Z0-9_]{1,80}|GOAL_EFFECT_(?:UNRESOLVED|RECORDED_OCCURRED)|GOAL_REPLAN_REQUIRED)$/.test(row.code);
}

// Read the final continuous attempt on one observed document. Delivered Goal guards do not appear
// in goalEvidence because they refuse input before dispatch. Their toolContinuity row is the receipt.
function turnAttempt(run,nodeId) {
  let page = null, awaitingObservation = null, obstacle = null, attempts = 0, lastAt = null, readMethod = null, reset = false;
  const preparation = new Set();
  const rows = run.toolContinuity?.records;
  if (!Array.isArray(rows)) return null;
  for (const row of rows.slice(-24)) {
    if (row?.nodeId !== nodeId || row.runId !== run.id || row.taskId !== (run.taskId || run.id) ||
        row.namespace || row.source !== 'delivered-text' || !deliveries.has(row.delivery)) continue;
    if (row.tool !== 'relay_browser') {
      // An independently productive tool or an unresolved external call breaks browser-only continuity.
      // Goal checkpoints/reconciliation and skill/archive lookups do not prove the page changed.
      if (!supportTools.has(row.tool)) return null;
      continue;
    }
    if (row.action === 'tabs') continue;
    if (row.sensitiveContentOmitted || row.binaryItemsOmitted || row.binaryUrlsOmitted ||
        typeof row.at !== 'string' || !Number.isFinite(Date.parse(row.at))) return null;
    if (reads.has(row.action) && row.kind === 'observation' && row.success === true && typeof row.text === 'string') {
      const next = pageState(row,run.goalEvidence || []);
      const previous = awaitingObservation || page;
      awaitingObservation = null;
      if (!next || previous && (next.target.urlKey !== previous.target.urlKey || next.state !== previous.state)) {
        reset = true;
        obstacle = null;
        attempts = 0;
        preparation.clear();
      }
      page = next;
      readMethod = row.action;
      lastAt = row.at;
      continue;
    }
    if (page && row.target === page.tab && refusal(row)) {
      if (obstacle && (obstacle.code !== row.code || obstacle.method !== row.action)) {
        reset = true;
        attempts = 0;
      }
      obstacle = {code:row.code,method:row.action,operationKey:row.operationKey};
      attempts++;
      lastAt = row.at;
      continue;
    }
    // A successful local edit can be routine setup for the very same refused method. Count only
    // a later explicit refusal after another whole observation proved the document state unchanged.
    // Click, press, and upload can commit externally, even if the page looks unchanged.
    if (page && row.target === page.tab && ['fill','type','select','scroll'].includes(row.action) &&
        row.success === true && row.effectStatus !== 'UNKNOWN') {
      awaitingObservation = page;
      preparation.add(row.action);
      page = null;
      obstacle = null;
      attempts = 0;
      continue;
    }
    awaitingObservation = null;
    preparation.clear();
    page = null;
    obstacle = null;
    attempts = 0;
    reset = true;
  }
  if (!page || preparation.size && !obstacle) return null;
  const method = obstacle?.method || readMethod;
  return {target:page.target,state:page.state,basis:page.basis,operationKey:obstacle?.operationKey,methods:[...new Set([...preparation,method])],
    code:obstacle?.code || unchanged,attempts:obstacle ? attempts : 1,lastAt,reset};
}

/** Same-goal chronological history. Advisory evidence for work selection, never permission to replay or skip an action. */
export function goalBranchRecovery(runs,nodeId) {
  if (!Array.isArray(runs) || !runs.length || typeof nodeId !== 'string') return null;
  const latest = runs.at(-1);
  if (!latest?.goal?.id || !Number.isSafeInteger(latest.goal.generation)) return null;
  let streak = null;
  for (const run of runs.slice(-12)) {
    if (run?.settled !== true || run.goal?.id !== latest.goal.id || run.goal.generation !== latest.goal.generation ||
        (run.taskId || run.id) !== (latest.taskId || latest.id)) {
      streak = null;
      continue;
    }
    const turn = turnAttempt(run,nodeId);
    if (!turn) { streak = null; continue; }
    const samePage = !turn.reset && streak && streak.target.urlKey === turn.target.urlKey && streak.state === turn.state && streak.basis === turn.basis;
    if (samePage && turn.code === unchanged && streak.code !== unchanged) {
      // Rereading an unchanged page is neither a new unsuccessful input nor a fresh result.
      continue;
    }
    if (!samePage || streak.methods.join() !== turn.methods.join() || streak.code !== turn.code) {
      streak = {...turn,turns:0,attempts:0,firstRunId:run.id};
    }
    streak.operationKey = turn.operationKey;
    streak.turns++;
    streak.attempts += turn.attempts;
    streak.lastRunId = run.id;
    streak.lastAt = turn.lastAt;
  }
  if (!streak || streak.turns < 3) return null;
  const {target,turns,attempts,methods,code,firstRunId,lastRunId,lastAt} = streak;
  return {source:'host-observed-branch-recovery',authority:'none',target,stateDigest:streak.state,stateBasis:streak.basis,turns,attempts,methods,
    obstacle:{code,requiresReconciliation:code === 'GOAL_EFFECT_UNRESOLVED',
      ...(code === 'GOAL_EFFECT_UNRESOLVED' && digest.test(streak.operationKey) ? {operationKey:streak.operationKey} : {})},firstRunId,lastRunId,lastAt};
}


/** Classify host evidence for a previously issued choice of work. A visit or changed method is an
 * attempt at that choice; it does not complete an item or settle an external business effect. */
export function goalBranchAttemptOutcome(run,nodeId,assignment) {
  const outcome = (state,row,evidence) => ({state,runId:run?.id,
    ...(row?.callId ? {callId:row.callId}:{}),...(evidence ? {evidence}:{})});
  const original = assignment?.originalTarget;
  if (!run?.settled || !digest.test(original?.urlKey) || !Array.isArray(run.toolContinuity?.records))
    return outcome('unobserved');
  const decision = assignment.decision;
  let latest = outcome('unobserved'), currentTab = null;
  for (const row of run.toolContinuity.records) {
    if (row?.nodeId !== nodeId || row.runId !== run.id || row.taskId !== (run.taskId || run.id) ||
        row.namespace || row.source !== 'delivered-text' || !deliveries.has(row.delivery) ||
        row.sensitiveContentOmitted || row.binaryItemsOmitted || row.binaryUrlsOmitted) continue;
    if (row.tool === 'relay_goal' && row.action === 'reconcile' && row.success === true &&
        decision === 'reconcile-current-target' && digest.test(assignment.obstacle?.operationKey) &&
        !row.omittedChars && typeof row.text === 'string' &&
        createHash('sha256').update(row.text).digest('hex') === row.resultTextSha256) {
      let result;
      try { result = JSON.parse(row.text); } catch { continue; }
      if (result.replayed === false && result.receipt?.signature === assignment.obstacle.operationKey &&
          ['occurred','not_occurred'].includes(result.receipt?.resolution?.outcome))
        return outcome('changed',row,'recorded-reconciliation');
    }
    if (row.tool !== 'relay_browser') continue;
    if (['open','navigate','back','forward','reload','close'].includes(row.action)) currentTab = null;
    const observed = (reads.has(row.action) || ['open','navigate'].includes(row.action)) &&
      row.success === true && row.effectStatus !== 'UNKNOWN' && sourceTarget(row);
    if (observed) {
      if (decision === 'continue-recorded-item' && observed.urlKey === assignment.target?.urlKey)
        return outcome('attempted',row,'assigned-target-observed');
      if (decision === 'discover-independent-work' && observed.address !== original.address && observed.urlKey !== original.urlKey &&
          !assignment.earlierStalls?.some(stall=>stall.urlKey===observed.urlKey))
        return outcome('attempted',row,'different-destination-observed');
      currentTab = observed.urlKey === original.urlKey && row.action !== 'open' ? row.target : null;
      if (observed.urlKey !== original.urlKey) continue;
      latest = outcome('same-target',row,'original-target-observed');
      if (['change-method-on-current-target','reconcile-current-target'].includes(decision) &&
          reads.has(row.action) && typeof row.text === 'string') {
        const state = pageState(row,run.goalEvidence || []), basis = assignment.stateBasis || assignment.branch?.stateBasis;
        if (state && basis === state.basis && !basis.startsWith('bytes:') && digest.test(assignment.stateDigest) &&
            assignment.stateDigest !== state.state)
          return outcome('changed',row,'changed-observation');
      }
      continue;
    }
    if (decision === 'change-method-on-current-target' && currentTab && row.target === currentTab &&
        methods.has(row.action) && row.success === true && row.actionDispatched === true &&
        row.effectStatus !== 'UNKNOWN' && Array.isArray(assignment.methods) && !assignment.methods.includes(row.action))
      return outcome('changed',row,'different-method-dispatched');
  }
  return latest;
}
