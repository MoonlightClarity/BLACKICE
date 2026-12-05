const { app, BaseWindow, WebContentsView, dialog } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const output = process.argv[2];
if (!output || !path.isAbsolute(output)) throw new Error('Provide an isolated fixture directory.');
app.setPath('userData', path.join(output, 'profile'));
app.on('window-all-closed', () => {});
const checks = [];
const finish = (error) => {
  fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ checks, error: error?.stack, electron: process.versions.electron }));
  app.exit(error ? 1 : 0);
};
dialog.showErrorBox = (title, message) => finish(new Error(title + ': ' + message));
process.on('uncaughtException', finish);
setTimeout(() => finish(new Error('Native fixture timed out')), 65000).unref();

const markup = `<!doctype html><title>Checkable labels</title>
<style>.collapsed{position:absolute;opacity:0;clip:rect(0,0,0,0);width:0;height:0;margin:0;padding:0;border:0}
label{display:block;width:350px;padding:8px} a{background:white} #only-link{padding:0} #only-link a{display:block;width:100%;height:100%}</style>
<label for="consent"><input class="collapsed" type="checkbox" id="consent" required>
<span>Accept <a href="#terms">terms and conditions</a></span></label>
<input type="radio" name="channel" class="collapsed" id="email"><label for="email">Email preference</label>
<input type="radio" name="channel" class="collapsed" id="mail" checked><label for="mail">Mail preference</label>
<input class="collapsed" type="checkbox" id="disabled" disabled><label for="disabled">Disabled</label>
<input class="collapsed" type="checkbox" id="ambiguous"><label for="ambiguous">Option one</label><label for="ambiguous">Option two</label>
<input class="collapsed" type="checkbox" id="hidden"><label for="hidden" style="display:none">Hidden option</label>
<input class="collapsed" type="checkbox" id="guard"><label id="only-link" for="guard"><a href="#independent">Only link</a></label>
<label for="victim">Original label</label><input class="collapsed" type="checkbox" id="victim">
<script>window.changes=[];document.addEventListener('change', e => changes.push([e.target.id, e.target.checked, e.isTrusted]));</script>`;

async function run() {
  await app.whenReady();
  const moduleUrl = name => pathToFileURL(path.join(__dirname, '..', 'desktop', name));
  const { ElectronBrowserDriver } = await import(moduleUrl('browser-driver.mjs'));
  const { createLiveBrowserWindow } = await import(moduleUrl('browser-surface.mjs'));
  const server = http.createServer((_request, response) => {
    response.setHeader('Content-Type', 'text/html'); response.end(markup);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  fs.mkdirSync(path.join(output, 'data'), { recursive: true });
  const driver = new ElectronBrowserDriver({ dataDir: path.join(output, 'data'), downloadDir: path.join(output, 'downloads'),
    liveSurface: true, createSurfaceWindow: options => createLiveBrowserWindow({ BaseWindow, WebContentsView, options }) });
  const owner = { taskId: 'checkable', runId: 'checkable', nodeId: 'agent', conversationId: 'checkable' };
  const perform = args => driver.perform(args, { source: 'agent', owner });
  try {
    await driver.init();
    const page = await perform({ action: 'open', url: 'http://127.0.0.1:' + server.address().port + '/' });
    const tab = driver.tabs.get(page.tabId);
    const snapshot = () => perform({ action: 'snapshot', tabId: tab.id });
    const elements = page => page.frames.flatMap(frame => frame.elements);
    const control = (page, role, name) => elements(page).find(el => el.role === role && el.name === name);
    const click = (page, item) => perform({ action: 'click', tabId: tab.id, ref: item.ref, expectedDocumentId: page.documentId, expectedUrl: page.url });
    const evaluate = source => tab.window.webContents.executeJavaScript(source);

    let seen = await snapshot(), consent = control(seen, 'checkbox', 'Accept terms and conditions');
    assert.ok(consent, JSON.stringify(elements(seen)));
    assert.equal(consent.checked, false);
    assert.equal(consent.required, true);
    assert.equal(consent.pointerObservation.state, 'sampled-hit');
    await click(seen, consent);
    seen = await snapshot();
    assert.equal(control(seen, 'checkbox', consent.name).checked, true);
    await click(seen, control(seen, 'checkbox', consent.name));
    seen = await snapshot();
    assert.equal(control(seen, 'checkbox', consent.name).checked, false);
    assert.deepEqual(await evaluate('changes'), [['consent', true, true], ['consent', false, true]]);
    checks.push('trusted toggle twice with native checked readback');

    await click(seen, control(seen, 'radio', 'Email preference'));
    seen = await snapshot();
    assert.equal(control(seen, 'radio', 'Email preference').checked, true);
    assert.equal(control(seen, 'radio', 'Mail preference').checked, false);
    checks.push('explicit label selects its radio and clears the group peer');

    for (const omitted of ['Disabled', 'Option one Option two', 'Hidden option']) {
      assert.ok(!control(seen, 'checkbox', omitted), omitted);
    }
    assert.equal(elements(seen).filter(e => e.role === 'checkbox').length, 3);
    checks.push('disabled, ambiguous and hidden labels omitted');

    const guarded = control(seen, 'checkbox', 'Only link');
    assert.ok(guarded);
    await assert.rejects(click(seen, guarded), e => e.code === 'BROWSER_TARGET_COVERED');
    assert.equal(await evaluate('location.hash'), '');
    assert.equal(await evaluate('document.getElementById("guard").checked'), false);
    checks.push('nested link cannot stand in for checkbox');

    const victim = control(seen, 'checkbox', 'Original label');
    await evaluate('const l=document.querySelector("label[for=victim]"); l.replaceWith(l.cloneNode(true));');
    await assert.rejects(click(seen, victim), e => e.code === 'BROWSER_REF_STALE');
    seen = await snapshot();
    assert.notEqual(control(seen, 'checkbox', 'Original label').ref, victim.ref);
    await evaluate('const cover=document.createElement("div");cover.style.cssText="position:fixed;inset:0;z-index:5;background:white";document.body.append(cover);');
    await assert.rejects(click(seen, control(seen, 'checkbox', 'Original label')), e => e.code === 'BROWSER_TARGET_COVERED');
    assert.equal(await evaluate('document.getElementById("victim").checked'), false);
    checks.push('changed label and covering sibling cannot activate original ref');
  } finally {
    await driver.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}
run().then(() => finish(), finish);
