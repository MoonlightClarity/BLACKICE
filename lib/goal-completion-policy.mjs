import {createHash} from 'node:crypto';

const CRITERIA_LIMIT = 32;
// One saved criterion may hold a long "done when" paragraph; the total stays
// bounded by the same envelope as the objective it completes.
const CRITERION_TEXT_LIMIT = 20000;
const CRITERIA_TEXT_LIMIT = 50000;
const EVIDENCE_TEXT_LIMIT = 4000;
const EVIDENCE_TOTAL_LIMIT = 20000;
const SCOPE_TEXT_LIMIT = 4000;
const fail = (message, code = 'GOAL_COMPLETION_INVALID', status = 400, details = {}) =>
  Object.assign(new Error(message), {code, status, ...details});
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Normalize owner options only; callers preserve omitted fields when editing a goal. */
export function normalizeGoalCompletionOptions(input = {}) {
  if (!isRecord(input)) throw fail('Goal completion settings must be an object.');
  const completionMode = input.completionMode === undefined ? 'objective' : input.completionMode;
  if (!['objective', 'manual'].includes(completionMode))
    throw fail('Goal completion mode must be objective or manual.');
  const source = input.completionCriteria === undefined ? [] : input.completionCriteria;
  if (!Array.isArray(source) || source.length > CRITERIA_LIMIT)
    throw fail('Goal completion criteria must be an array of at most 32 requirements.');
  const seen = new Set();
  let totalLength = 0;
  const completionCriteria = source.map((value, index) => {
    if (typeof value !== 'string' || !value.trim() || value.includes('\0') || value.length > CRITERION_TEXT_LIMIT)
      throw fail('Completion criterion ' + (index + 1) + ' must contain 1 to 20,000 characters.');
    const normalized = value.trim();
    if (seen.has(normalized)) throw fail('Goal completion criteria must not contain duplicate requirements.');
    seen.add(normalized);
    totalLength += normalized.length;
    return normalized;
  });
  if (totalLength > CRITERIA_TEXT_LIMIT)
    throw fail('Goal completion criteria must contain at most 50,000 characters in total.');
  return {completionMode, completionCriteria};
}

/** IDs follow normalized text, so reordering preserves evidence and edits invalidate it. */
export function goalCompletionChecklist(goal = {}) {
  const {completionCriteria} = normalizeGoalCompletionOptions(goal);
  return completionCriteria.map(text => ({
    id: 'criterion_' + createHash('sha256').update(text).digest('hex'),
    text,
  }));
}

function normalizeScopeRationale(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.includes('\0') || value.length > SCOPE_TEXT_LIMIT)
    throw fail('Scope rationale must be text of at most 4,000 characters.', 'GOAL_COMPLETION_REPORT_INVALID');
  return value.trim() || null;
}

/**
 * Validate a completion claim, not progress/wait/control calls.
 * Evidence remains an agent claim: structural coverage does not verify its truth.
 */
export function validateGoalCompletionReport(goal, args = {}) {
  const policy = normalizeGoalCompletionOptions(goal);
  if (policy.completionMode === 'manual')
    throw fail('This goal keeps working until the owner stops it, its deadline, or an existing runtime limit. Report progress instead of completing it.',
      'GOAL_COMPLETION_MANUAL', 409);
  if (!isRecord(args)) throw fail('Goal completion report must be an object.', 'GOAL_COMPLETION_REPORT_INVALID');
  const checklist = goalCompletionChecklist(policy);
  const expected = new Set(checklist.map(row => row.id));
  const rows = args.criteriaEvidence === undefined ? [] : args.criteriaEvidence;
  if (!Array.isArray(rows) || rows.length > CRITERIA_LIMIT)
    throw fail('Completion evidence must be an array of at most 32 criterion reports.', 'GOAL_COMPLETION_REPORT_INVALID');
  const received = new Map();
  let totalLength = 0;
  for (const row of rows) {
    if (!isRecord(row) || typeof row.criterionId !== 'string' || !row.criterionId.trim())
      throw fail('Each completion evidence entry needs a criterionId from the current goal checklist.', 'GOAL_COMPLETION_REPORT_INVALID');
    const criterionId = row.criterionId.trim();
    if (!expected.has(criterionId))
      throw fail('Completion evidence names a criterion that is not in the current goal. Read the goal and use its current criterion IDs.',
        'GOAL_COMPLETION_CRITERIA_CHANGED', 409, {criterionId});
    if (received.has(criterionId))
      throw fail('Provide completion evidence only once for each criterion.', 'GOAL_COMPLETION_REPORT_INVALID');
    if (typeof row.evidence !== 'string' || !row.evidence.trim() || row.evidence.includes('\0') || row.evidence.length > EVIDENCE_TEXT_LIMIT)
      throw fail('Each criterion needs nonblank evidence of at most 4,000 characters.', 'GOAL_COMPLETION_REPORT_INVALID');
    const evidence = row.evidence.trim();
    totalLength += evidence.length;
    received.set(criterionId, evidence);
  }
  if (totalLength > EVIDENCE_TOTAL_LIMIT)
    throw fail('Completion evidence must contain at most 20,000 characters in total.', 'GOAL_COMPLETION_REPORT_INVALID');
  const missingCriterionIds = checklist.filter(row => !received.has(row.id)).map(row => row.id);
  if (missingCriterionIds.length)
    throw fail('Completion needs supporting evidence for every saved criterion. Read the goal checklist and address the missing requirements.',
      'GOAL_COMPLETION_CRITERIA_REQUIRED', 409, {missingCriterionIds});
  const scopeRationale = normalizeScopeRationale(args.scopeRationale);
  if (!checklist.length && !scopeRationale)
    throw fail('Completion needs a scopeRationale explaining why the work performed sufficiently covers the whole objective and why no meaningful authorized next step remains.',
      'GOAL_COMPLETION_SCOPE_REQUIRED', 409);
  return {
    criteriaEvidence: checklist.map(row => ({criterionId: row.id, evidence: received.get(row.id)})),
    scopeRationale,
  };
}

