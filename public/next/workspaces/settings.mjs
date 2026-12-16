import { connectionDefaultModels } from '../../connection-models.mjs';
import { createNativeWriteRecovery } from './native-write-recovery.mjs';
import { createForceRestart } from './settings-restart.mjs';
import { createGroupedModelPicker } from '../core/model-picker.mjs';
import { enableProviderForModel, retiredAccountProvider } from '../../provider-availability.mjs';
import { createContextControls } from '../core/context-controls.mjs';
import {chatTurnMode} from '../../chat-turn-defaults.mjs';
import {getProviderPreset} from '../../provider-catalog.mjs';

const appGuides=[['connector','ChatGPT'],['gemini','Gemini'],['claude','Claude'],['antigravity','Antigravity'],['minimax','MiniMax Code'],['mcpapps','Other MCP apps']];
const appSections=appGuides.map(([id])=>id);
const chatDefaultFields=[['pastChats','Search Previous Chats',[['off','Off'],['on','On demand']]]];

export function createSettingsWorkspace({mount,api,events,getStatus,notify=()=>{}}) {
  mount.innerHTML=[
    '<div class="next-panel"><div class="next-panel-inner">',
    '<header class="next-panel-head"><div><h1>Config</h1><p>Models, tools and app preferences.</p></div>',
    '<button type="button" id="next-settings-refresh">Refresh</button></header>',
    '<nav class="next-settings-sections" role="tablist" aria-label="Config sections">',
    ...[['general','General'],['identity','Behavior & profile'],['models','Models'],['github','GitHub'],['passwords','Passwords'],['storage','Storage & Data'],['remoteaccess','Remote access'],['filechanges','File changes'],['methods','Methods'],['troubleshooting','Troubleshooting'],['apps','App connections']].map(([id,label])=>
      '<button type="button" id="next-settings-section-'+id+'" data-settings-section="'+id+'" role="tab" aria-controls="next-settings-'+id+'" aria-selected="'+(id==='general')+'" tabindex="'+(id==='general'?'0':'-1')+'">'+label+'</button>'),
    '</nav><div id="next-settings-general" role="tabpanel" aria-labelledby="next-settings-section-general">',
    '<div id="next-review-notice" hidden><p id="next-review-count"></p><button type="button" id="next-review-open">Review paused actions</button></div>',
    '<section class="next-card"><h2>Local working folder</h2>',
    '<p class="next-help">Default folder for new chats.</p>',
    '<div class="next-row"><input class="next-field" style="flex:1;width:auto" id="next-settings-cwd" aria-label="Working directory">',
    '<button type="button" id="next-settings-choose">Choose…</button>',
    '<button type="button" class="next-primary" id="next-settings-save-cwd">Save</button></div>',
    '<p id="next-settings-cwd-feedback" class="next-help" role="status"></p></section>',
    '<section class="next-card"><h2>Default model</h2>',
    '<p class="next-help">For new chats. Existing chats keep their model.</p>',
    '<p id="next-settings-subscription-status" class="next-help" role="status"></p>',
    '<div class="next-row"><select id="next-settings-model" class="next-field" style="flex:1;width:auto"></select>',
    '<button type="button" class="next-primary" id="next-settings-save-model">Set default</button></div>',
    '<p id="next-settings-model-feedback" class="next-help" role="status"></p></section>',
    '<section class="next-card"><h2>New Chat defaults</h2><p class="next-help">Existing chats keep their settings. Search Previous Chats controls BLACKICE lookups in other saved chats, not context in this chat.</p>',
    '<form id="next-chat-defaults-form" class="next-stack"><div class="next-settings-grid">',
    ...chatDefaultFields.map(([key,label,choices])=>'<label class="next-label">'+label+'<select class="next-field" id="next-chat-default-'+key+'">'+choices.map(([value,text])=>'<option value="'+value+'">'+text+'</option>').join('')+'</select></label>'),
    '</div>',
    '<div class="next-row"><button type="submit" class="next-primary">Save Chat defaults</button><span class="next-help" id="next-chat-defaults-feedback" role="status"></span></div></form></section>',
    '<section class="next-card"><h2>Runtime</h2><form id="next-runtime-settings-form" class="next-stack"><details class="next-compatibility"><summary>Task limits and access</summary><div class="next-settings-grid">',
    '<label class="next-label">Stop waiting after no model activity (minutes)<input class="next-field" type="number" id="next-runtime-idle" min="1" max="1440"></label>',
    '<label class="next-label">Maximum task runtime (minutes)<input class="next-field" type="number" id="next-runtime-timeout" min="1" max="1440" placeholder="No limit"></label>',
    '<label class="next-label">Parallel subagents<input class="next-field" type="number" id="next-runtime-subagents" min="1" max="8"></label>',
    '</div>',
    '<label class="next-checkbox-row"><input type="checkbox" id="next-runtime-subagents-enabled"><span>Allow subagents to run delegated work</span></label>',
    '<div id="next-runtime-context"></div></details>',
    '<div class="next-row"><button type="submit" class="next-primary">Save runtime settings</button>',
    '<span class="next-help" id="next-runtime-feedback" role="status"></span></div>',
    '</form></section>',
    '</div><div id="next-settings-troubleshooting" role="tabpanel" aria-labelledby="next-settings-section-troubleshooting" hidden><div id="next-native-recovery"></div>',
    '<section class="next-card"><h2>Model connection</h2>',
    '<p class="next-help">Manage saved model connections in the Models section.</p>',
    '<button type="button" id="next-settings-reconnect">Reconnect model connection</button>',
    '<p id="next-settings-reconnect-feedback" class="next-help" role="status"></p></section>',
    '<section class="next-card" id="next-settings-restart-card" hidden><h2>Restart BLACKICE</h2>',
    '<p class="next-help">Stops active work and browser activity. Will close private application sessions; unsaved session work may be lost. Pauses scheduled and queued work. Restart can still fail if work cannot settle or save. Resume schedules afterward.</p>',
    '<div class="next-row"><button type="button" id="next-settings-force-restart">Force restart</button>',
    '<button type="button" id="next-settings-check-restart" hidden>Check restart</button></div>',
    '<p id="next-settings-restart-feedback" class="next-help" role="status" aria-live="polite"></p></section>',
    '<div id="next-settings-diagnostics"></div>',
    '<section class="next-card"><h2>Connection status</h2><p class="next-help" id="next-settings-status" role="status">Checking BLACKICE…</p></section>',
    '</div>',
    '<div id="next-settings-apps" role="tabpanel" aria-labelledby="next-settings-section-apps" hidden><h2>Use BLACKICE from another app</h2><p class="next-help">Connect another app to BLACKICE. Keep BLACKICE online.</p><details class="next-card"><summary>How connections work</summary><ol><li>Prepare the shared HTTPS endpoint in the ChatGPT guide. Keep BLACKICE and its connection online.</li><li>Add the MCP URL in your app’s remote MCP setup.</li><li>Match the request code and callback here before approving access to files, browser, commands and plans.</li><li>Ask the app to call blackice_direct_status with a fresh nonce and check the returned nonce.</li></ol><p class="next-help">Setup support depends on the app and account. Each app has a separate grant.</p></details><nav class="next-settings-sections" role="tablist" aria-label="App setup guides">',
    ...appGuides.map(([id,label])=>'<button type="button" id="next-settings-section-'+id+'" data-settings-section="'+id+'" role="tab" aria-controls="next-settings-'+id+'" aria-selected="false" tabindex="-1">'+label+'</button>'),
    '</nav></div>',
    ...['identity','models','github','passwords','storage','recovery','remoteaccess','filechanges','methods',...appSections].map(id=>'<div id="next-settings-'+id+'" role="tabpanel" aria-labelledby="next-settings-section-'+id+'" hidden></div>'),
    '</div></div>',
  ].join('');
  const $=id=>mount.querySelector('#'+id);
  for(const id of appSections)$('next-settings-apps').append($('next-settings-'+id));
  $('next-settings-recovery').setAttribute('aria-label','Actions needing review');
  $('next-settings-recovery').removeAttribute('aria-labelledby');
  const nativeRecovery=createNativeWriteRecovery({mount:$('next-native-recovery'),api});
  $('next-review-open').addEventListener('click',()=>void selectSection('recovery'));
  const f={
    chatDefaults:$('next-chat-defaults-form'),chatDefaultsFeedback:$('next-chat-defaults-feedback'),
    cwd:$('next-settings-cwd'),choose:$('next-settings-choose'),saveCwd:$('next-settings-save-cwd'),cwdFeedback:$('next-settings-cwd-feedback'),
    model:$('next-settings-model'),saveModel:$('next-settings-save-model'),subscriptionStatus:$('next-settings-subscription-status'),
    status:$('next-settings-status'),modelFeedback:$('next-settings-model-feedback'),reconnectFeedback:$('next-settings-reconnect-feedback'),
    refresh:$('next-settings-refresh'),reconnect:$('next-settings-reconnect'),
    restartCard:$('next-settings-restart-card'),forceRestart:$('next-settings-force-restart'),checkRestart:$('next-settings-check-restart'),restartFeedback:$('next-settings-restart-feedback'),
    runtime:$('next-runtime-settings-form'),idle:$('next-runtime-idle'),timeout:$('next-runtime-timeout'),
    subagents:$('next-runtime-subagents'),subagentsEnabled:$('next-runtime-subagents-enabled'),
    runtimeFeedback:$('next-runtime-feedback'),
  };
  let active=false,destroyed=false,generation=0,status=getStatus?.()||{},section='general',sectionRevision=0,
    modelDirty=false,modelRevision=0,runtimeDirty=false,runtimeRevision=0,statusRead=0;
  let diagnosticsPanel=null,diagnosticsLoading=null;
  const pending=new Set(),panels=new Map(),sectionButtons=[...mount.querySelectorAll('[data-settings-section]')];
  let runtimeSettings=status.runtimeSettings||{};
  const chatDefaultsControls=new Map(chatDefaultFields.map(([key])=>[key,$('next-chat-default-'+key)]));
  const editedChatDefaults=new Map();
  let chatDefaultsRevision=0;
  const drawChatDefaults=()=>{
    for(const [key,control] of chatDefaultsControls)if(!editedChatDefaults.has(key))control.value=chatTurnMode(key,{defaults:runtimeSettings.chatDefaults});
  };
  for(const [key,control] of chatDefaultsControls) control.addEventListener('change',()=>{editedChatDefaults.set(key,++chatDefaultsRevision);f.chatDefaultsFeedback.textContent='';});
  drawChatDefaults();
  const modelPicker=createGroupedModelPicker({select:f.model,label:'Default model',api,notify,onSetupProvider:openModelProvider,onEnableProvider:async id=>{
    const fresh=await enableProviderForModel(api,status,id);
    if(destroyed||!active)return null;
    drawStatus(fresh);return fresh;
  }});
  const contextDefaults=createContextControls({mount:$('next-runtime-context'),id:'next-runtime-context',scope:'defaults',calculatedOnly:true});
  const refreshModelPicker=()=>{const selected=f.model.value||status.defaultModelSelection||'default';modelPicker.update({models:connectionDefaultModels({...status,defaultModelSelection:selected}),status:{...status,runtimeSettings},selected});contextDefaults.update({status,model:selected});};
  function updateRuntimeSettings(value){
    if(!value||typeof value!=='object'||Array.isArray(value))return;
    runtimeSettings=value;status={...status,runtimeSettings};panels.get('models')?.instance?.updateRuntimeSettings?.(value);refreshModelPicker();
    drawChatDefaults();
    if(!runtimeDirty)contextDefaults.reconcile(value.defaultContext);
  }
  let restartStorage; try { restartStorage = globalThis.localStorage; } catch {}
  const restart = createForceRestart({api, storage:restartStorage, onChange:value=>{
    f.forceRestart.disabled=!value.canStart; f.checkRestart.hidden=!value.record; f.checkRestart.disabled=!value.canCheck;
    f.restartFeedback.textContent=value.error||value.record?.message||'';
  }});
  const restartInitial=restart.state(); f.forceRestart.disabled=!restartInitial.canStart; f.checkRestart.hidden=!restartInitial.record; f.checkRestart.disabled=!restartInitial.canCheck; f.restartFeedback.textContent=restartInitial.record?.message||'';
  f.forceRestart.addEventListener('click',()=>void restart.start());
  f.checkRestart.addEventListener('click',()=>void restart.check());
  const loaders={
    github:()=>import('./settings-github.mjs').then(module=>module.createGitHubSettings),
    mcpapps:()=>import('./settings-mcp-apps.mjs').then(module=>module.createMcpAppsSettings),
    antigravity:()=>import('./settings-mcp-apps.mjs').then(module=>props=>module.createMcpAppsSettings(props,'antigravity')),
    minimax:()=>import('./settings-mcp-apps.mjs').then(module=>props=>module.createMcpAppsSettings(props,'minimax')),
    identity:()=>import('./settings-identity.mjs').then(module=>module.createIdentitySettings),
    models:()=>Promise.all([import('./settings-providers.mjs'),import('./settings-subscriptions.mjs')]).then(([providers,focus])=>
      props=>focus.createSubscriptionModelSettings(props,providers.createProviderSettings)),
    passwords:()=>import('./settings-passwords.mjs').then(module=>module.createPasswordSettings),
    storage:()=>import('./settings-storage.mjs').then(module=>module.createStorageSettings),
    remoteaccess:()=>import('./settings-remote-access.mjs').then(module=>module.createRemoteAccessSettings),
    filechanges:()=>import('./settings-file-changes.mjs').then(module=>module.createFileChangesSettings),
    methods:()=>import('./settings-methods.mjs').then(module=>module.createCustomMethodsSettings),
    recovery:()=>import('../../owner-recovery-ui.mjs').then(module=>props=>module.mountOwnerRecovery({...props,autoStart:false})),
    gemini:()=>import('./settings-gemini-connector.mjs').then(module=>module.createGeminiConnectorSettings),
    claude:()=>import('./settings-claude-connector.mjs').then(module=>module.createClaudeConnectorSettings),
    connector:()=>import('../../chatgpt-connector-ui.mjs').then(module=>({mount:panelMount,api:panelApi})=>{
      const child=panelMount.ownerDocument.createElement('div');
      let controller=null,entered=false,panelDestroyed=false;
      return {
        enter(){
          if(panelDestroyed||entered)return;
          entered=true;panelMount.append(child);
          const presence=getStatus?.()?.chatGPTConnector||status.chatGPTConnector;
          if(!controller)controller=module.mountChatGPTConnector({mount:child,api:panelApi,presence});
          else{controller.update(presence);void controller.refresh();}
        },
        // Detaching pauses the shared widget's polling while preserving choices.
        leave(){entered=false;child.remove();},
        destroy(){
          if(panelDestroyed)return;
          panelDestroyed=true;entered=false;child.remove();controller?.destroy();controller=null;
        },
      };
    }),
  };
  async function refreshStatus(){
    const token=generation,read=++statusRead;
    try{const info=await api('/api/status');if(active&&token===generation&&read===statusRead)drawStatus(info);}
    catch(error){if(active&&token===generation&&read===statusRead)f.status.textContent=error.message;}
  }
  async function selectSection(name){
    if(name==='apps')name=appSections.includes(section)?section:'connector';
    if(destroyed||!['general','troubleshooting',...Object.keys(loaders)].includes(name))return;
    if(section!==name){
      panels.get(section)?.instance?.leave?.();
      diagnosticsPanel?.leave?.();
      const scrollPanel=mount.querySelector('.next-panel');if(scrollPanel)scrollPanel.scrollTop=0;
    }
    if(name!=='general')modelPicker.close({restoreFocus:false});
    section=name;const token=++sectionRevision;
    for(const button of sectionButtons){
      const selected=button.dataset.settingsSection===name||(button.dataset.settingsSection==='apps'&&appSections.includes(name))||(name==='recovery'&&button.dataset.settingsSection==='general');
      button.setAttribute('aria-selected',String(selected));button.tabIndex=selected?0:-1;
      $('next-settings-'+button.dataset.settingsSection).hidden=!(button.dataset.settingsSection===name||(button.dataset.settingsSection==='apps'&&appSections.includes(name)));
    }
    $('next-settings-recovery').hidden=name!=='recovery';
    f.refresh.hidden=!['general','troubleshooting'].includes(name);
    if(!active)return;
    if(name==='general'||name==='troubleshooting'){
      if(name==='troubleshooting'){
        void restart.reconcile();
        if(diagnosticsPanel){diagnosticsPanel.updateStatus?.(status);diagnosticsPanel.enter?.();}
        else if(!diagnosticsLoading)diagnosticsLoading=import('./settings-diagnostics.mjs').then(module=>{
          if(destroyed)return;
          diagnosticsPanel=module.createDiagnosticsSettings({mount:$('next-settings-diagnostics'),api,notify});
          if(active&&section==='troubleshooting')diagnosticsPanel.enter?.();
        }).catch(error=>{
          diagnosticsLoading=null;
          if(active&&section==='troubleshooting')$('next-settings-diagnostics').textContent='Diagnostics export could not open. '+error.message;
        });
      }
      void load();return;
    }
    let panel=panels.get(name);
    if(!panel){panel={instance:null,loading:null};panels.set(name,panel);}
    if(!panel.instance){
      if(!panel.loading)panel.loading=loaders[name]().then(factory=>{
        if(destroyed)return;
        panel.instance=factory({mount:$('next-settings-'+name),api,events,notify,onChanged:()=>void refreshStatus(),onStatus:value=>{if(active&&!destroyed){statusRead++;drawStatus(value);}},getRuntimeSettings:()=>runtimeSettings,onRuntimeSettings:value=>{generation++;statusRead++;updateRuntimeSettings(value);}});
      }).catch(error=>{panels.delete(name);if(active&&section===name){$('next-settings-'+name).textContent='This section could not open. '+error.message;notify(error.message,true);}});
      await panel.loading;
    }
    if(active&&section===name&&token===sectionRevision){panel.instance?.updateStatus?.(status);panel.instance?.enter?.();}
  }
  async function openModelProvider(id){
    const preset=typeof id==='string'&&id.startsWith('preset:')?getProviderPreset(id.slice(7)):null;
    if(destroyed||!active||id!=='local'&&id!=='remote-gpu'&&(!preset||preset.hidden||preset.deprecated))return false;
    await selectSection('models');
    if(active&&!destroyed&&section==='models')return panels.get('models')?.instance?.focusProvider?.(id);
    return false;
  }
  sectionButtons.forEach(button=>{
    button.addEventListener('click',()=>void selectSection(button.dataset.settingsSection));
    button.addEventListener('keydown',event=>{
      const siblings=sectionButtons.filter(item=>item.parentElement===button.parentElement),position=siblings.indexOf(button);
      let next=position;
      if(event.key==='ArrowRight')next=(position+1)%siblings.length;
      else if(event.key==='ArrowLeft')next=(position+siblings.length-1)%siblings.length;
      else if(event.key==='Home')next=0;
      else if(event.key==='End')next=siblings.length-1;
      else return;
      event.preventDefault();siblings[next].focus();void selectSection(siblings[next].dataset.settingsSection);
    });
  });
  function drawStatus(info){
    status={...(info||{}),runtimeSettings:info?.runtimeSettings||runtimeSettings};runtimeSettings=status.runtimeSettings;panels.get('models')?.instance?.updateRuntimeSettings?.(runtimeSettings);panels.get('models')?.instance?.updateStatus?.(status);
    f.restartCard.hidden=!(status.desktopLifecycle?.available===true && status.desktopLifecycle?.supportsRestart===true && status.desktopLifecycle?.localManagement===true);
    if(f.subscriptionStatus) {
      const c=status.codex||status;
      const native=[c.connected&&c.authenticated?'Codex: ready':'Codex: connect account',
        ...(status.subscriptionProviders||[]).filter(provider=>!retiredAccountProvider(status,provider.id)&&(provider.installed===true||provider.authenticated===true)).map(provider=>(provider.name||provider.id)+': '+(provider.available===true?'ready':provider.installed!==true?'CLI not installed':provider.authenticated!==true?'sign in required':'refresh connection and models'))];
      f.subscriptionStatus.textContent=native.join('  ·  ');
    }
    f.status.textContent='BLACKICE '+(status.version||'')+' · '+
      (status.connected===false?'Model connection unavailable':'Model connection available')+
      ' · '+(status.execution?.activeCount||0)+' active execution(s)';
    let cwd='';
    try{cwd=localStorage.getItem('blackice.next.cwd')||'';}catch{}
    if(!f.cwd.dataset.edited)f.cwd.value=cwd||status.cwd||'';
    const selected=modelDirty?f.model.value:status.defaultModelSelection||'default';
    const models=connectionDefaultModels({...status,defaultModelSelection:selected});
    const nodes=new Map([...f.model.children].map(option=>[option.value,option]));
    for(let index=0;index<models.length;index++){
      const item=models[index];let option=nodes.get(item.value);
      if(!option){option=f.model.ownerDocument.createElement('option');option.value=item.value;}
      if(option.textContent!==item.label)option.textContent=item.label;
      option.disabled=item.disabled===true;
      if(f.model.children[index]!==option)f.model.insertBefore(option,f.model.children[index]||null);
      nodes.delete(item.value);
    }
    for(const option of nodes.values())option.remove();
    if(f.model.value!==selected)f.model.value=selected;
    refreshModelPicker();
    drawChatDefaults();
    if(!runtimeDirty)contextDefaults.reconcile(runtimeSettings.defaultContext);
  }
  function drawRuntime(config={}){
    updateRuntimeSettings(config);
    contextDefaults.load(config.defaultContext);
    f.idle.value=Number.isFinite(config.providerIdleTimeoutMs)?String(config.providerIdleTimeoutMs/60000):'5';
    f.timeout.value=Number.isFinite(config.runTimeoutMs)?String(config.runTimeoutMs/60000):'';
    f.subagents.value=Number.isFinite(config.maxSubagents)?String(config.maxSubagents):'3';
    f.subagentsEnabled.checked=config.subagentsEnabled!==false;
    f.runtimeFeedback.textContent='';
  }
  async function load(){
    if(!active)return;
    const token=++generation,read=++statusRead;
    const results=await Promise.allSettled([
      api('/api/status'),
      api('/api/runtime/settings'),
      api('/api/owner-recovery'),
    ]);
    if(!active||token!==generation)return;
    if(read===statusRead){
      if(results[0].status==='fulfilled')drawStatus(results[0].value);
      else f.status.textContent=results[0].reason?.message||'Runtime status unavailable.';
    }
    if(results[1].status==='fulfilled'){if(!runtimeDirty)drawRuntime(results[1].value);else updateRuntimeSettings(results[1].value);}
    else f.runtimeFeedback.textContent='Runtime preferences unavailable.';
    const reviews=results[2].status==='fulfilled'?(Array.isArray(results[2].value?.requests)?results[2].value.requests:[]).filter(row=>['pending','approved'].includes(row.state)):[];
    $('next-review-notice').hidden=!reviews.length;
    $('next-review-count').textContent=reviews.length+' paused action(s) need review.';
  }
  // Each explicitly submitted settings mutation owns one operation. Queue
  // independent form submissions instead of dropping the second one while the
  // previous save is still awaiting the durable backend response.
  let mutationTail=Promise.resolve();
  function mutate(key,button,callback,feedback){
    if(pending.has(key))return;
    pending.add(key);button.disabled=true;
    const action=mutationTail.catch(()=>{}).then(async()=>{
      try{await callback();feedback.textContent='Saved.';notify('Settings saved.');}
      catch(error){feedback.textContent=error.message;notify(error.message,true);}
      finally{pending.delete(key);button.disabled=false;}
    });
    mutationTail=action;
    return action;
  }
  let folderRevision=0;
  function folderEdited(){
    folderRevision++;
    f.cwd.dataset.edited='true';
    f.cwdFeedback.textContent='';
  }
  f.cwd.addEventListener('input',folderEdited);
  f.choose.addEventListener('click',async()=>{
    const picker=globalThis.window?.relayDesktop?.pickFolder;
    if(typeof picker!=='function'){notify('The folder picker requires BLACKICE Desktop.',true);return;}
    try{const chosen=await picker();if(chosen){f.cwd.value=chosen;folderEdited();}}
    catch(error){notify(error.message,true);}
  });
  f.saveCwd.addEventListener('click',async()=>{
    if(f.saveCwd.disabled)return;
    const dir=f.cwd.value.trim(),revision=folderRevision;
    f.saveCwd.disabled=true;
    try{
      if(!dir)throw Error('Choose a working folder.');
      const {cwd}=await api('/api/runtime/working-folder','POST',{cwd:dir});
      if(destroyed||revision!==folderRevision)return;
      localStorage.setItem('blackice.next.cwd',cwd);
      f.cwd.value=cwd;
      f.cwd.dataset.edited='';
      f.cwdFeedback.textContent='Working folder saved locally.';
      notify(f.cwdFeedback.textContent);
    }catch(error){
      if(destroyed||revision!==folderRevision)return;
      f.cwdFeedback.textContent=error.message;
      notify(error.message,true);
    }finally{f.saveCwd.disabled=false;}
  });
  f.model.addEventListener('change',()=>{modelDirty=true;modelRevision++;refreshModelPicker();});
  f.saveModel.addEventListener('click',()=>{
    const model=f.model.value,revision=modelRevision;
    void mutate('model',f.saveModel,async()=>{
    if(!model)throw Error('Choose an available model.');
    const response=await api('/api/models/default','POST',{model});
    generation++;
    if(revision===modelRevision)modelDirty=false;
    drawStatus(response);
    },f.modelFeedback);
  });
  for(const form of [f.runtime]){
    form.addEventListener('keydown',event=>{if(event.key==='Enter'&&event.target?.matches?.('input[type="number"],input[type="text"]'))event.preventDefault();});
    for(const event of ['input','change'])form.addEventListener(event,()=>{
      runtimeDirty=true;runtimeRevision++;
    });
  }
  f.chatDefaults.addEventListener('submit',event=>{
    event.preventDefault();
    if(!editedChatDefaults.size)return;
    const submitted=new Map(editedChatDefaults);
    const chatDefaults=Object.fromEntries([...submitted.keys()].map(key=>[key,chatDefaultsControls.get(key).value]));
    void mutate('chat-defaults',f.chatDefaults.querySelector('button[type="submit"]'),async()=>{
      const updated=await api('/api/runtime/settings','POST',{chatDefaults});
      generation++;
      for(const [key,revision] of submitted)if(editedChatDefaults.get(key)===revision)editedChatDefaults.delete(key);
      updateRuntimeSettings(updated);
    },f.chatDefaultsFeedback);
  });
  f.runtime.addEventListener('submit',event=>{
    event.preventDefault();
    const idle=Number(f.idle.value),timeout=f.timeout.value?Number(f.timeout.value):null;
    if(!Number.isFinite(idle)||idle<1||idle>1440||
      timeout!==null&&(!Number.isFinite(timeout)||timeout<1||timeout>1440)){
      f.runtimeFeedback.textContent='Choose valid durations (1–1440 minutes).';
      return;
    }
    let defaultContext;
    try{defaultContext=contextDefaults.read();}catch(error){f.runtimeFeedback.textContent=error.message;return;}
    const subagents=Number(f.subagents.value);
    if(!Number.isInteger(subagents)||subagents<1||subagents>8){
      f.runtimeFeedback.textContent='Choose between 1 and 8 parallel subagents.';
      return;
    }
    const value={
      providerIdleTimeoutMs:Math.round(idle*60000),
      runTimeoutMs:timeout===null?null:Math.round(timeout*60000),
      defaultContext,
      maxSubagents:subagents,
      subagentsEnabled:f.subagentsEnabled.checked,
    };
    const revision=runtimeRevision;
    void mutate('runtime',f.runtime.querySelector('button[type="submit"]'),async()=>{
      const updated=await api('/api/runtime/settings','POST',value);
      generation++;
      if(revision===runtimeRevision){runtimeDirty=false;drawRuntime(updated);}else updateRuntimeSettings(updated);
    },f.runtimeFeedback);
  });
  f.reconnect.addEventListener('click',()=>void mutate('reconnect',f.reconnect,async()=>{
    await api('/api/runtime/reconnect','POST',{});
    await load();
  },f.reconnectFeedback));
  f.refresh.addEventListener('click',()=>void load());
  return {
    openModelProvider,
    openSection:selectSection,
    enter(){if(destroyed||active)return;active=true;drawStatus(getStatus?.()||status);void selectSection(section);},
    leave(){modelPicker.close({restoreFocus:false});active=false;generation++;sectionRevision++;panels.get(section)?.instance?.leave?.();diagnosticsPanel?.leave?.();},
    updateStatus(value){if(active&&value&&typeof value==='object'&&!Array.isArray(value)){statusRead++;drawStatus(value);}},
    destroy(){this.leave();destroyed=true;nativeRecovery.destroy();contextDefaults.destroy();modelPicker.destroy();for(const panel of panels.values())panel.instance?.destroy?.();diagnosticsPanel?.destroy?.();diagnosticsPanel=null;mount.innerHTML='';},
  };
}
