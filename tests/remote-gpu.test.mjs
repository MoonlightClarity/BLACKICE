import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { access, mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { RemoteGpuManager, remoteGpuHTTP, validateSettings, remoteSetupScript, parseUsage, parseGpuLine, stopReason, formatDuration, classifyAllocationFailure } from '../lib/remote-gpu.mjs';

test('settings accept listed GPUs and refuse shell text in model names', () => {
  assert.equal(validateSettings({ gpu: 'A100' }).gpu, 'A100');
  for (const bad of [{ gpu: 'K80' }, { modelRepo: "a/b'; rm -rf /" }, { modelFile: '../x.gguf' }, { modelFile: 'x.gguf$(id)' },
    { modelFile: 'x-00002-of-00002.gguf' }, { contextLength: 10 }, { unknown: 1 }])
    assert.throws(() => validateSettings(bad), undefined, JSON.stringify(bad));
});

test('the runtime script uses the GPU driver path and a port Colab leaves free', () => {
  const script = remoteSetupScript(validateSettings());
  assert.match(script, /\/usr\/lib64-nvidia/);
  assert.match(script, /--port 8091/);
  // The default is 6-bit at 272k, fetched in both halves, with a full-precision context cache.
  assert.match(script, /--alias 'qwen4-35b-a3b-abliterated-ud-q6_k_xl' -c 278528/);
  assert.match(script, /allow_patterns=\['[^']*00001-of-00002\.gguf', '[^']*00002-of-00002\.gguf'\]/);
  assert.match(script, /-m '\/content\/model\/UD-Q6_K_XL\/[^']*00001-of-00002\.gguf'/);
  assert.match(script, /--temp 1\.0 --top-p 0\.95 --top-k 20 --min-p 0/);
  assert.match(script, /-ot per_layer_token_embd=CPU/);
  assert.doesNotMatch(script, /-ctk/);
  // The 4-bit build needs an 8-bit context cache to fit 24 GB.
  const four = remoteSetupScript(validateSettings({ modelFile: 'UD-IQ4_XS/Qwen4-35B-A3B-abliterated-UD-IQ4_XS-00001-of-00002.gguf', contextLength: 65536 }));
  assert.match(four, /-ctk q8_0 -ctv q8_0/);
  const small = remoteSetupScript(validateSettings({ modelRepo: 'unsloth/Qwen3.5-9B-GGUF', modelFile: 'Qwen3.5-9B-Q4_K_M.gguf' }));
  assert.doesNotMatch(small, /per_layer_token_embd/);
  assert.ok(script.indexOf('/completion') > script.indexOf('/health'), 'the GPU is warmed up once the server answers');
});

test('usage, GPU and automatic stop readings', () => {
  assert.deepEqual(parseUsage('Current balance: 199.76 compute units\nUsage rate: 1.32/hr\n'), { balance: 199.76, ratePerHour: 1.32 });
  assert.equal(parseUsage('Enter the authorization code:'), null);
  assert.deepEqual(parseGpuLine('noise\nBLACKICE_GPU,Tesla T4, 15360, 6349\n'), { name: 'Tesla T4', vramMiB: 15360, usedMiB: 6349 });
  const base = { ratePerHour: 1.32, reserveMinutes: 10, idleMinutes: 30, idleForMs: 0 };
  assert.equal(stopReason({ ...base, balance: 5 }), null);
  assert.match(stopReason({ ...base, balance: 0.2 }), /compute units left/);
  assert.match(stopReason({ ...base, balance: 5, idleForMs: 30 * 60000 }), /without a request/);
  assert.equal(stopReason({ ...base, idleMinutes: 0, idleForMs: 1e9 }), null);
  assert.equal(stopReason({ ...base, balance: 0, stopBeforeFree: false }), null);
});

async function fixture(t, { respond } = {}) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'relay-remote-gpu-'));
  const calls = [], providers = new Map();
  let listed = '';
  const manager = new RemoteGpuManager({ dataDir, platform: 'linux', fetchImpl: async () => ({ ok: true, text: async () => '' }),
    allocateTimeoutMs: 40, allocateRetryMs: 2,
    runtime: { listProviders: () => [...providers.values()], saveProvider: async value => { providers.set(value.id, { ...providers.get(value.id), ...value }); } },
    spawnImpl(command, args, options) {
      const child = new EventEmitter();
      child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
      child.kill = () => setImmediate(() => child.emit('close', 1));
      calls.push([path.basename(command), ...args]);
      if (args[0] === 'new') listed = `[${args[2]}] T4`;
      if (args[0] === 'stop') listed = '';
      if (command !== 'ssh') setImmediate(() => {
        const reply = respond?.(args, calls, options) ?? (args[0] === 'usage' ? 'Current balance: 200.00 compute units\nUsage rate: 0.00/hr\n'
          : args[0] === 'ssh' ? 'BLACKICE_GPU,Tesla T4, 15360, 6349\n' : args[0] === 'sessions' ? listed : '');
        const failed = reply instanceof Error;
        child.stdout.write(failed ? reply.message : reply);
        setImmediate(() => child.emit('close', failed ? 1 : 0));
      });
      return child;
    } });
  await mkdir(path.dirname(manager.binary), { recursive: true });
  await writeFile(manager.binary, ''); await writeFile(manager.key, '');
  t.after(async () => { await manager.close().catch(() => {}); await rm(dataDir, { recursive: true, force: true }); });
  return { manager, calls, providers, dataDir };
}

