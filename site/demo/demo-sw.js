/* BLACKICE Static GitHub Pages Demo Service Worker (Option A) */
const DB_NAME = 'blackice-pages-demo-v1';
const DB_STORE = 'state';

let cachedState = null;
let cachedProvenance = null;
let stateKey = null;
const sseControllers = new Set();

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

function scopePath() {
  const url = new URL(self.registration.scope);
  return url.pathname.endsWith('/') ? url.pathname : url.pathname + '/';
}

function jsonRes(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function textRes(text, contentType = 'text/plain; charset=utf-8', status = 200, extraHeaders = {}) {
  return new Response(text, {
    status,
    headers: { 'Content-Type': contentType, 'Cache-Control': 'no-store', ...extraHeaders },
  });
}

function broadcastEvent(type, data) {
  const payload = `data: ${JSON.stringify({ type, data, at: new Date().toISOString() })}\n\n`;
  const bytes = new TextEncoder().encode(payload);
  for (const ctrl of [...sseControllers]) {
    try { ctrl.enqueue(bytes); } catch { sseControllers.delete(ctrl); }
  }
}

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(DB_STORE)) req.result.createObjectStore(DB_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(key) {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, 'readonly');
      const req = tx.objectStore(DB_STORE).get(key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

async function idbSet(key, val) {
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, 'readwrite');
      tx.objectStore(DB_STORE).put(val, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Private browsing or quota limit: keep in-memory state.
  }
}

async function idbDelete(key) {
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, 'readwrite');
      tx.objectStore(DB_STORE).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {}
}

async function loadProvenance() {
  if (cachedProvenance) return cachedProvenance;
  const res = await fetch(new URL('./provenance.json', self.registration.scope), { cache: 'no-store' });
  cachedProvenance = res.ok ? await res.json() : { appVersion: '0.0.0', fixtureSha256: 'dev' };
  stateKey = `seed:${cachedProvenance.appVersion}:${cachedProvenance.fixtureSha256 || 'dev'}`;
  return cachedProvenance;
}

async function loadSeed() {
  const res = await fetch(new URL('./fixtures/seed.json', self.registration.scope), { cache: 'no-store' });
  if (!res.ok) throw new Error('Could not load demo seed fixtures.');
  return res.json();
}

async function getState() {
  await loadProvenance();
  if (cachedState) return cachedState;
  const saved = await idbGet(stateKey);
  if (saved) {
    cachedState = saved;
    return cachedState;
  }
  const seed = await loadSeed();
  cachedState = {
    ...seed,
    runtimeSettings: {
      defaultModel: 'demo::blackice-sandbox',
      hiddenModelProviders: ['codex'],
      chatDefaults: { effort: 'medium', serviceTier: 'default', planningMode: 'off' },
      planningOntology: { version: 2, modules: {} },
    },
    analysisFolders: { revision: 1, folders: [] },
    conversationFolders: { revision: 1, folders: [] },
    analysisUndo: {},
    savedMethods: [],
  };
  await idbSet(stateKey, cachedState);
  return cachedState;
}

async function saveState(state) {
  cachedState = state;
  if (stateKey) await idbSet(stateKey, state);
}

/* ---------- Analysis Helpers (matches lib/analysis-store.mjs view) ---------- */
function outlineRows(nodes, prefix = '', depth = 0, rows = []) {
  (nodes || []).forEach((node, index) => {
    const num = prefix ? `${prefix}.${index + 1}` : String(index + 1);
    rows.push({ node, siblings: nodes, index, depth, address: `O ${num}` });
    outlineRows(node.children || [], num, depth + 1, rows);
  });
  return rows;
}

