const {app,BrowserWindow,BaseWindow,WebContentsView,session,protocol,ipcMain}=require('electron');
const fs=require('node:fs/promises'),path=require('node:path');
const {EventEmitter}=require('node:events');
const data=process.argv.find(a=>a.startsWith('--fixture-data='))?.split('=').slice(1).join('=');
const root=path.resolve(__dirname,'../..');
protocol.registerSchemesAsPrivileged([{ scheme: 'blackice-qa', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
app.commandLine.appendSwitch('disable-gpu');
app.setPath('userData',data);
// Match BLACKICE desktop: closing an auxiliary window does not end the app
// while the driver is still parking its native page views.
app.on('window-all-closed',()=>{});
(async()=>{
 let manager,driver;
 try{
  await app.whenReady();
  // Real BLACKICE keeps its main desktop window alive while conversation
  // windows close; reproduce that lifetime rather than closing the only windows.
  const desktopShell=new BrowserWindow({show:false,width:800,height:600});
  const {createLiveBrowserWindow}=await import('../../desktop/browser-surface.mjs');
  const {BrowserSurfaceHost}=await import('../../desktop/browser-surface.mjs');
  const {ConversationBrowserWindows}=await import('../../desktop/conversation-browser-windows.mjs');
  const files={'/conversation-browser.html':['text/html','conversation-browser.html'],
    '/conversation-browser.css':['text/css','conversation-browser.css'],
    '/conversation-browser.mjs':['text/javascript','conversation-browser.mjs']};
  const origin='blackice-qa://fixture';
  protocol.handle('blackice-qa', async request=>{
    const entry=files[new URL(request.url).pathname];
    if (!entry) return new Response('Not found',{status:404});
    return new Response(await fs.readFile(path.join(root,'public',entry[1])),
      {headers:{'Content-Type':entry[0],'Cache-Control':'no-store'}});
  });
  const profile=session.fromPartition('persist:conversation-chrome-fixture');
  driver=new EventEmitter();
  driver.tabs=new Map();driver.folders=new Map();driver.ownerActiveTabs=new Map();
  driver.surfaces=new Set();driver.activeTab='personal';driver.persist=()=>{};
  driver.tab=id=>{const value=driver.tabs.get(id);if(!value)throw Error('Missing tab');return value;};
  driver.status=()=>({tabs:[...driver.tabs.values()].map(t=>({
    tabId:t.id,owner:t.owner,folderId:t.folderId,url:t.url,title:t.title,
    documentId:t.id,suspended:false,canGoBack:false,canGoForward:false,loading:false,
  }))});
  driver.activate=async()=>{};driver.setHumanSurface=async()=>{};
  driver.savedStatus=async()=>driver.status();
  driver.claimSurface=(tab,requester)=>{
   for(const surface of driver.surfaces)if(surface!==requester&&(surface.current===tab||surface.pending===tab))surface.hide();
  };
  driver.createConversationSurface=taskId=>{
   const value=new BrowserSurfaceHost(driver,{ownerTaskId:taskId});driver.surfaces.add(value);return value;
  };
  driver.releaseConversationSurface=surface=>{surface.hide();driver.surfaces.delete(surface);};
  let count=0;
  for(const id of ['job','linkedin']){
   driver.folders.set(id,{kind:'task',taskId:id,name:id==='job'?'Job search':'LinkedIn'});
   const wc=createLiveBrowserWindow({WebContentsView,BaseWindow,options:{
     width:800,height:600,webPreferences:{session:profile,webSecurity:true,
       contextIsolation:true,nodeIntegration:false,sandbox:false,backgroundThrottling:false},
   }});
   await wc.webContents.loadURL('data:text/html,<title>'+id+'</title><h1>'+id+'</h1>');
   driver.tabs.set(id,{id,owner:{taskId:id,runId:id+'-run',nodeId:'conversation'},folderId:id,title:id,url:'about:blank',window:wc});
   count++;
  }
  // A new saved chat has no existing task-owned browser pages. Its header
  // entry point must still produce a real native page and an address-ready UI.
  driver.folders.set('fresh',{kind:'task',taskId:'fresh',name:'Fresh test'});
  driver.newTab=(url,{owner})=>{
    const id='fresh-'+(++count);
    const window=createLiveBrowserWindow({WebContentsView,BaseWindow,options:{
      width:800,height:600,webPreferences:{session:profile,webSecurity:true,
        contextIsolation:true,nodeIntegration:false,sandbox:false,backgroundThrottling:false},
    }});
    void window.webContents.loadURL(url);
    const tab={id,owner,folderId:'fresh',title:'New tab',url,window};
    driver.tabs.set(id,tab);driver.emit('changed');return tab;
  };
  // No desktop focus or visible windows: the chrome renderer and native pages
  // are still real Electron objects in a disposable fixture.
  function HiddenWindow(options){
   const win=new BrowserWindow({...options,show:false,x:-3000,y:-3000});
   win.setOpacity(0);
   win.show=()=>win.showInactive();
   win.focus=()=>{};
   return win;
  }
  manager=new ConversationBrowserWindows({driver,BrowserWindow:HiddenWindow,
    origin,preload:path.join(root,'desktop','conversation-browser-preload.cjs')});
  ipcMain.handle('relay:conversation-browser',(event,request)=>manager.perform(event.sender,request));
  await manager.showForTab('job');await manager.showForTab('linkedin');
  const first=await manager.showForConversation({taskId:'fresh',conversationId:'fresh',runId:'fresh-run',nodeId:'conversation',label:'Fresh test'});
  const second=await manager.showForConversation({taskId:'fresh',conversationId:'fresh',runId:'fresh-run',nodeId:'conversation',label:'Fresh test'});
  if(first.tabId!==second.tabId||driver.tabs.size!==3)throw Error('Zero-tab chat was not reused');
  const records=['job','linkedin','fresh'].map(task=>manager.byTask.get(task));
  let observed;
  for(let i=0;i<60;i++){
   await new Promise(ok=>setTimeout(ok,100));
   observed=records.map(record=>({
     attached:record.surface.status().attached,tab:record.surface.status().tabId,
     url:record.window.webContents.getURL(),
   }));
   if(observed.every(v=>v.attached))break;
  }
  const titles=await Promise.all(records.map(record=>record.window.webContents.executeJavaScript('document.querySelector("#conversation-title").textContent')));
  const prestates=await Promise.all(records.map(record=>record.window.webContents.executeJavaScript('window.conversationBrowser.request({action:"status"})')));
  if(!observed.every(v=>v.attached))throw Error('New window renderer failed to attach: '+JSON.stringify({observed,titles,prestates}));
  if(prestates[0].activeTab!=='job'||prestates[1].activeTab!=='linkedin'||prestates[2].activeTab!==first.tabId)
   throw Error('Wrong window selection: '+JSON.stringify(prestates));
  if(titles[0]!=='Job search'||titles[1]!=='LinkedIn'||titles[2]!=='Fresh test')throw Error('Window chrome not loaded: '+titles);
  const focused=await records[2].window.webContents.executeJavaScript('document.activeElement?.id');
  if(focused!=='address')throw Error('New chat browser did not focus the address bar: '+focused);
  if(driver.activeTab!=='personal')throw Error('Conversation window displaced global selection');
  await fs.writeFile(path.join(data,'result-chrome.json'),JSON.stringify({ok:true,titles,
    tabs:prestates.map(v=>v.activeTab),observed,initialAddressFocused:true,
    attachedCount:records.filter(r=>r.surface.status().attached).length}));
  for(const tab of driver.tabs.values())tab.window.destroy();
  manager.closeAll();
  protocol.unhandle('blackice-qa');
  app.quit();

 }catch(error){
  await fs.writeFile(path.join(data,'result-chrome.json'),JSON.stringify({ok:false,error:error.stack||String(error)})).catch(()=>{});
  try{manager?.closeAll();for(const tab of driver?.tabs?.values()||[])tab.window.destroy();protocol.unhandle('blackice-qa');}catch{}
  app.exit(1);
 }
})();
