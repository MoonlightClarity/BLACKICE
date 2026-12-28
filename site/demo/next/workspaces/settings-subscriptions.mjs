import { createLocalModelSettings } from './settings-local-models.mjs';
import { createRemoteGpuSettings } from './settings-remote-gpu.mjs';
import { getProviderPreset } from '../../provider-catalog.mjs';

/** Native account settings stay separate from optional API connections. */
export function createSubscriptionModelSettings(props, createProvider) {
  const {mount,api}=props,doc=mount.ownerDocument;
  const element=(tag,cls,value='')=>{
    const node=doc.createElement(tag);
    if(cls)node.className=cls;
    node.textContent=value;
    return node;
  };
  const button=(id,label)=>{
    const node=element('button','',label);node.id=id;node.setAttribute('type','button');return node;
  };
  const header=element('section','next-card');
  header.hidden=true;
  header.append(
    element('h2','','Codex models & account'),
    element('p','next-help','Use your Codex account for native Codex models. Existing conversations retain the model and provider that originally created them.')
  );
  const list=element('div','next-stack');
  list.setAttribute('aria-label','Codex account status');
  const feedback=element('p','next-help','Checking Codex connection…');
  feedback.setAttribute('role','status');
  list.append(feedback);
  header.append(list);

  function createAccountCard({id,name,controlId,path,description}) {
    const card=element('section','next-card');
    const status=element('p','next-help');
    status.setAttribute('role','status');
    const actions=element('div','next-row');
    const refresh=button('next-provider-'+controlId+'-refresh','Refresh '+name+' models');
    const modelsList=element('p','next-help');
    actions.append(refresh);
    card.append(element('h2','',name+' models & account'),element('p','next-help',description),status,actions,modelsList);
    let busy=false,message='';
    const renderAccount=()=>{
      const stored=(currentStatus?.providers||[]).some(provider=>provider.id===id);
      const account=(currentStatus?.subscriptionProviders||[]).find(provider=>provider.id===id);
      const models=account?.models||[];
      refresh.disabled=busy||stored;
      if(stored)status.textContent='A saved API connection uses the ID '+id+'. Manage that connection in Add API.';
      else if(busy)status.textContent='Refreshing '+name+' models…';
      else if(message)status.textContent=message;
      else if(account?.available)status.textContent=name+' catalog loaded ('+models.length+' model'+(models.length===1?'':'s')+').';
      else status.textContent='Click Refresh '+name+' models to load models from your local '+name+' CLI.';
      modelsList.textContent=!stored&&models.length?'Models: '+models.map(model=>model.displayName||model.name||model.id).join(', '):'';
    };
    refresh.addEventListener('click',async()=>{
      if(destroyed||!active||refresh.disabled)return;
      busy=true;message='';renderAccount();
      try{
        const result=await api(path,'POST',{});
        if(destroyed)return;
        if(result?.available===false||result?.catalogAvailable===false||result?.modelCatalog?.stale){
          message=result.error?.message||(typeof result.error==='string'&&result.error)||result.message||name+' catalog is unavailable.';
        }else{
          const count=result?.models?.length||0;
          message='Loaded '+count+' '+name+' model'+(count===1?'':'s')+' from '+(result?.source||name)+'.';
        }
        props.onChanged?.();
        await load();
      }catch(error){message=error?.message||name+' refresh failed.';}
      finally{busy=false;if(!destroyed)renderAccount();}
    });
    return {card,render:renderAccount};
  }
  const antigravity=createAccountCard({
    id:'google-account',name:'Antigravity',controlId:'antigravity',path:'/api/providers/gemini-account/models',
    description:'Use models from your local Antigravity CLI (agy) account.'
  });
  const minimax=createAccountCard({
    id:'minimax-account',name:'MiniMax Code',controlId:'minimax',path:'/api/providers/minimax-account/models',
    description:'Use models from your local MiniMax Code account.'
  });
  const claudeCode=createAccountCard({
    id:'claude-code-account',name:'Claude Code',controlId:'claude-code',path:'/api/providers/claude-code-account/models',
    description:'Use models from your local Claude Code CLI (claude) account. Sign in first with claude auth login.'
  });
  const permission=element('input');
  permission.id='next-provider-minimax-full-permissions';
  permission.setAttribute('type','checkbox');
  const permissionLabel=element('label','next-row');
  permissionLabel.append(permission,element('span','','Allow MiniMax Code full permissions for ordinary BLACKICE chats on this computer'));
  const permissionStatus=element('p','next-help');
  permissionStatus.setAttribute('role','status');
  minimax.card.append(permissionLabel,permissionStatus);
  let savingPermissions=false;
  function renderPermissions(){
    const fullPermissions=currentStatus?.minimaxAccount?.fullPermissions;
    permissionLabel.hidden=typeof fullPermissions!=='boolean';
    permissionStatus.hidden=permissionLabel.hidden;
    permission.disabled=savingPermissions||permissionLabel.hidden;
    if(!savingPermissions)permission.checked=fullPermissions===true;
  }
  permission.addEventListener('change',async()=>{
    if(!active||destroyed||permission.disabled)return;
    const fullPermissions=permission.checked,revisionAtSave=revision;
    savingPermissions=true;permissionStatus.textContent='Saving MiniMax Code permissions…';renderPermissions();
    try{
      const saved=await api('/api/providers/minimax-account/permissions','POST',{fullPermissions});
      if(destroyed)return;
      if(revision===revisionAtSave){
        const confirmed=typeof saved?.fullPermissions==='boolean'?saved.fullPermissions:fullPermissions;
        currentStatus={...currentStatus,minimaxAccount:{...currentStatus?.minimaxAccount,fullPermissions:confirmed}};
      }
      permissionStatus.textContent='MiniMax Code permissions saved.';
      props.onChanged?.();
      await load();
    }catch(error){permissionStatus.textContent=error?.message||'Could not save MiniMax Code permissions.';}
    finally{savingPermissions=false;if(!destroyed)renderPermissions();}
  });

  const advanced=element('section','next-card');
  advanced.id='next-connect-another-endpoint';
  advanced.setAttribute('aria-label','API connections');
  const providerMount=element('div');
  advanced.append(providerMount);
  const localMount=element('div');
  const tabs=element('nav','next-settings-sections');tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label','Model configuration');
  const modelPanels=new Map(),tabButtons=new Map();let modelSection='accounts';
  for(const [id,title]of [['accounts','Accounts'],['local','Local models'],['api','Add API']]){const tab=button('next-models-tab-'+id,title);tab.setAttribute('role','tab');tab.setAttribute('aria-controls','next-models-panel-'+id);const panel=element('div','');panel.id='next-models-panel-'+id;panel.setAttribute('role','tabpanel');panel.setAttribute('aria-labelledby',tab.id);modelPanels.set(id,panel);tabButtons.set(id,tab);tabs.append(tab);}
  modelPanels.get('accounts').append(header,antigravity.card,minimax.card,claudeCode.card);modelPanels.get('local').append(localMount);modelPanels.get('api').append(advanced);mount.append(tabs,...modelPanels.values());
  const local=createLocalModelSettings({mount:localMount,api,onChanged:()=>props.onChanged?.()});
  const remoteGpu=createRemoteGpuSettings({mount:localMount,api,onChanged:()=>props.onChanged?.()});
  const providers=createProvider({...props,mount:providerMount});
  function selectModelSection(id){if(!modelPanels.has(id)||destroyed)return;if(modelSection!==id){const scrollPanel=mount.closest('.next-panel');if(scrollPanel)scrollPanel.scrollTop=0;}modelSection=id;for(const [key,panel]of modelPanels){panel.hidden=key!==id;const tab=tabButtons.get(key);tab.setAttribute('aria-selected',String(key===id));tab.tabIndex=key===id?0:-1;}if(!active)return;providers.setCodexActive?.(id==='accounts');if(id==='local'){local.enter();remoteGpu.enter();}else{local.leave();remoteGpu.leave();}if(id==='api'){if(!expanded){expanded=true;providers.enter?.();}}else if(expanded){expanded=false;providers.leave?.();}}
  for(const [id,tab]of tabButtons){tab.addEventListener('click',()=>selectModelSection(id));tab.addEventListener('keydown',event=>{const ids=[...tabButtons.keys()],i=ids.indexOf(id);let next;if(event.key==='ArrowRight')next=(i+1)%ids.length;else if(event.key==='ArrowLeft')next=(i+ids.length-1)%ids.length;else if(event.key==='Home')next=0;else if(event.key==='End')next=ids.length-1;else return;event.preventDefault();selectModelSection(ids[next]);tabButtons.get(ids[next]).focus();});}
  // Keep native Codex controls with its account, not among API connections.
  const codexControls=providerMount.querySelector('#next-provider-codex');
  if(codexControls)header.append(codexControls);
  let active=false,destroyed=false,revision=0,expanded=false,currentStatus=null,operationError='';
  const render=()=>{
    if(destroyed)return;
    const codex=currentStatus?.codex||currentStatus||{},ready=codex.connected===true&&codex.authenticated===true;
    feedback.textContent=currentStatus===null?'Checking Codex connection…':ready
      ?'Connected · ChatGPT/Codex subscription · choose a Codex model in General.'
      :codex.connected?'Codex CLI is connected but needs account authentication.'
      :'Codex is not connected. Sign in through the official Codex CLI, then reconnect.';
    if(operationError)feedback.textContent=operationError;
    antigravity.render();minimax.render();claudeCode.render();renderPermissions();
  };
  const updateStatus=value=>{
    if(destroyed||!value||typeof value!=='object'||Array.isArray(value))return;
    revision++;currentStatus=value;
    operationError='';
    render();
  };
  const load=async()=>{
    const token=++revision;
    try{
      const value=await api('/api/status');
      if(active&&!destroyed&&token===revision){currentStatus=value;operationError='';render();}
    }catch(error){
      if(active&&!destroyed&&token===revision){operationError=error?.message||'Account status is unavailable.';render();}
    }
  };
  render();selectModelSection(modelSection);
  return {
    enter(){if(destroyed||active)return;active=true;selectModelSection(modelSection);render();void load();},
    leave(){active=false;providers.setCodexActive?.(false);revision++;local.leave();remoteGpu.leave();render();if(expanded){providers.leave?.();expanded=false;}},
    updateStatus,
    updateRuntimeSettings(value){
      if(destroyed||!value||typeof value!=='object')return;
      if(currentStatus)currentStatus={...currentStatus,runtimeSettings:value};
      providers.updateRuntimeSettings?.(value);
      render();
    },
    async focusProvider(id){
      if(destroyed||!active)return false;
      if(id==='local'){selectModelSection('local');return true;}
      if(id==='remote-gpu'){selectModelSection('local');localMount.querySelector?.('#next-remote-gpu')?.scrollIntoView?.({block:'start'});return true;}
      const preset=typeof id==='string'&&id.startsWith('preset:')?getProviderPreset(id.slice(7)):null;
      if(!preset||preset.hidden||preset.deprecated)return false;
      selectModelSection('api');return providers.focusPreset(preset.id);
    },
    updateRuntimeSettings(value){providers.updateRuntimeSettings?.(value);},
    destroy(){if(destroyed)return;this.leave();destroyed=true;local.destroy();remoteGpu.destroy();providers.destroy?.();mount.replaceChildren();}
  };
}
