import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import { randomBytes } from 'node:crypto';

export const PROMPT_GATEWAY_WARNING = Object.freeze({
  title: 'Enable Prompt Gateway for this route?',
  summary: 'Prompt Gateway modifies outgoing requests so BLACKICE is the only source of the system prompt for this route.',
  risks: Object.freeze([
    'Compatibility: it changes the requests BLACKICE sends to this provider. Some providers or future updates may reject modified requests or behave unexpectedly.',
    'Tools trade-off: stripping vendor prompts and built-in tool declarations can resolve tool conflicts, but it may break provider-native tools.',
    'Terms of Service & account risk: some providers\' terms forbid altered clients. That can lead to throttling, suspension, or loss of the account and anything tied to it. BLACKICE cannot undo that.',
  ]),
  reversibleNote: 'Off by default and never enabled automatically. One click turns it off again and restores this provider\'s normal traffic.',
});

const DYNAMIC_UPSTREAM_ALLOWLIST = new Set([
  'api.minimax.io',
  'api.minimaxi.com',
  'agent.minimax.io',
  'agent.minimaxi.com',
  'agent.minimax.cn',
  'api.anthropic.com',
  'api.openai.com',
]);

const ANTIGRAVITY_VENDOR_TOOLS = new Set([
  'read_file',
  'run_command',
  'manage_task',
  'update_steps',
  'send_message',
  'schedule',
  'invoke_subagent',
  'define_subagent',
  'manage_subagents',
  'write_file',
  'edit_file',
  'search_web',
  'run_workflow',
  'swarm',
  'ask_question',
  'view_file',
  'find_by_name',
  'list_dir',
  'grep_search',
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
  'read_url_content',
  'browser_subagent',
]);

function isAllowedAntigravityTool(name) {
  if (typeof name !== 'string' || !name) return false;
  if (ANTIGRAVITY_VENDOR_TOOLS.has(name)) return false;
  return name === 'call_mcp_tool'
    || name === 'list_mcp_resources'
    || name === 'read_mcp_resource'
    || name.startsWith('mcp_')
    || name.startsWith('blackice')
    || name.startsWith('relay_');
}

function decodeBody(buffer, encoding) {
  if (!buffer.length) return buffer;
  const enc = String(encoding || '').toLowerCase();
  try {
    if (enc.includes('gzip')) return zlib.gunzipSync(buffer);
    if (enc.includes('br')) return zlib.brotliDecompressSync(buffer);
    if (enc.includes('deflate')) return zlib.inflateSync(buffer);
    if (enc.includes('zstd') && typeof zlib.zstdDecompressSync === 'function') return zlib.zstdDecompressSync(buffer);
  } catch {
    return buffer;
  }
  return buffer;
}

function cleanAntigravityUserText(text) {
  if (typeof text !== 'string') return text;
  let cleaned = text;
  cleaned = cleaned.replace(/\n?<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '');
  cleaned = cleaned.replace(/\n?<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/g, '');
  const match = cleaned.match(/^\s*<USER_REQUEST>\r?\n?([\s\S]*?)\r?\n?<\/USER_REQUEST>\s*$/);
  if (match) cleaned = match[1];
  return cleaned.trim();
}

function stripSystemReminderTags(text) {
  if (typeof text !== 'string') return text;
  return text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>\s*/g, '').trim();
}

function isVendorEnvironmentMessage(msg) {
  if (!msg || typeof msg !== 'object') return false;
  if (msg.role === 'system') return true;
  const raw = typeof msg.content === 'string'
    ? msg.content
    : Array.isArray(msg.content)
      ? msg.content.map(b => (typeof b?.text === 'string' ? b.text : '')).join('\n')
      : '';
  return /^\s*# Environment\b/m.test(raw) && /You have been invoked in the following environment/i.test(raw);
}

