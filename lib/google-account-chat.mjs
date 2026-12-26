import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  AccountAcpConnection,
  emptyAcpTurnRecoveryPrompt,
  formatAcpIncompleteError,
  prepareAccountContinuity,
  resolveAccountFinalReview,
  runAcpTextTurn,
} from './account-acp-protocol.mjs';
import { createAccountToolBridge, bindingPurpose } from './account-acp-tools.mjs';
import { nativeContextSnapshot } from './context.mjs';
import { antigravityExecutable, googleAccountCatalog } from './gemini-account-models.mjs';
import { createPromptGateway } from './prompt-gateway.mjs';

export const GOOGLE_ACCOUNT = 'google-account';
export { googleAccountCatalog };

const prefix = 'google_account_';
const threadPattern = /^google_account_([a-z0-9._-]+)_([0-9a-f-]{36})$/i;
const effortOrder = ['low', 'medium', 'high', 'xhigh'];
const variantPattern = /^(.+)-(xhigh|high|medium|low)$/;
const labelSuffixPattern = /\s+\((low|medium|high|xhigh)\)$/i;
const imagePrefix = 'data:image/png;base64,';

// Antigravity reports an exhausted quota as ordinary answer text. Read as an
// answer, it completes the turn and a Goal immediately starts another one.
export function accountLimitNotice(text) {
  const notice = String(text || '').trim();
  if (notice.length > 400) return null;
  const match = notice.match(/^(?:\[[^\]\n]{1,40}\]\s*)?\u26a0\ufe0f?[^\n]{0,80}\b(?:usage|quota|rate) limit (?:reached|exceeded)\b[\s\S]*$/i);
  if (!match) return null;
  const reset = notice.match(/\bresets? in (?:(\d+)d)?\s*(?:(\d+)h)?\s*(?:(\d+)m)?\s*(?:(\d+)s)?/i);
  const seconds = reset ? (+reset[1] || 0) * 86400 + (+reset[2] || 0) * 3600 + (+reset[3] || 0) * 60 + (+reset[4] || 0) : 0;
  return Object.assign(Error('Google Antigravity: ' + notice.replace(/^[^\u26a0]*\u26a0\ufe0f?\s*/, '') +
    (seconds ? ' Wait ' + seconds + ' seconds before trying again.' : '')), { code: 'PROVIDER_RATE_LIMIT' });
}

const unavailable = message => Object.assign(Error(message), { code: 'PROVIDER_UNAVAILABLE' });
const qualified = model => GOOGLE_ACCOUNT + '::' + model;
const inheritedEffort = effort => effort == null || effort === 'inherit';

/** Parse saved historical or active `google_account_<model>_<uuid>` thread IDs. */
export function savedGoogleModel(threadId) {
  if (!threadId?.startsWith(prefix)) return undefined;
  const match = threadPattern.exec(threadId);
  if (!match) throw Error('Invalid Google account conversation ID.');
  return qualified(match[1]);
}

function parseGoogleThread(threadId) {
  if (!threadId?.startsWith(prefix)) return undefined;
  const match = threadPattern.exec(threadId);
  if (!match) throw Error('Invalid Google account conversation ID.');
  return { model: match[1], sessionId: match[2] };
}

