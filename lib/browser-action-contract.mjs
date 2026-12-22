// Pure browser input rules shared by model admission and the workspace.
// These checks run before an observation is reserved or a native driver is entered.
import { browserValidationDiagnostic } from './browser-reference-diagnostic.mjs';
import { normalizeBrowserAddress } from '../public/browser-address.mjs';
import { preparePressRequest, keyboardModifiers, browserPressKeySchema, browserKeyboardModifiersSchema, browserPressArgumentsSchema } from './browser-key-contract.mjs';

const invalid = (message, validationField, args, reason, context) => Object.assign(new Error(message), {
  ...(validationField ? { validationField } : {}),
  ...(args && validationField ? { validationDiagnostic:browserValidationDiagnostic(args,validationField,reason,context) } : {}),
  code: 'BROWSER_VALIDATION', actionDispatched: false, inputDispatched: false, stage: 'validation',
});
const identityActions = new Set(['handoff', 'type', 'press', 'click', 'hover', 'fill', 'select', 'upload', 'interaction', 'take_ownership', 'transfer_ownership', 'debug_reset', 'stop', 'scroll', 'screenshot', 'read', 'close']);

export const browserLocatorSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    role: { type: 'string', minLength: 1, maxLength: 64 },
    name: { type: 'string', minLength: 1, maxLength: 300 },
    text: { type: 'string', minLength: 1, maxLength: 300 },
    label: { type: 'string', minLength: 1, maxLength: 300 },
    placeholder: { type: 'string', minLength: 1, maxLength: 300 },
    within: { type: 'string', enum: ['dialog', 'main', 'viewport'] },
    exact: { type: 'boolean' },
    nth: { type: 'integer', minimum: 0, maximum: 200 },
  },
  anyOf: [
    { required: ['role'] },
    { required: ['name'] },
    { required: ['text'] },
    { required: ['label'] },
    { required: ['placeholder'] },
  ],
};

function validateBrowserLocator(locator, args) {
  if (!locator || typeof locator !== 'object' || Array.isArray(locator))
    throw invalid('Locator must be an object specifying role, name, text, label, or placeholder.', 'locator', args);
  const allowedKeys = new Set(Object.keys(browserLocatorSchema.properties));
  if (Object.keys(locator).some(key => !allowedKeys.has(key)))
    throw invalid('Locator contains an unsupported property.', 'locator', args);
  for (const [key, max] of [['role', 64], ['name', 300], ['text', 300], ['label', 300], ['placeholder', 300]]) {
    if (locator[key] !== undefined && (typeof locator[key] !== 'string' || !locator[key].trim() || locator[key].length > max))
      throw invalid(`Locator ${key} must be a non-empty string.`, 'locator', args);
  }
  if (!['role', 'name', 'text', 'label', 'placeholder'].some(key => typeof locator[key] === 'string' && locator[key].trim()))
    throw invalid('Locator requires at least one of role, name, text, label, or placeholder.', 'locator', args);
  if (locator.within !== undefined && !['dialog', 'main', 'viewport'].includes(locator.within))
    throw invalid('Locator within must be dialog, main, or viewport.', 'locator', args);
  if (locator.exact !== undefined && typeof locator.exact !== 'boolean')
    throw invalid('Locator exact must be boolean.', 'locator', args);
  if (locator.nth !== undefined && (!Number.isSafeInteger(locator.nth) || locator.nth < 0 || locator.nth > 200))
    throw invalid('Locator nth must be an integer from 0 to 200.', 'locator', args);
}

export const browserPdfCursor = {
  type:'object', additionalProperties:false, required:['documentId','startPage','startChar'],
  properties:{documentId:{type:'string', minLength:1, maxLength:200},
    startPage:{type:'integer', minimum:1, maximum:2000}, startChar:{type:'integer', minimum:0, maximum:2000000}},
  description:'For read on a displayed PDF. Pass pdf.nextCursor and repeat the same query for subsequent search results.',
};

export const browserWheelScroll = args => args?.action === 'scroll' && ['x', 'y', 'deltaX', 'deltaY'].some(key => Object.hasOwn(args, key));
export function validateBrowserWheelScroll(args) {
  if (args.ref !== undefined || args.direction !== undefined || args.amount !== undefined || ![args.x, args.y, args.deltaX, args.deltaY].every(Number.isFinite) || args.x < 0 || args.y < 0 || !args.deltaX && !args.deltaY || args.browser !== 'relay' || typeof args.tabId !== 'string' || !args.tabId || args.tabId.length > 200 || args.tabId.startsWith('firefox:'))
    throw invalid('Use action:"scroll" with browser:"relay", tabId, x, y, deltaX and deltaY. Supply both finite deltas, at least one nonzero; x/y must be nonnegative. Omit ref, direction and amount for coordinate wheel input.');
  if (typeof args.expectedDocumentId !== 'string' || !args.expectedDocumentId || args.expectedDocumentId.length > 200 || typeof args.expectedUrl !== 'string' || !args.expectedUrl || args.expectedUrl.length > 20000)
    throw invalid('Coordinate action:"scroll" requires expectedUrl and expectedDocumentId from the current screenshot, plus its observationReceipt after a preceding mutation.');
  try { normalizeBrowserAddress(args.expectedUrl); } catch (error) { throw invalid(error.message); }
}

export function validateBrowserFillRequest(args) {
  if (typeof args.text !== 'string' || args.value !== undefined)
    throw invalid('Fill requires an explicit text string and does not accept value. Use text:"" to intentionally clear a field; value is only for select.');
  return args.text;
}

