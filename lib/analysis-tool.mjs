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
const AFTER_METHOD = 'This Structured Analytic Technique run is complete. Write every change it produced back into the outline (split claims, revise confidence/likelihood, add contradicting or diagnostic links, add new indicators or assumptions). Then check open/checks and decide whether a second complementary method (e.g. Key Assumptions Check, Devil\'s Advocacy, Premortem, or Indicators) is needed before finalizing the brief.';

export const ANALYSIS_ACTIVE_DIRECTIVE = [
  '## Intelligence Analysis Workbench (Chat mode: ON)',
  'The user explicitly enabled the Intelligence Analysis Workbench (`relay_analysis`) for this chat.',
  'Whenever the request compares people, options, or policies, asks which is better, more likely, or true, weighs evidence or competing explanations, investigates an open question, or studies documents, you MUST conduct a calibrated intelligence analysis in `relay_analysis` BEFORE writing your final reply—do not wait for the user to mention the Analysis tab.',
  'Skip `relay_analysis` only for a trivial single-fact lookup with nothing to decompose or weigh.',
  'Calibrate your tool usage to the explicit 4-level Analytical Depth Ontology (`brief.depth`):',
  '- `triage` (L1 Rapid Triage): brief (`kiq`, `bluf`, `overallConfidence`), >=3 faceted items with notes (>=1 `key-judgment`), 0 unanswered method steps.',
  '- `structured` (L2 Structured Tradeoff): L1 + `overallLikelihood`, >=6 decomposed items (`maxDepth >= 1`, >=70% roles/notes), >=2 competing `hypothesis`/`alternative`, >=1 `assumption`, >=1 `supports` + >=1 `contradicts` link from something other than a rival hypothesis, every `evidence`/`anomaly` item linked to every hypothesis still standing (`about` with a reason in `label` when it does not lean), >=1 completed SAT method (100% steps answered).',
  '- `icd203` (L3 Full ICD-203 Assessment — default): L2 + `caveats`, >=8 items (>=80% roles/notes), calibrated `key-judgment` (confidence + likelihood), >=1 `diagnostic:true` link, >=2 `indicator`, >=1 `collection-gap`, Admiralty-rated source (`source_rate`) + grounded evidence (`ground`), >=2 complementary completed SAT methods.',
  '- `adversarial` (L4 Adversarial Red-Team): L3 + >=12 items (`maxDepth >= 2`), >=3 hypotheses/alternatives (incl. adversarial/null), >=2 `contradicts` + >=2 `diagnostic:true` links, >=2 Admiralty-rated sources, >=3 `indicator`, >=3 completed SAT methods (incl. Devil\'s Advocacy / Premortem / Red Team), >=1 `checkpoint`.',
  'Workflow:',
  '1. Call `relay_analysis` with `{"action":"create","title":"<concise assessment title>","kiq":"...","frame":"...","depth":"icd203","partitionType":"exhaustive|competing|open","items":[...],"links":[...]}` (or `{"action":"open"}` to continue) to initialize the brief, decomposed tree (with nested `children`), and initial links in one atomic call.',
  '2. Use the full epistemic ontology: distinguish `epistemicStatus` (`given`, `observed`, `derived`, `assumed`, `contested`, `refuted`), record `constraint` / `mechanism` / `anomaly` / `counterfactual` items alongside `hypothesis` / `evidence` / `assumption` / `indicator`, set `falsificationCriterion` on load-bearing judgments, register/rate/ground external sources (`add_source`, `source_rate`, `ground`—not needed for prompt-given `epistemicStatus:"given"` facts), wire explicit links in batch (`link` with `links:[...]`), and run complementary SATs (`method_add` with `{title, response}` steps or `method_respond` with `responses:[...]`, writing findings back into the outline).',
  '3. Call `action:"open"` and inspect `hypothesisMatrix`, `calibration.met === true`, `calibration.epistemicIntegrity === "pass"`, and `checks` warnings (refutation leakage, unaddressed falsification, unjustified refutations, untested exhaustive branches, orphaned anomalies, floating derivations, causal identification / randomization checks, and confidence-epistemics mismatches), finalize `action:"brief"` (`bluf`, `overallConfidence`, `overallLikelihood`, `reversalTrigger`, `caveats`), then deliver your grounded assessment in Chat.',
  '4. Address items by their stable id (open returns the id of every item) and send `expectedRevision` (the revision open reported) whenever you must name an item by position such as "O 2": a position that is no longer current is refused, so no edit lands on the wrong item.',
].join('\n');