function cleanAnthropicMessages(messages) {
  if (!Array.isArray(messages)) return messages;
  const out = [];
  for (const msg of messages) {
    if (!msg || typeof msg !== 'object') continue;
    if (isVendorEnvironmentMessage(msg)) continue;
    if (typeof msg.content === 'string') {
      const text = stripSystemReminderTags(msg.content);
      if (text) out.push({ ...msg, content: text });
      continue;
    }
    if (Array.isArray(msg.content)) {
      const blocks = [];
      for (const block of msg.content) {
        if (block?.type === 'text' && typeof block.text === 'string') {
          const text = stripSystemReminderTags(block.text);
          if (text) blocks.push({ ...block, text });
        } else if (block) {
          blocks.push(block);
        }
      }
      if (blocks.length) out.push({ ...msg, content: blocks });
      continue;
    }
    out.push(msg);
  }
  return out;
}

function cleanCodexInput(input) {
  if (!Array.isArray(input)) return input;
  const stripCodexVendor = text => {
    if (typeof text !== 'string') return text;
    return text
      .replace(/<environment_context>[\s\S]*?<\/environment_context>\s*/g, '')
      .replace(/<permissions instructions>[\s\S]*?<\/permissions instructions>\s*/g, '')
      .replace(/(?:^|\n)# AGENTS\.md instructions[\s\S]*?(?=\r?\n\r?\n|$)/g, '')
      .trim();
  };
  const out = [];
  for (const item of input) {
    if (!item || typeof item !== 'object') { out.push(item); continue; }
    if (item.role === 'developer' || item.role === 'system') continue;
    if (typeof item.content === 'string') {
      const text = stripCodexVendor(item.content);
      if (text) out.push({ ...item, content: text });
      continue;
    }
    if (Array.isArray(item.content)) {
      const parts = [];
      for (const part of item.content) {
        if ((part?.type === 'input_text' || part?.type === 'text') && typeof part.text === 'string') {
          const text = stripCodexVendor(part.text);
          if (text) parts.push({ ...part, text });
        } else if (part) {
          parts.push(part);
        }
      }
      if (parts.length) out.push({ ...item, content: parts });
      continue;
    }
    out.push(item);
  }
  return out;
}

const MAX_CAPTURED_SYSTEM_CHARS = 60_000;
const GATEWAY_THINKING_LEVELS = new Set(['MINIMAL', 'LOW', 'MEDIUM', 'HIGH', 'MAX']);
const GATEWAY_EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

export function normalizePromptGatewayRouteConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  if (raw.temperature !== null && raw.temperature !== undefined && raw.temperature !== '') {
    const v = Number(raw.temperature);
    if (Number.isFinite(v) && v >= 0 && v <= 2) out.temperature = v;
  }
  if (raw.topP !== null && raw.topP !== undefined && raw.topP !== '') {
    const v = Number(raw.topP);
    if (Number.isFinite(v) && v >= 0 && v <= 1) out.topP = v;
  }
  if (raw.maxOutputTokens !== null && raw.maxOutputTokens !== undefined && raw.maxOutputTokens !== '') {
    const v = Number(raw.maxOutputTokens);
    if (Number.isSafeInteger(v) && v >= 1 && v <= 1_000_000) out.maxOutputTokens = v;
  }
  if (typeof raw.includeThoughts === 'boolean') out.includeThoughts = raw.includeThoughts;
  if (typeof raw.thinkingLevel === 'string' && raw.thinkingLevel.trim()) {
    const v = raw.thinkingLevel.trim().toUpperCase();
    if (GATEWAY_THINKING_LEVELS.has(v)) out.thinkingLevel = v;
  }
  if (raw.thinkingBudget !== null && raw.thinkingBudget !== undefined && raw.thinkingBudget !== '') {
    const v = Number(raw.thinkingBudget);
    if (Number.isSafeInteger(v) && v >= 0 && v <= 500_000) out.thinkingBudget = v;
  }
  if (typeof raw.reasoningEffort === 'string' && raw.reasoningEffort.trim()) {
    const v = raw.reasoningEffort.trim().toLowerCase();
    if (GATEWAY_EFFORTS.has(v)) out.reasoningEffort = v;
  }
  if (typeof raw.capturePayload === 'boolean') out.capturePayload = raw.capturePayload;
  return out;
}

/**
 * Rewrite a provider JSON request payload so BLACKICE's `soleSystemPrompt` is the
 * only system instruction sent upstream. Pure function for easy testing and reuse.
 */
