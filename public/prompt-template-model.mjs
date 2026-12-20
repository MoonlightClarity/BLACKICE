/** Shared, provider-neutral outline validation and literal prompt rendering. */
import { DRAW_PROMPT_TEMPLATES } from './draw-prompt-templates.mjs';
export const PROMPT_TEMPLATE_LIMITS = Object.freeze({ textChars: 50_000, titleChars: 120, descriptionChars: 400, idChars: 100, variableChars: 64, documentBytes: 512 * 1024 });
const plain = value => Boolean(value && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value)));
const fail = message => Object.assign(new Error(message), { status: 400, code: 'PROMPT_TEMPLATE_INVALID' });
const identifier = (value, label = 'ID') => { if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(value)) throw fail(`${label} must contain 1 to 100 letters, numbers, underscores or hyphens.`); return value; };
const string = (value, label, maximum, required = false) => { if (typeof value !== 'string' || value.length > maximum || value.includes('\0') || required && !value.trim()) throw fail(`${label} must be ${required ? 'nonempty ' : ''}text of at most ${maximum.toLocaleString()} characters.`); return value; };
const variables = value => [...value.matchAll(/\{\{\s*([A-Za-z][A-Za-z0-9_]{0,63})\s*\}\}/g)].map(match => match[1]);
const label = value => value.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ').replace(/^./, char => char.toUpperCase());
const metadataKeys = ['revision', 'builtin', 'deleted', 'createdAt', 'updatedAt', 'action', 'provenance', 'restoredFromRevision'];

export function validatePromptTemplate(value, { allowMetadata = true } = {}) {
  if (!plain(value) || Object.keys(value).some(key => !['id', 'title', 'description', 'sections', 'fields', ...(allowMetadata ? metadataKeys : [])].includes(key))) throw fail('Choose a prompt title, description and ordered sections.');
  const result = { ...(value.id === undefined ? {} : { id: identifier(value.id, 'Prompt ID') }), title: string(value.title, 'Prompt title', PROMPT_TEMPLATE_LIMITS.titleChars, true).trim(), description: value.description === undefined ? '' : string(value.description, 'Description', PROMPT_TEMPLATE_LIMITS.descriptionChars).trim(), sections: [] };
  if (!Array.isArray(value.sections) || !value.sections.length) throw fail('Add at least one outline section.');
  let size = result.title.length + result.description.length, previousLevel = 0;
  const seen = new Set();
  for (const [index, item] of value.sections.entries()) {
    if (!plain(item) || Object.keys(item).some(key => !['id', 'title', 'content', 'level'].includes(key))) throw fail('Each outline section needs an ID, title, content and level.');
    const id = identifier(item.id, 'Section ID'); if (seen.has(id)) throw fail('Each outline section needs a unique ID.'); seen.add(id);
    const title = string(item.title, 'Section title', PROMPT_TEMPLATE_LIMITS.titleChars).trim(), content = string(item.content, 'Section content', PROMPT_TEMPLATE_LIMITS.textChars);
    if (!Number.isSafeInteger(item.level) || item.level < 0 || item.level > 4 || index === 0 && item.level !== 0 || item.level > previousLevel + 1) throw fail('Outline levels run from 0 to 4, start at 0, and increase one level at a time.');
    previousLevel = item.level; size += title.length + content.length;
    if (size > PROMPT_TEMPLATE_LIMITS.textChars) throw fail('This outline is too long. Keep its text within 50,000 characters.');
    result.sections.push({ id, title, content, level: item.level });
  }
  for (let index = 0; index < result.sections.length; index++) { const item = result.sections[index]; if (!item.title && !item.content.trim() && !(result.sections[index + 1]?.level > item.level)) throw fail('A section needs a title, content, or a nested section.'); }
  if (value.fields !== undefined) result.fields = fieldGuides(value.fields);
  if (JSON.stringify(result).length > PROMPT_TEMPLATE_LIMITS.documentBytes) throw fail('This outline document is too large.');
  if (allowMetadata) {
    if (value.revision !== undefined) { if (!Number.isSafeInteger(value.revision) || value.revision < 1) throw fail('Prompt revision must be a positive integer.'); result.revision = value.revision; }
    for (const key of ['builtin', 'deleted']) if (value[key] !== undefined) { if (typeof value[key] !== 'boolean') throw fail(`Invalid prompt ${key}.`); result[key] = value[key]; }
    // Other metadata is persisted and validated by the store, never executable.
  }
  return result;
}

