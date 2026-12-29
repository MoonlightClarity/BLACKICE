import { browseModels, groupModels, modelIsDefaultPickerVisible, modelProvider } from '../../model-browser.mjs';
import { readyDisabledProvider, retiredAccountModel, retiredAccountProvider } from '../../provider-availability.mjs';
import { PROVIDER_PRESETS, getProviderPreset } from '../../provider-catalog.mjs';

const PAGE=80;
// The rented GPU bills while it runs, so it is only ever started from its settings.
const CLOUD='remote_gpu',CLOUD_SETUP='remote-gpu';
const accountModelRoutes=new Map([
  ['google-account','/api/providers/gemini-account/models'],
  ['minimax-account','/api/providers/minimax-account/models'],
  ['claude-code-account','/api/providers/claude-code-account/models'],
]);
const idOf=model=>model?.value??model?.id??model?.model;
const baseNameOf=model=>model?.displayName||model?.name||model?.label||model?.id;
const nameOf=(model,{shortcut=true}={})=>{const name=baseNameOf(model);return shortcut&&model?.shortcut==='local'&&!String(name).startsWith('Local · ')?'Local · '+name:name;};
const unavailableReason=model=>[model?.availabilityReason,model?.error].find(value=>typeof value==='string'&&value.trim())||'This model is unavailable.';
const noop=()=>({update(){},close(){},destroy(){}});
// Only fields used by rendering/search/availability belong in the repaint key.
// Live request diagnostics and catalog observation timestamps must not detach
// the control a person is using while another conversation runs.
const pickerModelFields=['id','model','value','displayName','name','label','providerId','providerName','alias','historical','shortcut','disabled','available','availabilityReason','error','aliases','publisher','publisherId','publisher_id','publisherName','publisher_name'];
const pickerProviderFields=['id','providerId','name','displayName','label','type','preset','baseUrl','enabled','credentialsReady','requiresApiKey','hasApiKey','headerNames'];

