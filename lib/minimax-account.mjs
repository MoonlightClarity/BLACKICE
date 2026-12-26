import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  AccountAcpConnection,
  formatAcpIncompleteError,
  prepareAccountContinuity,
  resolveAccountFinalReview,
  runAcpTextTurn,
} from './account-acp-protocol.mjs';
import { readMiniMaxModelMetadata } from './minimax-model-metadata.mjs';
import { createAccountToolBridge, bindingPurpose } from './account-acp-tools.mjs';
import { createPromptGateway } from './prompt-gateway.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PROMPT_GATEWAY_PRELOAD_URL = pathToFileURL(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'prompt-gateway-preload.mjs'),
).href;

export const MINIMAX_ACCOUNT = 'minimax-account';
const threadPrefix = 'minimax_account_';
const unavailable = message => Object.assign(new Error(message), {code:'PROVIDER_UNAVAILABLE'});
const validIdentifier = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\x00-\x20\x7f]/.test(value);
const encode = value => Buffer.from(value).toString('base64url');

export function miniMaxThread(threadId) {
  if (!threadId?.startsWith(threadPrefix)) return undefined;
  const parts = threadId.slice(threadPrefix.length).split('.');
  const [model, sessionId] = parts.map(part => Buffer.from(part, 'base64url').toString('utf8'));
  if (parts.length !== 2 || !validIdentifier(model) || !validIdentifier(sessionId)
      || parts[0] !== encode(model) || parts[1] !== encode(sessionId)) throw Error('Invalid MiniMax conversation ID.');
  return {model, sessionId};
}

async function fileSize(file) {
  try {
    const info = await stat(file);
    return info.isFile() ? info.size : undefined;
  } catch (cause) {
    if (cause.code !== 'ENOENT' && cause.code !== 'ENOTDIR') throw cause;
    return undefined;
  }
}

async function installText(file, limit) {
  const size = await fileSize(file);
  if (size === undefined) return undefined;
  if (size > limit) throw unavailable('MiniMax Code installation metadata exceeds its expected size.');
  return (await readFile(file, 'utf8')).replace(/^\uFEFF/, '');
}

// A verified Node runtime next to an installation. The launcher names the
// exact runtime the installer chose; this is the fallback when it cannot.
async function nodeRuntime(directories) {
  for (const dir of directories) {
    if (!path.isAbsolute(dir)) continue;
    const node = path.join(dir, 'node.exe');
    if (await fileSize(node) !== undefined) return node;
  }
}

async function packageEntry(prefix) {
  const pkg = path.join(prefix, 'node_modules', '@minimax-ai', 'code');
  const text = await installText(path.join(pkg, 'package.json'), 1024 * 1024);
  if (text === undefined) return;
  const metadata = JSON.parse(text);
  if (metadata.name !== '@minimax-ai/code' || !['cli.js','./cli.js'].includes(metadata.bin?.mcode)) return;
  const entry = path.join(pkg, 'cli.js');
  if (await fileSize(entry) !== undefined) return entry;
}

export async function windowsMiniMaxCommand(directories) {
  const bins = [...new Set(directories.filter(dir => path.isAbsolute(dir)))];
  for (const dir of bins) {
    const binary = path.join(dir, 'mcode.exe');
    if (await fileSize(binary) !== undefined) return [binary, ['acp']];
    if (await fileSize(path.join(dir, 'mcode.cmd')) !== undefined) {
      const current = await installText(path.join(dir, 'current'), 512);
      if (current !== undefined) {
        const release = current.trim();
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,190}$/.test(release)) throw unavailable('Invalid MiniMax Code release pointer.');
        const active = path.join(dir, 'releases', release);
        const cli = await packageEntry(active);
        // Read the Windows installer's literal UTF-8 launcher to find its chosen Node runtime.
        // Execute the verified JS entry directly, without evaluating the PowerShell launcher.
        const launcher = await installText(path.join(active, '.mcode-launcher.ps1'), 16384);
        const command = /^& '((?:[^'\r\n]|'')+)' \(Join-Path \$PSScriptRoot 'node_modules\\@minimax-ai\\code\\cli\.js'\) @args\r?$/m.exec(launcher || '');
        const node = command?.[1].replaceAll("''", "'");
        if (cli && node && path.isAbsolute(node) && path.basename(node).toLowerCase() === 'node.exe' && await fileSize(node) !== undefined)
          return [node, [cli, 'acp']];
        // The installer changed its launcher. Its verified package still
        // works, so start it with a verified Node runtime instead of
        // refusing to run MiniMax Code at all.
        const fallback = cli ? await nodeRuntime([active, dir, ...bins]) : undefined;
        if (fallback) return [fallback, [cli, 'acp']];
        throw unavailable('The active MiniMax Code release has an invalid launcher, package or Node runtime. Repair its installation.');
      }
    }
    const cli = await packageEntry(dir);
    if (!cli) continue;
    const node = await nodeRuntime([dir, ...bins]);
    if (node) return [node, [cli, 'acp']];
  }
  throw unavailable('Install the official MiniMax Code CLI (mcode) and sign in with mcode login.');
}