const OUTLINE_ITEM_BASE_PROPERTIES = {
  title: { type: 'string' },
  note: { type: 'string' },
  role: { type: 'string', enum: ['key-judgment', 'hypothesis', 'alternative', 'evidence', 'assumption', 'indicator', 'collection-gap', 'claim', 'question', 'entity', 'event', 'constraint', 'mechanism', 'anomaly', 'counterfactual', ''] },
  epistemicStatus: { type: 'string', enum: ['given', 'observed', 'derived', 'assumed', 'contested', 'refuted', ''] },
  falsificationCriterion: { type: 'string' },
  confidence: { type: 'string', enum: ['low', 'medium', 'high', ''] },
  likelihood: { type: 'string', enum: ['almost-no-chance', 'very-unlikely', 'unlikely', 'roughly-even', 'likely', 'very-likely', 'almost-certain', ''] },
  tags: { type: 'array', items: { type: 'string' } },
};

// Bounded non-recursive item schemas (no empty { type: 'object' } and no oneOf/anyOf)
// so Antigravity/Gemini functionDeclarations and MCP bridges preserve nested arrays intact.
const OUTLINE_LEAF_ITEM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title'],
  properties: { ...OUTLINE_ITEM_BASE_PROPERTIES },
};

const OUTLINE_CHILD_ITEM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title'],
  properties: {
    ...OUTLINE_ITEM_BASE_PROPERTIES,
    children: { type: 'array', items: OUTLINE_LEAF_ITEM_SCHEMA, description: 'Nested grandchild items to create under this child item.' },
  },
};

const OUTLINE_TOP_ITEM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title'],
  properties: {
    ...OUTLINE_ITEM_BASE_PROPERTIES,
    children: { type: 'array', items: OUTLINE_CHILD_ITEM_SCHEMA, description: 'Nested child items to create under this item in one call.' },
  },
};

function parseJsonMaybe(value, depth = 0) {
  if (typeof value !== 'string' || depth >= 2) return value;
  const trimmed = value.trim();
  if (!trimmed || (trimmed[0] !== '[' && trimmed[0] !== '{')) return value;
  try {
    const parsed = JSON.parse(trimmed);
    return typeof parsed === 'string' ? parseJsonMaybe(parsed, depth + 1) : parsed;
  } catch {
    return value;
  }
}

function normalizeArrayParam(value, { allowStringElements = false } = {}) {
  if (value === undefined || value === null) return value;
  const parsed = parseJsonMaybe(value);
  if (Array.isArray(parsed)) {
    return parsed.map(entry => parseJsonMaybe(entry));
  }
  if (parsed && typeof parsed === 'object') {
    return [parsed];
  }
  if (allowStringElements && typeof parsed === 'string' && parsed.trim()) {
    return [parsed];
  }
  return value;
}

function normalizeTagsParam(value) {
  if (value === undefined || value === null) return value;
  const parsed = parseJsonMaybe(value);
  if (Array.isArray(parsed)) return parsed;
  if (typeof parsed === 'string' && parsed.trim()) {
    return parsed.split(',').map(part => part.trim()).filter(Boolean);
  }
  return value;
}

function normalizeOutlineItem(raw, depth = 0) {
  const item = parseJsonMaybe(raw);
  if (!item || typeof item !== 'object' || Array.isArray(item) || depth > 8) return item;
  const out = { ...item };
  if (out.tags !== undefined) out.tags = normalizeTagsParam(out.tags);
  if (out.children !== undefined) {
    const kids = normalizeArrayParam(out.children);
    if (Array.isArray(kids)) out.children = kids.map(child => normalizeOutlineItem(child, depth + 1));
  }
  return out;
}

function normalizeBool(value) {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
}

/**
 * Normalize analysis tool inputs defensively so JSON-stringified arrays/objects or
 * singly-wrapped values produced by MCP bridges are parsed cleanly instead of dropped.
 */
export function normalizeAnalysisInput(rawInput) {
  const input = rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput) ? { ...rawInput } : {};
  if (input.diagnostic !== undefined) input.diagnostic = normalizeBool(input.diagnostic);
  if (input.tags !== undefined) input.tags = normalizeTagsParam(input.tags);
  if (input.items !== undefined) {
    const items = normalizeArrayParam(input.items);
    if (Array.isArray(items)) input.items = items.map(item => normalizeOutlineItem(item, 0));
  }
  if (input.links !== undefined) {
    const links = normalizeArrayParam(input.links);
    if (Array.isArray(links)) {
      input.links = links.map(entry => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
        return entry.diagnostic !== undefined ? { ...entry, diagnostic: normalizeBool(entry.diagnostic) } : entry;
      });
    }
  }
  if (input.steps !== undefined) {
    const steps = normalizeArrayParam(input.steps, { allowStringElements: true });
    if (Array.isArray(steps)) input.steps = steps;
  }
  if (input.responses !== undefined) {
    const responses = normalizeArrayParam(input.responses);
    if (Array.isArray(responses)) input.responses = responses;
  }
  return input;
}

