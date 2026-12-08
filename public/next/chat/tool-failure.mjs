import { browserDiagnosticChoices, browserDiagnosticFlags, browserBindingNumbers, projectKeyboardFocus,
  projectBrowserEvidence, projectPointerEvidence, projectBrowserFailureFacts, projectBrowserReferenceDiagnostic } from './browser-failure-diagnostic.mjs';
export { projectPointerEvidence, projectBrowserFailureFacts };
const choices = {
  ...browserDiagnosticChoices,
  codeSource: ['adapter', 'result', 'unavailable'],
  argumentForm: ['object', 'invalid-json', 'array', 'absent', 'non-object'],
  commandStatus: ['exited', 'timed-out', 'signalled', 'unknown'],
  commandError: ['SyntaxError', 'TypeError', 'ReferenceError', 'RangeError', 'URIError', 'AggregateError'],
  commandSignal: ['SIGTERM', 'SIGKILL', 'SIGINT', 'SIGABRT', 'SIGSEGV', 'SIGBUS', 'SIGHUP', 'SIGQUIT', 'SIGPIPE'],
};
const flags = ['hostHandlerEntered', ...browserDiagnosticFlags];
const counts = ['argumentCount', ...browserBindingNumbers];
const argumentNames = ['action', 'browser', 'tabId', 'url', 'expectedUrl', 'expectedDocumentId', 'observationReceipt',
  'ref', 'chooserId', 'interactionId', 'decision', 'paths', 'query', 'path', 'cwd', 'command', 'script', 'oldText',
  'expectedHash', 'expectedRevision', 'reference', 'needle', 'offset', 'startOffset', 'maxBytes', 'limit', 'origin',
  'requestId', 'revision', 'credentialId', 'length', 'usernameRef', 'confirmationRef', 'passwordRef', 'submitRef', 'intent',
  'text', 'value', 'key', 'modifiers', 'view', 'operation', 'observationMode', 'x', 'y', 'milestone', 'fields', 'option', 'checked', 'steps'];
const fieldTypes = ['string', 'array', 'object', 'number', 'boolean', 'null', 'undefined'];
const invalidNames = new Set([...argumentNames, 'password', 'username', 'label', 'operation', 'loginOrigin']);
const typeOf = value => value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;

const focusNames = ['targetFocused', 'documentFocused', 'mainFrame', 'offscreenMain'];
const projectFocus = projectKeyboardFocus;

const mechanicalRanges = { requestedX: [-1000000, 1000000], requestedY: [-1000000, 1000000],
  requestedMaxBytes: [-1000000, 1000000000] };
const archiveId = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const projectMechanical = input => {
  const safe = {};
  for (const [name, [low, high]] of Object.entries(mechanicalRanges)) {
    const value = input?.[name];
    if (typeof value === 'number' && Number.isFinite(value) && value >= low && value <= high) safe[name] = value === 0 ? 0 : value;
  }
  if (archiveId(input?.archiveReference)) safe.archiveReference = input.archiveReference;
  return safe;
};

/** Retain only mechanical values for the specific action that actually consumes them. */
export function failureMechanicalArguments(tool, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return {};
  if (tool === 'relay_browser' && ['click', 'hover'].includes(args.action) && !args.ref)
    return projectMechanical({ requestedX: args.x, requestedY: args.y });
  if (tool === 'relay_context_page' && ['read', 'search'].includes(args.action))
    return projectMechanical({ archiveReference: args.reference, ...(args.action === 'read' ? { requestedMaxBytes: args.maxBytes } : {}) });
  return {};
}

export function failureRequestShape(original, parsed, invalidJson) {
  if (original === undefined) return { argumentForm: 'absent' };
  if (invalidJson) return { argumentForm: 'invalid-json' };
  const type = typeOf(parsed);
  if (type !== 'object') return { argumentForm: type === 'array' ? 'array' : 'non-object' };
  return { argumentForm: 'object', argumentCount: Math.min(Object.keys(parsed).length, 4096),
    argumentTypes: Object.fromEntries(argumentNames.filter(name => Object.hasOwn(parsed, name)).map(name => [name, typeOf(parsed[name])])) };
}

/** Only bounded classifications, mechanical values and argument types cross the saved-receipt boundary. */
const contextCodes = new Set(['CONTEXT_ARCHIVE_INVALID','CONTEXT_ARCHIVE_NOT_FOUND','CONTEXT_ARCHIVE_UNAVAILABLE','CONTEXT_ARCHIVE_CORRUPT',
  'ENOENT','EACCES','EPERM','EISDIR','ENOTDIR','EBADF','EIO','EMFILE','ENFILE','EINVAL']);
const contextChoices = {
  action:['read','list','search'],
  stage:['argument-parse','argument-validation','reference-resolution','metadata-read','metadata-parse','metadata-validation',
    'text-open','text-stat','text-integrity','text-read','text-decode','text-close','search-evidence','list'],
  field:['arguments','action','reference','needle','offset','startOffset','maxBytes','limit','other'],
  reason:['invalid-json','invalid-type','invalid-action','unexpected-field','missing-field','empty-string','non-integer',
    'below-minimum','above-maximum','reference-required','ambiguous-reference','invalid-reference','reference-not-found',
    'io-error','invalid-metadata','not-file','size-changed','digest-mismatch','utf8-boundary','decode-failed','match-changed'],
  providedType:fieldTypes,
  numericKind:['finite-integer','finite-fraction','nan','infinite','unsafe-integer'],
  referenceSource:['explicit','unique-exposed','absent'],referenceFormat:['uuid','invalid','absent'],
  ioCode:['ENOENT','EACCES','EPERM','EISDIR','ENOTDIR','EBADF','EIO','EMFILE','ENFILE','EINVAL'],
};
const contextNumbers={requestedMaxBytes:[-1e6,1e9],effectiveMaxBytes:[0,8192],requestedOffset:[-1e6,1e12],
  requestedStartOffset:[-1e6,1e12],requestedLimit:[-1e6,1e9],expectedBytes:[0,1e12],actualBytes:[0,1e12]};