async function miniMaxCommand() {
  const installRoot = process.env.MCODE_INSTALL_DIR || path.join(homedir(), '.minimax-code');
  const bins = [path.join(installRoot, 'bin'), ...(process.env.PATH || '').split(path.delimiter)];
  if (process.platform === 'win32') return windowsMiniMaxCommand([installRoot, ...bins]);
  for (const dir of bins.filter(dir => path.isAbsolute(dir))) {
    const file = path.join(dir, 'mcode');
    if (await fileSize(file) !== undefined) return [file, ['acp']];
  }
  throw unavailable('Install the official MiniMax Code CLI (mcode) and sign in with mcode login.');
}

async function connect({cwd, onRequest, env, nodeImportUrl}) {
  const [command, args] = await miniMaxCommand();
  const isNode = /^node(?:\.exe)?$/i.test(path.basename(command));
  const spawnArgs = isNode && nodeImportUrl ? ['--import', nodeImportUrl, ...args] : args;
  return new AccountAcpConnection({command, cwd, env:env || process.env, onRequest,
    spawnImpl:(file, ignored, settings) => spawn(file, spawnArgs, settings)});
}

function choices(state, id) {
  const option = state?.configOptions?.find(item => item.id === id && item.type === 'select');
  const options = (option?.options || []).flatMap(item => Array.isArray(item.options) ? item.options : [item]);
  return {current:option?.currentValue, options};
}

async function select(connection, state, sessionId, id, value, signal) {
  const current = choices(state, id);
  if (!current.options.some(item => item.value === value)) throw unavailable('MiniMax Code did not offer the selected ' + id + '. Refresh its models and settings.');
  if (current.current === value) return state;
  const next = await connection.request('session/set_config_option', {sessionId, configId:id, value}, {signal});
  if (choices(next, id).current !== value) throw unavailable('MiniMax Code did not confirm the selected ' + id + '.');
  return next;
}

async function initialize(connection, signal) {
  const result = await connection.initialize({signal});
  if (result?.protocolVersion !== 1) throw unavailable('Unsupported MiniMax Code ACP protocol version.');
  return result.agentCapabilities || {};
}

async function accountModelMetadata({cwd}) {
  const [command, acpArgs] = await miniMaxCommand();
  return readMiniMaxModelMetadata({command, args:[...acpArgs.slice(0, -1), 'app-server', '--stdio'], cwd});
}

