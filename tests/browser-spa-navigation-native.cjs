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
const finish = error => {
  fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ checks, error: error?.stack, electron: process.versions.electron }));
  app.exit(error ? 1 : 0);
};
dialog.showErrorBox = (title, message) => finish(new Error(title + ': ' + message));
process.on('uncaughtException', finish);
setTimeout(() => finish(new Error('Native SPA fixture timed out')), 75000).unref();

// Synthetic complex React/Shadow-DOM + HiringCafe sr-only 1x1 checkbox + >18k-node LinkedIn-like SPA.
const markup = `<!doctype html>
<title>Complex SPA Navigation</title>
<style>
  body { margin: 0; font-family: system-ui, sans-serif; }
  .sr-only-1px {
    position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
    overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0;
  }
  .checkbox-card { display: inline-flex; align-items: center; padding: 8px 14px; border: 1px solid #444; cursor: pointer; }
  .composer-box { min-height: 80px; border: 1px solid #666; padding: 8px; }
  .composer-box p[data-placeholder]:empty::before { content: attr(data-placeholder); color: #888; }
</style>
<nav id="clutter-nav"></nav>
<div id="clutter-feed"></div>
<main>
  <button id="open-composer" type="button">Start a post</button>
  <label class="checkbox-card" for="agree-1px">
    <input id="agree-1px" class="sr-only-1px" type="checkbox">
    <span>Accept HiringCafe disclosure</span>
  </label>
</main>
<div id="shadow-host"></div>
<div id="composer-host"></div>
<script>
  // Inject >18,000 wrapper nodes and >310 nav/feed buttons BEFORE <main> to stress old 16k/300 cutoffs.
  const nav = document.getElementById('clutter-nav');
  for (let i = 0; i < 310; i++) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = 'Feed item ' + i;
    nav.appendChild(btn);
  }
  const feed = document.getElementById('clutter-feed');
  let cur = feed;
  for (let i = 0; i < 18500; i++) {
    const d = document.createElement('div');
    if (i % 200 === 0) { feed.appendChild(d); cur = d; }
    else cur.appendChild(d);
  }
  window.postText = '';
  window.trustedAgree = [];
  window.submitted = false;
  document.getElementById('agree-1px').addEventListener('change', e => {
    window.trustedAgree.push([e.target.checked, e.isTrusted]);
  });
  document.getElementById('open-composer').addEventListener('click', () => {
    const host = document.getElementById('composer-host');
    host.innerHTML = '<div role="dialog" aria-modal="true" aria-label="Create a post">' +
      '<div id="quill" class="composer-box" contenteditable="true" role="textbox">' +
      '<p data-placeholder="What do you want to talk about?"></p></div>' +
      '<button id="publish-btn" type="button">Publish update</button>' +
      '</div>';
    const editor = document.getElementById('quill');
    editor.addEventListener('input', () => { window.postText = editor.innerText.trim(); });
    document.getElementById('publish-btn').addEventListener('click', () => { window.submitted = true; });
  });
</script>`;