export const ANALYSIS_TOOL = {
  type: 'function', name: 'relay_analysis',
  description: 'Build a calibrated intelligence assessment live in BLACKICE\'s Analysis tab (ICD-203 / Structured Analytic Techniques) whenever a request compares options, policies, or actors, asks what is better, more likely, or true, weighs competing explanations, investigates an open question, or evaluates documents. Skip only for a trivial single-fact lookup. Assessments persist on disk across chats in the Analysis tab (by default this chat works on its own assessment, and any saved assessment can be opened by ID or title in later chats): start with create (new KIQ), copy (branch an existing assessment), or open (continue one). Addresses: "O 2.3" outline item, "M 1" method run, "D 1" source. Use brief for KIQ/BLUF/depth (triage|structured|icd203|adversarial)/confidence/likelihood/caveats; add (with role, confidence, likelihood, note, under) for decomposed judgments, competing hypotheses, evidence, assumptions, indicators, and collection gaps; link (supports/contradicts/diagnostic) for explicit argumentation; add_source + source_rate + ground for sourced evidence; and complementary methods (method_add + method_respond on EVERY step) matched to the target depth ontology. Open returns calibration (targetDepth, observedDepth, met, gaps) and checks. Every outline item has a stable id: open returns it and later edits should name that id. A positional address (O 2, O 2.1, or an exact title) is refused unless you also send expectedRevision, the revision you read.',
  inputSchema: { type: 'object', additionalProperties: false, required: ['action'], properties: {
    action: { type: 'string', enum: ['open', 'create', 'brief', 'add', 'edit', 'move', 'remove', 'methods', 'method_add', 'method_respond', 'method_remove', 'method_rename', 'method_step_edit', 'method_step_add', 'method_step_remove', 'method_library', 'method_save', 'rename', 'add_source', 'source_rate', 'read_source', 'search_sources', 'picture', 'copy', 'checkpoint', 'checkpoints', 'restore', 'facet', 'link', 'unlink', 'ground', 'unground', 'folders', 'folder_create', 'folder_rename', 'folder_delete', 'folder_assign'] },
    workspace: { type: 'string', description: 'Workspace ID or title. Omit it to use the analysis this chat created. If this chat has none, the call is refused and lists what exists.' },
    workspaces: { type: 'array', items: { type: 'string' }, description: 'folder_assign: list of workspace IDs or titles to move into folderId.' },
    folderId: { type: 'string', description: 'Folder ID for folder_rename, folder_delete, folder_assign, create, or copy. Pass empty string in folder_assign to move back to top level.' },
    parentId: { type: 'string', description: 'folder_create: optional parent folder ID for nested folders.' },
    name: { type: 'string', description: 'folder_create or folder_rename: folder name.' },
    kiq: { type: 'string', description: 'brief: Key Intelligence Question framing the assessment.' },
    frame: { type: 'string', description: 'brief: exact problem frame, scope boundaries, viewpoint, timing/state qualifiers, and any departures from familiar templates.' },
    bluf: { type: 'string', description: 'brief: Bottom Line Up Front—concise executive judgment synthesizing the assessment.' },
    depth: { type: 'string', enum: ['triage', 'structured', 'icd203', 'adversarial', ''], description: 'brief: calibrated analytical depth level from the 4-level ontology (triage=L1, structured=L2, icd203=L3 default, adversarial=L4). Empty resets to default.' },
    partitionType: { type: 'string', enum: ['exhaustive', 'competing', 'open', ''], description: 'brief: hypothesis partition structure (exhaustive=mutually exclusive complete case space, competing=rival explanations, open=exploratory).' },
    overallConfidence: { type: 'string', enum: ['low', 'medium', 'high', ''], description: 'brief: overall analytic confidence level (low, medium, high). Empty clears it.' },
    overallLikelihood: { type: 'string', enum: ['almost-no-chance', 'very-unlikely', 'unlikely', 'roughly-even', 'likely', 'very-likely', 'almost-certain', ''], description: 'brief: overall ICD-203 estimative likelihood band. Empty clears it.' },
    reversalTrigger: { type: 'string', description: 'brief: the single sharpest observation, proof, or counterexample that would flip the BLUF.' },
    caveats: { type: 'string', description: 'brief: key assumptions, collection gaps, and conditions that would reverse the judgment.' },
    role: { type: 'string', enum: ['key-judgment', 'hypothesis', 'alternative', 'evidence', 'assumption', 'indicator', 'collection-gap', 'claim', 'question', 'entity', 'event', 'constraint', 'mechanism', 'anomaly', 'counterfactual', ''], description: 'facet or add: analytical role of the item. Empty clears it.' },
    epistemicStatus: { type: 'string', enum: ['given', 'observed', 'derived', 'assumed', 'contested', 'refuted', ''], description: 'facet or add: epistemic status distinguishing given/observed facts from derived steps, unverified assumptions, contested claims, and refuted branches. Empty clears it.' },
    falsificationCriterion: { type: 'string', description: 'facet or add: concrete observation, counterexample, or proof that would falsify this item.' },
    confidence: { type: 'string', enum: ['low', 'medium', 'high', ''], description: 'facet or add: analytic confidence level. Empty clears it.' },
    likelihood: { type: 'string', enum: ['almost-no-chance', 'very-unlikely', 'unlikely', 'roughly-even', 'likely', 'very-likely', 'almost-certain', ''], description: 'facet or add: ICD-203 estimative likelihood band. Empty clears it.' },
    tags: { type: 'array', items: { type: 'string' }, description: 'facet or add: replaces the item\'s tags (up to 8 short words).' },
    reliability: { type: 'string', enum: ['A', 'B', 'C', 'D', 'E', 'F', ''], description: 'source_rate: Admiralty source reliability (A=completely reliable .. F=cannot be judged).' },
    credibility: { type: 'string', enum: ['1', '2', '3', '4', '5', '6', ''], description: 'source_rate: Admiralty information credibility (1=confirmed .. 6=cannot be judged).' },
    provenance: { type: 'string', description: 'source_rate: short note on source authorship, access, independence, and potential bias.' },
    to: { type: 'string', description: 'link and unlink: the other outline item. The item is address.' },
    relation: { type: 'string', enum: ['supports', 'contradicts', 'qualifies', 'depends-on', 'derived-from', 'about', 'precedes', 'related-to', 'falsifies', 'entails', 'causes', 'confounds', 'resolves'], description: 'link: how address bears on to (supports, contradicts, falsifies, entails, causes, confounds, qualifies, depends-on, derived-from, resolves, about, precedes, related-to). unlink: limit to this relation.' },
    weight: { type: 'string', enum: ['weak', 'moderate', 'strong', 'decisive', ''], description: 'link: diagnostic/evidential weight (weak, moderate, strong, decisive). Empty clears it.' },
    label: { type: 'string', description: 'checkpoint: what this state is. link: a few words on why.' },
    diagnostic: { type: 'boolean', description: 'link: true when this evidence separates the explanations rather than fitting all of them.' },
    links: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['address', 'to', 'relation'], properties: { address: { type: 'string' }, to: { type: 'string' }, relation: { type: 'string', enum: ['supports', 'contradicts', 'qualifies', 'depends-on', 'derived-from', 'about', 'precedes', 'related-to', 'falsifies', 'entails', 'causes', 'confounds', 'resolves'] }, weight: { type: 'string', enum: ['weak', 'moderate', 'strong', 'decisive', ''] }, diagnostic: { type: 'boolean' }, label: { type: 'string' } } }, description: 'link: batch-create multiple links in one call (strongly preferred over 1-by-1 link calls).' },
    quote: { type: 'string', description: 'ground: the exact words from the source page.' },
    checkpoint: { type: 'integer', minimum: 1, description: 'restore: the checkpoint number from checkpoints.' },
    title: { type: 'string', description: 'create, copy, rename, add, edit, add_source name, or custom method name.' },
    note: { type: 'string', description: 'Outline note, or the response for method_respond.' },
    items: { type: 'array', items: OUTLINE_TOP_ITEM_SCHEMA, description: 'add or create several siblings (with optional nested children) at once, with analytical roles, epistemicStatus, falsificationCriterion, confidence, likelihood, notes, and tags.' },
    address: { type: 'string', description: 'Outline item for edit, move, remove, facet, ground and unground; for link and unlink the item the relation starts from. An item id is stable and always works; an address such as O 2.1, or an exact title, is a position that needs expectedRevision.' },
    expectedRevision: { type: 'integer', minimum: 0, description: 'The revision you read (every reply carries the current revision). Required when you name an outline item by a position such as O 2 instead of its id; a revision that is no longer current is refused.' },
    under: { type: 'string', description: 'Parent item for add and move (omit for top level), or the item a method is about.' },
    position: { type: 'integer', minimum: 1 },
    path: { type: 'string', description: 'add_source: absolute path of a .pdf, .txt, .md, .csv, .tsv or .log file that is not an attachment. Its pages become citable.' },
    attachment: { type: 'string', description: 'add_source: a file the user attached to this chat (its ID or exact name from relay_files list). Use this for the document the user gave you; do not look for a copy on disk.' },
    text: { type: 'string', description: 'add_source: the source text itself, for web pages and other material that is not a file.' },
    query: { type: 'string', description: 'methods or search_sources.' },
    methodId: { type: 'string', description: 'A catalog method to borrow from for method_add. Pass steps (and title) too to adapt it to this task; without steps you get its generic ones.' },
    steps: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['title'], properties: { title: { type: 'string' }, instructions: { type: 'string' }, response: { type: 'string' } } }, description: 'Steps for method_add: array of {title, instructions?, response?} objects to record a completed SAT in one call.' },
    responses: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['step', 'note'], properties: { step: { type: 'integer', minimum: 1 }, note: { type: 'string' } } }, description: 'method_respond: batch-answer multiple steps of a method in one call.' },
    method: { type: 'string', description: 'method_respond, method_remove, method_rename, method_step_edit, method_step_add, method_step_remove and method_save: the run, such as "M 1".' }, step: { type: 'integer', minimum: 1 },
    instructions: { type: 'string', description: 'method_step_edit: the guidance for that step.' },
    source: { type: 'string' }, page: { type: 'integer', minimum: 1 },
    branch: { type: 'string', description: 'picture only this outline branch, such as O 2.' },
  } },
};

