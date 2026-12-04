const {app,BrowserWindow,BaseWindow,WebContentsView,protocol,ipcMain}=require('electron');
const fs=require('node:fs/promises'),path=require('node:path'),http=require('node:http');
const {pathToFileURL}=require('node:url');
const root=path.resolve(__dirname,'../..');
const out=process.argv.find(x=>x.startsWith('--fixture-data='))?.slice(15);
if(!root||!out)throw Error('Provide source and evidence paths');
protocol.registerSchemesAsPrivileged([{scheme:'blackice-pane-qa',privileges:{standard:true,secure:true,supportFetchAPI:true,stream:true}}]);
app.commandLine.appendSwitch('disable-gpu');
app.setPath('userData',path.join(out,'profile'));
app.on('window-all-closed',()=>{});
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const wait=async(fn,label,ms=10000)=>{const start=Date.now();while(Date.now()-start<ms){let x=await fn();if(x)return x;await sleep(90)}throw Error('Timeout: '+label)};
const result={passed:false,checks:[],error:null};
let driver,manager,host,server;
const check=(name,facts)=>{result.checks.push({name,...facts});console.log(name,JSON.stringify(facts))};
const is=(condition,message)=>{if(!condition)throw Error(message)};
(async()=>{
try{
 await fs.mkdir(out,{recursive:true});
 await app.whenReady();
 const html='<html><head><title>BLACKICE Chat-to-browser acceptance</title><link rel="stylesheet" href="/next/base.css"><link rel="stylesheet" href="/next/chat.css"><link rel="stylesheet" href="/next/chat-management.css"><link rel="stylesheet" href="/next/conversation-browser-panes.css"><style>html,body{height:100%;margin:0}#chat-root{height:100%;width:250px}#next-stage{position:relative;height:100%}</style></head><body><div id="chat-root"></div><div id="next-stage"></div><script type="module" src="/inapp-chat-renderer.mjs"></script></body></html>';
 protocol.handle('blackice-pane-qa',async req=>{
  const part=new URL(req.url).pathname;
  if(part==='/inapp.html')return new Response(html,{headers:{'Content-Type':'text/html'}});
  if(part==='/inapp-chat-renderer.mjs')return new Response(await fs.readFile(path.join(root,'tests','fixtures','inapp-chat-renderer.mjs')),{headers:{'Content-Type':'text/javascript'}});
  const file=path.resolve(root,'public','.'+part);
  if(!file.startsWith(path.join(root,'public')+path.sep))return new Response('Denied',{status:403});
  const type=file.endsWith('.css')?'text/css':'text/javascript';
  try{return new Response(await fs.readFile(file),{headers:{'Content-Type':type}})}
  catch{return new Response('Missing',{status:404})}
 });
 const page='<!doctype html><title>Native pane proof</title><h1 id="site">Native in-app Chromium</h1><button id="tap" style="position:fixed;top:80px;left:35px;width:180px;height:70px">Click native page</button><input id="answer" style="position:fixed;top:180px;left:35px"><script>window.clicks=0;tap.addEventListener("click",e=>{clicks++;window.clickedTrusted=e.isTrusted});</script>';
 server=http.createServer((req,res)=>{res.setHeader('Content-Type','text/html');res.end(page)});
 await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
 const siteUrl='http://127.0.0.1:'+server.address().port+'/page';
 host=new BrowserWindow({width:1410,height:900,show:false,
   webPreferences:{preload:path.join(root,'desktop','preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true,webSecurity:true}});
 host.setPosition(-3000,-3000);host.setOpacity(0);host.showInactive();
 await host.loadURL('blackice-pane-qa://fixture/inapp.html');
 await wait(()=>host.webContents.executeJavaScript('Boolean(window.inappReady)','',true),'in-app renderer ready');
 const {ElectronBrowserDriver}=await import(pathToFileURL(path.join(root,'desktop','browser-driver.mjs')).href);
 const {createLiveBrowserWindow}=await import(pathToFileURL(path.join(root,'desktop','browser-surface.mjs')).href);
 const {InAppConversationBrowser}=await import(pathToFileURL(path.join(root,'desktop','conversation-browser-panels.mjs')).href);
 await fs.mkdir(path.join(out,'data'),{recursive:true});
 driver=await new ElectronBrowserDriver({dataDir:path.join(out,'data'),downloadDir:path.join(out,'downloads'),
    liveSurface:true,createSurfaceWindow:(options,tab)=>createLiveBrowserWindow({BaseWindow,WebContentsView,options,homeHost:tab?.owner?.taskId?host:null})}).init();
 manager=new InAppConversationBrowser({driver,host});
 ipcMain.handle('relay:conversation-pane',(event,request)=>manager.perform(event.sender,request));
 const ownerA={taskId:'chat-A',conversationId:'chat-A',runId:'run-A',nodeId:'conversation',label:'Conversation A'};
 const ownerB={taskId:'chat-B',conversationId:'chat-B',runId:'run-B',nodeId:'conversation',label:'Conversation B'};
 ipcMain.handle('relay:browser-window',(event,request)=>{
  if(event.sender!==host.webContents||request?.action!=='show'||!['chat-A','chat-B'].includes(request.conversationId))throw Error('Invalid Chat browser entry');
  return manager.showForConversation(request.conversationId==='chat-A'?ownerA:ownerB,{foreground:false});
 });
 await wait(()=>host.webContents.executeJavaScript("document.querySelector('#next-chat-browser')?.hidden===false && document.querySelector('#next-chat-title')?.textContent==='Conversation A'"),'Chat browser header visible');
 await host.webContents.executeJavaScript("document.querySelector('#next-chat-browser').click()");
 await wait(()=>manager.byTask.get('chat-A')?.surface.status().attached,'Chat header opened native pane');
 const a={tabId:manager.status(manager.byTask.get('chat-A')).activeTab};
 check('chat-header-to-inapp-pane',{actualDOMClick:true,embedded:true,desktopWindows:BrowserWindow.getAllWindows().length});
 await wait(()=>manager.byTask.get('chat-A').surface.status().attached,'first pane surface');
 is(BrowserWindow.getAllWindows().length===1,'First pane created another desktop BrowserWindow');
 check('first-pane',{onlyOSWindow:true,firstTab:a.tabId,attached:true});
 await wait(()=>host.webContents.executeJavaScript(`(()=>{const b=[...document.querySelectorAll('#next-chat-list button')].find(x=>x.textContent.includes('Conversation B'));return Boolean(b);})()`),'Second saved chat in Chat sidebar');
 await host.webContents.executeJavaScript(`(()=>{const b=[...document.querySelectorAll('#next-chat-list button')].find(x=>x.textContent.includes('Conversation B'));b.click();return true;})()`);
 await wait(()=>host.webContents.executeJavaScript(`document.querySelector('#next-chat-title')?.textContent==='Conversation B'`),'Second Chat selected');
 await host.webContents.executeJavaScript(`document.querySelector('.blackice-browser-dock-head button').click()`);
 await wait(()=>manager.byTask.get('chat-B')?.surface.status().attached,'Dock opens selected second Chat');
 const b={tabId:manager.status(manager.byTask.get('chat-B')).activeTab};
 check('second-chat-selected-from-app',{actualChatSelection:true,secondPaneCreated:true,osWindows:BrowserWindow.getAllWindows().length});
 await wait(()=>manager.byTask.get('chat-B').surface.status().attached,'second pane surface');
 is(BrowserWindow.getAllWindows().length===1,'Second pane created another desktop BrowserWindow');
 const aRecord=manager.byTask.get('chat-A'),bRecord=manager.byTask.get('chat-B');
 is(aRecord.surface.status().attached&&bRecord.surface.status().attached,'Two panes cannot remain simultaneously attached');
 is(driver.tab(a.tabId).window.homeHost===host&&driver.tab(b.tabId).window.homeHost===host,'Pages not permanently hosted in main window');
 const layout=await host.webContents.executeJavaScript('([...document.querySelectorAll(".blackice-browser-pane-page")].map(x=>{const r=x.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}}))');
 is(layout.length===2&&layout[0].x+layout[0].width<=layout[1].x+1,'Browser panes overlap in the existing host');
 check('two-panes-one-window',{osWindows:1,viewRects:layout,attached:[aRecord.surface.status().tabId,bRecord.surface.status().tabId]});
 // Real controls in the existing renderer navigate two independent native WebContents.
 const navigate=async(index,to)=>{
  await host.webContents.executeJavaScript('(()=>{const p=document.querySelectorAll(".blackice-browser-pane")['+index+'];const input=p.querySelector("input");input.value='+JSON.stringify(to)+';p.querySelector("form").dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));return true})()');
  await wait(()=>manager.byTask.get(index?'chat-B':'chat-A').status, 'noop',500).catch(()=>{});
  const id=index?'chat-B':'chat-A';
  await wait(()=>manager.status(manager.byTask.get(id)).tabs.some(tab=>tab.url===to),id+' navigation');
  const tab=driver.tab(manager.status(manager.byTask.get(id)).activeTab);
  const site=await wait(()=>tab.window.webContents.executeJavaScript('document.querySelector("#site")?.textContent'),id+' native HTML');
  is(site==='Native in-app Chromium',id+' loaded wrong content');
 };
 await navigate(0,siteUrl+'?a');
 await navigate(1,siteUrl+'?b');
 is(aRecord.surface.status().attached&&bRecord.surface.status().attached,'Navigation detached a competing pane');
 check('independent-navigation',{a:manager.status(aRecord).tabs[0].url,b:manager.status(bRecord).tabs[0].url});
 const pageA=driver.tab(a.tabId),pageB=driver.tab(b.tabId);
 const originalA=pageA.window.webContents.id,originalB=pageB.window.webContents.id;
 for(const [tab,expected] of [[pageA,1],[pageB,1]]){
  const wc=tab.window.webContents;
  const hit=()=>wc.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseMoved',x:105,y:115});
  await hit();
  await wc.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mousePressed',x:105,y:115,button:'left',clickCount:1});
  await wc.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseReleased',x:105,y:115,button:'left',clickCount:1});
  const clicks=await wc.executeJavaScript('({clicks,clickedTrusted})');
  is(clicks.clicks===expected&&clicks.clickedTrusted===true,'Real mouse click failed in owned native pane');
  await wc.executeJavaScript('document.querySelector("#answer").focus()');
  await wc.debugger.sendCommand('Input.insertText',{text:'Text on '+tab.owner.taskId});
  is(await wc.executeJavaScript('document.querySelector("#answer").value')==='Text on '+tab.owner.taskId,'Typing failed');
 }
 check('actual-page-mouse-and-keyboard',{trusted:true,typed:true,pageIds:[originalA,originalB]});
 // The first pane creates and switches tabs without moving the other Chromium page.
 await host.webContents.executeJavaScript('document.querySelectorAll(".blackice-browser-pane .blackice-browser-pane-nav button")[4].click()');
 await wait(()=>manager.status(aRecord).tabs.length===2,'pane A new tab');
 await wait(()=>aRecord.surface.status().tabId!==a.tabId,'new tab attachment');
 // A real user cannot click a tab strip while a prior action is disabled.
 await wait(()=>host.webContents.executeJavaScript('(()=>{const p=document.querySelectorAll(".blackice-browser-pane")[0];const b=p?.querySelectorAll(".blackice-browser-pane-tabs button");return b?.length===2&&!b[0].disabled;})()'),'tab-strip control enabled after new tab');
 is(bRecord.surface.status().attached&&bRecord.surface.status().tabId===b.tabId,'Pane A tab creation affected pane B');
 await host.webContents.executeJavaScript('document.querySelectorAll(".blackice-browser-pane")[0].querySelectorAll(".blackice-browser-pane-tabs button")[0].click()');
 await wait(()=>aRecord.surface.status().tabId===a.tabId,'pane A tab return');
 is(pageA.window.webContents.id===originalA&&pageB.window.webContents.id===originalB,'Tab switch changed Chromium page identity');
 check('tab-switch-without-detaching',{aTabs:manager.status(aRecord).tabs.length,bTabs:manager.status(bRecord).tabs.length});
 // Hide one pane, prove its WebContents survives and agent reads while other remains.
 await host.webContents.executeJavaScript('document.querySelectorAll(".blackice-browser-pane-hide")[0].click()');
 await wait(()=>!aRecord.surface.status().attached,'hide pane A');
 is(!pageA.window.isDestroyed()&&pageA.window.webContents.id===originalA,'Hiding a pane destroyed the Chromium page');
 is(bRecord.surface.status().attached,'Hiding pane A broke pane B');
 const snapshot=await driver.perform({action:'snapshot',tabId:a.tabId},{source:'agent',owner:ownerA});
 is(Array.isArray(snapshot.frames)&&snapshot.frames.length>0,'Agent cannot read hidden conversation page');
 check('hidden-pane-agent-continuity',{frames:snapshot.frames.length,bStillVisible:true});
 await manager.showForConversation(ownerA,{foreground:false});
 await wait(()=>aRecord.surface.status().attached,'reopen pane A');
 is(pageA.window.webContents.id===originalA,'Reopening a pane replaced the Chromium page');
 is(BrowserWindow.getAllWindows().length===1,'Reopening a pane created desktop window');
 result.passed=true;
 check('final',{osWindows:1,embeddedPanes:2,persistedWebContents:[originalA,originalB]});
}catch(e){result.error=e.stack||String(e);console.error(result.error)}
finally{
 try{await fs.mkdir(out,{recursive:true});await fs.writeFile(path.join(out,'result.json'),JSON.stringify(result,null,2))}catch{}
 try{manager?.closeAll();await driver?.close?.();server?.close();host?.destroy();protocol.unhandle('blackice-pane-qa')}catch{}
 if(result.passed)app.quit();else app.exit(1);
}
})();
