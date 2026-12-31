import {managedContextPaths} from './managed-context-paths.mjs';
import { planningArgumentDiagnostic } from './planning-connector-schema.mjs';
import { withDirectArgumentDiagnostic } from './direct-argument-diagnostic.mjs';
import {CanonicalTaskPlanSource} from './canonical-task-plan-source.mjs';
import { createDirectTaskContextTools } from './direct-task-context-tools.mjs';
import { supportsTaskContext, withTaskContext } from './direct-task-context-schema.mjs';
import { DirectTaskRuntime } from './direct-task-runtime.mjs';
import { createDirectTaskContractTools } from './direct-task-contract-tools.mjs';
import { BROWSER_CLEANUP_PROTOCOL } from './browser-cleanup-policy.mjs';
import { browserPdfCursor, browserLocatorSchema, browserActionInputSchema, browserRecordingInputBranches, browserRecordingFields, BROWSER_RECORDING_READ_OPERATIONS, validateBrowserActionArguments } from './browser-action-contract.mjs';
import { projectBrowserFailureDiagnostic } from './browser-reference-diagnostic.mjs';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { connectorBrowserOwner } from './connector-browser-owner.mjs';
import { createWorkspaceToolHandler, WORKSPACE_PDF_READ_FIELDS, WORKSPACE_XLSX_READ_FIELDS } from './workspace-tools.mjs';
import { createBrowserToolHandler, containedBrowserAvailable, agentBrowserRequest, validateBrowserFillRequest, normalizeBrowserFillRequest, browserWheelScroll, validateBrowserWheelScroll } from './browser.mjs';
import { DirectExecutionJobs, DIRECT_JOB_LIMITS, DIRECT_JOB_STATES, directJobTerminal, directRequestDigest } from './direct-execution-jobs.mjs';
import { DesktopRestartOrigins } from './desktop-restart-origin.mjs';