export const BROWSER_RECORDING_READ_OPERATIONS = Object.freeze(['status', 'events', 'frame', 'review']);
export const BROWSER_RECORDING_OPERATIONS = Object.freeze(['start', 'stop', ...BROWSER_RECORDING_READ_OPERATIONS, 'delete']);
export const isBrowserRecordingRead = args => args?.action === 'recording' && BROWSER_RECORDING_READ_OPERATIONS.includes(args.operation);
export const browserRecordingFields = Object.freeze({
  recordingId: { type: 'string', minLength: 1, maxLength: 200, pattern: '^[a-zA-Z0-9_.:-]{1,200}$', description: 'Owned recording ID returned by start or status. Historical review does not require the tab to remain open.' },
  durationMs: { type: 'integer', minimum: 1000, maximum: 300000, description: 'For start: bounded capture duration, default 60000 milliseconds. Stop early when the interaction is complete.' },
  atMs: { type: 'integer', minimum: 0, maximum: 300000, description: 'For frame: position in milliseconds from recording start.' },
  eventSequence: { type: 'integer', minimum: 1, description: 'For review: sequence of a recorded input event from events. Omit to review the latest input.' },
});
const recordingOperationFields = {
  start: ['tabId', 'durationMs'], stop: ['recordingId'], status: ['recordingId'],
  events: ['recordingId', 'after', 'limit'], frame: ['recordingId', 'atMs'], review: ['recordingId', 'eventSequence'], delete: ['recordingId'],
};
export function browserRecordingInputBranches(properties) {
  if (!properties.action.enum.includes('recording')) return [];
  const available = properties.operation.enum || [properties.operation.const];
  return BROWSER_RECORDING_OPERATIONS.filter(operation => available.includes(operation)).map(operation => ({
    type: 'object',
    properties: Object.fromEntries(['action', 'operation', 'browser', 'requestId', 'conversationId', ...recordingOperationFields[operation]]
      .filter(key => Object.hasOwn(properties, key)).map(key => [key, key === 'action' ? {const:'recording'} : key === 'operation' ? {const:operation} : {}])),
    required: ['action', 'operation', ...(operation === 'start' ? ['tabId'] : operation === 'status' ? [] : ['recordingId'])],
    additionalProperties: false,
  }));
}

