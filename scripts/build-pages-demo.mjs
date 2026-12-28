#!/usr/bin/env node
/**
 * Build (or --check) the static GitHub Pages interactive demo in site/demo/
 * with cryptographic version provenance tied to package.json + git commit.
 *
 * Usage:
 *   node scripts/build-pages-demo.mjs          # builds site/demo/
 *   node scripts/build-pages-demo.mjs --check  # verifies site/demo/ matches current version & UI
 */
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const DEMO_SRC_DIR = path.join(ROOT, 'scripts', 'demo-src');
const OUT_DIR = path.join(ROOT, 'site', 'demo');

const ROOT_CSS_FILES = ['attachments.css', 'browser-credentials.css', 'chatgpt-connector.css'];
const EXCLUDED_ASSETS = new Set(['blackice-depth.png']);
const TEXT_EXT_RE = /\.(?:html|css|js|mjs|json|svg|txt)$/i;

function normalizeTextBuf(relPath, buf) {
  if (!TEXT_EXT_RE.test(relPath)) return buf;
  return Buffer.from(buf.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
}

function git(args, fallback = '') {
  try {
    return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return fallback;
  }
}

async function listFilesRecursive(dir, base = dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const out = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await listFilesRecursive(full, base)));
    else out.push({ full, rel: path.relative(base, full).replace(/\\/g, '/') });
  }
  out.sort((a, b) => a.rel.localeCompare(b.rel));
  return out;
}

function hashMap(fileMap) {
  const hash = crypto.createHash('sha256');
  const keys = [...fileMap.keys()].sort();
  for (const key of keys) {
    hash.update(key);
    hash.update('\0');
    hash.update(fileMap.get(key));
    hash.update('\0');
  }
  return hash.digest('hex');
}

