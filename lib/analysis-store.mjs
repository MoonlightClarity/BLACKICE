// Analysis workspaces: an outline of what is known, methods that ask what it
// means, and page-numbered sources. One saved file per workspace, edited by the
// user and the agent through the same operations. Addresses follow Catalyst:
// "O 2.3" (outline), "M 1" (method run), "D 1 P 5" (source page).
import { randomUUID } from 'node:crypto';
import { readFile, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { atomicJSON } from './provider-store.mjs';
import { CATALYST_METHODS } from './catalyst-methods.mjs';
import { readPdfPages } from './pdf-documents.mjs';

const LIMITS = Object.freeze({ title: 500, note: 20000, response: 40000, nodes: 3000, methods: 200, sources: 40, pages: 500, sourceChars: 4_000_000, pageChars: 3000 });
const fail = (message, code = 'ANALYSIS_INVALID', status = 400) => Object.assign(new Error(message), { code, status });
const validId = id => typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id);

function text(value, label, max, required = false) {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string') throw fail(label + ' must be text.');
  if (required && !value.trim()) throw fail(label + ' is empty.');
  if (value.length > max) throw fail(`${label} is limited to ${max} characters. Split it into child items.`);
  return value;
}

export function outlineRows(nodes, prefix = '', depth = 0, rows = []) {
  nodes.forEach((node, index) => {
    const number = prefix ? prefix + '.' + (index + 1) : String(index + 1);
    rows.push({ node, siblings: nodes, index, depth, address: 'O ' + number });
    outlineRows(node.children, number, depth + 1, rows);
  });
  return rows;
}

function findNode(workspace, address) {
  const wanted = /^\s*(?:O\s*)?(\d+(?:\.\d+)*)\s*$/i.exec(String(address ?? ''));
  const rows = outlineRows(workspace.outline);
  let row = wanted && rows.find(item => item.address === 'O ' + wanted[1]);
  // An item's exact title is accepted when it names only one item.
  if (!row && !wanted && typeof address === 'string' && address.trim()) {
    const named = rows.filter(item => item.node.title.trim().toLowerCase() === address.trim().toLowerCase());
    if (named.length === 1) row = named[0];
  }
  if (!row) throw fail(`There is no outline item "${address}". Use an address such as O 2.1, or an item's exact title if no other item has it. Read the workspace for current addresses; they change when items move.`, 'ANALYSIS_ADDRESS', 404);
  return row;
}

function findNumbered(list, address, letter, label) {
  const wanted = new RegExp(`^\\s*(?:${letter}\\s*)?(\\d+)\\s*$`, 'i').exec(String(address ?? ''));
  const item = wanted && list[Number(wanted[1]) - 1];
  if (!item) throw fail(`There is no ${label} ${address ?? '(none given)'}. Give it as "${letter} 1", "${letter} 2" and so on.${list.length ? ' Current: ' + list.map((entry, index) => `${letter} ${index + 1} ${entry.name}`).join('; ') + '.' : ''}`, 'ANALYSIS_ADDRESS', 404);
  return { item, index: Number(wanted[1]) - 1 };
}

const place = (list, position, item) => {
  const at = Number.isInteger(position) && position >= 1 ? Math.min(position - 1, list.length) : list.length;
  list.splice(at, 0, item);
};

export function searchMethods(query = '', limit = 20) {
  const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  const scored = [];
  for (const method of CATALYST_METHODS) {
    const name = method.name.toLowerCase(), all = name + ' ' + method.description.toLowerCase() + ' ' + method.taskType + ' ' + (method.catalog?.family || '') + ' ' + (method.catalog?.cluster || '');
    const score = words.reduce((sum, word) => sum + (name.includes(word) ? 3 : all.toLowerCase().includes(word) ? 1 : 0), 0);
    if (!words.length || score) scored.push({ score, method });
  }
  scored.sort((a, b) => b.score - a.score || a.method.name.localeCompare(b.method.name));
  return { total: scored.length, methods: scored.slice(0, limit).map(({ method }) => ({ id: method.id, name: method.name, description: method.description, steps: method.steps.length })) };
}