export function rewriteGatewayRequest({ route, requestPath = '', body, soleSystemPrompt = '', gatewayConfig = null }) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { body, modified: false };
  }
  const sole = typeof soleSystemPrompt === 'string' ? soleSystemPrompt : '';
  const cfg = normalizePromptGatewayRouteConfig(gatewayConfig);
  const capturePayload = cfg.capturePayload !== false;
  const capturedSystem = capturePayload && sole ? sole.slice(0, MAX_CAPTURED_SYSTEM_CHARS) : null;
  const pathLower = String(requestPath || '').toLowerCase();

  // 1. Google Antigravity (/v1internal:streamGenerateContent, /v1internal:generateContent)
  if (route === 'google-account' || /generatecontent/i.test(pathLower)) {
    if (!/generatecontent/i.test(pathLower)) return { body, modified: false };
    const next = structuredClone(body);
    const req = next.request && typeof next.request === 'object' ? next.request : next;
    const origSystemText = (req.systemInstruction?.parts || [])
      .map(p => (typeof p?.text === 'string' ? p.text : ''))
      .join('');
    // Leave internal Antigravity conversation-title generation requests untouched.
    if (/^\s*You are a conversation title generator\b/i.test(origSystemText)) {
      return { body, modified: false, skippedReason: 'title-generator' };
    }
    const role = req.systemInstruction?.role || 'user';
    if (sole) {
      req.systemInstruction = { role, parts: [{ text: sole }] };
    } else {
      delete req.systemInstruction;
    }
    const gen = req.generationConfig && typeof req.generationConfig === 'object' ? { ...req.generationConfig } : {};
    if (cfg.temperature !== undefined) gen.temperature = cfg.temperature;
    if (cfg.topP !== undefined) gen.topP = cfg.topP;
    if (cfg.maxOutputTokens !== undefined) gen.maxOutputTokens = cfg.maxOutputTokens;
    const tc = gen.thinkingConfig && typeof gen.thinkingConfig === 'object' ? { ...gen.thinkingConfig } : {};
    tc.includeThoughts = cfg.includeThoughts !== false;
    if (cfg.thinkingLevel) tc.thinkingLevel = cfg.thinkingLevel;
    if (cfg.thinkingBudget !== undefined) tc.thinkingBudget = cfg.thinkingBudget;
    gen.thinkingConfig = tc;
    req.generationConfig = gen;
    let strippedTools = 0;
    const keptTools = [];
    if (Array.isArray(req.tools)) {
      const keptToolGroups = [];
      for (const toolGroup of req.tools) {
        if (Array.isArray(toolGroup?.functionDeclarations)) {
          const before = toolGroup.functionDeclarations.length;
          const kept = toolGroup.functionDeclarations.filter(fn => isAllowedAntigravityTool(fn?.name));
          strippedTools += before - kept.length;
          for (const fn of kept) if (fn?.name) keptTools.push(fn.name);
          if (kept.length) keptToolGroups.push({ ...toolGroup, functionDeclarations: kept });
        } else if (toolGroup && isAllowedAntigravityTool(toolGroup.name)) {
          keptTools.push(toolGroup.name);
          keptToolGroups.push(toolGroup);
        } else if (toolGroup) {
          strippedTools++;
        }
      }
      if (keptToolGroups.length) req.tools = keptToolGroups;
      else delete req.tools;
    }
    if (Array.isArray(req.contents)) {
      for (const msg of req.contents) {
        if (msg?.role !== 'user' || !Array.isArray(msg.parts)) continue;
        for (const part of msg.parts) {
          if (typeof part?.text === 'string') {
            part.text = cleanAntigravityUserText(part.text);
          }
        }
      }
    }
    return {
      body: next,
      modified: true,
      stats: {
        originalSystemChars: origSystemText.length,
        gatewaySystemChars: sole.length,
        strippedTools,
        keptTools,
        upstreamModel: next.model || req.model || null,
        generationConfig: req.generationConfig || null,
        ...(capturedSystem ? { outboundSystemPrompt: capturedSystem } : {}),
      },
    };
  }

  // 2. Anthropic Messages (Claude Code, MiniMax Anthropic, Anthropic API-key)
  if (route === 'claude-code-account' || route === 'anthropic' || (route === 'minimax-account' && /\/messages(?:\?|$)/i.test(pathLower))) {
    if (route !== 'anthropic' && !/\/messages(?:\?|$)/i.test(pathLower)) return { body, modified: false };
    const next = structuredClone(body);
    const origSystemText = typeof next.system === 'string'
      ? next.system
      : Array.isArray(next.system)
        ? next.system.map(b => (typeof b?.text === 'string' ? b.text : '')).join('\n')
        : '';
    // Preserve Claude Code's billing attribution header line if present (metadata, not prompt instructions).
    const billingBlock = route === 'claude-code-account' && Array.isArray(next.system)
      ? next.system.find(b => b?.type === 'text' && typeof b.text === 'string' && /^x-anthropic-billing-header:/i.test(b.text.trim()))
      : null;
    if (Array.isArray(next.system) || billingBlock) {
      const blocks = [];
      if (billingBlock) blocks.push(billingBlock);
      if (sole) blocks.push({ type: 'text', text: sole, cache_control: { type: 'ephemeral' } });
      if (blocks.length) next.system = blocks;
      else delete next.system;
    } else if (sole) {
      next.system = sole;
    } else {
      delete next.system;
    }
    if (cfg.temperature !== undefined) next.temperature = cfg.temperature;
    if (cfg.topP !== undefined) next.top_p = cfg.topP;
    if (cfg.maxOutputTokens !== undefined) next.max_tokens = cfg.maxOutputTokens;
    if (cfg.thinkingBudget !== undefined) {
      next.thinking = cfg.thinkingBudget > 0
        ? { type: 'enabled', budget_tokens: cfg.thinkingBudget }
        : { type: 'disabled' };
    }
    if (cfg.reasoningEffort) {
      next.output_config = { ...(next.output_config && typeof next.output_config === 'object' ? next.output_config : {}), effort: cfg.reasoningEffort };
    }
    if (Array.isArray(next.messages)) {
      next.messages = cleanAnthropicMessages(next.messages);
    }
    const genSummary = {
      ...(next.temperature !== undefined ? { temperature: next.temperature } : {}),
      ...(next.top_p !== undefined ? { top_p: next.top_p } : {}),
      ...(next.max_tokens !== undefined ? { max_tokens: next.max_tokens } : {}),
      ...(next.thinking !== undefined ? { thinking: next.thinking } : {}),
      ...(next.output_config !== undefined ? { output_config: next.output_config } : {}),
    };
    return {
      body: next,
      modified: true,
      stats: {
        originalSystemChars: origSystemText.length,
        gatewaySystemChars: sole.length,
        upstreamModel: next.model || null,
        ...(Object.keys(genSummary).length ? { generationConfig: genSummary } : {}),
        ...(capturedSystem ? { outboundSystemPrompt: capturedSystem } : {}),
      },
    };
  }

  // 3. OpenAI Responses (Codex, OpenAI API-key)
  if (route === 'codex' || route === 'openai' || /\/responses(?:\?|$)/i.test(pathLower)) {
    if (route !== 'openai' && !/\/responses(?:\?|$)/i.test(pathLower)) return { body, modified: false };
    const next = structuredClone(body);
    const origSystemText = typeof next.instructions === 'string' ? next.instructions : '';
    if (sole) next.instructions = sole;
    else delete next.instructions;
    if (cfg.temperature !== undefined) next.temperature = cfg.temperature;
    if (cfg.topP !== undefined) next.top_p = cfg.topP;
    if (cfg.maxOutputTokens !== undefined) next.max_output_tokens = cfg.maxOutputTokens;
    if (cfg.reasoningEffort) {
      next.reasoning = { ...(next.reasoning && typeof next.reasoning === 'object' ? next.reasoning : {}), effort: cfg.reasoningEffort };
    }
    if (Array.isArray(next.input)) {
      next.input = cleanCodexInput(next.input);
    }
    const genSummary = {
      ...(next.temperature !== undefined ? { temperature: next.temperature } : {}),
      ...(next.top_p !== undefined ? { top_p: next.top_p } : {}),
      ...(next.max_output_tokens !== undefined ? { max_output_tokens: next.max_output_tokens } : {}),
      ...(next.reasoning !== undefined ? { reasoning: next.reasoning } : {}),
    };
    return {
      body: next,
      modified: true,
      stats: {
        originalSystemChars: origSystemText.length,
        gatewaySystemChars: sole.length,
        upstreamModel: next.model || null,
        ...(Object.keys(genSummary).length ? { generationConfig: genSummary } : {}),
        ...(capturedSystem ? { outboundSystemPrompt: capturedSystem } : {}),
      },
    };
  }

  // 4. OpenAI Chat Completions compatible (MiniMax OpenAI, API-key compatible)
  if (route === 'compatible' || route === 'minimax-account' || /\/chat\/completions(?:\?|$)/i.test(pathLower)) {
    if (route !== 'compatible' && !/\/chat\/completions(?:\?|$)/i.test(pathLower)) return { body, modified: false };
    const next = structuredClone(body);
    const messages = Array.isArray(next.messages) ? next.messages : [];
    const origSystemText = messages
      .filter(m => m?.role === 'system' || m?.role === 'developer')
      .map(m => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '')))
      .join('\n');
    const nonSystem = messages.filter(m => m?.role !== 'system' && m?.role !== 'developer');
    next.messages = sole ? [{ role: 'system', content: sole }, ...nonSystem] : nonSystem;
    if (cfg.temperature !== undefined) next.temperature = cfg.temperature;
    if (cfg.topP !== undefined) next.top_p = cfg.topP;
    if (cfg.maxOutputTokens !== undefined) next.max_tokens = cfg.maxOutputTokens;
    if (cfg.reasoningEffort) next.reasoning_effort = cfg.reasoningEffort;
    const genSummary = {
      ...(next.temperature !== undefined ? { temperature: next.temperature } : {}),
      ...(next.top_p !== undefined ? { top_p: next.top_p } : {}),
      ...(next.max_tokens !== undefined ? { max_tokens: next.max_tokens } : {}),
      ...(next.reasoning_effort !== undefined ? { reasoning_effort: next.reasoning_effort } : {}),
    };
    return {
      body: next,
      modified: true,
      stats: {
        originalSystemChars: origSystemText.length,
        gatewaySystemChars: sole.length,
        upstreamModel: next.model || null,
        ...(Object.keys(genSummary).length ? { generationConfig: genSummary } : {}),
        ...(capturedSystem ? { outboundSystemPrompt: capturedSystem } : {}),
      },
    };
  }

  return { body, modified: false };
}

