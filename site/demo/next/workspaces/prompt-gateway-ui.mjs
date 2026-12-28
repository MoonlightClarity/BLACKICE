/**
 * Per-route Prompt Gateway control for Config (Accounts & API connections).
 * Off by default; enabling requires explicit confirmation of compatibility,
 * tool trade-offs, and Terms of Service risks; one click turns it off again.
 * When enabled, exposes per-route wire/generation overrides (temperature, topP,
 * maxOutputTokens, thinkingConfig / reasoning effort, outbound payload capture).
 */

export const PROMPT_GATEWAY_RISKS = Object.freeze([
  'Compatibility: modifies outgoing requests BLACKICE sends to this provider. Some providers or updates may reject modified requests or behave unexpectedly.',
  'Tools trade-off: stripping vendor prompts and built-in tool declarations may unbreak tool conflicts, but may break provider-native tools.',
  'Automated checks & account risk: regardless of whether modified requests violate a provider\'s Terms of Service or not, automated anomaly or abuse-detection checks can still flag altered client traffic. That can lead to throttling, temporary blocks, or account suspension that BLACKICE cannot undo.',
  'Anthropic & raw CoT capture: it is recommended not to enable raw CoT capture for Anthropic.',
]);

export const PROVIDER_TOOL_DEFINITIONS = Object.freeze({
  search_web: 'Provider built-in web search — lets the model query live web results through the vendor search backend.',
  web_search: 'Provider built-in web search (OpenAI/Codex/MiniMax) — searches the live web via the provider backend.',
  web_fetch: 'Provider built-in URL fetcher (MiniMax) — downloads and reads content from a webpage URL.',
  run_code: 'MiniMax Code Programmatic Tool Calling (PTC) runner — required to invoke BLACKICE MCP tools (await tools.<name>) when MiniMax PTC mode is enabled.',
  tool_search: 'MiniMax on-demand tool discovery — searches MiniMax harness tools and integrations.',
  skill: 'MiniMax local/plugin skill loader — loads MiniMax CLI skill instructions.',
  ask_user: 'MiniMax CLI interactive question prompt — pauses for MiniMax CLI user input.',
  task: 'MiniMax child subagent launcher — spawns a MiniMax CLI subagent.',
  task_append: 'MiniMax child subagent follow-up — sends follow-up instructions to a MiniMax CLI subagent.',
  website_deploy: 'MiniMax public web deployment — publishes local files to a public URL.',
  get_goal: 'MiniMax CLI goal reader — inspects MiniMax CLI thread goal state.',
  update_goal: 'MiniMax CLI goal updater — mutates MiniMax CLI thread goal state.',
  request_feature_enable: 'MiniMax CLI feature enable prompt — requests enabling a MiniMax desktop feature.',
  WebSearch: 'Provider built-in web search (Claude) — searches the live web via Anthropic search.',
  google_search: 'Google Search grounding — lets Gemini query Google Search directly on the server side.',
  read_url_content: 'Provider URL fetcher (Gemini) — downloads and reads text from a webpage URL.',
  WebFetch: 'Provider URL fetcher (Claude) — fetches and summarizes a webpage URL.',
  url_context: 'Gemini URL context — lets Gemini ingest and analyze URLs directly on the server side.',
  read_file: 'Provider native file reader — reads local files (note: BLACKICE already provides its own workspace file tools).',
  Read: 'Claude native file reader — reads files from disk (BLACKICE already provides workspace file tools).',
  view_file: 'Provider native file viewer — reads text or media files.',
  write_to_file: 'Provider native file writer — creates or overwrites files on disk.',
  Write: 'Claude native file writer — creates or overwrites files on disk.',
  Edit: 'Claude native file editor — applies targeted text edits to a file.',
  replace_file_content: 'Provider native file patcher — replaces targeted lines in a file.',
  grep_search: 'Provider native text search — searches file contents with patterns.',
  Grep: 'Claude native text search — searches file contents with ripgrep.',
  Glob: 'Claude native file finder — locates files matching glob patterns.',
  find_by_name: 'Provider native file finder — locates files by name pattern.',
  run_command: 'Provider native shell runner — executes terminal commands in the vendor tool schema.',
  Bash: 'Claude native shell runner — executes shell commands.',
  execute_command: 'Provider native command runner — executes commands in the provider runtime.',
  code_execution: 'Provider server-side code sandbox — executes Python/code remotely on the vendor server.',
  computer: 'Provider GUI/computer-use tool — lets the model send clicks, keystrokes, and inspect screenshots.',
  computer_use: 'Provider GUI/computer-use tool — lets the model control a desktop environment.',
  '*': 'Wildcard: allows EVERY provider-native tool schema through while still keeping BLACKICE as the sole system prompt.',
});

export function describeProviderTool(name, observedDescription = '', providerId = '') {
  const key = String(name || '').trim();
  if (!key) return '';
  if (observedDescription && String(observedDescription).trim()) {
    return `${key}: ${String(observedDescription).trim()}`;
  }
  if (Object.hasOwn(PROVIDER_TOOL_DEFINITIONS, key)) {
    return `${key}: ${PROVIDER_TOOL_DEFINITIONS[key]}`;
  }
  const lowerMatch = Object.keys(PROVIDER_TOOL_DEFINITIONS).find(k => k.toLowerCase() === key.toLowerCase());
  if (lowerMatch) return `${key}: ${PROVIDER_TOOL_DEFINITIONS[lowerMatch]}`;
  if (key.endsWith('*') && key.length > 1) {
    return `${key}: Prefix wildcard — allows any provider-native tool whose name starts with "${key.slice(0, -1)}".`;
  }
  return `${key}: Provider-native tool schema${providerId ? ` exposed by ${providerId}` : ''} (toggle ON to allow it through while keeping BLACKICE as the sole system prompt).`;
}

export const DEFAULT_ALLOWED_PROVIDER_TOOLS = Object.freeze({
  'google-account': Object.freeze(['search_web', 'read_url_content', 'google_search', 'url_context']),
  'claude-code-account': Object.freeze(['WebSearch', 'WebFetch']),
  'codex': Object.freeze(['web_search', 'view_image']),
  'minimax-account': Object.freeze(['web_search', 'web_fetch', 'run_code', 'tool_search']),
});