/** The native select owns the chosen value and its existing change handler. */
export function createGroupedModelPicker({select,label='Model',onEnableProvider,onSetupProvider,onBeforeSelect,onOpenAvailability,onRemoveModel,api,notify=()=>{}}={}){
  const doc=select?.ownerDocument,owner=select?.parentElement;
  if(!select||!doc?.body||!owner)return noop();
  const create=(tag,className,value)=>{const node=doc.createElement(tag);if(className)node.className=className;if(value!==undefined)node.textContent=value;return node;};
  const button=(className,value)=>{const node=create('button',className,value);node.setAttribute('type','button');return node;};
  const wrapper=create('div','next-model-picker'),trigger=button('next-model-picker-trigger'),title=create('span','next-model-picker-title'),subtitle=create('span','next-model-picker-subtitle');
  const triggerText=create('span','next-model-picker-trigger-text'),chevron=create('span','next-model-picker-chevron','▾');chevron.setAttribute('aria-hidden','true');triggerText.append(title,subtitle);trigger.append(triggerText,chevron);wrapper.append(trigger);owner.append(wrapper);
  const panel=create('section','next-model-picker-panel'),header=create('header','next-model-picker-header'),heading=create('strong','',`Choose ${label.toLowerCase()}`),dismiss=button('next-model-picker-dismiss','Close');header.append(heading,dismiss);
  const search=create('input','next-field next-model-picker-search');search.setAttribute('type','search');search.setAttribute('maxlength','200');search.setAttribute('autocomplete','off');search.setAttribute('placeholder','Search models or providers');search.setAttribute('aria-label','Search models or providers');
  const current=create('p','next-model-picker-current'),results=create('div','next-model-picker-results'),summary=create('p','next-model-picker-summary');summary.setAttribute('role','status');summary.setAttribute('aria-live','polite');
  panel.append(header,search,current,results,summary);panel.hidden=true;panel.setAttribute('role','dialog');panel.setAttribute('aria-label',`Choose ${label.toLowerCase()}`);panel.id=`${select.id||'next-model'}-picker`;trigger.setAttribute('aria-haspopup','dialog');trigger.setAttribute('aria-expanded','false');trigger.setAttribute('aria-controls',panel.id);doc.body.append(panel);
  const wasHidden=select.hidden;select.hidden=true;
  let opened=false,destroyed=false,models=[],status={},selected=select.value,signature='',expanded=new Map(),hiddenExpanded=false,setupExpanded=false,limits=new Map(),activating=null,activationError='',openRevision=0,unavailable={};
  const providerOptions=()=>({providers:[...(status.providers||[]),...(status.subscriptionProviders||[])],defaultProviderId:'codex'});
  const hiddenProviders=()=>Array.isArray(status.runtimeSettings?.hiddenModelProviders)?status.runtimeSettings.hiddenModelProviders.filter(id=>!retiredAccountProvider(status,id)):[];
  let pendingAction=false,actionMessage='',visibilityRevision=0;
  const visibilityKey=()=>JSON.stringify([...hiddenProviders()].sort());
  const cloudLabel=()=>status.remoteGpu?.label||(status.providers||[]).find(p=>p.id===CLOUD)?.name||'Remote GPU';
  const providerLabel=id=>id===CLOUD?cloudLabel():id==='codex'?'Codex':providerOptions().providers.find(p=>p.id===id)?.name||id;
  const accountModelRoute=id=>(status.providers||[]).some(provider=>provider.id===id)?undefined:accountModelRoutes.get(id);
  function refreshProvider(id){
    if(id===CLOUD)return api('/api/remote-gpu/refresh','POST',{});
    if(id==='codex')return api('/api/codex/models?refresh=true','GET',undefined,{deadlineMs:120000});
    const accountRoute=accountModelRoute(id);
    if(accountRoute)return api(accountRoute,'POST',{});
    return api('/api/providers/'+encodeURIComponent(id)+'/models','POST',{refresh:true,pruneUnlisted:true,limit:1},{deadlineMs:120000});
  }
  async function providerAction(id,action){
    if(!api||pendingAction||destroyed||activating||!opened||select.disabled)return;const visibilityAtStart=visibilityRevision;pendingAction=true;actionMessage=action==='refresh'?'Refreshing '+providerLabel(id)+' catalog…':'Updating provider visibility…';render();
    try{
      if(action==='refresh'){
        const result=await refreshProvider(id);
        if(result?.available===false||result?.catalogAvailable===false||result?.modelCatalog?.stale){actionMessage=providerLabel(id)+' refresh incomplete. Previous catalog retained if available.';notify(actionMessage,true);}
        else{const removed=result?.prunedModels?.length||0;actionMessage=providerLabel(id)+(removed?' catalog refreshed; '+removed+' obsolete model ID'+(removed===1?'':'s')+' removed.':' catalog refreshed. Saved selections are current.');notify(actionMessage);}
      }else{
        const saved=await api('/api/runtime/settings/model-provider-visibility','POST',{providerId:id,hidden:action==='hide'});
        // The live settings stream may already have delivered a later save
        // from another window. Do not roll its visibility back with this reply.
        if(visibilityAtStart===visibilityRevision && Array.isArray(saved?.hiddenModelProviders)){
          status={...status,runtimeSettings:{...status.runtimeSettings,hiddenModelProviders:saved.hiddenModelProviders}};signature='';
        }
        actionMessage=providerLabel(id)+(action==='hide'?' hidden. Restore below.':' restored.');notify(actionMessage);
      }
    }catch(error){actionMessage=(error?.message||'Provider action failed.');notify(actionMessage,true);}
    finally{pendingAction=false;if(!destroyed)render();}
  }
  function actionButton(id,action,label){const control=button('next-model-picker-provider-action',label);control.dataset.providerAction=action;control.dataset.providerId=id;control.disabled=pendingAction||Boolean(activating);control.setAttribute('aria-label',label+' '+providerLabel(id));control.addEventListener('click',event=>{event.preventDefault();event.stopPropagation?.();return providerAction(id,action);});return control;}
  const canRefresh=id=>id===CLOUD||id==='codex'||accountModelRoute(id)||(status.providers||[]).some(p=>p.id===id&&!['llamacpp','ollama','lmstudio'].includes(p.preset));
  function providerActions(id){const actions=create('span','next-model-picker-provider-actions');if(canRefresh(id))actions.append(actionButton(id,'refresh','Refresh'));actions.append(actionButton(id,'hide','Hide'));return actions;}
  const options=()=>({...providerOptions(),query:search.value,hiddenModelProviders:hiddenProviders()});
  const localReason=model=>unavailable[model?.id==='default'?status.defaultModel:model?.id];
  const available=model=>Boolean(model)&&!localReason(model)&&model.disabled!==true&&model.available!==false;
  const isCloud=model=>String(model?.id||'').startsWith(CLOUD+'::');
  const canEnable=model=>!isCloud(model)&&!localReason(model)&&!model?.historical&&typeof onEnableProvider==='function'&&Boolean(readyDisabledProvider(status,model?.id));
  const hasPreset=preset=>(status.providers||[]).some(provider=>{
    const saved=getProviderPreset(provider.preset);
    if(saved&&saved.id!=='compatible')return saved.id===preset.id;
    return Boolean(preset.baseUrl)&&provider.type===preset.type&&String(provider.baseUrl||'').replace(/\/+$/,'')===preset.baseUrl.replace(/\/+$/,'');
  });
  const setupProviders=()=>typeof onSetupProvider==='function'?[
    ...(status.remoteGpu&&!status.remoteGpu.deprecated&&!hiddenProviders().includes(CLOUD)?[{id:CLOUD_SETUP,name:status.remoteGpu.model,cloud:true,disconnected:status.remoteGpu.disconnected===true}]:[]),
    ...(status.localModelProfile?.available&&status.localModelProfile.offerSetup&&!hiddenProviders().includes(status.localModelProfile.providerId||'local_llamacpp')?[{id:'local',name:'MiniCPM for Local',localSetup:true}]:[]),
    ...PROVIDER_PRESETS.filter(preset=>!preset.hidden&&!preset.deprecated&&(preset.id==='compatible'||!hasPreset(preset)))
      .map(preset=>({id:'preset:'+preset.id,name:preset.name,requiresApiKey:preset.requiresApiKey,localEndpoint:/^http:\/\/127\.0\.0\.1(?::|\/)/.test(preset.baseUrl)})),
  ]:[];
  async function setupProvider(id){
    if(activating||!opened||destroyed||select.disabled||!setupProviders().some(provider=>provider.id===id))return;
    const revision=openRevision;activating='setup:'+id;activationError='';render();
    try{if(await onSetupProvider(id)===false)return;if(opened&&revision===openRevision)close({restoreFocus:false});}
    catch(error){if(!destroyed&&opened&&revision===openRevision)activationError=error?.message||(id==='local'?'Local model settings could not open.':'Model connection settings could not open.');}
    finally{activating=null;if(!destroyed&&opened)render();}
  }
  function setChildren(node,...children){while(node.children.length)node.children[0].remove();node.textContent='';node.append(...children);}
  function position(){
    if(!opened)return;const viewport=doc.defaultView||globalThis.window||{},width=viewport.innerWidth||1024,height=viewport.innerHeight||768,anchor=trigger.getBoundingClientRect(),margin=12,gap=8;
    const above=anchor.top-margin-gap,below=height-anchor.bottom-margin-gap;
    panel.style.width=`${Math.max(240,Math.min(520,width-margin*2))}px`;panel.style.maxHeight=`${Math.max(120,Math.min(580,height-margin*2,Math.max(above,below)))}px`;
    const bounds=panel.getBoundingClientRect();panel.style.left=`${Math.max(margin,Math.min(anchor.left,width-bounds.width-margin))}px`;panel.style.top=`${Math.max(margin,above>below?anchor.top-bounds.height-gap:Math.min(anchor.bottom+gap,height-bounds.height-margin))}px`;
  }
  function refreshTrigger(){
    const choice=models.find(model=>model.id===selected),provider=choice&&!choice.alias&&!choice.historical?modelProvider(choice,providerOptions()):null;
    title.textContent=nameOf(choice)||selected||'Choose a model';
    subtitle.textContent=provider?.label||'';
    trigger.disabled=select.disabled;trigger.setAttribute('aria-label',`${label}: ${title.textContent}${subtitle.textContent?'. '+subtitle.textContent:''}. Choose model`);
    current.textContent=`Selected: ${title.textContent}${subtitle.textContent?' · '+subtitle.textContent:''}`;
    if(opened&&select.disabled)close({restoreFocus:false});
  }
  function commit(id){
    const model=models.find(row=>row.id===id);if(!opened||destroyed||select.disabled||!available(model))return;
    if(!Array.from(select.options||select.children).some(option=>option.value===id))return;
    select.value=id;if(select.value!==id)return;selected=id;refreshTrigger();close();
    const ChangeEvent=doc.defaultView?.Event||globalThis.Event;select.dispatchEvent(new ChangeEvent('change',{bubbles:true}));
  }
  async function choose(id){
    const model=models.find(row=>row.id===id);
    if(activating||!opened||destroyed||select.disabled)return;
    if(available(model)){
      if(typeof onBeforeSelect!=='function'){commit(id);return;}
      const revision=openRevision,original=select.value;activating=id;activationError='';render();
      try{await onBeforeSelect(model);if(!destroyed&&opened&&revision===openRevision&&!select.disabled&&select.value===original)commit(id);}
      catch(error){if(!destroyed&&opened&&revision===openRevision)activationError=error?.message||'Model could not be activated.';}
      finally{activating=null;if(!destroyed&&opened)render();}
      return;
    }
    if(!canEnable(model))return;
    const revision=openRevision,original=select.value;activating=id;activationError='';render();
    try{
      const fresh=await onEnableProvider(id);
      if(!fresh||destroyed||!opened||revision!==openRevision||select.disabled||select.value!==original)return;
      if(!available(models.find(row=>row.id===id)))throw Error('This model is still unavailable. Check its connection in Settings > Models.');
      if(typeof onBeforeSelect==='function')await onBeforeSelect(models.find(row=>row.id===id));
      if(!destroyed&&opened&&revision===openRevision&&!select.disabled&&select.value===original)commit(id);
    }catch(error){if(!destroyed&&opened&&revision===openRevision)activationError=error?.message||'Connection could not be enabled. Open Settings > Models.';}
    finally{activating=null;if(!destroyed&&opened)render();}
  }
  function removable(model){
    if(typeof onRemoveModel!=='function'||model?.historical||model?.alias)return null;
    const at=model.id.indexOf('::');
    if(at<1)return null;
    const providerId=model.id.slice(0,at),id=model.id.slice(at+2);
    const locations={llamacpp:'8080',ollama:'11434',lmstudio:'1234'};
    const provider=(status.providers||[]).find(row=>row.id===providerId);
    if(!provider||!Object.hasOwn(locations,provider.preset)||provider.type!=='compatible'||
        provider.baseUrl!==`http://127.0.0.1:${locations[provider.preset]}/v1`||!provider.models?.some(item=>item.id===id))return null;
    return {providerId,model:id};
  }
  async function remove(id){
    const target=removable(models.find(model=>model.id===id));
    if(!target||activating||!opened||destroyed||select.disabled)return;
    const revision=openRevision;activating='remove:'+id;activationError='';
    // The button is re-rendered and disabled while the mutation is pending.
    search.focus({preventScroll:true});render();
    try{await onRemoveModel(target);}
    catch(error){if(!destroyed&&opened&&revision===openRevision)activationError=error?.message||'Could not remove this local model.';}
    finally{activating=null;if(!destroyed&&opened)render();}
  }
  function modelRow(model,{asShortcut=true}={}){
    const enable=!available(model)&&canEnable(model),entry=create('div','next-model-picker-entry'),row=button('next-model-picker-option');row.dataset.modelValue=model.id;row.dataset.modelShortcut=asShortcut&&model.shortcut?model.shortcut:'';row.setAttribute('aria-pressed',String(model.id===selected));row.disabled=Boolean(activating)||(!available(model)&&!enable);
    const displayName=nameOf(model,{shortcut:asShortcut}),body=create('span','next-model-picker-option-body');body.append(create('strong','',displayName));
    if(enable){body.append(create('small','',activating===model.id?'Enabling connection…':'Enable connection'));row.setAttribute('aria-description','Enable this saved API connection and select this model.');}
    else if(!available(model)){
      const reason=localReason(model);
      row.setAttribute('aria-description',reason||unavailableReason(model));
      if(reason)body.append(create('small','',reason));
    }
    const checked=create('span','next-model-picker-selected',model.id===selected?'✓':'');checked.setAttribute('aria-hidden','true');row.append(body,checked);row.addEventListener('click',event=>{event.preventDefault();if(typeof onBeforeSelect==='function'&&available(model)){void choose(model.id);return;}return choose(model.id);});entry.append(row);
    if(removable(model)){
      const removeButton=button('next-model-picker-remove','Remove');
      removeButton.dataset.modelRemove=model.id;
      removeButton.disabled=Boolean(activating);
      removeButton.title='Remove from picker; keep the model file';
      removeButton.setAttribute('aria-label','Remove '+displayName+' from the model picker');
      removeButton.addEventListener('click',event=>{event.preventDefault();return remove(model.id);});
      entry.classList.add('next-model-picker-entry-removable');entry.append(removeButton);
    }
    return entry;
  }
  function render(){
    if(!opened)return;
    const prior=doc.activeElement,focusValue=prior?.dataset?.modelValue,focusShortcut=prior?.dataset?.modelShortcut,focusProvider=prior?.dataset?.modelProvider,focusSetup=prior?.dataset?.modelSetupProvider,focusRemove=prior?.dataset?.modelRemove,focusSection=prior?.dataset?.modelPickerSection,focusAction=prior?.dataset?.providerAction,focusActionProvider=prior?.dataset?.providerId,focusMore=prior?.dataset?.modelMore,restore=results.contains(prior);
    const scrollTop=results.scrollTop,scrollLeft=results.scrollLeft;
    // Preserve the exact historical selection in the trigger, but never list
    // a retired native CLI as a new model choice, even with a stale catalog.
    const selectable=models.filter(model=>modelIsDefaultPickerVisible(model)&&!model.historical&&!retiredAccountModel(status,model.id));
    setChildren(results);const filter=options(),entries=browseModels(selectable.filter(model=>!model.alias),filter),allGroups=groupModels(entries,{...providerOptions(),mode:'connection'});
    // A Local shortcut keeps its concrete provider identity and all ordinary
    // visibility, availability, activation and removal checks, while remaining
    // selectable inside its provider group as well.
    const cloud=entries.filter(isCloud);
    const local=entries.filter(model=>model.shortcut==='local'),groups=allGroups.filter(group=>group.id!==CLOUD&&group.models.length);
    const aliases=selectable.filter(model=>model.alias&&(model.id!=='codex'||!hiddenProviders().includes('codex'))&&(!search.value.trim()||`${model.label} ${model.id}`.toLowerCase().includes(search.value.trim().toLowerCase())));
    const shortcuts=[...aliases,...local];
    if(shortcuts.length){const defaults=create('div','next-model-picker-aliases');defaults.setAttribute('aria-label','Default model choices');for(const model of shortcuts)defaults.append(modelRow(model,{asShortcut:true}));results.append(defaults);}
    const query=search.value.trim().toLowerCase().split(/\s+/).filter(Boolean),connections=setupProviders().filter(provider=>query.every(word=>(provider.name+' '+provider.id+(provider.cloud?' remote cloud gpu google colab':'')).toLowerCase().includes(word)));
    const setupRow=provider=>{
      const row=button('next-model-picker-option'),body=create('span','next-model-picker-option-body');row.dataset.modelSetupProvider=provider.id;row.disabled=Boolean(activating);
      const description=provider.cloud?'Uses Colab units · start or check it in Models settings':provider.localSetup?'Verified model setup':provider.localEndpoint?'Local model endpoint':provider.requiresApiKey?'API connection · API key required':'API connection';
      body.append(create('strong','',`Set up ${provider.name}`),create('small','',description));row.append(body);
      if(provider.cloud)body.children[0].textContent=provider.name;
      row.setAttribute('aria-description',provider.cloud?'Open remote GPU settings without changing the selected model.':provider.localSetup?'Open local model settings without changing the selected model.':'Open API connection settings without changing the selected model.');
      row.addEventListener('click',event=>{event.preventDefault();return setupProvider(provider.id);});return row;
    };
    const localSetups=connections.filter(provider=>provider.localSetup),apiSetups=connections.filter(provider=>!provider.localSetup&&!provider.cloud);
    // A group like any other connection, in its alphabetical place, whether or not the GPU is running.
    const cloudSetup=connections.find(provider=>provider.cloud),running=cloud.filter(available),listed=[...groups];
    if(running.length||cloudSetup){const at=listed.findIndex(group=>group.label.localeCompare(cloudLabel())>0);listed.splice(at<0?listed.length:at,0,{id:CLOUD,label:cloudLabel(),models:running,setup:running.length?null:cloudSetup});}
    if(localSetups.length){const section=create('div','next-model-picker-aliases');section.setAttribute('aria-label','Local model setup');for(const provider of localSetups)section.append(setupRow(provider));results.append(section);}
    for(const group of listed){
      const details=create('details','next-model-picker-group'),caption=create('summary','next-model-picker-group-title'),name=create('span','',group.label),count=create('span','next-model-picker-count',group.setup?(group.setup.disconnected?'Not connected':'Off'):`${group.models.length} model${group.models.length===1?'':'s'}`),body=create('div','next-model-picker-group-models');caption.dataset.modelProvider=group.id;caption.append(name,count);details.append(caption,body);details.dataset.modelProvider=group.id;if(api)caption.append(providerActions(group.id));
      const populate=()=>{
        setChildren(body);if(!details.open)return;const limit=limits.get(group.id)||PAGE;
        if(group.setup)body.append(setupRow(group.setup));
        for(const model of group.models.slice(0,limit))body.append(modelRow(model,{asShortcut:false}));
        if(group.models.length>limit){
          const more=button('next-model-picker-more',`Show more (${group.models.length-limit} remaining)`);
          more.dataset.modelMore=group.id;
          more.addEventListener('click',event=>{
            event.preventDefault();
            limits.set(group.id,limit+PAGE);
            populate();
            const firstNewOption=Array.from(body.querySelectorAll('[data-model-value]')).slice(limit).find(option=>!option.disabled);
            (firstNewOption||body.querySelector('[data-model-more]')||caption).focus();
            position();
          });
          body.append(more);
        }
      };
      details.open=expanded.has(group.id)?expanded.get(group.id):Boolean(search.value.trim());details.addEventListener('toggle',event=>{if(event.target!==details)return;expanded.set(group.id,details.open);populate();position();});results.append(details);populate();
    }
    if(api){
      const shown=new Set(listed.map(group=>group.id)),withModels=new Set(allGroups.map(group=>group.id));
      for(const provider of [{id:'codex',name:'Codex'},...(status.subscriptionProviders||[]),...(status.providers||[])]){
        if(provider.id===CLOUD||retiredAccountProvider(status,provider.id)||shown.has(provider.id)||hiddenProviders().includes(provider.id)||!query.every(word=>(providerLabel(provider.id)+' '+provider.id).toLowerCase().includes(word)))continue;
        if(provider.id!=='codex'&&!canRefresh(provider.id)&&!withModels.has(provider.id))continue;
        shown.add(provider.id);const empty=create('div','next-model-picker-empty-provider');empty.append(create('span','',providerLabel(provider.id)),providerActions(provider.id));results.append(empty);
      }
      const matchingHidden=hiddenProviders().filter(id=>query.every(word=>(providerLabel(id)+' '+id).toLowerCase().includes(word)));
      if(matchingHidden.length){const hidden=create('details','next-model-picker-hidden'),caption=create('summary','next-model-picker-section-title', 'Hidden providers ('+matchingHidden.length+')');caption.dataset.modelPickerSection='hidden';hidden.append(caption);hidden.open=Boolean(query.length)||hiddenExpanded;hidden.addEventListener('toggle',event=>{if(event.target===hidden){if(!query.length)hiddenExpanded=hidden.open;position();}});for(const id of matchingHidden){const item=create('div','next-model-picker-empty-provider');item.append(create('span','',providerLabel(id)),actionButton(id,'restore','Restore'));hidden.append(item);}results.append(hidden);}
    }
    if(apiSetups.length){
      const section=create('details','next-model-picker-setup'),caption=create('summary','next-model-picker-section-title','Add a provider ('+apiSetups.length+')'),body=create('div','next-model-picker-group-models');
      caption.dataset.modelPickerSection='setup';section.setAttribute('aria-label','Provider setup');section.append(caption,body);
      section.open=Boolean(search.value.trim())||setupExpanded;
      for(const provider of apiSetups)body.append(setupRow(provider));
      section.addEventListener('toggle',event=>{if(event.target===section){setupExpanded=section.open;position();}});results.append(section);
    }
    const hiddenCount=api?hiddenProviders().filter(id=>query.every(word=>(providerLabel(id)+' '+id).toLowerCase().includes(word))).length:0;
    let countText=entries.length?entries.length+' '+(query.length?'matching':'visible')+' model'+(entries.length===1?'':'s')+' across '+allGroups.length+' connection'+(allGroups.length===1?'':'s')+'.':hiddenCount?(query.length?'No visible models match.':'No visible models.'):connections.length?'Set up a connection to load its model catalog.':'No matching models. Try another search.';
    if(hiddenCount)countText+=' '+hiddenCount+' hidden connection'+(hiddenCount===1?'':'s')+(query.length?(hiddenCount===1?' matches.':' match.'):'.')+' Restore in Hidden providers.';
    summary.textContent=activationError||actionMessage||(activating?(activating.startsWith('remove:')?'Removing local model.':activating.startsWith('setup:')?'Opening model settings.':'Preparing the selected model.'):countText);
    if(restore){
      const target=focusAction?Array.from(results.querySelectorAll('[data-provider-action]')).find(node=>node.dataset.providerAction===focusAction&&node.dataset.providerId===focusActionProvider):focusValue?(Array.from(results.querySelectorAll('[data-model-value]')).find(node=>node.dataset.modelValue===focusValue&&node.dataset.modelShortcut===focusShortcut)||Array.from(results.querySelectorAll('[data-model-value]')).find(node=>node.dataset.modelValue===focusValue)):focusProvider?Array.from(results.querySelectorAll('summary')).find(node=>node.dataset.modelProvider===focusProvider):focusSetup?Array.from(results.querySelectorAll('[data-model-setup-provider]')).find(node=>node.dataset.modelSetupProvider===focusSetup):focusRemove?Array.from(results.querySelectorAll('[data-model-remove]')).find(node=>node.dataset.modelRemove===focusRemove):focusSection?Array.from(results.querySelectorAll('summary')).find(node=>node.dataset.modelPickerSection===focusSection):focusMore?Array.from(results.querySelectorAll('[data-model-more]')).find(node=>node.dataset.modelMore===focusMore):null;
      (target&&!target.disabled?target:search).focus({preventScroll:true});
    }
    position();results.scrollTop=scrollTop;results.scrollLeft=scrollLeft;
  }
  function close({restoreFocus=true}={}){if(!opened)return;const owned=panel.contains(doc.activeElement);opened=false;openRevision++;panel.hidden=true;trigger.setAttribute('aria-expanded','false');if(restoreFocus&&owned&&!destroyed)trigger.focus({preventScroll:true});}
  async function refreshAvailability(revision){
    if(typeof onOpenAvailability!=='function')return;
    try{
      const result=await onOpenAvailability(models);
      if(destroyed||!opened||revision!==openRevision)return;
      const next=result||{};
      if(JSON.stringify(next)!==JSON.stringify(unavailable)){unavailable=next;render();}
    }catch{/* Keep the prior check; the backend will still validate a load. */}
  }
  function open(){if(destroyed||select.disabled)return;if(opened){close();return;}opened=true;openRevision++;activationError='';actionMessage='';expanded=new Map();hiddenExpanded=false;setupExpanded=false;limits=new Map();search.value='';panel.hidden=false;trigger.setAttribute('aria-expanded','true');render();search.focus({preventScroll:true});void refreshAvailability(openRevision);}
  const onTrigger=event=>{event.preventDefault();open();};
  const onTriggerKey=event=>{if(['ArrowDown','ArrowUp'].includes(event.key)){event.preventDefault();if(!opened)open();}};
  const onFilter=()=>{expanded.clear();limits.clear();results.scrollTop=0;results.scrollLeft=0;render();};
  const visibleInDetails=node=>{let child=node,parent=node.parentElement;while(parent&&parent!==results){if(parent.tagName==='DETAILS'&&!parent.open&&child.tagName!=='SUMMARY')return false;child=parent;parent=parent.parentElement;}return true;};
  const onKey=event=>{
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close();return;}
    if(event.isComposing||!['ArrowDown','ArrowUp'].includes(event.key))return;
    if(event.target!==search&&!results.contains(event.target))return;
    const targets=Array.from(results.querySelectorAll('summary,[data-model-value],[data-model-more],[data-model-setup-provider],[data-model-remove],[data-provider-action]')).filter(node=>!node.disabled&&visibleInDetails(node));
    if(!targets.length)return;event.preventDefault();const current=targets.indexOf(doc.activeElement),next=event.key==='ArrowDown'?(current+1)%targets.length:(current<=0?targets.length-1:current-1);targets[next].focus();
  };
  const onOutside=event=>{if(opened&&!panel.contains(event.target)&&!trigger.contains(event.target))close({restoreFocus:false});};
  const onDismiss=event=>{event.preventDefault();close();};
  const onSelect=()=>{selected=select.value;refreshTrigger();if(opened)render();};
  trigger.addEventListener('click',onTrigger);trigger.addEventListener('keydown',onTriggerKey);dismiss.addEventListener('click',onDismiss);search.addEventListener('input',onFilter);panel.addEventListener('keydown',onKey);select.addEventListener('change',onSelect);doc.addEventListener('pointerdown',onOutside,true);doc.addEventListener('focusin',onOutside,true);const viewport=doc.defaultView||globalThis.window;viewport?.addEventListener?.('resize',position);
  return{
    update({models:choices=[],status:nextStatus={},selected:nextSelected=select.value}={}){
      if(destroyed)return;const priorVisibility=visibilityKey();status=nextStatus||{};selected=nextSelected;if(visibilityKey()!==priorVisibility)visibilityRevision++;
      const catalog=new Map();for(const model of status.models||[]){if(model.id)catalog.set(model.id,model);if(model.model)catalog.set(model.model,model);}
      const seen=new Set();models=[];for(const choice of choices){const id=idOf(choice);if(!id||seen.has(id))continue;seen.add(id);const metadata=catalog.get(id)||{},alias=id==='default'||id==='codex';models.push({...metadata,...choice,id,alias,label:choice.label||metadata.displayName||id,available:choice.disabled===true?false:choice.available??metadata.available??(alias||catalog.has(id))});}
      if(selected&&!seen.has(selected))models.push({id:selected,label:selected,available:false,disabled:true,alias:selected==='default'||selected==='codex'});
      refreshTrigger();
      const providerState=providerOptions().providers.map(provider=>[...pickerProviderFields.map(key=>provider[key]),(provider.models||[]).map(model=>model.id)]);
      const local=status.localModelProfile||{};
      const next=JSON.stringify([models.map(model=>pickerModelFields.map(key=>model[key])),providerState,[local.available,local.offerSetup,local.providerId],status.remoteGpu,hiddenProviders(),status.defaultModel,selected]);
      if(next!==signature){signature=next;if(opened)render();}
    },close,
    destroy(){if(destroyed)return;close({restoreFocus:false});destroyed=true;select.hidden=wasHidden;wrapper.remove();panel.remove();select.removeEventListener('change',onSelect);doc.removeEventListener('pointerdown',onOutside,true);doc.removeEventListener('focusin',onOutside,true);viewport?.removeEventListener?.('resize',position);},
  };
}