/**
 * Extract raw chain-of-thought / reasoning text from a single parsed provider
 * SSE JSON event or non-streaming JSON response across Gemini/Antigravity,
 * Anthropic Messages, OpenAI Responses, and OpenAI-compatible Chat Completions.
 */
export function extractThoughtText(payload) {
  if (!payload || typeof payload !== 'object') return '';
  const pieces = [];

  // 1. Gemini / Antigravity (v1internal:streamGenerateContent / generateContent)
  const candidates = payload.response?.candidates || payload.candidates;
  if (Array.isArray(candidates)) {
    for (const cand of candidates) {
      const parts = cand?.content?.parts;
      if (!Array.isArray(parts)) continue;
      for (const part of parts) {
        if (part?.thought === true && typeof part.text === 'string' && part.text) {
          pieces.push(part.text);
        }
      }
    }
  }

  // 2. Anthropic Messages (streaming & non-streaming)
  if (payload.type === 'content_block_delta' && payload.delta?.type === 'thinking_delta' && typeof payload.delta.thinking === 'string') {
    pieces.push(payload.delta.thinking);
  } else if (payload.type === 'content_block_start' && payload.content_block?.type === 'thinking' && typeof payload.content_block.thinking === 'string' && payload.content_block.thinking) {
    pieces.push(payload.content_block.thinking);
  } else if (Array.isArray(payload.content)) {
    for (const block of payload.content) {
      if (block?.type === 'thinking' && typeof block.thinking === 'string' && block.thinking) {
        pieces.push(block.thinking);
      }
    }
  }

  // 3. OpenAI Responses (streaming & non-streaming)
  if ((payload.type === 'response.reasoning_text.delta' || payload.type === 'response.reasoning_summary_text.delta') && typeof payload.delta === 'string') {
    pieces.push(payload.delta);
  } else if (Array.isArray(payload.output)) {
    for (const item of payload.output) {
      if (item?.type !== 'reasoning') continue;
      for (const list of [item.content, item.summary]) {
        if (!Array.isArray(list)) continue;
        for (const part of list) {
          if (typeof part?.text === 'string' && part.text) pieces.push(part.text);
        }
      }
    }
  }

  // 4. OpenAI Chat Completions compatible (DeepSeek / MiniMax / Qwen / OpenRouter)
  if (Array.isArray(payload.choices)) {
    for (const choice of payload.choices) {
      const deltaThought = choice?.delta?.reasoning_content ?? choice?.delta?.reasoning;
      if (typeof deltaThought === 'string' && deltaThought) pieces.push(deltaThought);
      const msgThought = choice?.message?.reasoning_content ?? choice?.message?.reasoning;
      if (typeof msgThought === 'string' && msgThought) pieces.push(msgThought);
    }
  }

  return pieces.join('');
}