export const BROWSER_VISION_OPERATIONS = Object.freeze(['start', 'watch', 'state', 'wait_for', 'loop', 'stop']);
const visionRectSchema = {
  type: 'object',
  properties: { x: { type: 'number', minimum: 0 }, y: { type: 'number', minimum: 0 }, width: { type: 'number', minimum: 1 }, height: { type: 'number', minimum: 1 } },
  required: ['x', 'y', 'width', 'height'],
  additionalProperties: false,
};
const visionConditionSchema = {
  type: 'object',
  description: 'Visual predicate: {kind:"region_settled"|"region_changed"|"region_fill"|"template_found"|"template_lost"|"motion_settled"|"distance"|"angle_error", ...} or boolean combinator {all:[...]} / {any:[...]} / {not:{...}}. Fields by kind: region_settled(region,minMs), region_changed(region,minDelta?), region_fill(region,op:"<"|"<="|">"|">="|"==",value), template_found(name,minCount?), template_lost(name), motion_settled(maxCount?), distance(from,to,op,px), angle_error(from,to,op,deg). Entities for from/to: "motion", a template name, or {x,y}.',
};
const visionRuleSchema = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['pointer', 'hold_key', 'tap_key', 'hold_button', 'tap_button'], description: 'pointer moves mouse to target; hold_key holds key continuously; tap_key pulses edge-triggered keys every intervalMs; hold_button/tap_button hold or pulse mouse button at current pointer.' },
    when: { ...visionConditionSchema, description: 'Optional predicate; omit to fire unconditionally every frame. When false, held keys/buttons for this rule are released.' },
    target: { description: 'For action:"pointer": "motion" (largest moving blob), a tracked template name, a motion blob id, or fixed CSS point {x,y}.' },
    leadSec: { type: 'number', description: 'For action:"pointer": velocity lead time in seconds (e.g. 0.15) to aim ahead of moving targets.' },
    offsetX: { type: 'number', description: 'Optional CSS X offset added to pointer target.' },
    offsetY: { type: 'number', description: 'Optional CSS Y offset added to pointer target.' },
    key: { type: 'string', description: 'For hold_key/tap_key: key name such as "w", "a", "s", "d", "Space", "ArrowUp", "z", "x", "c".' },
    button: { type: 'string', enum: ['left', 'right', 'middle'], description: 'For hold_button/tap_button: mouse button (default "left").' },
    intervalMs: { type: 'integer', minimum: 50, description: 'For tap_key/tap_button (or pulsing hold_key/hold_button): repeat cadence in ms (default 250ms for tap_key/tap_button).' },
    pulseMs: { type: 'integer', minimum: 20, description: 'Optional key/button down duration per pulse in ms (default 50ms).' },
  },
  required: ['action'],
};
export const browserVisionFields = Object.freeze({
  visionId: { type: 'string', minLength: 1, maxLength: 200, pattern: '^[a-zA-Z0-9_.:-]{1,200}$', description: 'Active vision session ID returned by action:"vision" operation:"start".' },
  fps: { type: 'integer', minimum: 5, maximum: 60, description: 'For vision start: target frame analysis rate (5–60 fps, default 30).' },
  roi: { ...visionRectSchema, description: 'Optional CSS-pixel region of interest {x,y,width,height} to restrict visual analysis.' },
  templates: {
    type: 'array', maxItems: 16,
    description: 'For vision watch: template trackers cropped from the current frame.',
    items: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        rect: visionRectSchema,
        rotatable: { type: 'boolean', description: 'True to match across 24 rotations with circular mask.' },
        threshold: { type: 'number', description: 'Normalized cross-correlation threshold 0..1 (default 0.62; 0.42–0.55 for animated sprites).' },
        maxInstances: { type: 'integer', minimum: 1, maximum: 20 },
      },
      required: ['name', 'rect'],
    },
  },
  regions: {
    type: 'array', maxItems: 24,
    description: 'For vision watch: region monitors tracking color/luminance change, quiet settledMs, or directional bar fillRatio (0..1).',
    items: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        rect: visionRectSchema,
        kind: { type: 'string', enum: ['color', 'bar'] },
        direction: { type: 'string', enum: ['ltr', 'rtl', 'ttb', 'btt'] },
        activeColor: { description: 'Hex "#RRGGBB", "rgb(r,g,b)", or {r,g,b} for bar fill detection.' },
        colorTolerance: { type: 'number', description: 'Euclidean RGB distance tolerance (default 90).' },
        changeThreshold: { type: 'number', description: 'Mean luminance delta to flag changed:true (default 2.0).' },
      },
      required: ['name', 'rect'],
    },
  },
  motion: { anyOf: [{ type: 'boolean' }, { type: 'object' }], description: 'For vision watch: enable scroll-compensated frame-diff motion blob & velocity tracking (true or {threshold, cellSize, minCells, maxBlobs, compensateScroll}).' },
  colors: {
    type: 'array', maxItems: 16,
    description: 'For vision watch: color-signature blob trackers to detect unseen objects by RGB/hex color without a prior template.',
    items: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        color: { description: 'Target color as "#RRGGBB", "rgb(r,g,b)", or {r,g,b}.' },
        tolerance: { type: 'number', description: 'Euclidean RGB distance tolerance (default 65).' },
        minCells: { type: 'integer', minimum: 1 },
        maxCells: { type: 'integer', minimum: 1 },
        maxBlobs: { type: 'integer', minimum: 1, maximum: 20 },
      },
      required: ['name', 'color'],
    },
  },
  mask: { anyOf: [{ type: 'boolean' }, { type: 'object' }], description: 'For vision watch: enable static edge occupancy grid (true or {gridW, gridH, edgeThreshold}).' },
  scroll: { anyOf: [{ type: 'boolean' }, { type: 'object' }], description: 'For vision watch: enable camera/scroll pan estimation (true or object).' },
  condition: { ...visionConditionSchema, description: 'For vision wait_for: visual predicate to await.' },
  rules: { type: 'array', maxItems: 24, description: 'For vision loop: frame-rate reactive input rules. Pointer rules run before button/key rules; omit "when" to fire unconditionally.', items: visionRuleSchema },
  controller: { type: 'string', maxLength: 16000, description: 'For vision loop: optional sandboxed JS function body executed each frame as (state, memory) => ({pointer?:{x,y}, keys?:string[], tapKeys?:(string|{key,intervalMs?,pulseMs?})[], buttons?:string[], tapButtons?:string[], wake?:boolean, wakeReason?:string, debug?:any}). state includes elapsedMs (since this loop started), dtMs, loopFrame (0-based), held ({keys,buttons}), roi, templates, motion (scroll-compensated), colors, regions, scroll, and mask.{isBlocked(x,y), lineClear(x1,y1,x2,y2)}. Omitting keys/buttons in a returned object releases them (return null for no change). memory persists across frames and consecutive loop calls on this visionId (use state.elapsedMs for per-loop timing). Hard 25ms/frame CPU cap; all inputs released on exit. Omit controller and rules on subsequent loop calls to reuse the last compiled controller with updated memory/maxDurationMs.' },
  memory: { type: 'object', description: 'For vision loop: optional object merged into the persistent controller memory before the loop starts.' },
  wakeOn: { ...visionConditionSchema, description: 'For vision loop: optional visual predicate that ends the loop early (wakeReason:"wake_condition") and releases all held inputs.' },
  maxDurationMs: { type: 'integer', minimum: 100, maximum: 30000, description: 'For vision loop: bounded loop duration in ms (100–30000, default 5000). All held inputs are released on exit and reported in releasedInputs.' },
  preview: { type: 'boolean', description: 'For vision watch/state/loop: attach an annotated PNG preview directly in the response (no separate screenshot needed).' },
});
const visionOperationFields = {
  start: ['tabId', 'fps', 'roi'],
  watch: ['tabId', 'visionId', 'roi', 'templates', 'regions', 'colors', 'motion', 'mask', 'scroll', 'preview'],
  state: ['tabId', 'visionId', 'preview'],
  wait_for: ['tabId', 'visionId', 'condition', 'timeoutMs'],
  loop: ['tabId', 'visionId', 'rules', 'controller', 'memory', 'wakeOn', 'maxDurationMs', 'preview'],
  stop: ['tabId', 'visionId'],
};
export function browserVisionInputBranches(properties) {
  if (!properties.action.enum.includes('vision')) return [];
  const available = properties.operation.enum || [properties.operation.const];
  return BROWSER_VISION_OPERATIONS.filter(operation => available.includes(operation)).map(operation => ({
    type: 'object',
    properties: Object.fromEntries(['action', 'operation', 'browser', 'requestId', 'conversationId', ...visionOperationFields[operation]]
      .filter(key => Object.hasOwn(properties, key)).map(key => [key, key === 'action' ? { const: 'vision' } : key === 'operation' ? { const: operation } : {}])),
    required: ['action', 'operation', ...(operation === 'start' ? ['tabId'] : operation === 'wait_for' ? ['condition'] : [])],
    additionalProperties: false,
  }));
}

function browserHandoffInputBranches(properties) {
  if(!properties.action.enum.includes('handoff'))return [];
  return [{type:'object',properties:Object.fromEntries(['action','browser','tabId','expectedUrl','expectedDocumentId','requestId','conversationId']
    .filter(key=>Object.hasOwn(properties,key)).map(key=>[key,key==='action'?{type:'string',const:'handoff'}:
      key==='tabId'||key==='expectedDocumentId'?{type:'string',minLength:1,maxLength:200}:
      key==='expectedUrl'?{type:'string',minLength:1,maxLength:20000}:{}])),
    required:['action','tabId','expectedUrl','expectedDocumentId'],additionalProperties:false}];
}

