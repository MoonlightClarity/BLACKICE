import { replyTarget, running, runText } from '../chat/model.mjs';
import { reasoningModel } from '../../reasoning-model.mjs';

const record=value=>value&&typeof value==='object'&&!Array.isArray(value)?value:{};
const positive=value=>Number.isSafeInteger(value)&&value>0?value:null;
const count=value=>Number.isSafeInteger(value)&&value>=0?value:null;
const tokens=value=>positive(value)?.toLocaleString('en-US')||'Unknown';
const compactTokens=value=>positive(value)?value%1000===0?(value/1000).toLocaleString('en-US')+'k':tokens(value):'unknown';
const presets=new Set(['model','extended','custom','900k']);
const compactionStates=new Set(['running','compacted','skipped','failed']);
const bounds={outputReserveTokens:[256,Number.MAX_SAFE_INTEGER],headroomTokens:[128,Number.MAX_SAFE_INTEGER],compactAtTokens:[256,Number.MAX_SAFE_INTEGER],keepRecentTokens:[256,Number.MAX_SAFE_INTEGER]};
const fieldLabels={outputReserveTokens:'Output reserve',headroomTokens:'Safety headroom',compactAtTokens:'Compression trigger',keepRecentTokens:'Recent context to keep'};
const nativeContextReason='The native client manages context automatically. Manual compression and custom context settings are unavailable; saved history is preserved.';
const antigravityContextReason='Google Antigravity manages context automatically and supports manual session compaction via /compact.';
const unsupportedNativeContext=value=>value.preset!=='model'||value.autoCompact!==true||Object.keys(bounds).some(key=>value[key]!==undefined);

/** The catalog describes capacity; a recorded context snapshot describes one turn. */
export function contextModelInfo(status={},selection='default'){
  const selected=selection==='default'?status.defaultModel:selection==='codex'?(status.codex?.defaultModel||status.codex?.models?.find(model=>model.isDefault)?.model||status.models?.find(model=>model.isDefault&&!String(model.id||model.model).includes('::'))?.model):selection;
  const rawId=typeof selected==='string'?selected:'';
  const model=reasoningModel(status,rawId)||status.codex?.models?.find(item=>(item.id||item.model)===rawId)||{};
  const id=model.id||model.model||rawId;
  const isGoogleAccount=model.providerId==='google-account'&&model.providerType==='subscription-cli'||!model.providerType&&id.startsWith('google-account::')&&!(status.providers||[]).some(provider=>provider.id==='google-account');
  const automaticOnly=isGoogleAccount||model.providerType==='subscription-cli'&&model.providerId==='mistral-vibe'||!model.providerType&&id.startsWith('mistral-vibe::')&&!(status.providers||[]).some(provider=>provider.id==='mistral-vibe');
  const native=automaticOnly||(id?!id.includes('::'):!String(selection).includes('::'));
  const defaultWindow=model.contextWindowSource==='user-configured'&&positive(model.contextWindowTokens)?model.contextWindowTokens:positive(model.runtimeDefaultContextWindowTokens)||positive(model.contextWindowTokens);
  const maxWindow=automaticOnly?null:native?positive(model.maxContextWindowTokens):defaultWindow;
  const percent=Number(model.effectiveContextWindowPercent);
  const provider=(status.providers||[]).find(item=>item.id===id.split('::')[0]);
  return {id,native,automaticOnly,supportsManualCompaction:!automaticOnly||isGoogleAccount,defaultWindow,maxWindow,percent:native&&!automaticOnly&&percent>0&&percent<=100?percent:null,
    outputLimit:automaticOnly?null:provider?.outputTokenPolicy==='provider-default'||provider?.outputTokenPolicy===undefined&&provider?.maxTokens===8192 ? positive(model.maxOutputTokens):Math.min(positive(model.maxOutputTokens)||Infinity,positive(provider?.maxTokens)||8192),
    source:model.contextWindowSource||(native&&defaultWindow?'runtime-reported':'unknown'),name:model.displayName||id||'Selected model'};
}

export function contextOptions(value={}){
  const input=record(value),preset=presets.has(input.preset)?input.preset:'model';
  const result={preset,windowTokens:preset==='900k'?900000:preset==='custom'?input.windowTokens??null:null,autoCompact:input.autoCompact!==false};
  for(const key of Object.keys(bounds))if(input[key]!==undefined&&input[key]!==null&&input[key]!=='')result[key]=input[key];
  return result;
}

export function validateContextOptions(value={},info={}){
  const result=contextOptions(value);
  if(info.automaticOnly){
    if(unsupportedNativeContext(result))throw Error('Mistral Vibe Code cannot apply this custom context draft. Choose Use native automatic context before sending.');
    return result;
  }
  const check=(name,input,min,max)=>{
    if(!Number.isSafeInteger(input)||input<min||input>max)throw Error(name+' must be a whole token count from '+tokens(min)+' to '+tokens(max)+'.');
  };
  if(result.preset==='custom')check('Custom context',result.windowTokens,4096,Number.MAX_SAFE_INTEGER);
  for(const [key,[min,max]]of Object.entries(bounds))if(result[key]!==undefined)check(fieldLabels[key],result[key],min,max);
  if(result.preset==='extended'&&!info.maxWindow&&!info.defaultWindow)throw Error('Long context needs a known model capacity. Choose Model default or resolve this model’s limits in Settings.');
  if(result.windowTokens&&(result.outputReserveTokens||0)+(result.headroomTokens||0)>=result.windowTokens)throw Error('Output reserve and safety headroom must leave room for input. Adjust them in Advanced budgets.');
  const inputBudget=contextInputBudget(result,info);
  if(inputBudget!==null&&inputBudget<256)throw Error('Output reserve and safety headroom leave fewer than 256 input tokens. Adjust them in Advanced budgets or choose a larger context budget.');
  if(inputBudget!==null&&result.compactAtTokens>inputBudget)throw Error('The compression trigger exceeds this budget’s estimated usable input allowance of '+tokens(inputBudget)+' tokens. Lower the trigger or choose a larger context budget.');
  return result;
}