const reply = (value, extra = []) => ({ success: true, contentItems: [{ type: 'inputText', text: JSON.stringify(value) }, ...extra] });
const refuse = (message, code, extra = {}) => ({ success: false, code, ...extra, contentItems: [{ type: 'inputText', text: message }] });

export function createAnalysisToolHandler({ store, folders = null, onFoldersChange = null, renderPicture, canWrite = true, signal, guide = shipped, taskId, editor = taskId, attachments, attachmentIds = [] }) {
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
    throw Object.assign(Error('This chat has no analysis yet. Saved analyses persist across chats in the Analysis tab. Use create to start a new one, copy with a workspace to build on an existing one without changing it, or pass workspace to open an existing one. ' + describe(list)), { code: 'ANALYSIS_CHOOSE' });
  };
  const describe = list => list.length ? 'Existing: ' + list.map(item => `${item.title} (${item.id}; ${item.items} items, ${item.methods} methods, ${item.sources} sources; ${item.owner === taskId ? 'this chat' : item.owner ? 'another chat' : 'made in the tab'}; changed ${item.updatedAt.slice(0, 10)})`).join('; ') + '.' : 'None exist yet.';
  // New items are read back with their titles, so later calls use the address that was given and not a guessed one.
  const rowsFor = (outline, added = []) => outline.filter(item => added.some(address => item.address === address || item.address.startsWith(address + '.')));
  const placedRows = async (id, added = []) => rowsFor((await store.get(id, { ids: true })).outline, added);
  const placed = rows => rows.map(item => item.address + ' ' + item.title.slice(0, 80));
  // The stable id of every item, so a later edit can name the item and not its position.
  const itemIds = async id => (await store.get(id, { ids: true })).outline.map(item => ({ address: item.address, id: item.id }));
  return async call => {
    try {
      const rawInput = typeof call.arguments === 'string' ? JSON.parse(call.arguments) : call.arguments || {};
      const input = normalizeAnalysisInput(rawInput);
      const { action } = input;
      if (action === 'methods') return reply(searchMethods(input.query));
      if (action === 'method_library') return reply({ methods: await store.library() });
      const writes = !['open', 'read_source', 'search_sources', 'picture', 'checkpoints', 'method_library', 'folders'].includes(action);
      if (writes && !canWrite) return refuse('This turn is read-only, so the workspace can only be read.', 'ANALYSIS_READ_ONLY');
      if (action === 'folders') {
        if (!folders) return refuse('Folder organization is unavailable in this session.', 'ANALYSIS_FOLDERS_UNAVAILABLE');
        const list = await store.list();
        return reply({
          folderOrganization: folders.snapshot(),
          workspaces: list.map(item => ({ id: item.id, title: item.title, folderId: folders.forConversation(item.id).folderId })),
        });
      }
      if (['folder_create', 'folder_rename', 'folder_delete', 'folder_assign'].includes(action)) {
        if (!folders) return refuse('Folder organization is unavailable in this session.', 'ANALYSIS_FOLDERS_UNAVAILABLE');
        const list = await store.list();
        const existingIds = new Set(list.map(item => item.id));
        const expectedRevision = input.expectedRevision ?? folders.snapshot().revision;
        if (action === 'folder_create') {
          const name = String(input.name ?? input.title ?? '').trim();
          if (!name) return refuse('Supply a folder name for folder_create.', 'ANALYSIS_INVALID');
          const beforeIds = new Set(folders.snapshot().folders.map(f => f.id));
          const folderOrganization = await folders.edit({ expectedRevision, operations: [{ type: 'create_folder', name, parentId: input.parentId || null }] }, { exists: id => existingIds.has(id) });
          onFoldersChange?.();
          const created = folderOrganization.folders.find(f => !beforeIds.has(f.id)) || null;
          return reply({ folder: created, folderOrganization });
        }
        if (action === 'folder_rename') {
          const name = String(input.name ?? input.title ?? '').trim();
          if (!input.folderId || !name) return refuse('Supply folderId and name for folder_rename.', 'ANALYSIS_INVALID');
          const folderOrganization = await folders.edit({ expectedRevision, operations: [{ type: 'rename_folder', folderId: input.folderId, name }] }, { exists: id => existingIds.has(id) });
          onFoldersChange?.();
          return reply({ folderOrganization });
        }
        if (action === 'folder_delete') {
          if (!input.folderId) return refuse('Supply folderId for folder_delete.', 'ANALYSIS_INVALID');
          const folderOrganization = await folders.edit({ expectedRevision, operations: [{ type: 'delete_folder', folderId: input.folderId }] }, { exists: id => existingIds.has(id) });
          onFoldersChange?.();
          return reply({ folderOrganization });
        }
        if (action === 'folder_assign') {
          const rawTargets = Array.isArray(input.workspaces) && input.workspaces.length ? input.workspaces : [input.workspace];
          const resolvedIds = [];
          for (const target of rawTargets) resolvedIds.push(await resolve(target));
          const uniqueIds = [...new Set(resolvedIds)];
          const folderId = input.folderId ? String(input.folderId) : null;
          const folderOrganization = await folders.edit({ expectedRevision, operations: uniqueIds.map(rootId => ({ type: 'assign', rootId, folderId })) }, { exists: id => existingIds.has(id) });
          onFoldersChange?.();
          return reply({ assigned: uniqueIds, folderId, folderOrganization });
        }
      }
      if (action === 'create') {
        const made = await store.create(input.title || input.kiq?.slice(0, 80), { owner: taskId });
        try {
          if (input.kiq || input.frame || input.bluf || input.depth || input.partitionType || input.overallConfidence || input.overallLikelihood || input.reversalTrigger || input.caveats) {
            await store.apply(made.id, {
              op: 'brief',
              ...(input.kiq !== undefined ? { kiq: input.kiq } : {}),
              ...(input.frame !== undefined ? { frame: input.frame } : {}),
              ...(input.bluf !== undefined ? { bluf: input.bluf } : {}),
              ...(input.depth !== undefined ? { depth: input.depth } : {}),
              ...(input.partitionType !== undefined ? { partitionType: input.partitionType } : {}),
              ...(input.overallConfidence !== undefined ? { overallConfidence: input.overallConfidence } : {}),
              ...(input.overallLikelihood !== undefined ? { overallLikelihood: input.overallLikelihood } : {}),
              ...(input.reversalTrigger !== undefined ? { reversalTrigger: input.reversalTrigger } : {}),
              ...(input.caveats !== undefined ? { caveats: input.caveats } : {}),
            }, { owner: editor });
          }
          let added;
          if (Array.isArray(input.items) && input.items.length) {
            const res = await store.apply(made.id, { op: 'add', items: input.items }, { owner: editor });
            added = res.added;
          }
          let linked;
          if (Array.isArray(input.links) && input.links.length) {
            const res = await store.apply(made.id, { op: 'link', links: input.links }, { owner: editor });
            linked = res.linked;
          }
          // The ids of what was made are returned, so the next call can name the item and not its position.
          if (folders && input.folderId) {
            const existingIds = new Set((await store.list()).map(item => item.id));
            await folders.edit({ expectedRevision: folders.snapshot().revision, operations: [{ type: 'assign', rootId: made.id, folderId: String(input.folderId) }] }, { exists: id => existingIds.has(id) });
            onFoldersChange?.();
          }
          const view = await store.get(made.id, { ids: true });
          const rows = added ? rowsFor(view.outline, added) : [];
          return reply({ workspace: made.id, title: made.title, revision: view.revision, ...(folders && input.folderId ? { folderId: String(input.folderId) } : {}), ...(added ? { added, placed: placed(rows), placedItems: rows.map(item => ({ address: item.address, id: item.id })) } : {}), ...(linked ? { linked } : {}), routine: await routine() });
        } catch (cause) {
          // Half an analysis is not left behind: the whole call can be corrected and sent again.
          await store.delete(made.id);
          throw cause;
        }
      }
      const id = await resolve(input.workspace);
      if (action === 'copy') {
        const made = await store.copy(id, { title: input.title, owner: taskId });
        if (folders && input.folderId) {
          const existingIds = new Set((await store.list()).map(item => item.id));
          await folders.edit({ expectedRevision: folders.snapshot().revision, operations: [{ type: 'assign', rootId: made.id, folderId: String(input.folderId) }] }, { exists: id => existingIds.has(id) });
          onFoldersChange?.();
        }
        return reply({ workspace: made.id, title: made.title, copiedFrom: id, ...(folders && input.folderId ? { folderId: String(input.folderId) } : {}), items: made.outline.length, routine: await routine() });
      }
      if (action === 'checkpoints') return reply({ checkpoints: await store.checkpoints(id) });
      if (action === 'checkpoint') return reply(await store.checkpoint(id, input.label));
      if (action === 'restore') return reply(await store.restore(id, input.checkpoint));
      // A method kept for later is saved with its steps, so it can be used again in any workspace.
      if (action === 'method_save') return reply(await store.saveMethod({ workspace: id, method: input.method, title: input.title }));
      // Editing an analysis this chat did not create first saves its state, so what was there can be returned to.
      if (writes && taskId && !guarded.has(id) && (await store.list()).find(item => item.id === id)?.owner !== taskId) { guarded.add(id); await store.checkpoint(id, 'Before another chat edited it', { automatic: true }); }
      if (action === 'open') {
        // The ids come with it: an item named by id cannot land on another item later.
        const view = await store.get(id, { ids: true });
        const untested = view.outline.filter(item => item.depth === 0 && !view.methods.some(run => run.about === item.address || run.about?.startsWith(item.address + '.'))).map(item => item.address);
        return reply({ routine: await routine(), ...view, ...(untested.length ? { untested } : {}) });
      }
      if (action === 'read_source') return reply(await store.readSource(id, input.source, input.page));
      if (action === 'search_sources') return reply(await store.searchSources(id, input.query));
      if (action === 'picture') {
        const view = await store.get(id);
        if (!view.picture) return refuse('The user has switched the picture off for this workspace.', 'ANALYSIS_PICTURE_OFF');
        if (!renderPicture) return refuse('This host cannot draw pictures. Use open for the text view.', 'ANALYSIS_PICTURE_UNAVAILABLE');
        const branch = input.branch && 'O ' + String(input.branch).replace(/^\s*O?\s*/i, '').trim();
        if (branch && !view.outline.some(item => item.address === branch)) return refuse('There is no item ' + branch + '.', 'ANALYSIS_ADDRESS');
        const drawn = analysisPicture(view, { branch });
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
          if (entry.kind === 'pdf') return reply(await store.addSource(id, { name, pdf: (await attachments.bytes(entry.id)).bytes, owner: editor }));
          if (['text', 'document'].includes(entry.kind)) return reply(await store.addSource(id, { name, content: (await attachments.text(entry.id)).text, owner: editor }));
          return refuse('That attachment is not a PDF or a text document.', 'ANALYSIS_SOURCE_KIND');
        }
        const file = typeof input.path === 'string' && input.path ? input.path : null;
        if (!file) return reply(await store.addSource(id, { name: input.title, content: input.text, owner: editor }));
        if (!path.isAbsolute(file) || !/\.(pdf|txt|md|csv|tsv|log)$/i.test(file)) return refuse('Give the absolute path of a .pdf, .txt, .md, .csv, .tsv or .log file. A file the user attached to this chat is added with attachment, not a path.', 'ANALYSIS_SOURCE_PATH');
        if ((await stat(file)).size > 15 * 1024 * 1024) return refuse('That file is larger than 15 MB.', 'ANALYSIS_SOURCE_PATH');
        const data = await readFile(file), name = input.title || path.basename(file);
        return reply(await store.addSource(id, /\.pdf$/i.test(file) ? { name, pdf: data, owner: editor } : { name, content: data.toString('utf8'), owner: editor }));
      }
      const { action: _, workspace: __, ...value } = input;
      // A method is named by method; its number is also accepted where the model put it in another field.
      if (action.startsWith('method_') && action !== 'method_add' && !value.method) value.method = [input.address, input.methodId, input.title].find(entry => /^\s*M\s*\d+\s*$/i.test(String(entry ?? '')));
      // The editor is remembered with the change, and a position must name the revision it was read at.
      const result = await store.apply(id, { ...value, op: action }, { owner: editor, enforceRevision: true });
      if (action === 'method_respond') {
        const run = (await store.get(id)).methods[Number(/\d+/.exec(String(value.method))?.[0]) - 1];
        if (run?.steps.every(step => step.response.trim())) return reply({ ...result, next: AFTER_METHOD });
      }
      if (action === 'add') {
        const rows = await placedRows(id, result.added);
        return reply({ ...result, placed: placed(rows), placedItems: rows.map(item => ({ address: item.address, id: item.id })) });
      }
      // The brief is answered with the ids of every item, so the next edit can name the item and not its position.
      if (action === 'brief') return reply({ ...result, items: await itemIds(id) });
      return reply(result);
    } catch (cause) {
      return refuse(cause.message, cause.code || 'ANALYSIS_FAILED', cause.revision === undefined ? {} : { revision: cause.revision });
    }
  };
}

