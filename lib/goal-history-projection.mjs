import {createHash} from 'node:crypto';

const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value);
const sha256 = value => createHash('sha256').update(value).digest('hex');

function dispatchGroup(run) {
  const binding = run?.goalDispatch, goal = run?.goal, taskId = run?.taskId || run?.id;
  if (!validId(run?.id) || !validId(taskId) || run.kind !== 'continuation'
    || run.retryOf || run.userRequestRunId || !binding || !goal || goal.automatic !== true
    || !validId(goal.id) || binding.conversationId !== taskId || binding.goalId !== goal.id
    || !Number.isSafeInteger(goal.generation) || goal.generation < 0 || binding.generation !== goal.generation
    || typeof goal.objective !== 'string' || !goal.objective.trim() || goal.objective.length > 50000
    || typeof run.input !== 'string' || !run.input || run.input.length > 50000) return null;
  return JSON.stringify([taskId, goal.id, goal.generation, goal.objective]);
}

/** Compact only attributed automatic requests in an archive-backed projection.
 * The caller retains the exact full transcript. User directions, reports and
 * tool evidence are separate records and are never projected by this helper. */
export function goalDispatchInputProjection(runs, {useTurnHeaders = false} = {}) {
  const projected = new Map();
  if (!Array.isArray(runs)) return projected;
  const inputSources = new Set(runs.map(run => run?.userRequestRunId || run?.retryOf).filter(Boolean));
  const counts = new Map(), groups = new Map();
  for (const run of runs) if (validId(run?.id)) counts.set(run.id, (counts.get(run.id) || 0) + 1);
  for (const run of runs) {
    const key = dispatchGroup(run);
    if (!key || counts.get(run.id) !== 1) continue;
    const group = groups.get(key) || [];
    group.push(run); groups.set(key, group);
  }
  let groupNumber = 0;
  for (const group of groups.values()) {
    const first = group[0], label = 'D' + (++groupNumber);
    let needsLegend = true;
    // Keep both boundary requests verbatim, including each changed objective
    // or generation. Only redundant middle host requests use archive locators.
    for (const run of group.slice(1, -1)) {
      if (inputSources.has(run.id)) continue;
      const locator = {source: 'host-goal-dispatch', authority: 'none', runId: run.id,
        conversationId: run.goalDispatch.conversationId, goalId: run.goal.id, generation: run.goal.generation,
        originalChars: run.input.length, inputSha256: sha256(run.input)};
      const text = '[Repeated automatic Goal request omitted from this checkpoint; exact input remains in the linked original transcript. '
        + JSON.stringify(locator) + ']';
      if (text.length >= run.input.length) continue;
      // A standalone locator carries its own identities. The archive-backed
      // transcript also supplies an exact TURN/run and task/conversation header.
      let selected = text;
      if (useTurnHeaders) {
        const legend = needsLegend
          ? `[${label}: archived host-goal-dispatch, authority none. Rows give originalChars and inputSha256 for the enclosing TURN and task. Goal ${first.goal.id}, generation ${first.goal.generation}, first TURN ${first.id}. Exact input remains in the linked original transcript.]\n`
          : '';
        const compact = legend + `[${label} ${locator.originalChars} ${locator.inputSha256}]`;
        if (compact.length < text.length) {
          selected = compact;
          needsLegend = false;
        }
      }
      projected.set(run.id, selected);
    }
  }
  return projected;
}

// A fresh automatic dispatch can recover older work from the exact archive.
// Keep human inputs and directions in the prompt. A chain of old assistant
// progress reports is unnecessary when the current goal and receipts survive.
export function goalRecoveryHistory(runs, nodeId, binding, currentGoal) {
  if (!validId(binding?.conversationId) || !validId(binding.goalId)
    || !Number.isSafeInteger(binding.generation) || binding.generation < 0
    || new Set(runs.map(run => run.id)).size !== runs.length) return null;
  if (currentGoal && (currentGoal.id !== binding.goalId || currentGoal.generation !== binding.generation
    || !['active', 'waiting'].includes(currentGoal.status)
    || typeof currentGoal.objective !== 'string' || !currentGoal.objective.trim() || currentGoal.objective.length > 50000)) return null;

  // Without the live controller, only the exact saved generation can establish
  // which work period is active. A bare future generation is not a resume.
  const latest = runs.findLast(run => run?.goalDispatch?.conversationId === binding.conversationId
    && run.goalDispatch.goalId === binding.goalId && run.goalDispatch.generation === binding.generation);
  const activeGroup = dispatchGroup(latest);
  if (!currentGoal && !activeGroup) return null;

  const groups = new Map();
  for (const run of runs) {
    const group = dispatchGroup(run);
    if (!group || run.goalDispatch.conversationId !== binding.conversationId
      || run.goal.id !== binding.goalId) continue;
    if (run.goal.generation > binding.generation) continue;
    if (!currentGoal && group !== activeGroup) continue;
    if (currentGoal && run.goal.generation === binding.generation && run.goal.objective !== currentGoal.objective) continue;
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(run);
  }

  const matching = new Set(), recent = new Set(), boundaries = new Set();
  for (const periods of groups.values()) {
    if (periods.length < 3) continue;
    for (const run of periods) matching.add(run);
    boundaries.add(periods[0]);
    for (const run of periods.slice(-2)) recent.add(run);
  }
  if (!matching.size) return null;
  const inputSources = new Set(runs.map(run => run.userRequestRunId || run.retryOf).filter(Boolean));
  const projected = [];
  for (const run of runs) {
    if (!matching.has(run)) {
      projected.push(run);
      continue;
    }
    const events = (run.events || []).filter(event => event.nodeId === nodeId);
    const lastReport = recent.has(run) && events.findLast(event =>
      event.data?.type === 'message' &&
      (event.data.phase !== 'commentary' || event.data.source === 'goal-continuation-start-failure') &&
      (event.data.text || event.data.item?.text));
    const kept = events.filter(event => event === lastReport ||
      (event.data?.type === 'steer' && event.data.accepted !== false));
    if (boundaries.has(run) || recent.has(run) || kept.length || inputSources.has(run.id)) {
      // The first request preserves each historical objective and generation.
      // An older node result must not reintroduce the archived assistant report.
      projected.push({...run, events: kept, nodes: recent.has(run) ? run.nodes : {}});
    }
  }
  return {runs: projected, olderPeriods: matching.size - recent.size};
}
