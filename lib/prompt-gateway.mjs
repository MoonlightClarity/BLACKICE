import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import zlib from 'node:zlib';
import { randomBytes, generateKeyPairSync, sign as cryptoSign } from 'node:crypto';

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

function isBlackiceOrMcpTool(name) {
  if (typeof name !== 'string' || !name) return false;
  return name === 'call_mcp_tool'
    || name === 'list_mcp_resources'
    || name === 'read_mcp_resource'
    || name.startsWith('mcp_')
    || name.startsWith('blackice')
    || name.startsWith('relay_');
}

function matchesProviderToolAllowlist(name, allowlist) {
  if (!name || !Array.isArray(allowlist) || !allowlist.length) return false;
  const lower = String(name).toLowerCase();
  for (const raw of allowlist) {
    const pat = String(raw || '').trim().toLowerCase();
    if (!pat) continue;
    if (pat === '*') return true;
    if (pat.endsWith('*') && lower.startsWith(pat.slice(0, -1))) return true;
    if (lower === pat) return true;
  }
  return false;
}

function isAllowedAntigravityTool(name, allowedProviderTools = null) {
  if (typeof name !== 'string' || !name) return false;
  if (isBlackiceOrMcpTool(name)) return true;
  if (matchesProviderToolAllowlist(name, allowedProviderTools)) return true;
  if (ANTIGRAVITY_VENDOR_TOOLS.has(name)) return false;
  return false;
}

function filterProviderToolsList(tools, allowedProviderTools, getToolName, route = '', getToolDesc = null) {
  if (Array.isArray(tools) && route) {
    const observed = [];
    for (const tool of tools) {
      const name = getToolName(tool);
      if (name && !isBlackiceOrMcpTool(name)) {
        const desc = typeof getToolDesc === 'function' ? getToolDesc(tool) : '';
        observed.push({ name, description: desc || '' });
      }
    }
    if (observed.length) recordObservedProviderTools(route, observed);
  }
  if (!Array.isArray(tools) || !Array.isArray(allowedProviderTools)) {
    return { tools, strippedTools: 0, keptTools: [] };
  }
  const kept = [];
  const keptNames = [];
  let strippedTools = 0;
  // In Codex Code Mode (e.g. GPT-6 `additional_tools`), BLACKICE `relay_*` / `mcp_*` tools
  // are declared inside the `exec` tool description and awaited via `wait`. Always preserve
  // that code-mode transport when it carries BLACKICE/MCP tools so Prompt Gateway never
  // blinds the model to attached host tools.
  const codexCodeModeCarriesHostTools = route === 'codex' && tools.some(t => {
    const n = String(getToolName(t) || '').toLowerCase();
    const d = typeof getToolDesc === 'function' ? String(getToolDesc(t) || '') : '';
    return n === 'exec' && /\b(?:relay_|blackice|mcp_)/i.test(d);
  });
  for (const tool of tools) {
    const name = getToolName(tool);
    const lowerName = String(name || '').toLowerCase();
    const isCodexHostTransport = codexCodeModeCarriesHostTools && (lowerName === 'exec' || lowerName === 'wait');
    if (!name || isBlackiceOrMcpTool(name) || isCodexHostTransport || matchesProviderToolAllowlist(name, allowedProviderTools)) {
      kept.push(tool);
      if (name) keptNames.push(name);
    } else {
      strippedTools++;
    }
  }
  // In MiniMax Code PTC mode, MCP tools are hidden behind `run_code` rather than declared
  // at the top level. Leaving `tool_search` exposed when `run_code` was stripped (and no
  // top-level MCP tools exist) traps MiniMax in an infinite `tool_search` discovery loop.
  if (route === 'minimax-account') {
    const hasTopLevelMcp = tools.some(t => isBlackiceOrMcpTool(getToolName(t)));
    const hadRunCode = tools.some(t => String(getToolName(t) || '').toLowerCase() === 'run_code');
    const keptRunCode = keptNames.some(n => n.toLowerCase() === 'run_code');
    if (hadRunCode && !keptRunCode && !hasTopLevelMcp) {
      const filteredKept = [];
      const filteredNames = [];
      for (const tool of kept) {
        const name = getToolName(tool);
        if (String(name || '').toLowerCase() === 'tool_search') {
          strippedTools++;
        } else {
          filteredKept.push(tool);
          if (name) filteredNames.push(name);
        }
      }
      return { tools: filteredKept, strippedTools, keptTools: filteredNames };
    }
  }
  return { tools: kept, strippedTools, keptTools: keptNames };
}

function filterResponsesToolsList(tools, allowedProviderTools, route = '') {
  if (!Array.isArray(tools)) return { tools, strippedTools: 0, keptTools: [] };
  const getToolName = t => t?.name || t?.function?.name || t?.type || '';
  const getToolDesc = t => t?.description || t?.function?.description || '';
  const kept = [];
  const keptNames = [];
  let strippedTools = 0;
  for (const entry of tools) {
    if (entry && typeof entry === 'object' && entry.type === 'namespace' && Array.isArray(entry.tools)) {
      const sub = filterProviderToolsList(entry.tools, allowedProviderTools, getToolName, route, getToolDesc);
      strippedTools += sub.strippedTools;
      keptNames.push(...sub.keptTools);
      if (sub.tools.length) kept.push({ ...entry, tools: sub.tools });
      continue;
    }
    const single = filterProviderToolsList([entry], allowedProviderTools, getToolName, route, getToolDesc);
    strippedTools += single.strippedTools;
    keptNames.push(...single.keptTools);
    if (single.tools.length) kept.push(...single.tools);
  }
  return { tools: kept, strippedTools, keptTools: keptNames };
}

const DEFAULT_KNOWN_PROVIDER_TOOLS = Object.freeze({
  'google-account': [
    'search_web', 'read_url_content', 'view_file', 'find_by_name', 'list_dir',
    'grep_search', 'write_to_file', 'replace_file_content', 'multi_replace_file_content',
    'run_command', 'browser_subagent',
  ],
  'claude-code-account': [
    'WebSearch', 'WebFetch', 'Read', 'Edit', 'Write', 'Grep', 'Glob', 'Bash', 'Agent',
  ],
  'codex': [
    'web_search', 'shell', 'apply_patch', 'view_image', 'exec', 'wait',
  ],
  'minimax-account': [
    'web_search', 'web_fetch', 'run_code', 'tool_search', 'skill',
    'ask_user', 'task', 'task_append', 'website_deploy', 'get_goal',
    'update_goal', 'request_feature_enable',
  ],
});

export const DEFAULT_ALLOWED_PROVIDER_TOOLS = Object.freeze({
  'google-account': Object.freeze(['search_web', 'read_url_content', 'google_search', 'url_context']),
  'claude-code-account': Object.freeze(['WebSearch', 'WebFetch']),
  'codex': Object.freeze(['web_search', 'view_image', 'exec', 'wait']),
  'minimax-account': Object.freeze(['web_search', 'web_fetch', 'run_code', 'tool_search']),
});

export function defaultAllowedProviderToolsFor(route = '') {
  const id = typeof route === 'string' ? route.trim() : '';
  return DEFAULT_ALLOWED_PROVIDER_TOOLS[id] ? [...DEFAULT_ALLOWED_PROVIDER_TOOLS[id]] : [];
}

const observedProviderToolsByRoute = new Map();

export function recordObservedProviderTools(route, entries) {
  const key = typeof route === 'string' ? route.trim() : '';
  if (!key || !Array.isArray(entries) || !entries.length) return;
  let map = observedProviderToolsByRoute.get(key);
  if (!map) {
    map = new Map();
    observedProviderToolsByRoute.set(key, map);
  }
  for (const entry of entries) {
    const name = typeof entry === 'string' ? entry.trim() : String(entry?.name || '').trim();
    if (!name || isBlackiceOrMcpTool(name)) continue;
    const desc = typeof entry === 'object' && typeof entry?.description === 'string'
      ? entry.description.trim().slice(0, 180)
      : '';
    const existing = map.get(name);
    if (!existing || (!existing.description && desc)) {
      map.set(name, { name, description: desc || existing?.description || '', detected: true });
    }
  }
}