function splitPages(value) {
  const pages = [];
  for (const part of value.replace(/\r\n?/g, '\n').split('\f')) {
    let rest = part.trim();
    while (rest.length > LIMITS.pageChars) {
      let cut = rest.lastIndexOf('\n', LIMITS.pageChars);
      if (cut < LIMITS.pageChars / 2) cut = LIMITS.pageChars;
      pages.push(rest.slice(0, cut).trim()); rest = rest.slice(cut).trim();
    }
    if (rest) pages.push(rest);
  }
  return pages;
}

const operations = {
  rename(workspace, value) { workspace.title = text(value.title, 'Title', 200, true).trim(); },
  settings(workspace, value) { if (typeof value.picture !== 'boolean') throw fail('Picture must be on or off.'); workspace.picture = value.picture; },
  add(workspace, value) {
    const items = Array.isArray(value.items) ? value.items : [value];
    const parent = value.under ? findNode(workspace, value.under).node : null;
    const list = parent ? parent.children : workspace.outline;
    const made = items.map(item => ({ id: randomUUID(), title: text(item.title, 'Item title', LIMITS.title, true).trim(), note: text(item.note, 'Note', LIMITS.note), children: [] }));
    if (outlineRows(workspace.outline).length + made.length > LIMITS.nodes) throw fail('This outline is full. Start another workspace.');
    made.forEach((node, index) => place(list, value.position === undefined ? undefined : value.position + index, node));
    return { added: outlineRows(workspace.outline).filter(row => made.includes(row.node)).map(row => row.address) };
  },
  edit(workspace, value) {
    const { node } = findNode(workspace, value.address);
    if (value.title !== undefined) node.title = text(value.title, 'Item title', LIMITS.title, true).trim();
    if (value.note !== undefined) node.note = text(value.note, 'Note', LIMITS.note);
  },
  move(workspace, value) {
    const row = findNode(workspace, value.address);
    const target = value.under ? findNode(workspace, value.under).node : null;
    if (target && (target === row.node || outlineRows(row.node.children).some(item => item.node === target))) throw fail('An item cannot move inside itself.');
    row.siblings.splice(row.index, 1);
    place(target ? target.children : workspace.outline, value.position, row.node);
    return { address: outlineRows(workspace.outline).find(item => item.node === row.node).address };
  },
  remove(workspace, value) { const row = findNode(workspace, value.address); row.siblings.splice(row.index, 1); },
  method_add(workspace, value) {
    if (workspace.methods.length >= LIMITS.methods) throw fail('This workspace has the maximum number of methods.');
    let name, steps, methodId = null;
    if (value.methodId) {
      const method = CATALYST_METHODS.find(item => item.id === value.methodId);
      if (!method) throw fail('That method ID is not in the catalog. Search the catalog first.', 'ANALYSIS_METHOD', 404);
      methodId = method.id; name = method.name;
      // The catalog's generic project wording is dropped: a step is a question to answer here.
      steps = method.steps.map(step => ({ title: step.title, instructions: step.instructions.split('\n\n')[1] || step.instructions, response: '' }));
    } else {
      name = text(value.title, 'Method name', 160, true).trim();
      if (!Array.isArray(value.steps) || !value.steps.length || value.steps.length > 30) throw fail('A custom method needs 1 to 30 step titles.');
      steps = value.steps.map(title => ({ title: text(title, 'Step title', LIMITS.title, true), instructions: '', response: '' }));
    }
    const about = value.under ? findNode(workspace, value.under).node.id : null;
    workspace.methods.push({ id: randomUUID(), methodId, name, about, steps });
    return { method: 'M ' + workspace.methods.length, steps: steps.map((step, index) => ({ step: index + 1, title: step.title, instructions: step.instructions })) };
  },
  method_respond(workspace, value) {
    const { item } = findNumbered(workspace.methods, value.method, 'M', 'method');
    const step = item.steps[Number(value.step) - 1];
    if (!step) throw fail(`${item.name} has steps 1 to ${item.steps.length}.`, 'ANALYSIS_ADDRESS', 404);
    step.response = text(value.note, 'Response', LIMITS.response);
  },
  method_remove(workspace, value) { workspace.methods.splice(findNumbered(workspace.methods, value.method, 'M', 'method').index, 1); },
  source_remove(workspace, value) { workspace.sources.splice(findNumbered(workspace.sources, value.source, 'D', 'source').index, 1); },
};