export function defaultAllowedProviderToolsFor(providerId = '') {
  const id = typeof providerId === 'string' ? providerId.trim() : '';
  return DEFAULT_ALLOWED_PROVIDER_TOOLS[id] ? [...DEFAULT_ALLOWED_PROVIDER_TOOLS[id]] : [];
}

export const PROVIDER_TOOL_SUGGESTIONS = Object.freeze([
  ['search_web', 'search_web (Gemini)'],
  ['read_url_content', 'read_url_content (Gemini)'],
  ['read_file', 'read_file'],
  ['grep_search', 'grep_search'],
  ['run_command', 'run_command'],
  ['WebSearch', 'WebSearch (Claude)'],
  ['WebFetch', 'WebFetch (Claude)'],
  ['Read', 'Read (Claude)'],
  ['Bash', 'Bash (Claude)'],
  ['web_search', 'web_search (Codex / MiniMax)'],
  ['web_fetch', 'web_fetch (MiniMax)'],
  ['run_code', 'run_code (MiniMax)'],
  ['*', '* (all provider schemas)'],
]);

/**
 * Research-backed premade Prompt Gateway templates shared by Config and Chat.
 * Deliberately omits reasoning/thinking level so Chat's Reasoning selector remains the single source of truth.
 */
export const GATEWAY_PRESETS = Object.freeze([
  Object.freeze({
    id: 'coding_math',
    label: 'Coding & Math (Deterministic)',
    summary: 'temp=0.0, topP=0.95',
    basis: 'DeepSeek API official docs (temp 0.0 for Coding/Math) and OpenAI/Anthropic guidance (0.0–0.2 for syntax-critical code, diffs, and math).',
    cfg: Object.freeze({ temperature: 0, topP: 0.95 }),
  }),
  Object.freeze({
    id: 'strict_json',
    label: 'Data Extraction / Strict JSON',
    summary: 'temp=0.0, JSON mode',
    basis: 'Official OpenAI, Anthropic, and Gemini decoding guidance: greedy decoding (temp=0) + native JSON mode eliminates formatting drift and parse errors.',
    cfg: Object.freeze({ temperature: 0, responseMimeType: 'application/json' }),
  }),
  Object.freeze({
    id: 'analytical_research',
    label: 'Analytical / Research (Balanced)',
    summary: 'temp=0.3, topP=0.9',
    basis: 'Empirical decoding benchmarks: low-moderate temperature (0.3) with nucleus 0.9 preserves factual precision and natural synthesis without mechanical phrasing.',
    cfg: Object.freeze({ temperature: 0.3, topP: 0.9 }),
  }),
  Object.freeze({
    id: 'general_chat',
    label: 'General Chat & Translation',
    summary: 'temp=0.7, topP=0.95',
    basis: 'Balanced everyday decoding for natural conversation, writing, summarization, and translation without excessive drift.',
    cfg: Object.freeze({ temperature: 0.7, topP: 0.95 }),
  }),
  Object.freeze({
    id: 'min_p_coherent',
    label: 'Min-P Coherent (DeepSeek / Open-Weights)',
    summary: 'temp=0.8, minP=0.05',
    basis: 'Nguyen et al. (ICLR 2025, arXiv:2407.01082): recommends min_p 0.05–0.1 as the primary truncation sampler without stacking top_p (avoids double-normalization; outperforms top_p on GPQA/GSM8K).',
    cfg: Object.freeze({ temperature: 0.8, minP: 0.05 }),
  }),
  Object.freeze({
    id: 'creative_divergent',
    label: 'Creative / Divergent (High-Temp Min-P)',
    summary: 'temp=1.2, minP=0.08, pres=0.25',
    basis: 'Nguyen et al. (ICLR 2025) high-temperature Min-P regime (temp > 1.0, p_base 0.05–0.1) paired with light presence penalty (0.25) for diverse vocabulary without incoherence.',
    cfg: Object.freeze({ temperature: 1.2, minP: 0.08, presencePenalty: 0.25 }),
  }),
  Object.freeze({
    id: 'brainstorm_high_entropy',
    label: 'Brainstorming / High-Novelty',
    summary: 'temp=1.3, topP=0.95, freq=0.2, pres=0.4',
    basis: 'DeepSeek high-creativity temperature regime (1.3) paired with frequency & presence penalties to encourage fresh concepts and avoid repetitive phrasing.',
    cfg: Object.freeze({ temperature: 1.3, topP: 0.95, frequencyPenalty: 0.2, presencePenalty: 0.4 }),
  }),
  Object.freeze({
    id: 'anti_loop_reasoning',
    label: 'Anti-Loop / Long Reasoning',
    summary: 'temp=0.6, minP=0.05, rep=1.08, sanitize=on',
    basis: 'Light multiplicative repetition penalty (1.05–1.15) + min_p 0.05 breaks degenerate CoT loops on Compatible/vLLM/DeepSeek servers while sanitizeParams prevents upstream 400s.',
    cfg: Object.freeze({ temperature: 0.6, minP: 0.05, repetitionPenalty: 1.08, sanitizeParams: true }),
  }),
  Object.freeze({
    id: 'lean_low_latency',
    label: 'Fast / Concise Replies',
    summary: 'temp=0.2, topP=0.85, maxOut=1024, thoughts=off',
    basis: 'Focused low-variance decoding with a compact 1,024-token ceiling and raw thought capture disabled for quick, concise responses.',
    cfg: Object.freeze({ temperature: 0.2, topP: 0.85, maxOutputTokens: 1024, includeThoughts: false }),
  }),
]);

const PRESET_MANAGED_KEYS = [
  'temperature', 'topP', 'topK', 'minP',
  'frequencyPenalty', 'presencePenalty', 'repetitionPenalty',
  'responseMimeType', 'stopSequences', 'assistantPrefill',
];

export function applyGatewayPreset(currentCfg, preset) {
  const next = { ...(currentCfg && typeof currentCfg === 'object' ? currentCfg : {}) };
  if (preset?.custom) {
    // Custom presets capture the user's full wire configuration.
    return { ...(preset.cfg || {}) };
  }
  for (const key of PRESET_MANAGED_KEYS) delete next[key];
  return { ...next, ...(preset?.cfg || {}) };
}

