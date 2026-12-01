import { app } from 'electron';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ElectronBrowserDriver } from '../../desktop/browser-driver.mjs';

const directory = process.argv.find(value => value.startsWith('--fixture-data='))?.slice(15);
if (!directory || !path.isAbsolute(directory)) throw Error('An isolated fixture directory is required.');
app.setPath('userData', path.join(directory, 'profile'));
app.on('window-all-closed', () => {});
const html = `<!doctype html>
  <dialog aria-label="Notice">
    <p>Passive paragraph</p>
    <p id="help">Help</p>
    <footer><p id="dismiss" style="cursor:pointer">Close</p></footer>
  </dialog>
  <section style="cursor:pointer"><p>Inherited cursor prose</p><div></div></section>
  <script>
    window.helpClicks = 0;
    window.closedCount = 0;
    document.querySelector('dialog').showModal();
    document.querySelector('#help').onclick = () => window.helpClicks++;
    document.querySelector('footer').addEventListener('click', event => {
      if (event.target.closest('#dismiss')) {
        window.closedCount++;
        document.querySelector('dialog').close();
      }
    });
  </script>`;
async function main() {
  let driver, server;
  try {
    await app.whenReady();
    server = createServer((_request, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(html); });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    driver = await new ElectronBrowserDriver({ dataDir: directory, downloadDir: path.join(directory, 'downloads') }).init();
    const opened = await driver.perform({ action: 'open', url: 'http://127.0.0.1:' + server.address().port });
    const tabId = opened.tabId, wc = driver.tab(tabId).window.webContents;
    const elements = snapshot => snapshot.frames.flatMap(frame => frame.elements);
    const snap = await driver.perform({ action: 'snapshot', tabId });
    const read = await driver.perform({ action: 'read', tabId, query: 'Close' });
    const control = elements(snap).find(item => item.name === 'Close');
    assert.ok(control?.ref, 'The delegated Close paragraph must have a semantic reference.');
    assert.equal(elements(read).find(item => item.name === 'Close')?.ref, control.ref);
    assert.equal(elements(snap).some(item => item.name === 'Passive paragraph'), false);
    assert.equal(elements(snap).some(item => item.name === 'Inherited cursor prose'), false);
    const direct = elements(snap).find(item => item.name === 'Help');
    assert.ok(direct?.ref);
    const click = (ref, snapshot = snap) => driver.perform({ action: 'click', tabId, ref, expectedUrl: snapshot.url, expectedDocumentId: snapshot.documentId });
    await click(direct.ref);
    assert.equal(await wc.executeJavaScript('window.helpClicks'), 1);
    await wc.executeJavaScript("document.querySelector('#dismiss').style.cursor = 'auto'");
    await assert.rejects(click(control.ref), error => error.code === 'BROWSER_REF_STALE' && error.actionDispatched === false);
    assert.equal(await wc.executeJavaScript('window.closedCount'), 0);
    await wc.executeJavaScript("document.querySelector('#dismiss').style.cursor = 'pointer'");
    const refreshed = await driver.perform({ action: 'snapshot', tabId, query: 'Close' });
    const fresh = elements(refreshed).find(item => item.name === 'Close');
    await click(fresh.ref, refreshed);
    assert.deepEqual(await wc.executeJavaScript('({count:closedCount, open:document.querySelector("dialog").open})'), { count:1, open:false });
    await fs.writeFile(path.join(directory, 'result.json'), JSON.stringify({ ok:true, checks:['snapshot','read','direct-handler','stale','passive','delegated-dismiss'] }));
  } catch (error) {
    await fs.writeFile(path.join(directory, 'result.json'), JSON.stringify({ ok:false, error:error.message }));
    process.exitCode = 1;
  } finally {
    await driver?.close();
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    app.exit(process.exitCode || 0);
  }
}
void main();
