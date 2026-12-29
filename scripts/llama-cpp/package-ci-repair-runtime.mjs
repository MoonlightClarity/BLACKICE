import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');

const work = process.env.LLAMA_WORK;
const workspace = process.env.GITHUB_WORKSPACE;
const runtimeId = process.env.LLAMA_RUNTIME_ID;
const release = process.env.LLAMA_RELEASE;
const sourceCommit = process.env.LLAMA_COMMIT;
const srcZipPath = process.env.LLAMA_SRC_ZIP;

if (!work || !workspace || !runtimeId || !release || !sourceCommit || !srcZipPath) {
  throw new Error('Missing required LLAMA_* environment variables.');
}

const binSrc = path.join(work, 'build', 'bin', 'Release');
const srcZipBuf = fs.readFileSync(srcZipPath);

const exeBuf = fs.readFileSync(path.join(binSrc, 'llama-server.exe'));
const exeInfo = { size: exeBuf.length, sha256: sha256(exeBuf) };
const hasMini = exeBuf.includes(Buffer.from('minicpm5_moe'));
const hasQwen4 = exeBuf.includes(Buffer.from('qwen4'));
const dllRefs = [...new Set((exeBuf.toString('latin1').match(/[A-Za-z0-9_-]+\.dll/gi) || []).map(s => s.toLowerCase()))]
  .filter(d => d.includes('ggml') || d.includes('llama') || d.includes('mtmd'))
  .sort();
console.log('llama-server.exe check:', { size: exeBuf.length, hasMini, hasQwen4, dllRefs });
if (!hasMini || !hasQwen4) throw new Error('Missing minicpm5_moe or qwen4 in llama-server.exe');
if (dllRefs.some(d => d.includes('llama') || d.includes('mtmd'))) {
  throw new Error('Unexpected dynamic llama/mtmd DLL dependency: ' + dllRefs.join(', '));
}

const patchNames = [
  'llama-qwen3-object-schema.patch',
  'llama-qwen3-io-compat.patch',
  'llama-qwen3-action-schema.patch',
  'llama-qwen3-unique-parameters.patch',
];
const manifestPatches = [];
const pinPatches = [];
for (const name of patchNames) {
  const buf = fs.readFileSync(path.join(workspace, 'scripts', 'llama-cpp', 'patches', name));
  const digest = sha256(buf);
  manifestPatches.push({ name, bytes: buf.length, sha256: digest });
  pinPatches.push({ name, size: buf.length, sha256: digest });
}

const archives = {};
const runtimeFiles = [];
const licenseBuf = fs.readFileSync(path.join(workspace, 'desktop', 'llama.cpp-LICENSE'));
runtimeFiles.push({ path: 'LICENSE', size: licenseBuf.length, sha256: sha256(licenseBuf) });
for (const p of pinPatches) {
  runtimeFiles.push({ path: 'patches/' + p.name, size: p.size, sha256: p.sha256 });
}

const stageDirs = {};
for (const backend of ['cpu', 'vulkan']) {
  const name = `llama-${release}-bin-win-${backend}-x64.zip`;
  const zipPath = path.join(work, name);
  const url = `https://github.com/ggml-org/llama.cpp/releases/download/${release}/${name}`;
  execFileSync('pwsh', ['-NoProfile', '-Command', `Invoke-WebRequest -Uri '${url}' -OutFile '${zipPath}'`], {
    stdio: 'inherit',
  });
  const zipBuf = fs.readFileSync(zipPath);
  archives[backend] = { name, size: zipBuf.length, sha256: sha256(zipBuf) };

  const stageDir = path.join(work, 'verify-' + backend);
  stageDirs[backend] = stageDir;
  fs.mkdirSync(stageDir, { recursive: true });
  execFileSync('pwsh', ['-NoProfile', '-Command', `Expand-Archive -Path '${zipPath}' -DestinationPath '${stageDir}' -Force`], {
    stdio: 'inherit',
  });
  for (const entry of fs.readdirSync(stageDir)) {
    if (!entry.endsWith('.dll') && entry !== 'llama-server.exe' && !entry.startsWith('LICENSE')) {
      fs.unlinkSync(path.join(stageDir, entry));
    }
  }
  fs.writeFileSync(path.join(stageDir, 'llama-server.exe'), exeBuf);
  const ver = execFileSync(path.join(stageDir, 'llama-server.exe'), ['--version'], {
    cwd: stageDir,
    encoding: 'utf8',
  });
  console.log(`Verified ${backend} llama-server --version:`, ver.trim().split(/\r?\n/)[0]);
  for (const entry of fs.readdirSync(stageDir).sort((a, b) => a.localeCompare(b))) {
    const buf = fs.readFileSync(path.join(stageDir, entry));
    runtimeFiles.push({ path: `${backend}/${entry}`, size: buf.length, sha256: sha256(buf) });
  }
}
runtimeFiles.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