/** Guidance for the acting agent; there is no separate judge or semantic keyword gate. */
export function goalCompletionInstructions(goal = {}) {
  const {completionMode} = normalizeGoalCompletionOptions(goal);
  const checklist = goalCompletionChecklist(goal);
  const guidance = [
    'Completion settings are owner-controlled. Follow the whole original objective and the owner\'s current instructions. Saved completion criteria supplement that objective; they do not replace or narrow it.',
    'A completed batch or a failed approach does not by itself establish that the goal is finished. Continue useful authorized work when another meaningful step remains. Respect the owner\'s explicit bounds; do not invent minimum counts, required categories or sources, or a requirement to exhaust every imaginable option.',
  ];
  if (checklist.length) guidance.push('Saved completion checklist (use id as criterionId in reports): ' + JSON.stringify(checklist));
  if (completionMode === 'manual') {
    guidance.push('Stopping mode: keeps working until the owner stops the goal, its configured deadline, or an existing runtime limit. The owner—not the model—decides when to stop. Do not call relay_goal complete, do not stop working or "hold cleanly" because a slice, batch, or milestone feels satisfactory, do not stop searching because a source ran dry or got hard, and do not wait for user return with "no further action" summaries. ' +
      (checklist.length
        ? (goal.completionCriteriaSource === 'agent'
          ? 'The saved checklist holds your current rolling batch milestones; completing them NEVER ends this Goal—immediately call relay_goal set_done_when with the next substantive milestone and keep executing. '
          : 'Saved owner criteria guide each wave of work, but completing them NEVER ends a manual-mode Goal—keep executing new, substantive authorized work every turn. ')
        : 'No owner "done when" criteria are saved: call relay_goal set_done_when to write specific, observable rolling batch milestones for your current work, and replace them with the next milestone as soon as each batch is verified. ') +
      'Keep executing new, substantive authorized work every turn (such as pivoting to fresh queries/sources or building and verifying the next real improvement). Never pause over a CAPTCHA or binary demographic/EEO field. Report concrete progress and the next useful step; do not invent busywork or fake progress. This mode adds no action approvals.');
  } else if (checklist.length) {
    guidance.push('Stopping mode: finish when the whole objective and every saved criterion are met. ' +
      (goal.completionCriteriaSource === 'agent' ? 'These criteria were authored by the agent via relay_goal set_done_when and may be refined as you learn more without shrinking the user\'s objective. ' : '') +
      'For relay_goal complete, include criteriaEvidence with one {criterionId, evidence} entry for each current checklist ID. Describe the supporting observed result, not just the requirement. Each evidence entry may contain up to 4,000 characters, with at most 20,000 in total. scopeRationale is optional; do not add a generic scope hurdle beyond the objective and criteria.');
  } else {
    guidance.push('Stopping mode: finish when the whole objective is achieved. No owner "done when" criteria are saved. Early in the Goal, call relay_goal set_done_when with specific, observable, live-verifiable criteria covering the whole objective (you may edit them as you learn more, never shrinking scope or substituting a single quick edit). For relay_goal complete without criteria, include a nonblank scopeRationale of at most 4,000 characters explaining why the work performed adequately covers the objective, why any agent-selected limits are justified, and why no meaningful authorized next step remains. Select a finite scope appropriate to the request; do not substitute a smaller convenient task or treat inability to finish one branch as proof that no work remains.');
  }
  if (completionMode === 'objective') guidance.push('Once you have verified the whole objective and finished your other tool work, call relay_goal complete with the observed evidence before your final reply. The accepted report records completion for this Goal.');
  guidance.push('Completion evidence and scope rationale are saved agent claims, not independent verification. Ground claims in observed results and keep failed, blocked or unknown outcomes distinct from successful completion.');
  return guidance.join('\n\n');
}
