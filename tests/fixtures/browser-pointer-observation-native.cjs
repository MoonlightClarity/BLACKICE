const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const { pathToFileURL } = require('node:url');

const directory = process.argv.find(value => value.startsWith('--fixture-data='))?.slice(15);
if (!directory || !path.isAbsolute(directory)) throw Error('An isolated fixture directory is required.');
require('node:fs').mkdirSync(path.join(directory, 'profile'), { recursive: true });
app.setPath('userData', path.join(directory, 'profile'));
app.on('window-all-closed', () => {});
const report = { fixtureOnly: true, readOnlyObservations: true, checks: [], ok: false, versions: { electron: process.versions.electron, chrome: process.versions.chrome } };
let window, server;

async function main() {
  await app.whenReady();
  const driverPath = path.resolve(__dirname, '../../desktop/browser-driver.mjs');
  const source = await fs.readFile(driverPath, 'utf8');
  const snapshot = source.slice(source.indexOf('function pageSnapshot('), source.indexOf('\nasync function smoothPageScroll('));
  assert.ok(snapshot.startsWith('function pageSnapshot('));
  const identity = await import(pathToFileURL(path.resolve(__dirname, '../../desktop/browser-control-identity.mjs')));
  const read = (frame, query = '') => frame.executeJavaScript('(' + snapshot + ')("__pointer_observation_fixture","fixture",' + JSON.stringify(query) + ',false,' + identity.browserControlDescriptor.toString() + ',' + identity.browserAssociatedFileInput.toString() + ',' + identity.browserPointerHitMatches.toString() + ')');
  server = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    if (req.url === '/frame') { res.end('<button style="position:absolute;left:20px;top:20px">Embedded action</button>'); return; }
    if (req.url === '/native-dialog') {
      res.end('<dialog aria-label="Native account"><input aria-label="Native Email"></dialog><script>document.querySelector("dialog").showModal();window.fixtureEvents={input:0,click:0,focus:0,scroll:0};for(const key of Object.keys(fixtureEvents))addEventListener(key,()=>fixtureEvents[key]++,true)</script>');
      return;
    }
    res.end(`<!doctype html><title>Pointer observation fixture</title>
<style>body{margin:0}input,button{box-sizing:border-box;width:180px;height:32px}#under{position:absolute;left:20px;top:30px}#modal{position:absolute;left:0;top:0;width:400px;height:240px;background:white;z-index:10}#foreground{position:absolute;left:60px;top:100px}#exposed{position:absolute;left:500px;top:30px}#partial{position:absolute;left:500px;top:140px;width:200px;height:40px}#partial-cover{position:absolute;left:570px;top:140px;width:60px;height:40px;background:black;z-index:5}#zero{position:absolute;left:500px;top:220px;width:0;height:44px;border:0;padding:0}#outside{position:absolute;left:1800px;top:200px}form{position:absolute;left:500px;top:300px;width:200px;height:50px}iframe{position:absolute;left:20px;top:350px;width:350px;height:180px}#frame-cover{position:absolute;left:15px;top:345px;width:370px;height:200px;background:#ddd;z-index:20}custom-field{position:absolute;left:500px;width:200px;height:40px}#shadow-exposed{top:400px}#shadow-covered{top:500px}</style>
<input id="under" aria-label="Email">
<div id="modal" role="dialog" aria-label="Sign In" aria-modal="true"><input id="foreground" aria-label="Email"></div>
<button id="exposed">Exposed action</button><button id="partial">Partially covered action</button><div id="partial-cover" aria-label="Small cover"></div>
<button id="zero">Zero width</button><button id="outside">Offscreen action</button>
<form><label for="resume">Resume</label><input id="resume" name="resume" type="file" style="display:none"></form>
<custom-field id="shadow-exposed"></custom-field><custom-field id="shadow-covered"></custom-field>
<iframe src="/frame"></iframe><div id="frame-cover" aria-label="Embedding cover"></div>
<script>
for(const kind of ['exposed','covered']){const host=document.getElementById('shadow-'+kind);const root=host.attachShadow({mode:'open'});root.innerHTML='<button style="position:absolute;left:0;top:0;width:180px;height:32px">Shadow '+kind+'</button>'+(kind==='covered'?'<div style="position:absolute;left:0;top:0;width:200px;height:40px;background:white"></div>':'');}
window.fixtureEvents={input:0,click:0,focus:0,scroll:0};for(const key of Object.keys(fixtureEvents))addEventListener(key,()=>fixtureEvents[key]++,true);
</script>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  window = new BrowserWindow({ show: false, width: 1200, height: 900, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  const wc = window.webContents;
  await wc.loadURL(base + '/observations');
  const result = await read(wc.mainFrame), controls = result.elements;
  const named = name => {
    const value = controls.find(item => item.name === name);
    assert.ok(value, 'Missing synthetic observed control: ' + name);
    return value;
  };
  const emails = controls.filter(item => item.name === 'Email');
  assert.equal(emails.length, 2); assert.notEqual(emails[0].ref, emails[1].ref);
  assert.equal(emails[0].pointerObservation.state, 'covered-at-sampled-points');
  assert.equal(emails[0].pointerObservation.points.length, 9);
  assert.equal(emails[0].dialogContext.state, 'outside-dialog');
  assert.equal(emails[0].pointerObservation.coverers[0].dialogContext.name, 'Sign In');
  assert.equal(emails[1].pointerObservation.state, 'sampled-hit');
  assert.equal(emails[1].dialogContext.modal, true);
  report.checks.push('duplicate fields retain both refs and measured foreground modal provenance');
  assert.equal(named('Exposed action').pointerObservation.state, 'sampled-hit');
  const partial = named('Partially covered action').pointerObservation;
  assert.equal(partial.state, 'sampled-hit');
  assert.deepEqual(partial.points.map(point => point.hit), ['other', 'target']);
  report.checks.push('a covered center retains evidence of an exposed point on the same control');
  assert.equal(named('Zero width').pointerObservation.state, 'no-area');
  assert.equal(named('Resume').pointerObservation.state, 'no-area');
  assert.equal(named('Resume').uploadOnly, true);
  assert.equal(named('Offscreen action').pointerObservation.state, 'offscreen');
  report.checks.push('zero-area and hidden upload controls remain retained; offscreen is distinct');
  assert.equal(named('Shadow exposed').pointerObservation.state, 'sampled-hit');
  assert.equal(named('Shadow covered').pointerObservation.state, 'covered-at-sampled-points');
  report.checks.push('open shadow root topmost hits distinguish target from internal cover');
  const frame = wc.mainFrame.framesInSubtree.find(frame => frame.url.endsWith('/frame'));
  assert.ok(frame);
  assert.equal(await wc.executeJavaScript("document.elementFromPoint(100,400).id"), 'frame-cover');
  const embedded = (await read(frame)).elements.find(item => item.name === 'Embedded action');
  assert.equal(embedded.pointerObservation.state, 'sampled-hit');
  assert.equal(embedded.pointerObservation.scope, 'frame-local');
  report.checks.push('overlaid embedding iframe still reports only the actual child-local hit scope');
  assert.deepEqual((await read(wc.mainFrame, 'Email')).elements, emails);
  assert.deepEqual(await wc.executeJavaScript('fixtureEvents'), { input: 0, click: 0, focus: 0, scroll: 0 });
  report.checks.push('filtered observation preserves refs; observation dispatches no input, focus, click or scroll');
  await wc.loadURL(base + '/native-dialog');
  const native = (await read(wc.mainFrame)).elements.find(item => item.name === 'Native Email');
  assert.equal(native.dialogContext.modal, true); assert.equal(native.dialogContext.modalSource, 'native');
  assert.deepEqual(await wc.executeJavaScript('fixtureEvents'), { input: 0, click: 0, focus: 0, scroll: 0 });
  report.checks.push('native :modal provenance is observed without interaction');
  report.ok = true;
}
let finished = false;
const watchdog = setTimeout(() => { report.error = 'Fixture exceeded its deadline'; void finish(1); }, 60000);
async function finish(code) {
  if (finished) return;
  finished = true; clearTimeout(watchdog);
  try {
    if (window && !window.isDestroyed()) window.destroy();
    server?.closeAllConnections();
    if (server) await new Promise(resolve => server.close(resolve));
  } catch { report.cleanupError = true; code = 1; }
  await fs.writeFile(path.join(directory, 'result.json'), JSON.stringify(report, null, 2) + String.fromCharCode(10));
  app.exit(code);
}
main().then(() => finish(0), error => { report.error = error.message; report.stack = error.stack; return finish(1); });