// Assemble portable repair bundle: patched llama-server.exe + official ggml/libomp DLL closure from vulkan archive
const bundleDir = path.join(work, 'repair-bundle');
const bundleBin = path.join(bundleDir, 'bin');
fs.mkdirSync(bundleBin, { recursive: true });
fs.writeFileSync(path.join(bundleBin, 'llama-server.exe'), exeBuf);
const vulkanEntries = fs.readdirSync(stageDirs.vulkan)
  .filter(name => name.endsWith('.dll') && (name.startsWith('ggml') || name === 'libomp.dll'));
for (const name of vulkanEntries) {
  fs.copyFileSync(path.join(stageDirs.vulkan, name), path.join(bundleBin, name));
}

const binEntries = fs.readdirSync(bundleBin).sort((a, b) => a.localeCompare(b));
const manifestFiles = [];
const repairFiles = [];
for (const name of binEntries) {
  const buf = fs.readFileSync(path.join(bundleBin, name));
  const digest = sha256(buf);
  manifestFiles.push({ name, relativePath: 'bin/' + name, bytes: buf.length, sha256: digest });
  repairFiles.push({ path: 'bin/' + name, size: buf.length, sha256: digest });
}

const manifest = {
  schema: 'blackice.minicpm.qx4.bundle.v1',
  runtimeId,
  sourceCommit,
  release,
  archive: { bytes: srcZipBuf.length, sha256: sha256(srcZipBuf) },
  patches: manifestPatches,
  files: manifestFiles,
};
const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8');
fs.writeFileSync(path.join(bundleDir, 'manifest.json'), manifestBytes);

const outDir = path.join(work, 'out');
fs.mkdirSync(outDir, { recursive: true });
const repairZipPath = path.join(outDir, runtimeId + '.zip');
execFileSync('pwsh', ['-NoProfile', '-Command', `Compress-Archive -Path '${path.join(bundleDir, '*')}' -DestinationPath '${repairZipPath}' -Force`], {
  stdio: 'inherit',
});
const repairZipBuf = fs.readFileSync(repairZipPath);

const pinSummary = {
  runtimeId,
  sourceCommit,
  release,
  sourceArchive: { size: srcZipBuf.length, sha256: sha256(srcZipBuf) },
  buildManifest: { schema: manifest.schema, size: manifestBytes.length, sha256: sha256(manifestBytes) },
  executable: exeInfo,
  repairArchive: {
    name: runtimeId + '.zip',
    url: `https://github.com/MoonlightClarity/BLACKICE/releases/download/runtime-${runtimeId}/${runtimeId}.zip`,
    size: repairZipBuf.length,
    sha256: sha256(repairZipBuf),
  },
  archives,
  patches: pinPatches,
  repairFiles,
  files: runtimeFiles,
};
fs.writeFileSync(path.join(outDir, 'pin-summary.json'), JSON.stringify(pinSummary, null, 2) + '\n', 'utf8');
console.log('Done! repairFiles:', repairFiles.length, 'runtimeFiles:', runtimeFiles.length);