const contextRead=(input,key)=>{try{return input?.[key]}catch{return undefined}};
function projectContextEvidence(input){
 const value=contextRead(input,'contextDiagnostic');
 if(!value||typeof value!=='object'||Array.isArray(value))return {};
 const safe={};
 for(const [key,allowed]of Object.entries(contextChoices)){const v=contextRead(value,key);if(allowed.includes(v))safe[key]=v;}
 for(const key of ['referenceExposed']){const v=contextRead(value,key);if(typeof v==='boolean')safe[key]=v;}
 for(const key of ['exposedCount','ignoredFieldCount']){const v=contextRead(value,key);if(Number.isSafeInteger(v)&&v>=0&&v<=1e6)safe[key]=v;}
 for(const [key,[min,max]]of Object.entries(contextNumbers)){const v=contextRead(value,key);if(typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max)safe[key]=v===0?0:v;}
 const reference=contextRead(value,'archiveReference');if(archiveId(reference))safe.archiveReference=reference;
 const metadata=contextRead(value,'metadataChecks'),checks={};
 for(const key of ['versionValid','taskMatches','referenceMatches','byteCountValid','digestValid']){const v=contextRead(metadata,key);if(typeof v==='boolean')checks[key]=v;}
 if(Object.keys(checks).length)safe.metadataChecks=checks;
 return Object.keys(safe).length?{contextDiagnostic:safe}:{};
}
/** Keep host-authored archive rejection facts; never inspect private text or infer effects. */
export function projectContextFailureDiagnostic(input){
 return contextCodes.has(contextRead(input,'code'))?projectContextEvidence(input):{};
}

/** Safe locator for the redacted failure result; never a recovered action or effect. */
export function projectFailureArchive(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      contextRead(value,'version') !== 1 || contextRead(value,'source') !== 'task-external-context') return null;
  const status=contextRead(value,'status'),base={version:1,status,source:'task-external-context'};
  if (status==='retained') {
    const taskId=contextRead(value,'taskId'),reference=contextRead(value,'reference'),bytes=contextRead(value,'bytes');
    if (typeof taskId!=='string'||!/^[A-Za-z0-9_-]{1,120}$/.test(taskId)||!archiveId(reference)||
        !Number.isSafeInteger(bytes)||bytes<0||contextRead(value,'contentProjection')!=='redacted-text-only') return null;
    return {...base,taskId,reference,bytes,contentProjection:'redacted-text-only'};
  }
  if (status==='unavailable') {
    const code=contextRead(value,'code');
    return contextCodes.has(code)?{...base,code}:null;
  }
  return status==='omitted'&&contextRead(value,'reason')==='sensitive-tool'?{...base,reason:'sensitive-tool'}:null;
}
export const FAILURE_RECOVERY_MATCH_BASIS='same-node-tool-and-exact-arguments';
export const failureRecoveryMatch=row=>{
 const corrected=correctedRecoveryFor(row);
 return {matchBasis:FAILURE_RECOVERY_MATCH_BASIS,matchingSuccessRecorded:row?.recovered===true,...(corrected?{correctedCallSuccess:corrected}:{})};
};

export function projectFailureEvidence(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const archive=projectFailureArchive(contextRead(input,'failureArchive'));
  const safe = {...projectBrowserEvidence(input),...projectContextEvidence(input),...(archive?{failureArchive:archive}:{})};
  for (const [key, allowed] of Object.entries(choices)) if (allowed.includes(input[key])) safe[key] = input[key];
  if (safe.pointerCheck) Object.assign(safe, projectPointerEvidence(input));
  if (choices.keyboardStage.includes(safe.keyboardStage)) {
    const focus = projectFocus(input.keyboardFocus);
    if (Object.keys(focus).length) safe.keyboardFocus = focus;
  }
  Object.assign(safe, projectMechanical(input));
  for (const key of flags) if (typeof input[key] === 'boolean') safe[key] = input[key];
  for (const key of counts) if (Number.isSafeInteger(input[key]) && input[key] >= 0) safe[key] = input[key];
  const types = argumentNames.filter(name => fieldTypes.includes(input.argumentTypes?.[name]));
  if (types.length) safe.argumentTypes = Object.fromEntries(types.map(name => [name, input.argumentTypes[name]]));
  const batch=input.batchValidation;
  if(batch&&['wrapper','step'].includes(batch.stage)&&['invalid-json','invalid-wrapper','invalid-step','invalid-id','duplicate-id','unavailable-tool','invalid-arguments','unexpected-step-property','invalid-pick','invalid-action','restricted-action','child-schema','invalid-binding','schema-mismatch','skill-read-pick'].includes(batch.reason)){
    const safeBatch={stage:batch.stage,reason:batch.reason};
    if(Number.isSafeInteger(batch.index)&&batch.index>=0&&batch.index<16)safeBatch.index=batch.index;
    if(['relay_workspace','relay_find_files','relay_browser','relay_page','relay_context_page','relay_files','relay_goal','relay_agents','relay_effects','relay_skills'].includes(batch.tool))safeBatch.tool=batch.tool;
    if(Number.isSafeInteger(batch.unknownCount)&&batch.unknownCount>=0)safeBatch.unknownCount=Math.min(batch.unknownCount,4096);
    for(const key of ['missing','invalidFields'])if(Array.isArray(batch[key])){
      const fields=[...new Set(batch[key].filter(k=>argumentNames.includes(k)||['urls','workItemKey','scope','runId','operationId','steps','pick','id','tool','arguments'].includes(k)))].slice(0,32);
      if(fields.length)safeBatch[key]=fields;
    }
    safe.batchValidation=safeBatch;
  }
  if (Array.isArray(input.pageArgumentProblems)) {
    const fields=['arguments','action','tabId','expectedUrl','expectedDocumentId','url','start','inspectionRevision','submitRef','fields','ref','text','option','checked','paths'];
    const reasons=['expected-object','unsupported-action','missing','invalid-type-or-length','unexpected-property','tab-or-url-required','expected-array','too-many-fields','empty-without-submit','expected-field-object','missing-or-invalid-ref','duplicate-or-submit-ref','exactly-one-answer-key','not-in-attached-schema'];
    const rows=input.pageArgumentProblems.slice(0,12).filter(row=>fields.includes(row?.field)&&reasons.includes(row?.reason)).map(row=>({field:row.field,reason:row.reason,...(Number.isInteger(row.index)&&row.index>=0&&row.index<50?{index:row.index}:{})}));
    if(rows.length)safe.pageArgumentProblems=rows;
  }
  if (Array.isArray(input.invalidFields)) {
    const invalid = [...new Set(input.invalidFields.slice(0, 64).filter(name => invalidNames.has(name)))].sort();
    if (invalid.length) safe.invalidFields = invalid;
  }
  return Object.keys(safe).length ? safe : null;
}