export const DIRECT_EXECUTION_SCOPES = Object.freeze(['read', 'files:read', 'files:write', 'commands:run', 'browser:read', 'browser:write', 'planning:write']);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const clone = value => structuredClone(value);
const fail = (message, code = 'DIRECT_REQUEST_INVALID', status = 400) => Object.assign(new Error(message), { code, status });
const check = signal => { if (signal?.aborted) throw Object.assign(fail('Direct action cancelled.', 'ABORT_ERR', 409), { name: 'AbortError' }); };
const schema = (properties = {}, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const string = maxLength => ({ type: 'string', minLength: 1, maxLength });
const requestId = { ...string(120), pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$', description: "ID for this exact call on the current connectionId. Reuse it with identical arguments to recover a lost response. Use a new ID for changed arguments or a fresh read. If connectionId changed, inspect the prior job and effects before retrying." };
const jobId = { ...string(71), pattern: '^direct_[a-f0-9]{64}$' };
const pathField = { ...string(4096), description: "A file or folder path. Use a supplied absolute path as given, including locations outside the working directory. Relative paths resolve against that directory; it is not a filesystem or search boundary." };
const hashField = { type: 'string', pattern: '^[a-f0-9]{64}$', minLength: 64, maxLength: 64 };
const paging = { offset: { type: 'integer', minimum: 0, maximum: 1000000 }, limit: { type: 'integer', minimum: 1, maximum: 100 } };
const conversationId = { ...string(200), description: "Saved conversation ID returned by tabs. Reuse it for calls in that conversation. If omitted, the call uses connection-owned browser state; the selected UI conversation is not inferred." };
const browserIdentity = { tabId: string(200), browser: { const: 'relay' }, expectedUrl: string(20000), expectedDocumentId: string(200), conversationId };
const browserArgs = {
  inUse:{type:"boolean",description:"For tab_mark: protect an owned tab (true), or release your own mark (false). No ownership transfer; human marks remain protected."},
  destination: { enum: ['user', 'task'] }, destinationTabId: string(200), destinationOwnerKey: string(650), expectedOwnerKey: string(650),
  ...browserIdentity, observationReceipt: { ...string(80), description:'Use the latest usable same-tab observationReceipt for a dependent action after a mutation. Current observed refs suffice for click, hover, fill, select and ref-based scroll. Exact current observed pending dialog ID with matching tab, URL and document also suffices.' }, parentTabId: { anyOf: [string(200), { type: 'null' }] }, folderId: string(200), collectionId: { anyOf: [string(200), { type: 'null' }] }, parentCollectionId: { anyOf: [string(200), { type: 'null' }] }, expectedName: string(200), name: string(200), url: string(20000), ref: string(500), text: { type: 'string', maxLength: 16384, description: 'Required replacement text for fill; text:"" intentionally clears the field. Omit value when filling. Also used for type or expected text for wait.' }, value: { type: 'string', maxLength: 16384, description: 'Selection-only value for action:"select". Fill requires text and does not accept value.' }, key: string(40),
  interactionId: { ...string(50), pattern: '^browser_input_[a-f0-9-]{36}$' }, decision: { enum: ['accept', 'dismiss', 'acknowledge'] }, promptText: { type: 'string', maxLength: 4096, description: 'Response to the exact observed JavaScript prompt within the authorized task.' },
  operation: { enum: ['global', 'site', 'refresh', 'start', 'stop', 'delete'] },
  recordingId: browserRecordingFields.recordingId, durationMs: browserRecordingFields.durationMs, atMs: browserRecordingFields.atMs,
  enabled: { type: 'boolean' }, origin: string(2000),
  modifiers: { type: 'array', items: { enum: ['Alt', 'Control', 'Meta', 'Shift'] }, maxItems: 4, uniqueItems: true }, query: { type: 'string', maxLength: 1000 },
  x: { type: 'number', minimum: 0, maximum: 100000, description: 'CSS pixels from the left of the current page viewport; divide screenshot image X by imageScale.x.' }, y: { type: 'number', minimum: 0, maximum: 100000, description: 'CSS pixels from the top of the current page viewport; divide screenshot image Y by imageScale.y.' },
  deltaX: { type: 'number', description: 'For coordinate scroll: signed horizontal wheel movement in CSS pixels. Supply both deltas and current x/y, tab, URL and document identity.' }, deltaY: { type: 'number', description: 'For coordinate scroll: signed vertical wheel movement in CSS pixels. At least one delta must be nonzero; omit ref, direction and amount.' },
  direction: { enum: ['up', 'down', 'left', 'right'] }, amount: { type: 'number', minimum: 1, maximum: 2000 }, timeoutMs: { type: 'integer', minimum: 1, maximum: 30000 },
  scope: { enum: ['all', 'viewport', 'dialog', 'main'] },
  marks: { type: 'boolean' },
  mark: { type: 'integer', minimum: 1, maximum: 500 },
  locator: browserLocatorSchema,
};
function browserReadInputSchema(schema) {
  const {action} = schema.properties;
  return {...schema, oneOf: [
    ...browserRecordingInputBranches(schema.properties),
    {type: 'object', properties: {action: {const: 'snapshot'}, pdfCursor:false, marks:false}},
    {type: 'object', properties: {action: {const: 'screenshot'}, pdfCursor:false, view:false, locator:false}},
    {type: 'object', properties: {action: {const: 'read'}, view:false, scope:false, locator:false, marks:false}},
    {type: 'object', properties: {
      action: {enum: action.enum.filter(name => !['recording','snapshot','screenshot','read'].includes(name))},
      view: false, scope: false, locator: false, marks: false, pdfCursor:false,
    }},
  ]};
}

const definitions = [
  ['blackice_direct_status', "Check whether BLACKICE and its direct tools are available. Returns connectionId, granted scopes, browser availability, job state, restart state and tool catalog version. Supply nonce to see that same value in the response. This check reads no files or pages and starts no model.", 'read', schema({ nonce: { type: 'string', maxLength: 120, pattern: '^[A-Za-z0-9_.:-]*$' } }), false],
  ['blackice_list_jobs', "List jobs saved for this connection. Filter by status and page with offset/limit. Use a returned jobId with blackice_get_job for its result. Listing or reconnecting does not rerun jobs.", 'read', schema({ status: { enum: DIRECT_JOB_STATES }, ...paging }), false],
  ['blackice_get_job', "Read a saved job by jobId. Returns status, settled, effects, error or interaction, and the result when available. queued, running and cancelling are still pending; awaiting_input names the interaction to resolve. Page long result text with the returned nextOffset. includeImages:true returns image URLs saved by screenshot, recorded-frame or preview jobs. After a lost response, read this job to learn what happened before retrying.", 'read', schema({ jobId, offset: { type: 'integer', minimum: 0, maximum: 10000000 }, limit: { type: 'integer', minimum: 1, maximum: 50000 }, includeImages: { type: 'boolean' } }, ['jobId']), false],
  ['blackice_cancel_job', "Request cancellation by jobId. Read blackice_get_job until settled is true to see the final status and any completed effects. Cancellation does not undo effects already completed.", 'read', schema({ jobId }, ['jobId']), false],
  ['blackice_workspace_read', "Read and find files on the BLACKICE computer. A supplied absolute path can be read directly, including outside the working directory. list shows a folder; read opens text, DOCX, PDF, XLSX or PPTX; search looks for content inside the selected file/folder; find looks for a literal filename or path; patch_history reads saved edits.\nIf the location is unknown, use find with query. Omit path and roots for a computer-wide search; supply path or roots only to choose narrower locations. For later pages repeat the query/filters with the returned cursor and a new requestId. Inspect returned roots, searchComplete, errors and skippedCount. A miss describes that searched scope, not every file on the computer.\nRead one returned path per call. The working directory only resolves relative paths. Returns jobId; use blackice_get_job for the result.", 'files:read', schema({ requestId, action: { enum: ['list', 'read', 'search', 'find', 'patch_history'] }, path: pathField, startLine: { type: 'integer', minimum: 1, maximum: 200000 }, lineCount: { type: 'integer', minimum: 1, maximum: 1500 }, ...WORKSPACE_PDF_READ_FIELDS, ...WORKSPACE_XLSX_READ_FIELDS, query: { ...string(2000), description: 'For find: literal filename/path text. For search: literal content text inside path.' }, roots: { type: 'array', maxItems: 64, items: pathField, description: 'For find only: folders to search, including absolute paths outside the working directory. Omit both roots and path for computer-wide discovery.' }, match: { enum: ['name', 'path'] }, extensions: { type: 'array', maxItems: 16, items: string(32) }, cursor: { ...string(256), description: 'For find: cursor from the preceding page. Repeat its query and filters; use a new requestId to retrieve the next page.' }, timeoutMs: { type: 'integer', minimum: 100, maximum: 10000 }, caseSensitive: { type: 'boolean' }, limit: { type: 'integer', minimum: 1, maximum: 300, description: 'Maximum results: list accepts up to 300; find, search and patch_history accept up to 100.' }, depth: { type: 'integer', minimum: 0, maximum: 3 }, patchId: string(100) }, ['requestId', 'action']), false],
  ['blackice_workspace_write', "Write or patch one local UTF-8 file. write uses path and text. patch uses path, exact oldText and replacement newText; expectedHash rejects a file changed since it was read. undo_patch uses patchId and checks the saved edit. Relative paths use the configured working folder; absolute paths are accepted. Returns jobId; read blackice_get_job for the saved path, hash and patch receipt. On a hash conflict, read the current file before preparing a new edit.", 'files:write', schema({ requestId, action: { enum: ['write', 'patch', 'undo_patch'] }, path: pathField, text: { type: 'string', maxLength: 100000 }, oldText: string(100000), newText: { type: 'string', maxLength: 100000 }, expectedHash: hashField, patchId: string(100) }, ['requestId', 'action']), true],
  ['blackice_run_command', "Run command in BLACKICE's configured working folder, with timeoutMs up to 120000. Commands use the local account's filesystem access; the working directory does not restrict accessible paths. Returns jobId; read blackice_get_job for stdout, stderr, exitCode, timedOut and truncation. Cancellation stops the command's child process tree. This tool runs commands directly and starts no model.", 'commands:run', schema({ requestId, command: string(20000), timeoutMs: { type: 'integer', minimum: 100, maximum: 120000 } }, ['requestId', 'command']), true],
  ['blackice_browser_read', "Inspect BLACKICE browser tabs, a tab snapshot/text/screenshot, downloads, diagnostics, filtering status or owned browser recordings. Start with tabs to obtain tabId and conversationId; reuse conversationId for that conversation's calls. snapshot returns control refs and page identity; view:text is the default text/control snapshot, view:ax reads Chromium's Accessibility Tree across Shadow DOMs and React apps, and view:structure adds bounded DOM ancestry. Use scope:\"viewport\"|\"dialog\"|\"main\" or locator:{role,name,text,label,placeholder,within,exact,nth} to narrow large pages; screenshot supports marks:true for Set-of-Marks visual overlays (marks[]) usable with mark:N. After a same-tab mutation, a usable snapshot/read/screenshot also returns observationReceipt for the next dependent action. Read actions do not accept expectedUrl or expectedDocumentId.\nFor recording use action:recording with operation:status, events, frame or review and the returned recordingId. review returns a labeled sequence of historical frames around the latest recorded input or the supplied eventSequence; request includeImages:true when reading its job. Recording evidence does not supply live page refs or observationReceipt. For a viewed PDF, read returns page-numbered text or query matches; pass pdf.nextCursor as pdfCursor to continue. For unfiltered HTML read, after:0 starts main-document text paging. Pass frames[0].textPage.nextAfter as after until null. For diagnostics and recording events use after/limit to page events. tabs with query:\"stopped-task-recovery\" finds stopped-task tabs. Returns jobId; read blackice_get_job for the result.", 'browser:read', schema({ requestId, action: { enum: ['tabs', 'snapshot', 'read', 'screenshot', 'downloads', 'protection', 'diagnostics', 'recording'] }, tabId: browserIdentity.tabId, browser: browserIdentity.browser, conversationId, operation: { enum: [...BROWSER_RECORDING_READ_OPERATIONS] }, eventSequence: browserRecordingFields.eventSequence, recordingId: browserRecordingFields.recordingId, atMs: browserRecordingFields.atMs, view: { type: 'string', enum: ['text','structure','ax'], description: 'For snapshot only: text is the default text/control view; ax reads Chromium Accessibility Tree controls; structure adds bounded page ancestry using current control refs.' }, scope: { enum: ['all', 'viewport', 'dialog', 'main'], description: 'For snapshot and screenshot: restrict controls or Set-of-Marks badges to all, viewport, dialog, or main.' }, locator: browserLocatorSchema, marks: { type: 'boolean', description: 'For screenshot: overlay numbered badges ([1],[2],...) on visible interactive elements and return marks[].' }, query: { type: 'string', maxLength: 1000 }, pdfCursor:browserPdfCursor, after: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 256 } }, ['requestId', 'action']), false],
  ['blackice_browser_action', "Operate the contained BLACKICE browser. Use tabId from tabs and refs (or semantic locator / screenshot mark:N), expectedUrl and expectedDocumentId from a current snapshot. fill replaces text using text; select uses value; press uses key; named-key chords such as Ctrl+Enter or Control+Shift+Tab are supported, with Ctrl=Control, Cmd/Command=Meta and Option=Alt. Do not mix a chord with modifiers or repeat equivalent modifiers. Modified printable shortcuts other than Control/Meta+A remain unsupported. interaction requires the observed interactionId plus the tab and page identity. Reuse conversationId for calls in the same saved conversation.\nFor click, hover, fill, select or ref-based scroll with a current observed control ref, that ref suffices. Semantic locator:{role,name,text,label,placeholder,within,exact,nth} works on click, hover, fill, select and scroll; mark:N works on click and hover with expectedUrl/expectedDocumentId from a marked screenshot. For an exact current observed pending JavaScript dialog, interactionId with the matching tab, expectedUrl and expectedDocumentId also suffices without a separate receipt. Other dependent actions after a mutation use observationReceipt from the latest usable result or a fresh snapshot/read/screenshot. For suspend supply tabId and the receipt, omitting page identity. For coordinates, use the current screenshot and its page identity. Coordinates are CSS pixels from the top-left of the page viewport: x=imageX/imageScale.x and y=imageY/imageScale.y. Take a fresh screenshot after scrolling, zooming or resizing. Coordinate scroll requires both signed deltaX and deltaY, at least one nonzero; omit ref, direction and amount. Back, forward and reload use tabId and any required observationReceipt; omit expectedUrl and expectedDocumentId. Close uses tabId and can optionally include both the current expectedUrl and expectedDocumentId for a guarded close that refuses a changed page. Also omit page identity for tab selection, suspension and folder/tab organization.\nUse ordinary browser controls for authorized account fields and submissions. Password helpers are optional continuity tools. take_ownership and transfer_ownership use observed owner IDs; folder/tab actions organize the selected tabs.\nReturns jobId; inspect blackice_get_job and the resulting page. If a stale-page error says actionDispatched:false, take a fresh snapshot and try with its IDs. If dispatch is uncertain, inspect the page and saved result to decide the next action. Use action:recording operation:start on an owned tab whenever visual history will help, including before complex form work; optional durationMs defaults to 60000 and is limited to 300000. Use recordingId with stop or delete; blackice_browser_read reads status, events, frame or review. Check recording status before retrying an uncertain start." + BROWSER_CLEANUP_PROTOCOL, 'browser:write', schema({ requestId, action: { enum: ['recording','tab_mark','take_ownership', 'transfer_ownership', 'debug_reset', 'stop', 'open', 'navigate', 'click', 'hover', 'fill', 'type', 'select', 'press', 'scroll', 'wait', 'back', 'forward', 'reload', 'close', 'interaction', 'folder_create', 'folder_rename', 'folder_close', 'collection_create', 'collection_rename', 'collection_move', 'collection_remove', 'tab_collect', 'tab_move', 'tab_select', 'suspend', 'protection'] }, ...browserArgs }, ['requestId', 'action']), true],
  ['blackice_browser_upload', "Attach local files to a current browser file input. Supply tabId, paths, expectedUrl, expectedDocumentId and exactly one of ref or chooserId from the observed page. Reuse the conversationId that owns the tab. After a previous same-tab input, copy the fresh observationReceipt from blackice_browser_read into this upload. Absolute paths and paths relative to the configured working folder are accepted. No OS file picker opens. Returns jobId; inspect the upload receipt and page to see whether the site retained the files. If input state changed or cleared, inspect the current page before choosing the next action.", 'browser:write', schema({ requestId, ...browserIdentity, observationReceipt: { ...string(80), description:'Copy the latest successful same-tab snapshot/read/screenshot observationReceipt after a prior mutation; single-use.' }, ref: string(500), chooserId: { ...string(50), pattern: '^browser_input_[a-f0-9-]{36}$' }, paths: { type: 'array', items: pathField, minItems: 1, maxItems: 10 } }, ['requestId', 'tabId', 'paths', 'expectedUrl', 'expectedDocumentId']), true],
].map(([name, description, scope, inputSchema, mutating]) => ({ name, description, scope, requiredScopes: name === 'blackice_browser_upload' ? ['browser:write', 'files:read'] : [scope], inputSchema: name === 'blackice_browser_action' ? browserActionInputSchema(inputSchema) : name === 'blackice_browser_read' ? browserReadInputSchema(inputSchema) : inputSchema, mutating,
  annotations: { readOnlyHint: !mutating && name !== 'blackice_cancel_job', destructiveHint: mutating, idempotentHint: true, openWorldHint: scope.startsWith('browser:') || scope === 'commands:run' } }));

/** This bounded JSON-schema subset is intentionally local and never evaluates remote schemas. */
export function validDirectArguments(value, spec, depth = 0) {
  if (depth > 32 || !object(spec)) return false;
  if (Array.isArray(spec.type)) return spec.type.some(type => validDirectArguments(value, { ...spec, type }, depth + 1));
  if (spec.not && (spec.not === true || validDirectArguments(value, spec.not, depth + 1))) return false;
  if (spec.anyOf && !spec.anyOf.some(item => validDirectArguments(value, item, depth + 1))) return false;
  if (spec.oneOf && spec.oneOf.filter(item => validDirectArguments(value, item, depth + 1)).length !== 1) return false;
  if (Object.hasOwn(spec, 'const') && value !== spec.const || spec.enum && !spec.enum.includes(value)) return false;
  // Object keywords also apply inside untyped subschemas, e.g. the wheel's zero-delta exclusion.
  if (spec.type === 'object' || (spec.type === undefined && object(value))) {
    if (!object(value) || Object.keys(value).length < (spec.minProperties || 0)) return false;
    if (spec.required && !spec.required.every(key => Object.hasOwn(value, key))) return false;
    return Object.entries(value).every(([key, item]) => Object.hasOwn(spec.properties || {}, key)
      ? validDirectArguments(item, spec.properties[key], depth + 1) : spec.additionalProperties !== false);
  }
  if (spec.type === 'array') return Array.isArray(value) && value.length >= (spec.minItems || 0) && value.length <= (spec.maxItems ?? Infinity) && (!spec.uniqueItems || new Set(value.map(item => JSON.stringify(item))).size === value.length) && value.every(item => validDirectArguments(item, spec.items, depth + 1));
  if (spec.type === 'string') return typeof value === 'string' && !value.includes('\0') && value.length >= (spec.minLength || 0) && value.length <= (spec.maxLength ?? Infinity) && (!spec.pattern || new RegExp(spec.pattern).test(value));
  if (spec.type === 'integer') return Number.isSafeInteger(value) && value >= (spec.minimum ?? -Infinity) && value <= (spec.maximum ?? Infinity);
  if (spec.type === 'number') return typeof value === 'number' && Number.isFinite(value) && value >= (spec.minimum ?? -Infinity) && value <= (spec.maximum ?? Infinity);
  if (spec.type === 'boolean') return typeof value === 'boolean';
  if (spec.type === 'null') return value === null;
  return spec.type === undefined;
}

/** A working directory for relative paths, not a filesystem containment boundary. */
export class DirectWorkspaceRoot {
  constructor(root) { this.root = typeof root === 'string' && path.isAbsolute(root) ? path.resolve(root) : null; }
  async init() {
    if (!this.root) throw fail('Set an absolute working directory before using file or command tools.', 'DIRECT_WORKSPACE_UNAVAILABLE', 503);
    const info = await fs.stat(this.root);
    if (!info.isDirectory()) throw fail('The configured working directory is not a directory.', 'DIRECT_WORKSPACE_UNAVAILABLE', 503);
    return this.root;
  }
  async resolve(value = '.', { missing = false, directory = false } = {}) {
    const root = await this.init();
    if (typeof value !== 'string' || !value || value.length > 4096 || value.includes('\0')) throw fail('Choose a valid file or folder path.');
    const selected = path.resolve(root, value);
    try {
      const info = await fs.stat(selected); if (directory && !info.isDirectory()) throw fail('Choose a directory for this action.');
      return selected;
    } catch (error) { if (missing && error.code === 'ENOENT') return selected; throw error; }
  }
}

function publicJob(value) {
  return { jobId: value.id, requestId: value.requestId, tool: value.tool, action: value.action || value.arguments?.action || (value.tool === 'blackice_run_command' ? 'run' : null), status: value.status, revision: value.revision,
    createdAt: value.createdAt, updatedAt: value.updatedAt, startedAt: value.startedAt, finishedAt: value.finishedAt, settled: directJobTerminal(value),
    effects: clone(value.effects), resultAvailable: Object.hasOwn(value, 'resultAvailable') ? value.resultAvailable : value.result !== null, error: clone(value.error), interaction: clone(value.interaction), requiredScopes: [...value.requiredScopes],
    ...(value.resolvedByJobId ? {resolvedByJobId:value.resolvedByJobId} : {}),
    ...(value.status === 'awaiting_input' ? { nextAction: 'Resolve the observed interaction through a supported guarded browser action or the required native step, then inspect the page. This original action will not be replayed.' } : {}) };
}
const inputInteraction = (kind, message, extra = {}) => ({ id: `input_${randomUUID()}`, kind, message, createdAt: new Date().toISOString(), ...extra });
const safeError = error => ({ code: typeof error?.code === 'string' ? error.code.slice(0, 120) : 'DIRECT_ACTION_FAILED', message: typeof error?.message === 'string' ? error.message.slice(0, 1500) : 'The direct action failed.' });
const receiptText = result => (result?.contentItems || []).filter(item => item.type === 'inputText' && typeof item.text === 'string').map(item => item.text).join('\n\n');
const receiptJSON = result => { try { return JSON.parse(result?.contentItems?.find(item => item.type === 'inputText')?.text || 'null'); } catch { return null; } };
// Only adapter-owned fields establish dispatch/outcome facts. Returned JSON text
// may describe a page or another operation and is never authoritative here.
function directHostResultFacts(result) {
  const facts = {};
  if (!object(result)) return facts;
  for (const key of ['actionDispatched', 'inputDispatched', 'hostHandlerEntered'])
    if (Object.hasOwn(result, key) && typeof result[key] === 'boolean') facts[key] = result[key];
  if (Object.hasOwn(result, 'operationOutcome') && ['not-dispatched', 'observed', 'connected', 'completed', 'tool-error', 'unknown'].includes(result.operationOutcome))
    facts.operationOutcome = result.operationOutcome;
  for (const [key, stage] of [['observation', 'post-action'], ['artifact', 'image-save']]) {
    const value = Object.hasOwn(result, key) ? result[key] : null;
    if (!object(value) || !(key === 'artifact' ? ['saved', 'failed', 'cancelled'] : ['failed']).includes(value.status) || value.stage !== stage) continue;
    facts[key] = { stage, status: value.status };
    if (typeof value.code === 'string' && /^[A-Z][A-Z0-9_]{0,119}$/.test(value.code)) facts[key].code = value.code;
  }
  return facts;
}

const privateBrowserAction = action => ['fill', 'type', 'select', 'interaction'].includes(action);
const localBrowserUserTransfer = (client, tool, args) => client?.id === 'local-browser-tools'
  && client?.kind === 'local-browser' && tool === 'blackice_browser_action'
  && args?.action === 'transfer_ownership';
const privateBrowserInput = record => record.tool === 'blackice_browser_action' && privateBrowserAction(record.arguments.action);
const boundedFieldCount = value => Number.isSafeInteger(value) && value >= 0 && value <= 16384;
function durableInputReceipt(result, record) {
  // Input can be echoed into a value, label, URL, title, dialog or screenshot.
  // Do not try to find/replace one literal in an arbitrary returned page: keep
  // only adapter-owned identities and non-text outcome facts for this action.
  const data = receiptJSON(result) || {}, pending = data.pendingInteraction, value = { action: record.arguments.action, pageContentOmitted: true, inspectBeforeContinuing: true };
  for (const key of ['tabId', 'documentId']) if (typeof data[key] === 'string' && /^[A-Za-z0-9:_-]{1,200}$/.test(data[key])) value[key] = data[key];
  const outcomeFlags = directHostResultFacts(result);
  Object.assign(value, outcomeFlags);
  if (['different', 'unobserved'].includes(data.fieldValueState) && result.inputDispatched === true) {
    value.fieldValueState = data.fieldValueState;
    if (!result.success && data.code === 'BROWSER_FIELD_VALUE_DIFFERENT') value.code = data.code;
  }
  if (record.arguments.action === 'fill' && result.inputDispatched === true) {
    const normalized = data.fieldNormalization;
    if (result.success && data.receipt?.filled === true && object(normalized)
        && ['telephone-formatting','spinbutton-integer-formatting'].includes(normalized.kind)
        && boundedFieldCount(normalized.requestedCharacters) && normalized.requestedCharacters > 0
        && boundedFieldCount(normalized.observedCharacters) && normalized.observedCharacters > 0)
      value.fieldNormalization = {kind:normalized.kind,requestedCharacters:normalized.requestedCharacters,observedCharacters:normalized.observedCharacters};
    const limit = data.fieldLengthLimit;
    if (!result.success && value.code === 'BROWSER_FIELD_VALUE_DIFFERENT' && object(limit)
        && ['maxLength','requestedCharacters','observedCharacters'].every(key=>boundedFieldCount(limit[key]))
        && limit.requestedCharacters > limit.maxLength && limit.observedCharacters === limit.maxLength)
      value.fieldLengthLimit = {maxLength:limit.maxLength,requestedCharacters:limit.requestedCharacters,observedCharacters:limit.observedCharacters};
  }
  const receipt = {};
  for (const key of ['typed', 'filled']) if (data.receipt?.[key] === true) receipt[key] = true;
  if (typeof data.receipt?.selected === 'string') receipt.selected = true;
  if (data.receipt?.filled === false && value.fieldValueState === 'different') receipt.filled = false;
  if (data.receipt?.acknowledged === true) receipt.acknowledged = true;
  if (data.receipt?.replayed === false) receipt.replayed = false;
  if (['accept', 'dismiss', 'acknowledge'].includes(data.receipt?.decision)) receipt.decision = data.receipt.decision;
  if (typeof data.receipt?.interactionId === 'string' && /^browser_input_[a-f0-9-]{36}$/.test(data.receipt.interactionId)) receipt.interactionId = data.receipt.interactionId;
  if (Number.isSafeInteger(data.receipt?.characters) && data.receipt.characters >= 0 && data.receipt.characters <= 16384) receipt.characters = data.receipt.characters;
  if (Object.keys(receipt).length) value.receipt = receipt;
  if (object(pending)) {
    value.pendingInteraction = {};
    for (const key of ['id', 'kind', 'tabId', 'documentId', 'status', 'dialogType', 'reason']) if (typeof pending[key] === 'string' && /^[A-Za-z0-9:_-]{1,200}$/.test(pending[key])) value.pendingInteraction[key] = pending[key];
    if (typeof pending.multiple === 'boolean') value.pendingInteraction.multiple = pending.multiple;
  }
  if (!result.success) {
    // Host metadata survives redaction; error prose and page bodies never establish a cause.
    Object.assign(value, projectBrowserFailureDiagnostic(result));
    value.error = value.fieldLengthLimit
      ? `The field retained its declared ${value.fieldLengthLimit.maxLength}-character maximum. Rewrite the value within that limit before replacing it; the original input was dispatched.`
      : 'The browser input did not complete. Inspect the current page before repeating it.';
  }
  return { success: result.success, ...outcomeFlags, contentItems: [{ type: 'inputText', text: JSON.stringify(value) }] };
}

function privateDirectTraceEvent(event, record) {
  // An input may echo through any page field or native error. Trace callbacks
  // receive the same mechanical boundary as durable private-input receipts.
  const value = { privateInput: true, payloadOmitted: 'private-browser-input' };
  for (const key of ['type', 'stage', 'layer', 'phase', 'action', 'method', 'status'])
    if (typeof event[key] === 'string' && /^[A-Za-z0-9._:-]{1,160}$/.test(event[key])) value[key] = event[key];
  for (const key of ['actionDispatched', 'inputDispatched', 'driverInvoked', 'success', 'recovery'])
    if (typeof event[key] === 'boolean') value[key] = event[key];
  Object.assign(value, projectBrowserFailureDiagnostic(event));
  if (event.arguments) value.arguments = { action: record.arguments.action, privateInputOmitted: true };
  if (object(event.result) && typeof event.result.success === 'boolean' && Array.isArray(event.result.contentItems))
    value.result = ['durable.result', 'job.persisted'].includes(event.stage) ? clone(event.result) : durableInputReceipt(event.result, record);
  if (object(event.effects)) value.effects = { possible: event.effects.possible === true, confirmed: event.effects.confirmed === true };
  if (event.error) value.error = { ...projectBrowserFailureDiagnostic(event.error), message: 'Private browser failure details omitted.' };
  if (event.details) value.details = projectBrowserFailureDiagnostic(event.details);
  return value;
}

/** Concrete direct tools. This module has no engine, provider or model admission. */
export class DirectExecutionAPI {
  constructor({ dataDir, managedStores, allowedRoot, browser, patchStore, jobs, taskRuntime, taskStore, authorizeClient, isClosing = () => false, onChange = () => {}, additionalTools = [], inspectBrowserInteraction, resolveBrowserConversationOwner = null, getBrowserConversations = null, resolveDebugTraceRun = null, onDebugTrace = null, restartStatus = null, desktopRestart = null, maxConcurrent = 4, onStartupDiagnostics = null, startupTrace = null } = {}) {
    if (!Number.isSafeInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > 8) throw fail('Use 1–8 concurrent direct jobs.');
    if (restartStatus !== null && typeof restartStatus !== 'function') throw fail('Use an app-owned restart status provider.', 'DIRECT_TOOL_CONFIGURATION', 503);
    this.managedContextPaths = managedContextPaths({dataDir,...managedStores});
    this.jobs = jobs || new DirectExecutionJobs({ dataDir, onStartupDiagnostics, startupTrace }); this.workspace = new DirectWorkspaceRoot(allowedRoot); this.browser = browser; this.patchStore = patchStore;
    this.authorizeClient = authorizeClient; this.isClosing = isClosing; this.onChange = onChange; this.inspectBrowserInteraction = inspectBrowserInteraction; this.restartStatus = restartStatus;
    this.resolveBrowserConversationOwner = resolveBrowserConversationOwner;
    this.getBrowserConversations = getBrowserConversations;
    this.resolveDebugTraceRun = resolveDebugTraceRun; this.onDebugTrace = onDebugTrace;
    this.definitions = new Map(definitions.map(value => [value.name, clone(value)])); this.extensions = new Map(); this.active = new Map(); this.queue = []; this.queued = new Set(); this.revoked = new Set(); this.transient = new Map();
    this.desktopRestart = desktopRestart;
    this.restartOrigins = new DesktopRestartOrigins({ getJob: (id, options) => this.jobs.get(id, options), getActive: id => this.active.get(id), authorize: client => this.require(client, ['commands:run']) });
    this.maxConcurrent = maxConcurrent; this.closed = false; this.draining = false; this.ready = null;
    this.taskRuntime = taskRuntime || new DirectTaskRuntime({ dataDir, browser, reauthorize:(client,scopes=['browser:read'])=>this.require(client,scopes) });
    this.planSource=taskStore?new CanonicalTaskPlanSource({tasks:taskStore,runtime:this.taskRuntime,reauthorize:(client,scopes)=>this.require(client,scopes)}):null;
    if(this.planSource)this.taskRuntime.withPlanSnapshot=this.planSource.withPlanSnapshot.bind(this.planSource);
    for (const entry of [...createDirectTaskContractTools({runtime:this.taskRuntime,bindPlan:this.planSource?.bindPlan.bind(this.planSource)}), ...createDirectTaskContextTools({runtime:this.taskRuntime}), ...additionalTools]) {
      const def = entry?.definition;
      if (!object(def) || !/^blackice_[a-z0-9_]{1,70}$/.test(def.name) || this.definitions.has(def.name) || !DIRECT_EXECUTION_SCOPES.includes(def.scope) || !object(def.inputSchema) || typeof entry.execute !== 'function' || entry.durableArguments !== undefined && typeof entry.durableArguments !== 'function') throw fail('Register a concrete host-owned direct tool with a unique name, scope, schema and handler.');
      if (entry.timeoutMs !== undefined && entry.timeoutMs !== null && (!Number.isSafeInteger(entry.timeoutMs) || entry.timeoutMs < 1 || entry.timeoutMs > 86400000)) throw fail('Use a valid host-owned direct-tool time budget, or null for cancellable work without a timer.', 'DIRECT_TOOL_CONFIGURATION', 503);
      const registered = { ...clone(def), requiredScopes: [...new Set(def.requiredScopes || [def.scope])], mutating: def.mutating ?? !['read', 'files:read', 'browser:read'].includes(def.scope) };
      if (registered.requiredScopes.some(scope => !DIRECT_EXECUTION_SCOPES.includes(scope)) || !registered.requiredScopes.includes(def.scope) || !registered.inputSchema.required?.includes('requestId')) throw fail('An additional direct tool must declare its scopes and stable requestId.');
      registered.annotations ||= { readOnlyHint: !registered.mutating, destructiveHint: registered.mutating, idempotentHint: true, openWorldHint: true };
      this.definitions.set(def.name, registered); this.extensions.set(def.name, entry);
    }
    for(const def of this.definitions.values())if(def.inputSchema.required?.includes('requestId') && supportsTaskContext(def.name))def.inputSchema=withTaskContext(def.inputSchema);
  }
  init({ waitForStorageRecovery = true } = {}) {
    const initial = this.ready ||= (async () => {
      // This optional connector must not prevent the desktop app from opening
      // when its ledger needs local recovery. The ledger itself stays strict:
      // no damaged record is repaired, discarded or admitted around.
      try { await this.jobs.init(); } catch (error) { this.storageError = safeError(error); this.storageFailedAtInit = true; }
      if (this.workspace.root) { try { await this.workspace.init(); } catch (error) { this.workspaceError = safeError(error); } }
      return this;
    })();
    if (!this.storageFailedAtInit) return initial;
    return initial.then(async () => {
      // Only an initial, pre-dispatch read failure may retry; the ledger coalesces
      // attempts and enforces its cooldown/cap. Runtime failures remain latched.
      if (this.storageFailedAtInit && !this.closed) {
        if (!this.storageRecovery) {
          const recovery = this.jobs.init().then(() => {
            this.storageError = null; this.storageFailedAtInit = false;
          }, error => { this.storageError = safeError(error); }).finally(() => {
            if (this.storageRecovery === recovery) this.storageRecovery = null;
          });
          // Rejections are consumed even when status does not await this promise.
          this.storageRecovery = recovery;
        }
        if (waitForStorageRecovery) await this.storageRecovery;
      }
      return this;
    });
  }
  recordStorageFailure(error) {
    // A damaged receipt rejects its own operations. The job store separately
    // latches transaction failures that make every receipt unsafe to use.
    if (!error.invalidReceiptPayload || this.jobs.storageError) this.storageError = safeError(this.jobs.storageError || error);
  }
  async requireStorage() {
    await this.init();
    if (this.jobs.storageError) this.storageError = safeError(this.jobs.storageError);
    if (this.storageError) throw fail('Direct execution storage needs local recovery. Existing receipts were preserved and no job data or new action is available.', 'DIRECT_JOB_STORAGE', 503);
  }
  tools(client) {
    return [...this.definitions.values()].filter(tool => !client || ['read', ...tool.requiredScopes].every(scope => client.scopes?.includes(scope))).map(({ mutating, ...value }) => clone(value));
  }
  async require(client, requiredScopes = ['read']) {
    if (!object(client) || typeof client.id !== 'string' || !client.id || client.id.length > 240 || !Array.isArray(client.scopes) || this.revoked.has(client.id)) throw fail('Connect with an active authenticated ChatGPT grant.', 'DIRECT_AUTH_REQUIRED', 401);
    const required = [...new Set(['read', ...requiredScopes])];
    for (const scope of required) if (!client.scopes.includes(scope)) throw Object.assign(fail(`This action requires the ${scope} permission.`, 'DIRECT_SCOPE_REQUIRED', 403), { scope, requiredScopes: required });
    if (this.authorizeClient && await this.authorizeClient(client, { requiredScopes: required }) !== true) throw Object.assign(fail('This connector grant is no longer authorized for the action.', 'DIRECT_AUTH_REQUIRED', 401), { requiredScopes: required });
    if (this.revoked.has(client.id)) throw fail('This connector grant was revoked before the action was admitted.', 'DIRECT_AUTH_REQUIRED', 401);
  }
  validateRestartOrigin(origin, options) { return this.restartOrigins.validate(origin, options); }
  retainRestartOrigin(origin, receipt) {
    if (origin && ['scheduled', 'restarting'].includes(receipt?.status) && receipt.jobId === this.restartOrigins.context(origin).jobId) this.restartOrigins.retain(origin, this.desktopRestart.waitForHandoff());
  }
  async nativeRestart({ requestId, originToken, force = false, action = 'restart' } = {}, { waitForAcknowledgement } = {}) {
    if (!this.desktopRestart) throw fail('Native restart is unavailable in this runtime.', 'DESKTOP_RESTART_UNAVAILABLE', 503);
    if (typeof requestId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/.test(requestId) || !['restart', 'status', 'cancel'].includes(action) || typeof force !== 'boolean' || force && action !== 'restart') throw fail('Use one stable native restart request ID and --force only for restart.', 'DESKTOP_RESTART_ARGUMENTS');
    const origin = originToken === undefined ? null : await this.restartOrigins.resolve(originToken, requestId);
    const context = origin ? this.restartOrigins.context(origin) : { ownerId: 'local' };
    if (action !== 'restart') {
      const receipt = this.desktopRestart.receipt({ ownerId: context.ownerId, requestId });
      if (!receipt) throw fail('The restart request has no saved receipt for this owner.', 'DESKTOP_RESTART_NOT_FOUND', 404);
      const cancellationRequested = action === 'cancel' && this.desktopRestart.cancelPending({ ownerId: context.ownerId, requestId });
      return { receipt: this.desktopRestart.receipt({ ownerId: context.ownerId, requestId }), ...(action === 'cancel' ? { cancellationRequested } : {}) };
    }
    const receipt = await this.desktopRestart.request({ requestId, force, ...context, waitForAcknowledgement });
    this.retainRestartOrigin(origin, receipt);
    return { receipt };
  }
  async status(client, { nonce } = {}) {
    await this.init({ waitForStorageRecovery: false }); if (client) await this.require(client);
    let counts;
    if (!this.storageError) try { counts = await this.jobs.counts(client ? { ownerId: client.id } : {}); } catch (error) { this.storageError = safeError(error); }
    let restart;
    if (this.restartStatus) {
      let canRestart = Boolean(client?.scopes?.includes('commands:run'));
      if (canRestart) try { await this.require(client, ['commands:run']); } catch (error) { if (![401, 403].includes(error.status)) throw error; canRestart = false; }
      const value = await this.restartStatus({ ownerId: client?.id, canRestart });
      if (object(value)) {
        restart = { available: value.available === true, provider: value.provider === 'electron' ? 'electron' : null,
          status: ['idle', 'scheduled', 'restarting', 'completed', 'failed', 'cancelled', 'interrupted'].includes(value.status) ? value.status : 'unavailable' };
        if (canRestart && object(value.receipt) && value.receipt.ownerId === client.id) {
          restart.receipt = clone(value.receipt);
        }
      }
      if (client) await this.require(client, restart?.receipt ? ['commands:run'] : ['read']);
    }
    const modelStartingTools = ['blackice_start_chat', 'blackice_goal', 'blackice_planning_module']
      .filter(name => this.definitions.has(name));
    return { app: 'BLACKICE', mode: 'direct-execution', modelStarted: false, providerTurns: false, available: !this.closed && !this.isClosing() && !this.storageError, workspaceConfigured: Boolean(this.workspace.root), workspaceRestricted: false,
      ...(client ? { connectionId: client.id, grantedScopes: [...client.scopes] } : {}),
      containedBrowserAvailable: containedBrowserAvailable(this.browser?.status?.()), supportedScopes: [...DIRECT_EXECUTION_SCOPES], defaultScope: 'read', localMutationApproval: false,
      jobs: { available: !this.storageError, recovering: Boolean(this.storageRecovery && ['lease','scan','recovery-write'].includes(this.jobs.startup?.phase)), total: counts?.total ?? null, active: [...this.active.keys()].filter(id => !client || this.active.get(id).ownerId === client.id).length },
      capabilities: { directTools: true, durableJobs: true, reconnectReadsResults: true, automaticReplay: false, modelWorkers: modelStartingTools.length > 0, modelStartingTools, arbitraryAPIProxy: false, shellIsSandboxed: false },
      ...(restart ? { restart } : {}), ...(this.storageError ? { storageError: clone(this.storageError) } : {}), ...(this.workspaceError ? { workspaceError: clone(this.workspaceError) } : {}), ...(nonce !== undefined ? { nonce } : {}) };
  }
  async call(name, args, client) {
    if (name === 'blackice_planning_cycle') {
      // An old identical call may recover its receipt, but can never enter admission again.
      await this.require(client, ['commands:run','planning:write']);
      if (!object(args) || typeof args.requestId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/.test(args.requestId)) throw fail('Use a bounded stable requestId.');
      await this.init(); await this.requireStorage();
      const existing = await this.jobs.findRequest({ownerId:client.id,requestId:args.requestId,requestDigest:directRequestDigest({tool:name,arguments:args})});
      if (existing) { await this.require(client, existing.requiredScopes); return {...publicJob(existing),existing:true}; }
      throw fail('The automatic Planning pipeline is retired. Saved receipts remain readable; use modular graph tools.', 'PLANNING_CYCLE_RETIRED', 410);
    }
    const definition = this.definitions.get(name); if (!definition) throw fail('Unknown direct BLACKICE tool.', 'DIRECT_TOOL_UNKNOWN', 404);
    await this.require(client, definition.requiredScopes);
    if (!validDirectArguments(args, definition.inputSchema)) throw withDirectArgumentDiagnostic(
      fail(`Use the declared arguments for ${name}.` + planningArgumentDiagnostic(name,args,definition.inputSchema,validDirectArguments)),
      args, definition.inputSchema, validDirectArguments);
    directRequestDigest(args);
    if (name === 'blackice_direct_status') return this.status(client, args);
    await this.init();
    if (name === 'blackice_cancel_job') {
      // Revoking a capability must not prevent stopping already owned work, but
      // cancellation is not another route to the old action's protected details.
      const value = await this.cancel(args.jobId, { ownerId: client.id, reason: 'Requested by the authenticated connector.', beforeSignal: () => this.require(client) });
      if (value.durable === false) { await this.require(client); return value; }
      try { await this.require(client, value.requiredScopes); return value; }
      catch (error) {
        if (![401, 403].includes(error.status)) throw error;
        await this.require(client);
        return { jobId: value.jobId, status: value.status, revision: value.revision, settled: value.settled, detailsRestricted: true };
      }
    }
    await this.requireStorage();
    if (name === 'blackice_list_jobs') return this.listJobs(client, args);
    if (name === 'blackice_get_job') return this.getJob(args.jobId, client, args);
    if (this.closed || this.isClosing()) throw fail('BLACKICE is closing for maintenance. No direct action was admitted.', 'PROFILE_MAINTENANCE', 503);
    return this.submit(definition, clone(args), clone(client));
  }
  async listJobs(client, { status, offset = 0, limit = 40 } = {}) {
    await this.requireStorage(); await this.require(client);
    // Reconcile observed waits before applying the caller's terminal/pending filter.
    for (const waiter of await this.jobs.snapshot({ownerId:client.id,status:'awaiting_input'})) {
      try { await this.require(client,waiter.requiredScopes); }
      catch (error) { if ([401,403].includes(error.status)) continue; throw error; }
      await this.reconcileDialogWait(waiter);
    }
    // One immutable metadata view avoids payload copies and moving offset pages
    // while scope authorization yields to concurrent admissions or completions.
    const records = await this.jobs.snapshot({ ownerId: client.id, status });
    const decisions = new Map(), visible = [];
    for (const record of records) {
      const key = [...new Set(record.requiredScopes)].sort().join('\0');
      if (!decisions.has(key)) {
        try { await this.require(client, record.requiredScopes); decisions.set(key, true); }
        catch (error) { if (![401, 403].includes(error.status)) throw error; decisions.set(key, false); }
      }
      if (decisions.get(key)) visible.push(record);
    }
    // A scope refresh can race the earlier checks. Recheck their union before
    // releasing even error messages, interaction details or caller request IDs.
    await this.require(client, [...new Set(visible.flatMap(record => record.requiredScopes))]);
    return { jobs: visible.slice(offset, offset + limit).map(publicJob), total: visible.length, offset, limit,
      nextOffset: offset + limit < visible.length ? offset + limit : null, filteredToCurrentScopes: true };
  }
  async reconcileDialogWait(record) {
    const pending = record.interaction;
    if (record.status !== 'awaiting_input' || pending?.kind !== 'javascript_dialog'
        || !pending.browserInteractionId || !pending.tabId || !pending.documentId) return record;
    // Get a status snapshot from the driver. Do not activate, navigate or send input to the page.
    const disappeared = () => {
      for (const active of this.active.values()) if (active.dialogId === pending.browserInteractionId) return false;
      let status;
      try { status = this.browser?.status?.(); } catch { return false; } // No usable observation during shutdown.
      if (status?.available !== true || status.lifecycle !== 'ready') return false;
      const tab = status.tabs?.find(item => item.tabId === pending.tabId);
      if (!tab || tab.contained !== true || tab.documentId !== pending.documentId || tab.suspended !== false
          || tab.interactionSettling !== false || tab.loading !== false || tab.rendererFailure || tab.protectedContent) return false;
      const conversation = record.arguments?.conversationId ?? record.browserConversationId;
      if (conversation ? tab.owner?.conversationId !== conversation :
          tab.owner && tab.owner.taskId !== connectorBrowserOwner(record.ownerId).taskId) return false;
      return !tab.pendingInteraction || (typeof tab.pendingInteraction.id === 'string' && tab.pendingInteraction.id !== pending.browserInteractionId);
    };
    if (!disappeared()) return record;
    const updated = await this.jobs.update(record.id, current => {
      if (current.status !== 'awaiting_input' || current.interaction?.id !== pending.id || !disappeared()) return null;
      return {status:'interrupted', finishedAt:new Date().toISOString(), interaction:null,
        resolvedInteraction:current.interaction, error:{code:'DIRECT_DIALOG_NO_LONGER_PENDING',
          message:'The observed dialog is no longer pending on this document. Its decision is unconfirmed. Inspect the page before continuing.'}};
    });
    if (updated.error?.code === 'DIRECT_DIALOG_NO_LONGER_PENDING' && record.revision < updated.revision) this.changed(updated);
    return updated;
  }
  async getJob(id, client, { offset = 0, limit = 12000, includeImages = false } = {}) {
    await this.requireStorage(); await this.require(client); let record = await this.jobs.get(id, { ownerId: client.id });
    await this.require(client, record.requiredScopes);
    record = await this.reconcileDialogWait(record);
    const value = publicJob(record);
    if (record.result !== null) {
      const text = receiptText(record.result), images = (record.result.contentItems || []).filter(item => item.type === 'inputImage' && typeof item.imageUrl === 'string');
      value.result = { success: record.result.success === true, ...directHostResultFacts(record.result), text: { text: text.slice(offset, offset + limit), offset, limit, totalCharacters: text.length, nextOffset: offset + limit < text.length ? offset + limit : null }, imageCount: images.length,
        ...(includeImages ? { images: images.map(item => ({ imageUrl: item.imageUrl })) } : {}) };
    }
    // Historical receipts are explicit lookup results, never automatic context.
    return value;
  }
  async browserOwner(clientId, selectedConversationId) {
    if (selectedConversationId === undefined) return connectorBrowserOwner(clientId);
    if (typeof this.resolveBrowserConversationOwner !== 'function') throw fail('Saved conversation browser ownership is unavailable in this runtime.', 'BROWSER_CONVERSATIONS_UNAVAILABLE', 503);
    const owner = await this.resolveBrowserConversationOwner(selectedConversationId);
    if (!owner?.taskId || !owner.conversationId || owner.nodeId !== 'conversation') throw fail('The saved conversation could not be resolved.', 'BROWSER_CONVERSATION_NOT_FOUND', 404);
    return { ...owner, allowUserTabs: false };
  }
  async browserTabsResult(result, selectedConversationId) {
    if (!result?.success || typeof this.getBrowserConversations !== 'function') return result;
    const allConversations = await this.getBrowserConversations();
    const conversations = selectedConversationId === undefined ? allConversations
      : allConversations.filter(item => item.id === selectedConversationId || item.taskId === selectedConversationId);
    const byTask = new Map(allConversations.map(item => [item.taskId || item.id, item]));
    return { ...result, contentItems: result.contentItems.map(item => {
      if (item.type !== 'inputText') return item;
      let value; try { value = JSON.parse(item.text); } catch { return item; }
      if (!Array.isArray(value?.tabs)) return item;
      const tabs = value.tabs.map(tab => {
        const conversation = tab.owner && byTask.get(tab.owner.conversationId || tab.owner.taskId);
        return { ...tab, ownershipKind: tab.owner ? 'ai' : 'user', conversationId: conversation?.id || null, conversationTitle: conversation?.title || null };
      });
      return { ...item, text: JSON.stringify({ ...value, tabs, conversations, browserScope: selectedConversationId === undefined ? { kind: 'connection' } : { kind: 'conversation', conversationId: selectedConversationId } }) };
    }) };
  }
  async submit(definition, args, client) {
    const { requestId: requestedId, ...operation } = args;
    const extension = this.extensions.get(definition.name), payload = extension ? args : operation;
    const {taskContext,...adapterPayload}=payload;
    const { conversationId: selectedConversationId, ...browserPayload } = adapterPayload;
    this.validateAction(definition.name, definition.name.startsWith('blackice_browser_') ? browserPayload : supportsTaskContext(definition.name)?adapterPayload:payload);
    const requiredScopes=taskContext&&supportsTaskContext(definition.name)&&!definition.name.startsWith('blackice_browser_')?[...new Set([...definition.requiredScopes,'planning:write'])]:definition.requiredScopes;
    await this.require(client,requiredScopes);
    const requestDigest = directRequestDigest({ tool: definition.name, arguments: payload });
    // An identical retry reads its admitted receipt even if the page has since
    // closed or become reserved. It never repeats admission or browser work.
    const existing = await this.jobs.findRequest({ ownerId: client.id, requestId: requestedId, requestDigest });
    if (existing) { await this.require(client, existing.requiredScopes); return { ...publicJob(existing), existing: true }; }
    if (definition.name.startsWith('blackice_browser_') && !localBrowserUserTransfer(client, definition.name, payload)) agentBrowserRequest({ ...browserPayload, action: definition.name === 'blackice_browser_upload' ? 'upload' : payload.action, browser: 'relay' }, this.browser?.status?.(), await this.browserOwner(client.id, selectedConversationId));
    const browserSecret = definition.name === 'blackice_browser_action' && privateBrowserAction(payload.action);
    const transientArguments = Boolean(extension?.durableArguments || browserSecret);
    const mapped=extension?.durableArguments?extension.durableArguments(clone(supportsTaskContext(definition.name)?adapterPayload:payload)):null;
    if(extension?.durableArguments&&!object(mapped))throw fail('The host tool did not supply valid durable request metadata.','DIRECT_TOOL_CONFIGURATION',503);
    const durable = extension?.durableArguments ? {...mapped,...(supportsTaskContext(definition.name)&&taskContext?{taskContext}:{})} : browserSecret ? { ...payload,
      ...Object.fromEntries(['text', 'value', 'promptText', 'url', 'expectedUrl', 'query'].filter(key => Object.hasOwn(payload, key)).map(key => [key, '[input retained only in process memory]'])) } : payload;
    if (!object(durable)) throw fail('The host tool did not supply valid durable request metadata.', 'DIRECT_TOOL_CONFIGURATION', 503);
    const retainedClient = { id: client.id, label: typeof client.label === 'string' ? client.label.slice(0, 160) : 'ChatGPT', kind: typeof client.kind === 'string' ? client.kind : 'chatgpt', scopes: [...client.scopes], ...(typeof client.grantId === 'string' ? { grantId: client.grantId } : {}) };
    const { created, job } = await this.jobs.admit({ ownerId: client.id, requestId: requestedId, tool: definition.name, arguments: durable, requiredScopes, client: retainedClient, mutating: definition.mutating,
      transientArguments, originalRequestDigest: requestDigest });
    if (created) { if (transientArguments) this.transient.set(job.id, payload); this.changed(job); this.schedule(job.id); }
    return { ...publicJob(job), existing: !created };
  }
  validateAction(name, args) {
    const allowed = fields => { if (Object.keys(args).some(key => !fields.includes(key))) throw fail('Use only the fields for this specific action.'); };
    if (name === 'blackice_workspace_read') {
      const common = ['action', 'path'];
      const byAction = { list: ['limit', 'depth'], read: ['startLine', 'lineCount', ...Object.keys(WORKSPACE_PDF_READ_FIELDS), ...Object.keys(WORKSPACE_XLSX_READ_FIELDS)], search: ['query', 'caseSensitive', 'limit'], find: ['query', 'caseSensitive', 'limit', 'roots', 'match', 'extensions', 'cursor', 'timeoutMs'], patch_history: ['patchId', 'limit'] };
      allowed([...common, ...byAction[args.action]]);
      if (args.action === 'search' && !args.query || args.action === 'search' && args.limit > 100 || args.action === 'patch_history' && args.limit > 100) throw fail('Supply a literal search query and a supported result limit.');
      if (args.action === 'find' && (!args.cursor && !args.query || args.query !== undefined && args.query.length > 256 || args.limit > 100 || args.path !== undefined && args.roots !== undefined)) throw fail('Supply a literal filename/path query of 1–256 characters, at most 100 results, and either path or roots.');
      if (args.action === 'patch_history' && args.path !== undefined) throw fail('Patch history uses the configured working directory and an optional receipt ID.');
    }
    if (name === 'blackice_workspace_write') {
      const byAction = { write: ['path', 'text', 'expectedHash'], patch: ['path', 'oldText', 'newText', 'expectedHash'], undo_patch: ['patchId'] };
      allowed(['action', ...byAction[args.action]]);
      const required = { write: ['path', 'text'], patch: ['path', 'oldText', 'newText'], undo_patch: ['patchId'] };
      if (!required[args.action].every(key => Object.hasOwn(args, key))) throw fail('Supply the required fields for this file action.');
    }
    if (name.startsWith('blackice_browser_')) {
      const action = name === 'blackice_browser_upload' ? 'upload' : args.action;
      if (action !== 'scroll' && (args.deltaX !== undefined || args.deltaY !== undefined)) throw fail('Use wheel deltas only with coordinate scroll.');
      if (browserWheelScroll(args)) {
        try { validateBrowserWheelScroll({ ...args, browser: args.browser ?? 'relay' }); }
        catch (error) { throw fail(error.message); }
      }
      if (args.view !== undefined || args.pdfCursor !== undefined || action === 'read' && args.after !== undefined) validateBrowserActionArguments(args);
      if (action === 'recording') {
        const operations = name === 'blackice_browser_read' ? BROWSER_RECORDING_READ_OPERATIONS : ['start','stop','delete'];
        if (!operations.includes(args.operation)) throw fail('Use browser inspection for recording status/events/frame/review, and browser actions for start/stop/delete.');
        validateBrowserActionArguments(args); return;
      }
      if (action === 'diagnostics') { allowed(['action', 'browser', 'tabId', 'after', 'limit']); if (!args.tabId) throw fail('Select an explicitly observed contained browser tab.'); return; }
      if (['debug_reset', 'stop'].includes(action)) { allowed(['action', 'browser', 'tabId', 'expectedUrl', 'expectedDocumentId']); if (!args.tabId || !args.expectedUrl || !args.expectedDocumentId) throw fail('Debug controls require an exact observed tab, URL and document identity.'); return; }
      if (action === 'protection') {
        if (name === 'blackice_browser_read') { allowed(['action', 'browser', 'operation']); if (args.operation !== undefined && args.operation !== 'status') throw fail('Use status to inspect browser filtering.'); return; }
        if (!['global', 'site', 'refresh'].includes(args.operation)) throw fail('Choose global, site or refresh for a filtering change.');
        allowed(['action', 'browser', 'operation', ...(args.operation === 'site' ? ['tabId', 'origin', 'enabled'] : args.operation === 'global' ? ['enabled'] : [])]);
        if (args.operation !== 'refresh' && typeof args.enabled !== 'boolean' || args.operation === 'site' && (!args.tabId || !args.origin)) throw fail('Supply the filtering preference and the observed tab/origin for a site change.');
        return;
      }
      if (['take_ownership', 'transfer_ownership'].includes(action)) {
        allowed(['action','browser','tabId','expectedUrl','expectedDocumentId','destination','destinationTabId','destinationOwnerKey','expectedOwnerKey']);
        if (!args.tabId || !args.expectedUrl || !args.expectedDocumentId) throw fail('Ownership changes require the exact observed tab, URL and document identity.');
        return;
      }
      const organization = { folder_create: ['name'], folder_rename: ['folderId', 'name'], folder_close: ['folderId'], collection_create: ['name', 'parentCollectionId'], collection_rename: ['collectionId', 'name', 'expectedName'], collection_move: ['collectionId', 'parentCollectionId'], collection_remove: ['collectionId'], tab_collect: ['tabId', 'collectionId'], tab_move: ['tabId', 'folderId', 'parentTabId'], tab_select: ['tabId'], suspend: ['tabId', 'observationReceipt'] };
      if (Object.hasOwn(organization, action)) {
        allowed(['action', 'browser', ...organization[action]]);
        if (['folder_create', 'folder_rename', 'collection_create', 'collection_rename'].includes(action) && !args.name?.trim() || ['folder_rename', 'folder_close'].includes(action) && !args.folderId || ['collection_rename', 'collection_move', 'collection_remove'].includes(action) && !args.collectionId) throw fail('Supply the observed folder and name required for this organization action.');
      } else if (action === 'interaction') {
        allowed(['action', 'browser', 'tabId', 'interactionId', 'decision', 'promptText', 'expectedUrl', 'expectedDocumentId', 'observationReceipt']);
        if (!args.interactionId || !args.decision || !args.expectedUrl || !args.expectedDocumentId) throw fail('Supply the exact observed interaction, document, URL and decision.');
        if (args.promptText !== undefined && args.decision !== 'accept') throw fail('Prompt text is only valid when accepting an observed prompt.');
      } else if (['name', 'interactionId', 'decision', 'promptText', 'operation', 'enabled', 'origin'].some(key => Object.hasOwn(args, key))) throw fail('Use only the fields for this specific browser action.');
      if (!['tabs', 'downloads', 'open', 'folder_create', 'folder_rename', 'folder_close', 'collection_create', 'collection_rename', 'collection_move', 'collection_remove'].includes(action) && !args.tabId) throw fail('Select an explicitly observed contained browser tab.');
      if (['open', 'navigate'].includes(action) && !args.url || ['click', 'hover'].includes(action) && !args.ref && !(Number.isFinite(args.x) && Number.isFinite(args.y)) || ['fill', 'select'].includes(action) && !args.ref || action === 'upload' && Boolean(args.ref) === Boolean(args.chooserId) || action === 'press' && !args.key || action === 'type' && (!args.text || !args.expectedDocumentId || !args.expectedUrl)) throw fail('Supply the observed target and required fields for this browser action.');
      if (['click', 'hover'].includes(action) && !args.ref && !args.locator && args.mark === undefined && (!args.expectedDocumentId || !args.expectedUrl)) throw fail('Coordinate input requires a freshly observed document identity and URL.');
      if (args.expectedDocumentId !== undefined || args.expectedUrl !== undefined) if (!['click', 'hover', 'fill', 'select', 'press', 'type', 'upload', 'interaction', 'scroll', 'close'].includes(action) || !args.expectedDocumentId || !args.expectedUrl) throw fail('Use document guards with click, hover, fill, select, press, type, upload, interaction, scroll or guarded close and supply both identity and URL.');
      if (action === 'fill') { try { validateBrowserFillRequest(normalizeBrowserFillRequest(args)); } catch (error) { throw fail(error.message); } }
      if (action === 'type' && typeof args.text !== 'string' || action === 'select' && typeof args.value !== 'string') throw fail('Supply text or a selection value for this input action.');
    }
  }
  changed(record) { try { this.onChange({ type: 'direct.job', job: publicJob(record) }); } catch {} }
  schedule(id) { if (this.closed || this.storageError || this.queued.has(id) || this.active.has(id)) return; this.queued.add(id); this.queue.push(id); queueMicrotask(() => { void this.drain(); }); }
  drain() {
    if (this.drainPromise || this.closed || this.storageError) return this.drainPromise;
    this.drainPromise = this.drainJobs().finally(() => { this.drainPromise = null; }); return this.drainPromise;
  }
  async drainJobs() {
    try {
      while (!this.closed && !this.storageError && this.active.size < this.maxConcurrent && this.queue.length) {
        const id = this.queue.shift(); this.queued.delete(id);
        let record;
        try { record = await this.jobs.get(id); }
        catch (error) {
          if (!error.invalidReceiptPayload) throw error;
          this.transient.delete(id);
          continue;
        }
        if (record.status !== 'queued') continue;
        if (this.closed) { this.queue.unshift(id); this.queued.add(id); break; }
        const active = { ownerId: record.ownerId,
          dialogId:record.tool === 'blackice_browser_action' && record.arguments.action === 'interaction' ? record.arguments.interactionId : null,
          controller: new AbortController(), settled: null };
        this.active.set(id, active); active.settled = this.execute(record, active).catch(error => {
          this.recordStorageFailure(error);
        }).finally(() => { this.active.delete(id); this.transient.delete(id); this.restartOrigins.finish(id); queueMicrotask(() => { void this.drain(); }); });
      }
    } catch (error) { this.storageError = safeError(error); }
  }
  async bindDebugTrace(record, owner, selectedConversationId) {
    if (selectedConversationId === undefined || !owner?.runId || typeof this.resolveDebugTraceRun !== 'function' || typeof this.onDebugTrace !== 'function') return null;
    try {
      const run = await this.resolveDebugTraceRun({ ...owner });
      if (run?.debugTrace !== true || run.id !== owner.runId || (run.taskId || run.id) !== owner.taskId) return null;
      return event => {
        try {
          const payload = privateBrowserInput(record) ? privateDirectTraceEvent(event, record) : clone(event);
          const pending = this.onDebugTrace(run.id, { ...payload, callId: record.id, operationId: record.id, jobId: record.id, requestId: record.requestId, tool: record.tool });
          if (typeof pending?.catch === 'function') pending.catch(() => {});
        } catch {}
      };
    } catch { return null; }
  }
  async execute(initial, active) {
    let record = initial;
    const traceScope = {}, trace = (stage, detail = {}) => traceScope.emit?.({ type: 'direct.execution', stage, ...detail });
    try {
      await this.require(record.client, record.requiredScopes); check(active.controller.signal);
      if(record.tool==='blackice_planning_cycle')throw fail('The automatic Planning pipeline is retired. Saved receipts remain readable.','PLANNING_CYCLE_RETIRED',410);
      if (this.closed || this.isClosing()) throw fail('BLACKICE is closing. The direct action was not dispatched.', 'PROFILE_MAINTENANCE', 503);
      const args = record.transientArguments ? this.transient.get(record.id) : record.arguments;
      if (!args) throw fail('Transient action inputs are no longer available. The action was not dispatched.', 'DIRECT_INPUT_EXPIRED', 409);
      const prepared = await this.prepare(record, args, active.controller.signal, traceScope); check(active.controller.signal);
      await this.require(record.client, record.requiredScopes); check(active.controller.signal);
      if (this.closed || this.isClosing()) throw fail('BLACKICE is closing. The direct action was not dispatched.', 'PROFILE_MAINTENANCE', 503);
      const dispatchesAction = prepared.dispatchesAction !== false;
      record = await this.jobs.update(record.id, current => current.status === 'queued' ? { status: 'running', startedAt: new Date().toISOString(), dispatched: dispatchesAction, effects: { possible: dispatchesAction && current.mutating, confirmed: false }, interaction: null } : null);
      if (record.status !== 'running') return;
      await this.require(record.client, record.requiredScopes); check(active.controller.signal);
      if (this.closed || this.isClosing()) throw fail('BLACKICE is closing. The direct action was not dispatched.', 'PROFILE_MAINTENANCE', 503);
      this.changed(record);
      const extension = this.extensions.get(record.tool);
      const duration = extension?.timeoutMs === null ? null : extension?.timeoutMs ?? (record.tool === 'blackice_run_command' ? (args.timeoutMs || 30000) + 5000 : 40000);
      if (duration !== null) active.timer = setTimeout(() => { void this.cancel(record.id, { reason: 'The direct action exceeded its time budget; cancellation was requested. Inspect possible effects before repeating.' }).catch(error => { this.recordStorageFailure(error); active.controller.abort(); }); }, duration);
      let result = await prepared(); clearTimeout(active.timer);
      trace('adapter.result', { result });
      if (!object(result) || typeof result.success !== 'boolean' || !Array.isArray(result.contentItems) || Buffer.byteLength(JSON.stringify(result)) > DIRECT_JOB_LIMITS.resultBytes) throw fail('The direct tool result was invalid or exceeded its durable output limit. Inspect any possible effects before retrying.', 'DIRECT_RESULT_INVALID', 502);
      if (privateBrowserInput(record)) result = durableInputReceipt(result, record);
      trace('durable.result', { result });
      const interaction = await this.browserInteraction(record, result);
      const decisionArgs = record.arguments;
      const decisionReceipt = record.tool === 'blackice_browser_action' && decisionArgs.action === 'interaction'
        && result.success && result.actionDispatched !== false ? receiptJSON(result)?.receipt : null;
      const answeredDialogId = decisionReceipt?.replayed === false && decisionReceipt.interactionId === decisionArgs.interactionId
        && (decisionReceipt.decision === decisionArgs.decision || (decisionArgs.decision === 'acknowledge' && decisionReceipt.acknowledged === true))
        ? decisionReceipt.interactionId : null;
      const unverifiedFieldValue = record.tool === 'blackice_browser_action' && ['fill','select'].includes(decisionArgs.action)
        && receiptJSON(result)?.fieldValueState === 'unobserved';
      const alsoUpdated = [];
      const notDispatched = record.tool.startsWith('blackice_browser_') ? result.actionDispatched === false
        : record.tool === 'blackice_workspace_write' && receiptJSON(result)?.actionDispatched === false;
      const noDispatchEffects = notDispatched || record.tool.startsWith('blackice_connected_browser_') && result.actionDispatched === false;
      const upstreamCompleted = record.tool === 'blackice_connected_browser_action'
        && result.actionDispatched === true && result.operationOutcome === 'completed';
      const tabCreated = record.tool === 'blackice_browser_action' && decisionArgs.action === 'open'
        && result.actionDispatched === true && result.receipt?.tabCreated === true;
      const artifactFailed = upstreamCompleted && result.artifact?.stage === 'image-save' && result.artifact.status === 'failed';
      const commandOutcome = record.tool === 'blackice_run_command' && result.commandExecution && typeof result.code === 'string'
        ? {
            code: result.code,
            ...(Number.isSafeInteger(result.commandExecution.exitCode) ? { exitCode: result.commandExecution.exitCode } : {}),
            ...(result.commandExecution.status ? { commandStatus: result.commandExecution.status } : {}),
            message: result.code === 'WORKSPACE_COMMAND_EXIT_NONZERO'
              ? `Command exited with code ${result.commandExecution.exitCode}. Read stdout and stderr in the saved result to judge whether it indicates a failure or an ordinary non-zero exit.`
              : result.code === 'WORKSPACE_COMMAND_TIMED_OUT'
                ? 'The command timed out before exiting. Read the saved result before deciding what to do next.'
                : 'The command did not exit cleanly. Read the saved result before deciding what to do next.',
          }
        : null;
      record = await this.jobs.update(record.id, current => directJobTerminal(current) ? null : ({ status: current.status === 'cancelling' ? 'cancelled' : interaction ? 'awaiting_input' : result.success && !notDispatched ? 'succeeded' : 'failed',
        finishedAt: interaction && current.status !== 'cancelling' ? null : new Date().toISOString(), result, interaction: current.status === 'cancelling' ? null : interaction,
        ...(answeredDialogId ? {answeredDialogId} : {}),
        dispatched: current.dispatched && !noDispatchEffects,
        effects: { possible: current.dispatched && !noDispatchEffects && current.mutating,
          confirmed: current.dispatched && !noDispatchEffects && !interaction && !unverifiedFieldValue && current.mutating && (result.success === true || upstreamCompleted || tabCreated) },
        error: current.status === 'cancelling' ? { code: 'DIRECT_CANCELLED_AFTER_DISPATCH', message: 'Cancellation was requested after dispatch. The tool returned this receipt; inspect its result before repeating any action.' }
          : interaction || result.success && !notDispatched ? null
          : artifactFailed ? { code: 'DIRECT_ARTIFACT_FAILED', message: 'The browser operation completed, but saving its requested image failed. Read the saved result; do not repeat the browser operation to recover the image.' }
          : commandOutcome
          || { code: 'DIRECT_TOOL_FAILED', message: 'The tool did not complete the requested action. Read the saved result before deciding what to do next.' } }), {alsoUpdated});
      for (const waiter of alsoUpdated) this.changed(waiter);
      trace('job.persisted', { status: record.status, effects: record.effects, result: record.result, error: record.error });
      this.changed(record);
    } catch (error) {
      clearTimeout(active.timer);
      const hostFacts = directHostResultFacts(error);
      const nativeResult = record.tool === 'blackice_connected_browser_action' ? error.connectedBrowserResult : null;
      const retainedResult = object(nativeResult) && typeof nativeResult.success === 'boolean'
        && Array.isArray(nativeResult.contentItems) && Buffer.byteLength(JSON.stringify(nativeResult)) <= DIRECT_JOB_LIMITS.resultBytes
        ? nativeResult : null;
      const completedNative = record.tool === 'blackice_connected_browser_action'
        && hostFacts.actionDispatched === true && hostFacts.operationOutcome === 'completed';
      const resultOmitted = nativeResult && !retainedResult ? { resultOmitted: 'invalid-or-oversized-native-result' } : {};
      record = await this.jobs.update(initial.id, current => directJobTerminal(current) ? null : ({
        status: current.status === 'cancelling' || active.controller.signal.aborted ? 'cancelled' : 'failed',
        finishedAt: new Date().toISOString(), interaction: null,
        ...(retainedResult ? { result: retainedResult } : {}),
        ...(error.actionDispatched === false ? { dispatched: false } : {}),
        effects: { possible: error.actionDispatched !== false && current.dispatched && current.mutating,
          confirmed: completedNative && current.dispatched && current.mutating },
        error: active.controller.signal.aborted
          ? { code: 'DIRECT_CANCELLED', ...hostFacts, ...resultOmitted,
              message: completedNative
                ? 'Cancellation was requested after the native browser completed its operation. Its completed effects were retained; do not replay the action.'
                : current.dispatched ? 'Cancellation requested after dispatch. Inspect the retained outcome and any possible effects before repeating.'
                : 'Cancelled before the tool was dispatched.' }
          : privateBrowserInput(current)
            ? { code: 'DIRECT_BROWSER_INPUT_FAILED', ...hostFacts, ...projectBrowserFailureDiagnostic(error), message: 'The browser input could not complete. Inspect the current page before repeating it.' }
            : { ...safeError(error), ...hostFacts, ...resultOmitted, ...(current.tool.startsWith('blackice_browser_') ? projectBrowserFailureDiagnostic(error) : {}) },
      }));
      trace('job.persisted', { status: record.status, effects: record.effects, result: record.result, error: record.error });
      this.changed(record);
    }
    // The adapter can fail after the native dialog has already closed.
    // Wait for its receipt to commit before observing the remaining waits.
    if (active.dialogId && directJobTerminal(record) && !record.answeredDialogId) {
      const dialogId = active.dialogId;
      active.dialogId = null;
      const waiters = await this.jobs.snapshot({ownerId:record.ownerId,status:'awaiting_input'});
      for (const waiter of waiters) {
        if (waiter.interaction?.browserInteractionId === dialogId) await this.reconcileDialogWait(waiter);
      }
    }
  }
  async prepare(record, original, signal, traceScope = {}) {
    const args = clone(original), extension = this.extensions.get(record.tool);
    const taskContext=supportsTaskContext(record.tool)?args.taskContext:undefined;
    if(supportsTaskContext(record.tool))delete args.taskContext;
    if (extension) {
      if(taskContext)await this.taskRuntime.rejectUnsupportedContext({ownerId:record.ownerId,taskContext,tool:record.tool});
      if (record.requiredScopes.some(scope => scope.startsWith('files:'))) await this.workspace.init();
      return async () => {
        if (record.requiredScopes.some(scope => scope.startsWith('files:'))) await this.workspace.init();
        check(signal);
        const restartOrigin = this.desktopRestart && record.tool === 'blackice_restart' ? this.restartOrigins.issue(record, signal) : null;
        const result = await extension.execute(args, { signal, jobId: record.id, client: clone(record.client), ...(restartOrigin ? { restartOrigin, waitForRestartReceipt: () => this.restartOrigins.read(restartOrigin) } : {}) });
        if (restartOrigin) this.retainRestartOrigin(restartOrigin, receiptJSON(result));
        return result;
      };
    }
    if (record.tool.startsWith('blackice_browser_')) {
      // Apply only an unambiguous spelling correction to the transient execution copy.
      // The durable caller arguments and request identity remain unchanged.
      if (record.tool === 'blackice_browser_action' && args.action === 'fill') {
        const normalized = normalizeBrowserFillRequest(args);
        if (normalized !== args) { args.text = normalized.text; delete args.value; }
      }
      // An explicit local desktop/CLI transfer belongs to the person operating
      // BLACKICE. It may hand off a completed prior task's observed tab; remote
      // connector and ordinary agent tools keep their original task ownership.
      const userTransfer = localBrowserUserTransfer(record.client, record.tool, args);
      const selectedConversationId = args.conversationId; delete args.conversationId;
      const owner = userTransfer ? null : await this.browserOwner(record.ownerId, selectedConversationId);
      if (!userTransfer) traceScope.emit = await this.bindDebugTrace(record, owner, selectedConversationId);
      if (!userTransfer) Object.assign(args, agentBrowserRequest({ ...args, action: record.tool === 'blackice_browser_upload' ? 'upload' : args.action, browser: 'relay' }, this.browser?.status?.(), owner));
      if (record.tool === 'blackice_browser_upload') { args.action = 'upload'; args.paths = await Promise.all(args.paths.map(value => this.workspace.resolve(value))); }
      traceScope.emit?.({ type: 'direct.execution', stage: 'arguments.prepared', arguments: args });
      if (this.inspectBrowserInteraction && !['recording','tab_mark','diagnostics', 'take_ownership', 'transfer_ownership', 'interaction', 'folder_create', 'folder_rename', 'folder_close', 'collection_create', 'collection_rename', 'collection_move', 'collection_remove', 'tab_collect', 'tab_move', 'tab_select', 'suspend', 'protection'].includes(args.action)) {
        const pending = await this.inspectBrowserInteraction(args);
        if (pending) {
          const blocked = async () => ({ success: false, contentItems: [{ type: 'inputText', text: JSON.stringify({ pendingInteraction: pending, actionDispatched: false }) }] });
          blocked.dispatchesAction = false; return blocked;
        }
      }
      const validateUploadPath = value => this.workspace.resolve(value);
      const beforeDispatch = async ({ signal: activeSignal } = {}) => {
        await this.require(record.client, record.requiredScopes); check(activeSignal || signal);
        if (selectedConversationId !== undefined) await this.browserOwner(record.ownerId, selectedConversationId);
        if (this.closed || this.isClosing()) throw fail('BLACKICE is closing. The browser action was not dispatched.', 'PROFILE_MAINTENANCE', 503);
        if (record.tool === 'blackice_browser_upload') for (const value of args.paths) await validateUploadPath(value);
        check(activeSignal || signal);
      };
      if (userTransfer) return async () => {
        const value = await this.browser.perform({ ...args, browser: 'relay' },
          { signal, source: 'user', beforeDispatch });
        return { success: true, contentItems: [{ type: 'inputText', text: JSON.stringify(value) }] };
      };
      const handler = createBrowserToolHandler({ browser: this.browser, owner, signal, maxCalls: 1, beforeDispatch,
        ...(traceScope.emit ? { onTrace: event => traceScope.emit(event) } : {}),
        ...(record.tool === 'blackice_browser_upload' ? { validateUploadPath } : {}) });
      return async () => {
        const call = {name:'relay_browser',callId:record.id,arguments:{...args,browser:'relay'}};
        // Task contexts remain inspectable metadata, never browser action gates.
        let operationDescriptor;
        try {
          operationDescriptor = await handler.describeOperation(call, { signal });
        } catch (error) {
          // Preflight can reject stale page evidence before the handler runs.
          // Reuse its observation-only recovery without dispatching the input.
          const recovered = await handler.recoverStaleReference(call, error, { signal });
          if (recovered) return recovered;
          throw error;
        }
        const result = await handler(call,{signal,operationId:record.id,requestId:record.requestId,jobId:record.id,operationDescriptor});
        return args.action === 'tabs' ? this.browserTabsResult(result, selectedConversationId) : result;
      };
    }
    const cwd = await this.workspace.init();
    if (record.tool === 'blackice_run_command') args.action = 'run';
    let target;
    if (['list', 'read', 'search', 'write', 'patch'].includes(args.action)) { target = await this.workspace.resolve(args.path || '.', { missing: args.action === 'write', directory: args.action === 'list' }); args.path = target; }
    if (['patch_history', 'undo_patch'].includes(args.action) && args.patchId) {
      if (!this.patchStore) throw fail('Durable patch history is unavailable.', 'DIRECT_PATCH_UNAVAILABLE', 503);
      const receipt = await this.patchStore.get(args.patchId,{signal}); await this.workspace.resolve(receipt.path);
    }
    const restartOrigin = this.desktopRestart && record.tool === 'blackice_run_command' ? this.restartOrigins.issue(record, signal) : null;
    const handler = createWorkspaceToolHandler({ cwd, signal, protectedPaths:this.managedContextPaths, patchStore: this.patchStore, fileSearchScope: 'direct:' + record.ownerId, runId: record.id, nodeId: 'direct', maxCalls: 1, ...(restartOrigin ? { restartOriginToken: this.restartOrigins.token(restartOrigin) } : {}) });
    return async () => {
      // Resolve against the configured working directory immediately before use.
      await this.workspace.init(); if (target) await this.workspace.resolve(target, { missing: args.action === 'write' }); check(signal);
      let result = taskContext ? await this.taskRuntime.executeScoped({ownerId:record.ownerId,client:record.client,taskContext,adapterId:'relay_workspace',operationId:record.id,handler,call:{name:'relay_workspace',arguments:args},signal}) : await handler({ name: 'relay_workspace', arguments: args }, { signal });
      await this.workspace.init(); if (target) await this.workspace.resolve(target, { missing: args.action === 'write' });
      return result;
    };
  }
  async browserInteraction(record, result) {
    if (!record.tool.startsWith('blackice_browser_')) return null;
    const data = receiptJSON(result), supplied = data?.pendingInteraction || data?.interaction;
    if (object(supplied)) {
      const kind = ['browser', 'javascript_dialog', 'http_auth', 'file_chooser', 'sign_in', 'verification', 'permission'].includes(supplied.kind) ? supplied.kind : 'browser';
      return inputInteraction(kind, supplied.status === 'blocked' ? 'The browser could not complete this interaction. Inspect its exact status before acknowledgment or a required native step; the action will not be replayed.' : 'An observed browser interaction is pending. Use a supported guarded decision or the required native step; the original action will not be replayed.', {
        ...(typeof supplied.id === 'string' ? { browserInteractionId: supplied.id.slice(0, 200) } : {}),
        ...(typeof (supplied.tabId || data.tabId || record.arguments.tabId) === 'string' ? { tabId: supplied.tabId || data.tabId || record.arguments.tabId } : {}),
        ...(typeof supplied.documentId === 'string' ? { documentId: supplied.documentId.slice(0, 200) } : {}),
        ...(['pending', 'blocked'].includes(supplied.status) ? { status: supplied.status } : {}),
      });
    }
    // Older snapshots contain historical warning strings. They are not evidence
    // that a dialog is still pending; only a concrete adapter interaction blocks.
    return null;
  }
  async pendingInteractions() {
    await this.init();
    if (this.storageError) return { available: false, storageError: clone(this.storageError), jobs: [], total: null, offset: 0, limit: 100, nextOffset: null };
    for (const waiter of await this.jobs.snapshot({status:'awaiting_input'})) await this.reconcileDialogWait(waiter);
    const list = await this.jobs.list({ status: 'awaiting_input', limit: 100 });
    return { available: true, ...list, jobs: list.jobs.map(record => ({ ...publicJob(record), owner: { id: record.ownerId, label: record.client.label }, request: clone(record.arguments) })) };
  }
  async reject(id, interactionId) {
    await this.requireStorage();
    const current = await this.jobs.get(id);
    if (current.status !== 'awaiting_input' || current.interaction?.id !== interactionId) throw fail('This exact pending interaction is no longer available.', 'DIRECT_INTERACTION_CHANGED', 409);
    return this.cancel(id, { reason: 'Rejected locally.', expectedRevision: current.revision });
  }
  async resolveInteraction(id, interactionId) {
    await this.requireStorage();
    const current = await this.jobs.get(id);
    if (current.status !== 'awaiting_input' || current.interaction?.id !== interactionId) throw fail('This exact browser interaction is no longer available.', 'DIRECT_INTERACTION_CHANGED', 409);
    const record = await this.jobs.update(id, () => ({ status: 'interrupted', finishedAt: new Date().toISOString(), resolvedInteraction: current.interaction, interaction: null,
      error: { code: 'DIRECT_REINSPECT_REQUIRED', message: 'The local person acknowledged the blocker. Inspect the current page and prior effects before submitting a new action; the original action was not replayed.' } }), { expectedRevision: current.revision });
    this.changed(record); return publicJob(record);
  }
  async cancel(id, { ownerId, reason = 'Cancelled locally.', expectedRevision, beforeSignal } = {}) {
    try {
      await this.requireStorage();
      const current = await this.jobs.get(id, { ownerId });
      const restartCancellationRequested = this.desktopRestart?.cancelPending({ ownerId: current.ownerId, jobId: id }) === true;
      if (directJobTerminal(current)) return { ...publicJob(current), ...(restartCancellationRequested ? { restartCancellationRequested: true } : {}) };
      const record = await this.jobs.update(id, value => directJobTerminal(value) ? null : ({ status: this.active.has(id) && value.dispatched ? 'cancelling' : 'cancelled', interaction: null,
        ...(this.active.has(id) && value.dispatched ? {} : { finishedAt: new Date().toISOString() }), error: { code: 'DIRECT_CANCEL_REQUESTED', message: reason }, effects: { possible: value.dispatched && value.mutating, confirmed: false } }), { expectedRevision });
      this.active.get(id)?.controller.abort(); this.transient.delete(id); this.changed(record); return publicJob(record);
    } catch (error) {
      if (error.code !== 'DIRECT_JOB_STORAGE') throw error;
      this.recordStorageFailure(error);
      // The live executor is sufficient to identify and stop owned work. It is
      // not a replacement receipt store: keep uncertain disk evidence untouched.
      await beforeSignal?.();
      const active = this.active.get(id);
      if (!active || ownerId !== undefined && active.ownerId !== ownerId) throw error;
      this.desktopRestart?.cancelPending({ ownerId: active.ownerId, jobId: id });
      active.controller.abort();
      return { jobId: id, cancellationRequested: true, settled: false, durable: false, detailsRestricted: true, storageUnavailable: true };
    }
  }
  async revokeClient(ownerId) {
    this.revoked.add(ownerId);
    this.desktopRestart?.cancelPending({ ownerId });
    for (const active of this.active.values()) if (active.ownerId === ownerId) active.controller.abort();
    await this.init();
    if (this.jobs.storageError) this.storageError = safeError(this.jobs.storageError);
    if (this.storageError) return { ownerId, cancelled: 0, available: false, storageError: clone(this.storageError) };
    const records = await this.jobs.snapshot({ ownerId, unfinishedOnly: true }); let cancelled = 0;
    for (const record of records) { await this.cancel(record.id, { ownerId, reason: 'Connector access was revoked locally.' }); cancelled++; }
    return { ownerId, cancelled };
  }
  async close({ timeoutMs = 15000 } = {}) {
    if (this.closePromise) return this.closePromise;
    const cancelledRestart = this.desktopRestart?.cancelPending();
    this.closed = true;
    for (const active of this.active.values()) active.controller.abort();
    this.closePromise = (async () => {
      await this.init();
      await this.drainPromise;
      const cancelSaved = async (id, reason) => {
        if (this.storageError || this.jobs.storageError) return;
        try { await this.cancel(id, { reason }); }
        catch (error) {
          if (error.code !== 'DIRECT_JOB_STORAGE' && !this.jobs.storageError) throw error;
          this.recordStorageFailure(error);
        }
      };
      for (const [id] of this.active) await cancelSaved(id, 'BLACKICE is closing.');
      for (const id of this.queue.splice(0)) { this.queued.delete(id); await cancelSaved(id, 'BLACKICE closed before this queued action was dispatched.'); }
      const work = Promise.allSettled([...this.active.values()].map(value => value.settled)); let timer;
      try {
        await Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => reject(fail('A direct action has not acknowledged shutdown. Its ledger remains locked; inspect possible effects before restarting.', 'DIRECT_SHUTDOWN_UNCONFIRMED', 503)), timeoutMs); })]);
      } finally { clearTimeout(timer); }
      if (cancelledRestart) await this.desktopRestart.waitForHandoff();
      this.transient.clear(); await this.taskRuntime.close(); await this.jobs.close();
    })().catch(error => { this.closePromise = null; throw error; });
    return this.closePromise;
  }
}
