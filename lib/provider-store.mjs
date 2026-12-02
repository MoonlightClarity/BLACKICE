import { mkdir, readFile, open, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { resolveProviderDiskKey, writeProviderDiskKey } from './provider-disk-credentials.mjs';
import { normalizeContextOptions } from './context.mjs';
import { normalizeOutputTokenPolicy } from './provider-output-policy.mjs';
import { RETIRED_CHAT_MODE_MODEL, retiredChatModeError } from './retired-models.mjs';
import { getProviderPreset, providerRequiresApiKey } from '../public/provider-catalog.mjs';
import { REASONING_METADATA_FIELDS, providerModelMetadata, modelLimitMetadata, modelLimitReport, modelLimitValues, validModelLimit } from './provider-model-metadata.mjs';
import { normalizeProviderEndpoints } from './provider-endpoints.mjs';

const TYPES = new Set(['openai', 'anthropic', 'compatible']);
const DEFAULT_URLS = { openai: 'https://api.openai.com/v1', anthropic: 'https://api.anthropic.com/v1', compatible: 'http://127.0.0.1:11434/v1' };
export const sameProviderCatalog = (a, b) => Boolean(a && b && a.type === b.type && a.baseUrl === b.baseUrl && JSON.stringify(a.endpoints || {}) === JSON.stringify(b.endpoints || {}));
export const sameProviderCredentialTarget = (a, b) => Boolean(a && b && a.type === b.type && new URL(a.baseUrl).origin === new URL(b.baseUrl).origin);
export const hasProviderCredential = (key, headers = {}) => Boolean(key || Object.entries(headers).some(([name, value]) => /^(authorization|api-key|x-api-key|x-goog-api-key)$/i.test(name) && value));
const fail = message => { const error = new Error(message); error.code = 'INVALID_PROVIDER'; return error; };
export function normalizeProviderHeaders(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 40) throw fail('Custom headers must contain at most 40 text values.');
  const headers = {}, seen = new Set();
  for (const [name, content] of Object.entries(value)) {
    const lower = name.toLowerCase();
    if (!/^[!#$%&'*+.^_`|~0-9a-z-]{1,100}$/i.test(name) || seen.has(lower)) throw fail('Use valid, unique HTTP header names.');
    if (/^(host|connection|content-length|transfer-encoding|accept|content-type|cookie|set-cookie)$/i.test(name)) throw fail('That header is managed by Relay. Use an authentication or gateway-specific header.');
    if (typeof content !== 'string' || !content || content.length > 20000 || /[\r\n\x00]/.test(content)) throw fail('Custom header values must be nonempty, single-line text.');
    seen.add(lower); headers[name] = content;
  }
  return headers;
}
export async function atomicJSON(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try { const handle = await open(temporary, 'wx', 0o600); try { await handle.writeFile(JSON.stringify(value)); await handle.sync(); } finally { await handle.close(); } await rename(temporary, file); }
  finally { await rm(temporary, { force: true }).catch(() => {}); }
}
export function normalizeDefaultModel(value) {
  if (value === null || value === 'default') return null;
  if (typeof value !== 'string' || !value.trim() || value.length > 400 || /[\x00-\x20\x7f]/.test(value)) throw fail('Choose a valid default model.');
  const parts = value.split('::');
  if (parts.length > 2 || parts.length === 2 && (!/^[a-z][a-z0-9_-]{0,39}$/.test(parts[0]) || parts[0] === 'codex' || !parts[1] || parts[1].length > 256)) throw fail('Choose a valid default model.');
  return value;
}
const localDefaultError = (message, code = 'LOCAL_DEFAULT_ARGUMENTS', status = 400) => Object.assign(new Error(message), {code, status});
function normalizeLocalDefaultModel(value) {
  if (value === null) return null;
  let selected;
  try { selected = normalizeDefaultModel(value); } catch { throw localDefaultError('Choose an exact saved local provider::model identifier, or null to clear it.'); }
  if (!selected?.includes('::')) throw localDefaultError('Choose an exact saved local provider::model identifier, or null to clear it.');
  return selected;
}
function localDefaultTarget(configs, selection) {
  if (selection === null) return {eligible:false, reason:null};
  const [providerId, model] = selection.split('::'), provider = configs.get(providerId);
  if (!provider?.models.some(item => item.id === model)) return {eligible:false, reason:'The saved local model is no longer registered. Add it in Local models or choose another.', code:'LOCAL_DEFAULT_NOT_REGISTERED', status:404};
  if (provider.preset !== 'llamacpp' || provider.type !== 'compatible' || provider.baseUrl !== 'http://127.0.0.1:8080/v1' || provider.endpoints?.chatCompletions)
    return {eligible:false, reason:'Choose a registered model on the managed local llama.cpp connection without a custom inference endpoint.', code:'LOCAL_DEFAULT_UNSUPPORTED', status:400};
  if (provider.enabled === false) return {eligible:false, reason:'The saved local connection is disabled. Enable it or choose another local model.', code:'LOCAL_DEFAULT_DISABLED', status:409};
  return {eligible:true, reason:null};
}
export function normalizeCodexModelId(value) {
  const model = normalizeDefaultModel(value);
  if (!model || model === 'codex' || model.includes('::')) throw fail('Enter an exact native Codex model ID, without spaces or a provider prefix.');
  return model;
}
export function normalizeProvider(input, previous = {}, { reported = false, reportedAt, preserveLimitSources = false, trustedModels = [], allowReservedNativeId = false } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw fail('A provider configuration is required.');
  const id = input.id ?? previous.id;
  if (typeof id !== 'string' || !/^[a-z][a-z0-9_-]{0,39}$/.test(id) || ['codex', 'default', 'provider'].includes(id)) throw fail('Provider ID must start with a letter and contain up to 40 lowercase letters, numbers, underscores, or hyphens.');
  if (id === 'google-account' && previous.id !== id && !allowReservedNativeId) throw fail('The google-account ID is reserved for Google account models.');
  if (id === 'mistral-vibe' && previous.id !== id && !allowReservedNativeId) throw fail('The mistral-vibe connection ID is reserved for Mistral Vibe Code. Choose another ID for an API connection.');
  const presetId = input.preset === null ? undefined : input.preset ?? previous.preset, preset = presetId === undefined ? null : getProviderPreset(presetId);
  if (presetId !== undefined && !preset) throw fail('Choose a supported connection preset.');
  const type = input.type ?? previous.type ?? preset?.type;
  if (!TYPES.has(type)) throw fail('Choose OpenAI, Anthropic, or an OpenAI-compatible provider.');
  if (preset && preset.id !== 'compatible' && preset.type !== type) throw fail('The connection preset does not match its API protocol.');
  const name = String(input.name ?? previous.name ?? preset?.name ?? id).trim();
  if (!name || name.length > 100) throw fail('Provider name must contain 1 to 100 characters.');
  let url;
  try { url = new URL(input.baseUrl ?? previous.baseUrl ?? (preset?.baseUrl || DEFAULT_URLS[type])); } catch { throw fail('Provider address must be an HTTP or HTTPS URL.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) throw fail('Provider address must be HTTP or HTTPS, with no credentials or fragment.');
  if ([...url.searchParams].some(([name, value]) => /(?:api[-_]?key|token|secret|password|signature|^sig$|^key$|^authorization$)/i.test(name) || name.length > 100 || value.length > 4000) || url.search.length > 8000) throw fail('Keep credentials out of the provider URL. Put API keys or tokens in the API key field or custom headers.');
  url.pathname = url.pathname.replace(/\/+$/, '');
  const endpoints = normalizeProviderEndpoints(input.endpoints === undefined ? previous.endpoints ?? (!previous.id ? preset?.endpoints : undefined) : input.endpoints);
  const baseUrl = url.origin + url.pathname.replace(/\/+$/, '') + url.search;
  // A deliberate numeric edit selects a finite limit even on a connection
  // that was previously automatic. Loading an unmarked legacy 8192 default is
  // not an explicit owner choice. Both settings editors send policy explicitly.
  const requestedOutputPolicy = Object.hasOwn(input, 'outputTokenPolicy') ? input.outputTokenPolicy
    : !preserveLimitSources && Number.isSafeInteger(input.maxTokens) &&
      (!previous.id || input.maxTokens !== previous.maxTokens || previous.outputTokenPolicy==='provider-default')
      ? 'configured-limit' : previous.outputTokenPolicy;
  const outputTokenPolicy = normalizeOutputTokenPolicy(requestedOutputPolicy, { id, type, preset: presetId, baseUrl, endpoints, maxTokens:input.maxTokens??previous.maxTokens??8192 });
  const discardPreviousReports = Boolean(previous.id) && !sameProviderCatalog(previous, { type, baseUrl, endpoints });
  if (endpoints.chatCompletions && type !== 'compatible') throw Object.assign(fail('A chatCompletions endpoint path requires the compatible API protocol.'), { code: 'INVALID_PROVIDER_ENDPOINT', status: 400 });
  const models = input.models ?? previous.models ?? [];
  if (!Array.isArray(models) || models.length > 200) throw fail('Enter up to 200 model IDs.');
  const normalizedModels = models.map(model => {
    const supplied = typeof model === 'string' ? { id: model } : model;
    if (!supplied || typeof supplied.id !== 'string' || !supplied.id.trim() || supplied.id.length > 256 || /[\r\n\x00]/.test(supplied.id) || supplied.id.includes('::')) throw fail('Each model needs a valid model ID of up to 256 characters.');
    const prior = previous.models?.find(item => item.id === supplied.id.trim()), item = { ...prior, ...supplied }, limits = modelLimitValues(supplied);
    for (const [field, value] of Object.entries(limits)) if (value !== undefined && value !== null && !validModelLimit(value)) throw fail((field === 'contextWindowTokens' ? 'Model context window' : 'Model maximum output') + ' must be a positive safe integer, or null when unknown.');
    const metadata = providerModelMetadata(item);
    if (discardPreviousReports) {
      const verified = trustedModels.find(model => model.id === item.id.trim());
      for (const field of ['supportedParameters', ...REASONING_METADATA_FIELDS]) {
        delete metadata[field];
        if (verified?.[field] !== undefined) metadata[field] = structuredClone(verified[field]);
      }
    }
    return { ...metadata, id: item.id.trim(), displayName: String(item.displayName || item.name || item.id).slice(0, 160),
      ...modelLimitMetadata(supplied, { reported, reportedAt, previous: prior, preserveSources: preserveLimitSources, discardPreviousReports, verifiedModel: trustedModels.find(model => model.id === item.id.trim()) }),
      ...(typeof item.supportsTools === 'boolean' ? { supportsTools: item.supportsTools } : {}), ...(['inputModalities','outputModalities'].reduce((result, key) => { if (Array.isArray(item[key]) && item[key].length <= 20 && item[key].every(value => typeof value === 'string' && value.length <= 40)) result[key] = [...item[key]]; return result; }, {})) };
  });
  const number = (key, fallback, min, max) => {
    const value = input[key] ?? previous[key] ?? fallback;
    if (!Number.isSafeInteger(value) || value < min || value > max) throw fail(`${key} must be an integer from ${min} to ${max}.`);
    return value;
  };
  if (input.apiKey !== undefined && (typeof input.apiKey !== 'string' || input.apiKey.length > 20000 || /[\r\n\x00]/.test(input.apiKey))) throw fail('API key must be a single-line string.');
  // Saved budgets remain explicit choices. New connections have no application step limit.
  const maxSteps = input.maxSteps !== undefined ? input.maxSteps : previous.maxSteps !== undefined ? previous.maxSteps : null;
  if (maxSteps !== null && (!Number.isSafeInteger(maxSteps) || maxSteps < 1)) throw fail('Maximum steps must be a positive whole number, or null for no application limit.');
  return { id, type, name, ...(presetId ? { preset: presetId } : {}), baseUrl, ...(Object.keys(endpoints).length ? { endpoints } : {}), models: [...new Map(normalizedModels.map(model => [model.id, model])).values()], enabled: input.enabled === undefined ? previous.enabled !== false : Boolean(input.enabled), maxSteps, maxTokens: number('maxTokens', 8192, 1, Number.MAX_SAFE_INTEGER), ...(requestedOutputPolicy === undefined && outputTokenPolicy !== 'provider-default' ? {} : { outputTokenPolicy }), ...((input.context ?? previous.context) ? { context: normalizeContextOptions(input.context ?? previous.context) } : {}), updatedAt: new Date().toISOString() };
}

/** Keys are never returned through public config and never written as plaintext. */
export class ProviderStore {
  constructor({ dataDir, encryptSecret, decryptSecret, explicitRoutes = [] } = {}) {
    if (!dataDir) throw new Error('Provider storage directory is required.');
    this.dataDir = dataDir; this.file = path.join(dataDir, 'providers.json');
    this.encryptSecret = encryptSecret; this.decryptSecret = decryptSecret;
    this.configs = new Map(); this.originalEntries = new WeakMap(); this.keys = new Map(); this.headers = new Map(); this.redactionKeys = new Set(); this.ready = null; this.writes = Promise.resolve();
    this.defaultModel = null; this.automaticDefaultModel = null; this.localDefaultModel = null; this.localDefaultInitialized = false; this.storedLocalDefaults = {}; this.customCodexModels = []; this.mutations = Promise.resolve();
    if (!Array.isArray(explicitRoutes) || explicitRoutes.some(value => !normalizeDefaultModel(value)?.includes('::'))) throw fail('Built-in routes must use explicit provider model identifiers.');
    this.explicitRoutes = new Set(explicitRoutes);
  }
  async init() {
    if (this.ready) return this.ready;
    this.ready = (async () => {
      let parsed;
      try { parsed = JSON.parse(await readFile(this.file, 'utf8')); }
      catch (error) { if (error.code === 'ENOENT') return; throw new Error('Provider settings could not be read. Restore a valid providers.json file.'); }
      if (parsed.version !== 1 || !Array.isArray(parsed.providers)) throw new Error('Provider settings use an unsupported format.');
      this.defaultModel = parsed.defaultModel === undefined ? null : normalizeDefaultModel(parsed.defaultModel);
      this.automaticDefaultModel = parsed.automaticDefaultModel === undefined ? null : normalizeDefaultModel(parsed.automaticDefaultModel);
      this.localDefaultModel = parsed.localDefaultModel === undefined ? null : normalizeLocalDefaultModel(parsed.localDefaultModel);
      if (parsed.localDefaultInitialized !== undefined && typeof parsed.localDefaultInitialized !== 'boolean') throw new Error('Local default initialization must be a boolean.');
      // A legacy persisted null may have been an explicit clear. Only genuine
      // absence, or an explicit false marker with null, permits initialization.
      this.localDefaultInitialized = this.localDefaultModel !== null || (parsed.localDefaultInitialized ?? Object.hasOwn(parsed, 'localDefaultModel'));
      // Preserve the stored representation until the local preference itself is
      // changed. An unrelated provider write must not migrate absent/legacy fields.
      this.storedLocalDefaults = Object.fromEntries(['localDefaultModel', 'localDefaultInitialized']
        .filter(field => Object.hasOwn(parsed, field)).map(field => [field, parsed[field]]));
      if (parsed.customCodexModels !== undefined && !Array.isArray(parsed.customCodexModels)) throw new Error('Custom Codex model settings must be a list of model IDs.');
      this.customCodexModels = [...new Set((parsed.customCodexModels || []).map(normalizeCodexModelId))];
      for (const entry of parsed.providers) {
        const config = normalizeProvider(entry, {}, { preserveLimitSources: true, allowReservedNativeId: true });
        if (entry.credentialPreference !== undefined) {
          if (!['saved', 'profile'].includes(entry.credentialPreference)) throw fail('Provider credentials use an unsupported source preference.');
          config.credentialPreference = entry.credentialPreference;
        }
        // Reading a provider must not change its optimistic revision or migrate
        // its stored metadata when an unrelated setting is later persisted.
        if (typeof entry.updatedAt === 'string' && Number.isFinite(Date.parse(entry.updatedAt))) config.updatedAt = entry.updatedAt;
        const { secretError: _storedRuntimeError, ...original } = entry;
        this.originalEntries.set(config, structuredClone(original));
        if (entry.secret && typeof entry.secret.data === 'string') config.secret = { encoding: entry.secret.encoding, data: entry.secret.data, ...(entry.secret.kind ? { kind: entry.secret.kind } : {}) };
        this.configs.set(config.id, config);
        if (config.secret && this.decryptSecret) {
          try {
            const encoded = config.secret.encoding === 'base64' ? Buffer.from(config.secret.data, 'base64') : config.secret.data, plain = String(await this.decryptSecret(encoded));
            const credentials = config.secret.kind === 'provider-credentials-v1' ? JSON.parse(plain) : { apiKey: plain, headers: {} };
            if (typeof credentials.apiKey !== 'string' || credentials.apiKey.length > 20000 || /[\r\n\x00]/.test(credentials.apiKey)) throw fail('Invalid stored credentials.');
            const headers = normalizeProviderHeaders(credentials.headers || {});
            this.keys.set(config.id, credentials.apiKey); this.headers.set(config.id, headers); this.rememberSecrets(credentials.apiKey, headers);
          } catch { config.secretError = 'The stored credentials could not be unlocked. Enter the API key and custom headers again in Connections.'; }
        }
      }
    })();
    return this.ready;
  }
  async persist(overrides = {}) {
    const localDefaults = { ...this.storedLocalDefaults };
    for (const field of ['localDefaultModel', 'localDefaultInitialized'])
      if (Object.hasOwn(overrides, field)) localDefaults[field] = overrides[field];
    const snapshot = structuredClone({ version: 1, ...localDefaults, defaultModel: Object.hasOwn(overrides, 'defaultModel') ? overrides.defaultModel : this.defaultModel, automaticDefaultModel: Object.hasOwn(overrides, 'automaticDefaultModel') ? overrides.automaticDefaultModel : this.automaticDefaultModel, customCodexModels: Object.hasOwn(overrides, 'customCodexModels') ? overrides.customCodexModels : this.customCodexModels, providers: [...this.configs.values()].map(config => {
      const original = this.originalEntries.get(config);
      if (original) return original;
      const { secretError, ...entry } = config; return entry;
    }) });
    this.writes = this.writes.catch(() => {}).then(async () => {
      await atomicJSON(this.file, snapshot);
      this.storedLocalDefaults = localDefaults;
    });
    return this.writes;
  }
  registerExplicitRoutes(values=[]) {
    for(const value of values){
      const model=normalizeDefaultModel(value);
      if(!model?.includes('::'))throw fail('Explicit native models require provider::model routes.');
      this.explicitRoutes.add(model);
    }
  }
  get(id) { return this.configs.get(id); }
  diskKey(id) { return resolveProviderDiskKey(this.dataDir, id); }
  key(id) {
    if (this.configs.get(id)?.credentialPreference === 'saved') return this.keys.get(id) || '';
    const disk = this.diskKey(id);
    if (disk.value) { this.rememberSecrets(disk.value, {}); return disk.value; }
    return this.keys.get(id) || '';
  }
  extraHeaders(id) { return { ...(this.headers.get(id) || {}) }; }
  hasCredential(id) { return hasProviderCredential(this.key(id), this.headers.get(id)); }
  /** Never borrow a saved credential for another origin or API protocol. */
  credentialsFor(input, config, previous = this.get(config.id)) {
    if (input.apiKey !== undefined && (typeof input.apiKey !== 'string' || input.apiKey.length > 20000 || /[\r\n\x00]/.test(input.apiKey))) throw Object.assign(fail('API key must be a single-line string.'), { status: 400 });
    const key = input.apiKey === undefined ? previous ? this.key(config.id) : '' : input.apiKey.trim();
    const headers = input.headers === undefined ? previous ? this.extraHeaders(config.id) : {} : normalizeProviderHeaders(input.headers);
    if (previous && !sameProviderCredentialTarget(previous, config)
      && (input.apiKey === undefined && key || input.headers === undefined && Object.keys(headers).length)) {
      throw Object.assign(fail('The API origin or protocol changed. Enter or clear the API key and any saved custom headers before checking or saving this connection.'), { code: 'PROVIDER_CREDENTIAL_TARGET_CHANGED', status: 400 });
    }
    return { key, headers };
  }
  rememberSecrets(key, headers) { for (const value of [key, ...Object.values(headers)]) if (value) { this.redactionKeys.add(value); const token = /^(?:Bearer|Basic)\s+(.+)$/i.exec(value)?.[1]; if (token) this.redactionKeys.add(token); } }
  secrets() { return [...this.redactionKeys, ...this.keys.values()].filter(Boolean); }
  public(config) {
    if (!config) return null;
    const { secret, secretError, credentialPreference, ...safe } = config;
    const disk = credentialPreference === 'saved' ? {} : this.diskKey(config.id);
    if (disk.value) this.rememberSecrets(disk.value, {});
    const hasApiKey = Boolean(disk.value || this.keys.get(config.id));
    const requiresApiKey = providerRequiresApiKey(config);
    const headerNames = Object.keys(this.headers.get(config.id) || {});
    const secretStorage = disk.value ? disk.source : secret ? 'encrypted' : hasApiKey || headerNames.length ? 'session' : 'none';
    const credentialsReady = !requiresApiKey || this.hasCredential(config.id);
    return structuredClone({ ...safe, models: safe.models.map(modelLimitReport), requiresApiKey, hasApiKey, headerNames, hasHeaders: headerNames.length > 0, credentialsReady, configured: config.enabled && credentialsReady, secretStorage, ...(disk.value ? { credentialVariable: disk.variable } : {}), ...(secretError && !disk.value ? { lastError: secretError } : {}) });
  }
  list() { return [...this.configs.values()].map(config => this.public(config)); }
  listCodexModels() { return [...this.customCodexModels]; }
  addCodexModel(value) {
    const model = normalizeCodexModelId(value);
    return this.mutate(async () => {
      if (this.customCodexModels.includes(model)) return this.listCodexModels();
      const models = [...this.customCodexModels, model]; await this.persist({ customCodexModels: models }); this.customCodexModels = models; return this.listCodexModels();
    });
  }
  removeCodexModel(value) {
    const model = normalizeCodexModelId(value);
    return this.mutate(async () => {
      if (!this.customCodexModels.includes(model)) return this.listCodexModels();
      const models = this.customCodexModels.filter(id => id !== model); await this.persist({ customCodexModels: models }); this.customCodexModels = models; return this.listCodexModels();
    });
  }
  mutate(operation) { const pending = this.mutations.catch(() => {}).then(async () => { await this.init(); return operation(); }); this.mutations = pending; return pending; }
  localDefaultModelStatus() {
    const {eligible, reason} = localDefaultTarget(this.configs, this.localDefaultModel);
    return {model:this.localDefaultModel, eligible, reason};
  }
  localDefaultModelPreference() { return {...this.localDefaultModelStatus(), initialized:this.localDefaultInitialized}; }
  localDefaultModelChoices() {
    return [...this.configs.values()].flatMap(provider => provider.models.map(model => ({
      id:provider.id+'::'+model.id, displayName:provider.name+' · '+(model.displayName||model.id),
    }))).filter(choice => localDefaultTarget(this.configs, choice.id).eligible);
  }
  setLocalDefaultModel(value, options = {}) {
    const selected = normalizeLocalDefaultModel(value);
    if (!options || typeof options !== 'object' || Array.isArray(options) || !Object.hasOwn(options, 'expectedLocalDefaultModel'))
      throw localDefaultError('Supply the current local default before changing it.');
    const expected = normalizeLocalDefaultModel(options.expectedLocalDefaultModel);
    return this.mutate(async () => {
      if (this.localDefaultModel !== expected) throw localDefaultError('The local default changed. Refresh and choose again.', 'LOCAL_DEFAULT_CONFLICT', 409);
      if (selected !== null) {
        const target = localDefaultTarget(this.configs, selected);
        if (!target.eligible) throw localDefaultError(target.reason, target.code, target.status);
      }
      // Publish only after the serialized durable write succeeds. This does
      // not change either app-wide default or any saved conversation route.
      await this.persist({localDefaultModel:selected, localDefaultInitialized:true});
      this.localDefaultModel = selected; this.localDefaultInitialized = true;
      return selected;
    });
  }
  initializeLocalDefaultModel(value, options = {}) {
    const selected = normalizeLocalDefaultModel(value);
    if (!selected || options?.expectedLocalDefaultModel !== null || options?.expectedLocalDefaultInitialized !== false)
      throw localDefaultError('Supply the never-configured local preference before initializing it.');
    return this.mutate(async () => {
      if (this.localDefaultModel !== null || this.localDefaultInitialized !== false)
        throw localDefaultError('The local preference changed. Existing choices were preserved.', 'LOCAL_DEFAULT_CONFLICT', 409);
      const target = localDefaultTarget(this.configs, selected);
      if (!target.eligible) throw localDefaultError(target.reason, target.code, target.status);
      await this.persist({localDefaultModel:selected, localDefaultInitialized:true});
      this.localDefaultModel = selected; this.localDefaultInitialized = true;
      return selected;
    });
  }
  setDefaultModel(value) { const selected = normalizeDefaultModel(value); return this.mutate(async () => { if (selected === RETIRED_CHAT_MODE_MODEL) throw retiredChatModeError(); if (selected?.includes('::') && !this.explicitRoutes.has(selected)) { const [id, model] = selected.split('::'); if (!this.configs.get(id)?.models.some(item => item.id === model)) throw fail('Save this model in its connection before making it the app default.'); } await this.persist({ defaultModel: selected, ...(selected === null ? { automaticDefaultModel: null } : {}) }); this.defaultModel = selected; if (selected === null) this.automaticDefaultModel = null; return selected; }); }
  pinAutomaticDefault(value) {
    const selected = normalizeDefaultModel(value);
    if (selected === RETIRED_CHAT_MODE_MODEL) return Promise.reject(retiredChatModeError());
    if (!selected || selected === 'codex') return Promise.reject(fail('Choose a concrete available native or API model.'));
    return this.mutate(async () => {
      if (this.defaultModel !== null || this.automaticDefaultModel !== null) return this.automaticDefaultModel;
      if (selected.includes('::')&&!this.explicitRoutes.has(selected)) { const [id, model] = selected.split('::'); if (!this.configs.get(id)?.models.some(item => item.id === model)) throw fail('Save this model in its connection before making it the app default.'); }
      await this.persist({ automaticDefaultModel: selected }); this.automaticDefaultModel = selected; return selected;
    });
  }
  save(input, options) { return this.mutate(() => this.saveNow(input, options)); }
  /** Write a key to this BLACKICE profile's .env, with no vault or encryption dependency. */
  writeDiskCredential(id, value, { expectedUpdatedAt, signal, beforeCommit } = {}) {
    return this.mutate(async () => {
      const previous = this.assertSaveAllowed({ id }, { expectedUpdatedAt, signal });
      if (!previous) throw Object.assign(fail('Save the provider before writing its API key.'), { code: 'PROVIDER_NOT_FOUND' });
      if (beforeCommit) await beforeCommit();
      if (signal?.aborted) throw Object.assign(new Error('Provider setup cancelled.'), { name: 'AbortError', code: 'ABORT_ERR' });
      const written = await writeProviderDiskKey(this.dataDir, id, value);
      this.rememberSecrets(value, {});
      // Choosing the profile file explicitly supersedes a prior saved-key override.
      const config = { ...previous, credentialPreference: 'profile', updatedAt: new Date(Math.max(Date.now(), Date.parse(previous.updatedAt) + 1)).toISOString() };
      this.configs.set(id, config);
      try { await this.persist(); } catch (cause) { this.configs.set(id, previous); throw cause; }
      return { provider: this.public(config), variable: written.variable, source: 'file' };
    });
  }
  assertSaveAllowed(input, { expectedUpdatedAt, requireEncrypted = false, signal } = {}) {
    if (signal?.aborted) throw Object.assign(new Error('Provider configuration cancelled.'), { name: 'AbortError', code: 'ABORT_ERR' });
    const previous = this.configs.get(input?.id);
    if (expectedUpdatedAt !== undefined && (previous ? previous.updatedAt !== expectedUpdatedAt : expectedUpdatedAt !== null)) throw Object.assign(fail('This provider changed. Inspect its saved configuration before updating.'), { code: 'PROVIDER_CHANGED', status: 409 });
    if (requireEncrypted && (typeof this.encryptSecret !== 'function' || typeof this.decryptSecret !== 'function')) throw Object.assign(fail('Encrypted provider storage is unavailable. No API key was accepted.'), { code: 'PROVIDER_SECRET_STORAGE_UNAVAILABLE', status: 503 });
    if (previous && input.type && input.type !== previous.type && input.apiKey === undefined && this.key(previous.id)) throw fail('Enter an API key for the new provider type, or clear the old key.');
    if (previous) this.credentialsFor(input, normalizeProvider(input, previous), previous);
    return previous;
  }
  async saveNow(input, { expectedUpdatedAt, requireEncrypted = false, signal, beforeCommit, trustedModels = [], clearDefaultForRemovedModel } = {}) {
    await this.init();
    const check = () => { if (signal?.aborted) throw Object.assign(new Error('Provider configuration cancelled.'), { name: 'AbortError', code: 'ABORT_ERR' }); };
    const previous = this.assertSaveAllowed(input, { expectedUpdatedAt, requireEncrypted, signal });
    const config = normalizeProvider(input, previous, { trustedModels });
    // An explicit replacement or clearing must remain effective after restart,
    // even when an older profile file or inherited environment still has a key.
    if (input.apiKey !== undefined) config.credentialPreference = 'saved';
    else if (previous?.credentialPreference) config.credentialPreference = previous.credentialPreference;
    // Public updatedAt is also the optimistic write token. Two writes in one
    // clock tick must still have distinct revisions.
    if (previous && Date.parse(config.updatedAt) <= Date.parse(previous.updatedAt)) config.updatedAt = new Date(Date.parse(previous.updatedAt) + 1).toISOString();
    if (input.apiKey === undefined && previous?.secret) config.secret = previous.secret;
    // A profile .env key is borrowed at runtime, never copied into providers.json on an unrelated save.
    const key = input.apiKey === undefined ? this.keys.get(config.id) || '' : input.apiKey.trim();
    const headers = input.headers === undefined ? this.extraHeaders(config.id) : normalizeProviderHeaders(input.headers);
    this.rememberSecrets(key, headers);
    if ((input.apiKey !== undefined || input.headers !== undefined || !previous?.secret) && (key || Object.keys(headers).length) && this.encryptSecret && this.decryptSecret) {
      const bundled = Object.keys(headers).length > 0, plain = bundled ? JSON.stringify({ apiKey: key, headers }) : key, encrypted = await this.encryptSecret(plain);
      if (!Buffer.isBuffer(encrypted) && typeof encrypted !== 'string') throw new Error('API key encryption did not return a valid encrypted value.');
      if (String(encrypted) === plain) throw new Error('Credential encryption returned plaintext. The credentials were not saved.');
      config.secret = { encoding: Buffer.isBuffer(encrypted) ? 'base64' : 'string', data: Buffer.isBuffer(encrypted) ? encrypted.toString('base64') : encrypted, ...(bundled ? { kind: 'provider-credentials-v1' } : {}) };
    }
    if (!key && !Object.keys(headers).length) delete config.secret;
    check(); if (beforeCommit) await beforeCommit(); check();
    const previousKey = this.keys.get(config.id), previousHeaders = this.headers.get(config.id);
    this.configs.set(config.id, config);
    if (key) this.keys.set(config.id, key); else this.keys.delete(config.id);
    this.headers.set(config.id, headers);
    const removedRoute = clearDefaultForRemovedModel && !config.models.some(model => model.id === clearDefaultForRemovedModel)
      ? config.id + '::' + clearDefaultForRemovedModel : null;
    const defaults = {};
    if (removedRoute && this.defaultModel === removedRoute) defaults.defaultModel = null;
    if (removedRoute && this.automaticDefaultModel === removedRoute) defaults.automaticDefaultModel = null;
    try { await this.persist(defaults); } catch (error) { if (previous) this.configs.set(config.id, previous); else this.configs.delete(config.id); if (previousKey) this.keys.set(config.id, previousKey); else this.keys.delete(config.id); if (previousHeaders) this.headers.set(config.id, previousHeaders); else this.headers.delete(config.id); throw error; }
    Object.assign(this, defaults);
    return this.public(config);
  }
  /** Reconcile an explicitly refreshed, complete provider catalog without touching credentials or thread history. */
  pruneUnlistedModels(id, listedModelIds, { expectedUpdatedAt, signal } = {}) {
    if (!Array.isArray(listedModelIds) || !listedModelIds.length || listedModelIds.some(value => typeof value !== 'string' || !value))
      return Promise.reject(Object.assign(fail('Only a nonempty, complete model catalog may remove saved IDs.'), { code: 'PROVIDER_CATALOG_INVALID' }));
    const listed = new Set(listedModelIds);
    return this.mutate(async () => {
      await this.init();
      const previous = this.assertSaveAllowed({ id }, { expectedUpdatedAt, signal });
      if (!previous) throw Object.assign(fail('Provider not found.'), { code: 'PROVIDER_NOT_FOUND' });
      const kept = previous.models.filter(model => listed.has(model.id));
      const removed = previous.models.filter(model => !listed.has(model.id)).map(model => model.id);
      if (!removed.length) return { removed: [], provider: this.public(previous) };
      if (signal?.aborted) throw Object.assign(new Error('Model catalog reconciliation cancelled.'), { name: 'AbortError', code: 'ABORT_ERR' });
      const updatedAt = new Date(Math.max(Date.now(), Date.parse(previous.updatedAt) + 1)).toISOString();
      const next = { ...previous, models: kept, updatedAt };
      const original = this.originalEntries.get(previous);
      if (original) this.originalEntries.set(next, { ...original, models: kept, updatedAt });
      const removedRoutes = new Set(removed.map(model => id + '::' + model));
      const defaults = {};
      if (removedRoutes.has(this.defaultModel)) defaults.defaultModel = null;
      if (removedRoutes.has(this.automaticDefaultModel)) defaults.automaticDefaultModel = null;
      if (removedRoutes.has(this.localDefaultModel)) {
        defaults.localDefaultModel = null;
        defaults.localDefaultInitialized = true;
      }
      this.configs.set(id, next);
      try { await this.persist(defaults); }
      catch (cause) { this.configs.set(id, previous); throw cause; }
      Object.assign(this, defaults);
      return { removed, provider: this.public(next) };
    });
  }
  remove(id) { return this.mutate(async () => { const previousConfigs = [...this.configs], key = this.keys.get(id), headers = this.headers.get(id); this.configs.delete(id); this.keys.delete(id); this.headers.delete(id); try { await this.persist(); } catch (error) { this.configs.clear(); for (const [providerId, config] of previousConfigs) this.configs.set(providerId, config); if (key) this.keys.set(id, key); if (headers) this.headers.set(id, headers); throw error; } return { removed: true, id }; }); }
  redact(value) {
    let text = String(value ?? 'Provider request failed.');
    for (const secret of this.secrets()) text = text.replaceAll(secret, '[redacted]');
    return text.replace(/Bearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer [redacted]').replace(/(?:sk-(?:ant-)?)[A-Za-z0-9_-]{12,}/g, '[redacted]');
  }
}