test('start registers a connection and stop releases the runtime and disables it', async t => {
  const f = await fixture(t);
  await f.manager.start(); await f.manager.operation?.done;
  assert.equal(f.manager.error, null);
  assert.equal(f.manager.state, 'running');
  assert.equal(f.manager.gpu.vramMiB, 15360);
  const provider = f.providers.get('remote_gpu');
  assert.equal(provider.enabled, true);
  assert.match(provider.baseUrl, /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
  assert.equal(f.calls.find(call => call[1] === 'new').at(-1), 'A100');
  await assert.rejects(f.manager.configure({ gpu: 'T4' }), /Stop the remote GPU/);
  await f.manager.stop();
  assert.equal(f.manager.state, 'stopped');
  assert.equal(f.providers.get('remote_gpu').enabled, false);
  assert.ok(f.calls.some(call => call[1] === 'stop'));
  assert.equal(JSON.parse(await readFile(path.join(f.dataDir, 'remote-gpu', 'state.json'), 'utf8')).session, null);
});

test('a failed setup stops the runtime it created', async t => {
  const f = await fixture(t, { respond: args => args[0] === 'ssh' ? new Error('curl: (22) 404') : undefined });
  await f.manager.start(); await f.manager.operation?.done;
  assert.equal(f.manager.state, 'stopped');
  assert.match(f.manager.error, /404/);
  assert.ok(f.calls.some(call => call[1] === 'stop'));
  assert.equal(f.manager.session, null);
});

test('an account without units is warned until it asks not to be', async t => {
  const f = await fixture(t, { respond: args => args[0] === 'usage' ? 'Current balance: 0.00 compute units\nUsage rate: 0.00/hr\n' : undefined });
  await assert.rejects(f.manager.start(), /breaks Colab/);
  assert.ok(!f.calls.some(call => call[1] === 'new'));
  await f.manager.start({ acceptTerms: true }); await f.manager.operation?.done;
  assert.equal(f.manager.state, 'running');
  await f.manager.stop();
  // Dismiss continues once; the next start warns again.
  await assert.rejects(f.manager.start(), /breaks Colab/);
  await f.manager.start({ acceptTerms: true, rememberTerms: true }); await f.manager.operation?.done;
  await f.manager.stop();
  await f.manager.start(); await f.manager.operation?.done;
  assert.equal(f.manager.state, 'running');
});

test('a runtime that could not be confirmed stopped is remembered', async t => {
  let session;
  const f = await fixture(t, { respond: args => {
    if (args[0] === 'new') session = args[2];
    if (args[0] === 'stop') return new Error('network down');
    if (args[0] === 'sessions') return `[${session}] T4`;
    return undefined;
  } });
  await f.manager.start(); await f.manager.operation?.done;
  await assert.rejects(f.manager.stop(), /may still be running/);
  assert.equal(f.manager.session, session);
});

test('a remote session cannot manage the GPU', async () => {
  const result = await remoteGpuHTTP({ manager: {}, pathname: '/api/remote-gpu/start', method: 'POST', remote: true });
  assert.equal(result.status, 403);
  assert.equal(await remoteGpuHTTP({ manager: {}, pathname: '/api/other', method: 'GET' }), null);
});

// A layout class such as next-stack sets display, which otherwise reveals a closed dialog.
test('a closed dialog stays hidden whatever layout classes it carries', async () => {
  const css = await (await import('node:fs/promises')).readFile(new URL('../public/next/base.css', import.meta.url), 'utf8');
  assert.match(css, /dialog:not\(\[open\]\)\{display:none!important\}/);
});

test('the tunnel never carries an old runtime host key into a new session', async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'relay-gpu-hosts-'));
  const manager = new RemoteGpuManager({ dataDir, platform: 'win32', fetchImpl: async () => ({ ok: true }),
    spawnImpl: () => Object.assign(new EventEmitter(), { stderr: new EventEmitter(), kill() {} }) });
  await mkdir(manager.root, { recursive: true });
  await writeFile(manager.knownHosts, 'colab ssh-ed25519 old-key\n');
  await manager.openTunnel('next-session');
  await assert.rejects(access(manager.knownHosts), 'the old key is gone');
  const option = manager.sshArgs('next-session').find(arg => arg.startsWith('UserKnownHostsFile='));
  assert.equal(option, `UserKnownHostsFile="${manager.knownHosts.replaceAll('\\', '/')}"`);
  await rm(dataDir, { recursive: true, force: true });
});

