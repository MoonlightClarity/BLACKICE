const {app} = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const {pathToFileURL} = require('node:url');

const directory = process.argv.find(arg => arg.startsWith('--fixture-data='))?.slice(15);
if (!directory || !path.isAbsolute(directory)) throw Error('Supply an isolated fixture directory.');
app.setPath('userData', path.join(directory, 'profile'));
app.commandLine.appendSwitch('site-per-process');
app.on('window-all-closed', () => {});
const report = {ok:false,checks:[]};
let server, driver, response, heldSibling, started, sawSibling, posts = 0, reset = false;
function check(name, value) { assert.ok(value,name); report.checks.push(name); }
const controls = result => result.frames.flatMap(frame => frame.elements);
const button = result => controls(result).find(el => el.name === 'Commit fixture');
const checked = async () => {
  await app.whenReady();
  const module = pathToFileURL(path.resolve(__dirname, '../../desktop/browser-driver.mjs'));
  const {ElectronBrowserDriver} = await import(module);
  server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html');
    if (req.method === 'POST' && req.url === '/save') {
      posts++;
      if (reset) res.socket.destroy();
      else { response = res; started(); }
    } else if (req.url === '/sibling') { heldSibling = res; sawSibling(); }
    else if (req.url === '/done') res.end('<h1>Recorded sample</h1>');
    else if (req.url === '/child') res.end('<form method="post" action="/save"><button>Commit fixture</button></form>');
    else res.end('<button>Independent parent</button><iframe style="width:640px;height:140px" src="http://localhost:' + server.address().port + '/child"></iframe>');
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  driver = await new ElectronBrowserDriver({dataDir:directory,downloadDir:path.join(directory,'downloads')}).init();
  for (const mode of ['redirect','cancel','failure']) {
    const entered = new Promise(resolve => { started = resolve; });
    const before = posts;
    const page = await driver.perform({action:'open',url:'http://127.0.0.1:' + server.address().port + '/'});
    const tab = driver.tab(page.tabId), wc = tab.window.webContents, control = button(page);
    const input = {action:'click',tabId:tab.id,ref:control.ref,expectedUrl:page.url,expectedDocumentId:page.documentId};
    const snap = () => driver.perform({action:'snapshot',tabId:tab.id});
    const after = await driver.perform(input);
    await entered;
    check(mode + ': one input receipt while response is held', after.receipt?.clicked === control.ref && after.navigationUnsettled && posts === before+1);
    check(mode + ': outgoing control absent immediately', !button(after));
    const partial = await snap();
    check(mode + ': pending child hidden and parent available', !button(partial) && controls(partial).some(el => el.name === 'Independent parent'));
    await assert.rejects(driver.perform(input), e => e.code === 'BROWSER_INPUT_DOCUMENT_CHANGED' && e.inputDispatched === false);
    if (mode === 'redirect') {
      response.writeHead(303,{Location:'/done'});response.end();
      const next = await driver.perform({action:'wait',tabId:tab.id,text:'Recorded sample',timeoutMs:8000});
      check('redirect: independently confirmed destination and one POST', next.frames.some(f=>f.text.includes('Recorded sample')) && posts === before+1);
    } else if (mode === 'cancel') {
      const loading = new Promise(resolve => { sawSibling = resolve; });
      await wc.executeJavaScript("const other=document.createElement('iframe');other.src='/sibling';document.body.append(other);true");
      await loading;
      const child = wc.mainFrame.framesInSubtree.find(frame => frame.url.endsWith('/child'));
      await child.executeJavaScript('window.stop()');
      const restored = await driver.perform({action:'wait',tabId:tab.id,text:'Commit fixture',timeoutMs:8000});
      check('cancel: target restored while unrelated sibling still loading', Boolean(button(restored)) && wc.isLoading() && posts === before+1);
      heldSibling.end('<p>Sibling complete</p>');response.end();
    } else {
      const failed = new Promise(resolve => wc.once('did-fail-load',resolve));
      reset = true;response.socket.destroy();
      await failed;
      const failedPage = await snap();
      check('network failure: outgoing form stays gone and its fence retires', !button(failedPage) && !tab.pendingChildNavigations.size);
      report.failedTransportPostCount=posts-before;
    }
    await driver.perform({action:'close',tabId:tab.id});
  }
  report.ok = true;
};
const timeout = setTimeout(async()=>{report.error='Fixture timed out';await fs.writeFile(path.join(directory,'result.json'),JSON.stringify(report));app.exit(1);},35000);
checked().catch(error=>{report.error=error.stack;}).finally(async()=>{
  clearTimeout(timeout);response?.end();heldSibling?.end();server?.close();await driver?.close();
  await fs.writeFile(path.join(directory,'result.json'),JSON.stringify(report,null,2));app.exit(report.ok?0:1);
});
