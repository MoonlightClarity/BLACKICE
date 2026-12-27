import { nonblankTextPattern } from './tool-text-patterns.mjs';
import {applicationQueueHistory,confirmedApplicationItems,retainsApplicationTarget,noteApplicationPosting} from './goal-application-selection.mjs';
import {browserThreadRecoveryReceipt} from './goal-browser-thread-recovery.mjs';
import {noteGoalApplicationHistoryCheck,goalApplicationHistoryChecks} from './goal-thread-continuation.mjs';
import {applicationHistoryInstructions,checkGoalApplicationHistory,normalizeGoalHistoryFile} from './goal-application-history.mjs';
import {continuationQueue} from './continuation-queue.mjs';
import {readFile, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {normalizeGoalCompletionOptions, goalCompletionChecklist, validateGoalCompletionReport, goalCompletionInstructions} from './goal-completion-policy.mjs';
import {normalizeBrowserFillRequest} from './browser-operation-arguments.mjs';
import {browserFormFields} from './task-external-context.mjs';
import {createHash, randomUUID} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {collectionObjective,goalWorkItemsSchema,updateGoalWorkItems,readGoalWorkItem,selectionForAssignment,nextWorkAssignment,boundWorkAssignment,workItemsForTarget,goalWorkLedger,requiredGoalWorkRemaining,requestedGoalOutcomeCount,reportedGoalOutcomeCount,explicitGoalScope,seedExplicitGoalScope} from './goal-work-items.mjs';
import {observeGoalTargets,mergeGoalObservedTargets,goalObservedTargetView} from './goal-observed-targets.mjs';
import {goalBranchRecovery,goalBranchAttemptOutcome} from './goal-branch-recovery.mjs';
import {goalSourceObservations, goalSourceStatusIndex, sourceHistoryForTabs, sourceStatusForPage,sourcePageFromBrowserResult} from './goal-source-observations.mjs';
import {asksOwner} from './goal-thread-continuation.mjs';
import {parseDeadlineInstant, resolveGoalDeadline, goalDeadlineDue, deadlineDisplay} from './goal-deadline.mjs';
import {observeGoalRoute,sameGoalRoute,mergeGoalRoutes,goalRecoveryData,goalLaterToolActivity} from './goal-work-context.mjs';
import {observeGoalToolOutcome, repeatedUnproductiveOperations, assessGoalProgress, detectNoProgressDispatchLoop, detectUnknownEffectReplay, inFlightEffectSignature, effectSignaturesForCall, assessSearchCoverage, browserFormDocumentBinding} from './goal-recovery-policy.mjs';

const ACTIVE_RUN = new Set(['queued', 'running', 'waiting']);
const ENABLED = new Set(['active', 'waiting']);
const RETRYABLE_PROVIDER_ERROR_CODES = new Set([
  'PROVIDER_RATE_LIMIT',
  'PROVIDER_SERVICE',
  'PROVIDER_NETWORK',
  'PROVIDER_TIMEOUT',
  'PROVIDER_IDLE_TIMEOUT',
  'PROVIDER_UNAVAILABLE',
  'PROVIDER_PROTOCOL',
  'PROVIDER_HTTP',
  'PROVIDER_ERROR',
  'CODEX_TURN_FAILED',
  'CODEX_TIMEOUT',
  'CODEX_RUN_TIMEOUT',
  'CODEX_DISCONNECTED',
  'CODEX_ERROR',
  'CODEX_SKILLS_UNAVAILABLE',
  'CODEX_RUNTIME_CHANGED_BUSY',
  'CODEX_RUNTIME_RETIRE_UNCONFIRMED',
  'ACCOUNT_ACP_RPC',
  'ACCOUNT_ACP_EXITED',
  'ACCOUNT_ACP_ERROR',
  'ACCOUNT_ACP_TIMEOUT',
  'ACCOUNT_ACP_PROTOCOL',
  'ACCOUNT_ACP_PIPE',
  'ACCOUNT_ACP_CLOSED',
  'ACCOUNT_ACP_START_FAILED',
  'ECONNRESET',
  'ECONNREFUSED',
  'EPIPE',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
]);
function isRetryableProviderFailure(failure) {
  const code = typeof failure?.errorCode === 'string' ? failure.errorCode
    : typeof failure?.code === 'string' ? failure.code : '';
  if (code) return RETRYABLE_PROVIDER_ERROR_CODES.has(code);
  const message = String(failure?.error || failure?.message || '');
  return /(?:stopped without a complete answer|ended without a complete answer|finished the turn without returning any response text|temporarily[_ -]?unavailable|service[_ -]?unavailable|bad[_ -]?gateway|gateway[_ -]?timeout|rate[_ -]?limit|too many requests|timed out|timeout|network|socket|fetch failed|econnreset|econnrefused|etimedout|epipe|codex is not connected|choosing its initial default model)/i.test(message);
}
const clone = value => structuredClone(value);
const fail = (message, code = 'GOAL_INVALID', status = 400) => Object.assign(new Error(message), {code, status});
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const timestamp = () => new Date().toISOString();
const rootOf = run => run.taskId || run.id;
const GOAL_TEXT_LIMIT = 50000;
const text = (value, label, max = GOAL_TEXT_LIMIT) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0'))
    throw fail(`${label} must contain 1 to ${max.toLocaleString('en-US')} characters.`);
  return value.trim();
};

const completionPolicyHash = goal => digest({objective:goal.objective,...normalizeGoalCompletionOptions(goal)});
function completionPolicyStatus(goal, candidate) {
  if (!candidate) return {allowed:false};
  try {
    const policy = normalizeGoalCompletionOptions(goal);
    if (policy.completionMode === 'manual')
      return {allowed:false,code:'GOAL_COMPLETION_MANUAL',reason:'This goal keeps working until stopped or a configured limit is reached.'};
    if (candidate.completionPolicyVersion === 1) {
      if (candidate.completionPolicyHash !== completionPolicyHash(goal))
        return {allowed:false,code:'GOAL_COMPLETION_CRITERIA_CHANGED',reason:'The completion settings changed after this report.'};
      validateGoalCompletionReport(goal,candidate);
      const remaining=requiredGoalWorkRemaining(goal.workItems,workBinding(goal,candidate.nodeId));
      if(remaining.length)return {allowed:false,code:'GOAL_REQUIRED_WORK_REMAINS',reason:'Recorded required work remains unresolved.',remainingCount:remaining.length};
      const requested=requestedGoalOutcomeCount(goal.objective);
      const reported=requested===null?null:reportedGoalOutcomeCount(goal.workItems,workBinding(goal,candidate.nodeId));
      if(requested!==null&&reported<requested)return {allowed:false,code:'GOAL_REQUESTED_OUTCOMES_REMAIN',reason:'The owner requested '+requested+' distinct outcomes; only '+reported+' are recorded as completed.',requested,reported,remainingCount:requested-reported};
      return {allowed:true};
    }
    // Terminal lifecycle guards preserve already-completed Goals. A pending
    // legacy claim still needs a fresh report bound to the current policy.
    return {allowed:false,
      code:policy.completionCriteria.length ? 'GOAL_COMPLETION_CRITERIA_REQUIRED' : 'GOAL_COMPLETION_SCOPE_REQUIRED',
      reason:'This pending report is not bound to the current completion policy. Submit a fresh completion report with '
        +(policy.completionCriteria.length ? 'evidence for the current saved criteria.' : 'a scope rationale explaining why the objective is complete.')
        +' Earlier evidence is preserved.'};
  } catch (error) {
    return {allowed:false,code:error.code || 'GOAL_COMPLETION_REPORT_INVALID',reason:error.message};
  }
}

const GOAL_CONTINUATION_LIMIT = GOAL_TEXT_LIMIT;
// The application history is advisory. It never blocks, delays or skips work.
const applicationHistoryAdvisory = 'Treat the application history as advisory: it may report a prior confirmed submission or a per-company count, but it never blocks, delays or skips an application. Decide a duplicate from recent postings, the site\'s own already-applied message, and one quick confirmation-email search, and prefer fresh employers over a company you already applied to.';

/**
 * The owner\'s stopping rule, restated on every continuation turn so a long
 * objective cannot quietly replace it with "stop at the end of the message".
 */
function goalDoneWhenContract(goal = {}) {
  const criteria = goal.completionCriteria || [];
  if (goal.completionMode === 'manual')
    return 'Done-when contract: this Goal keeps working until the user stops it, its deadline, or an existing runtime limit. The user—not the model—decides when to stop. Do not call relay_goal complete, do not hold or park for user return, and do not stop executing because a milestone feels satisfactory; execute new, substantive in-scope work every turn and report concrete progress.';
  if (criteria.length)
    return 'Done-when contract: finish only when the whole objective and all ' + criteria.length +
      ' saved completion criteria are met. The criteria text and their ids are in the Goal contract (relay_goal read); report evidence for every criterion when you call relay_goal complete.';
  return 'Done-when contract: finish only when the whole objective is achieved, and report a scopeRationale when you call relay_goal complete.';
}

/**
 * A valid objective can fill the continuation message by itself. The host
 * guidance that drives completion must never disappear because of that, so
 * the required paragraphs are reserved first and the objective is clipped
 * with a visible marker when the envelope cannot hold both. Goal instructions
 * and provenance-bearing recovery also travel separately.
 */
function goalContinuationMessage(objective, heading, guidance, required = []) {
  const requiredText = required.filter(Boolean);
  let remaining = GOAL_CONTINUATION_LIMIT - requiredText.reduce((total, paragraph) => total + paragraph.length + 2, 0);
  const fit = paragraph => {
    if (!paragraph || paragraph.length + 2 > remaining) return '';
    remaining -= paragraph.length + 2;
    return paragraph;
  };
  const head = fit(heading);
  let body = objective;
  if (objective.length + 2 > remaining) {
    // Never drop the required guidance silently: clip the objective and say so.
    const marker = shown => ' [objective clipped after ' + shown + ' of ' + objective.length +
      ' characters; the complete objective is carried in the Goal contract]';
    let shown = Math.max(0, remaining - 2 - marker(0).length);
    while (shown > 0 && shown + 2 + marker(shown).length > remaining) --shown;
    body = objective.slice(0, shown) + marker(shown);
  }
  remaining = Math.max(0, remaining - body.length - 2);
  return [head, body, ...guidance.map(fit), ...requiredText].filter(Boolean).join('\n\n');
}

const GOAL_REPORT_LIMIT = 6;

const workBinding = (goal,nodeId) => ({goalId:goal.id,nodeId,objective:goal.objective,generation:goal.generation,
  scope:goal.workScopeGeneration ? digest([completionPolicyHash(goal),goal.workScopeGeneration]) : completionPolicyHash(goal)});
function independentApplications(goal) {
  return Boolean(goal.applicationHistoryFile && !goal.applicationWorkOverride && collectionObjective(goal.objective) &&
    /\b(?:apply|applications?)\b/i.test(goal.objective) && !retainsApplicationTarget(goal.objective));
}
function selectionBinding(goal,nodeId,run,rows=goal.workItems) {
  const binding=workBinding(goal,nodeId);
  if(!independentApplications(goal))return binding;
  const saved=goal.applicationWorkHistory;
  const history=saved?.file===goal.applicationHistoryFile && saved.nodeId===nodeId && saved.generation===goal.generation && saved.scope===binding.scope ? saved:null;
  return {...binding,confirmedApplicationItems:confirmedApplicationItems(rows,binding,history,run?goalApplicationHistoryChecks(run,nodeId):[],run?.goalApplicationPostingBindings)};
}
const acceptedSteer = run => run.events?.some(event=>event.data?.type==='steer' && event.data.accepted!==false);
function branchSinceUserInput(history,nodeId) {
  const boundary = history.findLastIndex(run=>acceptedSteer(run) || (run.kind==='continuation' && run.goal?.automatic===false && !run.goalDispatch));
  return goalBranchRecovery(boundary<0?history:history.slice(boundary+1),nodeId);
}
const currentBranchHistory = (runs,rootId,goal,nodeId) => branchSinceUserInput(runs.filter(run=>run.settled===true &&
  rootOf(run)===rootId && run.goal?.id===goal.id && run.goal.generation===goal.generation),nodeId);

const goalReportIdentity = record => digest([record.milestone || null, record.summary, record.evidence]);
const goalProgressIdentity = record => digest([record.runId,record.at,record.summary,record.evidence,record.nextAction,record.milestone]);
const goalReportMatches = (row, rootId, goal) => row.conversationId === rootId && row.goalId === goal.id && row.generation === goal.generation;
function rememberGoalReport(rootId, goal, report) {
  if (!report.evidence) return goal.reportedCheckpoints;
  const identity = goalReportIdentity(report);
  const existing = (goal.reportedCheckpoints || []).filter(row => goalReportMatches(row, rootId, goal) && row.identity !== identity);
  const row = {conversationId:rootId,goalId:goal.id,generation:goal.generation,runId:report.runId,at:report.at,
    identity, status:'model-reported-unverified', milestone:report.milestone?.slice(0,200) || null,
    summary:report.summary.slice(0,600), evidence:report.evidence.slice(0,1000),
    truncated:report.summary.length>600||report.evidence.length>1000||(report.milestone?.length||0)>200};
  return [...existing,row].slice(-GOAL_REPORT_LIMIT);
}

function continuationRecovery(priorRun, receipts) {
  const evidence = priorRun?.goalEvidence || [];
  // The bounded per-turn journal describes an attempt. Only its durable
  // effect receipt can say whether that attempt was subsequently reconciled.
  const unmatched = evidence.filter(row => row.success === false && row.kind === 'uncertain_external_effect');
  let unresolved = false;
  for (let i = receipts.length - 1; i >= 0; --i) {
    const receipt = receipts[i];
    if (!['occurred', 'not_occurred'].includes(receipt.resolution?.outcome)) {
      unresolved = true;
      break;
    }
    if (!unmatched.length || receipt.runId && receipt.runId !== priorRun?.id) continue;
    // Old clients stamped the journal and the receipt separately during
    // the same synchronous observation. Match at most one occurrence per
    // receipt. An earlier resolution cannot cover a later failed attempt.
    const index = unmatched.findLastIndex(row => row.effectReceiptId ? row.effectReceiptId === receipt.id
      : row.signature && row.signature === receipt.signature && row.at &&
        (row.at === receipt.at || receipt.runId === priorRun?.id && row.at < receipt.at));
    if (index !== -1) unmatched.splice(index, 1);
  }
  unresolved ||= unmatched.length > 0;
  const succeeded = new Set();
  let failure;
  for (let i = evidence.length - 1; i >= 0; --i) {
    const row = evidence[i];
    if (row.success === true && row.signature) succeeded.add(row.signature);
    if (row.success !== false) continue;
    if (!failure && row.kind !== 'uncertain_external_effect' && !succeeded.has(row.signature)) failure = row;
  }
  const recovery = [];
  if (unresolved) recovery.push(
    'A previous operation may have taken effect. For an operation you might repeat, reconcile current destination/receipt read-only before ANY retry of that operation. Use relay_goal effects to find saved receipts and reconcile to record the outcome of a matched receipt. ' +
    'Preserve unknown outcomes. Continue feasible work under the original objective, including other steps in the same task that do not depend on the unknown result.'
  );
  if (failure) recovery.push(
    'An earlier ' + [failure.tool, failure.action].filter(Boolean).join(' ') + ' operation failed (' + [failure.code, failure.kind].filter(Boolean).join(', ') + '). ' +
    (failure.kind === 'recoverable_no_dispatch' ? 'Nothing was dispatched. Use the recorded recovery observation or change the tool precondition if this operation is still needed.'
      : 'Inspect the failure and its current state if this capability is still needed.')
  );
  return recovery;
}

const browserProgressByRun = new WeakMap();
const sourceHistoryByRun = new WeakMap();
const searchProgressByRun = new WeakMap();
const confirmedCommitsByRun = new WeakMap();

function pendingNativeForm(page, binding) {
  const fields = browserFormFields(page)?.filter(({field}) =>
    field.name && field.disabled === false && !field.hidden && !field.readOnly && !field.uploadOnly && (
      field.tag === 'input' && ['radio','checkbox'].includes(field.type) && field.checked === false && field.valueMissing === true ||
      field.required === true && field.populated === false && (field.tag === 'textarea' || field.tag === 'select' ||
        field.tag === 'input' && ['text','email','tel','url','number','date'].includes(field.type))));
  if (!fields?.length) return null;
  let pending = fields.filter(({field}) => field.formId || field.hasFormOwner === true);
  const sameFrameSubmit = !pending.length;
  if (sameFrameSubmit) {
    // Some embedded forms render native fields without an HTML form owner. A submit control
    // in the same frame identifies an opportunity to continue, not ownership of a field.
    const frames = new Set(page.frames.filter(frame => frame.elements?.some(el =>
      (el.tag === 'button' || el.tag === 'input') && el.type === 'submit' && el.disabled === false &&
      !el.hidden && !el.formId && !el.hasFormOwner)).map(frame => frame.frame));
    pending = fields.filter(({frame}) => frames.has(frame));
    if (!pending.length) return null;
  }
  // Rotating refs/receipts are not progress. A changed set of remaining fields is.
  const identity = pending.map(({frame,field}) => [sameFrameSubmit ? frame : field.formId,field.radioGroup,field.name,field.tag,field.type]);
  const key = digest([binding, identity]);
  return {key, binding, tabId:page.tabId, documentId:page.documentId, ...(sameFrameSubmit && {sameFrameSubmit:true}),
    refs:pending.slice(0, 3).map(({frame,field}) => ({frame,ref:field.ref,type:field.type || field.tag}))};
}