test('a tunnel refused because the setup connection is still held is retried, taking it over', async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'relay-gpu-tunnel-'));
  const commands = [];
  const manager = new RemoteGpuManager({ dataDir, platform: 'linux', tunnelRetryMs: 1,
    fetchImpl: async () => { await new Promise(resolve => setImmediate(resolve)); if (commands.length < 2) throw new Error('refused'); return { ok: true }; },
    spawnImpl: (command, args) => {
      const child = Object.assign(new EventEmitter(), { stderr: new EventEmitter(), kill() {} });
      commands.push(args.join(' '));
      if (commands.length === 1) queueMicrotask(() => { child.stderr.emit('data', 'Already-active SSH session (HTTP 429)'); child.emit('close'); });
      return child;
    } });
  await mkdir(manager.root, { recursive: true });
  await manager.openTunnel('session');
  assert.equal(commands.length, 2);
  assert.doesNotMatch(commands[0], /--force/);
  assert.match(commands[1], /--proxy-mode --force -s session/);
  await rm(dataDir, { recursive: true, force: true });
});

test('a runtime keeps running after BLACKICE closes, is picked up again, and Stop ends it', async t => {
  const f = await fixture(t);
  await f.manager.start(); await f.manager.operation?.done;
  const session = f.manager.session;
  await f.manager.setStopAt('23:30');
  assert.ok(f.manager.stopAt > Date.now() && f.manager.stopAt - Date.now() <= 86400000);
  await f.manager.close();
  assert.ok(!f.calls.some(call => call[1] === 'stop'), 'closing does not stop it');
  assert.equal(f.providers.get('remote_gpu').enabled, false);
  assert.ok(f.calls.some(call => call.some(part => String(part).endsWith('remote-gpu-stop-at.mjs'))), 'the chosen time still applies');
  const next = new f.manager.constructor({ dataDir: f.dataDir, platform: 'linux', fetchImpl: f.manager.fetch, runtime: f.manager.runtime, spawnImpl: f.manager.spawnImpl });
  await next.init(); await next.operation?.done;
  assert.equal(next.state, 'running');
  assert.equal(next.session, session);
  assert.equal(next.gpu.vramMiB, 15360);
  await next.configure({ idleMinutes: 45 });
  await assert.rejects(next.configure({ gpu: 'T4' }), /Stop the remote GPU/);
  await next.stop();
  assert.equal(next.session, null); assert.equal(next.stopAt, null);
});