export function validateBrowserActionArguments(args) {
  if(args.action==='handoff' && (Object.keys(args).some(key=>!['action','browser','tabId','expectedUrl','expectedDocumentId'].includes(key))
    || typeof args.tabId!=='string'||!args.tabId||args.tabId.length>200
    || typeof args.expectedUrl!=='string'||!args.expectedUrl||typeof args.expectedDocumentId!=='string'||!args.expectedDocumentId))
    throw invalid('Handoff requires the observed tabId, expectedUrl and expectedDocumentId. It shows that live page in the Browser workspace; omit observationReceipt and other action fields.');
  if (browserWheelScroll(args)) validateBrowserWheelScroll(args);
  if (args.pdfCursor !== undefined) {
    const cursor = args.pdfCursor;
    if (args.action !== 'read' || args.after !== undefined || !cursor || typeof cursor !== 'object'
        || Object.keys(cursor).some(key => !Object.hasOwn(browserPdfCursor.properties, key))
        || typeof cursor.documentId !== 'string' || !cursor.documentId || cursor.documentId.length > 200
        || !Number.isSafeInteger(cursor.startPage) || cursor.startPage < 1 || cursor.startPage > 2000
        || !Number.isSafeInteger(cursor.startChar) || cursor.startChar < 0 || cursor.startChar > 2000000)
      throw invalid('For a PDF read, use the returned pdf.nextCursor and omit after.', 'pdfCursor');
  }
  if (args.action === 'read' && args.after !== undefined &&
      (!Number.isSafeInteger(args.after) || args.after < 0 || args.query))
    throw invalid('Use a nonnegative character offset with an unfiltered read. Omit query when paging text.', 'after');
  if (args.view !== undefined && (args.action !== 'snapshot' || !['text', 'structure', 'ax'].includes(args.view)))
    throw invalid('For snapshot, omit view or use view:"text", view:"structure", or view:"ax" (accessibility tree). Omit view on all other actions.', 'view', args, args.action==='snapshot'?'invalid-value':'unsupported-for-action');
  if (args.scope !== undefined && (!['snapshot', 'screenshot'].includes(args.action) || !['all', 'viewport', 'dialog', 'main'].includes(args.scope)))
    throw invalid('scope must be all, viewport, dialog, or main on snapshot or screenshot.', 'scope', args);
  if (args.marks !== undefined && (args.action !== 'screenshot' || typeof args.marks !== 'boolean'))
    throw invalid('marks must be a boolean on action:"screenshot".', 'marks', args);
  if (args.mark !== undefined && (!['click', 'hover'].includes(args.action) || !Number.isSafeInteger(args.mark) || args.mark < 1 || args.mark > 500 || !args.expectedDocumentId || !args.expectedUrl))
    throw invalid('mark must be an integer from 1 to 500 on click or hover with expectedDocumentId and expectedUrl.', 'mark', args);
  if (args.locator !== undefined) {
    if (!['snapshot', 'click', 'hover', 'fill', 'select', 'scroll'].includes(args.action) || args.ref !== undefined || args.mark !== undefined || args.x !== undefined || args.y !== undefined)
      throw invalid('locator is supported on snapshot, click, hover, fill, select, and scroll without ref, mark, or coordinates.', 'locator', args);
    validateBrowserLocator(args.locator, args);
  }
  if (args.action === 'recording') {
    const fields = recordingOperationFields[args.operation];
    if (!fields)
      throw invalid('Use action:"recording" with operation:"start", "stop", "status", "events", "frame", "review", or "delete". Start requires tabId; the other operations use recordingId, and status without recordingId lists owned captures.', 'operation', args);
    if (Object.keys(args).some(key => !['action', 'operation', 'browser', ...fields].includes(key)))
      throw invalid('Recording ' + args.operation + ' accepts only action, operation, browser, ' + fields.join(', ') + '. Omit other fields; recordingId is an owned capture ID, not a file path or page reference.');
    if (args.operation === 'start' && (typeof args.tabId !== 'string' || !args.tabId || args.tabId.length > 200))
      throw invalid('Start recording on an explicitly selected owned browser tab.');
    if (args.operation !== 'start' && (args.operation !== 'status' || args.recordingId !== undefined)
      && (typeof args.recordingId !== 'string' || !/^[a-zA-Z0-9_.:-]{1,200}$/.test(args.recordingId)))
      throw invalid('Choose the owned recordingId returned by start or status.');
    if (args.durationMs !== undefined && (!Number.isSafeInteger(args.durationMs) || args.durationMs < 1000 || args.durationMs > 300000)
      || args.atMs !== undefined && (!Number.isSafeInteger(args.atMs) || args.atMs < 0 || args.atMs > 300000)
      || args.eventSequence !== undefined && (!Number.isSafeInteger(args.eventSequence) || args.eventSequence < 1)
      || args.after !== undefined && (!Number.isSafeInteger(args.after) || args.after < 0)
      || args.limit !== undefined && (!Number.isSafeInteger(args.limit) || args.limit < 1 || args.limit > 256))
      throw invalid('Use a bounded recording duration, frame position, or event cursor.');
  }
  if (args.action === 'vision') {
    const fields = visionOperationFields[args.operation];
    if (!fields)
      throw invalid('Use action:"vision" with operation:"start", "watch", "state", "wait_for", "loop", or "stop".', 'operation', args);
    if (Object.keys(args).some(key => !['action', 'operation', 'browser', ...fields].includes(key)))
      throw invalid('Vision ' + args.operation + ' accepts only action, operation, browser, ' + fields.join(', ') + '.');
    if (args.operation === 'start' && (typeof args.tabId !== 'string' || !args.tabId || args.tabId.length > 200))
      throw invalid('Start vision on an explicitly selected browser tab.');
    if (args.operation !== 'start' && !args.visionId && !args.tabId)
      throw invalid('Vision ' + args.operation + ' requires visionId or tabId.');
    if (args.operation === 'wait_for' && (!args.condition || typeof args.condition !== 'object' || Array.isArray(args.condition)))
      throw invalid('Vision wait_for requires a condition object.');
    if (args.fps !== undefined && (!Number.isSafeInteger(args.fps) || args.fps < 5 || args.fps > 60))
      throw invalid('Vision fps must be an integer between 5 and 60.');
    if (args.maxDurationMs !== undefined && (!Number.isSafeInteger(args.maxDurationMs) || args.maxDurationMs < 100 || args.maxDurationMs > 30000))
      throw invalid('Vision maxDurationMs must be an integer between 100 and 30000.');
  }
  if (args.action === 'fill') validateBrowserFillRequest(args);
  if (typeof args.text === 'string' && args.text.length > 50000) throw invalid('Text is too long.');
  if (args.action === 'type' && (typeof args.text !== 'string' || !args.text.length || args.text.length > 16384 || typeof args.tabId !== 'string' || !args.tabId || args.browser !== 'relay'))
    throw invalid('Type 1–16384 characters into an explicitly selected contained browser tab.');
  if (['click', 'hover'].includes(args.action)) {
    if (args.ref !== undefined) {
      if (typeof args.ref !== 'string' || !args.ref.trim())
        throw invalid('Click and hover require a non-empty observed ref, locator, mark, or observed coordinates.');
    } else if (args.locator === undefined && args.mark === undefined && (!Number.isFinite(args.x) || !Number.isFinite(args.y) || !args.expectedDocumentId || !args.expectedUrl)) {
      throw invalid('Coordinate input requires finite x and y with the current observed document identity and URL.');
    }
  }
  if(args.action==='close'&&(args.expectedUrl!==undefined||args.expectedDocumentId!==undefined)&&
    (typeof args.tabId!=='string'||!args.tabId||args.tabId.length>200))
    throw invalid('Guarded close requires an explicit observed tabId and its matching document identity and URL.');
  // Navigation and waiting discard carried input identity in the workspace.
  if (!['navigate', 'wait'].includes(args.action) && (args.action === 'type' || args.expectedDocumentId !== undefined || args.expectedUrl !== undefined)) {
    if (!identityActions.has(args.action) && !(args.action === 'snapshot' && typeof args.url === 'string'))
      throw invalid('The ' + args.action + ' action does not accept expectedDocumentId or expectedUrl. Omit both fields for this action.');
    if (typeof args.expectedDocumentId !== 'string' || !args.expectedDocumentId || args.expectedDocumentId.length > 200 || typeof args.expectedUrl !== 'string' || !args.expectedUrl || args.expectedUrl.length > 20000)
      throw invalid('Page input requires the current observed document identity and URL.');
    try { normalizeBrowserAddress(args.expectedUrl); } catch (error) { throw invalid(error.message); }
  }
  if (args.modifiers !== undefined) {
    if (args.action !== 'press') throw invalid('Use supported modifiers with a page key.', 'modifiers', args, 'unsupported-for-action');
    try { keyboardModifiers(args.modifiers); } catch { throw invalid('Use supported modifiers with a page key.', 'modifiers', args, Array.isArray(args.modifiers)?'invalid-value':'invalid-type'); }
  }
  if (args.action === 'press') {
    if (typeof args.key !== 'string') throw invalid('Press requires an explicit supported key string.', 'key', args, 'invalid-type');
    try { preparePressRequest(args); } catch(error) {
      throw Object.assign(error,{validationField:'key',stage:'validation',validationDiagnostic:browserValidationDiagnostic(args,'key','invalid-combination')});
    }
  }
}

