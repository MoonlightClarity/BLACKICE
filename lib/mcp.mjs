import { encodeJsonRpcLine } from './json-rpc-lines.mjs';
import { EventEmitter } from 'node:events';
import { renameWithRetry } from './coalescing-persistence.mjs';
import {createPersistenceTrace} from './persistence-diagnostics.mjs';
import {isNeoTaskConnection} from './neo-tool-policy.mjs';
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { createReadStream } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { isManagedChromeConnection, isChromeBrowserConnection, chromeBackgroundArguments } from './chrome-browser-policy.mjs';
import { ATTACHMENT_LIMITS, inspectAttachment } from './attachments.mjs';
import { acceptsMcpEndpointQuery } from './mcp-endpoint-options.mjs';
import { MCP_MODERN_PROTOCOL, MCP_LEGACY_PROTOCOLS, modernMcpParams, decodeModernMcpResult, readModernMcpDiscovery, canFallbackMcpDiscovery, compileMcpHeaderBindings, modernMcpHttpHeaders } from './mcp-modern-protocol.mjs';

const PROTOCOL = '2025-06-18', MAX_MESSAGE = 12 * 1024 * 1024;
const MCP_CLIENT_INFO = Object.freeze({ name:'Relay', version:'2.19.0' });
const managedMcpHeader = name => /^(host|content-length|mcp-session-id|mcp-protocol-version|mcp-method|mcp-name|mcp-param-.*|connection|accept|content-type)$/i.test(name);
const fail = (message, code = 'MCP_ERROR', status = 400) => Object.assign(new Error(message), { code, status });
export function mcpAuthenticationChallenge(response, endpoint) {
  if (![401, 403].includes(response?.status)) return null;
  const header = String(response.headers?.get?.('www-authenticate') || '').slice(0, 8192);
  const bearer = /(?:^|,)\s*Bearer(?:\s+|$)/i.exec(header);
  if (!bearer) return null;
  const parameters = {};
  const rest = header.slice(bearer.index + bearer[0].length);
  for (const match of rest.matchAll(/([A-Za-z][A-Za-z0-9_-]*)\s*=\s*(?:"((?:\\.|[^"\\])*)"|([^,\s]+))/g)) {
    parameters[match[1].toLowerCase()] = (match[2] ?? match[3]).replace(/\\(.)/g, '$1').slice(0, 2048);
  }
  let resourceMetadataUrl, metadataError;
  if (parameters.resource_metadata) {
    try {
      const url = new URL(parameters.resource_metadata);
      if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && !url.hash) resourceMetadataUrl = url.href;
      else metadataError = 'invalid_resource_metadata';
    } catch { metadataError = 'invalid_resource_metadata'; }
  }
  return {
    type: 'oauth', scheme: 'Bearer', statusCode: response.status, resourceUrl: endpoint,
    action: response.status === 403 || parameters.error === 'invalid_token' ? 'reauthorize' : 'sign_in',
    actionSupported: false, interactiveOAuthSupported: false,
    ...(resourceMetadataUrl ? { resourceMetadataUrl } : {}),
    ...(metadataError ? { metadataError } : {}),
    ...(parameters.scope ? { scope: parameters.scope } : {}),
    ...(parameters.error ? { error: parameters.error } : {}),
  };
}
function redactMcpSecrets(value, secretMaps) {
  let text = String(value);
  for (const maps of secretMaps) for (const secret of [...Object.values(maps.env || {}), ...Object.values(maps.headers || {})]) {
    if (!secret) continue;
    text = text.replaceAll(secret, '[redacted]');
    const token = /^(?:Bearer|Basic)\s+(.+)$/i.exec(secret)?.[1];
    if (token) text = text.replaceAll(token, '[redacted]');
  }
  return text.replace(/Bearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer [redacted]');
}
function stdioStartupFailure(phase, tail, { exitCode, signal, spawnError } = {}) {
  // Child output can contain environment values and account data. Only emit fixed diagnostic
  // categories; raw stderr, command arguments and host paths never enter a receipt.
  let cause = 'process-exited', guidance = 'Check the MCP server command, arguments and installed dependencies.';
  if (spawnError === 'ENOENT' || /(?:command|executable|entry point).{0,80}(?:not found|not installed)|(?:not found|failed to spawn|cannot find).{0,80}(?:command|executable)|no such file or directory/i.test(tail)) {
    cause = 'entry-point-missing'; guidance = 'Verify the configured executable and the package entry point.';
  } else if (['EACCES','EPERM'].includes(spawnError)) {
    cause = 'launch-denied'; guidance = 'Check permission to launch the configured executable.';
  } else if (/\b(?:AttributeError|TypeError|ModuleNotFoundError|ImportError|ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND)\b/.test(tail)) {
    cause = 'dependency-error'; guidance = 'Check the server package and its compatible dependency versions.';
  }
  const startup = { phase, cause, ...(Number.isSafeInteger(exitCode) ? { exitCode } : {}),
    ...(/^(?:SIG[A-Z0-9]{1,12})$/.test(signal || '') ? { signal } : {}),
    ...(['ENOENT','EACCES','EPERM'].includes(spawnError) ? { spawnError } : {}) };
  const status = startup.exitCode !== undefined ? ' (exit ' + startup.exitCode + ')' : startup.signal ? ' (' + startup.signal + ')' : '';
  return Object.assign(fail('MCP stdio startup stopped during ' + phase + status + '. ' + guidance, 'MCP_STDIO_STARTUP_FAILED'), { startup });
}

function preservedMcpError(manager, error) {
  return Object.assign(fail(manager.redact(error.message), error.code, error.status || 400), {
    ...(error.startup ? { startup: { ...error.startup } } : {}),
    ...(error.name === 'AbortError' ? { name: 'AbortError' } : {}),
    ...(error.authChallenge ? { authChallenge: manager.safe(error.authChallenge) } : {}),
  });
}
const abort = () => Object.assign(fail('Connected tool cancelled. An external service may already have accepted the action; inspect before repeating it.', 'ABORT_ERR'), { name: 'AbortError' });
const check = signal => { if (signal?.aborted) throw abort(); };
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const boundedText = (value, name, max, required = false) => { if (typeof value !== 'string' || value.length > max || value.includes('\0') || required && !value.trim()) throw fail(`${name} must be ${required ? 'nonempty ' : ''}text of at most ${max} characters.`); return value; };

async function fileDigest(file, signal) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) { check(signal); hash.update(chunk); }
  return hash.digest('hex');
}
async function stageChromeUpload(args, signal) {
  if (!Array.isArray(args.filePaths) || !args.filePaths.length || args.filePaths.length > 40) throw fail('Choose one to 40 explicit local files for this upload.');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'blackice-upload-'));
  try {
    const files = [];
    for (const [index, source] of args.filePaths.entries()) {
      boundedText(source, 'Upload file path', 32767, true);
      if (!path.isAbsolute(source)) throw fail('Upload file paths must be absolute local paths.');
      check(signal);
      const canonical = await fs.realpath(source), before = await fs.stat(canonical);
      if (!before.isFile()) throw fail('Each upload path must identify a regular file.');
      const directory = path.join(root, String(index)); await fs.mkdir(directory);
      const destination = path.join(directory, path.basename(source));
      await fs.copyFile(canonical, destination, fs.constants.COPYFILE_EXCL);
      const [sourceHash, copiedHash, after] = await Promise.all([fileDigest(canonical, signal), fileDigest(destination, signal), fs.stat(canonical)]);
      if (sourceHash !== copiedHash || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) throw fail('The selected upload file changed while staging. Inspect it before trying again.');
      files.push(destination);
    }
    check(signal);
    return { root, arguments: { ...args, filePaths: files } };
  } catch (error) { await fs.rm(root, { recursive: true, force: true }).catch(() => {}); throw error; }
}
function locallyLaunchedImportedChrome(entry, identity) {
  if (identity.mode !== 'imported-profile' || identity.adapter !== 'chrome-devtools' || !isChromeBrowserConnection(entry)) return false;
  const args = entry.args || [];
  if (args.some(arg => /^(?:--auto-?connect|--browser-?url|--ws-?endpoint)(?:=|$)/i.test(arg) || arg === '-u' || arg === '-w')) return false;
  return args.some(arg => /^(?:--user-?data-?dir)(?:=|$)/i.test(arg) || /^--isolated(?:=true)?$/i.test(arg));
}

