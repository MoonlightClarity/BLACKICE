import { aggregateTokenUsage } from '../public/token-usage.mjs';
import { planningReceiptEvidence, unresolvedPlanningEffect } from './chat-planning-receipts.mjs';

/**
 * Explicit Chat Planning pass. The host supplies the currently admitted task,
 * an inline module runner, and Directory's canonical read/compare-and-commit.
 * This adapter stores no plan, changes no action state, and dispatches no work.
 */
export const CHAT_PLANNING_MODULES = Object.freeze([
  Object.freeze({ id: 'builtin-decomposition', title: 'Task decomposition', artifact: 'pending-actions',
    brief: 'Propose pending actions needed for the task with IDs, objectives and dependencies. Identify one immediately executable focus: every dependency of that focus must already be observed in the supplied snapshot, or give it no dependencies. A dependency merely proposed in this same artifact is not observed. Do not repeat setup already established by current evidence. This phase records no execution. Avoid unnecessary actions, but do not impose an arbitrary count ceiling.' }),
  Object.freeze({ id: 'builtin-task-grounding', title: 'Anti-Overalignment', artifact: 'grounded-choice',
    brief: 'Return a proposed choice among the executable actions, including the current focus.' }),
  Object.freeze({ id: 'builtin-structured-analysis', title: 'Structured Analytic Techniques', artifact: 'revised-choice',
    brief: 'Rank each executable action you compared once. Put the recommended action ID first, followed by at least one different executable action ID.' }),
  Object.freeze({ id: 'builtin-intent-inference', title: 'Intent Inference', artifact: 'intent-advice',
    brief: 'Return an advisory interpretation of the supplied current request and its stated basis.' }),
]);
const MODULES = new Map(CHAT_PLANNING_MODULES.map(module => [module.id,module]));
const identifier = value => typeof value==='string' && /^[A-Za-z0-9_-]+$/.test(value);
const bounded = value => typeof value==='string' && value.trim().length>0;
const invalid = (code) => Object.assign(Error(code),{code});
const validationField = Symbol('planning-validation-field');
export const artifactError = field => Object.assign(invalid('PLANNING_ARTIFACT_INVALID'),{[validationField]:field});
const own = (object,key) => Object.prototype.hasOwnProperty.call(object,key);
const picked = (snapshot,id) => snapshot.actions?.find(action=>action.id===id);
const recordKey = /^[A-Z][A-Z0-9_]*$/;
const allowedCodes = new Set(['PLANNING_OUTPUT_LIMIT','PLANNING_ARTIFACT_INVALID','PLANNING_RECEIPT_SCOPE','PLANNING_ACTION_NOT_PENDING',
  'PLANNING_LEDGER_RESULT_INVALID','PLANNING_SCOPE_CHANGED','PLANNING_MODE_OFF','PLANNING_MODE_INVALID']);
const validRevision = value => Number.isSafeInteger(value) && value>=0;

const parseOutcomes = new Set(['parsed','missing-output','empty-output','non-text-output','output-too-large','invalid-json']);
const structuredOutputs = new Set(['provider-json-schema','provider-response-function','prompt-and-host-validation']);
const structuredOutputReasons = new Set(['schema_not_requested','schema_not_strict_compatible','schema_uniqueness_projection_unsafe',
  'catalog_unavailable','model_not_in_catalog','structured_output_support_unknown','structured_output_not_advertised',
  'provider_reported_tools_and_tool_choice','provider_reported_structured_outputs']);
const preparationErrorCodes = new Set(['CODEX_TURN_FAILED','CODEX_CONTEXT_OVERFLOW','CODEX_TIMEOUT','CODEX_RUN_TIMEOUT',
  'CODEX_DISCONNECTED','ABORT_ERR','PLANNING_PROVIDER_TOOL_DENIED','HOST_ONLY_NATIVE_EFFECT_ATTEMPT']);
const preparationId = value => typeof value==='string' && /^[A-Za-z0-9_.:-]{1,240}$/.test(value);

/** Keep preparation evidence bounded even when invoke is supplied by another adapter.
 * Counts describe reported inference, not validity, execution, or provider consumption. */
