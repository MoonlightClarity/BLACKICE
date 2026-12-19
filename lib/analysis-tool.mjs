// The agent's side of the Analysis tab. The tool is attached to a chat whose Analysis setting
// is on, and the model chooses it from its description; the working routine arrives only
// once a workspace is actually opened.
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { searchMethods } from './analysis-store.mjs';
import { readReleaseSkill } from './release-skills.mjs';
import { analysisPicture } from './analysis-picture.mjs';
import { attachmentReferenceMatches } from './attachment-reference.mjs';

// How to work recursively in the workspace is a skill the user can read and edit.
export const ANALYSIS_SKILL = 'builtin-analysis-workspace';
const shipped = async () => readReleaseSkill(ANALYSIS_SKILL).content;

// Said when a method run is complete, which is where a single pass would otherwise move on.
const AFTER_METHOD = 'This run is complete. Write what it changed into the outline (split, move, rewrite or lower confidence). Writing it may show something new: go back to whatever earlier item, answer or method it puts in doubt, and revise it.';

export const ANALYSIS_ACTIVE_DIRECTIVE = [
  '## Analysis Workspace (Chat mode: ON)',
  'The user explicitly enabled the Analysis workspace (`relay_analysis`) for this chat.',
  'Whenever the request compares people, options, or positions, asks which is better, more likely, or true, weighs evidence or competing explanations, investigates an open question, or studies documents, you MUST use `relay_analysis` proactively BEFORE writing your final reply—do not wait for the user to mention the Analysis tab.',
  'Skip `relay_analysis` only for a trivial single-fact lookup with nothing to decompose or weigh.',
  'Start immediately:',
  '1. Call `relay_analysis` with `{"action":"create","title":"<short title>"}` for a new question (or `{"action":"open"}` to continue this chat\'s existing analysis). Creating or opening returns the full working routine.',
  '2. Decompose the question into claims, criteria, evidence, and assumptions (`action:"add"`), test load-bearing items with methods (`action:"method_add"` with `under` and your own `steps`, then `action:"method_respond"`), and update the outline as your judgment changes.',
  '3. Then write your final answer in Chat grounded in the completed Analysis workspace.',
].join('\n');

export const ANALYSIS_TOOL = {
  type: 'function', name: 'relay_analysis',
  description: 'Build the analysis the user sees live in BLACKICE\'s Analysis tab whenever a request compares people, options or positions, asks which is better, more likely or true, weighs evidence or competing explanations, investigates an open question, or studies documents: an outline of claims and evidence, methods that test them, and page-cited sources. Skip it only when the answer is one fact or lookup with nothing to weigh. Each analysis belongs to the chat that created it, and there is no default to fall back on: start with create for a new question, copy to build on an existing analysis without changing it, or open with a workspace to continue one you were pointed to. checkpoint saves a state to return to; restore goes back to it. Addresses: "O 2.3" outline item, "M 1" method run, "D 1" source; they shift when items move, so use the latest. Work in loops, not phases: write part of the outline, run one method against the item it bears on (method_add with under), write what it changed back into the outline, and let that decide the next test.',
  inputSchema: { type: 'object', additionalProperties: false, required: ['action'], properties: {
    action: { type: 'string', enum: ['open', 'create', 'add', 'edit', 'move', 'remove', 'methods', 'method_add', 'method_respond', 'method_remove', 'method_rename', 'method_step_edit', 'method_step_add', 'method_step_remove', 'method_library', 'method_save', 'rename', 'add_source', 'read_source', 'search_sources', 'picture', 'copy', 'checkpoint', 'checkpoints', 'restore', 'facet', 'link', 'unlink', 'ground', 'unground'] },
    workspace: { type: 'string', description: 'Workspace ID or title. Omit it to use the analysis this chat created. If this chat has none, the call is refused and lists what exists.' },
    role: { type: 'string', enum: ['claim', 'assumption', 'hypothesis', 'question', 'evidence', 'entity', 'event', ''], description: 'facet: what the item is. Empty clears it.' },
    confidence: { type: 'string', enum: ['low', 'medium', 'high', ''], description: 'facet: how sure you are of this item. Empty clears it.' },
    tags: { type: 'array', items: { type: 'string' }, description: 'facet: replaces the item\'s tags (up to 8 short words).' },
    to: { type: 'string', description: 'link and unlink: the other outline item. The item is address.' },
    relation: { type: 'string', enum: ['supports', 'contradicts', 'qualifies', 'depends-on', 'derived-from', 'about', 'precedes', 'related-to'], description: 'link: how address bears on to. unlink: limit to this relation.' },
    label: { type: 'string', description: 'checkpoint: what this state is. link: a few words on why.' },
    diagnostic: { type: 'boolean', description: 'link: true when this evidence separates the explanations rather than fitting all of them.' },
    quote: { type: 'string', description: 'ground: the exact words from the source page.' },
    checkpoint: { type: 'integer', minimum: 1, description: 'restore: the checkpoint number from checkpoints.' },
    title: { type: 'string', description: 'create, copy, rename, add, edit, add_source name, or custom method name.' },
    note: { type: 'string', description: 'Outline note, or the response for method_respond.' },
    items: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['title'], properties: { title: { type: 'string' }, note: { type: 'string' } } }, description: 'add several siblings at once.' },
    address: { type: 'string', description: 'Outline item for edit, move, remove, facet, ground and unground; for link and unlink the item the relation starts from. An address such as O 2.1, or an exact title.' },
    under: { type: 'string', description: 'Parent item for add and move (omit for top level), or the item a method is about.' },
    position: { type: 'integer', minimum: 1 },
    path: { type: 'string', description: 'add_source: absolute path of a PDF, text or Markdown file that is not an attachment. Its pages become citable.' },
    attachment: { type: 'string', description: 'add_source: a file the user attached to this chat (its ID or exact name from relay_files list). Use this for the document the user gave you; do not look for a copy on disk.' },
    text: { type: 'string', description: 'add_source: the source text itself, for web pages and other material that is not a file.' },
    query: { type: 'string', description: 'methods or search_sources.' },
    methodId: { type: 'string', description: 'A catalog method to borrow from for method_add. Pass steps (and title) too to adapt it to this task; without steps you get its generic ones.' },
    steps: { type: 'array', items: { type: 'string' }, description: 'Step titles for method_add: each a question to answer about this task. Write your own, or pass them with methodId to adapt a catalog method.' },
    method: { type: 'string', description: 'method_respond, method_remove, method_rename, method_step_edit, method_step_add, method_step_remove and method_save: the run, such as "M 1".' }, step: { type: 'integer', minimum: 1 },
    instructions: { type: 'string', description: 'method_step_edit: the guidance for that step.' },
    source: { type: 'string' }, page: { type: 'integer', minimum: 1 },
    branch: { type: 'string', description: 'picture only this outline branch.' },
  } },
};

