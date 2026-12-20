import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { normalizeRunTimeout } from './run-timeout.mjs';
import { normalizeContextOptions } from './context.mjs';
import { serviceTierOf } from './service-tier.mjs';
import { CHAT_DEFAULTS, chatDefaultsPatch } from '../public/chat-turn-defaults.mjs';
import { normalizePlanningOntology, DEFAULT_PLANNING_ONTOLOGY } from '../public/planning-module-policy.mjs';

const PROMPT_GATEWAY_THINKING_LEVELS = new Set(['MINIMAL', 'LOW', 'MEDIUM', 'HIGH', 'MAX']);
const PROMPT_GATEWAY_EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const PROMPT_GATEWAY_RESPONSE_MIMES = new Set(['application/json', 'text/plain']);

function normalizePromptGatewayRouteConfigInput(raw, invalid) {
  if (raw === null) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid('Prompt gateway route configuration must be an object.');
  const allowed = new Set([
    'temperature', 'topP', 'topK', 'minP',
    'frequencyPenalty', 'presencePenalty', 'repetitionPenalty', 'seed',
    'maxOutputTokens', 'stopSequences', 'assistantPrefill', 'responseMimeType',
    'includeThoughts', 'thinkingLevel', 'thinkingBudget', 'reasoningEffort',
    'promptCacheKey', 'allowedProviderTools', 'capturePayload', 'saveWireTranscript', 'sanitizeParams',
  ]);
  if (Object.keys(raw).some(k => !allowed.has(k))) throw invalid('Unknown prompt gateway route configuration parameter.');
  const out = {};
  if (Object.hasOwn(raw, 'temperature') && raw.temperature !== null && raw.temperature !== '') {
    const v = Number(raw.temperature);
    if (!Number.isFinite(v) || v < 0 || v > 2) throw invalid('Temperature must be a number between 0 and 2.');
    out.temperature = v;
  }
  if (Object.hasOwn(raw, 'topP') && raw.topP !== null && raw.topP !== '') {
    const v = Number(raw.topP);
    if (!Number.isFinite(v) || v < 0 || v > 1) throw invalid('Top P must be a number between 0 and 1.');
    out.topP = v;
  }
  if (Object.hasOwn(raw, 'topK') && raw.topK !== null && raw.topK !== '') {
    const v = Number(raw.topK);
    if (!Number.isSafeInteger(v) || v < 1 || v > 500) throw invalid('Top K must be an integer between 1 and 500.');
    out.topK = v;
  }
  if (Object.hasOwn(raw, 'minP') && raw.minP !== null && raw.minP !== '') {
    const v = Number(raw.minP);
    if (!Number.isFinite(v) || v < 0 || v > 1) throw invalid('Min P must be a number between 0 and 1.');
    out.minP = v;
  }
  if (Object.hasOwn(raw, 'frequencyPenalty') && raw.frequencyPenalty !== null && raw.frequencyPenalty !== '') {
    const v = Number(raw.frequencyPenalty);
    if (!Number.isFinite(v) || v < -2 || v > 2) throw invalid('Frequency penalty must be a number between -2 and 2.');
    out.frequencyPenalty = v;
  }
  if (Object.hasOwn(raw, 'presencePenalty') && raw.presencePenalty !== null && raw.presencePenalty !== '') {
    const v = Number(raw.presencePenalty);
    if (!Number.isFinite(v) || v < -2 || v > 2) throw invalid('Presence penalty must be a number between -2 and 2.');
    out.presencePenalty = v;
  }
  if (Object.hasOwn(raw, 'repetitionPenalty') && raw.repetitionPenalty !== null && raw.repetitionPenalty !== '') {
    const v = Number(raw.repetitionPenalty);
    if (!Number.isFinite(v) || v < 0.5 || v > 2) throw invalid('Repetition penalty must be a number between 0.5 and 2.');
    out.repetitionPenalty = v;
  }
  if (Object.hasOwn(raw, 'seed') && raw.seed !== null && raw.seed !== '') {
    const v = Number(raw.seed);
    if (!Number.isSafeInteger(v) || v < -2147483648 || v > 2147483647) throw invalid('Seed must be a 32-bit integer.');
    out.seed = v;
  }
  if (Object.hasOwn(raw, 'maxOutputTokens') && raw.maxOutputTokens !== null && raw.maxOutputTokens !== '') {
    const v = Number(raw.maxOutputTokens);
    if (!Number.isSafeInteger(v) || v < 1 || v > 1_000_000) throw invalid('Max output tokens must be an integer between 1 and 1,000,000.');
    out.maxOutputTokens = v;
  }
  if (Object.hasOwn(raw, 'stopSequences') && raw.stopSequences !== null && raw.stopSequences !== '') {
    const list = Array.isArray(raw.stopSequences)
      ? raw.stopSequences
      : typeof raw.stopSequences === 'string'
        ? raw.stopSequences.split(/\r?\n|,/).map(s => s.trim())
        : null;
    if (!list) throw invalid('Stop sequences must be a list of strings.');
    const cleaned = list.filter(s => typeof s === 'string' && s.length > 0);
    if (cleaned.length > 8 || cleaned.some(s => s.length > 128)) throw invalid('Stop sequences allow up to 8 strings of 128 characters each.');
    if (cleaned.length) out.stopSequences = cleaned;
  }
  if (Object.hasOwn(raw, 'assistantPrefill') && raw.assistantPrefill !== null && raw.assistantPrefill !== '') {
    if (typeof raw.assistantPrefill !== 'string' || raw.assistantPrefill.length > 2000) throw invalid('Assistant prefill must be text up to 2,000 characters.');
    if (raw.assistantPrefill.length) out.assistantPrefill = raw.assistantPrefill;
  }
  if (Object.hasOwn(raw, 'responseMimeType') && raw.responseMimeType !== null && raw.responseMimeType !== '') {
    const v = String(raw.responseMimeType).trim().toLowerCase();
    if (!PROMPT_GATEWAY_RESPONSE_MIMES.has(v)) throw invalid('Response format must be application/json or text/plain.');
    out.responseMimeType = v;
  }
  if (Object.hasOwn(raw, 'promptCacheKey') && raw.promptCacheKey !== null && raw.promptCacheKey !== '') {
    if (typeof raw.promptCacheKey !== 'string' || raw.promptCacheKey.trim().length > 128) throw invalid('Prompt cache key must be text up to 128 characters.');
    const v = raw.promptCacheKey.trim();
    if (v) out.promptCacheKey = v;
  }
  if (Object.hasOwn(raw, 'allowedProviderTools') && raw.allowedProviderTools !== null && raw.allowedProviderTools !== '') {
    const list = Array.isArray(raw.allowedProviderTools)
      ? raw.allowedProviderTools
      : typeof raw.allowedProviderTools === 'string'
        ? raw.allowedProviderTools.split(/\r?\n|,/).map(s => s.trim())
        : null;
    if (!list) throw invalid('Allowed provider tools must be a list of tool names.');
    const cleaned = [...new Set(list.filter(s => typeof s === 'string' && s.length > 0))];
    if (cleaned.length > 40 || cleaned.some(s => s.length > 128)) throw invalid('Allowed provider tools allow up to 40 names of 128 characters each.');
    out.allowedProviderTools = cleaned;
  }
  if (Object.hasOwn(raw, 'includeThoughts') && raw.includeThoughts !== null) {
    if (typeof raw.includeThoughts !== 'boolean') throw invalid('Include thoughts must be true or false.');
    out.includeThoughts = raw.includeThoughts;
  }
  if (Object.hasOwn(raw, 'thinkingLevel') && raw.thinkingLevel !== null && raw.thinkingLevel !== '') {
    const v = String(raw.thinkingLevel).trim().toUpperCase();
    if (!PROMPT_GATEWAY_THINKING_LEVELS.has(v)) throw invalid('Thinking level must be MINIMAL, LOW, MEDIUM, HIGH, or MAX.');
    out.thinkingLevel = v;
  }
  if (Object.hasOwn(raw, 'thinkingBudget') && raw.thinkingBudget !== null && raw.thinkingBudget !== '') {
    const v = Number(raw.thinkingBudget);
    if (!Number.isSafeInteger(v) || v < 0 || v > 500_000) throw invalid('Thinking budget must be an integer between 0 and 500,000.');
    out.thinkingBudget = v;
  }
  if (Object.hasOwn(raw, 'reasoningEffort') && raw.reasoningEffort !== null && raw.reasoningEffort !== '') {
    const v = String(raw.reasoningEffort).trim().toLowerCase();
    if (!PROMPT_GATEWAY_EFFORTS.has(v)) throw invalid('Reasoning effort must be none, minimal, low, medium, high, xhigh, or max.');
    out.reasoningEffort = v;
  }
  if (Object.hasOwn(raw, 'capturePayload') && raw.capturePayload !== null) {
    if (typeof raw.capturePayload !== 'boolean') throw invalid('Capture payload must be true or false.');
    out.capturePayload = raw.capturePayload;
  }
  if (Object.hasOwn(raw, 'saveWireTranscript') && raw.saveWireTranscript !== null) {
    if (typeof raw.saveWireTranscript !== 'boolean') throw invalid('Save wire transcript must be true or false.');
    if (raw.saveWireTranscript === true) out.saveWireTranscript = true;
  }
  if (Object.hasOwn(raw, 'sanitizeParams') && raw.sanitizeParams !== null) {
    if (typeof raw.sanitizeParams !== 'boolean') throw invalid('Sanitize params must be true or false.');
    if (raw.sanitizeParams === true) out.sanitizeParams = true;
  }
  return out;
}