async function run() {
  await app.whenReady();
  const moduleUrl = name => pathToFileURL(path.join(__dirname, '..', 'desktop', name));
  const { ElectronBrowserDriver } = await import(moduleUrl('browser-driver.mjs'));
  const { createLiveBrowserWindow } = await import(moduleUrl('browser-surface.mjs'));
  const server = http.createServer((_request, response) => {
    response.setHeader('Content-Type', 'text/html');
    response.end(markup);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  fs.mkdirSync(path.join(output, 'data'), { recursive: true });
  const driver = new ElectronBrowserDriver({
    dataDir: path.join(output, 'data'),
    downloadDir: path.join(output, 'downloads'),
    liveSurface: true,
    createSurfaceWindow: options => createLiveBrowserWindow({ BaseWindow, WebContentsView, options }),
  });
  const owner = { taskId: 'spa-nav', runId: 'spa-nav', nodeId: 'agent', conversationId: 'spa-nav' };
  const perform = args => driver.perform(args, { source: 'agent', owner });
  try {
    await driver.init();
    const opened = await perform({ action: 'open', url: 'http://127.0.0.1:' + server.address().port + '/' });
    const tab = driver.tabs.get(opened.tabId);
    const evaluate = source => tab.window.webContents.executeJavaScript(source);

    // 1. 1x1 sr-only checkbox click works via locator & label surface with trusted event.
    await perform({ action: 'click', tabId: tab.id, locator: { role: 'checkbox', name: 'Accept HiringCafe disclosure' } });
    assert.deepEqual(await evaluate('window.trustedAgree'), [[true, true]]);
    checks.push('1x1 sr-only checkbox activated cleanly');

    // 2. CDP Accessibility Tree view finds <main> controls despite 18,500+ clutter nodes & 310 buttons.
    const axSnap = await perform({ action: 'snapshot', tabId: tab.id, view: 'ax', query: 'Start a post' });
    assert.equal(axSnap.view, 'ax');
    const axBtn = axSnap.frames[0].elements.find(el => el.role === 'button' && /Start a post/i.test(el.name));
    assert.ok(axBtn, 'AX tree should find Start a post past clutter');
    checks.push('CDP AXTree snapshot found button past 18k clutter nodes');

    // 3. Semantic locator clicks Start a post to open modal composer.
    await perform({ action: 'click', tabId: tab.id, locator: { role: 'button', name: 'Start a post', within: 'main' } });

    // 4. Query scan past 18k nodes finds rich-text Quill composer by child <p data-placeholder>.
    const qSnap = await perform({ action: 'snapshot', tabId: tab.id, query: 'talk about', scope: 'dialog' });
    const composer = qSnap.frames.flatMap(f => f.elements).find(el => el.role === 'textbox');
    assert.ok(composer, 'Scoped query snapshot should find child data-placeholder composer');
    assert.equal(composer.fieldContext?.placeholder, 'What do you want to talk about?');
    checks.push('Scoped snapshot matched nested data-placeholder composer');

    // 5. Semantic locator fills modal composer directly without ref fragility.
    await perform({
      action: 'fill',
      tabId: tab.id,
      locator: { role: 'textbox', within: 'dialog' },
      text: 'Hello from BLACKICE SPA navigation',
    });
    assert.equal(await evaluate('window.postText'), 'Hello from BLACKICE SPA navigation');
    checks.push('Semantic locator filled modal contenteditable composer');

    // 6. Set-of-Marks screenshot paints badges cleanly, cleans overlay DOM, and mark click submits.
    const shot = await perform({ action: 'screenshot', tabId: tab.id, marks: true, scope: 'dialog' });
    assert.ok(Array.isArray(shot.marks) && shot.marks.length >= 1, 'Expected Set-of-Marks badges');
    assert.equal(await evaluate('Boolean(document.querySelector("[data-blackice-mark-overlay]"))'), false, 'Overlay must be removed after capture');
    const publishMark = shot.marks.find(m => /Publish update/i.test(m.name));
    assert.ok(publishMark, 'Publish update button should have a mark');
    await perform({
      action: 'click',
      tabId: tab.id,
      mark: publishMark.mark,
      expectedUrl: shot.url,
      expectedDocumentId: shot.documentId,
    });
    assert.equal(await evaluate('window.submitted'), true);
    checks.push('Set-of-Marks screenshot & mark click verified');

    // 7. Open Shadow-DOM button/dialog discovery & locator click inside ShadowRoot.
    await evaluate(`
      const sHost = document.getElementById('shadow-host');
      const root = sHost.attachShadow({ mode: 'open' });
      root.innerHTML = '<div role="dialog" aria-modal="true"><button id="shadow-go">Shadow apply</button></div>';
      window.shadowClicked = false;
      root.getElementById('shadow-go').addEventListener('click', () => { window.shadowClicked = true; });
    `);
    await perform({ action: 'click', tabId: tab.id, locator: { role: 'button', name: 'Shadow apply', within: 'dialog' } });
    assert.equal(await evaluate('window.shadowClicked'), true);
    checks.push('Open Shadow-DOM dialog button clicked via semantic locator');

    // 8. Scoped viewport text tracks scrolled nested containers even when documentElement overflow is maxed.
    await evaluate(`
      document.body.innerHTML = '<div style="height:calc(100vh + 20px)"><div id="feed-pane" style="height:80vh;overflow-y:auto;border:1px solid #333">' +
        Array.from({length: 40}, (_, i) => '<div style="height:80px">Card Row ' + i + '</div>').join('') +
        '</div></div>';
      window.scrollTo(0, 100);
    `);
    const scrollRes = await perform({ action: 'scroll', tabId: tab.id, direction: 'down', amount: 1200 });
    assert.ok(scrollRes.receipt?.scrollDiagnostic?.afterY > 0 && scrollRes.receipt?.scrollTarget?.source === 'visible-scroll-ancestor', 'Expected scroll fallthrough to nested feed pane: ' + JSON.stringify(scrollRes.receipt));
    const vpSnap = await perform({ action: 'snapshot', tabId: tab.id, scope: 'viewport' });
    const vpText = vpSnap.frames[0].text || '';
    assert.ok(!vpText.includes('Card Row 0'), 'Viewport-scoped text must not stay stuck at Card Row 0');
    assert.ok(/Card Row (1[5-9]|2[0-9])/.test(vpText), 'Viewport-scoped text should include scrolled visible cards: ' + vpText.slice(0, 180));
    checks.push('Viewport-scoped snapshot text tracks nested SPA scroll position');

    server.close();
    await driver.close();
    finish();
  } catch (err) {
    server.close();
    await driver.close().catch(() => {});
    finish(err);
  }
}

run();