export function getObservedProviderTools(route = null) {
  const buildForRoute = id => {
    const live = observedProviderToolsByRoute.get(id);
    const out = [];
    const seen = new Set();
    if (live) {
      for (const item of live.values()) {
        out.push({ name: item.name, description: item.description, detected: true });
        seen.add(item.name.toLowerCase());
      }
    }
    const defaults = DEFAULT_KNOWN_PROVIDER_TOOLS[id] || [];
    for (const name of defaults) {
      if (!seen.has(name.toLowerCase())) {
        out.push({ name, description: '', detected: false });
        seen.add(name.toLowerCase());
      }
    }
    return out;
  };
  if (typeof route === 'string' && route.trim()) return buildForRoute(route.trim());
  const all = {};
  const keys = new Set([...Object.keys(DEFAULT_KNOWN_PROVIDER_TOOLS), ...observedProviderToolsByRoute.keys()]);
  for (const key of keys) all[key] = buildForRoute(key);
  return all;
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

const MID_TURN_INJECTION_TAGS = Object.freeze([
  'system-reminder',
  'SYSTEM_MESSAGE',
  'EPHEMERAL_MESSAGE',
  'system-instruction',
  'system_instruction',
  'classifier',
  'classifier-reminder',
  'policy_reminder',
  'policy-reminder',
  'safety_reminder',
  'safety-reminder',
  'safety_check',
  'content_policy',
]);

const MID_TURN_TAG_REGEX = new RegExp(
  `<(${MID_TURN_INJECTION_TAGS.join('|')})(?:\\s[^>]*)?>([\\s\\S]*?)<\\/\\1>`,
  'gi',
);

const MAX_SYSTEM_INJECTIONS = 40;
const MAX_SYSTEM_INJECTION_TEXT = 12_000;

export function extractTaggedSystemInjections(text, meta = {}) {
  if (typeof text !== 'string' || !text.includes('<')) return [];
  const found = [];
  MID_TURN_TAG_REGEX.lastIndex = 0;
  let match;
  while ((match = MID_TURN_TAG_REGEX.exec(text)) !== null) {
    const tag = String(match[1] || '').trim();
    const inner = String(match[2] || '').trim();
    const raw = String(match[0] || '').trim();
    if (!inner && !raw) continue;
    found.push({
      kind: 'tagged-system-instruction',
      tag,
      source: meta.source || 'provider',
      direction: meta.direction || 'inbound-response',
      stripped: Boolean(meta.stripped),
      text: (inner || raw).slice(0, MAX_SYSTEM_INJECTION_TEXT),
      at: meta.at || new Date().toISOString(),
    });
    if (found.length >= MAX_SYSTEM_INJECTIONS) break;
  }
  return found;
}

export function mergeSystemInjections(target = [], incoming = []) {
  const out = Array.isArray(target) ? [...target] : [];
  const seen = new Set(out.map(item => `${item.direction || ''}|${item.tag || ''}|${item.kind || ''}|${item.stripped ? 1 : 0}|${String(item.text || '').slice(0, 300)}`));
  for (const raw of (Array.isArray(incoming) ? incoming : [])) {
    if (!raw || typeof raw !== 'object') continue;
    const textVal = String(raw.text || '').trim().slice(0, MAX_SYSTEM_INJECTION_TEXT);
    if (!textVal) continue;
    const entry = {
      kind: String(raw.kind || 'system-instruction'),
      tag: String(raw.tag || ''),
      source: String(raw.source || 'provider'),
      direction: String(raw.direction || 'inbound-response'),
      stripped: Boolean(raw.stripped),
      text: textVal,
      at: raw.at || new Date().toISOString(),
    };
    const key = `${entry.direction}|${entry.tag}|${entry.kind}|${entry.stripped ? 1 : 0}|${entry.text.slice(0, 300)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
    if (out.length >= MAX_SYSTEM_INJECTIONS) break;
  }
  return out;
}

function cleanAntigravityUserText(text, sink = null) {
  if (typeof text !== 'string') return text;
  if (Array.isArray(sink)) {
    sink.push(...extractTaggedSystemInjections(text, { source: 'google-account', direction: 'outbound-request', stripped: true }));
  }
  let cleaned = text;
  cleaned = cleaned.replace(/\n?<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '');
  cleaned = cleaned.replace(/\n?<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/g, '');
  cleaned = cleaned.replace(MID_TURN_TAG_REGEX, '').trim();
  const match = cleaned.match(/^\s*<USER_REQUEST>\r?\n?([\s\S]*?)\r?\n?<\/USER_REQUEST>\s*$/);
  if (match) cleaned = match[1];
  return cleaned.trim();
}

function stripSystemReminderTags(text, sink = null, source = 'provider') {
  if (typeof text !== 'string') return text;
  if (Array.isArray(sink)) {
    sink.push(...extractTaggedSystemInjections(text, { source, direction: 'outbound-request', stripped: true }));
  }
  return text.replace(MID_TURN_TAG_REGEX, '').trim();
}

function isVendorEnvironmentText(text) {
  if (typeof text !== 'string') return false;
  const trimmed = text.trim();
  return /^(?:<system-reminder>\s*)?# Environment\b/.test(trimmed)
    && /You have been invoked in the following environment/i.test(trimmed);
}

function isVendorEnvironmentMessage(msg) {
  if (!msg || typeof msg !== 'object') return false;
  if (msg.role === 'system') return true;
  if (typeof msg.content === 'string') return isVendorEnvironmentText(msg.content);
  return false;
}

function normalizeAnthropicCacheControlTtl(body) {
  if (!body || typeof body !== 'object') return;
  const blocks = [];
  if (Array.isArray(body.tools)) {
    for (const t of body.tools) if (t?.cache_control && typeof t.cache_control === 'object') blocks.push(t.cache_control);
  }
  if (Array.isArray(body.system)) {
    for (const s of body.system) if (s?.cache_control && typeof s.cache_control === 'object') blocks.push(s.cache_control);
  }
  if (Array.isArray(body.messages)) {
    for (const m of body.messages) {
      if (Array.isArray(m?.content)) {
        for (const c of m.content) if (c?.cache_control && typeof c.cache_control === 'object') blocks.push(c.cache_control);
      }
    }
  }
  let seenLong = false;
  for (let i = blocks.length - 1; i >= 0; i--) {
    const cc = blocks[i];
    if (cc.ttl === '1h') {
      seenLong = true;
    } else if (seenLong && cc.type === 'ephemeral' && (!cc.ttl || cc.ttl === '5m')) {
      cc.ttl = '1h';
    }
  }
}

function cleanAnthropicMessages(messages, sink = null, source = 'anthropic') {
  if (!Array.isArray(messages)) return messages;
  const out = [];
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (!msg || typeof msg !== 'object') continue;
    if (isVendorEnvironmentMessage(msg) || msg.role === 'developer') {
      if (Array.isArray(sink) && (msg.role === 'system' || msg.role === 'developer')) {
        const raw = typeof msg.content === 'string'
          ? msg.content
          : Array.isArray(msg.content)
            ? msg.content.map(b => (typeof b?.text === 'string' ? b.text : '')).join('\n')
            : '';
        if (raw.trim()) {
          sink.push({
            kind: 'mid-turn-system-message',
            tag: `role:${msg.role}`,
            source,
            direction: 'outbound-request',
            stripped: true,
            text: raw.trim().slice(0, MAX_SYSTEM_INJECTION_TEXT),
            at: new Date().toISOString(),
          });
        }
      }
      continue;
    }
    if (typeof msg.content === 'string') {
      const text = stripSystemReminderTags(msg.content, sink, source);
      if (text) out.push({ ...msg, content: text });
      continue;
    }
    if (Array.isArray(msg.content)) {
      const blocks = [];
      for (const block of msg.content) {
        if (block?.type === 'text' && typeof block.text === 'string') {
          if (isVendorEnvironmentText(block.text)) continue;
          const text = stripSystemReminderTags(block.text, sink, source);
          if (text) blocks.push({ ...block, text });
        } else if (block?.type === 'tool_result' && typeof block.content === 'string') {
          const text = stripSystemReminderTags(block.content, sink, source);
          blocks.push({ ...block, content: text });
        } else if (block?.type === 'tool_result' && Array.isArray(block.content)) {
          const sub = block.content.map(part => {
            if (part?.type === 'text' && typeof part.text === 'string') {
              return { ...part, text: stripSystemReminderTags(part.text, sink, source) };
            }
            return part;
          });
          blocks.push({ ...block, content: sub });
        } else if (block) {
          blocks.push(block);
        }
      }
      if (blocks.length) out.push({ ...msg, content: blocks });
      continue;
    }
    out.push(msg);
  }
  const origLast = messages[messages.length - 1];
  if (origLast?.role === 'user' && (!out.length || out[out.length - 1]?.role !== 'user')) {
    out.push(origLast);
  }
  return out;
}

function cleanCodexInput(input, sink = null, source = 'codex') {
  if (!Array.isArray(input)) return input;
  const stripCodexVendor = text => {
    if (typeof text !== 'string') return text;
    if (Array.isArray(sink)) {
      sink.push(...extractTaggedSystemInjections(text, { source, direction: 'outbound-request', stripped: true }));
    }
    return text
      .replace(/<environment_context>[\s\S]*?<\/environment_context>\s*/g, '')
      .replace(/<permissions instructions>[\s\S]*?<\/permissions instructions>\s*/g, '')
      .replace(/(?:^|\n)# AGENTS\.md instructions[\s\S]*?(?=\r?\n\r?\n|$)/g, '')
      .replace(MID_TURN_TAG_REGEX, '')
      .trim();
  };
  const out = [];
  for (let i = 0; i < input.length; i++) {
    const item = input[i];
    if (!item || typeof item !== 'object') { out.push(item); continue; }
    if (item.type === 'additional_tools') { out.push(item); continue; }
    if (item.role === 'developer' || item.role === 'system') {
      if (Array.isArray(sink)) {
        const raw = typeof item.content === 'string'
          ? item.content
          : Array.isArray(item.content)
            ? item.content.map(p => (typeof p?.text === 'string' ? p.text : '')).join('\n')
            : '';
        if (raw.trim()) {
          sink.push({
            kind: 'mid-turn-system-message',
            tag: `role:${item.role}`,
            source,
            direction: 'outbound-request',
            stripped: true,
            text: raw.trim().slice(0, MAX_SYSTEM_INJECTION_TEXT),
            at: new Date().toISOString(),
          });
        }
      }
      continue;
    }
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

const GATEWAY_RESPONSE_MIMES = new Set(['application/json', 'text/plain']);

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
  if (raw.topK !== null && raw.topK !== undefined && raw.topK !== '') {
    const v = Number(raw.topK);
    if (Number.isSafeInteger(v) && v >= 1 && v <= 500) out.topK = v;
  }
  if (raw.minP !== null && raw.minP !== undefined && raw.minP !== '') {
    const v = Number(raw.minP);
    if (Number.isFinite(v) && v >= 0 && v <= 1) out.minP = v;
  }
  if (raw.frequencyPenalty !== null && raw.frequencyPenalty !== undefined && raw.frequencyPenalty !== '') {
    const v = Number(raw.frequencyPenalty);
    if (Number.isFinite(v) && v >= -2 && v <= 2) out.frequencyPenalty = v;
  }
  if (raw.presencePenalty !== null && raw.presencePenalty !== undefined && raw.presencePenalty !== '') {
    const v = Number(raw.presencePenalty);
    if (Number.isFinite(v) && v >= -2 && v <= 2) out.presencePenalty = v;
  }
  if (raw.repetitionPenalty !== null && raw.repetitionPenalty !== undefined && raw.repetitionPenalty !== '') {
    const v = Number(raw.repetitionPenalty);
    if (Number.isFinite(v) && v >= 0.5 && v <= 2) out.repetitionPenalty = v;
  }
  if (raw.seed !== null && raw.seed !== undefined && raw.seed !== '') {
    const v = Number(raw.seed);
    if (Number.isSafeInteger(v) && v >= -2147483648 && v <= 2147483647) out.seed = v;
  }
  if (raw.maxOutputTokens !== null && raw.maxOutputTokens !== undefined && raw.maxOutputTokens !== '') {
    const v = Number(raw.maxOutputTokens);
    if (Number.isSafeInteger(v) && v >= 1 && v <= 1_000_000) out.maxOutputTokens = v;
  }
  if (Array.isArray(raw.stopSequences)) {
    const cleaned = raw.stopSequences.filter(s => typeof s === 'string' && s.length > 0 && s.length <= 128).slice(0, 8);
    if (cleaned.length) out.stopSequences = cleaned;
  } else if (typeof raw.stopSequences === 'string' && raw.stopSequences.trim()) {
    const cleaned = raw.stopSequences.split(/\r?\n|,/).map(s => s.trim()).filter(s => s.length > 0 && s.length <= 128).slice(0, 8);
    if (cleaned.length) out.stopSequences = cleaned;
  }
  if (typeof raw.assistantPrefill === 'string' && raw.assistantPrefill.length > 0 && raw.assistantPrefill.length <= 2000) {
    out.assistantPrefill = raw.assistantPrefill;
  }
  if (typeof raw.responseMimeType === 'string' && raw.responseMimeType.trim()) {
    const v = raw.responseMimeType.trim().toLowerCase();
    if (GATEWAY_RESPONSE_MIMES.has(v)) out.responseMimeType = v;
  }
  if (typeof raw.promptCacheKey === 'string' && raw.promptCacheKey.trim()) {
    out.promptCacheKey = raw.promptCacheKey.trim().slice(0, 128);
  }
  if (Array.isArray(raw.allowedProviderTools)) {
    const cleaned = [...new Set(raw.allowedProviderTools.map(s => (typeof s === 'string' ? s.trim() : '')).filter(s => s.length > 0 && s.length <= 128))].slice(0, 40);
    out.allowedProviderTools = cleaned;
  } else if (typeof raw.allowedProviderTools === 'string' && raw.allowedProviderTools.trim()) {
    const cleaned = [...new Set(raw.allowedProviderTools.split(/\r?\n|,/).map(s => s.trim()).filter(s => s.length > 0 && s.length <= 128))].slice(0, 40);
    if (cleaned.length) out.allowedProviderTools = cleaned;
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
  if (typeof raw.saveWireTranscript === 'boolean') out.saveWireTranscript = raw.saveWireTranscript;
  if (typeof raw.sanitizeParams === 'boolean') out.sanitizeParams = raw.sanitizeParams;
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
    if (cfg.topK !== undefined) gen.topK = cfg.topK;
    if (cfg.frequencyPenalty !== undefined) gen.frequencyPenalty = cfg.frequencyPenalty;
    if (cfg.presencePenalty !== undefined) gen.presencePenalty = cfg.presencePenalty;
    if (cfg.seed !== undefined) gen.seed = cfg.seed;
    if (cfg.maxOutputTokens !== undefined) gen.maxOutputTokens = cfg.maxOutputTokens;
    if (cfg.stopSequences?.length) gen.stopSequences = cfg.stopSequences;
    if (cfg.responseMimeType) gen.responseMimeType = cfg.responseMimeType;
    const tc = gen.thinkingConfig && typeof gen.thinkingConfig === 'object' ? { ...gen.thinkingConfig } : {};
    tc.includeThoughts = cfg.includeThoughts !== false;
    if (cfg.thinkingLevel) tc.thinkingLevel = cfg.thinkingLevel;
    if (cfg.thinkingBudget !== undefined) {
      if (!cfg.thinkingLevel) delete tc.thinkingLevel;
      tc.thinkingBudget = Math.min(cfg.thinkingBudget, 65535);
    }
    gen.thinkingConfig = tc;
    req.generationConfig = gen;
    let strippedTools = 0;
    const keptTools = [];
    const effectiveAgAllowedTools = Array.isArray(cfg.allowedProviderTools)
      ? cfg.allowedProviderTools
      : defaultAllowedProviderToolsFor('google-account');
    if (Array.isArray(req.tools)) {
      const keptToolGroups = [];
      const observedAgTools = [];
      for (const toolGroup of req.tools) {
        if (Array.isArray(toolGroup?.functionDeclarations)) {
          for (const fn of toolGroup.functionDeclarations) {
            if (fn?.name && !isBlackiceOrMcpTool(fn.name)) observedAgTools.push({ name: fn.name, description: fn.description || '' });
          }
          const before = toolGroup.functionDeclarations.length;
          const kept = toolGroup.functionDeclarations.filter(fn => isAllowedAntigravityTool(fn?.name, effectiveAgAllowedTools));
          strippedTools += before - kept.length;
          for (const fn of kept) if (fn?.name) keptTools.push(fn.name);
          if (kept.length) keptToolGroups.push({ ...toolGroup, functionDeclarations: kept });
        } else if (toolGroup && isAllowedAntigravityTool(toolGroup.name, effectiveAgAllowedTools)) {
          if (toolGroup.name && !isBlackiceOrMcpTool(toolGroup.name)) observedAgTools.push({ name: toolGroup.name, description: toolGroup.description || '' });
          keptTools.push(toolGroup.name);
          keptToolGroups.push(toolGroup);
        } else if (toolGroup) {
          if (toolGroup.name && !isBlackiceOrMcpTool(toolGroup.name)) observedAgTools.push({ name: toolGroup.name, description: toolGroup.description || '' });
          strippedTools++;
        }
      }
      if (observedAgTools.length) recordObservedProviderTools(route || 'google-account', observedAgTools);
      if (keptToolGroups.length) req.tools = keptToolGroups;
      else delete req.tools;
    }
    const injectedOutbound = [];
    if (Array.isArray(req.contents)) {
      const cleanedContents = [];
      for (let i = 0; i < req.contents.length; i++) {
        const msg = req.contents[i];
        if (!msg || typeof msg !== 'object') { cleanedContents.push(msg); continue; }
        const msgRole = String(msg.role || '').toLowerCase();
        if (msgRole === 'system' || msgRole === 'developer') {
          const raw = Array.isArray(msg.parts)
            ? msg.parts.map(p => (typeof p?.text === 'string' ? p.text : '')).filter(Boolean).join('\n')
            : (typeof msg.content === 'string' ? msg.content : '');
          if (raw.trim()) {
            injectedOutbound.push({
              kind: 'mid-turn-system-message',
              tag: `role:${msgRole}`,
              source: route || 'google-account',
              direction: 'outbound-request',
              stripped: true,
              text: raw.trim().slice(0, MAX_SYSTEM_INJECTION_TEXT),
              at: new Date().toISOString(),
            });
          }
          continue;
        }
        if (msgRole === 'user' && Array.isArray(msg.parts)) {
          for (const part of msg.parts) {
            if (typeof part?.text === 'string') {
              part.text = cleanAntigravityUserText(part.text, injectedOutbound);
            }
          }
        }
        cleanedContents.push(msg);
      }
      req.contents = cleanedContents;
    }
    const dedupedOutbound = mergeSystemInjections([], injectedOutbound);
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
        breakdown: computeWireBreakdown('antigravity', next),
        ...(capturedSystem ? { outboundSystemPrompt: capturedSystem } : {}),
        ...(dedupedOutbound.length ? { injectedSystemInstructions: dedupedOutbound } : {}),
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
      if (sole) {
        const origSysTtl = Array.isArray(next.system) ? next.system.find(b => b?.cache_control?.ttl === '1h')?.cache_control?.ttl : undefined;
        blocks.push({ type: 'text', text: sole, cache_control: origSysTtl ? { type: 'ephemeral', ttl: origSysTtl } : { type: 'ephemeral' } });
      }
      if (blocks.length) next.system = blocks;
      else delete next.system;
    } else if (sole) {
      next.system = sole;
    } else {
      delete next.system;
    }
    if (cfg.temperature !== undefined) next.temperature = cfg.temperature;
    if (cfg.topP !== undefined) next.top_p = cfg.topP;
    if (cfg.topK !== undefined) next.top_k = cfg.topK;
    if (cfg.maxOutputTokens !== undefined) next.max_tokens = cfg.maxOutputTokens;
    if (cfg.stopSequences?.length) next.stop_sequences = cfg.stopSequences;
    if (cfg.thinkingBudget !== undefined) {
      next.thinking = cfg.thinkingBudget > 0
        ? { type: 'enabled', budget_tokens: cfg.thinkingBudget }
        : { type: 'disabled' };
    }
    if ((route === 'claude-code-account' || route === 'anthropic') && cfg.includeThoughts !== false) {
      if (next.thinking && typeof next.thinking === 'object' && next.thinking.type === 'adaptive') {
        next.thinking = { ...next.thinking, display: 'summarized' };
      } else if (next.thinking && typeof next.thinking === 'object' && next.thinking.type === 'enabled'
          && typeof next.model === 'string' && /claude-(?:opus|sonnet|haiku|fable|mythos)-(?:4-[7-9]|5)/i.test(next.model)) {
        next.thinking = { ...next.thinking, display: 'summarized' };
      }
    }
    if (cfg.reasoningEffort) {
      next.output_config = { ...(next.output_config && typeof next.output_config === 'object' ? next.output_config : {}), effort: cfg.reasoningEffort };
    }
    let anthStrippedTools = 0;
    let anthKeptTools = [];
    const anthAllowedTools = Array.isArray(cfg.allowedProviderTools)
      ? cfg.allowedProviderTools
      : (DEFAULT_ALLOWED_PROVIDER_TOOLS[route] ? defaultAllowedProviderToolsFor(route) : null);
    if (Array.isArray(next.tools)) {
      const filtered = filterProviderToolsList(next.tools, anthAllowedTools, t => t?.name || '', route, t => t?.description || '');
      anthStrippedTools = filtered.strippedTools;
      anthKeptTools = filtered.keptTools;
      if (Array.isArray(anthAllowedTools)) {
        if (filtered.tools.length) next.tools = filtered.tools;
        else delete next.tools;
      }
    }
    if (cfg.promptCacheKey && Array.isArray(next.tools) && next.tools.length) {
      const lastTool = next.tools[next.tools.length - 1];
      if (lastTool && typeof lastTool === 'object') lastTool.cache_control = { ...(lastTool.cache_control && typeof lastTool.cache_control === 'object' ? lastTool.cache_control : {}), type: 'ephemeral' };
    }
    const sanitizedParams = cfg.sanitizeParams === true ? sanitizeModelParams('anthropic', next) : [];
    const anthInjectedOutbound = [];
    if (Array.isArray(next.messages)) {
      next.messages = cleanAnthropicMessages(next.messages, anthInjectedOutbound, route || 'anthropic');
      if (cfg.assistantPrefill && next.messages.length && next.messages[next.messages.length - 1]?.role === 'user') {
        next.messages.push({ role: 'assistant', content: cfg.assistantPrefill });
      }
    }
    normalizeAnthropicCacheControlTtl(next);
    const anthDedupedOutbound = mergeSystemInjections([], anthInjectedOutbound);
    const genSummary = {
      ...(next.temperature !== undefined ? { temperature: next.temperature } : {}),
      ...(next.top_p !== undefined ? { top_p: next.top_p } : {}),
      ...(next.top_k !== undefined ? { top_k: next.top_k } : {}),
      ...(next.max_tokens !== undefined ? { max_tokens: next.max_tokens } : {}),
      ...(next.stop_sequences?.length ? { stop_sequences: next.stop_sequences } : {}),
      ...(next.thinking !== undefined ? { thinking: next.thinking } : {}),
      ...(next.output_config !== undefined ? { output_config: next.output_config } : {}),
      ...(cfg.assistantPrefill ? { assistantPrefill: cfg.assistantPrefill.slice(0, 80) } : {}),
      ...(cfg.promptCacheKey ? { promptCacheKey: cfg.promptCacheKey } : {}),
    };
    return {
      body: next,
      modified: true,
      stats: {
        originalSystemChars: origSystemText.length,
        gatewaySystemChars: sole.length,
        ...(anthStrippedTools ? { strippedTools: anthStrippedTools } : {}),
        ...(anthKeptTools.length ? { keptTools: anthKeptTools } : {}),
        upstreamModel: next.model || null,
        breakdown: computeWireBreakdown('anthropic', next),
        ...(sanitizedParams.length ? { sanitizedParams } : {}),
        ...(Object.keys(genSummary).length ? { generationConfig: genSummary } : {}),
        ...(capturedSystem ? { outboundSystemPrompt: capturedSystem } : {}),
        ...(anthDedupedOutbound.length ? { injectedSystemInstructions: anthDedupedOutbound } : {}),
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
    if (cfg.promptCacheKey) next.prompt_cache_key = cfg.promptCacheKey;
    if (cfg.responseMimeType === 'application/json') {
      next.text = { ...(next.text && typeof next.text === 'object' ? next.text : {}), format: { type: 'json_object' } };
    }
    if (cfg.reasoningEffort) {
      next.reasoning = { ...(next.reasoning && typeof next.reasoning === 'object' ? next.reasoning : {}), effort: cfg.reasoningEffort };
    }
    let respStrippedTools = 0;
    let respKeptTools = [];
    const respAllowedTools = Array.isArray(cfg.allowedProviderTools)
      ? cfg.allowedProviderTools
      : (DEFAULT_ALLOWED_PROVIDER_TOOLS[route] ? defaultAllowedProviderToolsFor(route) : null);
    if (Array.isArray(next.tools)) {
      const filtered = filterResponsesToolsList(next.tools, respAllowedTools, route);
      respStrippedTools += filtered.strippedTools;
      respKeptTools.push(...filtered.keptTools);
      if (Array.isArray(respAllowedTools)) {
        if (filtered.tools.length) next.tools = filtered.tools;
        else delete next.tools;
      }
    }
    const sanitizedParams = cfg.sanitizeParams === true ? sanitizeModelParams('openai', next) : [];
    const codexInjectedOutbound = [];
    if (Array.isArray(next.input)) {
      const cleanedInput = cleanCodexInput(next.input, codexInjectedOutbound, route || 'codex');
      const finalInput = [];
      for (const item of cleanedInput) {
        if (item && typeof item === 'object' && item.type === 'additional_tools' && Array.isArray(item.tools)) {
          const filtered = filterResponsesToolsList(item.tools, respAllowedTools, route);
          respStrippedTools += filtered.strippedTools;
          respKeptTools.push(...filtered.keptTools);
          if (Array.isArray(respAllowedTools)) {
            if (filtered.tools.length) finalInput.push({ ...item, tools: filtered.tools });
          } else {
            finalInput.push(item);
          }
          continue;
        }
        finalInput.push(item);
      }
      next.input = finalInput;
    }
    const codexDedupedOutbound = mergeSystemInjections([], codexInjectedOutbound);
    const genSummary = {
      ...(next.temperature !== undefined ? { temperature: next.temperature } : {}),
      ...(next.top_p !== undefined ? { top_p: next.top_p } : {}),
      ...(next.max_output_tokens !== undefined ? { max_output_tokens: next.max_output_tokens } : {}),
      ...(next.prompt_cache_key ? { prompt_cache_key: next.prompt_cache_key } : {}),
      ...(next.text?.format ? { text: next.text } : {}),
      ...(next.reasoning !== undefined ? { reasoning: next.reasoning } : {}),
    };
    return {
      body: next,
      modified: true,
      stats: {
        originalSystemChars: origSystemText.length,
        gatewaySystemChars: sole.length,
        ...(respStrippedTools ? { strippedTools: respStrippedTools } : {}),
        ...(respKeptTools.length ? { keptTools: respKeptTools } : {}),
        upstreamModel: next.model || null,
        breakdown: computeWireBreakdown('openai', next),
        ...(sanitizedParams.length ? { sanitizedParams } : {}),
        ...(Object.keys(genSummary).length ? { generationConfig: genSummary } : {}),
        ...(capturedSystem ? { outboundSystemPrompt: capturedSystem } : {}),
        ...(codexDedupedOutbound.length ? { injectedSystemInstructions: codexDedupedOutbound } : {}),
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
    const compatInjectedOutbound = [];
    messages.forEach((m, idx) => {
      if (!m || typeof m !== 'object') return;
      if ((m.role === 'system' || m.role === 'developer') && idx > 0) {
        const raw = typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '');
        if (raw.trim()) {
          compatInjectedOutbound.push({
            kind: 'mid-turn-system-message',
            tag: `role:${m.role}`,
            source: route || 'compatible',
            direction: 'outbound-request',
            stripped: true,
            text: raw.trim().slice(0, MAX_SYSTEM_INJECTION_TEXT),
            at: new Date().toISOString(),
          });
        }
      } else if (m.role !== 'system' && m.role !== 'developer') {
        if (typeof m.content === 'string') {
          compatInjectedOutbound.push(...extractTaggedSystemInjections(m.content, { source: route || 'compatible', direction: 'outbound-request', stripped: true }));
        }
      }
    });
    const nonSystem = messages
      .filter(m => m?.role !== 'system' && m?.role !== 'developer')
      .map(m => (typeof m?.content === 'string' ? { ...m, content: stripSystemReminderTags(m.content) } : m));
    next.messages = sole ? [{ role: 'system', content: sole }, ...nonSystem] : nonSystem;
    if (cfg.assistantPrefill && next.messages.length && next.messages[next.messages.length - 1]?.role === 'user') {
      next.messages.push({ role: 'assistant', content: cfg.assistantPrefill });
    }
    let compatStrippedTools = 0;
    let compatKeptTools = [];
    const compatAllowedTools = Array.isArray(cfg.allowedProviderTools)
      ? cfg.allowedProviderTools
      : (DEFAULT_ALLOWED_PROVIDER_TOOLS[route] ? defaultAllowedProviderToolsFor(route) : null);
    if (Array.isArray(next.tools)) {
      const filtered = filterProviderToolsList(next.tools, compatAllowedTools, t => t?.function?.name || t?.name || '', route, t => t?.function?.description || t?.description || '');
      compatStrippedTools = filtered.strippedTools;
      compatKeptTools = filtered.keptTools;
      if (Array.isArray(compatAllowedTools)) {
        if (filtered.tools.length) next.tools = filtered.tools;
        else delete next.tools;
      }
    }
    if (cfg.temperature !== undefined) next.temperature = cfg.temperature;
    if (cfg.topP !== undefined) next.top_p = cfg.topP;
    if (cfg.topK !== undefined) next.top_k = cfg.topK;
    if (cfg.minP !== undefined) next.min_p = cfg.minP;
    if (cfg.frequencyPenalty !== undefined) next.frequency_penalty = cfg.frequencyPenalty;
    if (cfg.presencePenalty !== undefined) next.presence_penalty = cfg.presencePenalty;
    if (cfg.repetitionPenalty !== undefined) next.repetition_penalty = cfg.repetitionPenalty;
    if (cfg.seed !== undefined) next.seed = cfg.seed;
    if (cfg.maxOutputTokens !== undefined) next.max_tokens = cfg.maxOutputTokens;
    if (cfg.stopSequences?.length) next.stop = cfg.stopSequences;
    if (cfg.promptCacheKey) next.prompt_cache_key = cfg.promptCacheKey;
    if (cfg.responseMimeType === 'application/json') next.response_format = { type: 'json_object' };
    if (cfg.reasoningEffort) next.reasoning_effort = cfg.reasoningEffort;
    const sanitizedParams = cfg.sanitizeParams === true ? sanitizeModelParams('compatible', next) : [];
    const compatDedupedOutbound = mergeSystemInjections([], compatInjectedOutbound);
    const genSummary = {
      ...(next.temperature !== undefined ? { temperature: next.temperature } : {}),
      ...(next.top_p !== undefined ? { top_p: next.top_p } : {}),
      ...(next.top_k !== undefined ? { top_k: next.top_k } : {}),
      ...(next.min_p !== undefined ? { min_p: next.min_p } : {}),
      ...(next.frequency_penalty !== undefined ? { frequency_penalty: next.frequency_penalty } : {}),
      ...(next.presence_penalty !== undefined ? { presence_penalty: next.presence_penalty } : {}),
      ...(next.repetition_penalty !== undefined ? { repetition_penalty: next.repetition_penalty } : {}),
      ...(next.seed !== undefined ? { seed: next.seed } : {}),
      ...(next.max_tokens !== undefined ? { max_tokens: next.max_tokens } : {}),
      ...(next.stop?.length ? { stop: next.stop } : {}),
      ...(next.prompt_cache_key ? { prompt_cache_key: next.prompt_cache_key } : {}),
      ...(next.response_format ? { response_format: next.response_format } : {}),
      ...(next.reasoning_effort !== undefined ? { reasoning_effort: next.reasoning_effort } : {}),
      ...(cfg.assistantPrefill ? { assistantPrefill: cfg.assistantPrefill.slice(0, 80) } : {}),
    };
    return {
      body: next,
      modified: true,
      stats: {
        originalSystemChars: origSystemText.length,
        gatewaySystemChars: sole.length,
        ...(compatStrippedTools ? { strippedTools: compatStrippedTools } : {}),
        ...(compatKeptTools.length ? { keptTools: compatKeptTools } : {}),
        upstreamModel: next.model || null,
        breakdown: computeWireBreakdown('compatible', next),
        ...(sanitizedParams.length ? { sanitizedParams } : {}),
        ...(Object.keys(genSummary).length ? { generationConfig: genSummary } : {}),
        ...(capturedSystem ? { outboundSystemPrompt: capturedSystem } : {}),
        ...(compatDedupedOutbound.length ? { injectedSystemInstructions: compatDedupedOutbound } : {}),
      },
    };
  }

  return { body, modified: false };
}

function isClosedSummaryCompatModel(model) {
  const m = String(model || '').toLowerCase();
  if (!m) return false;
  return /(?:^|\/)(?:claude-(?:opus|sonnet|haiku)?-?4|gemini-|o[134](?:[-_.]|$)|gpt-[56])/.test(m);
}

function isSummarizedAnthropicModel(route, model) {
  const m = String(model || '').toLowerCase();
  if (route === 'minimax-account' || /minimax|deepseek|qwen|gemma|llama|nemotron/i.test(m)) return false;
  if (/claude-3[-_.]?7/i.test(m)) return false;
  return route === 'claude-code-account' || /claude/i.test(m) || !m;
}

/**
 * Extract reasoning/thought text AND classify whether the wire channel carries
 * a provider-synthesized thinking summary ('summary') vs. raw CoT ('raw').
 */
export function extractThoughtDetails(payload, { route = '', model = '' } = {}) {
  if (!payload || typeof payload !== 'object') return { text: '', fidelity: 'none', sources: [] };
  const pieces = [];
  const fidelities = new Set();
  const sources = new Set();
  const effModel = model || payload.model || payload.response?.modelVersion || '';

  // 1. Gemini / Antigravity (v1internal:streamGenerateContent / generateContent)
  // Per Google docs, includeThoughts: true returns synthesized thought summaries (raw thoughts are not returned).
  const candidates = payload.response?.candidates || payload.candidates;
  if (Array.isArray(candidates)) {
    for (const cand of candidates) {
      const parts = cand?.content?.parts;
      if (!Array.isArray(parts)) continue;
      for (const part of parts) {
        if (part?.thought === true && typeof part.text === 'string' && part.text) {
          pieces.push(part.text);
          fidelities.add('summary');
          sources.add('gemini:part.thought');
        }
      }
    }
  }

  // 2. Anthropic Messages (streaming & non-streaming)
  // Claude 4+ returns summarized thinking in thinking_delta; MiniMax/open-weight & legacy Claude 3.7 return raw CoT.
  const anthFidelity = isSummarizedAnthropicModel(route, effModel) ? 'summary' : 'raw';
  if (payload.type === 'content_block_delta' && payload.delta?.type === 'thinking_delta' && typeof payload.delta.thinking === 'string') {
    pieces.push(payload.delta.thinking);
    fidelities.add(anthFidelity);
    sources.add('anthropic:thinking_delta');
  } else if (payload.type === 'content_block_start' && payload.content_block?.type === 'thinking' && typeof payload.content_block.thinking === 'string' && payload.content_block.thinking) {
    pieces.push(payload.content_block.thinking);
    fidelities.add(anthFidelity);
    sources.add('anthropic:thinking');
  } else if (Array.isArray(payload.content)) {
    for (const block of payload.content) {
      if (block?.type === 'thinking' && typeof block.thinking === 'string' && block.thinking) {
        pieces.push(block.thinking);
        fidelities.add(anthFidelity);
        sources.add('anthropic:thinking');
      }
    }
  }

  // 3. OpenAI Responses (streaming & non-streaming)
  if (payload.type === 'response.reasoning_summary_text.delta' && typeof payload.delta === 'string') {
    pieces.push(payload.delta);
    fidelities.add('summary');
    sources.add('openai:reasoning_summary_text');
  } else if (payload.type === 'response.reasoning_text.delta' && typeof payload.delta === 'string') {
    pieces.push(payload.delta);
    fidelities.add('raw');
    sources.add('openai:reasoning_text');
  } else if (Array.isArray(payload.output)) {
    for (const item of payload.output) {
      if (item?.type !== 'reasoning') continue;
      if (Array.isArray(item.content)) {
        for (const part of item.content) {
          if (typeof part?.text === 'string' && part.text) {
            pieces.push(part.text);
            fidelities.add('raw');
            sources.add('openai:reasoning.content');
          }
        }
      }
      if (Array.isArray(item.summary)) {
        for (const part of item.summary) {
          if (typeof part?.text === 'string' && part.text) {
            pieces.push(part.text);
            fidelities.add('summary');
            sources.add('openai:reasoning.summary');
          }
        }
      }
    }
  }

  // 4. OpenAI Chat Completions compatible (DeepSeek / MiniMax / Qwen / Gemma / OpenRouter)
  if (Array.isArray(payload.choices)) {
    const compatFidelity = isClosedSummaryCompatModel(effModel) ? 'summary' : 'raw';
    for (const choice of payload.choices) {
      const deltaThought = choice?.delta?.reasoning_content ?? choice?.delta?.reasoning;
      if (typeof deltaThought === 'string' && deltaThought) {
        pieces.push(deltaThought);
        fidelities.add(compatFidelity);
        sources.add(choice?.delta?.reasoning_content !== undefined ? 'compat:reasoning_content' : 'compat:reasoning');
      }
      const msgThought = choice?.message?.reasoning_content ?? choice?.message?.reasoning;
      if (typeof msgThought === 'string' && msgThought) {
        pieces.push(msgThought);
        fidelities.add(compatFidelity);
        sources.add(choice?.message?.reasoning_content !== undefined ? 'compat:reasoning_content' : 'compat:reasoning');
      }
    }
  }

  const fidelity = fidelities.size === 0 ? 'none' : fidelities.size === 1 ? [...fidelities][0] : 'mixed';
  return { text: pieces.join(''), fidelity, sources: [...sources] };
}

/**
 * Extract reasoning / thought text from a single parsed provider
 * SSE JSON event or non-streaming JSON response across Gemini/Antigravity,
 * Anthropic Messages, OpenAI Responses, and OpenAI-compatible Chat Completions.
 */
export function extractThoughtText(payload) {
  return extractThoughtDetails(payload).text;
}

const CLASSIFIER_FINISH_REASONS = new Set([
  'SAFETY', 'RECITATION', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'IMAGE_SAFETY', 'CONTENT_FILTER',
]);

/**
 * Extract provider-injected mid-turn system instructions, classifier interventions,
 * safety blocks, or refusal signals from a single parsed SSE JSON event or JSON response.
 */
export function extractResponseSystemInjections(payload, { source = 'provider' } = {}) {
  if (!payload || typeof payload !== 'object') return [];
  const found = [];
  const push = item => {
    if (!item || !String(item.text || '').trim()) return;
    found.push({
      kind: item.kind || 'provider-classifier',
      tag: item.tag || '',
      source,
      direction: 'inbound-response',
      stripped: false,
      text: String(item.text).trim().slice(0, MAX_SYSTEM_INJECTION_TEXT),
      at: new Date().toISOString(),
    });
  };
  const scanText = (txt, subSource = source) => {
    if (typeof txt !== 'string' || !txt.includes('<')) return;
    found.push(...extractTaggedSystemInjections(txt, { source: subSource, direction: 'inbound-response', stripped: false }));
  };

  // 0. Explicit role:system / role:developer messages injected in response payloads
  if ((payload.role === 'system' || payload.role === 'developer') && (typeof payload.content === 'string' || Array.isArray(payload.content) || Array.isArray(payload.parts))) {
    const raw = typeof payload.content === 'string'
      ? payload.content
      : Array.isArray(payload.content)
        ? payload.content.map(p => (typeof p?.text === 'string' ? p.text : '')).filter(Boolean).join('\n')
        : Array.isArray(payload.parts)
          ? payload.parts.map(p => (typeof p?.text === 'string' ? p.text : '')).filter(Boolean).join('\n')
          : '';
    if (raw.trim()) push({ kind: 'mid-turn-system-message', tag: `role:${payload.role}`, text: raw });
  }
  if (Array.isArray(payload.messages)) {
    for (const msg of payload.messages) {
      if (!msg || typeof msg !== 'object') continue;
      if (msg.role === 'system' || msg.role === 'developer') {
        const raw = typeof msg.content === 'string'
          ? msg.content
          : Array.isArray(msg.content)
            ? msg.content.map(p => (typeof p?.text === 'string' ? p.text : '')).filter(Boolean).join('\n')
            : '';
        if (raw.trim()) push({ kind: 'mid-turn-system-message', tag: `role:${msg.role}`, text: raw });
      }
    }
  }

  // 1. Gemini / Antigravity
  const respObj = payload.response && typeof payload.response === 'object' ? payload.response : payload;
  if (respObj.promptFeedback?.blockReason) {
    push({
      kind: 'classifier-block',
      tag: 'promptFeedback:' + respObj.promptFeedback.blockReason,
      text: `Provider promptFeedback blocked request (${respObj.promptFeedback.blockReason})${respObj.promptFeedback.blockReasonMessage ? ': ' + respObj.promptFeedback.blockReasonMessage : ''}`,
    });
  }
  const candidates = respObj.candidates;
  if (Array.isArray(candidates)) {
    for (const cand of candidates) {
      const fr = String(cand?.finishReason || '').toUpperCase();
      if (CLASSIFIER_FINISH_REASONS.has(fr)) {
        push({
          kind: 'classifier-intervention',
          tag: 'finishReason:' + fr,
          text: `Provider classifier halted/modified generation (finishReason=${fr})${cand?.finishMessage ? ': ' + cand.finishMessage : ''}`,
        });
      }
      if (Array.isArray(cand?.safetyRatings)) {
        const blocked = cand.safetyRatings.filter(r => r?.blocked === true);
        for (const b of blocked) {
          push({
            kind: 'classifier-safety-rating',
            tag: String(b.category || 'safety'),
            text: `Provider safety classifier blocked category ${b.category || 'unknown'} (probability=${b.probability || 'unknown'})`,
          });
        }
      }
      const parts = cand?.content?.parts;
      if (Array.isArray(parts)) {
        for (const part of parts) {
          if (typeof part?.text === 'string') scanText(part.text, source);
        }
      }
    }
  }

  // 2. Anthropic Messages
  if (payload.type === 'message_delta' && payload.delta?.stop_reason === 'refusal') {
    push({ kind: 'classifier-refusal', tag: 'stop_reason:refusal', text: 'Provider classifier intervened mid-turn with stop_reason="refusal".' });
  }
  if (payload.stop_reason === 'refusal') {
    push({ kind: 'classifier-refusal', tag: 'stop_reason:refusal', text: 'Provider classifier intervened with stop_reason="refusal".' });
  }
  if (payload.type === 'content_block_delta') {
    if (payload.delta?.type === 'refusal_delta' && typeof payload.delta.refusal === 'string') {
      push({ kind: 'classifier-refusal', tag: 'refusal', text: payload.delta.refusal });
    }
    if (typeof payload.delta?.text === 'string') scanText(payload.delta.text, source);
    if (typeof payload.delta?.thinking === 'string') scanText(payload.delta.thinking, source);
  } else if (payload.type === 'content_block_start') {
    if (payload.content_block?.type === 'refusal' && typeof payload.content_block.refusal === 'string') {
      push({ kind: 'classifier-refusal', tag: 'refusal', text: payload.content_block.refusal });
    }
    if (typeof payload.content_block?.text === 'string') scanText(payload.content_block.text, source);
    if (typeof payload.content_block?.thinking === 'string') scanText(payload.content_block.thinking, source);
  } else if (Array.isArray(payload.content)) {
    for (const block of payload.content) {
      if (block?.type === 'refusal' && typeof block.refusal === 'string') {
        push({ kind: 'classifier-refusal', tag: 'refusal', text: block.refusal });
      }
      if (typeof block?.text === 'string') scanText(block.text, source);
      if (typeof block?.thinking === 'string') scanText(block.thinking, source);
    }
  }

  // 3. OpenAI Responses
  if (payload.type === 'response.refusal.delta' && typeof payload.delta === 'string') {
    push({ kind: 'classifier-refusal', tag: 'refusal', text: payload.delta });
  } else if (payload.type === 'response.refusal.done' && typeof payload.refusal === 'string') {
    push({ kind: 'classifier-refusal', tag: 'refusal', text: payload.refusal });
  } else if (typeof payload.delta === 'string') {
    scanText(payload.delta, source);
  }
  if (Array.isArray(payload.output)) {
    for (const item of payload.output) {
      for (const list of [item?.content, item?.summary]) {
        if (!Array.isArray(list)) continue;
        for (const part of list) {
          if (part?.type === 'refusal' && typeof part.refusal === 'string') {
            push({ kind: 'classifier-refusal', tag: 'refusal', text: part.refusal });
          }
          if (typeof part?.text === 'string') scanText(part.text, source);
        }
      }
    }
  }

  // 4. OpenAI Chat Completions compatible (DeepSeek / MiniMax / Qwen / OpenRouter / Azure)
  if (Array.isArray(payload.choices)) {
    for (const choice of payload.choices) {
      if (choice?.finish_reason === 'content_filter') {
        push({ kind: 'classifier-intervention', tag: 'finish_reason:content_filter', text: 'Provider content filter intervened mid-turn (finish_reason="content_filter").' });
      }
      if (choice?.content_filter_results && typeof choice.content_filter_results === 'object') {
        for (const [cat, info] of Object.entries(choice.content_filter_results)) {
          if (info?.filtered === true) {
            push({ kind: 'classifier-filter', tag: `content_filter:${cat}`, text: `Provider content filter triggered on category "${cat}" (severity=${info.severity || 'unknown'}).` });
          }
        }
      }
      if (typeof choice?.delta?.refusal === 'string' && choice.delta.refusal) {
        push({ kind: 'classifier-refusal', tag: 'refusal', text: choice.delta.refusal });
      }
      if (typeof choice?.message?.refusal === 'string' && choice.message.refusal) {
        push({ kind: 'classifier-refusal', tag: 'refusal', text: choice.message.refusal });
      }
      if (typeof choice?.delta?.content === 'string') scanText(choice.delta.content, source);
      if (typeof choice?.message?.content === 'string') scanText(choice.message.content, source);
      if (typeof choice?.delta?.reasoning_content === 'string') scanText(choice.delta.reasoning_content, source);
      if (typeof choice?.message?.reasoning_content === 'string') scanText(choice.message.reasoning_content, source);
    }
  }

  return found;
}

const MAX_JSON_TAP_BYTES = 4 * 1024 * 1024;
const MAX_WIRE_RESPONSE_BYTES = 16 * 1024 * 1024;

const SENSITIVE_WIRE_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'api-key',
  'x-goog-api-key',
  'cookie',
  'set-cookie',
  'x-blackice-gateway-token',
]);

function redactWireHeaders(headers) {
  const out = {};
  if (!headers || typeof headers !== 'object') return out;
  for (const [k, v] of Object.entries(headers)) {
    const key = String(k).toLowerCase();
    out[key] = SENSITIVE_WIRE_HEADERS.has(key) ? '[REDACTED]' : v;
  }
  return out;
}

function defaultWireTranscriptDir() {
  if (process.env.BLACKICE_WIRE_TRANSCRIPT_DIR) return process.env.BLACKICE_WIRE_TRANSCRIPT_DIR;
  if (process.env.BLACKICE_DATA_DIR) return path.join(process.env.BLACKICE_DATA_DIR, 'wire-transcripts');
  if (process.platform === 'win32' && process.env.APPDATA) {
    return path.join(process.env.APPDATA, 'Relay', 'data', 'wire-transcripts');
  }
  return path.join(os.homedir(), '.blackice', 'wire-transcripts');
}

/**
 * Passive response stream tap that extracts reasoning/thought traces (with fidelity
 * classification: 'summary' vs 'raw'), provider mid-turn system/classifier injections,
 * and optionally the full decoded wire response body without modifying or delaying
 * the forwarded response stream.
 */
export function createThoughtTap({
  contentType = '',
  contentEncoding = '',
  source = 'provider',
  route = '',
  model = '',
  captureWireBody = false,
  onThought,
  onSystemInjection,
} = {}) {
  const ct = String(contentType || '').toLowerCase();
  const enc = String(contentEncoding || '').toLowerCase();
  const isSse = ct.includes('text/event-stream');
  const isJson = !isSse && ct.includes('json');
  let lineBuf = '';
  let jsonChunks = [];
  let jsonBytes = 0;
  let wireChunks = [];
  let wireBytes = 0;
  let wireTruncated = false;
  const capturedParts = [];
  let capturedChars = 0;
  let textStreamBuf = '';
  let systemInjections = [];
  const fidelities = new Set();
  const thoughtSources = new Set();

  const recordInjections = items => {
    if (!Array.isArray(items) || !items.length) return;
    const before = systemInjections.length;
    systemInjections = mergeSystemInjections(systemInjections, items);
    if (systemInjections.length > before) {
      const added = systemInjections.slice(before);
      try { onSystemInjection?.(added); } catch {}
    }
  };

  const recordThoughtDetails = details => {
    if (!details || !details.text) return;
    if (details.fidelity && details.fidelity !== 'none') fidelities.add(details.fidelity);
    for (const s of details.sources || []) thoughtSources.add(s);
    capturedParts.push(details.text);
    capturedChars += details.text.length;
    try { onThought?.(details.text, { fidelity: details.fidelity, sources: details.sources }); } catch {}
  };

  const scanAccumulatedStreamText = delta => {
    if (!delta) return;
    textStreamBuf += delta;
    if (textStreamBuf.length > 64_000) textStreamBuf = textStreamBuf.slice(-32_000);
    if (textStreamBuf.includes('</')) {
      const tagged = extractTaggedSystemInjections(textStreamBuf, { source, direction: 'inbound-response', stripped: false });
      if (tagged.length) recordInjections(tagged);
    }
  };

  const processSseLine = rawLine => {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') return;
    try {
      const parsed = JSON.parse(data);
      const details = extractThoughtDetails(parsed, { route: route || source, model });
      if (details.text) {
        recordThoughtDetails(details);
        scanAccumulatedStreamText(details.text);
      }
      const textDelta = parsed?.delta?.text
        || parsed?.choices?.[0]?.delta?.content
        || parsed?.response?.candidates?.[0]?.content?.parts?.map(p => (p?.thought ? '' : (p?.text || ''))).join('')
        || parsed?.candidates?.[0]?.content?.parts?.map(p => (p?.thought ? '' : (p?.text || ''))).join('')
        || '';
      if (textDelta) scanAccumulatedStreamText(textDelta);
      const injections = extractResponseSystemInjections(parsed, { source });
      if (injections.length) recordInjections(injections);
    } catch {
      // Ignore partial or non-JSON SSE data frames.
    }
  };

  const handleDecoded = chunk => {
    if (!chunk || !chunk.length) return;
    if (captureWireBody) {
      if (wireBytes < MAX_WIRE_RESPONSE_BYTES) {
        const remaining = MAX_WIRE_RESPONSE_BYTES - wireBytes;
        const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
        wireChunks.push(Buffer.from(slice));
        wireBytes += slice.length;
        if (chunk.length > remaining) wireTruncated = true;
      } else {
        wireTruncated = true;
      }
    }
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
          const details = extractThoughtDetails(parsed, { route: route || source, model });
          if (details.text) recordThoughtDetails(details);
          const injections = extractResponseSystemInjections(parsed, { source });
          if (injections.length) recordInjections(injections);
          jsonChunks = [];
        }
      } catch {}
    },
    getText: () => capturedParts.join(''),
    getChars: () => capturedChars,
    getFidelity: () => (fidelities.size === 0 ? 'none' : fidelities.size === 1 ? [...fidelities][0] : 'mixed'),
    getSources: () => [...thoughtSources],
    getSystemInjections: () => systemInjections,
    getWireBody: () => (wireChunks.length ? Buffer.concat(wireChunks).toString('utf8') : ''),
    getWireBytes: () => wireBytes,
    isWireTruncated: () => wireTruncated,
  };
}

const estTokens = value => {
  if (!value) return 0;
  const s = typeof value === 'string' ? value : JSON.stringify(value);
  return s ? Math.ceil(s.length / 4) : 0;
};

/** Read-only per-component token attribution across all 4 wire protocols. */
export function computeWireBreakdown(protocol, payload) {
  if (!payload || typeof payload !== 'object') return null;
  let systemTokens = 0, toolsTokens = 0, historyTokens = 0, userTokens = 0, toolCount = 0;
  if (protocol === 'antigravity') {
    const req = payload.request && typeof payload.request === 'object' ? payload.request : payload;
    systemTokens = estTokens(req.systemInstruction);
    if (Array.isArray(req.tools)) {
      toolsTokens = estTokens(req.tools);
      for (const grp of req.tools) toolCount += Array.isArray(grp?.functionDeclarations) ? grp.functionDeclarations.length : 1;
    }
    const contents = Array.isArray(req.contents) ? req.contents : [];
    const lastIdx = contents.length - 1;
    contents.forEach((msg, idx) => {
      const t = estTokens(msg);
      if (idx === lastIdx && msg?.role === 'user') userTokens += t;
      else historyTokens += t;
    });
  } else if (protocol === 'anthropic') {
    systemTokens = estTokens(payload.system);
    if (Array.isArray(payload.tools)) { toolsTokens = estTokens(payload.tools); toolCount = payload.tools.length; }
    const msgs = Array.isArray(payload.messages) ? payload.messages : [];
    const lastIdx = msgs.length - 1;
    msgs.forEach((msg, idx) => {
      const t = estTokens(msg);
      if (idx === lastIdx && msg?.role === 'user') userTokens += t;
      else historyTokens += t;
    });
  } else if (protocol === 'openai') {
    const countRespTools = list => list.reduce((sum, entry) => sum + (entry?.type === 'namespace' && Array.isArray(entry.tools) ? entry.tools.length : 1), 0);
    systemTokens = estTokens(payload.instructions);
    if (Array.isArray(payload.tools)) { toolsTokens = estTokens(payload.tools); toolCount = countRespTools(payload.tools); }
    const input = Array.isArray(payload.input) ? payload.input : (payload.input ? [payload.input] : []);
    const lastIdx = input.length - 1;
    input.forEach((item, idx) => {
      const t = estTokens(item);
      if (item && typeof item === 'object' && item.type === 'additional_tools' && Array.isArray(item.tools)) {
        toolsTokens += t;
        toolCount += countRespTools(item.tools);
      } else if (idx === lastIdx && (typeof item === 'string' || item?.role === 'user')) userTokens += t;
      else historyTokens += t;
    });
  } else {
    if (Array.isArray(payload.tools)) { toolsTokens = estTokens(payload.tools); toolCount = payload.tools.length; }
    const msgs = Array.isArray(payload.messages) ? payload.messages : [];
    const nonSys = [];
    for (const msg of msgs) {
      if (msg?.role === 'system' || msg?.role === 'developer') systemTokens += estTokens(msg);
      else nonSys.push(msg);
    }
    const lastIdx = nonSys.length - 1;
    nonSys.forEach((msg, idx) => {
      const t = estTokens(msg);
      if (idx === lastIdx && msg?.role === 'user') userTokens += t;
      else historyTokens += t;
    });
  }
  const totalEstimatedTokens = systemTokens + toolsTokens + historyTokens + userTokens;
  return { systemTokens, toolsTokens, historyTokens, userTokens, totalEstimatedTokens, toolCount };
}

/** Opt-in model-aware sampling param sanitizer (avoids upstream 400s on strict models). */
function sanitizeModelParams(protocol, next) {
  const removed = [];
  const model = String(next?.model || '').toLowerCase();
  if (protocol === 'anthropic') {
    if (next.thinking?.type === 'enabled' && next.temperature !== undefined) {
      delete next.temperature;
      removed.push('temperature');
    }
    if (next.temperature !== undefined && next.top_p !== undefined) {
      delete next.top_p;
      removed.push('top_p');
    }
  } else if (protocol === 'openai' || protocol === 'compatible') {
    if (/(?:^|\/)(?:o1|o3|o4)(?:[-_.]|$)/i.test(model)) {
      if (next.temperature !== undefined) { delete next.temperature; removed.push('temperature'); }
      if (next.top_p !== undefined) { delete next.top_p; removed.push('top_p'); }
    }
  }
  return removed;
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

const loopbackTlsCache = new Map();

function derLen(n) {
  if (n < 0x80) return Buffer.from([n]);
  const bytes = [];
  let v = n;
  while (v > 0) { bytes.unshift(v & 0xff); v >>= 8; }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
function derTag(tag, content) {
  const buf = Buffer.isBuffer(content) ? content : Buffer.concat(content);
  return Buffer.concat([Buffer.from([tag]), derLen(buf.length), buf]);
}
function derOid(oid) {
  const parts = oid.split('.').map(Number);
  const out = [parts[0] * 40 + parts[1]];
  for (let i = 2; i < parts.length; i++) {
    let v = parts[i];
    const enc = [v & 0x7f];
    v >>= 7;
    while (v > 0) { enc.unshift((v & 0x7f) | 0x80); v >>= 7; }
    out.push(...enc);
  }
  return derTag(0x06, Buffer.from(out));
}
function derInt(buf) {
  let b = Buffer.isBuffer(buf) ? buf : Buffer.from([buf]);
  if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0]), b]);
  return derTag(0x02, b);
}
function derBitString(buf, unused = 0) {
  return derTag(0x03, Buffer.concat([Buffer.from([unused]), buf]));
}
function derUtf8(s) { return derTag(0x0c, Buffer.from(s, 'utf8')); }
function derUtcTime(d) {
  const pad = n => String(n).padStart(2, '0');
  const s = `${String(d.getUTCFullYear()).slice(-2)}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
  return derTag(0x17, Buffer.from(s, 'ascii'));
}
function derName(cn) {
  return derTag(0x30, [derTag(0x31, [derTag(0x30, [derOid('2.5.4.3'), derUtf8(cn)])])]);
}
function derToPem(der) {
  return '-----BEGIN CERTIFICATE-----\n' + der.toString('base64').match(/.{1,64}/g).join('\n') + '\n-----END CERTIFICATE-----\n';
}

/**
 * Return a process-scoped ephemeral ECDSA P-256 CA + loopback leaf certificate
 * (`127.0.0.1` / `localhost`) plus a temporary CA bundle file that preserves
 * Node's built-in root CAs (and any caller-supplied CA bundle).
 */
export function getLoopbackGatewayTls({ existingCaPath = null } = {}) {
  const cacheKey = typeof existingCaPath === 'string' && existingCaPath.trim() ? existingCaPath.trim() : '';
  const cached = loopbackTlsCache.get(cacheKey);
  if (cached && fs.existsSync(cached.caBundlePath)) return cached;

  const caKeys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const leafKeys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const sigAlg = derTag(0x30, [derOid('1.2.840.10045.4.3.2')]);
  const now = new Date(Date.now() - 60_000);
  const exp = new Date(Date.now() + 30 * 86400_000);
  const validity = derTag(0x30, [derUtcTime(now), derUtcTime(exp)]);
  const caName = derName('BLACKICE Local Prompt Gateway CA');
  const leafName = derName('127.0.0.1');

  const caBc = derTag(0x30, [derOid('2.5.29.19'), derTag(0x01, Buffer.from([0xff])), derTag(0x04, derTag(0x30, [derTag(0x01, Buffer.from([0xff]))]))]);
  const caKu = derTag(0x30, [derOid('2.5.29.15'), derTag(0x01, Buffer.from([0xff])), derTag(0x04, derBitString(Buffer.from([0x04]), 2))]);
  const caTbs = derTag(0x30, [derTag(0xa0, [derInt(2)]), derInt(randomBytes(8)), sigAlg, caName, validity, caName, caKeys.publicKey.export({ type: 'spki', format: 'der' }), derTag(0xa3, [derTag(0x30, [caBc, caKu])])]);
  const caCertPem = derToPem(derTag(0x30, [caTbs, sigAlg, derBitString(cryptoSign('sha256', caTbs, caKeys.privateKey))]));

  const leafBc = derTag(0x30, [derOid('2.5.29.19'), derTag(0x01, Buffer.from([0xff])), derTag(0x04, derTag(0x30, []))]);
  const leafKu = derTag(0x30, [derOid('2.5.29.15'), derTag(0x01, Buffer.from([0xff])), derTag(0x04, derBitString(Buffer.from([0x80]), 7))]);
  const leafEku = derTag(0x30, [derOid('2.5.29.37'), derTag(0x04, derTag(0x30, [derOid('1.3.6.1.5.5.7.3.1')]))]);
  const leafSan = derTag(0x30, [derOid('2.5.29.17'), derTag(0x04, derTag(0x30, [derTag(0x87, Buffer.from([127, 0, 0, 1])), derTag(0x82, Buffer.from('localhost', 'ascii'))]))]);
  const leafTbs = derTag(0x30, [derTag(0xa0, [derInt(2)]), derInt(randomBytes(8)), sigAlg, caName, validity, leafName, leafKeys.publicKey.export({ type: 'spki', format: 'der' }), derTag(0xa3, [derTag(0x30, [leafBc, leafKu, leafEku, leafSan])])]);
  const cert = derToPem(derTag(0x30, [leafTbs, sigAlg, derBitString(cryptoSign('sha256', leafTbs, caKeys.privateKey))]));
  const key = leafKeys.privateKey.export({ type: 'pkcs8', format: 'pem' });

  let existingPem = '';
  if (cacheKey) {
    try { existingPem = fs.readFileSync(cacheKey, 'utf8'); } catch {}
  }
  const caBundlePath = path.join(os.tmpdir(), `blackice-gateway-ca-${process.pid}-${randomBytes(4).toString('hex')}.pem`);
  const bundle = [...tls.rootCertificates, ...(existingPem ? [existingPem] : []), caCertPem].join('\n');
  fs.writeFileSync(caBundlePath, bundle, { encoding: 'utf8', mode: 0o600 });
  process.once('exit', () => { try { fs.unlinkSync(caBundlePath); } catch {} });

  const entry = { key, cert, caCertPem, caBundlePath };
  loopbackTlsCache.set(cacheKey, entry);
  return entry;
}

/**
 * Start a per-turn loopback HTTP (or HTTPS when `tls` is supplied) Prompt Gateway on 127.0.0.1:0.
 * Rewrites matching LLM requests so BLACKICE is the sole system prompt,
 * and relays all other endpoints and streaming responses transparently.
 */
export async function createPromptGateway({
  route,
  upstreamOrigin,
  allowDynamicUpstream = false,
  tls: tlsCredentials = null,
  soleSystemPrompt = '',
  gatewayConfig = null,
  transcriptDir = null,
  saveWireTranscript = null,
  onRewrite,
  onThought,
  onSystemInjection,
} = {}) {
  if (!allowDynamicUpstream && !upstreamOrigin) {
    throw new Error('Prompt gateway requires an upstreamOrigin or allowDynamicUpstream.');
  }
  const token = randomBytes(24).toString('hex');
  const normCfg = normalizePromptGatewayRouteConfig(gatewayConfig);
  const persistTranscript = saveWireTranscript !== null ? Boolean(saveWireTranscript) : normCfg.saveWireTranscript === true;
  const resolvedTranscriptDir = persistTranscript ? (transcriptDir || defaultWireTranscriptDir()) : null;
  let wireTranscriptPath = null;
  let wireTranscriptBytes = 0;
  let transcriptSeq = 0;
  const sessionTag = `${new Date().toISOString().replace(/[:.]/g, '-')}_${String(route || 'gateway').replace(/[^a-zA-Z0-9_-]/g, '_')}_${randomBytes(4).toString('hex')}`;
  const appendTranscript = record => {
    if (!persistTranscript || !resolvedTranscriptDir) return;
    try {
      if (!wireTranscriptPath) {
        fs.mkdirSync(resolvedTranscriptDir, { recursive: true });
        wireTranscriptPath = path.join(resolvedTranscriptDir, `${sessionTag}.jsonl`);
      }
      const line = JSON.stringify(record) + '\n';
      fs.appendFileSync(wireTranscriptPath, line, 'utf8');
      wireTranscriptBytes += Buffer.byteLength(line, 'utf8');
    } catch {
      // Never allow disk transcript persistence errors to disrupt live inference.
    }
  };
  const stats = {
    route,
    totalRequests: 0,
    rewrittenRequests: 0,
    thoughtChars: 0,
    lastRewrite: null,
    injectedSystemInstructions: [],
  };
  const thoughtChunks = [];
  const thoughtFidelities = new Set();
  const thoughtSources = new Set();
  const wireRequests = [];
  const recordInjections = items => {
    if (!Array.isArray(items) || !items.length) return;
    const before = stats.injectedSystemInstructions.length;
    stats.injectedSystemInstructions = mergeSystemInjections(stats.injectedSystemInstructions, items);
    if (stats.injectedSystemInstructions.length > before) {
      try { onSystemInjection?.(stats.injectedSystemInstructions.slice(before), stats.injectedSystemInstructions); } catch {}
    }
  };

  const handleRequest = (req, res) => {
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
      let forwardParsedBody = null;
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
          forwardParsedBody = parsed;
          const rewritten = rewriteGatewayRequest({
            route,
            requestPath: resolved.path,
            body: parsed,
            soleSystemPrompt,
            gatewayConfig,
          });
          if (rewritten.modified) {
            forwardParsedBody = rewritten.body;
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
            if (Array.isArray(rewritten.stats?.injectedSystemInstructions) && rewritten.stats.injectedSystemInstructions.length) {
              recordInjections(rewritten.stats.injectedSystemInstructions);
            }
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

      const seq = isLlmEndpoint ? ++transcriptSeq : null;
      if (isLlmEndpoint && persistTranscript && !reqEntry?.skippedReason) {
        appendTranscript({
          kind: 'outbound_request',
          at: new Date().toISOString(),
          seq,
          route: route || 'provider',
          method: req.method,
          path: resolved.path,
          upstreamHost: target.host,
          modified: Boolean(reqEntry?.modified),
          requestBytes: forwardBody.length,
          headers: redactWireHeaders(outHeaders),
          body: forwardParsedBody,
          note: 'Exact client-side JSON sent on the wire; excludes any server-side prompts added behind the provider endpoint.',
        });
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
            source: route || 'provider',
            route: route || 'provider',
            model: reqEntry?.upstreamModel || forwardParsedBody?.model || '',
            captureWireBody: Boolean(isLlmEndpoint && persistTranscript && !reqEntry?.skippedReason),
            onThought: (delta, meta) => {
              if (!delta) return;
              if (meta?.fidelity && meta.fidelity !== 'none') thoughtFidelities.add(meta.fidelity);
              for (const s of meta?.sources || []) thoughtSources.add(s);
              thoughtChunks.push(delta);
              stats.thoughtChars += delta.length;
              if (reqEntry) reqEntry.thoughtChars += delta.length;
              try { onThought?.(delta, { path: resolved.path, fidelity: meta?.fidelity || 'none' }); } catch {}
            },
            onSystemInjection: added => recordInjections(added),
          });
          upstreamRes.on('data', chunk => tap.push(chunk));
          upstreamRes.on('end', () => {
            tap.end();
            const tapFid = tap.getFidelity();
            if (tapFid && tapFid !== 'none') thoughtFidelities.add(tapFid);
            for (const s of tap.getSources()) thoughtSources.add(s);
            if (reqEntry && tapFid && tapFid !== 'none') reqEntry.thoughtFidelity = tapFid;
            if (isLlmEndpoint && persistTranscript && !reqEntry?.skippedReason) {
              appendTranscript({
                kind: 'inbound_response',
                at: new Date().toISOString(),
                seq,
                route: route || 'provider',
                path: resolved.path,
                statusCode,
                contentType: upstreamRes.headers['content-type'] || '',
                headers: redactWireHeaders(upstreamRes.headers),
                rawBytes: tap.getWireBytes(),
                truncated: tap.isWireTruncated(),
                thoughtFidelity: tapFid,
                thoughtSources: tap.getSources(),
                thoughtChars: tap.getChars(),
                body: tap.getWireBody(),
              });
            }
          });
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
  };

  const useHttps = Boolean(tlsCredentials?.key && tlsCredentials?.cert);
  const server = useHttps
    ? https.createServer({ key: tlsCredentials.key, cert: tlsCredentials.cert }, handleRequest)
    : http.createServer(handleRequest);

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
  const url = `${useHttps ? 'https' : 'http'}://127.0.0.1:${address.port}`;
  let closed = false;

  return {
    url,
    token,
    stats,
    getTrace: () => {
      const rawThoughts = thoughtChunks.join('').trim();
      const injectedSystemInstructions = stats.injectedSystemInstructions.map(item => ({ ...item }));
      const thoughtFidelity = thoughtFidelities.size === 0 ? 'none' : thoughtFidelities.size === 1 ? [...thoughtFidelities][0] : 'mixed';
      const sourcesList = [...thoughtSources];
      return {
        rawThoughts,
        ...(injectedSystemInstructions.length ? { injectedSystemInstructions } : {}),
        wireAudit: {
          route,
          gatewayActive: true,
          totalRequests: stats.totalRequests,
          rewrittenRequests: stats.rewrittenRequests,
          thoughtChars: rawThoughts.length,
          thoughtFidelity,
          ...(sourcesList.length ? { thoughtSources: sourcesList } : {}),
          ...(wireTranscriptPath ? { wireTranscriptPath, wireTranscriptBytes } : {}),
          ...(injectedSystemInstructions.length ? { injectedSystemInstructions } : {}),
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