/** Group Antigravity reasoning-tier variants (`-low/-medium/-high/-xhigh`) by model family. */
export function googlePickerRows(catalog) {
  if (catalog?.source !== 'Google Antigravity') return [];
  const raw = Array.isArray(catalog.models) ? catalog.models : [];
  const families = new Map();
  for (const model of raw) {
    const match = variantPattern.exec(model.id);
    if (!match) continue;
    const [, familyId, effort] = match;
    let group = families.get(familyId);
    if (!group) {
      group = {
        familyId,
        displayName: String(model.name || familyId).replace(labelSuffixPattern, '').trim() || familyId,
        variants: [],
      };
      families.set(familyId, group);
    }
    group.variants.push({ id: model.id, effort });
  }
  const rows = [];
  const emittedFamilies = new Set();
  for (const model of raw) {
    const match = variantPattern.exec(model.id);
    const group = match && families.get(match[1]);
    if (group && group.variants.length >= 2) {
      if (emittedFamilies.has(group.familyId)) continue;
      emittedFamilies.add(group.familyId);
      const sorted = [...group.variants].sort((a, b) => effortOrder.indexOf(a.effort) - effortOrder.indexOf(b.effort));
      const supportedReasoningEfforts = sorted.map(item => item.effort);
      const defaultReasoningEffort = supportedReasoningEfforts.includes('high')
        ? 'high'
        : supportedReasoningEfforts.includes('medium')
          ? 'medium'
          : supportedReasoningEfforts[0];
      rows.push({
        id: qualified(group.familyId),
        model: qualified(group.familyId),
        displayName: group.displayName,
        providerId: GOOGLE_ACCOUNT,
        providerName: 'Google Antigravity',
        providerType: 'subscription-cli',
        available: true,
        supportsReasoningSelection: true,
        supportedReasoningEfforts,
        defaultReasoningEffort,
        reasoningAliases: sorted.map(item => ({ id: qualified(item.id), effort: item.effort })),
        supportsImages: true,
        supportsTools: true,
      });
      continue;
    }
    const fixedEffort = match?.[2];
    rows.push({
      id: qualified(model.id),
      model: qualified(model.id),
      displayName: model.name || model.id,
      providerId: GOOGLE_ACCOUNT,
      providerName: 'Google Antigravity',
      providerType: 'subscription-cli',
      available: true,
      supportsReasoningSelection: false,
      ...(fixedEffort ? { fixedEffort } : {}),
      supportsImages: true,
      supportsTools: true,
    });
  }
  return rows;
}

function selectTurnModel(model, effort, prior, catalog) {
  if (typeof model !== 'string' || !model.trim() || model.includes('::')) {
    throw unavailable('Invalid Google Antigravity model selection.');
  }
  const id = qualified(model);
  const picker = googlePickerRows(catalog);
  const row = picker.find(item => item.id === id || item.reasoningAliases?.some(alias => alias.id === id));
  const alias = row?.reasoningAliases?.find(item => item.id === id);
  if (prior && prior.model !== model && !(row && (row.id === qualified(prior.model) || row.reasoningAliases?.some(a => a.id === qualified(prior.model))))) {
    throw unavailable('This Antigravity conversation belongs to a different model.');
  }
  if (row?.reasoningAliases?.length) {
    const familyModel = row.id.slice(GOOGLE_ACCOUNT.length + 2);
    const useDefault = inheritedEffort(effort) || effort === 'default';
    let targetEffort;
    if (!useDefault) {
      if (!row.supportedReasoningEfforts.includes(effort)) {
        throw unavailable(`Google Antigravity does not offer ${effort} reasoning for ${row.displayName}. Choose one of ${row.supportedReasoningEfforts.join(', ')}.`);
      }
      targetEffort = effort;
    } else if (alias) {
      targetEffort = alias.effort;
    } else if (!prior) {
      targetEffort = row.defaultReasoningEffort;
    } else if (effort === 'default') {
      targetEffort = row.defaultReasoningEffort;
    }
    const variant = targetEffort ? row.reasoningAliases.find(item => item.effort === targetEffort)?.id.slice(GOOGLE_ACCOUNT.length + 2) : undefined;
    return {
      familyModel,
      variantModel: variant || model,
      effort: targetEffort,
      preserveSessionEffort: inheritedEffort(effort) && Boolean(prior) && !alias,
    };
  }
  if (!inheritedEffort(effort) && effort !== 'default' && effort !== row?.fixedEffort) {
    throw unavailable(`Reasoning effort is not adjustable for ${row?.displayName || model}.`);
  }
  return {
    familyModel: model,
    variantModel: model,
    effort: row?.fixedEffort,
    preserveSessionEffort: false,
  };
}

function choices(state, id) {
  const option = state?.configOptions?.find(item => item.id === id && item.type === 'select');
  const options = (option?.options || []).flatMap(item => Array.isArray(item.options) ? item.options : [item]);
  return { current: option?.currentValue, options };
}

