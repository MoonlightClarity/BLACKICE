const MAX_CONTINUATIONS = 3;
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
  /\b(?:after|when|once|until) (?:you|the owner) (?:have |can |do )?(?:respond|reply|confirm|approve|provide|sign|enter|choose|return)\b/i,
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
const ongoingWork = [
  /\bnext (?:useful )?(?:step|action|operation) (?:is|will be)\b/i,
  /\bI(?:'ll| will) (?:continue|check|inspect|verify|proceed|open|move)\b/i,
  /\b(?:still (?:needs?|requires?)|(?:still|remains?) (?:incomplete|unfinished|unresolved|unsubmitted|pending))\b/i,
];

function reportedBoundary(output) {
  if (typeof output !== 'string') return 'unspecified';
  // Quoted material is evidence from a source, not the agent's proposed next action.
  const text = output.replace(/^\s*>.*$/gm, '').replace(/\x60\x60\x60[\s\S]*?\x60\x60\x60|\x60[^\x60\n]+\x60/g, '')
    .replace(/"[^"\n]*"|“[^”]*”|‘[^’]*’|(?<!\w)'[^'\n]+'(?!\w)/g, '')
    .replace(/https?:\/\/\S+/g, '').replace(/[*_]/g, '').replaceAll('’', "'");
  if (text.includes('?') || ownerBoundary.some(pattern => pattern.test(text)) ||
      finalBoundary.some(pattern => pattern.test(text))) return 'handoff';
  return ongoingWork.some(pattern => pattern.test(text)) ? 'ongoing' : 'unspecified';
}

export function createGoalThreadContinuation({ run, nodeId, goals, signal }) {
  const stillCurrent = goals?.bindThreadContinuation?.(run);
  if (!stillCurrent) return null;
  const used = new Set((goals.forRun(run)?.lastToolEvidence || []).map(evidenceKey).filter(Boolean));
  const reviewedTurns = new Set();
  let segments = 0;
  let lastReportAt;
  const prompt = 'Continue the active Goal in this same conversation. Apply the owner’s current instructions, including any skill checks required on every Goal turn. Read the current version of each skill the owner requires for this turn using relay_skills; a previous turn’s receipt cannot satisfy that requirement. Use the evidence already returned and perform the next useful authorized operation. Reconcile any potentially completed action before retrying it. Record progress when useful and finish at a genuine boundary.';

  function beforeFinal(candidate) {
    const admitted = () => !signal?.aborted && !candidate?.signal?.aborted && !run.goalCompletion &&
      !run.nodes?.[nodeId]?.pendingDirections?.length && !run.nodes?.[nodeId]?.nativeWriteUncertain?.length && stillCurrent();
    if (!candidate?.turnId || candidate.incomplete || segments >= MAX_CONTINUATIONS ||
        reviewedTurns.has(candidate.turnId) || !admitted()) return null;

    const report = run.goalProgress;
    const boundary = reportedBoundary(candidate.output);
    const freshReport = report?.runId === run.id && report.nodeId === nodeId && report.nextAction?.trim() &&
      report.at && report.at !== lastReportAt && !report.laterToolActivity?.count;
    if (report?.blockedBranch || boundary === 'handoff' ||
        (!freshReport && (run.goal.completionMode !== 'manual' || boundary !== 'ongoing'))) return null;

    const rows = run.goalEvidence || [];
    const lastOperation = rows.findLast(row => !controlTools.has(row.tool));
    const fresh = rows.map(evidenceKey).filter(key => key && !used.has(key));
    if (lastOperation?.success !== true || !fresh.length) return null;
    fresh.forEach(key => used.add(key));
    reviewedTurns.add(candidate.turnId);
    lastReportAt = report?.at;
    segments++;
    return { continue: true, prompt, isStillAdmitted: admitted };
  }
  return { beforeFinal };
}
