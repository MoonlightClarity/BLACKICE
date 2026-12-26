import { spawn as nodeSpawn } from 'node:child_process';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { prepareAccountContinuity, resolveAccountFinalReview } from './account-acp-protocol.mjs';
import { createAccountToolBridge, bindingPurpose } from './account-acp-tools.mjs';
import { tokenUsageMeasurement, aggregateTokenUsage } from '../public/token-usage.mjs';
import { createPromptGateway } from './prompt-gateway.mjs';

export const CLAUDE_ACCOUNT = 'claude-code-account';
const threadPrefix = 'claude_code_';
const unavailable = message => Object.assign(new Error(message), {code:'PROVIDER_UNAVAILABLE'});
const cancelled = () => Object.assign(new Error('Claude Code turn was cancelled.'), {name:'AbortError', code:'ABORT_ERR'});
const validIdentifier = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\x00-\x20\x7f]/.test(value);
const encode = value => Buffer.from(value).toString('base64url');
const INSTALL_HINT = 'Install the official Claude Code CLI (claude) and sign in with claude auth login.';
const MAX_LINE_CHARS = 32 * 1024 * 1024;

export function claudeCodeThread(threadId) {
  if (!threadId?.startsWith(threadPrefix)) return undefined;
  const parts = threadId.slice(threadPrefix.length).split('.');
  const [model, sessionId] = parts.map(part => Buffer.from(part, 'base64url').toString('utf8'));
  if (parts.length !== 2 || !validIdentifier(model) || !validIdentifier(sessionId)
      || parts[0] !== encode(model) || parts[1] !== encode(sessionId)) throw Error('Invalid Claude Code conversation ID.');
  return {model, sessionId};
}

async function isFile(file) {
  try { return (await stat(file)).isFile(); }
  catch (cause) {
    if (cause.code !== 'ENOENT' && cause.code !== 'ENOTDIR') throw cause;
    return false;
  }
}

// The npm launcher is a .cmd shim around a native binary. Run the binary itself,
// so arguments never pass through a Windows command shell.
export async function claudeCodeCommand({env = process.env, platform = process.platform, home = homedir()} = {}) {
  const directories = [path.join(home, '.local', 'bin'), ...(env.PATH || env.Path || '').split(path.delimiter)]
    .filter(dir => path.isAbsolute(dir));
  for (const dir of directories) {
    const candidates = platform === 'win32'
      ? [path.join(dir, 'claude.exe'), path.join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe')]
      : [path.join(dir, 'claude')];
    for (const file of candidates) if (await isFile(file)) return file;
  }
  throw unavailable(INSTALL_HINT);
}

/** Run one owned CLI process. JSON lines go to onMessage; the full stdout is returned. */
async function runCli({args, input = '', cwd, signal, onMessage, exchange, spawn = nodeSpawn, command, env}) {
  signal?.throwIfAborted();
  const file = command || await claudeCodeCommand();
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, {cwd, windowsHide:true, stdio:['pipe','pipe','pipe'],
      env:{...process.env, MCP_TOOL_TIMEOUT:'86400000', ENABLE_TOOL_SEARCH:'false', ...env}});
    const decoder = new StringDecoder('utf8');
    let stdout = '', buffer = '', stderr = '', failure;
    const replies = new Map();
    const stop = cause => { failure ||= cause; try { child.kill(); } catch { /* The close event settles the turn. */ } };
    const abort = () => stop(signal.reason || cancelled());
    signal?.addEventListener('abort', abort, {once:true});
    const line = text => {
      if (!onMessage || failure || !text.trim()) return;
      let message;
      try { message = JSON.parse(text); } catch { return; }
      const reply = message.type === 'control_response' && replies.get(message.response?.request_id);
      if (reply) { replies.delete(message.response.request_id); reply(message.response); }
      try { onMessage(message); } catch (cause) { stop(cause); }
    };
    child.stdout.on('data', chunk => {
      const text = decoder.write(chunk);
      if (!onMessage) stdout += text;
      else {
        buffer += text;
        const lines = buffer.split('\n');
        buffer = lines.pop();
        lines.forEach(line);
      }
      if (stdout.length + buffer.length > MAX_LINE_CHARS) stop(Error('Claude Code returned more output than expected.'));
    });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
    child.stdin.on('error', () => { /* An early exit is reported by close. */ });
    child.on('error', cause => { failure ||= unavailable('Claude Code could not start: ' + cause.message); });
    child.on('close', code => {
      signal?.removeEventListener('abort', abort);
      line(buffer + decoder.end());
      if (failure) reject(failure);
      else resolve({code, stdout, stderr:stderr.trim()});
    });
    if (!exchange) { child.stdin.end(input); return; }
    // A conversation over the control channel: each request waits for its own reply.
    child.stdin.write(input);
    const ask = (id, request, ms = 15_000) => new Promise((done, fail) => {
      const timer = setTimeout(() => { replies.delete(id); fail(Error('Claude Code did not answer ' + request.subtype + '.')); }, ms);
      replies.set(id, response => { clearTimeout(timer); done(response); });
      child.stdin.write(JSON.stringify({type:'control_request', request_id:id, request}) + '\n');
    });
    Promise.resolve().then(() => exchange({ask})).catch(() => { /* The catalog stays usable without it. */ })
      .finally(() => { try { child.stdin.end(); } catch { /* close settles. */ } });
  });
}