// Optional guidance for a template's blanks: a label, a hint and named choices
// whose wording replaces the blank. Text typed by hand is always accepted too.
function fieldGuides(value) {
  if (!Array.isArray(value) || value.length > 24) throw fail('Describe at most 24 prompt fields.');
  const seen = new Set();
  return value.map(item => {
    if (!plain(item) || Object.keys(item).some(key => !['key', 'label', 'hint', 'options'].includes(key))) throw fail('Each prompt field has a key, and optionally a label, hint and options.');
    const key = identifier(item.key, 'Field key');
    if (seen.has(key)) throw fail('Each prompt field needs a unique key.'); seen.add(key);
    const guide = { key };
    if (item.label !== undefined) guide.label = string(item.label, 'Field label', PROMPT_TEMPLATE_LIMITS.titleChars);
    if (item.hint !== undefined) guide.hint = string(item.hint, 'Field hint', PROMPT_TEMPLATE_LIMITS.descriptionChars);
    if (item.options !== undefined) {
      if (!Array.isArray(item.options) || item.options.length > 40) throw fail('A prompt field offers at most 40 choices.');
      guide.options = item.options.map(option => {
        if (!plain(option) || Object.keys(option).some(name => !['label', 'text'].includes(name))) throw fail('Each choice needs a label and text.');
        return { label: string(option.label, 'Choice label', PROMPT_TEMPLATE_LIMITS.titleChars, true), text: string(option.text, 'Choice text', 1000, true) };
      });
    }
    return guide;
  });
}

export function promptTemplateFields(value) {
  const template = validatePromptTemplate(value), seen = new Set(), fields = [];
  for (const section of template.sections) for (const key of variables(`${section.title}\n${section.content}`)) if (!seen.has(key)) { seen.add(key); const guide = template.fields?.find(item => item.key === key); fields.push({ key, label: guide?.label || label(key), required: key === 'task', ...(guide?.hint ? { hint: guide.hint } : {}), ...(guide?.options ? { options: guide.options } : {}) }); }
  return fields;
}

export function renderPromptTemplate(value, requestedValues = {}) {
  const template = validatePromptTemplate(value), fields = promptTemplateFields(template);
  if (!plain(requestedValues)) throw fail('Prompt field values must be an object of text values.');
  const keys = new Set(fields.map(field => field.key));
  for (const key of Object.keys(requestedValues)) if (!keys.has(key)) throw fail(`Unknown prompt field: ${key}.`);
  const values = Object.create(null);
  for (const field of fields) { const input = Object.hasOwn(requestedValues, field.key) ? requestedValues[field.key] : ''; values[field.key] = string(input, field.label, PROMPT_TEMPLATE_LIMITS.textChars, field.required); }
  const tooLong = () => { throw fail('The rendered prompt is too long. Keep it within 50,000 characters.'); };
  const substitute = source => {
    const parts = []; let cursor = 0, length = 0;
    for (const match of source.matchAll(/\{\{\s*([A-Za-z][A-Za-z0-9_]{0,63})\s*\}\}/g)) { const literal = source.slice(cursor, match.index), inserted = values[match[1]]; length += literal.length + inserted.length; if (length > PROMPT_TEMPLATE_LIMITS.textChars) tooLong(); parts.push(literal, inserted); cursor = match.index + match[0].length; }
    const suffix = source.slice(cursor); if (length + suffix.length > PROMPT_TEMPLATE_LIMITS.textChars) tooLong(); parts.push(suffix); return parts.join('');
  };
  let expandedLength = 0;
  const sections = template.sections.map((section, index) => {
    const body = substitute(section.content).trim();
    const leaf = !(template.sections[index + 1]?.level > section.level), headingOnly = !section.content.trim() && (leaf || variables(section.title).some(key => values[key].trim()));
    const renderedTitle = headingOnly ? substitute(section.title).trim() : null;
    expandedLength += body.length + (renderedTitle?.length || 0); if (expandedLength > PROMPT_TEMPLATE_LIMITS.textChars) tooLong();
    return { ...section, body, renderedTitle, keep: Boolean(body || renderedTitle) };
  });
  // A retained child keeps its structural ancestors, without empty optional siblings.
  const ancestors = [], parents = sections.map((section, index) => { while (ancestors.length && sections[ancestors.at(-1)].level >= section.level) ancestors.pop(); const parent = ancestors.at(-1) ?? -1; ancestors.push(index); return parent; });
  for (let index = sections.length - 1; index >= 0; index--) if (sections[index].keep && parents[index] >= 0) sections[parents[index]].keep = true;
  let outputLength = 0;
  const text = sections.filter(section => section.keep).map((section, index) => { const title = section.renderedTitle ?? substitute(section.title).trim(), heading = title ? `${'#'.repeat(section.level + 2)} ${title}` : ''; outputLength += (index ? 2 : 0) + heading.length + (heading && section.body ? 2 : 0) + section.body.length; if (outputLength > PROMPT_TEMPLATE_LIMITS.textChars) tooLong(); return [heading, section.body].filter(Boolean).join('\n\n'); }).join('\n\n');
  if (!text.trim()) throw fail('Fill in a prompt field or add some outline content.');
  if (text.length > PROMPT_TEMPLATE_LIMITS.textChars) tooLong();
  return { text, template: { ...(template.id ? { id: template.id } : {}), title: template.title, ...(template.revision ? { revision: template.revision } : {}) }, values: { ...values } };
}