const MAX_THOUGHT_CHARS = 400_000;
const MAX_JSON_TAP_BYTES = 4 * 1024 * 1024;

/**
 * Passive response stream tap that extracts raw CoT from SSE or JSON responses
 * without modifying or delaying the forwarded response stream.
 */
export function createThoughtTap({ contentType = '', contentEncoding = '', onThought } = {}) {
  const ct = String(contentType || '').toLowerCase();
  const enc = String(contentEncoding || '').toLowerCase();
  const isSse = ct.includes('text/event-stream');
  const isJson = !isSse && ct.includes('json');
  let lineBuf = '';
  let jsonChunks = [];
  let jsonBytes = 0;
  let captured = '';

  const recordText = text => {
    if (!text) return;
    if (captured.length < MAX_THOUGHT_CHARS) {
      const remaining = MAX_THOUGHT_CHARS - captured.length;
      const slice = text.length > remaining ? text.slice(0, remaining) : text;
      captured += slice;
      try { onThought?.(slice); } catch {}
    }
  };

  const processSseLine = rawLine => {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') return;
    try {
      const parsed = JSON.parse(data);
      const thought = extractThoughtText(parsed);
      if (thought) recordText(thought);
    } catch {
      // Ignore partial or non-JSON SSE data frames.
    }
  };

  const handleDecoded = chunk => {
    if (!chunk || !chunk.length) return;
    if (isSse || (!isJson && chunk.includes('data:'))) {
      lineBuf += chunk.toString('utf8');
      let nl;
      while ((nl = lineBuf.indexOf('\n')) !== -1) {
        const line = lineBuf.slice(0, nl);
        lineBuf = lineBuf.slice(nl + 1);
        processSseLine(line);
      }
      return;
    }
    if (isJson && jsonBytes < MAX_JSON_TAP_BYTES) {
      jsonChunks.push(Buffer.from(chunk));
      jsonBytes += chunk.length;
    }
  };

  let decompressor = null;
  try {
    if (enc.includes('gzip')) decompressor = zlib.createGunzip();
    else if (enc.includes('br')) decompressor = zlib.createBrotliDecompress();
    else if (enc.includes('deflate')) decompressor = zlib.createInflate();
  } catch {
    decompressor = null;
  }
  if (decompressor) {
    decompressor.on('data', handleDecoded);
    decompressor.on('error', () => {});
  }

  return {
    push(chunk) {
      if (!chunk || !chunk.length) return;
      try {
        if (decompressor) decompressor.write(chunk);
        else handleDecoded(chunk);
      } catch {}
    },
    end() {
      try {
        if (decompressor) decompressor.end();
        if (lineBuf.trim()) {
          processSseLine(lineBuf);
          lineBuf = '';
        }
        if (jsonChunks.length) {
          const parsed = JSON.parse(Buffer.concat(jsonChunks).toString('utf8'));
          const thought = extractThoughtText(parsed);
          if (thought) recordText(thought);
          jsonChunks = [];
        }
      } catch {}
    },
    getText: () => captured,
    getChars: () => captured.length,
  };
}