function summarizePromptGatewayConfig(cfg) {
  if (!cfg || typeof cfg !== 'object') return 'default';
  const bits = [];
  if (cfg.temperature !== undefined) bits.push('temp=' + cfg.temperature);
  if (cfg.topP !== undefined) bits.push('topP=' + cfg.topP);
  if (cfg.topK !== undefined) bits.push('topK=' + cfg.topK);
  if (cfg.minP !== undefined) bits.push('minP=' + cfg.minP);
  if (cfg.frequencyPenalty !== undefined) bits.push('freq=' + cfg.frequencyPenalty);
  if (cfg.presencePenalty !== undefined) bits.push('pres=' + cfg.presencePenalty);
  if (cfg.repetitionPenalty !== undefined) bits.push('rep=' + cfg.repetitionPenalty);
  if (cfg.seed !== undefined) bits.push('seed=' + cfg.seed);
  if (cfg.maxOutputTokens !== undefined) bits.push('maxOut=' + cfg.maxOutputTokens);
  if (cfg.responseMimeType) bits.push('fmt=' + (cfg.responseMimeType === 'application/json' ? 'json' : 'text'));
  if (cfg.stopSequences?.length) bits.push('stops=' + cfg.stopSequences.length);
  if (cfg.assistantPrefill) bits.push('prefill=on');
  if (cfg.thinkingBudget !== undefined) bits.push('budget=' + cfg.thinkingBudget);
  if (cfg.promptCacheKey) bits.push('cache=' + cfg.promptCacheKey);
  if (Array.isArray(cfg.allowedProviderTools)) bits.push('tools=' + (cfg.allowedProviderTools.length === 0 ? 'off' : cfg.allowedProviderTools.includes('*') ? 'all' : cfg.allowedProviderTools.length));
  if (cfg.includeThoughts === false) bits.push('thoughts=off');
  if (cfg.capturePayload === false) bits.push('trace=off');
  if (cfg.saveWireTranscript === true) bits.push('jsonl=on');
  if (cfg.sanitizeParams === true) bits.push('sanitize=on');
  return bits.length ? bits.join(', ') : 'default';
}