async function imageDestination(value, signal) {
  boundedText(value, 'Image output path', 32767, true);
  if (!path.isAbsolute(value)) throw fail('Image output path must be an absolute local file path.');
  const destination = path.resolve(value); check(signal);
  try { await fs.lstat(destination); throw fail('Image output already exists. Choose a new file; existing files are never overwritten.'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!(await fs.stat(path.dirname(destination))).isDirectory()) throw fail('Image output folder must be an existing directory.');
  check(signal); return destination;
}

const validatedImageSaveFailures = new WeakSet();
async function saveToolImage(value, destination, signal) {
  if (value?.isError) throw fail('The connected tool reported an error. Its image was not saved.');
  const image = value?.content?.find(part => part.type === 'image');
  if (!image) throw fail('The connected tool returned no image. No image was saved.');
  const maximumBase64 = Math.ceil(ATTACHMENT_LIMITS.fileBytes / 3) * 4;
  if (!/^image\/(?:png|jpeg|webp)$/.test(image.mimeType) || typeof image.data !== 'string' || !image.data.length || image.data.length > maximumBase64 || image.data.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(image.data)) throw fail('The connected tool returned invalid or oversized PNG, JPEG, or WebP image data.');
  const bytes = Buffer.from(image.data, 'base64');
  if (bytes.toString('base64') !== image.data) throw fail('The connected tool returned invalid image encoding.');
  const info = inspectAttachment(path.basename(destination), bytes);
  if (info.kind !== 'image' || info.mime !== image.mimeType) throw fail('The connected image bytes do not match the declared image type.');
  check(signal);
  const temporary = path.join(path.dirname(destination), `.${path.basename(destination)}.${randomUUID()}.tmp`);
  let linked = false, identity;
  try {
    const handle = await fs.open(temporary, 'wx', 0o600);
    try { check(signal); await handle.writeFile(bytes); check(signal); await handle.sync(); identity = await handle.stat(); }
    finally { await handle.close(); }
    check(signal);
    // A hard link publishes complete bytes atomically and fails if the target exists.
    await fs.link(temporary, destination); linked = true; check(signal);
    await fs.unlink(temporary); check(signal);
    return { path: destination, mimeType: info.mime, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), width: info.width, height: info.height };
  } catch (error) {
    if (linked) {
      const target = await fs.lstat(destination).catch(() => null);
      if (identity && target && identity.dev === target.dev && identity.ino === target.ino) await fs.unlink(destination).catch(() => {});
    }
    await fs.unlink(temporary).catch(() => {});
    const failure = error.code === 'EEXIST' ? fail('Image output already exists. Choose a new file; existing files are never overwritten.') : error;
    // The bytes were validated before publication; retain those inline pixels
    // if only their requested local save failed.
    if (failure && typeof failure === 'object') validatedImageSaveFailures.add(failure);
    throw failure;
  }
}

export function normalizeConnection(input, previous = {}) {
  if (!object(input)) throw fail('A tool connection is required.');
  const id = input.id || previous.id;
  if (typeof id !== 'string' || !/^[a-z][a-z0-9_-]{0,39}$/.test(id)) throw fail('Connection ID needs 1–40 lowercase letters, numbers, underscores or dashes, starting with a letter.');
  const transport = input.transport || previous.transport || 'stdio';
  if (!['stdio', 'http'].includes(transport)) throw fail('Choose stdio or Streamable HTTP.');
  const value = { id, name: boundedText(input.name ?? previous.name ?? id, 'Name', 120, true), transport, enabled: input.enabled === undefined ? previous.enabled !== false : input.enabled === true };
  const timeoutMs = input.timeoutMs ?? previous.timeoutMs ?? 30000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 180000) throw fail('Tool timeout must be between 1 and 180 seconds.');
  value.timeoutMs = timeoutMs;
  if (transport === 'stdio') {
    value.command = boundedText(input.command ?? previous.command ?? '', 'Command', 2000, true);
    value.args = input.args ?? previous.args ?? [];
    if (!Array.isArray(value.args) || value.args.length > 100) throw fail('Use at most 100 command arguments.');
    value.args = value.args.map(arg => boundedText(arg, 'Argument', 10000));
    value.cwd = input.cwd ?? previous.cwd ?? '';
    if (value.cwd && (!path.isAbsolute(value.cwd) || value.cwd.includes('\0'))) throw fail('Server folder must be an absolute path.');
  } else {
    let url; try { url = new URL(input.url ?? previous.url); } catch { throw fail('Enter a complete MCP endpoint URL.'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash || !acceptsMcpEndpointQuery(url.search)) throw fail('Use an HTTP or HTTPS MCP endpoint without credentials or fragment. Only the empty ?login mode flag is supported in the query. Put tokens in headers.');
    value.url = url.href;
  }
  return value;
}
function secretMap(value, kind) {
  if (!object(value) || Object.keys(value).length > 100) throw fail(`Use a ${kind} object with at most 100 entries.`);
  const result = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!/^[A-Za-z_][A-Za-z0-9_-]{0,100}$/.test(key)) throw fail(`Invalid ${kind} name.`);
    boundedText(entry, `${kind} value`, 20000);
    if (kind === 'headers' && /[\r\n]/.test(entry)) throw fail('Header values must be one line.');
    if (kind === 'headers' && managedMcpHeader(key)) throw fail('That header is managed by the MCP transport.');
    result[key] = entry;
  }
  return result;
}

async function killTree(child) {
  if (!child?.pid || child.exitCode !== null) return;
  if (process.platform === 'win32') await new Promise(resolve => {
    const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    const timer = setTimeout(() => { child.kill(); killer.kill(); resolve(); }, 2000);
    const done = () => { clearTimeout(timer); resolve(); }; killer.once('error', done); killer.once('close', done);
  });
  else { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill(); } }
}