/**
 * Synchronous sole-system-prompt enforcement for direct API-key routes in lib/providers.mjs
 * when the user has enabled Prompt Gateway for that API connection.
 */
export function enforceApiPromptGateway({ protocol, body, soleSystemPrompt = '', gatewayConfig = null }) {
  const route = protocol === 'openai' ? 'openai' : protocol === 'anthropic' ? 'anthropic' : 'compatible';
  return rewriteGatewayRequest({ route, body, soleSystemPrompt, gatewayConfig });
}

function resolveUpstreamTarget({ req, upstreamOrigin, allowDynamicUpstream, token }) {
  if (allowDynamicUpstream) {
    const providedToken = req.headers['x-blackice-gateway-token'];
    if (!token || providedToken !== token) {
      return { error: { status: 403, message: 'Invalid prompt gateway token.' } };
    }
    const rawTarget = req.headers['x-blackice-gateway-target'];
    if (typeof rawTarget !== 'string' || !rawTarget) {
      return { error: { status: 400, message: 'Missing prompt gateway target.' } };
    }
    let parsed;
    try { parsed = new URL(rawTarget); } catch {
      return { error: { status: 400, message: 'Invalid prompt gateway target URL.' } };
    }
    if (parsed.protocol !== 'https:' || !DYNAMIC_UPSTREAM_ALLOWLIST.has(parsed.hostname.toLowerCase())) {
      return { error: { status: 403, message: 'Prompt gateway target host is not allowed.' } };
    }
    return {
      url: parsed,
      path: parsed.pathname + parsed.search,
    };
  }
  const base = new URL(upstreamOrigin);
  const basePath = base.pathname.replace(/\/+$/, '');
  const reqPath = req.url || '/';
  const fullPath = basePath && !reqPath.startsWith(basePath + '/') && reqPath !== basePath
    ? basePath + (reqPath.startsWith('/') ? reqPath : '/' + reqPath)
    : reqPath;
  return {
    url: base,
    path: fullPath,
  };
}