export function presentAnalysis(workspace) {
  const rows = outlineRows(workspace.outline);
  return {
    id: workspace.id, title: workspace.title, revision: workspace.revision, picture: workspace.picture, updatedAt: workspace.updatedAt,
    outline: rows.map(row => ({ address: row.address, depth: row.depth, title: row.node.title, note: row.node.note, children: row.node.children.length })),
    methods: workspace.methods.map((run, index) => ({ method: 'M ' + (index + 1), name: run.name, about: rows.find(row => row.node.id === run.about)?.address || null,
      steps: run.steps.map((step, at) => ({ step: at + 1, title: step.title, instructions: step.instructions, response: step.response })) })),
    sources: workspace.sources.map((source, index) => ({ source: 'D ' + (index + 1), name: source.name, pages: source.pages.length })),
  };
}

export class AnalysisStore {
  constructor({ dataDir, onChange, readPdf = readPdfPages }) {
    this.directory = path.join(dataDir, 'analysis'); this.onChange = onChange; this.readPdf = readPdf; this.queue = Promise.resolve();
  }
  file(id) { if (!validId(id)) throw fail('Choose an analysis workspace.', 'ANALYSIS_NOT_FOUND', 404); return path.join(this.directory, id + '.json'); }
  async load(id) {
    try { return JSON.parse(await readFile(this.file(id), 'utf8')); }
    catch (cause) { if (cause.code === 'ENOENT') throw fail('That analysis workspace was not found.', 'ANALYSIS_NOT_FOUND', 404); throw cause; }
  }
  async list() {
    let names = [];
    try { names = await readdir(this.directory); } catch (cause) { if (cause.code !== 'ENOENT') throw cause; }
    const found = [];
    for (const name of names) {
      if (!/^[0-9a-f-]{36}\.json$/.test(name)) continue;
      const workspace = await this.load(name.slice(0, -5)).catch(() => null);
      if (workspace) found.push({ id: workspace.id, title: workspace.title, updatedAt: workspace.updatedAt, owner: workspace.owner ?? null, items: outlineRows(workspace.outline).length, methods: workspace.methods.length, sources: workspace.sources.length });
    }
    return found.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  async get(id) { return presentAnalysis(await this.load(id)); }

  /** A copy to keep or hand on: readable Markdown, or everything including source text. */
  async export(id, format = 'markdown') {
    const workspace = await this.load(id), view = presentAnalysis(workspace);
    const name = (view.title.replace(/[^A-Za-z0-9 _-]+/g, '').trim().replace(/\s+/g, '-').slice(0, 80) || 'analysis');
    if (format === 'json') return { name: name + '.json', body: JSON.stringify(workspace, null, 2) };
    const lines = ['# ' + view.title, '', '## Outline', ''];
    for (const row of view.outline) {
      const indent = '  '.repeat(row.depth);
      lines.push(indent + '- **' + row.address.slice(2) + ' ' + row.title + '**');
      if (row.note) lines.push(...row.note.split('\n').map(line => indent + '  ' + line));
    }
    if (view.methods.length) lines.push('', '## Methods');
    for (const run of view.methods) {
      lines.push('', '### ' + run.method + ' ' + run.name + (run.about ? ' (about ' + run.about + ')' : ''));
      for (const step of run.steps) lines.push('', '**' + step.step + '. ' + step.title + '**', '', step.response || '_Not answered._');
    }
    if (workspace.sources.length) lines.push('', '## Sources', '', ...workspace.sources.map((source, index) => '- D ' + (index + 1) + ' ' + source.name + ' (' + source.pages.length + ' p.)'));
    return { name: name + '.md', body: lines.join('\n') + '\n' };
  }
  serial(work) { const next = this.queue.then(work); this.queue = next.catch(() => {}); return next; }
  async save(workspace) {
    workspace.revision += 1; workspace.updatedAt = new Date().toISOString();
    await atomicJSON(this.file(workspace.id), workspace);
    this.onChange?.({ type: 'analysis.updated', id: workspace.id, revision: workspace.revision });
  }
  create(title, { owner } = {}) {
    return this.serial(async () => {
      const workspace = { id: randomUUID(), title: text(title || 'Untitled analysis', 'Title', 200, true).trim(), revision: 0, picture: true, ...(owner ? { owner } : {}), outline: [], methods: [], sources: [] };
      await this.save(workspace);
      return presentAnalysis(workspace);
    });
  }
  /** Start from what is already there without touching it. */
  copy(id, { title, owner } = {}) {
    return this.serial(async () => {
      const from = await this.load(id);
      const workspace = { ...structuredClone(from), id: randomUUID(), title: text(title || 'Copy of ' + from.title, 'Title', 200, true).trim().slice(0, 200), revision: 0, ...(owner ? { owner } : {}) };
      if (!owner) delete workspace.owner;
      await this.save(workspace);
      return presentAnalysis(workspace);
    });
  }
  /** A file made by export (JSON), brought back in as a new workspace. */
  import(value, { owner } = {}) {
    return this.serial(async () => {
      let given = value;
      if (typeof given === 'string') { try { given = JSON.parse(given); } catch { throw fail('That file is not an analysis export.'); } }
      const sound = given && typeof given === 'object' && typeof given.title === 'string' && ['outline', 'methods', 'sources'].every(key => Array.isArray(given[key]));
      if (!sound) throw fail('That file is not an analysis export.');
      const workspace = { ...structuredClone(given), id: randomUUID(), revision: 0, picture: given.picture !== false };
      delete workspace.owner;
      if (owner) workspace.owner = owner;
      try { presentAnalysis(workspace); } catch { throw fail('That file is not an analysis export.'); }
      await this.save(workspace);
      return presentAnalysis(workspace);
    });
  }
  checkpointFile(id) { this.file(id); return path.join(this.directory, id + '.checkpoints.json'); }
  async readCheckpoints(id) {
    try { return JSON.parse(await readFile(this.checkpointFile(id), 'utf8')); }
    catch (cause) { if (cause.code === 'ENOENT') return { next: 1, entries: [] }; throw cause; }
  }
  async checkpoints(id) {
    await this.load(id);
    return (await this.readCheckpoints(id)).entries.map(entry => ({ checkpoint: entry.n, label: entry.label, at: entry.at, revision: entry.snapshot.revision, items: outlineRows(entry.snapshot.outline).length, methods: entry.snapshot.methods.length, sources: entry.snapshot.sources.length }));
  }
  /** A saved state that can be returned to; the newest ten are kept. */
  checkpoint(id, label) {
    return this.serial(async () => {
      const workspace = await this.load(id), saved = await this.readCheckpoints(id);
      const entry = { n: saved.next, label: text(label || 'Checkpoint ' + saved.next, 'Label', 200, true).trim(), at: new Date().toISOString(), snapshot: workspace };
      saved.next += 1; saved.entries.push(entry); saved.entries = saved.entries.slice(-10);
      await atomicJSON(this.checkpointFile(id), saved);
      return { checkpoint: entry.n, label: entry.label, revision: workspace.revision };
    });
  }
  /** Returns to a saved state, after saving the present one so the way back is not lost. */
  restore(id, number) {
    return this.serial(async () => {
      const current = await this.load(id), saved = await this.readCheckpoints(id);
      const entry = saved.entries.find(item => item.n === Number(number));
      if (!entry) throw fail('No checkpoint ' + number + '. Available: ' + (saved.entries.map(item => item.n + ' ' + item.label).join('; ') || 'none') + '.', 'ANALYSIS_CHECKPOINT', 404);
      saved.entries.push({ n: saved.next, label: 'Before returning to ' + entry.n, at: new Date().toISOString(), snapshot: current });
      saved.next += 1; saved.entries = saved.entries.slice(-10);
      await atomicJSON(this.checkpointFile(id), saved);
      const workspace = { ...structuredClone(entry.snapshot), id, revision: current.revision, ...(current.owner ? { owner: current.owner } : {}) };
      if (!current.owner) delete workspace.owner;
      await this.save(workspace);
      return presentAnalysis(workspace);
    });
  }
  delete(id) { return this.serial(async () => { await this.load(id); await rm(this.file(id), { force: true }); await rm(this.checkpointFile(id), { force: true }); this.onChange?.({ type: 'analysis.updated', id, removed: true }); return { deleted: id }; }); }
  apply(id, value) {
    return this.serial(async () => {
      const operation = Object.hasOwn(operations, value?.op) && operations[value.op];
      if (!operation) throw fail('Choose a supported analysis operation.');
      const workspace = await this.load(id);
      const result = operation(workspace, value) || {};
      await this.save(workspace);
      return { ...result, revision: workspace.revision };
    });
  }
  async addSource(id, { name, content, pdf }) {
    const label = text(name, 'Source name', 200, true).trim();
    let pages;
    if (pdf) {
      pages = []; let startPage = 1, startChar = 0, total = 1, size = 0;
      let current = '';
      while (startPage !== null) {
        const read = await this.readPdf(pdf, { startPage, startChar, pageCount: 1 });
        total = read.totalPages;
        if (total > LIMITS.pages) throw fail(`Sources are limited to ${LIMITS.pages} pages. This PDF has ${total}.`);
        const part = read.pages[0]?.text || ''; current += part; size += part.length;
        if (size > LIMITS.sourceChars) throw fail('This source has too much text for one workspace. Split it.');
        if (read.nextPage !== startPage) { pages.push(current); current = ''; }
        startPage = read.nextPage; startChar = read.nextChar || 0;
      }
      if (!pages.some(page => page.trim())) throw fail('This PDF has no selectable text, so there is nothing to read.');
    } else {
      pages = splitPages(text(content, 'Source text', LIMITS.sourceChars, true));
      if (!pages.length || pages.length > LIMITS.pages) throw fail(`A source needs 1 to ${LIMITS.pages} pages of text.`);
    }
    return this.serial(async () => {
      const workspace = await this.load(id);
      if (workspace.sources.length >= LIMITS.sources) throw fail('This workspace has the maximum number of sources.');
      workspace.sources.push({ id: randomUUID(), name: label, pages });
      await this.save(workspace);
      return { source: 'D ' + workspace.sources.length, pages: pages.length, revision: workspace.revision };
    });
  }
  async readSource(id, source, page = 1) {
    const { item, index } = findNumbered((await this.load(id)).sources, source, 'D', 'source');
    const value = item.pages[page - 1];
    if (value === undefined) throw fail(`${item.name} has pages 1 to ${item.pages.length}.`, 'ANALYSIS_ADDRESS', 404);
    return { source: 'D ' + (index + 1), name: item.name, page, pages: item.pages.length, text: value };
  }
  async searchSources(id, query) {
    const needle = text(query, 'Search text', 200, true).toLowerCase(), matches = [];
    (await this.load(id)).sources.forEach((source, index) => source.pages.forEach((page, at) => {
      const found = page.toLowerCase().indexOf(needle);
      if (found >= 0 && matches.length < 40) matches.push({ address: `D ${index + 1} P ${at + 1}`, excerpt: page.slice(Math.max(0, found - 160), found + needle.length + 160) });
    }));
    return { matches };
  }
}
