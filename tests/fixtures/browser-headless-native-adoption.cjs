const {app,BaseWindow,BrowserWindow,WebContentsView,session}=require('electron');
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const data=process.argv.find(value=>value.startsWith('--fixture-data='))?.slice('--fixture-data='.length);
if(!data||!path.isAbsolute(data))throw Error('Supply isolated fixture directory');
app.commandLine.appendSwitch('disable-gpu');
app.setPath('userData',data);
app.on('window-all-closed',()=>{});
(async()=>{
 let view,host,wrongHost;
 const report={passed:false,checks:[]};
 const check=(name,details={})=>report.checks.push({name,...details});
 try{
  await app.whenReady();
  const {createLiveBrowserWindow}=await import('../../desktop/browser-surface.mjs');
  const partition=session.fromPartition('persist:headless-adoption-fixture');
  view=createLiveBrowserWindow({WebContentsView,BaseWindow,options:{
    width:860,height:680,webPreferences:{session:partition,contextIsolation:true,
    nodeIntegration:false,webSecurity:true,backgroundThrottling:false}
  }});
  const oldContents=view.webContents,oldId=oldContents.id;
  assert.equal(view.homeHost,null);
  const html='<title>Still the same page</title><input id="field"><button id="click" style="position:absolute;left:20px;top:120px;width:220px;height:80px">Click</button><script>window.count=7;window.clicks=0;document.getElementById("click").addEventListener("click",e=>{window.clicks++;window.trusted=e.isTrusted});</script>';
  await oldContents.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html));
  const previous=await oldContents.executeJavaScript('({count,clicks})');
  assert.deepEqual(previous,{count:7,clicks:0});
  check('preexisting-headless-chromium-state',{webContentsId:oldId,count:previous.count,parkingWindows:BaseWindow.getAllWindows().length});
  // The user creates a real main BLACKICE window later. Migrate the already
  // materialized page once, preserving Chromium identity and its live DOM.
  host=new BrowserWindow({width:1120,height:800,show:false,webPreferences:{contextIsolation:true,nodeIntegration:false}});
  assert.equal(view.adoptHomeHost(host),true);
  assert.equal(view.homeHost,host);
  assert.strictEqual(view.webContents,oldContents);
  assert.equal(view.webContents.id,oldId);
  assert.ok(host.contentView.children.includes(view.view));
  assert.equal(BaseWindow.getAllWindows().length,1,'Temporary headless host must be retired');
  view.attach(host,{x:8,y:48,width:820,height:610});
  const state=await oldContents.executeJavaScript('({count,clicks,url:location.href})');
  assert.equal(state.count,7);
  assert.match(state.url,/^data:text\/html/);
  check('one-time-adoption-preserves-live-document',{sameWebContents:true,count:state.count,osWindows:BaseWindow.getAllWindows().length});
  // Hide and reattach to the same host. The view must never be parked or
  // reparented again after this one-time explicit in-app transition.
  view.hide();
  assert.ok(host.contentView.children.includes(view.view));
  assert.equal(view.isVisible(),false);
  view.attach(host,{x:30,y:72,width:780,height:580});
  assert.strictEqual(view.webContents,oldContents);
  assert.equal(await oldContents.executeJavaScript('window.count'),7);
  assert.equal(view.adoptHomeHost(host),true);
  wrongHost=new BrowserWindow({width:900,height:700,show:false});
  assert.equal(view.adoptHomeHost(wrongHost),false);
  assert.throws(()=>view.attach(wrongHost,{x:0,y:0,width:300,height:300}),{code:'BROWSER_HOME_MISMATCH'});
  assert.ok(host.contentView.children.includes(view.view));
  check('stable-host-after-hide-and-reopen',{sameWebContents:true,foreignHostDenied:true,count:7});
  report.passed=true;
  await fs.writeFile(path.join(data,'result.json'),JSON.stringify(report,null,2)+'\n');
  view.destroy();host.destroy();wrongHost.destroy();app.exit(0);
 }catch(cause){
  report.error=cause.stack||String(cause);
  await fs.writeFile(path.join(data,'result.json'),JSON.stringify(report,null,2)+'\n').catch(()=>{});
  console.error(report.error);
  try{view?.destroy();host?.destroy();wrongHost?.destroy()}catch{}
  app.exit(1);
 }
})();