test('closing stops the runtime when that is turned on, and a stop time is honored', async t => {
  const f = await fixture(t);
  await f.manager.configure({ stopOnClose: true });
  await f.manager.start(); await f.manager.operation?.done;
  await f.manager.close();
  assert.ok(f.calls.some(call => call[1] === 'stop'));
  assert.equal(f.manager.session, null);
  await f.manager.start(); await f.manager.operation?.done;
  f.manager.pollMs = 5; await f.manager.setStopAt('12:00'); f.manager.stopAt = Date.now(); f.manager.armStopAt();
  for (let i = 0; i < 200 && f.manager.session; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(f.manager.session, null);
  await assert.rejects(f.manager.setStopAt('25:00'), /23:30/);
});

test('closing after a reconnect that failed leaves the runtime running, unless Stop was pressed', async t => {
  let session, online = true;
  const f = await fixture(t, { respond: args => {
    if (args[0] === 'new') session = args[2];
    if (!online && args[0] === 'sessions') return new Error('network down');
    if (!online && args[0] === 'stop') return new Error('network down');
    return undefined;
  } });
  await f.manager.start(); await f.manager.operation?.done;
  await f.manager.close();
  const answer = f.manager.fetch;
  const next = new f.manager.constructor({ dataDir: f.dataDir, platform: 'linux', runtime: f.manager.runtime, spawnImpl: f.manager.spawnImpl,
    fetchImpl: async () => { throw new Error('offline'); } });
  next.tunnelRetryMs = 1; online = false;
  next.openTunnel = async () => { throw new Error('offline'); };
  await next.init(); await next.operation?.done;
  assert.match(next.error, /could not reconnect/);
  await next.close();
  assert.ok(!f.calls.some(call => call[1] === 'stop'), 'closing must not stop it');
  assert.equal(next.session, session);
  // A Stop that could not be confirmed is retried rather than forgotten.
  await assert.rejects(next.stop(), /may still be running/);
  online = true;
  const last = new f.manager.constructor({ dataDir: f.dataDir, platform: 'linux', runtime: f.manager.runtime, spawnImpl: f.manager.spawnImpl, fetchImpl: answer });
  await last.init();
  for (let i = 0; i < 200 && last.session; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(last.session, null);
});

test('a person can add their own model, keep it, and remove it', async t => {
  const f = await fixture(t);
  const mine = { modelRepo: 'someone/Model-GGUF', modelFile: 'Model-Q4_K_M.gguf', contextLength: 32768 };
  const added = await f.manager.addModel(mine);
  assert.equal(added.models.filter(item => item.own).length, 1);
  await f.manager.addModel(mine);
  await f.manager.configure(mine);
  const next = new f.manager.constructor({ dataDir: f.dataDir, platform: 'linux', runtime: f.manager.runtime, spawnImpl: f.manager.spawnImpl });
  await next.init();
  assert.equal(next.models().filter(item => item.own).length, 1, 'added once and remembered');
  assert.equal(next.summary(), null, 'deprecated stopped runtime is hidden from picker summary');
  const removed = await next.removeModel(mine);
  assert.ok(!removed.models.some(item => item.own));
  assert.notEqual(removed.settings.modelRepo, mine.modelRepo);
  await assert.rejects(next.addModel({ ...mine, modelFile: 'x.gguf; rm -rf /' }), /gguf/);
  assert.equal((await next.refresh()).signedIn, true);
});

test('adding a built-in preset with a different context length creates a distinct custom entry', async t => {
  const f = await fixture(t);
  const customCtx = {
    modelRepo: 'SC117/Qwen4-35B-A3B-abliterated-UD-GGUF',
    modelFile: 'UD-IQ4_XS/Qwen4-35B-A3B-abliterated-UD-IQ4_XS-00001-of-00002.gguf',
    contextLength: 128000,
  };
  const added = await f.manager.addModel(customCtx);
  const own = added.models.filter(item => item.own);
  assert.equal(own.length, 1);
  assert.equal(own[0].contextLength, 128000);
  assert.match(own[0].name, /128k context/);
  await f.manager.configure(customCtx);
  assert.equal(f.manager.settings.contextLength, 128000);
  const removed = await f.manager.removeModel(customCtx);
  assert.equal(removed.models.filter(item => item.own).length, 0);
});

const until = async done => { for (let i = 0; i < 400 && !done(); i++) await new Promise(resolve => setTimeout(resolve, 5)); };

test('Stop while Colab is still allocating aborts immediately and unlocks GPU switching', async t => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'relay-remote-gpu-abort-'));
  const calls = [], providers = new Map();
  const manager = new RemoteGpuManager({ dataDir, platform: 'linux', fetchImpl: async () => ({ ok: true, text: async () => '' }),
    runtime: { listProviders: () => [...providers.values()], saveProvider: async value => { providers.set(value.id, { ...providers.get(value.id), ...value }); } },
    spawnImpl(command, args, options = {}) {
      const child = new EventEmitter();
      child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
      child.kill = () => setImmediate(() => child.emit('close', 1));
      calls.push([path.basename(command), ...args]);
      if (args[0] === 'new') {
        // Simulate a hung Colab allocation that never returns on its own.
        options.signal?.addEventListener('abort', () => {
          const err = Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
          setImmediate(() => child.emit('error', err));
        }, { once: true });
        return child;
      }
      setImmediate(() => {
        const reply = args[0] === 'usage' ? 'Current balance: 146.38 compute units\nUsage rate: 0.00/hr\n'
          : args[0] === 'sessions' ? '[colab] No active sessions found on server.'
          : args[0] === 'stop' ? new Error('session not found') : '';
        const failed = reply instanceof Error;
        child.stdout.write(failed ? reply.message : reply);
        setImmediate(() => child.emit('close', failed ? 1 : 0));
      });
      return child;
    } });
  await mkdir(path.dirname(manager.binary), { recursive: true });
  await writeFile(manager.binary, ''); await writeFile(manager.key, '');
  t.after(async () => { await manager.close().catch(() => {}); await rm(dataDir, { recursive: true, force: true }); });
  await manager.start();
  await until(() => calls.some(c => c[1] === 'new'));
  await manager.stop();
  assert.equal(manager.state, 'stopped');
  assert.equal(manager.session, null);
  assert.equal(manager.error, null);
  const updated = await manager.configure({ gpu: 'L4' });
  assert.equal(updated.settings.gpu, 'L4');
});

