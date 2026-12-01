import { app, BrowserWindow, BaseWindow, WebContentsView, dialog } from 'electron';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { ElectronBrowserDriver } from '../../desktop/browser-driver.mjs';
import { createLiveBrowserWindow } from '../../desktop/browser-surface.mjs';
import { BrowserWorkspace, createBrowserToolHandler } from '../../lib/browser.mjs';
import { TaskExternalContextStore } from '../../lib/task-external-context.mjs';

const argument = name => process.argv.find(value => value.startsWith('--' + name + '='))?.slice(name.length + 3);
const dataDir = argument('fixture-data'), mode = argument('fixture-mode');
if (!dataDir || !path.isAbsolute(dataDir) || !['live','offscreen'].includes(mode)) throw Error('An isolated fixture directory and mode are required.');
const resultPath = path.join(dataDir, 'result.json'), checks = [], observations = [];
const emergencyExit = error => {
  fs.writeFileSync(resultPath, JSON.stringify({ok:false,mode,checks,observations,error:String(error?.stack || error)}));
  app.exit(1);
};
process.on('uncaughtException', emergencyExit); process.on('unhandledRejection', emergencyExit);
dialog.showErrorBox = (title, message) => emergencyExit(Error(title + ': ' + message));
app.setPath('userData', path.join(dataDir, 'profile'));
app.on('window-all-closed', () => {});
app.on('browser-window-created', (_event, window) => {
  window.setFocusable(false); window.setSkipTaskbar(true);
  window.on('show', () => { window.hide(); emergencyExit(Error('A fixture window became visible.')); });
});
const timer = setTimeout(() => emergencyExit(Error('Overlay fixture timed out.')), 75000);
const markup = dense => `<!doctype html><title>Generic overlay fixture</title>
<style>
body{margin:0;font:16px sans-serif} [hidden]{display:none!important}
#search{position:fixed;left:24px;top:20px;width:300px;height:32px;z-index:30}
#contact{position:fixed;left:500px;top:180px;width:160px;height:50px}
#draft{position:fixed;left:500px;top:300px;width:220px;height:80px}
#help-open{position:fixed;left:500px;top:420px}
#modal-open{position:fixed;left:650px;top:420px}
.background{position:fixed;left:5px;bottom:5px;width:130px;height:25px}
#shade{position:fixed;inset:0;background:#0005;z-index:10}
#suggestions{position:fixed;left:24px;top:70px;width:330px;height:220px;background:white;z-index:20;padding:12px}
[role=option]{padding:12px} #suggestions button{margin-top:10px}
#help{padding:30px} #modal{padding:40px}
iframe{position:fixed;left:24px;top:420px;width:300px;height:120px}
</style>
<input id="search" aria-label="Search people" value="Ada">
<button id="contact">Contact info</button>
<textarea id="draft" aria-label="Unsent message">Keep this unsent draft</textarea>
<button id="help-open" popovertarget="help">Open help</button>
<button id="modal-open">Open dialog</button>
<iframe src="/frame" title="Independent frame"></iframe>
${Array.from({length:dense?340:20},(_,i)=>'<button class="background">Background control '+i+'</button>').join('')}
<div id="shade"></div>
<div id="suggestions" role="listbox" aria-label="Search suggestions">
<div role="option">Ada Lovelace</div><div role="option">Ada Byron</div><button id="close-search">Close suggestions</button>
</div>
<div id="help" popover><p>Contextual help</p><button popovertarget="help" popovertargetaction="hide">Close help</button></div>
<dialog id="modal" aria-label="Message dialog"><button id="close-dialog">Close dialog</button></dialog>
<script>
window.fixture={contactClicks:0,escapeEvents:[],focusEvents:0,closeClicks:0};
sessionStorage.setItem('fixture-session','retained-session');
const search=document.getElementById('search'),suggestions=document.getElementById('suggestions'),shade=document.getElementById('shade');
function closeSearch(){suggestions.hidden=true;shade.hidden=true;}
search.addEventListener('focus',()=>fixture.focusEvents++);
search.addEventListener('click',()=>{suggestions.hidden=false;shade.hidden=false;});
document.getElementById('contact').onclick=()=>fixture.contactClicks++;
document.getElementById('close-search').onclick=()=>{fixture.closeClicks++;closeSearch();};
document.getElementById('modal-open').onclick=()=>document.getElementById('modal').showModal();
document.getElementById('close-dialog').onclick=()=>document.getElementById('modal').close();
document.addEventListener('keydown',event=>{if(event.key==='Escape'&&!suggestions.hidden){fixture.escapeEvents.push({trusted:event.isTrusted,key:event.key});closeSearch();}});
search.focus();
</script>`;
const childMarkup = '<!doctype html><title>Frame region</title><div role="menu" aria-label="Frame menu"><button>Frame action</button></div>';