function observeGoalBrowserState(run, args, result) {
  // Use the same supported input aliases as native dispatch without rewriting the source call.
  args = normalizeBrowserFillRequest(args);
  if (!args || !['open', 'navigate', 'snapshot', 'screenshot', 'read', 'fill', 'select', 'click', 'press', 'upload', 'scroll', 'recording'].includes(args.action)) return;
  let page;
  try {
    page = JSON.parse(result.contentItems?.find(item => item.type === 'inputText')?.text);
    if (result.success === false && result.code === 'BROWSER_REF_STALE' && page.actionDispatched === false)
      page = page.recovery?.observation;
    else if (result.success !== true) return;
  } catch { return; }
  if (args.action === 'recording') {
    const tabId = page?.recording?.tabId;
    if (result.success === true && typeof tabId === 'string' && tabId &&
        page.action === 'recording' && page.operation === args.operation &&
        (args.operation === 'status' || args.operation === 'start' && args.tabId === tabId))
      return {recordingTabId:tabId};
    return null;
  }
  const nativeBinding = page?.browser === 'relay' && (!args.tabId || args.tabId === page.tabId) &&
    !page.protectedContent && !page.navigationUnsettled && !page.pendingInteraction &&
    browserFormDocumentBinding(page.tabId, page.url, page.documentId);
  if (args.action === 'screenshot') return nativeBinding ? {formScreenshotBinding:nativeBinding} : null;
  if (!page?.tabId || !Array.isArray(page.frames) || page.protectedContent) return;
  let state = browserProgressByRun.get(run);
  if (!state) browserProgressByRun.set(run, state = {pages: new Map(), advances: []});
  const previous = state.pages.get(page.tabId);
  const controls = page.frames.flatMap(frame => (frame.elements || []).map(element => ({...element, frameUrl: frame.url})));
  const target = controls.find(control => control.ref === args.ref);
  const before = previous?.controls.find(control => control.ref === args.ref);
  const value = args.action === 'fill' ? args.text : args.value;
  if (['fill', 'select'].includes(args.action) && result.success === true && previous?.url === page.url
    && previous.documentId === page.documentId && before && target && before.frameUrl === target.frameUrl
    && before.name === target.name && before.tag === target.tag && before.type === target.type
    && typeof before.value === 'string' && typeof value === 'string' && value.trim()
    && target.value === value && before.value !== value && target.name && target.type !== 'password') {
    const key = digest(['browser-field', page.url, target.frameUrl, target.name, target.tag, target.type, value]);
    state.advances = [...state.advances, {key, name: target.name, value}].slice(-32);
    state.lastAdvanceAt = Date.now();
  }
  const binding = browserFormDocumentBinding(page.tabId, page.url, page.documentId);
  const snapshot = binding && args.action === 'snapshot' && args.tabId === page.tabId && result.success === true
    ? {binding, at: Date.now(), refs: new Set(controls.map(control => control.ref))}
    : binding && previous?.snapshot?.binding === binding ? previous.snapshot : null;
  state.pages.set(page.tabId, {url: page.url, documentId: page.documentId, controls, snapshot, nativeBinding});
  if (nativeBinding && result.success === true && page.observationReceipt) {
    const pendingForm = pendingNativeForm(page, nativeBinding);
    if (pendingForm) return {pendingForm};
  }
}
/** The goal is conversation metadata, not another task/plan/operation store. */
const GOAL_PROVIDER_FAILURE_POLICIES = new Set(['retry', 'pause', 'fallback']);
function normalizeGoalStopOptions(value = {}) {
  const policy = value.providerFailurePolicy === undefined || value.providerFailurePolicy === null
    ? 'retry'
    : value.providerFailurePolicy;
  if (typeof policy !== 'string' || !GOAL_PROVIDER_FAILURE_POLICIES.has(policy))
    throw fail('Provider failure policy must be retry, pause, or fallback.');
  const rawLimit = value.providerFailureLimit;
  if (rawLimit !== undefined && rawLimit !== null && (!Number.isSafeInteger(rawLimit) || rawLimit < 1))
    throw fail('Provider failure limit must be a positive whole number, or null.');
  const fallbackModel = value.fallbackModel === undefined || value.fallbackModel === null
    ? null
    : typeof value.fallbackModel === 'string' && value.fallbackModel.trim() && value.fallbackModel.trim().length <= 400
      ? value.fallbackModel.trim()
      : null;
  if (value.fallbackModel !== undefined && value.fallbackModel !== null && !fallbackModel)
    throw fail('Fallback model must be a nonempty model identifier, or null.');
  if (policy === 'fallback' && !fallbackModel)
    throw fail('Supply a fallbackModel when providerFailurePolicy is fallback.');
  const providerFailureLimit = rawLimit ?? (policy === 'retry' ? null : 3);
  const idleTurnLimit = value.idleTurnLimit ?? null;
  if (idleTurnLimit !== null && (!Number.isSafeInteger(idleTurnLimit) || idleTurnLimit < 1))
    throw fail('Idle turn limit must be a positive whole number, or null.');
  return {
    ...(policy !== 'retry' || Object.hasOwn(value, 'providerFailurePolicy') ? {providerFailurePolicy: policy} : {}),
    ...(providerFailureLimit !== null || Object.hasOwn(value, 'providerFailureLimit') ? {providerFailureLimit} : {}),
    ...(fallbackModel !== null || Object.hasOwn(value, 'fallbackModel') ? {fallbackModel} : {}),
    ...(idleTurnLimit !== null || Object.hasOwn(value, 'idleTurnLimit') ? {idleTurnLimit} : {}),
  };
}
export function validateGoalInput(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw fail('Enter an objective for goal mode.');
  if (Object.keys(value).some(key => !['objective', 'maxTurns', 'maxMinutes', 'deadlineAt', 'deadlineTimeZone', 'completionMode', 'completionCriteria', 'applicationHistoryFile', 'providerFailurePolicy', 'providerFailureLimit', 'fallbackModel', 'idleTurnLimit'].includes(key))) throw fail('Unknown goal option.');
  const objective = text(value.objective, 'Goal objective');
  const maxTurns = value.maxTurns ?? null, maxMinutes = value.maxMinutes ?? null;
  if (maxTurns !== null && (!Number.isSafeInteger(maxTurns) || maxTurns < 1)) throw fail('Goal turn limit must be a positive whole number, or null for unlimited.');
  if (maxMinutes !== null && (!Number.isFinite(maxMinutes) || maxMinutes <= 0)) throw fail('Goal time limit must be positive, or null for unlimited.');
  if (Object.hasOwn(value, 'deadlineAt') && value.deadlineAt !== null) parseDeadlineInstant(value.deadlineAt);
  if (Object.hasOwn(value, 'deadlineTimeZone') && (typeof value.deadlineTimeZone !== 'string' || !value.deadlineTimeZone.trim())) throw fail('Supply a nonempty deadline time zone.');
  return {objective, maxTurns, maxMinutes, ...normalizeGoalCompletionOptions(value), ...normalizeGoalStopOptions(value),
    ...(Object.hasOwn(value,'applicationHistoryFile') ? {applicationHistoryFile:normalizeGoalHistoryFile(value.applicationHistoryFile)} : {}), ...(Object.hasOwn(value, 'deadlineAt') ? {deadlineAt: value.deadlineAt} : {}),
    ...(Object.hasOwn(value, 'deadlineTimeZone') ? {deadlineTimeZone: value.deadlineTimeZone} : {})};
}

export const GOAL_TOOL = {
  type: 'function',
  name: 'relay_goal',
  description: "Goal Mode runs unattended in an autonomous multi-turn loop: the user stepped away and will not answer conversational follow-up questions between turns. Track this conversation's ongoing goal. read returns its current goalId, objective and status.\nprogress needs summary; include evidence and nextAction to record a concrete result and the next operation. workItems records per-target dispositions; read and progress expose the current workLedger. complete needs goalId, summary and evidence of the whole completed result and may include final workItems updates. Unresolved recorded required items prevent a completion claim; optional candidates do not. Address every saved completionChecklist item in criteriaEvidence; when no criteria are set, include scopeRationale explaining why the chosen scope is sufficient. An ongoing goal cannot be completed by the agent. Accepted completion takes effect only after this turn settles successfully.\nwait needs goalId, summary, evidence and either a future waitUntil or an observed running waitForRunId. effects lists action receipts; reconcile records whether a selected effect occurred, did not occur or remains unknown.\napplication_history checks exact ATS URLs in the designated read-only history file. This tool saves goal state and does not start another worker.",
  inputSchema: {type: 'object', additionalProperties: false, required: ['action'], properties: {
    action: {type: 'string', enum: ['read', 'progress', 'set_done_when', 'complete', 'wait', 'effects', 'reconcile', 'application_history']},
    criteria: {type: 'array', minItems: 1, maxItems: 32, items: {type: 'string', minLength: 1, maxLength: 20000}, description: 'On set_done_when, specific, observable, live-verifiable done-when criteria authored or refined by the agent when the owner left completionCriteria empty. In manual mode these are rolling batch milestones only and never permit completion.'},
    applicationHistoryFile: {type:'string',minLength:1,maxLength:4096,description:'On progress, bind the known absolute JSON or JSONL application history file for this goal. An existing binding can be changed or cleared in user goal settings.'},
    urls: {type:'array',minItems:1,maxItems:32,items:{type:'string',minLength:1,maxLength:2048},description:'On application_history, batch the exact ATS posting URLs from observed application frames to check the bound ledger before filling.'},
    workItems: goalWorkItemsSchema,
    observedTargetsCursor:{type:'string',maxLength:64,description:'On read, copy observedTargets.nextCursor to see further host-observed target identities. These observations do not establish eligibility or required work.'},
    workItemsCursor: {type:'string',maxLength:64,description:'On read, use the exact workLedger.nextCursor to read further saved work items. Omit for the current first page.'},
    workItemKey: {type:'string',minLength:1,maxLength:180,description:'On read, retrieve one exact saved work item and its disposition, including an item omitted from the compact selection.'},
    receiptId: {type: ['string','null'], maxLength: 100},
    signature: {type: 'string', maxLength: 64},
    observedAt: {type: 'string', maxLength: 100},
    expectedResolutionCount: {type: 'integer', minimum: 0},
    outcome: {type: 'string', enum: ['occurred','not_occurred','unknown']},
    retryReason: {type: 'string', maxLength: 2000, description: "For outcome:\"unknown\": why a deliberate repeat serves the user objective despite the unresolved effect. Records the reason without executing the repeat."},
    goalId: {type: 'string', maxLength: 100, description: 'Current goal.id from read; required for complete and wait.'},
    summary: {type: 'string', maxLength: 4000, description: 'Required for progress, complete and wait: what changed or why the goal is waiting.'},
    evidence: {type: 'string', maxLength: 12000, description: 'Observed result or check supporting this record. complete and wait require at least 20 characters; a milestone also requires evidence.'},
    scopeRationale: {type: 'string', maxLength: 4000, description: 'When completing a goal with no saved criteria, explain how the observed results and chosen scope cover the whole objective. Use progress if required work remains. This is an agent-authored judgment.'},
    criteriaEvidence: {type: 'array', maxItems: 32, description: 'For complete with saved criteria: one evidence entry for every current goal.completionChecklist item, using its exact id. Criteria supplement the whole objective.', items: {type:'object',additionalProperties:false,required:['criterionId','evidence'],properties:{
      criterionId:{type:'string',maxLength:100},evidence:{type:'string',minLength:1,maxLength:4000}
    }}},
    nextAction: {type: 'string', maxLength: 2000, description: 'Agent-proposed next operation toward the authorized user objective, including its destination or source when known; a revisable working step, not an added user requirement.'},
    milestone: {type: 'string', minLength: 1, maxLength: 1000, pattern: nonblankTextPattern, description: "Optional nonblank identifier for a reported goal-advancing change, accompanied by evidence. Omit when there is no milestone; a supplied value must contain 1 to 1,000 characters and no NUL. The result states whether the host independently observed it."},
    blockedBranch: {type: 'string', maxLength: 2000, description: 'Smallest deferred operation and its observed prerequisite, if one remains.'},
    waitUntil: {type: 'string', description: "Future retry/availability time in ISO 8601 format; use this or waitForRunId with action:\"wait\"."},
    waitForRunId: {type: 'string', maxLength: 100, description: "ID of an existing running BLACKICE execution other than the current turn."},
  }},
};