test('Stop while Colab is still handing over the machine waits and then ends it', async t => {
  let stopping;
  const f = await fixture(t, { respond: args => { if (args[0] === 'new') stopping = f.manager.stop(); return undefined; } });
  await f.manager.start();
  await until(() => stopping); await stopping;
  assert.equal(f.manager.state, 'stopped'); assert.equal(f.manager.session, null);
  const names = f.calls.map(call => call[1]);
  assert.ok(names.indexOf('stop') > names.indexOf('new'));
  assert.ok(!f.calls.some(call => call[1] === 'ssh' && call.join(' ').includes('base64 -d')), 'setup never began');
});

test('an empty session list while signed out does not forget a running machine', async t => {
  let signedIn = true;
  const f = await fixture(t, { respond: args => {
    if (signedIn) return undefined;
    if (args[0] === 'usage' || args[0] === 'stop') return new Error('not signed in');
    return args[0] === 'sessions' ? '[colab] No active sessions found on server.' : undefined;
  } });
  await f.manager.start(); await f.manager.operation?.done;
  const session = f.manager.session; signedIn = false;
  await assert.rejects(f.manager.stop(), /may still be running/);
  assert.equal(f.manager.session, session);
});

test('a runtime Colab ended is noticed without trying the tunnel, and a failed reconnect is retried', async t => {
  const f = await fixture(t);
  await f.manager.start(); await f.manager.operation?.done;
  await f.manager.close();
  const make = () => new f.manager.constructor({ dataDir: f.dataDir, platform: 'linux', runtime: f.manager.runtime, spawnImpl: f.manager.spawnImpl, fetchImpl: f.manager.fetch, retryMs: 10 });
  const offline = make(); let attempts = 0;
  offline.openTunnel = async () => { if (++attempts < 3) throw new Error('network down'); return 1234; };
  await offline.init(); await until(() => offline.state === 'running');
  assert.equal(offline.state, 'running'); assert.equal(attempts, 3);
  await offline.close();
  const gone = await fixture(t, { respond: args => args[0] === 'sessions' ? '[colab] No active sessions found on server.' : undefined });
  gone.manager.session = 'blackice-old'; gone.manager.openTunnel = async () => { throw new Error('must not be tried'); };
  gone.manager.reconnect(); await gone.manager.operation?.done;
  assert.equal(gone.manager.session, null); assert.match(gone.manager.error, /already ended/);
});

