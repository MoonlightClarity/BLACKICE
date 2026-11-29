import {createHash} from 'node:crypto';
import {receiptDepth} from './directory-context-receipt.mjs';
import {projectToolFailureHistory,projectLegacyToolFailure,failureRecoveryMatch} from '../public/next/chat/tool-failure.mjs';
import {failureGroupProjection} from './failure-receipt-groups.mjs';
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const token=value=>typeof value==='string'&&/^[A-Za-z0-9_.:-]{1,120}$/.test(value)?value:null;
const date=value=>typeof value==='string'&&/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(value)?value:null;
const integer=value=>Number.isSafeInteger(value)&&value>=0?value:null;
const bool=value=>typeof value==='boolean'?value:null;
const choice=(value,values)=>values.includes(value)?value:null;
const contextReceipt=value=>({schemaVersion:value.schemaVersion===1?1:null,runId:token(value.runId),taskId:token(value.taskId),nodeId:token(value.nodeId),preparedAt:date(value.preparedAt),providerObservedAt:date(value.providerObservedAt),requestSource:choice(value.requestSource,['current-request','retry-of-saved-request','goal-dispatch','autonomy-dispatch']),attachments:{selectedCount:integer(value.attachments?.selectedCount),included:bool(value.attachments?.included)},identityIncluded:bool(value.identityIncluded),providerSession:choice(value.providerSession,['fresh','resumed-opaque']),continuity:{method:choice(value.continuity?.method,['none','saved-messages','automatic-compaction','archived-tool-projection']),sourceRunId:token(value.continuity?.sourceRunId),retainedChars:integer(value.continuity?.retainedChars),truncated:bool(value.continuity?.truncated)},pastChats:choice(value.pastChats,['on','off']),...(value.hostTools?{hostTools:{received:integer(value.hostTools.received),returned:integer(value.hostTools.returned),threw:integer(value.hostTools.threw)}}:{})});
// Earlier hosts recorded a prepared archive projection as "none". Correct the
// view only when the same node's handoff and checkpoint receipt corroborate it.
function preparedContext(run,nodeId,node){
 const prepared=node.directoryContext,observed=node.continuity,handoff=run.nodeHandoffs?run.nodeHandoffs[nodeId]:run.modelHandoff;
 if(prepared.continuity?.method!=='none'||prepared.providerSession!=='fresh'||node.reused===true||
    observed?.method!=='archived-tool-projection'||!token(observed.sourceRunId)||handoff?.sourceRunId!==observed.sourceRunId||
    typeof observed.checkpointPath!=='string'||!observed.checkpointPath||observed.checkpointPath!==handoff.checkpointPath||
    !Number.isSafeInteger(observed.retainedChars)||observed.retainedChars<0||observed.truncated!==true)return prepared;
 return {...prepared,continuity:{method:observed.method,sourceRunId:observed.sourceRunId,retainedChars:observed.retainedChars,truncated:true}};
}
export function projectTurnReceipts(run,{offset=0,limit=30,revision,view='context',q='',distinct=false,group=null}={}){
 if(!['context','tools','failures','decisions'].includes(view)||typeof q!=='string'||q.length>120)throw Object.assign(Error('Choose Context, Tool calls, Tool failures, or Outline decisions and a short metadata search.'),{status:400});
 if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>50)throw Object.assign(Error('Use a bounded Turn receipts page.'),{status:400});
 if(typeof distinct!=='boolean'||group!==null&&(typeof group!=='string'||!/^fg-[a-f0-9]{64}$/.test(group))||view!=='failures'&&(distinct||group)||distinct&&group)throw Object.assign(Error('Distinct failure groups are available only for Tool failures.'),{status:400,code:'TURN_RECEIPTS_QUERY'});
 const receipts=Object.entries(run.nodes||{}).filter(([nodeId,node])=>node.directoryContext?.runId===run.id&&node.directoryContext?.taskId===(run.taskId||run.id)&&node.directoryContext?.nodeId===nodeId).map(([nodeId,node])=>({nodeId,context:{...contextReceipt(preparedContext(run,nodeId,node)),toolCatalog:Array.isArray(node.toolNames)?node.toolNames.filter(name=>token(name)).slice(0,200):null}}));
 const terminal={status:choice(run.status,['queued','running','completed','failed','cancelled','interrupted','paused','pending','succeeded']),settled:bool(run.settled),finishedAt:date(run.finishedAt),code:token(run.errorCode)};
 const actions=[];
 // Saved chronological failures are authoritative after the raw tool events
 // have been archived, compacted or pruned. Never require Directory mode.
 const failureHistory=view==='failures'?projectToolFailureHistory(run.toolFailureHistory):null;
 if(failureHistory)for(const row of failureHistory.receipts){
   if(!row.nodeId||!Object.hasOwn(run.nodes||{},row.nodeId))continue;
   actions.push({eventId:'failure:'+row.sequence,nodeId:row.nodeId,at:row.at,kind:'tool.failure.receipt',tool:row.tool,action:row.action,code:row.code,callId:token(row.callId),state:'failed',outcome:'failure',recovered:row.recovered,recovery:failureRecoveryMatch(row),
     ...(typeof row.actionDispatched==='boolean'?{actionDispatched:row.actionDispatched}:{}),
     ...(typeof row.inputDispatched==='boolean'?{inputDispatched:row.inputDispatched}:{}),
     ...(Number.isInteger(row.exitCode)?{exitCode:row.exitCode}:{}),...(row.evidence?{evidence:row.evidence}:{})});
 }
 // Context never reads action detail or raw payloads. Legacy turns without
 // a durable failure history fall back to retained events, with partial coverage.
 if(view!=='context'&&!(view==='failures'&&failureHistory))for(const [index,event] of (run.events||[]).entries()){
  if(event.runId!==run.id||!Object.hasOwn(run.nodes||{},event.nodeId))continue;
  const d=event.data||{},item=d.item||{};
  if(view==='decisions'){
   if(d.type!=='directory.mutation')continue;
   actions.push({eventId:token(event.id)||'event:'+index,nodeId:token(event.nodeId),at:date(event.at),kind:d.type,
    action:choice(d.operation,['read','plan','focus','refine','observe','block']),state:choice(d.phase,['applied','rejected']),
    revisionPresent:bool(d.revisionPresent),revisionType:choice(d.revisionType,['undefined','null','array','number','string','boolean','object']),submittedRevision:integer(d.submittedRevision),
    boundActionRevision:integer(d.boundActionRevision),comparisonRevision:integer(d.comparisonRevision),comparisonActionRevision:integer(d.comparisonActionRevision),
    resultRevision:integer(d.resultRevision),resultActionRevision:integer(d.resultActionRevision),linkedReadCount:integer(d.linkedReadCount),code:token(d.code),reason:choice(d.reason,['action-snapshot-changed','mutation-rejected','host-snapshot-binding'])});
   continue;
  }
  if(d.type!=='tool.result'&&!(d.type==='item'&&['dynamicToolCall','commandExecution','mcpToolCall','fileChange'].includes(item.type))&&!['compaction','context.compacted'].includes(d.type))continue;
  const failed=d.outcome==='failure'||d.success===false||item.success===false||['failed','declined','rejected'].includes(d.status||item.status);
  if(view==='failures'&&!failed)continue;
  const legacy=view==='failures'?projectLegacyToolFailure(event):null;
  actions.push({...(failed?{outcome:'failure'}:{}),eventId:token(event.id)||'event:'+index,nodeId:token(event.nodeId),callId:token(d.callId||item.callId||item.id),kind:d.type,tool:token(d.tool||d.name||item.tool||item.name||item.type)||(['Codex command','Codex file edit'].includes(d.tool)||/^MCP [A-Za-z0-9_.:-]{1,100}$/.test(d.tool)?d.tool:null),action:token(d.action),state:failed?'failed':choice(d.status||item.status,['queued','running','completed','failed','cancelled','started','in_progress','succeeded'])||(d.success===true?'returned-success':d.success===false?'returned-error':'unknown'),code:token(d.code),at:date(event.at),
    ...(legacy?{recordedFailure:true,actionDispatched:legacy.actionDispatched,inputDispatched:legacy.inputDispatched,exitCode:legacy.exitCode,evidence:legacy.evidence}:{})});
 }
 const current=hash([view,run.id,run.updatedAt,run.directoryDiagnostics,terminal,receipts,actions,failureHistory?.omitted,failureHistory?.distinctKinds,failureHistory?.distinctOverflow,failureHistory?.unrecordedPrior]);
 if(revision&&revision!==current)throw Object.assign(Error('Turn receipts changed. Refresh to read current records.'),{status:409,code:'TURN_RECEIPTS_CHANGED'});
 const filtered=actions.filter(action=>JSON.stringify(action).toLowerCase().includes(q.toLowerCase()));
 const projected=view==='failures'?failureGroupProjection(actions.map(action=>({
   id:action.eventId,runId:run.id,nodeId:action.nodeId,at:action.at,title:[action.tool,action.action].filter(Boolean).join(' / '),
   text:JSON.stringify(action),source:action.kind==='tool.failure.receipt'?'saved failure receipt':'retained event (legacy)',
   ...(action.kind==='tool.failure.receipt'||action.recordedFailure===true?{failure:{nodeId:action.nodeId,tool:action.tool,action:action.action,code:action.code,recovered:action.recovered,callId:action.callId,
    ...(typeof action.actionDispatched==='boolean'?{actionDispatched:action.actionDispatched}:{}),
    ...(typeof action.inputDispatched==='boolean'?{inputDispatched:action.inputDispatched}:{}),
    ...(Number.isSafeInteger(action.exitCode)?{exitCode:action.exitCode}:{}),...(action.evidence?{evidence:action.evidence}:{})}}:{}),original:action
 })),{offset,limit,q:q.toLocaleLowerCase(),distinct,group,
   summaries:failureHistory?.distinctKinds?[{runId:run.id,kinds:failureHistory.distinctKinds.filter(kind=>kind.nodeId&&Object.hasOwn(run.nodes||{},kind.nodeId))}]:[]}):null;
 const selected=projected?projected.items.map(row=>row.grouped?{kind:'tool.failure.group',eventId:row.groupId,groupId:row.groupId,
    title:row.title,count:row.count,retainedCount:row.retainedCount,at:row.at,firstAt:row.firstAt,
    attention:row.attention,summary:row.text}:row.original):filtered.slice(offset,offset+limit);
 const depth=receiptDepth(run.directoryDiagnostics);
 return{view,taskId:run.taskId||run.id,runId:run.id,depth,enabled:depth!=='basic',terminal,receipts,actions:selected,offset,nextOffset:projected?projected.nextOffset:offset+limit<filtered.length?offset+limit:null,revision:current,
   ...(distinct||group?{distinct,selectedGroup:group,occurrenceTotal:projected?.occurrenceTotal,groupCount:projected?.groupCount,availableOccurrences:projected?.availableOccurrences,groupSummary:projected?.groupSummary}:{}),coverage:{state:'partial',reason:(depth==='basic'?'Full receipts were not recorded; retained evidence only. ':'Recorded turn receipts: ')+'Host provenance and retained action metadata only. Not a complete execution log, private reasoning, or proof of task completion.'+(failureHistory?.unrecordedPrior===true?' Earlier failure coverage is unknown; recorded counts cover only the retained recording period.':''),retainedEvents:(run.events||[]).length,omittedEvents:integer(run.eventRetention?.omittedEvents),failureTotal:failureHistory?.total??null,omittedFailures:failureHistory?.omitted??null,
   unrecordedPrior:failureHistory?.unrecordedPrior===true,distinctOverflow:failureHistory?.distinctOverflow||0,missingSummary:failureHistory?.distinctKinds?Math.max(0,failureHistory.total-failureHistory.distinctKinds.reduce((n,k)=>n+k.count,0)-(failureHistory.distinctOverflow||0)):failureHistory?.omitted??null,
   receiptAvailability:receipts.length?'recorded':'not recorded'}};
}
