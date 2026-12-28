import { createNativePromptForm, nativePromptMarkup } from './browser-native-prompt.mjs';
import {createBrowserFolders} from './browser-folders.mjs';
import { text } from '../core/dom.mjs';
import { normalizeBrowserAddress } from '../../browser-address.mjs';
import { normalizeBrowserPersonalAddress } from '../../browser-personal-address.mjs';
import { createBrowserPersonal } from './browser-personal.mjs';
import { browserUsageMarkup, createBrowserUsageControls, browserTabUsageLabel, browserIconButton, browserCloseAllOutcome } from './browser-usage-ui.mjs';

export function nativePageBounds(rect,viewport) {
  if(!rect||!viewport||![rect.left,rect.top,rect.width,rect.height,viewport.width,viewport.height].every(Number.isFinite))return null;
  const x=Math.ceil(Math.max(0,rect.left)),y=Math.ceil(Math.max(0,rect.top));
  const right=Math.floor(Math.min(viewport.width,rect.left+rect.width));
  const bottom=Math.floor(Math.min(viewport.height,rect.top+rect.height));
  return right>x&&bottom>y?{x,y,width:right-x,height:bottom-y}:null;
}
export function nativeBrowserTabs(status) {
  return (Array.isArray(status?.tabs)?status.tabs:[]).filter(tab=>tab
    &&(tab.browser==='relay'||!tab.browser&&tab.contained===true)
    &&tab.purpose!=='chat-mode'&&typeof tab.tabId==='string'&&tab.tabId.length>0&&tab.tabId.length<=200);
}
// A quiet, page-scoped record, never a modal or a focus change.
export function nativeBrowserNotice(tab) {
  const notice = (Array.isArray(tab?.siteNotices) ? tab.siteNotices : [])
    .filter(item => item?.source === 'website-alert' && item.status === 'acknowledged'
      && item.url === tab.url && item.documentId === tab.documentId).at(-1);
  return notice ? 'Website notice: ' + String(notice.message || '').slice(0,4096) : '';
}
export function nativeBrowserSelection(status,previous) {
  const tabs=nativeBrowserTabs(status);
  return [status?.activeTab,status?.browsers?.relay?.activeTab,previous,tabs[0]?.tabId]
    .find(id=>tabs.some(tab=>tab.tabId===id))||null;
}

// A website-created OAuth popup must become the visible tab when its opener
// is the page the person is viewing. Ignore unrelated task/background popups
// and already-known child tabs so an ordinary refresh never steals focus.
export function nativeBrowserPopupHandoff(previousTabs,currentTabs,selected) {
  if(!selected||!Array.isArray(previousTabs)||!Array.isArray(currentTabs))return null;
  const known=new Set(previousTabs.map(tab=>tab.tabId));
  const children=currentTabs.filter(tab=>tab?.parentTabId===selected
    &&!known.has(tab.tabId)&&tab.suspended!==true);
  return children.length===1?children[0].tabId:null;
}

// When an OAuth popup closes itself, follow its surviving opener rather than
// an unrelated global active tab. Keep explicit personal selection otherwise.
export function nativeBrowserPopupReturn(previousTabs,currentTabs,selected) {
  if(!selected||!Array.isArray(previousTabs)||!Array.isArray(currentTabs)
    ||currentTabs.some(tab=>tab.tabId===selected))return null;
  const old=new Map(previousTabs.map(tab=>[tab.tabId,tab]));
  const live=new Set(currentTabs.map(tab=>tab.tabId));
  const visited=new Set([selected]);let parent=old.get(selected)?.parentTabId;
  while(parent&&!visited.has(parent)){
    if(live.has(parent))return parent;
    visited.add(parent);parent=old.get(parent)?.parentTabId;
  }
  return null;
}

/** Coalesce geometry updates without queueing stale page attachments. Hide is
 * dispatched immediately; the native host also revokes pending attachments. */
export function createNativeBrowserSurface({surface,onError=()=>{},onAttached=()=>{}}) {
  let desired=null,applied=null,inflight=false,failed=false,revision=0,epoch=0,closed=false;
  const same=(a,b)=>a?.tabId===b?.tabId&&JSON.stringify(a?.bounds)===JSON.stringify(b?.bounds);
  const hideNow=()=>{
    try{Promise.resolve(surface({action:'hide'})).catch(()=>{});}catch{}
  };
  async function flush(){
    if(closed||inflight||failed||!desired)return;
    const target=desired,token=revision,lifecycle=epoch;
    const action=applied?.tabId===target.tabId?'bounds':'attach';
    inflight=true;
    try{
      const result=await surface({action,...(action==='attach'?{tabId:target.tabId}:{}),bounds:target.bounds});
      if(!closed&&lifecycle===epoch&&desired?.tabId===target.tabId){
        if(result?.attached!==true||result.tabId!==target.tabId){if(token===revision)throw Error('The browser page could not be displayed.');return;}
        applied=target;
        if(token===revision)onAttached(target.tabId);
      }
    }catch(error){if(!closed&&token===revision&&desired){failed=true;applied=null;onError(error);}}
    finally{
      inflight=false;
      if(!closed&&desired&&token!==revision)void flush();
    }
  }
  return {
    show(tabId,bounds){
      if(closed)return;
      if(!tabId||!bounds){this.hide();return;}
      const target={tabId,bounds};
      if(same(target,desired))return;
      if(desired&&desired.tabId!==tabId){failed=false;epoch++;applied=null;hideNow();}
      desired=target;revision++;void flush();
    },
    hide(){desired=null;applied=null;failed=false;revision++;epoch++;hideNow();},
    retry(){
      if(closed||!desired)return;
      // An explicit navigation can recreate a renderer or recover a failed
      // attachment without a new tab ID or viewport size. Passive paints do
      // not retry the failed request.
      applied=null;failed=false;revision++;epoch++;hideNow();void flush();
    },
    focus(){if(desired&&applied?.tabId===desired.tabId)try{Promise.resolve(surface({action:'focus'})).catch(()=>{});}catch{}},
    destroy(){closed=true;this.hide();},
  };
}

