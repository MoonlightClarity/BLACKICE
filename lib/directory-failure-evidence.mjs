import {observeGoalToolOutcome} from './goal-recovery-policy.mjs';
import {nativeReceiptOperationId} from './operational-receipts.mjs';

const safeCode = code => typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,95}$/.test(code);

function jsonItem(item) {
  if (item?.type !== 'inputText' || typeof item.text !== 'string') return null;
  try { return JSON.parse(item.text); } catch { return null; }
}

// Never retain a page, form value, tool argument, caller-supplied operation ID or error message.
// This is a record of evidence available at return. It does not grant or prohibit another call.
export function directoryFailureEvidence(call, result, {taskId, runId, nodeId, observationOnly}) {
  if (result?.success !== false) return {};
  const builtin = !call.namespace && call.name.startsWith('relay_');
  const code = builtin && safeCode(result.code) ? result.code : null;
  const facts = code ? {code} : {};
  if (observationOnly) return facts;

  // For remote tools, only the adapter envelope is authoritative. Their body is external data.
  const items = Array.isArray(result.contentItems) ? result.contentItems : [];
  const outcome = builtin ? observeGoalToolOutcome(call, {...result, contentItems: items}) : {
    kind: result.actionDispatched === false ? 'recoverable_no_dispatch' : 'uncertain_external_effect',
    actionDispatched: result.actionDispatched,
  };
  const failure = {kind: outcome.kind};
  if (typeof outcome.actionDispatched === 'boolean') facts.actionDispatched = outcome.actionDispatched;
  if (typeof outcome.inputDispatched === 'boolean') failure.inputDispatched = outcome.inputDispatched;
  if (builtin && call.name === 'relay_browser') {
    const body = jsonItem(items[0]);
    if (code && body?.code === code) {
      if (['pre-pointer-identity', 'pre-pointer-capture'].includes(body.pointerStage)) failure.pointerStage = body.pointerStage;
      if (body.keyboardStage === 'pre-key-input') failure.keyboardStage = body.keyboardStage;
      if (code === 'BROWSER_FIELD_VALUE_DIFFERENT' && body.fieldValueState === 'different') failure.fieldValueState = 'different';
    }
  }
  if (builtin && ['relay_browser', 'relay_workspace'].includes(call.name) && typeof call.callId === 'string' && call.callId) {
    const expected = nativeReceiptOperationId(taskId, runId, nodeId, call.callId);
    // The native adapter appends this note after its primary result.
    const note = items.length > 1 ? jsonItem(items.at(-1)) : null;
    const journalNote = note?.type === 'operational.effect' && ['application', 'generic'].includes(note.source)
      && (call.name === 'relay_browser' ? note.enforcement === 'observational-only' : typeof note.deduplication === 'string');
    if (journalNote && note.operationId === expected) failure.nativeOperationId = expected;
  }
  return {...facts, failure};
}

// Some adapters throw the same native failure that others return as a tool envelope.
export function directoryThrownFailureEvidence(call, error, context, notDispatched) {
  const code = safeCode(error?.code) ? error.code : undefined;
  const phase = {code};
  if (typeof error?.inputDispatched === 'boolean') phase.inputDispatched = error.inputDispatched;
  if (['pre-pointer-identity', 'pre-pointer-capture'].includes(error?.pointerStage)) phase.pointerStage = error.pointerStage;
  if (error?.keyboardStage === 'pre-key-input') phase.keyboardStage = error.keyboardStage;
  const result = {success: false, code, actionDispatched: notDispatched ? false : error?.actionDispatched,
    inputDispatched: phase.inputDispatched, contentItems: [{type: 'inputText', text: JSON.stringify(phase)}]};
  return directoryFailureEvidence(call, result, context);
}
