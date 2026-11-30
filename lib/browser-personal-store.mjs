import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const ENGINES = new Set(['google', 'bing', 'duckduckgo']);
const defaults = () => ({ bookmarks: [], preferences: { searchEngine: 'google' } });
const fail = (message, code = 'BROWSER_PERSONAL_INVALID', cause) => Object.assign(new Error(message, cause ? { cause } : undefined), { code });
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const clone = value => structuredClone(value);

function webURL(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 16384) return null;
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    url.username = ''; url.password = '';
    return url.href;
  } catch { return null; }
}
function title(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value !== 'string' || value.length > 4096) throw fail('Use a page title of at most 4096 characters.');
  return value.trim() || fallback;
}
function id(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(value)) throw fail('Choose a saved bookmark.');
  return value;
}
function preferences(value) {
  if (!plain(value) || Object.keys(value).some(key => !['searchEngine', 'extensionActionsVisible'].includes(key))
      || !ENGINES.has(value.searchEngine)) throw fail('Choose Google, Bing, or DuckDuckGo as the search engine.');
  const hasVisibility = Object.hasOwn(value, 'extensionActionsVisible');
  if (hasVisibility && typeof value.extensionActionsVisible !== 'boolean') throw fail('Choose whether add-on controls are shown.');
  return { searchEngine: value.searchEngine, ...(hasVisibility ? { extensionActionsVisible: value.extensionActionsVisible } : {}) };
}
function readState(value) {
  if (!plain(value) || value.version !== 1 || !Array.isArray(value.bookmarks)
      || Object.keys(value).some(key => !['version', 'bookmarks', 'preferences'].includes(key))) throw fail('The saved browser bookmarks are malformed.');
  const state = { bookmarks: [], preferences: preferences(value.preferences) }, ids = new Set(), urls = new Set();
  for (const item of value.bookmarks) {
    if (!plain(item) || Object.keys(item).some(key => !['id', 'url', 'title', 'createdAt'].includes(key))
        || !webURL(item.url) || item.url !== webURL(item.url) || typeof item.title !== 'string' || item.title.length > 4096
        || typeof item.createdAt !== 'string' || !Number.isFinite(Date.parse(item.createdAt))
        || new Date(item.createdAt).toISOString() !== item.createdAt || ids.has(id(item.id)) || urls.has(item.url))
      throw fail('A saved bookmark is malformed.');
    ids.add(item.id); urls.add(item.url); state.bookmarks.push(clone(item));
  }
  return state;
}

/** Durable bookmarks and personal browser preferences. */
export class PersonalBrowserStore {
  #state = defaults();
  #ready = false;
  #initializing = null;
  #tail = Promise.resolve();

  constructor({ filePath, now = Date.now } = {}) {
    if (typeof filePath !== 'string' || !filePath || typeof now !== 'function') throw fail('A browser bookmarks file and clock are required.');
    this.filePath = filePath; this.now = now;
  }
  async init() {
    if (this.#ready) return this;
    if (this.#initializing) return this.#initializing;
    this.#initializing = (async () => {
      let text;
      try { text = await fs.readFile(this.filePath, 'utf8'); }
      catch (cause) {
        if (cause.code !== 'ENOENT') throw fail('Browser bookmarks could not be read. The existing file was preserved.', 'BROWSER_PERSONAL_STORAGE', cause);
      }
      if (text !== undefined) {
        try { this.#state = readState(JSON.parse(text)); }
        catch (cause) { throw fail('Browser bookmarks are damaged or have an unsupported format. The existing file was preserved.', 'BROWSER_PERSONAL_STORAGE', cause); }
      }
      this.#ready = true;
      return this;
    })();
    try { return await this.#initializing; }
    finally { this.#initializing = null; }
  }
  #assertReady() {
    if (!this.#ready) throw fail('Browser bookmarks have not loaded.', 'BROWSER_PERSONAL_NOT_READY');
  }
  state() { this.#assertReady(); return clone(this.#state); }
  #timestamp() {
    try { return new Date(this.now()).toISOString(); }
    catch (cause) { throw fail('The browser clock returned an invalid time.', 'BROWSER_PERSONAL_INVALID', cause); }
  }
  async #save(state) {
    const temporary = this.filePath + '.' + process.pid + '.' + randomUUID() + '.tmp';
    let handle;
    try {
      await fs.mkdir(path.dirname(this.filePath), { recursive: true });
      handle = await fs.open(temporary, 'wx');
      await handle.writeFile(JSON.stringify({ version: 1, ...state }) + '\n', 'utf8');
      await handle.sync();
      await handle.close(); handle = null;
      await fs.rename(temporary, this.filePath);
    } catch (cause) {
      if (handle) try { await handle.close(); } catch (closeError) { cause.closeError = closeError; }
      try { await fs.unlink(temporary); } catch (cleanupError) { if (cleanupError.code !== 'ENOENT') cause.cleanupError = cleanupError; }
      throw fail('Browser bookmarks and settings could not be saved. The previous saved data was preserved.', 'BROWSER_PERSONAL_STORAGE', cause);
    }
  }
  #change(operation) {
    this.#assertReady();
    const task = this.#tail.then(async () => {
      const next = clone(this.#state), result = operation(next);
      await this.#save(next);
      this.#state = next;
      return clone(result === undefined ? next : result);
    });
    // Later saves remain available after a failed write. Each caller receives
    // its own rejection, and memory changes only after its save succeeds.
    this.#tail = task.catch(() => undefined);
    return task;
  }
  async addBookmark(input) {
    if (!plain(input)) throw fail('Provide a bookmark URL and title.');
    const url = webURL(input.url);
    if (!url) throw fail('Bookmarks require an HTTP or HTTPS page.');
    const label = title(input.title, url);
    return this.#change(state => {
      const existing = state.bookmarks.find(item => item.url === url);
      if (existing) { existing.title = label; return existing; }
      const entry = { id: randomUUID(), url, title: label, createdAt: this.#timestamp() };
      state.bookmarks.push(entry); return entry;
    });
  }
  async removeBookmark(itemId) {
    id(itemId);
    return this.#change(state => { state.bookmarks = state.bookmarks.filter(item => item.id !== itemId); });
  }
  async updatePreferences(patch) {
    if (!plain(patch) || Object.keys(patch).some(key => !['searchEngine', 'extensionActionsVisible'].includes(key))) throw fail('Unsupported browser preference.');
    const copied = clone(patch);
    return this.#change(state => { state.preferences = preferences({ ...state.preferences, ...copied }); });
  }
}
