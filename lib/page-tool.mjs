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
    temporary:{type:'boolean',description:'A page newly opened by this call is closed once fully observed unless it holds a form to fill in. Set false to keep it open. Existing tabs and partially observed pages are always kept.'},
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
  description:'Use for single-page inspection and compound form input; for a predictable multi-page sequence, use these inspections as children of relay_batch when attached. Call inspect directly with the known URL to open or reuse the page and read its results and field refs together. An existing tabId also works. Small complete observations expose linkTargets: exact unique observed link labels mapped to URLs, suitable for dependent batch bindings. For discovery-only URLs where no live controls are needed, a page this call opens is closed once fully read unless it holds a form to fill in; set temporary:false to keep it open for clicking or later work. The text and link destinations stay in the result. Existing and unfinished pages are preserved. For a long page, use the returned continuation. With form, send all known answers together using the returned tabId, expectedUrl, expectedDocumentId and field refs. Each field sets text, option, checked state or upload paths. On editable comboboxes text verifies typing. Use option to commit a suggestion. Include submitRef only for an intended submission. When a completed form only needs submission, send fields:[] and its current submitRef. Read the per-field outcomes and resume at the first unresolved decision.',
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

// Bounded structural diagnostics. Never echo field values, arbitrary keys,
// refs, applicant data, or URLs into a failure message.
export function pageArgumentProblems(args) {
  const problems=[];
  const add=(field,reason,index)=>{if(problems.length<12)problems.push({field,reason,...(index===undefined?{}:{index})});};
  const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
  if(!object(args)){add('arguments','expected-object');return problems;}
  if(args.action!=='form'&&args.action!=='inspect'){add('action','unsupported-action');return problems;}
  const isForm=args.action==='form';
  const schema=isForm?form:inspect;
  for(const key of schema.required||[])if(!Object.hasOwn(args,key))add(key,'missing');
  for(const key of Object.keys(schema.properties))if(Object.hasOwn(args,key)&&key!=='fields'&&!validDirectArguments(args[key],schema.properties[key]))add(key,'invalid-type-or-length');
  if(Object.keys(args).some(k=>!Object.hasOwn(schema.properties,k)))add('arguments','unexpected-property');
  if(!isForm){
    if(!args.tabId&&!args.url)add('arguments','tab-or-url-required');
    return problems;
  }
  if(!Object.hasOwn(args,'fields'))return problems;
  if(!Array.isArray(args.fields)){add('fields','expected-array');return problems;}
  if(args.fields.length>50)add('fields','too-many-fields');
  if(!args.fields.length&&!args.submitRef)add('fields','empty-without-submit');
  const seen=new Set(), fieldSchema=formFieldsSchema.items.properties;
  for(const [index,field] of args.fields.slice(0,50).entries()){
    if(!object(field)){add('fields','expected-field-object',index);continue;}
    if(!validDirectArguments(field.ref,fieldSchema.ref))add('ref','missing-or-invalid-ref',index);
    else if(seen.has(field.ref)||field.ref===args.submitRef)add('ref','duplicate-or-submit-ref',index);
    seen.add(field.ref);
    const answers=['text','option','checked','paths'].filter(key=>Object.hasOwn(field,key));
    if(answers.length!==1)add('fields','exactly-one-answer-key',index);
    for(const key of answers)if(!validDirectArguments(field[key],fieldSchema[key]))add(key,'invalid-type-or-length',index);
    if(Object.keys(field).some(k=>!Object.hasOwn(fieldSchema,k)))add('fields','unexpected-property',index);
  }
  return problems;
}

export async function executePageTool(call, definition, context) {
  let args = call.arguments;
  if (typeof args === 'string') {
    try { args = JSON.parse(args); } catch { return pageToolDenial('Supply an object matching the page operation.'); }
  }
  if (!validDirectArguments(args,definition.inputSchema)) {
    const problems=pageArgumentProblems(args);
    if(!problems.length)problems.push({field:'arguments',reason:'not-in-attached-schema'});
    return {success:false,code:'PAGE_ARGUMENTS_INVALID',actionDispatched:false,
      pageArgumentProblems:problems,contentItems:[{type:'inputText',text:JSON.stringify({
        code:'PAGE_ARGUMENTS_INVALID',message:'No browser operation was dispatched. Correct the listed argument shapes and keep the same intended answers.',
        problems,expectedField:'{"ref":"OBSERVED_REF","text":"YOUR_ANSWER"} (or one option, checked, paths key instead of text)'
      })}]};
  }
  context.signal?.throwIfAborted();
  return args.action === 'form' ? executeBrowserForm(args,context) : inspectBrowserPage(args,{...context,formAvailable:definition.inputSchema.properties.action.enum.includes('form')});
}
