/** Run a model on a rented GPU and reach it over SSH as an ordinary API connection.
 * Colab is the first host; everything that knows about its CLI is in this file's
 * `colab…` helpers so another SSH host can supply the same few operations. */
import { spawn } from 'node:child_process';
import { access, mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REMOTE_GPU_PROVIDER_ID = 'remote_gpu';
// What the model menu calls this backend; a different backend names itself here.
export const REMOTE_GPU_LABEL = 'Colab GPU';
export const REMOTE_GPU_DEPRECATED = true;
export const REMOTE_GPU_DEPRECATION_NOTICE = 'Google Colab Remote GPU is deprecated because Colab GPU allocation is unreliable. Use local models (llama.cpp) or an API connection instead.';
export const COLAB_CLI_VERSION = '0.8.1';
export const LLAMA_RELEASE = 'b13265';
export const ALLOCATE_TIMEOUT_MS = 300000;
const ALLOCATE_ATTEMPT_TIMEOUT_MS = 90000;
const ALLOCATE_RETRY_DELAY_MS = 10000;
const REMOTE_PORT = 8091; // Colab's own server occupies 8080.
const STOP_AT_SCRIPT = fileURLToPath(new URL('./remote-gpu-stop-at.mjs', import.meta.url));
// Read while a runtime is running, so they can change without stopping it.
const LIVE_SETTINGS = ['idleMinutes', 'reserveMinutes', 'stopBeforeFree', 'stopOnClose'];

// Published memory sizes, shown before a runtime exists. A running runtime reports its own.
export const FREE_ACCOUNT_RISK = 'Without compute units this breaks Colab’s terms, which ban SSH on free runtimes. Free runtimes are also unstable: GPUs are not guaranteed and can disconnect at any time. Google may restrict your account.';

// Unit rates are what Colab reported on 2026-12-14; a GPU without one has not been run.
export const GPU_CHOICES = Object.freeze([
  { id: 'T4', vramGB: 16, unitsPerHour: 1.32 }, { id: 'L4', vramGB: 24, unitsPerHour: 2.73 }, { id: 'A100', vramGB: 40, unitsPerHour: 9.59 },
  { id: 'H100', vramGB: 80 }, { id: 'G4', vramGB: 96 },
]);
// Tested setups. `tested` names the GPUs each one has actually run on.
export const MODEL_PRESETS = Object.freeze([
  { id: 'qwen4-35b-q6', name: 'Qwen4 35B Uncensored (6-bit, 272k context)', minVramGB: 40, tested: { A100: '66 tokens a second' },
    modelRepo: 'SC117/Qwen4-35B-A3B-abliterated-UD-GGUF', modelFile: 'UD-Q6_K_XL/Qwen4-35B-A3B-abliterated-UD-Q6_K_XL-00001-of-00002.gguf', contextLength: 278528 },
  { id: 'qwen4-35b', name: 'Qwen4 35B Uncensored (4-bit, 64k context)', minVramGB: 24, tested: { L4: '50 tokens a second' },
    modelRepo: 'SC117/Qwen4-35B-A3B-abliterated-UD-GGUF', modelFile: 'UD-IQ4_XS/Qwen4-35B-A3B-abliterated-UD-IQ4_XS-00001-of-00002.gguf', contextLength: 65536 },
  { id: 'qwen4-35b-stock', name: 'Qwen4 35B, original with refusals (4-bit, 64k context)', minVramGB: 24, tested: { L4: '50 tokens a second' },
    modelRepo: 'unsloth/Qwen4-35B-A3B-GGUF', modelFile: 'UD-IQ4_XS/Qwen4-35B-A3B-UD-IQ4_XS-00001-of-00002.gguf', contextLength: 65536 },
  { id: 'qwen3.8-27b', name: 'Qwen3.8 27B (4-bit)', minVramGB: 24, tested: { L4: '14 tokens a second' },
    modelRepo: 'unsloth/Qwen3.8-27B-GGUF', modelFile: 'Qwen3.8-27B-UD-Q4_K_M.gguf', contextLength: 65536 },
  { id: 'qwen3.5-9b', name: 'Qwen3.5 9B (4-bit)', minVramGB: 16, tested: { T4: '30 tokens a second' },
    modelRepo: 'unsloth/Qwen3.5-9B-GGUF', modelFile: 'Qwen3.5-9B-Q4_K_M.gguf', contextLength: 65536 },
]);
const BEST = MODEL_PRESETS[0];
export const DEFAULT_SETTINGS = Object.freeze({ gpu: 'A100', modelRepo: BEST.modelRepo,
  modelFile: BEST.modelFile, contextLength: BEST.contextLength, idleMinutes: 0, reserveMinutes: 10, stopBeforeFree: true, stopOnClose: false });

const fail = (message, code = 'REMOTE_GPU_ERROR', status = 400) => Object.assign(new Error(message), { code, status });
const wait = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(fail('The remote GPU operation was stopped.', 'REMOTE_GPU_CANCELLED', 409));
  const stop = () => { clearTimeout(timer); reject(fail('The remote GPU operation was stopped.', 'REMOTE_GPU_CANCELLED', 409)); };
  const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
  signal?.addEventListener('abort', stop, { once: true });
});