function presentAnalysis(ws) {
  const rows = outlineRows(ws.outline || []);
  const idToAddr = new Map(rows.map((r) => [r.node.id, r.address]));
  const srcIndex = new Map((ws.sources || []).map((s, i) => [s.id, `D ${i + 1}`]));
  const outline = rows.map((row) => ({
    id: row.node.id,
    address: row.address,
    depth: row.depth,
    title: row.node.title,
    note: row.node.note || '',
    children: (row.node.children || []).length,
    ...(row.node.role ? { role: row.node.role } : {}),
    ...(row.node.epistemicStatus ? { epistemicStatus: row.node.epistemicStatus } : {}),
    ...(row.node.confidence ? { confidence: row.node.confidence } : {}),
    ...(row.node.likelihood ? { likelihood: row.node.likelihood } : {}),
    ...(row.node.falsificationCriterion ? { falsificationCriterion: row.node.falsificationCriterion } : {}),
    ...(row.node.tags?.length ? { tags: row.node.tags } : {}),
    ...(row.node.grounds?.length
      ? {
          grounds: row.node.grounds
            .map((g) => ({ source: srcIndex.get(g.sourceId) || g.source, page: g.page || 1, quote: g.quote || '' }))
            .filter((g) => g.source),
        }
      : {}),
  }));
  const links = (ws.links || [])
    .map((l) => ({
      from: idToAddr.get(l.from) || l.from,
      to: idToAddr.get(l.to) || l.to,
      relation: l.relation,
      ...(l.weight ? { weight: l.weight } : {}),
      ...(l.label ? { label: l.label } : {}),
      ...(l.diagnostic ? { diagnostic: true } : {}),
    }))
    .filter((l) => l.from && l.to);

  return {
    id: ws.id,
    title: ws.title,
    revision: ws.revision || 1,
    updatedAt: ws.updatedAt,
    owner: ws.owner ?? null,
    ...(ws.brief ? { brief: { ...ws.brief } } : {}),
    calibration: {
      level: 'icd203',
      score: 92,
      items: rows.length,
      sources: (ws.sources || []).length,
      methods: (ws.methods || []).length,
      links: links.length,
    },
    outline,
    links,
    checks: [],
    methods: (ws.methods || []).map((m, idx) => ({
      id: m.id,
      method: `M ${idx + 1}`,
      name: m.name,
      about: idToAddr.get(m.about) || null,
      steps: (m.steps || []).map((s, i) => ({
        step: i + 1,
        title: s.title,
        instructions: s.instructions || '',
        response: s.response || '',
      })),
    })),
    sources: (ws.sources || []).map((s, idx) => ({
      id: s.id,
      source: `D ${idx + 1}`,
      name: s.name,
      pages: (s.pages || []).length,
      ...(s.reliability ? { reliability: s.reliability } : {}),
      ...(s.credibility ? { credibility: s.credibility } : {}),
      ...(s.provenance ? { provenance: s.provenance } : {}),
    })),
  };
}

function findAnalysisNode(ws, address) {
  const rows = outlineRows(ws.outline || []);
  return rows.find((r) => r.node.id === address || r.address === address || r.node.title === address) || null;
}

function exportAnalysisMarkdown(ws) {
  const view = presentAnalysis(ws);
  const lines = [`# ${view.title}`, ''];
  if (view.brief?.kiq) lines.push(`**KIQ:** ${view.brief.kiq}`, '');
  if (view.brief?.bluf) lines.push(`**BLUF:** ${view.brief.bluf}`, '');
  lines.push('## Outline', '');
  for (const row of view.outline) {
    const indent = '  '.repeat(row.depth);
    const meta = [row.role, row.confidence, row.likelihood].filter(Boolean).join(' · ');
    lines.push(`${indent}- **${row.address} ${row.title}**${meta ? ` _(${meta})_` : ''}`);
    if (row.note) lines.push(`${indent}  ${row.note}`);
  }
  return lines.join('\n');
}

