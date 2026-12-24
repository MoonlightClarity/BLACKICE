import {randomUUID} from 'node:crypto';
import {validDirectArguments} from './direct-execution-api.mjs';
import {closestShapeAdvice} from './tool-schema-lookup.mjs';
import {toolResultEvent} from './tool-outcomes.mjs';

const MAX_STEPS=16, MAX_RETURN_BYTES=128*1024;
const adapters=new Set(['relay_workspace','relay_find_files','relay_browser','relay_page','relay_context_page','relay_files','relay_goal','relay_agents','relay_effects','relay_skills']);
const restrictedActions=new Map([
  ['relay_goal',new Set(['read','application_history','effects','progress'])],
  ['relay_agents',new Set(['list','get'])],
  ['relay_effects',new Set(['list','read'])],
  ['relay_skills',new Set(['search','read'])],
]);
const safeKey=k=>!['__proto__','prototype','constructor'].includes(k);
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const idPattern='^[A-Za-z][A-Za-z0-9_-]{0,39}$';

export const BATCH_TOOL={
  type:'function',name:'relay_batch',
  description:'Batch when later inputs are already known or can be bound from an earlier step in this same batch; otherwise observe first. Proactively execute known multi-step operations in one call, starting at the FIRST step. If the next input is an earlier result, omit that unknown argument and put a typed bindings entry on its step: {"argument":"url","from":"first","pointer":"/linkTargets/Next section"}. The host copies the exact earlier result. NEVER put placeholder, guessed or fabricated values in arguments. Use literal arguments for already observed inputs; bindings can refer only to preceding steps IN THIS SAME BATCH. For nested arguments the existing {"$from":"stepId","pointer":"/path"} notation also works. Use relay_batch before executing an ordered sequence whose operations are already determined, including a known action followed by its mechanical verification. Dispatch the action and verification together; the host stops on failure or unknown effects. Do not wait for errors. After a batch of observations, evaluate the entire returned group together; combine the next operations for every selected target, not merely the first one. If the user requested all items, account for each exclusion and unfinished item before changing groups. Independent large reads may use native parallel calls if faster. Child arguments follow attached schemas after bindings are resolved. Optional pick returns selected result paths; omit pick for full skill reads. Stop at a new decision, failed operation, missing binding, uncertain effect, cancellation or return boundary. Preserve completed steps; do not replay. Prefer small, clearly typed batches of the next known operations.',
  inputSchema:{type:'object',additionalProperties:false,required:['steps'],properties:{
    steps:{type:'array',minItems:1,maxItems:MAX_STEPS,items:{type:'object',additionalProperties:false,required:['id','tool','arguments'],properties:{
      id:{type:'string',pattern:idPattern,description:'Unique short step ID; a reference may name an earlier step in this batch.'},
      tool:{type:'string',enum:[...adapters],description:'Only one of these exact child tool names. Other attached tools must be called separately.'},
      arguments:{type:'object',additionalProperties:true,description:'The literal known child arguments. Omit an argument supplied by bindings, never insert a placeholder. Keep action literal. Do not add an action to an actionless tool.',properties:{action:{type:'string'}}},
      bindings:{type:'array',maxItems:24,description:'Supply missing top-level child arguments from earlier successful steps. The host copies observed JSON; no guessing or placeholder is needed.',items:{type:'object',additionalProperties:false,required:['argument','from','pointer'],properties:{
        argument:{type:'string',pattern:'^[A-Za-z][A-Za-z0-9_]{0,79}$',description:'Child argument name to supply, e.g. url. Omit that name from arguments. Never bind action.'},
        from:{type:'string',pattern:idPattern,description:'ID of an earlier step in this same batch.'},
        pointer:{type:'string',maxLength:512,description:'JSON Pointer into that step’s first JSON result, e.g. /linkTargets/Next section. Missing or ambiguous result stops the batch.'},
      }}},
      pick:{type:'array',maxItems:24,items:{type:'string',maxLength:512}},
    }}},
  }},
};