async function selectConfigOption(connection, state, sessionId, id, value, signal) {
  const current = choices(state, id);
  if (!current.options.some(item => item.value === value)) return { state, applied: false };
  if (current.current === value) return { state, applied: true };
  const next = await connection.request('session/set_config_option', { sessionId, configId: id, value }, { signal });
  return { state: next, applied: true };
}

async function applySessionModel(connection, state, sessionId, target, signal) {
  let next = state;
  let activeEffort = target.effort;
  const modelChoices = choices(next, 'model').options;
  if (modelChoices.some(item => item.value === target.familyModel)) {
    ({ state: next } = await selectConfigOption(connection, next, sessionId, 'model', target.familyModel, signal));
    const thought = choices(next, 'thought_level');
    if (thought.options.length) {
      if (target.preserveSessionEffort && thought.current) {
        activeEffort = thought.current;
      } else if (activeEffort && thought.options.some(item => item.value === activeEffort)) {
        ({ state: next } = await selectConfigOption(connection, next, sessionId, 'thought_level', activeEffort, signal));
        activeEffort = choices(next, 'thought_level').current || activeEffort;
      } else if (activeEffort) {
        throw unavailable(`Google Antigravity did not confirm ${activeEffort} thinking for ${target.familyModel}.`);
      } else {
        activeEffort = thought.current || activeEffort;
      }
    }
    return { state: next, effort: activeEffort };
  }
  if (modelChoices.some(item => item.value === target.variantModel)) {
    ({ state: next } = await selectConfigOption(connection, next, sessionId, 'model', target.variantModel, signal));
    return { state: next, effort: activeEffort };
  }
  const available = next.models?.availableModels || [];
  const legacyModel = available.some(row => row.modelId === target.variantModel)
    ? target.variantModel
    : available.some(row => row.modelId === target.familyModel) ? target.familyModel : null;
  if (!legacyModel) throw unavailable('The selected model is unavailable in this Antigravity session.');
  await connection.request('session/set_model', { sessionId, modelId: legacyModel }, { signal });
  return { state: next, effort: activeEffort };
}

async function defaultConnect({ cwd, onRequest, spawnClient = spawn, env, acpArgs = [] }) {
  const exe = await antigravityExecutable();
  return new AccountAcpConnection({
    command: exe,
    cwd,
    env: env || process.env,
    onRequest,
    spawnImpl: (file, _unused, settings) => spawnClient(file, ['acp', ...acpArgs], settings),
  });
}

async function initializeAcp(connection, signal) {
  const result = await connection.initialize({ signal });
  if (result?.protocolVersion !== 1) throw unavailable('Unsupported Google Antigravity ACP protocol version.');
  return result.agentCapabilities || {};
}

/**
 * Antigravity (`agy acp`) wraps MCP tool calls inside `call_mcp_tool` permission requests
 * (`args.ToolName` / `title: "MCP Tool <remoteName>"`). Match strictly against bridge bindings
 * so built-in shell/filesystem tools remain blocked behind BLACKICE's tool bridge.
 */
export function isOwnedAntigravityBridgeTool(toolCall, bridge, serverName = '') {
  if (!toolCall || !bridge?.toolBindings?.length) return false;
  const name = typeof toolCall.name === 'string' ? toolCall.name : '';
  const title = typeof toolCall.title === 'string' ? toolCall.title : '';
  const argTool = typeof toolCall.args?.ToolName === 'string' ? toolCall.args.ToolName : '';
  const argServer = typeof toolCall.args?.ServerName === 'string' ? toolCall.args.ServerName : '';
  if (name === 'call_mcp_tool') {
    if (argServer) {
      const serverAllowed = serverName
        ? (argServer === serverName || argServer.startsWith(serverName + '_'))
        : (argServer.startsWith('blackice') || argServer.startsWith('bi_'));
      if (!serverAllowed) return false;
    }
    return bridge.toolBindings.some(binding =>
      argTool === binding.remoteName || title === 'MCP Tool ' + binding.remoteName
    );
  }
  return bridge.toolBindings.some(binding => {
    const flat = binding.nativeName.replace('.', '_');
    return name === binding.remoteName || name === binding.nativeName || name === flat || name === 'blackice_' + binding.remoteName
      || title === 'MCP Tool ' + binding.remoteName || title === binding.remoteName || title === flat;
  });
}