export const BROWSER_DEPENDENT_ACTIONS = Object.freeze(['click','fill','select','upload','type','press','interaction','hover','scroll','navigate','back','forward','reload','suspend']);
const dependentActions = new Set(BROWSER_DEPENDENT_ACTIONS);
const pointerInputBranches = [
  {properties:{action:{type:'string',enum:['click','hover']},ref:{type:'string',minLength:1,pattern:'\\S'}},
    required:['action','ref'],excludeFields:['x','y','locator','mark']},
  {properties:{action:{type:'string',enum:['click','hover']},locator:browserLocatorSchema},
    required:['action','locator'],excludeFields:['ref','x','y','mark']},
  {properties:{action:{type:'string',enum:['click','hover']},mark:{type:'integer',minimum:1,maximum:500},
    expectedDocumentId:{type:'string',minLength:1,maxLength:200},expectedUrl:{type:'string',minLength:1,maxLength:20000}},
    required:['action','mark','expectedDocumentId','expectedUrl'],excludeFields:['ref','x','y','locator']},
  {properties:{action:{type:'string',enum:['click','hover']},x:{type:'number'},y:{type:'number'},
    expectedDocumentId:{type:'string',minLength:1,maxLength:200},expectedUrl:{type:'string',minLength:1,maxLength:20000}},
    required:['action','x','y','expectedDocumentId','expectedUrl'],excludeFields:['ref','locator','mark']},
];

const scrollInputBranches = [
  {properties:{action:{type:'string',const:'scroll'}},required:['action'],excludeFields:['x','y','deltaX','deltaY','mark']},
  {properties:{action:{type:'string',const:'scroll'},browser:{type:'string',const:'relay'},
    tabId:{type:'string',minLength:1,maxLength:200},x:{type:'number',minimum:0},y:{type:'number',minimum:0},
    deltaX:{type:'number'},deltaY:{type:'number'},
    expectedDocumentId:{type:'string',minLength:1,maxLength:200},expectedUrl:{type:'string',minLength:1,maxLength:20000}},
    required:['action','browser','tabId','x','y','deltaX','deltaY','expectedDocumentId','expectedUrl'],
    not:{properties:{deltaX:{const:0},deltaY:{const:0}},required:['deltaX','deltaY']},
    excludeFields:['ref','direction','amount','locator','mark']},
];

/** Validate an explicit lifecycle claim against the existing task/tab state.
 * Legacy calls without a mode retain the existing first-action/recovery rules.
 * This never supplies an observation receipt on the caller's behalf.
 */