export function allGatewayPresets(customPresets = []) {
  const custom = Array.isArray(customPresets)
    ? customPresets.filter(p => p && typeof p.id === 'string' && typeof p.label === 'string' && p.cfg && typeof p.cfg === 'object').map(p => ({ ...p, custom: true }))
    : [];
  return [...GATEWAY_PRESETS, ...custom];
}

export function matchGatewayPresetId(cfg, customPresets = []) {
  if (!cfg || typeof cfg !== 'object') return '';
  const eq = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const custom = Array.isArray(customPresets) ? customPresets : [];
  for (const preset of custom) {
    if (!preset?.cfg) continue;
    const keys = new Set([...Object.keys(cfg), ...Object.keys(preset.cfg)]);
    if ([...keys].every(k => eq(cfg[k], preset.cfg[k]))) return preset.id;
  }
  for (const preset of GATEWAY_PRESETS) {
    const checkKeys = new Set([...PRESET_MANAGED_KEYS, ...Object.keys(preset.cfg || {})]);
    if ([...checkKeys].every(k => eq(cfg[k], preset.cfg[k]))) return preset.id;
  }
  return '';
}

export function populateGatewayPresetSelect(selectEl, customPresets = [], activeId = '') {
  if (!selectEl) return;
  const doc = selectEl.ownerDocument;
  selectEl.innerHTML = '';
  const placeholder = doc.createElement('option');
  placeholder.value = '';
  placeholder.textContent = activeId ? 'Choose preset…' : 'Custom / choose preset…';
  selectEl.append(placeholder);
  const builtInGroup = doc.createElement('optgroup');
  builtInGroup.label = 'Built-in presets (research-backed)';
  for (const preset of GATEWAY_PRESETS) {
    const opt = doc.createElement('option');
    opt.value = preset.id;
    opt.textContent = `${preset.label} (${preset.summary})`;
    opt.title = preset.basis;
    builtInGroup.append(opt);
  }
  selectEl.append(builtInGroup);
  const custom = Array.isArray(customPresets) ? customPresets.filter(p => p && p.id && p.label) : [];
  if (custom.length) {
    const customGroup = doc.createElement('optgroup');
    customGroup.label = 'My custom presets';
    for (const preset of custom) {
      const opt = doc.createElement('option');
      opt.value = preset.id;
      opt.textContent = `${preset.label} (${preset.summary || 'custom'})`;
      opt.title = `Custom preset: ${preset.summary || ''}`;
      customGroup.append(opt);
    }
    selectEl.append(customGroup);
  }
  selectEl.value = activeId || '';
}