async function accountStatus({run, cwd}) {
  const result = await run({args:['auth', 'status', '--json'], cwd, signal:AbortSignal.timeout(45_000)});
  try { return JSON.parse(result.stdout); }
  catch { throw unavailable('Claude Code did not report its sign-in status. Update it with claude update.'); }
}

export async function claudeCodeCatalog({run = runCli} = {}) {
  const cwd = await mkdtemp(path.join(tmpdir(), 'blackice-claude-catalog-'));
  try {
    if ((await accountStatus({run, cwd})).loggedIn !== true)
      throw unavailable('Sign in to Claude Code with claude auth login, then refresh its models.');
    let response, initialized;
    const ready = new Promise(done => { initialized = done; });
    const windows = new Map();
    await run({
      args:['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
        '--tools', '', '--strict-mcp-config', '--no-session-persistence'],
      input:JSON.stringify({type:'control_request', request_id:'models', request:{subtype:'initialize'}}) + '\n',
      cwd, signal:AbortSignal.timeout(60_000),
      onMessage:message => {
        if (message.type === 'control_response' && message.response?.request_id === 'models') { response = message.response.response; initialized(); }
      },
      // The CLI knows each model's real window; reading it costs no turn and no tokens.
      exchange:async ({ask}) => {
        await Promise.race([ready, new Promise(done => setTimeout(done, 20_000))]);
        for (const row of response?.models || []) {
          if (!validIdentifier(row?.value) || row.value.includes('::')) continue;
          try {
            if ((await ask('set-' + row.value, {subtype:'set_model', model:row.value})).subtype !== 'success') continue;
            const usage = await ask('window-' + row.value, {subtype:'get_context_usage'});
            const tokens = usage.response?.rawMaxTokens ?? usage.response?.maxTokens;
            if (usage.subtype === 'success' && Number.isSafeInteger(tokens) && tokens >= 4096) windows.set(row.value, tokens);
          } catch { /* This model keeps an unresolved window. */ }
        }
      }
    });
    const models = (response?.models || []).filter(row => validIdentifier(row?.value) && !row.value.includes('::')).map(row => ({
      id:row.value,
      name:typeof row.displayName === 'string' && row.displayName.trim() ? row.displayName : row.value,
      ...(row.supportsEffort && Array.isArray(row.supportedEffortLevels) && {effortOptions:row.supportedEffortLevels}),
      ...(windows.has(row.value) && {contextWindowTokens:windows.get(row.value)})
    }));
    if (!models.length) throw unavailable('Claude Code returned no selectable models. Update it with claude update, then refresh.');
    return {source:'Claude Code', models};
  } finally { await rm(cwd, {recursive:true, force:true, maxRetries:3}); }
}

const qualified = model => CLAUDE_ACCOUNT + '::' + model;

export function claudeCodePickerRows(catalog) {
  return (catalog?.models || []).map(model => ({
    id:qualified(model.id), model:qualified(model.id), displayName:model.name,
    providerId:CLAUDE_ACCOUNT, providerName:'Claude Code', providerType:'subscription-cli',
    ...(model.effortOptions?.length
      ? {supportsReasoningSelection:true, supportedReasoningEfforts:model.effortOptions, providerDefaultEffort:true}
      : {supportsReasoningSelection:false}),
    ...(model.contextWindowTokens && {contextWindowTokens:model.contextWindowTokens, contextWindowSource:'runtime-reported'}),
    supportsImages:false, supportsTools:true, available:true
  }));
}