export function failureCause(evidence) {
  if (!evidence) return [];
  const { receiptState, pointerStage, keyboardStage, bindingReason, pointerCheck, pointerVerification, controlBindingCause,
    modalPresent, viewportOverlay, outOfViewport, commandStatus, commandError, argumentForm, invalidFields } = evidence;
  const cause = [receiptState, pointerStage, keyboardStage, bindingReason, pointerCheck, pointerVerification,
    controlBindingCause, modalPresent, viewportOverlay, outOfViewport, commandStatus, commandError,
    argumentForm === 'invalid-json' ? argumentForm : undefined, invalidFields];
  // Group by failure mechanism. Keep scroll amounts and movement distances as sample evidence.
  const pointer = [evidence.pointerSession, evidence.pointerObservedFrame, evidence.pointerInputPhase,
    evidence.pointerHitRelationship, evidence.pointerNativeHitKind, evidence.pointerRendererHit];
  if (pointer.some(value => value !== undefined)) cause.push(...pointer);
  // Preserve earlier fingerprints when no capture-stage evidence was recorded.
  if (choices.captureStage.includes(evidence.captureStage)) cause.push(evidence.captureStage);
  const focus = projectFocus(evidence.keyboardFocus);
  if (choices.keyboardStage.includes(evidence.keyboardStage) && Object.keys(focus).length) cause.push(['keyboard-focus', ...focusNames.map(name => focus[name])]);
  if (typeof focus.targetConnected === 'boolean') cause.push(['keyboard-target-connected', focus.targetConnected]);
  if (choices.keyboardCheck.includes(evidence.keyboardCheck)) cause.push(['keyboard-check', evidence.keyboardCheck]);
  if (choices.documentStage.includes(evidence.documentStage)) cause.push(['document-stage', evidence.documentStage]);
  const credential = ['credentialStage', 'credentialCause', 'credentialField'].map(name => choices[name].includes(evidence[name]) ? evidence[name] : undefined);
  if (credential.some(value => value !== undefined)) cause.push(['credential', ...credential]);
  if (evidence.controlBindingCause === 'identity-changed') {
    const mismatch = ['controlTagChanged', 'controlTypeChanged', 'controlRoleChanged', 'controlNameChanged'].map(name => typeof evidence[name] === 'boolean' ? evidence[name] : undefined);
    if (mismatch.some(value => value !== undefined)) cause.push(['control-identity', ...mismatch]);
  }
  const bounded = projectBrowserEvidence(evidence);
  const validation=bounded.validationDiagnostic;
  if(validation)cause.push(['browser-validation',validation.field,validation.reason,validation.providedType,validation.valueKind,
    validation.providedValue,validation.acceptedForm,validation.modifiers?.providedType,validation.modifiers?.values,
    validation.modifiers?.unrecognizedItems,validation.modifiers?.duplicateValues,
    validation.taskTracked,validation.precedingMutation,validation.receiptProvided,validation.failedNavigation]);
  const proof = ['pointerResolvedObject','pointerNativeNodeType','pointerNativeConnected','pointerTargetConnected','pointerSameDocument','pointerStateDocumentMatches'].map(key=>bounded[key]);
  if(proof.some(value=>value!==undefined))cause.push(['pointer-comparison',...proof]);
  const reveal=bounded.revealDiagnostic;
  if(reveal){
    const moved=(a,b,keys)=>a&&b?keys.some(key=>a[key]!==b[key]):undefined;
    cause.push(['reveal',reveal.alignment,moved(reveal.targetBefore,reveal.targetAfter,['x','y','width','height']),
      moved(reveal.pageScrollBefore,reveal.pageScrollAfter,['x','y']),
      reveal.scrollContainers?.map(row=>[row.beforeX!==row.afterX,row.beforeY!==row.afterY,row.clippedX,row.clippedY])]);
  }
  const recovery=bounded.pointerRecoveryFailure;
  if(recovery)cause.push(['pointer-recovery',recovery.stage,recovery.cause]);
  const diagnostics=bounded.diagnosticFailures;
  if(diagnostics?.length)cause.push(['diagnostic-failure',...diagnostics.map(row=>[row.stage,row.category])]);
  const child=bounded.failureDiagnostic;
  if(child)cause.push(['credential-original-cause',child.code,...failureCause({...child,...projectBrowserReferenceDiagnostic(child.browserReferenceDiagnostic)})]);
  const context=projectContextEvidence(evidence).contextDiagnostic;
  if(context)cause.push(['context',context.stage,context.field,context.reason,context.providedType,context.numericKind,
    context.referenceSource,context.referenceFormat,context.referenceExposed,context.ioCode,
    context.metadataChecks?['versionValid','taskMatches','referenceMatches','byteCountValid','digestValid'].map(key=>context.metadataChecks[key]):undefined]);
  return cause.some(value => value !== undefined) ? cause : [];
}