function accountModelChoices(rows, metadata) {
  const byModel = new Map(metadata.map(row => [
    'm:' + encodeURIComponent(row.providerId) + ':' + encodeURIComponent(row.modelId), row
  ]));
  const models = [], unavailableModels = [];
  for (const row of rows) {
    if (!validIdentifier(row.value) || row.value.includes('::')) continue;
    const id = row.value;
    const name = typeof row.name === 'string' && row.name.trim() ? row.name : id;
    // ACP identifies choices by encoded provider, model and explicit variant. The
    // same model name can belong to two accounts with different thinking modes.
    const choice = /^(m:[^:]+:[^:]+):(?:u|v:([^:]*))$/.exec(id);
    const capability = byModel.get(choice?.[1]);
    const variant = choice?.[2];
    let reason;
    if (!capability) reason = 'MiniMax Code did not confirm ' + name + ' in its account catalog. Refresh MiniMax Code or choose a listed model.';
    else if (capability.enabled === false) reason = 'MiniMax Code has disabled ' + name + ' for this account. Choose an available model.';
    else if (capability.mode === 'forced_on' && (variant === '' || variant === 'none-thinking'))
      reason = 'MiniMax Code requires thinking for ' + capability.modelId + '. Choose its thinking variant or another available model.';
    else if (capability.mode === 'forced_off' && variant === 'thinking')
      reason = 'MiniMax Code disables thinking for ' + capability.modelId + '. Choose its standard variant or another available model.';
    if (reason) unavailableModels.push({id, name, reason});
    else models.push({id, name, ...(capability.mode && {thinkingMode:capability.mode}),
      ...(capability.defaultThinking != null && {defaultThinking:capability.defaultThinking}),
      ...(capability.effortOptions && {effortOptions:capability.effortOptions}),
      ...(capability.defaultEffort && {defaultEffort:capability.defaultEffort}),
      ...(capability.contextWindowTokens && {contextWindowTokens:capability.contextWindowTokens})});
  }
  if (!models.length && !unavailableModels.length)
    throw unavailable('MiniMax Code returned no selectable models. Sign in with mcode login and refresh.');
  return {source:'MiniMax Code', models, ...(unavailableModels.length && {unavailableModels})};
}

export async function miniMaxCatalog({open = connect, readMetadata = accountModelMetadata} = {}) {
  const cwd = await mkdtemp(path.join(tmpdir(), 'blackice-minimax-catalog-'));
  let connection;
  try {
    connection = await open({cwd});
    await initialize(connection);
    const state = await connection.request('session/new', {cwd, mcpServers:[]});
    const rows = choices(state, 'model').options;
    // A provisional ACP session acknowledges options that the runtime may reject.
    // Its public ListModels API supplies the account's effective thinking policy.
    return accountModelChoices(rows, await readMetadata({cwd}));
  } finally {
    try { await connection?.close(); } finally { await rm(cwd, {recursive:true,force:true,maxRetries:3}); }
  }
}

const qualified = model => MINIMAX_ACCOUNT + '::' + model;
const inheritedEffort = effort => effort == null || effort === 'inherit';

// BLACKICE stores graded efforts. For this binary ACP control, none and medium
// encode Off and On. Only the native model choice is sent to MiniMax Code.
function variant(id) {
  const match = /^(m:[^:]+:[^:]+):v:(|none-thinking|thinking)$/.exec(id);
  return match && { family:match[1], effort:match[2] === 'thinking' ? 'medium' : 'none' };
}

export function miniMaxPickerRows(catalog) {
  const models = catalog?.models || [];
  const families = new Map();
  for (const model of models) {
    const choice = variant(model.id);
    if (model.thinkingMode !== 'switchable' || !choice) continue;
    const members = families.get(choice.family) || [];
    members.push(model);
    families.set(choice.family, members);
  }
  const rows = [];
  for (const model of models) {
    const choice = variant(model.id);
    const family = choice && families.get(choice.family);
    const off = family?.find(item => item.id.endsWith(':v:')) || family?.find(item => variant(item.id).effort === 'none');
    const on = family?.find(item => variant(item.id).effort === 'medium');
    const grades = (model.effortOptions || []).filter(effort => effort !== 'default');
    let displayName = model.name;
    let controls = { supportsReasoningSelection:false };
    if (off && on) {
      if (off !== model) continue;
      displayName = off.name;
      controls = { reasoningToggle:true, supportsReasoningSelection:true,
        supportedReasoningEfforts:['none','medium'], defaultReasoningEffort:model.defaultThinking ? 'medium' : 'none',
        reasoningAliases:family.filter(item => item !== off).map(item => ({id:qualified(item.id),effort:variant(item.id).effort})) };
    } else if (grades.length && model.thinkingMode !== 'forced_off' && choice?.effort !== 'none') {
      controls = {supportsReasoningSelection:true, supportedReasoningEfforts:grades,
        providerDefaultEffort:model.effortOptions.includes('default'),
        ...(model.defaultEffort && {defaultReasoningEffort:model.defaultEffort})};
    } else if (model.thinkingMode === 'forced_on' || model.thinkingMode === 'forced_off' || choice) {
      controls.reasoningToggle = true;
      controls.reasoningDefaultEnabled = model.thinkingMode === 'forced_on' || model.thinkingMode !== 'forced_off' && choice?.effort === 'medium';
    }
    rows.push({id:qualified(model.id), model:qualified(model.id), displayName,
      providerId:MINIMAX_ACCOUNT, providerName:'MiniMax Code', providerType:'subscription-cli',
      ...controls, ...(model.contextWindowTokens && {contextWindowTokens:model.contextWindowTokens, contextWindowSource:'provider-reported'}),
      supportsImages:false, supportsTools:true, available:true});
  }
  return rows;
}