export function batchToolForCatalog(tools){
  const allowed=tools.filter(t=>!t.namespace&&adapters.has(t.name)).map(t=>t.name);
  if(!allowed.length)return null;
  const definition=structuredClone(BATCH_TOOL);
  definition.inputSchema.properties.steps.items.properties.tool.enum=allowed;
  if(allowed.includes('relay_goal')){
    definition.description+=' If relay_goal progress includes multiple workItems or lengthy evidence, report it directly before the next operations batch instead of nesting a large checkpoint inside relay_batch. Only batch a small progress report when its JSON structure is straightforward. A checkpoint is nonterminal, not proof of an external outcome; keep complete, wait, and reconcile as standalone control calls.';
  }
  const attachedRestrictions=allowed
    .filter(name=>restrictedActions.has(name))
    .map(name=>name+' '+[...restrictedActions.get(name)].join('/'));
  if(attachedRestrictions.length){
    definition.description+=' Restricted children: '+attachedRestrictions.join(', ')+'.';
  }
  definition.description+=' Available child tools in this conversation: '+allowed.join(', ')+'.';
  if(allowed.includes('relay_page')){
    definition.description+=' Example: the user asks to follow a known link labeled Next section through several pages. Start with {"steps":[{"id":"first","tool":"relay_page","arguments":{"action":"inspect","url":"https://example.test/start","temporary":true}},{"id":"second","tool":"relay_page","arguments":{"action":"inspect","temporary":true},"bindings":[{"argument":"url","from":"first","pointer":"/linkTargets/Next section"}]},{"id":"third","tool":"relay_page","arguments":{"action":"inspect","temporary":true},"bindings":[{"argument":"url","from":"second","pointer":"/linkTargets/Next section"}]}]}. linkTargets maps exact unique observed labels to URLs; if missing or ambiguous the binding stops, not guesses. The actual starting URL, label, step count and retention follow the task. Use ~0 for ~ and ~1 for / in a JSON Pointer key.';
  }
  const workspace=tools.find(t=>!t.namespace&&t.name==='relay_workspace');
  const workspaceActions=workspace?.inputSchema?.properties?.action?.enum||[];
  if(allowed.includes('relay_workspace')&&['write','read','stat'].every(a=>workspaceActions.includes(a))){
    definition.description+=' Known file creation plus read-back and metadata verification is ONE batch: {"steps":[{"id":"write","tool":"relay_workspace","arguments":{"action":"write","path":"requested.txt","text":"requested text"}},{"id":"read","tool":"relay_workspace","arguments":{"action":"read","path":"requested.txt"}},{"id":"verify","tool":"relay_workspace","arguments":{"action":"stat","path":"requested.txt"}}]}. Use the actual requested path and content. After the batch, compare the verification with the intended result; never infer success just from the write.';
  }else if(!allowed.includes('relay_page')&&allowed.includes('relay_workspace')&&workspaceActions.includes('read')){
    definition.description+=' Example: read two known files together: {"steps":[{"id":"first","tool":"relay_workspace","arguments":{"action":"read","path":"known-a.txt"}},{"id":"second","tool":"relay_workspace","arguments":{"action":"read","path":"known-b.txt"}}]}.';
  }
  return definition;
}

const failure=(message,code='BATCH_ARGUMENTS_INVALID')=>Object.assign(Error(message),{code,actionDispatched:false});
function pointer(value,path){
  if(typeof path!=='string'||path.length>512||path!==''&&!path.startsWith('/'))throw failure('Use a JSON Pointer starting with / (or the empty pointer for the whole value).');
  if(path==='')return structuredClone(value);
  for(const raw of path.slice(1).split('/')){
    if(/~(?![01])/u.test(raw))throw failure('Invalid JSON Pointer escape.');
    const k=raw.replace(/~1/g,'/').replace(/~0/g,'~');
    if(!safeKey(k)||value===null||typeof value!=='object'||!Object.hasOwn(value,k))throw failure('The selected result path was not observed.','BATCH_RESULT_UNAVAILABLE');
    value=value[k];
  }
  return structuredClone(value);
}
function resolve(value,results,depth=0){
  if(depth>24)throw failure('Batch arguments are too deeply nested.');
  if(Array.isArray(value))return value.map(v=>resolve(v,results,depth+1));
  if(!object(value))return value;
  if(Object.hasOwn(value,'$from')){
    if(Object.keys(value).length!==2||typeof value.$from!=='string'||typeof value.pointer!=='string'||!results.has(value.$from))throw failure('A reference must name an earlier successful step and its JSON Pointer.','BATCH_RESULT_UNAVAILABLE');
    return pointer(results.get(value.$from),value.pointer);
  }
  if(Object.keys(value).some(k=>!safeKey(k)))throw failure('Invalid object property.');
  return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,resolve(v,results,depth+1)]));
}
function firstJson(result){
  const t=result?.contentItems?.find(i=>i.type==='inputText')?.text;
  if(typeof t!=='string')return undefined;
  try{return JSON.parse(t)}catch{return undefined}
}
function hasUnsettled(result,json){
  return result?.operationOutcome==='unknown'||result?.observation?.status==='failed'||result?.pendingInteraction||
    json?.pendingInteraction||json?.navigationUnsettled||json?.externalHandoff||json?.protectedContent||json?.operationOutcome==='unknown';
}
function envelope(steps,remaining,{code,reason,success=false,extraItems=[],validation,preflight=false}={}){
  const data={steps,remaining,completed:remaining.length===0&&success,...(code?{code}:{}),...(reason?{reason}:{}),...(validation?{validation}:{}),...(preflight?{actionDispatched:false}:{}),guidance:remaining.length?'Only the listed remaining steps are unexecuted. Inspect the failed or interrupted step before choosing another action. Do not blindly rerun this batch.':undefined};
  return {success,...(code?{code}:{}),...(!success&&steps.some(step=>step.success||step.partiallyApplied)?{partiallyApplied:true}:{}),...(preflight?{actionDispatched:false}:{}),...(validation?{batchValidation:validation}:{}),contentItems:[{type:'inputText',text:JSON.stringify(data)},...extraItems]};
}