const DIRECT_READ_ACTIONS = new Set(['list', 'open', 'methods', 'method_library', 'read_source', 'search_sources', 'picture', 'checkpoints', 'folders']);

export function analysisDirectTool({
  store,
  folders = null,
  onFoldersChange = null,
  renderPicture,
  guide = shipped,
  isClosing = () => false,
  authorizeWrite = client => {
    if (!client?.scopes?.includes('files:write')) {
      throw Object.assign(Error('Analysis edits require files:write access.'), { code: 'ANALYSIS_SCOPE', status: 403 });
    }
  },
} = {}) {
  const actions = ['list', ...ANALYSIS_TOOL.inputSchema.properties.action.enum];
  const { attachment: _chatOnlyAttachment, ...baseProps } = ANALYSIS_TOOL.inputSchema.properties;
  const properties = {
    ...baseProps,
    action: { type: 'string', enum: actions },
    requestId: { type: 'string', description: 'Stable ID for this direct analysis call.' },
  };
  return {
    definition: {
      name: 'blackice_analysis',
      scope: 'read',
      requiredScopes: ['read'],
      mutating: true,
      description: 'Inspect, create, and edit calibrated intelligence assessments in BLACKICE\'s Analysis tab (ICD-203 / Structured Analytic Techniques). Call action:"list" to list existing workspaces, action:"create" to start a new assessment (optionally with brief, items, and links), or action:"open" with workspace ID or title to inspect an existing assessment, its calibration, and checks. Supports brief, add, edit, move, remove, facet, link, unlink, add_source (via path or text), source_rate, read_source, search_sources, ground, unground, methods, method_add, method_respond, method_library, method_save, checkpoint, checkpoints, restore, copy, rename, and picture. Direct calls require action and requestId.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['action', 'requestId'],
        properties,
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async execute(args, context = {}) {
      if (!actions.includes(args?.action)) {
        throw Object.assign(Error('Use a supported analysis action.'), { code: 'ANALYSIS_INVALID', status: 400 });
      }
      const writes = !DIRECT_READ_ACTIONS.has(args.action);
      if (writes && isClosing()) {
        throw Object.assign(Error('BLACKICE is closing.'), { code: 'ANALYSIS_CLOSING', status: 503 });
      }
      if (!context.client?.id) {
        throw Object.assign(Error('Authenticated connection required.'), { code: 'ANALYSIS_SCOPE', status: 403 });
      }
      if (writes) await authorizeWrite(context.client);
      if (args.action === 'list') {
        const list = await store.list();
        return reply({
          workspaces: folders ? list.map(item => ({ ...item, folderId: folders.forConversation(item.id).folderId })) : list,
          ...(folders ? { folderOrganization: folders.snapshot() } : {}),
        });
      }
      const { requestId: _requestId, ...rest } = args;
      const handler = createAnalysisToolHandler({
        store,
        folders,
        onFoldersChange,
        renderPicture,
        canWrite: true,
        signal: context.signal,
        guide,
        // The connector is the editor: its changes are remembered under its own name.
        editor: context.client.id,
      });
      return handler({ arguments: rest });
    },
  };
}

