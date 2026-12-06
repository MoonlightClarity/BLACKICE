import {createConversationSearchDocument} from './conversation-search.mjs';

const missing = () => Object.assign(new Error('Run not found in the selected history scope.'), {status:404});
const damaged = () => Object.assign(new Error('Conversation organization needs repair. Saved chats are preserved.'), {status:503,code:'CONVERSATION_STATE_DAMAGED'});
const validId = id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(id);

/** Reuse the saved chat index for discovery; load only the requested full turn.
 * Recent executions retain tool receipts that the chat archive intentionally
 * does not keep. Neither source is a complete external-effect ledger.
 */
export function createConversationHistorySource(archive) {
  const healthyState = () => { if (archive.stateRecoveryRequired) throw damaged(); };
  const rootFor = run => run.taskId || archive.rootIdFor(run);
  const visible = run => {
    const root = rootFor(run);
    return !archive.transitions.has(root) && ['active','archived'].includes(archive.states[root]?.state || 'active');
  };
  const messages = (id, ...documents) => {
    const seen = new Set(), result = [];
    for (const doc of documents) for (const field of doc?.fields || []) {
      if (field.kind !== 'message' || typeof field.text !== 'string' || !field.text) continue;
      const role = field.input ? 'user' : field.role || 'assistant';
      const key = role + ':' + (field.messageId || '') + ':' + field.text;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({source:'saved-message',runId:id,role,...(field.messageId?{messageId:field.messageId}:{}),text:field.text});
    }
    return result;
  };
  const project = (run, document, recent = false) => {
    const root = rootFor(run);
    return {...run,
      workflowName:archive.states[root]?.title || run.workflowName || archive.entries.get(root)?.title || run.title || 'Conversation',
      historyMessages:messages(run.id, archive.searchDocuments.get(run.id), document),
      historySource:recent?'recent-execution-and-saved-messages':'saved-conversation',
      historyCoverage:{messages:'saved-chat-text',toolReceipts:recent?'retained-recent-execution':'not-retained-in-chat-archive'},
    };
  };
  return {
    async handoffRuns(sourceRunId, taskId) {
      healthyState();
      if (!validId(sourceRunId) || !validId(taskId)) return [];
      const family = await archive.family(sourceRunId);
      if (family.taskId !== taskId || family.truncated || family.recoveryRequired) return [];
      const end = family.runs.findIndex(run => run.id === sourceRunId);
      return end < 0 ? [] : family.runs.slice(0,end+1);
    },
    list() {
      healthyState();
      const rows = new Map();
      for (const [id, entry] of archive.entries) {
        if (!visible(entry)) continue;
        const document = archive.searchDocuments.get(id);
        if (!document) continue;
        rows.set(id, project({...entry,cwd:document.cwd,input:document.userText || ''},document));
      }
      // Overlay current executions rather than dropping their richer receipts.
      for (const run of archive.engine.runs?.values?.() || []) if (visible(run))
        rows.set(run.id, project(run, createConversationSearchDocument(run), true));
      const health = archive.status();
      return {runs:[...rows.values()].sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)) || a.id.localeCompare(b.id)),
        coverage:{source:'saved-conversations-and-recent-runs',availableRuns:rows.size,archivedRuns:archive.entries.size,
          recentRuns:archive.engine.runs?.size || 0,truncated:!health.healthy,...(health.error?{warning:health.error}:{})}};
    },
    async read(id) {
      healthyState();
      if (!validId(id)) throw Object.assign(new Error('Invalid retrieval entry ID.'),{status:400});
      const recent = archive.engine.runs?.get?.(id), entry = recent || archive.entries.get(id);
      if (!entry || !visible(entry)) throw missing();
      const run = await archive.get(id);
      healthyState();
      if (!visible(run)) throw missing();
      return project(run,createConversationSearchDocument(run),Boolean(recent));
    },
  };
}
