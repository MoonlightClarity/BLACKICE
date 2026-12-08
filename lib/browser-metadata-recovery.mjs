import {randomUUID} from 'node:crypto';
import {validateBrowserActionArguments} from './browser-action-contract.mjs';

const actions=new Set(['type','click','hover','scroll','press']);
const keys=['browser','tabId','expectedUrl','expectedDocumentId','observationReceipt'];
const string=v=>typeof v==='string'&&v.length>0;
const argsOf=call=>{try{return typeof call.arguments==='string'?JSON.parse(call.arguments):call.arguments}catch{return null}};

// Only operations for which the host already has an exact correction contract.
// Do not borrow a receipt for an old ref, a changed document, or a wrong tab.
export function canResolveBrowserMetadata(call){
  const a=argsOf(call);
  return !call.namespace&&call.name==='relay_browser'&&a&&actions.has(a.action)&&
    (a.browser===undefined||a.browser==='relay')&&string(a.tabId)&&
    (a.action==='type'||a.ref===undefined&&string(a.expectedUrl)&&string(a.expectedDocumentId))&&
    keys.some(k=>!string(a[k]));
}
export function correctedBrowserArguments(call,result){
  if(!canResolveBrowserMetadata(call)||result?.success!==false||
    !['BROWSER_VALIDATION','BROWSER_REOBSERVE_REQUIRED'].includes(result.code)||
    result.actionDispatched!==false||result.inputDispatched!==false)return null;
  let detail;try{detail=JSON.parse(result.contentItems?.[0]?.text)}catch{return null}
  const a=argsOf(call),recovery=detail?.recovery,patch=recovery?.argumentPatch;
  if(detail?.code!==result.code||detail.actionDispatched!==false||detail.inputDispatched!==false||
    recovery?.observationReceiptPreserved!==true||recovery.replayOriginal!==false||
    !patch||patch.browser!=='relay'||patch.tabId!==a.tabId||
    Object.keys(patch).some(k=>!keys.includes(k))||
    !keys.every(k=>string(patch[k])&&(a[k]===undefined||a[k]===patch[k]))||
    !keys.some(k=>a[k]!==patch[k]))return null;
  const corrected={...a,...patch};
  try{validateBrowserActionArguments(corrected)}catch{return null}
  return corrected;
}

/** An exact, host-proven metadata correction is a suboperation of the
 * requested action, not a new model decision. Preserve both attempt receipts.
 * The normal handler independently validates the current observation again. */
export async function executeBrowserMetadataRecovery(call,{dispatch,signal,admit,onAttempt}){
  if(!canResolveBrowserMetadata(call))return dispatch(call);
  const original={...call,callId:randomUUID()};
  const first=await dispatch(original);
  onAttempt?.(original,first);
  const corrected=correctedBrowserArguments(original,first);
  if(!corrected)return first;
  try{signal?.throwIfAborted();await admit?.();signal?.throwIfAborted();}
  catch{return first}
  const next={...original,callId:randomUUID(),arguments:corrected};
  const result=await dispatch(next);
  onAttempt?.(next,result);
  // The child receipt carries the correction linkage. The provider's outer
  // result describes the composite operation without duplicating that receipt.
  const {browserRecovery,...outer}=result;
  return {...outer,automaticRecovery:{code:first.code,attemptCallId:original.callId,correctedCallId:next.callId},
    contentItems:[...(result.contentItems||[]),{type:'inputText',
      text:'Automatic host recovery: '+first.code+' refused the original input before dispatch; the exact observation metadata was corrected once. The preceding result is the corrected operation outcome. Both attempts are recorded.'}]};
}