function normalizePromptGatewayCustomPreset(raw, invalid) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid('Custom preset must be an object.');
  const label = typeof raw.label === 'string' ? raw.label.trim() : '';
  if (!label || label.length > 80) throw invalid('Custom preset label must be 1 to 80 characters.');
  const rawId = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : '';
  const id = rawId || ('custom_' + randomUUID().slice(0, 8));
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) throw invalid('Custom preset ID may contain only letters, numbers, underscores, and hyphens.');
  const cfg = normalizePromptGatewayRouteConfigInput(raw.cfg ?? raw.config ?? {}, invalid) || {};
  if (!Object.keys(cfg).length) throw invalid('Custom preset must set at least one Prompt Gateway parameter.');
  return { id, label, summary: summarizePromptGatewayConfig(cfg), cfg, custom: true };
}

/** Legacy executionGuardrails is retained for old runs and external subagent policy. Per-run Planning Forced does not modify it. */
const DEFAULTS = { codexHistory: 'codex', runTimeoutMs: null, providerIdleTimeoutMs: 300_000, defaultEffort: 'default', defaultServiceTier: 'default', defaultContext: normalizeContextOptions(), subagentsEnabled: true, maxSubagents: 3, connectedGmail: false, executionGuardrails: false, planningOntology: DEFAULT_PLANNING_ONTOLOGY, hiddenModelProviders: [], promptGatewayProviders: [], promptGatewayConfig: {}, promptGatewayDefaultConfig: {}, promptGatewayCustomPresets: [], chatDefaults: CHAT_DEFAULTS };

