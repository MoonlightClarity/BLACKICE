// Pure, bounded browser failure diagnostics shared by host receipts and saved Chat.
// No page text, identifiers, selectors, stacks or credential values cross this boundary.
export const browserBindingReasons=Object.freeze(['reference-missing','reference-unknown','reference-evicted','document-changed','frame-changed','binding-mismatch','control-changed','input-identity-invalid','input-url-mismatch','input-document-mismatch','input-reference-mismatch']);
export const browserBindingNumbers=Object.freeze(['observedRevision','retiredAtRevision','currentRevision','requestedRevision']);
export const browserBindingEvents=Object.freeze(['frame-navigation','in-page-navigation','renderer-gone','tab-suspended']);
export const browserBindingFlags=Object.freeze(['topUrlChanged','frameUrlChanged','frameLineageChanged']);
export const browserControlBindingCauses=Object.freeze(['control-disconnected','hidden','no-box','identity-changed']);
export const browserControlBindingPhases=Object.freeze(['fill','fill-ready']);
export const browserControlBindingMismatchFlags=Object.freeze(['controlTagChanged','controlTypeChanged','controlRoleChanged','controlNameChanged']);
export const browserDiagnosticChoices=Object.freeze({
  receiptState:['superseded-or-invalid','missing-after-observation','new-observation-needed'],
  pointerStage:['pre-pointer-capture','pre-pointer-identity'],
  keyboardStage:['pre-key-input','post-keydown'],
  keyboardCheck:['fill-focus','fill-ready','press-focus','native-input'],
  documentStage:['post-wheel-input'],
  captureStage:['render-boundary','bitmap-copy'],
  credentialStage:['vault-selection','target-inspection','field-fill','submit-validation','submit-dispatch'],
  credentialCause:['credential-missing','credential-revision-changed','credential-origin-mismatch','page-identity-changed','target-invalid','target-ambiguous','form-changed','fill-unconfirmed','unsupported-form','submission-unconfirmed'],
  credentialField:['password','confirmation','username','submit'],
  bindingReason:browserBindingReasons,bindingEvent:browserBindingEvents,
  pointerCheck:['layout-metrics','hit-location','resolve-hit','verify-hit','viewport-recheck'],
  pointerVerification:['renderer-exception','hit-mismatch','no-verification',...browserControlBindingCauses],
  controlBindingCause:browserControlBindingCauses,controlBindingPhase:browserControlBindingPhases,
});
export const browserDiagnosticFlags=Object.freeze(['modalPresent','viewportOverlay','outOfViewport',...browserBindingFlags,...browserControlBindingMismatchFlags]);
const read=(input,key)=>{try{return input?.[key];}catch{return undefined;}};
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const pickChoices=(input,choices)=>Object.fromEntries(Object.entries(choices).flatMap(([key,allowed])=>allowed.includes(read(input,key))?[[key,read(input,key)]]:[]));
const pickFlags=(input,names)=>Object.fromEntries(names.flatMap(key=>typeof read(input,key)==='boolean'?[[key,read(input,key)]]:[]));
const finite=(value,minimum=-10000000,maximum=10000000)=>typeof value==='number'&&Number.isFinite(value)&&value>=minimum&&value<=maximum;
const coordinate=value=>value===0?0:Math.round(value*100)/100;