app.whenReady().then(async () => {
  let driver, browser, server, result;
  try {
    server = http.createServer((req,res) => {
      res.setHeader('Content-Type','text/html; charset=utf-8');
      res.end(req.url === '/frame' ? childMarkup : markup(new URL(req.url,'http://fixture.test').searchParams.has('dense')));
    });
    await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    driver = await new ElectronBrowserDriver({dataDir,downloadDir:path.join(dataDir,'downloads'),
      ...(mode === 'live' ? {liveSurface:true,createSurfaceWindow:options=>createLiveBrowserWindow({BaseWindow,WebContentsView,options})} : {}),
    }).init();
    browser = new BrowserWorkspace({driver});
    const owner={taskId:'overlay-fixture',runId:'overlay-run',nodeId:'agent'};
    const handler=createBrowserToolHandler({browser,owner});
    const archive=new TaskExternalContextStore({dataDir,taskId:owner.taskId,thresholdBytes:1000});
    const call=args=>({name:'relay_browser',arguments:{browser:'relay',...args}});
    const parse=response=>JSON.parse(response.contentItems[0].text);
    const run=async args=>{const response=await handler(call(args));assert.equal(response.success,true,JSON.stringify(response));return {response,page:parse(response)};};
    const elements=page=>page.frames.flatMap(frame=>frame.elements||[]);
    const find=(page,name)=>{const found=elements(page).find(item=>item.name===name);assert.ok(found,'Missing '+name);return found;};
    let tabId, snapshot;
    const fresh=async()=>{snapshot=await run({action:'snapshot',tabId});return snapshot.page;};
    const press=async key=>{const page=await fresh();return run({action:'press',tabId,key,
      expectedUrl:page.url,expectedDocumentId:page.documentId,observationReceipt:page.observationReceipt});};
    const click=async name=>{const page=await fresh();return run({action:'click',tabId,ref:find(page,name).ref});};
    for(const dense of [false,true]){
      snapshot=await run(tabId?{action:'navigate',tabId,url:origin+'/?dense=1'}:{action:'open',url:origin+'/'});
      tabId=snapshot.page.tabId;
      const tab=driver.tab(tabId),wc=tab.window.webContents;
      const nativeInputs=[],sendCommand=wc.debugger.sendCommand.bind(wc.debugger);
      wc.debugger.sendCommand=(method,params,...rest)=>{if(method.startsWith('Input.'))nativeInputs.push({method,type:params.type});return sendCommand(method,params,...rest);};
      const state=()=>wc.executeJavaScript('({search:document.getElementById("search").value,draft:document.getElementById("draft").value,session:sessionStorage.getItem("fixture-session"),active:document.activeElement.id,open:!document.getElementById("suggestions").hidden,scroll:[scrollX,scrollY],...structuredClone(fixture)})');
      const initial=await state();
      const page=await fresh(),search=find(page,'Search people'),listbox=find(page,'Search suggestions'),close=find(page,'Close suggestions');
      const main=page.frames.find(frame=>frame.elements?.some(item=>item.ref===search.ref));
      assert.equal(search.focused,true);assert.equal(search.expanded,undefined);
      assert.equal(main.interactionContext.scope,'frame-local');
      assert.equal(main.interactionContext.focusedRef,search.ref);
      assert.ok(main.interactionContext.regions.some(region=>region.id===listbox.interactionRegion&&region.role==='listbox'));
      assert.equal(main.interactionContext.relationships,undefined,'A nearby focused textbox does not declare a listbox association.');
      assert.equal(close.interactionRegion,listbox.interactionRegion);
      assert.equal(find(page,'Contact info').pointerObservation.state,'covered-at-sampled-points');
      assert.ok(page.frames.some(frame=>frame!==main&&frame.interactionContext?.scope==='frame-local'&&
        frame.interactionContext.regions.some(region=>region.role==='menu')),'A child frame retains its own local observation.');
      assert.deepEqual(await state(),initial,'Observation cannot scroll, focus, type, or dismiss the page UI.');
      assert.equal(nativeInputs.length,0,'Observation does not dispatch native input.');
      if(dense){assert.equal(main.truncated,true);assert.ok(main.elements.length<=300);checks.push('late-portal-survives-control-budget');}
      const archived=parse(await archive.archiveResult(call({action:'snapshot',tabId}),snapshot.response));
      assert.equal(archived.externalContext,true);
      const projected=archived.browserObservation||archived;
      assert.equal(find(projected,'Search people').focused,true);
      assert.equal(find(projected,'Close suggestions').interactionRegion,listbox.interactionRegion);
      assert.ok(elements(projected).some(item=>item.role==='listbox'));
      assert.equal(projected.frames.find(frame=>frame.elements.some(item=>item.ref===search.ref)).interactionContext.relationships,undefined);
      for(const key of ['tabId','url','documentId','observationReceipt'])assert.equal(archived[key],page[key]);
      checks.push((dense?'dense-':'')+'observed-focus-and-unassociated-listbox-retained-in-archive');
      const beforeCovered=nativeInputs.length;
      const covered=await handler(call({action:'click',tabId,ref:find(page,'Contact info').ref}));
      assert.equal(covered.success,false);assert.equal(covered.code,'BROWSER_TARGET_COVERED');
      assert.equal(covered.inputDispatched,false);
      assert.equal(nativeInputs.length,beforeCovered);
      assert.equal((await state()).contactClicks,0);
      observations.push({dense,stage:'covered',code:covered.code,inputDispatched:covered.inputDispatched,
        controls:main.elements.length,regions:main.interactionContext.regions});
      checks.push((dense?'dense-':'')+'covered-target-rejects-without-native-input');
      await press('Escape');
      const dismissed=await state();
      assert.equal(dismissed.open,false);
      assert.deepEqual(dismissed.escapeEvents,[{trusted:true,key:'Escape'}]);
      assert.equal(dismissed.search,initial.search);assert.equal(dismissed.draft,initial.draft);assert.equal(dismissed.session,initial.session);
      assert.equal(wc.getURL(),page.url);
      const afterEscape=await fresh();
      assert.equal(find(afterEscape,'Contact info').pointerObservation.state,'sampled-hit');
      assert.ok(!afterEscape.frames.flatMap(frame=>frame.interactionContext?.regions||[]).some(region=>region.role==='listbox'));
      await click('Contact info');assert.equal((await state()).contactClicks,1);
      checks.push((dense?'dense-':'')+'trusted-escape-preserves-unsaved-state-and-exposes-current-ref');
      await wc.executeJavaScript('document.getElementById("search").setAttribute("aria-controls","suggestions")');
      await click('Search people');
      const related=await fresh(),relatedMain=related.frames.find(frame=>frame.elements?.some(item=>item.name==='Search people'));
      assert.ok(relatedMain.interactionContext.relationships.some(relation=>relation.attribute==='aria-controls'&&
        relation.controllerRef===find(related,'Search people').ref&&relation.region===find(related,'Search suggestions').interactionRegion));
      await click('Close suggestions');assert.equal((await state()).closeClicks,1);
      checks.push((dense?'dense-':'')+'declared-region-association-and-visible-dismiss-control');
      await click('Open help');
      const help=await fresh(),helpControl=find(help,'Close help');
      assert.ok(help.frames.some(frame=>frame.interactionContext?.regions.some(region=>region.id===helpControl.interactionRegion&&region.source==='native-popover')));
      await click('Close help');
      await click('Open dialog');
      const modal=await fresh(),modalControl=find(modal,'Close dialog');
      assert.equal(modalControl.dialogContext.state,'within-dialog');assert.equal(modalControl.dialogContext.modal,true);
      assert.ok(modal.frames.some(frame=>frame.interactionContext?.regions.some(region=>region.id===modalControl.interactionRegion&&region.source==='native-dialog')));
      await click('Close dialog');
      checks.push((dense?'dense-':'')+'native-popover-and-modal-context');
      if(dense){
        await wc.executeJavaScript(`
          const fragment=document.createDocumentFragment();
          for(let i=0;i<100;i++){const node=document.createElement('div');node.setAttribute('popover','manual');node.textContent='Closed popover '+i;fragment.append(node);}
          document.body.append(fragment);
          fixture.popoverProbes=0;fixture.originalMatches=HTMLElement.prototype.matches;
          HTMLElement.prototype.matches=function(selector){if(selector===':popover-open')fixture.popoverProbes++;return fixture.originalMatches.call(this,selector);};
          void 0;
        `);
        const bounded=await fresh(),boundedMain=bounded.frames.find(frame=>frame.frame===main.frame);
        const probes=await wc.executeJavaScript('(()=>{HTMLElement.prototype.matches=fixture.originalMatches;delete fixture.originalMatches;return fixture.popoverProbes;})()');
        assert.ok(probes>0&&probes<=64,'Closed popovers consume the bounded semantic discovery budget.');
        assert.equal(boundedMain.interactionContext.truncated,true);
        assert.ok(!boundedMain.interactionContext.regions.some(region=>region.source==='native-popover'));
        checks.push('closed-popover-discovery-is-bounded-and-reported');
        await wc.executeJavaScript(`
          let root=document.body;
          for(let i=0;i<40;i++){const host=document.createElement('div');root.append(host);root=host.attachShadow({mode:'open'});}
          const input=document.createElement('input');input.setAttribute('aria-label','Deep focus control');root.append(input);input.focus();
        `);
        const deep=await fresh(),deepMain=deep.frames.find(frame=>frame.frame===main.frame);
        assert.equal(deepMain.interactionContext.truncated,true);
        assert.ok(deepMain.interactionContext.diagnosticFailures.some(failure=>failure.stage==='focused-element'&&failure.category==='depth-limit'));
        assert.ok(!deepMain.elements.some(item=>item.focused===true),'A capped focus chain cannot falsely mark an intermediate host as focused.');
        checks.push('deep-focused-shadow-discovery-reports-limit');
      }
      assert.ok(BrowserWindow.getAllWindows().every(window=>!window.isVisible()));
      wc.debugger.sendCommand=sendCommand;
    }
    checks.push('all-fixture-windows-remain-hidden');
    result={ok:true,mode,checks,observations,electron:process.versions.electron,onlyLoopback:true,liveProfileAccessed:false};
  }catch(error){result={ok:false,mode,checks,observations,error:error.stack||error.message};}
  try{await browser?.close();if(!browser)await driver?.close();if(server)await new Promise(resolve=>{server.closeAllConnections();server.close(resolve);});}
  catch(error){result.ok=false;result.shutdownError=error.stack||error.message;}
  fs.writeFileSync(resultPath,JSON.stringify(result,null,2));clearTimeout(timer);app.exit(result.ok?0:1);
}).catch(emergencyExit);
