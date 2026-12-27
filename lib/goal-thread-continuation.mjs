import {createHash} from 'node:crypto';
import {currentBrowserThreadRecovery} from './goal-browser-thread-recovery.mjs';
import {applicationTarget} from './application-history.mjs';
import {collectionObjective} from './goal-work-items.mjs';
import {goalSourceObservations} from './goal-source-observations.mjs';

const MAX_CONTINUATIONS = 3;
const historyChecks = new WeakMap();

// Called only by the native application_history handler with its bound-file result.
// A lookup describes a prior attempt; it grants no authority and performs no input.
export function noteGoalApplicationHistoryCheck(run, nodeId, result) {
  if (!run?.goal || !nodeId || result?.sourceBound !== true || !Array.isArray(result.results)) return;
  const nodes = historyChecks.get(run) || new Map();
  const checks = nodes.get(nodeId) || new Map();
  for (const {key, disposition} of result.results) {
    if (typeof key !== 'string' || key.length > 2048 || !['confirmed','uncertain','none','draft'].includes(disposition)) continue;
    checks.delete(key);
    checks.set(key, disposition);
    if (checks.size > 64) checks.delete(checks.keys().next().value);
  }
  nodes.set(nodeId, checks);
  historyChecks.set(run, nodes);
}

export function goalApplicationHistoryChecks(run, nodeId) {
  return Array.from(historyChecks.get(run)?.get(nodeId) || [], ([key, disposition]) => ({key, disposition}));
}

const controlTools = new Set(['relay_goal', 'relay_skills', 'relay_identity', 'relay_history', 'relay_control']);

function evidenceKey(row) {
  if (!row || row.success !== true || !row.signature || controlTools.has(row.tool) ||
      row.tool === 'relay_browser' && row.action === 'tabs') return null;
  if (row.kind === 'observation') {
    const digest = row.observationDigest || row.resultDigest;
    return digest ? JSON.stringify([row.tool, row.scope || row.signature, digest]) : null;
  }
  // An executed operation is a reason to inspect its result, never proof of a completed effect.
  return row.kind === 'tool_executed_unverified' ? JSON.stringify([row.tool, row.signature]) : null;
}