export function contextBudgetPreview(options={},info={}){
  if(info.automaticOnly)return{window:positive(info.defaultWindow),requested:null,usable:info.source==='account-catalog'?null:positive(info.defaultWindow),estimated:false,capped:false};
  const value=contextOptions(options),requested=value.preset==='extended'?info.maxWindow||info.defaultWindow:value.preset==='model'?info.defaultWindow:positive(Number(value.windowTokens));
  const cap=info.native?info.maxWindow||info.defaultWindow:info.defaultWindow||info.maxWindow;
  const window=positive(requested)?Math.min(requested,cap||Infinity):null;
  return {window,requested:positive(requested),usable:window&&info.percent?Math.floor(window*info.percent/100):window,
    estimated:!!(window&&info.percent),capped:!!(window&&requested>window)};
}

// The server's defaults (lib/context.mjs), shown so the summary point is never silent.
export const DEFAULT_SUMMARY_TOKENS=512_000,UNKNOWN_CAPACITY_SUMMARY_TOKENS=96_000;
const summaryPresets=[64_000,128_000,256_000,512_000];
/** Choices for when older history is summarized. Blank keeps the default. */
export function summaryPointChoices(inputBudget){
  const near=inputBudget?Math.floor(inputBudget*.8):null;
  const standard=near?Math.min(near,DEFAULT_SUMMARY_TOKENS):UNKNOWN_CAPACITY_SUMMARY_TOKENS;
  const choices=[{value:'',label:tokens(standard)+' tokens (default)'}];
  for(const size of summaryPresets)if((!inputBudget||size<=inputBudget)&&size!==standard)choices.push({value:String(size),label:tokens(size)+' tokens'});
  if(near&&near>standard&&!summaryPresets.includes(near))choices.push({value:String(near),label:tokens(near)+' tokens (near the model limit)'});
  // The ceiling is the model's own usable input; nothing below it is withheld.
  if(inputBudget&&inputBudget>(near||0)&&!summaryPresets.includes(inputBudget))choices.push({value:String(inputBudget),label:tokens(inputBudget)+' tokens (the model limit)'});
  return choices;
}
function contextInputBudget(options,info){
  if(info.automaticOnly)return null;
  const usable=contextBudgetPreview(options,info).usable;
  if(!usable)return null;
  const output=options.outputReserveTokens??Math.max(256,Math.min(info.outputLimit||8192,8192,Math.floor(usable*.2)));
  const headroom=options.headroomTokens??Math.max(128,Math.min(8192,Math.floor(usable*.05)));
  return usable-output-headroom;
}

// The provider's last reported input is not necessarily the current live context.
function composerContextReading(current,options,info,savedInfo,loading){
  if(loading)return {usage:'Loading context',budget:'',used:null,limit:null};
  // A saved run's context budget cannot be attributed to a newly selected
  // provider, model, or native Long Context variant before it has run.
  const changedModel=Boolean(info.id&&savedInfo.id&&info.id!==savedInfo.id);
  const changedPreset=Boolean(current.preset&&options.preset&&current.preset!==options.preset);
  if(changedModel)current={};
  const budgetStatus=changedPreset?{}:current;
  const measured=count(current.measuredInputTokens),estimate=count(current.estimatedInputTokens),reported=count(current.actualInputTokens);
  const observed=estimate!==null&&current.remainingIsEstimate===false;
  const used=measured??estimate??reported;
  const usage=used===null?'Context not reported':'Context: '+used.toLocaleString('en-US')+' tokens '+(measured!==null?'measured':observed?'reported':estimate!==null?'estimated':'last reported');
  const readingInfo=changedModel?info:savedInfo;
  const catalogOnly=readingInfo.automaticOnly&&readingInfo.source==='account-catalog';
  const inputBudget=catalogOnly?null:positive(budgetStatus.inputBudgetTokens);
  const usable=catalogOnly?null:positive(budgetStatus.nativeObservedWindowTokens)||positive(budgetStatus.effectiveWindowTokens);
  if(inputBudget)return {usage,budget:tokens(inputBudget)+'-token input budget',used,limit:inputBudget,reported};
  if(usable)return {usage,budget:tokens(usable)+(current.nativeWindowBasis==='metadata-percent'?'-token estimated usable window':current.windowSource==='working-budget'?'-token working window':'-token usable window'),used,limit:usable,reported};
  if(catalogOnly)return {usage,budget:positive(savedInfo.defaultWindow)?tokens(savedInfo.defaultWindow)+'-token catalog limit':'',used,limit:null,reported};
  const nextBudget=changedPreset||used===null?positive(contextInputBudget(options,info)):null;
  if(nextBudget)return {usage,budget:tokens(nextBudget)+'-token estimated input budget',used,limit:null,reported};
  return {usage,budget:'',used,limit:null,reported};
}

/** Only bounded statistics cross the worker boundary, never checkpoint text. */
export function contextStatistics(value){
  if(!value||typeof value!=='object'||Array.isArray(value))return undefined;
  const result={};
  for(const key of ['preset','windowSource','nativeWindowBasis','estimateMethod'])if(typeof value[key]==='string')result[key]=value[key].slice(0,300);
  for(const key of ['requestedWindowTokens','modelWindowTokens','configuredModelWindowTokens','effectiveWindowTokens','measuredInputTokens','estimatedInputTokens','actualInputTokens','actualOutputTokens','outputReserveTokens','headroomTokens','inputBudgetTokens','compactAtTokens','keepRecentTokens','remainingTokens','compactionCount','nativeConfiguredWindowTokens','nativeDefaultContextWindowTokens','nativeMaxContextWindowTokens','nativeEffectiveContextWindowPercent','nativeObservedWindowTokens'])if(Number.isFinite(value[key]))result[key]=value[key];
  for(const key of ['remainingIsEstimate','autoCompact'])if(typeof value[key]==='boolean')result[key]=value[key];
  if(compactionStates.has(value.compactionState))result.compactionState=value.compactionState;
  if(typeof value.compactionReason==='string')result.compactionReason=value.compactionReason.slice(0,400);
  if(Array.isArray(value.warnings))result.warnings=value.warnings.filter(item=>typeof item==='string').slice(0,8).map(item=>item.slice(0,600));
  if(value.lastCompaction)result.lastCompaction=compactionStatistics(value.lastCompaction);
  return result;
}

