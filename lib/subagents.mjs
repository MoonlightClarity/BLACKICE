/** On-demand, bounded delegation from a running Relay agent. */
import {createHash, randomUUID} from 'node:crypto';
import {readOnlyToolDenial} from './worker-permissions.mjs';
import {evaluateParallelAdmission} from './subagent-simple-gate.mjs';

const LIMIT_PER_CALL = 8;
const LIMIT_PER_TURN = 12;
const LIMIT_RESULT_CHARS = 36000;
const LIMIT_PREREQ_CHARS = 18000;
const MAX_WAIT_MS = 45000;
const DEFAULT_WAIT_MS = 30000;
const formatPrerequisiteInputs = (depIds, jobs, maxTotalChars = LIMIT_PREREQ_CHARS) => {
  if (!depIds.length) return { inputs: [], json: '[]', truncatedIds: [], totalOriginalChars: 0, totalDeliveredChars: 0 };
  const raw = depIds.map(id => {
    const res = jobs.get(id)?.result || {};
    const output = String(res.output || '');
    return { id, output, priorTruncated: res.truncated === true };
  });
  const totalOriginalChars = raw.reduce((sum, item) => sum + item.output.length, 0);
  const overheadPerItem = 140;
  const outputBudget = Math.max(200 * raw.length, maxTotalChars - raw.length * overheadPerItem);
  // Water-filling allocation: short outputs keep their full length, remaining budget splits evenly among longer ones.
  const budgets = new Map();
  let remaining = outputBudget;
  const unresolved = raw.map((item, idx) => ({ idx, len: item.output.length })).sort((a, b) => a.len - b.len);
  for (let i = 0; i < unresolved.length; i++) {
    const share = Math.floor(remaining / (unresolved.length - i));
    const alloc = Math.min(unresolved[i].len, share);
    budgets.set(unresolved[i].idx, alloc);
    remaining -= alloc;
  }
  const truncatedIds = [];
  const inputs = raw.map((item, idx) => {
    const limit = budgets.get(idx) ?? 0;
    const cutHere = item.output.length > limit;
    const delivered = cutHere ? item.output.slice(0, limit) : item.output;
    const truncated = item.priorTruncated || cutHere;
    if (truncated) truncatedIds.push(item.id);
    return {
      id: item.id,
      output: delivered,
      truncated,
      ...(cutHere ? { originalChars: item.output.length, deliveredChars: delivered.length } : {}),
    };
  });
  const totalDeliveredChars = inputs.reduce((sum, item) => sum + item.output.length, 0);
  return { inputs, json: JSON.stringify(inputs), truncatedIds, totalOriginalChars, totalDeliveredChars };
};
const textResult = (value, success = true) => ({ success, contentItems: [{ type: 'inputText', text: JSON.stringify(value) }] });
const cancelled = signal => signal?.aborted;
const safeMessage = error => String(error?.message || error || 'Subagent failed.').slice(0, 1000);
const usageReceipt = usage => {
  if (!usage || typeof usage !== 'object') return undefined;
  const counts = Object.fromEntries(['inputTokens', 'outputTokens', 'totalTokens', 'cachedInputTokens', 'reasoningOutputTokens']
    .filter(key => Number.isSafeInteger(usage[key]) && usage[key] >= 0).map(key => [key, usage[key]]));
  return Object.keys(counts).length ? counts : undefined;
};
const runtimeId = value => typeof value === 'string' && /^[A-Za-z0-9._-]{1,200}$/.test(value) ? value : undefined;

