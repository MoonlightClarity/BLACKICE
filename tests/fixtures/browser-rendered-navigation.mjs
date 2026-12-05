import { app } from 'electron';
import { createServer } from 'node:http';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ElectronBrowserDriver } from '../../desktop/browser-driver.mjs';

const directory = process.argv.find(value => value.startsWith('--fixture-data='))?.slice(15);
if (!path.isAbsolute(directory)) throw Error('An isolated fixture directory is required.');
app.setPath('userData', path.join(directory, 'profile'));
app.on('window-all-closed', () => {});
const report = {}, requests = {}, captures = {};
let driver, server, payload;
async function run() {
  try {
    server = createServer((req, res) => {
      requests[req.url] = (requests[req.url] || 0) + 1;
      if (req.url === '/payload') { payload = res; return; }
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      const delayed = '<script>fetch("/payload").then(r => r.text()).then(t => document.body.textContent = t)</script>';
      res.end('<!doctype html><title>Fixture</title><body>' +
        (req.url === '/delayed' ? delayed : req.url === '/fast' ? '<button>Ready now</button>' : req.url === '/replacement' ? '<button>Other document</button>' : ''));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    driver = await new ElectronBrowserDriver({ dataDir: directory, downloadDir: path.join(directory, 'downloads') }).init();
    const observe = driver.snapshot.bind(driver);
    driver.snapshot = async (...args) => {
      const page = await observe(...args), route = new URL(page.url).pathname;
      const frame = page.frames[0];
      (captures[route] ||= []).push({ documentId: page.documentId, observation: frame?.observation });
      if (route === '/delayed' && captures[route].length === 1 && payload) {
        setTimeout(() => payload.end('Verified station record'), 150);
      }
      if (route === '/redirect' && captures[route].length === 1) {
        await args[0].window.webContents.executeJavaScript("setTimeout(() => location.replace('/replacement'), 20); true");
      }
      return page;
    };
    const origin = 'http://127.0.0.1:' + server.address().port;
    const owner = { taskId: 'render-fixture', runId: 'render-fixture', nodeId: 'agent' };
    const act = args => driver.perform(args, { source: 'agent', owner });
    const fast = await act({ action: 'open', url: origin + '/fast' });
    const delayed = await act({ action: 'navigate', tabId: fast.tabId, url: origin + '/delayed' });
    const late = await act({ action: 'wait', tabId: fast.tabId, text: 'Verified station record', timeoutMs: 3000 });
    const start = Date.now();
    const empty = await act({ action: 'open', url: origin + '/empty' });
    report.emptyMs = Date.now() - start;
    const changed = await act({ action: 'navigate', tabId: empty.tabId, url: origin + '/redirect' });
    report.changed = { unsettled: changed.navigationUnsettled, frameCount: changed.frames.length };
    report.fast = fast.frames[0]?.text;
    report.delayed = delayed.frames[0]?.text;
    report.late = late.frames[0]?.text;
    report.sameDocument = late.documentId === delayed.documentId;
    report.empty = { observation: empty.frames[0]?.observation, hint: empty.hint };
    report.requests = requests;
    report.captures = captures;
  } catch (error) {
    report.error = error.stack;
  } finally {
    payload?.end();
    await driver?.close();
    server?.closeAllConnections();
    if (server) await new Promise(resolve => server.close(resolve));
    await writeFile(path.join(directory, 'result.json'), JSON.stringify(report));
    app.exit(report.error ? 1 : 0);
  }
}
app.whenReady().then(run);