export function planningResultMetadata(response) {
  const usage=aggregateTokenUsage([response?.usage]);
  const source=response?.providerDiagnostics, diagnostics={};
  if(source && typeof source==='object' && !Array.isArray(source)) {
    if(source.failureStage==='provider-execution') {
      diagnostics.failureStage=source.failureStage;
      if(preparationErrorCodes.has(source.providerErrorCode)) diagnostics.providerErrorCode=source.providerErrorCode;
      if(source.incompleteReason==='max_output_tokens') diagnostics.incompleteReason=source.incompleteReason;
    }
    if(parseOutcomes.has(source.parseOutcome)) diagnostics.parseOutcome=source.parseOutcome;
    if(Number.isSafeInteger(source.outputChars) && source.outputChars>=0
      && typeof source.outputSha256==='string' && /^[a-f0-9]{64}$/.test(source.outputSha256)) {
      diagnostics.outputChars=source.outputChars;
      diagnostics.outputSha256=source.outputSha256;
    }
    for(const key of ['threadId','turnId']) if(preparationId(source[key])) diagnostics[key]=source[key];
    if(structuredOutputs.has(source.structuredOutput)) diagnostics.structuredOutput=source.structuredOutput;
    if(structuredOutputReasons.has(source.structuredOutputReason)) diagnostics.structuredOutputReason=source.structuredOutputReason;
    if(source.hostValidationRequired===true) diagnostics.hostValidationRequired=true;
    if(source.choiceValidation==='host-eligible-actions') diagnostics.choiceValidation=source.choiceValidation;
  }
  return {usage,...(Object.keys(diagnostics).length?{providerDiagnostics:diagnostics}:{})};
}

function refs(values,snapshot,offered) {
  if (!Array.isArray(values) || !values.every(identifier) || new Set(values).size!==values.length) throw artifactError('sourceRefs');
  if (!values.length) return [];
  const valid=new Set((snapshot.receipts||[]).filter(receipt=>receipt.taskId===snapshot.taskId&&receipt.state==='returned').map(receipt=>receipt.id));
  if (!values.every(id=>offered.has(id)&&valid.has(id))) throw invalid('PLANNING_RECEIPT_SCOPE');
  return [...values];
}

function proposalFor(module, output, snapshot, offered) {
  if (!output || typeof output!=='object' || !bounded(output.reason,500)) throw artifactError('reason');
  if(module.artifact==='intent-advice'){
    if(output.status!=='proposed'||!bounded(output.interpretation,800)||Object.keys(output).some(key=>!['status','interpretation','reason'].includes(key)))throw artifactError('intentAdvice');
    return {status:'proposed',advice:{interpretation:output.interpretation.trim(),reason:output.reason.trim()}};
  }
  const reason = output.reason.trim(), sourceRefs = refs(output.sourceRefs ?? [],snapshot,offered);
  // A provider may request a missing observation. This is neither a ledger
  // mutation nor terminal task state; the host can continue independent work.
  if (output.status==='needs-evidence') return {status:'needs-evidence'};
  if (output.status!=='proposed' || !identifier(output.focus)) throw artifactError('statusOrFocus');
  const proposal={ moduleId:module.id, artifact:module.artifact, focus:output.focus, reason, sourceRefs };
  if (module.artifact==='pending-actions') {
    if (!Array.isArray(output.actions) || !output.actions.length) throw artifactError('actions');
    proposal.actions=output.actions.map(action=>{
      if (!action || !identifier(action.id) || !bounded(action.objective,300) || !Array.isArray(action.dependsOn)
        || !action.dependsOn.every(identifier) || new Set(action.dependsOn).size!==action.dependsOn.length
        || Object.keys(action).some(key=>!['id','objective','dependsOn'].includes(key))) throw artifactError('actions.item');
      if (picked(snapshot,action.id)?.state && picked(snapshot,action.id).state!=='pending') throw invalid('PLANNING_ACTION_NOT_PENDING');
      return {id:action.id, objective:action.objective.trim(), dependsOn:[...action.dependsOn]};
    });
    const ids=new Set(proposal.actions.map(action=>action.id));
    if (ids.size!==proposal.actions.length || !ids.has(proposal.focus)) throw artifactError('actions.focusOrDuplicateId');
    const pending=new Map(proposal.actions.map(action=>[action.id,action]));
    const degree=new Map([...pending].map(([id,action])=>[id,action.dependsOn.filter(dep=>pending.has(dep)).length]));
    const dependents=new Map();
    for (const [id,action]of pending)for(const dep of action.dependsOn){
      if(!pending.has(dep)&&!picked(snapshot,dep))throw artifactError('actions.unknownDependency');
      if(!dependents.has(dep))dependents.set(dep,[]);dependents.get(dep).push(id);
    }
    const queue=[...pending.keys()].filter(id=>degree.get(id)===0);let visited=0;
    for(let i=0;i<queue.length;i++){visited++;for(const next of dependents.get(queue[i])||[])if(degree.has(next)){
      degree.set(next,degree.get(next)-1);if(degree.get(next)===0)queue.push(next);
    }}
    if(visited!==pending.size)throw artifactError('actions.dependencyCycle');
  } else {
    const eligible=new Set(planningChoiceIds(snapshot));
    if (own(output,'actions') || !eligible.has(proposal.focus)) throw invalid('PLANNING_ACTION_NOT_PENDING');
    if (module.artifact==='revised-choice') {
      if (!Array.isArray(output.alternatives) || output.alternatives.length<2
        || new Set(output.alternatives).size!==output.alternatives.length || !output.alternatives.includes(output.focus)
        || !output.alternatives.every(id=>eligible.has(id))) throw artifactError('alternatives');
      proposal.alternatives=[...output.alternatives];
    }
  }
  return {status:'proposed',proposal};
}