/** A diagnostic fingerprint of allowlisted metadata only; never raw error prose. */
export function failureFingerprint(row={}){
 const string=value=>typeof value==='string'?value:'';
 const flag=value=>typeof value==='boolean'?value:null;
 return JSON.stringify([string(row.nodeId),string(row.tool),string(row.action),string(row.code),
   flag(row.actionDispatched),flag(row.inputDispatched),
   Number.isSafeInteger(row.exitCode)?row.exitCode:null,...failureCause(row.evidence)]);
}
export function failureUnclassified(row={}){
 return !row.code||['TOOL_FAILED','WORKSPACE_ERROR','BROWSER_ACTION_FAILED','BROWSER_ELEMENT_ACTION_FAILED','UNKNOWN','ERROR'].includes(row.code)&&!failureCause(row.evidence).length;
}
const label=(value,max)=>typeof value==='string'&&value.length<=max&&/^[a-zA-Z0-9_ .-]+$/.test(value)?value:'';
const code=value=>typeof value==='string'&&/^[A-Z][A-Z0-9_]{1,79}$/.test(value)?value:'';
const callId=value=>typeof value==='string'&&/^[A-Za-z0-9_.:~-]{1,160}$/.test(value)?value:'';
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)?value:'';


const TOOL_FAILURE_HISTORY_LIMIT = 128;
const DISTINCT_FAILURE_KINDS_LIMIT = 256;
const safeReceiptTime=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(value)&&Number.isFinite(Date.parse(value))?new Date(value).toISOString():null;
// Only the host browser handler may emit this proof after a corrected call succeeds.
// Call IDs and ordering prove the link; page text, arguments and tab/action proximity do not.
export const CORRECTED_CALL_RECOVERY_MATCH_BASIS='host-bound-corrected-call';
const CORRECTED_CALL_SUCCESS_LIMIT=128;
const knownNotDispatched=row=>(row.actionDispatched===false||row.inputDispatched===false)&&row.actionDispatched!==true&&row.inputDispatched!==true;
export function projectBrowserRecovery(value){
 if(!value||typeof value!=='object'||Array.isArray(value)||contextRead(value,'version')!==1||contextRead(value,'matchBasis')!==CORRECTED_CALL_RECOVERY_MATCH_BASIS)return null;
 const ids=contextRead(value,'recoveredCallIds');
 if(!Array.isArray(ids)||ids.length<1||ids.length>16||ids.some(id=>!callId(id)))return null;
 return {version:1,matchBasis:CORRECTED_CALL_RECOVERY_MATCH_BASIS,recoveredCallIds:[...new Set(ids)]};
}
function safeCorrectedRecovery(value){
 if(!value||value.matchBasis!==CORRECTED_CALL_RECOVERY_MATCH_BASIS||!callId(value.successCallId)||!safeReceiptTime(value.successAt))return null;
 return {matchBasis:CORRECTED_CALL_RECOVERY_MATCH_BASIS,successCallId:callId(value.successCallId),successAt:safeReceiptTime(value.successAt),
  ...(callId(value.successRunId)?{successRunId:callId(value.successRunId)}:{})};
}
function correctedRecoveryFor(row){
 const proof=safeCorrectedRecovery(row?.correctedRecovery);
 return proof&&row.tool==='relay_browser'&&knownNotDispatched(row)&&callId(row.callId)&&label(row.nodeId,100)&&safeReceiptTime(row.at)&&Date.parse(proof.successAt)>Date.parse(row.at)?proof:null;
}
function safeCorrectedCallSuccess(row){
 if(!row||row.tool!=='relay_browser'||!label(row.nodeId,100)||!callId(row.callId)||!safeReceiptTime(row.at))return null;
 const proof=projectBrowserRecovery({version:1,matchBasis:row.matchBasis,recoveredCallIds:row.recoveredCallIds});
 if(!proof)return null;
 return {at:safeReceiptTime(row.at),nodeId:label(row.nodeId,100),tool:'relay_browser',callId:callId(row.callId),
  matchBasis:proof.matchBasis,recoveredCallIds:proof.recoveredCallIds,...(callId(row.runId)?{runId:callId(row.runId)}:{})};
}
const correctedSuccessKey=row=>JSON.stringify([row.nodeId,row.tool,row.callId]);
function correctedCallSuccessState(history){
 const raw=Array.isArray(history?.correctedCallSuccesses)?history.correctedCallSuccesses:[];
 const unique=new Map();
 for(const row of raw.slice(-CORRECTED_CALL_SUCCESS_LIMIT).map(safeCorrectedCallSuccess).filter(Boolean)){
  const key=correctedSuccessKey(row);if(!unique.has(key))unique.set(key,row);
 }
 const successes=[...unique.values()];
 const omitted=(Number.isSafeInteger(history?.omittedCorrectedCallSuccesses)&&history.omittedCorrectedCallSuccesses>=0?history.omittedCorrectedCallSuccesses:0)+Math.max(0,raw.length-CORRECTED_CALL_SUCCESS_LIMIT);
 return {...(successes.length?{correctedCallSuccesses:successes}:{}),...(omitted?{omittedCorrectedCallSuccesses:Math.min(Number.MAX_SAFE_INTEGER,omitted)}:{})};
}
const kindRecoveryCount=kind=>Math.min(kind.count,Math.max(kind.recoveredCount||0,kind.correctedCount||0,kind.recoveryCount||0));
/** Reconcile trusted success links against retained, definite no-dispatch failures.
 * Callers must scope links to one task; this reducer additionally enforces node,
 * original call ID and later time. It never rewrites exact-argument recovery. */
