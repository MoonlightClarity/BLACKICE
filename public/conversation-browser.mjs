const bridge = globalThis.conversationBrowser;
const byId = id => document.getElementById(id);
const ui = {
  title:byId('conversation-title'),tabs:byId('tabs'),address:/** @type {HTMLInputElement} */ (byId('address')),
  form:byId('address-form'),back:/** @type {HTMLButtonElement} */ (byId('back')),forward:/** @type {HTMLButtonElement} */ (byId('forward')),
  reload:/** @type {HTMLButtonElement} */ (byId('reload')),new:byId('new'),close:/** @type {HTMLButtonElement} */ (byId('close')),notice:byId('notice'),
  page:byId('native-page'),
};
let state=null,alive=true,refreshQueued=false,selectionSerial=0,attached=null;
let yielded=null,geometryTimer=null,working=false,known=new Set(),addressDraft=null;
const current=()=>state?.tabs?.find(tab=>tab.tabId===state.activeTab)||null;
const visibleBounds=()=>{
  const rect=ui.page.getBoundingClientRect(),width=innerWidth,height=innerHeight;
  const x=Math.ceil(Math.max(0,rect.left)),y=Math.ceil(Math.max(0,rect.top));
  const right=Math.floor(Math.min(width,rect.right)),bottom=Math.floor(Math.min(height,rect.bottom));
  return right>x&&bottom>y?{x,y,width:right-x,height:bottom-y}:null;
};
function notice(message){ui.notice.textContent=message||'';}
function render(){
  const tab=current();ui.title.textContent=state?.title||'Conversation';
  document.title='BLACKICE Browser — '+(state?.title||'Conversation');
  const ids=new Set(state?.tabs?.map(tab=>tab.tabId));
  for(const id of [...known])if(!ids.has(id))known.delete(id);
  ui.tabs.replaceChildren();
  if(!state?.tabs?.length){
    const label=document.createElement('span');label.className='empty';label.textContent='No tabs. Use + Tab to open one.';ui.tabs.append(label);
  }
  for(const item of state?.tabs||[]){
    const button=document.createElement('button');button.type='button';
    button.setAttribute('role','tab');button.setAttribute('aria-selected',String(item.tabId===state.activeTab));
    button.title=item.url||item.title||'Browser page';
    const name=document.createElement('span');name.className='name';
    name.textContent=item.title||item.url||'New tab';button.append(name);
    if(item.suspended){const mark=document.createElement('small');mark.textContent=' Saved';button.append(mark);}
    button.addEventListener('click',()=>void select(item.tabId));ui.tabs.append(button);
  }
  if(document.activeElement!==ui.address || addressDraft===null)
    ui.address.value=tab?.url==='about:blank'?'':(tab?.url||'');
  for(const control of [ui.back,ui.forward,ui.reload,ui.close])control.disabled=!tab||working;
  ui.back.disabled=!tab?.canGoBack||working;ui.forward.disabled=!tab?.canGoForward||working;
  if(yielded===tab?.tabId)notice('This page is displayed in another BLACKICE window. Select the tab to bring it here.');
}
async function surface(operation,more={}){return bridge.request({action:'surface',operation,...more});}
async function attachSelected(force=false){
  if(!alive||!state)return;
  const tab=current();
  if(!tab){attached=null;yielded=null;await surface('hide');return;}
  if(yielded===tab.tabId&&!force)return;
  const bounds=visibleBounds();if(!bounds)return;
  const token=++selectionSerial;
  if(!force&&state.surface?.attached&&state.surface?.tabId===tab.tabId){
    attached=tab.tabId;yielded=null;
    await surface('bounds',{bounds});return;
  }
  if(attached===tab.tabId&&!state.surface?.attached&&!force){
    attached=null;yielded=tab.tabId;render();return;
  }
  await surface('hide');
  if(!alive||token!==selectionSerial)return;
  const result=await surface('attach',{tabId:tab.tabId,bounds});
  if(!alive||token!==selectionSerial)return;
  if(!result?.attached||result.tabId!==tab.tabId)throw Error('The page was not attached to this conversation window.');
  attached=tab.tabId;yielded=null;
}
async function refresh(force=false){
  if(!alive)return;
  try{
    const previous=state?.activeTab,oldIds=known;
    const next=await bridge.request({action:'status'});
    if(!alive)return;
    state=next;
    // Script-opened login popups belong to their opener's conversation.
    const popup=next.tabs.find(tab=>tab.parentTabId===previous&&!oldIds.has(tab.tabId));
    if(popup){const selected=await bridge.request({action:'select',tabId:popup.tabId});state=selected;}
    known=new Set(state.tabs.map(tab=>tab.tabId));
    if(state.activeTab!==previous){attached=null;yielded=null;}
    render();
    if(force||state.activeTab!==previous||!attached&&yielded!==state.activeTab)
      await attachSelected(force);
    else if(attached===state.activeTab&&state.surface?.attached)await attachSelected(false);
    else if(attached===state.activeTab&&!state.surface?.attached){yielded=attached;attached=null;render();}
  }catch(error){notice(error.message||String(error));}
}
async function select(tabId){
  if(working)return;
  selectionSerial++;attached=null;yielded=null;addressDraft=null;
  try{state=await bridge.request({action:'select',tabId});render();await attachSelected(true);}
  catch(error){notice(error.message||String(error));}
}
async function action(action,extra={}){
  if(working)return;working=true;render();
  try{
    state=await bridge.request({action,...(current()?.tabId?{tabId:current().tabId}:{}),...extra});
    addressDraft=null;notice('');render();
    if(['new-tab','close'].includes(action)){attached=null;yielded=null;await attachSelected(true);}
    else await refresh();
  }catch(error){notice(error.message||String(error));}
  finally{working=false;render();}
}
ui.back.addEventListener('click',()=>void action('back'));
ui.forward.addEventListener('click',()=>void action('forward'));
ui.reload.addEventListener('click',()=>void action('reload'));
ui.new.addEventListener('click',()=>void action('new-tab'));
ui.close.addEventListener('click',()=>void action('close'));
ui.address.addEventListener('input',()=>{addressDraft=ui.address.value;});
ui.address.addEventListener('blur',()=>{addressDraft=null;render();});
ui.form.addEventListener('submit',event=>{
  event.preventDefault();const url=ui.address.value.trim();if(!url)return;
  void action(current()?'navigate':'new-tab',{url});
});
function scheduleGeometry(){
  if(geometryTimer!==null)clearTimeout(geometryTimer);
  geometryTimer=setTimeout(()=>{geometryTimer=null;void attachSelected().catch(e=>notice(e.message));},70);
}
addEventListener('resize',scheduleGeometry);
document.addEventListener('keydown',event=>{
  if(!event.ctrlKey&&!event.metaKey)return;
  const key=event.key.toLowerCase();
  if(key==='l'){event.preventDefault();ui.address.focus();ui.address.select();}
  if(key==='t'){event.preventDefault();void action('new-tab');}
  if(key==='w'){event.preventDefault();void action('close');}
  if(key==='r'){event.preventDefault();void action('reload');}
  if(key==='tab'&&state?.tabs?.length){event.preventDefault();
    const index=state.tabs.findIndex(tab=>tab.tabId===state.activeTab),delta=event.shiftKey?-1:1;
    void select(state.tabs[(index+state.tabs.length+delta)%state.tabs.length].tabId);
  }
});
bridge.onChanged(()=>{if(refreshQueued||!alive)return;refreshQueued=true;setTimeout(()=>{
  refreshQueued=false;void refresh();
},60);});
bridge.onShortcut?.(action=>{
  if(action==='address'){ui.address.focus();ui.address.select();}
  else if(action==='new-tab')void action('new-tab');
  else if(action==='close-tab')void action('close');
  else if(action==='reload')void action('reload');
  else if(action==='back')void action('back');
  else if(action==='forward')void action('forward');
  else if(['next-tab','previous-tab'].includes(action)&&state?.tabs?.length){
    const index=state.tabs.findIndex(tab=>tab.tabId===state.activeTab),delta=action==='next-tab'?1:-1;
    void select(state.tabs[(index+state.tabs.length+delta)%state.tabs.length].tabId);
  }
});
addEventListener('beforeunload',()=>{alive=false;if(geometryTimer!==null)clearTimeout(geometryTimer);});
void refresh(true).then(()=>{
  if (alive && current()?.url === 'about:blank' && !ui.address.value) ui.address.focus();
});