export function validateRuntimeSettings(value) {
  const invalid = message => Object.assign(new Error(message), { status: 400, code: 'RUNTIME_SETTINGS_INVALID' });
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).length || Object.keys(value).some(key => !Object.hasOwn(DEFAULTS, key))) throw invalid('Choose conversation defaults, model visibility, or agent time limits.');
  const next = {};
  if (Object.hasOwn(value, 'chatDefaults')) {
    try { next.chatDefaults=chatDefaultsPatch(value.chatDefaults); } catch (cause) { throw invalid(cause.message); }
  }
  if (Object.hasOwn(value, 'hiddenModelProviders')) {
    if (!Array.isArray(value.hiddenModelProviders) || value.hiddenModelProviders.some(id => typeof id !== 'string' || !/^[a-z][a-z0-9_-]{0,39}$/.test(id))) throw invalid('Choose a list of provider IDs to hide from model lists.');
    // Visibility is a display preference; saved providers and execution stay intact.
    next.hiddenModelProviders = [...new Set(value.hiddenModelProviders)];
  }
  if (Object.hasOwn(value, 'promptGatewayProviders')) {
    if (!Array.isArray(value.promptGatewayProviders) || value.promptGatewayProviders.some(id => typeof id !== 'string' || !/^[a-z][a-z0-9_-]{0,39}$/.test(id))) throw invalid('Choose a list of provider IDs for the optional prompt gateway.');
    next.promptGatewayProviders = [...new Set(value.promptGatewayProviders)];
  }
  if (Object.hasOwn(value, 'promptGatewayConfig')) {
    if (!value.promptGatewayConfig || typeof value.promptGatewayConfig !== 'object' || Array.isArray(value.promptGatewayConfig)) throw invalid('Prompt gateway configuration must be an object keyed by provider ID.');
    const configs = {};
    for (const [id, rawCfg] of Object.entries(value.promptGatewayConfig)) {
      if (!/^[a-z][a-z0-9_-]{0,39}$/.test(id)) throw invalid('Supply valid provider IDs in prompt gateway configuration.');
      const normalized = normalizePromptGatewayRouteConfigInput(rawCfg, invalid);
      if (normalized && Object.keys(normalized).length) configs[id] = normalized;
    }
    next.promptGatewayConfig = configs;
  }
  if (Object.hasOwn(value, 'promptGatewayDefaultConfig')) {
    const normalized = normalizePromptGatewayRouteConfigInput(value.promptGatewayDefaultConfig, invalid);
    next.promptGatewayDefaultConfig = normalized && Object.keys(normalized).length ? normalized : {};
  }
  if (Object.hasOwn(value, 'promptGatewayCustomPresets')) {
    if (!Array.isArray(value.promptGatewayCustomPresets)) throw invalid('Custom presets must be a list.');
    if (value.promptGatewayCustomPresets.length > 30) throw invalid('You can save up to 30 custom Prompt Gateway presets.');
    const seen = new Set();
    const list = [];
    for (const item of value.promptGatewayCustomPresets) {
      const normalized = normalizePromptGatewayCustomPreset(item, invalid);
      if (seen.has(normalized.id)) continue;
      seen.add(normalized.id);
      list.push(normalized);
    }
    next.promptGatewayCustomPresets = list;
  }
  if (Object.hasOwn(value, 'codexHistory')) {
    if (!['relay', 'codex'].includes(value.codexHistory)) throw invalid('Native conversation history is persistent.');
    // Read old preferences without rewriting them during startup. The legacy
    // wire field is accepted only as compatibility input, never as a mode.
    next.codexHistory = 'codex';
  }
  for (const key of ['runTimeoutMs', 'providerIdleTimeoutMs']) if (Object.hasOwn(value, key)) {
    try { next[key] = normalizeRunTimeout(value[key]); } catch (cause) { throw invalid(cause.message); }
  }
  if (Object.hasOwn(value, 'defaultEffort')) {
    if (!['default','none','minimal','low','medium','high','xhigh','max','ultra'].includes(value.defaultEffort)) throw invalid('Choose a valid default reasoning effort, including model default, max, or ultra.');
    next.defaultEffort = value.defaultEffort;
  }
  if (Object.hasOwn(value, 'defaultServiceTier')) {
    try { next.defaultServiceTier = serviceTierOf(value.defaultServiceTier); if (next.defaultServiceTier === undefined) throw new Error('Choose Standard or Fast mode.'); } catch (cause) { throw invalid(cause.message); }
  }
  if (Object.hasOwn(value, 'defaultContext')) {
    try { next.defaultContext = normalizeContextOptions(value.defaultContext); } catch (cause) { throw invalid(cause.message); }
  }
  if (Object.hasOwn(value, 'planningOntology')) {
    next.planningOntology = normalizePlanningOntology(value.planningOntology);
  }
  if (Object.hasOwn(value, 'subagentsEnabled')) {
    if (typeof value.subagentsEnabled !== 'boolean') throw invalid('Subagents must be enabled or disabled.');
    next.subagentsEnabled = value.subagentsEnabled;
  }
  if (Object.hasOwn(value, 'connectedGmail')) {
    if (typeof value.connectedGmail !== 'boolean') throw invalid('Connected Gmail must be enabled or disabled.');
    next.connectedGmail = value.connectedGmail;
  }
  if (Object.hasOwn(value, 'executionGuardrails')) {
    if (typeof value.executionGuardrails !== 'boolean') throw invalid('Execution guardrails must be enabled or disabled.');
    next.executionGuardrails = value.executionGuardrails;
  }
  if (Object.hasOwn(value, 'maxSubagents')) {
    if (!Number.isSafeInteger(value.maxSubagents) || value.maxSubagents < 1 || value.maxSubagents > 8) throw invalid('Choose 1 to 8 parallel subagents.');
    next.maxSubagents = value.maxSubagents;
  }
  return next;
}

