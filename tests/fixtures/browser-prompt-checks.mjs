import assert from 'node:assert/strict';
import http from 'node:http';

export const promptFixtureHTML = `<!doctype html><meta charset="utf-8">
<script>
  const firstScriptPrompt = window.prompt;
  window.starts = 0;
  window.answers = [];
  function ask() {
    starts++;
    answers.push(firstScriptPrompt("Enter text", "suggested"));
  }
</script>
<button onclick="ask()">Open prompt</button>
<button onclick="starts++; answers.push(confirm('Proceed?'))">Open confirmation</button>`;

export async function checkHumanPrompt(driver, shell, url) {
  const tab = driver.newTab(url, { humanCreated: true });
  await driver.activate(tab);
  const contents = tab.window.webContents;
  const opened = new Promise(resolve => {
    const listener = (_event, method) => {
      if (method === 'Page.javascriptDialogOpening') {
        contents.debugger.removeListener('message', listener);
        resolve();
      }
    };
    contents.debugger.on('message', listener);
  });
  const ask = contents.executeJavaScript('ask()');
  await opened;
  const dialog = tab.pendingInteraction;
  assert.equal(dialog.defaultPrompt, 'suggested');
  const surface = await driver.setHostSurface(shell, { action: 'attach', tabId: tab.id, bounds: { x: 0, y: 20, width: 400, height: 240 } });
  assert.equal(surface.attached, true);
  assert.equal(tab.pendingInteraction?.id, dialog.id);
  assert.equal(tab.owner, null);
  try {
    await driver.perform({
      action: 'interaction', tabId: tab.id, expectedDocumentId: dialog.documentId, expectedUrl: dialog.url,
      interactionId: dialog.id, decision: 'accept', promptText: 'human response',
    }, { source: 'user' });
    await ask;
    assert.deepEqual(await contents.executeJavaScript('({ starts, answers })'), { starts: 1, answers: ['human response'] });
  } finally {
    await driver.setHostSurface(shell, { action: 'hide' });
  }
}

export async function checkNativePrompts(driver, url, owner) {
  const tab = driver.newTab(url, { owner });
  await driver.activate(tab);
  const contents = tab.window.webContents;
  const events = [];
  contents.debugger.on('message', (_event, method, params) => {
    if (method === 'Page.javascriptDialogOpening') events.push(params);
  });
  const answers = [];
  for (const value of ['résumé ✨', '', null, false]) {
    const confirmation = value === false;
    const snapshot = await driver.perform({ action: 'snapshot', tabId: tab.id }, { owner });
    const name = confirmation ? 'Open confirmation' : 'Open prompt';
    const button = snapshot.frames.flatMap(frame => frame.elements).find(element => element.name === name);
    assert.ok(button);
    const result = await driver.perform({
      action: 'click', tabId: tab.id, ref: button.ref,
      expectedUrl: snapshot.url, expectedDocumentId: snapshot.documentId,
    }, { owner });
    const interaction = result.pendingInteraction;
    assert.equal(result.inputDispatched, true);
    assert.equal(interaction?.dialogType, confirmation ? 'confirm' : 'prompt', JSON.stringify(result));
    assert.equal(interaction.message, confirmation ? 'Proceed?' : 'Enter text');
    const response = await driver.perform({
      action: 'interaction', tabId: tab.id, interactionId: interaction.id,
      expectedUrl: interaction.url, expectedDocumentId: interaction.documentId,
      decision: typeof value === 'string' ? 'accept' : 'dismiss',
      ...(typeof value === 'string' ? { promptText: value } : {}),
    }, { owner });
    assert.equal(response.receipt.replayed, false);
    answers.push(value);
    assert.deepEqual(await contents.executeJavaScript('({ starts, answers })'), { starts: answers.length, answers });
    assert.equal(events.length, answers.length);
    if (!confirmation) assert.equal(events.at(-1).defaultPrompt, 'suggested');
    assert.equal(tab.pendingInteraction, null);
  }
  // This browser-owned fixture serves the same script in a sandbox and a second
  // origin. Chromium must preserve each frame's native modal restrictions.
  const childHTML = `<!doctype html><script>
    try {
      const confirmation = confirm('frame control ' + location.protocol);
      parent.postMessage({ confirmation, answer: prompt('frame input ' + location.protocol) }, '*');
    } catch (error) { parent.postMessage({ error: error.message }, '*'); }
  </script>`;
  const childServer = http.createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end(childHTML);
  });
  const frameEvents = [];
  contents.debugger.on('message', (_event, method, params) => {
    if (method === 'Page.javascriptDialogOpening' && /^frame (control|input) /.test(params.message)) {
      frameEvents.push({ type: params.type, message: params.message });
      void contents.debugger.sendCommand('Page.handleJavaScriptDialog', { accept: false });
    }
  });
  await new Promise(resolve => childServer.listen(0, '127.0.0.1', resolve));
  try {
    const childURL = 'http://127.0.0.1:' + childServer.address().port + '/';
    const restrictions = await contents.executeJavaScript(`(async () => {
      const run = (sandboxed) => new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('Frame did not reply; sandbox=' + sandboxed)), 3500);
        const child = document.createElement('iframe');
        function receive(event) {
          if (event.source !== child.contentWindow) return;
          window.removeEventListener('message', receive);
          clearTimeout(timer);
          child.remove();
          resolve(event.data);
        }
        window.addEventListener('message', receive);
        if (sandboxed) { child.sandbox = 'allow-scripts'; child.srcdoc = ${JSON.stringify(childHTML)}; }
        else { child.src = ${JSON.stringify(childURL)}; }
        document.body.append(child);
      });
      return [await run(true), await run(false)];
    })()`);
    assert.deepEqual(restrictions, [{ confirmation: false, answer: null }, { confirmation: false, answer: null }]);
    assert.ok(frameEvents.every(event => event.message.endsWith('http:')), 'Sandboxed frame must not open a modal');
    assert.equal(frameEvents.filter(event => event.type === 'prompt').length, frameEvents.filter(event => event.type === 'confirm').length);
  } finally {
    childServer.closeAllConnections();
    await new Promise(resolve => childServer.close(resolve));
  }
  return { answers, dialogs: answers.length, frameEvents };
}