/** A small MCP tools client. No remote sampling or arbitrary elicitation is advertised. */
export class MCPClient extends EventEmitter {
  constructor({ config, secrets = {}, fetchImpl = globalThis.fetch, spawnImpl = spawn, protocolNegotiation = 'legacy' } = {}) {
    super(); if (!['legacy','auto'].includes(protocolNegotiation)) throw fail('Choose a supported MCP negotiation mode.'); this.protocolNegotiation = protocolNegotiation; this.negotiation = null; this.discoveryProbe = null; this.headerBindings = new Map(); this.catalogWarnings = []; this.catalogWarningCount = 0; this.config = config; this.secrets = secrets; this.fetch = fetchImpl; this.spawn = spawnImpl; this.nextId = 0; this.pending = new Map(); this.controllers = new Set(); this.child = null; this.connected = false; this.closed = false; this.sessionId = null; this.protocol = PROTOCOL; this.tools = []; this.startPromise = null;
  }
  async start({ signal } = {}) {
    check(signal); if (this.closed) throw fail('This tool connection has closed.');
    if (this.connected) return this;
    if (!this.startPromise) this.startPromise = this.initialize(signal).finally(() => { this.startPromise = null; });
    await this.startPromise; check(signal); return this;
  }
  async discoverModern(signal) {
    const disposable = this.config.transport === 'stdio';
    const probe = disposable ? new MCPClient({ config:this.config, secrets:this.secrets, fetchImpl:this.fetch, spawnImpl:this.spawn }) : this;
    if (disposable) this.discoveryProbe = probe;
    probe.protocol = MCP_MODERN_PROTOCOL;
    try {
      check(signal); if (this.closed) throw fail('MCP connection closed during discovery.');
      if (disposable) { probe.startupPhase = 'discover'; probe.openStdio(); }
      const result = await probe.request('server/discover', {}, { signal });
      const discovery = readModernMcpDiscovery(result);
      this.negotiation = { mode:'auto', outcome:'modern', protocolVersion:discovery.protocol };
      return discovery;
    } catch (error) {
      check(signal);
      if (this.closed || !canFallbackMcpDiscovery(error, this.config.transport)) throw error;
      this.negotiation = { mode:'auto', outcome:'legacy-fallback', reason:['MCP_DISCOVERY_UNRECOGNIZED','MCP_DISCOVERY_LEGACY','MCP_ERROR','MCP_TIMEOUT','MCP_STDIO_STARTUP_FAILED','MCP_HTTP','MCP_UNSUPPORTED_PROTOCOL'].includes(error.code) ? error.code : 'legacy-discovery-response',
        ...(Number.isInteger(error.rpcCode) ? { rpcCode:error.rpcCode } : {}), ...(Number.isInteger(error.httpStatus) ? { httpStatus:error.httpStatus } : {}) };
      return null;
    } finally {
      if (disposable) {
        await probe.close();
        if (this.discoveryProbe === probe) this.discoveryProbe = null;
      }
    }
  }
  async initialize(signal) {
    try {
      const discovery = this.protocolNegotiation === 'auto' ? await this.discoverModern(signal) : null;
      check(signal); if (this.closed) throw fail('MCP connection closed during initialization.');
      this.protocol = discovery ? MCP_MODERN_PROTOCOL : PROTOCOL;
      if (this.config.transport === 'stdio') { this.startupPhase = discovery ? 'tools/list' : 'initialize'; this.openStdio(); }
      if (discovery) {
        this.serverInfo = discovery.serverInfo; this.capabilities = discovery.capabilities;
      } else {
        const result = await this.request('initialize', { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: MCP_CLIENT_INFO }, { signal });
        if (!object(result) || !result.protocolVersion) throw fail('The tool server did not return a valid MCP initialization response.');
        if (!MCP_LEGACY_PROTOCOLS.includes(result.protocolVersion)) throw fail(`Unsupported MCP protocol ${String(result.protocolVersion).slice(0, 40)}.`);
        this.protocol = result.protocolVersion; this.serverInfo = result.serverInfo || {}; this.capabilities = result.capabilities || {};
        if (this.negotiation) this.negotiation.protocolVersion = this.protocol;
        await this.notify('notifications/initialized', {}, signal);
      }
      if (this.closed) throw fail('MCP connection closed during initialization.'); this.connected = true;
      if (this.config.transport === 'stdio') this.startupPhase = 'tools/list';
      await this.refreshTools({ signal }); this.emit('status'); return this;
    } catch (error) { await this.close(); throw error; }
    finally { this.startupPhase = null; this.clearStdioDiagnostic?.(); }
  }
  openStdio() {
    let command = this.config.command, args = [...this.config.args];
    if (process.platform === 'win32' && /(?:^|[\\/])(npx|npm)(?:\.cmd)?$/i.test(command)) {
      // Launch the registry tool through its Node entry point, never a string-built shell.
      const name = /(?:^|[\\/])npm(?:\.cmd)?$/i.test(command) ? 'npm-cli.js' : 'npx-cli.js';
      const directories = [...new Set([path.dirname(command), ...String(process.env.PATH || '').split(path.delimiter), path.join(process.env.ProgramFiles || 'C:/Program Files', 'nodejs')])];
      const candidates = directories.map(directory => path.join(directory, 'node_modules/npm/bin', name));
      const cli = candidates.find(candidate => { try { return !!fsSyncStat(candidate); } catch { return false; } });
      if (!cli) throw fail('Use node with the full npx-cli.js path, or configure an executable MCP server command.');
      command = 'node.exe'; args = [cli, ...args];
    }
    try {
      this.child = this.spawn(command, args, { cwd: this.config.cwd || process.cwd(), env: { ...process.env, ...(this.secrets.env || {}) }, shell: false, windowsHide: true, detached: process.platform !== 'win32', stdio: ['pipe','pipe','pipe'] });
    } catch (error) { throw stdioStartupFailure('launch', '', { spawnError: error.code }); }
    const child = this.child; let buffer = '', stderrTail = '', pipeTimer;
    this.clearStdioDiagnostic = () => { stderrTail = ''; clearTimeout(pipeTimer); };
    const lost = (details = {}) => {
      if (this.child !== child || this.closed) return;
      this.connected = false;
      const reason = this.startupPhase ? stdioStartupFailure(details.spawnError ? 'launch' : this.startupPhase, redactMcpSecrets(stderrTail, [this.secrets]), details)
        : fail('The MCP server stopped. Reconnect and inspect state before repeating an action.', 'MCP_DISCONNECTED');
      this.clearStdioDiagnostic();
      for (const entry of this.pending.values()) entry.reject(reason);
      this.pending.clear();
      // A broken pipe can leave the process alive. Retire it before another start
      // can overwrite its handle and orphan its workers.
      void this.close().catch(() => {}); this.emit('status');
    };
    child.stdout.setEncoding('utf8'); child.stdout.on('data', chunk => {
      buffer += chunk;
      if (buffer.length > MAX_MESSAGE) { void this.close(); return; }
      let end; while ((end = buffer.indexOf('\n')) >= 0) { const line = buffer.slice(0, end).trim(); buffer = buffer.slice(end + 1); if (!line) continue; try { this.receive(JSON.parse(line)); } catch { for (const entry of this.pending.values()) entry.reject(fail('The MCP server wrote invalid JSON. Check that its command starts an MCP stdio server.')); this.pending.clear(); void this.close(); break; } }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { if (this.startupPhase) stderrTail = (stderrTail + chunk.slice(-4096)).slice(-4096); });
    // A pipe error can precede close, which carries the exit code after stderr drains.
    this.onStdioInputError = () => {
      if (!this.startupPhase) return lost();
      pipeTimer ??= setTimeout(() => lost(), 250);
    };
    child.stdin.on('error', this.onStdioInputError);
    child.on('error', error => lost({ spawnError: error.code }));
    child.on('close', (exitCode, signal) => lost({ exitCode, signal }));
  }
  receive(message) {
    if (message?.jsonrpc !== '2.0') throw fail('Invalid MCP response.');
    if (message.method) {
      if (this.protocol === MCP_MODERN_PROTOCOL) return; // No unsolicited server-request capabilities are advertised.
      if (message.id !== undefined) {
        const reply = message.method === 'ping' ? { jsonrpc: '2.0', id: message.id, result: {} } : { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Relay does not advertise this client capability.' } };
        if (this.config.transport === 'stdio') this.child?.stdin.write(encodeJsonRpcLine(reply));
        else {
          const controller = new AbortController(); this.controllers.add(controller);
          void this.http(reply, AbortSignal.any([controller.signal, AbortSignal.timeout(1500)])).catch(() => {}).finally(() => this.controllers.delete(controller));
        }
      } else if (message.method === 'notifications/tools/list_changed') { this.tools = []; this.emit('tools.changed'); }
      return;
    }
    const pending = this.pending.get(message.id); if (!pending) return;
    this.pending.delete(message.id); try { pending.resolve(this.checkedResponse(message, pending.method)); } catch (error) { pending.reject(error); }
  }
  async http(message, signal) {
    const modern = this.protocol === MCP_MODERN_PROTOCOL;
    const headers = { ...Object.fromEntries(Object.entries(this.secrets.headers || {}).filter(([name]) => !managedMcpHeader(name))),
      'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
      ...(modern ? modernMcpHttpHeaders(message, this.headerBindings.get(message.params?.name) || [])
        : { ...(this.sessionId ? { 'Mcp-Session-Id': this.sessionId } : {}), ...(message.method !== 'initialize' ? { 'MCP-Protocol-Version': this.protocol } : {}) }) };
    const readBody = async response => {
      const chunks = []; let bytes = 0;
      for await (const chunk of response.body || []) { bytes += chunk.length; if (bytes > MAX_MESSAGE) throw fail('MCP response exceeded the size limit.', 'MCP_PROTOCOL'); chunks.push(chunk); }
      return Buffer.concat(chunks).toString('utf8');
    };
    const readJson = async response => {
      const body = await readBody(response);
      try { return JSON.parse(body); }
      catch { throw fail('MCP endpoint returned invalid JSON.', 'MCP_PROTOCOL'); }
    };
    const response = await this.fetch(this.config.url, { method: 'POST', headers, body: JSON.stringify(message), signal, redirect: 'error' });
    if (!response.ok) {
      const expired = !modern && response.status === 404 && !!this.sessionId;
      if (expired) { this.sessionId = null; this.connected = false; this.tools = []; this.emit('status'); }
      const authChallenge = mcpAuthenticationChallenge(response, this.config.url);
      if (authChallenge) {
        await response.body?.cancel();
        const reason = authChallenge.action === 'sign_in' ? 'The MCP service requires authentication.' : 'The MCP service requires renewed authorization.';
        const recovery = 'Client-bound interactive OAuth is unavailable. If the provider accepts a separately issued Authorization header, configure it on the saved connection, then retry tool discovery.';
        throw Object.assign(fail(reason + ' ' + recovery, 'MCP_AUTH_REQUIRED', response.status), { authChallenge });
      }
      // A discovery probe may encounter a legacy pre-initialize error body, even
      // one mislabeled as JSON. Read it within the same bound before choosing a
      // fallback: recognized modern errors must retain their code on every 4xx
      // status that could otherwise mean an unsupported modern endpoint.
      if (modern && [400, 404, 405].includes(response.status)) {
        const body = await readBody(response); let result;
        try { result = JSON.parse(body); }
        catch (error) { if (error instanceof SyntaxError) result = null; else throw error; }
        if (result?.jsonrpc === '2.0' && object(result.error) && Number.isInteger(result.error.code)) {
          try { this.checkedResponse(result, message.method); }
          catch (error) { error.httpStatus = response.status; throw error; }
        }
      } else await response.body?.cancel();
      throw Object.assign(fail(expired ? 'MCP session expired. Reconnect, inspect state, then choose whether to repeat the action.' : `MCP endpoint returned HTTP ${response.status}. Check its address and credentials.`, expired ? 'MCP_SESSION_EXPIRED' : 'MCP_HTTP'), { httpStatus:response.status });
    }
    const sessionId = response.headers.get('mcp-session-id');
    if (!modern && sessionId) { if (!/^[\x21-\x7e]{1,1024}$/.test(sessionId)) throw fail('MCP endpoint returned an invalid session ID.'); this.sessionId = sessionId; }
    const expectsResponse = message.id !== undefined && typeof message.method === 'string';
    if (!expectsResponse) { await response.body?.cancel(); return; }
    if (response.status === 202) { await response.body?.cancel(); throw fail('The MCP server accepted a request without returning its result.', 'MCP_PROTOCOL'); }
    if (String(response.headers.get('content-type')).includes('text/event-stream')) {
      const reader = response.body.getReader(), decoder = new TextDecoder(); let buffer = '', total = 0;
      try {
        while (true) {
          const part = await reader.read(); if (part.done) break;
          total += part.value.length; if (total > MAX_MESSAGE) throw fail('MCP response exceeded the size limit.'); buffer += decoder.decode(part.value, { stream: true });
          let match; while ((match = /\r?\n\r?\n/.exec(buffer))) {
            const frame = buffer.slice(0, match.index); buffer = buffer.slice(match.index + match[0].length);
            const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
            if (!data) continue; const event = JSON.parse(data); if (!event.method && event.id === message.id) return this.checkedResponse(event, message.method); this.receive(event);
          }
        }
        throw fail('MCP event stream ended without a matching response.');
      } finally { await reader.cancel().catch(() => {}); }
    }
    if (modern && !/^application\/json(?:\s*;|$)/i.test(String(response.headers.get('content-type')))) { await response.body?.cancel(); throw fail('The modern MCP endpoint returned an unsupported response content type.', 'MCP_PROTOCOL'); }
    const result = await readJson(response); if (result?.id !== message.id) throw fail('MCP response did not match its request.', 'MCP_PROTOCOL'); return this.checkedResponse(result, message.method);
  }
  checkedResponse(message, method) {
    if (!object(message) || message.jsonrpc !== '2.0') throw fail('Invalid MCP response.', 'MCP_PROTOCOL');
    if (message.error) {
      const rpcCode = Number.isInteger(message.error.code) ? message.error.code : undefined;
      const advertised = message.error.data?.supported;
      let supportedProtocols;
      if (rpcCode === -32022 && Array.isArray(advertised) && advertised.length > 0
          && advertised.every(version => typeof version === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(version))) {
        // Retain implemented versions first so a long valid server list cannot
        // hide a compatible version behind the bounded diagnostic projection.
        const retained = new Set([MCP_MODERN_PROTOCOL, ...MCP_LEGACY_PROTOCOLS].filter(version => advertised.includes(version)));
        for (const version of advertised) { if (retained.size >= 64) break; retained.add(version); }
        supportedProtocols = [...retained];
      }
      const unsupported = this.protocol === MCP_MODERN_PROTOCOL && rpcCode === -32022;
      const contradiction = unsupported && supportedProtocols?.includes(this.protocol);
      throw Object.assign(fail(contradiction ? 'The MCP server rejected the requested protocol version while advertising that same version as supported.'
        : String(message.error.message || 'Connected tool failed.').slice(0, 1000),
        contradiction ? 'MCP_PROTOCOL_CONTRADICTION' : unsupported ? 'MCP_UNSUPPORTED_PROTOCOL' : undefined),
        { ...(rpcCode === undefined ? {} : { rpcCode }), ...(supportedProtocols ? { supportedProtocols } : {}) });
    }
    if (!Object.hasOwn(message, 'result')) throw fail('Invalid MCP response.', 'MCP_PROTOCOL');
    return this.protocol === MCP_MODERN_PROTOCOL ? decodeModernMcpResult(message.result, method) : message.result;
  }
  async notify(method, params, signal) {
    check(signal); if (this.closed) throw fail('MCP connection has closed.');
    if (this.protocol === MCP_MODERN_PROTOCOL) throw fail('Legacy notifications are unavailable on the modern MCP tools connection.', 'MCP_PROTOCOL');
    const message = { jsonrpc: '2.0', method, params };
    if (this.config.transport === 'http') {
      const controller = new AbortController(); this.controllers.add(controller);
      const active = AbortSignal.any([controller.signal, AbortSignal.timeout(this.config.timeoutMs), ...(signal ? [signal] : [])]);
      try { return await this.http(message, active); } finally { this.controllers.delete(controller); }
    }
    if (!this.child || this.closed) return; this.child.stdin.write(encodeJsonRpcLine(message));
  }
  async request(method, params = {}, { signal, timeoutMs = this.config.timeoutMs } = {}) {
    check(signal); if (this.closed) throw fail('This MCP connection has closed.');
    const id = ++this.nextId, controller = new AbortController(), cancelRequest = () => controller.abort(abort());
    signal?.addEventListener('abort', cancelRequest, { once: true }); this.controllers.add(controller);
    const timer = setTimeout(() => controller.abort(fail('Connected tool timed out. Inspect its state before repeating an action.', 'MCP_TIMEOUT')), timeoutMs);
    let abortListener;
    const cancelled = new Promise((_, reject) => { abortListener = () => {
      this.pending.delete(id); reject(controller.signal.reason || abort());
      if (this.config.transport === 'stdio') void this.close();
      else if (!this.closed && this.protocol !== MCP_MODERN_PROTOCOL && method !== 'initialize') void this.notify('notifications/cancelled', { requestId: id, reason: controller.signal.reason?.code === 'MCP_TIMEOUT' ? 'Relay tool timeout' : 'Relay cancelled the tool request' }, AbortSignal.timeout(1500)).catch(() => {});
    }; controller.signal.addEventListener('abort', abortListener, { once: true }); });
    try {
      const message = { jsonrpc: '2.0', id, method, params:this.protocol === MCP_MODERN_PROTOCOL ? modernMcpParams(params, MCP_CLIENT_INFO) : params };
      const work = this.config.transport === 'http' ? this.http(message, controller.signal) : new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject, method }); this.child.stdin.write(encodeJsonRpcLine(message), error => { if (error) this.onStdioInputError?.(); }); });
      const value = await Promise.race([work, cancelled]); check(signal); return value;
    } finally { clearTimeout(timer); this.pending.delete(id); this.controllers.delete(controller); signal?.removeEventListener('abort', cancelRequest); controller.signal.removeEventListener('abort', abortListener); if (controller.signal.aborted && this.config.transport === 'stdio') await this.close(); }
  }
  async refreshTools({ signal } = {}) {
    const tools = [], warnings = [], bindings = new Map(); let cursor, received = 0, pages = 0; const cursors = new Set();
    do {
      if (++pages > 500) throw fail('MCP tool pagination exceeded 500 pages. Split its configured toolsets.');
      const value = await this.request('tools/list', cursor ? { cursor } : {}, { signal });
      if (!Array.isArray(value?.tools)) throw fail('MCP tools/list returned an invalid catalog.');
      received += value.tools.length;
      if (received > 500) throw fail('This server has more than 500 tools. Split its configured toolsets.');
      for (const tool of value.tools) if (typeof tool?.name === 'string' && tool.name.length <= 200 && object(tool.inputSchema)) {
        if (this.protocol === MCP_MODERN_PROTOCOL && this.config.transport === 'http') {
          try { bindings.set(tool.name, compileMcpHeaderBindings(tool.inputSchema)); }
          catch (error) {
            if (error?.code !== 'MCP_TOOL_SCHEMA') throw error;
            warnings.push({ name:tool.name, reason:String(error.message).slice(0,300) });
            continue;
          }
        }
        const description=String(tool.description||'');
        tools.push({name:tool.name,title:String(tool.title||tool.name).slice(0,200),description:description.slice(0,24000),...(description.length>24000?{descriptionTruncated:true,descriptionNote:'The server description exceeds the catalog limit. Consult the server documentation before using undocumented arguments.'}:{}),inputSchema:tool.inputSchema,...(object(tool.outputSchema)?{outputSchema:tool.outputSchema}:{}),...(object(tool.annotations)?{annotations:tool.annotations}:{})});
      }
      cursor = value.nextCursor; if (cursor && cursors.has(cursor)) throw fail('MCP tool pagination repeated a cursor.'); if (cursor) cursors.add(cursor);
    } while (cursor);
    this.tools = tools; this.headerBindings = bindings; this.catalogWarnings = warnings.slice(0,40); this.catalogWarningCount = warnings.length;
    if (!tools.length && warnings.length) throw fail('Every returned MCP tool has an unsupported routing-header schema. Inspect the catalog warnings before changing the server configuration.', 'MCP_TOOL_SCHEMA');
    return tools;
  }
  async call(name, args, { signal, beforeDispatch, onDispatch } = {}) {
    if (!this.tools.length) await this.refreshTools({ signal });
    if (!this.tools.some(tool => tool.name === name)) throw fail('That tool is not in the connected server’s current catalog. Discover its tools first.');
    if (!object(args)) throw fail('Tool arguments must be an object.');
    // Routing validation is local and must happen before the call's dispatch receipt.
    if (this.protocol === MCP_MODERN_PROTOCOL && this.config.transport === 'http')
      modernMcpHttpHeaders({ method:'tools/call', params:modernMcpParams({ name, arguments:args }, MCP_CLIENT_INFO) }, this.headerBindings.get(name) || []);
    if (beforeDispatch) await beforeDispatch();
    check(signal); onDispatch?.();
    return this.request('tools/call', { name, arguments: args }, { signal });
  }
  async close() {
    if (this.closePromise) return this.closePromise;
    this.closed = true; this.connected = false;
    this.closePromise = Promise.resolve().then(async () => {
      const probe = this.discoveryProbe; this.discoveryProbe = null; if (probe) await probe.close();
      for (const controller of this.controllers) if (!controller.signal.aborted) controller.abort(abort());
      for (const pending of this.pending.values()) pending.reject(abort()); this.pending.clear();
      const child = this.child; this.child = null; child?.stdin.end(); await killTree(child);
      if (this.config.transport === 'http' && this.protocol !== MCP_MODERN_PROTOCOL && this.sessionId) {
        try { const response = await this.fetch(this.config.url, { method: 'DELETE', headers: { ...this.secrets.headers, 'Mcp-Session-Id': this.sessionId, 'MCP-Protocol-Version': this.protocol }, signal: AbortSignal.timeout(1500), redirect: 'error' }); await response.body?.cancel(); } catch {}
      }
      this.emit('status');
    }); return this.closePromise;
  }
}