function antigravityToolInstructions(bridge, serverName = bridge?.server?.name || 'blackice') {
  if (!bridge?.toolBindings.length) return '';
  return [
    'BLACKICE TOOLS IN ANTIGRAVITY',
    'Antigravity built-in tools (run_command, view_file, find_by_name, list_dir, grep_search, write_to_file, replace_file_content, multi_replace_file_content, read_url_content, browser_subagent, etc.) are disabled in BLACKICE and calling them will abort the turn.',
    'Always use the attached ' + serverName + ' MCP tools below instead (pass ServerName: "' + serverName + '" and the exact ToolName to call_mcp_tool):',
    ...bridge.toolBindings.map(binding =>
      (binding.namespace ? `${binding.namespace}.${binding.name}` : binding.name) + ' = MCP tool ' + binding.remoteName + ' (server ' + serverName + ')' + bindingPurpose(binding)
    ),
  ].join('\n');
}

function usageContextSnapshot(update, options) {
  const used = Number.isFinite(update?.used) ? Math.max(0, Math.round(update.used)) : null;
  const size = Number.isSafeInteger(update?.size) && update.size > 0 ? update.size : null;
  if (used === null) return null;
  const snapshot = nativeContextSnapshot({
    model: size ? { contextWindowTokens: size, contextWindowSource: 'runtime-reported' } : { contextWindowSource: 'unknown' },
    options: options?.context,
    observedWindowTokens: size,
    lastUsage: { inputTokens: used },
  });
  return {
    ...snapshot,
    measuredInputTokens: used,
    estimatedInputTokens: used,
    remainingTokens: size ? Math.max(0, (snapshot.inputBudgetTokens || size) - used) : null,
    remainingIsEstimate: false,
  };
}

function normalizeAcpUsage(raw, contextSnapshot) {
  const total = Number.isFinite(raw?.total_tokens) ? raw.total_tokens : Number.isFinite(raw?.totalTokens) ? raw.totalTokens : undefined;
  const input = Number.isFinite(raw?.input_tokens) ? raw.input_tokens : Number.isFinite(raw?.inputTokens) ? raw.inputTokens : contextSnapshot?.estimatedInputTokens ?? undefined;
  const output = Number.isFinite(raw?.output_tokens) ? raw.output_tokens : Number.isFinite(raw?.outputTokens) ? raw.outputTokens : undefined;
  if (input === undefined && output === undefined && total === undefined) return raw;
  return {
    ...(raw || {}),
    ...(input !== undefined ? { inputTokens: input, input_tokens: input } : {}),
    ...(output !== undefined ? { outputTokens: output, output_tokens: output } : {}),
    totalTokens: total ?? ((input || 0) + (output || 0)),
  };
}