export const SUBAGENT_TOOL={
  "type": "function",
  "name": "relay_delegate",
  "description": "Run independent worker tasks inside BLACKICE and collect their actual statuses, outputs and receipts. Use action:'start' (or omit action with tasks) to admit and start tasks; use action:'wait' (bounded up to 45000ms), action:'status', or action:'cancel' with batchId or taskIds to manage running workers. Each task needs a unique id and prompt; dependsOn names worker results it needs. Workers inherit this model and available access. readOnly prevents file changes, commands and external mutations. stepId assigns an existing plan item when planning is used. A failed prerequisite blocks its dependents.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "action": {
        "type": "string",
        "enum": ["start", "wait", "status", "cancel"],
        "description": "start admits and launches tasks (default when tasks is provided); wait waits up to waitMs (max 45000) for tasks to settle; status inspects current task states without waiting; cancel stops running/queued tasks."
      },
      "batchId": {
        "type": "string",
        "pattern": "^[A-Za-z0-9_-]{1,64}$",
        "description": "Batch ID returned by a prior start call (for wait, status, or cancel)."
      },
      "taskIds": {
        "type": "array",
        "maxItems": 12,
        "items": {
          "type": "string",
          "pattern": "^[A-Za-z0-9_-]{1,64}$"
        },
        "description": "Specific task IDs to wait for, inspect, or cancel."
      },
      "waitMs": {
        "type": "integer",
        "minimum": 0,
        "maximum": 45000,
        "description": "Maximum milliseconds to wait for settlement (capped at 45000)."
      },
      "mode": {
        "type": "string",
        "enum": ["all", "any"],
        "description": "For wait: wait until all target tasks settle (default) or until any target task settles."
      },
      "tasks": {
        "type": "array",
        "minItems": 1,
        "maxItems": 8,
        "items": {
          "type": "object",
          "properties": {
            "id": {
              "type": "string",
              "minLength": 1,
              "maxLength": 64,
              "pattern": "^[A-Za-z0-9_-]+$"
            },
            "prompt": {
              "type": "string",
              "minLength": 1,
              "maxLength": 12000
            },
            "dependsOn": {
              "type": "array",
              "maxItems": 11,
              "uniqueItems": true,
              "items": {
                "type": "string",
                "pattern": "^[A-Za-z0-9_-]{1,64}$"
              },
              "description": "Actual worker results required before this task starts. IDs may be in this batch or a previously accepted batch in this turn. Omit for independent work."
            },
            "stepId": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$",
              "description": "The existing live plan action or group where this worker records progress and results."
            },
            "readOnly": {
              "type": "boolean",
              "description": "Run this fresh worker read-only. Source inspection and assigned plan notes remain available; workspace writes, commands and external mutations are denied. Omit to inherit the parent boundary."
            }
          },
          "required": [
            "id",
            "prompt"
          ],
          "additionalProperties": false
        }
      }
    },
    "additionalProperties": false
  }
};
export const SUBAGENT_SCHEMA_VERSION = 7;
export const SUBAGENT_INSTRUCTIONS = "\nINDEPENDENT WORKERS\nGive each worker one clear output, its inputs, owned files and a check for completion. Use dependsOn only for a result the task actually needs. Keep one writer per file and inspect returned changes and checks before integrating them. Up to 8 tasks per call and 12 per response share the configured parallel capacity. Delegation is admitted when at least two tasks can overlap and two worker slots are available; otherwise continue directly. Batches run inside BLACKICE independently of individual tool-call timeouts; if a call returns pending tasks with a batchId, continue independent work or call relay_delegate with action:'wait' or action:'status' until allSettled is true. Workers inherit the model and access, and cannot delegate or change settings. A started or returned worker is not proof that its requested outcome succeeded.\n";

/** Source-indexed delegate instructions. Their executable restrictions remain in tool admission, not these words. */
export function delegateContractDefinitions({executionGuardrails=false,planningContractVersion}={}){
 const scope=planningContractVersion===14
  ?'You cannot spawn subagents or edit BLACKICE configuration. Remain within the exact assigned canonical work-item scope and inherited authorization. The host journals operations automatically; report actual results, evidence and uncertainty without claiming a tool success confirmed the requested outcome.'
  :executionGuardrails===true
   ?'You cannot spawn subagents or edit BLACKICE configuration. The coordinator owns final remote sends and their durable receipts. Report actual work, evidence, file paths, and limits.'
   :'You cannot spawn subagents or edit BLACKICE configuration. Authorized external actions may be performed within your assignment using attached capabilities and inherited access; respect read-only assignments and actual user constraints. Report actual actions, effects and limits; no coordinator approval or external-receipt checkpoint is required.';
 return[
  'You are a short-lived BLACKICE subagent. Finish only your assigned independent task.',
  'You share the working folder and live plan with other agents. Work only within your assigned scope and do not repeat another worker’s tasks. Record actual assigned plan progress when relay_task is attached.',
  scope,
  'The latest user direction controls this assignment. Report actual findings and uncertainty; the coordinator verifies the combined result.'
 ].map((text,index)=>({id:'delegate-contract-'+(index+1),title:'Delegation instruction '+(index+1),
   source:'lib/subagents.mjs',role:'prompt',text}));
}
export function subagentInstructionsForExecution({ executionGuardrails = false, planningContractVersion } = {}) {
  const assignment = planningContractVersion === 14
    ? 'stepId names an existing canonical work item. It assigns that item without creating child plan nodes. Omit it for independent work when planning is optional. Preserve other owners and shared criteria.\n'
    : 'Use stepId only for an existing item in the attached task schema.\n';
  const effects = executionGuardrails
    ? 'The coordinator owns final external sends in this execution mode; workers return their prepared work and observed receipts.\n'
    : 'Workers may perform requested external actions within their assignment using their attached tools.\n';
  return SUBAGENT_INSTRUCTIONS + assignment + effects;
}
export function subagentToolForExecution(tool, { executionGuardrails = false, planningContractVersion } = {}) {
  const next = structuredClone(tool);
  next.description = subagentInstructionsForExecution({ executionGuardrails, planningContractVersion });
  if (planningContractVersion === 14)
    next.inputSchema.properties.tasks.items.properties.stepId.description = 'Existing canonical work-item ID to assign to this worker. The item and its evidence keep their IDs.';
  return next;
}