// Synchronous existence check only for well-known npm CLI entry points.
import { statSync as fsSyncStat } from 'node:fs';

function specializedBrowserConnection(config) {
  if (isChromeBrowserConnection(config)) return true;
  if (config?.id !== 'browseros-neo' || config.transport !== 'http') return false;
  try { const url = new URL(config.url); return url.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(url.hostname); } catch { return false; }
}

export class ConnectionManager extends EventEmitter {
  constructor({ dataDir, encryptSecret, decryptSecret, fetchImpl, spawnImpl, persistenceDiagnostics, registryKind = 'browser' } = {}) {
    super(); if (!['browser', 'tool'].includes(registryKind)) throw fail('Choose browser or tool connection storage.'); this.registryKind = registryKind; this.persistenceDiagnostics=persistenceDiagnostics; this.dataDir = dataDir; this.storageDir = path.join(dataDir, registryKind === 'browser' ? 'browser-connections' : 'tool-connections'); this.file = path.join(this.storageDir, 'settings.json'); this.encryptSecret = encryptSecret; this.decryptSecret = decryptSecret; this.fetchImpl = fetchImpl; this.spawnImpl = spawnImpl; this.configs = new Map(); this.secrets = new Map(); this.clients = new Map(); this.stagedUploads = new Map(); this.errors = new Map(); this.busy = new Map(); this.mutations = new Set(); this.operations = new Set(); this.writeChain = Promise.resolve(); this.closed = false; this.ready = null;
  }
  init() { return this.ready ||= (async () => {
    await fs.mkdir(this.dataDir, { recursive: true }); let value;
    try { value = JSON.parse(await fs.readFile(this.file, 'utf8')); } catch (e) {
      if (e.code !== 'ENOENT') throw fail('Connection settings could not be read. Existing files were preserved.');
      // One-time extraction of browser descriptors only. The retired registry is
      // never rewritten, and is never read once the dedicated file exists.
      let prior;
      if (this.registryKind === 'browser') {
        try { prior = JSON.parse(await fs.readFile(path.join(this.dataDir, 'connections.json'), 'utf8')); }
        catch (cause) { if (cause.code !== 'ENOENT') throw fail('Saved browser extraction failed; existing files were preserved.'); }
        if (prior && (prior.version !== 1 || !Array.isArray(prior.connections))) throw fail('Saved browser extraction failed; existing files were preserved.');
      }
      value = {version:1,connections:(prior?.connections || []).filter(specializedBrowserConnection)};
      // Publish a complete nonempty directory. Unlike hard-link publication,
      // subsequent Windows file replacement does not retain a linked-file race.
      const trace=createPersistenceTrace(this.persistenceDiagnostics,'browser-settings-init');
      const temporaryDir = this.storageDir + '.' + randomUUID() + '.tmp';
      await trace.run('prepare',()=>fs.mkdir(temporaryDir, { mode: 0o700 }),{destinationRole:'temporary-directory'});
      const temporary = path.join(temporaryDir, 'settings.json');
      try {
        const handle = await trace.run('prepare',()=>fs.open(temporary, 'wx', 0o600),{destinationRole:'temporary'});
        try { await trace.run('write',()=>handle.writeFile(JSON.stringify(value)),{destinationRole:'temporary'}); await trace.run('sync',()=>handle.sync(),{sourceRole:'temporary'}); } finally { await trace.run('close',()=>handle.close(),{sourceRole:'temporary'}); }
        try { await trace.run('rename',()=>fs.rename(temporaryDir, this.storageDir),{sourceRole:'temporary-directory',destinationRole:'live-directory',attempt:1});trace.emit({phase:'complete',outcome:'succeeded',commitOutcome:'rename-reported-success'}); }
        catch (cause) {
          // A concurrent publisher wins only if it left a complete readable file.
          if (!['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(cause.code)) throw cause;
          try { value = JSON.parse(await fs.readFile(this.file, 'utf8')); } catch { throw cause; }
        }
      } finally { await trace.run('cleanup',()=>fs.unlink(temporary),{sourceRole:'temporary'}).catch(() => {}); await trace.run('cleanup',()=>fs.rmdir(temporaryDir),{sourceRole:'temporary-directory'}).catch(() => {}); }
    }
    if (value.version !== 1 || !Array.isArray(value.connections) || value.connections.length > 40) throw fail('Invalid tool connection settings.');
    for (const entry of value.connections) {
      if (this.registryKind === 'browser' && !specializedBrowserConnection(entry)) throw fail('Only specialized browser connections are supported.');
      const config = { ...normalizeConnection(entry), ...(entry.secret ? { secret: entry.secret } : {}) }; this.configs.set(config.id, config);
      if (config.secret && this.decryptSecret) try { const encoded = config.secret.encoding === 'base64' ? Buffer.from(config.secret.data, 'base64') : config.secret.data; this.secrets.set(config.id, JSON.parse(await this.decryptSecret(encoded))); } catch { this.errors.set(config.id, 'Stored connection credentials could not be unlocked. Enter them again.'); }
    }
    this.restoreAdditionalState?.(value);
    return this;
  })(); }
  redact(value) { return redactMcpSecrets(value, this.secrets.values()); }
  safe(value) { if (typeof value === 'string') return this.redact(value); if (Array.isArray(value)) return value.map(item => this.safe(item)); if (object(value)) return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, this.safe(entry)])); return value; }
  public(config) {
    const { secret, ...plain } = config, keys = this.secrets.get(config.id) || {}, client = this.clients.get(config.id);
    const agentAvailable = taskAgentConnectionAvailable(this, config.id, config);
    return this.safe({ ...plain, agentAvailable, ...(!agentAvailable ? { agentUnavailableReason: 'This tool connection is disabled.' } : {}), envKeys: Object.keys(keys.env || {}), headerNames: Object.keys(keys.headers || {}), secretStorage: secret ? 'encrypted' : Object.keys(keys.env || {}).length + Object.keys(keys.headers || {}).length ? 'session' : 'none', connected: !!client?.connected, toolCount: client?.tools.length || 0, ...(client?.catalogWarnings?.length ? {catalogWarnings:client.catalogWarnings,catalogWarningCount:client.catalogWarningCount} : {}), ...(client?.negotiation ? {negotiation:client.negotiation} : {}), busy: this.busy.get(config.id) || 0, ...(this.errors.get(config.id) ? { error: this.errors.get(config.id) } : {}) });
  }
  list() { return [...this.configs.values()].map(config => this.public(config)); }
  status() { const connections = this.list(); return { count: connections.length, connected: connections.filter(c => c.connected).length, tools: connections.reduce((n,c) => n + c.toolCount, 0), connections }; }
  track(operation) { if (this.closed) return Promise.reject(fail('Tool connections are shutting down.')); const promise = Promise.resolve().then(operation); this.operations.add(promise); promise.then(() => this.operations.delete(promise), () => this.operations.delete(promise)); return promise; }
  mutate(id, operation) { return this.track(async () => { await this.init(); if (this.busy.get(id) || this.mutations.has(id)) throw fail('Stop this connection’s active tools before changing it.', 'MCP_BUSY'); this.mutations.add(id); try { return await operation(); } finally { this.mutations.delete(id); } }); }
  persist(prepare) {
    const write = this.writeChain.then(async () => {
      // Build from the last committed maps inside the write queue, so independent edits compose.
      const configs = new Map(this.configs), grants = this.grants && new Map(this.grants);
      const publish = prepare(configs, grants);
      const value = { version: 1, connections: [...configs.values()], ...(grants ? { grants: [...grants.values()] } : {}) };
      const trace=createPersistenceTrace(this.persistenceDiagnostics,'browser-settings-save'),temp = `${this.file}.${randomUUID()}.tmp`;let commitOutcome='not-attempted';
      try { await trace.run('write',()=>fs.writeFile(temp,JSON.stringify(value),{mode:0o600}),{destinationRole:'temporary'});commitOutcome='unknown';await renameWithRetry(temp,this.file,{trace});commitOutcome='rename-reported-success'; }
      finally { await trace.run('cleanup',()=>fs.unlink(temp),{sourceRole:'temporary',commitOutcome}).catch(()=>{});trace.emit({phase:'complete',outcome:commitOutcome==='rename-reported-success'?'succeeded':'failed',commitOutcome}); }
      this.configs = configs;
      if (grants) this.grants = grants;
      publish?.();
    });
    this.writeChain = write.catch(() => {});
    return write;
  }
  save(input, updateGrant) { return this.mutate(input?.id, async () => {
    const previous = this.configs.get(input?.id), config = normalizeConnection(input, previous);
    if (this.registryKind === 'browser' && !specializedBrowserConnection(config)) throw fail('Only specialized browser connections are supported.', 'BROWSER_CONNECTION_REQUIRED');
    if (!previous && this.configs.size >= 40) throw fail('Use at most 40 tool connections.');
    const old = this.secrets.get(config.id) || { env: {}, headers: {} };
    const secrets = { env: input.env === undefined ? old.env : secretMap(input.env, 'environment'), headers: input.headers === undefined ? old.headers : secretMap(input.headers, 'headers') };
    if (this.encryptSecret && this.decryptSecret && Object.keys(secrets.env).length + Object.keys(secrets.headers).length) {
      const plain = JSON.stringify(secrets), sealed = await this.encryptSecret(plain);
      if ((!Buffer.isBuffer(sealed) && typeof sealed !== 'string') || String(sealed) === plain) throw fail('Connection credentials could not be encrypted. They were not saved.');
      config.secret = { encoding: Buffer.isBuffer(sealed) ? 'base64' : 'string', data: Buffer.isBuffer(sealed) ? sealed.toString('base64') : sealed };
    }
    // Credentials are bound to this endpoint/command; changing destination requires supplying them again.
    const destination = c => JSON.stringify([c.transport,c.command,c.args,c.cwd,c.url]);
    if (previous && destination(previous) !== destination(config) && (input.env === undefined && Object.keys(old.env || {}).length || input.headers === undefined && Object.keys(old.headers || {}).length)) throw fail('Enter credentials again when changing a tool server’s destination.');
    await this.disposeClient(this.clients.get(config.id)); this.clients.delete(config.id);
    await this.persist((configs, grants) => {
      if (!configs.has(config.id) && configs.size >= 40) throw fail('Use at most 40 tool connections.');
      this.beforeConnectionChange?.(config, previous, grants);
      updateGrant?.(config, previous, grants);
      configs.set(config.id, config);
      return () => { this.secrets.set(config.id, secrets); this.errors.delete(config.id); };
    });
    this.emit('status', this.status()); return this.public(config);
  }); }
  remove(id) { return this.mutate(id, async () => {
    await this.disposeClient(this.clients.get(id)); this.clients.delete(id);
    await this.persist((configs, grants) => {
      this.beforeConnectionRemove?.(id, grants); configs.delete(id);
      return () => { this.secrets.delete(id); this.errors.delete(id); };
    });
    this.emit('status', this.status()); return { removed: true };
  }); }
  connect(id, { signal, reconnect = false } = {}) { return this.track(async () => {
    await this.init(); check(signal); if (this.closed) throw fail('Tool connections are shutting down.'); if (this.mutations.has(id)) throw fail('This tool connection is being updated. Try again when the update finishes.', 'MCP_BUSY'); const config = this.configs.get(id); if (!config || !config.enabled) throw fail('Choose an enabled tool connection.');
    if (config.secret && !this.secrets.has(id)) throw fail('Stored connection credentials could not be unlocked. Enter them again.');
    let client = this.clients.get(id);
    if (reconnect) { if (this.busy.get(id)) throw fail('Stop active tools before reconnecting.'); this.mutations.add(id); try { await this.disposeClient(client); } finally { this.mutations.delete(id); } client = null; if (this.closed) throw fail('Tool connections are shutting down.'); }
    if (client?.closed) {
      await (client.closePromise || client.close()); check(signal);
      if (this.closed) throw fail('Tool connections are shutting down.');
      // Another caller may already have replaced the retired connection.
      client = this.clients.get(id);
    }
    if (!client || client.closed) { client = new MCPClient({ config, secrets: this.secrets.get(id), fetchImpl: this.fetchImpl, spawnImpl: this.spawnImpl, protocolNegotiation:this.registryKind === 'tool' ? 'auto' : 'legacy' }); this.clients.set(id, client); client.on('status', () => this.emit('status', this.status())); }
    try { await client.start({ signal }); this.errors.delete(id); this.emit('status', this.status()); return client; }
    catch (e) { const message = this.redact(e.message); this.errors.set(id, message); this.emit('status', this.status()); throw preservedMcpError(this, e); }
  }); }
  async tools(id, { query = '', signal, allowedTools, refresh = false } = {}) {
    boundedText(query, 'Search', 256);
    if (refresh) await this.disconnect(id);
    const client = await this.connect(id, { signal });
    if (refresh || !client.tools.length) await client.refreshTools({ signal });
    const catalog = allowedTools && !allowedTools.includes('*') ? client.tools.filter(tool => allowedTools.includes(tool.name)) : client.tools;
    const matches = catalog.filter(t => `${t.name} ${t.description}`.toLowerCase().includes(query.toLowerCase())), tools = [];
    let chars = 0;
    for (const tool of matches.slice(0, 40)) {
      const size = JSON.stringify(tool).length;
      if (chars + size > 55000) break;
      tools.push(tool); chars += size;
    }
    if (!tools.length && matches.length) throw fail('This tool schema is too large to load. Configure a smaller toolset on the MCP server.');
    return this.safe({ connectionId: id, ...(client.catalogWarnings?.length ? {catalogWarnings:client.catalogWarnings,catalogWarningCount:client.catalogWarningCount} : {}), ...(client.negotiation ? {negotiation:client.negotiation} : {}), total: catalog.length, matches: matches.length, returned: tools.length, truncated: tools.length < matches.length, ...(tools.length < matches.length ? { hint: 'Narrow query to a tool name or function to load remaining schemas.' } : {}), tools });
  }
  retainStagedUpload(client, root) { const roots = this.stagedUploads.get(client) || new Set(); roots.add(root); this.stagedUploads.set(client, roots); }
  async disposeClient(client) {
    if (!client) return;
    // A previously lost connection may have left a browser process alive.
    // Preserve its staged files rather than breaking a still-open page.
    const wasLive = !client.closed;
    await client.close();
    if (!wasLive) return;
    const roots = this.stagedUploads.get(client); this.stagedUploads.delete(client);
    await Promise.allSettled([...(roots || [])].map(root => fs.rm(root, { recursive: true, force: true })));
  }
  disconnect(id) { return this.mutate(id, async () => { await this.disposeClient(this.clients.get(id)); this.clients.delete(id); this.emit('status', this.status()); return { disconnected: true }; }); }
  call(id, name, args, { signal, browserSetup = false, beforeDispatch, onDispatch } = {}) { return this.track(async () => {
    await this.init();
    const chrome = this.registryKind === 'browser' && isManagedChromeConnection(this.configs.get(id));
    if (chrome && !browserSetup && (!this.chromeBrowserClient || this.clients.get(id) !== this.chromeBrowserClient || this.chromeBrowserClient.closed || this.chromeBrowserClient.connected !== true)) throw fail('Chrome is not connected for this BLACKICE session. Use connect_chrome or Browser workspace → Connect Chrome to complete Chrome’s native connection request.', 'MCP_BROWSER_DISCONNECTED');
    this.busy.set(id, (this.busy.get(id) || 0) + 1); this.emit('status', this.status());
    try {
      const client = await this.connect(id, { signal }); check(signal);
      const value = await client.call(name, this.registryKind === 'browser' && isChromeBrowserConnection(this.configs.get(id)) ? chromeBackgroundArguments(name, args) : args, { signal, beforeDispatch, onDispatch }); check(signal);
      if (chrome && (client.closed || client.connected !== true)) this.chromeBrowserClient = null;
      return value;
    }
    catch (e) { if (chrome && (this.chromeBrowserClient?.closed || this.chromeBrowserClient?.connected !== true)) this.chromeBrowserClient = null; throw preservedMcpError(this, e); }
    finally { this.busy.set(id, Math.max(0, (this.busy.get(id) || 1) - 1)); this.emit('status', this.status()); }
  }); }
  async close() { if (this.closePromise) return this.closePromise; this.closed = true; return this.closePromise = (async () => { await Promise.allSettled([...this.clients.values()].map(client => this.disposeClient(client))); await Promise.allSettled(this.operations); await this.writeChain; })(); }
}