function confirmEnableDialog(doc, routeLabel) {
  return new Promise(resolve => {
    const dialog = doc.createElement('dialog');
    dialog.className = 'next-card';
    dialog.style.maxWidth = '540px';
    dialog.style.padding = '20px';
    dialog.setAttribute('aria-label', 'Confirm enabling Prompt Gateway');

    const title = doc.createElement('h3');
    title.textContent = `Enable Prompt Gateway for ${routeLabel}?`;
    const intro = doc.createElement('p');
    intro.className = 'next-help';
    intro.textContent = 'Prompt Gateway changes outgoing requests so BLACKICE is the only source of the system prompt for this route. Review these trade-offs before enabling:';

    const list = doc.createElement('ul');
    list.style.paddingLeft = '20px';
    list.style.margin = '10px 0';
    for (const item of PROMPT_GATEWAY_RISKS) {
      const li = doc.createElement('li');
      li.style.marginBottom = '8px';
      li.textContent = item;
      list.append(li);
    }

    const note = doc.createElement('p');
    note.className = 'next-help';
    note.textContent = 'This setting stays off by default and is never enabled by updates. You can turn it off in one click at any time to restore normal traffic.';

    const actions = doc.createElement('div');
    actions.className = 'next-row';
    actions.style.marginTop = '14px';
    const cancel = doc.createElement('button');
    cancel.type = 'button';
    cancel.textContent = 'Cancel (keep off)';
    const confirm = doc.createElement('button');
    confirm.type = 'button';
    confirm.className = 'next-primary';
    confirm.textContent = `I understand — enable for ${routeLabel}`;

    let settled = false;
    const finish = accepted => {
      if (settled) return;
      settled = true;
      try { if (dialog.open) dialog.close(); } catch {}
      dialog.remove();
      resolve(accepted);
    };

    cancel.addEventListener('click', () => finish(false));
    confirm.addEventListener('click', () => finish(true));
    dialog.addEventListener('cancel', event => { event.preventDefault(); finish(false); });
    actions.append(cancel, confirm);
    dialog.append(title, intro, list, note, actions);
    doc.body.append(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
  });
}

function makeLabeledField(doc, labelText, inputEl) {
  const label = doc.createElement('label');
  label.className = 'next-field';
  label.style.minWidth = '150px';
  label.style.flex = '1 1 150px';
  const span = doc.createElement('span');
  span.className = 'next-help';
  span.textContent = labelText;
  label.append(span, inputEl);
  return label;
}

function makeSelect(doc, options, id) {
  const select = doc.createElement('select');
  if (id) select.id = id;
  for (const [value, label] of options) {
    const opt = doc.createElement('option');
    opt.value = value;
    opt.textContent = label;
    select.append(opt);
  }
  return select;
}

function makeNumberInput(doc, { id, placeholder, min, max, step }) {
  const input = doc.createElement('input');
  input.type = 'number';
  if (id) input.id = id;
  if (placeholder) input.placeholder = placeholder;
  if (min !== undefined) input.min = String(min);
  if (max !== undefined) input.max = String(max);
  if (step !== undefined) input.step = String(step);
  return input;
}

function makeCheckbox(doc, labelText, id) {
  const label = doc.createElement('label');
  label.className = 'next-row';
  label.style.gap = '6px';
  label.style.alignItems = 'center';
  const input = doc.createElement('input');
  input.type = 'checkbox';
  if (id) input.id = id;
  const span = doc.createElement('span');
  span.className = 'next-help';
  span.textContent = labelText;
  label.append(input, span);
  return { label, input };
}

export function createPromptGatewayControl({
  doc,
  api,
  getProviderId,
  getLabel,
  getEnabled,
  getConfig,
  getDefaultConfig,
  getCustomPresets,
  getObservedTools,
  onSaved,
  controlId,
}) {
  const wrap = doc.createElement('div');
  wrap.className = 'next-stack';
  wrap.style.marginTop = '10px';
  wrap.style.paddingTop = '10px';
  wrap.style.borderTop = '1px solid var(--border, rgba(255,255,255,0.12))';

  const row = doc.createElement('div');
  row.className = 'next-row';
  const badge = doc.createElement('span');
  badge.className = 'next-help';
  const toggleBtn = doc.createElement('button');
  toggleBtn.type = 'button';
  if (controlId) toggleBtn.id = controlId;
  row.append(toggleBtn, badge);

  const controlsDetails = doc.createElement('details');
  controlsDetails.className = 'next-chat-details';
  controlsDetails.style.marginTop = '6px';
  const controlsSummary = doc.createElement('summary');
  controlsSummary.textContent = 'Gateway wire controls (presets, sampling, steering, caching, provider tools)';
  controlsDetails.append(controlsSummary);

  const controlsBody = doc.createElement('div');
  controlsBody.className = 'next-stack';
  controlsBody.style.marginTop = '8px';
  controlsBody.style.gap = '10px';

  const idPrefix = controlId ? controlId + '-' : '';
  const makeSelect = (id, options, title = '') => {
    const sel = doc.createElement('select');
    sel.className = 'next-field';
    if (id) sel.id = id;
    if (title) sel.title = title;
    sel.style.minWidth = '130px';
    for (const [val, label] of options) {
      const opt = doc.createElement('option');
      opt.value = val;
      opt.textContent = label;
      sel.append(opt);
    }
    return sel;
  };
  const makeTextInput = (id, placeholder, title = '', width = '220px') => {
    const inp = doc.createElement('input');
    inp.type = 'text';
    inp.className = 'next-field';
    if (id) inp.id = id;
    inp.placeholder = placeholder;
    if (title) inp.title = title;
    inp.style.minWidth = width;
    return inp;
  };
  const makeGroup = (headingText, fields) => {
    const box = doc.createElement('div');
    box.className = 'next-stack';
    box.style.gap = '6px';
    const h = doc.createElement('div');
    h.className = 'next-help';
    h.style.fontWeight = '700';
    h.style.letterSpacing = '0.04em';
    h.style.textTransform = 'uppercase';
    h.textContent = headingText;
    const rowEl = doc.createElement('div');
    rowEl.className = 'next-row';
    rowEl.style.flexWrap = 'wrap';
    rowEl.style.gap = '10px';
    rowEl.append(...fields);
    box.append(h, rowEl);
    return box;
  };

  // Sampling & Decoding
  const tempInput = makeNumberInput(doc, { id: idPrefix ? idPrefix + 'temperature' : '', placeholder: 'Default', min: 0, max: 2, step: 0.05 });
  tempInput.title = 'Randomness (0 = near-deterministic, 1 = balanced, >1 = creative/divergent).';
  const topPInput = makeNumberInput(doc, { id: idPrefix ? idPrefix + 'top-p' : '', placeholder: 'Default', min: 0, max: 1, step: 0.05 });
  topPInput.title = 'Nucleus sampling: sample only from top tokens whose cumulative probability reaches P.';
  const topKInput = makeNumberInput(doc, { id: idPrefix ? idPrefix + 'top-k' : '', placeholder: 'Default', min: 1, max: 500, step: 1 });
  topKInput.title = 'Hard cap on candidate tokens per step (Gemini, Anthropic, Compatible).';
  const minPInput = makeNumberInput(doc, { id: idPrefix ? idPrefix + 'min-p' : '', placeholder: 'Default', min: 0, max: 1, step: 0.01 });
  minPInput.title = 'Dynamic floor relative to the top token probability (Compatible / vLLM / DeepSeek / llama.cpp).';
  const freqPenInput = makeNumberInput(doc, { id: idPrefix ? idPrefix + 'frequency-penalty' : '', placeholder: 'Default', min: -2, max: 2, step: 0.1 });
  freqPenInput.title = 'Penalizes tokens proportional to how often they already appeared (-2 to 2).';
  const presPenInput = makeNumberInput(doc, { id: idPrefix ? idPrefix + 'presence-penalty' : '', placeholder: 'Default', min: -2, max: 2, step: 0.1 });
  presPenInput.title = 'Flat penalty on any already-used token to encourage fresh topics (-2 to 2).';
  const repPenInput = makeNumberInput(doc, { id: idPrefix ? idPrefix + 'repetition-penalty' : '', placeholder: 'Default', min: 0.5, max: 2, step: 0.05 });
  repPenInput.title = 'Multiplicative anti-repetition factor (1.0 = off, 1.05–1.15 = light anti-loop; Compatible).';
  const seedInput = makeNumberInput(doc, { id: idPrefix ? idPrefix + 'seed' : '', placeholder: 'Random', min: -2147483648, max: 2147483647, step: 1 });
  seedInput.title = 'Best-effort deterministic sampling seed for reproducible A/B comparisons.';

  // Output, Stopping & Steering
  const maxOutInput = makeNumberInput(doc, { id: idPrefix ? idPrefix + 'max-output-tokens' : '', placeholder: 'Default', min: 1, max: 1000000, step: 1 });
  maxOutInput.title = 'Hard cap on generated tokens (includes internal CoT on reasoning models).';
  const respMimeSelect = makeSelect(idPrefix ? idPrefix + 'response-mime' : '', [
    ['', 'Provider default'],
    ['application/json', 'JSON object (application/json)'],
    ['text/plain', 'Plain text (text/plain)'],
  ], 'Force structured JSON mode where supported (Gemini, OpenAI Responses, Compatible).');
  const stopSeqInput = makeTextInput(idPrefix ? idPrefix + 'stop-sequences' : '', 'e.g. END, </answer>', 'Comma-separated strings that immediately halt generation (up to 8).', '210px');
  const prefillInput = makeTextInput(idPrefix ? idPrefix + 'assistant-prefill' : '', 'e.g. { or ## Verdict', 'Pre-fills the opening characters of the assistant reply (Anthropic & Compatible, user turns only).', '240px');

  // 3. Caching & CoT Budget (Reasoning/thinking level stays in Chat's Reasoning selector so there is no contradiction)
  const thinkingBudgetInput = makeNumberInput(doc, { id: idPrefix ? idPrefix + 'thinking-budget' : '', placeholder: 'Default', min: 0, max: 500000, step: 512 });
  thinkingBudgetInput.title = 'Optional hard CoT token budget cap (Gemini & Anthropic). Google Account/Gemini accepts 0–65535 (higher values are clamped automatically on the wire). Reasoning level stays exclusively in Chat\'s Reasoning selector.';
  const cacheKeyInput = makeTextInput(idPrefix ? idPrefix + 'cache-key' : '', 'e.g. project-alpha-v1', 'OpenAI prompt_cache_key for sticky prefix caching; also marks Anthropic tool list for ephemeral caching.', '210px');

  // 4. Provider Tool Schema Compatibility Layer (Auto-Detected per route)
  const allowedToolsInput = makeTextInput(idPrefix ? idPrefix + 'allowed-provider-tools' : '', 'Click detected tools above or enter *', 'Keep BLACKICE as the sole system prompt while selectively allowing these provider-native tool schemas through. Supports exact names, prefix*, or *. BLACKICE/MCP tools are always preserved.', '100%');
  allowedToolsInput.style.minWidth = '0';
  allowedToolsInput.style.maxWidth = '100%';
  allowedToolsInput.style.boxSizing = 'border-box';
  const toolChipRow = doc.createElement('div');
  toolChipRow.className = 'next-row';
  toolChipRow.style.flexWrap = 'wrap';
  toolChipRow.style.gap = '6px';
  toolChipRow.style.maxWidth = '100%';
  toolChipRow.style.minWidth = '0';
  toolChipRow.style.maxHeight = '124px';
  toolChipRow.style.overflowY = 'auto';
  toolChipRow.style.overflowX = 'hidden';
  toolChipRow.style.alignContent = 'flex-start';
  toolChipRow.style.padding = '4px 2px';
  const parseAllowedTools = () => [...new Set(allowedToolsInput.value.split(/\r?\n|,/).map(s => s.trim()).filter(Boolean))];
  let toolChipButtons = [];
  let lastToolChipKey = '';
  const syncToolChips = () => {
    const active = new Set(parseAllowedTools().map(s => s.toLowerCase()));
    for (const { toolName, btn } of toolChipButtons) {
      btn.className = active.has(toolName.toLowerCase()) ? 'next-primary' : '';
    }
  };
  const toolDefHint = doc.createElement('div');
  toolDefHint.className = 'next-help';
  toolDefHint.style.fontSize = '11.5px';
  toolDefHint.textContent = 'Hover or click any tool pill above to see what it does.';
  const renderObservedToolChips = providerId => {
    const observed = typeof getObservedTools === 'function' ? (getObservedTools(providerId) || []) : [];
    const key = providerId + ':' + observed.map(t => `${t.name}:${t.detected ? 1 : 0}`).join('|');
    if (key === lastToolChipKey) { syncToolChips(); return; }
    lastToolChipKey = key;
    toolChipRow.innerHTML = '';
    toolChipButtons = [];
    if (!observed.length) {
      const hint = doc.createElement('span');
      hint.className = 'next-help';
      hint.textContent = 'Auto-detects provider tools on the first request for this route · ';
      toolChipRow.append(hint);
    }
    const items = [
      ...observed.map(t => ({
        toolName: t.name,
        label: t.detected ? `● ${t.name}` : t.name,
        def: describeProviderTool(t.name, t.description || '', providerId),
        title: `${t.detected ? 'Auto-detected on this route — ' : ''}${describeProviderTool(t.name, t.description || '', providerId)}`,
      })),
      { toolName: '*', label: '* (all provider schemas)', def: describeProviderTool('*', '', providerId), title: describeProviderTool('*', '', providerId) },
    ];
    for (const item of items) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.textContent = item.label;
      btn.title = item.title;
      btn.style.fontSize = '11.5px';
      btn.style.padding = '3px 8px';
      const showDef = () => { toolDefHint.textContent = item.def; };
      btn.addEventListener('mouseenter', showDef);
      btn.addEventListener('focus', showDef);
      btn.addEventListener('click', () => {
        showDef();
        const list = parseAllowedTools();
        const idx = list.findIndex(x => x.toLowerCase() === item.toolName.toLowerCase());
        if (idx >= 0) list.splice(idx, 1);
        else list.push(item.toolName);
        allowedToolsInput.value = list.join(', ');
        syncToolChips();
      });
      toolChipRow.append(btn);
      toolChipButtons.push({ toolName: item.toolName, btn });
    }
    syncToolChips();
  };
  allowedToolsInput.addEventListener('input', syncToolChips);

  // Unified Built-in + Custom Preset selector (auto-applies & saves, supports creating/deleting custom presets)
  const presetsRow = doc.createElement('div');
  presetsRow.className = 'next-row';
  presetsRow.style.flexWrap = 'wrap';
  presetsRow.style.alignItems = 'center';
  presetsRow.style.gap = '6px';
  const presetsLabel = doc.createElement('span');
  presetsLabel.className = 'next-help';
  presetsLabel.textContent = 'Preset:';
  const presetSelect = doc.createElement('select');
  presetSelect.className = 'next-field';
  presetSelect.style.minWidth = '240px';
  presetSelect.title = 'Apply a built-in research-backed preset or one of your saved custom presets.';
  const presetNameInput = doc.createElement('input');
  presetNameInput.type = 'text';
  presetNameInput.className = 'next-field';
  presetNameInput.placeholder = 'New preset name…';
  presetNameInput.maxLength = 80;
  presetNameInput.hidden = true;
  presetNameInput.style.width = '160px';
  const savePresetBtn = doc.createElement('button');
  savePresetBtn.type = 'button';
  savePresetBtn.textContent = 'Save preset';
  savePresetBtn.title = 'Save current wire controls as a reusable custom preset.';
  const deletePresetBtn = doc.createElement('button');
  deletePresetBtn.type = 'button';
  deletePresetBtn.textContent = 'Delete preset';
  deletePresetBtn.hidden = true;
  deletePresetBtn.title = 'Delete the selected custom preset.';
  const readCustomPresets = () => (typeof getCustomPresets === 'function' ? (getCustomPresets() || []) : []);
  const syncPresetDropdown = cfg => {
    const custom = readCustomPresets();
    const matchedId = matchGatewayPresetId(cfg, custom);
    populateGatewayPresetSelect(presetSelect, custom, matchedId);
    deletePresetBtn.hidden = !custom.some(p => p.id === matchedId);
  };
  presetSelect.addEventListener('change', async () => {
    const pid = getProviderId();
    const chosen = allGatewayPresets(readCustomPresets()).find(p => p.id === presetSelect.value);
    if (!chosen || !pid || busy) return;
    const merged = applyGatewayPreset(readInputsAsConfig(), chosen);
    lastSyncedKey = '';
    syncInputsFromConfig(pid, merged);
    busy = true;
    message = `Applying "${chosen.label}"…`;
    feedback.textContent = message;
    try {
      const saved = await api('/api/runtime/settings/prompt-gateway/config', 'POST', { providerId: pid, config: merged });
      lastSyncedKey = '';
      message = `Applied & saved "${chosen.label}" (${chosen.summary}) for this route.`;
      onSaved?.(saved);
    } catch (error) {
      message = error?.message || 'Could not apply preset.';
    } finally {
      busy = false;
      render();
    }
  });
  const commitCustomPreset = async () => {
    const label = presetNameInput.value.trim();
    if (!label) { presetNameInput.focus(); return; }
    const cfg = readInputsAsConfig();
    if (!Object.keys(cfg).length) {
      message = 'Set at least one Prompt Gateway parameter before saving a custom preset.';
      feedback.textContent = message;
      return;
    }
    busy = true;
    message = `Saving custom preset "${label}"…`;
    feedback.textContent = message;
    try {
      const saved = await api('/api/runtime/settings/prompt-gateway/presets', 'POST', { label, cfg });
      presetNameInput.value = '';
      presetNameInput.hidden = true;
      savePresetBtn.textContent = 'Save preset';
      message = `Saved custom preset "${label}" — available in Config and Chat.`;
      onSaved?.(saved);
    } catch (error) {
      message = error?.message || 'Could not save custom preset.';
    } finally {
      busy = false;
      render();
    }
  };
  savePresetBtn.addEventListener('click', () => {
    if (busy) return;
    if (presetNameInput.hidden) {
      presetNameInput.hidden = false;
      savePresetBtn.textContent = 'Confirm save';
      presetNameInput.focus();
    } else {
      void commitCustomPreset();
    }
  });
  presetNameInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); void commitCustomPreset(); }
    if (e.key === 'Escape') { presetNameInput.hidden = true; presetNameInput.value = ''; savePresetBtn.textContent = 'Save preset'; }
  });
  deletePresetBtn.addEventListener('click', async () => {
    const id = presetSelect.value;
    if (!id || busy) return;
    busy = true;
    message = 'Deleting custom preset…';
    feedback.textContent = message;
    try {
      const saved = await api('/api/runtime/settings/prompt-gateway/presets/' + encodeURIComponent(id), 'DELETE');
      message = 'Deleted custom preset.';
      onSaved?.(saved);
    } catch (error) {
      message = error?.message || 'Could not delete custom preset.';
    } finally {
      busy = false;
      render();
    }
  });
  presetsRow.append(presetsLabel, presetSelect, presetNameInput, savePresetBtn, deletePresetBtn);

  const samplingGroup = makeGroup('1. Sampling & Decoding', [
    makeLabeledField(doc, 'Temperature (0–2)', tempInput),
    makeLabeledField(doc, 'Top P (0–1)', topPInput),
    makeLabeledField(doc, 'Top K (1–500)', topKInput),
    makeLabeledField(doc, 'Min P (0–1)', minPInput),
    makeLabeledField(doc, 'Freq penalty (-2..2)', freqPenInput),
    makeLabeledField(doc, 'Pres penalty (-2..2)', presPenInput),
    makeLabeledField(doc, 'Rep penalty (0.5–2)', repPenInput),
    makeLabeledField(doc, 'Seed (int32)', seedInput),
  ]);
  const steeringGroup = makeGroup('2. Output Budget, Stopping & Steering', [
    makeLabeledField(doc, 'Max output tokens', maxOutInput),
    makeLabeledField(doc, 'Response format', respMimeSelect),
    makeLabeledField(doc, 'Stop sequences', stopSeqInput),
    makeLabeledField(doc, 'Assistant prefill', prefillInput),
  ]);
  const reasoningGroup = makeGroup('3. Caching & CoT Budget (Reasoning level stays in Chat)', [
    makeLabeledField(doc, 'CoT token budget cap', thinkingBudgetInput),
    makeLabeledField(doc, 'Prompt cache key', cacheKeyInput),
  ]);
  const compatToolsGroup = makeGroup('4. Provider Tool Schema Compatibility Layer (Auto-Detected)', [
    toolChipRow,
    toolDefHint,
    makeLabeledField(doc, 'Allowed provider tools (keeps BLACKICE sole system prompt)', allowedToolsInput),
  ]);

  const includeThoughtsCheck = makeCheckbox(doc, 'Capture wire thinking trace (sets includeThoughts: true on Google/Antigravity; summaries on closed-weight APIs, raw CoT on open-weight)', idPrefix ? idPrefix + 'include-thoughts' : '');
  includeThoughtsCheck.label.title = 'Sets includeThoughts: true on Google/Antigravity outbound requests and records reasoning/summary streams returned on the wire. Hosted closed-weight APIs (Gemini, Claude 4+, OpenAI) return provider-synthesized thinking summaries; open-weight models (DeepSeek, MiniMax, Gemma, gpt-oss) return raw CoT.';
  const capturePayloadCheck = makeCheckbox(doc, 'Capture client-side outbound systemInstruction & generationConfig in Chat trace', idPrefix ? idPrefix + 'capture-payload' : '');
  const saveWireTranscriptCheck = makeCheckbox(doc, 'Save full client-side wire JSONL transcript to disk (opt-in; cleanable in Storage & Data)', idPrefix ? idPrefix + 'save-wire-transcript' : '');
  saveWireTranscriptCheck.label.title = 'OFF by default to save disk space. Writes complete client-side outbound JSON + raw inbound SSE stream (auth headers redacted) to data/wire-transcripts/. Clean up under Config → Storage & Data → Prompt Gateway wire transcripts.';
  const sanitizeParamsCheck = makeCheckbox(doc, 'Sanitize incompatible sampling params (strip temperature/top_p when upstream model rejects them)', idPrefix ? idPrefix + 'sanitize-params' : '');
  const flagsGroup = makeGroup('5. Wire Inspection & Compatibility Flags', [
    includeThoughtsCheck.label,
    capturePayloadCheck.label,
    saveWireTranscriptCheck.label,
    sanitizeParamsCheck.label,
  ]);

  const saveRow = doc.createElement('div');
  saveRow.className = 'next-row';
  saveRow.style.flexWrap = 'wrap';
  const saveCfgBtn = doc.createElement('button');
  saveCfgBtn.type = 'button';
  saveCfgBtn.className = 'next-primary';
  saveCfgBtn.textContent = 'Save wire controls';
  saveCfgBtn.title = 'Save these settings for this provider route across all conversations.';
  if (idPrefix) saveCfgBtn.id = idPrefix + 'save-config';
  const saveDefaultBtn = doc.createElement('button');
  saveDefaultBtn.type = 'button';
  saveDefaultBtn.textContent = 'Save as global default';
  saveDefaultBtn.title = 'Save these settings as your Global Default — inherited automatically by every enabled Prompt Gateway route unless overridden per provider.';
  if (idPrefix) saveDefaultBtn.id = idPrefix + 'save-default';
  const resetCfgBtn = doc.createElement('button');
  resetCfgBtn.type = 'button';
  resetCfgBtn.textContent = 'Reset to defaults';
  resetCfgBtn.title = 'Clear this provider\'s custom override (inherits your Global Default if one is saved).';
  if (idPrefix) resetCfgBtn.id = idPrefix + 'reset-config';
  saveRow.append(saveCfgBtn, saveDefaultBtn, resetCfgBtn);

  controlsBody.append(presetsRow, samplingGroup, steeringGroup, reasoningGroup, compatToolsGroup, flagsGroup, saveRow);
  controlsDetails.append(controlsBody);

  const feedback = doc.createElement('p');
  feedback.className = 'next-help';
  feedback.setAttribute('role', 'status');

  wrap.append(row, controlsDetails, feedback);

  let busy = false;
  let message = '';
  let lastSyncedKey = '';

  const syncInputsFromConfig = (providerId, cfg) => {
    const key = providerId + ':' + JSON.stringify(cfg || {});
    if (key === lastSyncedKey) return;
    lastSyncedKey = key;
    const c = cfg && typeof cfg === 'object' ? cfg : {};
    const numStr = v => (v !== undefined && v !== null ? String(v) : '');
    tempInput.value = numStr(c.temperature);
    topPInput.value = numStr(c.topP);
    topKInput.value = numStr(c.topK);
    minPInput.value = numStr(c.minP);
    freqPenInput.value = numStr(c.frequencyPenalty);
    presPenInput.value = numStr(c.presencePenalty);
    repPenInput.value = numStr(c.repetitionPenalty);
    seedInput.value = numStr(c.seed);
    maxOutInput.value = numStr(c.maxOutputTokens);
    respMimeSelect.value = c.responseMimeType || '';
    stopSeqInput.value = Array.isArray(c.stopSequences) ? c.stopSequences.join(', ') : '';
    prefillInput.value = c.assistantPrefill || '';
    thinkingBudgetInput.value = numStr(c.thinkingBudget);
    cacheKeyInput.value = c.promptCacheKey || '';
    const effectiveAllowedTools = Array.isArray(c.allowedProviderTools)
      ? c.allowedProviderTools
      : defaultAllowedProviderToolsFor(getProviderId());
    allowedToolsInput.value = effectiveAllowedTools.join(', ');
    syncToolChips();
    includeThoughtsCheck.input.checked = c.includeThoughts !== false;
    capturePayloadCheck.input.checked = c.capturePayload !== false;
    saveWireTranscriptCheck.input.checked = c.saveWireTranscript === true;
    sanitizeParamsCheck.input.checked = c.sanitizeParams === true;
  };

  const readInputsAsConfig = () => {
    const cfg = {};
    const num = (el, key) => { if (el.value.trim() !== '') cfg[key] = Number(el.value); };
    num(tempInput, 'temperature');
    num(topPInput, 'topP');
    num(topKInput, 'topK');
    num(minPInput, 'minP');
    num(freqPenInput, 'frequencyPenalty');
    num(presPenInput, 'presencePenalty');
    num(repPenInput, 'repetitionPenalty');
    num(seedInput, 'seed');
    num(maxOutInput, 'maxOutputTokens');
    if (respMimeSelect.value) cfg.responseMimeType = respMimeSelect.value;
    const stops = stopSeqInput.value.split(/\r?\n|,/).map(s => s.trim()).filter(Boolean);
    if (stops.length) cfg.stopSequences = stops;
    if (prefillInput.value.length) cfg.assistantPrefill = prefillInput.value;
    num(thinkingBudgetInput, 'thinkingBudget');
    if (cacheKeyInput.value.trim()) cfg.promptCacheKey = cacheKeyInput.value.trim();
    const allowedTools = parseAllowedTools();
    const defaultTools = defaultAllowedProviderToolsFor(getProviderId());
    const sameAsDefault = allowedTools.length === defaultTools.length
      && allowedTools.every((t, i) => t.toLowerCase() === defaultTools[i].toLowerCase());
    if (!sameAsDefault) cfg.allowedProviderTools = allowedTools;
    if (!includeThoughtsCheck.input.checked) cfg.includeThoughts = false;
    if (!capturePayloadCheck.input.checked) cfg.capturePayload = false;
    if (saveWireTranscriptCheck.input.checked) cfg.saveWireTranscript = true;
    if (sanitizeParamsCheck.input.checked) cfg.sanitizeParams = true;
    return cfg;
  };

  const render = () => {
    const providerId = getProviderId();
    wrap.hidden = !providerId;
    if (!providerId) return;
    const enabled = getEnabled(providerId) === true;
    const defCfg = typeof getDefaultConfig === 'function' ? (getDefaultConfig() || {}) : {};
    const routeCfg = typeof getConfig === 'function' ? (getConfig(providerId) || {}) : {};
    const cfg = Object.keys(defCfg).length || Object.keys(routeCfg).length ? { ...defCfg, ...routeCfg } : null;
    const usingGlobalDefault = Object.keys(defCfg).length > 0 && Object.keys(routeCfg).length === 0;
    syncInputsFromConfig(providerId, cfg);
    syncPresetDropdown(cfg);
    renderObservedToolChips(providerId);
    toggleBtn.disabled = busy;
    saveCfgBtn.disabled = busy;
    saveDefaultBtn.disabled = busy;
    resetCfgBtn.disabled = busy;
    toggleBtn.textContent = enabled ? 'Turn off prompt gateway' : 'Enable prompt gateway (optional)';
    const activeOverrides = [];
    if (usingGlobalDefault) activeOverrides.push('global default');
    if (cfg && typeof cfg === 'object') {
      if (cfg.temperature !== undefined) activeOverrides.push('temp=' + cfg.temperature);
      if (cfg.topP !== undefined) activeOverrides.push('topP=' + cfg.topP);
      if (cfg.topK !== undefined) activeOverrides.push('topK=' + cfg.topK);
      if (cfg.minP !== undefined) activeOverrides.push('minP=' + cfg.minP);
      if (cfg.frequencyPenalty !== undefined) activeOverrides.push('freq=' + cfg.frequencyPenalty);
      if (cfg.presencePenalty !== undefined) activeOverrides.push('pres=' + cfg.presencePenalty);
      if (cfg.repetitionPenalty !== undefined) activeOverrides.push('rep=' + cfg.repetitionPenalty);
      if (cfg.seed !== undefined) activeOverrides.push('seed=' + cfg.seed);
      if (cfg.maxOutputTokens !== undefined) activeOverrides.push('maxOut=' + cfg.maxOutputTokens);
      if (cfg.responseMimeType) activeOverrides.push('fmt=' + (cfg.responseMimeType === 'application/json' ? 'json' : 'text'));
      if (cfg.stopSequences?.length) activeOverrides.push('stops=' + cfg.stopSequences.length);
      if (cfg.assistantPrefill) activeOverrides.push('prefill=on');
      if (cfg.thinkingBudget !== undefined) activeOverrides.push('budget=' + cfg.thinkingBudget);
      if (cfg.promptCacheKey) activeOverrides.push('cache=' + cfg.promptCacheKey);
      if (cfg.allowedProviderTools?.length) activeOverrides.push('tools=' + (cfg.allowedProviderTools.includes('*') ? 'all' : cfg.allowedProviderTools.length));
      if (cfg.includeThoughts === false) activeOverrides.push('thoughts=off');
      if (cfg.capturePayload === false) activeOverrides.push('trace=off');
      if (cfg.saveWireTranscript === true) activeOverrides.push('jsonl=on');
      if (cfg.sanitizeParams === true) activeOverrides.push('sanitize=on');
    }
    badge.textContent = enabled
      ? 'Prompt gateway: ON · BLACKICE sole system prompt' + (activeOverrides.length ? ' · ' + activeOverrides.join(', ') : ' (one click restores normal traffic)')
      : 'Prompt gateway: OFF · normal provider traffic';
    controlsDetails.hidden = !enabled;
    feedback.textContent = message;
  };

  toggleBtn.addEventListener('click', async () => {
    const providerId = getProviderId();
    if (!providerId || busy) return;
    const currentlyEnabled = getEnabled(providerId) === true;
    if (!currentlyEnabled) {
      const confirmed = await confirmEnableDialog(doc, getLabel() || providerId);
      if (!confirmed) return;
    }
    busy = true;
    message = currentlyEnabled ? 'Turning off prompt gateway…' : 'Enabling prompt gateway…';
    render();
    try {
      const saved = await api('/api/runtime/settings/prompt-gateway', 'POST', {
        providerId,
        enabled: !currentlyEnabled,
        ...(!currentlyEnabled ? { acknowledgedRisk: true } : {}),
      });
      message = currentlyEnabled
        ? 'Prompt gateway turned off. Normal provider traffic restored.'
        : 'Prompt gateway enabled for this route. One click turns it off again.';
      onSaved?.(saved);
    } catch (error) {
      message = error?.message || 'Could not update prompt gateway setting.';
    } finally {
      busy = false;
      render();
    }
  });

  saveCfgBtn.addEventListener('click', async () => {
    const providerId = getProviderId();
    if (!providerId || busy) return;
    busy = true;
    message = 'Saving wire controls…';
    render();
    try {
      const config = readInputsAsConfig();
      const saved = await api('/api/runtime/settings/prompt-gateway/config', 'POST', {
        providerId,
        config,
      });
      lastSyncedKey = '';
      message = 'Wire & generation controls saved for this route.';
      onSaved?.(saved);
    } catch (error) {
      message = error?.message || 'Could not save wire controls.';
    } finally {
      busy = false;
      render();
    }
  });

  saveDefaultBtn.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    message = 'Saving as global default…';
    render();
    try {
      const config = readInputsAsConfig();
      const saved = await api('/api/runtime/settings/prompt-gateway/default-config', 'POST', { config });
      lastSyncedKey = '';
      message = 'Saved as Global Default for all enabled routes & future conversations.';
      onSaved?.(saved);
    } catch (error) {
      message = error?.message || 'Could not save global default.';
    } finally {
      busy = false;
      render();
    }
  });

  resetCfgBtn.addEventListener('click', async () => {
    const providerId = getProviderId();
    if (!providerId || busy) return;
    busy = true;
    message = 'Resetting wire controls…';
    render();
    try {
      const saved = await api('/api/runtime/settings/prompt-gateway/config', 'POST', {
        providerId,
        config: null,
      });
      lastSyncedKey = '';
      message = 'Wire controls reset to provider defaults (includeThoughts & payload capture ON).';
      onSaved?.(saved);
    } catch (error) {
      message = error?.message || 'Could not reset wire controls.';
    } finally {
      busy = false;
      render();
    }
  });

  return { element: wrap, render, clearMessage() { message = ''; } };
}