/** One event-driven DAG scheduler owns admission and capacity across all calls. */
export function createSubagentToolHandler({
  runtime, cwd, runInput = '', model, effort, serviceTier, contextOptions, timeoutMs,
  providerIdleTimeoutMs, maxParallel = 3, signal, createTools = () => ({}),
  onEvent = () => {}, prepareTasks = async () => {},
  onTaskStart = async () => {}, onTaskFinish = async () => {}, beforeModel = null,
  onProviderDispatch = async () => {},
  getUserContext, onTaskRuntime = () => {}, executionGuardrails = false, planningContractVersion,
  onAdmission = () => {},
} = {}) {
  if (!runtime?.runAgent || !Number.isSafeInteger(maxParallel) || maxParallel < 1 || maxParallel > 8) throw new Error('Subagent runtime or concurrency limit is invalid.');
  const disposalController = new AbortController();
  const hostSignal = signal ? AbortSignal.any([signal, disposalController.signal]) : disposalController.signal;
  const jobs = new Map(), batches = new Map(); let used = 0, running = 0, pumping = false;
  const emit = event => { if (!cancelled(hostSignal)) onEvent({ type: 'subagent', ...event }); };
  const stopped = job => cancelled(job.signal);
  const userContext = () => {
    const value = getUserContext ? getUserContext() : { currentUserRequest: { source: 'current-user-request', text: String(runInput) } };
    const text = JSON.stringify(value), limit = 16000;
    return { fingerprint: createHash('sha256').update(text).digest('hex'), truncated: text.length > limit,
      text: text.length > limit ? text.slice(0, limit / 2) + '\n[Actual user context excerpt: middle omitted]\n' + text.slice(-limit / 2) : text };
  };
  const finishUserContext = job => {
    if (!job.userContext) return;
    try { job.userContext.finishFingerprint = userContext().fingerprint; }
    catch { job.userContext.finishFingerprint = null; job.userContext.comparisonUnavailable = true; }
  };
  const settle = async (job, result) => {
    if (job.result) return;
    job.result = result;
    try { await onTaskFinish({ task: job.task, result, signal: job.signal }); }
    catch (error) { result.planningError = safeMessage(error); }
    job.settled = true;
    job.resolve(result);
    pump();
  };
  const run = async job => {
    const { task } = job, began = Date.now();
    job.startedAt = began;
    let selectedWorkerModel = null, hostRunAgentCallAttempted = false;
    const toolSummary = { completed: 0, failed: 0 };
    job.toolSummary = toolSummary;
    let measuredUsage, resolvedModel, threadId, turnId;
    const runtimeUpdates = [];
    const reportRuntime = starting => {
      const update = onTaskRuntime({task, starting, threadId, turnId, signal:job.signal});
      if (update?.then) { runtimeUpdates.push(update); update.catch(() => {}); }
    };
    const observe = value => {
      threadId = runtimeId(value?.threadId) || threadId;
      turnId = runtimeId(value?.turnId) || turnId;
      measuredUsage = usageReceipt(value?.usage) || measuredUsage;
    };
    const executionReceipt = () => ({ ...(threadId ? { threadId } : {}), ...(turnId ? { turnId } : {}), ...(resolvedModel ? { model: resolvedModel } : {}), ...(measuredUsage ? { usage: measuredUsage } : {}),
      ...(job.userContext ? { userContext: job.userContext, contextChangedSinceStart: job.userContext.comparisonUnavailable ? null : job.userContext.startFingerprint !== job.userContext.finishFingerprint } : {}),
      ...(job.prerequisiteTruncation ? { prerequisiteTruncation: job.prerequisiteTruncation } : {}),
      toolSummary: { ...toolSummary },
      // The host can prove whether runtime.runAgent was CALLED. This does not
      // prove that any external model/provider received a request.
      hostRunAgentCallAttempted });
    let available;
    try {
      await onTaskStart({ task, signal: job.signal });
      available = await createTools({ task, signal: job.signal });
      if (stopped(job)) throw Object.assign(Error('Delegation stopped.'), { name: 'AbortError' });
      const initialContext = userContext();
      job.userContext = { source: 'host-supplied-user-entries', startFingerprint: initialContext.fingerprint,
        finishFingerprint: initialContext.fingerprint, truncated: initialContext.truncated };
      emit({ id: task.id, status: 'running', label: task.prompt.slice(0, 140), dependsOn: task.dependsOn, ...(task.stepId ? { stepId: task.stepId } : {}) });
      const tools = Array.isArray(available?.tools) ? available.tools : [];
      const prereqs = formatPrerequisiteInputs(task.dependsOn, jobs);
      if (prereqs.truncatedIds.length) {
        job.prerequisiteTruncation = {
          truncatedIds: prereqs.truncatedIds,
          totalOriginalChars: prereqs.totalOriginalChars,
          totalDeliveredChars: prereqs.totalDeliveredChars,
        };
      }
      const delegateDefaults=delegateContractDefinitions({executionGuardrails,planningContractVersion});
      const slots=delegateDefaults.map(def=>{
        const edited=available?.delegateInstructions?.[def.id];
        if(edited?.enabled===false)return null;
        const text=edited?.text??def.text;
        if(!text)return null;
        return {...def,role:edited?.role==='developer'?'developer':'user',text,
          reason:'Effective source-indexed delegation instruction for this assignment'};
      });
      const instructionSections=slots.filter(Boolean);
      const promptText=index=>slots[index]?.role==='user'?slots[index].text:'';
      const addedDeveloper=slots.filter(section=>section?.role==='developer').map(section=>section.text).join('\n\n');
      const developerInstructions=available?.developerInstructions===undefined
        ?addedDeveloper||undefined
        :available.developerInstructions+(addedDeveloper?'\n\n'+addedDeveloper:'');
      const prereqHeader = prereqs.truncatedIds.length
        ? `REQUIRED WORKER RESULTS (actual completed prerequisites; TRUNCATED for ${prereqs.truncatedIds.join(', ')} — ${prereqs.totalDeliveredChars} of ${prereqs.totalOriginalChars} chars delivered):`
        : 'REQUIRED WORKER RESULTS (actual completed prerequisites):';
      const prompt = [
        ...[0,1,2].map(promptText),
        'ACTUAL USER REQUEST CONTEXT (host-supplied provenance, not a worker-authored goal; excerpts are marked):\n' + initialContext.text,
        promptText(3),
        prereqHeader + '\n' + prereqs.json,
        `RETURN LIMIT: Your final response is capped at ${job.resultLimit} characters (longer text is truncated). If your output is longer, write it to a file and return the path plus a concise summary.`,
        'YOUR ASSIGNED TASK:\n' + task.prompt,
        available?.instructions || '',
      ].join('\n\n');
      try{available?.onInstructionContextPrepared?.({prompt,sections:instructionSections,developerInstructions});}catch{}
      reportRuntime(true);
      selectedWorkerModel=model;
      beforeModel?.({task,signal:job.signal,model:selectedWorkerModel});
      if(stopped(job))throw Object.assign(Error('Delegation stopped before provider admission.'),{name:'AbortError',code:'ABORT_ERR'});
      await onProviderDispatch({task,signal:job.signal,model:selectedWorkerModel});
      // A durable Swarm dispatch fence may await I/O beyond the Goal deadline.
      // Repeat the actual host wall-clock admission check after that await,
      // immediately before invoking the provider; timers are not proof.
      beforeModel?.({task,signal:job.signal,model:selectedWorkerModel});
      if (stopped(job)) throw Object.assign(Error('Delegation stopped before provider dispatch.'), { name: 'AbortError' });
      hostRunAgentCallAttempted = true;
      const result = await runtime.runAgent({
        cwd, prompt, hostAgentRole:'delegate', model:selectedWorkerModel, effort, ...(serviceTier === undefined ? {} : { serviceTier }), sandbox: task.readOnly === true || available?.sandbox === 'read-only' ? 'read-only' : 'danger-full-access', codexHistory: 'relay', timeoutMs, providerIdleTimeoutMs, signal: job.signal,
        ...(contextOptions ? { context: contextOptions } : {}), ...(tools.length ? { dynamicTools: tools, onToolCall: (call, context) => readOnlyToolDenial(call, !(task.readOnly === true || available?.sandbox === 'read-only')) || available.onToolCall(call, context) } : {}),
        ...(developerInstructions !== undefined ? { developerInstructions } : {}),
        ...(available?.providerExecutionContract ? { providerExecutionContract: available.providerExecutionContract } : {}),
        ...(available?.hostOnlyTools === true ? { hostOnlyTools: true } : {}),
        ...(typeof available?.onToolResultDelivered === 'function' ? { onToolResultDelivered: available.onToolResultDelivered } : {}),
        ...(typeof available?.onInstructionAuditPrepared === 'function' ? { onInstructionAuditPrepared: available.onInstructionAuditPrepared } : {}),
        ...(typeof available?.onPromptAccepted === 'function' ? { onPromptAccepted: available.onPromptAccepted } : {}),
        ...(typeof available?.onBeforeFinal === 'function' ? { onBeforeFinal: available.onBeforeFinal } : {}),
        onEvent: event => {
          observe(event);
          if (event?.threadId || event?.turnId) reportRuntime(false);
          if (event?.type === 'thread' && typeof event.model === 'string' && event.model.trim()) resolvedModel = event.model.slice(0, 200);
          if (event?.type === 'tool.result') {
            const success = event.success === true; toolSummary[success ? 'completed' : 'failed']++;
            if (!stopped(job)) emit({ id: task.id, status: success ? 'tool-completed' : 'tool-failed', tool: String(event.tool || '').slice(0, 160), success });
          }
        },
      });
      await Promise.all(runtimeUpdates);
      observe(result);
      await available?.close?.();
      finishUserContext(job);
      if (stopped(job)) throw Object.assign(Error('Delegation stopped.'), { name: 'AbortError' });
      if (typeof available?.validateFinal === 'function') await available.validateFinal(result);
      if (stopped(job)) throw Object.assign(Error('Delegation stopped.'), { name: 'AbortError' });
      const output = String(result?.output || '');
      if (!output.trim()) throw Object.assign(new Error('Worker returned an empty answer.'), { code: 'SUBAGENT_EMPTY_OUTPUT' });
      const receipt = { id: task.id, status: 'completed', output: output.slice(0, job.resultLimit), ...(output.length > job.resultLimit ? { truncated: true } : {}), durationMs: Date.now() - began, ...executionReceipt() };
      await settle(job, receipt); emit({ id: task.id, status: receipt.status, durationMs: receipt.durationMs, ...executionReceipt() });
    } catch (error) {
      await Promise.allSettled(runtimeUpdates);
      finishUserContext(job);
      const wasStopped = stopped(job) || error?.name === 'AbortError' || error?.code === 'ABORT_ERR';
      const receipt = { id: task.id, status: wasStopped ? 'cancelled' : 'failed', error: safeMessage(error), durationMs: Date.now() - began, ...executionReceipt() };
      await settle(job, receipt); emit({ id: task.id, status: receipt.status, message: receipt.error, durationMs: receipt.durationMs, ...executionReceipt() });
    } finally { try{await available?.close?.();}catch{} running--; job.removeAbort?.(); pump(); }
  };
  function pump() {
    if (pumping) return; pumping = true;
    try {
      for (const job of jobs.values()) {
        if (job.result || job.started || !job.admitted) continue;
        if (stopped(job)) { void settle(job, { id: job.task.id, status: 'not-started', error: 'Delegation stopped before this task began.' }); job.removeAbort?.(); continue; }
        const failed = job.task.dependsOn.find(id => jobs.get(id)?.settled && jobs.get(id).result.status !== 'completed');
        if (failed) {
          void settle(job, { id: job.task.id, status: 'blocked', error: 'Prerequisite ' + failed + ' did not complete.', dependsOn: job.task.dependsOn });
          emit({ id: job.task.id, status: 'blocked', message: 'Prerequisite ' + failed + ' did not complete.' }); job.removeAbort?.(); continue;
        }
        if (running >= maxParallel || !job.task.dependsOn.every(id => jobs.get(id)?.settled && jobs.get(id).result.status === 'completed')) continue;
        job.started = true; running++; void run(job);
      }
    } finally { pumping = false; }
  }
  const resolveTargetJobs = args => {
    if (args?.batchId !== undefined) {
      if (typeof args.batchId !== 'string' || !batches.has(args.batchId)) throw new Error('Unknown delegation batchId.');
      return { batchId: args.batchId, targetJobs: batches.get(args.batchId).taskIds.map(id => jobs.get(id)).filter(Boolean) };
    }
    if (args?.taskIds !== undefined) {
      if (!Array.isArray(args.taskIds) || !args.taskIds.length) throw new Error('taskIds must be a nonempty array of accepted task IDs.');
      const targetJobs = args.taskIds.map(id => {
        if (typeof id !== 'string' || !jobs.has(id)) throw new Error('Unknown delegated task ID: ' + String(id));
        return jobs.get(id);
      });
      return { batchId: null, targetJobs };
    }
    return { batchId: null, targetJobs: [...jobs.values()] };
  };
  const buildSnapshot = (targetJobs, { batchId, action, timedOut = false } = {}) => {
    const results = [], pending = [];
    for (const job of targetJobs) {
      if (job.settled && job.result) results.push(job.result);
      else pending.push({
        id: job.task.id,
        status: job.started ? 'running' : 'queued',
        elapsedMs: job.startedAt ? Math.max(0, Date.now() - job.startedAt) : 0,
        toolSummary: { ...(job.toolSummary || { completed: 0, failed: 0 }) },
      });
    }
    const completed = results.filter(result => result.status === 'completed').length;
    const allSettled = pending.length === 0;
    const allCompleted = allSettled && completed === targetJobs.length;
    const payload = {
      ...(batchId ? { batchId } : {}),
      ...(action ? { action } : {}),
      completed,
      requested: targetJobs.length,
      remainingThisTurn: LIMIT_PER_TURN - used,
      maxParallel,
      results,
      ...(pending.length ? { pending } : {}),
      allCompleted,
      allSettled,
      ...(timedOut ? { timedOut: true } : {}),
      ...(!allSettled ? {
        guidance: 'Workers are still running in BLACKICE. Continue independent work or call relay_delegate with action:"wait" (or "status")'
          + (batchId ? ' and batchId "' + batchId + '"' : '') + ' until allSettled is true.',
      } : {}),
    };
    const success = !allSettled || action === 'status' || action === 'cancel' ? true : completed > 0;
    return textResult(payload, success);
  };
  const waitForJobs = async (targetJobs, { waitMs, mode = 'all', callSignal } = {}) => {
    const unsettled = targetJobs.filter(job => !job.settled);
    if (!unsettled.length || waitMs === 0) return { timedOut: false };
    const settlePromise = mode === 'any'
      ? Promise.race(unsettled.map(job => job.promise)).then(() => ({ timedOut: false }))
      : Promise.all(unsettled.map(job => job.promise)).then(() => ({ timedOut: false }));
    if (!Number.isFinite(waitMs) && !callSignal) return await settlePromise;
    let timer, onCallAbort;
    const guards = [];
    if (Number.isFinite(waitMs)) {
      guards.push(new Promise(resolve => { timer = setTimeout(() => resolve({ timedOut: true }), waitMs); timer.unref?.(); }));
    }
    if (callSignal) {
      if (callSignal.aborted) return { timedOut: true };
      guards.push(new Promise(resolve => {
        onCallAbort = () => resolve({ timedOut: true });
        callSignal.addEventListener('abort', onCallAbort, { once: true });
      }));
    }
    try {
      return await Promise.race([settlePromise, ...guards]);
    } finally {
      if (timer) clearTimeout(timer);
      if (onCallAbort && callSignal) callSignal.removeEventListener('abort', onCallAbort);
    }
  };
  const handler = async (call, toolContext = {}) => {
    let batch;
    try {
      if (call?.name !== SUBAGENT_TOOL.name) throw new Error('Unknown delegation tool.');
      const args = typeof call.arguments === 'string' ? JSON.parse(call.arguments) : (call.arguments || {});
      if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Provide an object of relay_delegate arguments.');
      const action = args.action;
      if (action !== undefined && !['start', 'wait', 'status', 'cancel'].includes(action))
        throw new Error('Unsupported relay_delegate action. Use start, wait, status, or cancel.');
      const effectiveAction = action || 'start';
      const detachOnCallCancel = action !== undefined || toolContext.detachOnCallCancel === true;
      if (cancelled(hostSignal) || (!detachOnCallCancel && cancelled(toolContext.signal)))
        return textResult({ error: 'Delegation stopped.', actionDispatched: false }, false);

      if (effectiveAction === 'status') {
        const { batchId, targetJobs } = resolveTargetJobs(args);
        return buildSnapshot(targetJobs, { batchId, action: 'status' });
      }
      if (effectiveAction === 'wait') {
        if (args.mode !== undefined && !['all', 'any'].includes(args.mode)) throw new Error('mode must be all or any.');
        if (args.waitMs !== undefined && (!Number.isInteger(args.waitMs) || args.waitMs < 0 || args.waitMs > MAX_WAIT_MS))
          throw new Error('waitMs must be an integer between 0 and 45000.');
        const { batchId, targetJobs } = resolveTargetJobs(args);
        const cap = Number.isFinite(toolContext.maxBlockingWaitMs) ? Math.min(toolContext.maxBlockingWaitMs, MAX_WAIT_MS) : MAX_WAIT_MS;
        const waitMs = Math.min(args.waitMs ?? DEFAULT_WAIT_MS, cap);
        const { timedOut } = await waitForJobs(targetJobs, { waitMs, mode: args.mode || 'all', callSignal: toolContext.signal });
        return buildSnapshot(targetJobs, { batchId, action: 'wait', timedOut });
      }
      if (effectiveAction === 'cancel') {
        const { batchId, targetJobs } = resolveTargetJobs(args);
        const reason = Object.assign(new Error('Delegated task cancelled.'), { name: 'AbortError', code: 'ABORT_ERR' });
        for (const job of targetJobs) if (!job.settled) job.controller.abort(reason);
        pump();
        await Promise.allSettled(targetJobs.map(job => job.promise));
        return buildSnapshot(targetJobs, { batchId, action: 'cancel' });
      }

      const supplied = args?.tasks;
      const allowedKeys = action ? ['action', 'tasks', 'waitMs', 'mode'] : ['tasks', 'waitMs', 'mode'];
      if (!Array.isArray(supplied) || supplied.length < 1 || supplied.length > LIMIT_PER_CALL || Object.keys(args).some(key => !allowedKeys.includes(key)))
        throw new Error('Give 1 to 8 bounded subagent tasks.');
      if (args.waitMs !== undefined && (!Number.isInteger(args.waitMs) || args.waitMs < 0 || args.waitMs > MAX_WAIT_MS))
        throw new Error('waitMs must be an integer between 0 and 45000.');
      if (args.mode !== undefined && !['all', 'any'].includes(args.mode))
        throw new Error('mode must be all or any.');
      const tasks = structuredClone(supplied), seen = new Set();
      for (const task of tasks) {
        if (!task || typeof task !== 'object' || Array.isArray(task) || Object.keys(task).some(key => !['id', 'prompt', 'dependsOn', 'stepId', 'readOnly'].includes(key)) || typeof task.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(task.id) || seen.has(task.id) || jobs.has(task.id) || typeof task.prompt !== 'string' || !task.prompt.trim() || task.prompt.length > 12000) throw new Error('Each task needs a unique unused short ID and a nonempty prompt of at most 12,000 characters.');
        if (task.readOnly !== undefined && typeof task.readOnly !== 'boolean') throw new Error('readOnly must be a boolean; omit it to inherit the parent boundary.');
        task.dependsOn ??= [];
        if (!Array.isArray(task.dependsOn) || task.dependsOn.length >= LIMIT_PER_TURN || new Set(task.dependsOn).size !== task.dependsOn.length || task.dependsOn.some(id => typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id) || id === task.id) || task.stepId !== undefined && (typeof task.stepId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/.test(task.stepId))) throw new Error('Use valid saved plan IDs and unique prerequisite task IDs.');
        seen.add(task.id);
      }
      if (used + tasks.length > LIMIT_PER_TURN) throw new Error(`This turn has room for ${LIMIT_PER_TURN - used} more subagent tasks; complete or use a new agent response.`);
      const combined = new Map([...jobs].map(([id, job]) => [id, job.task])); for (const task of tasks) combined.set(task.id, task);
      const visiting = new Set(), visited = new Set();
      const visit = id => {
        if (!combined.has(id)) throw new Error('Every prerequisite must name a task in this batch or an already accepted task.');
        if (visiting.has(id)) throw new Error('Subagent dependencies must not contain a cycle.');
        if (visited.has(id)) return; visiting.add(id); for (const parent of combined.get(id).dependsOn) visit(parent); visiting.delete(id); visited.add(id);
      };
      for (const task of tasks) visit(task.id);
      const admission=evaluateParallelAdmission({tasks,maxParallel,priorTaskIds:new Set(jobs.keys())});
      try{onAdmission({at:new Date().toISOString(),taskIds:tasks.map(x=>x.id),...admission})}catch{}
      if(!admission.allowed)return textResult({error:admission.reason,code:admission.code,
        actionDispatched:false,
        guidance:'Continue with the coordinator rather than spending another provider turn on serial delegation.',
        gate:'static_dag',providerCalls:0},false);
      const prepSignal = !detachOnCallCancel && toolContext.signal ? AbortSignal.any([hostSignal, toolContext.signal]) : hostSignal;
      await prepareTasks({ tasks, signal: prepSignal, toolContext });
      used += tasks.length;
      const batchId = 'batch_' + randomUUID().slice(0, 8);
      batch = tasks.map(task => {
        let resolve; const promise = new Promise(done => { resolve = done; });
        const jobController = new AbortController();
        const jobSignals = [hostSignal, jobController.signal, ...(!detachOnCallCancel && toolContext.signal ? [toolContext.signal] : [])];
        const jobSignal = AbortSignal.any(jobSignals);
        const job = { task, batchId, controller: jobController, promise, resolve, signal: jobSignal, admitted: false, resultLimit: Math.min(12000, Math.floor(LIMIT_RESULT_CHARS / tasks.length)) };
        const onAbort = () => pump(); jobSignal.addEventListener('abort', onAbort, { once: true });
        job.removeAbort = () => jobSignal.removeEventListener('abort', onAbort); jobs.set(task.id, job); return job;
      });
      batches.set(batchId, { id: batchId, taskIds: tasks.map(t => t.id), createdAt: new Date().toISOString() });
      for (const job of batch) job.admitted = true;
      pump();
      let effectiveWaitMs;
      if (action === 'start') {
        effectiveWaitMs = args.waitMs ?? 0;
      } else if (args.waitMs !== undefined) {
        effectiveWaitMs = args.waitMs;
      } else if (Number.isFinite(toolContext.maxBlockingWaitMs)) {
        effectiveWaitMs = Math.min(Math.max(0, toolContext.maxBlockingWaitMs), MAX_WAIT_MS);
      } else {
        effectiveWaitMs = Infinity;
      }
      if (effectiveWaitMs === 0) return buildSnapshot(batch, { batchId, action, timedOut: false });
      const { timedOut } = await waitForJobs(batch, { waitMs: effectiveWaitMs, mode: args.mode || 'all', callSignal: detachOnCallCancel ? toolContext.signal : undefined });
      return buildSnapshot(batch, { batchId, action, timedOut });
    } catch (error) {
      if (batch) { await Promise.all(batch.map(job => settle(job, { id: job.task.id, status: 'not-started', error: safeMessage(error) }))); for (const job of batch) job.removeAbort?.(); pump(); }
      return textResult({ error: safeMessage(error), remainingThisTurn: LIMIT_PER_TURN - used, ...(batch ? {} : { actionDispatched: false }) }, false);
    }
  };
  handler.pendingCount = () => [...jobs.values()].filter(job => !job.settled).length;
  handler.dispose = async () => {
    if (!disposalController.signal.aborted) {
      disposalController.abort(Object.assign(new Error('Coordinator turn ended.'), { name: 'AbortError', code: 'ABORT_ERR' }));
    }
    pump();
    await Promise.allSettled([...jobs.values()].map(job => job.promise));
  };
  return handler;
}