export function applyCorrectedCallSuccesses(history,successes=[]){
 if(!history||!Array.isArray(history.receipts)||!Array.isArray(successes)||!successes.length)return history;
 const index=new Map();
 const ordered=successes.map(safeCorrectedCallSuccess).filter(Boolean).sort((a,b)=>a.at.localeCompare(b.at)||a.callId.localeCompare(b.callId)||(a.runId||'').localeCompare(b.runId||''));
 for(const success of ordered)for(const id of success.recoveredCallIds){
  const key=JSON.stringify([success.nodeId,id]),candidates=index.get(key)||[];
  candidates.push(success);index.set(key,candidates);
 }
 const kinds=Array.isArray(history.distinctKinds)?history.distinctKinds.map(safeFailureKind).filter(Boolean):null;
 let changed=false;
 const receipts=history.receipts.map(row=>{
  if(!row||row.tool!=='relay_browser'||!knownNotDispatched(row)||!callId(row.callId)||!label(row.nodeId,100)||!safeReceiptTime(row.at)||correctedRecoveryFor(row))return row;
  const success=index.get(JSON.stringify([row.nodeId,row.callId]))?.find(item=>Date.parse(item.at)>Date.parse(row.at));
  if(!success)return row;
  const correctedRecovery={matchBasis:CORRECTED_CALL_RECOVERY_MATCH_BASIS,successCallId:success.callId,successAt:success.at,...(success.runId?{successRunId:success.runId}:{})};
  const kind=kinds?.find(item=>failureFingerprint(item)===failureFingerprint(row));
  if(kind){
   const union=kindRecoveryCount(kind);
   kind.correctedCount=Math.min(kind.count,(kind.correctedCount||0)+1);
   kind.recoveryCount=Math.min(kind.count,union+(row.recovered===true?0:1));
  }
  changed=true;return {...row,correctedRecovery};
 });
 return changed?{...history,receipts,...(kinds?{distinctKinds:kinds}:{})}:history;
}

