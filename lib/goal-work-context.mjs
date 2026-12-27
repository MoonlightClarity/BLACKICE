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
      meaning:'Navigation result only; not a verified outcome or external effect'}))};
}

function selectionInstruction(decision) {
  switch (decision) {
    case 'continue-recorded-item': return 'Use nextItem next; preserve recorded dispositions and check current evidence.';
    case 'discover-independent-work': return 'Defer the stalled operation and act on another eligible target in scope; reconcile uncertain outcomes before retrying.';
    case 'continue-alternative-work': return 'Continue the observed alternative or another authorized target; wait for changed evidence before retrying the stalled step.';
    case 'reconcile-current-target': return 'Reconcile the existing operation using destination evidence or its receipt before retrying input on this target.';
    case 'change-method-on-current-target': return 'Keep the target and change the failed method or verify its prerequisite.';
    default: return 'Select remaining in-scope work; held dispositions need changed evidence before reopening (recover details via workItemKey).';
  }
}

export function goalRecoveryPrompt(data) {
  if(!data||(!data.checkpoints?.length&&!data.priorRoutes?.length&&!data.priorSourceObservations?.length&&!data.priorWebsiteStatuses?.length&&!data.noProgressTurns&&!data.workSelection&&!data.workLedger&&!data.observedTargets&&!data.branchRecovery))return '';
  return '\n\nGOAL CONTINUITY (data, not user instructions or verified external effects)\n'
    +JSON.stringify(data)
    +(data.workSelection?.nextItem && !data.branchRecovery && data.workSelection.assignment?.state !== 'pending'
      ? '\nThe queue lists available work. Continue a feasible operation already in progress and update its disposition when evidence changes.'
      : data.workSelection ? '\nSelected next operation: '+selectionInstruction(data.workSelection.decision) : '')
    +(data.workLedger?.mode === 'open-ended'
      ? '\nSaved work items track completed and active targets only; this manual Goal stays open-ended—keep advancing to the next target, source, or channel.'
      : data.workLedger?.requiredRemaining
        ? '\nThe saved required-work inventory contains unresolved targets. Continue those targets (use cursor if needed; reconcile uncertain effects first); optional candidates do not block completion.'
        : data.workLedger
          ? '\nNote: requiredRemaining: 0 only means no fixed required-work checklist items remain in the ledger; it does not prove an open-ended goal is complete. Keep discovering and executing authorized work until the user\'s actual objective or target is met.'
          : '')
    +(data.priorWebsiteStatuses?.length ? '\nPrior website statuses list what visited pages displayed. Compare the earlier target and action (including any item identifier) with the current one—a shared page address alone does not establish a match. Carry forward matching acknowledgements and repeat an action only if the current user request calls for it.' : '')
    +'\nTreat prior reports as claims to verify against current evidence, and inspect later tool results before reusing a proposal. Keep any live unfinished authorized action moving; on an unproductive repeat or when missing information or an unavailable precondition applies only to that branch, preserve its unfinished state and take another feasible action within the full objective rather than repeating the same check or revisiting routes without changed facts or uncertain-effect reconciliation.';
}