function selectTurnModel(model, effort, prior, catalog) {
  if (!validIdentifier(model)) throw unavailable('Invalid MiniMax model selection.');
  const id = qualified(model);
  const row = miniMaxPickerRows(catalog).find(item => item.id === id || item.reasoningAliases?.some(alias => alias.id === id));
  const variants = row?.reasoningAliases
    ? [{id:row.id, effort:'none'}, ...row.reasoningAliases] : [];
  if (prior && prior.model !== model && !variants.some(item => item.id === qualified(prior.model)))
    throw unavailable('The MiniMax conversation belongs to a different model.');
  const useDefault = inheritedEffort(effort) || effort === 'default';
  if (row?.supportsReasoningSelection && !row.reasoningToggle) {
    const offered = [...row.supportedReasoningEfforts];
    if (row.providerDefaultEffort) offered.push('default');
    // Loading a conversation preserves its native effort. Explicit Default resets it.
    let selected = effort;
    if (inheritedEffort(effort)) selected = prior ? undefined : row.defaultReasoningEffort;
    else if (effort === 'default' && !row.providerDefaultEffort) {
      if (!row.defaultReasoningEffort) throw unavailable('MiniMax Code did not declare a default effort for this model.');
      selected = row.defaultReasoningEffort;
    }
    if (selected != null && !offered.includes(selected)) throw unavailable('MiniMax Code does not offer the selected reasoning effort for this model.');
    return {model, effort:selected, offered};
  }
  if (!variants.length) {
    const fixed = row?.reasoningToggle ? (row.reasoningDefaultEnabled ? 'medium' : 'none') : undefined;
    if (!useDefault && effort !== fixed) throw unavailable('MiniMax Code does not offer the selected reasoning setting for this model.');
    return {model, effort:fixed};
  }
  const exact = variants.find(item => item.id === id);
  // The stable family route uses the native standard variant ID even when thinking defaults on.
  // An explicit historical variant still carries its original setting.
  const wanted = useDefault ? (id === row.id ? row.defaultReasoningEffort : exact.effort) : effort;
  const selected = variants.find(item => item.effort === wanted);
  if (!selected) throw unavailable('MiniMax Code offers Off and On for this model. Choose one of these reasoning settings.');
  return {model:selected.id.slice(MINIMAX_ACCOUNT.length + 2), effort:selected.effort, variants};
}