const section = (id, title, content, level = 0) => ({ id, title, content, level });
const builtin = (id, title, description, sections, fields) => ({ id: `builtin_${id}`, title, description, sections, ...(fields ? { fields } : {}), revision: 1, builtin: true, deleted: false });
const builtins = [
  builtin('task', 'Clear task', 'A goal, useful context and a clear result.', [section('goal', 'Goal', '{{task}}'), section('context', 'Context', '{{context}}'), section('constraints', 'Constraints', '{{constraints}}'), section('result', 'Deliverable', '{{deliverable}}'), section('method', 'Working approach', 'Choose the tools suited to this task. Complete the work, verify the result, and report concrete outcomes and remaining limitations.')]),
  builtin('build', 'Build something', 'Turn an idea into a working, checked result.', [section('goal', 'Build', '{{task}}'), section('context', 'Existing project', '{{context}}'), section('requirements', 'Requirements', '{{requirements}}'), section('constraints', 'Constraints', '{{constraints}}'), section('done', 'Done means', '{{done_when}}'), section('approach', 'Approach', 'Inspect the current project and choose appropriate tools before changing it. Implement the complete requested behavior, check the important paths, and explain how to run or use the result.')]),
  builtin('fix', 'Fix a problem', 'Reproduce a failure and check the repair.', [section('goal', 'Problem', '{{task}}'), section('expected', 'Expected behavior', '{{expected}}'), section('actual', 'What happens', '{{actual}}'), section('context', 'Reproduction and context', '{{context}}'), section('method', 'Approach', 'Trace the cause using current evidence. Make a focused repair, verify the original failure and relevant neighboring behavior, and report what changed and what was tested.')]),
  builtin('research', 'Research', 'Answer a question using evidence and useful comparisons.', [section('question', 'Question', '{{task}}'), section('context', 'Context', '{{context}}'), section('scope', 'Scope', '{{scope}}'), section('deliverable', 'Useful result', '{{deliverable}}'), section('method', 'Evidence', 'Choose suitable sources and tools. Distinguish verified facts from inference, compare meaningful alternatives, cite supporting sources, and make uncertainty clear.')]),
  builtin('decision', 'Make a decision', 'Compare options against the outcome that matters.', [section('goal', 'Decision', '{{task}}'), section('options', 'Options', '{{options}}'), section('criteria', 'What matters', '{{criteria}}'), section('context', 'Context and constraints', '{{context}}'), section('result', 'Result', 'Compare the tradeoffs against the stated criteria. Recommend a course of action with supporting evidence, assumptions, and a concrete next step.')]),
  builtin('workflow', 'Create a workflow', 'Define repeatable work, triggers and completion checks.', [section('goal', 'Outcome', '{{task}}'), section('trigger', 'When it runs', '{{trigger}}'), section('inputs', 'Inputs and connections', '{{inputs}}'), section('steps', 'Steps or agents', '{{steps}}'), section('done', 'Completion checks', '{{done_when}}'), section('method', 'Execution', 'Inspect the available models, tools and saved configuration. Build the workflow through BLACKICE tools, verify its settings and trigger behavior, and report the actual saved receipt. Preserve user choices about concurrency and retries.')]),
  builtin('root_cause_fix', 'Root-cause bug hunt', 'Isolate the underlying defect from evidence, patch the cause (not symptoms), and prove it with an observable check.', [
    section('symptom', 'Observed failure', '{{task}}'),
    section('repro', 'Exact reproduction & environment', '{{repro}}'),
    section('scope', 'Scope & boundaries', '{{boundaries}}'),
    section('gate', 'Observable verification gate', '{{verification}}'),
    section('protocol', 'Execution protocol', '1. Inspect primary source files and live state before editing; cite exact file:line locations for the root cause.\n2. Fix the underlying mechanism rather than masking symptoms or adding speculative fallbacks.\n3. Add or update a regression test that fails before the fix and passes after.\n4. Run the verification gate and report exact command/test results, modified files, and any remaining edge cases.'),
  ], [
    { key: 'task', label: 'Observed failure', hint: 'Exact error message, broken state, or unexpected behavior.' },
    { key: 'repro', label: 'Reproduction & environment', hint: 'Steps, inputs, provider/model, branch, or URL that trigger it.' },
    { key: 'boundaries', label: 'Scope & boundaries', hint: 'What must not be changed or shipped yet.', options: [
      { label: 'Install locally only', text: 'Sync to the local install for testing, but do not commit, push, or release.' },
      { label: 'Minimal diff', text: 'Keep the patch strictly scoped to the root cause; no unrelated refactors or formatting churn.' },
      { label: 'Plan first', text: 'Diagnose and report the root cause and patch plan first; wait for approval before editing files.' },
    ] },
    { key: 'verification', label: 'Verification gate', hint: 'Exact test command, UI state, or output that proves the bug is fixed.', options: [
      { label: 'Unit tests + syntax', text: 'Run targeted node --test suites plus node --check on every modified module; all must exit 0.' },
      { label: 'Live UI check', text: 'Verify the fix in the live BLACKICE UI after restart and confirm no console or server errors.' },
    ] },
  ]),
  builtin('patch_spec', 'Scoped patch & verify', 'Implement a bounded change with explicit invariants, non-goals, and an executable pass/fail check.', [
    section('goal', 'Change to make', '{{task}}'),
    section('files', 'Files or modules in scope', '{{files_in_scope}}'),
    section('invariants', 'Invariants that must stay true', '{{invariants}}'),
    section('nongoals', 'Non-goals (do not touch)', '{{non_goals}}'),
    section('check', 'Pass/fail verification', '{{verification}}'),
    section('protocol', 'Execution protocol', 'Read all in-scope files before editing. Keep changes strictly within scope and preserve every stated invariant. After editing, run the pass/fail verification and syntax checks, inspect the diff, and report only verified outcomes.'),
  ], [
    { key: 'task', label: 'Change to make', hint: 'Concrete behavior to add or change.' },
    { key: 'files_in_scope', label: 'Files in scope', hint: 'Exact paths or subsystems allowed to change.' },
    { key: 'invariants', label: 'Invariants', hint: 'Existing contracts, schemas, or behaviors that must not break.' },
    { key: 'non_goals', label: 'Non-goals', hint: 'Adjacent work to leave alone.', options: [
      { label: 'No commit or release', text: 'Do not commit, push, bump versions, or publish a release.' },
      { label: 'No schema breaking changes', text: 'Keep existing persisted JSON schemas and API response shapes backward-compatible.' },
    ] },
    { key: 'verification', label: 'Pass/fail check', hint: 'Command or observable state that defines done.' },
  ]),
  builtin('intel_assessment', 'Intelligence assessment (ICD-203)', 'Structured analytical judgment with competing hypotheses, Admiralty source ratings, and reversal indicators.', [
    section('kiq', 'Key Intelligence Question (KIQ)', '{{task}}'),
    section('scope', 'Timeframe, actors & scope', '{{scope}}'),
    section('hypotheses', 'Competing hypotheses to test', '{{hypotheses}}'),
    section('sources', 'Primary sources or constraints', '{{sources}}'),
    section('deliverable', 'Output & rigor level', '{{rigor}}'),
    section('protocol', 'Tradecraft standard', 'Separate verified facts (with Admiralty source reliability A-F and info credibility 1-6) from analytical judgments. Explicitly test at least two competing hypotheses (ACH) and highlight the most diagnostic evidence. State each key judgment with an ICD-203 likelihood term, confidence level, key assumptions, and concrete observable indicators that would overturn the assessment.'),
  ], [
    { key: 'task', label: 'Key Intelligence Question', hint: 'The specific analytical question that drives a decision.' },
    { key: 'scope', label: 'Timeframe & scope', hint: 'Actors, geography, time horizon, and what is out of scope.' },
    { key: 'hypotheses', label: 'Competing hypotheses', hint: 'Optional candidate explanations or scenarios to pit against each other.' },
    { key: 'rigor', label: 'Analytical depth (ontology)', options: [
      { label: 'L1 · Rapid Triage', text: 'Set brief.depth="triage". Observable bar: brief (kiq, bluf, overallConfidence), >=3 faceted items with notes (>=1 key-judgment), and 0 unanswered SAT method steps.' },
      { label: 'L2 · Structured Tradeoff', text: 'Set brief.depth="structured". Observable bar: brief (+overallLikelihood), >=6 decomposed items (maxDepth>=1, >=70% roles/notes), >=2 competing hypotheses/alternatives, >=1 assumption, >=1 supports + >=1 contradicts link, and >=1 completed SAT method (100% steps answered).' },
      { label: 'L3 · Full ICD-203 Assessment', text: 'Set brief.depth="icd203". Observable bar: complete brief (+caveats), >=8 decomposed items (>=80% roles/notes), calibrated key-judgment (confidence + likelihood), >=2 competing hypotheses, >=1 contradicts + >=1 diagnostic:true link, >=2 indicators, >=1 collection-gap, Admiralty-rated sources + grounded quotes, and >=2 complementary completed SAT methods.' },
      { label: 'L4 · Adversarial Red-Team', text: 'Set brief.depth="adversarial". Observable bar: all L3 ICD-203 criteria PLUS >=12 items (maxDepth>=2), >=3 competing hypotheses (including an adversarial/null/deception branch), >=2 contradicts + >=2 diagnostic:true links, >=2 Admiralty-rated sources, >=3 reversal indicators, >=3 completed SAT methods (including Devil\'s Advocacy/Premortem/Red Team), and >=1 saved checkpoint before synthesis.' },
    ] },
  ]),
  builtin('red_team', 'Adversarial red-team review', 'Stress-test a design, diff, or plan to find real failure modes, silent edge cases, and broken assumptions.', [
    section('target', 'Artifact, diff, or plan to attack', '{{task}}'),
    section('threat', 'Failure modes to hunt', '{{failure_modes}}'),
    section('context', 'Runtime & operational context', '{{context}}'),
    section('output', 'Actionable output', '{{action_mode}}'),
    section('protocol', 'Review standard', 'Skip praise and style nits. Report only concrete, reproducible, or structurally real defects ranked by severity (Critical / High / Medium). For each finding, cite: (1) exact file:line or section, (2) concrete failure input or sequence, (3) root cause, and (4) minimal fix. If no high-severity flaws exist, say so plainly.'),
  ], [
    { key: 'task', label: 'Target to review', hint: 'Branch, diff, file paths, architecture spec, or workflow.' },
    { key: 'failure_modes', label: 'Failure modes to hunt', options: [
      { label: 'State races & partial enforcement', text: 'Focus on state races, stale caches, half-enforced flags, and silent fallback bugs.' },
      { label: 'Security & boundaries', text: 'Focus on auth/trust boundaries, injection, secret leakage, and privilege escalation.' },
      { label: 'Empty/malformed outputs', text: 'Focus on swallowed errors, empty responses, schema drift, and unhandled provider quirks.' },
    ] },
    { key: 'action_mode', label: 'Action mode', options: [
      { label: 'Findings only', text: 'Report ranked findings only; do not edit files.' },
      { label: 'Findings + fix Critical/High', text: 'Report all findings, then patch Critical and High issues and run verification tests.' },
    ] },
  ]),
  builtin('evidence_audit', 'Evidence-only codebase audit', 'Answer a technical question from actual source and runtime state with file:line citations and zero guessing.', [
    section('question', 'Exact question to answer', '{{task}}'),
    section('targets', 'Starting paths, symbols, or logs', '{{targets}}'),
    section('unknowns', 'What to prove or rule out', '{{prove_or_rule_out}}'),
    section('protocol', 'Grounding rule', 'Read the actual source code, config, or runtime output — never infer behavior from filenames, comments, or memory alone. Cite exact file:line ranges or verbatim output for every claim. Separate directly observed facts from remaining unknowns, and do not modify files.'),
  ], [
    { key: 'task', label: 'Exact question', hint: 'A concrete "how does X actually behave when Y?" question.' },
    { key: 'targets', label: 'Starting paths or symbols', hint: 'Optional files, functions, endpoints, or log paths to inspect first.' },
    { key: 'prove_or_rule_out', label: 'Prove or rule out', hint: 'Specific hypothesis or suspected mechanism to confirm or falsify.' },
  ]),
];
for (const item of DRAW_PROMPT_TEMPLATES) builtins.push(item);
for (const item of builtins) {
  for (const itemSection of item.sections) Object.freeze(itemSection);
  Object.freeze(item.sections);
  if (item.fields) {
    for (const field of item.fields) {
      if (field.options) { for (const opt of field.options) Object.freeze(opt); Object.freeze(field.options); }
      Object.freeze(field);
    }
    Object.freeze(item.fields);
  }
  Object.freeze(item);
}
export const BUILTIN_PROMPT_TEMPLATES = Object.freeze(builtins);
