import { browserOwnerKey } from '../lib/browser-tab-selection.mjs';
import { conversationBrowserNode } from '../lib/browser-conversations.mjs';

function unavailable(message,code='BROWSER_WORKSPACE_UNAVAILABLE'){
  return Object.assign(new Error(message),{code,actionDispatched:false});
}
const validId=value=>typeof value==='string'&&value.length>0&&value.length<=200
  &&!(/[\u0000-\u001f\u007f]/.test(value));

/** Opens a conversation's actual tabs in BLACKICE's one existing Browser
 * workspace. Never creates a BrowserWindow, second pane, or Chromium session. */
export class ConversationBrowserNavigation {
  constructor({driver,getHost}){
    this.driver=driver;this.getHost=getHost;
  }
  open(owner,{newTab=false}={}){
    if(!owner||!validId(owner.taskId)||owner.conversationId!==owner.taskId)
      throw unavailable('Choose an active saved conversation.','BROWSER_CONVERSATION_OWNERSHIP');
    const host=this.getHost?.();
    if(!host||host.isDestroyed?.()||host.webContents?.isDestroyed?.()||typeof host.webContents?.send!=='function')
      throw unavailable('The BLACKICE Browser workspace is not ready.');
    const pages=[...this.driver.tabs.values()].filter(tab=>tab.owner?.taskId===owner.taskId
      &&tab.purpose!=='chat-mode'&&!tab.closing);
    const key=browserOwnerKey({taskId:owner.taskId,nodeId:conversationBrowserNode});
    const preferred=this.driver.ownerActiveTabs.get(key);
    const selected=pages.find(tab=>tab.id===preferred)||pages.at(-1);
    const tab=newTab||!selected
      ?this.driver.newTab('about:blank',{owner,humanCreated:true})
      :selected;
    if(!validId(tab?.id))throw unavailable('The conversation browser did not return a saved tab.');
    this.driver.ownerActiveTabs.set(key,tab.id);
    // The shell already knows how to route native browser handoffs to the
    // existing Browser workspace and select this exact conversation-owned tab.
    host.webContents.send('relay:browser-handoff',tab.id);
    return {opened:true,insideExistingBrowser:true,conversationId:owner.taskId,
      tabId:tab.id,created:tab!==selected};
  }
}