export function taskAgentConnectionAvailable(manager, id, config = manager.configs?.get?.(id)) {
  return config?.enabled !== false;
}

export async function connectionToolResult(manager, value, { destination, signal, onUpstreamResult } = {}) {
  // Preserve the upstream result before a requested local artifact is published.
  // A failed save must not erase an operation that the native tool completed.
  const items = [];
  let images = 0;
  for (const part of value?.content || []) {
    if (part.type === 'image') {
      const encodedCharacters = typeof part.data === 'string' ? part.data.length : null;
      const mimeType = typeof part.mimeType === 'string' ? part.mimeType.slice(0, 120) : null;
      if (/^image\/(png|jpeg|webp)$/.test(part.mimeType) && encodedCharacters !== null && encodedCharacters <= Math.ceil(ATTACHMENT_LIMITS.fileBytes / 3) * 4 && images < 2) {
        items.push({type: 'inputImage', imageUrl: `data:${part.mimeType};base64,${part.data}`});
        images++;
      } else {
        items.push({type: 'inputText', text: JSON.stringify({imageOmitted: true, mimeType, encodedCharacters,
          reason: images >= 2 ? 'inline-image-count-limit' : 'unsupported-or-oversized-image'})});
      }
    } else {
      const text = manager.redact(part.type === 'text' ? part.text : JSON.stringify(part));
      if (text) items.push({ type: 'inputText', text });
    }
  }
  if (value?.structuredContent) items.push({ type: 'inputText', text: manager.redact(JSON.stringify(value.structuredContent)) });
  if (!items.length) items.push({ type: 'inputText', text: value?.isError ? 'Connected tool reported an error.' : 'Connected tool completed.' });
  const result = { success: value?.isError !== true, contentItems: items,
    ...(manager.registryKind === 'tool' ? {mcpContentItemCount: items.length} : {}) };
  onUpstreamResult?.(result);
  if (!destination) return result;
  try {
    const savedImage = await saveToolImage(value, destination, signal);
    return { ...result, savedImage, contentItems: [...items, { type: 'inputText', text: JSON.stringify({ savedImage }) }] };
  } catch (error) {
    if (signal?.aborted || error?.name === 'AbortError') throw error;
    const artifact = {
      stage: 'image-save', status: 'failed',
      code: typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{0,119}$/.test(error.code) ? error.code : 'MCP_IMAGE_SAVE_FAILED',
      message: manager.redact(typeof error?.message === 'string' ? error.message : 'The requested image could not be saved.').slice(0, 1500),
    };
    return { ...result, success: false, artifact,
      contentItems: [{ type: 'inputText', text: JSON.stringify({ artifact }) },
        ...items.filter(item => item.type !== 'inputImage' || validatedImageSaveFailures.has(error))] };
  }
}

