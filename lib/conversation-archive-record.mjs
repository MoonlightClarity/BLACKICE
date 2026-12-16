/** What the conversation archive derives from one saved turn.
 *
 * The boot scan used to read and parse every saved turn on every start. On a
 * long profile that was gigabytes of transcripts and tens of seconds before
 * the app was usable. The derivation itself is cheap once a turn is parsed,
 * so it is kept here and shared by the scan and by the boot cache, which
 * stores the result keyed by the turn file's size and modification time.
 */
import {conversationTitle} from '../public/task-title.mjs';
import {createConversationSearchDocument} from './conversation-search.mjs';
import {projectPlanningActivity} from '../public/next/chat/planning-timeline.mjs';
import {runArchiveReferences} from './context-archive-references.mjs';

const ACTIVE=new Set(['queued','running','waiting']);

/** The list entry the archive keeps for one turn. */
export function conversationArchiveEntry(run){
  return{id:run.id,taskId:run.taskId||null,parentRunId:run.parentRunId||null,
    ...(typeof run.chatDisplayGroupId==='string'&&/^[a-zA-Z0-9_-]{1,100}$/.test(run.chatDisplayGroupId)?{chatDisplayGroupId:run.chatDisplayGroupId}:{}),
    createdAt:run.createdAt,updatedAt:run.updatedAt||run.createdAt,status:run.status,settled:run.settled,
    title:conversationTitle(run.input,{fallback:run.workflowName||'Conversation'})};
}

/** A turn with no live owner cannot keep an execution lease after a restart.
 * The saved bytes stay untouched; only the in-memory view is interrupted. */
export function conversationRecoveredEntry(entry){
  if(!entry)return entry;
  if(!ACTIVE.has(entry.status)&&entry.settled!==false)return entry;
  return{...entry,status:'failed',settled:true};
}

/** Everything the archive keeps about one saved turn. */
export function conversationArchiveRecord(run,contextArchiveDir){
  const activity=projectPlanningActivity(run);
  const refs=runArchiveReferences(run,contextArchiveDir);
  return{entry:conversationArchiveEntry(run),searchDocument:createConversationSearchDocument(run),
    activity:Array.isArray(activity)?activity:[],refs:Array.isArray(refs)?refs:[],
    receiptDiagnosticsRemoved:run.receiptDiagnosticsRemoved===true,
    clientRequestId:typeof run.metadata?.clientRequestId==='string'?run.metadata.clientRequestId:null,
    clientRequestHash:typeof run.metadata?.clientRequestHash==='string'?run.metadata.clientRequestHash:null};
}
