/** In-app browser panes. All Chromium pages remain child views of the single
 * BLACKICE desktop window; distinct conversations retain separate selection,
 * focus, tab bars and browser-surface generations. No OS windows are created. */
export function createConversationBrowserDock({mount,bridge=globalThis.window?.relayDesktop,onOpen=()=>{}}={}){
  if(!mount||typeof bridge?.browserPane!=='function'||typeof bridge?.onBrowserPaneOpen!=='function')
    return {destroy(){}};
  const doc=mount.ownerDocument,win=doc.defaultView||globalThis.window;
  const host=doc.createElement('section');host.id='blackice-browser-dock';host.hidden=true;
  host.setAttribute('aria-label','Conversation browser panes');
  const head=doc.createElement('div');head.className='blackice-browser-dock-head';
  const heading=doc.createElement('strong');heading.textContent='Conversation browsers';
  const add=doc.createElement('button');add.type='button';add.textContent='+ Selected chat';
  add.title='Open the selected saved Chat conversation alongside existing browser panes';
  const dismiss=doc.createElement('button');dismiss.type='button';dismiss.textContent='Hide browsers';
  dismiss.title='Hide the browser panes without closing their tabs';
  const note=doc.createElement('span');note.className='blackice-browser-dock-note';
  note.textContent='One BLACKICE window · shared Chromium session';
  head.append(heading,note,add,dismiss);
  add.addEventListener('click',async()=>{
    let conversationId;
    try{conversationId=win.localStorage?.getItem('blackice.next.selected')}catch{}
    if(!conversationId||conversationId==='new'){
      note.textContent='Select a saved Chat conversation first.';return;
    }
    try{await bridge.browserWindow({action:'show',conversationId});
      note.textContent='One BLACKICE window · shared Chromium session';}
    catch(error){note.textContent=String(error?.message||error)}
  });
  const grid=doc.createElement('div');grid.className='blackice-browser-dock-grid';
  host.append(head,grid);mount.append(host);
  const panes=new Map();let closed=false,updatedTimer=null,geometryFrame=null;
  const make=(tag,text='',className='')=>{const element=doc.createElement(tag);if(className)element.className=className;if(text)element.textContent=text;return element};
  const id=elementId=>host.querySelector('#'+elementId);
  const request=(conversationId,details)=>bridge.browserPane({conversationId,...details});
  const present=()=>{host.hidden=panes.size===0;const n=panes.size;grid.style.gridTemplateColumns=n<2?'minmax(340px,1fr)':'repeat('+n+',minmax(340px,1fr))'};
  const errorMessage=error=>String(error?.message||error||'Browser pane failed.');
  function create(conversationId,title){
    const root=make('section','','blackice-browser-pane');
    root.dataset.conversationId=conversationId;
    root.setAttribute('aria-label','Browser for '+title);
    const caption=make('div','','blackice-browser-pane-caption');
    const name=make('strong',title,'blackice-browser-pane-title');
    const hide=make('button','×','blackice-browser-pane-hide');hide.type='button';hide.title='Hide this pane and keep its pages open';
    caption.append(name,hide);
    const nav=make('form','','blackice-browser-pane-nav');
    const back=make('button','←');back.type='button';back.title='Back';
    const forward=make('button','→');forward.type='button';forward.title='Forward';
    const reload=make('button','↻');reload.type='button';reload.title='Reload';
    const address=make('input');address.type='text';address.spellcheck=false;address.autocomplete='url';
    address.setAttribute('aria-label','Address for '+title);
    address.placeholder='Enter website address';
    const go=make('button','Go');go.type='submit';
    const plus=make('button','+ Tab');plus.type='button';plus.title='Open a new tab in this conversation';
    const close=make('button','Close tab');close.type='button';
    nav.append(back,forward,reload,address,go,plus,close);
    const tabs=make('div','','blackice-browser-pane-tabs');tabs.setAttribute('role','tablist');
    tabs.setAttribute('aria-label','Tabs for '+title);
    const notice=make('div','','blackice-browser-pane-notice');
    notice.setAttribute('role','status');notice.setAttribute('aria-live','polite');
    const page=make('div','','blackice-browser-pane-page');
    page.setAttribute('aria-label','Chromium browser page for '+title);page.tabIndex=-1;
    root.append(caption,nav,tabs,notice,page);grid.append(root);
    const p={conversationId,title,root,name,hide,nav,back,forward,reload,address,go,plus,close,tabs,notice,page,
      state:null,selected:null,attached:null,busy:false,hidden:false,renderedTabs:new Map(),
      draft:false,sequence:0,pending:Promise.resolve(),refreshTimer:null};
    const send=details=>request(conversationId,details);
    const current=()=>p.state?.tabs?.find(x=>x.tabId===p.state.activeTab)||null;
    const showError=err=>{p.notice.textContent=errorMessage(err);p.notice.dataset.error='true'};
    const clearError=()=>{p.notice.textContent='';p.notice.dataset.error='false'};
    function bounds(){
      if(!p.root.isConnected||host.hidden||p.root.hidden||p.root.getClientRects().length===0)return null;
      const rect=p.page.getBoundingClientRect();
      const left=Math.max(0,Math.ceil(rect.left)),top=Math.max(0,Math.ceil(rect.top));
      const right=Math.min(win.innerWidth,Math.floor(rect.right));
      const bottom=Math.min(win.innerHeight,Math.floor(rect.bottom));
      if(right<=left||bottom<=top)return null;
      return {x:left,y:top,width:right-left,height:bottom-top};
    }
    function paint(){
      if(closed||p.hidden)return;
      const tab=current();p.selected=tab?.tabId||null;
      p.name.textContent=p.title;
      if(!p.draft&&doc.activeElement!==p.address)p.address.value=tab?.url==='about:blank'?'':tab?.url||'';
      p.back.disabled=p.busy||!tab?.canGoBack;p.forward.disabled=p.busy||!tab?.canGoForward;
      p.reload.disabled=p.busy||!tab;p.close.disabled=p.busy||!tab;
      p.go.disabled=p.busy;p.plus.disabled=p.busy;
      const ids=new Set();
      for(const item of p.state?.tabs||[]){
        ids.add(item.tabId);
        let button=p.renderedTabs.get(item.tabId);
        if(!button){button=make('button');button.type='button';button.setAttribute('role','tab');
          button.addEventListener('click',()=>void select(item.tabId));
          p.renderedTabs.set(item.tabId,button);}
        button.textContent=item.title||item.url||'New tab';button.title=item.url||button.textContent;
        button.disabled=p.busy;
        button.setAttribute('aria-selected',String(item.tabId===tab?.tabId));
        p.tabs.append(button);
      }
      for(const [key,button] of p.renderedTabs)if(!ids.has(key)){button.remove();p.renderedTabs.delete(key);}
      if(!ids.size)p.tabs.textContent='No tabs · select + Tab to start.';
      else if(p.tabs.childNodes.length!==ids.size){
        // An earlier empty label is text, not another tab.
        for(const node of [...p.tabs.childNodes])if(node.nodeType===3)node.remove();
      }
      p.page.dataset.attached=String(p.state?.surface?.attached&&p.state.surface.tabId===p.selected);
    }
    async function surface(operation,more={}){
      return send({action:'surface',operation,...more});
    }
    async function attach(){
      const token=++p.sequence,tab=current(),rect=bounds();
      if(closed||p.hidden||!rect||!tab){if(p.attached){await surface('hide');p.attached=null;}return}
      if(p.attached===tab.tabId&&p.state?.surface?.attached&&p.state.surface.tabId===tab.tabId){
        await surface('bounds',{bounds:rect});return;
      }
      if(p.attached&&p.attached!==tab.tabId)await surface('hide');
      const result=await surface('attach',{tabId:tab.tabId,bounds:rect});
      if(token!==p.sequence||closed||p.hidden)return;
      if(!result?.attached||result.tabId!==tab.tabId)throw Error('The Chromium page did not attach to its in-app pane.');
      p.attached=tab.tabId;
      if(p.state)p.state.surface=result;
      p.page.dataset.attached='true';
    }
    function serialized(work){
      const next=p.pending.catch(()=>{}).then(async()=>{if(closed||p.hidden)return;try{await work()}catch(err){showError(err)}});
      p.pending=next;return next;
    }
    async function refreshNow(){
      let state=await send({action:'status'});if(closed||p.hidden)return;
      // Website sign-ins and link popups are first-class tabs of this same
      // conversation. Follow an actual new child of the currently visible tab;
      // another conversation's popup must never alter this pane selection.
      const previous=p.state?.activeTab,known=new Set(p.state?.tabs?.map(t=>t.tabId)||[]);
      const popup=state.tabs?.find(t=>t.parentTabId===previous&&!known.has(t.tabId));
      if(popup)state=await send({action:'select',tabId:popup.tabId});
      if(closed||p.hidden)return;
      p.state=state;p.title=state.title||p.title;paint();await attach();
    }
    const refresh=()=>serialized(refreshNow);
    const operate=(action,extra={})=>serialized(async()=>{
      p.busy=true;paint();
      try {
        const tab=current();
        const state=await send({action,...(action!=='new-tab'&&tab?.tabId?{tabId:tab.tabId}:{}),...extra});
        if(closed||p.hidden)return;
        p.state=state;p.draft=false;clearError();paint();await attach();
      }finally{p.busy=false;paint();}
    });
    const select=tabId=>serialized(async()=>{
      const currentId=current()?.tabId;
      if(currentId===tabId)return;
      p.sequence++;
      if(p.attached){await surface('hide');p.attached=null;}
      p.state=await send({action:'select',tabId});p.draft=false;paint();await attach();
    });
    function schedule(){if(p.refreshTimer!==null)clearTimeout(p.refreshTimer);p.refreshTimer=setTimeout(()=>{p.refreshTimer=null;void refresh()},100);}
    p.schedule=schedule;p.refresh=refresh;p.paint=paint;
    p.geometry=()=>serialized(async()=>{if(p.attached)await attach()});
    p.closePanel=()=>serialized(async()=>{
      if(p.attached)await surface('hide');
      p.attached=null;p.hidden=true;p.sequence++;
      clearTimeout(p.refreshTimer);p.refreshTimer=null;
      p.root.remove();panes.delete(conversationId);present();scheduleAllGeometry();
    });
    hide.addEventListener('click',()=>void p.closePanel());
    address.addEventListener('input',()=>{p.draft=true});
    nav.addEventListener('submit',event=>{event.preventDefault();const url=address.value.trim();if(url)void operate(current()?'navigate':'new-tab',{url})});
    back.addEventListener('click',()=>void operate('back'));
    forward.addEventListener('click',()=>void operate('forward'));
    reload.addEventListener('click',()=>void operate('reload'));
    plus.addEventListener('click',()=>void operate('new-tab'));
    close.addEventListener('click',()=>void operate('close'));
    p.page.addEventListener('click',()=>void serialized(()=>surface('focus')));
    return p;
  }
  function scheduleAllGeometry(){
    if(geometryFrame!==null)win.cancelAnimationFrame(geometryFrame);
    geometryFrame=win.requestAnimationFrame(()=>{geometryFrame=null;
      for(const pane of panes.values())void pane.geometry();
    });
  }
  function open({conversationId,title}={}){
    if(closed||typeof conversationId!=='string'||!conversationId||conversationId.length>200)return;
    let pane=panes.get(conversationId);
    if(!pane){pane=create(conversationId,String(title||'Conversation').slice(0,160));panes.set(conversationId,pane);}
    pane.hidden=false;
    onOpen();
    present();
    void pane.refresh();
    scheduleAllGeometry();
    pane.root.scrollIntoView({block:'nearest',inline:'nearest'});
  }
  const unsubOpen=bridge.onBrowserPaneOpen(open);
  const unsubUpdated=bridge.onBrowserPaneUpdated(()=>{
    if(updatedTimer!==null)clearTimeout(updatedTimer);
    updatedTimer=setTimeout(()=>{updatedTimer=null;for(const pane of panes.values())pane.schedule()},120);
  });
  const unsubShortcut=bridge.onBrowserPaneShortcut?.(({conversationId,action})=>{
    const pane=panes.get(conversationId);if(!pane)return;
    const actions={address:()=>{pane.address.focus();pane.address.select()},
      'new-tab':()=>pane.plus.click(),'close-tab':()=>pane.close.click(),
      reload:()=>pane.reload.click(),back:()=>pane.back.click(),forward:()=>pane.forward.click()};
    actions[action]?.();
    if(['next-tab','previous-tab'].includes(action)&&pane.state?.tabs?.length){
      const idx=pane.state.tabs.findIndex(t=>t.tabId===pane.state.activeTab);
      const delta=action==='next-tab'?1:-1;
      const next=pane.state.tabs[(idx+delta+pane.state.tabs.length)%pane.state.tabs.length];
      pane.tabs.querySelectorAll('button')[pane.state.tabs.indexOf(next)]?.click();
    }
  });
  dismiss.addEventListener('click',()=>{for(const pane of [...panes.values()])void pane.closePanel()});
  win.addEventListener('resize',scheduleAllGeometry);
  win.addEventListener('scroll',scheduleAllGeometry,true);
  const observer=typeof win.ResizeObserver==='function'?new win.ResizeObserver(scheduleAllGeometry):null;
  observer?.observe(host);
  return {open,get count(){return panes.size},get panes(){return panes},
    destroy(){
      closed=true;clearTimeout(updatedTimer);if(geometryFrame!==null)win.cancelAnimationFrame(geometryFrame);
      unsubOpen?.();unsubUpdated?.();unsubShortcut?.();
      observer?.disconnect();
      win.removeEventListener('resize',scheduleAllGeometry);
      win.removeEventListener('scroll',scheduleAllGeometry,true);
      for(const pane of panes.values()){clearTimeout(pane.refreshTimer);void request(pane.conversationId,{action:'surface',operation:'hide'}).catch(()=>{});}
      panes.clear();host.remove();
    }};
}