function selectTurnModel(model, effort, prior, catalog) {
  if (!validIdentifier(model)) throw unavailable('Invalid Claude Code model selection.');
  if (prior && prior.model !== model) throw unavailable('The Claude Code conversation belongs to a different model.');
  if (effort == null || effort === 'inherit' || effort === 'default') return {model};
  const row = catalog?.models?.find(item => item.id === model);
  if (!row?.effortOptions?.includes(effort)) throw unavailable('Claude Code does not offer the selected reasoning effort for this model.');
  return {model, effort};
}

// Claude Code names MCP tools mcp__<server>__<tool>.
function toolInstructions(bridge) {
  if (!bridge?.toolBindings.length) return '';
  return ['Use the attached blackice MCP server for these BLACKICE tools. They are the only tools in this session.',
    ...bridge.toolBindings.map(binding =>
      (binding.namespace ? binding.namespace + '.' + binding.name : binding.name) + ' = mcp__blackice__' + binding.remoteName + bindingPurpose(binding))].join('\n');
}

function usageFrom(raw) {
  if (!raw) return undefined;
  const count = value => Number.isFinite(value) ? value : 0;
  const inputTokens = count(raw.input_tokens) + count(raw.cache_read_input_tokens) + count(raw.cache_creation_input_tokens);
  const outputTokens = count(raw.output_tokens);
  return tokenUsageMeasurement({inputTokens, outputTokens, totalTokens:inputTokens + outputTokens,
    cachedInputTokens:count(raw.cache_read_input_tokens)});
}

const failureText = (result, stderr) => {
  const text = [result?.result, ...(result?.errors || []), stderr].find(value => typeof value === 'string' && value.trim());
  return text ? String(text).slice(0, 2000) : 'The CLI ended without a response.';
};