test('a dropped setup connection is retried once on the same machine', async t => {
  let setups = 0;
  const f = await fixture(t, { respond: args => args[0] === 'ssh' && ++setups === 1 ? new Error('Connection closed by remote host') : undefined });
  f.manager.tunnelRetryMs = 1;
  await f.manager.start(); await f.manager.operation?.done;
  assert.equal(f.manager.state, 'running'); assert.equal(setups, 2);
  assert.equal(f.calls.filter(call => call[1] === 'new').length, 1);
  assert.deepEqual(f.calls.filter(call => call[1] === 'ssh' && call.join(' ').includes('base64 -d')).map(call => call.includes('--force')), [false, true]);
});

test('a busy GPU is explained plainly with elapsed time and attempts', async t => {
  const f = await fixture(t, { respond: args => args[0] === 'new' ? new Error('[colab] Backend returned HTTP 503 while allocating A100. If this is a newly entitled account, open the site.') : args[0] === 'sessions' ? '[colab] No active sessions found on server.' : undefined });
  await f.manager.start(); await f.manager.operation?.done;
  assert.match(f.manager.error, /^Tried for \S+ out of \S+ \(\d+ attempts?\) — Colab had no free A100 available\. Try again later or choose another GPU\. No units were used\.$/);
  assert.ok(f.calls.filter(call => call[1] === 'new').length >= 2, 'retries while within budget');
});

test('an account entitlement rejection fails immediately without blaming capacity', async t => {
  const f = await fixture(t, { respond: args => args[0] === 'new' ? new Error("[colab] Backend rejected accelerator 'H100'. You may not have quota or entitlement for this accelerator on your account.") : args[0] === 'sessions' ? '[colab] No active sessions found on server.' : undefined });
  await f.manager.configure({ gpu: 'H100' });
  await f.manager.start(); await f.manager.operation?.done;
  assert.equal(f.calls.filter(call => call[1] === 'new').length, 1, 'does not retry entitlement rejections');
  assert.match(f.manager.error, /not entitled to H100/);
  assert.doesNotMatch(f.manager.error, /may be busy|no free/);
});

test('allocation passes COLAB_CLI_ASSIGN_RETRIES=0, exposes live request progress, and succeeds on retry', async t => {
  let newCalls = 0, seenEnv = null, seenRequest = null;
  const f = await fixture(t, { respond: (args, calls, options) => {
    if (args[0] === 'new') {
      newCalls++;
      seenEnv = options?.env?.COLAB_CLI_ASSIGN_RETRIES;
      seenRequest = f.manager.request ? { ...f.manager.request } : null;
      if (newCalls === 1) return new Error('[colab] Backend returned HTTP 503 while allocating A100.');
    }
    return undefined;
  } });
  await f.manager.start(); await f.manager.operation?.done;
  assert.equal(f.manager.state, 'running');
  assert.equal(newCalls, 2);
  assert.equal(seenEnv, '0');
  assert.equal(seenRequest.gpu, 'A100');
  assert.equal(seenRequest.attempt, 2);
  assert.equal(seenRequest.timeoutMs, 40);
  assert.equal(f.manager.request, null, 'cleared once allocation completes');
  assert.equal(formatDuration(90000), '1m 30s');
  assert.equal(formatDuration(300000), '5m');
  assert.equal(classifyAllocationFailure('Backend rejected accelerator H100'), 'entitlement');
  assert.equal(classifyAllocationFailure('HTTP 503 Service Unavailable'), 'capacity');
});