const ownerBoundary = [
  /\b(?:after|when|once|until) (?:you|the owner) (?:have |can |do )?(?:responds?|repl(?:y|ies)|confirms?|approves?|provides?|signs?|enters?|chooses?|returns?)\b/i,
  /\b(?:waiting (?:for|on) (?:you|your|the owner)|I (?:need|require) (?:you to|your (?:input|help|approval|decision|confirmation)))\b/i,
  /\b(?:please (?:confirm|provide|sign in|log in|choose|approve|enter)|(?:can|could|would|will) you|let me know|if you(?:'d like| want))\b/i,
  /\b(?:requires?|needs?) (?:your|owner|human|manual) (?:input|action|approval|confirmation|verification|sign-in)\b/i,
];
const finalBoundary = [
  /\ball requested (?:work|items|actions|steps) (?:is |are |was |were |has been |have been )?(?:done|complete[d]?|finished)\b/i,
  /\b(?:no (?:further |next |remaining )?(?:steps?|actions?|work) (?:are |is )?(?:left|remain\w*|needed|required)|nothing (?:else |further )?(?:remains|to do))\b/i,
  /\b(?:goal|request|task|objective) (?:is |has been )?(?:complete[d]?|finished|met)\b/i,
  /\b(?:completed|finished|fulfilled) (?:the |your )?(?:requested (?:work|task)|request|objective)\b/i,
  /\bnext (?:step|action|operation) (?:is|will be) (?:unnecessary|not (?:needed|required|possible)|up to you|yours)\b/i,
  /\b(?:cannot|can't|unable to) (?:continue|proceed)\b/i,
];
const nextOperation = [
  /\bnext (?:useful )?(?:step|action|operation) (?:is|will be)\b/i,
  /\bI(?:'ll| will) (?:continue|check|inspect|verify|proceed|open|move)\b/i,
];
const ongoingWork = [...nextOperation,
  /\b(?:still (?:needs?|requires?)|(?:still|remains?) (?:incomplete|unfinished|unresolved|unsubmitted|pending))\b/i,
];

// The agent is describing work it could do now, but postponing it to a later turn.
const deferral = [
  /\b(?:next|a later|the following|a future|a subsequent) (?:goal )?(?:turn|run|session|iteration)\b/i,
  /\b(?:resum\w*|continu\w*|proceed\w*|pick\w* (?:this |it )?up) (?:this |it |the work )?later\b/i,
];

function defersToLaterTurn(output) {
  return agentStatement(output).split(/[.!?;\n]+/).some(sentence =>
    deferral.some(pattern => pattern.test(sentence)) &&
    !/\b(?:if|unless|nothing|no (?:further|more|remaining))\b/i.test(sentence));
}

function agentStatement(output) {
  // Quoted material is evidence from a source, not the agent's proposed next action.
  return (typeof output === 'string' ? output : '').replace(/^\s*>.*$/gm, '').replace(/\x60\x60\x60[\s\S]*?\x60\x60\x60|\x60[^\x60\n]+\x60/g, '')
    .replace(/"[^"\n]*"|“[^”]*”|‘[^’]*’|(?<!\w)'[^'\n]+'(?!\w)/g, '')
    .replace(/https?:\/\/\S+/g, '').replace(/[*_]/g, '').replaceAll('’', "'");
}

export function asksOwner(output) {
  const text = agentStatement(output);
  // Broader than the handoff rule: this only decides how long to hold a turn
  // that did nothing but report it is waiting.
  return ownerBoundary.some(pattern => pattern.test(text)) ||
    /\b(?:await\w*|waiting (?:for|on))\b[^.!?\n]{0,80}\b(?:you|your|owner|user|approval|code|confirmation|sign-?in|reply|input|decision)\b/i.test(text) ||
    /\bplease (?:send|give|share|paste|reply|enter|provide)\b/i.test(text);
}

function reportedBoundary(output) {
  const text = agentStatement(output);
  if (text.includes('?') || ownerBoundary.some(pattern => pattern.test(text)) ||
      finalBoundary.some(pattern => pattern.test(text))) return 'handoff';
  return ongoingWork.some(pattern => pattern.test(text)) ? 'ongoing' : 'unspecified';
}

function proposesFormInput(output, checkpoint = false) {
  return agentStatement(output).split(/[.!?;\n]+/).some(sentence => {
    if (/\b(?:if|unless|after|once|until|tomorrow|later|do not|don't|cannot|can't|will not|won't)\b/i.test(sentence)) return false;
    const promise = checkpoint ? sentence.trim() :
      sentence.match(/\b(?:I(?:'ll| will| am|'m)|(?:my|the) next (?:useful |concrete )?(?:step|action|operation) (?:is|will be))\s+(?:to\s+)?(.+)$/i)?.[1];
    return !!promise && /^(?:fill(?:ing)?|complet(?:e|ing)|answer(?:ing)?|enter(?:ing)?|select(?:ing)?|resum(?:e|ing)|continu(?:e|ing)\s+(?:filling|completing|through|with|from))\b.{0,140}\b(?:fields?|forms?|questions?|inputs?|controls?|checkbox|dropdown)\b/i.test(promise) &&
      !/\b(?:different|another|monitor(?:ing)?|watch(?:ing)?|read.only|review(?:ing)? only)\b/i.test(promise);
  });
}

function requestsFormInput(objective) {
  const goal = agentStatement(objective);
  // Inspection and monitoring can expose the same controls as authorized form work.
  if (/\b(?:read.only|inspection.only|observation.only|(?:do not|don't|never)\s+(?:fill|enter|answer|select|submit|apply))\b/i.test(goal)) return false;
  return /(?:^|[.;\n]|\band\b)\s*(?:(?:please|then|also)\s+)*(?:submit\b|apply\s+(?:to|for)\b|(?:register|enroll)\s+(?:me\s+)?(?:for|in|with|at)\b|(?:fill|complete|answer|enter|select)\b[^.!?;\n]{0,90}\b(?:forms?|fields?|questions?|inputs?|controls?)\b)/i.test(goal);
}

function reportsUnfinishedInput(output) {
  const report = agentStatement(output);
  return /\b(?:applications?|registrations?|enrollments?|forms?|fields?|questions?|inputs?|controls?)\b/i.test(report) &&
    /\b(?:I (?:haven't|have not|didn't|did not|have yet to) (?:yet )?(?:fill(?:ed)?|submit(?:ted)?|complet(?:e|ed)|answer(?:ed)?|enter(?:ed)?)\b|(?:still|remain(?:s)?) (?:incomplete|unfinished|unfilled|unanswered|empty)|(?:fields?|questions?) (?:remain |still )?unanswered|unsubmitted|not (?:yet |been )*(?:submitted|completed)|no (?:new |confirmed )?submission|no (?:new )?application (?:has been |was |is )?submitted)\b/i.test(report);
}

function currentForm(rows) {
  let screenshot, recordingTab;
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (!row.success) return null;
    if (row.kind === 'observation' && (controlTools.has(row.tool) ||
        row.tool === 'relay_browser' && row.action === 'tabs')) continue;
    if (row.tool !== 'relay_browser') return null;
    if (row.action === 'screenshot' && row.formScreenshotBinding) {
      if (screenshot && screenshot !== row.formScreenshotBinding) return null;
      screenshot = row.formScreenshotBinding;
      continue;
    }
    if (row.action === 'recording' && row.recordingTabId) {
      if (recordingTab && row.recordingTabId !== recordingTab) return null;
      recordingTab = row.recordingTabId;
      continue;
    }
    const form = row.pendingForm;
    if (!form || screenshot && screenshot !== form.binding || recordingTab && recordingTab !== form.tabId) return null;
    return {form, screenshot:!!screenshot, at:row.at};
  }
  return null;
}

function objectiveWork(run, nodeId, goals) {
  if (!run.goal.automatic || run.goal.completionMode !== 'objective' || !run.goalDispatch) return null;
  const selection = goals.modelRead(run, nodeId).workSelection;
  const assignedKey = selection?.nextItem?.key;
  const discovery = selection?.decision === 'discover-independent-work';
  // Broader discovery must stay inside the owner's collection objective. An exact
  // queue selection can identify ordinary work on a narrowly scoped target.
  const broad = collectionObjective(run.goal.objective);
  // The application branch follows the objective, not an optional ledger. A
  // designated history file may inform the agent, but it never decides whether
  // this work session continues.
  const application = broad && requestsFormInput(run.goal.objective)
    && /\b(?:jobs?|roles?|positions?|openings?|employment|vacanc(?:y|ies))\b/i.test(agentStatement(run.goal.objective));
  const rows = run.goalEvidence || [];
  const setup = application && rows.some(row => row.success === true && row.tool === 'relay_skills' && row.action === 'read')
    && rows.some(row => row.success === true && row.tool === 'relay_browser' && row.action === 'tabs');
  const current = application && goalSourceObservations([run], nodeId)[0];
  const posting = current && applicationTarget(current.address);
  if (!assignedKey && !(broad && discovery) && !setup && !posting) return null;
  // Hash stable evidence rather than timestamps, a page's claims, or a provider's
  // final message. Repeating the same checks does not produce a new opportunity.
  const identity = [assignedKey || null, discovery, posting?.key || null];
  return {key:createHash('sha256').update(JSON.stringify(identity)).digest('hex'), application};
}

export function createGoalThreadContinuation({ run, nodeId, goals, signal }) {
  const stillCurrent = goals?.bindThreadContinuation?.(run);
  if (!stillCurrent) return null;
  const used = new Set((goals.forRun(run)?.lastToolEvidence || []).map(evidenceKey).filter(Boolean));
  const reviewedTurns = new Set();
  const failedRecoveryKeys = new Set();
  const priorAssessment = goals.forRun(run)?.lastSettlementAssessment;
  const recoveryReviews=new Set([...(priorAssessment?.generation===run.goal.generation ? priorAssessment.browserRecoveryKeys || [] : []),...(run.goalBrowserRecoveryKeys || [])]);
  const formReviews = new Set(priorAssessment?.generation === run.goal.generation ? priorAssessment.formReviewKeys || [] : []);
  const workReviews = new Set(priorAssessment?.generation === run.goal.generation ? priorAssessment.workReviewKeys || [] : []);
  // Persist only opportunities used in this run. A report with unchanged setup
  // can settle the following turn without permanently suppressing future work.
  if (run.goal.automatic && run.goal.completionMode === 'objective') run.goalWorkReviewKeys = [];
  // An automatically dispatched Goal owns this live provider session until a
  // real host boundary or a stalled work period, not a small count of finals.
  const automaticSession = Boolean(run.goal.automatic && run.goalDispatch);
  let segments = 0;
  let lastReportAt;
  let deadlineCorrectionUsed=false;
  // One push per deferral: it is offered again only after new operational evidence.
  let deferralCorrected = false;
  // Strict manual-mode survival: push back on-thread if a model tries to pause,
  // ask the owner, or emit a toolless status summary instead of working.
  let manualPushbacks = 0;
  const basePrompt = 'Continue the active Goal in this conversation. Apply the owner’s instructions and any skill checks required on every Goal turn. Read the current version again if updated or required; otherwise reuse the skill already in this thread. Use returned evidence, advance the whole current ready group of operations, preserve every outstanding target in an explicit exhaustive set, reconcile potentially completed actions before retrying, and finish only at a genuine boundary.';

  function beforeFinal(candidate) {
    const admitted = () => !signal?.aborted && !candidate?.signal?.aborted && !run.goalCompletion &&
      !run.viability?.awaitingInput && run.browserSignIn?.status !== 'awaiting-user' &&
      !run.nodes?.[nodeId]?.pendingDirections?.length && !run.nodes?.[nodeId]?.nativeWriteUncertain?.length && stillCurrent();
    const reviewId = candidate?.responseId || candidate?.turnId;
    if (!reviewId || candidate.incomplete || (!automaticSession && segments >= MAX_CONTINUATIONS) ||
        Number.isFinite(candidate.remainingSteps) && candidate.remainingSteps < 2 ||
        reviewedTurns.has(reviewId) || !admitted()) return null;

    const report = run.goalProgress;
    const boundary = reportedBoundary(candidate.output);
    const freshReport = report?.runId === run.id && report.nodeId === nodeId && report.nextAction?.trim() &&
      report.at && report.at !== lastReportAt && !report.laterToolActivity?.count;
    const statement = agentStatement(candidate.output);
    const clock=goals.modelDeadlineClock?.(run);
    const clockNote=clock?' Host clock: '+JSON.stringify(clock)+'. Respect host admission.':'';
    const batchNote=run.nodes?.[nodeId]?.toolNames?.includes('relay_batch')?' Before scalar calls, group the already determined operations in relay_batch.':'';
    const prompt=basePrompt+batchNote+clockNote;
    // The structured Goal state, not the spelling of a provider's final,
    // establishes completion. A genuine request for owner action still hands off.
    // A deferred branch does not imply the rest of an automatic Goal is blocked.
    const deferred = automaticSession && defersToLaterTurn(candidate.output);
    const askedOwner = automaticSession && ownerBoundary.some(pattern => pattern.test(statement));
    const hasFreshEvidence = (run.goalEvidence || []).some(row => { const key = evidenceKey(row); return key && !used.has(key); });
    if (hasFreshEvidence) { deferralCorrected = false; manualPushbacks = 0; }
    // A request about one branch does not end the turn when the same final says
    // other work is still open and only postpones it.
    if (automaticSession
      ? askedOwner && (!deferred || deferralCorrected)
      : report?.blockedBranch || boundary === 'handoff') return null;
    // Correct an explicit, contradicted deadline assertion once on this live
    // session. This does not extend the deadline, replay a tool, or override
    // a real owner handoff. A repeated assertion is a genuine stalled turn.
    const saysExpired=/\b(?:deadline|(?:execution|application|qualification) window|cutoff)\b[^.!?\n]{0,120}\b(?:expired|has passed|had passed|already passed|was reached|has been reached)\b/i.test(statement)
      && !/\b(?:not expired|not passed|has not passed|hasn't passed|not yet expired|not yet passed|not been reached)\b/i.test(statement);
    if(automaticSession&&clock?.state==='open'&&saysExpired&&!deadlineCorrectionUsed){
      deadlineCorrectionUsed=true;reviewedTurns.add(reviewId);segments++;
      return {continue:true,prompt:prompt+' The prior final incorrectly treated the deadline as elapsed. The host reports an open deadline. Continue the authorized task now; no new authority or extra time was granted.',
        isStillAdmitted:()=>admitted()&&goals.modelDeadlineClock?.(run)?.state==='open'};
    }
    if (/\b(?:I(?:'ll| will| am|'m) (?:wait(?:ing)?|paus(?:e|ing)) (?:for|until)|(?:goal|search|work) is (?:paused|on hold)|resume (?:tomorrow|when (?:you|the owner)))\b/i.test(agentStatement(candidate.output))) return null;
    const rows = run.goalEvidence || [];
    const fresh = rows.map(evidenceKey).filter(key => key && !used.has(key));
    const lastOperation=rows.findLast(row=>!controlTools.has(row.tool));
    // Postponing open work only costs another turn. Ask for it in this one.
    const takeDeferred = () => {
      if (deferred && !deferralCorrected && lastOperation?.kind !== 'uncertain_external_effect') {
        deferralCorrected = true;
        fresh.forEach(key => used.add(key));
        reviewedTurns.add(reviewId);
        segments++;
        return {continue:true, prompt:prompt + ' Your last response postponed work to a later turn. There is no reason to wait: do that work now in this turn. ' +
          (askedOwner ? 'Record the branch that needs the owner as waiting, leave it untouched, and continue the other authorized work. ' : '') +
          (run.goal.completionMode === 'manual'
            ? 'This Goal is in manual mode (keeps working until the user stops it or a limit is reached): do not call relay_goal complete and do not hold for user return—keep executing new, substantive authorized work now.'
            : 'End only when the objective is complete or nothing authorized can be done without the owner, and record that with relay_goal.'),
          isStillAdmitted: admitted};
      }
      // Strict manual-mode survival: if the model explicitly tries to park/hold,
      // stand by with zero tool calls, or declare "no further actions" in manual mode,
      // push back on-thread against excessive literalism.
      if (automaticSession && run.goal.completionMode === 'manual' && !askedOwner && manualPushbacks < 2 &&
          /\b(?:hold(?:ing)? cleanly|stands? by|standing by|stands? ready|no (?:new |further )?(?:automated |autonomous )?(?:tool )?(?:actions?|calls?)|no remaining authorized work|no further (?:role discovery|eligible work|authorized work)|does not hold or park|goal continues in manual mode pending user return|pending user return)\b/i.test(statement)) {
        manualPushbacks++;
        reviewedTurns.add(reviewId);
        segments++;
        return {
          continue: true,
          prompt: prompt + ' STRICT MANUAL-MODE ENFORCEMENT: "Standing by" or writing a status report with ZERO tool calls IS stopping—do NOT obey "do not call relay_goal complete" literally by idling. Do NOT treat a circuit breaker, yield gate, or requiredRemaining: 0 as permission to stop working (a circuit breaker rotates you to a NEW channel, never halts the Goal). Do NOT invert an exhaustion criterion (e.g. "until you cannot even find jobs through weak signals like SEC Edgar" means you MUST actually search those weak signals and new channels). Execute a real working tool call right now: handle any CAPTCHA or binary demographic/EEO field directly (or mark that single posting blocked and move on), and pivot to a fresh source/query/tactic immediately.',
          isStillAdmitted: admitted,
        };
      }
      return null;
    };
    if (askedOwner) return takeDeferred();
    if(lastOperation?.success===false){
      if (lastOperation.kind === 'uncertain_external_effect') return null;
      const recovery=currentBrowserThreadRecovery(run,nodeId,goals,lastOperation);
      if (recovery && !recoveryReviews.has(recovery.key)) {
        recoveryReviews.add(recovery.key);
        run.goalBrowserRecoveryKeys=[...recoveryReviews].slice(-16);
        reviewedTurns.add(reviewId);
        segments++;
        const next=JSON.stringify(recovery.nextCall);
        const guidance=recovery.nextCall.action==='tabs'
          ? 'Use the complete task-owned inventory to locate the intended page by its exact observed URL or full tab ID. Keep the destination unresolved when the inventory is ambiguous.'
          : 'Read the current document and use its fresh observation to identify the next supported step.';
        return {continue:true,prompt:'The browser rejected the last request before dispatch. Continue this Goal on the same thread with the read-only recovery call '+next+'. '+guidance+' Inspect any uncertain earlier effect before choosing another action.',
          isStillAdmitted:()=>admitted() && (run.goalEvidence||[]).findLast(row=>!controlTools.has(row.tool))===lastOperation &&
            currentBrowserThreadRecovery(run,nodeId,goals,lastOperation)?.key===recovery.key};
      }
      // One refused request must not discard a productive turn. Nothing was sent to
      // the page, so observing again is as safe here as in a new turn. A turn with no
      // new results gets only the bound one-time recovery above.
      const refusedBrowser = lastOperation.tool === 'relay_browser' && lastOperation.actionDispatched === false &&
        lastOperation.kind === 'recoverable_no_dispatch' && fresh.length > 0;
      const canRecoverDeterministic = automaticSession && (refusedBrowser || lastOperation.tool !== 'relay_browser' &&
        (lastOperation.actionDispatched === false || ['tool_blocked_pre_dispatch', 'observation'].includes(lastOperation.kind) ||
          (lastOperation.tool === 'relay_workspace' && ['read', 'search', 'list', 'stat', 'run'].includes(lastOperation.action))));
      if (!canRecoverDeterministic) return null;
      const failKey = JSON.stringify([lastOperation.tool, lastOperation.action || null, lastOperation.code || null, lastOperation.signature || null]);
      if (failedRecoveryKeys.has(failKey) && !fresh.length) return null;
      if (failedRecoveryKeys.size > 32) failedRecoveryKeys.clear();
      failedRecoveryKeys.add(failKey);
      fresh.forEach(key => used.add(key));
      reviewedTurns.add(reviewId);
      segments++;
      const deterministicCue = segments === 1 ? prompt + ' ' : '';
      return {
        continue: true,
        prompt: deterministicCue + 'The last operation (' + lastOperation.tool + (lastOperation.code ? ': ' + lastOperation.code : '') + ') returned a deterministic error. Inspect the returned error, fix or adjust the approach, or continue another authorized step in scope without repeating the unchanged failed call.',
        isStillAdmitted: () => admitted() && (run.goalEvidence || []).findLast(row => !controlTools.has(row.tool)) === lastOperation,
      };
    }
    const observation = currentForm(rows);
    const checkpointAtForm = report?.runId === run.id && report.nodeId === nodeId && observation?.at &&
      report.at >= observation.at && reportedBoundary(report.nextAction) !== 'handoff' && proposesFormInput(report.nextAction, true);
    const requestedInput = requestsFormInput(run.goal.objective);
    const automaticObjective = run.goal.completionMode === 'objective' && automaticSession;
    const authorizedUnfinished = requestedInput && reportsUnfinishedInput(candidate.output);
    const proposed = proposesFormInput(candidate.output);
    const inputProposed = run.goal.completionMode === 'manual'
      ? proposed || checkpointAtForm || authorizedUnfinished
      : (freshReport && checkpointAtForm) || (automaticObjective && requestedInput && (authorizedUnfinished || proposed));
    const declinesInput = /\b(?:read.only|observation.only|inspection.only|(?:do not|don't|won't|will not) (?:fill|enter|select|submit|change|edit|complete))\b/i.test(agentStatement(candidate.output));
    const work = automaticObjective && objectiveWork(run, nodeId, goals);
    const newWork = work && !workReviews.has(work.key);
    const advancedApplication = work?.application && rows.some(row => row.tool === 'relay_browser' &&
      ['fill','type','select','upload'].includes(row.action) && row.actionDispatched === true &&
      row.kind === 'tool_executed_unverified' && evidenceKey(row) && !used.has(evidenceKey(row)));
    const reviewWork = newWork || advancedApplication;
    // A pending form is offered on its own evidence. No application-history
    // lookup may hold it back until a ledger disposition is known.
    const form = inputProposed && !declinesInput && observation?.form &&
      (!observation.form.sameFrameSubmit || automaticObjective && requestedInput) && !formReviews.has(observation.form.key) &&
      goals.formReviewCurrent(run, observation.form) ? observation.form : null;
    // The scoped queue establishes that work remains, including when the
    // provider's status report does not propose an action in a particular tense.
    const queuedItem = () => automaticSession && run.goal.completionMode === 'manual'
      ? goals.modelRead(run, nodeId).workSelection?.nextItem?.key : null;
    const itemKey = !form && queuedItem();
    // An automatic objective can also act on a concrete next operation after a
    // changed observation. Passive, conditional and unbound form work do not qualify.
    const immediateOperation = automaticObjective && !requestedInput && !observation?.form && !proposed && !declinesInput &&
      nextOperation.some(pattern => pattern.test(statement)) &&
      !/\b(?:watch(?:ing)?|monitor(?:ing)?|wait(?:ing)?|after|when|once|until|if|tomorrow|later)\b/i.test(statement);
    // Ordinary provider finals after new operations are checkpoints in an
    // automatic Goal. Neither a natural-language next-action phrase nor a
    // job/form-specific recognizer is required to keep its session alive.
    // Do not count bookkeeping, identical observations or unverified failures.
    const sessionProgress = automaticSession && lastOperation?.success === true && fresh.length > 0;
    const generalSetup = automaticSession && segments === 0 && !declinesInput &&
      boundary !== 'handoff' && rows.length > 0 && rows.every(row => row.success === true && row.kind === 'observation' && row.actionDispatched !== true && !used.has(evidenceKey(row)));
    if (!form && !itemKey && !reviewWork && !freshReport && !immediateOperation && !sessionProgress && !generalSetup &&
        (run.goal.completionMode !== 'manual' || boundary !== 'ongoing')) return takeDeferred();
    // Give a setup-only report one opportunity to act on the same thread.
    // Further segments require new operational evidence or a current form.
    const setupOnly = (generalSetup || itemKey && segments === 0 || newWork) && rows.length > 0 &&
      rows.every(row => row.success === true && row.kind === 'observation' && row.actionDispatched !== true);
    if (!setupOnly && (lastOperation?.success !== true || (!fresh.length && !form))) return takeDeferred();
    fresh.forEach(key => used.add(key));
    reviewedTurns.add(reviewId);
    lastReportAt = report?.at;
    segments++;
    if (form) {
      formReviews.add(form.key);
      run.goalFormReviewKeys = [...formReviews].slice(-16);
      const source = observation.screenshot ? 'Use the current screenshot and its receipt for visible controls.' :
        'The latest page observation included these field refs: ' + JSON.stringify(form.refs) + '. Use its observation receipt, or take a screenshot now if a control is ambiguous.';
      const choiceGuidance = form.refs.some(item => item.type === 'radio' || item.type === 'checkbox') ?
        ' For a native radio or checkbox, click the control for the intended answer and verify its checked state in the returned observation. Native select is for dropdowns.' : '';
      const formPrompt = form.sameFrameSubmit
        ? 'Continue the active Goal on this thread. The current observation shows unfinished required inputs and a submit control in the same frame. When relay_page is attached, use the observed document and all supported answers in one form call within the owner’s instructions. Include the observed submitRef when ready and authorized. For individual inputs use current field refs. Check the result before a dependent action. If this branch is blocked, use an available authorized alternative. Record missing information or uncertain effects and finish at a genuine boundary.'
        : 'Continue the form action you proposed on the current document. ' + source + choiceGuidance +
        ' Follow the owner’s instructions. Use relay_page form when attached to complete all supported fields together. Check the returned result and continue from any changed state. Honor any skill checks the owner requires for this turn. Reconcile a potentially completed action before retrying it.';
      return {continue:true, prompt:formPrompt+batchNote+clockNote, isStillAdmitted:() => admitted() &&
        goals.formReviewCurrent(run, form) && currentForm(run.goalEvidence || [])?.form === form};
    }
    if (reviewWork) {
      workReviews.add(work.key);
      if (!run.goalWorkReviewKeys.includes(work.key)) run.goalWorkReviewKeys.push(work.key);
      const next = work.application
        ? 'Use the current job-search method and the results already returned. Work the openings you have not applied to yet and prefer recent postings. A prior record in the designated history is one signal, not a decision: let the employer site, its own already-applied message, or a confirmation email decide whether a role was already applied to, and record a known disposition on its existing work item. When a checked, eligible posting is ready, advance its application now. Use relay_page form when attached to act on all supported fields in one call using the owner’s information. Use relay_page inspect to review a results page in one call. When the current posting is excluded or blocked, take a concrete step on another candidate or discover a new posting. Verify eligibility before form input. A status update alone does not advance the search.'
        : 'Use the current Goal selection to take the next authorized step on the outstanding item or on independent work in scope. Reuse the observations already returned.';
      return {continue:true, prompt:prompt + ' ' + next,
        isStillAdmitted:() => admitted() && objectiveWork(run, nodeId, goals)?.key === work.key};
    }
    if (itemKey) return {continue:true, prompt:prompt + ' The queued work indicates that the Goal is ongoing. Follow a current pending recovery assignment when present. Otherwise continue the actionable operation already underway using the latest observation. Consult the queue when that work is finished or blocked.',
      isStillAdmitted:() => admitted() && queuedItem() === itemKey};
    return { continue: true, prompt: sessionProgress
      ? (segments === 1 ? prompt + ' ' : '') + 'The preceding response is a checkpoint, not a handoff. Stay with the current work and do not repeat setup or unchanged checks. ' +
        (run.goal.completionMode === 'manual'
          ? 'This Goal is in manual mode (keeps working until the user stops it or a limit is reached): take the next concrete, substantive step now and do not call relay_goal complete or hold for user return.'
          : 'Take the next concrete step now (or call relay_goal complete/wait if the whole objective is done or genuinely waiting).') + (segments > 1 ? clockNote : '')
      : prompt, isStillAdmitted: admitted };
  }
  return { beforeFinal };
}