/* ---------- Browser Snapshot SVG Frame Generator ---------- */
function browserSnapshotDataUrl(tab) {
  const esc = (s) => String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const lines = String(tab.text || '').split('\n').slice(0, 14);
  const body = lines
    .map((line, i) => `<text x="40" y="${124 + i * 24}" fill="${line.startsWith('•') ? '#d8edf8' : '#9bb6c6'}" font-family="sans-serif" font-size="14">${esc(line.slice(0, 96))}</text>`)
    .join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 520" width="960" height="520">
    <rect width="960" height="520" fill="#0d141b"/>
    <rect x="0" y="0" width="960" height="54" fill="#131e28"/>
    <circle cx="24" cy="27" r="6" fill="#d97a8c"/><circle cx="44" cy="27" r="6" fill="#d99a4e"/><circle cx="64" cy="27" r="6" fill="#6cb47c"/>
    <rect x="92" y="13" width="760" height="28" rx="6" fill="#0a1016" stroke="#263b4a"/>
    <text x="106" y="31" fill="#8fb3c8" font-family="monospace" font-size="12">${esc(tab.url)}</text>
    <text x="40" y="88" fill="#edf6fc" font-family="sans-serif" font-size="20" font-weight="700">${esc(tab.title)}</text>
    ${body}
    <rect x="40" y="468" width="880" height="32" rx="6" fill="#12212c" stroke="#2c4b5e"/>
    <text x="56" y="489" fill="#88c4dc" font-family="monospace" font-size="12">STATIC SNAPSHOT PREVIEW · Install BLACKICE Desktop for live contained Chromium browsing</text>
  </svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

/* ---------- Status Builder ---------- */
function buildStatus(state, provenance) {
  const version = provenance?.appVersion || '3.0.24';
  const activeConvs = (state.conversations || []).filter((c) => c.state !== 'archived').length;
  return {
    app: 'relay-agent-harness',
    version,
    demo: true,
    provenance,
    connected: true,
    error: null,
    cwd: 'demo://blackice-sandbox',
    desktopApp: false,
    defaultModel: state.runtimeSettings?.defaultModel || 'demo::blackice-sandbox',
    providers: [
      {
        id: 'demo',
        name: 'BLACKICE Sandbox (Demo)',
        preset: 'compatible',
        type: 'compatible',
        enabled: true,
        configured: true,
        connected: true,
        models: [
          {
            id: 'blackice-sandbox',
            displayName: `BLACKICE Demo Sandbox (v${version})`,
            contextWindowTokens: 256000,
            maxOutputTokens: 16384,
            supportsTools: true,
          },
        ],
      },
    ],
    runtimeSettings: state.runtimeSettings,
    promptGatewayObservedTools: [],
    execution: { activeCount: 0, maxConcurrentRuns: 4, paused: false },
    planningBrowser: { available: false },
    storage: { healthy: true, bytes: 0 },
    prompts: { healthy: true, count: (state.prompts || []).length },
    email: { available: false, retired: true },
    browser: buildBrowserStatus(state),
    browserCredentials: { available: false, localManagement: false },
    applicationSessions: { available: false, sessions: [] },
    nativeWindows: { available: false },
    identity: { healthy: true },
    connections: { count: 0, connections: [] },
    mcpConnections: { count: 0, connections: [] },
    attachments: { healthy: true, count: 0 },
    inbox: { paused: false, count: 0 },
    conversations: { healthy: true, conversations: activeConvs },
    conversationFolders: { ...state.conversationFolders, healthy: true },
    operations: { paused: false, active: 0 },
    projects: { count: 0 },
    capabilities: { desktop: false, browser: true, analysis: true, draw: true, demo: true },
    methods: { count: (state.savedMethods || []).length },
    localModelProfile: { available: false, offerSetup: false },
    remoteGpu: null,
    chatGPTConnector: { enabled: false, available: false },
    remoteAccess: { available: false, enabled: false, client: 'demo', localManagement: false },
    desktopLifecycle: { available: false, localManagement: false },
    diagnostics: { healthy: true },
  };
}

function buildBrowserStatus(state) {
  const tabs = (state.browserTabs || []).map((t) => ({
    tabId: t.tabId,
    title: t.title,
    url: t.url,
    active: Boolean(t.active),
    inUse: Boolean(t.inUse),
    documentId: t.documentId,
  }));
  const activeTab = tabs.find((t) => t.active) || tabs[0] || null;
  return {
    available: true,
    connected: true,
    contained: true,
    demoSnapshot: true,
    activeTabId: activeTab?.tabId || null,
    tabs,
    folders: [],
    downloads: [],
  };
}

/* ---------- Main API Router ---------- */
async function handleApi(request, apiPath, url) {
  const method = request.method.toUpperCase();
  const provenance = await loadProvenance();

  if (apiPath === '/api/demo/reset' && method === 'POST') {
    cachedState = null;
    if (stateKey) await idbDelete(stateKey);
    await getState();
    return jsonRes({ ok: true, reset: true });
  }

  if (apiPath === '/api/events' && method === 'GET') {
    const state = await getState();
    const statusPayload = buildStatus(state, provenance);
    const stream = new ReadableStream({
      start(controller) {
        sseControllers.add(controller);
        const enc = new TextEncoder();
        controller.enqueue(enc.encode(`data: ${JSON.stringify({ type: 'runtime.status', data: statusPayload, at: new Date().toISOString() })}\n\n`));
        const ping = setInterval(() => {
          try { controller.enqueue(enc.encode(': keepalive\n\n')); } catch { clearInterval(ping); sseControllers.delete(controller); }
        }, 25000);
        controller._ping = ping;
      },
      cancel(controller) {
        if (controller?._ping) clearInterval(controller._ping);
        sseControllers.delete(controller);
      },
    });
    return new Response(stream, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      },
    });
  }

  const state = await getState();
  let body = {};
  if (method !== 'GET' && method !== 'HEAD') {
    try { body = await request.json(); } catch { body = {}; }
  }

  // ---- Shell & Settings ----
  if (apiPath === '/api/status' && method === 'GET') return jsonRes(buildStatus(state, provenance));
  if (apiPath === '/api/runtime/settings' && method === 'GET') return jsonRes(state.runtimeSettings);
  if (apiPath === '/api/runtime/settings' && method === 'POST') {
    state.runtimeSettings = { ...state.runtimeSettings, ...body };
    await saveState(state);
    broadcastEvent('runtime.settings', state.runtimeSettings);
    return jsonRes(state.runtimeSettings);
  }
  if (apiPath === '/api/models/default' && method === 'POST') {
    state.runtimeSettings.defaultModel = body.model || 'demo::blackice-sandbox';
    await saveState(state);
    return jsonRes({ ok: true, model: state.runtimeSettings.defaultModel });
  }
  if (apiPath === '/api/providers' && method === 'GET') return jsonRes({ providers: buildStatus(state, provenance).providers });
  if (apiPath === '/api/owner-recovery' && method === 'GET') return jsonRes({ enabled: false, pending: [] });
  if (apiPath === '/api/local-models/missing-files' && method === 'GET') return jsonRes({ missing: [] });
  if (apiPath.startsWith('/api/local-models') && method === 'GET') return jsonRes({ available: false, models: [], downloads: [], demoNote: 'Local GGUF models run in BLACKICE Desktop.' });
  if (apiPath.startsWith('/api/storage') && method === 'GET') return jsonRes({ healthy: true, totalBytes: 0, demo: true, categories: [] });
  if (apiPath === '/api/github-cli/status' && method === 'GET') return jsonRes({ installed: false, authenticated: false, demo: true });
  if (apiPath === '/api/remote-access' && method === 'GET') return jsonRes({ available: false, enabled: false, codes: [], clients: [] });
  if (apiPath === '/api/remote-gpu' && method === 'GET') return jsonRes({ configured: false, available: false });
  if (apiPath.startsWith('/api/chatgpt-connector') && method === 'GET') return jsonRes({ available: false, enabled: false, connections: [], pending: [] });
  if (apiPath.startsWith('/api/file-patches') && method === 'GET') return jsonRes({ patches: [] });
  if (apiPath.startsWith('/api/identity/') && method === 'GET') return jsonRes({ content: '', revision: 1, hash: 'demo-identity' });

  // ---- Conversations & Runs (Chat) ----
  if (apiPath === '/api/conversations' && method === 'GET') {
    const bucket = url.searchParams.get('state') || 'active';
    const items = (state.conversations || [])
      .filter((c) => (bucket === 'all' ? true : (c.state || 'active') === bucket))
      .map((c) => ({
        id: c.id,
        runId: c.runId,
        title: c.title,
        state: c.state || 'active',
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
        folderId: c.folderId ?? null,
        runCount: (c.runs || []).length,
        lastRun: c.runs?.[c.runs.length - 1]
          ? { id: c.runs[c.runs.length - 1].id, status: c.runs[c.runs.length - 1].status, updatedAt: c.runs[c.runs.length - 1].updatedAt }
          : null,
      }));
    return jsonRes({
      conversations: items,
      folderOrganization: { ...state.conversationFolders, counts: { unfiled: items.length } },
    });
  }
  if (apiPath === '/api/conversation-folders' && method === 'GET') {
    return jsonRes({ folderOrganization: { ...state.conversationFolders, counts: {} } });
  }
  if (apiPath === '/api/conversations/search' && method === 'GET') {
    const q = (url.searchParams.get('q') || '').toLowerCase();
    const matches = (state.conversations || []).filter((c) => c.title.toLowerCase().includes(q));
    return jsonRes({ conversations: matches.map((c) => ({ id: c.id, runId: c.runId, title: c.title, updatedAt: c.updatedAt })) });
  }

  // Visuals inside conversation: /api/conversations/:id/visuals
  const convVisMatch = apiPath.match(/^\/api\/conversations\/([^/]+)\/visuals$/);
  if (convVisMatch) {
    const convId = decodeURIComponent(convVisMatch[1]);
    if (method === 'GET') {
      const artifactId = url.searchParams.get('artifactId');
      const revParam = Number(url.searchParams.get('revision') || 0);
      const vis = (state.visuals || []).find((v) => v.id === artifactId && v.conversationId === convId) || (state.visuals || []).find((v) => v.id === artifactId);
      if (!vis) return jsonRes({ error: 'Drawing not found.' }, 404);
      const currentRevision = vis.revisions.length;
      const picked = revParam >= 1 && revParam <= currentRevision ? vis.revisions[revParam - 1] : vis.revisions[currentRevision - 1];
      return jsonRes({
        id: vis.id,
        conversationId: vis.conversationId,
        revision: picked.revision,
        currentRevision,
        updatedAt: picked.updatedAt,
        svg: picked.svg,
        document: { version: 2, kind: 'svg', title: picked.title || vis.title, summary: vis.summary || '', svg: picked.svg },
      });
    }
    if (method === 'POST' && body.action === 'revise') {
      const vis = (state.visuals || []).find((v) => v.id === body.artifactId);
      if (!vis) return jsonRes({ error: 'Drawing not found.' }, 404);
      const nextRev = vis.revisions.length + 1;
      const now = new Date().toISOString();
      vis.revisions.push({
        revision: nextRev,
        updatedAt: now,
        title: body.document?.title || vis.title,
        svg: String(body.document?.svg || ''),
      });
      vis.updatedAt = now;
      await saveState(state);
      broadcastEvent('visual.updated', { id: vis.id, revision: nextRev });
      return jsonRes({ ok: true, id: vis.id, revision: nextRev, currentRevision: nextRev });
    }
  }

  // Conversation export / rename / archive / get
  const convMatch = apiPath.match(/^\/api\/conversations\/([^/]+)(?:\/([^/]+))?$/);
  if (convMatch) {
    const id = decodeURIComponent(convMatch[1]);
    const sub = convMatch[2] || '';
    const conv = (state.conversations || []).find((c) => c.id === id || c.runId === id || (c.runs || []).some((r) => r.id === id));
    if (!conv) return jsonRes({ error: 'Conversation not found.' }, 404);
    if (!sub && method === 'GET') {
      return jsonRes({ id: conv.id, title: conv.title, runs: conv.runs || [] });
    }
    if (sub === 'rename' && method === 'POST') {
      conv.title = String(body.title || conv.title).trim() || conv.title;
      conv.updatedAt = new Date().toISOString();
      await saveState(state);
      return jsonRes({ ok: true, title: conv.title });
    }
    if ((sub === 'archive' || sub === 'restore') && method === 'POST') {
      conv.state = sub === 'archive' ? 'archived' : 'active';
      conv.updatedAt = new Date().toISOString();
      await saveState(state);
      return jsonRes({ ok: true, state: conv.state });
    }
    if (sub === 'export' && method === 'GET') {
      const fmt = url.searchParams.get('format') === 'json' ? 'json' : 'markdown';
      if (fmt === 'json') return textRes(JSON.stringify(conv, null, 2), 'application/json; charset=utf-8');
      const md = [`# ${conv.title}`, '', ...(conv.runs || []).flatMap((r) => [`## User`, r.input || '', '', `## Assistant`, r.output || '', ''])].join('\n');
      return textRes(md, 'text/markdown; charset=utf-8');
    }
    if (sub === 'activity' || sub === 'action-directory') {
      return jsonRes({ items: [], events: [], actions: [] });
    }
  }

  // Runs
  if (apiPath === '/api/runs' && method === 'POST') {
    const promptText = String(body.input || body.message || '').trim();
    const now = new Date().toISOString();
    const runId = 'demo-run-' + Math.random().toString(36).slice(2, 10);
    const parentConv = body.parentRunId
      ? (state.conversations || []).find((c) => c.runId === body.parentRunId || (c.runs || []).some((r) => r.id === body.parentRunId))
      : null;
    const replyText = `**[Static Sandbox v${provenance.appVersion}]** Received: "${promptText.slice(0, 160)}"\n\nLive model inference is disabled in the static GitHub Pages sandbox. You can still edit the preloaded **Analysis** workspace, live-edit SVGs in **Draw Studio**, inspect **Browser** snapshots, and edit **Runtime** instructions/skills—or download **BLACKICE v${provenance.appVersion}** from GitHub Releases to run live models locally.`;
    const newRun = {
      id: runId,
      taskId: parentConv?.id || runId,
      parentRunId: body.parentRunId || null,
      createdAt: now,
      updatedAt: now,
      status: 'completed',
      settled: true,
      input: promptText,
      output: replyText,
      workflow: { id: 'demo-chat', name: 'Chat', nodes: [{ id: 'assistant', type: 'agent', name: 'BLACKICE Sandbox', model: 'demo::blackice-sandbox' }] },
      nodes: { assistant: { status: 'completed', model: 'demo::blackice-sandbox', resolvedModel: 'demo::blackice-sandbox', output: replyText } },
    };
    if (parentConv) {
      parentConv.runs.push(newRun);
      parentConv.runId = runId;
      parentConv.updatedAt = now;
    } else {
      state.conversations.unshift({
        id: runId,
        runId,
        title: promptText.slice(0, 60) || 'Demo Sandbox Chat',
        state: 'active',
        createdAt: now,
        updatedAt: now,
        folderId: null,
        runs: [newRun],
      });
    }
    await saveState(state);
    broadcastEvent('run.updated', { runId, status: 'completed', settled: true });
    return jsonRes({ id: runId, runId, run: newRun });
  }

  const runMatch = apiPath.match(/^\/api\/runs\/([^/]+)(?:\/([^/]+))?$/);
  if (runMatch) {
    const rid = decodeURIComponent(runMatch[1]);
    const sub = runMatch[2] || '';
    for (const conv of state.conversations || []) {
      const found = (conv.runs || []).find((r) => r.id === rid);
      if (found) {
        if (sub === 'debug-trace') return jsonRes({ events: [], note: 'Debug trace is recorded in BLACKICE Desktop.' });
        return jsonRes({ run: found, ...found });
      }
    }
    return jsonRes({ error: 'Run not found.' }, 404);
  }

  // ---- Draw Studio ----
  if (apiPath === '/api/visuals' && method === 'GET') {
    return jsonRes({
      drawings: (state.visuals || []).map((v) => ({
        id: v.id,
        conversationId: v.conversationId,
        title: v.revisions[v.revisions.length - 1]?.title || v.title,
        revision: v.revisions.length,
        updatedAt: v.updatedAt,
      })),
    });
  }
  if (apiPath === '/api/prompts' && method === 'GET') return jsonRes({ templates: state.prompts || [] });
  const promptMatch = apiPath.match(/^\/api\/prompts\/([^/]+)$/);
  if (promptMatch && method === 'GET') {
    const p = (state.prompts || []).find((item) => item.id === decodeURIComponent(promptMatch[1]));
    return p ? jsonRes({ template: p }) : jsonRes({ error: 'Prompt not found.' }, 404);
  }

  // ---- Analysis (ICD-203) ----
  if (apiPath === '/api/analysis-methods') {
    if (method === 'GET') return jsonRes({ methods: state.savedMethods || [] });
    if (method === 'POST') {
      const entry = { id: 'm-' + Math.random().toString(36).slice(2, 8), name: body.title || 'Saved method', steps: 3, updatedAt: new Date().toISOString() };
      state.savedMethods.push(entry);
      await saveState(state);
      return jsonRes(entry);
    }
  }
  if (apiPath === '/api/analysis/folders' && method === 'POST') {
    state.analysisFolders.revision = (state.analysisFolders.revision || 1) + 1;
    await saveState(state);
    return jsonRes({ folderOrganization: state.analysisFolders });
  }
  if (apiPath === '/api/analysis') {
    if (method === 'GET') {
      return jsonRes({
        workspaces: (state.analyses || []).map((w) => ({
          id: w.id,
          title: w.title,
          updatedAt: w.updatedAt,
          owner: w.owner ?? null,
          folderId: w.folderId ?? null,
          items: outlineRows(w.outline || []).length,
          methods: (w.methods || []).length,
          sources: (w.sources || []).length,
        })),
        folderOrganization: state.analysisFolders,
      });
    }
    if (method === 'POST') {
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      const ws = {
        id,
        title: body.title || 'Untitled analysis',
        revision: 1,
        updatedAt: now,
        owner: null,
        folderId: null,
        brief: {},
        outline: [],
        links: [],
        methods: [],
        sources: [],
        checkpoints: [],
      };
      state.analyses.unshift(ws);
      await saveState(state);
      return jsonRes(presentAnalysis(ws));
    }
  }

  const analysisMatch = apiPath.match(/^\/api\/analysis\/([^/]+)(?:\/([^/]+)(?:\/([^/]+))?)?$/);
  if (analysisMatch) {
    const wid = decodeURIComponent(analysisMatch[1]);
    const part = analysisMatch[2] || '';
    const sub = analysisMatch[3] || '';
    const ws = (state.analyses || []).find((w) => w.id === wid);
    if (!ws) return jsonRes({ error: 'Analysis workspace not found.' }, 404);

    if (!part && method === 'GET') return jsonRes(presentAnalysis(ws));
    if (!part && method === 'DELETE') {
      state.analyses = state.analyses.filter((w) => w.id !== wid);
      await saveState(state);
      return jsonRes({ ok: true });
    }
    if (part === 'export' && method === 'GET') {
      const fmt = url.searchParams.get('format') === 'json' ? 'json' : 'markdown';
      if (fmt === 'json') return textRes(JSON.stringify(ws, null, 2), 'application/json; charset=utf-8');
      return textRes(exportAnalysisMarkdown(ws), 'text/markdown; charset=utf-8');
    }
    if (part === 'checkpoints') {
      if (method === 'GET') return jsonRes({ checkpoints: ws.checkpoints || [] });
      if (method === 'POST') {
        const cp = { checkpoint: (ws.checkpoints?.length || 0) + 1, revision: ws.revision, label: body.label || `Checkpoint ${(ws.checkpoints?.length || 0) + 1}`, createdAt: new Date().toISOString() };
        ws.checkpoints = ws.checkpoints || [];
        ws.checkpoints.push(cp);
        await saveState(state);
        return jsonRes({ checkpoints: ws.checkpoints, checkpoint: cp });
      }
    }
    if (part === 'sources' && sub && method === 'GET') {
      const idx = Number(sub) - 1;
      const src = (ws.sources || [])[idx];
      if (!src) return jsonRes({ error: 'Source not found.' }, 404);
      const page = Number(url.searchParams.get('page') || 1);
      return jsonRes({
        source: `D ${idx + 1}`,
        name: src.name,
        page,
        pages: src.pages.length,
        text: src.pages[page - 1] || src.pages[0] || '',
        reliability: src.reliability,
        credibility: src.credibility,
        provenance: src.provenance,
      });
    }
    if (part === 'methods' && method === 'GET') {
      return jsonRes({
        total: 2,
        methods: [
          { id: 'ach', name: 'Analysis of Competing Hypotheses (ACH)', description: 'Evaluate diagnostic evidence against mutually exclusive hypotheses.', cluster: 'Diagnostic', steps: 3, stepTitles: ['Define Hypotheses', 'Score Diagnostic Evidence', 'Sensitivity & Reversal Check'] },
          { id: 'key-assumptions', name: 'Key Assumptions Check', description: 'Surface and challenge load-bearing assumptions.', cluster: 'Diagnostic', steps: 3, stepTitles: ['List Assumptions', 'Challenge Each', 'Identify Indicators'] },
        ],
      });
    }
    if (part === 'picture' && method === 'GET') {
      return jsonRes({ svg: state.visuals?.[0]?.revisions?.[state.visuals[0].revisions.length - 1]?.svg || '' });
    }
    if (part === 'ops' && method === 'POST') {
      state.analysisUndo[wid] = structuredClone(ws);
      const action = body.action;
      if (action === 'rename' && body.title) ws.title = String(body.title).trim() || ws.title;
      else if (action === 'brief') {
        ws.brief = { ...(ws.brief || {}), ...Object.fromEntries(Object.entries(body).filter(([k]) => !['action', 'expectedRevision'].includes(k))) };
      } else if (action === 'add') {
        const node = {
          id: 'item-' + Math.random().toString(36).slice(2, 9),
          title: String(body.title || 'New item'),
          note: String(body.note || ''),
          role: body.role || '',
          epistemicStatus: body.epistemicStatus || '',
          confidence: body.confidence || '',
          likelihood: body.likelihood || '',
          falsificationCriterion: body.falsificationCriterion || '',
          tags: Array.isArray(body.tags) ? body.tags : [],
          grounds: [],
          children: [],
        };
        const parent = body.under ? findAnalysisNode(ws, body.under) : null;
        if (parent) { parent.node.children = parent.node.children || []; parent.node.children.push(node); }
        else ws.outline.push(node);
      } else if (action === 'edit' || action === 'facet') {
        const target = findAnalysisNode(ws, body.address);
        if (target) {
          for (const k of ['title', 'note', 'role', 'epistemicStatus', 'confidence', 'likelihood', 'falsificationCriterion', 'tags']) {
            if (body[k] !== undefined) target.node[k] = body[k];
          }
        }
      } else if (action === 'remove') {
        const target = findAnalysisNode(ws, body.address);
        if (target) target.siblings.splice(target.index, 1);
      } else if (action === 'method_respond') {
        const mIdx = Number(String(body.method || '').replace(/^M\s*/i, '')) - 1;
        const m = (ws.methods || [])[mIdx];
        if (m && m.steps?.[Number(body.step) - 1]) {
          m.steps[Number(body.step) - 1].response = String(body.note ?? '');
        }
      }
      ws.revision = (ws.revision || 1) + 1;
      ws.updatedAt = new Date().toISOString();
      await saveState(state);
      broadcastEvent('analysis.updated', { id: ws.id, revision: ws.revision });
      return jsonRes(presentAnalysis(ws));
    }
    if (part === 'undo' && method === 'POST') {
      if (state.analysisUndo[wid]) {
        const prev = state.analysisUndo[wid];
        const idx = state.analyses.findIndex((w) => w.id === wid);
        if (idx >= 0) state.analyses[idx] = prev;
        delete state.analysisUndo[wid];
        await saveState(state);
        return jsonRes(presentAnalysis(prev));
      }
      return jsonRes(presentAnalysis(ws));
    }
    if (part === 'copy' && method === 'POST') {
      const clone = structuredClone(ws);
      clone.id = crypto.randomUUID();
      clone.title = `${ws.title} (Copy)`;
      clone.updatedAt = new Date().toISOString();
      state.analyses.unshift(clone);
      await saveState(state);
      return jsonRes(presentAnalysis(clone));
    }
  }

  // ---- Browser (Snapshot Mode) ----
  if (apiPath === '/api/browser/status' && method === 'GET') {
    return jsonRes(buildBrowserStatus(state));
  }
  if (apiPath === '/api/browser/action' && method === 'POST') {
    const act = body.action;
    const tab = (state.browserTabs || []).find((t) => t.tabId === body.tabId) || state.browserTabs?.[0];
    if (act === 'select' && tab) {
      for (const t of state.browserTabs) t.active = t.tabId === tab.tabId;
      await saveState(state);
      return jsonRes({ ok: true, status: buildBrowserStatus(state) });
    }
    if (act === 'screenshot' && tab) {
      return jsonRes({
        ok: true,
        tabId: tab.tabId,
        url: tab.url,
        title: tab.title,
        documentId: tab.documentId,
        image: browserSnapshotDataUrl(tab),
        width: 960,
        height: 520,
        status: buildBrowserStatus(state),
      });
    }
    if ((act === 'read' || act === 'snapshot') && tab) {
      return jsonRes({
        ok: true,
        tabId: tab.tabId,
        url: tab.url,
        title: tab.title,
        documentId: tab.documentId,
        text: tab.text,
        controls: tab.controls || [],
        status: buildBrowserStatus(state),
      });
    }
    return jsonRes({ error: 'Live browser navigation requires BLACKICE Desktop. Showing static captured snapshots in web demo.' }, 403);
  }

  // ---- Runtime (Skills, Instructions, Layers, Tools) ----
  if (apiPath === '/api/execution-layers') {
    if (method === 'GET') return jsonRes(state.runtime.executionLayers);
    if (method === 'PUT') {
      const layers = state.runtime.executionLayers.layers;
      if (body.action === 'update') {
        const item = layers.find((l) => l.id === body.id);
        if (item && body.fields) Object.assign(item, body.fields);
      } else if (body.action === 'add') {
        layers.push({ id: 'layer-' + Math.random().toString(36).slice(2, 8), title: body.title || 'Custom layer', role: body.role || 'developer', text: body.text || '', description: body.description || '', sourceLabel: body.sourceLabel || 'Demo', enabled: true, custom: true });
      }
      state.runtime.executionLayers.revision += 1;
      await saveState(state);
      return jsonRes(state.runtime.executionLayers);
    }
  }
  if (apiPath === '/api/tool-descriptions') {
    if (method === 'GET') return jsonRes(state.runtime.toolDescriptions);
    if (method === 'PUT') {
      const tool = state.runtime.toolDescriptions.tools.find((t) => t.name === body.name);
      if (tool) {
        if (body.action === 'disable') tool.enabled = false;
        else if (body.description === null) { tool.description = tool.defaultDescription; tool.overridden = false; }
        else if (typeof body.description === 'string') { tool.description = body.description; tool.overridden = true; }
      }
      state.runtime.toolDescriptions.revision += 1;
      await saveState(state);
      return jsonRes(state.runtime.toolDescriptions);
    }
  }
  if (apiPath === '/api/instructions/core') {
    if (method === 'GET') return jsonRes(state.runtime.coreInstructions);
    if (method === 'PUT') {
      state.runtime.coreInstructions.content = String(body.content ?? '');
      state.runtime.coreInstructions.revision += 1;
      state.runtime.coreInstructions.hash = 'demo-core-v' + state.runtime.coreInstructions.revision;
      await saveState(state);
      return jsonRes(state.runtime.coreInstructions);
    }
  }
  if (apiPath === '/api/instructions/core/versions/0' && method === 'GET') {
    return jsonRes({ content: state.runtime.coreInstructions.content, revision: 0 });
  }
  if (apiPath === '/api/runtime/organization') {
    if (method === 'GET') return jsonRes(state.runtime.organization);
    if (method === 'POST') {
      state.runtime.organization.revision += 1;
      await saveState(state);
      return jsonRes(state.runtime.organization);
    }
  }
  if (apiPath === '/api/skills') {
    if (method === 'GET') {
      const src = url.searchParams.get('source');
      const items = src === 'deleted' ? [] : (state.runtime.skills || []);
      return jsonRes({
        entries: items,
        skills: items,
        totalMatches: items.length,
        total: items.length,
        catalogVersion: 'demo-v1',
        nextOffset: null,
        truncated: false,
      });
    }
    if (method === 'POST') {
      const id = 'skill-' + Math.random().toString(36).slice(2, 8);
      const item = { id, title: 'Custom Demo Skill', description: 'Added in static sandbox.', source: 'user', catalog: 'user', revision: 1, loaded: 'active', delivery: 'active', tags: ['demo'], content: String(body.content || '') };
      state.runtime.skills.push(item);
      await saveState(state);
      return jsonRes(item);
    }
  }
  const skillMatch = apiPath.match(/^\/api\/skills\/([^/]+)$/);
  if (skillMatch) {
    const sid = decodeURIComponent(skillMatch[1]);
    const item = (state.runtime.skills || []).find((s) => s.id === sid);
    if (!item) return jsonRes({ error: 'Skill not found.' }, 404);
    if (method === 'GET') return jsonRes(item);
    if (method === 'PUT') {
      if (typeof body.content === 'string') item.content = body.content;
      if (typeof body.title === 'string') item.title = body.title;
      item.revision = (item.revision || 1) + 1;
      await saveState(state);
      return jsonRes(item);
    }
  }

  // Graceful default for any remaining desktop-only route
  if (method === 'GET') return jsonRes({ demo: true, available: false, items: [] });
  return jsonRes({ error: `This action (${apiPath}) requires BLACKICE Desktop (v${provenance.appVersion}).` }, 403);
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  const base = scopePath();
  const apiPrefix = base + 'api/';
  if (url.pathname.startsWith(apiPrefix)) {
    const apiPath = '/api/' + url.pathname.slice(apiPrefix.length);
    event.respondWith(
      handleApi(event.request, apiPath, url).catch((err) => jsonRes({ error: String(err?.message || err) }, 500))
    );
  }
});
