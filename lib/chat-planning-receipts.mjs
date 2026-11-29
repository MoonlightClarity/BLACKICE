// The planning phase has no tools. Its cited IDs must come from the same
// evidence supplied to the provider. The operational Directory keeps its full
// ledger, and determines readiness and completion from that original state.
const MAX_RECEIPTS = 32;

export function unresolvedPlanningEffect(row) {
  return row.state === 'unknown' && row.observationOnly !== true && row.canLinkRead !== true;
}

function recordCitations(record, add) {
  for (const id of record?.receipts || []) add(id);
  for (const check of record?.checkResults || []) if (check.receipt) add(check.receipt);
  for (const candidate of record?.qualification?.candidateRows || []) if (candidate.sourceReceipt) add(candidate.sourceReceipt);
}

export function planningReceiptEvidence(snapshot, decision, groundingChoice) {
  const rows = (Array.isArray(snapshot.receipts) ? snapshot.receipts : []).filter(row => row?.taskId === snapshot.taskId);
  const project = ({id,state,actionId,linkedByActionId,tool,success,code,observationOnly,canLinkRead,failure,actionDispatched}) =>
    ({id,state,actionId,tool,success,code,observationOnly,canLinkRead,...(linkedByActionId?{linkedByActionId}:{}),
     ...(failure ? {failure,...(typeof actionDispatched==='boolean'?{actionDispatched}:{})} : {})});
  if (rows.length <= MAX_RECEIPTS) return {receipts:rows.map(project)};

  const byId = new Map(rows.map(row => [row.id,row]));
  const selected = new Set(), cited = new Set();
  const keep = id => { if (selected.size < MAX_RECEIPTS && byId.has(id)) selected.add(id); };
  const cite = id => { if (byId.has(id)) cited.add(id); };
  const focus = snapshot.focus;
  const atFocus = row => Boolean(focus) && (row.actionId === focus || row.linkedByActionId === focus);
  const failed = row => row.state === 'returned' && row.success === false;

  // An active focus can be ineligible even when ready[] is empty. Preserve
  // an exact blocker before choosing any citable, returned observations.
  keep(rows.findLast(row => row.actionId === focus && unresolvedPlanningEffect(row))?.id);
  for (const id of groundingChoice?.sourceRefs || []) cite(id);
  for (const id of decision?.match(/\breceipt-[1-9]\d*\b/g) || []) cite(id);
  for (const id of cited) keep(id);

  keep(rows.findLast(row => atFocus(row) && row.failure?.kind==='uncertain_external_effect')?.id);
  keep(rows.findLast(atFocus)?.id);
  keep(rows.findLast(row => atFocus(row) && failed(row))?.id);
  keep(rows.findLast(row => atFocus(row) && row.state === 'returned' && row.success === true)?.id);
  keep(rows.findLast(unresolvedPlanningEffect)?.id);
  keep(rows.findLast(failed)?.id);
  keep(rows.at(-1)?.id);

  const byAction = new Map((snapshot.actions || []).map(action => [action.id,action]));
  const actionOrder = new Set([focus, ...(snapshot.ready || []), ...byAction.keys()]);
  for (const id of snapshot.planningChoice?.sourceRefs || []) cite(id);
  const actions = [...actionOrder].map(id => byAction.get(id)).filter(Boolean);
  for (const action of actions) for (const id of action.sourceRefs || []) cite(id);
  for (const action of actions) recordCitations(action.observation, cite);
  for (const action of actions) {
    const notes = action.notes || [];
    for (let i = notes.length - 1; i >= 0; i--) recordCitations(notes[i], cite);
  }
  for (const id of cited) keep(id);

  // Match Directory's short recent context, then give other actions a
  // representative result before using the remaining places for recent rows.
  const latest = new Map();
  for (const row of rows) {
    if (row.actionId) latest.set(row.actionId,row.id);
    if (row.linkedByActionId) latest.set(row.linkedByActionId,row.id);
  }
  for (const row of rows.slice(-8).reverse()) keep(row.id);
  for (const id of actionOrder) keep(latest.get(id));
  for (let i = rows.length - 1; i >= 0 && selected.size < MAX_RECEIPTS; i--) keep(rows[i].id);

  let omittedUnresolvedEffects = 0, omittedFailedReturns = 0, omittedCited = 0;
  const receipts = [];
  for (const row of rows) {
    if (selected.has(row.id)) { receipts.push(project(row)); continue; }
    if (unresolvedPlanningEffect(row)) omittedUnresolvedEffects++;
    if (failed(row)) omittedFailedReturns++;
    if (cited.has(row.id)) omittedCited++;
  }
  return {receipts, receiptCoverage:{
    total:rows.length, included:receipts.length, omitted:rows.length - receipts.length,
    omittedCited, omittedUnresolvedEffects, omittedFailedReturns,
    source:'bounded-planning-view', history:'The full Directory retains the omitted receipts.'
  }};
}