/** The actual Chromium page occupies the native viewport. Mouse, text,
 * selection, scrolling, menus and browser dialogs are handled by Chromium. */
export function createNativeBrowserWorkspace({mount,api,events,notify=()=>{},onNavigate}) {
  const document=mount.ownerDocument,window=document.defaultView,bridge=window.relayDesktop;
  mount.innerHTML=[
    '<div class="next-native-browser" data-browser-mode="native">',
    '<div class="next-browser-navigation" aria-label="Browser navigation">',
    '<div class="next-browser-management">',
    browserUsageMarkup(),
    '<button type="button" id="next-browser-close-all" class="next-browser-bulk-close" title="Close tabs not marked in use">Close all unused tabs</button>',
    '</div>',
    '<form id="next-browser-form" class="next-row next-browser-address" role="search">',
    '<button type="button" id="next-browser-back" aria-label="Back" title="Back">←</button>',
    '<button type="button" id="next-browser-forward" aria-label="Forward" title="Forward">→</button>',
    '<button type="button" id="next-browser-reload" aria-label="Reload page" title="Reload page (Ctrl+R)">↻</button>',
    '<input class="next-field" type="text" id="next-browser-url" autocomplete="url" spellcheck="false" inputmode="url" aria-label="Website address" placeholder="Search or enter a website address">',
    '<button type="submit" id="next-browser-go" class="next-primary">Go</button>',
    '<button type="button" id="next-browser-new" aria-label="New tab" title="New tab (Ctrl+T)">+ Tab</button>',
    '<button type="button" id="next-browser-passwords">Passwords</button>',
    '<button type="button" id="next-browser-tools-toggle" aria-expanded="false" aria-controls="next-browser-tools">Tools</button>',
    '</form>',
    '<div id="next-browser-tools" class="next-browser-tools" aria-label="Browser tools" hidden>',
    '<button type="button" id="next-browser-ask" title="Start a chat about this page" hidden>Ask about this page</button>',
    '<button type="button" id="next-browser-downloads-toggle" aria-expanded="false" aria-controls="next-browser-downloads">Downloads</button>',
    '<button type="button" id="next-browser-devtools" title="Toggle Chrome DevTools for the current page">DevTools</button>',
    '<button type="button" id="next-browser-clear-data" title="Clear cookies, site storage, and cache">Clear site data</button>',
    '</div></div>',
    '<div class="next-native-browser-body">',
    '<aside class="next-native-browser-sidebar" aria-label="Tabs and folders">',
    '<div class="next-browser-tabs" id="next-browser-tabs" role="tablist" aria-label="Browser tabs"></div>',
    '</aside><div class="next-native-browser-content">',
    '<p id="next-browser-site-notice" class="next-native-browser-status" aria-live="polite" hidden></p>',
    '<p id="next-browser-status" class="next-native-browser-status" role="status" aria-live="polite"></p>',
    '<section id="next-browser-downloads" class="next-native-downloads" aria-label="Downloads" hidden></section>',
    nativePromptMarkup,
    '<form id="next-browser-auth" class="next-native-auth" aria-labelledby="next-browser-auth-title" hidden>',
    '<h2 id="next-browser-auth-title"></h2><p id="next-browser-auth-realm"></p>',
    '<div class="next-native-auth-fields"><label>Username<input id="next-browser-auth-user" class="next-field" autocomplete="username" maxlength="4096"></label>',
    '<label>Password<input id="next-browser-auth-password" class="next-field" type="password" autocomplete="current-password" maxlength="4096"></label>',
    '<button id="next-browser-auth-submit" class="next-primary" type="submit">Sign in</button>',
    '<button id="next-browser-auth-cancel" type="button">Cancel</button></div>',
    '<p id="next-browser-auth-note" role="status" aria-live="polite"></p></form>',
    '<div id="next-browser-native-page" class="next-native-browser-page" tabindex="-1" aria-label="Browser page"></div>',
    '</div></div></div>',
  ].join('');
  const $=id=>mount.querySelector('#'+id),ui={
    tabs:$('next-browser-tabs'),url:$('next-browser-url'),form:$('next-browser-form'),
    back:$('next-browser-back'),forward:$('next-browser-forward'),reload:$('next-browser-reload'),
    go:$('next-browser-go'),newTab:$('next-browser-new'),closeAll:$('next-browser-close-all'),page:$('next-browser-native-page'),
    siteNotice:$('next-browser-site-notice'),status:$('next-browser-status'),downloads:$('next-browser-downloads'),downloadsToggle:$('next-browser-downloads-toggle'),devtools:$('next-browser-devtools'),clearData:$('next-browser-clear-data'),
    auth:$('next-browser-auth'),authTitle:$('next-browser-auth-title'),authRealm:$('next-browser-auth-realm'),
    authUser:$('next-browser-auth-user'),authPassword:$('next-browser-auth-password'),authSubmit:$('next-browser-auth-submit'),
    authCancel:$('next-browser-auth-cancel'),authNote:$('next-browser-auth-note'),
  };
  const toolsToggle=$('next-browser-tools-toggle'),toolsPanel=$('next-browser-tools');
  function showTools(open,restoreFocus=false){
    toolsPanel.hidden=!open;toolsToggle.setAttribute('aria-expanded',String(open));
    if(restoreFocus)toolsToggle.focus();scheduleGeometry();
  }
  toolsToggle.addEventListener('click',()=>showTools(toolsPanel.hidden));
  toolsPanel.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();showTools(false,true);}});
  toolsToggle.addEventListener('keydown',event=>{if(event.key==='Escape'&&!toolsPanel.hidden){event.preventDefault();showTools(false,true);}});
  for(const [id,icon,label] of [
    ['back','back','Back'],['forward','forward','Forward'],['reload','reload','Reload page'],['new','plus','New tab'],['passwords','key','Passwords'],
    ['go','go','Go to address'],['tools-toggle','tools','Browser tools'],['downloads-toggle','download','Downloads'],
    ['close','close','Close tab'],['refresh','reload','Refresh tabs'],['inspect','read','Read page'],['shot','camera','Refresh view']
  ]){const button=$('next-browser-'+id);if(button)browserIconButton(button,icon,label,button.title||label);}
  $('next-browser-passwords').hidden=typeof onNavigate!=='function';
  const askButton=$('next-browser-ask');askButton.hidden=typeof onNavigate!=='function';
  askButton.addEventListener('click',()=>{
    const tab=current();if(!tab||!tab.url||tab.url==='about:blank')return;
    showTools(false);
    onNavigate?.('chat',{draftText:`About this page, open it and help me with it:\n${tab.title?tab.title+'\n':''}${tab.url}\n\n`});
  });
  $('next-browser-passwords').addEventListener('click',()=>onNavigate?.('settings',{settingsSection:'passwords'}));
  let active=false,destroyed=false,selected=null,tabs=[],downloads=[],busy=false,conversationNewTabBusy=false,openingBlank=null,
    generation=0,refreshSequence=0,pendingSelection=null,addressRevision=0,selectionRevision=0,unsubscribe=null,
    refreshTimer=null,geometryFrame=null,geometryTimer=null,tabLimit=80,downloadsKey='',emptyKey='',pendingNavigation=null,authKey=null,
    activeOperation=null,newTabDrain=false,failedBlankDraft=null,deferredError=null,surfaceReady=false,preferBackendSelection=false,surfaceError=null;
  const tabNodes=new Map();
  const addressDrafts=new Map(),newTabRequests=[];
  // A closing target stays blocked until its operation and a later status read
  // agree on its lifetime. Other displayed tabs remain independent of this work.
  const closingTabs=new Map();
  const authDrafts=new Map(),authPending=new Set(),authAnswered=new Set(),authFocused=new Set();
  const current=()=>!openingBlank&&tabs.find(tab=>tab.tabId===selected)||null;
  const promptForm=createNativePromptForm($('next-browser-prompt'),{ currentTab:current, api, refresh, notice });
  const addressKey=()=>openingBlank||selected;
  const pageAddress=tab=>tab?.url==='about:blank'?'':tab?.url||'';
  function paintAddress(force=false){
    const draft=addressDrafts.get(addressKey());
    // Native page focus can leave the shell's activeElement on this input.
    // Only an unsent draft blocks synchronization with the observed page URL.
    const value=draft?.dirty?draft.value:openingBlank?'':pageAddress(current());
    if(force||ui.url.value!==value)ui.url.value=value;
  }
  const challengeKey=challenge=>JSON.stringify([challenge.tabId,challenge.challengeId||challenge.id]);
  function tabChallenge(tab){
    const challenge=tab?.pendingInteraction;
    if(challenge?.kind!=='http_auth'||challenge.status!=='pending'||!(challenge.challengeId||challenge.id))return null;
    return {...challenge,tabId:tab.tabId};
  }
  function currentChallenge(){
    let challenge=tabChallenge(current());
    if(pendingNavigation?.action==='open'){
      let origin;try{origin=new URL(pendingNavigation.url).origin;}catch{}
      challenge=tabs.filter(tab=>!pendingNavigation.existing.has(tab.tabId)).map(tabChallenge)
        .find(item=>item&&item.origin===origin)||challenge;
    }else if(pendingNavigation?.tabId){
      challenge=tabChallenge(tabs.find(tab=>tab.tabId===pendingNavigation.tabId))||challenge;
    }
    return challenge&&!authAnswered.has(challengeKey(challenge))?challenge:null;
  }
  function saveAuthDraft(){
    if(authKey&&!authPending.has(authKey))authDrafts.set(authKey,{username:ui.authUser.value,password:ui.authPassword.value});
  }
  function renderAuth(){
    const challenge=currentChallenge(),key=challenge?challengeKey(challenge):null;
    if(key!==authKey){
      saveAuthDraft();authKey=key;
      const draft=authDrafts.get(key);ui.authUser.value=draft?.username||'';ui.authPassword.value=draft?.password||'';
      ui.authNote.textContent='';
    }
    ui.auth.hidden=!challenge;
    if(!challenge)return;
    ui.authTitle.textContent=challenge.isProxy?(challenge.host?'Sign in to proxy '+challenge.host+(challenge.port?':'+challenge.port:''):'Proxy sign-in'):'Sign in to '+(challenge.origin||'this website');
    ui.authRealm.textContent=challenge.realm||'';ui.authRealm.hidden=!challenge.realm;
    const submitting=authPending.has(key);
    for(const control of [ui.authUser,ui.authPassword,ui.authSubmit,ui.authCancel])control.disabled=submitting;
    if(submitting)ui.authNote.textContent='Submitting…';
    if(!authFocused.has(key)){
      authFocused.add(key);
      queueMicrotask(async()=>{
        if(!active||authKey!==key||ui.auth.hidden)return;
        try{await bridge.browserSurface({action:'focus-chrome'});}catch{}
        if(active&&authKey===key&&!ui.auth.hidden)ui.authUser.focus({preventScroll:true});
      });
    }
  }
  async function answerAuth(cancel=false){
    const challenge=currentChallenge();if(!active||!challenge)return;
    const key=challengeKey(challenge);if(authPending.has(key))return;
    const request={action:cancel?'cancel-auth':'authenticate',tabId:challenge.tabId,challengeId:challenge.challengeId||challenge.id};
    if(!cancel){request.username=ui.authUser.value;request.password=ui.authPassword.value;}
    authDrafts.delete(key);ui.authUser.value='';ui.authPassword.value='';authPending.add(key);renderAuth();
    try{
      await bridge.browserSurface(request);
      authAnswered.add(key);
      if(active){render();await refresh();}
    }catch{
      if(active&&authKey===key)ui.authNote.textContent=cancel?'The sign-in request could not be cancelled. Try again.':'The sign-in details could not be submitted. Try again.';
    }finally{
      authPending.delete(key);
      if(active)renderAuth();
    }
  }
  function notice(message,error=false){
    if(!active)return;
    ui.status.textContent=String(message||'');ui.status.dataset.error=String(error);
    if(error)notify(message,true);
    scheduleGeometry();
  }
  function retireSurfaceError(){
    const previousError=surfaceError;surfaceError=null;
    if(previousError&&ui.status.dataset.error==='true'&&ui.status.textContent===previousError){ui.status.dataset.error='false';ui.status.textContent='';}
  }
  const surface=createNativeBrowserSurface({
    surface:request=>bridge.browserSurface(request),
    onError:error=>{if(active){pendingSelection=null;surfaceError=error.message;emptyKey='';ui.page.dataset.attached='false';notice(error.message,true);render();}},
    onAttached:tabId=>{if(active&&selected===tabId&&!openingBlank){
      pendingSelection=null;
      retireSurfaceError();
      if(emptyKey==='error'){emptyKey='';render();}
      ui.page.dataset.attached='true';
    }},
  });
  const usage=createBrowserUsageControls({mount,api,getTab:current,isBusy:()=>busy||Boolean(openingBlank),notice,
    onViewChange(){
      selectionRevision++;refreshSequence++;preferBackendSelection=false;pendingNavigation=null;
      const visible=usage.visible(tabs),previous=selected,remembered=usage.selection();
      selected=[remembered,selected,visible[0]?.tabId].find(id=>visible.some(tab=>tab.tabId===id))||null;
      usage.rememberSelection(selected);
      pendingSelection=selected;
      if(previous!==selected){surface.hide();ui.page.dataset.attached='false';}
      ui.status.dataset.error='false';paintAddress(true);render();
    },
    onMoveStart(){busy=true;refreshSequence++;render();},
    onMoveStatus(data,options){applyStatus(data,options);},
    onMoveEnd(){busy=false;render();void drainNewTabs();},
  });
  let folderModal=false,personalPanel=false;
  const personal=createBrowserPersonal({mount,bridge,getTab:current,openUrl:url=>operate('open',{url}),refresh,notice,
    onPanelChange:open=>{personalPanel=open;if(open)surface.hide();else scheduleGeometry();},onGeometry:scheduleGeometry});
  const folders=createBrowserFolders({mount,api,onModalChange:open=>{folderModal=open;if(open)surface.hide();else scheduleGeometry();},getTabs:()=>usage.visible(tabs),getSelected:()=>selected,isBusy:()=>busy,select,refresh,notice});
  function geometry(){
    geometryFrame=null;
    if(geometryTimer!==null){window.clearTimeout(geometryTimer);geometryTimer=null;}
    if(!active||folderModal||personalPanel||!surfaceReady||mount.hidden||!current()||closingTabs.has(selected)){surface.hide();return;}
    const bounds=nativePageBounds(ui.page.getBoundingClientRect(),{width:window.innerWidth,height:window.innerHeight});
    surface.show(selected,bounds);
  }
  function scheduleGeometry(){
    if(!active||geometryFrame!==null||geometryTimer!==null)return;
    // Chromium suspends animation frames in hidden/unfocused renderers. OAuth
    // popups must still attach to BLACKICE before the window regains focus.
    if(!document.hidden)geometryFrame=window.requestAnimationFrame(geometry);
    geometryTimer=window.setTimeout(()=>{
      geometryTimer=null;
      if(geometryFrame!==null){window.cancelAnimationFrame(geometryFrame);geometryFrame=null;}
      geometry();
    },document.hidden?32:250);
  }
  function renderTabs(){
    const restoreTabFocus=folders.captureFocus(ui.tabs);
    const filtered=usage.visible(tabs),visible=filtered.slice(0,tabLimit);
    const chosen=filtered.find(tab=>tab.tabId===selected);
    if(chosen&&!visible.includes(chosen))visible.push(chosen);
    const records=visible.map(tab=>({id:'tab:'+tab.tabId,tab}));
    if(openingBlank)records.push({id:'opening:'+openingBlank.revision,tab:null});
    const retained=new Set(records.map(record=>record.id));
    for(const [id,nodes] of tabNodes)if(!retained.has(id)){nodes.group.remove();tabNodes.delete(id);}
    for(let index=0;index<records.length;index++){
      const {id,tab}=records[index];let nodes=tabNodes.get(id);
      if(!nodes){
        const group=document.createElement('div');group.className='next-browser-tab-group';
        const button=text(group,'','button','next-browser-tab');button.type='button';button.setAttribute('role','tab');
        const owner=text(group,'','span','next-browser-tab-owner');
        const close=text(group,'×','button','next-browser-tab-close');close.type='button';
        button.addEventListener('click',()=>{if(!busy&&tab)select(tab.tabId);});
        close.addEventListener('click',()=>{if(!busy&&tab)void operate('close',{tabId:tab.tabId});});
        nodes={group,button,owner,close};tabNodes.set(id,nodes);
      }
      const label=tab?.url==='about:blank'?'New tab':tab?.title||tab?.url||'New tab…',chosen=tab?!openingBlank&&tab.tabId===selected:Boolean(openingBlank);
      if(nodes.button.textContent!==label)nodes.button.textContent=label;
      nodes.button.dataset.tabId=tab?.tabId||'';
      nodes.button.title=tab?(tab?.inUse?'In use · ':'')+(tab.url||label):'New tab';
      nodes.owner.textContent=tab?browserTabUsageLabel(tab):'';
      nodes.owner.hidden=!tab?.inUse;
      nodes.owner.title=nodes.owner.textContent;
      nodes.button.setAttribute('aria-selected',String(chosen));nodes.button.tabIndex=chosen?0:-1;
      nodes.button.disabled=busy;
      nodes.close.dataset.closeTab=tab?.tabId||'';nodes.close.disabled=busy||!tab;browserIconButton(nodes.close,'close','Close '+label);
      if(ui.tabs.children[index]!==nodes.group)ui.tabs.insertBefore(nodes.group,ui.tabs.children[index]||null);
    }
    ui.tabs.querySelector('.next-native-more-tabs')?.remove();
    ui.tabs.querySelector('.next-browser-tabs-empty')?.remove();
    if(!records.length)text(ui.tabs,usage.emptyLabel(),'span','next-browser-tabs-empty');
    if(filtered.length>visible.length){
      const more=text(ui.tabs,'More tabs ('+(filtered.length-visible.length)+')','button','next-native-more-tabs');more.type='button';
      more.addEventListener('click',()=>{tabLimit+=80;renderTabs();scheduleGeometry();});
    }
    folders.groupTabs(ui.tabs);restoreTabFocus();
  }
  function renderDownloads(){
    browserIconButton(ui.downloadsToggle,'download','Downloads'+(downloads.length?' ('+downloads.length+')':''));
    const key=JSON.stringify(downloads);
    if(key===downloadsKey)return;downloadsKey=key;ui.downloads.replaceChildren();
    text(ui.downloads,'Downloads','h2');
    if(!downloads.length)text(ui.downloads,'Downloaded files appear here.','p','next-help');
    for(const item of downloads.slice(-40).reverse()){
      const row=text(ui.downloads,'','div','next-native-download');
      text(row,item.name||'Download','strong');
      text(row,[item.status||'pending',item.status==='completed'?item.path:''].filter(Boolean).join(' · '),'span');
    }
  }
  function render(){
    usage.render();renderTabs();folders.render();renderDownloads();renderAuth();promptForm.render();personal.update();
    const siteNotice=nativeBrowserNotice(current());
    ui.siteNotice.textContent=siteNotice;ui.siteNotice.hidden=!siteNotice;

    const tab=current(),key=surfaceError&&tab?'error':tab?'page':openingBlank?'new':'empty';
    const paintKey=key==='empty'?key+JSON.stringify(usage.view):key;
    ui.back.disabled=busy||!tab||tab.canGoBack===false;
    ui.forward.disabled=busy||!tab||tab.canGoForward===false;
    ui.reload.disabled=busy||!tab;
    ui.go.disabled=busy||Boolean(openingBlank);ui.newTab.disabled=false;ui.closeAll.disabled=busy||tabs.length===0;
    if(paintKey!==emptyKey){
      emptyKey=paintKey;ui.page.replaceChildren();ui.page.dataset.attached='false';
      const panel=text(ui.page,'','div','next-native-browser-empty');
      text(panel,key==='error'?'This page could not be displayed.':key==='page'?'Opening page…':key==='new'?'New tab':usage.emptyLabel(),'h1');
      if(key==='error'){
        text(panel,surfaceError,'p');const retry=text(panel,'Retry page','button');retry.type='button';retry.id='next-browser-retry';
        retry.addEventListener('click',async()=>{const previous=selected;retireSurfaceError();emptyKey='';ui.status.dataset.error='false';ui.status.textContent='';render();await refresh();if(active&&current()&&selected===previous)surface.retry();});
      }else if(key!=='page')text(panel,'Enter an address above to open a tab.','p');
    }
    if(!tab)surface.hide();
    if(ui.status.dataset.error!=='true')ui.status.textContent=busy?'Working…':tab?.loading?'Loading…':'';
    scheduleGeometry();
  }
  function select(tabId){
    if(!active||busy||!tabs.some(tab=>tab.tabId===tabId))return;
    personal.close?.(false);retireSurfaceError();
    selectionRevision++;
    preferBackendSelection=false;surfaceReady=true;
    pendingNavigation=null;
    refreshSequence++;
    surface.hide();
    selected=tabId;pendingSelection=tabId;
    usage.rememberSelection(selected);
    paintAddress(true);ui.status.dataset.error='false';
    ui.page.dataset.attached='false';render();
  }
  async function drainNewTabs(){
    if(newTabDrain||destroyed)return;newTabDrain=true;
    try{while(active&&!busy&&newTabRequests.length){
      const request=newTabRequests.shift();await operate('open',{url:'about:blank'},{newTab:request});
    }}finally{newTabDrain=false;}
  }
  function newTab(){
    if(!active||destroyed)return;
    // Opening a tab in a conversation keeps that tab in the same owner and
    // uses this existing Browser workspace. No duplicate pane or window.
    if(current()?.owner?.taskId){
      const conversationId=current().owner.taskId;
      if(conversationNewTabBusy)return;
      if(typeof bridge.browserConversation!=='function'){notice('The conversation browser is unavailable.',true);return;}
      conversationNewTabBusy=true;
      void bridge.browserConversation({action:'new-tab',conversationId})
        .then(result=>{if(active&&result?.tabId){openTabId(result.tabId);ui.url.focus({preventScroll:true});}})
        .catch(error=>notice(error.message,true))
        .finally(()=>{conversationNewTabBusy=false;});
      return;
    }
    personal.close?.(false);retireSurfaceError();
    const request={revision:++selectionRevision};newTabRequests.push(request);openingBlank=request;
    preferBackendSelection=false;
    if(failedBlankDraft){addressDrafts.set(request,failedBlankDraft);failedBlankDraft=null;}
    refreshSequence++;surface.hide();ui.page.dataset.attached='false';paintAddress(true);render();ui.url.focus({preventScroll:true});
    void drainNewTabs();
  }
  function beginClosing(ids){
    const intent={ids:new Set(ids),pending:true,closed:new Set()};
    for(const id of intent.ids)closingTabs.set(id,intent);
    if(intent.ids.has(selected)){
      pendingSelection=null;retireSurfaceError();
      surface.hide();ui.page.dataset.attached='false';
    }
    return intent;
  }
  function settleClosing(intent,closedIds=[]){
    if(!intent?.pending)return;
    intent.pending=false;intent.closed=new Set(closedIds);
    // A read started before the close outcome cannot establish whether a failed
    // close left its target alive. Reconcile only through a later accepted read.
    refreshSequence++;
    for(const id of intent.closed){intent.ids.add(id);closingTabs.set(id,intent);addressDrafts.delete(id);}
    tabs=tabs.filter(tab=>!intent.closed.has(tab.tabId));
    if(intent.closed.has(selected)){selected=null;if(active)ui.page.dataset.attached='false';}
    if(intent.closed.has(pendingSelection))pendingSelection=null;
  }
  function applyStatus(data,{preferred}={}){
    if(!active||!data||!Array.isArray(data.tabs))return;
    const observed=nativeBrowserTabs(data),observedIds=new Set(observed.map(tab=>tab.tabId));
    for(const [id,intent] of closingTabs){
      if(!intent.pending&&(!intent.closed.has(id)||!observedIds.has(id)))closingTabs.delete(id);
    }
    const previous=selected,previousTabs=tabs,previousView=JSON.stringify(usage.view);
    tabs=observed.filter(tab=>!closingTabs.get(tab.tabId)?.closed.has(tab.tabId));
    usage.update({...data,tabs});
    folders.update(data);

    const visible=usage.visible(tabs),scoped={...data,tabs:visible};
    const scopeChanged=previousView!==JSON.stringify(usage.view);
    const popup=nativeBrowserPopupHandoff(previousTabs,tabs,previous);
    const opener=nativeBrowserPopupReturn(previousTabs,tabs,previous);
    const liveChallenges=new Set(tabs.map(tabChallenge).filter(Boolean).map(challengeKey));
    for(const collection of [authDrafts,authAnswered,authFocused])for(const key of collection.keys())if(!liveChallenges.has(key))collection.delete(key);
    if(authKey&&!liveChallenges.has(authKey)){authKey=null;ui.authUser.value='';ui.authPassword.value='';}
    downloads=(Array.isArray(data.downloads)?data.downloads:[]).filter(item=>item&&(!item.browser||item.browser==='relay'));
    selected=[preferred,popup,opener,pendingSelection,scopeChanged?usage.selection():null,preferBackendSelection?nativeBrowserSelection(scoped):null,selected,usage.selection()].find(id=>visible.some(tab=>tab.tabId===id))||nativeBrowserSelection(scoped,selected);
    // Status can hand off to a popup or replace a closed page before the next
    // geometry paint. Revoke its old attachment now, including late errors.
    if(selected!==previous){retireSurfaceError();surface.hide();ui.page.dataset.attached='false';}
    usage.rememberSelection(selected);
    if((popup&&selected===popup)||(opener&&selected===opener)){selectionRevision++;pendingSelection=selected;}
    preferBackendSelection=false;surfaceReady=true;
    if(!tabs.some(tab=>tab.tabId===pendingSelection))pendingSelection=null;
    for(const key of addressDrafts.keys())if(typeof key==='string'&&!tabs.some(tab=>tab.tabId===key))addressDrafts.delete(key);
    paintAddress(selected!==previous);
    render();
  }
  async function refresh(options={}){
    if(!active)return;
    const token=generation,sequence=++refreshSequence;
    try{
      const data=await api('/api/browser/status?view=contained');
      if(active&&token===generation&&sequence===refreshSequence)applyStatus(data,options);
    }catch(error){if(active&&token===generation&&sequence===refreshSequence)notice(error.message,true);}
  }
  async function operate(action,extra={},options={}){
    if(!active||busy||destroyed)return;
    const tabId=extra.tabId||selected,key=options.newTab||addressKey(),submittedAddressRevision=addressDrafts.get(key)?.revision;
    if(action!=='open'&&!tabId)return;
    if(action==='close'&&tabs.find(tab=>tab.tabId===tabId)?.inUse&&!window.confirm('This tab is marked in use. Close it anyway?'))return;
    const navigation=['open','navigate','back','forward','reload'].includes(action);
    if(navigation){personal.close?.(false);retireSurfaceError();}
    const operation={action,tabId:action==='open'?null:tabId,url:extra.url,existing:new Set(tabs.map(tab=>tab.tabId)),
      selectionRevision:options.newTab?.revision??selectionRevision,newTab:options.newTab||null};
    activeOperation=operation;pendingNavigation=navigation?operation:null;refreshSequence++;
    const closingSelected=action==='close'&&selected===tabId;
    const closingURL=action==='close'?tabs.find(tab=>tab.tabId===tabId)?.url:null;
    const closeIntent=action==='close'?beginClosing([tabId]):null;
    busy=true;ui.status.dataset.error='false';render();
    try{
      const result=await api('/api/browser/action','POST',{action,browser:'relay',...(action==='open'?{}:{tabId}),...extra},{deadlineMs:30000});
      if(destroyed||activeOperation!==operation)return;
      const ownsSelection=operation.selectionRevision===selectionRevision;
      if(action==='open'){
        if(typeof result?.tabId!=='string'||!result.tabId)throw Error('The new browser tab was not confirmed. Refresh before trying again.');
        const draft=addressDrafts.get(key);
        if(draft?.dirty&&(options.newTab||draft.revision!==submittedAddressRevision))addressDrafts.set(result.tabId,draft);
        addressDrafts.delete(key);
        if(options.newTab&&openingBlank===options.newTab)openingBlank=null;
        if(ownsSelection){selected=result.tabId;pendingSelection=selected;}

      }else if(action==='navigate'&&addressDrafts.get(key)?.revision===submittedAddressRevision)addressDrafts.delete(key);
      if(closeIntent)settleClosing(closeIntent,[tabId]);
      if(/^https?:/i.test(closingURL||'')){closedPages.push(closingURL);if(closedPages.length>25)closedPages.shift();}
      refreshSequence++;
      if(active){
        await refresh(action==='open'&&ownsSelection?{preferred:selected}:{});
        if(ownsSelection)paintAddress(true);
        if(ownsSelection&&selected===tabId&&!openingBlank&&['navigate','back','forward','reload'].includes(action))surface.retry();
        if(options.newTab&&ownsSelection&&selected===result.tabId)ui.url.focus({preventScroll:true});
      }
    }catch(error){
      if(!destroyed&&activeOperation===operation){
        if(closeIntent){
          settleClosing(closeIntent);
          if(active)await refresh(closingSelected&&operation.selectionRevision===selectionRevision?{preferred:tabId}:{});
          if(destroyed||activeOperation!==operation)return;
        }
        if(options.newTab){
          if(openingBlank===options.newTab){failedBlankDraft=addressDrafts.get(options.newTab)||null;openingBlank=null;if(active)paintAddress(true);}
          addressDrafts.delete(options.newTab);
        }
        if(active)notice(error.message,true);else deferredError=error.message;
      }
    }
    finally{
      if(activeOperation===operation){activeOperation=null;busy=false;if(pendingNavigation===operation)pendingNavigation=null;if(active)render();void drainNewTabs();}
    }
  }
  async function closeAllTabs(){
    if(!active||destroyed||busy||!tabs.length)return;
    const candidates=tabs.filter(tab=>!tab.inUse),named=candidates.map(tab=>tab.title||tab.url||tab.tabId);
    if(!candidates.length){notice('All tabs are marked in use. Release a mark before bulk closing.');return;}
    const warning='Close '+candidates.length+' unused tabs? Tabs marked in use will stay open.\n\n'+named.slice(0,35).join('\n');
    if(typeof window.confirm!=='function'||!window.confirm(warning))return;
    const closeIntent=beginClosing(candidates.map(tab=>tab.tabId)),closeSelection=selected,closeRevision=selectionRevision;
    refreshSequence++;
    busy=true;newTabRequests.length=0;ui.status.dataset.error='false';render();
    try{
      const result=await api('/api/browser/close-all','POST',{},{deadlineMs:30000});
      if(destroyed)return;
      settleClosing(closeIntent,Array.isArray(result.closedTabIds)?result.closedTabIds:[]);
      if(active)await refresh();
      if(destroyed)return;
      const outcome=browserCloseAllOutcome(result,tabs);
      if(outcome.incomplete)notice(outcome.message,true);
      else notify(outcome.message);
    }catch(error){
      if(!destroyed){
        settleClosing(closeIntent);
        if(active)await refresh(closeRevision===selectionRevision?{preferred:closeSelection}:{});
        if(!destroyed){if(active)notice(error.message,true);else deferredError=error.message;}
      }
    }
    finally{busy=false;if(active)render();void drainNewTabs();}
  }
  ui.form.addEventListener('submit',event=>{
    event.preventDefault();let url;
    try{url=personal.enabled?normalizeBrowserPersonalAddress(ui.url.value,personal.searchEngine):normalizeBrowserAddress(ui.url.value);}catch(error){notice(error.message,true);return;}
    if(!busy&&!openingBlank)void operate(!selected?'open':'navigate',{url});
  });
  ui.url.addEventListener('input',()=>{addressDrafts.set(addressKey(),{value:ui.url.value,dirty:true,revision:++addressRevision});});
  ui.auth.addEventListener('submit',event=>{event.preventDefault();void answerAuth();});
  ui.authCancel.addEventListener('click',()=>void answerAuth(true));
  ui.newTab.addEventListener('click',newTab);
  ui.closeAll.addEventListener('click',()=>void closeAllTabs());
  ui.back.addEventListener('click',()=>void operate('back'));
  ui.forward.addEventListener('click',()=>void operate('forward'));
  ui.reload.addEventListener('click',()=>void operate('reload'));
  ui.downloadsToggle.addEventListener('click',()=>{
    if(personal.enabled)return;
    ui.downloads.hidden=!ui.downloads.hidden;ui.downloadsToggle.setAttribute('aria-expanded',String(!ui.downloads.hidden));scheduleGeometry();
  });
  ui.devtools?.addEventListener('click',()=>{
    if(!active||!selected||typeof bridge.browserSurface!=='function')return;
    void bridge.browserSurface({action:'devtools'}).catch(error=>notice(error.message,true));
  });
  ui.clearData?.addEventListener('click',async()=>{
    if(!active||busy)return;
    if(typeof window.confirm==='function'&&!window.confirm('Clear cookies, site storage, and cache for the contained browser?'))return;
    try{
      await api('/api/browser/clear-data','POST',{});
      notify('Cleared contained browser cookies and cache.');
      if(active)void refresh();
    }catch(error){notice(error.message,true);}
  });
  ui.page.addEventListener('focus',()=>surface.focus());
  // Addresses of pages closed here this session, newest last, for Ctrl+Shift+T.
  const closedPages=[];
  function shortcut(kind){
    if(!active||mount.hidden)return;
    if(kind==='reopen-tab'){if(!busy&&closedPages.length)void operate('open',{url:closedPages.pop()});return;}
    if(personal.shortcut(kind))return;
    if(kind==='address'){ui.url.focus({preventScroll:true});ui.url.select();}
    if(kind==='new-tab')ui.newTab.click();
    if(kind==='close-tab'){if(!openingBlank&&selected)void operate('close');}
    if(kind==='reload')ui.reload.click();
    if(kind==='back')ui.back.click();
    if(/^tab-[1-9]$/.test(kind)&&!busy){
      // As in other browsers, 1 to 8 pick that position and 9 picks the last tab.
      const choices=usage.visible(tabs).map(tab=>tab.tabId),number=Number(kind.slice(4));
      const choice=number===9?choices.at(-1):choices[number-1];
      if(choice)select(choice);
    }
    if(kind==='forward')ui.forward.click();
    if((kind==='next-tab'||kind==='previous-tab')&&!busy){
      const choices=usage.visible(tabs).map(tab=>tab.tabId);
      if(choices.length){const index=choices.indexOf(selected),step=kind==='next-tab'?1:-1;
        select(choices[(index+step+choices.length)%choices.length]);}
    }
  }
  const keydown=event=>{
    if(!active)return;
    const inDialog=Boolean(event.target?.closest?.('dialog[open],[contenteditable="true"]'));
    const inField=['INPUT','TEXTAREA','SELECT'].includes(event.target?.tagName);
    if(event.altKey&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&['ArrowLeft','ArrowRight'].includes(event.key)){
      if(inDialog||inField)return;
      event.preventDefault();shortcut(event.key==='ArrowLeft'?'back':'forward');return;
    }
    const inOpenDialog=Boolean(event.target?.closest?.('dialog[open]'));
    if(event.key==='F5'&&!event.altKey){if(!inOpenDialog){event.preventDefault();shortcut('reload');}return;}
    if(event.altKey&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&event.key.toLowerCase()==='d'){if(!inOpenDialog){event.preventDefault();shortcut('address');}return;}
    if((event.ctrlKey||event.metaKey)&&!event.altKey&&!event.shiftKey&&/^[1-9]$/.test(event.key)){if(!inOpenDialog){event.preventDefault();shortcut('tab-'+event.key);}return;}
    if((event.ctrlKey||event.metaKey)&&!event.altKey&&event.key==='Tab'){
      event.preventDefault();shortcut(event.shiftKey?'previous-tab':'next-tab');return;
    }
    if((event.ctrlKey||event.metaKey)&&!event.altKey&&personal.enabled){
      const key=event.key.toLowerCase(),kind=key==='+'||key==='='?'zoom-in':key==='-'?'zoom-out':key==='0'?'zoom-reset':!event.shiftKey?{f:'find',d:'bookmark',j:'downloads'}[key]:null;
      if(kind&&!inDialog){event.preventDefault();shortcut(kind);return;}
    }
    if((event.ctrlKey||event.metaKey)&&event.shiftKey&&!event.altKey&&event.key.toLowerCase()==='t'){
      if(!inDialog){event.preventDefault();shortcut('reopen-tab');}return;
    }
    if((!event.ctrlKey&&!event.metaKey)||event.altKey||event.shiftKey)return;
    const key=event.key.toLowerCase();
    if(inDialog||(inField&&key!=='l'))return;
    const kind={l:'address',t:'new-tab',w:'close-tab',r:'reload'}[key];
    if(kind){event.preventDefault();shortcut(kind);}
  };
  document.addEventListener('keydown',keydown);
  const unsubscribeShortcut=bridge.onBrowserShortcut?.(shortcut);
  // Add-on tab selection is an explicit browser action, separate from the
  // global active-tab status changed by unrelated background work.
  const openTabId=tabId=>{
    if(!active||destroyed||typeof tabId!=='string'||!tabId||tabId.length>200)return;
    selectionRevision++;preferBackendSelection=false;pendingSelection=tabId;
    personal.close?.(false);retireSurfaceError();surface.hide();ui.page.dataset.attached='false';
    void refresh({preferred:tabId}).then(()=>{
      if(active&&selected===tabId&&current()?.url==='about:blank')
        ui.url.focus({preventScroll:true});
    });
  };
  const unsubscribeTabSelected=bridge.onBrowserTabSelected?.(openTabId);
  const observer=typeof window.ResizeObserver==='function'?new window.ResizeObserver(scheduleGeometry):null;
  observer?.observe(ui.page);
  window.addEventListener('resize',scheduleGeometry);
  window.addEventListener('scroll',scheduleGeometry,true);
  const onEvent=event=>{
    if(!active||typeof event?.type!=='string'||!event.type.startsWith('browser.'))return;
    clearTimeout(refreshTimer);refreshTimer=setTimeout(()=>{refreshTimer=null;void refresh();if(personal.enabled)void personal.refresh();},100);
  };
  return {
    enter(){if(destroyed||active)return;active=true;generation++;usage.enter();personal.enter();surfaceReady=false;preferBackendSelection=!busy&&!openingBlank;unsubscribe=events.subscribe(onEvent);render();void refresh();void drainNewTabs();if(deferredError){notice(deferredError,true);deferredError=null;}},
    openTabId,
    openConversationId(id){if(active)void refresh();},
    // Global status can be an older cached snapshot. Re-read the browser's own
    // state through its sequenced endpoint instead of repainting that snapshot.
    updateStatus(status){if(active&&status?.browser)onEvent({type:'browser.status'});},
    leave(){saveAuthDraft();folders.leave();personal.leave();toolsPanel.hidden=true;toolsToggle.setAttribute('aria-expanded','false');active=false;busy=false;conversationNewTabBusy=false;activeOperation=null;pendingNavigation=null;generation++;refreshSequence++;pendingSelection=null;
      unsubscribe?.();unsubscribe=null;clearTimeout(refreshTimer);refreshTimer=null;
      if(geometryFrame!==null)window.cancelAnimationFrame(geometryFrame);geometryFrame=null;
      if(geometryTimer!==null)window.clearTimeout(geometryTimer);geometryTimer=null;
      ui.page.dataset.attached='false';surface.hide();},
    destroy(){this.leave();destroyed=true;usage.destroy();folders.destroy();personal.destroy();newTabRequests.length=0;addressDrafts.clear();authDrafts.clear();ui.authUser.value='';ui.authPassword.value='';surface.destroy();closingTabs.clear();observer?.disconnect();unsubscribeShortcut?.();unsubscribeTabSelected?.();
      document.removeEventListener('keydown',keydown);window.removeEventListener('resize',scheduleGeometry);
      window.removeEventListener('scroll',scheduleGeometry,true);mount.innerHTML='';},
  };
}