export class ConversationGoals {
  constructor({engine, conversations, autoStart = true, continuationDelayMs = 750, retryDelayMs = 30000, maxRetryDelayMs, now = Date.now, monotonicNow = () => performance.now(), deadlinePollMs = 1000, setTimer = setTimeout, clearTimer = clearTimeout}) {
    this.engine = engine; this.conversations = conversations; this.delay = continuationDelayMs; this.retryDelay = retryDelayMs;
    this.maxRetryDelay = maxRetryDelayMs ?? Math.min(300_000, Math.max(retryDelayMs, retryDelayMs * 10));
    this.now = now; this.monotonicNow = monotonicNow; this.deadlinePollMs = Math.max(50, Math.min(5000, deadlinePollMs));
    this.setTimer = setTimer; this.clearTimer = clearTimer; this.started = autoStart;
    this.chains = continuationQueue(engine); this.timers = new Map(); this.deadlineTimers = new Map(); this.deadlineMonotonic = new Map();
    this.queuedControls = new Map(); this.epochs = new Map(); this.userHolds = new Map(); this.errors = new Map(); this.pending = new Set(); this.closed = false;
  }
  // Kept beside the saved conversations but left out of profile backups, so a
  // restored backup can never start a Goal.
  restartFile() {
    return this.conversations.stateFile && path.join(path.dirname(this.conversations.stateFile), 'goal-restart.json');
  }
  async takeRestartRecord() {
    const file = this.restartFile();
    if (!file) return {};
    try {
      const text = await readFile(file, 'utf8');
      await rm(file, {force: true});
      return JSON.parse(text) || {};
    } catch { return {}; }
  }
  async init() {
    this.engine.goals = this;
    // Written by close() for the turns it was about to cut off. Good for one start.
    const restart = await this.takeRestartRecord();
    this.listener = event => {
      if (event.type === 'agent.event' && event.data?.type === 'steer' && event.data.accepted === true) {
        const run = this.engine.runs.get(event.runId);
        if (run?.goal && this.forRun(run)?.id === run.goal.id) {
          const rootId = rootOf(run);
          delete run.goalCompletion; this.invalidate(rootId);
          this.track(this.enqueue(rootId, async () => {
            const goal = this.raw(rootId);
            if (!goal || goal.id !== run.goal.id || !ENABLED.has(goal.status)) return;
            delete run.goalCompletion;
            await this.save(rootId, {...goal, generation: goal.generation + 1, status: 'active', waitUntil: null, waitForRunId: null,
              applicationWorkOverride:retainsApplicationTarget(event.data.text),explicitScope:[],workScopeGeneration:goal.generation+1,workAssignment:null,searchProgress: [], searchWatermarks: [], lastSettlementAssessment: null, lastProgressBasis: null,
              lastReason: 'A new user direction was accepted. Completion will be checked against it.'});
            this.engine.markRunDirty?.(run.id);
            await this.engine.persist();
          }), rootId);
        }
        return;
      }
      if (event.type !== 'run.updated' || !event.data?.id) return;
      const run = event.data, rootId = rootOf(run), goal = this.raw(rootId);
      if (!goal) {
        if (run.settled === true && this.conversations.states[rootId]?.goalCleanupPending)
          this.track(this.enqueue(rootId, () => this.cleanup(rootId)), rootId);
        return;
      }
      this.publish(rootId);
      if (run.settled === true) this.track(this.enqueue(rootId, () => this.settled(rootId, run)), rootId);
    };
    this.engine.on('event', this.listener);
    for (const [rootId, metadata] of Object.entries(this.conversations.states)) {
      let goal = metadata?.goal;
      // A completed Goal is terminal. Do not reclassify it because the clock
      // advanced after its settlement, or discard its completion receipts.
      if (goal?.status === 'completed') continue;
      if (goal && !Object.hasOwn(goal, 'deadlineAt')) {
        try {
          const at = Date.parse(goal.createdAt || goal.activatedAt);
          const resolved = resolveGoalDeadline({objective:goal.objective}, Number.isFinite(at) ? at : this.now());
          goal = await this.save(rootId, {...goal, ...resolved, deadlineParseError:null});
        } catch (reason) {
          const message=String(reason?.message||reason).slice(0,800);
          goal = await this.save(rootId, {...goal, ...(ENABLED.has(goal.status)?{generation:goal.generation+1,status:'paused',dispatch:null}:{}),
            deadlineParseError:{code:reason?.code||'GOAL_DEADLINE_INVALID',message},
            lastReason:'The saved deadline could not be resolved: '+message+'. Edit the deadline before resuming.'});
          continue;
        }
      }
      if (goal && this.deadlinePassed(rootId, goal)) {
        if (ENABLED.has(goal.status)) { await this.expireIfDue(rootId); continue; }
        // Keep paused/interrupted/blocked lifecycle and evidence intact.
        // Persist an observed expiry latch across clock rollback and restart.
        if (!goal.deadlineExpiredAt)
          goal = await this.save(rootId, {...goal,deadlineExpiredAt:new Date(this.now()).toISOString()});
      }
      if (goal?.status === 'paused' && goal.pauseRequest && !goal.pauseRequest.settled) {
        let target = this.engine.runs.get(goal.pauseRequest.runId);
        if (!target) {
          try { target = (await this.conversations.family(rootId)).runs.find(run => run.id === goal.pauseRequest.runId); } catch {}
        }
        if (target?.settled === true) await this.save(rootId, {...goal, pauseRequest: {...goal.pauseRequest, settled: true, settledAt: timestamp()}, lastSettledRunId: target.id});
        else await this.save(rootId, {...goal, pauseRequest: {...goal.pauseRequest, recoveryUnverified: true}, lastReason: 'The saved pause target cannot be verified as settled. Inspect its saved receipts before resuming; no effects were replayed.'});
        continue;
      }
      if (!goal || !ENABLED.has(goal.status)) continue;
      // Never replay a turn whose dispatch or external effects may have been
      // interrupted. Its existing run receipts remain the recovery authority.
      let family;
      try { family = await this.conversations.family(goal.currentRunId || rootId); } catch {}
      const latest = family?.runs.find(run => run.id === goal.currentRunId && run.goal?.id === goal.id);
      // An enabled Goal may be waiting for an ordinary turn in its conversation.
      if (!goal.currentRunId && !goal.dispatch) { this.schedule(rootId); continue; }
      const waitingRetryableFailure = Boolean(
        goal.status === 'waiting' && !goal.dispatch && latest && goal.lastSettledRunId === latest.id &&
        latest.settled === true && latest.status === 'failed' && isRetryableProviderFailure(latest)
      );
      if (latest && restart[rootId] === latest.id && !goal.dispatch && latest.settled === true &&
          ['cancelled', 'failed'].includes(latest.status)) {
        await this.save(rootId, {...goal, status: 'active', waitUntil: null, waitForRunId: null, lastSettledRunId: latest.id,
          lastReason: 'Continuing after BLACKICE restarted. Saved results are checked before any uncertain action is repeated.'});
        this.schedule(rootId);
        continue;
      }
      if (!waitingRetryableFailure && (!latest || goal.dispatch || latest.settled !== true || latest.status === 'failed' || latest.status === 'cancelled')) {
        await this.save(rootId, {...goal, status: 'interrupted', lastReason: 'BLACKICE stopped before this goal reached a clean turn boundary. Resume continues from saved receipts and checks uncertain effects first.', dispatch: null});
      } else {
        if (goal.lastSettledRunId !== latest.id) await this.settled(rootId, latest);
        else this.schedule(rootId);
      }
    }
    return this;
  }
  start() {
    if (this.closed) return;
    this.started = true;
    for (const [id, row] of Object.entries(this.conversations.states)) if (row.goal && ENABLED.has(row.goal.status)) this.schedule(id);
  }
  track(promise, rootId) {
    const observed = this.raw(rootId), generation = observed?.generation, goalId = observed?.id, epoch = this.epochs.get(rootId) || 0;
    const tracked = promise.catch(async error => {
      if (rootId) {
        await this.enqueue(rootId, async () => {
          const goal = this.raw(rootId);
          if (!goal || goal.id !== goalId || goal.generation !== generation || epoch !== (this.epochs.get(rootId) || 0)) return;
          this.invalidate(rootId);
          const reason = 'Goal continuation could not proceed: ' + error.message;
          try { await this.save(rootId, {...goal, status: 'blocked', lastReason: reason}); } catch {}
          this.errors.set(rootId, reason); this.publish(rootId);
        });
      }
      this.engine.emit('event', {type: 'goal.error', at: timestamp(), data: {conversationId: rootId || null, error: error.message, code: error.code || 'GOAL_CONTINUATION_FAILED'}});
    });
    this.pending.add(tracked);
    tracked.finally(() => this.pending.delete(tracked)).catch(() => {});
    return tracked;
  }
  enqueue(rootId, operation) {
    const promise = (this.chains.get(rootId) || Promise.resolve()).catch(() => {}).then(operation);
    this.chains.set(rootId, promise);
    promise.finally(() => { if (this.chains.get(rootId) === promise) this.chains.delete(rootId); }).catch(() => {});
    return promise;
  }
  raw(rootId) { return this.conversations.states[rootId]?.goal || null; }
  forRun(run) { return this.raw(rootOf(run)); }
  progressEvidence(rootId,goal) {
    const report=goal?.lastEvidence,run=this.engine.runs.get(goal?.currentRunId),annotation=run?.goalCheckpointActivity;
    if(!report||!run||rootOf(run)!==rootId||run.goal?.id!==goal.id
      ||annotation?.reportIdentity!==goalProgressIdentity(report))return report;
    const laterToolActivity=goalLaterToolActivity(annotation.activity);
    return laterToolActivity?{...report,laterToolActivity}:report;
  }
  recordToolActivity(run,call) {
    const goal=this.raw(rootOf(run)),report=goal?.lastEvidence;
    if(!report||run.goal?.id!==goal.id||goal.currentRunId!==run.id)return;
    const identity=goalProgressIdentity(report),previous=goalLaterToolActivity(
      run.goalCheckpointActivity?.reportIdentity===identity?run.goalCheckpointActivity.activity:report.laterToolActivity);
    let args;try{args=typeof call.arguments==='string'?JSON.parse(call.arguments):call.arguments;}catch{}
    const at=timestamp(),activity={source:'host-observed-tool-completion',
      count:Math.min(Number.MAX_SAFE_INTEGER,(previous?.count||0)+1),firstAt:previous?.firstAt||at,lastAt:at,
      lastRunId:run.id,lastTool:String(call.name).slice(0,160),lastAction:typeof args?.action==='string'?args.action.slice(0,100):null};
    run.goalCheckpointActivity={reportIdentity:identity,activity};
    if(run.goalProgress&&goalProgressIdentity(run.goalProgress)===identity)
      run.goalProgress={...run.goalProgress,laterToolActivity:activity};
    // Recording chronology must not add a Goal write or turn a successful
    // external effect into a persistence failure. The run's normal save owns it.
    this.engine.markRunDirty?.(run.id);
  }
  view(rootId) {
    const goal = this.raw(rootId); if (!goal) return null;
    let live;
    for (const run of this.engine.runs.values()) {
      if (rootOf(run) === rootId && run.goal?.id === goal.id && (ACTIVE_RUN.has(run.status) || run.settled === false)) {
        live = run;
        break;
      }
    }
    const {dispatch, reportedCheckpoints, routeHistory, workItems, workAssignment, workScopeGeneration, explicitScope, observedTargetInventory, applicationWorkHistory, applicationWorkOverride, ...visible} = goal;
    if (goal.lastEvidence) visible.lastEvidence = this.progressEvidence(rootId,goal);
    const publicGoal = clone(visible);
    if (publicGoal.pauseRequest) {
      const pausedRun = this.engine.runs.get(publicGoal.pauseRequest.runId);
      publicGoal.pauseRequest.settled = goal.pauseRequest.settled === true || pausedRun?.settled === true;
      publicGoal.pauseRequest.status = publicGoal.pauseRequest.settled ? 'paused' : goal.pauseRequest.recoveryUnverified ? 'unverified' : 'pausing';
      if (publicGoal.pauseRequest.settled && !goal.deadlineExpiredAt) publicGoal.lastReason = 'Paused. Saved work is retained. Resume checks uncertain effects before continuing; no completed checkpoint is implied.';
    }
    return {...publicGoal, ...normalizeGoalCompletionOptions(goal), completionChecklist:goalCompletionChecklist(goal), ...(this.errors.has(rootId) ? {status: 'blocked', lastReason: this.errors.get(rootId), error: this.errors.get(rootId)} : {}), conversationId: rootId, running: Boolean(live && live.status === 'running'), runStatus: live?.status || null,
      currentRunId: live?.id || goal.currentRunId || null, unlimited: goal.maxTurns === null && goal.maxMinutes === null};
  }
  modelRead(run,nodeId,workItemKey,workItemsCursor,observedTargetsCursor) {
    const rootId = rootOf(run), goal = this.view(rootId), bound = this.boundGoal(run);
    if (!goal || !bound) {
      if (workItemKey !== undefined||workItemsCursor!==undefined||observedTargetsCursor!==undefined) throw fail('The work item is outside the current Goal binding.','GOAL_CHANGED',409);
      return {goal};
    }
    const binding = selectionBinding(bound,nodeId,run), dispatch = run.goalDispatch;
    const current = !dispatch || dispatch.conversationId===rootId && dispatch.goalId===bound.id && dispatch.generation===bound.generation;
    if (!current && (workItemKey!==undefined||workItemsCursor!==undefined||observedTargetsCursor!==undefined)) throw fail('This work item read has a stale dispatch binding.','GOAL_CHANGED',409);
    const exact = workItemKey === undefined ? undefined : readGoalWorkItem(bound.workItems,workItemKey,binding);
    const selection = current && !acceptedSteer(run) && selectionForAssignment(bound.workItems,binding,this.boundSourceHistory(run,nodeId)?.branch,bound.workAssignment);
    // A progress report is a model claim, including when a host has observed
    // a named intermediate milestone. The record is data, not a user message.
    // Bind history to the actual source run as well as the saved row identity.
    const belongs = id => {
      const source = this.engine.runs.get(id);
      return Boolean(source && rootOf(source) === rootId && source.goal?.id === bound.id
        && source.goal.generation === bound.generation);
    };
    const checkpoint = goal.lastEvidence && belongs(goal.lastEvidence.runId) ? goal.lastEvidence : null;
    const identity = checkpoint && goalReportIdentity(checkpoint);
    const earlierCheckpoints = (bound.reportedCheckpoints || []).filter(row =>
      goalReportMatches(row, rootId, bound) && belongs(row.runId) && row.identity !== identity)
      .slice(-GOAL_REPORT_LIMIT)
      .map(({runId, at, status, milestone, summary, evidence, truncated}) =>
        ({source:'agent-progress-report', authority:'none', runId, at, status, milestone, summary, evidence, truncated}));
    const pending = run.goalCompletion;
    const deadlineClock = this.modelDeadlineClock(run);
    const workLedger=current&&bound.workItems?.length?goalWorkLedger(bound.workItems,binding,{after:workItemsCursor,openEnded:bound.completionMode==='manual'}):null;
    const outcomeTarget=current?requestedGoalOutcomeCount(bound.objective):null;
    const reportedOutcomes=outcomeTarget===null?null:reportedGoalOutcomeCount(bound.workItems,binding);
    const outcomeCount=outcomeTarget===null?null:{requested:outcomeTarget,reported:reportedOutcomes,remaining:Math.max(0,outcomeTarget-reportedOutcomes),authority:'owner-requested-count; agent-reported-outcomes-unverified'};
    if(workItemsCursor!==undefined&&!workLedger)throw fail('No saved work inventory for this cursor.','GOAL_WORK_LEDGER_CHANGED',409);
    const observedTargets=current?goalObservedTargetView(
      mergeGoalObservedTargets(bound.observedTargetInventory,run.goalObservedTargets,binding),bound.workItems,binding,{after:observedTargetsCursor}):null;
    return {goal,...(observedTargets?{observedTargets}:{}),...(workLedger?{workLedger}:{}),...(outcomeCount?{outcomeCount}:{}),...(deadlineClock?{deadlineClock}:{}),...(exact !== undefined ? {workItem:exact} : {}),...(selection ? {workSelection:selection} : {}),
      completionPending: pending?.goalId === bound.id && pending.generation === bound.generation, continuity:{
      source:'saved-goal-progress', authority:'none',
      conversationId:rootId, goalId:bound.id, generation:bound.generation,
      // The latest body is already present in the existing goal view. Refer
      // to it instead of returning it twice. This does not verify its claims.
      latestCheckpoint:checkpoint ? {source:'agent-progress-report', authority:'none',
        status:'model-reported-unverified', runId:checkpoint.runId, at:checkpoint.at,
        recordPath:'goal.lastEvidence'} : null,
      earlierCheckpoints
    }};
  }
  prepareSourceHistory(run, nodeId, historyRuns) {
    const binding = run.goalDispatch, rootId = rootOf(run), goal = this.raw(rootId);
    if (!goal || !binding || binding.conversationId !== rootId || binding.goalId !== goal.id || binding.generation !== goal.generation) return;
    const history = historyRuns.filter(prior => prior.settled === true && rootOf(prior) === rootId
      && prior.goal?.id === binding.goalId && Number.isSafeInteger(prior.goal.generation)
      && prior.goal.generation >= 1 && prior.goal.generation <= binding.generation);
    const currentHistory = history.filter(prior => prior.goal.generation === binding.generation);
    const observations = goalSourceObservations(currentHistory,nodeId);
    const branch = branchSinceUserInput(currentHistory,nodeId);
    // A pause/resume changes the dispatch generation. Earlier website acknowledgements
    // are still relevant to this same Goal, independently of its old instructions.
    const statuses = goalSourceStatusIndex(history, nodeId);
    if (observations.length || statuses.size || branch)
      sourceHistoryByRun.set(run, {rootId, nodeId, goalId:goal.id, generation:goal.generation, observations, statuses,branch});
  }
  boundSourceHistory(run, nodeId) {
    const saved = sourceHistoryByRun.get(run), goal = this.boundGoal(run);
    const binding = run.goalDispatch;
    if (!saved || saved.nodeId !== nodeId || !goal || !binding || binding.conversationId !== rootOf(run)
        || binding.goalId !== goal.id || binding.generation !== goal.generation
        || saved.rootId !== binding.conversationId || saved.goalId !== goal.id || saved.generation !== goal.generation) return null;
    return saved;
  }
  sourceHistory(run, nodeId) {
    return this.boundSourceHistory(run,nodeId)?.observations || [];
  }
  recoveryContext(run, nodeId) {
    const bound=this.boundGoal(run);
    if(!bound)return null;
    const {goal,continuity,workSelection,workLedger,observedTargets}=this.modelRead(run,nodeId);
    const history = this.boundSourceHistory(run,nodeId);
    return goalRecoveryData(goal,continuity,mergeGoalRoutes(bound.routeHistory||[],[],bound),history?.observations,history?.statuses,workSelection,history?.branch,workLedger,observedTargets);
  }
  async resolve(id) {
    if (this.conversations.states[id]?.goal && (this.conversations.entries.has(id) || this.engine.runs.has(id))) return id;
    return (await this.conversations.family(id)).rootId;
  }
  async get(id) { return this.view(await this.resolve(id)); }
  async effectReceipts(id) {
    const rootId = await this.resolve(id);
    return clone(this.conversations.states[rootId]?.goalUnresolvedEffects || []);
  }
  async resolveEffect(id, value, sourceRun = null) {
    const rootId = await this.resolve(id);
    if (!value || typeof value !== 'object' || !/^[a-f0-9]{64}$/.test(value.signature || '') ||
        typeof value.observedAt !== 'string' || !Number.isSafeInteger(value.expectedResolutionCount) || value.expectedResolutionCount < 0 || !['occurred','not_occurred','unknown'].includes(value.outcome))
      throw fail('Supply the observed signature, timestamp and outcome.', 'GOAL_EFFECT_IDENTITY_REQUIRED');
    const evidence = text(value.evidence, 'Reconciliation evidence', 4000);
    const retryReason = sourceRun && value.outcome === 'unknown' && value.retryReason !== undefined
      ? text(value.retryReason, 'Reason for deliberate retry despite uncertainty', 2000) : null;
    return this.enqueue(rootId, async () => {
      if (sourceRun && (rootOf(sourceRun) !== rootId || !this.recoveryRunCurrent(sourceRun) || value.goalId !== this.raw(rootId)?.id))
        throw fail('The current goal changed. Read it before reconciling.', 'GOAL_CHANGED', 409);
      if ((this.inFlightGoalEffects?.get(rootId)?.size || 0) || (this.pendingUnresolvedEffects?.get(rootId) || []).length || [...this.engine.runs.values()].some(run => run !== sourceRun && rootOf(run) === rootId && (ACTIVE_RUN.has(run.status) || run.settled === false)))
        throw fail('Wait for active work and pending uncertainty to settle before reconciliation.', 'GOAL_EFFECT_ACTIVE', 409);
      const records = this.conversations.states[rootId]?.goalUnresolvedEffects || [];
      const index = records.findIndex(row => row.signature === value.signature && row.at === value.observedAt && (row.id || null) === (value.receiptId || null) && (row.resolutions || []).length === value.expectedResolutionCount && (!row.resolution || row.resolution.outcome === 'unknown'));
      if (index < 0) throw fail('The observed unresolved receipt changed or was already resolved. Inspect it again.', 'GOAL_EFFECT_STALE', 409);
      if (retryReason && (records[index].resolution?.deliberateRetry || (records[index].resolutions || []).some(row => row.deliberateRetry) || (records[index].retryAttempts || []).length))
        throw fail('This unknown receipt already had a deliberate retry authorization. It cannot be renewed. Inspect the destination for new outcome evidence or continue independent work.', 'GOAL_EFFECT_RETRY_USED', 409);
      const resolution = {outcome:value.outcome, evidence, at:timestamp(), source:sourceRun?'agent':'operator',
        ...(sourceRun?{runId:sourceRun.id}:{}), ...(retryReason?{retryReason, deliberateRetry:true}: {})};
      const updated = records.map((row,i) => i === index ? {...row, resolution, resolutions:[...(row.resolutions || []),resolution]} : row);
      await this.conversations.changeState(rootId, {goalUnresolvedEffects:updated});
      return {receipt:clone(updated[index]), replayed:false};
    });
  }
  publish(rootId) {
    const goal = this.view(rootId);
    this.engine.emit('event', {type: 'goal.updated', runId: goal?.currentRunId || null, at: timestamp(), data: {conversationId: rootId, goal}});
  }
  async save(rootId, value, extra = {}) {
    const previous = this.raw(rootId);
    if(value){
      const binding=workBinding(value,null);
      let inventory=value.observedTargetInventory;
      // Normal Goal checkpoints and settlement already persist the whole
      // state. Merge native run evidence here, not a new write per child.
      for(const id of new Set([previous?.currentRunId,value.currentRunId])){
        const run=this.engine.runs.get(id);
        if(run&&rootOf(run)===rootId&&run.goal?.id===value.id&&run.goalObservedTargets)
          inventory=mergeGoalObservedTargets(inventory,run.goalObservedTargets,binding);
      }
      if(inventory)value={...value,observedTargetInventory:mergeGoalObservedTargets(null,inventory,binding)};
    }
    const goal = value ? {...clone({...value,
      ...(value.lastEvidence?{lastEvidence:this.progressEvidence(rootId,value)}:{})}), revision: (previous?.revision || 0) + 1, updatedAt: timestamp()} : null;
    await this.conversations.changeState(rootId, {goal, ...extra});
    this.armDeadline(rootId, goal);
    this.publish(rootId); return goal;
  }
  deadlineFinishingRun(rootId, goal = this.raw(rootId)) {
    const run=goal?.finishCurrentRunId ? this.engine.runs.get(goal.finishCurrentRunId) : null;
    return run && rootOf(run)===rootId && run.goal?.id===goal.id && (ACTIVE_RUN.has(run.status)||run.settled===false) ? run : null;
  }
  // An observation of the same host clocks used for admission, not an
  // authorization lease. The host still rechecks every operation.
  modelDeadlineClock(run) {
    const rootId=rootOf(run),goal=this.boundGoal(run);
    if(!goal?.deadlineAt)return null;
    const now=this.now(),arm=this.deadlineMonotonic.get(rootId);
    const remaining=Math.min(Date.parse(goal.deadlineAt)-now,
      arm?.deadlineAt===goal.deadlineAt?arm.due-this.monotonicNow():Infinity);
    const expired=goalDeadlineDue(goal,now,remaining<=0);
    return {source:'host-clock',nowUtc:new Date(now).toISOString(),deadlineAt:goal.deadlineAt,
      state:expired?'expired':'open',remainingMs:expired?0:Math.max(0,Math.floor(remaining))};
  }
  deadlinePassed(rootId, goal = this.raw(rootId)) {
    const armed = this.deadlineMonotonic.get(rootId);
    const monotonicDue = Boolean(armed && armed.deadlineAt === goal?.deadlineAt && this.monotonicNow() >= armed.due);
    return goalDeadlineDue(goal, this.now(), monotonicDue);
  }
  armDeadline(rootId, goal = this.raw(rootId)) {
    if (this.deadlineTimers.has(rootId)) this.clearTimer(this.deadlineTimers.get(rootId));
    this.deadlineTimers.delete(rootId);
    if (this.closed || !this.started || !goal?.deadlineAt || goal.deadlineExpiredAt
      || (!ENABLED.has(goal.status) && !this.deadlineFinishingRun(rootId,goal))) return;
    let arm = this.deadlineMonotonic.get(rootId);
    if (!arm || arm.deadlineAt !== goal.deadlineAt) {
      arm = {deadlineAt:goal.deadlineAt, due:this.monotonicNow() + Math.max(0, Date.parse(goal.deadlineAt) - this.now())};
      this.deadlineMonotonic.set(rootId, arm);
    }
    const remaining = Math.min(Date.parse(goal.deadlineAt) - this.now(), arm.due - this.monotonicNow());
    const timer = this.setTimer(() => {
      this.deadlineTimers.delete(rootId);
      const current = this.raw(rootId);
      if (!current || (!ENABLED.has(current.status) && !this.deadlineFinishingRun(rootId,current))
        || current.deadlineAt !== arm.deadlineAt || this.closed) return;
      if (this.deadlinePassed(rootId,current)) this.track(this.enqueue(rootId, () => this.expireIfDue(rootId)), rootId);
      else this.armDeadline(rootId,current);
    }, Math.max(0, Math.min(this.deadlinePollMs, remaining)));
    timer?.unref?.(); this.deadlineTimers.set(rootId,timer);
  }
  async expireIfDue(rootId, {observedRun=null}={}) {
    const goal=this.raw(rootId);
    if(!goal || !this.deadlinePassed(rootId,goal))return false;
    if(!ENABLED.has(goal.status) && !this.deadlineFinishingRun(rootId,goal))
      return Boolean(goal.deadlineExpiredAt);
    // Persist boundary before abort. A late completion candidate is evidence
    // of attempted work, not certification that it finished before cutoff.
    const active=[...this.engine.runs.values()].find(run=>rootOf(run)===rootId&&run.goal?.id===goal.id&&(ACTIVE_RUN.has(run.status)||run.settled===false));
    const observed=observedRun||active, at=new Date(this.now()).toISOString();
    const late=observed?.goalCompletion?{lateCompletionEvidence:{...clone(observed.goalCompletion),runStatus:observed.status,runFinishedAt:observed.finishedAt||null,observedAt:at}}:{};
    this.invalidate(rootId);
    await this.save(rootId,{...goal,status:'paused',generation:goal.generation+1,dispatch:null,
      finishCurrentRunId:null,finishRecoveryBinding:null,deadlineExpiredAt:goal.deadlineExpiredAt||at,...late,
      ...(observed?.settled===true?{lastSettledRunId:observed.id}:{}),
      ...(active?{pauseRequest:{runId:active.id,at,mode:'deadline-interrupt-and-preserve'}}:{}),
      lastReason:'Goal deadline reached ('+goal.deadlineAt+'). Automatic work stopped; preserve actual effects and unknown receipts.'});
    if(active&&ACTIVE_RUN.has(active.status))this.engine.cancelRun(active.id);
    return true;
  }
  invalidate(rootId) {
    this.epochs.set(rootId, (this.epochs.get(rootId) || 0) + 1);
    if (this.timers.has(rootId)) this.clearTimer(this.timers.get(rootId));
    this.timers.delete(rootId);
  }
  holdForUserInput(id) {
    const source = this.engine.runs.get(id) || this.conversations.entries.get(id);
    const rootId = source ? this.conversations.entries.has(id) ? this.conversations.rootIdFor(source) : rootOf(source) : id;
    this.invalidate(rootId); this.userHolds.set(rootId, (this.userHolds.get(rootId) || 0) + 1);
    let released = false;
    return () => {
      if (released) return; released = true;
      const remaining = (this.userHolds.get(rootId) || 1) - 1;
      if (remaining > 0) this.userHolds.set(rootId, remaining); else this.userHolds.delete(rootId);
      this.schedule(rootId);
    };
  }
  create(objective) {
    const input = validateGoalInput(objective), deadline = resolveGoalDeadline(input, this.now()), at = timestamp();
    return {id: randomUUID(), generation: 1, revision: 0, ...input, completionCriteriaSource: input.completionCriteria.length ? 'owner' : null, explicitScope:input.completionMode==='objective'?explicitGoalScope(input.objective):[], ...deadline, deadlineExpiredAt:null, status: 'active', turns: 0, totalTurns: 0,
      createdAt: at, activatedAt: at, updatedAt: at, lastReason: 'Working toward the goal.', currentRunId: null,
      lastSettledRunId: null, repeatedFailures: 0, noProgressTurns: 0, noVerifiedMilestoneTurns: 0, completionEvidence: null, dispatch: null};
  }
  async control(id, body = {}) {
    const rootId = await this.resolve(id);
    const action = body.action || 'set';
    if (!['set', 'update', 'pause', 'pause_after_turn', 'resume', 'clear'].includes(action)) throw fail('Choose set, update, pause, pause_after_turn, resume, or clear.');
    if (body.requestId !== undefined && (typeof body.requestId !== 'string' || !/^[a-zA-Z0-9_.:-]{1,120}$/.test(body.requestId))) throw fail('Invalid goal request ID.');
    const requestHash = digest(Object.fromEntries(Object.entries(body).filter(([key]) => key !== 'requestId').sort(([a], [b]) => a.localeCompare(b))));
    // Yield a not-yet-claimed dispatch to queued controls during archive I/O.
    // Only a committed control may revoke an existing admission or its skills.
    const ticket = {};
    const knownRequest = body.requestId && this.conversations.states[rootId]?.goalControlReceipts?.some(row => row.requestId === body.requestId);
    if (!knownRequest) this.queuedControls.set(rootId, ticket);
    return this.enqueue(rootId, async () => {
      if (this.queuedControls.get(rootId) === ticket) this.queuedControls.delete(rootId);
      if (this.closed || this.engine.closed) throw fail('BLACKICE is closing.', 'GOAL_CLOSED', 503);
      const receipts = this.conversations.states[rootId]?.goalControlReceipts || [];
      const receipt = body.requestId && receipts.find(row => row.requestId === body.requestId);
      if (receipt) {
        if (receipt.requestHash !== requestHash) throw fail('This goal request ID was already used for different input.', 'GOAL_REQUEST_CONFLICT', 409);
        const goal = this.view(rootId); if (goal && ENABLED.has(goal.status)) this.schedule(rootId);
        return {goal, replayed: true, ...(receipt.runId && this.engine.runs.has(receipt.runId) ? {run: this.engine.getRun(receipt.runId)} : {})};
      }
      let goal = this.raw(rootId);
      // Progress/settlement receipts change revision but not the user's control intent.
      // Reconcile only an exact observed Pause/Resume target atomically in this queue.
      // Never retry mutations or infer a missing snapshot, and never rebase edits.
      const observed = body.expectedControl;
      const controlUnchanged = ['pause','resume'].includes(action) && goal && observed &&
        Number.isSafeInteger(body.expectedRevision) && body.expectedRevision < goal.revision &&
        typeof observed.goalId === 'string' && observed.goalId === goal.id &&
        Number.isSafeInteger(observed.generation) && observed.generation === goal.generation &&
        observed.status === goal.status && Object.hasOwn(observed, 'runId') &&
        observed.runId === (goal.currentRunId || null);
      if (body.expectedRevision !== undefined && body.expectedRevision !== (goal?.revision || 0) && !controlUnchanged)
        throw fail('The goal changed. Read its current revision and try again.', 'GOAL_REVISION_CONFLICT', 409);
      if (action !== 'set' && action !== 'clear' && !goal) throw fail('This conversation has no goal.', 'GOAL_NOT_FOUND', 404);
      if (Object.hasOwn(body,'applicationHistoryFile') && !['set','update'].includes(action))
        throw fail('Use set or update to change the application history file.');
      const liveTurn = ['pause','pause_after_turn'].includes(action)
        ? [...this.engine.runs.values()].find(run => rootOf(run) === rootId && goal && run.goal?.id === goal.id && (ACTIVE_RUN.has(run.status) || run.settled === false)) : null;
      const pauseRun = action === 'pause' ? liveTurn : null;
      if (body.pauseRunId !== undefined && pauseRun?.id !== body.pauseRunId) throw fail('The active turn changed. Refresh before pausing.', 'GOAL_PAUSE_TARGET', 409);
      if (action === 'set') goal = this.create({objective: body.objective, maxTurns: body.maxTurns, maxMinutes: body.maxMinutes,
        completionMode:body.completionMode,completionCriteria:body.completionCriteria,
        ...(Object.hasOwn(body,'providerFailurePolicy') ? {providerFailurePolicy:body.providerFailurePolicy} : {}),
        ...(Object.hasOwn(body,'providerFailureLimit') ? {providerFailureLimit:body.providerFailureLimit} : {}),
        ...(Object.hasOwn(body,'fallbackModel') ? {fallbackModel:body.fallbackModel} : {}),
        ...(Object.hasOwn(body,'idleTurnLimit') ? {idleTurnLimit:body.idleTurnLimit} : {}),
        ...(Object.hasOwn(body,'applicationHistoryFile') ? {applicationHistoryFile:body.applicationHistoryFile} : {}),
        ...(Object.hasOwn(body,'deadlineAt') ? {deadlineAt:body.deadlineAt} : {}),
        ...(Object.hasOwn(body,'deadlineTimeZone') ? {deadlineTimeZone:body.deadlineTimeZone} : {})});
      else if (action === 'update') {
        const input = validateGoalInput({objective: body.objective ?? goal.objective, maxTurns: body.maxTurns === undefined ? goal.maxTurns : body.maxTurns, maxMinutes: body.maxMinutes === undefined ? goal.maxMinutes : body.maxMinutes,
          completionMode:body.completionMode === undefined ? goal.completionMode : body.completionMode,
          ...(Object.hasOwn(body,'providerFailurePolicy') ? {providerFailurePolicy:body.providerFailurePolicy} : goal.providerFailurePolicy !== undefined ? {providerFailurePolicy:goal.providerFailurePolicy} : {}),
          ...(Object.hasOwn(body,'providerFailureLimit') ? {providerFailureLimit:body.providerFailureLimit} : goal.providerFailureLimit !== undefined ? {providerFailureLimit:goal.providerFailureLimit} : {}),
          ...(Object.hasOwn(body,'fallbackModel') ? {fallbackModel:body.fallbackModel} : goal.fallbackModel !== undefined ? {fallbackModel:goal.fallbackModel} : {}),
          ...(Object.hasOwn(body,'idleTurnLimit') ? {idleTurnLimit:body.idleTurnLimit} : goal.idleTurnLimit !== undefined ? {idleTurnLimit:goal.idleTurnLimit} : {}),
          ...(Object.hasOwn(body,'applicationHistoryFile') ? {applicationHistoryFile:body.applicationHistoryFile} : {}),
          completionCriteria:body.completionCriteria === undefined ? goal.completionCriteria : body.completionCriteria,
          ...(Object.hasOwn(body,'deadlineAt') ? {deadlineAt:body.deadlineAt} : {}),
          ...(Object.hasOwn(body,'deadlineTimeZone') ? {deadlineTimeZone:body.deadlineTimeZone} : {})});
        const deadline = resolveGoalDeadline(input,this.now(),goal);
        const deadlineEdited = Object.hasOwn(body,'deadlineAt') && (deadline.deadlineAt !== goal.deadlineAt ||
          deadline.deadlineTimeZone !== goal.deadlineTimeZone || deadline.deadlineSource !== goal.deadlineSource);
        goal = {...goal, ...input, ...deadline, deadlineParseError:null, deadlineExpiredAt:deadlineEdited ? null : goal.deadlineExpiredAt,
          ...(body.completionCriteria !== undefined ? {completionCriteriaSource: input.completionCriteria.length ? 'owner' : null} : {}),
          generation: goal.generation + 1, status: ENABLED.has(goal.status) ? 'active' : goal.status === 'completed' ? 'paused' : goal.status,
          dispatch: null, finishRecoveryBinding:null, waitUntil: null, waitForRunId: null, completionEvidence: null, completedAt: null, noProgressTurns: 0, noVerifiedMilestoneTurns: 0, consecutiveIdleTurns: 0, providerFailureCount: 0, activeFallbackModel: null,
          ...(input.objective !== goal.objective ? {applicationWorkOverride:false,workScopeGeneration:null,explicitScope:input.completionMode==='objective'?explicitGoalScope(input.objective):[],searchProgress: [], searchWatermarks: [], lastSettlementAssessment: null, lastProgressBasis: null} : {}),
          ...(input.objective===goal.objective&&input.completionMode!==goal.completionMode&&!goal.workScopeGeneration?
            {explicitScope:input.completionMode==='objective'?explicitGoalScope(input.objective):[]}:{}),
          lastReason: 'Goal updated. The next turn uses this objective and completion settings.'};
      } else if (action === 'pause' || action === 'pause_after_turn') {
        const finishCurrentRunId=action==='pause_after_turn'&&!goal.pauseRequest?.runId?(liveTurn?.id||null):null;
        // Pausing future admission is not revoking the admitted turn. Retain
        // its exact generation only for recovery/reporting, not scheduling.
        // Never bind an old turn to a newer objective or interrupted goal.
        const finishRecoveryBinding=finishCurrentRunId&&liveTurn&&this.recoveryRunCurrent(liveTurn)
          ?{runId:liveTurn.id,runGeneration:liveTurn.goal.generation,goalGeneration:goal.generation+1}:null;
        goal={...goal,generation:goal.generation+1,status:'paused',dispatch:null,finishCurrentRunId,finishRecoveryBinding,
          ...(pauseRun ? {pauseRequest: {runId: pauseRun.id, at: timestamp(), mode: 'interrupt-and-preserve'}} : {pauseRequest: goal.pauseRequest || null}),
          lastReason:action==='pause_after_turn'?'Automatic continuation paused. The current turn can finish.':pauseRun?'Pausing current execution. Saved work and uncertain effects are preserved; waiting for the current turn to settle.':'Paused by you.'};
      }
      else if (action === 'resume' && this.view(rootId)?.pauseRequest && this.view(rootId).pauseRequest.settled !== true) throw fail(this.view(rootId).pauseRequest.status === 'unverified' ? 'The saved pause target has no verified settlement. Inspect its saved receipts before resuming.' : 'Current execution is still pausing. Wait for its saved effects to settle before resuming.', 'GOAL_PAUSE_PENDING', 409);
      else if (action === 'resume') {
        if (goal.deadlineParseError) throw fail('The saved deadline could not be resolved. Edit it explicitly before resuming.','GOAL_DEADLINE_INVALID',409);
        if (this.deadlinePassed(rootId,goal)) {
          await this.expireIfDue(rootId);
          throw fail('This Goal has passed its immutable deadline. Explicitly edit the deadline before resuming.', 'GOAL_DEADLINE_EXPIRED', 409);
        }
        goal = {...goal, pauseRequest: null, finishCurrentRunId:null, finishRecoveryBinding:null, generation: goal.generation + 1, status: 'active', turns: 0, activatedAt: timestamp(), dispatch: null, waitUntil: null, waitForRunId: null, repeatedFailures: 0, providerFailureCount: 0, activeFallbackModel: null, noProgressTurns: 0, noVerifiedMilestoneTurns: 0, consecutiveIdleTurns: 0, completionEvidence: null, lastReason: 'Resuming the saved goal and conversation.'};
      }
      else if (action === 'clear') goal = null;
      const record = body.requestId ? {requestId: body.requestId, requestHash, action, at: timestamp(), ...(pauseRun ? {pauseRunId: pauseRun.id} : {})} : null;
      this.errors.delete(rootId);
      await this.save(rootId, goal, {...(record ? {goalControlReceipts: [...receipts, record].slice(-32)} : {}), ...(action === 'clear' ? {goalCleanupPending: true} : {})});
      this.invalidate(rootId);
      this.engine.autonomy?.invalidate(rootId);
      const autonomy=this.engine.autonomy,policy=autonomy?.raw(rootId);
      if(['set','update','resume'].includes(action)&&policy?.enabled&&policy.status==='idle'&&autonomy.scopeCurrent(rootId,policy))
        await autonomy.save(rootId,{...policy,status:'active',dispatch:null,lastReason:'Continuing the user-selected goal under saved autonomy policy.'});
      // Save the exact pause target before interruption. Replayed controls only read
      // their receipt and never interrupt another execution or replay external work.
      if (pauseRun && ACTIVE_RUN.has(pauseRun.status)) this.engine.cancelRun(pauseRun.id);
      if (action === 'clear') await this.cleanup(rootId);
      let run = null;
      if (goal && ENABLED.has(goal.status) && ['set', 'resume', 'update'].includes(action)) run = await this.dispatch(rootId, {execution: body});
      if (record && run) {
        const current = this.conversations.states[rootId].goalControlReceipts.map(row => row.requestId === record.requestId ? {...row, runId: run.id} : row);
        await this.conversations.changeState(rootId, {goalControlReceipts: current});
      }
      return {goal: this.view(rootId), ...(run ? {run} : {})};
    }).catch(error => { this.schedule(rootId); throw error; });
  }
  prepareRun(run) {
    if (run.goalRequest) run.goalInitialEpoch = this.epochs.get(rootOf(run)) || 0;
  }
  async admitRun(run) {
    const rootId = rootOf(run);
    return this.enqueue(rootId, async () => {
      let goal = this.raw(rootId);
      const createsInitialGoal = Boolean(run.goalRequest && run.goalInitialEpoch === (this.epochs.get(rootId) || 0));
      if (createsInitialGoal) goal = this.create(run.goalRequest);
      if (run.goalDispatch && (!goal || !ENABLED.has(goal.status) || this.userHolds.has(rootId) || run.goalDispatch.conversationId !== rootId || run.goalDispatch.goalId !== goal.id || run.goalDispatch.generation !== goal.generation || run.goalDispatch.epoch !== (this.epochs.get(rootId) || 0)))
        throw fail('A newer goal control or user message superseded this automatic continuation.', 'GOAL_DISPATCH_SUPERSEDED', 409);
      // Sharing a task ID permits conversation history, not execution authority.
      if ((!createsInitialGoal && !run.goalDispatch) || !goal || !ENABLED.has(goal.status)) return;
      if (this.deadlinePassed(rootId,goal)) {
        if (this.raw(rootId)?.id === goal.id) await this.expireIfDue(rootId);
        else await this.save(rootId,{...goal,status:'paused',generation:goal.generation+1,deadlineExpiredAt:new Date(this.now()).toISOString(),dispatch:null,lastReason:'Goal deadline reached before model admission.'});
        throw fail('Goal deadline reached before model admission.', 'GOAL_DEADLINE_EXPIRED', 409);
      }
      if (!run.goalDispatch) this.invalidate(rootId);
      run.goal = {id: goal.id, generation: goal.generation, objective: goal.objective, ...normalizeGoalCompletionOptions(goal),
        ...(Object.hasOwn(goal,'applicationHistoryFile') ? {applicationHistoryFile:goal.applicationHistoryFile} : {}), automatic: Boolean(run.goalDispatch)};
      const counted = goal.currentRunId !== run.id;
      goal = {...goal, status: 'active', currentRunId: run.id, dispatch: null, waitUntil: null, waitForRunId: null,
        turns: goal.turns + (counted ? 1 : 0), totalTurns: (goal.totalTurns || 0) + (counted ? 1 : 0), lastReason: 'Working toward the goal.'};
      // Native manual children may record a Goal without authorizing another turn.
      // Persist the existing pause-after-turn state before the first provider call.
      if(createsInitialGoal && run.nativeController && run.goalPauseAfterInitial === true)
        goal={...goal,status:'paused',finishCurrentRunId:run.id,finishRecoveryBinding:{runId:run.id,runGeneration:run.goal.generation,goalGeneration:goal.generation},lastReason:'Manual child turn only. Resume this saved Goal explicitly to continue.'};
      const scopeNode=run.workflow?.nodes?.find(item=>item.type==='agent'&&item.id===run.workflow?.planning?.coordinatorNodeId)||run.workflow?.nodes?.find(item=>item.type==='agent');
      if(scopeNode&&goal.completionMode==='objective'&&goal.explicitScope?.length&&!goal.workScopeGeneration){
        const binding={...workBinding(goal,scopeNode.id),at:timestamp(),runId:run.id};
        goal={...goal,workItems:seedExplicitGoalScope(goal.workItems,goal.explicitScope,binding)};
      }
      const saved=await this.save(rootId, goal);
      // The durable save is asynchronous: reject a boundary crossed inside it.
      if(this.deadlinePassed(rootId,saved)){
        await this.expireIfDue(rootId,{observedRun:run});
        throw fail('Goal deadline reached during admission; provider work was not started.','GOAL_DEADLINE_EXPIRED',409);
      }
    });
  }
  /** Synchronous last boundary immediately before any real provider turn. */
  assertProviderAdmission(run,{signal}={}) {
    this.engine.autonomy?.assertRunPolicy?.(run);
    if(signal?.aborted)throw Object.assign(fail('The parent execution was cancelled.','ABORT_ERR',409),{name:'AbortError',actionDispatched:false});
    if(!run?.goal)return;
    const rootId=rootOf(run),goal=this.raw(rootId);
    // This is a deadline/actual-cancellation gate, NOT a replacement for
    // Goal continuation scheduling. pause_after_turn permits the admitted
    // turn to finish; ordinary update advances generation for the NEXT turn.
    // Neither action silently revokes the current provider or its tools.
    if(run.settled===true||!ACTIVE_RUN.has(run.status))
      throw Object.assign(fail('The execution already stopped.','GOAL_RUN_STOPPED',409),{actionDispatched:false});
    const sameGoal=goal?.id===run.goal.id ? goal : null;
    if(sameGoal?.pauseRequest?.runId===run.id
      &&sameGoal.pauseRequest.mode==='interrupt-and-preserve'
      &&sameGoal.pauseRequest.settled!==true)
      throw Object.assign(fail('This Goal turn was explicitly interrupted.','GOAL_PAUSE_PENDING',409),{actionDispatched:false});
    if(sameGoal&&this.deadlinePassed(rootId,sameGoal)){
      this.track(this.enqueue(rootId,()=>this.expireIfDue(rootId,{observedRun:run})),rootId);
      throw Object.assign(fail('The absolute Goal deadline passed before provider admission.','GOAL_DEADLINE_EXPIRED',409),{actionDispatched:false});
    }
  }
  /** Capture this Goal's control epoch. Every optional same-thread turn must still match it. */
  formReviewCurrent(run, form) {
    if (!form || run.viability?.awaitingInput || run.browserSignIn?.status === 'awaiting-user') return false;
    let status;
    try { status = this.engine.browser?.status?.(); }
    catch (error) {
      this.engine.emit?.('event', {type:'goal.error', at:timestamp(), data:{conversationId:rootOf(run),
        code:error.code || 'BROWSER_STATUS_UNAVAILABLE', error:error.message}});
      return false;
    }
    const tab = status?.tabs?.find(tab => tab.tabId === form.tabId);
    if (status?.acceptingActions === false || tab?.loading || tab?.suspended || tab?.interactionSettling ||
        browserFormDocumentBinding(tab?.tabId, tab?.url, tab?.documentId) !== form.binding) return false;
    const unresolved = this.conversations.states[rootOf(run)]?.goalUnresolvedEffects || [];
    return !unresolved.some(row => row.tool === 'relay_browser' && (row.target === tab.tabId || row.target === tab.url) &&
      !['occurred','not_occurred'].includes(row.resolution?.outcome));
  }
  bindThreadContinuation(run) {
    if (!run?.goal) return null;
    const rootId = rootOf(run), epoch = this.epochs.get(rootId) || 0;
    const allowed = () => {
      const goal = this.boundGoal(run), state = this.conversations.states[rootId];
      if (!goal || !this.started || this.closed || this.engine.closed || goal.status !== 'active' ||
          goal.currentRunId !== run.id || goal.objective !== run.goal.objective || (goal.maxTurns ?? null) !== (run.goal.maxTurns ?? null) ||
          this.engine.runs.get(run.id) !== run || run.status !== 'running' || run.settled ||
          run.abortController?.signal?.aborted || run.goalCompletion || this.errors.has(rootId) ||
          this.userHolds.has(rootId) || this.queuedControls.has(rootId) ||
          (this.epochs.get(rootId) || 0) !== epoch || goal.finishCurrentRunId || goal.waitUntil || goal.waitForRunId ||
          state?.state === 'archived' || state?.state === 'deleted' || this.conversations.transitions?.has(rootId) ||
          this.deadlinePassed(rootId, goal) || this.engine.autonomy?.canContinueGoal(rootId) === false) return false;
      if (goal.maxMinutes != null && this.now() - Date.parse(goal.activatedAt) >= goal.maxMinutes * 60000) return false;
      if (this.pendingUnresolvedEffects?.get(rootId)?.length) return false;
      // Earlier identified operations remain subject to wrapTools' per-action replay guard.
      // A new uncertainty, or a legacy receipt without a usable binding, needs a durable handoff.
      const requiresHandoff = state?.goalUnresolvedEffects?.some(receipt =>
        !['occurred', 'not_occurred'].includes(receipt?.resolution?.outcome) &&
        (typeof receipt?.runId !== 'string' || !receipt.runId.trim() || receipt.runId === run.id ||
          receipt.kind !== 'uncertain_external_effect' || !/^[a-f0-9]{64}$/.test(receipt.signature || '')));
      if (requiresHandoff) return false;
      this.assertProviderAdmission(run);
      return true;
    };
    return allowed() ? allowed : null;
  }
  boundGoal(run) {
    const goal = this.forRun(run);
    return goal && run.goal?.id === goal.id && run.goal.generation === goal.generation ? goal : null;
  }
  skillObjectiveForDispatch(run) {
    const binding = run.goalDispatch, rootId = rootOf(run), goal = this.boundGoal(run);
    if (!binding || !goal || !this.recoveryRunCurrent(run) || goal.currentRunId !== run.id ||
        binding.conversationId !== rootId || binding.goalId !== goal.id || binding.generation !== goal.generation ||
        binding.epoch !== (this.epochs.get(rootId) || 0) || this.userHolds.has(rootId)) return null;
    return goal.objective;
  }
  finishingRecoveryGoal(run) {
    const rootId=rootOf(run),goal=this.raw(rootId),binding=goal?.finishRecoveryBinding;
    return goal?.status==='paused'&&!goal.pauseRequest&&goal.finishCurrentRunId===run.id&&goal.currentRunId===run.id
      &&binding?.runId===run.id&&binding.runGeneration===run.goal?.generation&&binding.goalGeneration===goal.generation
      &&run.goal?.id===goal.id&&run.goal.objective===goal.objective&&!this.deadlinePassed(rootId,goal)
      ?goal:null;
  }
  recoveryRunCurrent(run) {
    const goal = this.boundGoal(run);
    return Boolean((goal&&ENABLED.has(goal.status)&&!this.deadlinePassed(rootOf(run),goal)||this.finishingRecoveryGoal(run))
      && this.engine.runs.get(run.id) === run && ACTIVE_RUN.has(run.status) && run.settled !== true
      && !run.abortController?.signal?.aborted);
  }
  retainsResources(run) {
    const goal = this.forRun(run);
    return Boolean(goal && goal.status !== 'completed');
  }
  observeConfirmedCommit(run, proof) {
    // Only the durable native operation ledger supplies this evidence.
    const goal = this.boundGoal(run);
    if (!goal || !this.recoveryRunCurrent(run) || proof?.adapter !== 'relay_browser'
      || proof.effect !== 'commit' || typeof proof.effectKey !== 'string' || !proof.effectKey
      || typeof proof.operationId !== 'string' || !proof.operationId) return;
    const keys = confirmedCommitsByRun.get(run) || new Set();
    keys.add(digest(['confirmed-native-commit',proof.effectKey]));
    confirmedCommitsByRun.set(run,keys);
  }
  observeNativeTargets(run,nodeId,call,result){
    const goal=this.boundGoal(run)||this.finishingRecoveryGoal(run);
    if(!goal||run.settled||goal.currentRunId!==run.id||this.engine.runs.get(run.id)!==run||run.goal.objective!==goal.objective)return;
    try{
      const binding={...workBinding(goal,nodeId),runId:run.id,at:timestamp()};
      const rows=observeGoalTargets(call,result,binding);
      if(!rows.length)return;
      run.goalObservedTargets=mergeGoalObservedTargets(run.goalObservedTargets,rows,binding);
      this.engine.markRunDirty?.(run.id);
    }catch(error){
      // Observational indexing is not action admission or effect execution.
      // Keep the original returned operation intact and expose the defect.
      this.engine.emit?.('event',{type:'goal.error',runId:run.id,at:timestamp(),data:{conversationId:rootOf(run),code:'GOAL_OBSERVED_TARGET_INDEX_FAILED',error:'Native observation indexing failed. Original tool evidence remains available.'}});
    }
  }
  instructions(run) {
    const goal=this.forRun(run);
    if (!goal || run.goal?.id!==goal.id || !ENABLED.has(goal.status)) return '';
    const deadlineClock=this.modelDeadlineClock(run);
    const outcomeTarget=requestedGoalOutcomeCount(goal.objective);
    return '\n\nPERSISTENT CONVERSATION GOAL\n' +
      JSON.stringify({id:goal.id,objective:goal.objective,maxTurns:goal.maxTurns,
        deadlineAt:goal.deadlineAt,deadlineTimeZone:goal.deadlineTimeZone,
        ...(deadlineClock?{deadlineClock}:{}),...(outcomeTarget!==null?{requestedOutcomeCount:outcomeTarget}:{}),...normalizeGoalCompletionOptions(goal),completionChecklist:goalCompletionChecklist(goal)}) +
      '\nUNATTENDED GOAL MODE: The user is away and will not answer follow-up questions between turns—ending a turn only triggers the next automatic continuation (or stalls). Do not ask follow-up, confirmation, or preference questions; use your attached tools, skills, and saved context to resolve obstacles and keep executing within the objective.\n'+
      'Continue actual work across turns—a plan, read, or progress note is not the outcome. Use hard constraints and current evidence; Unknown counterparty preferences or missing wording are not new user exclusions. '+
      'Track multi-target work with workItems in progress (workLedger shows counts/keys; page via nextCursor; check observedTargets from read). For a finite owner list, mark each target required:true and finish the ready group before advancing; optional candidates do not block completion.\n'+
      'Reconcile uncertain external receipts before retrying; check error codes on pre-dispatch errors. On a genuinely blocked branch, preserve its state and continue independent work. Do not stop while authorized work remains; progress is nonterminal (batch ready actions with relay_batch). ' +
      (goal.completionMode === 'manual'
        ? 'Manual-stop Goal: keeps working until the user stops it, its deadline, or a configured turn limit. Never call relay_goal complete, never declare the work sufficient or park for user return; keep executing new substantive in-scope work every turn.\n'
        : 'Call relay_goal complete only when the full objective and completion policy are met.\n') +
      (outcomeTarget!==null ? 'Target outcome count: '+outcomeTarget+' (track each completed target in workItems; read shows remaining outcomeCount; complete only once verified and met).\n' : '') +
      (deadlineClock ? 'deadlineClock is host-authoritative at its timestamp; while state is open, keep working rather than assuming expiry.\n' : '') +
      (goal.completionMode==='objective'&&goal.explicitScope?.length&&!goal.workScopeGeneration?
        'The '+goal.explicitScope.length+' owner-supplied explicit list items are already seeded as required accounting identities in workLedger; match unique URLs by exact targetUrl (omit key) or copy saved keys (never invent ordinal keys), record dispositions together in progress/complete (up to 32 updates/call), and verify changed scope against previousDisposition.\n':'') +
      (goal.applicationHistoryFile ? applicationHistoryInstructions + '\n' + applicationHistoryAdvisory + '\n' : '') + goalCompletionInstructions(goal) + '\n';
  }
  wrapTools(run, nodeId, handler) {
    const execute = async (call, context) => {
      let goalAction=null;
      if(call.name===GOAL_TOOL.name)try{const args=typeof call.arguments==='string'?JSON.parse(call.arguments):call.arguments;goalAction=args?.action;}catch{}
      const readOnlyAtDeadline=call.name===GOAL_TOOL.name&&['read','effects','application_history'].includes(goalAction);
      if (!readOnlyAtDeadline && run.goal && this.raw(rootOf(run))?.id===run.goal.id && this.deadlinePassed(rootOf(run))) {
        this.track(this.enqueue(rootOf(run), () => this.expireIfDue(rootOf(run))),rootOf(run));
        return {success:false,code:'GOAL_DEADLINE_EXPIRED',actionDispatched:false,contentItems:[{type:'inputText',text:'Goal deadline passed. No new tool operation dispatched; saved effect receipts remain intact.'}]};
      }
      const recoveryRefusal = () => {
        if (call.name === GOAL_TOOL.name || !run.goal) return null;
        const rootId = rootOf(run);
        const receipts = this.conversations?.states?.[rootId]?.goalUnresolvedEffects || [];
        const permitsRetry = row => row.resolution?.outcome === 'not_occurred'
          || row.resolution?.outcome === 'unknown' && row.resolution?.deliberateRetry === true && row.resolution?.runId === run.id && !row.resolution?.retryUsedAt;
        const safe = new Set(receipts.filter(permitsRetry).map(row => row.signature));
        const blocking = receipts.filter(row => !permitsRetry(row));
        // A deliberate retry permit may refer to a legacy value-only fill
        // receipt while this turn uses the canonical text-only spelling.
        // Exempt both equivalent digests from old unproductive evidence only
        // when an actual permitted receipt exists and none of its equivalents
        // is still blocked. Do not grant permission from a tool-call alias.
        const equivalent = effectSignaturesForCall(call);
        if (equivalent.some(sig => receipts.some(row => row.signature === sig && permitsRetry(row)))
            && !equivalent.some(sig => blocking.some(row => row.signature === sig))) {
          for (const sig of equivalent) safe.add(sig);
        }
        for (const row of blocking) safe.delete(row.signature);
        const history = [...blocking,
          ...(this.pendingUnresolvedEffects?.get(rootId) || []),
          ...(this.raw(rootId)?.lastToolEvidence || []).filter(row => !safe.has(row.signature)),
          ...(run.goalEvidence || []).filter(row => !safe.has(row.signature))];
        const browserState = browserProgressByRun.get(run);
        let observedGeneration;
        if (!call.namespace && call.name === 'relay_browser') {
          let args;
          try { args = typeof call.arguments === 'string' ? JSON.parse(call.arguments) : call.arguments; } catch {}
          const page = browserState?.pages.get(args?.tabId);
          if (['fill', 'select'].includes(args?.action) && args.ref && page?.snapshot
            && (!Object.hasOwn(args, 'expectedUrl') || args.expectedUrl === page.url)
            && (!Object.hasOwn(args, 'expectedDocumentId') || args.expectedDocumentId === page.documentId)
            && page.snapshot.refs.has(args.ref) && page.controls.some(control => control.ref === args.ref)) {
            // Short ref-bound calls use the current host identity; optional
            // caller identity fields must still agree when supplied.
            observedGeneration = {...page.snapshot, url: page.url, documentId: page.documentId};
          }
        }
        return detectUnknownEffectReplay(history, call)
          || detectNoProgressDispatchLoop(history, call, {
            after: browserState?.lastAdvanceAt || 0, observedGeneration,
          });
      };
      const refusal = recoveryRefusal();
      if (refusal) return {success:false, code:refusal.code, actionDispatched:false,
          ...(refusal.reconcileIdentity ? {reconcileIdentity:refusal.reconcileIdentity} : {}),
          ...(refusal.code==='GOAL_EFFECT_UNRESOLVED' && refusal.reconcileIdentity ? {
            recovery:{nextCall:{name:'relay_goal',arguments:{action:'effects'}},replayOriginal:false},
          } : {}),
          contentItems:[{type:'inputText',text:'GOAL RECOVERY: ' + refusal.guidance}]};
      const rootId = rootOf(run), signature = run.goal ? inFlightEffectSignature(call) : null;
      let reservations;
      if (signature) {
        this.inFlightGoalEffects ||= new Map();
        reservations = this.inFlightGoalEffects.get(rootId) || new Set();
        if (reservations.has(signature)) return {success:false,code:'GOAL_EFFECT_IN_FLIGHT',actionDispatched:false,contentItems:[{type:'inputText',text:'An identical action is still in flight. Wait for its result and inspect it before deciding what to do next.'}]};
        reservations.add(signature); this.inFlightGoalEffects.set(rootId,reservations);
      }
      try {
      let result;
      try {
        let deliberateRetry = false;
        if (signature) await this.enqueue(rootId, async () => {
          // Reconciliation may have been persisting when the optimistic check ran.
          // Recheck authoritative evidence in the same queue that consumes the permit.
          const refusal = recoveryRefusal();
          if (refusal) throw Object.assign(fail(refusal.guidance,refusal.code,409),{actionDispatched:false});
          const records=this.conversations.states[rootId]?.goalUnresolvedEffects || [];
          const validSignatures = new Set(effectSignaturesForCall(call));
          const approved=row=>validSignatures.has(row.signature) && row.resolution?.outcome==='unknown' && row.resolution?.deliberateRetry===true && row.resolution.runId===run.id && !row.resolution.retryUsedAt;
          if(records.some(approved)) {
            if (!this.recoveryRunCurrent(run)) throw Object.assign(fail('The recovery turn or goal changed. Inspect current state before continuing.','GOAL_CHANGED',409),{actionDispatched:false});
            deliberateRetry = true;
            const usedAt=timestamp();
            try { await this.conversations.changeState(rootId,{goalUnresolvedEffects:records.map(row=>approved(row)?{...row,resolution:{...row.resolution,retryUsedAt:usedAt},retryAttempts:[...(row.retryAttempts||[]),{runId:run.id,at:usedAt}]}:row)}); }
            catch(error) { throw Object.assign(error,{actionDispatched:false}); }
          }
        });
        if (deliberateRetry && !this.recoveryRunCurrent(run)) throw Object.assign(fail('The recovery turn or goal changed before dispatch.','GOAL_CHANGED',409),{actionDispatched:false});
        if (run.goal && this.raw(rootId)?.id===run.goal.id && this.deadlinePassed(rootId)) {
          this.track(this.enqueue(rootId, () => this.expireIfDue(rootId)),rootId);
          throw Object.assign(fail('Goal deadline reached before tool dispatch.','GOAL_DEADLINE_EXPIRED',409),{actionDispatched:false});
        }
        if(context?.signal?.aborted)throw Object.assign(fail('Task stopped before tool dispatch.','ABORT_ERR',409),{name:'AbortError',actionDispatched:false});
        result = await handler(call, context);
      }
      catch (error) {
        if (!signature) throw error;
        result = {success:false,code:error?.code || 'GOAL_EFFECT_HANDLER_FAILED',
          ...(error?.actionDispatched === false ? {actionDispatched:false} : {}),
          contentItems:[{type:'inputText',text:String(error?.message || error)}]};
      }
      if (call.name !== GOAL_TOOL.name && run.goal) {
        let args; try { args = typeof call.arguments === 'string' ? JSON.parse(call.arguments) : call.arguments; } catch {}
        const excerpt = (result?.contentItems || []).filter(row => row.type === 'inputText').map(row => row.text).join('\n').slice(0, 1400);
        const observed = observeGoalToolOutcome(call, result);
        if (observed.tool === 'relay_find_files' || searchProgressByRun.has(run)) {
          // The display journal retains only the last 16 calls, not the whole cursor chain.
          const goal = this.boundGoal(run);
          const preceding = searchProgressByRun.get(run) ?? {retained:goal?.searchProgress, watermarks:goal?.searchWatermarks};
          searchProgressByRun.set(run,assessSearchCoverage(preceding,[observed]));
        }
        const earlier = run.goalEvidence || [];
        const bound=this.boundGoal(run);
        const route=bound?observeGoalRoute(call,args,result,{runId:run.id,goalId:bound.id,generation:bound.generation,at:timestamp()}):null;
        const priorRoutes=route?mergeGoalRoutes(bound.routeHistory||[],run.goalRouteEvidence||[],bound):[];
        const repeatedRoute=route&&priorRoutes.some(row=>sameGoalRoute(row,route));
        if(route)run.goalRouteEvidence=mergeGoalRoutes(run.goalRouteEvidence||[],[route],bound);
        const at = timestamp();
        const receiptId = observed.kind === 'uncertain_external_effect' ? randomUUID() : null;
        const formReview = !call.namespace && call.name === 'relay_browser' ? observeGoalBrowserState(run, args, result) : null;
        if(!call.namespace && call.name==='relay_browser')noteApplicationPosting(run,nodeId,result);
        const browserThreadRecovery=browserThreadRecoveryReceipt(call,args,result,observed,nodeId,browserProgressByRun.get(run)?.pages.get(args?.tabId));
        run.goalEvidence = [...earlier, {...observed, ...formReview, ...(browserThreadRecovery?{browserThreadRecovery}:{}), at, ...(receiptId ? {effectReceiptId:receiptId} : {}), summary: excerpt}].slice(-16);
        if (observed.kind === 'uncertain_external_effect') {
          const rootId = rootOf(run);
          const receipt = {id:receiptId, tool: observed.tool, action: observed.action, kind: observed.kind,
            code: observed.code, signature: observed.signature, actionDispatched: observed.actionDispatched, at, runId:run.id,
            target: String(args?.url || args?.path || args?.tabId || args?.target || '').slice(0, 500)};
          this.pendingUnresolvedEffects ||= new Map();
          const pending = this.pendingUnresolvedEffects.get(rootId) || [];
          if (!pending.some(row => row.signature === receipt.signature)) pending.push(receipt);
          this.pendingUnresolvedEffects.set(rootId, pending);
          await this.enqueue(rootId, async () => {
            const saved = this.conversations.states[rootId]?.goalUnresolvedEffects || [];
            if (!saved.some(row => row.signature === receipt.signature && !row.resolution))
              await this.conversations.changeState(rootId, {goalUnresolvedEffects: [...saved, receipt]});
            this.pendingUnresolvedEffects.set(rootId, (this.pendingUnresolvedEffects.get(rootId) || []).filter(row => row.signature !== receipt.signature));
          });
        }
        // The tool result can change the evidence for a pending completion report.
        const candidate = run.goalCompletion;
        delete run.goalCompletion;
        const currentGoal = candidate && this.boundGoal(run);
        if (currentGoal && currentGoal.id === candidate.goalId && currentGoal.generation === candidate.generation) {
          this.engine.markRunDirty?.(run.id);
          result = {...result, contentItems: [...(result.contentItems || []), {type: 'inputText', text: JSON.stringify({
            source: 'relay_goal', completionPending: false, reason: 'later_tool_result', goalId: currentGoal.id,
            guidance: 'This later tool result invalidated the pending completion report. Consider the latest results and any unresolved effects. If the whole objective is still satisfied, call relay_goal complete after all remaining tool work and then give the final answer.'
          })}]};
        }

        const previous = this.raw(rootOf(run))?.lastToolEvidence || [];
        const repeats = repeatedUnproductiveOperations([...previous, ...earlier], [observed]);
        const actionableRepeats = repeats.filter(row => row.kind !== 'observation' || bound?.noProgressTurns > 0);
        const repeatGuidance = actionableRepeats.length && (earlier.length || bound?.noProgressTurns)
          ? actionableRepeats.some(row => row.kind === 'observation')
            ? 'This read returned evidence already observed during this Goal. Use it as current-state evidence, then execute a useful next operation. If missing information or an unavailable precondition applies only to that branch, preserve its unfinished state and perform another feasible action within the full objective. Reobserve when changed state or uncertain-effect reconciliation requires it; repeated reads alone do not advance the work.'
            : 'The same operation returned the same unproductive result. Inspect what changed, choose a different supported operation or target condition, and do not claim progress from the repeated call.' : '';
        const routeGuidance=repeatedRoute?'This exact browser destination and landing route have already been observed within this Goal. Navigation is not proof of a new outcome. If the current page provides no changed evidence, pursue a different target or action instead of rediscovering the same lead. Continue a useful unfinished action or reconcile an uncertain effect when appropriate.':'';
        if (!call.namespace && call.name === 'relay_browser' && args?.action === 'tabs' && result?.success === true) {
          const matches = sourceHistoryForTabs(result, this.sourceHistory(run, nodeId));
          if (matches.length) result = {...result, contentItems:[...result.contentItems, {type:'inputText',
            text:JSON.stringify({source:'prior-goal-browser-observations', authority:'none', historical:true, matches})}]};
        }
        if (!call.namespace && call.name === 'relay_browser' && ['open','navigate','read','snapshot'].includes(args?.action)) {
          const statuses = this.boundSourceHistory(run,nodeId)?.statuses;
          const prior = statuses?.size && sourceStatusForPage(args.action,result,statuses);
          const work = bound?.workItems?.length ? workItemsForTarget(bound.workItems,sourcePageFromBrowserResult(args.action,result),workBinding(bound,nodeId)) : [];
          if (prior || work.length) result = {...result, contentItems:[...result.contentItems, {type:'inputText',
            text:JSON.stringify({source:prior?'prior-goal-website-status':'prior-goal-work-dispositions',authority:'none',historical:true,
              ...(work.length ? {workItems:work,workItemSource:'agent-work-item-report'} : {}),...(prior ? {observation:prior} : {}),
              guidance:!prior ? 'Saved work items were reported for this exact address; compare target, action, and current scope before reusing a disposition.' : 'This page previously displayed the quoted website status. Compare the earlier target and action with the current one' + (bound?.applicationHistoryFile ? ', including the requisition where applicable' : '') + '. Carry confirmed acknowledgements forward and continue other unfinished work unless the request calls for repeating it.'})}]};
        }
        if (observed.guidance || repeatGuidance || routeGuidance) return {...result, contentItems: [...(result.contentItems || []),
          {type: 'inputText', text: 'GOAL RECOVERY (' + observed.kind + '): ' + [observed.guidance, repeatGuidance,routeGuidance].filter(Boolean).join(' ')}]};
      }
      return result;
      } finally {
        if (signature) { reservations.delete(signature); if (!reservations.size) this.inFlightGoalEffects.delete(rootId); }
      }
    };
    return async (call,context) => {
      const result=await execute(call,context);
      if(call.name!==GOAL_TOOL.name&&run.goal)this.recordToolActivity(run,call);
      return result;
    };
  }
  async handle(run, nodeId, call) {
    const reply = value => ({success: true, contentItems: [{type: 'inputText', text: JSON.stringify(value)}]});
    try {
      const args = typeof call.arguments === 'string' ? JSON.parse(call.arguments) : call.arguments;
      if (!args || typeof args !== 'object' || !GOAL_TOOL.inputSchema.properties.action.enum.includes(args.action)) throw fail('Choose read, effects, application_history, reconcile, progress, complete, or wait.');
      const rootId = rootOf(run);
      if (Object.hasOwn(args,'applicationHistoryFile') && args.action !== 'progress' || Object.hasOwn(args,'urls') && args.action !== 'application_history')
        throw fail('Supply applicationHistoryFile on progress or urls on application_history.');
      if (args.action === 'application_history') {
        const goal = this.boundGoal(run) || this.finishingRecoveryGoal(run);
        if (!goal || goal.currentRunId !== run.id || args.goalId !== undefined && args.goalId !== goal.id)
          throw fail('This application history check requires the current Goal binding.', 'GOAL_CHANGED', 409);
        const result=await checkGoalApplicationHistory(goal.applicationHistoryFile,args.urls,{objective:goal.objective});
        noteGoalApplicationHistoryCheck(run,nodeId,result);
        return reply(result);
      }
      if (Object.hasOwn(args,'workItems') && !['progress','complete'].includes(args.action) ||
          (Object.hasOwn(args,'workItemKey')||Object.hasOwn(args,'workItemsCursor')||Object.hasOwn(args,'observedTargetsCursor')) && args.action !== 'read')
        throw fail('Supply workItems on progress or complete, and workItemKey, workItemsCursor or observedTargetsCursor on read.');
      if (args.action === 'read') {
        if ((args.workItemKey !== undefined||args.workItemsCursor!==undefined||args.observedTargetsCursor!==undefined) && args.goalId !== undefined && args.goalId !== this.boundGoal(run)?.id)
          throw fail('This exact item read is bound to a different Goal.','GOAL_CHANGED',409);
        return reply(this.modelRead(run,nodeId,args.workItemKey,args.workItemsCursor,args.observedTargetsCursor));
      }
      if (args.action === 'effects') {
        const receipts = (await this.effectReceipts(rootId)).map(row => {
          if (row.resolution && row.resolution.outcome !== 'unknown' ||
            !/^[a-f0-9]{64}$/.test(row.signature || '') || typeof row.at !== 'string') return row;
          const reconcileIdentity = {receiptId: row.id || null, signature: row.signature, observedAt: row.at,
            expectedResolutionCount: (row.resolutions || []).length};
          return {...row, reconcileIdentity};
        });
        return reply({receipts, guidance: 'For an unresolved receipt, copy its reconcileIdentity fields into reconcile. Also supply the current goalId from read, outcome, and destination evidence. Receipt identity does not prove an outcome.'});
      }
      if(this.deadlinePassed(rootId)){
         this.track(this.enqueue(rootId,()=>this.expireIfDue(rootId,{observedRun:run})),rootId);
         throw fail('Goal deadline passed; no model-authored Goal mutation is admitted.','GOAL_DEADLINE_EXPIRED',409);
       }
       if (args.action === 'reconcile') return reply(await this.resolveEffect(rootId,args,run));
      return await this.enqueue(rootId, async () => {
        const activeGoal=this.boundGoal(run);
        const finishing=args.action==='progress'&&this.recoveryRunCurrent(run)?this.finishingRecoveryGoal(run):null;
        const goal=finishing||activeGoal;
        if(goal&&this.deadlinePassed(rootId,goal)){
           await this.expireIfDue(rootId,{observedRun:run});
           throw fail('Goal deadline passed before recording a model claim.','GOAL_DEADLINE_EXPIRED',409);
         }
         // Progress is attached to the host-bound current generation. Omitted
        // model metadata must not discard an otherwise valid progress record.
        // Explicit identities and completion/wait transitions still require a match.
        const inferredProgress = (args.action === 'progress' || args.action === 'set_done_when') && args.goalId === undefined;
        if (!goal || (!inferredProgress && args.goalId !== goal.id) || (!finishing&&!ENABLED.has(goal.status))) throw fail('This goal changed or was paused. Read its current state; an old turn cannot complete a new goal.', 'GOAL_CHANGED', 409);
        if (args.action === 'set_done_when') {
          const ownerLocked = goal.completionCriteriaSource === 'owner' ||
            (goal.completionCriteriaSource === undefined && Array.isArray(goal.completionCriteria) && goal.completionCriteria.length > 0);
          if (ownerLocked)
            throw fail('Owner-supplied completion criteria are locked and cannot be overwritten by the agent. Work until every saved owner criterion is met.', 'GOAL_CRITERIA_OWNER_LOCKED', 409);
          if (!Array.isArray(args.criteria) || !args.criteria.length)
            throw fail('Provide 1 to 32 specific, observable, nonblank done-when criteria in criteria.', 'GOAL_COMPLETION_INVALID', 400);
          const { completionCriteria } = normalizeGoalCompletionOptions({ completionMode: goal.completionMode, completionCriteria: args.criteria });
          const updated = { ...goal, completionCriteria, completionCriteriaSource: 'agent' };
          await this.save(rootId, updated);
          const completionChecklist = goalCompletionChecklist(updated);
          return reply({
            saved: true,
            goalId: goal.id,
            completionMode: updated.completionMode,
            completionCriteriaSource: 'agent',
            completionChecklist,
            guidance: updated.completionMode === 'manual'
              ? 'Rolling done-when milestones saved. This Goal is in manual mode ("Keeps working until you stop it or a limit is reached"): completing these milestones NEVER ends the Goal and relay_goal complete remains forbidden. As soon as each batch is verified, call set_done_when with the next substantive milestone and keep executing.'
              : 'Observable done-when criteria saved. Verify every criterion with live observed evidence before calling relay_goal complete. You may refine these criteria with set_done_when as you learn more, without shrinking the user\'s objective.',
          });
        }
        let historyFile;
        if (Object.hasOwn(args,'applicationHistoryFile')) {
          if (!activeGoal || activeGoal.currentRunId !== run.id || typeof args.applicationHistoryFile !== 'string')
            throw fail('Bind an application history file from the current active Goal.', 'GOAL_CHANGED', 409);
          historyFile = normalizeGoalHistoryFile(args.applicationHistoryFile);
          if (Object.hasOwn(goal,'applicationHistoryFile') && goal.applicationHistoryFile !== historyFile)
            throw fail('Only the user can replace or clear this Goal’s application history file.', 'GOAL_HISTORY_SOURCE_CONFLICT', 409);
        }
        const summary = text(args.summary, 'Progress summary', 4000);
        const evidence = args.evidence === undefined ? '' : text(args.evidence, 'Goal evidence', 12000);
        if (['complete', 'wait'].includes(args.action) && evidence.length < 20) throw fail('Record concrete evidence naming the observed result, verification, or completed deliverable. A short completion label is insufficient.', 'GOAL_EVIDENCE_REQUIRED');
        const nextAction = args.nextAction === undefined ? null : text(args.nextAction, 'Next action', 2000);
        const blockedBranch = args.blockedBranch == null || args.blockedBranch === '' || typeof args.blockedBranch === 'string' && !args.blockedBranch.trim() ? null : text(args.blockedBranch, 'Blocked branch', 2000);
        const milestone = args.milestone === undefined ? null : text(args.milestone, 'Milestone', 1000);
        if (milestone && !evidence) throw fail('A milestone requires evidence of the observed state change.');
        const observedKeys = new Set(goal.milestones || []);
        const observedMilestone = browserProgressByRun.get(run)?.advances.find(({key, name, value}) =>
          !observedKeys.has(key) && evidence.includes(name) && evidence.includes(value))?.key;
        const record = {summary, evidence, nextAction, blockedBranch, milestone, observedMilestone, runId: run.id, nodeId, at: timestamp()};
        let workItems = null, rejectedWorkItems = null;
        if (args.workItems !== undefined) {
          try {
            workItems = updateGoalWorkItems(goal.workItems,args.workItems,{
              ...workBinding(goal,nodeId),generation:run.goal.generation,runId:run.id,at:record.at
            },{checkpointEvidence:evidence});
          } catch (error) {
            // A progress checkpoint stands without its item list. A completion or
            // wait changes the Goal's state, so it still needs the whole report.
            if (args.action !== 'progress' || error.code !== 'GOAL_WORK_ITEM_INVALID') throw error;
            rejectedWorkItems = error;
          }
        }
        if (args.action === 'complete') {
          const completionReport=validateGoalCompletionReport(goal,args);
          const currentItems=workItems??goal.workItems;
          const binding=workBinding(goal,nodeId);
          const remaining=requiredGoalWorkRemaining(currentItems,binding);
          if(remaining.length){
            // Preserve useful updates from this report, without settling or
            // requesting user approval. The next operations remain admitted.
            delete run.goalCompletion;
            this.engine.markRunDirty?.(run.id);
            await this.save(rootId,{...goal,...(workItems?{workItems}:{}),lastReason:'Required work remains unresolved; continue the outstanding targets.'});
            const ledger=goalWorkLedger(currentItems,binding);
            return {success:false,code:'GOAL_REQUIRED_WORK_REMAINS',contentItems:[{type:'inputText',text:JSON.stringify({accepted:false,completionPending:false,workItemsSaved:Boolean(workItems),code:'GOAL_REQUIRED_WORK_REMAINS',workLedger:ledger,guidance:'Update actual outcomes for the listed unresolved required targets. Already executed and verified actions need a ledger update, not another external action. For a unique URL use its exact targetUrl without key; otherwise copy its saved key. Correct an incorrect held classification with its fromStatus and changeEvidence. Optional leads do not prevent completion.'})}]};
          }
          const requested=requestedGoalOutcomeCount(goal.objective);
          const reported=requested===null?null:reportedGoalOutcomeCount(currentItems,binding);
          if(requested!==null&&reported<requested){
            // Owner cardinality is immutable model-external context. No number
            // of agent-authored scope rationales can shrink the requested result.
            delete run.goalCompletion;
            this.engine.markRunDirty?.(run.id);
            await this.save(rootId,{...goal,...(workItems?{workItems}:{}),lastReason:'The owner-requested outcomes remain incomplete.'});
            return {success:false,code:'GOAL_REQUESTED_OUTCOMES_REMAIN',contentItems:[{type:'inputText',text:JSON.stringify({
              accepted:false,completionPending:false,workItemsSaved:Boolean(workItems),code:'GOAL_REQUESTED_OUTCOMES_REMAIN',
              outcomeCount:{requested,reported,remaining:requested-reported,authority:'owner-requested-count; agent-reported-outcomes-unverified'},
              workLedger:goalWorkLedger(currentItems,binding),
              guidance:'The owner requested distinct completed results. Record each actual completed target with its evidence in workItems, and continue until the count is met. A saved work item is a report, not independent verification of a submission. Do not repeat already confirmed effects.'
            })}]};
          }
          const candidate = {...record, ...completionReport, completionPolicyVersion:1,completionPolicyHash:completionPolicyHash(goal),goalId: goal.id, generation: goal.generation, tools: clone(run.goalEvidence || [])};
          run.goalCompletion = candidate;
          this.engine.markRunDirty?.(run.id);
          await this.engine.persist();
          if(this.deadlinePassed(rootId,goal)){
            await this.expireIfDue(rootId,{observedRun:run});
            throw fail('Deadline elapsed during completion persistence; candidate retained without claiming timely completion.','GOAL_DEADLINE_EXPIRED',409);
          }
          await this.save(rootId, {...goal, ...(workItems?{workItems}:{}), lastReason: 'Completion evidence was recorded for this work turn.'});
          return reply({accepted: true, completionPending: run.goalCompletion === candidate, goal: this.view(rootId),
            ...(currentItems?.length?{workLedger:goalWorkLedger(currentItems,binding)}:{}),
            guidance: 'A pending completion report settles when this turn finishes. A result from another tool invalidates it. If more tool work is needed, finish it and recheck the objective before reporting completion again.'});
        }
        let waitState = {};
        if (args.action === 'wait') {
          let waitUntil = null, waitForRunId = null;
          if (args.waitForRunId) {
            const waiting = this.engine.runs.get(args.waitForRunId);
            if (!waiting || waiting.id === run.id || waiting.settled === true || !ACTIVE_RUN.has(waiting.status)) throw fail('Wait requires an observed running execution other than this turn.');
            waitForRunId = waiting.id;
          } else {
            const due = Date.parse(args.waitUntil);
            if (!Number.isFinite(due) || due <= this.now()) throw fail('Use an actual future retry time or an observed running execution.');
            waitUntil = new Date(due).toISOString();
          }
          waitState = {status: 'waiting', waitUntil, waitForRunId};
        }

        run.goalProgress = record; delete run.goalCompletion; delete run.goalCheckpointActivity;
        const reportedCheckpoints = args.action === 'progress' ? rememberGoalReport(rootId,finishing?{...goal,generation:run.goal.generation}:goal,record) : goal.reportedCheckpoints;
        await this.save(rootId, {...goal, ...waitState, lastReason:finishing?goal.lastReason:summary, lastEvidence: record,
          ...(historyFile !== undefined ? {applicationHistoryFile:historyFile} : {}),
          ...(reportedCheckpoints ? {reportedCheckpoints} : {}),...(workItems ? {workItems} : {})});
        if (historyFile !== undefined) {
          run.goal.applicationHistoryFile = historyFile;
          this.engine.markRunDirty?.(run.id);
        }
        let note = 'A self-reported milestone is not proof of completion or a verified external effect.';
        // A manual child starts paused with its original generation still bound.
        // An explicit pause advances the generation while allowing the admitted turn to finish.
        if (finishing && !activeGoal) {
          note += ' A pause was requested. Finish or verify work already in flight, record any unresolved effects and the next step, and return a handoff at the next safe stopping point.';
        } else if (args.action === 'progress') {
          note += ' Progress is a nonterminal checkpoint; continue available authorized actions in this turn.';
        }
        if (rejectedWorkItems) return {success:false,code:rejectedWorkItems.code,partiallyApplied:true,contentItems:[{type:'inputText',text:rejectedWorkItems.message+
          ' The rest of this progress report was saved; no work item in it was. Continue the work. Send a corrected workItems list only for items that still need recording, and do not repeat completed effects.'}]};
        return reply({goal: this.view(rootId),...(workItems ? {workLedger:goalWorkLedger(workItems,selectionBinding(goal,nodeId,run,workItems),{openEnded:goal.completionMode==='manual'}),workSelection:selectionForAssignment(workItems,selectionBinding(goal,nodeId,run,workItems),this.boundSourceHistory(run,nodeId)?.branch,goal.workAssignment)} : {}), milestoneAssessment: milestone
          ? observedMilestone ? 'host_observed_intermediate' : 'agent_report_unverified'
          : 'none', note});
      });
    } catch (error) {
      return {success: false, code: error.code || 'GOAL_INVALID', contentItems: [{type: 'inputText', text: error.message}]};
    }
  }
  async settled(rootId, run) {
    let goal = this.raw(rootId);
    if (goal?.status === 'paused' && goal.finishCurrentRunId===run.id && run.settled===true) {
      // User allowed this turn to finish but forbade a successor. Retain
      // its evidence, clear the finish allowance, and latch any observed expiry.
      const expired=this.deadlinePassed(rootId,goal);
      await this.save(rootId,{...goal,finishCurrentRunId:null,finishRecoveryBinding:null,lastSettledRunId:run.id,
        ...(expired&&!goal.deadlineExpiredAt?{deadlineExpiredAt:new Date(this.now()).toISOString()}: {})});
      return;
    }
    if (goal?.status === 'paused' && goal.pauseRequest?.runId === run.id && run.settled === true && !goal.pauseRequest.settled) {
      await this.save(rootId, {...goal, pauseRequest: {...goal.pauseRequest, settled: true, settledAt: timestamp()}, lastSettledRunId: run.id});
      return;
    }
    if (!goal || !ENABLED.has(goal.status) || goal.lastSettledRunId === run.id || this.closed) return;
    // A human or superseded turn can release the same chat for dispatch, but
    // neither can supply Goal progress or be marked as its latest settlement.
    if (run.goal?.id !== goal.id || run.errorCode === 'GOAL_DISPATCH_SUPERSEDED') { this.schedule(rootId); return; }
    if (goal.currentRunId && goal.currentRunId !== run.id) return;
    const binding = this.boundGoal(run);
    // A blocked or unfinished final assessment may support an honest report;
    // it does not fulfill an earlier agent-authored completion claim. Preserve
    // historical candidates that predate the shared outcome-review boundary.
    const completionReview = run.goalCompletion?.outcomeReview;
    const completionReviewRequired = run.nodes?.[run.goalCompletion?.nodeId]?.goalOutcomeReview?.required === true;
    const completionPolicy=completionPolicyStatus(goal,run.goalCompletion);
    const completionSupported = completionPolicy.allowed && (completionReview ? completionReview.reviewDecision === 'accepted'
      && completionReview.reason === 'task-outcome-supported' : !completionReviewRequired);
    const finishMs=Date.parse(run.finishedAt||''),claimMs=Date.parse(run.goalCompletion?.at||'');
     const deadlineMs=Date.parse(goal.deadlineAt||'');
     // Delayed delivery is acceptable only if both the durable claim and the
     // actual run finish precede the absolute cutoff; never infer timeliness.
     const timelyFinish=run.status==='completed'&&binding&&completionSupported&&run.goalCompletion
       &&run.goalCompletion.goalId===goal.id&&run.goalCompletion.generation===goal.generation
       &&Number.isFinite(deadlineMs)&&Number.isFinite(finishMs)&&Number.isFinite(claimMs)
       &&finishMs<deadlineMs&&claimMs<deadlineMs&&!goal.deadlineExpiredAt;
     if(goal.deadlineAt&&this.deadlinePassed(rootId,goal)&&!timelyFinish){
       await this.expireIfDue(rootId,{observedRun:run});
       return;
     }
     if (run.status === 'cancelled') {
      await this.save(rootId, {...goal, status: 'paused', generation: goal.generation + 1, dispatch: null, lastSettledRunId: run.id, lastReason: 'Stopped by you. Resume when you want to continue.'});
      return;
    }
    const candidate = run.goalCompletion;
    if (run.status === 'completed' && binding && completionSupported && candidate?.goalId === goal.id && candidate.generation === goal.generation) {
      await this.save(rootId, {...goal, status: 'completed', completedAt: timestamp(), lastSettledRunId: run.id, repeatedFailures: 0, failureKey: null, completionEvidence: candidate, lastReason: candidate.summary, dispatch: null});
      await this.cleanup(rootId);
      return;
    }
    // The engine notifies listeners with a snapshot, not the object that wrapped tools.
    const live = this.engine.runs.get(run.id) || run;
    const checkpointActivity=goalLaterToolActivity(this.progressEvidence(rootId,goal)?.laterToolActivity);
    const assessment = assessGoalProgress(checkpointActivity?{...goal,previousNextAction:null}:goal, run, binding ? searchProgressByRun.get(live)
      : {retained:goal.searchProgress || [], watermarks:goal.searchWatermarks || [], pending:null, advanced:false},
      binding ? [...(confirmedCommitsByRun.get(live)||[])] : [],
      binding ? (browserProgressByRun.get(live)?.advances || []).map(row=>row.key) : []);
    const {searchPending} = assessment;
    // These explicit outcome-review boundaries mean this work period remains
    // incomplete, not that the execution service failed. Retain the failed run
    // and its code while allowing the Goal's existing budgets/deadline to admit
    // another work period; do not turn review friction into a hidden turn cap.
    // Directory records the host rejection on its exact failed node even when
    // optional diagnostics are off. An error code alone is not that evidence.
    const directoryIncomplete = binding && run.errorCode === 'DIRECTORY_ACTION_UNFINISHED' &&
      Object.entries(run.nodes || {}).some(([nodeId, state]) => {
        const review = state?.directoryFinalReview;
        return state?.status === 'failed' && state.errorCode === run.errorCode &&
          review?.reviewDecision === 'rejected' && review.code === run.errorCode &&
          review.runId === run.id && review.nodeId === nodeId;
      });
    const continuationBoundary = run.status === 'failed' &&
      (['CHAT_OUTCOME_STEP_BUDGET','CHAT_OUTCOME_STALLED'].includes(run.errorCode) || directoryIncomplete)
      ? {code:run.errorCode,status:'incomplete',runStatus:run.status} : null;
    const priorAssessment = goal.lastSettlementAssessment;
    const browserRecoveryKeys=binding && (live.goalBrowserRecoveryKeys || (priorAssessment?.generation===goal.generation && priorAssessment.browserRecoveryKeys));
    const workReviewKeys = binding && (live.goalWorkReviewKeys || (priorAssessment?.generation === goal.generation && priorAssessment.workReviewKeys));
    const formReviewKeys = binding && (live.goalFormReviewKeys || (priorAssessment?.generation === goal.generation && priorAssessment.formReviewKeys));
    goal = {...goal, currentRunId: run.id, lastSettledRunId: run.id, dispatch: null,
      lastSettlementAssessment: {runId:run.id,generation:goal.generation,repeated:assessment.repeated,
        ...(formReviewKeys?.length ? {formReviewKeys} : {}),
        ...(workReviewKeys?.length ? {workReviewKeys} : {}),
        ...(browserRecoveryKeys?.length ? {browserRecoveryKeys} : {}),
        ...(run.goalCompletion && !completionPolicy.allowed ? {completionRejection:completionPolicy} : {}),
        ...(continuationBoundary ? {continuationBoundary} : {}),
        ...(searchPending && run.status === 'completed' ? {searchContinuation:{query:searchPending.query,cursor:searchPending.nextCursor,
          ...(searchPending.cwd ? {cwd:searchPending.cwd} : {})}} : {})},
      searchProgress:assessment.searchProgress, searchWatermarks:assessment.searchWatermarks,
      ...(binding?{routeHistory:mergeGoalRoutes(goal.routeHistory||[],live.goalRouteEvidence||run.goalRouteEvidence||[],goal)}:{})};
    if (run.status === 'failed' && !continuationBoundary) {
      const error = String(run.errorCode || run.error || 'Execution failed').slice(0, 2000);
      const failureKey = digest(error), repeatedFailures = goal.failureKey === failureKey ? (goal.repeatedFailures || 0) + 1 : 1;
      const retryableProviderFailure = isRetryableProviderFailure(run);
      const providerFailureCount = retryableProviderFailure ? (goal.providerFailureCount || 0) + 1 : 0;
      const failurePolicy = goal.providerFailurePolicy || 'retry';
      const failureLimit = goal.providerFailureLimit || 3;
      const detail = run.errorCode && run.error && !String(run.error).includes(run.errorCode) ? `${run.errorCode}: ${run.error}` : error;
      if (retryableProviderFailure && failurePolicy === 'pause' && providerFailureCount >= failureLimit) {
        goal = {...goal, failureKey, repeatedFailures, providerFailureCount, status: 'paused',
          waitUntil: null, waitForRunId: null,
          lastReason: `Paused after ${providerFailureCount} consecutive provider failures: ${String(detail).slice(0, 1800)}`};
      } else if (retryableProviderFailure && failurePolicy === 'fallback' && goal.fallbackModel && providerFailureCount >= failureLimit) {
        if (goal.activeFallbackModel !== goal.fallbackModel) {
          goal = {...goal, failureKey: null, repeatedFailures: 0, providerFailureCount: 0, activeFallbackModel: goal.fallbackModel,
            status: 'waiting', waitUntil: new Date(this.now() + this.delay).toISOString(), waitForRunId: null,
            lastReason: `Switching to fallback model ${goal.fallbackModel} after ${providerFailureCount} consecutive provider failures: ${String(detail).slice(0, 1600)}`};
        } else {
          goal = {...goal, failureKey, repeatedFailures, providerFailureCount, status: 'paused',
            waitUntil: null, waitForRunId: null,
            lastReason: `Paused after ${providerFailureCount} consecutive provider failures on fallback model ${goal.activeFallbackModel}: ${String(detail).slice(0, 1700)}`};
        }
      } else {
        const blocked = !retryableProviderFailure && repeatedFailures >= 3;
        const waitMs = blocked ? 0 : this.nextRetryDelayMs(repeatedFailures, run);
        goal = {...goal, failureKey, repeatedFailures, providerFailureCount, status: blocked ? 'blocked' : 'waiting',
          waitUntil: blocked ? null : new Date(this.now() + waitMs).toISOString(), waitForRunId: null,
          lastReason: blocked
            ? `The same execution failure occurred ${repeatedFailures} times: ${error}. Saved work is preserved; Resume retries from the current state.`
            : `Retrying after an observed execution failure${repeatedFailures > 1 ? ` (attempt ${repeatedFailures})` : ''}: ${String(detail).slice(0, 1800)}`};
      }
    } else {
      const milestones = goal.milestones || [];
      const report = run.goalProgress;
      const milestone = assessment.observedMilestone;
      const progress = assessment.progress;
      const toolless = run.status === 'completed' &&
        !(run.goalEvidence || []).some(row => !['relay_goal', 'relay_skills', 'relay_identity', 'relay_history', 'relay_control'].includes(row.tool));
      const usefulToolResult = (run.goalEvidence || []).some(row => row.success === true && !['relay_goal', 'relay_skills', 'relay_identity', 'relay_history', 'relay_control'].includes(row.tool));
      // Only independently observed advances reset the progress counter.
      // A new model-authored narrative cannot make a stalled Goal healthy.
      const noProgressTurns = progress ? 0 : (goal.noProgressTurns || 0) + 1;
      const consecutiveIdleTurns = (progress || usefulToolResult || !toolless) ? 0 : (goal.consecutiveIdleTurns || 0) + 1;
      const idlePaused = Number.isSafeInteger(goal.idleTurnLimit) && goal.idleTurnLimit >= 1 && consecutiveIdleTurns >= goal.idleTurnLimit;
      // Keep the time since a real milestone visible separately from verified
      // search-coverage progress. This diagnostic counter never stops a Goal.
      const noVerifiedMilestoneTurns = assessment.observedMilestone ? 0 : (goal.noVerifiedMilestoneTurns || 0) + 1;
      // Keep no-progress observations for recovery, without an implicit turn cap.
      const repeating = assessment.repeated.length > 0 || assessment.repeatedNextAction;
      goal = {...goal, repeatedFailures: 0, providerFailureCount: 0, failureKey: null, noProgressTurns, noVerifiedMilestoneTurns, consecutiveIdleTurns,
        previousProgressEvidence: report?.evidence || goal.previousProgressEvidence,
        milestones: progress && milestone ? [...new Set([...milestones, ...assessment.verifiedCommitKeys, ...assessment.observedIntermediateKeys, milestone])].slice(-100) : milestones,
        lastMilestone: progress && milestone && report ? report : goal.lastMilestone,
        lastReportedMilestone: report?.milestone && report?.evidence && !report?.observedMilestone
          ? report : goal.lastReportedMilestone,
        lastProgressBasis: assessment.progressKind,
        previousNextAction: checkpointActivity?null:report?.nextAction || goal.previousNextAction || null,
        status: idlePaused ? 'paused' : goal.status === 'waiting' ? 'waiting' : 'active',
        ...(idlePaused ? {waitUntil: null, waitForRunId: null} : {}),
        lastReason: idlePaused ? 'The agent reports no remaining work.'
          : continuationBoundary ? 'The work period ended incomplete ('+continuationBoundary.code+'). Its failed receipt is preserved; continuing within the existing Goal limits.'
          : assessment.verifiedCommitKeys.length ? 'Host confirmed '+assessment.verifiedCommitKeys.length+' distinct native commit outcome(s). This is intermediate progress, not proof the whole Goal is complete.'
          : assessment.searchAdvanced ? 'Host-observed filename search coverage advanced. This is intermediate discovery progress, not completion or proof of absence.'
          : progress ? (report?.summary || 'A new stage was recorded; its evidence basis is ' + assessment.progressKind)
          : 'No new verified outcome this turn. ' + (repeating ? 'The same operation or next-action proposal repeated without a changed result. ' : '') + (report?.nextAction ? checkpointActivity?'The saved next-action proposal predates later tool activity; check it against those results.':'Candidate next action: ' + report.nextAction : 'Inspect the current branch and try a distinct viable action.')} ;
    }
    goal = {...goal, lastToolEvidence: (run.goalEvidence || []).map(({tool, action, kind, code, signature, scope, actionDispatched, resultDigest, observationDigest, success, at, searchCoverage, requestedDocumentBinding, requestedReferenceBinding}) =>
      ({tool, action, kind, code, signature, scope, actionDispatched, resultDigest, ...(observationDigest ? {observationDigest} : {}), success, at, ...(searchCoverage ? {searchCoverage} : {}), ...(requestedDocumentBinding ? {requestedDocumentBinding} : {}), ...(requestedReferenceBinding ? {requestedReferenceBinding} : {})})).slice(-16)};
    await this.save(rootId, goal);
    if (ENABLED.has(goal.status)) {
      // Turns that call no working tool and prove no progress would otherwise
      // repeat every second or so; space them out instead of spending turns.
      const toolless = run.status === 'completed' &&
        !(run.goalEvidence || []).some(row => !['relay_goal', 'relay_skills', 'relay_identity', 'relay_history', 'relay_control'].includes(row.tool));
      // Only asking the owner again cannot help. Wait far longer in objective mode;
      // in manual mode ("Keeps working until you stop it or a limit is reached"),
      // never put the Goal to sleep for 30x delay when a model panics and asks a question.
      const awaitingOwner = goal.completionMode !== 'manual' && toolless && goal.noProgressTurns >= 1 &&
        asksOwner(Object.values(run.nodes || {}).map(node => node?.output).filter(value => typeof value === 'string').at(-1));
      const idle = toolless && goal.noProgressTurns >= 5;
      const dispatchDelay = awaitingOwner ? Math.max(this.maxRetryDelay, this.retryDelay * 30) : idle
        ? Math.min(Math.max(this.retryDelay, this.maxRetryDelay), this.retryDelay * (1 << Math.min(goal.noProgressTurns - 4, 4)))
        : goal.noProgressTurns >= 2 && continuationBoundary?.code !== 'CHAT_OUTCOME_STEP_BUDGET'
          ? Math.min(this.retryDelay, this.delay * (1 << Math.min(goal.noProgressTurns - 1, 5)))
          : this.delay;
      const waitDelay = goal.waitUntil ? Math.min(60000, Math.max(0, Date.parse(goal.waitUntil) - this.now())) : dispatchDelay;
      this.schedule(rootId, waitDelay);
    }
  }
  nextRetryDelayMs(repeatedFailures, failure) {
    const maxCap = Math.max(this.retryDelay, this.maxRetryDelay);
    const backoffMs = Math.min(maxCap, this.retryDelay * (1 << Math.min(Math.max(0, repeatedFailures - 1), 10)));
    const retryAfterSeconds = (failure?.errorCode || failure?.code) === 'PROVIDER_RATE_LIMIT' && this.retryDelay >= 1000
      ? Number(String(failure?.error || failure?.message || '').match(/\bWait (\d+) seconds before trying again\./)?.[1])
      : NaN;
    return Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
      ? Math.max(backoffMs, Math.min(900_000, retryAfterSeconds * 1000))
      : backoffMs;
  }
  schedule(rootId, delay = this.delay) {
    if (this.raw(rootId)?.deadlineAt) this.armDeadline(rootId);
    if (!this.started || this.closed || this.engine.closed || this.userHolds.has(rootId) || this.errors.has(rootId) || this.timers.has(rootId) || !ENABLED.has(this.raw(rootId)?.status)) return;
    const timer = this.setTimer(() => {
      this.timers.delete(rootId);
      this.track(this.enqueue(rootId, () => this.dispatch(rootId)), rootId);
    }, Math.max(0, delay));
    timer?.unref?.(); this.timers.set(rootId, timer);
  }
  async dispatch(rootId, {execution = {}} = {}) {
    let goal = this.raw(rootId);
    if(this.engine.autonomy?.canContinueGoal(rootId)===false)return null;
    if (!this.started || !goal || !ENABLED.has(goal.status) || this.userHolds.has(rootId) || this.queuedControls.has(rootId) || this.closed || this.engine.closed) return null;
    if (this.deadlinePassed(rootId,goal)) { await this.expireIfDue(rootId); return null; }
    const epoch = this.epochs.get(rootId) || 0;
    const family = await this.conversations.family(goal.currentRunId || rootId);
    goal = this.raw(rootId);
    if (!goal || !ENABLED.has(goal.status) || this.queuedControls.has(rootId) || epoch !== (this.epochs.get(rootId) || 0) || this.closed) return null;
    if (this.deadlinePassed(rootId,goal)) { await this.expireIfDue(rootId); return null; }
    if (family.state !== 'active') {
      await this.save(rootId, {...goal, status: 'paused', lastReason: 'This conversation is archived or deleted.'}); return null;
    }
    const latest = family.runs.at(-1);
    if (!latest) return null;
    if (this.engine.conversationBusy(latest) || latest.settled !== true) return null;
    if (goal.waitForRunId) {
      const waiting = this.engine.runs.get(goal.waitForRunId);
      if (waiting && (waiting.settled !== true || ACTIVE_RUN.has(waiting.status))) { this.schedule(rootId, 1000); return null; }
      // A lost handle after restart cannot establish completion of external work.
      if (!waiting) { await this.save(rootId, {...goal, status: 'interrupted', lastReason: 'The saved wait handle is unavailable. Resume checks the current operation before continuing.'}); return null; }
    }
    if (goal.waitUntil && Date.parse(goal.waitUntil) > this.now()) { this.schedule(rootId, Math.min(60000, Date.parse(goal.waitUntil) - this.now())); return null; }
    if (goal.maxTurns !== null && goal.turns >= goal.maxTurns || goal.maxMinutes !== null && this.now() - Date.parse(goal.activatedAt) >= goal.maxMinutes * 60000) {
      await this.save(rootId, {...goal, status: 'budget_exhausted', lastReason: 'The limit you set has been reached. Resume starts a fresh allowance; saved progress remains.'}); return null;
    }
    if (this.engine.executionStatus().availableSlots === 0) { this.schedule(rootId, 1000); return null; }
    const node = latest.workflow?.nodes.find(item => item.id === latest.workflow?.planning?.coordinatorNodeId && item.type === 'agent') || latest.workflow?.nodes.find(item => item.type === 'agent');
    if (!node) { await this.save(rootId, {...goal, status: 'blocked', lastReason: 'This conversation has no runnable agent.'}); return null; }
    if (!this.engine.runs.has(latest.id)) this.engine.restoreArchivedRun(latest);
    const prior = latest.nodes?.[node.id];
    const threadModel = prior?.threadId ? await this.engine.runtime.savedThreadModel?.(prior.threadId) : undefined;
    if (this.queuedControls.has(rootId) || epoch !== (this.epochs.get(rootId) || 0) || this.closed) return null;
    if (this.deadlinePassed(rootId,goal)) { await this.expireIfDue(rootId); return null; }
    const policy=this.engine.autonomy?.dispatchPolicy(rootId,execution.model||threadModel||node.model);
    const requestId = `goal_${digest([goal.id, goal.generation, latest.id,policy?.autonomyDispatch?.generation??null]).slice(0, 48)}`;
    const branch = currentBranchHistory(family.runs,rootId,goal,node.id);
    const currentBinding=workBinding(goal,node.id);
    const applicationWorkHistory=independentApplications(goal) && goal.workItems?.length
      ? await applicationQueueHistory({goal,binding:currentBinding,runs:family.runs,taskId:rootId,dataDir:this.engine.dataDir}) : null;
    if (this.queuedControls.has(rootId) || epoch !== (this.epochs.get(rootId) || 0) || this.closed) return null;
    if (this.deadlinePassed(rootId,goal)) { await this.expireIfDue(rootId); return null; }
    const binding=selectionBinding({...goal,applicationWorkHistory},node.id), priorAssignment=boundWorkAssignment(goal.workAssignment,binding);
    const retained = ['pending','attempted'].includes(priorAssignment?.state);
    const feedback = retained && latest.goalDispatch?.workAssignmentId===priorAssignment.id
      ? goalBranchAttemptOutcome(latest,node.id,priorAssignment.state==='attempted'
        ? {...priorAssignment,decision:'change-method-on-current-target'} : priorAssignment) : null;
    const assignment = nextWorkAssignment(goal.workItems,binding,branch,priorAssignment,latest,feedback);
    // An ordinary queue entry can predate later work on another target. Only an
    // observed stall or an outstanding recovery assignment redirects that work.
    const supersedesProposal = Boolean(branch || assignment?.state === 'pending');
    await this.save(rootId, {...goal,...(applicationWorkHistory || goal.applicationWorkHistory ? {applicationWorkHistory} : {}),...(assignment || goal.workAssignment ? {workAssignment:assignment} : {}),
      dispatch:{requestId,sourceRunId:latest.id,generation:goal.generation,...(['pending','attempted'].includes(assignment?.state)?{workAssignmentId:assignment.id}:{})}});
    // Hold the conversation dispatch queue across this final read/start window.
    goal = this.raw(rootId);
    if (!goal || !ENABLED.has(goal.status) || this.queuedControls.has(rootId) || epoch !== (this.epochs.get(rootId) || 0) || this.closed) return null;
    if (this.deadlinePassed(rootId,goal)) { await this.expireIfDue(rootId); return null; }
    const lastGoalRun = family.runs.find(run => run.id === goal.currentRunId && run.goal?.id === goal.id);
    const reportRun = lastGoalRun && family.runs.find(run => run.id === goal.lastEvidence?.runId
      && rootOf(run) === rootId && run.goal?.id === goal.id && run.goal.generation === lastGoalRun.goal.generation);
    const reportedActivity = goalLaterToolActivity(goal.lastEvidence?.laterToolActivity);
    const checkpoint = reportRun && (reportRun.id === lastGoalRun.id || reportedActivity?.lastRunId === lastGoalRun.id)
      ? goal.lastEvidence : null;

    const recovery = continuationRecovery(lastGoalRun, this.conversations.states[rootId]?.goalUnresolvedEffects || []);
    const settlement = lastGoalRun && goal.lastSettlementAssessment?.runId === lastGoalRun.id && goal.lastSettlementAssessment.generation === goal.generation
      ? goal.lastSettlementAssessment : null;
    const repeating = settlement?.repeated || [];
    const searchContinuation = settlement?.searchContinuation;
    const searchAdvance = settlement && goal.lastProgressBasis === 'host_observed_search_coverage';
    const candidateNext = !supersedesProposal && checkpoint?.nextAction || '';
    const laterToolActivity=goalLaterToolActivity(checkpoint?.laterToolActivity);
    const unverified = !['host_confirmed_commit','host_observed_intermediate','host_observed_search_coverage'].includes(goal.lastProgressBasis) && goal.noProgressTurns > 0;
    // continueRun delivers its message as user input. Do not put model-authored
    // conclusions, purported evidence, blocked branches or proposals in that
    // channel. The existing read-only Goal tool retains their provenance.
    const message = goalContinuationMessage(goal.objective, 'Resume autonomous execution for the saved conversation goal:', [
      'Unattended Goal Mode: the user is away and will not answer follow-up questions between turns. Do not ask routine confirmation or preference questions—make sensible decisions within the objective and keep executing.',
      'Preserve the full scope and user directions. Check saved results before retrying any uncertain operation; do not repeat completed effects.',
      goal.applicationHistoryFile ? 'Use the already-bound application-history file path instead of searching the computer; treat it as advisory: it may report a prior confirmed submission or a per-company count, but it never blocks or skips an application — decide a duplicate from recent postings, the site\'s own already-applied message, and one quick confirmation-email search, and prefer fresh employers over a company you already applied to; an unrecognized ATS URL is not a duplicate; reuse verified resumes/skills and free finished task-owned browser tabs while preserving unfinished forms/uncertain effects.' : '',
      checkpoint || goal.lastMilestone || goal.lastReportedMilestone || goal.reportedCheckpoints?.length
        ? 'Use relay_goal read if needed to recover saved progress; evaluate prior reports against observed results.' : '',
      supersedesProposal ? 'Use the host-selected next operation in Goal continuity; the previous next-action proposal has been superseded for this dispatch.' : '',
      goal.completionMode === 'manual' && (goal.consecutiveIdleTurns || 0) >= 1 ? 'Previous turn(s) performed no working tool calls (consecutive idle turns: ' + goal.consecutiveIdleTurns + '). This Goal keeps working until the user stops it or a limit is reached—you do NOT decide when enough work is done. Do not hold cleanly, wait for user return, or repeat a status summary; immediately execute the next concrete, substantive unit of authorized work in scope.' : '',
      !supersedesProposal && goal.noProgressTurns && !searchContinuation ? 'New agent-authored reasoning is not a verified milestone. Reassess all available branches under the user objective and execute a feasible action with useful incremental return for the time spent (without privileging stalled branches or counting searches as completion).' : '',
      (goal.noVerifiedMilestoneTurns || 0) >= 2 ? 'Host-observed outcome milestone has not advanced for ' + goal.noVerifiedMilestoneTurns + ' turns (not proof that no useful work or completed outcome exists): verify actual outcomes vs. proxies and change faulty assumptions or methods rather than repeating searches.' : '',
      searchAdvance ? 'Filename search coverage advanced (intermediate progress only, not completion or exhaustive absence).' : '',
      searchContinuation ? 'Incomplete filename search without candidates; continue only if needed with relay_find_files using these saved arguments (JSON): ' + JSON.stringify(searchContinuation) : '',
      repeating.length ? repeating.some(row => row.kind === 'observation')
        ? 'Repeated read-only results added no changed evidence (' + repeating.map(row => row.tool + ' ' + (row.action || '')).join('; ') + '). Reuse existing evidence: if blocked on one branch, preserve its unfinished state and perform another feasible action within the full objective.'
        : 'Do not repeat this unchanged unproductive operation without new destination evidence or a changed precondition: ' + repeating.map(row => row.tool + ' ' + (row.action || '')).join('; ') : '',
      ...recovery,
      supersedesProposal ? '' : laterToolActivity ? 'Later tool results followed the saved next-action proposal; inspect them before reusing or assuming completion.'
        : !searchContinuation && unverified && candidateNext ? 'Revalidate the unverified next-action proposal against current evidence: run it if still useful and unattempted, or switch to a working alternative.'
        : candidateNext ? 'Execute the next useful operation in scope.' : 'Choose and execute a concrete operation based on current evidence and the user objective; compare the remaining cost of recovery with independent opportunities.',
      ], [
      goalDoneWhenContract(goal),
      goal.completionMode === 'manual'
        ? 'Continue executing new, substantive authorized work in this turn rather than stopping after individual steps or idling on status summaries. Do not call relay_goal complete and do not hold for user return—keep advancing the objective until the user stops this Goal or a limit is reached.'
        : 'Continue available authorized work in this turn after recording checkpoints rather than stopping after individual steps; call relay_goal complete once the whole objective is verified.' ]);
    const choices = Object.fromEntries(['model', 'effort', 'serviceTier', 'context', 'prompt', 'planningOntology', 'planningMode', 'planningExecutionMode', 'directoryMode', 'subagentsMode'].filter(key => execution[key] !== undefined).map(key => [key, execution[key]]));
    try {
      if(this.deadlinePassed(rootId,goal)){await this.expireIfDue(rootId);return null;}
      if(this.engine.autonomy?.canContinueGoal(rootId)===false)return null;
      return this.engine.continueRun(latest.id, {nodeId: node.id, message, requestId, ...choices,...(policy?{model:policy.model}:goal.activeFallbackModel && choices.model === undefined ? {model:goal.activeFallbackModel} : {})}, {historyRuns: family.runs, threadModel,...(policy?{autonomyDispatch:policy.autonomyDispatch}:{}), goalDispatch: {conversationId:rootId,goalId:goal.id,generation:goal.generation,epoch,...(['pending','attempted'].includes(assignment?.state)?{workAssignmentId:assignment.id}:{})}});
    } catch (error) {
      await this.save(rootId, {...this.raw(rootId), dispatch: null, lastReason: error.message});
      if (error.code === 'CHAT_BUSY' || error.code === 'EXECUTION_CAPACITY' || error.code === 'RUN_CAPACITY' || error.code === 'PROFILE_MAINTENANCE') {
        this.schedule(rootId, 1000);
      } else if (isRetryableProviderFailure(error)) {
        const current = this.raw(rootId);
        const failureKey = digest(String(error.code || error.message || 'Execution failed').slice(0, 2000));
        const repeatedFailures = current.failureKey === failureKey ? (current.repeatedFailures || 0) + 1 : 1;
        const providerFailureCount = (current.providerFailureCount || 0) + 1;
        const failurePolicy = current.providerFailurePolicy || 'retry';
        const failureLimit = current.providerFailureLimit || 3;
        if (failurePolicy === 'pause' && providerFailureCount >= failureLimit) {
          await this.save(rootId, {
            ...current,
            failureKey,
            repeatedFailures,
            providerFailureCount,
            status: 'paused',
            waitUntil: null,
            waitForRunId: null,
            lastReason: `Paused after ${providerFailureCount} consecutive provider failures: ${error.message}`,
          });
        } else if (failurePolicy === 'fallback' && current.fallbackModel && providerFailureCount >= failureLimit) {
          if (current.activeFallbackModel !== current.fallbackModel) {
            await this.save(rootId, {
              ...current,
              failureKey: null,
              repeatedFailures: 0,
              providerFailureCount: 0,
              activeFallbackModel: current.fallbackModel,
              status: 'waiting',
              waitUntil: new Date(this.now() + this.delay).toISOString(),
              waitForRunId: null,
              lastReason: `Switching to fallback model ${current.fallbackModel} after ${providerFailureCount} consecutive provider failures: ${error.message}`,
            });
            this.schedule(rootId, this.delay);
          } else {
            await this.save(rootId, {
              ...current,
              failureKey,
              repeatedFailures,
              providerFailureCount,
              status: 'paused',
              waitUntil: null,
              waitForRunId: null,
              lastReason: `Paused after ${providerFailureCount} consecutive provider failures on fallback model ${current.activeFallbackModel}: ${error.message}`,
            });
          }
        } else {
          const waitMs = this.nextRetryDelayMs(repeatedFailures, error);
          await this.save(rootId, {
            ...current,
            failureKey,
            repeatedFailures,
            providerFailureCount,
            status: 'waiting',
            waitUntil: new Date(this.now() + waitMs).toISOString(),
            waitForRunId: null,
            lastReason: `Retrying after provider unavailability${repeatedFailures > 1 ? ` (attempt ${repeatedFailures})` : ''}: ${error.message}`,
          });
          this.schedule(rootId, Math.min(60000, waitMs));
        }
      } else {
        await this.save(rootId, {...this.raw(rootId), status: 'blocked', lastReason: error.message});
      }
      return null;
    }
  }
  async pauseAll(reason = 'Paused with Stop all.') {
    const roots = Object.entries(this.conversations.states).filter(([, row]) => row.goal && ENABLED.has(row.goal.status)).map(([id]) => id);
    for (const id of roots) this.invalidate(id);
    await Promise.all(roots.map(id => this.enqueue(id, async () => {
      const goal = this.raw(id); if (goal && ENABLED.has(goal.status)) await this.save(id, {...goal, status: 'paused', generation: goal.generation + 1, dispatch: null, lastReason: reason});
    })));
    return {paused: roots.length};
  }
  async cleanup(rootId) {
    const family = await this.conversations.family(rootId);
    if (family.runs.some(run => ACTIVE_RUN.has(run.status) || run.settled === false)) return;
    // A preserved page may still carry an earlier runId until next observed use.
    // Final cleanup must include those exact owners, not only the final turn.
    if (typeof this.engine.browser?.releaseOwner === 'function') {
      for (const run of family.runs) for (const node of run.workflow?.nodes || []) if (node.type === 'agent')
        await this.engine.browser.releaseOwner({taskId: rootId, runId: run.id, nodeId: node.id}, {status: 'completed'});
    }
    if (this.conversations.states[rootId]?.goalCleanupPending) await this.conversations.changeState(rootId, {goalCleanupPending: false});
  }
  async close() {
    if (this.closed) return;
    this.closed = true; this.engine.off('event', this.listener);
    for (const timer of this.timers.values()) this.clearTimer(timer);
    for (const timer of this.deadlineTimers.values()) this.clearTimer(timer);
    this.timers.clear(); this.deadlineTimers.clear(); this.deadlineMonotonic.clear();
    await Promise.allSettled([...this.chains.values(), ...this.pending]);
    // Record only the turns this shutdown is about to interrupt, so the next
    // start continues those Goals and leaves every other stopped Goal alone.
    const restart = {};
    for (const rootId of Object.keys(this.conversations.states || {})) {
      const goal = this.raw(rootId);
      if (!goal || !ENABLED.has(goal.status) || goal.dispatch || !goal.currentRunId) continue;
      const run = this.engine.runs.get(goal.currentRunId);
      if (run?.goal?.id !== goal.id || !ACTIVE_RUN.has(run.status) || run.abortController?.signal?.aborted) continue;
      restart[rootId] = run.id;
    }
    const file = this.restartFile();
    // Without the record the Goal only waits to be resumed by hand.
    if (file && Object.keys(restart).length) await writeFile(file, JSON.stringify(restart), {mode: 0o600}).catch(() => {});
  }
}