// Directory.ready lists actions that can acquire focus. Planning may also keep the current focus.
export function planningChoiceIds(snapshot) {
  if (!snapshot || snapshot.steering?.requiresReplan) return [];
  const ready = Array.isArray(snapshot.ready) ? new Set(snapshot.ready) : null;
  const unresolved = (snapshot.receipts || []).some(r => r.actionId === snapshot.focus && unresolvedPlanningEffect(r));
  return (snapshot.actions || []).filter(action => {
    if (!identifier(action.id)) return false;
    if (action.state === 'active') return action.id === snapshot.focus && !unresolved;
    if (action.state === 'decomposed') return ready?.has(action.id);
    return action.state === 'pending' && (!ready || ready.has(action.id));
  }).map(action => action.id);
}

function providerSnapshot(snapshot,decision,groundingChoice) {
  const actions=Array.isArray(snapshot.actions)?snapshot.actions:[];
  const evidence=planningReceiptEvidence(snapshot,decision,groundingChoice);
  const retained=new Set(evidence.receipts.map(receipt=>receipt.id));
  return {
    taskId:snapshot.taskId, revision:snapshot.revision, ...(snapshot.steering?.requiresReplan?{steering:{requiresReplan:true}}:{}),
    objective:typeof snapshot.objective==='string'?snapshot.objective:'',
    focus:identifier(snapshot.focus)?snapshot.focus:null,
    ...(Array.isArray(snapshot.ready)?{ready:snapshot.ready.filter(identifier)}:{}),
    actions:actions.map(({id,objective,dependsOn,state,reason,authority,parentId,replaces,sourceRefs})=>{
      const visible=sourceRefs?.filter(ref=>retained.has(ref));
      return {id,objective,dependsOn:[...dependsOn],state,
        ...(['human','agent','planning'].includes(authority)?{authority}:{}),...(reason?{reason}:{}),
        ...(parentId?{parentId}:{}),...(replaces?.length?{replaces:[...replaces]}:{}),
        ...(visible?.length?{sourceRefs:visible}:{}),
        ...(visible&&sourceRefs.length>visible.length?{deferredSourceRefCount:sourceRefs.length-visible.length}:{})};
    }),
    ...evidence,
  };
}
/** Each admitted run/node gets one bounded pass, at most one attempt per entry.
 * commit({ taskId, runId, nodeId, expectedRevision, proposal, signal }) is the
 * single Directory CAS. It must recheck live admission atomically at commit.
 * invoke must not start another agent/session or dispatch operational tools.
 * Events name execution of the module adapter, not thought or task execution.
 */