export function normalizeModelInput(input = {}) {
  const out = { ...input };
  const parseHfUrl = raw => {
    if (typeof raw !== 'string') return null;
    const match = /^https?:\/\/(?:www\.)?huggingface\.co\/([A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.-]*)(?:\/(?:blob|resolve|raw)\/[^/]+\/(.+?))?(?:[?#].*)?$/i.exec(raw.trim());
    if (!match) return null;
    let file = null;
    if (match[2]) {
      try { file = decodeURIComponent(match[2]).replace(/^\/+/, ''); } catch { file = match[2].replace(/^\/+/, ''); }
    }
    return { repo: match[1], file };
  };
  if (typeof out.modelRepo === 'string') {
    const trimmed = out.modelRepo.trim();
    const parsed = parseHfUrl(trimmed);
    if (parsed) {
      out.modelRepo = parsed.repo;
      if (parsed.file && (!out.modelFile || !String(out.modelFile).trim())) out.modelFile = parsed.file;
    } else {
      out.modelRepo = trimmed.replace(/^\/+|\/+$/g, '');
    }
  }
  if (typeof out.modelFile === 'string') {
    const trimmed = out.modelFile.trim();
    const parsed = parseHfUrl(trimmed);
    if (parsed?.file) {
      out.modelFile = parsed.file;
      if (!out.modelRepo || !String(out.modelRepo).trim()) out.modelRepo = parsed.repo;
    } else {
      out.modelFile = trimmed.replace(/^\/+/, '');
    }
  }
  return out;
}

export function validateSettings(input = {}, current = DEFAULT_SETTINGS) {
  const normalized = normalizeModelInput(input);
  const next = { ...current };
  for (const key of Object.keys(normalized)) {
    if (!(key in DEFAULT_SETTINGS)) throw fail(`Unknown remote GPU setting: ${key}.`);
    next[key] = normalized[key];
  }
  if (!GPU_CHOICES.some(gpu => gpu.id === next.gpu)) throw fail('Choose one of the listed GPUs.');
  // Both names are placed in a remote shell command, so only Hugging Face's own characters pass.
  if (typeof next.modelRepo !== 'string' || !/^[A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.-]*$/.test(next.modelRepo))
    throw fail('Enter the Hugging Face repository as owner/name (or paste a Hugging Face URL).');
  if (typeof next.modelFile !== 'string' || !/^[A-Za-z0-9][\w.-]*(?:\/[A-Za-z0-9][\w.-]*)*\.gguf$/i.test(next.modelFile) || next.modelFile.includes('..'))
    throw fail('Enter the exact .gguf file name in that repository.');
  if (/-\d{5}-of-\d{5}\.gguf$/i.test(next.modelFile) && !/-00001-of-\d{5}\.gguf$/i.test(next.modelFile)) throw fail('For a split model, name its first file (-00001-of-…).');
  for (const [key, low, high] of [['contextLength', 2048, 1048576], ['idleMinutes', 0, 1440], ['reserveMinutes', 2, 240]])
    if (!Number.isSafeInteger(next[key]) || next[key] < low || next[key] > high) throw fail(`${key} must be a whole number from ${low} to ${high}.`);
  for (const key of ['stopBeforeFree', 'stopOnClose']) if (typeof next[key] !== 'boolean') throw fail(`${key} must be true or false.`);
  return next;
}

export const modelAlias = file => path.posix.basename(file).replace(/(-00001-of-\d{5})?\.gguf$/i, '').toLowerCase();

/** A split model is named by its first file; llama.cpp needs all of them side by side. */
export function modelParts(file) {
  const split = /-00001-of-(\d{5})\.gguf$/.exec(file);
  if (!split) return [file];
  return Array.from({ length: Number(split[1]) }, (_, index) => file.replace('-00001-of-', `-${String(index + 1).padStart(5, '0')}-of-`));
}

// Qwen4 keeps a large lookup table that reads from disk. The 4-bit builds fit 24 GB only with an
// 8-bit context cache; the larger ones go to bigger cards and keep it at full precision.
const modelFlags = file => !/qwen4/i.test(file) ? '' : ' --load-mode mmap --lazy-mode on -ot per_layer_token_embd=CPU'
  + (/Q[2-5]_/i.test(file) ? ' -ctk q8_0 -ctv q8_0' : '') + ' --temp 1.0 --top-p 0.95 --top-k 20 --min-p 0';
// Upstream CUDA crashes are still open, so a server that had started is started again if it exits.

// Each template rejects other levels outright, so the connection declares what its model offers.
const reasoningLevels = file => /qwen4/i.test(file) ? ['low', 'high', 'xhigh'] : /qwen3\.8/i.test(file) ? ['low', 'medium', 'xhigh'] : null;

/** The script that turns a fresh runtime into a model server. */
export function remoteSetupScript({ modelRepo, modelFile, contextLength }) {
  const release = `https://github.com/ggml-org/llama.cpp/releases/download/${LLAMA_RELEASE}`;
  return `set -e
# A second attempt on the same machine starts clean.
rm -f /content/ready
pkill -f /content/serve.sh 2>/dev/null || true
pkill -x llama-server 2>/dev/null || true
rm -rf /content/llama && mkdir -p /content/llama && cd /content/llama
for f in llama-${LLAMA_RELEASE}-bin-ubuntu-cuda-12.8-x64.tar.gz cudart-llama-${LLAMA_RELEASE}-bin-ubuntu-cuda-12.8-x64.tar.gz; do curl -fsSL ${release}/$f -o $f; tar xzf $f; rm $f; done
server=$(find /content/llama -name llama-server -type f | head -1)
# SSH sessions do not inherit the driver path, and without it llama.cpp silently uses the CPU.
dirs=$(find /content/llama -name '*.so*' -printf '%h\\n' | sort -u | paste -sd:):/usr/lib64-nvidia
# Hugging Face's own transfer is several times quicker than one connection per file.
mkdir -p /content/model
HF_XET_HIGH_PERFORMANCE=1 python3 -c "from huggingface_hub import snapshot_download as get; get('${modelRepo}', allow_patterns=[${modelParts(modelFile).map(part => `'${part}'`).join(', ')}], local_dir='/content/model')" || {
${modelParts(modelFile).map(part => `curl -fsSL --create-dirs 'https://huggingface.co/${modelRepo}/resolve/main/${part}' -o '/content/model/${part}'`).join('\n')}
}
test -s '/content/model/${modelFile}'
cat > /content/serve.sh <<'SERVE'
while true; do
  "$@"
  [ -f /content/ready ] || exit 1
  sleep 2
done
SERVE
LD_LIBRARY_PATH=$dirs nohup bash /content/serve.sh $server -m '/content/model/${modelFile}' --alias '${modelAlias(modelFile)}' -c ${contextLength} -ngl 99 --jinja -np 1${modelFlags(modelFile)} --metrics --host 127.0.0.1 --port ${REMOTE_PORT} > /content/server.log 2>&1 &
pid=$!
for i in $(seq 1 180); do
  curl -sf http://127.0.0.1:${REMOTE_PORT}/health >/dev/null && break
  kill -0 $pid 2>/dev/null || { tail -20 /content/server.log; exit 1; }
  sleep 2
done
curl -sf http://127.0.0.1:${REMOTE_PORT}/health >/dev/null || { tail -20 /content/server.log; exit 1; }
touch /content/ready
# The first computation on a fresh GPU takes minutes; spend them here, not on the first message.
curl -sf http://127.0.0.1:${REMOTE_PORT}/completion -H 'Content-Type: application/json' -d '{"prompt":"'"$(printf 'warm up %.0s' $(seq 2000))"'","n_predict":8,"cache_prompt":false}' >/dev/null || true
nvidia-smi --query-gpu=name,memory.total,memory.used --format=csv,noheader,nounits | head -1 | sed 's/^/BLACKICE_GPU,/'
`;
}

export function parseUsage(text) {
  const balance = /Current balance:\s*([\d.]+)/.exec(text), rate = /Usage rate:\s*([\d.]+)/.exec(text);
  const assignments = /Active assignments:\s*(\d+)/.exec(text);
  return balance ? { balance: Number(balance[1]), ratePerHour: rate ? Number(rate[1]) : null, ...(assignments ? { assignments: Number(assignments[1]) } : {}) } : null;
}

export function parseGpuLine(text) {
  const match = /^BLACKICE_GPU,\s*([^,]+),\s*(\d+),\s*(\d+)/m.exec(text);
  return match ? { name: match[1].trim(), vramMiB: Number(match[2]), usedMiB: Number(match[3]) } : null;
}

/** Why a running runtime should be released now, or null to keep it. */
export function stopReason({ balance, ratePerHour, reserveMinutes, idleMinutes, idleForMs, stopBeforeFree = true }) {
  // A paid runtime whose balance reaches zero falls under Colab's free-tier rules, and a
  // lower-tier GPU can carry on there without saying so. This switch is the person's choice.
  if (stopBeforeFree && Number.isFinite(balance) && Number.isFinite(ratePerHour) && balance <= ratePerHour * reserveMinutes / 60)
    return `Stopped with ${balance.toFixed(2)} compute units left.`;
  if (idleMinutes > 0 && idleForMs >= idleMinutes * 60000) return `Stopped after ${idleMinutes} minutes without a request.`;
  return null;
}

/** Format milliseconds concisely for live status and failure messages. */
export function formatDuration(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(total / 60), seconds = total % 60;
  if (!minutes) return `${seconds}s`;
  return seconds ? `${minutes}m ${seconds}s` : `${minutes}m`;
}

/** Distinguish permanent account/entitlement rejections from retryable capacity/busy errors. */
export function classifyAllocationFailure(message = '') {
  if (/backend rejected accelerator|quota or entitlement|not entitled|HTTP 400|400 Bad Request/i.test(message)) return 'entitlement';
  if (/too many assignments|HTTP 412|412 Precondition/i.test(message)) return 'limit';
  if (/HTTP 401|403 Forbidden|unauthorized|not signed in|authentication/i.test(message)) return 'auth';
  if (/HTTP 50[234]|50[234] Service Unavailable|ReadTimeout|timed out|unavailable|busy/i.test(message)) return 'capacity';
  return 'other';
}

const freePort = () => new Promise((resolve, reject) => {
  const server = createServer(); server.on('error', reject);
  server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
});

export class RemoteGpuManager {
  constructor({ dataDir, runtime, platform = process.platform, spawnImpl = spawn, fetchImpl = globalThis.fetch, onChange = () => {}, pollMs = 60000, tunnelRetryMs = 5000, retryMs = 60000, allocateTimeoutMs = ALLOCATE_TIMEOUT_MS, allocateAttemptTimeoutMs = ALLOCATE_ATTEMPT_TIMEOUT_MS, allocateRetryMs = ALLOCATE_RETRY_DELAY_MS } = {}) {
    this.tunnelRetryMs = tunnelRetryMs; this.retryMs = retryMs;
    this.allocateTimeoutMs = allocateTimeoutMs; this.allocateAttemptTimeoutMs = allocateAttemptTimeoutMs; this.allocateRetryMs = allocateRetryMs;
    this.retry = null; this.saving = Promise.resolve();
    this.root = path.join(dataDir, 'remote-gpu');
    this.runtime = runtime; this.platform = platform; this.spawnImpl = spawnImpl; this.fetch = fetchImpl; this.onChange = onChange; this.pollMs = pollMs;
    this.settings = { ...DEFAULT_SETTINGS };
    this.session = null; // name of the runtime this app created and has not confirmed stopped
    this.state = 'stopped'; this.detail = null; this.error = null; this.gpu = null; this.usage = null; this.signedIn = null; this.signIn = null;
    this.request = null;
    this.tunnel = null; this.operation = null; this.timer = null; this.usageAt = 0; this.termsDismissed = false;
    this.stopAt = null; this.paid = true; this.watcher = null; this.clock = null; this.closing = false;
    this.reconnecting = false; this.stopWanted = false; // a stop asked for and not yet confirmed
    this.ownModels = [];
  }

  // Every new runtime has a new host key. Git's ssh treats NUL as an ordinary file and then
  // refuses to forward when the key changes, so keep our own and clear it for each tunnel.
  get knownHosts() { return path.join(this.root, 'known_hosts'); }
  get binary() { return path.join(this.root, 'venv', this.platform === 'win32' ? 'Scripts/colab.exe' : 'bin/colab'); }
  get key() { return path.join(this.root, 'id_ed25519'); }

  async init() {
    try {
      const saved = JSON.parse(await readFile(path.join(this.root, 'state.json'), 'utf8'));
      this.settings = validateSettings(saved.settings || {});
      this.session = typeof saved.session === 'string' ? saved.session : null;
      this.termsDismissed = saved.termsDismissed === true;
      this.stopAt = Number.isFinite(saved.stopAt) ? saved.stopAt : null;
      this.stopWanted = saved.stopWanted === true;
      this.ownModels = Array.isArray(saved.ownModels) ? saved.ownModels : [];
      this.paid = saved.paid !== false; this.gpu = saved.gpu || null;
      // Versions before this setting always stopped an idle runtime without asking.
      if (saved.settings && !('stopOnClose' in saved.settings)) this.settings.idleMinutes = 0;
    } catch (cause) { if (cause.code !== 'ENOENT') this.error = 'Saved remote GPU settings could not be read; defaults are in use.'; }
    const due = this.stopAt && Date.now() >= this.stopAt;
    // Saving drops the previous token, which retires any stop-at helper left behind.
    if (this.session || this.stopAt) await this.save();
    if (!this.session) { this.stopAt = null; await this.disableProvider(); return this; }
    if (due || this.stopWanted || this.settings.stopOnClose) this.stop(due ? 'Stopped at your chosen time.' : 'Stopped the runtime left running when BLACKICE last closed.').catch(cause => { this.error = cause.message; });
    else { this.armStopAt(); this.reconnect(); }
    return this;
  }

  // One write at a time: timers and actions can ask together, and they share a temporary file.
  save() {
    const saved = this.saving.catch(() => {}).then(() => this.write());
    this.saving = saved;
    return saved;
  }

  async write() {
    await mkdir(this.root, { recursive: true });
    const file = path.join(this.root, 'state.json'), temporary = `${file}.tmp`;
    await writeFile(temporary, JSON.stringify({ settings: this.settings, session: this.session, termsDismissed: this.termsDismissed,
      stopAt: this.stopAt, stopWanted: this.stopWanted, ownModels: this.ownModels, paid: this.paid, gpu: this.gpu, watcher: this.watcher }, null, 2));
    await rename(temporary, file);
  }

  set(state, detail = null) { this.state = state; this.detail = detail; this.onChange(); }

  async installed() { try { await access(this.binary); return true; } catch { return false; } }

  /** The listed models, then the ones this person added. */
  models() {
    const sameFile = (a, b) => a.modelRepo === b.modelRepo && a.modelFile === b.modelFile;
    const formatContext = tokens => {
      if (!Number.isFinite(tokens) || tokens <= 0) return '';
      if (tokens >= 1000 && tokens % 1000 === 0) return `${tokens / 1000}k`;
      if (tokens % 1024 === 0) return `${tokens / 1024}k`;
      return `${tokens}`;
    };
    return [
      ...MODEL_PRESETS,
      ...this.ownModels.map(own => {
        const preset = MODEL_PRESETS.find(item => sameFile(item, own));
        const duplicateFile = Boolean(preset) || this.ownModels.filter(item => sameFile(item, own)).length > 1;
        const ctxLabel = formatContext(own.contextLength);
        let name = preset ? preset.name : modelAlias(own.modelFile);
        if (duplicateFile && ctxLabel) {
          if (preset && /(,\s*)\d+k context\)/i.test(preset.name)) name = preset.name.replace(/(,\s*)\d+k context\)/i, `$1${ctxLabel} context)`);
          else name = `${name} (${ctxLabel} context)`;
        }
        const id = duplicateFile ? `own:${own.modelRepo}/${own.modelFile}@${own.contextLength}` : `own:${own.modelRepo}/${own.modelFile}`;
        return { ...own, id, name, minVramGB: 0, tested: {}, own: true };
      }),
    ];
  }

  async addModel(input = {}) {
    const normalized = normalizeModelInput(input);
    const { modelRepo, modelFile, contextLength } = validateSettings(
      { modelRepo: normalized.modelRepo, modelFile: normalized.modelFile, contextLength: normalized.contextLength },
      this.settings
    );
    const sameExact = item => item.modelRepo === modelRepo && item.modelFile === modelFile && item.contextLength === contextLength;
    if (!MODEL_PRESETS.some(sameExact)) this.ownModels = [...this.ownModels.filter(item => !sameExact(item)), { modelRepo, modelFile, contextLength }];
    await this.save(); this.onChange();
    return this.status();
  }

  async removeModel(input = {}) {
    const normalized = normalizeModelInput(input);
    const { modelRepo, modelFile } = normalized;
    const contextLength = Number(normalized.contextLength);
    const sameFile = item => item.modelRepo === modelRepo && item.modelFile === modelFile;
    const sameExact = item => sameFile(item) && item.contextLength === contextLength;
    const match = Number.isSafeInteger(contextLength) && this.ownModels.some(sameExact) ? sameExact : sameFile;
    this.ownModels = this.ownModels.filter(item => !match(item));
    // A running model keeps its settings until it is stopped.
    if (!this.session && !this.operation && match(this.settings))
      Object.assign(this.settings, { modelRepo: DEFAULT_SETTINGS.modelRepo, modelFile: DEFAULT_SETTINGS.modelFile, contextLength: DEFAULT_SETTINGS.contextLength });
    await this.save(); this.onChange();
    return this.status();
  }

  /** Ask Colab again, and take up a runtime that could not be reached before. */
  async refresh() {
    if (await this.installed() && !this.operation && !this.signIn) await this.refreshUsage().catch(() => {});
    if (this.session && this.state === 'stopped' && !this.operation && !this.stopWanted) this.reconnect();
    this.onChange();
    return this.status();
  }

  /** What the model picker shows while no model is being served. */
  summary() {
    if (REMOTE_GPU_DEPRECATED && !this.session && this.state === 'stopped') return null;
    const list = this.models();
    const preset = list.find(item => item.modelRepo === this.settings.modelRepo && item.modelFile === this.settings.modelFile && item.contextLength === this.settings.contextLength)
      || list.find(item => item.modelRepo === this.settings.modelRepo && item.modelFile === this.settings.modelFile);
    return { label: REMOTE_GPU_LABEL, deprecated: REMOTE_GPU_DEPRECATED, model: preset?.name || modelAlias(this.settings.modelFile), gpu: this.settings.gpu, ...(this.session && this.state === 'stopped' ? { disconnected: true } : {}) };
  }

  async status({ refresh = false } = {}) {
    const installed = await this.installed();
    // Each check starts the CLI, so a status read reuses a recent answer.
    if (installed && refresh && !this.operation && !this.signIn && Date.now() - this.usageAt >= 60000) await this.refreshUsage().catch(() => {});
    return { host: 'colab', deprecated: REMOTE_GPU_DEPRECATED, deprecationNotice: REMOTE_GPU_DEPRECATION_NOTICE,
      installed, signedIn: this.signedIn, state: this.state, detail: this.detail, error: this.error,
      request: this.request ? { ...this.request } : null,
      settings: { ...this.settings }, gpus: GPU_CHOICES, models: this.models(), gpu: this.gpu, usage: this.usage,
      signInUrl: this.signIn?.url || null, termsDismissed: this.termsDismissed, stopAt: this.stopAt, session: Boolean(this.session), model: this.session ? modelAlias(this.settings.modelFile) : null };
  }

  async configure(input) {
    const next = validateSettings(input, this.settings);
    if ((this.session || this.operation) && Object.keys(next).some(key => next[key] !== this.settings[key] && !LIVE_SETTINGS.includes(key)))
      throw fail('Stop the remote GPU before changing its GPU or model.', 'REMOTE_GPU_BUSY', 409);
    this.settings = next; await this.save(); this.onChange();
    return this.status();
  }

  /** Spawn a program with no shell. Resolves with its output; a failure carries the tail of it. */
  run(command, args, { env, signal, timeoutMs = 120000 } = {}) {
    return new Promise((resolve, reject) => {
      const child = this.spawnImpl(command, args, { env: env || process.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], signal });
      let output = '', timedOut = false;
      const take = chunk => { output = (output + chunk).slice(-20000); };
      child.stdout?.on('data', take); child.stderr?.on('data', take);
      const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeoutMs);
      child.once('error', cause => { clearTimeout(timer); reject(cause.name === 'AbortError' ? fail('The remote GPU operation was stopped.', 'REMOTE_GPU_CANCELLED', 409) : fail(`${path.basename(command)} could not start: ${cause.message}`)); });
      child.once('close', code => { clearTimeout(timer);
        if (code === 0) resolve(output);
        else if (timedOut) reject(fail(`${path.basename(command)} timed out after ${formatDuration(timeoutMs)}.`, 'REMOTE_GPU_TIMEOUT', 504));
        else reject(fail(`${path.basename(command)} failed: ${output.trim().split(/\r?\n/).slice(-6).join(' ').slice(-900) || `exit ${code}`}`, 'REMOTE_GPU_COMMAND_FAILED', 502));
      });
    });
  }

  // The CLI keeps its files under the home folder; give it one that BLACKICE owns.
  colabEnv() {
    const home = path.join(this.root, 'home');
    return { ...process.env, HOME: home, USERPROFILE: home, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' };
  }
  async colab(args, options = {}) {
    if (!await this.installed()) throw fail('Install the Colab tool first.', 'REMOTE_GPU_NOT_INSTALLED', 409);
    await mkdir(path.join(this.root, 'home'), { recursive: true });
    return this.run(this.binary, args, { ...options, env: { ...this.colabEnv(), ...(options.env || {}) } });
  }

  /** One long operation at a time; callers return at once and read `status`. */
  begin(state, detail, work) {
    if (this.operation) throw fail('Another remote GPU operation is still running.', 'REMOTE_GPU_BUSY', 409);
    const controller = new AbortController();
    this.error = null; this.set(state, detail);
    const done = (async () => {
      try { await work(controller.signal); }
      catch (cause) { if (cause.code !== 'REMOTE_GPU_CANCELLED') this.error = cause.message; }
      finally { this.operation = null; this.request = null; if (this.state !== 'running') this.set('stopped'); else this.onChange(); }
    })();
    this.operation = { controller, done };
    return this.operation;
  }

  async install() {
    this.begin('installing', 'Installing Google’s Colab tool', async signal => {
      await mkdir(this.root, { recursive: true });
      const venv = path.join(this.root, 'venv');
      const python = await this.findPython(signal);
      await this.run(python.command, [...python.args, '-m', 'venv', venv], { signal, timeoutMs: 300000 });
      const interpreter = path.join(venv, this.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
      await this.run(interpreter, ['-m', 'pip', 'install', `google-colab-cli==${COLAB_CLI_VERSION}`], { signal, timeoutMs: 600000 });
    });
    return this.status();
  }

  async findPython(signal) {
    const candidates = this.platform === 'win32' ? [['py', ['-3']], ['python', []]] : [['python3', []], ['python', []]];
    for (const [command, args] of candidates) {
      try { await this.run(command, [...args, '-c', 'import sys, venv; sys.exit(0 if sys.version_info >= (3, 10) else 1)'], { signal, timeoutMs: 30000 }); return { command, args }; }
      catch (cause) { if (cause.code === 'REMOTE_GPU_CANCELLED') throw cause; }
    }
    throw fail('Python 3.10 or newer is needed for the Colab tool. Install it from python.org, then try again.', 'REMOTE_GPU_PYTHON_MISSING', 409);
  }

  /** Start Google's copy-and-paste sign-in and return the address to open. */
  async startSignIn() {
    if (!await this.installed()) throw fail('Install the Colab tool first.', 'REMOTE_GPU_NOT_INSTALLED', 409);
    if (this.operation) throw fail('Another remote GPU operation is still running.', 'REMOTE_GPU_BUSY', 409);
    this.cancelSignIn();
    await this.colab(['logout']).catch(() => {});
    const child = this.spawnImpl(this.binary, ['usage'], { env: this.colabEnv(), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const signIn = this.signIn = { child, url: null, output: '' };
    this.signedIn = false; this.error = null;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { child.kill(); reject(fail('Google’s sign-in address did not appear.', 'REMOTE_GPU_SIGN_IN_FAILED', 502)); }, 60000);
      const take = chunk => { signIn.output += chunk; const url = /https:\/\/accounts\.google\.com\/\S+/.exec(signIn.output); if (url) { signIn.url = url[0]; clearTimeout(timer); resolve(); } };
      child.stdout.on('data', take); child.stderr.on('data', take);
      signIn.closed = new Promise(done => child.once('close', code => { clearTimeout(timer); done(code); resolve(); }));
      child.once('error', cause => { clearTimeout(timer); reject(fail(`The Colab tool could not start: ${cause.message}`)); });
    });
    if (!signIn.url) throw fail(`Sign-in did not start: ${signIn.output.trim().slice(-500)}`, 'REMOTE_GPU_SIGN_IN_FAILED', 502);
    this.onChange();
    return { url: signIn.url };
  }

  async finishSignIn(code) {
    const signIn = this.signIn;
    if (!signIn) throw fail('Start the sign-in first.', 'REMOTE_GPU_SIGN_IN_FAILED', 409);
    if (typeof code !== 'string' || !/^\S{8,500}$/.test(code.trim())) throw fail('Paste the whole code Google showed.');
    signIn.child.stdin.end(`${code.trim()}\n`);
    const timer = setTimeout(() => signIn.child.kill(), 60000);
    await signIn.closed; clearTimeout(timer);
    this.signIn = null;
    const usage = parseUsage(signIn.output);
    this.signedIn = Boolean(usage); this.usage = usage; this.usageSeenAt = Date.now(); this.onChange();
    if (!usage) throw fail('Google did not accept that sign-in. Start again, use each code once, and tick every permission on the consent screen.', 'REMOTE_GPU_SIGN_IN_FAILED', 401);
    return this.status();
  }

  cancelSignIn() { this.signIn?.child.kill(); this.signIn = null; }

  async refreshUsage() {
    this.usageAt = Date.now();
    // Without a saved sign-in the CLI waits for a code; a closed input makes it exit instead.
    try { this.usage = parseUsage(await this.colab(['usage'], { timeoutMs: 60000 })); this.usageSeenAt = Date.now(); this.signedIn = Boolean(this.usage); }
    catch (cause) { this.signedIn = false; throw cause; }
    return this.usage;
  }

  /** The last balance read, less what the runtime has used since, so a usage check that keeps failing cannot hide a spent reserve. */
  projectedUsage() {
    const usage = this.usage;
    if (!usage || !this.usageSeenAt || !Number.isFinite(usage.balance) || !Number.isFinite(usage.ratePerHour)) return usage;
    return { ...usage, balance: Math.max(0, usage.balance - usage.ratePerHour * Math.max(0, Date.now() - this.usageSeenAt) / 3600000) };
  }

  sshArgs(session, { force = false } = {}) {
    const quote = value => `"${value}"`;
    return ['-o', `ProxyCommand=${quote(this.binary)} ssh --proxy-mode${force ? ' --force' : ''} -s ${session} -i ${quote(this.key)}`,
      '-o', 'StrictHostKeyChecking=no', '-o', `UserKnownHostsFile=${quote(this.knownHosts.replaceAll('\\', '/'))}`,
      '-o', 'ServerAliveInterval=30', '-o', 'ExitOnForwardFailure=yes', '-o', 'BatchMode=yes', '-i', this.key];
  }

  async ensureKey(signal) {
    try { await access(this.key); }
    catch { await mkdir(this.root, { recursive: true }); await this.run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'blackice', '-f', this.key], { signal }); }
  }

  async start({ acceptTerms = false, rememberTerms = false } = {}) {
    if (this.session) throw fail('A remote GPU is already running.', 'REMOTE_GPU_BUSY', 409);
    if (!await this.installed()) throw fail('Install the Colab tool first.', 'REMOTE_GPU_NOT_INSTALLED', 409);
    if (this.operation) throw fail('Another remote GPU operation is still running.', 'REMOTE_GPU_BUSY', 409);
    const settings = { ...this.settings };
    const usage = await this.refreshUsage().catch(() => null);
    if (!usage) throw fail('Colab did not answer. Check your connection, or sign in again.', 'REMOTE_GPU_SIGN_IN_REQUIRED', 401);
    // Nobody should break the terms by accident: without units the warning comes first,
    // until the person asks not to see it again.
    const paid = usage.balance > 0;
    if (!paid && !this.termsDismissed) {
      if (acceptTerms !== true) throw fail(FREE_ACCOUNT_RISK, 'REMOTE_GPU_TERMS_NOT_ACCEPTED', 409);
      if (rememberTerms) { this.termsDismissed = true; await this.save(); }
    }
    this.begin('starting', 'Preparing', async signal => {
      await this.ensureKey(signal);
      const session = `blackice-${Date.now().toString(36)}`, others = usage.assignments;
      // Recorded first, so a crash during creation still leads to a stop on next launch.
      this.session = session; await this.save();
      try {
        await this.allocate(session, settings.gpu, others, signal);
        if (signal.aborted) throw fail('The remote GPU operation was stopped.', 'REMOTE_GPU_CANCELLED', 409);
        this.set('starting', 'Setting up a new Colab machine; this is the slow part. The model downloads there, not to this computer');
        const script = Buffer.from(remoteSetupScript(settings)).toString('base64');
        const output = await this.setUp(session, script, signal);
        this.gpu = parseGpuLine(output); this.paid = paid; await this.save();
        this.set('starting', 'Opening the tunnel');
        const port = await this.openTunnel(session, signal);
        await this.enableProvider(port, settings);
        await this.refreshUsage().catch(() => {});
        this.watch(port);
        this.set('running');
      } catch (cause) { await this.release(); throw cause; }
    });
    return this.status();
  }

  /** Request a GPU runtime with an explicit retry budget so busy vs. entitlement failures are never blurred. */
  async allocate(session, gpu, others, signal) {
    const startedAt = Date.now(), deadline = startedAt + this.allocateTimeoutMs;
    const budget = formatDuration(this.allocateTimeoutMs);
    let attempt = 0, lastError = null, lastKind = 'other', timedOut = false;
    this.request = { gpu, startedAt, timeoutMs: this.allocateTimeoutMs, attempt: 1 };
    try {
      while (true) {
        attempt++;
        const remaining = deadline - Date.now();
        if (attempt > 1 && remaining <= 0) { timedOut = true; break; }
        this.request = { gpu, startedAt, timeoutMs: this.allocateTimeoutMs, attempt };
        const elapsed = formatDuration(Date.now() - startedAt);
        this.set('starting', `Requesting the ${gpu} — trying for ${elapsed} out of ${budget}${attempt > 1 ? ` (attempt ${attempt})` : ''}`);
        const attemptTimeout = Math.max(1000, Math.min(this.allocateAttemptTimeoutMs, Math.max(remaining, 1000)));
        try {
          await this.colab(['new', '-s', session, '--gpu', gpu], {
            signal,
            timeoutMs: attemptTimeout,
            env: { COLAB_CLI_ASSIGN_RETRIES: '0' },
          });
          return;
        } catch (error) {
          if (signal.aborted || error.code === 'REMOTE_GPU_CANCELLED') throw fail('The remote GPU operation was stopped.', 'REMOTE_GPU_CANCELLED', 409);
          lastError = error;
          lastKind = classifyAllocationFailure(error.message);
          if (lastKind !== 'capacity') break;
          const leftMs = deadline - Date.now();
          if (leftMs <= 0) { timedOut = true; break; }
          const delay = Math.min(this.allocateRetryMs * Math.min(2 ** (attempt - 1), 4), leftMs);
          if (delay <= 0) { timedOut = true; break; }
          await wait(delay, signal);
        }
      }
    } finally {
      this.request = null;
    }
    const elapsed = formatDuration(Date.now() - startedAt);
    const left = await this.stopLeftover(session);
    const now = await this.refreshUsage().catch(() => null);
    const stray = now?.assignments > others ? ' Colab may have started a machine anyway: check Runtime → Manage sessions at colab.research.google.com.' : '';
    const unitNote = !stray ? (left ? ' A machine Colab had started anyway was stopped.' : ' No units were used.') : '';
    if (lastKind === 'entitlement') {
      throw fail(`Your Colab account is not entitled to ${gpu}. Choose another GPU (for example A100, L4, or T4).${stray}${unitNote}`, 'REMOTE_GPU_NOT_ENTITLED', 403);
    }
    if (lastKind === 'limit') {
      throw fail(`Colab refused the ${gpu} because this account already has too many active runtimes. Stop one at colab.research.google.com and try again.${stray}${unitNote}`, 'REMOTE_GPU_LIMIT', 409);
    }
    if (lastKind === 'auth') {
      throw fail(`Colab rejected the sign-in while requesting the ${gpu}. Sign in again and retry.${stray}${unitNote}`, 'REMOTE_GPU_SIGN_IN_REQUIRED', 401);
    }
    if (lastKind === 'capacity' || timedOut) {
      const tries = attempt === 1 ? '1 attempt' : `${attempt} attempts`;
      throw fail(`Tried for ${elapsed} out of ${budget} (${tries}) — Colab had no free ${gpu} available. Try again later or choose another GPU.${stray}${unitNote}`, 'REMOTE_GPU_UNAVAILABLE', 502);
    }
    throw fail(`Colab did not provide the ${gpu} after ${elapsed}.${stray} ${lastError?.message || 'Unknown error.'}`, 'REMOTE_GPU_UNAVAILABLE', 502);
  }

  // Colab has answered "busy" and still left a machine assigned under this name, so look for it
  // a moment later and stop it. Returns whether one was found and ended.
  async stopLeftover(session) {
    await new Promise(resolve => setTimeout(resolve, this.tunnelRetryMs));
    const listed = await this.colab(['sessions'], { timeoutMs: 60000 }).catch(() => '');
    if (!listed.includes(session)) return false;
    return this.colab(['stop', '-s', session], { timeoutMs: 120000 }).then(() => true, () => false);
  }

  // The connection to a new machine sometimes drops mid-download; one more try keeps the machine.
  async setUp(session, script, signal) {
    const attempt = (...force) => this.colab(['ssh', ...force, '-s', session, '-i', this.key, '--', `echo ${script} | base64 -d | bash`], { signal, timeoutMs: 1800000 });
    try { return await attempt(); }
    catch (cause) {
      if (signal.aborted || !/connection (?:closed|reset|lost|refused|timed out)|websocket|broken pipe|429|502|503/i.test(cause.message)) throw cause;
      this.set('starting', 'The connection dropped during setup; trying once more');
      await wait(this.tunnelRetryMs, signal);
      // The dropped connection can still be attached, and Colab refuses a second one without --force.
      return attempt('--force');
    }
  }

  /** True only when Colab itself says the runtime is gone. Signed out or offline, its list is
   * empty or missing, which proves nothing. */
  async ended(session) {
    if (!await this.refreshUsage().catch(() => null)) return false;
    const listed = await this.colab(['sessions'], { timeoutMs: 60000 }).catch(() => null);
    return listed !== null && !listed.includes(session);
  }

  async forget() {
    this.session = null; this.gpu = null; this.stopAt = null; this.stopWanted = false;
    clearInterval(this.clock); this.clock = null; clearTimeout(this.retry);
    await this.save();
  }

  /** Take up a runtime that was left running, or forget one that has ended. */
  reconnect() {
    clearTimeout(this.retry);
    this.begin('starting', 'Reconnecting to your running GPU', async signal => {
      this.reconnecting = true;
      const gone = async () => {
        await this.disableProvider().catch(() => {});
        await this.forget();
        this.error = 'Colab had already ended the runtime.';
      };
      try {
        if (await this.ended(this.session)) return await gone();
        const port = await this.openTunnel(this.session, signal);
        await this.enableProvider(port, this.settings);
        await this.refreshUsage().catch(() => {});
        this.watch(port);
        this.set('running');
      } catch (cause) {
        if (signal.aborted) throw cause;
        await this.disableProvider().catch(() => {});
        if (await this.ended(this.session)) return await gone();
        // Often just a network that is not back yet, so keep trying while the app is open.
        // The unit reserve still applies while the runtime cannot be reached, so a billed machine nobody can use is ended.
        this.retry = setTimeout(async () => {
          if (!this.session || this.operation || this.closing || this.stopWanted) return;
          await this.refreshUsage().catch(() => {});
          const reason = stopReason({ ...(this.paid ? this.projectedUsage() : {}), ...this.settings, idleForMs: 0 });
          if (reason) { await this.stop(`${reason} It could not be reached.`).catch(error => { this.error = error.message; }); return; }
          this.reconnect();
        }, this.retryMs);
        this.retry.unref?.();
        throw fail(`Your runtime may still be running and using units, but BLACKICE could not reconnect. It will keep trying; press Stop to end it. ${cause.message}`, 'REMOTE_GPU_TUNNEL_FAILED', 502);
      } finally { this.reconnecting = false; }
    });
  }

  /** A time on this computer's clock, the next time it comes round; empty cancels. */
  async setStopAt(time) {
    if (!time) this.stopAt = null;
    else {
      const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
      if (!match) throw fail('Enter a time such as 23:30.');
      const at = new Date(); at.setHours(Number(match[1]), Number(match[2]), 0, 0);
      if (at.getTime() <= Date.now()) at.setDate(at.getDate() + 1);
      this.stopAt = at.getTime();
    }
    await this.save(); this.armStopAt(); this.onChange();
    return this.status();
  }

  armStopAt() {
    clearInterval(this.clock); this.clock = null;
    if (!this.stopAt) return;
    // Compared with the wall clock, so it still fires after the computer has slept.
    this.clock = setInterval(() => {
      if (!this.stopAt || Date.now() < this.stopAt) return;
      clearInterval(this.clock); this.clock = null; this.stopAt = null;
      this.stop('Stopped at your chosen time.').catch(cause => { this.error = cause.message; });
    }, Math.min(this.pollMs, 10000));
    this.clock.unref?.();
  }

  // Colab allows one SSH connection to a runtime and can still be holding the setup's when the
  // tunnel arrives. A failed attempt is retried, taking the connection over, before giving up.
  async openTunnel(session, signal) {
    await rm(this.knownHosts, { force: true });
    let failure = '';
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt) await wait(this.tunnelRetryMs, signal);
      const port = await freePort();
      const child = this.spawnImpl('ssh', ['-N', ...this.sshArgs(session, { force: attempt > 0 }), '-L', `127.0.0.1:${port}:127.0.0.1:${REMOTE_PORT}`, 'root@colab'],
        { env: this.colabEnv(), windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
      let output = '', exited = false;
      child.stderr?.on('data', chunk => { output = (output + chunk).slice(-2000); });
      child.once('error', cause => { exited = true; output = cause.message; });
      child.once('close', () => {
        exited = true;
        if (this.tunnel?.child !== child) return;
        this.tunnel = null; clearInterval(this.timer);
        if (!this.closing && !this.operation) this.reconnect();
      });
      for (let check = 0; check < 60 && !exited; check++) {
        try { if ((await this.fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(3000) })).ok && !exited) { this.tunnel = { child, port }; return port; } }
        catch { /* The tunnel is not accepting yet. */ }
        await wait(1000, signal);
      }
      child.kill();
      failure = output.trim().slice(-500);
    }
    throw fail(`The tunnel to the runtime did not open. ${failure}`, 'REMOTE_GPU_TUNNEL_FAILED', 502);
  }

  watch(port) {
    clearInterval(this.timer);
    let lastTokens = null, lastActive = Date.now(), silent = 0;
    this.timer = setInterval(async () => {
      if (this.state !== 'running') return;
      try {
        const text = await (await this.fetch(`http://127.0.0.1:${port}/metrics`, { signal: AbortSignal.timeout(10000) })).text();
        const total = [...text.matchAll(/^llamacpp:(?:prompt_tokens_total|tokens_predicted_total|requests_processing)\s+([\d.]+)/gm)].reduce((sum, match) => sum + Number(match[1]), 0);
        if (total !== lastTokens || /^llamacpp:requests_processing\s+[1-9]/m.test(text)) { lastTokens = total; lastActive = Date.now(); }
        silent = 0;
      } catch { /* An unanswered check is not proof of idleness. */ lastActive = Date.now(); silent++; }
      // A server that stays silent is not running as far as anyone can use it.
      if (silent >= 3 && !this.operation) {
        clearInterval(this.timer);
        const tunnel = this.tunnel; this.tunnel = null; tunnel?.child.kill();
        return this.reconnect();
      }
      await this.refreshUsage().catch(() => {});
      // The unit reserve protects a paid runtime; a free one has no balance to watch.
      const reason = stopReason({ ...(this.paid ? this.projectedUsage() : {}), ...this.settings, idleForMs: Date.now() - lastActive });
      if (reason) await this.stop(reason).catch(cause => { this.error = cause.message; });
      else this.onChange();
    }, this.pollMs);
    this.timer.unref?.();
  }

  async enableProvider(port, settings) {
    const model = modelAlias(settings.modelFile), efforts = reasoningLevels(settings.modelFile);
    await this.runtime.saveProvider({ id: REMOTE_GPU_PROVIDER_ID, type: 'compatible', name: REMOTE_GPU_LABEL, enabled: true,
      baseUrl: `http://127.0.0.1:${port}/v1`, models: [{ id: model, contextWindowTokens: settings.contextLength, contextWindowSource: 'provider-reported',
        ...(efforts ? { supportedReasoningEfforts: efforts, defaultReasoningEffort: /qwen4/i.test(settings.modelFile) ? 'high' : 'low' } : {}) }] },
    { preserveDefault: true });
  }

  async disableProvider() {
    if (!this.runtime?.listProviders?.().some(item => item.id === REMOTE_GPU_PROVIDER_ID && item.enabled !== false)) return;
    await this.runtime.saveProvider({ id: REMOTE_GPU_PROVIDER_ID, enabled: false }, { preserveDefault: true });
  }

  /** Close the tunnel and stop the runtime. The session is forgotten only once the host confirms. */
  async release() {
    clearInterval(this.timer); this.timer = null; clearTimeout(this.retry);
    const tunnel = this.tunnel; this.tunnel = null; tunnel?.child.kill();
    await this.disableProvider().catch(cause => { this.error = cause.message; });
    if (!this.session) return;
    this.stopWanted = true; await this.save();
    try { await this.colab(['stop', '-s', this.session], { timeoutMs: 120000 }); }
    catch (cause) {
      if (!await this.ended(this.session))
        throw fail(`The Colab runtime may still be running and using units. Stop it at colab.research.google.com, or press Stop again. ${cause.message}`, 'REMOTE_GPU_STOP_FAILED', 502);
    }
    await this.forget();
  }

  async stop(note = null) {
    const running = this.operation;
    if (running) { running.controller.abort(); this.set('stopping', 'Stopping the pending GPU request'); await running.done; }
    clearTimeout(this.retry);
    if (!this.session) { await this.disableProvider(); this.set('stopped', note); return this.status(); }
    this.set('stopping', 'Stopping the runtime');
    try { await this.release(); this.set('stopped', note); }
    catch (cause) { this.error = cause.message; this.set('stopped'); throw cause; }
    await this.refreshUsage().catch(() => {});
    return this.status();
  }

  /** A finished runtime is stopped or left running as the person chose, connected or not; a half-built one never stays. */
  async close() {
    this.closing = true;
    this.cancelSignIn();
    const halfBuilt = this.operation && !this.reconnecting;
    const keep = this.session && !this.settings.stopOnClose && !this.stopWanted && !halfBuilt;
    if (!keep) return void await this.stop();
    const running = this.operation;
    if (running) { running.controller.abort(); await running.done; }
    clearInterval(this.timer); clearInterval(this.clock); clearTimeout(this.retry); this.timer = this.clock = null;
    const tunnel = this.tunnel; this.tunnel = null; tunnel?.child.kill();
    await this.disableProvider();
    if (this.stopAt) await this.watchStopAt();
    this.set('stopped');
  }

  async watchStopAt() {
    this.watcher = `${Date.now().toString(36)}-${process.pid}`; await this.save();
    const child = this.spawnImpl(process.execPath, [STOP_AT_SCRIPT, path.join(this.root, 'state.json'), this.binary, this.watcher],
      { env: { ...this.colabEnv(), ELECTRON_RUN_AS_NODE: '1' }, detached: true, windowsHide: true, stdio: 'ignore' });
    child.on?.('error', () => {}); child.unref?.();
  }
}