const safeFailureReceipt=row=>{
 if(!row||!label(row.tool,100))return null;
 const receipt={
  sequence:Number.isSafeInteger(row.sequence)&&row.sequence>0?row.sequence:0,
  at:safeReceiptTime(row.at),nodeId:label(row.nodeId,100),
  tool:label(row.tool,100),action:label(row.action,100),code:code(row.code)||'TOOL_FAILED',
  recovered:row.recovered===true,...(callId(row.callId)?{callId:callId(row.callId)}:{})
 };
 if(typeof row.actionDispatched==='boolean')receipt.actionDispatched=row.actionDispatched;
 if(typeof row.inputDispatched==='boolean')receipt.inputDispatched=row.inputDispatched;
 if(Number.isSafeInteger(row.exitCode)&&Math.abs(row.exitCode)<65536)receipt.exitCode=row.exitCode;
 const evidence=projectFailureEvidence(row.evidence);
 if(evidence)receipt.evidence=evidence;
 const corrected=correctedRecoveryFor(row);
 if(corrected)receipt.correctedRecovery=corrected;
 return receipt;
};
/** Reproject explicit host metadata from a retained event without reading its raw result. */
export function projectLegacyToolFailure(entry) {
 const data=entry?.data;
 if(data?.type!=='tool.result'||data.success!==false||!code(data.code))return null;
 const row=safeFailureReceipt({...data,nodeId:entry.nodeId,at:entry.at,
   exitCode:data.commandExecution?.source==='native-workspace-process-close'?data.commandExecution.exitCode:data.nativeExitCode});
 return row&&!failureUnclassified(row)?row:null;
}
/** Store one safe fingerprint per failure class so rare historical causes survive receipt rollover. */
function safeFailureKind(row){
 const entry=safeFailureReceipt(row);
 if(!entry||!Number.isSafeInteger(row?.count)||row.count<1)return null;
 const {sequence,callId: occurrenceCallId,recovered,correctedRecovery,...base}=entry;
 const recoveredCount=Number.isSafeInteger(row.recoveredCount)&&row.recoveredCount>=0?Math.min(row.recoveredCount,row.count):0;
 const correctedCount=knownNotDispatched(entry)&&entry.tool==='relay_browser'&&Number.isSafeInteger(row.correctedCount)&&row.correctedCount>0?Math.min(row.correctedCount,row.count):0;
 const recoveryCount=Math.min(row.count,Math.max(recoveredCount,correctedCount,Number.isSafeInteger(row.recoveryCount)&&row.recoveryCount>=0?row.recoveryCount:0));
 return {...base,
    ...(callId(row.sampleCallId)?{sampleCallId:callId(row.sampleCallId)}:{}),
    ...(safeReceiptTime(row.sampleAt)?{sampleAt:safeReceiptTime(row.sampleAt)}:{}),
    count:Math.min(row.count,Number.MAX_SAFE_INTEGER),recoveredCount,
   ...(correctedCount?{correctedCount,recoveryCount}:{}),
   firstAt:safeReceiptTime(row.firstAt),lastAt:safeReceiptTime(row.lastAt),
   firstSequence:Number.isSafeInteger(row.firstSequence)&&row.firstSequence>0?row.firstSequence:0,
   lastSequence:Number.isSafeInteger(row.lastSequence)&&row.lastSequence>0?row.lastSequence:0};
}
function addFailureKind(kinds,row){
 const key=failureFingerprint(row),match=kinds.find(entry=>failureFingerprint(entry)===key),corrected=Boolean(correctedRecoveryFor(row));
 if(match){
  const union=kindRecoveryCount(match);
  match.count=Math.min(Number.MAX_SAFE_INTEGER,match.count+1);
  match.lastAt=safeReceiptTime(row.at);match.lastSequence=row.sequence;
  if(row.recovered===true)match.recoveredCount=Math.min(match.count,(match.recoveredCount||0)+1);
  if(corrected)match.correctedCount=Math.min(match.count,(match.correctedCount||0)+1);
  if(match.correctedCount)match.recoveryCount=Math.min(match.count,union+(row.recovered===true||corrected?1:0));
  if(!match.evidence&&row.evidence){
   match.evidence=row.evidence;match.sampleCallId=row.callId;match.sampleAt=safeReceiptTime(row.at);
  }
  return true;}
 if(kinds.length>=DISTINCT_FAILURE_KINDS_LIMIT)return false;
 const entry=safeFailureKind({...row,count:1,recoveredCount:row.recovered===true?1:0,
   ...(corrected?{correctedCount:1,recoveryCount:1}:{}),
   firstAt:row.at,lastAt:row.at,firstSequence:row.sequence,lastSequence:row.sequence,
    sampleCallId:row.callId,sampleAt:row.at});
 if(!entry)return false;kinds.push(entry);return true;
}
/** Initialize coverage only when a new run is created, never when restoring unknown history. */
export function createToolFailureHistory(){
 return {version:1,total:0,omitted:0,receipts:[],distinctKinds:[],distinctOverflow:0};
}
/** Individual chronological failures; no result bodies, arguments, secret values, or raw error prose. */
export function retainToolFailureHistory(previous,entry){
 const e=entry?.data;
 if(e?.type!=='tool.result'||typeof e.tool!=='string')return previous;
 const prior=previous&&typeof previous==='object'?previous:{};
 const unrecordedPrior=prior.unrecordedPrior===true||!(prior.version===1&&Number.isSafeInteger(prior.total)&&prior.total>=0&&Array.isArray(prior.receipts));
 const summaryPresent=Array.isArray(prior.distinctKinds);
 const kinds=summaryPresent?prior.distinctKinds.slice(0,DISTINCT_FAILURE_KINDS_LIMIT).map(safeFailureKind).filter(Boolean):[];
 const historical=Array.isArray(prior.receipts)?prior.receipts:[];
 if(!summaryPresent)for(const item of historical)addFailureKind(kinds,item);
 const distinctOverflow=Number.isSafeInteger(prior.distinctOverflow)&&prior.distinctOverflow>=0?prior.distinctOverflow:0;
 const receipts=historical.slice(-TOOL_FAILURE_HISTORY_LIMIT).map(row=>({...row}));
 let correctionState=correctedCallSuccessState(prior);
 const tool=label(e.tool,100)||'Tool',nodeId=label(entry.nodeId,100),operationKey=digest(e.operationKey);
 const total=Number.isSafeInteger(prior.total)&&prior.total>=receipts.length?prior.total:receipts.length;
 const receiptIdentity=callId(e.callId)?nodeId+':'+e.callId+':'+e.status:null;
 if(e.success===false&&receiptIdentity&&receipts.some(row=>row.receiptIdentity===receiptIdentity))return previous;
 if(e.success===true){
  const proof=tool==='relay_browser'?projectBrowserRecovery(e.browserRecovery):null;
  const correction=proof?safeCorrectedCallSuccess({at:entry.at,nodeId,tool,callId:e.callId,runId:entry.runId,...proof}):null;
  let changed=false;
  if(correction){
   const links=correctionState.correctedCallSuccesses||[];
   if(!links.some(item=>correctedSuccessKey(item)===correctedSuccessKey(correction))){
    correctionState=correctedCallSuccessState({...correctionState,correctedCallSuccesses:[...links,correction]});changed=true;
   }
  }
  if(operationKey)for(const row of receipts)if(!row.recovered&&row.operationKey===operationKey&&row.nodeId===nodeId&&row.tool===tool){
    const kind=kinds.find(item=>failureFingerprint(item)===failureFingerprint(row));
    if(kind){
     const union=kindRecoveryCount(kind);
     kind.recoveredCount=Math.min(kind.count,(kind.recoveredCount||0)+1);
     if(kind.correctedCount)kind.recoveryCount=Math.min(kind.count,union+(correctedRecoveryFor(row)?0:1));
    }
    row.recovered=true;changed=true;
  }
  const next=changed?{...prior,version:1,...(unrecordedPrior?{unrecordedPrior:true}:{}),total,omitted:Math.max(0,total-receipts.length),receipts,distinctKinds:kinds,distinctOverflow,...correctionState}:previous;
  return correction?applyCorrectedCallSuccesses(next,[correction]):next;
 }
 if(e.success!==false)return previous;
 const evidence=projectFailureEvidence(e.evidence);
 const exitCode=e.commandExecution?.source==='native-workspace-process-close'?e.commandExecution.exitCode:e.nativeExitCode;
 const row={sequence:total+1,at:entry.at,nodeId,tool,action:label(e.action,100),code:code(e.code)||'TOOL_FAILED',
   recovered:false,...(callId(e.callId)?{callId:callId(e.callId)}:{}),...(operationKey?{operationKey}:{}),...(receiptIdentity?{receiptIdentity}:{}),
   ...(typeof e.actionDispatched==='boolean'?{actionDispatched:e.actionDispatched}:{}),
   ...(typeof e.inputDispatched==='boolean'?{inputDispatched:e.inputDispatched}:{}),
   ...(Number.isSafeInteger(exitCode)?{exitCode}:{}),...(evidence?{evidence}:{})};
 receipts.push(row);
 const indexed=addFailureKind(kinds,row);
 return {version:1,...(unrecordedPrior?{unrecordedPrior:true}:{}),total:total+1,omitted:Math.max(0,total+1-TOOL_FAILURE_HISTORY_LIMIT),receipts:receipts.slice(-TOOL_FAILURE_HISTORY_LIMIT),distinctKinds:kinds,distinctOverflow:distinctOverflow+(indexed?0:1),...correctionState};
}
/** Safe Chat projection. Keep chronological failures and omit matching digests. */
export function projectToolFailureHistory(history){
 if(!history||!Array.isArray(history.receipts))return null;
 const receipts=history.receipts.slice(-TOOL_FAILURE_HISTORY_LIMIT).map(safeFailureReceipt).filter(Boolean);
 const total=Number.isSafeInteger(history.total)&&history.total>=receipts.length?history.total:receipts.length;
 const kinds=Array.isArray(history.distinctKinds)?history.distinctKinds.slice(0,DISTINCT_FAILURE_KINDS_LIMIT).map(safeFailureKind).filter(Boolean):null;
 const distinctOverflow=Number.isSafeInteger(history.distinctOverflow)&&history.distinctOverflow>=0?history.distinctOverflow:0;
 const corrections=correctedCallSuccessState(history);
 const recordedCountsWithoutRows=history.version===1&&Number.isSafeInteger(history.total)&&history.total>=0&&
   history.omitted===history.total&&history.receipts.length===0&&Array.isArray(history.distinctKinds)&&
   history.distinctKinds.length===0&&Number.isSafeInteger(history.distinctOverflow)&&history.distinctOverflow>=0&&history.distinctOverflow<=history.total;
 return receipts.length||kinds?.length||recordedCountsWithoutRows||corrections.correctedCallSuccesses?.length?{version:1,...(history.unrecordedPrior===true?{unrecordedPrior:true}:{}),total,omitted:Math.max(0,total-receipts.length),receipts,
  ...(kinds?{distinctKinds:kinds,distinctOverflow}:{}),...corrections}:null;
}
export const archivedToolFailureHistory=projectToolFailureHistory;