export function createChatPlanningPass({mode,taskId,runId,nodeId,signal,read,commit,invoke,assertAdmission,emit=()=>{}}={}) {
  if (mode!=='on' && mode!=='off') throw invalid('PLANNING_MODE_INVALID');
  if (mode==='on' && (![taskId,runId,nodeId].every(identifier) || ![read,commit,invoke,assertAdmission].every(fn=>typeof fn==='function'))) throw invalid('PLANNING_SCOPE_CHANGED');
  const attempts=new Map();
  let queue=Promise.resolve();
  let committedGrounding=null;
  const scope={taskId,runId,nodeId};
  const publish=(module,phase,details={})=>emit({type:'planning.module',...scope,moduleId:module.id,artifact:module.artifact,phase,...details});
  async function attempt(module,decision,intentContext) {
    let started=false, metadata=planningResultMetadata();
    try {
      signal?.throwIfAborted();
      await assertAdmission({...scope,signal});
      signal?.throwIfAborted();
      const snapshot=await read({taskId,signal});
      if (snapshot?.taskId!==taskId || !validRevision(snapshot.revision)) throw invalid('PLANNING_SCOPE_CHANGED');
      signal?.throwIfAborted();
      started=true;
      publish(module,'started',{revision:snapshot.revision});
      // Analysis may revise this pass's recommendation. Retain the evidence it
      // cited on this revision when selecting the bounded planning projection.
      const groundingChoice=module.artifact==='revised-choice' && committedGrounding?.revision===snapshot.revision
        ? committedGrounding.choice : null;
      const inputSnapshot=providerSnapshot(snapshot,decision,groundingChoice);
      if (groundingChoice) inputSnapshot.advisoryGroundingChoice=groundingChoice;
      const offered=new Set(inputSnapshot.receipts.filter(row=>row.state==='returned').map(row=>row.id));
      const response=await invoke({module,...scope,snapshot:inputSnapshot,signal,intentContext,...(decision?{decision}:{})});
      metadata=planningResultMetadata(response);
      signal?.throwIfAborted();
      // Only the agreed adapter protocol can distinguish a provider result from
      // the fact its stream ended successfully. A generic final has no artifact.
      if (response?.transport!=='completed' || !response.output) throw artifactError('providerOutput');
      const result=proposalFor(module,response.output,snapshot,offered);
      if(result.status==='needs-evidence') {
        publish(module,'needs-evidence',{...metadata,revision:snapshot.revision});
        return {status:'needs-evidence'};
      }
      await assertAdmission({...scope,signal});
      signal?.throwIfAborted();
      if(result.advice){
        publish(module,'completed',{...metadata,revision:snapshot.revision});
        return {status:'completed',advice:result.advice};
      }
      const receipt=await commit({...scope,expectedRevision:snapshot.revision,proposal:result.proposal,signal});
      if (receipt?.taskId!==taskId || !validRevision(receipt.revision) || receipt.revision<=snapshot.revision)
        throw invalid('PLANNING_LEDGER_RESULT_INVALID');
      if (module.artifact==='grounded-choice') {
        const {moduleId,focus,reason,sourceRefs}=result.proposal;
        committedGrounding={revision:receipt.revision,choice:{moduleId,focus,reason,sourceRefs:[...sourceRefs]}};
      }
      publish(module,'completed',{...metadata,revision:receipt.revision,actionId:result.proposal.focus});
      return {status:'completed',revision:receipt.revision,actionId:result.proposal.focus};
    } catch(error) {
      if(error?.planningMetadata) metadata=planningResultMetadata(error.planningMetadata);
      const status=signal?.aborted?'cancelled':'failed';
      const candidate=typeof error?.code==='string' && recordKey.test(error.code) ? error.code : '';
      const code=allowedCodes.has(candidate)?candidate:status==='cancelled'?'PLANNING_CANCELLED':'PLANNING_ATTEMPT_FAILED';
      const field=error?.[validationField];
      if (started) publish(module,status,{...metadata,code,...(field&&status==='failed'?{validationField:field}:{})});
      return {status,code};
    }
  }
  function run(moduleId,{decision,intentContext}={}) {
    if (mode==='off') return Promise.reject(invalid('PLANNING_MODE_OFF'));
    const module=MODULES.get(moduleId);
    if (!module || (decision!==undefined && !bounded(decision,8000))) return Promise.reject(invalid('PLANNING_ARTIFACT_INVALID'));
    if (attempts.has(moduleId)) return attempts.get(moduleId);
    const work=queue.then(()=>attempt(module,decision,intentContext));
    attempts.set(moduleId,work);
    queue=work.catch(()=>{});
    return work;
  }
  return {run};
}