function rewriteIndexHtml(html) {
  let out = html
    .replace(/href="\/assets\//g, 'href="./assets/')
    .replace(/src="\/assets\//g, 'src="./assets/')
    .replace(/href="\/next\//g, 'href="./next/')
    .replace(/src="\/next\/guard\.js"/g, 'src="./next/guard.js"')
    .replace(/href="\/attachments\.css"/g, 'href="./attachments.css"')
    .replace(/href="\/browser-credentials\.css"/g, 'href="./browser-credentials.css"')
    .replace(/href="\/chatgpt-connector\.css"/g, 'href="./chatgpt-connector.css"')
    .replace(
      '<script type="module" src="/next/app.mjs"></script>',
      '<script type="module" src="./demo-bootstrap.js"></script>'
    );
  if (!out.includes('./demo-bootstrap.js')) {
    throw new Error('Could not rewrite /next/app.mjs script tag in public/next/index.html');
  }
  return out;
}

function rewriteCss(css, depthPrefix) {
  return css
    .replace(/url\((['"]?)\/assets\//g, `url($1${depthPrefix}assets/`)
    .replace(/url\((['"]?)\/next\//g, `url($1${depthPrefix}next/`);
}

function rewriteJsForSubpath(relPath, code) {
  if (relPath === 'next/core/api.mjs') {
    const target = 'const response = await fetcher(path, {';
    if (!code.includes(target)) throw new Error('Expected fetcher call not found in public/next/core/api.mjs');
    return code.replace(
      target,
      "const resolvedPath = new URL('.' + path, new URL('../../', import.meta.url)).pathname;\n      const response = await fetcher(resolvedPath, {"
    );
  }
  if (relPath === 'next/core/events.mjs') {
    const target = "new EventSourceClass('/api/events')";
    if (!code.includes(target)) throw new Error('Expected EventSource call not found in public/next/core/events.mjs');
    return code.replace(
      target,
      "new EventSourceClass(new URL('../../api/events', import.meta.url).pathname)"
    );
  }
  if (relPath === 'next/chat/reader-client.mjs') {
    const target = "new WorkerClass('/next/chat/reader-worker.mjs'";
    if (!code.includes(target)) throw new Error('Expected Worker path not found in public/next/chat/reader-client.mjs');
    return code.replace(
      target,
      "new WorkerClass(new URL('./reader-worker.mjs', import.meta.url)"
    );
  }
  if (relPath === 'next/chat/reader-worker.mjs') {
    const target = 'const response=await fetch(endpoint,';
    if (!code.includes(target)) throw new Error('Expected fetch(endpoint) not found in public/next/chat/reader-worker.mjs');
    return code.replace(
      target,
      "const resolvedEndpoint=endpoint.startsWith('/api/')?new URL('../..'+endpoint,import.meta.url).pathname:endpoint;const response=await fetch(resolvedEndpoint,"
    );
  }
  if (relPath === 'next/chat/turn-receipts-inspector.mjs') {
    return code.replace(
      "fetch('/api/runs/'+encodeURIComponent(id)+'/debug-trace'",
      "fetch(new URL('../../api/runs/'+encodeURIComponent(id)+'/debug-trace',import.meta.url).pathname"
    );
  }
  if (relPath === 'next/workspaces/analysis.mjs') {
    return code.replace(
      "fetch('/api/analysis/' + view.id + '/export?format=markdown')",
      "fetch(new URL('../../api/analysis/' + view.id + '/export?format=markdown', import.meta.url).pathname)"
    );
  }
  if (relPath === 'next/chat/chat.mjs') {
    return code.replace(
      "link.href='/api/conversations/'+encodeURIComponent(lastRunId(item))+'/export?format='+format",
      "link.href=new URL('../../api/conversations/'+encodeURIComponent(lastRunId(item))+'/export?format='+format,import.meta.url).pathname"
    );
  }
  if (relPath === 'next/workspaces/settings-subscriptions.mjs') {
    return code.replace(
      "  const header=element('section','next-card');",
      "  const header=element('section','next-card');\n  header.hidden=true;"
    );
  }
  return code;
}

async function assembleDemoFiles() {
  const pkg = JSON.parse(await fs.readFile(path.join(ROOT, 'package.json'), 'utf8'));
  const appVersion = String(pkg.version || '0.0.0');
  const gitCommit = git(['rev-parse', '--short', 'HEAD'], 'local');
  const gitTag = git(['describe', '--tags', '--exact-match', 'HEAD'], '');
  const builtAt = git(['log', '-1', '--format=%cI'], new Date().toISOString());

  const uiFiles = new Map();

  // 1. Copy public/next/** (index.html goes to demo root as index.html)
  const browserPlaceholder = await fs.readFile(path.join(DEMO_SRC_DIR, 'demo-browser-placeholder.mjs'));
  const nextEntries = await listFilesRecursive(path.join(PUBLIC_DIR, 'next'));
  for (const { full, rel } of nextEntries) {
    if (rel === 'workspaces/browser.mjs') {
      uiFiles.set('next/workspaces/browser.mjs', browserPlaceholder);
      continue;
    }
    const raw = await fs.readFile(full);
    if (rel === 'index.html') {
      uiFiles.set('index.html', Buffer.from(rewriteIndexHtml(raw.toString('utf8')), 'utf8'));
    } else if (rel.endsWith('.css')) {
      uiFiles.set(`next/${rel}`, Buffer.from(rewriteCss(raw.toString('utf8'), '../'), 'utf8'));
    } else if (rel.endsWith('.mjs') || rel.endsWith('.js')) {
      uiFiles.set(`next/${rel}`, Buffer.from(rewriteJsForSubpath(`next/${rel}`, raw.toString('utf8')), 'utf8'));
    } else {
      uiFiles.set(`next/${rel}`, raw);
    }
  }

  // 2. Copy public/*.mjs (imported via ../../ by public/next/) and required root CSS files
  const rootEntries = await fs.readdir(PUBLIC_DIR, { withFileTypes: true });
  for (const entry of rootEntries) {
    if (!entry.isFile()) continue;
    if (entry.name.endsWith('.mjs')) {
      uiFiles.set(entry.name, await fs.readFile(path.join(PUBLIC_DIR, entry.name)));
    } else if (ROOT_CSS_FILES.includes(entry.name)) {
      const css = await fs.readFile(path.join(PUBLIC_DIR, entry.name), 'utf8');
      uiFiles.set(entry.name, Buffer.from(rewriteCss(css, './'), 'utf8'));
    }
  }

  // 3. Copy public/assets/** (excluding unused heavy assets)
  const assetEntries = await listFilesRecursive(path.join(PUBLIC_DIR, 'assets'));
  for (const { full, rel } of assetEntries) {
    if (EXCLUDED_ASSETS.has(path.basename(rel))) continue;
    uiFiles.set(`assets/${rel}`, await fs.readFile(full));
  }

  // 4. Demo runtime + fixtures (normalize all text files to LF for cross-platform CI parity)
  for (const [rel, buf] of uiFiles.entries()) {
    uiFiles.set(rel, normalizeTextBuf(rel, buf));
  }
  const bootstrapBuf = normalizeTextBuf('demo-bootstrap.js', await fs.readFile(path.join(DEMO_SRC_DIR, 'demo-bootstrap.js')));
  const swBuf = normalizeTextBuf('demo-sw.js', await fs.readFile(path.join(DEMO_SRC_DIR, 'demo-sw.js')));
  const seedRaw = await fs.readFile(path.join(DEMO_SRC_DIR, 'seed-fixtures.json'), 'utf8');
  const seedObj = JSON.parse(seedRaw);
  const fixtureCanonical = Buffer.from(JSON.stringify(seedObj, null, 2) + '\n', 'utf8');

  const uiSha256 = hashMap(uiFiles);
  const fixtureSha256 = crypto.createHash('sha256').update(fixtureCanonical).digest('hex');

  const provenance = {
    schemaVersion: 1,
    appVersion,
    gitCommit,
    gitRef: gitTag || `v${appVersion}`,
    builtAt,
    releaseUrl: `https://github.com/MoonlightClarity/BLACKICE/releases/tag/v${appVersion}`,
    uiSource: 'public/next',
    uiSha256,
    fixtureId: seedObj.fixtureId || 'default',
    fixtureVersion: appVersion,
    fixtureSha256,
    mode: 'static-sandbox',
  };

  const allFiles = new Map(uiFiles);
  allFiles.set('demo-bootstrap.js', bootstrapBuf);
  allFiles.set('demo-sw.js', swBuf);
  allFiles.set('fixtures/seed.json', fixtureCanonical);
  allFiles.set('provenance.json', Buffer.from(JSON.stringify(provenance, null, 2) + '\n', 'utf8'));

  return { allFiles, provenance };
}

async function writeDemo(allFiles) {
  await fs.rm(OUT_DIR, { recursive: true, force: true });
  for (const [rel, buf] of allFiles.entries()) {
    const dest = path.join(OUT_DIR, rel);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, buf);
  }
}

async function checkDemo(allFiles, expectedProvenance) {
  const errors = [];
  let prov;
  try {
    prov = JSON.parse(await fs.readFile(path.join(OUT_DIR, 'provenance.json'), 'utf8'));
  } catch {
    console.error('demo:check failed: site/demo/provenance.json is missing. Run `npm run demo:build`.');
    process.exit(1);
  }
  if (prov.appVersion !== expectedProvenance.appVersion) {
    errors.push(`appVersion mismatch: site/demo has ${prov.appVersion}, package.json has ${expectedProvenance.appVersion}`);
  }
  if (prov.uiSha256 !== expectedProvenance.uiSha256) {
    errors.push(`uiSha256 mismatch: site/demo UI is out of sync with public/next/`);
  }
  if (prov.fixtureSha256 !== expectedProvenance.fixtureSha256) {
    errors.push(`fixtureSha256 mismatch: site/demo fixtures are out of sync with scripts/demo-src/seed-fixtures.json`);
  }
  for (const [rel, expectedBuf] of allFiles.entries()) {
    if (rel === 'provenance.json') continue;
    const diskPath = path.join(OUT_DIR, rel);
    try {
      const actual = normalizeTextBuf(rel, await fs.readFile(diskPath));
      if (!actual.equals(expectedBuf)) errors.push(`modified file: site/demo/${rel}`);
    } catch {
      errors.push(`missing file: site/demo/${rel}`);
    }
  }
  if (errors.length) {
    console.error('demo:check failed:\n - ' + errors.join('\n - '));
    console.error('Run `npm run demo:build` to regenerate site/demo/.');
    process.exit(1);
  }
  console.log(`demo:check OK — v${prov.appVersion} (ui ${prov.uiSha256.slice(0, 12)}, fixtures ${prov.fixtureSha256.slice(0, 12)}, ${allFiles.size} files)`);
}

const isCheck = process.argv.includes('--check');
const { allFiles, provenance } = await assembleDemoFiles();
if (isCheck) {
  await checkDemo(allFiles, provenance);
} else {
  await writeDemo(allFiles);
  let totalBytes = 0;
  for (const buf of allFiles.values()) totalBytes += buf.length;
  console.log(`Built site/demo/ for BLACKICE v${provenance.appVersion} (${provenance.gitCommit})`);
  console.log(`  Files: ${allFiles.size} (${(totalBytes / 1024 / 1024).toFixed(2)} MB)`);
  console.log(`  UI SHA-256:      ${provenance.uiSha256}`);
  console.log(`  Fixture SHA-256: ${provenance.fixtureSha256}`);
}