export function compactionStatistics(value){
  if(!value||typeof value!=='object'||Array.isArray(value))return undefined;
  const result={};
  for(const key of ['at','method','reason','id','summaryModel'])if(typeof value[key]==='string')result[key]=value[key].slice(0,500);
  if(typeof value.compacted==='boolean')result.compacted=value.compacted;
  for(const key of ['beforeTokens','afterTokens','sourceMessageCount','retainedMessageCount','chunks'])if(Number.isFinite(value[key]))result[key]=value[key];
  if(value.checkpoint)result.checkpoint=compactionStatistics({...value.checkpoint,checkpoint:undefined});
  return result;
}

export function conversationContext(runs=[],defaults={}){
  const latest=runs.at(-1),reply=replyTarget(runs),definition=latest?.workflow?.nodes?.find(node=>node.id===reply.nodeId)||[...(latest?.workflow?.nodes||[])].reverse().find(node=>node.type==='agent');
  const state=latest?.nodes?.[definition?.id]||{},model=state.resolvedModel||state.model||definition?.model||'default';
  const savedOptions=definition?.context??latest?.workflow?.settings?.context;
  const contextStatus=state.contextStatus||state.context;
  const recovered=contextStatus&&presets.has(contextStatus.preset)&&(contextStatus.preset!=='custom'||positive(contextStatus.requestedWindowTokens))
    ?{preset:contextStatus.preset,windowTokens:contextStatus.requestedWindowTokens,autoCompact:contextStatus.autoCompact}:null;
  const context=savedOptions??recovered??(latest?{}:defaults);
  const contextOrigin=savedOptions?'saved':recovered?'recorded':latest?'legacy':'default';
  const native=!String(model).includes('::');
  const hasSavedHistory=native&&runs.some(run=>runText(run).trim()
    ||typeof run.output==='string'&&run.output.trim()
    ||Object.values(run.nodes||{}).some(node=>typeof node?.output==='string'&&node.output.trim())
    ||(Array.isArray(run.precomputedMessages)?run.precomputedMessages:[]).some(message=>['user','assistant'].includes(message.role)&&typeof message.text==='string'&&message.text.trim()));
  let reason='Send a message to create a saved conversation first.';
  if(latest){
    if(runs.some(running)||latest.settled!==true)reason='Wait for this conversation to finish before compressing it.';
    else if(!definition||!state.threadId&&!hasSavedHistory)reason=native?'This conversation has no saved messages to restore for compression.':'This conversation has no saved model thread to compress.';
    else reason='';
  }
  return {context:contextOptions(context),contextStatus,contextOrigin,lastCompaction:state.lastCompaction,
    target:latest&&definition?{key:latest.id+':'+definition.id,runId:latest.id,nodeId:definition.id,model,reason}:null,reason};
}

function receiptText(receipt){
  if(receipt.compacted===false)return receipt.reason||'There are no older complete exchanges to compress.';
  const checkpoint=receipt.checkpoint||receipt;
  const before=positive(checkpoint.beforeTokens),after=positive(checkpoint.afterTokens);
  return 'Context compressed'+(before&&after?' · estimated '+tokens(before)+' → '+tokens(after)+' tokens':receipt.method==='codex-native'?' by Codex':receipt.method==='antigravity-acp-compact'?' by Antigravity':'')+'.';
}

/** Requests/results stay scoped to the saved node even while another chat opens. */
export function createContextCompaction({api,onChange=()=>{},onComplete=()=>{}}){
  const operations=new Map();let destroyed=false;
  return {
    state(key){return operations.get(key)||null;},
    async start(target){
      if(destroyed||!target?.runId||!target.nodeId||target.reason)return;
      if(operations.get(target.key)?.pending)return;
      const operation={pending:true,message:'Compressing saved conversation…',error:false,target:{...target}};operations.set(target.key,operation);onChange(target);
      try{
        const result=await api('/api/runs/'+encodeURIComponent(target.runId)+'/compact','POST',{nodeId:target.nodeId});
        if(typeof result?.compacted!=='boolean')throw Error('The runtime did not confirm compression completed. Refresh the conversation to check its status.');
        Object.assign(operation,{pending:false,message:receiptText(result),error:false,result,at:new Date().toISOString()});
        if(!destroyed)onComplete(target,result);
      }catch(error){Object.assign(operation,{pending:false,message:String(error?.message||error),error:true});}
      finally{if(!destroyed)onChange(target);}
    },
    async stop(key){
      const operation=operations.get(key);
      if(destroyed||!operation?.pending||operation.cancelPending||operation.cancelRequested)return;
      const target=operation.target;operation.cancelPending=true;operation.message='Requesting compression stop…';operation.error=false;onChange(target);
      try{
        await api('/api/runs/'+encodeURIComponent(target.runId)+'/cancel','POST',{});
        operation.cancelRequested=true;
        if(operation.pending)operation.message='Stop requested. Waiting for compression to settle…';
      }catch(error){if(operation.pending){operation.message='Could not request stop: '+String(error?.message||error);operation.error=true;}}
      finally{operation.cancelPending=false;if(!destroyed)onChange(target);}
    },
    destroy(){destroyed=true;},
  };
}

