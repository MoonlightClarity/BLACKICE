import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { atomicJSON } from './provider-store.mjs';
import { savedGoogleModel, GOOGLE_ACCOUNT, googleAccountCatalog, googlePickerRows, runGoogleAgent, compactGoogleAccount } from './google-account-chat.mjs';
import { MINIMAX_ACCOUNT, miniMaxCatalog, miniMaxPickerRows, miniMaxThread, runMiniMaxAgent } from './minimax-account.mjs';
import { CLAUDE_ACCOUNT, claudeCodeCatalog, claudeCodePickerRows, claudeCodeThread, runClaudeCodeAgent } from './claude-code-account.mjs';

const accounts = new Map([
  [GOOGLE_ACCOUNT, {name:'Google Antigravity', discover:googleAccountCatalog, picker:googlePickerRows, run:runGoogleAgent, compact:compactGoogleAccount}],
  [MINIMAX_ACCOUNT, {name:'MiniMax Code', discover:miniMaxCatalog, picker:miniMaxPickerRows, run:runMiniMaxAgent}],
  [CLAUDE_ACCOUNT, {name:'Claude Code', discover:claudeCodeCatalog, picker:claudeCodePickerRows, run:runClaudeCodeAgent}]
]);

export function nativeThreadModel(id) {
  const miniMax = miniMaxThread(id);
  if (miniMax) return MINIMAX_ACCOUNT + '::' + miniMax.model;
  const claude = claudeCodeThread(id);
  return claude ? CLAUDE_ACCOUNT + '::' + claude.model : savedGoogleModel(id);
}

async function readFlag(file) {
  try { return JSON.parse(await readFile(file, 'utf8')) === true; }
  catch (cause) { if (cause.code === 'ENOENT') return false; throw cause; }
}

export class NativeAccounts {
  constructor(runtime, routes = accounts) {
    this.runtime = runtime;
    this.routes = routes;
    this.catalogs = new Map();
    this.refreshes = new Map();
    this.fullPermissions = false;
    this.permissionWrite = Promise.resolve();
  }
  route(id) {
    const route = this.routes.get(id);
    return route && !this.runtime.store.get(id) ? route : undefined;
  }
  sameModel(first, second) {
    if (first === second) return true;
    const id = first?.split('::', 1)[0];
    const route = this.route(id), catalog = this.catalogs.get(id);
    if (!route || !catalog || !second?.startsWith(id + '::')) return false;
    return route.picker(catalog).some(row => {
      const matches = value => row.id === value || row.reasoningAliases?.some(alias => alias.id === value);
      return matches(first) && matches(second);
    });
  }
  async init() {
    this.fullPermissions = await readFlag(path.join(this.runtime.dataDir, 'minimax-account-permissions.json'));
    const selected = this.runtime.store.defaultModel || this.runtime.store.automaticDefaultModel;
    for (const id of this.routes.keys()) {
      if (this.route(id) && await readFlag(path.join(this.runtime.dataDir, id + '-enabled.json'))) {
        const warm = this.refresh(id).catch(cause => this.runtime.emit('warning', cause.message));
        if (selected?.startsWith(id + '::')) await warm;
      }
    }
  }
  async refresh(id) {
    const route = this.route(id);
    if (!route) throw Error('A saved API connection already owns this account ID.');
    const pending = this.refreshes.get(id);
    if (pending) return pending;
    const work = this.runtime.trackConfiguration(async () => {
      try {
        const catalog = await route.discover();
        const unavailable = catalog?.unavailableModels ?? [];
        if (catalog?.source !== route.name || !Array.isArray(catalog.models) || !Array.isArray(unavailable)
          || !unavailable.every(row => typeof row?.id === 'string' && row.id.trim() && typeof row.reason === 'string' && row.reason.trim())
          || (!catalog.models.length && !unavailable.length)) {
          throw Error('Install and sign in to the ' + route.name + ' CLI to load its account models.');
        }
        await atomicJSON(path.join(this.runtime.dataDir, id + '-enabled.json'), true);
        this.catalogs.set(id, catalog);
        return { ...catalog, models: this.displayModels(id, catalog, route.picker(catalog)) };
      } catch (cause) {
        this.catalogs.delete(id);
        throw cause;
      } finally { this.runtime.emit('status', this.runtime.status()); }
    });
    this.refreshes.set(id, work);
    try { return await work; } finally { this.refreshes.delete(id); }
  }
  setMiniMaxPermissions(fullPermissions) {
    if (typeof fullPermissions !== 'boolean') throw Object.assign(Error('fullPermissions must be a boolean.'), {status:400});
    const previous = this.permissionWrite;
    const work = this.runtime.trackConfiguration(() => previous.catch(() => {}).then(async () => {
      await atomicJSON(path.join(this.runtime.dataDir, 'minimax-account-permissions.json'), fullPermissions);
      this.fullPermissions = fullPermissions;
      this.runtime.emit('status', this.runtime.status());
      return {fullPermissions};
    }));
    this.permissionWrite = work;
    return work;
  }
  displayModels(id, catalog, rows) {
    if (!rows.some(row => row.reasoningAliases?.length)) return catalog.models;
    return rows.map(row => ({ id: row.id.slice(id.length + 2), name: row.displayName }));
  }
  async compact(threadId, options = {}) {
    const native = nativeThreadModel(threadId);
    const accountId = native?.split('::', 1)[0];
    const route = accountId && this.route(accountId);
    if (typeof route?.compact === 'function') {
      return route.compact({ ...options, threadId }, { catalog: this.catalogs.get(accountId) });
    }
    return { compacted: false, threadId, reason: 'The native account CLI manages its own conversation context.' };
  }
  status() {
    const models = [], providers = [];
    for (const [id, catalog] of this.catalogs) {
      const route = this.route(id);
      if (!route) continue;
      const rows = route.picker(catalog);
      const unavailable = catalog.unavailableModels;
      if (!rows.length && !unavailable?.length) continue;
      models.push(...rows);
      providers.push({id, name:route.name, type:'subscription-cli', installed:true, available:rows.length > 0,
        models:this.displayModels(id, catalog, rows), ...(unavailable?.length ? {unavailableModels:unavailable} : {})});
    }
    return {models, providers};
  }
}