async function connectExistingChrome({ manager, signal, onDispatch, connectChrome }) {
  const connect = connectChrome || (await import('./chrome-browser.mjs')).registerChromeBrowser;
  return connect({ connections: manager, signal, onDispatch });
}

export function connectedBrowserIdentity(manager, connectionId, config = manager.configs?.get?.(connectionId)) {
  if (isChromeBrowserConnection(config)) return {
    browser: 'chrome', adapter: 'chrome-devtools',
    mode: /^browser-profile-/.test(connectionId) ? 'imported-profile' : isManagedChromeConnection(config) ? 'existing-session' : 'configured-profile',
  };
  if (isNeoTaskConnection(manager, connectionId)) return { browser: 'neo', adapter: 'browseros', mode: 'existing-session' };
  const client = manager.clients?.get?.(connectionId), names = new Set((client?.tools || []).map(tool => tool.name));
  if (names.has('list_pages') && names.has('take_snapshot') && names.has('new_page')) return { browser: 'chrome', adapter: 'chrome-devtools', mode: 'configured-profile' };
  return null;
}

function browserConnectionMetadata(manager, entry) {
  const identity = connectedBrowserIdentity(manager, entry.id, entry);
  if (!identity) return null;
  const client = manager.clients?.get?.(entry.id), managed = isManagedChromeConnection(entry);
  const available = entry.enabled !== false && (managed ? !!client && manager.chromeBrowserClient === client && client.connected === true && !client.closed : entry.connected === true);
  return { connectionId: entry.id, name: entry.name, ...identity, enabled: entry.enabled !== false, connected: entry.connected === true, available, toolCount: entry.toolCount || 0, accountAuthenticated: 'unknown', ...(entry.error ? { error: entry.error } : {}) };
}

