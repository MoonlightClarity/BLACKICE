import { browserURL } from '../lib/browser.mjs';
import { conversationBrowserNode } from '../lib/browser-conversations.mjs';
import { browserOwnerKey } from '../lib/browser-tab-selection.mjs';
import { requestBrowserHandoff } from './browser-handoff.mjs';

const invalid=(message,code='BROWSER_PANE_INVALID')=>Object.assign(new Error(message),{code,actionDispatched:false});
const validId=x=>typeof x==='string'&&x.length>0&&x.length<=200&&!/[\u0000-\u001f\u007f]/.test(x);
const supported={
  status:['action','conversationId'],
  select:['action','conversationId','tabId'],
  'new-tab':['action','conversationId','url'],
  navigate:['action','conversationId','tabId','url'],
  back:['action','conversationId','tabId'],
  forward:['action','conversationId','tabId'],
  reload:['action','conversationId','tabId'],
  close:['action','conversationId','tabId'],
  surface:['action','conversationId','operation','tabId','bounds'],
};
const isRequest=v=>v&&typeof v==='object'&&!Array.isArray(v)&&supported[v.action]&&validId(v.conversationId)
  &&Object.keys(v).every(k=>supported[v.action].includes(k));
function targetURL(value){
  const url=browserURL(value||'about:blank');
  if(url!=='about:blank'&&!/^https?:\/\//i.test(url))
    throw invalid('Use an HTTP or HTTPS address for a contained page.');
  return url;
}
function publicTab(tab){
  return {tabId:tab.tabId,title:tab.title,url:tab.url,parentTabId:tab.parentTabId,
    suspended:tab.suspended,loading:tab.loading,documentId:tab.documentId,
    canGoBack:tab.canGoBack,canGoForward:tab.canGoForward};
}

/** Conversation browser panes live in BLACKICE's *existing main window*.
 * No BrowserWindow is created. Every conversation page is born with that native
 * host as its permanent parent, while each conversation owns separate tab
 * selection and surface visibility. No page crosses between OS windows. */
export class InAppConversationBrowser {
  constructor({driver,host,onError=()=>{}}){
    this.driver=driver;this.host=host;this.contents=host.webContents;this.onError=onError;
    this.byTask=new Map();this.closed=false;
    this.changed=()=>{if(this.closed||this.host.isDestroyed()||this.contents.isDestroyed())return;
      this.contents.send('relay:conversation-pane-updated');
    };
    this.onHostNavigation=(event,_url,isInPlace,isMainFrame)=>{
      if((event?.isMainFrame===true||isMainFrame===true)
        &&(event?.isSameDocument!==true&&isInPlace!==true))this.hideSurfaces();
    };
    this.onRendererGone=()=>this.hideSurfaces();
    driver.on('changed',this.changed);
    this.contents.on('did-start-navigation',this.onHostNavigation);
    this.contents.on('render-process-gone',this.onRendererGone);
  }
  create(taskId,owner=null){
    if(this.closed||!validId(taskId))throw invalid('The conversation browser is unavailable.');
    let record=this.byTask.get(taskId);
    if(record){
      if(owner){record.owner=owner;record.title=String(owner.label||record.title).slice(0,160);}
      return record;
    }
    const title=String(owner?.label||'Conversation').slice(0,160);
    const surface=this.driver.createConversationSurface(taskId);
    record={taskId,title,owner:owner||null,selected:null,surface};
    this.byTask.set(taskId,record);
    return record;
  }
  tabsFor(record){
    return this.driver.status().tabs.filter(t=>t.owner?.taskId===record.taskId&&t.purpose!=='chat-mode');
  }
  recordForPage(id){
    if(!validId(id))throw invalid('Choose a saved browser page.');
    const tab=this.driver.tabs.get(id);
    if(!tab?.owner?.taskId||tab.purpose==='chat-mode')
      throw invalid('Choose a conversation-owned page.','BROWSER_PANE_OWNERSHIP');
    return tab;
  }
  status(record){
    const tabs=this.tabsFor(record),key=browserOwnerKey({taskId:record.taskId,nodeId:conversationBrowserNode});
    const active=[record.selected,this.driver.ownerActiveTabs.get(key),tabs[0]?.tabId]
      .find(id=>tabs.some(t=>t.tabId===id))||null;
    record.selected=active;
    return {conversationId:record.taskId,title:record.title,activeTab:active,
      tabs:tabs.map(publicTab),surface:record.surface.status()};
  }
  async showForConversation(owner,{foreground=true}={}){
    if(!owner||!validId(owner.taskId)||owner.conversationId!==owner.taskId)
      throw invalid('Choose a saved conversation.','BROWSER_PANE_OWNERSHIP');
    const record=this.create(owner.taskId,owner),tabs=this.tabsFor(record);
    const key=browserOwnerKey({taskId:owner.taskId,nodeId:conversationBrowserNode});
    const choice=tabs.find(t=>t.tabId===this.driver.ownerActiveTabs.get(key))||tabs.at(-1);
    const tabId=choice?.tabId||this.driver.newTab('about:blank',{owner,humanCreated:true}).id;
    record.selected=tabId;
    if(this.host.isDestroyed())throw invalid('BLACKICE has closed.','BROWSER_PANE_CLOSED');
    if(foreground){if(!this.host.isVisible())this.host.show();this.host.focus();}
    this.host.webContents.send('relay:conversation-pane-open',{conversationId:record.taskId,title:record.title,tabId});
    return {opened:true,embedded:true,conversationId:record.taskId,tabId,
      paneCount:this.byTask.size};
  }
  async showForTab(tabId,{foreground=true}={}){
    const tab=this.recordForPage(tabId);
    const owner={...tab.owner,conversationId:tab.owner.taskId};
    const record=this.create(owner.taskId,owner);
    record.selected=tabId;
    if(foreground){if(!this.host.isVisible())this.host.show();this.host.focus();}
    this.host.webContents.send('relay:conversation-pane-open',{conversationId:record.taskId,title:record.title,tabId});
    return {opened:true,embedded:true,conversationId:record.taskId,tabId,
      paneCount:this.byTask.size};
  }
  async handoff(tab,args,{signal}={}){
    await this.showForTab(tab.id,{foreground:false});
    const record=this.byTask.get(tab.owner.taskId);
    return requestBrowserHandoff({driver:this.driver,host:this.host,tab,args,signal,
      surface:record.surface,
      sendToRenderer:()=>this.host.webContents.send('relay:conversation-pane-open',{
        conversationId:record.taskId,title:record.title,tabId:tab.id})});
  }
  async perform(sender,request){
    if(sender!==this.contents||sender.isDestroyed?.())
      throw invalid('Only the BLACKICE application may control its embedded browser.','BROWSER_PANE_UNTRUSTED');
    if(!isRequest(request))throw invalid('Choose a supported conversation browser action.');
    const record=this.byTask.get(request.conversationId);
    if(!record)throw invalid('Open the conversation browser from Chat first.','BROWSER_PANE_NOT_OPEN');
    const action=request.action;
    if(action==='status')return this.status(record);
    if(action==='surface'){
      if(!['attach','bounds','hide','focus','focus-chrome'].includes(request.operation))
        throw invalid('Choose a supported embedded browser display operation.');
      if(request.operation==='attach'){
        const tab=this.recordForPage(request.tabId);
        if(tab.owner.taskId!==record.taskId||this.status(record).activeTab!==tab.id)
          throw invalid('That tab is not selected in this conversation.','BROWSER_PANE_OWNERSHIP');
        // A saved tab may be suspended with no WebContents yet. It will be
        // materialized into the current host by surface.perform(). If it was
        // created before this desktop window (headless mode), adopt that same
        // live Chromium view once rather than destroying its page and session.
        if(tab.window && tab.window.homeHost!==this.host
          && tab.window.adoptHomeHost?.(this.host)!==true)
          throw invalid('This tab belongs to a different native browser host.','BROWSER_PANE_HOME_MISMATCH');
      }
      return record.surface.perform(this.host,{action:request.operation,
        ...(request.tabId!==undefined?{tabId:request.tabId}:{}),
        ...(request.bounds!==undefined?{bounds:request.bounds}:{})});
    }
    if(action==='select'){
      const tab=this.recordForPage(request.tabId);
      if(tab.owner.taskId!==record.taskId)throw invalid('That tab belongs to another conversation.','BROWSER_PANE_OWNERSHIP');
      record.selected=tab.id;return this.status(record);
    }
    if(action==='new-tab'){
      const prior=this.status(record).activeTab;
      const owner=prior?this.recordForPage(prior).owner:record.owner;
      if(!owner)throw invalid('Conversation ownership is missing. Reopen it from Chat.');
      const tab=this.driver.newTab(targetURL(request.url||'about:blank'),{owner,humanCreated:true});
      record.selected=tab.id;return this.status(record);
    }
    const tab=this.recordForPage(request.tabId);
    if(tab.owner.taskId!==record.taskId)throw invalid('That tab belongs to another conversation.','BROWSER_PANE_OWNERSHIP');
    if(action==='close'){
      await this.driver.perform({action:'close',tabId:tab.id},{source:'user',owner:tab.owner});
      return this.status(record);
    }
    await this.driver.perform({action,tabId:tab.id,
      ...(action==='navigate'?{url:targetURL(request.url)}:{})},{source:'user',owner:tab.owner});
    record.selected=tab.id;return this.status(record);
  }
  hideSurfaces(){
    for(const record of this.byTask.values())record.surface.hide();
  }
  closeAll(){
    if(this.closed)return;this.closed=true;this.driver.off('changed',this.changed);
    this.contents.removeListener('did-start-navigation',this.onHostNavigation);
    this.contents.removeListener('render-process-gone',this.onRendererGone);
    for(const record of this.byTask.values()){
      record.surface.hide();this.driver.releaseConversationSurface(record.surface);
    }
    this.byTask.clear();
  }
}