export function createContextControls({mount,id='next-context',scope='chat',automaticCompaction=false,meterOnly=false,calculatedOnly=false,api,draftStorage,onChange=()=>{},onOperationChange=()=>{},onComplete=()=>{},onClose=()=>{}}){
  const defaults=scope==='defaults';
  mount.classList.add('next-context-controls');
  mount.dataset.scope=scope;
  mount.dataset.contextMode=calculatedOnly?'model-derived':'editable';
  mount.innerHTML=[
    calculatedOnly&&defaults?'<p class="next-help">Context budgets and automatic compression follow the selected model’s capacity. No token settings are needed.</p>':'',
    defaults?'':'<div class="next-context-meter" id="'+id+'-meter"><meter id="'+id+'-gauge" min="0" max="1" value="0" aria-hidden="true" hidden></meter><span id="'+id+'-usage"></span><span id="'+id+'-meter-budget"></span><span id="'+id+'-meter-compression" class="next-context-meter-compression" role="status" hidden></span><label id="'+id+'-meter-summary-point" class="next-context-meter-point" hidden>Summarize at <select id="'+id+'-meter-point"></select></label><span id="'+id+'-meter-last" hidden></span></div>',
    '<div class="next-context-heading" id="'+id+'-heading"><button type="button" id="'+id+'-toggle" aria-expanded="false" aria-controls="'+id+'-body">Context settings</button>',
    '<span id="'+id+'-summary" class="next-help"></span>',
    '</div><div id="'+id+'-body" class="next-context-body" hidden>',
    '<p class="next-help">'+(defaults?'Default context for new conversations. Existing conversations keep their saved context settings.':'These settings apply to your next response.')+'</p>',
    '<div id="'+id+'-budget-controls" class="next-settings-grid"><label class="next-label">Context budget<select class="next-field" id="'+id+'-preset"><option value="model">Model default</option><option value="extended">Long context</option><option value="custom">Custom</option><option value="900k" hidden>Legacy 900k request</option></select></label>',
    '<label class="next-label" id="'+id+'-window-label" hidden>Custom budget (tokens)<input class="next-field" type="number" min="4096" max="9007199254740991" step="1" id="'+id+'-window"></label></div>',
    '<p id="'+id+'-capacity" class="next-help"></p><p id="'+id+'-budget-note" class="next-help"></p>',
    '<button type="button" id="'+id+'-native-reset" hidden>Use native automatic context</button>',
    '<label id="'+id+'-auto-row" class="next-row"><input type="checkbox" id="'+id+'-auto"><span id="'+id+'-auto-label"></span></label>',
    '<p id="'+id+'-auto-help" class="next-help"></p>',
    '<div id="'+id+'-api-options" class="next-settings-grid"><label class="next-label"><span id="'+id+'-trigger-label">Compression trigger (tokens)</span><input class="next-field" type="text" inputmode="numeric" placeholder="Automatic" id="'+id+'-trigger"></label>',
    '<label class="next-label" id="'+id+'-recent-label">Recent context to keep (tokens)<input class="next-field" type="text" inputmode="numeric" placeholder="Automatic" id="'+id+'-recent"></label></div>',
    '<p id="'+id+'-trigger-help" class="next-help"></p>',
    '<details id="'+id+'-advanced"><summary>Advanced budgets</summary><p class="next-help">Reserve room for the answer and safety margin. Blank uses the runtime’s calculated default.</p>',
    '<div class="next-settings-grid"><label class="next-label">Output reserve (tokens)<input class="next-field" type="text" inputmode="numeric" placeholder="Automatic" id="'+id+'-reserve"></label>',
    '<label class="next-label">Safety headroom (tokens)<input class="next-field" type="text" inputmode="numeric" placeholder="Automatic" id="'+id+'-headroom"></label></div></details>',
    '<p id="'+id+'-saved" class="next-help"></p><p id="'+id+'-warnings" class="next-help"></p>',
    '</div><div id="'+id+'-result" class="next-context-result" hidden><p id="'+id+'-feedback" class="next-context-feedback next-help" role="status" aria-live="polite"></p>',
    defaults?'':'<button type="button" id="'+id+'-compress-now">Compress now</button> <button type="button" id="'+id+'-stop" hidden>Stop compression</button>',
    '</div>',
  ].join('');
  const $=suffix=>mount.querySelector('#'+id+'-'+suffix);
  const f={meter:$('meter'),gauge:$('gauge'),usage:$('usage'),meterBudget:$('meter-budget'),meterCompression:$('meter-compression'),pointLabel:$('meter-summary-point'),point:$('meter-point'),meterLast:$('meter-last'),budgetControls:$('budget-controls'),apiOptions:$('api-options'),autoRow:$('auto-row'),nativeReset:$('native-reset'),heading:$('heading'),toggle:$('toggle'),body:$('body'),summary:$('summary'),compressNow:$('compress-now'),stop:$('stop'),preset:$('preset'),window:$('window'),windowLabel:$('window-label'),capacity:$('capacity'),budgetNote:$('budget-note'),auto:$('auto'),autoLabel:$('auto-label'),autoHelp:$('auto-help'),triggerLabel:$('trigger-label'),triggerHelp:$('trigger-help'),recentLabel:$('recent-label'),trigger:$('trigger'),recent:$('recent'),advanced:$('advanced'),reserve:$('reserve'),headroom:$('headroom'),saved:$('saved'),warnings:$('warnings'),feedback:$('feedback'),result:$('result')};
  // Most Chat models use the picker or their native context manager. When
  // an API endpoint has no verified context capacity, expose the existing
  // custom-window editor instead of trapping the user at the 192k fallback.
  if(meterOnly&&!defaults){f.heading.hidden=true;f.body.hidden=true;}
  let base=contextOptions(),info=contextModelInfo(),snapshot={},dirty=false,revision=0,owner=null,destroyed=false,expanded=false;
  const drafts=new Map();
  const draftFields=['window','trigger','recent','reserve','headroom'];
  const restoreDraft=value=>{
    if(!value||typeof value!=='object'||!presets.has(value.preset)||typeof value.auto!=='boolean'
      ||draftFields.some(key=>typeof value[key]!=='string'||value[key].length>64))return null;
    return {base:contextOptions({}),preset:value.preset,auto:value.auto,
      ...Object.fromEntries(draftFields.map(key=>[key,value[key]])),advanced:value.advanced===true,revision:0};
  };
  try{
    for(const [key,value] of Object.entries(record(draftStorage?.read?.())).slice(-50)){
      const restored=restoreDraft(value);
      if(key&&key.length<=300&&restored)drafts.set(key,restored);
    }
  }catch{/* A missing or malformed local draft must not prevent opening Chat. */}
  const captureDraft=()=>({base:{...base},preset:f.preset.value,window:f.window.value,auto:f.auto.checked,
    trigger:f.trigger.value,recent:f.recent.value,reserve:f.reserve.value,headroom:f.headroom.value,advanced:f.advanced.open,revision});
  const persistDrafts=()=>{
    if(!draftStorage)return;
    if(owner!==null){drafts.delete(owner);if(dirty)drafts.set(owner,captureDraft());}
    try{draftStorage.write(Object.fromEntries([...drafts].slice(-50).map(([key,value])=>[key,{
      preset:value.preset,auto:value.auto,...Object.fromEntries(draftFields.map(field=>[field,value[field]])),advanced:value.advanced
    }])));}catch{/* Keep the in-memory draft when local storage is unavailable. */}
  };
  const compaction=api&&!defaults?createContextCompaction({api,onChange:target=>{draw();onOperationChange(target);},onComplete}):null;
  const draft=()=>{
    // Standard Chat and Runtime Settings never inherit obsolete manual token
    // overrides. Named native Long Context choices remain model-derived.
    if(calculatedOnly){
      const value={preset:f.preset.value==='extended'?'extended':'model',windowTokens:null,autoCompact:true};
      // Only a preset that fits this model counts; hidden manual overrides from older versions do not.
      const chosen=!defaults&&offeredSummaryPoint(value);
      if(chosen)value.compactAtTokens=chosen;
      return value;
    }
    const value={...base,preset:f.preset.value,windowTokens:f.preset.value==='custom'?(f.window.value.trim()?Number(f.window.value):null):null,autoCompact:automaticCompaction||f.auto.checked};
    for(const [element,key]of [[f.trigger,'compactAtTokens'],[f.recent,'keepRecentTokens'],[f.reserve,'outputReserveTokens'],[f.headroom,'headroomTokens']]){
      const text=element.value.trim();
      if(text)value[key]=/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)?Number(text):NaN;
      else delete value[key];
    }
    return contextOptions(value);
  };
  const offeredSummaryPoint=value=>{
    const wanted=f.trigger.value;
    return wanted&&summaryPointChoices(contextInputBudget({...value,compactAtTokens:undefined},info)).some(choice=>choice.value===wanted)?Number(wanted):null;
  };
  const canEditUnverifiedWindow=()=>!info.native&&!info.automaticOnly&&
    (!info.defaultWindow||!['provider-reported','runtime-reported'].includes(info.source)||draft().preset==='custom');
  function draw(){
    if(destroyed)return;
    const value=draft(),preview=contextBudgetPreview(value,info),target=snapshot.target,operation=compaction?.state(target?.key),busy=snapshot.busy===true||snapshot.loading===true,automatic=info.automaticOnly===true,unsupported=automatic&&unsupportedNativeContext(value);
    const editUnverifiedWindow=meterOnly&&!defaults&&canEditUnverifiedWindow();
    for(const option of f.preset.children){
      if(option.value==='model')option.textContent='Model default'+(info.defaultWindow?' — '+tokens(info.defaultWindow)+' tokens':'');
      if(option.value==='extended'){option.textContent='Long context'+(info.maxWindow?' — '+tokens(info.maxWindow)+' tokens supported':' — maximum unavailable');option.disabled=!info.maxWindow;}
      if(option.value==='900k')option.hidden=value.preset!=='900k';
      if(option.value!=='model')option.disabled=automatic||option.value==='extended'&&!info.maxWindow;
    }
    f.windowLabel.hidden=value.preset!=='custom';
    f.summary.textContent=(value.preset==='extended'?'Long context':value.preset==='custom'?'Custom':value.preset==='900k'?'Legacy 900k':'Model default')+' · '+compactTokens(preview.window)+' tokens'+(dirty?(defaults?' · unsaved default':' · next response'):'');
    if(automatic)f.summary.textContent='Native automatic context · '+(info.source==='account-catalog'?'catalog limit ':'')+(info.defaultWindow?compactTokens(info.defaultWindow)+' tokens':'reports during turn')+(unsupported?' · unsupported draft retained':'');
    f.capacity.textContent=info.name+' · Default capacity: '+tokens(info.defaultWindow)+' tokens · Maximum: '+tokens(info.maxWindow)+' tokens'+(info.source==='model-reference'?' · published model reference':info.source==='user-configured'?' · user configured':'');
    if(automatic)f.capacity.textContent=info.name+' · '+(info.defaultWindow?(info.source==='account-catalog'?'Catalog context limit: ':'CLI-reported context: ')+tokens(info.defaultWindow)+' tokens.':'Runtime context capacity is reported during turns.')+(info.source==='account-catalog'?' Native automatic management determines the working window.':'');
    const notes=[];
    if(preview.capped)notes.push('Requested '+tokens(preview.requested)+' tokens; this route caps the budget at '+tokens(preview.window)+'.');
    if(value.preset==='extended'&&!info.maxWindow)notes.push(info.defaultWindow?'The maximum is unavailable. This route will use its known default capacity.':'Resolve this model’s capacity before choosing Long context.');
    if(preview.estimated)notes.push('Estimated usable context: '+tokens(preview.usable)+' tokens after the runtime’s '+info.percent+'% allowance. Actual runtime usage can report a different window.');
    if(value.preset==='900k')notes.push('900k is a saved budget request for the same model, capped by this route’s capacity. Long context follows each model’s own maximum.');
    if(editUnverifiedWindow&&value.preset==='model'&&!info.defaultWindow)notes.push('Provider capacity is unknown. No window ceiling is guessed; a rolling summary starts at 96,000 estimated tokens, and a confirmed context rejection can trigger a bounded recovery. Custom is an unverified working budget.');
    if(editUnverifiedWindow&&value.preset==='custom')notes.push('This is your working context setting for the next response, not a provider-confirmed maximum. The endpoint still enforces its actual capacity.');
    if(snapshot.contextOrigin==='legacy')notes.push('This older conversation did not record its context settings. Model default is selected for the next response.');
    if(snapshot.contextOrigin==='recorded')notes.push('The budget choice was recovered from this conversation’s recorded runtime context.');
    const inputBudget=contextInputBudget(value,info);
    if(inputBudget!==null&&inputBudget<256)notes.push('Output reserve and safety headroom leave too little input space. Adjust them in Advanced budgets.');
    else if(inputBudget!==null&&value.compactAtTokens>inputBudget)notes.push('The saved trigger exceeds the estimated input allowance of '+tokens(inputBudget)+' tokens. Lower it before using this budget.');
    if(automatic){
      const reason=info.supportsManualCompaction?antigravityContextReason:nativeContextReason;
      const retained=[value.preset!=='model'?'Preset: '+value.preset:'',value.windowTokens?'Custom budget: '+tokens(value.windowTokens):'',!value.autoCompact?'Automatic compression: off':'',...Object.keys(bounds).filter(key=>value[key]!==undefined).map(key=>fieldLabels[key]+': '+String(value[key]))].filter(Boolean);
      notes.splice(0,notes.length,reason,...(unsupported?['Unsupported draft retained: '+retained.join(' · ')+'. Use native automatic context to clear these settings explicitly.']:[]));
    }
    f.budgetNote.textContent=notes.join(' ');
    f.budgetControls.hidden=automatic&&!unsupported;f.apiOptions.hidden=automatic;f.autoRow.hidden=automatic||automaticCompaction;f.advanced.hidden=automatic;
    f.nativeReset.hidden=!unsupported;f.nativeReset.disabled=busy||snapshot.readonly===true;
    f.autoLabel.textContent=automatic?'Native automatic context management':defaults?'Automatically compress saved history when needed':info.native?'Compress imported saved history automatically':'Automatically compress conversation context';
    f.autoHelp.textContent=automatic?(info.supportsManualCompaction?antigravityContextReason:nativeContextReason):defaults?'For API models, this also enables automatic summaries. Codex continues to manage its own automatic compaction.':info.native?'Codex manages automatic compaction during native turns. This option controls BLACKICE’s compression when saved history is restored.':'BLACKICE summarizes older exchanges near the input budget and keeps recent context. Compression uses the selected model; saved messages remain available.';
    f.triggerLabel.textContent=automatic?'Native automatic context management':info.native?'Requested Codex compaction trigger (tokens)':'BLACKICE summary trigger (tokens)';
    f.triggerHelp.textContent=automatic?'Custom compression thresholds are unavailable for this native connection.':info.native?'Blank uses the runtime’s calculated default for the selected budget. Codex may compact earlier.':'Blank uses BLACKICE’s calculated summary threshold for this input budget.';
    f.recentLabel.hidden=info.native;
    for(const input of [f.preset,f.window,f.auto,f.trigger,f.recent,f.reserve,f.headroom])input.disabled=automatic||busy||snapshot.readonly===true;
    const current=snapshot.contextStatus||{},parts=[],savedInfo=!defaults?contextModelInfo(snapshot.status||{},target?.model||snapshot.model||'default'):info;
    if(!defaults){
      const reading=composerContextReading(current,value,info,savedInfo,snapshot.loading===true);
      if(f.usage.textContent!==reading.usage)f.usage.textContent=reading.usage;
      if(f.meterBudget.textContent!==reading.budget)f.meterBudget.textContent=reading.budget;
      if(calculatedOnly&&!reading.budget&&info.source==='unknown')f.meterBudget.textContent=info.automaticOnly?'Native automatic context':'Model context capacity unavailable';
      f.meterBudget.hidden=!(reading.budget||calculatedOnly&&info.source==='unknown');
      // Before anything is sent there is no usage to show: keep the line out of the empty chat. The text stays for when it matters.
      const idle=calculatedOnly&&reading.used===null&&!snapshot.loading;
      f.usage.hidden=idle;if(idle)f.meterBudget.hidden=true;
      f.meter.title=reading.reported==null?'':'Last reported input: '+reading.reported.toLocaleString('en-US')+' tokens';
      f.gauge.hidden=reading.used===null||reading.limit===null;
      if(!f.gauge.hidden){
        f.gauge.setAttribute('max',String(reading.limit));
        f.gauge.setAttribute('value',String(Math.min(reading.used,reading.limit)));
      }
      const compression=snapshot.loading?null:current.compactionState;
      const reason=typeof current.compactionReason==='string'?current.compactionReason:'';
      const compressionFeedback=compression==='running'?'Compressing context':compression==='failed'?'Context compression failed'+(reason?': '+reason:''):'';
      if(f.meterCompression.textContent!==compressionFeedback)f.meterCompression.textContent=compressionFeedback;
      f.meterCompression.hidden=!compressionFeedback;
      f.meterCompression.dataset.error=String(compression==='failed');
      f.meterCompression.title=compressionFeedback?reason:'';
      if(f.point){
        const hidden=info.automaticOnly===true||!target&&!info.defaultWindow;
        f.pointLabel.hidden=hidden;
        if(!hidden){
          const chosen=offeredSummaryPoint(value);
          const choices=summaryPointChoices(contextInputBudget({...value,compactAtTokens:undefined},info));
          const markup=choices.map(choice=>'<option value="'+choice.value+'">'+choice.label+'</option>').join('');
          if(f.point.dataset.choices!==markup){f.point.innerHTML=markup;f.point.dataset.choices=markup;}
          f.point.value=chosen?String(chosen):'';
          f.point.disabled=snapshot.readonly===true||snapshot.loading===true;
        }
        const previous=snapshot.lastCompaction||current.lastCompaction;
        const before=positive(previous?.beforeTokens),after=positive(previous?.afterTokens);
        f.meterLast.hidden=!(before&&after);
        f.meterLast.textContent=before&&after?'Last summarized '+tokens(before)+' → '+tokens(after):'';
      }
      if(compression==='failed'||compression==='skipped')parts.push((compression==='failed'?'Automatic compression failed':'Automatic compression skipped')+(reason?': '+reason:'.'));
      if(positive(current.nativeConfiguredWindowTokens))parts.push('Saved configured window: '+tokens(current.nativeConfiguredWindowTokens));
      if(positive(current.nativeObservedWindowTokens))parts.push('Runtime-reported usable window: '+tokens(current.nativeObservedWindowTokens));
      if(positive(current.effectiveWindowTokens)&&current.effectiveWindowTokens!==current.nativeObservedWindowTokens)parts.push((current.nativeWindowBasis==='metadata-percent'?'Estimated usable window':'Active context budget')+': '+tokens(current.effectiveWindowTokens));
      if(positive(current.actualInputTokens))parts.push('Last reported input: '+tokens(current.actualInputTokens));
      const measured=count(current.measuredInputTokens);
      if(measured!==null)parts.push('Measured current input: '+measured.toLocaleString('en-US'));
      else if(positive(current.estimatedInputTokens))parts.push('Estimated current input: '+tokens(current.estimatedInputTokens));
      if(positive(current.compactionCount))parts.push('Compressions: '+current.compactionCount);
      const savedLast=snapshot.lastCompaction||current.lastCompaction;
      const localLast=operation?.result?.compacted?{...operation.result,at:operation.at}:null;
      const last=localLast&&(!savedLast||Date.parse(localLast.at)>=(Date.parse(savedLast.at)||0))?localLast:savedLast;
      if(last){parts.push(receiptText({...last,compacted:last.compacted!==false}));if(typeof last.at==='string')parts.push('Last compression: '+last.at.replace('T',' ').replace('Z',' UTC'));}
      f.saved.textContent=parts.join(' · ')||(target?'No context usage has been reported for this saved conversation.':'Usage appears after the first response.');
    }
    f.warnings.textContent=(current.warnings||[]).filter(item=>typeof item==='string').slice(0,8).join(' ');
    if(f.compressNow){
      const pending=operation?.pending===true;
      const compactDisabled=savedInfo.automaticOnly&&!savedInfo.supportsManualCompaction;
      const blocked=snapshot.loading===true||snapshot.busy===true||snapshot.readonly===true||compactDisabled||!target||Boolean((target.reason||snapshot.reason));
      f.compressNow.hidden=!target&&!operation?.message;
      f.compressNow.disabled=pending||blocked;
      f.compressNow.textContent=pending?'Compressing…':'Compress now';
      f.compressNow.title=pending?'Compression in progress':blocked?(target?.reason||snapshot.reason||(compactDisabled?nativeContextReason:'No saved conversation to compress.')):(savedInfo.automaticOnly&&savedInfo.supportsManualCompaction?'Compact this session in Antigravity now (/compact).':'Summarize older exchanges now with the selected model. Automatic compression still runs when the trigger is reached.');
    }
    if(f.stop){
      f.stop.hidden=!operation?.pending;f.stop.disabled=Boolean(operation?.cancelPending||operation?.cancelRequested);f.stop.textContent=operation?.cancelRequested?'Stopping…':'Stop compression';
      f.feedback.textContent=operation?.message||'';f.feedback.dataset.error=String(operation?.error===true);
    }
    f.result.hidden=!(operation?.message||f.compressNow&&!f.compressNow.hidden);
    f.heading.hidden=calculatedOnly||meterOnly&&!defaults&&!editUnverifiedWindow;
    f.body.hidden=calculatedOnly||meterOnly&&!defaults&&!editUnverifiedWindow||!expanded;
    f.toggle.disabled=calculatedOnly;
    if(calculatedOnly)for(const input of [f.preset,f.window,f.auto,f.trigger,f.recent,f.reserve,f.headroom])input.disabled=true;
    f.toggle.textContent=!defaults&&expanded?'Close context settings':editUnverifiedWindow?'Set context window':'Context settings';
    f.toggle.setAttribute('aria-expanded',String(expanded));
    mount.dataset.expanded=String(expanded);mount.hidden=false;
  }
  function load(value){base=contextOptions(calculatedOnly?{preset:!defaults&&value?.preset==='extended'?'extended':'model',autoCompact:true,...(!defaults&&value?.compactAtTokens?{compactAtTokens:value.compactAtTokens}:{})}:automaticCompaction?{...value,autoCompact:true}:value);f.preset.value=base.preset;f.window.value=base.preset==='custom'?String(base.windowTokens??''):'';f.auto.checked=base.autoCompact;f.trigger.value=String(base.compactAtTokens??'');f.recent.value=String(base.keepRecentTokens??'');f.reserve.value=String(base.outputReserveTokens??'');f.headroom.value=String(base.headroomTokens??'');f.advanced.open=base.outputReserveTokens!==undefined||base.headroomTokens!==undefined;dirty=false;revision++;draw();}
  function changed(){dirty=true;revision++;draw();persistDrafts();onChange(draft(),revision);}
  function setExpanded(value,{focus=false}={}){expanded=!calculatedOnly&&Boolean(value)&&(!meterOnly||defaults||canEditUnverifiedWindow());draw();if(focus&&expanded)(info.automaticOnly?(f.nativeReset.hidden?f.toggle:f.nativeReset):f.preset).focus();if(!expanded&&!defaults)onClose();}
  f.toggle.addEventListener('click',()=>setExpanded(!expanded));
  f.point?.addEventListener('change',()=>{f.trigger.value=f.point.value;changed();});
  f.nativeReset.addEventListener('click',()=>{if(destroyed||!info.automaticOnly||f.nativeReset.hidden||f.nativeReset.disabled)return;load({});changed();});
  for(const input of [f.preset,f.auto])input.addEventListener('change',changed);
  for(const input of [f.window,f.trigger,f.recent,f.reserve,f.headroom])input.addEventListener('input',changed);
  mount.addEventListener('keydown',event=>{if(event.key==='Escape'&&!defaults){event.preventDefault();event.stopPropagation();setExpanded(false);}else if(event.key==='Enter'&&event.target?.matches?.('input[type="number"],input[type="text"]')){event.preventDefault();event.stopPropagation();}});
  f.compressNow?.addEventListener('click',()=>{
    if(destroyed||!f.compressNow||f.compressNow.hidden||f.compressNow.disabled)return;
    if(api?.compress){const outcome=api.compress();if(outcome?.accepted===false&&outcome.reason){if(f.feedback){f.feedback.textContent=outcome.reason;f.feedback.dataset.error='true';f.result.hidden=false;draw();}return;}return;}
    const reason=snapshot.loading?'Loading saved conversation…':snapshot.busy?'Wait for the current action to finish.':snapshot.readonly?'Restore this conversation before compressing it.':snapshot.target?.reason||snapshot.reason||(!snapshot.target?'Send a message to create a saved conversation first.':'');
    if(reason||!snapshot.target){if(f.feedback){f.feedback.textContent=reason||'No saved conversation to compress.';f.feedback.dataset.error='true';f.result.hidden=false;draw();}return;}
    const targetInfo=contextModelInfo(snapshot.status||{},snapshot.target?.model||snapshot.model||'default');
    if(targetInfo.automaticOnly&&!targetInfo.supportsManualCompaction){if(f.feedback){f.feedback.textContent=nativeContextReason;f.feedback.dataset.error='true';f.result.hidden=false;draw();}return;}
    void compaction?.start({...snapshot.target});
  });
  f.stop?.addEventListener('click',()=>{if(!f.stop.hidden&&!f.stop.disabled)void compaction?.stop(snapshot.target?.key);});
  load({});
  return {
    load,
    selectPreset(preset){
      if(!['model','extended'].includes(preset))throw Error('Choose a normal or Long Context model.');
      if(destroyed)return false;
      // An explicit named model choice replaces old manual budgets. Merely
      // rendering or reopening a conversation keeps those saved values intact.
      load({preset,autoCompact:automaticCompaction||draft().autoCompact});
      changed();return true;
    },
    get value(){return draft();},
    select(key,value){
      if(key===owner){if(!dirty)load(value);return;}
      if(owner!==null){
        if(dirty)drafts.set(owner,captureDraft());
        else drafts.delete(owner);
      }
      owner=key;const remembered=drafts.get(key);
      if(!remembered){load(value);return;}
      base={...remembered.base};f.preset.value=remembered.preset;f.window.value=remembered.window;f.auto.checked=remembered.auto;f.trigger.value=remembered.trigger;f.recent.value=remembered.recent;f.reserve.value=remembered.reserve;f.headroom.value=remembered.headroom;f.advanced.open=remembered.advanced;dirty=true;revision++;draw();
    },
    commit(key,value,expectedRevision){
      if(key===owner){if(expectedRevision!==undefined&&revision!==expectedRevision)return false;drafts.delete(key);load(value);persistDrafts();return true;}
      const remembered=drafts.get(key);if(expectedRevision!==undefined&&remembered&&remembered.revision!==expectedRevision)return false;
      drafts.delete(key);persistDrafts();return true;
    },
    reconcile(value){if(!dirty)load(value);},
    update(value={}){snapshot={...snapshot,...value};info=contextModelInfo(snapshot.status||{},snapshot.model||'default');if(meterOnly&&!defaults&&!canEditUnverifiedWindow())expanded=false;draw();},
    open(){setExpanded(true,{focus:true});},
    close(){setExpanded(false);},
    compress(){
      if(destroyed||!compaction)return{accepted:false,reason:'Context compression is unavailable.'};
      if(compaction.state(snapshot.target?.key)?.pending)return{accepted:true,pending:true};
      const targetInfo=contextModelInfo(snapshot.status||{},snapshot.target?.model||snapshot.model||'default');
      if(targetInfo.automaticOnly&&!targetInfo.supportsManualCompaction)return{accepted:false,reason:nativeContextReason};
      const reason=snapshot.loading?'Loading saved conversation…':snapshot.busy?'Wait for the current action to finish.':snapshot.readonly?'Restore this conversation before compressing it.':snapshot.target?.reason||snapshot.reason||(!snapshot.target?'Send a message to create a saved conversation first.':'');
      if(reason)return{accepted:false,reason};
      void compaction.start({...snapshot.target});return{accepted:true};
    },
    stop(){return compaction?.stop(snapshot.target?.key);},
    read(){
      const value=validateContextOptions(draft(),info);
      // Defaults Save submits the whole form; null clears an earlier override
      // while an omitted key in an ordinary runtime patch intentionally keeps it.
      if(defaults)for(const key of Object.keys(bounds))if(value[key]===undefined)value[key]=null;
      return value;
    },
    get dirty(){return dirty;},get revision(){return revision;},
    isCompacting(){return compaction?.state(snapshot.target?.key)?.pending===true;},
    operation(key){return compaction?.state(key);},
    destroy(){destroyed=true;drafts.clear();compaction?.destroy();mount.innerHTML='';},
  };
}
