import {createHash} from 'node:crypto';
import {validateBrowserActionArguments} from './browser-action-contract.mjs';

const present=value=>typeof value==='string'&&value.length>0;
const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'
 ?Object.fromEntries(Object.keys(value).sort().filter(key=>value[key]!==undefined).map(key=>[key,canonical(value[key])])):value;
const digest=(args,nodeId)=>createHash('sha256').update(JSON.stringify([nodeId||null,canonical(args)])).digest('hex');

// Resolve only metadata already bound to a returned, still-current observation.
// The caller chooses the target; a missing or mismatching token never borrows the
// newest state. Live tab identity is independently checked again at dispatch.
export function currentBrowserActionContext(args,current,tab){
 if(!args||!current?.receipt||current.inFlight||!tab||args.tabId!==tab.tabId||
    !present(current.documentId)||!present(current.url)||
    tab.documentId!==current.documentId||tab.url!==current.url||
    tab.protectedContent||tab.purpose==='chat-mode'||tab.loading||tab.navigationUnsettled||
    tab.suspended||tab.dormant||tab.crashed||tab.rendererFailure||tab.effectInFlight||tab.pendingInteraction)return null;
 for(const [key,value] of [['expectedUrl',current.url],['expectedDocumentId',current.documentId]])
  if(args[key]!==undefined&&args[key]!==value)return null;
 if(args.action==='type'&&args.url!==undefined&&args.url!==current.url)return null;
 if(args.observationReceipt!==undefined&&args.observationReceipt!==current.receipt)return null;
 if(args.observationMode!==undefined&&args.observationMode!=='observed')return null;
 return {browser:'relay',tabId:tab.tabId,expectedUrl:current.url,
  expectedDocumentId:current.documentId,observationReceipt:current.receipt};
}

export function resolveBrowserActionContext(args,current,tab){
 if(args?.action!=='type'||!present(args.observationReceipt))return args;
 const context=currentBrowserActionContext(args,current,tab);
 if(!context)return args;
 return {...args,
  ...(args.expectedUrl===undefined?{expectedUrl:context.expectedUrl}:{}),
  ...(args.expectedDocumentId===undefined?{expectedDocumentId:context.expectedDocumentId}:{})};
}

// The public correction contains only routing metadata. The complete corrected
// request is compared privately by digest so errors never repeat private text.
export function registerBrowserActionCorrection(args,current,tab,{code,callId,nodeId}={}){
 if(!['type','click','hover','scroll','press'].includes(args?.action)||
    !['BROWSER_VALIDATION','BROWSER_REOBSERVE_REQUIRED'].includes(code))return null;
 // Coordinate and key corrections may supply a missing receipt only for the
 // exact page the caller named. Refs already carry their own page binding.
 if(args.action!=='type'&&(args.ref!==undefined||!present(args.expectedUrl)||!present(args.expectedDocumentId)))return null;
 if(args.action==='scroll'&&((args.direction!==undefined&&!['up','down','left','right'].includes(args.direction))||
    (args.amount!==undefined&&!Number.isFinite(args.amount))))return null;
 const context=currentBrowserActionContext(args,current,tab);
 if(!context)return null;
 const corrected={...args,...context};
 try{validateBrowserActionArguments(corrected);}catch{return null;}
 if(args.expectedUrl===context.expectedUrl&&args.expectedDocumentId===context.expectedDocumentId&&
    args.observationReceipt===context.observationReceipt)return null;
 if(present(callId)&&callId.length<=200&&present(nodeId)){
  const key=digest(corrected,nodeId);
  const pending=current.correctedCalls||(current.correctedCalls=new Map());
  const ids=pending.get(key)||[];
  if(!ids.includes(callId))ids.push(callId);
  pending.set(key,ids.slice(-16));
  while(pending.size>16)pending.delete(pending.keys().next().value);
 }
 return {argumentPatch:context,retainFields:Object.keys(args).filter(key=>!Object.hasOwn(context,key)),
  observationReceiptPreserved:true,replayOriginal:false,
  hint:'Keep the original action and input arguments, merge argumentPatch, and submit once. The rejected call sent no input. The patch belongs to this observed page; use a new observation if the page changes.'};
}

export function correctedBrowserCallRecovery(args,current,tab,nodeId){
 if(!current?.correctedCalls||!currentBrowserActionContext(args,current,tab))return null;
 const ids=current.correctedCalls.get(digest(args,nodeId));
 return ids?.length?{version:1,matchBasis:'host-bound-corrected-call',recoveredCallIds:ids.slice(-16)}:null;
}
