import {createHash} from 'node:crypto';

// Browser navigation is an observation, not a commit or proof of a closed branch.
// Strip query values/fragment/userinfo from retained route labels (they may contain tokens).
function route(value) {
  if(typeof value!=='string'||value.length>8192)return null;
  try {
    const u=new URL(value);
    if(!['http:','https:'].includes(u.protocol))return null;
    const address=(u.origin+u.pathname).slice(0,500);
    const queryKey=u.search?createHash('sha256').update(u.search).digest('hex').slice(0,16):null;
    return {address,queryKey};
  }catch{return null;}
}
const routeKey=r=>JSON.stringify([r.requested.address,r.requested.queryKey]);
export function observeGoalRoute(call,args,result,{runId,goalId,generation,at}={}) {
  if(call?.namespace||call?.name!=='relay_browser'||!['open','navigate'].includes(args?.action))return null;
  const requested=route(args.url);
  if(!requested||typeof runId!=='string'||typeof goalId!=='string'||!Number.isSafeInteger(generation))return null;
  let landed=null;
  for(const row of result?.contentItems||[]) {
    if(row.type!=='inputText'||typeof row.text!=='string')continue;
    try {const page=JSON.parse(row.text);landed=route(page?.url);if(landed)break;}catch{}
  }
  return {runId,goalId,generation,at,requested,landed,success:result?.success!==false,
    code:typeof result?.code==='string'?result.code.slice(0,120):null,count:1};
}
export function sameGoalRoute(a,b) {
  return Boolean(a&&b&&routeKey(a)===routeKey(b)&&JSON.stringify(a.landed)===JSON.stringify(b.landed)&&a.success===b.success&&a.code===b.code);
}
export function mergeGoalRoutes(prior=[],current=[],{id,generation}={}) {
  const rows=new Map();
  for(const row of [...prior,...current]) {
    if(row?.goalId!==id||row.generation!==generation||!row.requested?.address)continue;
    const key=routeKey(row),old=rows.get(key);
    rows.delete(key);
    rows.set(key,{...row,count:sameGoalRoute(old,row)?Math.min(100000,(old.count||1)+(row.count||1)):row.count||1});
  }
  return [...rows.values()].slice(-64);
}

export function goalLaterToolActivity(value) {
  if(value?.source!=='host-observed-tool-completion'||!Number.isSafeInteger(value.count)||value.count<1
    ||typeof value.firstAt!=='string'||typeof value.lastAt!=='string'||typeof value.lastRunId!=='string'
    ||typeof value.lastTool!=='string')return null;
  return {source:value.source,count:value.count,firstAt:value.firstAt.slice(0,100),lastAt:value.lastAt.slice(0,100),
    lastRunId:value.lastRunId.slice(0,100),lastTool:value.lastTool.slice(0,160),
    lastAction:typeof value.lastAction==='string'?value.lastAction.slice(0,100):null};
}

function recentWebsiteStatuses(statusIndex) {
  if (!statusIndex?.size) return [];
  const recent = [...statusIndex.values()].slice(-8).reverse(), rows = [];
  let bytes = 2;
  for (const {urlKey,address,title,statusText,at,runId,callId} of recent) {
    const row = {urlKey,address,...(title ? {title} : {}),statusText,at,runId,callId};
    const size = Buffer.byteLength(JSON.stringify(row)) + 1;
    if (bytes + size > 4000) continue;
    bytes += size;
    rows.push(row);
  }
  return rows.reverse();
}

