import { missingApiModelConnection, retiredAccountModel } from '../../provider-availability.mjs';
import { reasoningChoices, reasoningModel, resolveReasoningEffort, reasoningSupport } from '../../reasoning-model.mjs';
import { serviceTierSupport } from '../../service-tier-model.mjs';
import { UNKNOWN_CHAT_MODEL } from './model.mjs';
import {assertExecutablePlanningMode} from '../../response-cycle-model.mjs';

export const DEFAULT_CHAT_OPTIONS=Object.freeze({
  model:'default',effort:'default',serviceTier:'default',planningMode:'off',planningExecutionMode:'automatic',
});
export function normalizeChatOptions(value={}){
  const model=typeof value?.model==='string'&&value.model.length<=400?value.model:'default';
  const effort=typeof value?.effort==='string'&&value.effort.length<=25?value.effort:'default';
  const serviceTier=['default','fast'].includes(value?.serviceTier)?value.serviceTier:'default';
  const planningMode='off';
  const planningExecutionMode=value?.planningExecutionMode??'automatic';
  return {model,effort,serviceTier,planningMode,planningExecutionMode};
}
/** Reading a saved run must not erase a no-execution constraint. */
export function savedChatExecutionMode(run,fallback='automatic'){
  const modes=[run?.planningExecutionMode,run?.workflow?.settings?.planningExecutionMode];
  return modes.includes('plan_only')?'plan_only':modes.find(value=>value!==undefined)??fallback;
}
function unavailableAccountModel(status, route) {
  if (typeof route!=='string') return;
  const at=route.indexOf('::');
  if (at<1) return;
  const providerId=route.slice(0,at), modelId=route.slice(at+2);
  if (status.providers?.some(provider=>provider.id===providerId)) return;
  const account=status.subscriptionProviders?.find(provider=>provider.id===providerId);
  const row=account?.unavailableModels?.find(model=>model.id===modelId);
  return typeof row?.reason==='string'&&row.reason.trim()?row:undefined;
}
export function resolvedDefaultModel(status={}) {
  const saved=typeof status.defaultModel==='string'&&status.defaultModel.trim()&&status.defaultModel!=='default'?status.defaultModel.trim():null;
  const model=saved && reasoningModel(status, saved);
  if (saved?.startsWith('google-account::') && retiredAccountModel(status, saved)) {
    const label = 'Antigravity is no longer available. Choose a different default model.';
    return {id:saved, name:saved, label, available:false, availabilityReason:label};
  }
  if(missingApiModelConnection(status,saved))return {id:null,name:'',label:'Default API connection removed',available:false,connectionRemoved:true};
  const rejected=unavailableAccountModel(status,saved);
  if (rejected) {
    const name=rejected.name||saved;
    return {id:saved,name,label:'Default · '+name+' · '+rejected.reason,available:false,availabilityReason:rejected.reason};
  }
  const name=model?.displayName||saved||'';
  const label=name?'Default · '+name:status.defaultModelInitializing?'Default · resolving…':'Default · not configured';
  return {id:saved,name,label,available:status.defaultModelAvailable!==false};
}
function effectiveOptions(status, raw) {
  const options = normalizeChatOptions(raw);
  const id = options.model === 'default' ? status.defaultModel : options.model;
  const model = reasoningModel(status, options.model);
  options.effort = resolveReasoningEffort(status, options.model, options.effort);
  if (options.model !== 'default' && model?.reasoningAliases?.some(alias => alias.id === id)) options.model = model.id;
  if (model?.providerId === 'google-account' && model.supportsReasoningSelection === false) {
    options.serviceTier = 'default';
  }
  return options;
}
export function chatOptionChoices(status={},raw={}){
  const selected=effectiveOptions(status,raw);
  const defaultInfo=resolvedDefaultModel(status),localDefault=status.localDefaultModelStatus;
  const isRetired = id => retiredAccountModel(status, id);
  const models=[{id:'default',label:defaultInfo.label,disabled:defaultInfo.connectionRemoved===true||Boolean(defaultInfo.availabilityReason),
    ...(defaultInfo.availabilityReason&&{availabilityReason:defaultInfo.availabilityReason})}];
  for(const item of status.models||[]){
    const id=item?.id||item?.model;
    // Catalogs can be cached in a mounted chat even after the runtime has
    // retired its adapters. Do not offer obsolete native CLIs as choices.
    if(typeof id!=='string'||!id||isRetired(id)||missingApiModelConnection(status,id)||models.some(x=>x.id===id))continue;
    const local=localDefault?.eligible===true&&localDefault.model===id;
    models.push({id,label:(local?'Local · ':'')+(item.displayName||id),disabled:item.available===false,...(local?{shortcut:'local'}:{})});
  }
  if(selected.model!=='default'&&!models.some(item=>item.id===selected.model)){
    const old=isRetired(selected.model),removed=missingApiModelConnection(status,selected.model);
    const rejected=unavailableAccountModel(status,selected.model);
    const removedLocal=(status.providers||[]).some(provider=>['llamacpp','ollama','lmstudio'].includes(provider.preset)&&selected.model.startsWith(provider.id+'::'));
    const provider=/^(?:antigravity|google-account)::/.test(selected.model)?'Antigravity':selected.model.startsWith('qwen_code::')?'Qwen Code':selected.model.startsWith('mistral-vibe::')?'Mistral Vibe Code':'';
    // A selected *historical* model is retained in the control for an exact
    // label, but is never offered as a new selectable model.
    models.push({id:selected.model,label:old
      ?provider+' · '+selected.model.split('::').slice(1).join('::')+' · retired (historical chat)'
      :rejected?(rejected.name||selected.model)+' · '+rejected.reason
      :removed?'API connection removed. Choose a model.'
      :selected.model===UNKNOWN_CHAT_MODEL?'Saved model unknown · choose a model':selected.model+' · unavailable',
      disabled:true,historical:old||removed||removedLocal||Boolean(rejected),
      ...(rejected&&{availabilityReason:rejected.reason})});
  }
  const efforts=reasoningChoices(status,selected.model,selected.effort)
    .map(item=>({
      id:item.value,
      label:!item.available?item.label+' · unavailable':item.verified?item.label:item.label+' · unverified',
      disabled:!item.available,verified:item.verified,
    }));
  const fast=serviceTierSupport(status,selected.model,'fast');
  const tiers=[{id:'default',label:'Standard',disabled:false},
    {id:'fast',label:'Fast',disabled:!fast.available,verified:fast.verified}];
  return {models,efforts,tiers,selected,defaultInfo};
}
export function validateChatOptions(status={},raw={}){
  assertExecutablePlanningMode(raw?.planningExecutionMode);
  const selection=effectiveOptions(status,raw);
  if(selection.model===UNKNOWN_CHAT_MODEL)throw Error('This chat has no saved model evidence. Choose a model to continue.');
  const route=selection.model==='default'?status.defaultModel:selection.model;
  if (retiredAccountModel(status, route)) throw Error('This model provider has been retired. Choose an available model to continue.');
  if(missingApiModelConnection(status,route))throw Error('The API connection was removed. Choose another model.');
  const rejected=unavailableAccountModel(status,route);
  if(rejected)throw Error(rejected.reason);
  if(selection.model!=='default'){
    const matching=(status.models||[]).find(m=>(m.id||m.model)===selection.model);
    if(!matching||matching.available===false)throw Error(matching?.availabilityReason||'Choose an available model.');
  }
  const reason=reasoningSupport(status,selection.model,selection.effort);
  if(!reason.available)throw Error(reason.error||'This reasoning level is not available for the selected model.');
  const tier=serviceTierSupport(status,selection.model,selection.serviceTier);
  if(!tier.available)throw Error(tier.error||'This service tier is not available for the selected model.');
  return selection;
}
