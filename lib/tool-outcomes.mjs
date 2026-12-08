import {createHash} from 'node:crypto';
import {readWorkspaceCommandOutcome} from './workspace-command-outcome.mjs';
import {projectBrowserReferenceDiagnostic,projectBrowserFailureDiagnostic} from './browser-reference-diagnostic.mjs';
import {failureRequestShape,failureMechanicalArguments,projectFailureEvidence,projectContextFailureDiagnostic,projectBrowserRecovery} from '../public/next/chat/tool-failure.mjs';
export {projectContextFailureDiagnostic};
const brief=value=>String(value??'').replace(/\s+/g,' ').trim().slice(0,1200);
const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
const taskWrites=new Set(['plan','step','checkpoint','artifact','edit']);
// Only explicit host result metadata can prove dispatch or handler entry.
// These independent booleans must never be inferred from returned text.
function hostResultFlags(result){
 const flags={};
 for(const key of ['actionDispatched','inputDispatched','hostHandlerEntered'])if(Object.hasOwn(result,key)&&typeof result[key]==='boolean')flags[key]=result[key];
 return flags;
}
// A revision conflict confirms that this attempted write was not applied. Its
// retry can recover the same mutation after a fresh read without changing the
// exact operation identity used for every other outcome. Keep all target and
// payload fields, including any nested revision data, in this separate digest.
function taskConflictKey(tool,args){
 if(tool!=='relay_task'||!args||typeof args!=='object'||Array.isArray(args)||!taskWrites.has(args.action)||!Number.isSafeInteger(args.expectedRevision)||args.expectedRevision<1)return undefined;
 const {expectedRevision,...mutation}=args;
 return createHash('sha256').update(JSON.stringify(['TASK_STATE_CONFLICT',tool,canonical(mutation)])).digest('hex');
}
// A completed input and its failed follow-up inspection are independent facts.
// Only the browser adapter envelope supplies this diagnostic; page JSON cannot.
export function projectBrowserObservationOutcome(tool,result){
 if(tool!=='relay_browser'||!Object.hasOwn(result,'observation'))return null;
 const value=result.observation;
 if(!value||typeof value!=='object'||Array.isArray(value)||value.status!=='failed'||value.stage!=='post-action')return null;
 return {status:'failed',stage:'post-action',
  ...(typeof value.code==='string'&&/^[A-Z][A-Z0-9_]{0,119}$/.test(value.code)?{code:value.code}:{})};
}
/** Emit a bounded, explicit receipt for both successful calls and returned failures. */
export function toolResultEvent(call={},result={},redact=value=>value){
 let args=call.arguments,invalidJson=false;
 try{if(typeof args==='string')args=JSON.parse(args);}catch{invalidJson=true;}
 const tool=brief(call.name||call.tool||'Unknown tool').slice(0,160),action=brief(args?.action||'call').slice(0,100),integration=brief(args?.name||'').slice(0,160),connectionId=brief(args?.connectionId||'').slice(0,160);
 const operationKey=createHash('sha256').update(JSON.stringify([tool,canonical(args??null)])).digest('hex');
 // Operational content and appended Planning metadata are independent blocks.
 // Joining their JSON strings can hide a real nonzero exitCode/ok:false result.
 const texts=(result.contentItems||[]).filter(item=>item.type==='inputText').map(item=>item.text||'').filter((text,index)=>{
  if(index===0)return true;try{return !['planning.execution','planning.execution-warning','planning.awareness'].includes(JSON.parse(text)?.type);}catch{return true;}
 });
 let message=texts.join('\n')||result.message||'';
 const details=(texts.length?texts:[message]).flatMap(text=>{try{const value=JSON.parse(text);return value&&typeof value==='object'?[value]:[];}catch{return[];}});
 const detail=details.find(value=>value.success===false||value.isError===true||value.ok===false||Number.isInteger(value.exitCode)&&value.exitCode!==0)||details[0];
 const failed=result.isError===true||result.ok===false||result.success!==true||detail?.success===false||detail?.isError===true||detail?.ok===false||Number.isInteger(detail?.exitCode)&&detail.exitCode!==0;
 const commandExecution=readWorkspaceCommandOutcome(call,result);
 const reportedCode=detail?.code||detail?.error?.code;
 const code=failed?brief(result.code||reportedCode||'TOOL_FAILED').slice(0,100):undefined;
 const diagnostic = failed && ['relay_browser','relay_credentials'].includes(tool) ? projectBrowserFailureDiagnostic({...result,code}) : {};
  const browserEvidence = tool==='relay_browser' && failed ? {
  ...projectBrowserReferenceDiagnostic(diagnostic.browserReferenceDiagnostic),
  pointerStage:diagnostic.pointerStage,
  keyboardStage:diagnostic.keyboardStage||detail?.keyboardStage,
  ...(code==='BROWSER_CAPTURE_TIMEOUT'?{captureStage:diagnostic.captureStage}:{}),
  ...(code==='BROWSER_REOBSERVE_REQUIRED'?{receiptState:detail?.receiptState}:{}),
  ...(code==='BROWSER_TARGET_COVERED'?{modalPresent:(diagnostic.blocker||detail?.blocker)?.modalPresent,
    viewportOverlay:(diagnostic.blocker||detail?.blocker)?.viewportOverlay,outOfViewport:(diagnostic.blocker||detail?.blocker)?.outOfViewport}:{}),
 } : {};
 const evidence = failed ? projectFailureEvidence({
  ...failureRequestShape(call.arguments,args,invalidJson), ...failureMechanicalArguments(tool,args), ...browserEvidence,
   failureArchive:result.failureArchive,
   ...(tool==='relay_page'&&code==='PAGE_ARGUMENTS_INVALID'?{pageArgumentProblems:result.pageArgumentProblems}:{}),
   ...(tool==='relay_batch'&&code==='BATCH_ARGUMENTS_INVALID'?{batchValidation:result.batchValidation}:{}),
  ...diagnostic,
  ...(tool==='relay_context_page'?projectContextFailureDiagnostic({...result,code}):{}),
  codeSource:result.code?'adapter':reportedCode?'result':'unavailable',
  hostHandlerEntered:result.hostHandlerEntered,
  ...(tool==='relay_credentials'&&code==='BROWSER_CREDENTIAL_VALIDATION'?{invalidFields:detail?.fields}:{}),
  ...(commandExecution?{commandStatus:commandExecution.status,commandSignal:commandExecution.signal,
    ...(action==='run_js'&&typeof detail?.stderr==='string'?{
      commandError:detail.stderr.match(/^\s*(SyntaxError|TypeError|ReferenceError|RangeError|URIError|AggregateError):/m)?.[1]}:{})}:{}),
 }) : null;
 const recoveryKey=!failed||code==='TASK_STATE_CONFLICT'?taskConflictKey(tool,args):undefined;
 const browserRecovery=!failed&&tool==='relay_browser'&&Object.hasOwn(result,'browserRecovery')?projectBrowserRecovery(result.browserRecovery):null;
 const observation=projectBrowserObservationOutcome(tool,result);
 message=failed?typeof detail?.error==='string'?detail.error:detail?.error?.message||detail?.message||(Number.isInteger(detail?.exitCode)?`Command exited with code ${detail.exitCode}.`:message)||'The tool did not complete.':'Tool completed.';
 return{type:'tool.result',tool,action,operationKey,...(recoveryKey?{recoveryKey}:{}),...(browserRecovery?{browserRecovery}:{}),...(observation?{observation}:{}),...(integration?{integration}:{}),...(connectionId?{connectionId}:{}),...(call.callId?{callId:brief(call.callId).slice(0,160)}:{}),success:!failed,...hostResultFlags(result),...(commandExecution?{commandExecution}:{}),status:failed?'failed':'completed',...(failed?{outcome:'failure',message:brief(redact(String(message))),code,evidence}:{})};
}
/** Native Codex actions do not pass through the Relay dynamic-tool handler. */
export function nativeToolResultEvent(item={}){
 if(!['commandExecution','fileChange','mcpToolCall'].includes(item.type))return null;
 const failed=['failed','declined','rejected'].includes(item.status)||Boolean(item.error)||item.result?.isError===true||Number.isInteger(item.exitCode)&&item.exitCode!==0;
 const message=item.error?.message||item.error||item.result?.error?.message||(Number.isInteger(item.exitCode)&&item.exitCode!==0?`Command exited with code ${item.exitCode}.`:failed?'The native tool did not complete.':undefined);
 const nativeExit = item.type==='commandExecution'&&Number.isSafeInteger(item.exitCode)?item.exitCode:null;
 const args={action:item.tool||item.type};
 for(const key of ['command','changes','arguments'])if(item[key]!==undefined)args[key]=item[key];
 const event = toolResultEvent({name:item.type==='commandExecution'?'Codex command':item.type==='fileChange'?'Codex file edit':`MCP ${item.server||''}`.trim(),callId:item.id,arguments:args}, {
   success:!failed,code:item.error?.code||item.result?.error?.code||(nativeExit ? 'CODEX_COMMAND_EXIT_NONZERO' : undefined),
   ...(message?{message:String(message)}:{}),
 });
 if (failed&&nativeExit!==null) {
   event.nativeExitCode=nativeExit;
   event.evidence=projectFailureEvidence({...event.evidence,commandStatus:'exited'});
 }
 return event;
}