/** Retain one bounded failure, no arbitrary messages, arguments or result payloads. */
export function retainChatToolFailure(latest,entry){
  const e=entry?.data;
  if(e?.type!=='tool.result'||typeof e.tool!=='string')return latest;
  const tool=label(e.tool,100)||'Tool',nodeId=label(entry.nodeId,100),key=digest(e.operationKey);
  if(e.success===false)return {tool,action:label(e.action,100),code:code(e.code),nodeId,key,followedBySuccess:false};
  if(e.success===true&&latest?.key&&nodeId&&latest.key===key&&latest.nodeId===nodeId&&latest.tool===tool&&!latest.followedBySuccess)
    return {...latest,followedBySuccess:true};
  return latest;
}

export function archivedChatToolFailure(run){
  const saved=run.chatToolFailureReceipt??(Array.isArray(run.events)?run.events:[]).reduce((latest,event)=>
    event?.runId===run.id&&event.nodeId&&Object.hasOwn(run.nodes||{},event.nodeId)?retainChatToolFailure(latest,event):latest,undefined)??run.archivedToolFailure;
  if(!saved||!label(saved.tool,100))return null;
  return {tool:saved.tool,action:label(saved.action,100),code:code(saved.code),followedBySuccess:saved.followedBySuccess===true};
}

/** Compact projection of observed tool receipts, independent of turn delivery. */
export function chatToolFailure(run={}){
  let latest;
  for(const entry of Array.isArray(run.events)?run.events:[]){
    const event=entry?.data;
    if(event?.type!=='tool.result'||typeof event.tool!=='string')continue;
    if(event.success===false){
      latest={node:entry.nodeId,tool:event.tool.slice(0,100),action:typeof event.action==='string'?event.action.slice(0,100):'',
        key:event.operationKey,reason:typeof event.message==='string'?event.message.slice(0,300):'',code:typeof event.code==='string'?event.code.slice(0,80):'',followedBySuccess:false};
    } else if(event.success===true&&latest?.key&&latest.key===event.operationKey&&latest.node===entry.nodeId&&latest.tool===event.tool){
      latest.followedBySuccess=true;
    }
  }
  const archived=!latest;
  if(archived)latest=archivedChatToolFailure(run);
  if(!latest)return null;
  const display=[latest.tool,latest.action].filter(Boolean).join(' · ');
  const reason=latest.reason||latest.code||(archived?'Details are not kept in saved Chat.':'No reason was recorded.');
  return {label:latest.followedBySuccess?'Tool failure recorded; matching call later succeeded':'Tool failure recorded',
    detail:display+': '+reason};
}

const alarmActions=new Set('call open tabs read search snapshot click fill select press type upload download navigate attach send draft list get find plan note observe focus block start edit write delete move status previous_turn_diagnostics'.split(' '));
const alarmTools=Object.freeze({
 relay_browser:'Browser',relay_skills:'Skills',relay_workspace:'Workspace',relay_find_files:'File search',relay_files:'Task files',
 relay_email:'Email',relay_directory_action:'Action Directory',relay_task:'Planning',relay_history:'Search other chats',
 relay_agents:'Agents',relay_control:'Controls',relay_identity:'Identity',relay_apps:'Applications',relay_windows:'Windows',
 relay_browser_signin:'Browser sign-in',relay_browser_credentials:'Browser credentials',relay_prompt:'Prompts',
 'Codex command':'Codex command','Codex file edit':'Codex file edit','Connected tool':'Connected tool',
});
const cancelCodes=new Set(['ABORT_ERR','USER_STEER','TOOL_SUPERSEDED','GOAL_DEADLINE_REACHED']);
const own=(object,key)=>typeof key==='string'&&Object.hasOwn(object,key);
function alarmCode(tool,value) {
 if(value==='TOOL_UNAVAILABLE'||value==='DIRECTORY_FOCUS')return value;
 if(tool==='relay_agents'&&value==='NATIVE_AGENT_ACTION_INVALID')return value;
 if(tool==='relay_files'&&value==='ATTACHMENT_NOT_IN_TASK_SCOPE')return value;
 if(tool==='relay_browser'&&['BROWSER_REF_STALE','BROWSER_INPUT_DOCUMENT_CHANGED','BROWSER_UNAVAILABLE'].includes(value))return value;
 if(tool==='relay_skills'&&['SKILL_NOT_FOUND','SKILL_UNAVAILABLE'].includes(value))return value;
 if(tool==='relay_history'&&value==='PAST_CHATS_OFF')return value;
 if(tool==='relay_workspace'&&['ENOENT','EACCES','EPERM','WORKSPACE_ERROR','WORKSPACE_COMMAND_EXIT_NONZERO','WORKSPACE_COMMAND_TIMED_OUT','WORKSPACE_COMMAND_SIGNALLED','WORKSPACE_READ_PREVIEW_LIMIT','WORKSPACE_READ_OPTIONS_INVALID'].includes(value))return value;
 if(tool==='relay_directory_action'&&['DIRECTORY_BLOCKER','DIRECTORY_UNKNOWN','DIRECTORY_CHANGED','DIRECTORY_NOT_READY'].includes(value))return value;
 return null;
}
const safeAlarmRow=row=>{
 const tool=own(alarmTools,row?.tool)?row.tool:'Connected tool';
 const reason=alarmCode(tool,row?.code);
 const action=typeof row?.action==='string'&&alarmActions.has(row.action)?row.action:null;
 return {tool,action,code:reason,knownNotDispatched:own(alarmTools,row?.tool)&&tool!=='Connected tool'&&row?.knownNotDispatched===true,
  count:Number.isSafeInteger(row?.count)&&row.count>0?Math.min(row.count,999999):1};
};