export function validateBrowserObservationLifecycle(args, { tracked = false, current } = {}) {
  const mode=args?.observationMode;
  if(mode===undefined)return;
  const lifecycle={taskTracked:tracked,precedingMutation:Boolean(current),receiptProvided:args.observationReceipt!==undefined,failedNavigation:current?.failedNavigation===true};
  const rejected=(message,reason='lifecycle-mismatch')=>invalid(message,'observationMode',args,reason,lifecycle);
  if(!tracked || !dependentActions.has(args.action))
    throw rejected('observationMode requires a task-owned tab and a dependent browser mutation.', 'unsupported-for-action');
  if(!['observed','initial','failed-navigation-recovery'].includes(mode))
    throw rejected('Choose observed, initial, or failed-navigation-recovery observationMode.', typeof mode==='string'?'invalid-value':'invalid-type');
  if(mode==='observed') {
    if(typeof args.observationReceipt!=='string'||!args.observationReceipt)
      throw rejected('Observed mode requires the exact observationReceipt from the returned page observation.');
    if(!current)throw rejected('No preceding mutation exists for observed mode. Use initial mode for the first mutation on this task-owned tab.');
    return; // The existing single-use receipt guard verifies the exact token.
  }
  if(args.observationReceipt!==undefined)
    throw rejected('Use an observationReceipt or a receipt-free initial/recovery mode, not both.');
  if(mode==='initial' && current)
    throw rejected('Initial mode is unavailable after a mutation on this task-owned tab, including earlier turns. Observe the page and use its current receipt.');
  if(mode==='failed-navigation-recovery' && (args.action!=='navigate'||current?.failedNavigation!==true))
    throw rejected('Failed-navigation recovery is available only for navigate after a confirmed failed navigation on this task-owned tab.');
}

export function browserActionInputSchema(schema, {observationLifecycle=false} = {}) {
  if(!observationLifecycle)return legacyBrowserActionInputSchema(schema);
  const action=name=>({type:'string',const:name});
  const acceptsInputIdentity=name=>identityActions.has(name)||['navigate','wait','snapshot'].includes(name);
  // Group only actions with identical identity rules; selected describe schemas expand the discriminator.
  const groupedActions=names=>[true,false].map(accepted=>names.filter(name=>acceptsInputIdentity(name)===accepted))
    .filter(names=>names.length).map(names=>({properties:{action:{type:'string',enum:names}},required:['action']}));
  const fields={...schema.properties,
    key:{...schema.properties.key,...browserPressKeySchema},
    modifiers:{...schema.properties.modifiers,...browserKeyboardModifiersSchema}};
  const common=(definition,mode)=>{
    const {excludeFields=[],includeFields,...base}=definition;
    // Root property constraints remain authoritative. Empty branch rules avoid
    // repeating the full tool catalog; closed branches exclude conflicting modes.
    const actions=base.properties.action.enum || [base.properties.action.const];
    const acceptsIdentity=actions.every(acceptsInputIdentity);
    const properties=Object.fromEntries(Object.keys(fields)
      .filter(key=>(!includeFields||includeFields.includes(key))
        &&(key!=='view'||actions.includes('snapshot'))
        &&(key!=='scope'||actions.some(name=>['snapshot','screenshot'].includes(name)))
        &&(key!=='marks'||actions.includes('screenshot'))
        &&(key!=='mark'||actions.some(name=>['click','hover'].includes(name)))
        &&(key!=='locator'||actions.some(name=>['snapshot','click','hover','fill','select','scroll'].includes(name)))
        &&(key!=='pdfCursor'||actions.includes('read'))
        &&!excludeFields.includes(key)
        &&(acceptsIdentity||!['expectedUrl','expectedDocumentId'].includes(key))
        &&(mode==='none'?key!=='observationMode':mode==='observed'||key!=='observationReceipt'))
      .map(key=>[key,{}]));
    Object.assign(properties,base.properties);
    const required=[...base.required];
    if(mode!=='none'){
      properties.observationMode={type:'string',const:mode};
      required.push('tabId',mode==='observed'?'observationReceipt':'observationMode');
    }
    return {...base,type:'object',properties,required:[...new Set(required)],additionalProperties:false};
  };
  const bases=[
    {properties:{action:action('fill'),text:{type:'string',maxLength:50000},value:{type:'string',maxLength:50000}},
      required:['action'],oneOf:[{required:['text']},{required:['value']}]},
    {properties:{action:action('type'),text:{type:'string',minLength:1,maxLength:16384},
      expectedDocumentId:{type:'string',minLength:1,maxLength:200},expectedUrl:{type:'string',minLength:1,maxLength:20000}},
      required:['action','text'],anyOf:[{required:['expectedDocumentId','expectedUrl']},{required:['observationReceipt']}]},
    ...pointerInputBranches,
    ...scrollInputBranches,
    {...browserPressArgumentsSchema,properties:{action:action('press')},required:['action','key']},
    ...['accept','dismiss','acknowledge'].map(decision=>({
      properties:{action:action('interaction'),decision:{type:'string',const:decision},interactionId:{type:'string',pattern:'^browser_input_[a-f0-9-]{36}$'}},
      required:['action','browser','tabId','interactionId','expectedUrl','expectedDocumentId','decision'],
      includeFields:['action','browser','tabId','interactionId','expectedUrl','expectedDocumentId','observationMode','observationReceipt','decision',...(decision==='accept'?['promptText']:[])],
    })),
    ...groupedActions(BROWSER_DEPENDENT_ACTIONS.filter(name=>!['fill','type','press','click','hover','navigate','upload','scroll','interaction'].includes(name))),
    {properties:{action:action('navigate')},required:['action','url']},
    {properties:{action:action('upload'),paths:{type:'array',minItems:1,maxItems:10,items:{type:'string',minLength:1}},
      ref:{type:'string',minLength:1}},required:['action','paths','ref'],excludeFields:['chooserId','expectedUrl','expectedDocumentId']},
    {properties:{action:action('upload'),paths:{type:'array',minItems:1,maxItems:10,items:{type:'string',minLength:1}},
      ref:{type:'string',minLength:1},expectedUrl:{type:'string',minLength:1},expectedDocumentId:{type:'string',minLength:1}},
      required:['action','paths','ref','expectedUrl','expectedDocumentId'],excludeFields:['chooserId']},
    {properties:{action:action('upload'),paths:{type:'array',minItems:1,maxItems:10,items:{type:'string',minLength:1}},
      chooserId:{type:'string',minLength:1},expectedUrl:{type:'string',minLength:1},expectedDocumentId:{type:'string',minLength:1}},
      required:['action','paths','chooserId','expectedUrl','expectedDocumentId'],excludeFields:['ref']},
  ];
  const variants=bases.flatMap(base=>[common(base,'observed'),common(base,'initial'),
    ...(base.properties.action.const==='navigate'?[common(base,'failed-navigation-recovery')]:[])]);
  // A new explicit destination has no dependency on controls in the old page.
  variants.push(common({properties:{action:action('navigate')},required:['action','tabId','url'],
    excludeFields:['observationMode','observationReceipt']}, 'none'));
  // The exact pending dialog plus its page identity is already an observed target.
  for(const base of bases)if(base.properties.action.const==='interaction')
    variants.push(common({...base,excludeFields:['observationMode','observationReceipt']},'none'));
  // Control references from the current observation are sufficient for native target input.
  for (const base of bases) {
    if (base.excludeFields?.includes('ref')) continue;
    const rule = base.properties.action;
    const actions = (rule.enum || [rule.const]).filter(name => ['fill','select','click','hover','scroll'].includes(name) || name === 'upload' && base.required.includes('ref'));
    if (!actions.length) continue;
    variants.push(common({...base, properties:{...base.properties,action:{type:'string',enum:actions}},
      required:[...base.required,'tabId','ref'], excludeFields:[...(base.excludeFields || []),'observationMode','observationReceipt','x','y','locator','mark']}, 'none'));
  }
  variants.push(...browserRecordingInputBranches(fields),...browserVisionInputBranches(fields),...browserHandoffInputBranches(fields));
  if(fields.action.enum.includes('describe')) variants.push({type:'object',
    properties:{action:action('describe'),browser:{},query:{type:'string',enum:[...fields.action.enum]}},required:['action'],additionalProperties:false});
  variants.push(common({properties:{action:action('snapshot')},required:['action'],
    includeFields:['action','browser','tabId','url','query','view','scope','locator','expectedUrl','expectedDocumentId']},'none'));
  variants.push(common({properties:{action:action('read')},required:['action']},'none'));
  variants.push(...groupedActions(fields.action.enum.filter(name=>!['read','snapshot','recording','vision','describe','handoff'].includes(name)&&!dependentActions.has(name)))
    .map(base=>common(base,'none')));
  return {...schema,properties:fields,oneOf:variants};
}

