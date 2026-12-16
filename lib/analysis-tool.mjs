// The agent's side of the Analysis tab. The tool is always offered so the model can choose
// it; the working routine arrives only once a workspace is actually opened.
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { searchMethods } from './analysis-store.mjs';
import { readReleaseSkill } from './release-skills.mjs';
import { analysisPicture } from './analysis-picture.mjs';

// How to work recursively in the workspace is a skill the user can read and edit.
export const ANALYSIS_SKILL = 'builtin-analysis-workspace';
const shipped = async () => readReleaseSkill(ANALYSIS_SKILL).content;

// Said when a method run is complete, which is where a single pass would otherwise move on.
const AFTER_METHOD = 'This run is complete. Before anything else, write what it changed into the outline (split, move, rewrite or lower confidence), then ask which earlier items that now puts in doubt.';

export const ANALYSIS_TOOL = {
  type: 'function', name: 'relay_analysis',
  description: 'Work in an Analysis workspace: a persistent outline, methods and page-numbered sources the user sees live in the Analysis tab. Use it when the work is analysis: assessing evidence, weighing competing explanations, investigating an open question, or studying documents, or when the user mentions that tab. Not for routine tasks or quick answers. Start with create for a new question, or open to continue one. Addresses: "O 2.3" outline item, "M 1" method run, "D 1" source; they shift when items move, so use the latest.',
  inputSchema: { type: 'object', additionalProperties: false, required: ['action'], properties: {
    action: { type: 'string', enum: ['open', 'create', 'add', 'edit', 'move', 'remove', 'methods', 'method_add', 'method_respond', 'method_remove', 'rename', 'add_source', 'read_source', 'search_sources', 'picture'] },
    workspace: { type: 'string', description: 'Workspace ID or title. Omit to use the most recently changed one.' },
    title: { type: 'string', description: 'create, rename, add, edit, add_source name, or custom method name.' },
    note: { type: 'string', description: 'Outline note, or the response for method_respond.' },
    items: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['title'], properties: { title: { type: 'string' }, note: { type: 'string' } } }, description: 'add several siblings at once.' },
    address: { type: 'string', description: 'Outline item for edit, move or remove.' },
    under: { type: 'string', description: 'Parent item for add and move (omit for top level), or the item a method is about.' },
    position: { type: 'integer', minimum: 1 },
    path: { type: 'string', description: 'add_source: absolute path of a PDF, text or Markdown file. Its pages become citable.' },
    text: { type: 'string', description: 'add_source: the source text itself, for web pages and other material that is not a file.' },
    query: { type: 'string', description: 'methods or search_sources.' },
    methodId: { type: 'string', description: 'Catalog method for method_add.' },
    steps: { type: 'array', items: { type: 'string' }, description: 'Step titles for a custom method.' },
    method: { type: 'string' }, step: { type: 'integer', minimum: 1 },
    source: { type: 'string' }, page: { type: 'integer', minimum: 1 },
    branch: { type: 'string', description: 'picture only this outline branch.' },
  } },
};

const reply = (value, extra = []) => ({ success: true, contentItems: [{ type: 'inputText', text: JSON.stringify(value) }, ...extra] });
const refuse = (message, code) => ({ success: false, code, contentItems: [{ type: 'inputText', text: message }] });

export function createAnalysisToolHandler({ store, renderPicture, canWrite = true, signal, guide = shipped }) {
  // A deleted skill stays deleted: the workspace still opens without it.
  const routine = () => guide().catch(() => undefined);
  const resolve = async wanted => {
    const list = await store.list();
    if (!wanted) { if (list.length) return list[0].id; throw Object.assign(Error('There is no analysis workspace yet. Use create.'), { code: 'ANALYSIS_NOT_FOUND' }); }
    const found = list.find(item => item.id === wanted) || list.find(item => item.title.toLowerCase() === String(wanted).toLowerCase());
    if (!found) throw Object.assign(Error('No workspace matches. Available: ' + (list.map(item => item.title).join('; ') || 'none') + '.'), { code: 'ANALYSIS_NOT_FOUND' });
    return found.id;
  };
  return async call => {
    try {
      const input = typeof call.arguments === 'string' ? JSON.parse(call.arguments) : call.arguments || {};
      const { action } = input;
      if (action === 'methods') return reply(searchMethods(input.query));
      const writes = !['open', 'read_source', 'search_sources', 'picture'].includes(action);
      if (writes && !canWrite) return refuse('This turn is read-only, so the workspace can only be read.', 'ANALYSIS_READ_ONLY');
      if (action === 'create') { const made = await store.create(input.title); return reply({ workspace: made.id, title: made.title, routine: await routine() }); }
      const id = await resolve(input.workspace);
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
        const file = typeof input.path === 'string' && input.path ? input.path : null;
        if (!file) return reply(await store.addSource(id, { name: input.title, content: input.text }));
        if (!path.isAbsolute(file) || !/\.(pdf|txt|md)$/i.test(file)) return refuse('Give the absolute path of a .pdf, .txt or .md file.', 'ANALYSIS_SOURCE_PATH');
        if ((await stat(file)).size > 15 * 1024 * 1024) return refuse('That file is larger than 15 MB.', 'ANALYSIS_SOURCE_PATH');
        const data = await readFile(file), name = input.title || path.basename(file);
        return reply(await store.addSource(id, /\.pdf$/i.test(file) ? { name, pdf: data } : { name, content: data.toString('utf8') }));
      }
      const { action: _, workspace: __, ...value } = input;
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