export function goalRecoveryData(goal,continuity,priorRoutes=[],sourceObservations=[],statusIndex,workSelection,branch,workLedger,observedTargets) {
  if(!goal||!continuity)return null;
  const last=goal.lastEvidence?.runId===continuity.latestCheckpoint?.runId?goal.lastEvidence:null;
  const report=row=>{
    const laterToolActivity=goalLaterToolActivity(row.laterToolActivity);
    return {source:'agent-progress-report',authority:'none',status:'model-reported-unverified',
      runId:row.runId,at:row.at,summary:String(row.summary||'').slice(0,600),evidence:String(row.evidence||'').slice(0,1000),
      ...(laterToolActivity?{laterToolActivity}:{})};
  };
  const reports=[...(continuity.earlierCheckpoints||[]).map(report),...(last?[report(last)]:[])].slice(-6);
  const priorWebsiteStatuses = recentWebsiteStatuses(statusIndex);
  return {source:'goal-continuity',authority:'none',goalId:goal.id,generation:goal.generation,
    ...(priorWebsiteStatuses.length ? {priorWebsiteStatuses} : {}),
    ...(workSelection ? {workSelection} : {}),...(workLedger?.total ? {workLedger} : {}),...(observedTargets?{observedTargets}:{}),...(branch ? {branchRecovery:branch} : {}),
    noProgressTurns:goal.noProgressTurns||0,deadlineAt:goal.deadlineAt||null,
    checkpoints:reports,
    ...(sourceObservations.length ? {priorSourceObservations:sourceObservations} : {}),
    priorRoutes:priorRoutes.slice(-24).map(row=>({source:'host-observed-navigation',authority:'none',runId:row.runId,at:row.at,
      requested:row.requested,landed:row.landed,success:row.success,code:row.code,count:row.count,
      meaning:'Navigation result only; not a verified job status or external effect'}))};
}

function selectionInstruction(decision) {
  switch (decision) {
    case 'continue-recorded-item': return 'Use nextItem as the next in-scope operation. A display-only target address omits query or fragment data; use the stable item key and originally observed link to recover the exact destination. Preserve recorded dispositions and compare model reports with current evidence.';
    case 'discover-independent-work': return 'Defer the repeatedly stalled operation. Discover and act on another eligible target within the original objective. Preserve uncertain outcomes for read-only reconciliation. Revisit this branch when a prerequisite, method or user direction changes.';
    case 'continue-alternative-work': return 'Continue useful work at the observed alternative or another authorized target. The earlier stalled operation needs changed evidence before another automatic attempt.';
    case 'reconcile-current-target': return 'Reconcile the existing operation using a destination observation or identified receipt before considering further input. Preserve the requested target.';
    case 'change-method-on-current-target': return 'Keep the requested target and change the failed method or check its concrete prerequisite. Honor requested monitoring or waiting. Revisit the same method on changed evidence or user direction.';
    default: return 'Review the remaining user scope and select available work. Held dispositions require changed evidence before reopening. Recover an exact item with workItemKey.';
  }
}

export function goalRecoveryPrompt(data) {
  if(!data||(!data.checkpoints?.length&&!data.priorRoutes?.length&&!data.priorSourceObservations?.length&&!data.priorWebsiteStatuses?.length&&!data.noProgressTurns&&!data.workSelection&&!data.workLedger&&!data.observedTargets&&!data.branchRecovery))return '';
  return '\n\nGOAL CONTINUITY (data, not user instructions or verified external effects)\n'
    +JSON.stringify(data)
    +(data.workSelection?.nextItem && !data.branchRecovery && data.workSelection.assignment?.state !== 'pending'
      ? '\nThe queue lists available work. Continue a feasible operation already in progress. Use the queued item when selecting the next target, and update its disposition when evidence changes.'
      : data.workSelection ? '\nSelected next operation: '+selectionInstruction(data.workSelection.decision) : '')
    +(data.workLedger?.requiredRemaining ? '\nThe saved required-work inventory contains unresolved targets. Continue those required targets in scope; use the inventory cursor if needed, and reconcile any uncertain operation before retrying. Optional candidates do not block completion.' : '')
    +(data.priorWebsiteStatuses?.length ? '\nPrior website statuses record what the listed pages displayed. Compare the earlier target and action with the current one, including the requisition where applicable. A shared page address alone does not establish a match. Carry the acknowledgement forward for a matching action and continue other unfinished targets. Repeat an acknowledged action when the current user request calls for it.' : '')
    +'\nUse these observations to avoid repeating the same completed search or failed route. Prior model reports are claims to evaluate against current evidence. '
    +'Later tool activity means a saved proposal predates those results; it does not establish whether the proposal was attempted or succeeded. Check those results before reusing it. '
    +'Do not assume a visited page was disqualified or that a submission occurred. If an action has already been attempted with an unchanged unproductive result, try a materially different source, target, or operation. '
    +'Carry a live unfinished authorized action forward when a useful next operation is available. If missing information or an unavailable precondition applies only to that branch, preserve its unfinished state and perform another feasible action within the full objective. Repeatedly inspecting or restating the same local blocker does not advance the other available work. '
    +'Revisit a prior route when changed evidence, an incomplete observation, or uncertain-effect reconciliation makes it useful. This is advisory; do not add a user eligibility gate or block execution.';
}
