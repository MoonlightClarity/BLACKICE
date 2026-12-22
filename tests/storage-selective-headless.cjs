const {app,BrowserWindow}=require('electron');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),http=require('node:http'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');let server,win;const checks=[];
(async()=>{
 const profile=await fs.mkdtemp(path.join(os.tmpdir(),'blackice-storage-render-'));app.setPath('userData',profile);await app.whenReady();
 const production=await fs.readFile(path.join(root,'public/next/index.html'),'utf8'),styles=production.match(/<link[^>]+rel="stylesheet"[^>]*>/g).join('');
 const fixture="import {createStorageSettings} from '/next/workspaces/settings-storage.mjs';\nwindow.calls=[];let pending=null;\nconst api=async(route,method='GET',body)=>{window.calls.push({route,method,body});\nif(route==='/api/storage/overview')return {categories:[{id:'workspaceFiles',title:'Workspace files',bytes:24000,files:5,deletable:true,unsafe:false}],pending,policy:{autoClearTemporaryOnStartup:false}};\nif(route==='/api/storage/workspace/open'&&method==='POST')return {opened:true,path:'C:\\\\Users\\\\user\\\\AppData\\\\Roaming\\\\Relay\\\\workspace'};\nif(route==='/api/storage/reclaim')return {buckets:[],at:new Date().toISOString()};\nthrow Error(route);};\nwindow.storage=createStorageSettings({mount:document.querySelector('#next-settings-storage'),api,notify:()=>{}});window.storage.enter();window.ready=true;";
 const html='<!doctype html><html><head>'+styles+'</head><body><main id="next-settings-storage" style="max-width:100%;padding:16px"></main><script type="module">'+fixture+'</script></body></html>';
 server=http.createServer(async(req,res)=>{try{let pathname=new URL(req.url,'http://localhost').pathname;if(pathname==='/'){res.setHeader('Content-Type','text/html');return res.end(html);}let f=path.resolve(root,'public','.'+pathname);if(!f.startsWith(path.join(root,'public')+path.sep))throw Error();res.setHeader('Content-Type',({'.mjs':'text/javascript','.css':'text/css','.svg':'image/svg+xml'})[path.extname(f)]||'application/octet-stream');res.end(await fs.readFile(f));}catch{res.writeHead(404);res.end();}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));win=new BrowserWindow({show:false,width:1280,height:900,webPreferences:{contextIsolation:true,nodeIntegration:false}});
 await win.loadURL('http://127.0.0.1:'+server.address().port+'/');const js=async s=>{try{return await win.webContents.executeJavaScript(s,true);}catch(e){throw Error(s+' :: '+e.message);}};
 const wait=async s=>{for(let i=0;i<100;i++){if(await js(s))return;await new Promise(r=>setTimeout(r,30));}throw Error('Timed out '+s);};
 await wait('window.ready && !document.querySelector("#storage-refresh").disabled');
 for(const width of [1280,390]){
  win.setSize(width,900);
  await js('document.querySelector("#storage-tab-workspace").click();document.querySelector("#storage-workspace-open").click()');
  await wait('document.querySelector("#storage-workspace-status").textContent.includes("Opened") && !document.querySelector("#storage-workspace-open").disabled');
  assert.equal(await js('window.calls.filter(c=>c.route==="/api/storage/workspace/open").length>=1'),true);
  assert.equal(await js('document.documentElement.scrollWidth>innerWidth'),false,'No horizontal overflow at '+width);
  checks.push(width+'px: open workspace folder in Explorer and no overflow');
 }
 await js('window.storage.destroy()');console.log(JSON.stringify({passed:true,checks,scope:'Rendered production module/shared styles with fixture API only.'},null,2));
})().catch(e=>{console.error(e.stack);process.exitCode=1;}).finally(async()=>{win?.destroy();if(server)await new Promise(r=>server.close(r));app.exit(process.exitCode||0);});