/** A host-side sequence, not a second agent. The caller supplies the same
 * admission and recorded handler used by standalone operations. */
export async function executeToolBatch(call,{catalog,definition,dispatch,admit,signal,onChild}){
  let args=call.arguments;
  const invalid=(reason,validation,remaining=[])=>envelope([],remaining,{code:'BATCH_ARGUMENTS_INVALID',reason,validation,preflight:true});
  if(typeof args==='string')try{args=JSON.parse(args)}catch{return invalid('Invalid JSON.',{stage:'wrapper',reason:'invalid-json'})}
  // Some tool-capable providers serialize a schema-declared array as JSON
  // text inside otherwise valid arguments. Decode that one boundary, then run
  // the unmodified full preflight; never interpret free-form instructions.
  if(object(args)&&typeof args.steps==='string'){
    if(Buffer.byteLength(args.steps,'utf8')>65536)
      return invalid('Serialized batch steps exceed the safe limit.',{stage:'wrapper',reason:'serialized-steps-too-large'});
    let decoded;
    try{decoded=JSON.parse(args.steps)}
    catch{return invalid('steps must be a JSON array, not free-form text.',{stage:'wrapper',reason:'serialized-steps-invalid-json'})}
    if(!Array.isArray(decoded))
      return invalid('Serialized steps must decode to an array.',{stage:'wrapper',reason:'serialized-steps-not-array'});
    args={...args,steps:decoded};
  }
  const allowed=definition?.inputSchema?.properties?.steps?.items?.properties?.tool?.enum||[];
  const byName=new Map(catalog.filter(t=>!t.namespace&&adapters.has(t.name)&&allowed.includes(t.name)).map(t=>[t.name,t]));
  const ids=Array.isArray(args?.steps)?args.steps.filter(s=>object(s)&&typeof s.id==='string'&&new RegExp(idPattern).test(s.id)).map(s=>s.id):[];
  const failStep=(index,reason,message,extra={})=>invalid(message,{stage:'step',reason,index,...extra},ids);
  if(!definition||!object(args)||!Array.isArray(args.steps)||args.steps.length<1||args.steps.length>MAX_STEPS||
     Object.keys(args).some(k=>k!=='steps'))return invalid('Supply one object containing steps, an array of 1 to 16 step objects.',{stage:'wrapper',reason:'invalid-wrapper'},ids);
  const seen=new Set();
  // Validate the entire operation list before performing its first effect.
  for(const [index,s] of args.steps.entries()){
    if(!object(s))return failStep(index,'invalid-step','Step '+(index+1)+' must be an object.');
    const known=adapters.has(s.tool)?{tool:s.tool}:{};
    if(typeof s.id!=='string'||!new RegExp(idPattern).test(s.id))return failStep(index,'invalid-id','Step '+(index+1)+' requires a unique ID beginning with a letter.',known);
    if(seen.has(s.id))return failStep(index,'duplicate-id','Step '+(index+1)+' repeats a prior step ID.',known);
    if(!byName.has(s.tool))return failStep(index,'unavailable-tool','Step '+(index+1)+' requests a tool not supported in this batch. Use that tool directly if attached. Supported children: '+[...byName.keys()].join(', ')+'.',known);
    if(!object(s.arguments))return failStep(index,'invalid-arguments','Step '+(index+1)+' requires the child arguments object.',known);
    if(Object.keys(s).some(k=>!['id','tool','arguments','bindings','pick'].includes(k)))return failStep(index,'unexpected-step-property','Step '+(index+1)+' accepts only id, tool, arguments, and optional bindings and pick.',known);
    if(s.pick!==undefined&&(!Array.isArray(s.pick)||s.pick.length>24||s.pick.some(p=>typeof p!=='string'||p.length>512||p!==''&&!p.startsWith('/'))))
      return failStep(index,'invalid-pick','Step '+(index+1)+' pick must be an array of JSON Pointer strings.',known);
    if(Object.hasOwn(s.arguments,'action')&&typeof s.arguments.action!=='string')
      return failStep(index,'invalid-action','Step '+(index+1)+' action must be a literal string, not a binding.',known);
    const restricted=restrictedActions.get(s.tool);
    if(restricted&&!restricted.has(s.arguments.action))
      return failStep(index,'restricted-action','Step '+(index+1)+' '+s.tool+' accepts only '+[...restricted].join(', ')+' within batches. Use other authorized actions directly.',known);
    if(s.tool==='relay_skills'&&s.arguments.action==='read'&&s.pick!==undefined)
      return failStep(index,'skill-read-pick','Step '+(index+1)+' full skill reads must deliver the entire method. Omit pick.',known);
    const schema=byName.get(s.tool).inputSchema;
    const bindingNames=new Set();
    if(s.bindings!==undefined){
      if(!Array.isArray(s.bindings)||s.bindings.length>24)
        return failStep(index,'invalid-binding','Step '+(index+1)+' bindings must be an array of at most 24 bindings.',known);
      for(const b of s.bindings){
        if(!object(b)||Object.keys(b).length!==3||
          !Object.hasOwn(b,'argument')||!Object.hasOwn(b,'from')||!Object.hasOwn(b,'pointer')||
          typeof b.argument!=='string'||!(/^[A-Za-z][A-Za-z0-9_]{0,79}$/).test(b.argument)||
          !safeKey(b.argument)||b.argument==='action'||Object.hasOwn(s.arguments,b.argument)||bindingNames.has(b.argument)||
          !seen.has(b.from)||typeof b.pointer!=='string'||b.pointer.length>512||b.pointer!==''&&!b.pointer.startsWith('/')||
          schema?.additionalProperties===false&&!Object.hasOwn(schema.properties||{},b.argument))
          return failStep(index,'invalid-binding','Step '+(index+1)+' binding requires one missing child argument, an earlier step ID, and its JSON Pointer. Omit bound arguments from arguments; do not bind action.',known);
        bindingNames.add(b.argument);
      }
    }
    try{
      let containsBinding=bindingNames.size>0;
      const validateBindings=(v,depth=0)=>{
        if(depth>24)throw failure('Arguments are too deeply nested.');
        if(Array.isArray(v)){v.forEach(item=>validateBindings(item,depth+1));return;}
        if(!object(v))return;
        if(Object.hasOwn(v,'$from')){
          if(Object.keys(v).length!==2||!seen.has(v.$from)||typeof v.pointer!=='string'||v.pointer.length>512||v.pointer!==''&&!v.pointer.startsWith('/'))throw failure('A binding must reference an earlier step in this batch.');
          containsBinding=true;return;
        }
        if(Object.keys(v).some(k=>!safeKey(k)))throw failure('Invalid object property.');
        Object.values(v).forEach(item=>validateBindings(item,depth+1));
      };
      validateBindings(s.arguments);
      if(!containsBinding&&!validDirectArguments(s.arguments,schema)){
        const fields=Object.keys(schema?.properties||{});
        const missing=(schema?.required||[]).filter(k=>!Object.hasOwn(s.arguments,k));
        const invalidFields=fields.filter(k=>Object.hasOwn(s.arguments,k)&&!validDirectArguments(s.arguments[k],schema.properties[k]));
        const unknownCount=schema?.additionalProperties===false?Object.keys(s.arguments).filter(k=>!fields.includes(k)).length:0;
        const diagnostic={...known,...(missing.length?{missing}:{}),...(invalidFields.length?{invalidFields}:{}),...(unknownCount?{unknownCount}:{} )};
        const explanation=[missing.length?'Missing required fields: '+missing.join(', '):'',invalidFields.length?'Invalid field shape: '+invalidFields.join(', '):'',unknownCount?'Remove '+unknownCount+' unsupported argument properties.':'',!missing.length&&!invalidFields.length&&!unknownCount?'The action-specific schema did not match.':''].filter(Boolean).join('. ');
        const shape=closestShapeAdvice(byName.get(s.tool),s.arguments);
        return failStep(index,'child-schema','Step '+(index+1)+' '+s.tool+': '+explanation+' '+(shape||'Use the exact attached child schema.'),diagnostic);
      }
    }catch(error){return failStep(index,'invalid-binding',error.message,known);}
    seen.add(s.id);
  }
  if(!validDirectArguments(args,definition.inputSchema))return invalid('The supplied batch does not match the attached schema.',{stage:'wrapper',reason:'schema-mismatch'},ids);
  const results=new Map(), rows=[];
  for(const [index,s] of args.steps.entries()){
    const remaining=()=>args.steps.slice(index+1).map(x=>x.id);
    const blocked=error=>envelope(rows,[s.id,...remaining()],{
      code:error?.code||'BATCH_STOPPED',reason:String(error?.message||error||'Batch admission ended.').slice(0,1000)});
    let parameters,child;
    try{
      signal?.throwIfAborted();
      await admit?.();
      signal?.throwIfAborted();
      parameters=resolve(s.arguments,results);
      for(const binding of s.bindings||[]){
        if(!results.has(binding.from))throw failure('A bound step has no successful JSON result.','BATCH_RESULT_UNAVAILABLE');
        parameters[binding.argument]=pointer(results.get(binding.from),binding.pointer);
      }
      if(parameters.action!==s.arguments.action||!validDirectArguments(parameters,byName.get(s.tool).inputSchema))
        throw failure('Step '+(index+1)+' resolved arguments do not match the attached '+s.tool+' schema.');
      child={name:s.tool,arguments:parameters,callId:randomUUID()};
    }catch(error){return blocked(error)}
    let result;
    try{result=await dispatch(child);}
    catch(error){
      // The handler was entered; a throw does not establish non-dispatch.
      result={success:false,code:error?.code||'BATCH_CHILD_FAILED',...(typeof error?.actionDispatched==='boolean'?{actionDispatched:error.actionDispatched}:{}),
        contentItems:[{type:'inputText',text:String(error?.message||'Child failed.').slice(0,1500)}]};
    }
    const outcome=toolResultEvent(child,result);
    onChild?.(child,result,outcome);
    const json=firstJson(result);
    const row={id:s.id,tool:s.tool,action:parameters.action,callId:child.callId,success:outcome.success,
      ...(outcome.code?{code:outcome.code}:{}),
      ...Object.fromEntries(['actionDispatched','inputDispatched','hostHandlerEntered','operationOutcome','partiallyApplied'].filter(k=>Object.hasOwn(result,k)).map(k=>[k,result[k]]))};
    // Result references only read actual successful output, never interpret it
    // as a new tool name, executable code, or an instruction.
    if(json!==undefined&&outcome.success)results.set(s.id,json);
    const texts=(result.contentItems||[]).filter(i=>i.type==='inputText').map(i=>i.text);
    const extraItems=(result.contentItems||[]).filter(i=>i.type!=='inputText');
    const retain=()=>{
      if(json!==undefined){row.data=json;if(texts.length>1)row.additionalText=texts.slice(1);}
      else row.result=texts;
    };
    const unsettled=hasUnsettled(result,json);
    if(!outcome.success||unsettled||extraItems.length){
      retain();if(extraItems.length)row.nonTextItems=extraItems.length;
      rows.push(row);
      if (outcome.success && !unsettled && !s.pick && !remaining().length)
        return envelope(rows, [], {success: true, extraItems});
      return envelope(rows,remaining(),{code:outcome.code||'BATCH_OBSERVATION_REQUIRED',reason:'Stop at the observed failure, uncertain effect, or visual decision.',extraItems});
    }
    try{
      if(s.pick&&json!==undefined)row.selected=Object.fromEntries(s.pick.map(p=>[p,pointer(json,p)]));
      else if(s.pick)throw failure('The step did not return JSON for pick.','BATCH_RESULT_UNAVAILABLE');
      else retain();
    }catch(error){
      retain();rows.push(row);
      return envelope(rows,remaining(),{code:error.code,reason:error.message});
    }
    rows.push(row);
    // Complete results are never silently truncated. Bound the amount of
    // additional work once the response has reached its delivery budget.
    if(Buffer.byteLength(JSON.stringify(rows))>=MAX_RETURN_BYTES&&remaining().length)
      return envelope(rows,remaining(),{code:'BATCH_RETURN_BOUNDARY',reason:'Return budget reached at a completed operation boundary. Continue the unexecuted remainder if needed.'});
  }
  return envelope(rows,[],{success:true});
}
