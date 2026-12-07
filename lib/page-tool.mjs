import {validDirectArguments} from './direct-execution-api.mjs';
import {executeBrowserForm, formFieldsSchema} from './browser-form-execution.mjs';
import {inspectBrowserPage} from './browser-page-inspection.mjs';

const identity = {
  tabId: {type:'string',minLength:1,maxLength:200},
  expectedUrl: {type:'string',minLength:1,maxLength:20000},
  expectedDocumentId: {type:'string',minLength:1,maxLength:200},
};
const inspect = {
  type:'object',additionalProperties:false,required:['action'],
  properties:{
    action:{const:'inspect'},...identity,
    url:{type:'string',minLength:1,maxLength:20000},
    start:{type:'integer',minimum:0},
    inspectionRevision:{type:'string',pattern:'^[a-f0-9]{64}$'},
  },
  anyOf:[{required:['tabId']},{required:['url']}],
};
const form = {
  type:'object',additionalProperties:false,required:['action','tabId','expectedUrl','expectedDocumentId','fields'],
  properties:{
    action:{const:'form'},...identity,fields:formFieldsSchema,
    submitRef:{type:'string',minLength:1,maxLength:300},
  },
  anyOf:[{required:['submitRef']},{properties:{fields:{type:'array',minItems:1,items:{}}}}],
};
export const PAGE_TOOL = {
  type:'function',name:'relay_page',
  description:'Start browser listings and forms here. Call inspect directly with the known URL to open or reuse the page and read its results and field refs together. An existing tabId also works. For a long page, use the returned continuation. With form, send all known answers together using the returned tabId, expectedUrl, expectedDocumentId and field refs. Each field sets text, option, checked state or upload paths. On editable comboboxes text verifies typing. Use option to commit a suggestion. Include submitRef only for an intended submission. When a completed form only needs submission, send fields:[] and its current submitRef. Read the per-field outcomes and resume at the first unresolved decision.',
  inputSchema:{type:'object',required:['action'],additionalProperties:false,
    properties:{...inspect.properties,...form.properties,action:{type:'string',enum:['inspect','form']}},
    oneOf:[inspect,form]},
};
export const READ_ONLY_PAGE_TOOL = {...PAGE_TOOL,
  description:'Inspect a whole contained browser page by observed URL or current tabId. Returns the page, destinations and visible controls together, with a continuation for long pages.',
  inputSchema:{...inspect,properties:{...inspect.properties,action:{type:'string',enum:['inspect']}}},
};

export function pageToolDenial(message,code='PAGE_ARGUMENTS_INVALID') {
  return {success:false,code,actionDispatched:false,contentItems:[{type:'inputText',text:message}]};
}

export async function executePageTool(call, definition, context) {
  let args = call.arguments;
  if (typeof args === 'string') {
    try { args = JSON.parse(args); } catch { return pageToolDenial('Supply an object matching the page operation.'); }
  }
  if (!validDirectArguments(args,definition.inputSchema))
    return pageToolDenial('Use the attached page schema for inspect or form. No browser operation was dispatched.');
  context.signal?.throwIfAborted();
  return args.action === 'form' ? executeBrowserForm(args,context) : inspectBrowserPage(args,context);
}