// A spent plan limit is not an outage: say when it can work again so a Goal
// waits instead of starting a turn that must fail.
export function claudeLimitError(text, now = Date.now()) {
  const message = 'Claude Code did not finish the turn: ' + text;
  if (!/you(?:'|\u2019)ve hit your [^\n\u00b7]{0,40}\blimit\b|out of usage credits/i.test(text)) return null;
  let seconds = 900;
  // A reset with a date is more than a day away, so only a bare time is read.
  const reset = text.match(/\bresets (\d{1,2})(?::(\d{2}))?\s*([ap]m)\s*\(([^)]+)\)/i);
  if (reset) try {
    const [hour, minute] = new Intl.DateTimeFormat('en-US', {timeZone:reset[4], hour:'2-digit', minute:'2-digit', hourCycle:'h23'})
      .format(now).split(':').map(Number);
    const target = (Number(reset[1]) % 12 + (/pm/i.test(reset[3]) ? 12 : 0)) * 60 + Number(reset[2] || 0);
    seconds = ((target - hour * 60 - minute + 1440) % 1440 || 1) * 60;
  } catch {}
  return Object.assign(Error(message + ' Wait ' + seconds + ' seconds before trying again.'), {code:'PROVIDER_RATE_LIMIT'});
}

export async function runClaudeCodeAgent(options, {run = runCli, catalog} = {}) {
  if (options.hostOnlyTools || options.responseOnly || options.benchmarkTrace)
    throw Object.assign(Error('Claude Code does not expose a verified host-only analytical or task session.'), {code:'HOST_ONLY_TRANSPORT_UNSUPPORTED'});
  if (options.inputImages?.length || (options.serviceTier && options.serviceTier !== 'default'))
    throw unavailable('Claude Code account chats support text conversations at the default service tier.');
  const signals = [options.signal, options.timeoutMs && AbortSignal.timeout(options.timeoutMs)].filter(Boolean);
  const signal = signals.length ? AbortSignal.any(signals) : undefined;
  const prior = claudeCodeThread(options.threadId);
  const target = selectTurnModel(options.model, options.effort, prior, catalog);
  const cwd = path.resolve(options.cwd || process.cwd());
  const meta = {turnId:randomUUID(), model:qualified(options.model), providerId:CLAUDE_ACCOUNT, ...(target.effort && {effort:target.effort})};
  const emit = event => options.onEvent?.({...meta, ...event, at:new Date().toISOString()});
  // --tools "" removes Claude Code's own tools, so every action runs through BLACKICE.
  const baseArgs = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--model', target.model, ...(target.effort ? ['--effort', target.effort] : []),
    '--tools', '', '--strict-mcp-config', '--permission-mode', 'dontAsk'];
  const continuityPrefix = await prepareAccountContinuity({
    continuity:options.continuity, threadId:options.threadId, signal,
    summarize:async partPrompt => {
      let result;
      const finished = await run({args:[...baseArgs, '--no-session-persistence'], input:partPrompt, cwd, signal,
        onMessage:message => { if (message.type === 'result') result = message; }});
      if (!result || result.is_error) {
        const detail = failureText(result, finished.stderr);
        throw claudeLimitError(detail) || unavailable('Claude Code continuity summary failed: ' + detail);
      }
      return String(result.result || '').trim();
    }
  });
  const idleTimeoutMs = Number.isSafeInteger(options.providerIdleTimeoutMs) && options.providerIdleTimeoutMs > 0
    ? options.providerIdleTimeoutMs : null;
  let activeToolCalls = 0, idleTimer = null, idleController = null;
  const clearIdle = () => { if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; } };
  const armIdle = () => {
    clearIdle();
    if (!idleTimeoutMs || !idleController || idleController.signal.aborted || activeToolCalls > 0) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (activeToolCalls === 0 && idleController && !idleController.signal.aborted) {
        idleController.abort(Object.assign(
          Error(`Claude Code sent no output for ${idleTimeoutMs} ms.`),
          { code: 'PROVIDER_IDLE_TIMEOUT' },
        ));
      }
    }, idleTimeoutMs);
  };
  const trackedToolCall = typeof options.onToolCall === 'function' ? async (call, ctx) => {
    activeToolCalls++;
    clearIdle();
    try { return await options.onToolCall(call, ctx); }
    finally {
      activeToolCalls = Math.max(0, activeToolCalls - 1);
      if (activeToolCalls === 0) armIdle();
    }
  } : undefined;
  const scratch = await mkdtemp(path.join(tmpdir(), 'blackice-claude-turn-'));
  let bridge;
  try {
    if (options.dynamicTools?.length) bridge = await createAccountToolBridge({
      tools:options.dynamicTools, signal, onToolCall:trackedToolCall,
      onToolResultDelivered:options.onToolResultDelivered, onEvent:emit,
      providerLabel:'Claude Code'
    });
    const sessionArgs = [...baseArgs];
    // Both values travel in private files: one carries the bridge token, the other can exceed the command-line limit.
    if (bridge) {
      const config = path.join(scratch, 'mcp.json');
      await writeFile(config, JSON.stringify({mcpServers:{blackice:{type:'http', url:bridge.server.url,
        headers:Object.fromEntries(bridge.server.headers.map(({name, value}) => [name, value]))}}}), {mode:0o600});
      sessionArgs.push('--mcp-config', config, '--allowedTools', 'mcp__blackice');
    }
    const instructions = [options.developerInstructions,
      options.outputSchema && 'Return JSON matching this schema: ' + JSON.stringify(options.outputSchema),
      toolInstructions(bridge)].filter(Boolean).join('\n\n');
    if (instructions) {
      const file = path.join(scratch, 'instructions.md');
      await writeFile(file, instructions, {mode:0o600});
      // Without this, a resumed session keeps the instructions from its first turn.
      // BLACKICE instructions replace Claude Code's default prompt, which describes tools this run does not have.
      // vendorPrompt keeps that default and appends, for an owner who moved SOUL.md out of the system role.
      // When Prompt Gateway is enabled, never append vendor prompt.
      const useAppend = options.vendorPrompt && options.promptGateway !== true;
      sessionArgs.push(useAppend ? '--append-system-prompt-file' : '--system-prompt-file', file, '--system-prompt-snapshot', 'off');
    }
    let gateway;
    if (options.promptGateway === true) {
      gateway = await createPromptGateway({
        route: CLAUDE_ACCOUNT,
        upstreamOrigin: process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com',
        soleSystemPrompt: instructions,
        gatewayConfig: options.promptGatewayConfig || null,
      });
    }
    try {
    let sessionId = prior?.sessionId || randomUUID(), resume = Boolean(prior);
    meta.threadId = options.threadId || threadPrefix + encode(options.model) + '.' + encode(sessionId);
    emit({type:'thread', resumed:resume});
    let prompt = [continuityPrefix, options.prompt].filter(Boolean).join('\n\n');
    let reviewPasses = 0, usage, output, itemId, streamThoughts = '';
    const streamSystemInjections = [];
    for (;;) {
      let result, text = '', finished;
      itemId = randomUUID();
      idleController = idleTimeoutMs ? new AbortController() : null;
      const turnSignals = [signal, idleController?.signal].filter(Boolean);
      const turnSignal = turnSignals.length ? AbortSignal.any(turnSignals) : undefined;
      armIdle();
      try {
        finished = await run({
          args:[...sessionArgs, resume ? '--resume' : '--session-id', sessionId], input:prompt, cwd, signal:turnSignal,
          ...(gateway ? { env: { ANTHROPIC_BASE_URL: gateway.url } } : {}),
          onMessage:message => {
            armIdle();
            if (message.parent_tool_use_id) return;
          if (message.type === 'system' && message.subtype === 'init' && bridge
              && message.mcp_servers?.find(row => row.name === 'blackice')?.status === 'failed')
            throw unavailable('Claude Code could not connect to the BLACKICE tools.');
          if (message.type === 'system' && message.subtype !== 'init') {
            const sysText = typeof message.content === 'string'
              ? message.content
              : typeof message.message === 'string'
                ? message.message
                : typeof message.text === 'string'
                  ? message.text
                  : (Array.isArray(message.content) ? message.content.map(b => b?.text || '').filter(Boolean).join('\n') : '');
            if (sysText && sysText.trim()) {
              streamSystemInjections.push({
                kind: 'mid-turn-system-message',
                tag: `role:system${message.subtype ? ':' + message.subtype : ''}`,
                source: CLAUDE_ACCOUNT,
                direction: 'inbound-response',
                stripped: false,
                text: sysText.trim().slice(0, 12000),
                at: new Date().toISOString(),
              });
            }
            return;
          }
          if (message.type === 'result') { result = message; return; }
          if (message.type !== 'stream_event') return;
          const event = message.event;
          if (event?.type === 'content_block_start' && event.content_block?.type === 'tool_use') {
            // Text before a tool call is a preamble, not the final answer.
            if (text.trim()) emit({type:'message', phase:'commentary', itemId, text:text.trim()});
            text = '';
            itemId = randomUUID();
          } else if (event?.type === 'content_block_delta' && event.delta?.type === 'thinking_delta' && event.delta.thinking) {
            streamThoughts += event.delta.thinking;
          } else if (event?.type === 'content_block_delta' && event.delta?.type === 'text_delta' && event.delta.text) {
            text += event.delta.text;
            if (!options.onBeforeFinal) emit({type:'delta', itemId, delta:event.delta.text});
          }
        }
      });
      } finally {
        clearIdle();
        idleController = null;
      }
      await bridge?.settle();
      if (!result || result.is_error || result.subtype !== 'success') {
        const detail = failureText(result, finished.stderr);
        throw claudeLimitError(detail) || unavailable('Claude Code did not finish the turn: ' + detail);
      }
      output = (text.trim() || String(result.result || '')).trim();
      if (!output) throw Error('Claude Code returned an empty response.');
      const measured = usageFrom(result.usage);
      if (measured) {
        usage = usage ? aggregateTokenUsage([usage, measured]) : measured;
        emit({type:'usage', usage});
      }
      const review = await resolveAccountFinalReview({
        onBeforeFinal:options.onBeforeFinal,
        candidate:{...meta, output, responseId:itemId, signal, usage},
        emit, passes:reviewPasses, signal
      });
      if (!review.continue) break;
      reviewPasses = review.passes;
      prompt = review.prompt;
      resume = true;
    }
    emit({type:'message', phase:'final_answer', text:output, itemId});
    const trace = gateway?.getTrace?.();
    const rawThoughts = trace ? (trace.rawThoughts || streamThoughts || '').trim() : '';
    const wireAudit = trace?.wireAudit || null;
    const injectedSystemInstructions = [
      ...(Array.isArray(trace?.injectedSystemInstructions) ? trace.injectedSystemInstructions : []),
      ...streamSystemInjections,
    ];
    if ((trace && (rawThoughts || wireAudit)) || injectedSystemInstructions.length) {
      emit({type:'reasoning.trace', rawThoughts, wireAudit, ...(injectedSystemInstructions.length ? { injectedSystemInstructions } : {})});
    }
    return {
      ...meta,
      output,
      usage,
      ...(rawThoughts ? { rawThoughts } : {}),
      ...(wireAudit ? { wireAudit } : {}),
      ...(injectedSystemInstructions.length ? { injectedSystemInstructions } : {}),
    };
    } finally {
      await gateway?.close();
    }
  } finally {
    try { await bridge?.close(); } finally { await rm(scratch, {recursive:true, force:true, maxRetries:3}); }
  }
}
