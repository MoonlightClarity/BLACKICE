import {CONTEXT_READ_ACTIONS} from './context-page-actions.mjs';
import {isBrowserRecordingRead} from './browser-action-contract.mjs';

/** Tool behavior for an independently configured read-only runtime. */
const reads = Object.freeze({
  relay_workspace: ['list', 'read', 'stat', 'search', 'find', 'patch_history'],
  relay_files: ['list', 'read', 'search', 'image', 'read_bytes'],
  relay_effects: ['list', 'read'],
  relay_agents: ['list', 'get'],
  relay_apps: ['status', 'inspect', 'screenshot', 'get_text', 'read_document'],
  relay_windows: ['apps', 'status', 'windows', 'receipt', 'dialogs', 'inspect', 'get_text'],
  relay_memory: ['search', 'read'], relay_skills: ['search', 'read'], relay_history: ['search', 'read', 'previous_turn_diagnostics'],
  relay_context_page: Object.keys(CONTEXT_READ_ACTIONS),
  relay_credentials: ['list'],
  relay_email: ['status', 'mailboxes', 'list', 'search', 'read', 'drafts', 'get_draft', 'deliveries', 'get_delivery'],
  // Unknown remote tool effects cannot be made read-only by a provider hint.
  // Navigation and observation stay within the host-enforced task tab scope.
  // Form input, clicks, script-like keys, uploads and credential fills are denied.
  relay_mcp: ['connections', 'tools'],
  relay_browser: ['handoff', 'describe', 'tabs', 'open', 'navigate', 'snapshot', 'read', 'screenshot', 'scroll', 'wait', 'back', 'forward', 'reload', 'close', 'downloads', 'suspend'],
  relay_identity: ['read'], relay_prompts: ['list', 'read', 'history'],
  relay_project: ['describe', 'list', 'get', 'ontology', 'methods', 'get_method', 'capabilities'],
  relay_control: ['describe', 'catalog', 'workflow_get', 'observe_get', 'execution_get', 'runtime_get', 'operations_list', 'job_get'],
  relay_planning_read: ['list', 'templates', 'schema', 'get', 'program', 'attempts', 'source', 'response_history'],
  relay_desktop: ['windows', 'inspect', 'screenshot'],
});

export function readOnlyToolDenial(call, canWrite = true) {
  if (canWrite !== false) return null;
  let args;
  try { args = typeof call?.arguments === 'string' ? JSON.parse(call.arguments) : call?.arguments; } catch {}
  if (call?.name === 'relay_find_files' && !call.namespace && args && typeof args === 'object' && !Array.isArray(args) && args.action === undefined && typeof args.query === 'string' && args.query.trim()) return null;
  // Plan progress is independently constrained by the saved ownership scope.
  if (!call?.namespace && (call?.name === 'relay_task' || call?.name === 'relay_browser_signin' || call?.name === 'relay_browser' && isBrowserRecordingRead(args) || call?.name === 'relay_code' && args?.action === 'check' && args?.check === 'syntax' || reads[call?.name]?.includes(args?.action))) return null;
  const message = 'This agent runtime is configured read-only. Inspect and report; file writes, commands, browser input, local email drafts and external connected-tool calls are unavailable. Plan progress remains limited to the assigned scope.';
  return { success: false, code: 'TASK_PLAN_READ_ONLY', contentItems: [{ type: 'inputText', text: JSON.stringify({ code: 'TASK_PLAN_READ_ONLY', message, actionDispatched: false }) }] };
}