test('a machine left behind by a refused request is stopped', async t => {
  let name = '';
  const f = await fixture(t, { respond: args => {
    if (args[0] === 'new') { name = args[args.indexOf('-s') + 1]; return new Error('[colab] Backend returned HTTP 503 while allocating A100.'); }
    return args[0] === 'sessions' && name ? `[${name}] m-s-x | Hardware: CPU` : undefined;
  } });
  f.manager.tunnelRetryMs = 1;
  await f.manager.start(); await f.manager.operation?.done;
  assert.ok(f.calls.some(call => call[1] === 'stop' && call.includes(name)));
  assert.match(f.manager.error, /had started anyway was stopped/);
  assert.doesNotMatch(f.manager.error, /No units/);
});

test('a paid runtime nobody can reach is stopped when the unit reserve is reached, not retried forever', async t => {
  let balance = 200;
  const f = await fixture(t, { respond: args => args[0] === 'usage' ? `Current balance: ${balance} compute units\nUsage rate: 1.32/hr\n` : undefined });
  await f.manager.start(); await f.manager.operation?.done;
  assert.equal(f.manager.state, 'running');
  f.manager.retryMs = 10;
  f.manager.openTunnel = async () => { throw new Error('network down'); };
  balance = 0.1;
  f.manager.reconnect(); await f.manager.operation?.done.catch(() => {});
  await until(() => f.manager.session === null && f.manager.state === 'stopped');
  assert.ok(f.calls.some(call => call[1] === 'stop'));
  assert.match(f.manager.detail || '', /compute units left\. It could not be reached/);
});

test('a paid runtime is still stopped at the unit reserve when the usage check keeps failing', async t => {
  let usageWorks = true;
  const f = await fixture(t, { respond: args => {
    if (args[0] !== 'usage') return undefined;
    if (!usageWorks) return new Error('usage unavailable');
    return 'Current balance: 200 compute units\nUsage rate: 1.32/hr\n';
  } });
  f.manager.pollMs = 20;
  await f.manager.start(); await f.manager.operation?.done;
  assert.equal(f.manager.state, 'running');
  usageWorks = false;
  const real = Date.now;
  t.mock.method(Date, 'now', () => real() + 160 * 3600000);
  await until(() => f.manager.session === null && f.manager.state === 'stopped');
  assert.ok(f.calls.some(call => call[1] === 'stop'));
  assert.match(f.manager.detail || '', /compute units left/);
});

test('Colab Remote GPU is deprecated: hidden from picker summary when stopped, rejects new starts via HTTP 410, and still allows status/stop', async t => {
  const f = await fixture(t);
  assert.equal(f.manager.summary(), null, 'stopped deprecated Colab GPU is omitted from model picker summary');
  const statusRes = await remoteGpuHTTP({ manager: f.manager, pathname: '/api/remote-gpu', method: 'GET' });
  assert.equal(statusRes.status, 200);
  assert.equal(statusRes.body.deprecated, true);
  assert.match(statusRes.body.deprecationNotice, /deprecated/i);
  for (const action of ['install', 'sign-in', 'start', 'add-model']) {
    const blocked = await remoteGpuHTTP({ manager: f.manager, pathname: `/api/remote-gpu/${action}`, method: 'POST', value: {} });
    assert.equal(blocked.status, 410);
    assert.equal(blocked.body.code, 'REMOTE_GPU_DEPRECATED');
  }
  const stopRes = await remoteGpuHTTP({ manager: f.manager, pathname: '/api/remote-gpu/stop', method: 'POST', value: {} });
  assert.equal(stopRes.status, 200);
});

