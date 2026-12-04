const {app,BrowserWindow,BaseWindow,WebContentsView,session}=require('electron');
const fs=require('node:fs/promises'),path=require('node:path');
const {EventEmitter}=require('node:events');
const data=process.argv.find(x=>x.startsWith('--fixture-data='))?.slice('--fixture-data='.length);
if(!data)throw Error('Disposable fixture profile required.');
app.commandLine.appendSwitch('disable-gpu');
app.setPath('userData',data);
app.on('window-all-closed',()=>{});
(async()=>{
 let host,driver;
 try{
   await app.whenReady();
   const {createLiveBrowserWindow,BrowserSurfaceHost}=await import('../../desktop/browser-surface.mjs');
   const {ConversationBrowserNavigation}=await import('../../desktop/conversation-browser-navigation.mjs');
   host=new BrowserWindow({width:920,height:740,show:false,backgroundColor:'#101010',
     webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true}});
   await host.loadURL('data:text/html,<title>BLACKICE</title><p>Original workspace</p>');
   const profile=session.fromPartition('persist:browser-workspace-native-test');
   driver=new EventEmitter();
   driver.tabs=new Map();driver.ownerActiveTabs=new Map();driver.activeTab='personal';
   driver.persist=()=>{};
   driver.tab=id=>{const tab=driver.tabs.get(id);if(!tab)throw Error('Missing page '+id);return tab;};
   driver.status=()=>({tabs:[...driver.tabs.values()].map(t=>({tabId:t.id,owner:t.owner,url:t.url,purpose:t.purpose}))});
   driver.activate=async()=>{};
   driver.setHumanSurface=async()=>{};
   driver.savedStatus=async()=>driver.status();
   driver.claimSurface=(tab,current)=>{};
   let next=0;
   function make(id,owner,url){
     const window=createLiveBrowserWindow({WebContentsView,BaseWindow,homeHost:host,
       options:{width:800,height:600,webPreferences:{session:profile,webSecurity:true,
         contextIsolation:true,nodeIntegration:false,sandbox:false,backgroundThrottling:false}}});
     const tab={id,owner,purpose:null,url,window};
     driver.tabs.set(id,tab);
     tab.ready=window.webContents.loadURL(url);
     return tab;
   }
   driver.newTab=(url,{owner})=>make('fresh-'+(++next),owner,url);
   const alice={taskId:'alice',conversationId:'alice',runId:'run-a',nodeId:'conversation',label:'Alice'};
   const bob={taskId:'bob',conversationId:'bob',runId:'run-b',nodeId:'conversation',label:'Bob'};
   const original=make('alice-existing',alice,'data:text/html,<title>Alice</title><script>window.counter=7</script>');
   await original.ready;
   const contentsId=original.window.webContents.id;
   const navigation=new ConversationBrowserNavigation({driver,getHost:()=>host});
   const surface=new BrowserSurfaceHost(driver);
   const bounds={x:0,y:0,width:700,height:500};
   const first=navigation.open(alice);
   if(driver.activeTab!=='personal')throw Error('The Chat navigation alone changed the global browser page.');
   if(first.tabId!==original.id||first.created)throw Error('Original owned page was not selected.');
   const firstAttached=await surface.perform(host,{action:'attach',tabId:first.tabId,bounds});
   if(!firstAttached.attached||firstAttached.tabId!==first.tabId||!host.contentView.children.includes(original.window.view))
     throw Error('Original Chromium page did not attach to the one existing host.');
   const bobTab=navigation.open(bob);
   await driver.tab(bobTab.tabId).ready;
   if(!bobTab.created||bobTab.conversationId!=='bob')throw Error('New conversation did not get its own owned page.');
   const bobAttached=await surface.perform(host,{action:'attach',tabId:bobTab.tabId,bounds});
   if(!bobAttached.attached||!host.contentView.children.includes(driver.tab(bobTab.tabId).window.view))
     throw Error('Second task page could not use the same native Browser host.');
   const again=navigation.open(alice);
   const restored=await surface.perform(host,{action:'attach',tabId:again.tabId,bounds});
   const retainedState=await original.window.webContents.executeJavaScript('window.counter');
   const report={passed:restored.attached&&restored.tabId===first.tabId,
     onlyDesktopWindow:BrowserWindow.getAllWindows().length===1,
     browserWindows:BrowserWindow.getAllWindows().length,
     sameHostViews:host.contentView.children.includes(original.window.view)
       &&host.contentView.children.includes(driver.tab(bobTab.tabId).window.view),
     originalWebContentsPreserved:original.window.webContents.id===contentsId,
     retainedDocumentState:retainedState,
     navigationOnly:driver.activeTab===original.id,totalOwnedTabs:driver.tabs.size,
     firstTab:first.tabId,secondTab:bobTab.tabId,restoredTab:again.tabId};
   if(!report.passed||!report.onlyDesktopWindow||!report.sameHostViews||
      !report.originalWebContentsPreserved||report.retainedDocumentState!==7||
      !report.navigationOnly||report.totalOwnedTabs!==2)
      throw Error('One-workspace Chromium acceptance failed: '+JSON.stringify(report));
   await fs.writeFile(path.join(data,'result.json'),JSON.stringify(report));
   surface.hide();for(const tab of driver.tabs.values())tab.window.destroy();
   host.destroy();app.exit(0);
 }catch(error){
   await fs.writeFile(path.join(data,'result.json'),JSON.stringify({passed:false,error:error.stack||String(error)})).catch(()=>{});
   try{for(const tab of driver?.tabs?.values()||[])tab.window.destroy();host?.destroy();}catch{}
   app.exit(1);
 }
})();
