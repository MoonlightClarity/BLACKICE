import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DEMO_DIR = path.join(ROOT, 'site', 'demo');

test('build-pages-demo --check passes and provenance matches package.json version', async () => {
  const out = execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-pages-demo.mjs'), '--check'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.match(out, /demo:check OK/);

  const pkg = JSON.parse(await fs.readFile(path.join(ROOT, 'package.json'), 'utf8'));
  const prov = JSON.parse(await fs.readFile(path.join(DEMO_DIR, 'provenance.json'), 'utf8'));
  assert.equal(prov.appVersion, pkg.version);
  assert.equal(prov.fixtureVersion, pkg.version);
  assert.match(prov.uiSha256, /^[a-f0-9]{64}$/);
  assert.match(prov.fixtureSha256, /^[a-f0-9]{64}$/);
  assert.equal(prov.releaseUrl, `https://github.com/MoonlightClarity/BLACKICE/releases/tag/v${pkg.version}`);

  const seedBuf = await fs.readFile(path.join(DEMO_DIR, 'fixtures', 'seed.json'));
  const actualFixtureHash = crypto.createHash('sha256').update(seedBuf).digest('hex');
  assert.equal(prov.fixtureSha256, actualFixtureHash);
});

test('site/demo/index.html, CSS url(), and ES module imports resolve to existing local files without root-relative leaks', async () => {
  const html = await fs.readFile(path.join(DEMO_DIR, 'index.html'), 'utf8');
  assert.ok(html.includes('./demo-bootstrap.js'), 'index.html should load ./demo-bootstrap.js');
  assert.ok(!/(?:href|src)="\/(?:next|assets|attachments|browser-credentials|chatgpt-connector)/.test(html), 'index.html must not contain root-relative asset links');

  const linkMatches = [...html.matchAll(/(?:href|src)="(\.\/[^"?#]+)"/g)].map((m) => m[1]);
  assert.ok(linkMatches.length >= 20, 'expected stylesheet and script links');
  for (const rel of linkMatches) {
    await fs.access(path.join(DEMO_DIR, rel));
  }

  // Verify rewritten API/Worker modules have no unrewritten root-relative worker paths
  const readerClient = await fs.readFile(path.join(DEMO_DIR, 'next', 'chat', 'reader-client.mjs'), 'utf8');
  assert.ok(readerClient.includes("new URL('./reader-worker.mjs', import.meta.url)"));

  const apiMjs = await fs.readFile(path.join(DEMO_DIR, 'next', 'core', 'api.mjs'), 'utf8');
  assert.ok(apiMjs.includes("new URL('.' + path, new URL('../../', import.meta.url)).pathname"));

  const eventsMjs = await fs.readFile(path.join(DEMO_DIR, 'next', 'core', 'events.mjs'), 'utf8');
  assert.ok(eventsMjs.includes("new URL('../../api/events', import.meta.url).pathname"));

  const browserStub = await fs.readFile(path.join(DEMO_DIR, 'next', 'workspaces', 'browser.mjs'), 'utf8');
  assert.ok(browserStub.includes('next-native-browser-sidebar'));
  assert.ok(browserStub.includes('demo-tab-pjm'));

  const subsMjs = await fs.readFile(path.join(DEMO_DIR, 'next', 'workspaces', 'settings-subscriptions.mjs'), 'utf8');
  assert.ok(subsMjs.includes('header.hidden=true;'));
});

test('demo-sw.js serves versioned status, Chat, Analysis CRUD, Draw, Browser snapshots, and Runtime under /BLACKICE/demo/ scope', async () => {
  const swCode = await fs.readFile(path.join(DEMO_DIR, 'demo-sw.js'), 'utf8');
  const provText = await fs.readFile(path.join(DEMO_DIR, 'provenance.json'), 'utf8');
  const seedText = await fs.readFile(path.join(DEMO_DIR, 'fixtures', 'seed.json'), 'utf8');

  const listeners = new Map();
  const origin = 'https://moonlightclarity.github.io';
  const scope = `${origin}/BLACKICE/demo/`;

  const sandbox = {
    self: null,
    URL,
    Response,
    Request,
    Headers,
    ReadableStream,
    TextEncoder,
    crypto: globalThis.crypto,
    structuredClone,
    setInterval: () => 0,
    clearInterval: () => {},
    indexedDB: {
      open() {
        const req = {};
        queueMicrotask(() => req.onerror?.(new Error('disabled in unit test')));
        return req;
      },
    },
    fetch: async (target) => {
      const href = String(target instanceof URL ? target.href : target);
      if (href.endsWith('/provenance.json')) return new Response(provText, { status: 200 });
      if (href.endsWith('/fixtures/seed.json')) return new Response(seedText, { status: 200 });
      return new Response('not found', { status: 404 });
    },
  };
  sandbox.self = {
    location: new URL(`${scope}demo-sw.js`),
    registration: { scope },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
  };

  vm.runInNewContext(swCode, sandbox, { filename: 'demo-sw.js' });
  const onFetch = listeners.get('fetch');
  assert.equal(typeof onFetch, 'function');

  async function callSw(apiPath, method = 'GET', body) {
    let responsePromise = null;
    const req = new Request(`${scope}api${apiPath.replace(/^\/api/, '')}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    onFetch({
      request: req,
      respondWith(p) { responsePromise = p; },
    });
    assert.ok(responsePromise, `SW did not intercept ${method} ${apiPath}`);
    return responsePromise;
  }

  // 1. Status + version provenance
  const statusRes = await callSw('/api/status');
  assert.equal(statusRes.status, 200);
  const status = await statusRes.json();
  const pkg = JSON.parse(await fs.readFile(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(status.version, pkg.version);
  assert.equal(status.demo, true);
  assert.equal(status.provenance.appVersion, pkg.version);

  // 2. Chat list + conversation load + scripted reply
  const convList = await (await callSw('/api/conversations?state=active')).json();
  assert.ok(convList.conversations.length >= 2);
  const convDetail = await (await callSw(`/api/conversations/${convList.conversations[0].runId}`)).json();
  assert.ok(convDetail.runs.length >= 2);

  // 3. Analysis list, detail, live edit, and markdown export
  const anList = await (await callSw('/api/analysis')).json();
  assert.ok(anList.workspaces.length >= 1);
  const wid = anList.workspaces[0].id;
  const anView = await (await callSw(`/api/analysis/${wid}`)).json();
  assert.ok(anView.outline.length >= 5);
  assert.ok(anView.sources.length >= 3);
  const anAdded = await (await callSw(`/api/analysis/${wid}/ops`, 'POST', { action: 'add', title: 'Test indicator', role: 'indicator' })).json();
  assert.equal(anAdded.outline.length, anView.outline.length + 1);
  const mdRes = await callSw(`/api/analysis/${wid}/export?format=markdown`);
  assert.equal(mdRes.status, 200);
  assert.match(await mdRes.text(), /Test indicator/);

  // 4. Draw visuals list + revision load + live revise
  const visList = await (await callSw('/api/visuals')).json();
  assert.ok(visList.drawings.length >= 1);
  const v0 = visList.drawings[0];
  const visRec = await (await callSw(`/api/conversations/${v0.conversationId}/visuals?artifactId=${v0.id}`)).json();
  assert.equal(visRec.currentRevision, 2);
  assert.match(visRec.svg, /<svg/);

  // 5. Browser snapshots
  const brStatus = await (await callSw('/api/browser/status?view=contained')).json();
  assert.ok(brStatus.tabs.length >= 3);
  const brShot = await (await callSw('/api/browser/action', 'POST', { action: 'screenshot', tabId: brStatus.tabs[0].tabId })).json();
  assert.match(brShot.image, /^data:image\/svg\+xml/);

  // 6. Runtime skills (entries page contract) + core instructions + hidden Codex
  const skills = await (await callSw('/api/skills')).json();
  assert.ok(Array.isArray(skills.entries) && skills.entries.length >= 3);
  assert.equal(skills.totalMatches, skills.entries.length);
  assert.equal(skills.truncated, false);
  const core = await (await callSw('/api/instructions/core')).json();
  assert.ok(core.content.length > 20);
  assert.ok(status.runtimeSettings.hiddenModelProviders.includes('codex'));

  // 7. Reset clears edits
  const resetRes = await (await callSw('/api/demo/reset', 'POST')).json();
  assert.equal(resetRes.ok, true);
  const anAfterReset = await (await callSw(`/api/analysis/${wid}`)).json();
  assert.equal(anAfterReset.outline.length, anView.outline.length);
});