async function writePreferences(file, contents) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  const handle = await fs.open(temporary, 'wx', 0o600);
  try {
    try { await handle.writeFile(contents); await handle.sync(); }
    finally { await handle.close(); }
    await fs.rename(temporary, file);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

async function readPreferences(file) {
  let contents;
  try { contents = await fs.readFile(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return { missing: true }; throw error; }
  try {
    const stored = JSON.parse(contents);
    const legacy = stored && typeof stored === 'object' && Object.hasOwn(stored, 'verbosity');
    if (legacy) delete stored.verbosity;
    const settings = legacy && !Object.keys(stored).length ? {} : validateRuntimeSettings(stored);
    return { contents, settings };
  } catch (error) {
    return { invalid: true, reason: error.message };
  }
}

/** Application preferences are independent of model accounts and credentials. */
export class RuntimeSettingsStore extends EventEmitter {
  constructor({ dataDir, nativeHistoryOwner = 'codex' }) {
    super(); this.dataDir = dataDir; this.file = path.join(dataDir, 'runtime-settings.json');
    if(!['relay','codex'].includes(nativeHistoryOwner))throw new Error('Choose a supported native history owner.');
    this.nativeHistoryOwner=nativeHistoryOwner;
    this.value = structuredClone(DEFAULTS); this.tail = Promise.resolve(); this.closed = false;
  }
  async init() {
    await fs.mkdir(this.dataDir, { recursive: true });
    const backup = this.file + '.bak';
    const primary = await readPreferences(this.file);
    let saved = primary;
    if (!primary.settings) {
      const previous = await readPreferences(backup);
      if (primary.missing && previous.missing) return this;
      for (const [file, record] of [[this.file, primary], [backup, previous]]) {
        if (record.invalid) await fs.rename(file, file + '.corrupt-' + randomUUID());
      }
      saved = previous.settings ? previous : { settings: {}, contents: JSON.stringify(DEFAULTS, null, 2) };
      await writePreferences(this.file, saved.contents);
      console.warn('Recovered runtime preferences using ' + (previous.settings ? 'the previous saved settings.' : 'application defaults.'));
    }
    // Keep a recovery copy for installations upgrading from a single preference file.
    try { await fs.access(backup); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      try { await writePreferences(backup, saved.contents); }
      catch (cause) { console.warn('Could not seed runtime preference backup:', cause.message); }
    }
    this.savedContents = saved.contents;
    this.value = { ...DEFAULTS, ...saved.settings, chatDefaults: { ...CHAT_DEFAULTS, ...saved.settings.chatDefaults },
      subagentsEnabled: DEFAULTS.subagentsEnabled, maxSubagents: DEFAULTS.maxSubagents };
    return this;
  }
  get() { return {...structuredClone(this.value),codexHistory:this.nativeHistoryOwner}; }
  setProviderHidden(id, hidden) {
    if (typeof id !== 'string' || !/^[a-z][a-z0-9_-]{0,39}$/.test(id) || typeof hidden !== 'boolean') return Promise.reject(Object.assign(new Error('Supply a valid provider ID and visibility.'), { status: 400, code: 'RUNTIME_SETTINGS_INVALID' }));
    return this.update({ hiddenModelProviders: [] }, { providerVisibility: { id, hidden } });
  }
  setPromptGateway(id, enabled) {
    if (typeof id !== 'string' || !/^[a-z][a-z0-9_-]{0,39}$/.test(id) || typeof enabled !== 'boolean') return Promise.reject(Object.assign(new Error('Supply a valid provider ID and boolean enabled state.'), { status: 400, code: 'RUNTIME_SETTINGS_INVALID' }));
    return this.update({ promptGatewayProviders: [] }, { promptGateway: { id, enabled } });
  }
  setPromptGatewayConfig(id, config) {
    if (typeof id !== 'string' || !/^[a-z][a-z0-9_-]{0,39}$/.test(id)) return Promise.reject(Object.assign(new Error('Supply a valid provider ID.'), { status: 400, code: 'RUNTIME_SETTINGS_INVALID' }));
    const invalid = message => Object.assign(new Error(message), { status: 400, code: 'RUNTIME_SETTINGS_INVALID' });
    let normalized;
    try { normalized = normalizePromptGatewayRouteConfigInput(config, invalid); } catch (error) { return Promise.reject(error); }
    return this.update({ promptGatewayConfig: {} }, { promptGatewayConfigPatch: { id, config: normalized } });
  }
  setPromptGatewayDefaultConfig(config) {
    const invalid = message => Object.assign(new Error(message), { status: 400, code: 'RUNTIME_SETTINGS_INVALID' });
    let normalized;
    try { normalized = normalizePromptGatewayRouteConfigInput(config, invalid); } catch (error) { return Promise.reject(error); }
    return this.update({ promptGatewayDefaultConfig: normalized || {} });
  }
  savePromptGatewayCustomPreset(preset) {
    const invalid = message => Object.assign(new Error(message), { status: 400, code: 'RUNTIME_SETTINGS_INVALID' });
    let normalized;
    try { normalized = normalizePromptGatewayCustomPreset(preset, invalid); } catch (error) { return Promise.reject(error); }
    return this.update({ promptGatewayCustomPresets: [] }, { promptGatewayPresetPatch: { action: 'save', preset: normalized } });
  }
  deletePromptGatewayCustomPreset(id) {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(id)) return Promise.reject(Object.assign(new Error('Supply a valid custom preset ID.'), { status: 400, code: 'RUNTIME_SETTINGS_INVALID' }));
    return this.update({ promptGatewayCustomPresets: [] }, { promptGatewayPresetPatch: { action: 'delete', id } });
  }
  update(value, { providerVisibility, promptGateway, promptGatewayConfigPatch, promptGatewayPresetPatch } = {}) {
    let patch; try { patch = validateRuntimeSettings(value); } catch (error) { return Promise.reject(error); }
    const contextPatch=Object.hasOwn(value,'defaultContext')?structuredClone(value.defaultContext):null;
    const save = async () => {
      if (this.closed) throw Object.assign(new Error('Relay is closing. Reopen it before changing runtime preferences.'), { status: 503 });
      // Merge after the preceding durable save, so independent windows cannot
      // overwrite an unrelated preference with their older snapshot.
      const next = { ...this.value, ...patch };
      if (providerVisibility) {
        const ids = new Set(this.value.hiddenModelProviders || []);
        if (providerVisibility.hidden) ids.add(providerVisibility.id); else ids.delete(providerVisibility.id);
        next.hiddenModelProviders = [...ids];
      }
      if (promptGateway) {
        const ids = new Set(this.value.promptGatewayProviders || []);
        if (promptGateway.enabled) ids.add(promptGateway.id); else ids.delete(promptGateway.id);
        next.promptGatewayProviders = [...ids];
      }
      if (promptGatewayConfigPatch) {
        const configs = { ...(this.value.promptGatewayConfig || {}) };
        if (promptGatewayConfigPatch.config && Object.keys(promptGatewayConfigPatch.config).length) {
          configs[promptGatewayConfigPatch.id] = promptGatewayConfigPatch.config;
        } else {
          delete configs[promptGatewayConfigPatch.id];
        }
        next.promptGatewayConfig = configs;
      }
      if (promptGatewayPresetPatch) {
        const existing = Array.isArray(this.value.promptGatewayCustomPresets) ? [...this.value.promptGatewayCustomPresets] : [];
        if (promptGatewayPresetPatch.action === 'delete') {
          next.promptGatewayCustomPresets = existing.filter(p => p.id !== promptGatewayPresetPatch.id);
        } else if (promptGatewayPresetPatch.action === 'save') {
          const idx = existing.findIndex(p => p.id === promptGatewayPresetPatch.preset.id || p.label.toLowerCase() === promptGatewayPresetPatch.preset.label.toLowerCase());
          if (idx >= 0) existing[idx] = promptGatewayPresetPatch.preset;
          else {
            if (existing.length >= 30) throw Object.assign(new Error('You can save up to 30 custom Prompt Gateway presets.'), { status: 400, code: 'RUNTIME_SETTINGS_INVALID' });
            existing.push(promptGatewayPresetPatch.preset);
          }
          next.promptGatewayCustomPresets = existing;
        }
      }
      if(patch.chatDefaults)next.chatDefaults={...this.value.chatDefaults,...patch.chatDefaults};
      if(contextPatch)next.defaultContext=validateRuntimeSettings({defaultContext:{...this.value.defaultContext,...contextPatch}}).defaultContext;
      const contents = JSON.stringify(next, null, 2);
      try {
        await writePreferences(this.file + '.bak', this.savedContents ?? JSON.stringify(DEFAULTS, null, 2));
        await writePreferences(this.file, contents);
        this.savedContents = contents;
      } catch (error) {
        throw Object.assign(new Error(`Runtime preferences were not saved: ${error.message}`), { status: 500, code: 'RUNTIME_SETTINGS_SAVE_FAILED' });
      }
      this.value = next; this.emit('updated', this.get()); return this.get();
    };
    const pending = this.tail.catch(() => {}).then(save); this.tail = pending; return pending;
  }
  async close() { this.closed = true; await this.tail.catch(() => {}); }
}