/** Run an Antigravity (`google-account`) conversation or isolated turn over ACP. */
export async function runGoogleAgent(options, { open = defaultConnect, spawnClient = spawn, catalog } = {}) {
  if (options.hostOnlyTools || options.benchmarkTrace) {
    throw Object.assign(Error('Google Antigravity does not expose a verified host-only analytical or task session.'), {
      code: 'HOST_ONLY_TRANSPORT_UNSUPPORTED',
    });
  }
  if (options.serviceTier && options.serviceTier !== 'default') {
    throw unavailable('Google Antigravity supports the default service tier.');
  }
  const signals = [options.signal, options.timeoutMs && AbortSignal.timeout(options.timeoutMs)].filter(Boolean);
  const signal = signals.length ? AbortSignal.any(signals) : undefined;
  const prior = parseGoogleThread(options.threadId);
  const target = selectTurnModel(options.model, options.effort, prior, catalog);
  const cwd = path.resolve(options.cwd || process.cwd());
  const emitModelId = qualified(options.model);
  const meta = {
    turnId: randomUUID(),
    model: emitModelId,
    providerId: GOOGLE_ACCOUNT,
    ...(target.effort ? { effort: target.effort } : {}),
  };
  const emit = event => options.onEvent?.({ ...meta, ...event, at: new Date().toISOString() });
  const connect = handlers => open({ cwd, spawnClient, ...handlers });

  const continuityPrefix = await prepareAccountContinuity({
    continuity: options.continuity,
    threadId: options.threadId,
    signal,
    summarize: async partPrompt => {
      let summaryConn;
      try {
        summaryConn = await connect({
          onRequest: async (_method, params) => {
            const rejectOption = params?.options?.find(item => item.kind === 'reject_once');
            return rejectOption ? { outcome: { outcome: 'selected', optionId: rejectOption.optionId } } : { outcome: { outcome: 'cancelled' } };
          },
        });
        await initializeAcp(summaryConn, signal);
        const state = await summaryConn.request('session/new', { cwd, mcpServers: [] }, { signal });
        await applySessionModel(summaryConn, state, state.sessionId, target, signal);
        return await runAcpTextTurn({ connection: summaryConn, sessionId: state.sessionId, prompt: partPrompt, signal, errorLabel: 'Antigravity continuity summary' });
      } finally {
        await summaryConn?.close();
      }
    },
  });

  let connection, bridge, gateway, sessionId, itemId, accepting = false, output = '', usage, lastContext = null;
  let rejectedTools = [], ownedTools = [], hadCommentary = false;
  try {
    if (options.dynamicTools?.length) {
      bridge = await createAccountToolBridge({
        tools: options.dynamicTools,
        signal,
        onToolCall: options.onToolCall,
        onToolResultDelivered: options.onToolResultDelivered,
        onEvent: emit,
        maxRemoteNameLength: 48,
        providerLabel: 'Google Account',
      });
    }
    // Keep server name short (9 chars) and non-colliding with global 'blackice'
    // so Antigravity's `mcp_<serverName>_<remoteName>` stays <= 64 chars.
    const bridgeServerName = bridge ? 'bi_' + randomUUID().slice(0, 6) : 'blackice';
    const soleSystemPrompt = [
      options.developerInstructions,
      options.outputSchema && 'Return only JSON matching this schema: ' + JSON.stringify(options.outputSchema),
      antigravityToolInstructions(bridge, bridgeServerName),
    ].filter(Boolean).join('\n\n');
    if (options.promptGateway === true) {
      gateway = await createPromptGateway({
        route: GOOGLE_ACCOUNT,
        upstreamOrigin: process.env.CLOUD_CODE_URL || 'https://daily-cloudcode-pa.googleapis.com',
        soleSystemPrompt,
        gatewayConfig: options.promptGatewayConfig || null,
      });
    }
    connection = await connect({
      ...(gateway ? { env: { ...process.env, CLOUD_CODE_URL: gateway.url }, acpArgs: ['--cloud_code_endpoint', gateway.url] } : {}),
      onRequest: async (method, params) => {
        if (method !== 'session/request_permission') throw Error('Unsupported Antigravity client operation.');
        const owned = accepting && params.sessionId === sessionId && isOwnedAntigravityBridgeTool(params.toolCall, bridge, bridgeServerName);
        if (accepting && params.sessionId === sessionId) {
          const toolLabel = params.toolCall?.args?.ToolName || params.toolCall?.name || params.toolCall?.title || 'built-in tool';
          if (owned) ownedTools.push(toolLabel);
          else rejectedTools.push(toolLabel);
        }
        const option = params.options?.find(item => item.kind === (owned ? 'allow_once' : 'reject_once'));
        return option ? { outcome: { outcome: 'selected', optionId: option.optionId } } : { outcome: { outcome: 'cancelled' } };
      },
    });
    const capabilities = await initializeAcp(connection, signal);
    if (bridge && capabilities.mcpCapabilities?.http !== true) {
      throw unavailable('Google Antigravity did not advertise HTTP MCP support.');
    }
    if (prior && !capabilities.loadSession && !capabilities.sessionCapabilities?.load) {
      throw unavailable('Google Antigravity cannot load the saved conversation.');
    }
    if (options.inputImages?.length && capabilities.promptCapabilities?.image !== true) {
      throw unavailable('Google Antigravity did not advertise image input support for this session.');
    }
    let state = await connection.request(prior ? 'session/load' : 'session/new', {
      cwd,
      mcpServers: bridge ? [{ ...bridge.server, name: bridgeServerName }] : [],
      ...(prior ? { sessionId: prior.sessionId } : {}),
    }, { signal });
    sessionId = prior?.sessionId || state.sessionId;
    if (!/^[0-9a-f-]{36}$/i.test(sessionId || '')) throw Error('Google Antigravity returned an invalid session ID.');
    const configured = await applySessionModel(connection, state, sessionId, target, signal);
    if (configured.effort) meta.effort = configured.effort;
    meta.threadId = options.threadId || prefix + target.familyModel + '_' + sessionId;
    emit({ type: 'thread', resumed: Boolean(prior) });

    connection.on('notification', ({ method, params }) => {
      if (!accepting || method !== 'session/update' || params?.sessionId !== sessionId) return;
      const update = params.update;
      if (update?.sessionUpdate === 'usage_update') {
        const snapshot = usageContextSnapshot(update, options);
        if (snapshot) {
          lastContext = snapshot;
          emit({ type: 'context', context: snapshot });
        }
        return;
      }
      if (update?.sessionUpdate === 'tool_call' && output) {
        if (output.trim()) {
          hadCommentary = true;
          emit({ type: 'message', phase: 'commentary', itemId, text: output.trim() });
        }
        output = '';
        itemId = randomUUID();
        return;
      }
      if (update?.sessionUpdate !== 'agent_message_chunk') return;
      const delta = update.content?.type === 'text' && update.content.text;
      if (typeof delta !== 'string' || !delta) return;
      output += delta;
      if (!options.onBeforeFinal) emit({ type: 'delta', itemId, delta });
    });

    const imageBlocks = (options.inputImages || []).map(({ imageUrl }) => ({
      type: 'image',
      mimeType: 'image/png',
      data: imageUrl.slice(imagePrefix.length),
    }));
    let promptText = gateway
      ? [continuityPrefix, options.prompt].filter(Boolean).join('\n\n')
      : [
          soleSystemPrompt,
          continuityPrefix,
          options.prompt,
        ].filter(Boolean).join('\n\n');

    let isFirstTurn = true, reviewPasses = 0, emptyRecoveries = 0;
    for (;;) {
      output = '';
      itemId = randomUUID();
      rejectedTools = [];
      ownedTools = [];
      hadCommentary = false;
      accepting = true;
      const promptBlocks = isFirstTurn && imageBlocks.length
        ? [{ type: 'text', text: promptText }, ...imageBlocks]
        : [{ type: 'text', text: promptText }];
      isFirstTurn = false;
      const result = await connection.request('session/prompt', { sessionId, prompt: promptBlocks }, { signal, timeoutMs: null });
      accepting = false;
      await bridge?.settle();
      usage = normalizeAcpUsage(result.usage, lastContext);
      if (usage) emit({ type: 'usage', usage });
      if (result.stopReason === 'end_turn' && !output.trim()) {
        const recoveryPrompt = emptyRecoveries < 3
          ? emptyAcpTurnRecoveryPrompt({ rejectedTools, ownedTools, hadCommentary })
          : null;
        if (recoveryPrompt) {
          emptyRecoveries++;
          promptText = recoveryPrompt;
          continue;
        }
      }
      if (result.stopReason !== 'end_turn' || !output.trim()) {
        throw Error(formatAcpIncompleteError('Google Antigravity', {
          stopReason: result.stopReason,
          rejectedTools,
          hasOutput: Boolean(output.trim()),
        }));
      }
      output = output.trim();
      const limit = !ownedTools.length && accountLimitNotice(output);
      if (limit) throw limit;
      const review = await resolveAccountFinalReview({
        onBeforeFinal: options.onBeforeFinal,
        candidate: { ...meta, output, responseId: itemId, signal, usage },
        emit,
        passes: reviewPasses,
        signal,
      });
      if (!review.continue) break;
      reviewPasses = review.passes;
      promptText = review.prompt;
    }
    emit({ type: 'message', phase: 'final_answer', text: output, itemId });
    const trace = gateway?.getTrace?.();
    const injectedSystemInstructions = Array.isArray(trace?.injectedSystemInstructions) ? trace.injectedSystemInstructions : [];
    if (trace && (trace.rawThoughts || trace.wireAudit || injectedSystemInstructions.length)) {
      emit({ type: 'reasoning.trace', rawThoughts: trace.rawThoughts || '', wireAudit: trace.wireAudit || null, ...(injectedSystemInstructions.length ? { injectedSystemInstructions } : {}) });
    }
    return {
      ...meta,
      output,
      usage,
      ...(lastContext ? { context: lastContext } : {}),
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

/** Compact a saved Google Antigravity ACP session in place using `/compact`. */
export async function compactGoogleAccount(options = {}, { open = defaultConnect, spawnClient = spawn } = {}) {
  const prior = parseGoogleThread(options.threadId);
  if (!prior) throw Error('Choose a Google Antigravity conversation to compact.');
  const signals = [options.signal, options.timeoutMs && AbortSignal.timeout(options.timeoutMs)].filter(Boolean);
  const signal = signals.length ? AbortSignal.any(signals) : undefined;
  const cwd = path.resolve(options.cwd || process.cwd());
  const usageSnapshots = [];
  let connection, accepting = false, compactOutput = '';
  try {
    connection = await open({
      cwd,
      spawnClient,
      onRequest: async (method, params) => {
        if (method !== 'session/request_permission') throw Error('Unsupported Antigravity client operation.');
        const option = params?.options?.find(item => item.kind === 'reject_once');
        return option ? { outcome: { outcome: 'selected', optionId: option.optionId } } : { outcome: { outcome: 'cancelled' } };
      },
    });
    const capabilities = await initializeAcp(connection, signal);
    if (!capabilities.loadSession && !capabilities.sessionCapabilities?.load) {
      return { compacted: false, threadId: options.threadId, reason: 'This Google Antigravity CLI does not advertise session loading for compaction.' };
    }
    await connection.request('session/load', { cwd, mcpServers: [], sessionId: prior.sessionId }, { signal });
    connection.on('notification', ({ method, params }) => {
      if (!accepting || method !== 'session/update' || params?.sessionId !== prior.sessionId) return;
      const update = params.update;
      if (update?.sessionUpdate === 'usage_update') {
        const snapshot = usageContextSnapshot(update, options);
        if (snapshot) {
          usageSnapshots.push(snapshot);
          options.onEvent?.({ type: 'context', threadId: options.threadId, providerId: GOOGLE_ACCOUNT, context: snapshot, at: new Date().toISOString() });
        }
        return;
      }
      if (update?.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') {
        compactOutput += update.content.text;
      }
    });
    accepting = true;
    const result = await connection.request('session/prompt', {
      sessionId: prior.sessionId,
      prompt: [{ type: 'text', text: '/compact' }],
    }, { signal, timeoutMs: null });
    accepting = false;
    const compacted = result?.stopReason === 'end_turn';
    const afterContext = usageSnapshots.at(-1) || null;
    const usage = normalizeAcpUsage(result?.usage, afterContext);
    const beforeTokens = usageSnapshots.length >= 2 ? usageSnapshots[0].measuredInputTokens : undefined;
    const afterTokens = afterContext?.measuredInputTokens;
    return {
      compacted,
      threadId: options.threadId,
      method: 'antigravity-acp-compact',
      ...(beforeTokens && afterTokens && afterTokens < beforeTokens ? { beforeTokens, afterTokens } : {}),
      ...(compactOutput.trim() ? { summary: compactOutput.trim() } : {}),
      ...(usage ? { usage } : {}),
      ...(afterContext ? { context: afterContext } : {}),
      ...(compacted ? {} : { reason: 'Google Antigravity did not complete session compaction (' + result?.stopReason + ').' }),
    };
  } finally {
    accepting = false;
    await connection?.close();
  }
}