/** Sign-in, spending and local tools belong to the person at this computer. */
export async function remoteGpuHTTP({ manager, pathname, method, remote = false, value } = {}) {
  const action = pathname === '/api/remote-gpu' ? '' : pathname.startsWith('/api/remote-gpu/') ? pathname.slice('/api/remote-gpu/'.length) : null;
  if (action === null || !['', 'settings', 'install', 'sign-in', 'sign-in-code', 'start', 'stop', 'stop-at', 'refresh', 'add-model', 'remove-model'].includes(action)) return null;
  if (remote) return { status: 403, body: { error: 'The remote GPU is managed only from the local BLACKICE app.', code: 'REMOTE_GPU_LOCAL_SESSION_REQUIRED' } };
  try {
    if (!action) return method === 'GET' ? { status: 200, body: await manager.status({ refresh: true }) } : { status: 405, body: { error: 'Use GET to read the remote GPU status.' } };
    if (method !== 'POST') return { status: 405, body: { error: 'Use POST for remote GPU actions.' } };
    if (REMOTE_GPU_DEPRECATED && !['stop', 'stop-at'].includes(action)) {
      return { status: 410, body: { error: REMOTE_GPU_DEPRECATION_NOTICE, code: 'REMOTE_GPU_DEPRECATED' } };
    }
    const body = action === 'settings' ? await manager.configure(value || {})
      : action === 'refresh' ? await manager.refresh()
      : action === 'add-model' ? await manager.addModel(value || {})
      : action === 'remove-model' ? await manager.removeModel(value || {})
      : action === 'stop-at' ? await manager.setStopAt(value?.time)
      : action === 'install' ? await manager.install()
      : action === 'sign-in' ? await manager.startSignIn()
      : action === 'sign-in-code' ? await manager.finishSignIn(value?.code)
      : action === 'start' ? await manager.start({ acceptTerms: value?.acceptTerms === true, rememberTerms: value?.rememberTerms === true })
      : await manager.stop();
    return { status: 200, body };
  } catch (cause) {
    return { status: Number.isInteger(cause.status) && cause.status >= 400 && cause.status <= 599 ? cause.status : 500,
      body: { error: String(cause.message || 'The remote GPU operation failed.').slice(0, 1800), code: cause.code || 'REMOTE_GPU_ERROR' } };
  }
}