/** Shared native-browser gateway for task agents, direct ChatGPT tools and CLI callers. */
export async function executeConnectedBrowser({ manager, action, connectionId, name, arguments: toolArguments = {}, query, imageOutputPath, signal, onEvent = () => {}, connectChrome } = {}) {
  check(signal);
  const receipt = { action, connectionId: connectionId || (action === 'connect_chrome' ? 'chrome-live' : null), browser: null, actionDispatched: false, outcome: 'not-dispatched' };
  if (name) receipt.toolName = name;
  const finish = result => ({ ...result, receipt, actionDispatched: receipt.actionDispatched, operationOutcome: receipt.outcome, contentItems: [...result.contentItems, { type: 'inputText', text: manager.redact(JSON.stringify({ connectedBrowser: receipt })) }] });
  let staging = null, upstreamResult = null, projectedResult = null;
  try {
    if (!manager || typeof manager.list !== 'function' || typeof manager.redact !== 'function') throw fail('Connected browser tools are unavailable.', 'MCP_BROWSER_UNAVAILABLE');
    if (!['connections','tools','call','connect_chrome'].includes(action)) throw fail('Choose connections, tools, call or connect_chrome.');
    if (imageOutputPath !== undefined && action !== 'call') throw fail('Image output path is supported only for a connected-tool call.');
    const destination = imageOutputPath === undefined ? null : await imageDestination(imageOutputPath, signal);
    await manager.init?.(); check(signal);
    if (action === 'connections') {
      const connections = manager.list().map(entry => browserConnectionMetadata(manager, entry)).filter(Boolean);
      receipt.outcome = 'observed';
      return finish({ success: true, contentItems: [{ type: 'inputText', text: manager.redact(JSON.stringify({ connections })) }] });
    }
    if (action === 'connect_chrome') {
      if (connectionId && connectionId !== 'chrome-live') throw fail('connect_chrome connects the existing chrome-live session. Use tools/call for a configured imported profile.');
      Object.assign(receipt, { browser: 'chrome', adapter: 'chrome-devtools', mode: 'existing-session' });
      onEvent({ type: 'connection.action', action, connectionId: receipt.connectionId, message: 'Connect existing Chrome session' }); check(signal);
      const value = await connectExistingChrome({ manager, signal, connectChrome, onDispatch: () => { receipt.actionDispatched = true; } });
      check(signal); receipt.outcome = 'connected';
      return finish({ success: true, contentItems: [{ type: 'inputText', text: manager.redact(JSON.stringify(value)) }] });
    }
    boundedText(connectionId, 'Connection ID', 40, true);
    const entry = manager.list().find(config => config.id === connectionId);
    if (!entry || entry.enabled === false) throw fail('Choose an enabled browser connection.', 'MCP_BROWSER_UNAVAILABLE');
    Object.assign(receipt, connectedBrowserIdentity(manager, connectionId, entry) || {});
    if (action === 'call') { boundedText(name, 'Tool name', 200, true); if (!object(toolArguments)) throw fail('Tool arguments must be an object.'); }
    onEvent({ type: 'connection.action', action, connectionId, toolName: name, message: `Connected browser · ${name || action}` }); check(signal);
    if (action === 'tools') {
      const value = await manager.tools(connectionId, { query, signal }); check(signal);
      const identity = connectedBrowserIdentity(manager, connectionId, entry);
      if (!identity) throw fail('This connection has not identified a supported browser adapter. Its tool catalog was inspected; no browser action was sent.', 'MCP_BROWSER_UNRECOGNIZED');
      Object.assign(receipt, identity, { outcome: 'observed' });
      return finish({ success: true, contentItems: [{ type: 'inputText', text: manager.redact(JSON.stringify({ ...value, ...identity, accountAuthenticated: 'unknown' })) }] });
    }
    const client = await manager.connect(connectionId, { signal }); check(signal);
    if (!client.tools?.length) await client.refreshTools({ signal });
    const identity = connectedBrowserIdentity(manager, connectionId, entry);
    if (!identity) throw fail('This connection has not identified a supported browser adapter. No browser action was sent.', 'MCP_BROWSER_UNRECOGNIZED');
    Object.assign(receipt, identity);
    if (!client.tools.some(tool => tool.name === name)) throw fail('That tool is not in the connected server’s current catalog. Discover its tools first.', 'MCP_TOOL_NOT_FOUND');
    check(signal);
    if (name === 'upload_file' && locallyLaunchedImportedChrome(entry, identity)) {
      staging = await stageChromeUpload(toolArguments, signal);
      staging.client = client;
      manager.retainStagedUpload(client, staging.root); receipt.uploadStaged = true;
    }
    const value = await manager.call(connectionId, name, staging?.arguments || toolArguments, { signal, onDispatch: () => { receipt.actionDispatched = true; if (staging) receipt.stagingRetained = true; } });
    receipt.actionDispatched = true; if (staging) receipt.stagingRetained = true;
    // A received native response remains known even when cancellation wins a later stage.
    receipt.outcome = value?.isError === true ? 'tool-error' : 'completed';
    const result = await connectionToolResult(manager, value, { destination, signal, onUpstreamResult: result => { upstreamResult = result; } });
    projectedResult = result;
    if (result.savedImage) receipt.savedImage = result.savedImage;
    check(signal);
    if (staging) result.contentItems.push({ type: 'inputText', text: 'The selected files were staged with original names and verified bytes. Chrome may read them later, so copies remain for this imported browser connection. Inspect the page to confirm site acceptance.' });
    return finish(result);
  } catch (error) {
    if (signal?.aborted || error?.name === 'AbortError') {
      const known = receipt.outcome === 'completed' || receipt.outcome === 'tool-error';
      const outcome = known ? receipt.outcome : receipt.actionDispatched ? 'unknown' : 'not-dispatched';
      const retainedResult = projectedResult || upstreamResult;
      const artifact = projectedResult?.artifact || (projectedResult?.savedImage
        ? { stage: 'image-save', status: 'saved' }
        : upstreamResult && imageOutputPath !== undefined
          ? { stage: 'image-save', status: 'cancelled', code: 'ABORT_ERR' } : null);
      const cancellation = Object.assign(abort(), {
        receipt: { ...receipt, outcome }, actionDispatched: receipt.actionDispatched, operationOutcome: outcome,
        ...(artifact ? { artifact } : {}),
      });
      if (retainedResult) cancellation.connectedBrowserResult = finish({
        ...retainedResult, ...(artifact ? { artifact } : {}),
        contentItems: retainedResult.contentItems.filter(item => artifact?.status !== 'cancelled' || item.type !== 'inputImage' || validatedImageSaveFailures.has(error)),
      });
      if (outcome === 'completed') cancellation.message = 'Connected tool cancelled after the native browser completed its operation. The completed operation will not be replayed; inspect its retained result.';
      else if (outcome === 'tool-error') cancellation.message = 'Connected tool cancelled after the native browser returned an error. Its response was retained; inspect it before deciding the next action.';
      throw cancellation;
    }
    if (receipt.outcome !== 'completed' && receipt.outcome !== 'tool-error') receipt.outcome = receipt.actionDispatched ? 'unknown' : 'not-dispatched';
    receipt.code = error?.code || 'MCP_ERROR';
    const message = typeof manager?.redact === 'function' ? manager.redact(error.message) : String(error.message);
    if (typeof manager?.redact !== 'function') return { success: false, receipt, contentItems: [{ type: 'inputText', text: message }] };
    return finish({ success: false, ...(error.authChallenge ? { authChallenge: manager.safe(error.authChallenge) } : {}), contentItems: [{ type: 'inputText', text: error.authChallenge ? manager.redact(JSON.stringify({ message, authChallenge: error.authChallenge })) : message }] });
  } finally {
    if (staging && !receipt.actionDispatched) { manager.stagedUploads.get(staging.client)?.delete(staging.root); await fs.rm(staging.root, { recursive: true, force: true }).catch(() => {}); }
  }
}