export function projectDiagnosticAlarms(value){
 if(!Number.isSafeInteger(value?.revision)||value.revision<1||!Array.isArray(value.rows))return null;
 const rows=value.rows.slice(0,5).map(safeAlarmRow);
 return rows.length?{revision:value.revision,rows}:null;
}
export function latestDiagnosticAlarms(known,incoming){
 const current=projectDiagnosticAlarms(known), next=projectDiagnosticAlarms(incoming);
 return next&&(!current||next.revision>current.revision)?next:current;
}
export function recordDiagnosticAlarm(previous,event){
 if(event?.type!=='tool.result'||event.success!==false||cancelCodes.has(event.code))return null;
 const prior=projectDiagnosticAlarms(previous);
 const row=safeAlarmRow({tool:event.tool,action:event.action,code:event.code,knownNotDispatched:event.actionDispatched===false});
 const key=r=>JSON.stringify([r.tool,r.action,r.code,r.knownNotDispatched]);
 const old=prior?.rows.find(r=>key(r)===key(row));
 row.count=Math.min(999999,(old?.count||0)+1);
 return {revision:Math.min(Number.MAX_SAFE_INTEGER,(prior?.revision||0)+1),rows:[row,...(prior?.rows||[]).filter(r=>key(r)!==key(row))].slice(0,5)};
}
export function diagnosticAlarmCopy(raw) {
 const row=safeAlarmRow(raw), name=alarmTools[row.tool];
 const skillLoad=row.tool==='relay_skills'&&row.action==='read';
 const title=skillLoad?'Skill load failed':name+' tool failed'+(row.action?' ('+row.action+')':'');
 let observed=skillLoad?'The skill read returned a failure.':'The tool reported failure.';
 let explanation='Root cause is not yet known.';
 switch(row.code){
  case 'BROWSER_REF_STALE':
  case 'BROWSER_INPUT_DOCUMENT_CHANGED':
   observed='The browser rejected the current page reference.';
   observed+=row.knownNotDispatched?' No page input was dispatched.':' Dispatch status is not confirmed by this receipt.';
   explanation='The page or target may have changed. This receipt does not establish why.';
   break;
  case 'TOOL_UNAVAILABLE':observed='The runtime reported that this tool was not available to the active turn.';break;
  case 'BROWSER_UNAVAILABLE':observed='The runtime reported no available contained browser.';break;
  case 'SKILL_NOT_FOUND':observed='The skill catalog could not find the requested entry.';explanation='The entry may have been deleted or requested under a different ID.';break;
  case 'SKILL_UNAVAILABLE':observed='The runtime could not load the requested skill.';explanation='The receipt does not identify which catalog or storage check failed.';break;
  case 'WORKSPACE_COMMAND_EXIT_NONZERO':observed='The launched workspace shell command exited with a nonzero code.';explanation='The shell or child program failed; this is not proof that the workspace adapter malfunctioned. Inspect the saved stderr and command syntax, including nested PowerShell/Node quoting. The effects of that command have not been assessed.';break;
  case 'WORKSPACE_COMMAND_TIMED_OUT':observed='The workspace command exceeded its execution deadline.';explanation='The process may have performed partial effects. Inspect saved output and state before retrying.';break;
  case 'WORKSPACE_COMMAND_SIGNALLED':observed='The workspace command process ended with a signal.';explanation='Partial effects are unknown; inspect its saved command receipt.';break;
  case 'WORKSPACE_READ_OPTIONS_INVALID':observed='The reader rejected incompatible paging options before reading.';explanation='Use PDF page/character options, XLSX sheet/row options, or text line options according to the existing file extension.';break;
   case 'WORKSPACE_READ_PREVIEW_LIMIT':observed='The workspace reader reached its bounded preview limit.';explanation='Use a specific range or a bounded command; this is not evidence that the file was missing.';break;
  case 'WORKSPACE_ERROR':observed='The workspace adapter returned an error.';explanation='Inspect the exact saved tool error and operation; this generic code does not identify a root cause.';break;
  case 'ENOENT':observed='The workspace tool did not find the file or a folder in its path.';explanation='The path may have moved, been typed differently, or pointed to a folder that is not present.';break;
  case 'EACCES':
  case 'EPERM':observed='The operating system did not let the workspace tool access the path.';explanation='Check this file or folder’s access and whether another app is holding it. A permission error does not mean the file is missing.';break;
  case 'PAST_CHATS_OFF':observed='The tool denied the unrelated chat lookup because Search other chats is Off.';explanation='This setting does not block current-chat continuity.';break;
  case 'DIRECTORY_FOCUS':observed='Action Directory rejected the call before the tool ran.';explanation='The call required an active action in the outline. Check that the tool and action are valid before retrying.';break;
  case 'NATIVE_AGENT_ACTION_INVALID':observed='The requested Agents action does not exist.';explanation='Use list or get for saved runs, or Workspace read for a local file.';break;
  case 'ATTACHMENT_NOT_IN_TASK_SCOPE':observed='The attachment reader rejected an ID outside this task.';explanation='For files on disk, use Workspace read with the file path.';break;
  case 'DIRECTORY_BLOCKER':observed='Action Directory rejected the proposed block.';explanation='A candidate may have failed without demonstrating that the whole action is blocked.';break;
  case 'DIRECTORY_UNKNOWN':observed='Action Directory recorded an unresolved attempt.';explanation='This is not proof that the effect happened or that it did not.';break;
  case 'DIRECTORY_CHANGED':observed='The action outline changed before the operation could use the prior revision.';explanation='The receipt does not say who changed it.';break;
  case 'DIRECTORY_NOT_READY':observed='Action Directory rejected the attempt to focus an action that was not ready.';break;
 }
 return {title,observed,explanation,code:row.code,count:row.count};
}
