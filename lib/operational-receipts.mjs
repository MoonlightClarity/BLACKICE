import {createHash} from 'node:crypto';

export function nativeReceiptOperationId(taskId, runId, nodeId, callId) {
  return 'native:' + createHash('sha256').update(JSON.stringify([taskId, runId, nodeId, callId])).digest('hex').slice(0, 40);
}

/** Independent native receipt extraction. This is a mapping, never a claim of success. */
const text = (value, max) => typeof value === 'string' && value.trim() && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);
const fail = () => Object.assign(new Error('Use an observed native POST receipt selector, exact status texts, and actual submitted form-field names. Caller evidence or outcome assertions are not accepted.'), { code: 'OPERATIONAL_RECEIPT_BINDING_INVALID', actionDispatched: false });
export const OPERATIONAL_RECEIPT_BINDING_SCHEMA = Object.freeze({type:'object',properties:{
  version:{type:'integer',const:1},format:{type:'string',const:'dom-text'},resourceKey:{type:'string',minLength:1,maxLength:2048},record:{type:'string',minLength:1,maxLength:512},
  confirmedValues:{type:'array',items:{type:'string',minLength:1,maxLength:200},maxItems:20,uniqueItems:true},absentValues:{type:'array',items:{type:'string',minLength:1,maxLength:200},maxItems:20,uniqueItems:true},
  history:{type:'boolean',const:false},outcomeFields:{type:'array',items:{type:'string',minLength:1,maxLength:256},minItems:1,maxItems:20,uniqueItems:true},
},required:['version','format','resourceKey','record','confirmedValues','history','outcomeFields'],additionalProperties:false});
export function normalizeOperationalReceiptBinding(value) {
  const allowed=['version','format','resourceKey','record','confirmedValues','absentValues','history','outcomeFields'];
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!allowed.includes(key))
    ||value.version!==1||value.format!=='dom-text'||value.history!==false||!text(value.resourceKey,2048)||!text(value.record,512))throw fail();
  const list=(items,max,min=0)=>{if(!Array.isArray(items)||items.length<min||items.length>20||items.some(item=>!text(item,max)))throw fail();const result=items.map(item=>item.trim().replace(/\s+/gu,' '));if(new Set(result).size!==result.length)throw fail();return result;};
  const confirmedValues=list(value.confirmedValues,200),absentValues=value.absentValues===undefined?[]:list(value.absentValues,200),outcomeFields=list(value.outcomeFields,256,1);
  if(!confirmedValues.length&&!absentValues.length||absentValues.some(item=>confirmedValues.includes(item)))throw fail();
  return {version:1,format:'dom-text',resourceKey:value.resourceKey.trim(),record:value.record.trim(),confirmedValues,...(value.absentValues===undefined?{}:{absentValues}),history:false,outcomeFields};
}
export const OPERATIONAL_EFFECT_TOOL = Object.freeze({type:'function',name:'relay_effects',description:"Inspect this worker's saved native effect receipts. list returns records; read uses operationId; reconcile uses operationId, tabId and an observed receiptBinding to read an owned document-POST response. It returns request/response facts and the supplied interpretation. It never submits or retries, and its text mapping alone does not settle an external outcome.",inputSchema:{type:'object',properties:{action:{type:'string',enum:['list','read','reconcile']},operationId:{type:'string',minLength:1,maxLength:120},tabId:{type:'string',minLength:1,maxLength:200},receiptBinding:OPERATIONAL_RECEIPT_BINDING_SCHEMA},required:['action'],additionalProperties:false}});
export const OPERATIONAL_EFFECT_INSTRUCTIONS = "\nNATIVE EFFECT RECEIPTS\nUse relay_effects list/read to inspect this worker's saved browser and file receipts. reconcile reads an owned native document-POST response using a receiptBinding built from its observed selector, status text and submitted field names. It never submits or repeats an action. The returned mapping records an interpretation of that response; it does not independently settle acceptance or absence. Inspect uncertain results through available reads and keep independent work moving.\n";