// Validation receipts preserve control vocabulary, never free-form request text.
const validationFields=['view','key','modifiers','operation','observationMode'];
const validationActions=['status','tabs','open','close','snapshot','read','screenshot','navigate','back','forward','reload','wait','suspend','handoff','click','hover','fill','select','upload','type','press','scroll','interaction','recording','take_ownership','transfer_ownership','debug_reset','stop'];
const validationTypes=['string','array','object','number','boolean','null','undefined'];
const validationReasons=['invalid-value','invalid-type','unsupported-for-action','invalid-combination','lifecycle-mismatch'];
const validationForms=['omit','omit-or-structure','omit-text-or-structure','supported-page-key','unique-keyboard-modifiers','recording-operation','observation-lifecycle'];
const validationNames={
  view:['structure','text','dom','tree','full','compact','interactive','accessibility','aria','html','default'],
  key:['Enter','Return','Tab','Escape','Esc','Backspace','Delete','Del','Home','End','PageUp','PageDown','ArrowDown','ArrowUp','ArrowLeft','ArrowRight','Down','Up','Left','Right','Space','Spacebar','Control','Ctrl','Meta','Command','Cmd','Alt','Shift',...Array.from({length:24},(_,i)=>'F'+(i+1))],
  modifiers:['Alt','Control','Meta','Shift','Ctrl','Command','Cmd','Option','Super'],
  operation:['start','stop','status','events','frame','delete','list','read','pause','resume'],
  observationMode:['observed','initial','failed-navigation-recovery','auto','automatic','current','fresh','recovery'],
};
const validationValue=(field,value)=>{
  if(typeof value!=='string'||value.length>64)return undefined;
  if(validationNames[field]?.some(name=>name.toLowerCase()===value.toLowerCase()))return value;
  // Named keyboard chords are command syntax, not typed characters or text.
  if(field==='key'&&/^(?:(?:Control|Ctrl|Meta|Command|Cmd|Alt|Shift)\s*\+\s*){1,4}(?:[a-z0-9]|Enter|Return|Tab|Escape|Esc|Backspace|Delete|Del|Home|End|PageUp|PageDown|ArrowDown|ArrowUp|ArrowLeft|ArrowRight|Space|F(?:[1-9]|1[0-9]|2[0-4]))$/i.test(value))return value;
  return undefined;
};
const validationType=value=>value===null?'null':Array.isArray(value)?'array':typeof value;
function validationModifiers(value){
  const safe={providedType:validationType(value)};
  if(!validationTypes.includes(safe.providedType))return undefined;
  if(!Array.isArray(value))return safe;
  const count=read(value,'length');if(!Number.isSafeInteger(count)||count<0)return safe;
  safe.itemCount=Math.min(count,4096);
  const values=[];
  for(let i=0;i<Math.min(count,16);i++){const named=validationValue('modifiers',read(value,i));if(named!==undefined)values.push(named);}
  if(values.length)safe.values=values;
  safe.unrecognizedItems=count>16||values.length!==count;
  safe.duplicateValues=new Set(values).size!==values.length;
  return safe;
}
export function projectBrowserValidationDiagnostic(input){
  const field=read(input,'field');if(!validationFields.includes(field))return undefined;
  const safe={field,...pickChoices(input,{
    action:validationActions,reason:validationReasons,providedType:validationTypes,acceptedForm:validationForms,
    valueKind:['named-control','single-printable-character','single-other-character','unrecognized-string'],
  })};
  const value=validationValue(field,read(input,'providedValue'));if(value!==undefined)safe.providedValue=value;
  const length=read(input,'valueLength');if(Number.isSafeInteger(length)&&length>=0&&length<=1000000000)safe.valueLength=length;
  const supplied=read(input,'modifiers');
  if(object(supplied)){
    const modifiers=pickChoices(supplied,{providedType:validationTypes});
    const count=read(supplied,'itemCount');if(Number.isSafeInteger(count)&&count>=0&&count<=4096)modifiers.itemCount=count;
    const values=read(supplied,'values');if(Array.isArray(values)){
      const named=[];for(let i=0;i<Math.min(read(values,'length')||0,16);i++){const value=validationValue('modifiers',read(values,i));if(value!==undefined)named.push(value);}
      if(named.length)modifiers.values=named;
    }
    Object.assign(modifiers,pickFlags(supplied,['unrecognizedItems','duplicateValues']));
    if(Object.keys(modifiers).length)safe.modifiers=modifiers;
  }
  Object.assign(safe,pickFlags(input,['taskTracked','precedingMutation','receiptProvided','failedNavigation']));
  return safe;
}
/** Call only for a rejected field. Unknown strings are classified, not copied. */
export function browserValidationDiagnostic(args,field,reason='invalid-value',context={}){
  const value=read(args,field),providedType=validationType(value);
  const safe={field,action:read(args,'action'),reason,providedType,
    acceptedForm:field==='view'?(read(args,'action')==='snapshot'?'omit-text-or-structure':'omit'):
      field==='key'?'supported-page-key':field==='modifiers'?(read(args,'action')==='press'?'unique-keyboard-modifiers':'omit'):
      field==='operation'?'recording-operation':'observation-lifecycle'};
  if(typeof value==='string'){
    safe.valueLength=Math.min(value.length,1000000000);
    safe.providedValue=validationValue(field,value);
    safe.valueKind=safe.providedValue!==undefined?'named-control':value.length===1?(/^[\x20-\x7e]$/.test(value)?'single-printable-character':'single-other-character'):'unrecognized-string';
  }
  if(field==='key'||field==='modifiers')safe.modifiers=validationModifiers(read(args,'modifiers'));
  if(field==='observationMode')Object.assign(safe,pickFlags(context,['taskTracked','precedingMutation','receiptProvided','failedNavigation']));
  return projectBrowserValidationDiagnostic(safe);
}
const focusNames=['targetFocused','documentFocused','mainFrame','offscreenMain','targetConnected'];
export const projectKeyboardFocus=input=>object(input)?pickFlags(input,focusNames):{};
const credentialFailureCodes=new Set(['CREDENTIAL_MISSING','CREDENTIAL_REVISION_CONFLICT','CREDENTIAL_ORIGIN_MISMATCH','CREDENTIAL_USE_FAILED','CREDENTIAL_AUTH_NOT_DISPATCHED','CREDENTIAL_AUTH_UNCONFIRMED','BROWSER_CREDENTIAL_TARGET_CHANGED','BROWSER_CREDENTIAL_FILL_UNCONFIRMED','BROWSER_CREDENTIAL_USERNAME_UNAVAILABLE','BROWSER_CREDENTIAL_AUTH_UNSUPPORTED','BROWSER_CREDENTIAL_AUTH_NOT_DISPATCHED','BROWSER_CREDENTIAL_AUTH_UNCONFIRMED','BROWSER_CREDENTIAL_FAILED']);
const browserCode=value=>typeof value==='string'&&value.length<=80&&(/^(?:BROWSER|CREDENTIAL)_[A-Z0-9_]+$/.test(value)||value==='ABORT_ERR')?value:undefined;
const diagnosticStages=['reveal-before','reveal-after','blocker-inspection','pointer-evidence','keyboard-focus','scroll-position'];
export function projectDiagnosticFailures(input){
  if(!Array.isArray(input))return [];
  return input.slice(0,4).flatMap(item=>diagnosticStages.includes(read(item,'stage'))&&['exception','invalid-value','unavailable'].includes(read(item,'category'))?[{stage:read(item,'stage'),category:read(item,'category')}]:[]);
}
const shape=(input,names,nonnegative=[])=>{
  if(!object(input)||names.some(name=>!finite(read(input,name),nonnegative.includes(name)?0:-10000000)))return undefined;
  return Object.fromEntries(names.map(name=>[name,coordinate(read(input,name))]));
};
export function projectRevealDiagnostic(input){
  if(!object(input)||!['nearest','center'].includes(read(input,'alignment')))return undefined;
  const safe={alignment:read(input,'alignment')};
  for(const [name,keys,positive] of [
    ['viewport',['width','height'],['width','height']],
    ['targetBefore',['x','y','width','height'],['width','height']],
    ['targetAfter',['x','y','width','height'],['width','height']],
    ['pageScrollBefore',['x','y'],[]],['pageScrollAfter',['x','y'],[]],
  ]){const value=shape(read(input,name),keys,positive);if(value)safe[name]=value;}
  const containers=read(input,'scrollContainers');
  if(Array.isArray(containers)){
    const overflow=['visible','auto','scroll','hidden','clip'];
    const rows=containers.slice(0,4).flatMap(row=>{
      const values=shape(row,['beforeX','beforeY','afterX','afterY','maxX','maxY'],['maxX','maxY']);
      if(!values||!overflow.includes(read(row,'overflowX'))||!overflow.includes(read(row,'overflowY')))return [];
      return [{overflowX:read(row,'overflowX'),overflowY:read(row,'overflowY'),...values,...pickFlags(row,['clippedX','clippedY'])}];
    });
    if(rows.length)safe.scrollContainers=rows;
  }
  return Object.keys(safe).length>1?safe:undefined;
}
export const pointerEvidenceChoices=Object.freeze({
  pointerSession:['top-level','child-target'],pointerObservedFrame:['main','embedded'],pointerInputPhase:['move','press','wheel'],
  pointerHitRelationship:['disconnected','different-document','invalid-local-point','shadow-root-unavailable','shadow-hit-unavailable','shadow-hit-unrelated','unrelated'],
  pointerNativeHitKind:['text','frame','control','other-element','other-node'],
  pointerRendererHit:['target','other','none','unavailable'],pointerFirstRendererHit:['target','other','none','unavailable'],
  pointerRecovery:['not-eligible','same-point','preparation-failed','retry-failed'],
  pointerCoordinateUnit:['css-px'],pointerLookupRoundingUnit:['centi-css-px'],pointerResolvedObject:['node','other','missing'],
});
const pointerEvidenceRanges={pointerScrollX:[-1000000,1000000],pointerScrollY:[-1000000,1000000],pointerLookupRoundingX:[-100,0],pointerLookupRoundingY:[-100,0],pointerRecoveryDistance:[0,1000000]};
export function projectPointerEvidence(input){
  const safe=pickChoices(input,pointerEvidenceChoices);
  for(const [key,[minimum,maximum]] of Object.entries(pointerEvidenceRanges)){const value=read(input,key);if(Number.isSafeInteger(value)&&value>=minimum&&value<=maximum)safe[key]=value===0?0:value;}
  Object.assign(safe,pickFlags(input,['pointerWithinTargetBox','pointerNativeConnected','pointerTargetConnected','pointerSameDocument','pointerStateDocumentMatches']));
  if(safe.pointerCoordinateUnit==='css-px')for(const key of ['pointerInputX','pointerInputY','pointerLocalX','pointerLocalY','pointerLookupX','pointerLookupY']){const value=read(input,key);if(finite(value))safe[key]=coordinate(value);}
  const nodeType=read(input,'pointerNativeNodeType');if(Number.isInteger(nodeType)&&nodeType>=1&&nodeType<=12)safe.pointerNativeNodeType=nodeType;
  return safe;
}
export function projectBrowserControlBinding(input,phase=read(input,'controlBindingPhase')){
  const cause=read(input,'controlBindingCause');if(!browserControlBindingCauses.includes(cause))return {};
  const safe={controlBindingCause:cause};if(browserControlBindingPhases.includes(phase))safe.controlBindingPhase=phase;
  if(cause==='identity-changed')for(const key of browserControlBindingMismatchFlags)if(read(input,key)===true)safe[key]=true;
  return safe;
}
const recoveryStages=['document','reveal','capture','frame-point','operation-commit'];
const recoveryCauses=['target-covered','document-changed','reference-stale','containment-lost','renderer-gone','interaction-pending','frame-identity','other'];
function referenceEnvelope(input){const projected=projectReference(input,false);if(!projected)return undefined;const {bindingReason,...facts}=projected;return {reason:bindingReason,...facts};}
export function projectPointerRecoveryFailure(input){
  if(!object(input)||!recoveryStages.includes(read(input,'stage'))||!recoveryCauses.includes(read(input,'cause')))return undefined;
  const safe={stage:read(input,'stage'),cause:read(input,'cause')};
  const blocker=pickFlags(read(input,'blocker'),['modalPresent','viewportOverlay','outOfViewport']);if(Object.keys(blocker).length)safe.blocker=blocker;
  const reveal=projectRevealDiagnostic(read(input,'revealDiagnostic'));if(reveal)safe.revealDiagnostic=reveal;
  const reference=referenceEnvelope(read(input,'browserReferenceDiagnostic'));if(reference)safe.browserReferenceDiagnostic=reference;
  const failures=projectDiagnosticFailures(read(input,'diagnosticFailures'));if(failures.length)safe.diagnosticFailures=failures;
  return safe;
}
function projectReference(input,recovery=true){
  if(!browserBindingReasons.includes(read(input,'reason')))return null;
  const safe={bindingReason:read(input,'reason'),...projectBrowserControlBinding(input)};
  if(browserBindingEvents.includes(read(input,'bindingEvent')))safe.bindingEvent=read(input,'bindingEvent');
  if(browserDiagnosticChoices.pointerCheck.includes(read(input,'pointerCheck')))safe.pointerCheck=read(input,'pointerCheck');
  if(safe.pointerCheck)Object.assign(safe,projectPointerEvidence(input));
  if(safe.pointerCheck==='verify-hit'&&browserDiagnosticChoices.pointerVerification.includes(read(input,'pointerVerification')))safe.pointerVerification=read(input,'pointerVerification');
  for(const key of browserBindingNumbers){const value=read(input,key);if(Number.isSafeInteger(value)&&value>=0)safe[key]=value;}
  Object.assign(safe,pickFlags(input,browserBindingFlags));
  const failures=projectDiagnosticFailures(read(input,'diagnosticFailures'));if(failures.length)safe.diagnosticFailures=failures;
  if(recovery&&safe.pointerRecovery==='preparation-failed'){const failure=projectPointerRecoveryFailure(read(input,'pointerRecoveryFailure'));if(failure)safe.pointerRecoveryFailure=failure;}
  return safe;
}
export function projectBrowserReferenceDiagnostic(input){return projectReference(input);}
// Record protocol event names only. Keys, typed text, coordinates and raw
// transport errors never enter the bounded receipt.
function releaseEvidence(input) {
  const failedRelease = read(input,'failedRelease'), events = read(input,'confirmedInputEvents');
  if (!Array.isArray(events) || events.length > 2) return {};
  const expected = failedRelease === 'keyUp' ? ['keyDown','char'] : failedRelease === 'mouseReleased' ? ['mousePressed'] : null;
  if (!expected || events.length > expected.length || !events.every((event,i)=>event===expected[i])) return {};
  const priorInputCode = browserCode(read(input,'priorInputCode'));
  return {failedRelease,confirmedInputEvents:[...events],...(priorInputCode ? {priorInputCode} : {})};
}
function projectNavigationFailure(input) {
  const safe = pickChoices(input, {
    navigationSource: ['fresh-open', 'explicit-navigation', 'page-input', 'observation', 'other'],
    navigationStage: ['resolve', 'connect', 'other'],
  });
  const code = read(input, 'navigationErrorCode'), number = read(input, 'navigationErrorNumber');
  if (typeof code === 'string' && /^ERR_[A-Z0-9_]{1,75}$/.test(code)) safe.navigationErrorCode = code;
  if (Number.isSafeInteger(number) && number < 0 && number >= -100000) safe.navigationErrorNumber = number;
  Object.assign(safe, pickFlags(input, ['navigationSettled', 'navigationRedirected', 'navigationCommitted']));
  return safe;
}
export function projectBrowserFailureFacts(input){
  const safe={},code=read(input,'code'),stage=read(input,'keyboardStage');
  if(code==='BROWSER_NAVIGATION_FAILED')Object.assign(safe,projectNavigationFailure(input));
  if(code==='BROWSER_INPUT_RELEASE_UNCONFIRMED')Object.assign(safe,releaseEvidence(input));
  if(code==='BROWSER_INPUT_FOCUS_CHANGED'&&browserDiagnosticChoices.keyboardStage.includes(stage)){
    const focus=projectKeyboardFocus(read(input,'keyboardFocus'));
    if(Object.keys(focus).length)Object.assign(safe,{keyboardStage:stage,keyboardFocus:focus});
    if(browserDiagnosticChoices.keyboardCheck.includes(read(input,'keyboardCheck')))Object.assign(safe,{keyboardStage:stage,keyboardCheck:read(input,'keyboardCheck')});
  }
  const identity=code==='BROWSER_INPUT_DOCUMENT_CHANGED'&&read(input,'credentialCause')==='page-identity-changed'&&['target-inspection','submit-validation','submit-dispatch'].includes(read(input,'credentialStage'));
  if(credentialFailureCodes.has(code)||identity)for(const name of ['credentialStage','credentialCause','credentialField'])if(browserDiagnosticChoices[name].includes(read(input,name)))safe[name]=read(input,name);
  if(code==='BROWSER_TARGET_COVERED'&&read(input,'pointerStage')==='pre-pointer-identity'){
    const reveal=projectRevealDiagnostic(read(input,'revealDiagnostic'));if(reveal)Object.assign(safe,{pointerStage:'pre-pointer-identity',revealDiagnostic:reveal});
  }
  if(code==='BROWSER_INPUT_DOCUMENT_CHANGED'&&read(input,'inputDispatched')===true&&read(input,'documentStage')==='post-wheel-input')safe.documentStage='post-wheel-input';
  if(browserCode(code)){const failures=projectDiagnosticFailures(read(input,'diagnosticFailures'));if(failures.length)safe.diagnosticFailures=failures;}
  return safe;
}
/** Reproject already bounded evidence for durable history/UI, where code lives on the receipt. */
export function projectBrowserEvidence(input){
  const safe={...pickChoices(input,browserDiagnosticChoices),...releaseEvidence(input),...projectNavigationFailure(input)};
  const validation=projectBrowserValidationDiagnostic(read(input,'validationDiagnostic'));if(validation)safe.validationDiagnostic=validation;
  if(safe.pointerCheck)Object.assign(safe,projectPointerEvidence(input));
  if(safe.keyboardStage){const focus=projectKeyboardFocus(read(input,'keyboardFocus'));if(Object.keys(focus).length)safe.keyboardFocus=focus;}
  if(safe.pointerStage==='pre-pointer-identity'){const reveal=projectRevealDiagnostic(read(input,'revealDiagnostic'));if(reveal)safe.revealDiagnostic=reveal;}
  if(safe.pointerRecovery==='preparation-failed'){const failure=projectPointerRecoveryFailure(read(input,'pointerRecoveryFailure'));if(failure)safe.pointerRecoveryFailure=failure;}
  const failures=projectDiagnosticFailures(read(input,'diagnosticFailures'));if(failures.length)safe.diagnosticFailures=failures;
  const child=read(input,'failureDiagnostic');
  if(child&&child!==input){const projected=projectFailureDiagnostic(child,false);if(Object.keys(projected).length)safe.failureDiagnostic=projected;}
  Object.assign(safe,pickFlags(input,browserDiagnosticFlags));
  for(const key of browserBindingNumbers){const value=read(input,key);if(Number.isSafeInteger(value)&&value>=0)safe[key]=value;}
  return safe;
}
/** Host-authored metadata only; never inspect error prose or result bodies as proof. */
function projectFailureDiagnostic(input,allowChild){
  const safe={},code=browserCode(read(input,'code'));if(code)safe.code=code;
  Object.assign(safe,pickFlags(input,['actionDispatched','inputDispatched','hostHandlerEntered']));
  if(!code)return safe;
  Object.assign(safe,projectBrowserFailureFacts(input));
  if(code==='BROWSER_VALIDATION'){
    if(read(input,'stage')==='validation')safe.stage='validation';
    const validation=projectBrowserValidationDiagnostic(read(input,'validationDiagnostic'));if(validation)safe.validationDiagnostic=validation;
  }
  if(code==='BROWSER_REOBSERVE_REQUIRED'&&browserDiagnosticChoices.receiptState.includes(read(input,'receiptState')))safe.receiptState=read(input,'receiptState');
  if(code==='BROWSER_CAPTURE_TIMEOUT'&&browserDiagnosticChoices.captureStage.includes(read(input,'captureStage')))safe.captureStage=read(input,'captureStage');
  if(code==='BROWSER_CAPTURE_TIMEOUT'&&read(input,'pointerStage')==='pre-pointer-capture')safe.pointerStage='pre-pointer-capture';
  if(['BROWSER_REF_STALE','BROWSER_INPUT_DOCUMENT_CHANGED','BROWSER_TARGET_COVERED'].includes(code)&&read(input,'pointerStage')==='pre-pointer-identity')safe.pointerStage='pre-pointer-identity';
  if(['BROWSER_INPUT_FOCUS_CHANGED','BROWSER_INPUT_SELECTION_FAILED','BROWSER_FIELD_READ_ONLY','BROWSER_FIELD_DISABLED','BROWSER_FIELD_NOT_EDITABLE','BROWSER_VALIDATION'].includes(code)&&read(input,'keyboardStage')==='pre-key-input')safe.keyboardStage='pre-key-input';
  if(code.startsWith('BROWSER_')){
    const reference=projectReference(read(input,'browserReferenceDiagnostic'));
    if(reference){const {bindingReason,...facts}=reference;safe.browserReferenceDiagnostic={reason:bindingReason,...facts};}
  }
  if(code==='BROWSER_TARGET_COVERED'){const blocker=pickFlags(read(input,'blocker'),['modalPresent','viewportOverlay','outOfViewport']);if(Object.keys(blocker).length)safe.blocker=blocker;}
  if(allowChild&&credentialFailureCodes.has(code)){
    const child=read(input,'failureDiagnostic');
    if(child&&child!==input){const projected=projectFailureDiagnostic(child,false);if(Object.keys(projected).length)safe.failureDiagnostic=projected;}
  }
  return safe;
}
export const projectBrowserFailureDiagnostic=input=>projectFailureDiagnostic(input,true);