const reply = (value, extra = []) => ({ success: true, contentItems: [{ type: 'inputText', text: JSON.stringify(value) }, ...extra] });
const refuse = (message, code) => ({ success: false, code, contentItems: [{ type: 'inputText', text: message }] });

export function createAnalysisToolHandler({ store, renderPicture, canWrite = true, signal, guide = shipped, taskId, attachments, attachmentIds = [] }) {
  const guarded = new Set();
  // A deleted skill stays deleted: the workspace still opens without it.
  const routine = () => guide().catch(() => undefined);
  // Nothing is chosen for the model: another task's analysis is never picked up by default.
  const resolve = async wanted => {
    const list = await store.list();
    if (wanted) {
      const byId = list.find(item => item.id === wanted);
      const named = byId ? [byId] : list.filter(item => item.title.toLowerCase() === String(wanted).toLowerCase());
      if (named.length === 1) return named[0].id;
      throw Object.assign(Error((named.length ? 'Several analyses have that title; use the id. ' : 'No analysis matches. ') + describe(list)), { code: 'ANALYSIS_NOT_FOUND' });
    }
    if (!taskId) { if (list.length) return list[0].id; throw Object.assign(Error('There is no analysis yet. Use create.'), { code: 'ANALYSIS_NOT_FOUND' }); }
    const mine = list.find(item => item.owner === taskId);
    if (mine) return mine.id;
    throw Object.assign(Error('This chat has no analysis yet. Use create to start a new one, copy with a workspace to build on an existing one without changing it, or pass workspace to open one you were pointed to. ' + describe(list)), { code: 'ANALYSIS_CHOOSE' });
  };
  const describe = list => list.length ? 'Existing: ' + list.map(item => `${item.title} (${item.id}; ${item.items} items, ${item.methods} methods, ${item.sources} sources; ${item.owner === taskId ? 'this chat' : item.owner ? 'another chat' : 'made in the tab'}; changed ${item.updatedAt.slice(0, 10)})`).join('; ') + '.' : 'None exist yet.';
  return async call => {
    try {
      const input = typeof call.arguments === 'string' ? JSON.parse(call.arguments) : call.arguments || {};
      const { action } = input;
      if (action === 'methods') return reply(searchMethods(input.query));
      if (action === 'method_library') return reply({ methods: await store.library() });
      const writes = !['open', 'read_source', 'search_sources', 'picture', 'checkpoints', 'method_library'].includes(action);
      if (writes && !canWrite) return refuse('This turn is read-only, so the workspace can only be read.', 'ANALYSIS_READ_ONLY');
      if (action === 'create') { const made = await store.create(input.title, { owner: taskId }); return reply({ workspace: made.id, title: made.title, routine: await routine() }); }
      const id = await resolve(input.workspace);
      if (action === 'copy') { const made = await store.copy(id, { title: input.title, owner: taskId }); return reply({ workspace: made.id, title: made.title, copiedFrom: id, items: made.outline.length, routine: await routine() }); }
      if (action === 'checkpoints') return reply({ checkpoints: await store.checkpoints(id) });
      if (action === 'checkpoint') return reply(await store.checkpoint(id, input.label));
      if (action === 'restore') return reply(await store.restore(id, input.checkpoint));
      // A method kept for later is saved with its steps, so it can be used again in any workspace.
      if (action === 'method_save') return reply(await store.saveMethod({ workspace: id, method: input.method, title: input.title }));
      // Editing an analysis this chat did not create first saves its state, so what was there can be returned to.
      if (writes && taskId && !guarded.has(id) && (await store.list()).find(item => item.id === id)?.owner !== taskId) { guarded.add(id); await store.checkpoint(id, 'Before another chat edited it'); }
      if (action === 'open') {
        const view = await store.get(id);
        const untested = view.outline.filter(item => item.depth === 0 && !view.methods.some(run => run.about === item.address || run.about?.startsWith(item.address + '.'))).map(item => item.address);
        return reply({ routine: await routine(), ...view, ...(untested.length ? { untested } : {}) });
      }
      if (action === 'read_source') return reply(await store.readSource(id, input.source, input.page));
      if (action === 'search_sources') return reply(await store.searchSources(id, input.query));
      if (action === 'picture') {
        const view = await store.get(id);
        if (!view.picture) return refuse('The user has switched the picture off for this workspace.', 'ANALYSIS_PICTURE_OFF');
        if (!renderPicture) return refuse('This host cannot draw pictures. Use open for the text view.', 'ANALYSIS_PICTURE_UNAVAILABLE');
        const drawn = analysisPicture(view, { branch: input.branch });
        const rendered = await renderPicture({ svg: drawn.svg, trusted: true, document: { kind: 'analysis' } }, { signal });
        return reply({ workspace: view.title, revision: view.revision }, [{ type: 'inputImage', imageUrl: rendered.imageUrl }]);
      }
      if (action === 'add_source') {
        if (typeof input.attachment === 'string' && input.attachment) {
          // The document the user gave this chat is read where it is stored, never through a copy found on disk.
          if (!attachments) return refuse('No files are attached to this chat.', 'ANALYSIS_NO_ATTACHMENT');
          const entries = await Promise.all(attachmentIds.map(entry => attachments.get(entry)));
          const found = entries.filter(entry => attachmentReferenceMatches(entry, input.attachment));
          if (found.length !== 1) return refuse('That is not one of the files attached to this chat. Attached: ' + (entries.map(entry => `${entry.name} (${entry.id})`).join('; ') || 'none') + '.', 'ANALYSIS_NO_ATTACHMENT');
          const entry = found[0], name = input.title || entry.name;
          if (entry.kind === 'pdf') return reply(await store.addSource(id, { name, pdf: (await attachments.bytes(entry.id)).bytes }));
          if (['text', 'document'].includes(entry.kind)) return reply(await store.addSource(id, { name, content: (await attachments.text(entry.id)).text }));
          return refuse('That attachment is not a PDF or a text document.', 'ANALYSIS_SOURCE_KIND');
        }
        const file = typeof input.path === 'string' && input.path ? input.path : null;
        if (!file) return reply(await store.addSource(id, { name: input.title, content: input.text }));
        if (!path.isAbsolute(file) || !/\.(pdf|txt|md)$/i.test(file)) return refuse('Give the absolute path of a .pdf, .txt or .md file. A file the user attached to this chat is added with attachment, not a path.', 'ANALYSIS_SOURCE_PATH');
        if ((await stat(file)).size > 15 * 1024 * 1024) return refuse('That file is larger than 15 MB.', 'ANALYSIS_SOURCE_PATH');
        const data = await readFile(file), name = input.title || path.basename(file);
        return reply(await store.addSource(id, /\.pdf$/i.test(file) ? { name, pdf: data } : { name, content: data.toString('utf8') }));
      }
      const { action: _, workspace: __, ...value } = input;
      // A method is named by method; its number is also accepted where the model put it in another field.
      if (action.startsWith('method_') && action !== 'method_add' && !value.method) value.method = [input.address, input.methodId, input.title].find(entry => /^\s*M\s*\d+\s*$/i.test(String(entry ?? '')));
      const result = await store.apply(id, { ...value, op: action });
      if (action === 'method_respond') {
        const view = await store.get(id);
        if (view.methods.find(run => run.method === input.method)?.steps.every(step => step.response)) return reply({ ...result, next: AFTER_METHOD });
      }
      return reply(result);
    } catch (cause) {
      return refuse(cause.message, cause.code || 'ANALYSIS_FAILED');
    }
  };
}