function legacyBrowserActionInputSchema(schema) {
  const action = name => ({ type: 'string', const: name });
  const otherActions = schema.properties.action.enum.filter(name => !['fill', 'type', 'press', 'click', 'hover', 'recording','vision','handoff'].includes(name));
  const acceptsIdentity=name=>identityActions.has(name)||['navigate','wait','snapshot'].includes(name);
  const actionGroups=[true,false].map(accepted=>otherActions.filter(name=>acceptsIdentity(name)===accepted)).filter(names=>names.length);
  return { ...schema, properties: { ...schema.properties,
    key: { ...schema.properties.key, ...browserPressKeySchema },
    modifiers: { ...schema.properties.modifiers, ...browserKeyboardModifiersSchema },
  }, oneOf: [
    { type: 'object', properties: { action: action('fill'), text: { type: 'string', maxLength: 50000 }, value: { type: 'string', maxLength: 50000 } },
      required: ['action'],
      // Preserve the existing value-only compatibility spelling; canonical calls use text.
      oneOf: [{ required: ['text'] }, { required: ['value'] }] },
    { type: 'object', properties: { action: action('type'), text: { type: 'string', minLength: 1, maxLength: 16384 },
      expectedDocumentId: { type: 'string', minLength: 1, maxLength: 200 }, expectedUrl: { type: 'string', minLength: 1, maxLength: 20000 } },
      required: ['action', 'text', 'expectedDocumentId', 'expectedUrl'] },
    ...pointerInputBranches.map(({excludeFields=[],...base})=>({...base,type:'object',
      properties:{...Object.fromEntries(Object.keys(schema.properties).filter(key=>!excludeFields.includes(key)).map(key=>[key,{}])),...base.properties},additionalProperties:false})),
    { ...browserPressArgumentsSchema, properties: { action: action('press') }, required: ['action', 'key'] },
    ...browserRecordingInputBranches(schema.properties),
    ...browserVisionInputBranches(schema.properties),
    ...browserHandoffInputBranches(schema.properties),
    ...actionGroups.map(names=>({type:'object',properties:{
      ...Object.fromEntries(Object.keys(schema.properties).filter(key=>names.every(acceptsIdentity)||!['expectedUrl','expectedDocumentId'].includes(key)).map(key=>[key,{}])),
      action:{type:'string',enum:names}},required:['action'],additionalProperties:false})),
  ] };
}

/** Read the exact attached JSON Schema without needing an available browser.
 * Branches are selected by their action discriminator; no parallel contract is maintained.
 */