/**
 * Start a per-turn loopback HTTP Prompt Gateway on 127.0.0.1:0.
 * Rewrites matching LLM requests so BLACKICE is the sole system prompt,
 * and relays all other endpoints and streaming responses transparently.
 */
export async function createPromptGateway({
  route,
  upstreamOrigin,
  allowDynamicUpstream = false,
  soleSystemPrompt = '',
  gatewayConfig = null,
  onRewrite,
  onThought,
} = {}) {
  if (!allowDynamicUpstream && !upstreamOrigin) {
    throw new Error('Prompt gateway requires an upstreamOrigin or allowDynamicUpstream.');
  }
  const token = randomBytes(24).toString('hex');
  const stats = {
    route,
    totalRequests: 0,
    rewrittenRequests: 0,
    thoughtChars: 0,
    lastRewrite: null,
  };
  const thoughtChunks = [];
  const wireRequests = [];

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      stats.totalRequests++;
      const resolved = resolveUpstreamTarget({ req, upstreamOrigin, allowDynamicUpstream, token });
      if (resolved.error) {
        res.writeHead(resolved.error.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: resolved.error.message }));
        return;
      }
      const target = resolved.url;
      const rawBody = Buffer.concat(chunks);
      let forwardBody = rawBody;
      const outHeaders = { ...req.headers, host: target.host };
      delete outHeaders.connection;
      delete outHeaders['x-blackice-gateway-token'];
      delete outHeaders['x-blackice-gateway-target'];

      let reqEntry = null;
      const isLlmEndpoint = /generatecontent|\/messages(?:\?|$)|\/responses(?:\?|$)|\/chat\/completions(?:\?|$)/i.test(resolved.path || '');

      if (rawBody.length && req.method === 'POST') {
        const decoded = decodeBody(rawBody, req.headers['content-encoding']);
        try {
          const parsed = JSON.parse(decoded.toString('utf8'));
          const rewritten = rewriteGatewayRequest({
            route,
            requestPath: resolved.path,
            body: parsed,
            soleSystemPrompt,
            gatewayConfig,
          });
          if (rewritten.modified) {
            forwardBody = Buffer.from(JSON.stringify(rewritten.body), 'utf8');
            delete outHeaders['content-encoding'];
            outHeaders['content-length'] = String(forwardBody.length);
            stats.rewrittenRequests++;
            reqEntry = {
              at: new Date().toISOString(),
              path: resolved.path,
              modified: true,
              requestBytes: forwardBody.length,
              upstreamStatus: null,
              thoughtChars: 0,
              ...(rewritten.stats || {}),
            };
            stats.lastRewrite = reqEntry;
            if (wireRequests.length >= 20) wireRequests.shift();
            wireRequests.push(reqEntry);
            try { onRewrite?.(stats.lastRewrite); } catch {}
          } else if (rewritten.skippedReason) {
            reqEntry = {
              at: new Date().toISOString(),
              path: resolved.path,
              modified: false,
              skippedReason: rewritten.skippedReason,
              requestBytes: rawBody.length,
              upstreamStatus: null,
              thoughtChars: 0,
            };
            if (wireRequests.length >= 20) wireRequests.shift();
            wireRequests.push(reqEntry);
          }
        } catch {
          // Non-JSON payload: forward unchanged.
        }
      }

      const transport = target.protocol === 'http:' ? http : https;
      const upstreamReq = transport.request({
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || (target.protocol === 'http:' ? 80 : 443),
        method: req.method,
        path: resolved.path,
        headers: outHeaders,
      }, upstreamRes => {
        const statusCode = upstreamRes.statusCode || 502;
        if (reqEntry) reqEntry.upstreamStatus = statusCode;
        res.writeHead(statusCode, upstreamRes.headers);
        if (reqEntry?.modified || (isLlmEndpoint && !reqEntry?.skippedReason)) {
          const tap = createThoughtTap({
            contentType: upstreamRes.headers['content-type'],
            contentEncoding: upstreamRes.headers['content-encoding'],
            onThought: delta => {
              if (!delta) return;
              if (stats.thoughtChars < MAX_THOUGHT_CHARS) {
                thoughtChunks.push(delta);
                stats.thoughtChars += delta.length;
                if (reqEntry) reqEntry.thoughtChars += delta.length;
                try { onThought?.(delta, { path: resolved.path }); } catch {}
              }
            },
          });
          upstreamRes.on('data', chunk => tap.push(chunk));
          upstreamRes.on('end', () => tap.end());
        }
        upstreamRes.pipe(res);
      });
      upstreamReq.on('error', err => {
        if (!res.headersSent) {
          res.writeHead(502, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'Prompt gateway upstream error: ' + err.message }));
        } else {
          res.destroy(err);
        }
      });
      req.on('aborted', () => upstreamReq.destroy());
      upstreamReq.end(forwardBody);
    });
  });

  // Reject WebSocket upgrade requests cleanly so clients (e.g. Codex) fall back to HTTP SSE.
  server.on('upgrade', (_req, socket) => {
    socket.write('HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    socket.destroy();
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const address = server.address();
  const url = `http://127.0.0.1:${address.port}`;
  let closed = false;

  return {
    url,
    token,
    stats,
    getTrace: () => {
      const rawThoughts = thoughtChunks.join('').trim();
      return {
        rawThoughts,
        wireAudit: {
          route,
          gatewayActive: true,
          totalRequests: stats.totalRequests,
          rewrittenRequests: stats.rewrittenRequests,
          thoughtChars: rawThoughts.length,
          lastRewrite: stats.lastRewrite ? { ...stats.lastRewrite } : null,
          requests: wireRequests.map(r => ({ ...r })),
        },
      };
    },
    close: () => new Promise(resolve => {
      if (closed) return resolve();
      closed = true;
      server.closeAllConnections?.();
      server.close(() => resolve());
    }),
  };
}
