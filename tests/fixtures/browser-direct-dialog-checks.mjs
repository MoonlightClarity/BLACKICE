import assert from 'node:assert/strict';
import { BrowserWindow } from 'electron';
import http from 'node:http';
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { DirectExecutionAPI } from '../../lib/direct-execution-api.mjs';
import { BrowserWorkspace } from '../../lib/browser.mjs';
import { BrowserRouter } from '../../desktop/browser-router.mjs';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const page = `<!doctype html><meta charset="utf-8"><title>Direct dialog fixture</title>
<form method="post" action="/submitted"><input type="hidden" name="fixture" value="direct-dialog"><button>Submit once</button></form>
<button onclick="starts++;answers.push(confirm('Confirm fixture?'))">Open confirmation</button>
<button onclick="starts++;answers.push(prompt('Prompt fixture?','suggested'))">Open prompt</button>
<script>window.starts=0;window.answers=[];</script>`;

export async function checkDirectDialogs(driver, dataDir) {
  const root = path.join(dataDir, 'direct-dialog');
  await mkdir(root, { recursive: true });
  const browser = new BrowserWorkspace({ driver: new BrowserRouter({ independent: driver }) });
  const api = new DirectExecutionAPI({ dataDir: root, allowedRoot: root, browser });
  const client = { id: 'native-dialog-fixture', kind: 'chatgpt', label: 'Disposable direct dialog fixture',
    scopes: ['read', 'browser:read', 'browser:write'] };
  let submissions = 0, sequence = 0;
  const decisions = [], nativeCommands = [];
  const server = http.createServer(async (request, response) => {
    for await (const _chunk of request) {}
    if (request.method === 'POST') submissions++;
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(page);
  });
  let tab, nativeSend, shell;
  let surfaceAttachments = 0;
  const wait = async (jobId, acceptPending = false) => {
    const deadline = Date.now() + 7000;
    while (Date.now() < deadline) {
      const value = await api.getJob(jobId, client);
      if (value.settled || acceptPending && value.status === 'awaiting_input') return value;
      await pause(5);
    }
    throw new Error('Direct fixture job did not settle: ' + JSON.stringify(await api.getJob(jobId, client)));
  };
  const invoke = async (action, args = {}, { read = false, pending = false } = {}) => {
    const queued = await api.call(read ? 'blackice_browser_read' : 'blackice_browser_action',
      { requestId: 'native-dialog-' + (++sequence), action, ...args }, client);
    const job = await wait(queued.jobId, pending);
    const result = job.result ? JSON.parse(job.result.text.text) : null;
    return { job, result };
  };
  const successful = outcome => {
    assert.equal(outcome.job.status, 'succeeded', JSON.stringify({ job: outcome.job,
      submissions, decisions, nativeCommands }));
    return outcome.result;
  };
  try {
    await api.init();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = 'http://127.0.0.1:' + server.address().port + '/';
    const opened = successful(await invoke('open', { url }));
    const tabId = opened.tabId;
    tab = driver.tabs.get(tabId);
    assert.ok(tab);
    if (driver.liveSurface) shell = new BrowserWindow({ show: false, focusable: false, skipTaskbar: true });
    const snapshot = () => invoke('snapshot', { tabId }, { read: true }).then(successful);
    const click = async (name, pending = false) => {
      const observation = await snapshot();
      const button = observation.frames.flatMap(frame => frame.elements || []).find(element => element.name === name);
      assert.ok(button, name);
      return invoke('click', { tabId, ref: button.ref }, { pending });
    };
    successful(await click('Submit once'));
    const submitted = await snapshot();
    assert.equal(submissions, 1);
    assert.equal(submitted.url, url + 'submitted');
    assert.ok(tab.submissionObservations, 'A real direct POST must arm native submission history');
    nativeSend = tab.window.webContents.debugger.sendCommand.bind(tab.window.webContents.debugger);
    tab.window.webContents.debugger.sendCommand = (method, ...args) => {
      nativeCommands.push({ method, pending: Boolean(tab.pendingInteraction) });
      return nativeSend(method, ...args);
    };
    const answers = [];
    for (const { name, decision, promptText, answer } of [
      { name: 'Open confirmation', decision: 'accept', answer: true },
      { name: 'Open confirmation', decision: 'dismiss', answer: false },
      { name: 'Open prompt', decision: 'accept', promptText: 'fixture café ✨', answer: 'fixture café ✨' },
      { name: 'Open prompt', decision: 'dismiss', answer: null },
    ]) {
      const openedDialog = await click(name, true);
      assert.equal(openedDialog.job.status, 'awaiting_input', JSON.stringify(openedDialog.job));
      const interaction = openedDialog.result.pendingInteraction;
      assert.equal(interaction.status, 'pending');
      assert.equal(openedDialog.result.actionDispatched, true);
      const before = nativeCommands.length;
      if (shell) {
        const contents = tab.window.webContents, revision = tab.revision, refs = [...tab.refs.keys()];
        const attached = await driver.setHostSurface(shell, { action: 'attach', tabId,
          bounds: { x: 0, y: 20, width: 640, height: 480 } });
        assert.equal(attached.attached, true);
        assert.deepEqual(nativeCommands.slice(before).filter(item => item.method === 'Page.handleJavaScriptDialog'), [],
          'Attaching a current confirmation or prompt must not choose a decision');
        assert.equal(tab.pendingInteraction?.id, interaction.id);
        assert.equal(tab.window.webContents, contents);
        assert.equal(tab.revision, revision);
        assert.deepEqual([...tab.refs.keys()], refs);
        surfaceAttachments++;
      }
      const diagnostics = await invoke('diagnostics', { tabId }, { read: true });
      const observations = [];
      for (const action of ['read', 'snapshot', 'screenshot'])
        observations.push({ action, ...await invoke(action, { tabId }, { read: true, pending: true }) });
      const request = { tabId, interactionId: interaction.id, expectedUrl: interaction.url,
        expectedDocumentId: interaction.documentId, decision,
        ...(promptText === undefined ? {} : { promptText }) };
      assert.equal(Object.hasOwn(request, 'observationReceipt'), false);
      const resolved = await invoke('interaction', request);
      decisions.push({ decision, dialogType: interaction.dialogType,
        diagnosticsStatus: diagnostics.job.status, diagnosticsCode: diagnostics.job.error?.code,
        observations: observations.map(value => ({ action: value.action, status: value.job.status, code: value.job.error?.code })),
        status: resolved.job.status, code: resolved.job.error?.code,
        actionDispatched: resolved.job.error?.actionDispatched,
        inputDispatched: resolved.job.error?.inputDispatched,
        nativeCommands: nativeCommands.slice(before) });
      const result = successful(resolved);
      successful(diagnostics);
      for (const observed of observations) {
        assert.equal(observed.job.status, 'awaiting_input', JSON.stringify(observed.job));
        assert.equal(observed.result.pendingInteraction.id, interaction.id);
        assert.equal(observed.result.actionDispatched, false);
      }
      assert.equal(result.receipt.replayed, false);
      assert.equal(result.receipt.interactionId, interaction.id);
      assert.equal(result.receipt.decision, decision);
      const during = nativeCommands.slice(before);
      assert.equal(during.filter(item => item.method === 'Page.handleJavaScriptDialog').length, 1);
      assert.equal(during.some(item => item.pending && item.method !== 'Page.handleJavaScriptDialog'), false,
        'Dialog preflight and diagnostics must not queue page commands behind the modal');
      answers.push(answer);
      assert.deepEqual(await tab.window.webContents.executeJavaScript('({starts,answers})'),
        { starts: answers.length, answers });
      assert.equal(submissions, 1, 'Resolving a dialog must not repeat the earlier form submission');
      assert.equal(tab.pendingInteraction, null);
      for (const waiting of [openedDialog, ...observations]) {
        const settled = await wait(waiting.job.jobId);
        assert.equal(settled.status, waiting === openedDialog ? 'succeeded' : 'interrupted');
        assert.equal(settled.interaction, null);
        const durable = await api.jobs.get(waiting.job.jobId);
        assert.equal(durable.resolvedByJobId, resolved.job.jobId);
        assert.equal(durable.resolvedInteraction.browserInteractionId, interaction.id);
      }
      if (shell) await driver.setHostSurface(shell, { action: 'hide' });
    }
    return { submissions, decisions, answers, directJobs: sequence, surfaceAttachments,
      chain: ['DirectExecutionAPI', 'BrowserWorkspace', 'BrowserRouter', 'ElectronBrowserDriver'],
      noOriginatingClickReplay: true, noProfileAccess: true };
  } finally {
    if (nativeSend && tab?.window && !tab.window.isDestroyed())
      tab.window.webContents.debugger.sendCommand = nativeSend;
    await api.close();
    if (shell && !shell.isDestroyed()) shell.destroy();
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
  }
}
