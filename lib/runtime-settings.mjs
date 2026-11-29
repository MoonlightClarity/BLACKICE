import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { normalizeRunTimeout } from './run-timeout.mjs';
import { normalizeContextOptions } from './context.mjs';
import { serviceTierOf } from './service-tier.mjs';
import { CHAT_DEFAULTS, chatDefaultsPatch } from '../public/chat-turn-defaults.mjs';
import { normalizePlanningOntology, DEFAULT_PLANNING_ONTOLOGY } from '../public/planning-module-policy.mjs';

/** Legacy executionGuardrails is retained for old runs and external subagent policy. Per-run Planning Forced does not modify it. */
const DEFAULTS = { codexHistory: 'codex', runTimeoutMs: null, providerIdleTimeoutMs: 300_000, defaultEffort: 'default', defaultServiceTier: 'default', defaultContext: normalizeContextOptions(), subagentsEnabled: true, maxSubagents: 3, connectedGmail: false, executionGuardrails: false, planningOntology: DEFAULT_PLANNING_ONTOLOGY, hiddenModelProviders: [], chatDefaults: CHAT_DEFAULTS };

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
  update(value, { providerVisibility } = {}) {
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