function miniMaxToolInstructions(bridge) {
  if (!bridge?.toolBindings.length) return '';
  // MiniMax's registry may shorten long names or disambiguate an existing alias.
  // Keep the actual MCP descriptor available when its model-facing alias is uncertain.
  const tools = bridge.toolBindings.map(binding => {
    const segment = binding.remoteName.replace(/_+/g, '_');
    return { name:binding.namespace ? binding.namespace + '.' + binding.name : binding.name, remoteName:binding.remoteName, segment, purpose:bindingPurpose(binding) };
  });
  const counts = new Map();
  for (const {segment} of tools) {
    const key = segment.slice(0, 66);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return ['Use the attached blackice MCP server for these BLACKICE tools.', ...tools.map(({name,remoteName,segment,purpose}) =>
    (segment.length <= 66 && counts.get(segment) === 1
      ? name + ' = mcp__blackice__' + segment
      : name + ' = MCP descriptor ' + remoteName + ' on blackice. Use its registered alias.') + purpose)].join('\n');
}

export async function runMiniMaxAgent(options, {fullPermissions = false, open = connect, catalog} = {}) {
  if (options.hostOnlyTools || options.responseOnly || options.benchmarkTrace)
    throw Object.assign(Error('MiniMax Code does not expose a verified host-only analytical or task session.'), {code:'HOST_ONLY_TRANSPORT_UNSUPPORTED'});
  if (options.inputImages?.length || (options.serviceTier && options.serviceTier !== 'default'))
    throw unavailable('MiniMax Code supports ordinary text conversations at the default service tier.');
  const signals = [options.signal, options.timeoutMs && AbortSignal.timeout(options.timeoutMs)].filter(Boolean);
  const signal = signals.length ? AbortSignal.any(signals) : undefined;
  const prior = miniMaxThread(options.threadId);
  const target = selectTurnModel(options.model, options.effort, prior, catalog);
  const cwd = path.resolve(options.cwd || process.cwd());
  const meta = {turnId:randomUUID(), model:MINIMAX_ACCOUNT + '::' + options.model, providerId:MINIMAX_ACCOUNT};
  const emit = event => options.onEvent?.({...meta, ...event, at:new Date().toISOString()});
  const continuityPrefix = await prepareAccountContinuity({
    continuity:options.continuity, threadId:options.threadId, signal,
    summarize:async partPrompt => {
      let summaryConnection;
      try {
        summaryConnection = await open({cwd, onRequest:async (_method, params) => {
          const option = params?.options?.find(row => row.kind === 'reject_once');
          return option ? {outcome:{outcome:'selected', optionId:option.optionId}} : {outcome:{outcome:'cancelled'}};
        }});
        await initialize(summaryConnection, signal);
        let summaryState = await summaryConnection.request('session/new', {cwd, mcpServers:[]}, {signal});
        const summarySessionId = summaryState.sessionId;
        summaryState = await select(summaryConnection, summaryState, summarySessionId, 'model', target.model, signal);
        if (target.offered && target.effort) summaryState = await select(summaryConnection, summaryState, summarySessionId, 'thinkingEffort', target.effort, signal);
        return await runAcpTextTurn({connection:summaryConnection, sessionId:summarySessionId, prompt:partPrompt, signal, errorLabel:'MiniMax Code continuity summary'});
      } finally {
        await summaryConnection?.close();
      }
    },
  });
  let connection, bridge, gateway, sessionId, itemId, accepting = false, output = '', usage;
  try {
    if (options.dynamicTools?.length) bridge = await createAccountToolBridge({
      tools:options.dynamicTools, signal, onToolCall:options.onToolCall,
      onToolResultDelivered:options.onToolResultDelivered, onEvent:emit,
      providerLabel:'MiniMax Code'
    });
    const soleSystemPrompt = [
      options.developerInstructions,
      options.outputSchema && 'Return JSON matching this schema: ' + JSON.stringify(options.outputSchema),
      miniMaxToolInstructions(bridge),
    ].filter(Boolean).join('\n\n');
    if (options.promptGateway === true) {
      gateway = await createPromptGateway({
        route: MINIMAX_ACCOUNT,
        allowDynamicUpstream: true,
        soleSystemPrompt,
        gatewayConfig: options.promptGatewayConfig || null,
      });
    }
    connection = await open({
      cwd,
      ...(gateway ? {
        env: { ...process.env, BLACKICE_PROMPT_GATEWAY_URL: gateway.url, BLACKICE_PROMPT_GATEWAY_TOKEN: gateway.token },
        nodeImportUrl: PROMPT_GATEWAY_PRELOAD_URL,
      } : {}),
      onRequest:async (method, params) => {
      if (method !== 'session/request_permission') throw Error('Unsupported MiniMax Code client operation.');
      const allow = fullPermissions && accepting && params.sessionId === sessionId;
      const option = params.options?.find(row => row.kind === (allow ? 'allow_once' : 'reject_once'));
      return option ? {outcome:{outcome:'selected',optionId:option.optionId}} : {outcome:{outcome:'cancelled'}};
    }});
    const capabilities = await initialize(connection, signal);
    if (bridge && capabilities.mcpCapabilities?.http !== true) throw unavailable('MiniMax Code did not advertise HTTP MCP support.');
    if (prior && !capabilities.loadSession) throw unavailable('MiniMax Code cannot load the saved conversation.');
    let state = await connection.request(prior ? 'session/load' : 'session/new', {
      cwd, mcpServers:bridge ? [bridge.server] : [], ...(prior && {sessionId:prior.sessionId})
    }, {signal});
    sessionId = prior?.sessionId || state.sessionId;
    if (!validIdentifier(sessionId)) throw Error('MiniMax Code returned an invalid session ID.');
    // A direct resume without an effort override keeps the saved ACP session's last setting.
    if (prior && inheritedEffort(options.effort) && options.model === prior.model && target.variants) {
      const current = choices(state, 'model').current;
      const restored = target.variants.find(item => item.id === qualified(current));
      if (restored) { target.model = current; target.effort = restored.effort; }
    }
    state = await select(connection, state, sessionId, 'model', target.model, signal);
    if (target.offered) {
      target.effort ??= choices(state, 'thinkingEffort').current;
      if (!target.offered.includes(target.effort)) throw unavailable('MiniMax Code did not confirm a supported effort for this session.');
      state = await select(connection, state, sessionId, 'thinkingEffort', target.effort, signal);
    }
    if (target.effort) meta.effort = target.effort;
    if (fullPermissions) await select(connection, state, sessionId, 'permissionMode', 'bypassPermissions', signal);
    else if (choices(state, 'permissionMode').current === 'bypassPermissions') await select(connection, state, sessionId, 'permissionMode', 'default', signal);
    meta.threadId = options.threadId || threadPrefix + encode(options.model) + '.' + encode(sessionId);
    emit({type:'thread', resumed:Boolean(prior)});
    connection.on('notification', ({method, params}) => {
      const update = params?.update;
      if (!accepting || method !== 'session/update' || params.sessionId !== sessionId) return;
      if (update?.sessionUpdate === 'tool_call' && output) {
        // ACP sends interim assistant text and the eventual answer in the same prompt.
        // A tool call closes that preamble, including when final answers require review.
        if (output.trim()) emit({type:'message', phase:'commentary', itemId, text:output.trim()});
        output = '';
        itemId = randomUUID();
        return;
      }
      if (update?.sessionUpdate !== 'agent_message_chunk') return;
      const delta = update.content?.type === 'text' && update.content.text;
      if (typeof delta !== 'string' || !delta) return;
      output += delta;
      if (!options.onBeforeFinal) emit({type:'delta', itemId, delta});
    });
    let prompt = gateway
      ? [continuityPrefix, options.prompt].filter(Boolean).join('\n\n')
      : [soleSystemPrompt, continuityPrefix, options.prompt].filter(Boolean).join('\n\n');
    let reviewPasses = 0;
    for (;;) {
      output = ''; itemId = randomUUID(); accepting = true;
      const result = await connection.request('session/prompt', {sessionId, prompt:[{type:'text', text:prompt}]}, {signal, timeoutMs:null});
      accepting = false; usage = result.usage;
      await bridge?.settle();
      if (result.stopReason !== 'end_turn' || !output.trim()) {
        throw Error(formatAcpIncompleteError('MiniMax Code', {
          stopReason: result.stopReason,
          hasOutput: Boolean(output.trim()),
        }));
      }
      output = output.trim();
      const review = await resolveAccountFinalReview({
        onBeforeFinal: options.onBeforeFinal,
        candidate: { ...meta, output, responseId: itemId, signal, usage: result.usage },
        emit,
        passes: reviewPasses,
        signal,
      });
      if (!review.continue) break;
      reviewPasses = review.passes;
      prompt = review.prompt;
    }
    emit({type:'message', phase:'final_answer', text:output, itemId});
    const trace = gateway?.getTrace?.();
    const injectedSystemInstructions = Array.isArray(trace?.injectedSystemInstructions) ? trace.injectedSystemInstructions : [];
    if (trace && (trace.rawThoughts || trace.wireAudit || injectedSystemInstructions.length)) {
      emit({type:'reasoning.trace', rawThoughts: trace.rawThoughts || '', wireAudit: trace.wireAudit || null, ...(injectedSystemInstructions.length ? { injectedSystemInstructions } : {})});
    }
    return {
      ...meta,
      output,
      usage,
      ...(trace?.rawThoughts ? { rawThoughts: trace.rawThoughts } : {}),
      ...(trace?.wireAudit ? { wireAudit: trace.wireAudit } : {}),
      ...(injectedSystemInstructions.length ? { injectedSystemInstructions } : {}),
    };
  } finally {
    accepting = false;
    try { await connection?.close(); } finally {
      try { await bridge?.close(); } finally { await gateway?.close(); }
    }
  }
}
