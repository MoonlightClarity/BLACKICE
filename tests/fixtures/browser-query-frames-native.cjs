// Run with Electron and --fixture-data=<fresh absolute directory>.
const { app } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const { pathToFileURL } = require('node:url');

const directory = process.argv.find(arg => arg.startsWith('--fixture-data='))?.slice(15);
if (!directory || !path.isAbsolute(directory)) throw Error('A disposable profile directory is required.');
app.setPath('userData', path.join(directory, 'profile'));
app.on('window-all-closed', () => {});
const report = { ok: false, queryMs: {} };
let driver, server;

async function main() {
  await app.whenReady();
  const { ElectronBrowserDriver } = await import(pathToFileURL(path.resolve(__dirname, '../../desktop/browser-driver.mjs')));
  server = http.createServer((request, response) => {
    response.setHeader('content-type', 'text/html');
    if (request.url === '/form' || request.url === '/hidden') {
      response.end('<form><input aria-label="Email notifications" type="checkbox" required></form>');
      return;
    }
    response.end('<input aria-label="Email notifications" value="Outer summary" readonly><iframe src="/form"></iframe><iframe hidden src="/hidden"></iframe>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  driver = await new ElectronBrowserDriver({ dataDir: directory, downloadDir: path.join(directory, 'downloads') }).init();
  const { tabId } = await driver.perform({ action: 'open', url: 'http://127.0.0.1:' + server.address().port + '/' });
  const tab = driver.tab(tabId);
  let childRef, mainRef;
  for (const action of ['snapshot', 'read']) {
    const start = performance.now();
    const page = await driver.perform({ action, tabId, query: 'Email notifications' });
    report.queryMs[action] = Math.round(performance.now() - start);
    const rows = page.frames.flatMap(frame => frame.elements.map(element => ({ frame, element })));
    const matches = rows.filter(row => row.element.name === 'Email notifications');
    assert.equal(matches.length, 2, action + ' must expose both same-labelled controls');
    const outer = matches.find(row => row.frame.url.endsWith('/')).element;
    const inner = matches.find(row => row.frame.url.endsWith('/form')).element;
    assert.equal(inner.required, true);
    assert.notEqual(inner.ref, outer.ref);
    assert.equal(page.frames.find(frame => frame.url.endsWith('/hidden')).observation, 'not-rendered');
    assert.equal(page.frameCoverage, undefined);
    if (childRef) { assert.equal(inner.ref, childRef); assert.equal(outer.ref, mainRef); }
    childRef = inner.ref; mainRef = outer.ref;
  }
  await driver.perform({ action: 'click', tabId, ref: childRef });
  const contents = tab.window.webContents;
  assert.equal(await contents.executeJavaScript("document.querySelector('input').value"), 'Outer summary');
  const formFrame = contents.mainFrame.framesInSubtree.find(frame => frame.url.endsWith('/form'));
  assert.equal(await formFrame.executeJavaScript("document.querySelector('input').checked"), true);
  report.distinctStableRefs = true;
  report.onlyOperableChildChanged = true;
  report.hiddenFrameOmitted = true;
  report.ok = true;
}
let finished = false;
const watchdog = setTimeout(() => { report.error = 'Fixture exceeded its deadline'; void finish(1); }, 45000);
async function finish(code) {
  if (finished) return;
  finished = true; clearTimeout(watchdog);
  try {
    await driver?.close();
    server?.closeAllConnections();
    if (server) await new Promise(resolve => server.close(resolve));
  } catch (cause) { report.cleanupError = cause.message; code = 1; }
  await fs.writeFile(path.join(directory, 'result.json'), JSON.stringify(report, null, 2));
  app.exit(code);
}
main().then(() => finish(0), cause => { report.error = cause.message; report.stack = cause.stack; return finish(1); });
