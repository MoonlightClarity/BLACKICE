const { app, BaseWindow, WebContentsView, session } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const data = process.argv.find(s=>s.startsWith('--fixture-data='))?.slice('--fixture-data='.length);
if (!data) throw Error('Missing disposable profile.');
app.commandLine.appendSwitch('disable-gpu');
app.setPath('userData',data);
(async()=>{
  let a,b,hostA,hostB;
  try {
    await app.whenReady();
    const {createLiveBrowserWindow}=await import('../../desktop/browser-surface.mjs');
    const profile=session.fromPartition('persist:isolated-concurrent-native');
    const create=()=>createLiveBrowserWindow({ BaseWindow, WebContentsView, options:{
      width:800,height:600,webPreferences:{
        session:profile,backgroundThrottling:false,contextIsolation:true,nodeIntegration:false,
        webSecurity:true,sandbox:false,offscreen:false,
      },
    } });
    a=create();b=create();
    hostA=new BaseWindow({show:false,width:850,height:650});
    hostB=new BaseWindow({show:false,width:850,height:650});
    await Promise.all([
      a.webContents.loadURL('data:text/html;charset=utf-8,<h1 id="a">Job browser</h1><script>window.owner="job";window.count=0</script>'),
      b.webContents.loadURL('data:text/html;charset=utf-8,<h1 id="b">LinkedIn browser</h1><script>window.owner="linkedin";window.count=0</script>'),
    ]);
    const contentsIds=[a.webContents.id,b.webContents.id];
    a.attach(hostA,{x:0,y:0,width:700,height:450});
    b.attach(hostB,{x:0,y:0,width:700,height:450});
    const simultaneous={
      distinctContents:contentsIds[0]!==contentsIds[1],
      jobAttached:hostA.contentView.children.includes(a.view),
      linkedinAttached:hostB.contentView.children.includes(b.view),
      jobOwner:await a.webContents.executeJavaScript('window.owner'),
      linkedinOwner:await b.webContents.executeJavaScript('window.owner'),
    };
    await a.webContents.executeJavaScript('window.count++');
    const linkedinBefore=await b.webContents.executeJavaScript('window.count');
    a.hide();
    const afterJobHide={
      linkedinStillAttached:hostB.contentView.children.includes(b.view),
      linkedinNotDestroyed:!b.webContents.isDestroyed(),
      linkedinOwner:await b.webContents.executeJavaScript('window.owner'),
      linkedinCountUnchanged:await b.webContents.executeJavaScript('window.count')===linkedinBefore,
    };
    a.attach(hostA,{x:0,y:0,width:700,height:450});
    const final={
      jobRestored:await a.webContents.executeJavaScript('window.owner')==='job',
      jobCountRetained:await a.webContents.executeJavaScript('window.count')===1,
      linkedinUntouched:await b.webContents.executeJavaScript('window.owner')==='linkedin',
    };
    await fs.writeFile(path.join(data,'result.json'),JSON.stringify({ok:true,simultaneous,afterJobHide,final}));
    a.destroy();b.destroy();hostA.destroy();hostB.destroy();app.exit(0);
  }catch(error){
    await fs.writeFile(path.join(data,'result.json'),JSON.stringify({ok:false,error:error.stack||String(error)})).catch(()=>{});
    try{a?.destroy();b?.destroy();hostA?.destroy();hostB?.destroy();}catch{}
    app.exit(1);
  }
})();
