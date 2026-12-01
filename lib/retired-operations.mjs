import { promises as fs } from 'node:fs';
import { EventEmitter } from 'node:events';
import { OperationsStore, OPERATIONS_LIMITS } from './operations.mjs';

import { CRON_RETIRED_MESSAGE, cronRetiredError } from './cron-retirement-policy.mjs';
export { CRON_RETIRED_MESSAGE, cronRetiredError } from './cron-retirement-policy.mjs';
const unavailable = cause => Object.assign(new Error('Saved schedule history is unavailable. Existing records were preserved.'), {
  status: 503, code: 'CRON_HISTORY_UNAVAILABLE', cause,
});
const savedPending = new Set(['queued','dispatching','running','retry_wait']);
const rejectMutation = () => Promise.reject(cronRetiredError());

/** Compatibility reader only. The legacy parser/projector stays private: none
 * of its executor, reconciliation, timer or outbound methods is inherited.
 */
export class RetiredOperationsStore extends EventEmitter {
  #reader;
  constructor(options) {
    super();
    this.#reader = new OperationsStore(options);
    this.file = this.#reader.file;
    this.retired = true; this.initialized = false; this.closed = false;
    this.historyError = null; this.lastError = null;
    this.ready = null; this.tail = Promise.resolve(); this.timer = null;
  }
  init() {
    return this.ready ||= (async () => {
      try {
        const info = await fs.lstat(this.file);
        if (!info.isFile() || info.isSymbolicLink()) throw Object.assign(new Error('History must be an ordinary file.'),{code:'ARCHIVE_FILE_TYPE'});
        if (info.size > OPERATIONS_LIMITS.bytes) throw Object.assign(new Error('History exceeds its existing size limit.'),{code:'ARCHIVE_SIZE'});
        this.#reader.state = this.#reader.validateState(JSON.parse(await fs.readFile(this.file,'utf8')));
      } catch (error) {
        if (error.code !== 'ENOENT') {
          this.historyError = unavailable(error);
          this.lastError = this.historyError.message;
        }
      }
      this.initialized = true;
      return this;
    })();
  }
  assertHistory() { if (this.historyError) throw this.historyError; }
  status() {
    const {jobs,deployments} = this.#reader.state;
    return {
      available: this.initialized && !this.historyError, healthy: !this.historyError,
      retired: true, readOnly: true, paused: true, pauseReason: CRON_RETIRED_MESSAGE,
      reason: CRON_RETIRED_MESSAGE, blockedReason: null,
      error: this.lastError, errorCode: this.historyError?.code || null,
      historyErrorCode: this.historyError?.cause?.code || (this.historyError?.cause instanceof SyntaxError ? 'INVALID_JSON' : this.historyError ? 'INVALID_OPERATIONS_HISTORY' : null),
      deployments: deployments.filter(item=>!item.removed).length,
      enabled: 0, queued: 0, running: 0, blocked: 0, retryHeld: 0,
      completed: jobs.filter(item=>item.status==='completed').length,
      failed: jobs.filter(item=>['failed','cancelled','interrupted'].includes(item.status)).length,
      retainedHistory: jobs.length, availableResults: jobs.filter(item=>item.delivery?.state==='available').length,
      historical: {
        deployments: deployments.length, enabled: deployments.filter(item=>item.enabled&&!item.removed).length,
        unfinished: jobs.filter(item=>savedPending.has(item.status)).length,
        queued: jobs.filter(item=>['queued','dispatching','retry_wait'].includes(item.status)).length,
        running: jobs.filter(item=>item.status==='running').length,
      },
      ticker: { state:'retired', activeSchedules:0, overdueSchedules:0, lastAttemptAt:null, lastSuccessAt:null },
      outbound: { queued:0, sending:0, unknown:jobs.filter(item=>item.outbound?.state==='unknown').length,
        delivered:jobs.filter(item=>item.outbound?.state==='delivered').length },
    };
  }
  publicDeployment(value) {
    return { ...this.#reader.publicDeployment(value), historical:true, retired:true, executable:false,
      savedEnabled:value.enabled, enabled:false, savedNextAt:value.nextAt??null, nextAt:null,
      overdue:false, overdueSince:null };
  }
  publicJob(value) { return {...this.#reader.publicJob(value),historical:true,retired:true,executionActive:false}; }
  list() { this.assertHistory(); return this.#reader.state.deployments.filter(item=>!item.removed).map(value=>this.publicDeployment(value)); }
  removedDeployments() { this.assertHistory(); return this.#reader.removedDeployments().map(value=>({...value,historical:true,retired:true})); }
  getDeployment(id) {
    this.assertHistory();
    const value=this.#reader.state.deployments.find(item=>item.id===id);
    if(!value)throw Object.assign(new Error('Saved schedule not found.'),{status:404,code:'SCHEDULE_NOT_FOUND'});
    return this.publicDeployment(value);
  }
  getJob(id) { this.assertHistory(); return this.publicJob(this.#reader.getJob(id)); }
  snapshot() {
    this.assertHistory();
    const value=this.#reader.snapshot(),status=this.status();
    return {...value,retired:true,readOnly:true,status,
      settings:{...value.settings,paused:true,pauseReason:CRON_RETIRED_MESSAGE},
      deployments:this.list(),removedDeployments:this.removedDeployments(),
      jobs:value.jobs.map(job=>this.publicJob(job))};
  }
  create() { return rejectMutation(); }
  update() { return rejectMutation(); }
  remove() { return rejectMutation(); }
  trigger() { return rejectMutation(); }
  resume() { return rejectMutation(); }
  retryJob() { return rejectMutation(); }
  retryOutbound() { return rejectMutation(); }
  rotateWebhook() { return rejectMutation(); }
  organizeSchedules() { return rejectMutation(); }
  acknowledgeResult() { return rejectMutation(); }
  save() { return rejectMutation(); }
  dispatch() { return rejectMutation(); }
  startOutboundDue() { return rejectMutation(); }
  deliverOutbound() { return rejectMutation(); }
  previewSchedule() { throw cronRetiredError(); }
  getWebhook() { throw cronRetiredError(); }
  verifyWebhook() { return false; }
  hasPendingWork() { return false; }
  nextDispatch() { return null; }
  kick() {}
  schedule() {}
  poll() { return Promise.resolve().then(()=>this.snapshot()); }
  pollImpl() { return this.poll(); }
  pause() { return Promise.resolve(this.status()); }
  close() { this.closed=true; return this.tail; }
}

export const createOperationsService = options => new RetiredOperationsStore(options);

// Keep historical reads, but reject every legacy execution/configuration route
// before argument preparation can admit work or expose a retired webhook token.
export function isRetiredCronRoute(operations,pathname,method) {
  if (operations?.retired !== true) return false;
  if (pathname.startsWith('/hooks/')) return true;
  if (pathname !== '/api/operations' && !pathname.startsWith('/api/operations/')) return false;
  return method !== 'GET' || /^\/api\/operations\/deployments\/[^/]+\/webhook$/.test(pathname);
}