export function describeBrowserActionContract(schema, query) {
  const actions=schema.properties.action.enum;
  if(query!==undefined && (typeof query!=='string'||!actions.includes(query)))
    throw invalid('For describe, omit query to list actions or use one exact supported action name: '+actions.join(', ')+'.');
  if(query===undefined)return {tool:'relay_browser',version:1,actions:[...actions],
    describeCallTemplate:{action:'describe',query:'<action from actions>'},
    observationFields:['tabId','url','documentId','observationReceipt'],
    notice:'Describe returns the attached action schema and generated examples without opening or inspecting a page. Browser observations keep identity and any receipt at the top level, including archived results.'};
  const branches=(schema.oneOf||[]).filter(branch=>{
    const rule=branch.properties?.action;
    return rule?.const===query||rule?.enum?.includes(query);
  });
  const keys=new Set(branches.flatMap(branch=>Object.keys(branch.properties||{})));
  const inputSchema={...schema,properties:Object.fromEntries(Object.entries(schema.properties).filter(([key])=>keys.has(key))),
    oneOf:branches.map(branch=>({...branch,properties:{...branch.properties,action:{type:'string',const:query}}}))};
  inputSchema.properties.action={type:'string',const:query};
  const samples={browser:'relay',tabId:'<observed tabId>',url:'https://example.com/',ref:'<current control ref>',
    locator:{role:'button',name:'Continue'},mark:1,scope:'viewport',marks:true,
    observationReceipt:'<current observationReceipt>',expectedUrl:'https://example.com/',expectedDocumentId:'<current documentId>',
    text:'replacement text',value:'<observed option value>',key:'Enter',x:10,y:10,paths:['C:/path/to/file.txt'],
    chooserId:'<observed chooserId>',interactionId:'browser_input_00000000-0000-4000-8000-000000000001',
    deltaX:0,deltaY:300,direction:'down'};
  const extra={open:['url'],navigate:['tabId','url'],snapshot:['tabId'],read:['tabId'],screenshot:['tabId'],
    click:[],hover:[],scroll:['direction'],fill:['ref','text'],select:['ref','value'],upload:[],type:['text','expectedUrl','expectedDocumentId'],
    press:['key'],interaction:[],back:[],forward:[],reload:[],suspend:[],handoff:[]};
  const examples=[];
  if(Object.hasOwn(extra,query))for(const branch of inputSchema.oneOf){
    const required=[...new Set([...(inputSchema.required||[]),...(branch.required||[]),'browser',...extra[query]])];
    const value={};
    for(const key of required){
      if(!Object.hasOwn(branch.properties,key))continue;
      const rule={...inputSchema.properties[key],...branch.properties[key]};
      const sample=Object.hasOwn(rule,'const')?rule.const:Object.hasOwn(samples,key)?samples[key]:rule.enum?.[0];
      if(sample!==undefined)value[key]=sample;
    }
    if(!examples.some(example=>JSON.stringify(example)===JSON.stringify(value)))examples.push(value);
    if(query==='interaction'&&value.decision==='accept'&&value.observationReceipt)examples.push({...value,promptText:'Response to the observed prompt'});
  }
  if (query === 'vision') {
    examples.push(
      { browser: 'relay', action: 'vision', operation: 'start', tabId: '<observed tabId>', fps: 30, roi: { x: 100, y: 100, width: 640, height: 480 } },
      { browser: 'relay', action: 'vision', operation: 'watch', visionId: '<visionId>', motion: true, mask: true, scroll: true, preview: true,
        templates: [{ name: 'actor', rect: { x: 380, y: 310, width: 50, height: 50 }, rotatable: true, threshold: 0.45 }],
        colors: [{ name: 'beacon', color: '#00FFFF', tolerance: 70 }],
        regions: [{ name: 'meter', rect: { x: 520, y: 110, width: 100, height: 8 }, kind: 'bar', direction: 'ltr', activeColor: '#FFC000', colorTolerance: 100 }] },
      { browser: 'relay', action: 'vision', operation: 'loop', visionId: '<visionId>', maxDurationMs: 5000, preview: true,
        controller: 'const cx = state.roi.x + state.roi.width / 2, cy = state.roi.y + state.roi.height / 2; const target = state.colors?.beacon?.[0] || state.motion?.[0]; memory.pan = state.scroll || {panX:0,panY:0}; if (state.regions?.meter?.fillRatio < 0.25) return { wake: true, wakeReason: "low_meter" }; if (target && state.mask?.lineClear(cx, cy, target.cx, target.cy)) return { pointer: { x: target.cx + target.vx * 0.15, y: target.cy + target.vy * 0.15 }, buttons: ["left"], tapKeys: [{ key: "z", intervalMs: 350 }], keys: ["Space"] }; return { pointer: { x: cx + 120, y: cy }, buttons: ["left"] };' },
      { browser: 'relay', action: 'vision', operation: 'loop', visionId: '<visionId>', maxDurationMs: 3000, preview: true,
        rules: [
          { action: 'pointer', target: 'motion', leadSec: 0.15 },
          { action: 'hold_key', key: 'w' },
          { action: 'tap_key', key: 'z', intervalMs: 350 },
        ],
        wakeOn: { any: [{ kind: 'region_fill', region: 'meter', op: '<=', value: 0.25 }, { kind: 'region_changed', region: 'meter' }] } },
      { browser: 'relay', action: 'vision', operation: 'wait_for', visionId: '<visionId>', condition: { kind: 'region_settled', region: 'meter', minMs: 400 }, timeoutMs: 5000 },
      { browser: 'relay', action: 'vision', operation: 'stop', visionId: '<visionId>' },
    );
    return {
      tool: 'relay_browser', version: 1, action: query, inputSchema, examples,
      workflowNotice: 'Configure watch(motion, colors, regions, templates, mask, scroll) before loop. motion is scroll-compensated (subtracts camera pan). For intelligent real-time steering, dodging, wall avoidance, or persistent world mapping, pass a sandboxed per-frame JS controller to loop(controller, memory, preview:true) — it receives (state, memory) at 30fps with state.mask.isBlocked(x,y) and state.mask.lineClear(x1,y1,x2,y2), persists memory across loops, and returns {pointer, keys, tapKeys, buttons, wake, wakeReason, debug}. Passing preview:true on watch/state/loop returns both an annotated PNG and a fresh observationReceipt usable for immediate follow-up press/click calls without a separate screenshot.',
      exampleNotice: 'Examples are generated from the attached branches. Replace illustrative tab IDs, refs, receipts, identities and file paths with actual observed values before calling.',
    };
  }
  return {tool:'relay_browser',version:1,action:query,inputSchema,examples,
    exampleNotice:'Examples are generated from the attached branches. Replace illustrative tab IDs, refs, receipts, identities and file paths with actual observed values before calling.'};
}
