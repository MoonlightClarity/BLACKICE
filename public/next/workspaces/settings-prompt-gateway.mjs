import { createPromptGatewayControl, PROMPT_GATEWAY_RISKS, GATEWAY_PRESETS, PROVIDER_TOOL_DEFINITIONS } from './prompt-gateway-ui.mjs';

const SUBSCRIPTION_ROUTES = [
  {
    id: 'codex',
    controlId: 'codex',
    name: 'Codex',
    detail: 'Native Codex account (OpenAI Responses protocol)',
  },
  {
    id: 'google-account',
    controlId: 'antigravity',
    name: 'Google Antigravity',
    detail: 'Google account subscription (Gemini / Antigravity generateContent protocol)',
  },
  {
    id: 'claude-code-account',
    controlId: 'claude-code',
    name: 'Claude Code',
    detail: 'Claude Code account subscription (Anthropic Messages protocol)',
  },
  {
    id: 'minimax-account',
    controlId: 'minimax',
    name: 'MiniMax Code',
    detail: 'MiniMax account subscription (Anthropic / OpenAI-compatible protocol)',
  },
];

/** Dedicated, atomic Config section for Prompt Gateway across both Subscriptions and API connections. */
export function createPromptGatewaySettings(props) {
  const { mount, api } = props;
  const doc = mount.ownerDocument;

  const el = (tag, cls = '', text = '') => {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    return node;
  };

  let currentStatus = {};
  let currentRuntimeSettings = props.getRuntimeSettings?.() || {};
  let apiProviders = [];
  let active = false;
  let destroyed = false;

  const root = el('div', 'next-stack');

  const introCard = el('section', 'next-card');
  const activeSummary = el('p', 'next-help', 'Checking active routes…');
  activeSummary.id = 'next-prompt-gateway-summary';
  activeSummary.setAttribute('role', 'status');
  const defaultSummaryRow = el('div', 'next-row');
  defaultSummaryRow.style.flexWrap = 'wrap';
  defaultSummaryRow.style.alignItems = 'center';
  defaultSummaryRow.style.gap = '8px';
  const defaultSummaryText = el('span', 'next-help', 'Global default: none (routes use provider defaults unless customized).');
  defaultSummaryText.id = 'next-prompt-gateway-default-summary';
  const clearDefaultBtn = el('button', '', 'Clear global default');
  clearDefaultBtn.type = 'button';
  clearDefaultBtn.hidden = true;
  clearDefaultBtn.addEventListener('click', async () => {
    clearDefaultBtn.disabled = true;
    try {
      const saved = await api('/api/runtime/settings/prompt-gateway/default-config', 'POST', { config: null });
      onSaved(saved);
    } finally {
      clearDefaultBtn.disabled = false;
    }
  });
  defaultSummaryRow.append(defaultSummaryText, clearDefaultBtn);
  const riskList = el('ul');
  riskList.style.paddingLeft = '20px';
  riskList.style.margin = '8px 0';
  for (const risk of PROMPT_GATEWAY_RISKS) {
    const li = el('li', 'next-help', risk);
    li.style.marginBottom = '4px';
    riskList.append(li);
  }
  introCard.append(
    el('h2', '', 'Prompt Gateway (Subscriptions & APIs)'),
    el(
      'p',
      'next-help',
      'Optional per-route gateway that makes BLACKICE the sole source of the system prompt and exposes wire-level controls (premade research-backed templates, sampling/penalties, steering, CoT budget & caching, auto-detected provider tool schemas, raw Chain of Thought, and outbound payload inspection). Settings save per provider and persist automatically across every conversation. Reasoning / thinking level stays exclusively in Chat\'s Reasoning selector so there is no conflict. Off by default for every route.',
    ),
    riskList,
    activeSummary,
    defaultSummaryRow,
  );

  const guideCard = el('section', 'next-card');
  const guideDetails = el('details', 'next-chat-details');
  const guideSummary = el('summary', '', 'Plain-English Parameter Guide — What Every Prompt Gateway Setting Actually Does');
  guideSummary.style.fontWeight = '600';
  guideSummary.style.cursor = 'pointer';
  const guideBody = el('div', 'next-stack');
  guideBody.style.marginTop = '10px';
  guideBody.style.gap = '12px';

  const GUIDE_GROUPS = [
    {
      title: '1. Sampling & Decoding (How the model picks each next token)',
      items: [
        ['Temperature (0–2)', 'Controls how sharp or flat token probabilities are. 0–0.2 makes code, diffs, and extraction crisp and repeatable; 0.7–1.0 widens phrasing and brainstorming; >1.2 increases surprise (and risk of drift).'],
        ['Top P (0–1)', 'Nucleus sampling: keeps only the smallest set of top-ranked tokens whose probabilities add up to P. A low Top P (0.05–0.2) cuts tail hallucinations sharply; 0.9–0.95 is a good general default.'],
        ['Top K (1–500)', 'Hard cap on how many candidate tokens the model can consider at each step (e.g. 20–40). Supported by Gemini, Anthropic, and Compatible endpoints.'],
        ['Min P (0–1)', 'Dynamic cutoff relative to the single most likely token (e.g. 0.05 drops any token <5% as likely as the top choice). Use as the primary truncation sampler on DeepSeek, Qwen, vLLM, and llama.cpp without stacking Top P (Nguyen et al., ICLR 2025).'],
        ['Frequency Penalty (-2 to 2)', 'Pushes down tokens proportionally to how many times they already appeared in the reply. Useful at 0.1–0.5 to break repetitive phrasing on OpenAI, Compatible, and Gemini routes.'],
        ['Presence Penalty (-2 to 2)', 'Applies a flat nudge against any token that has already appeared at least once, pushing the model toward new ideas and vocabulary (0.1–0.6 for divergent thinking).'],
        ['Repetition Penalty (0.5–2)', 'Multiplicative anti-loop factor used by Compatible / vLLM / DeepSeek / llama.cpp servers. 1.0 = off; 1.05–1.15 gently prevents runaway loops without hurting code syntax.'],
        ['Seed (32-bit integer)', 'Best-effort deterministic random seed so repeated runs with identical inputs stay comparable during prompt or model A/B testing (OpenAI, Compatible, Gemini).'],
      ],
    },
    {
      title: '2. Output Budget, Stopping & Steering (Shape and length of the reply)',
      items: [
        ['Max Output Tokens', 'Hard ceiling on generated tokens for one response. On reasoning models (DeepSeek, o-series, Claude thinking, Gemini thinking), this budget covers internal Chain of Thought + visible reply combined.'],
        ['Response Format', 'Switches between default prose, strict JSON object mode (Gemini responseMimeType, OpenAI Responses text.format, Compatible response_format), or plain text.'],
        ['Stop Sequences', 'Up to 8 exact strings (comma- or newline-separated) that halt generation the instant they appear—useful for cutting off boilerplate or enforcing delimiter boundaries.'],
        ['Assistant Prefill', 'Pre-seeds the first characters of the assistant reply (e.g. "{" or "## Verdict\\n") on Anthropic and Compatible routes. Applied only when the last turn is a user message so tool loops stay intact.'],
      ],
    },
    {
      title: '3. Caching & CoT Budget (Reasoning level stays in Chat\'s Reasoning selector)',
      items: [
        ['CoT Token Budget Cap', 'Optional hard token ceiling for Gemini thinkingConfig.thinkingBudget or Anthropic thinking.budget_tokens. Reasoning / thinking level (Low / Medium / High / Extra High) is controlled exclusively by Chat\'s Reasoning selector so there is never a contradiction.'],
        ['Prompt Cache Key', 'Sticky routing key for OpenAI prompt_cache_key to maximize prefix cache hits across long sessions; on Anthropic routes, also marks the tool schema list with ephemeral cache_control.'],
      ],
    },
    {
      title: '4. Provider Tool Schema Compatibility Layer (Auto-Detected)',
      items: [
        ['Allowed Provider Tools', 'Keeps BLACKICE as the sole system prompt while letting you toggle provider-native tool schemas automatically detected on this route (or known built-ins for subscription routes). Supports exact names, prefix wildcards (mcp_*), or * for all provider schemas. BLACKICE/MCP tools are always preserved.'],
        ['search_web / web_search / WebSearch / google_search', PROVIDER_TOOL_DEFINITIONS.search_web],
        ['read_url_content / WebFetch / url_context', PROVIDER_TOOL_DEFINITIONS.read_url_content],
        ['read_file / Read / write_to_file / Edit', PROVIDER_TOOL_DEFINITIONS.read_file],
        ['grep_search / Grep / Glob / find_by_name', PROVIDER_TOOL_DEFINITIONS.grep_search],
        ['run_command / Bash / code_execution', PROVIDER_TOOL_DEFINITIONS.run_command],
        ['* (Wildcard)', PROVIDER_TOOL_DEFINITIONS['*']],
      ],
    },
    {
      title: '5. Wire Inspection & Compatibility Flags',
      items: [
        ['Wire thinking trace', 'Sets includeThoughts: true on Google/Antigravity outbound requests and records whatever reasoning stream arrives on the wire. Hosted closed-weight APIs (Gemini, Claude 4+, OpenAI) return provider-synthesized thinking summaries (raw thoughts are not exposed); open-weight models (DeepSeek, MiniMax, Gemma, gpt-oss) return raw CoT.'],
        ['Capture outbound payload', 'Records the exact client-side outbound systemInstruction, generationConfig, and Wire Token Attribution in Chat\'s trace panel. Note: local gateways control the client wire only and cannot see server-side policy blocks injected behind a hosted provider endpoint.'],
        ['Save full wire JSONL transcript (opt-in)', 'OFF by default to save disk space. When enabled, writes the complete client-side outbound JSON and raw inbound SSE stream (auth headers redacted) to data/wire-transcripts/ per turn. Clean up anytime under Config → Storage & Data → Prompt Gateway wire transcripts.'],
        ['Sanitize incompatible sampling params', 'Opt-in helper (OFF by default): automatically drops sampling fields known to trigger upstream HTTP 400s (e.g., temperature/top_p on OpenAI o1/o3/o4, or temperature when Anthropic thinking is enabled).'],
      ],
    },
    {
      title: '6. Premade Templates (Research-Backed, Available in Both Config & Chat)',
      items: GATEWAY_PRESETS.map(p => [`${p.label} (${p.summary})`, p.basis]),
    },
  ];

  for (const grp of GUIDE_GROUPS) {
    const sec = el('div', 'next-stack');
    sec.style.gap = '4px';
    const h = el('h4', '', grp.title);
    h.style.margin = '0';
    h.style.fontSize = '13px';
    sec.append(h);
    const dl = el('dl');
    dl.style.margin = '4px 0 0 0';
    dl.style.display = 'grid';
    dl.style.gridTemplateColumns = 'minmax(170px, 230px) 1fr';
    dl.style.gap = '6px 14px';
    for (const [term, desc] of grp.items) {
      const dt = el('dt', '', term);
      dt.style.fontWeight = '600';
      dt.style.fontSize = '12.5px';
      const dd = el('dd', 'next-help', desc);
      dd.style.margin = '0';
      dl.append(dt, dd);
    }
    sec.append(dl);
    guideBody.append(sec);
  }
  guideDetails.append(guideSummary, guideBody);
  guideCard.append(guideDetails);

  const subsHeading = el('h3', '', 'Subscription accounts');
  const subsWrap = el('div', 'next-stack');
  subsWrap.id = 'next-prompt-gateway-subscriptions';

  const apiHeading = el('h3', '', 'API connections');
  const apiWrap = el('div', 'next-stack');
  apiWrap.id = 'next-prompt-gateway-apis';

  root.append(introCard, guideCard, subsHeading, subsWrap, apiHeading, apiWrap);
  mount.innerHTML = '';
  mount.append(root);

  const getEnabled = id => Array.isArray(currentRuntimeSettings?.promptGatewayProviders)
    && currentRuntimeSettings.promptGatewayProviders.includes(id);
  const getConfig = id => currentRuntimeSettings?.promptGatewayConfig?.[id] || null;
  const getDefaultConfig = () => currentRuntimeSettings?.promptGatewayDefaultConfig || null;
  const getCustomPresets = () => currentRuntimeSettings?.promptGatewayCustomPresets || [];
  const getObservedTools = id => currentStatus?.promptGatewayObservedTools?.[id] || [];

  const onSaved = saved => {
    if (saved && typeof saved === 'object') {
      currentRuntimeSettings = saved;
      currentStatus = { ...currentStatus, runtimeSettings: saved };
      props.onRuntimeSettings?.(saved);
    }
    props.onChanged?.();
    render();
  };

  const subControls = SUBSCRIPTION_ROUTES.map(route => {
    const card = el('section', 'next-card');
    const title = el('h4', '', route.name);
    title.style.margin = '0 0 4px 0';
    const desc = el('p', 'next-help', route.detail);
    const control = createPromptGatewayControl({
      doc,
      api,
      controlId: 'next-provider-' + route.controlId + '-prompt-gateway',
      getProviderId: () => route.id,
      getLabel: () => route.name,
      getEnabled,
      getConfig,
      getDefaultConfig,
      getCustomPresets,
      getObservedTools,
      onSaved,
    });
    card.append(title, desc, control.element);
    subsWrap.append(card);
    return { route, card, control };
  });

  const apiControlMap = new Map();

  const renderApiRoutes = () => {
    const list = Array.isArray(apiProviders) && apiProviders.length
      ? apiProviders
      : Array.isArray(currentStatus?.providers)
        ? currentStatus.providers
        : [];
    const seen = new Set();
    apiWrap.innerHTML = '';
    if (!list.length) {
      const emptyCard = el('section', 'next-card');
      emptyCard.append(
        el('p', 'next-help', 'No API connections saved yet. Add an API connection in Config → Models, and its Prompt Gateway controls will appear here automatically.'),
      );
      apiWrap.append(emptyCard);
      return;
    }
    for (const provider of list) {
      if (!provider?.id || seen.has(provider.id)) continue;
      seen.add(provider.id);
      let entry = apiControlMap.get(provider.id);
      if (!entry) {
        const card = el('section', 'next-card');
        const title = el('h4', '', provider.name || provider.id);
        title.style.margin = '0 0 4px 0';
        const desc = el('p', 'next-help', '');
        const control = createPromptGatewayControl({
          doc,
          api,
          controlId: 'next-provider-api-' + provider.id + '-prompt-gateway',
          getProviderId: () => provider.id,
          getLabel: () => entry.label,
          getEnabled,
          getConfig,
          getDefaultConfig,
          getCustomPresets,
          getObservedTools,
          onSaved,
        });
        card.append(title, desc, control.element);
        entry = { card, title, desc, control, label: provider.name || provider.id };
        apiControlMap.set(provider.id, entry);
      }
      entry.label = provider.name || provider.id;
      entry.title.textContent = entry.label;
      entry.desc.textContent = `API connection (${provider.type || 'compatible'}) · ID: ${provider.id}${provider.baseUrl ? ' · ' + provider.baseUrl : ''}`;
      entry.control.render();
      apiWrap.append(entry.card);
    }
  };

  const renderSummary = () => {
    const defCfg = currentRuntimeSettings?.promptGatewayDefaultConfig;
    const defKeys = defCfg && typeof defCfg === 'object' ? Object.keys(defCfg) : [];
    if (defKeys.length) {
      defaultSummaryText.textContent = `Global default active (${defKeys.join(', ')}) — inherited by all enabled routes unless overridden.`;
      clearDefaultBtn.hidden = false;
    } else {
      defaultSummaryText.textContent = 'Global default: none (use "Save as global default" on any route or in Chat to apply across all routes).';
      clearDefaultBtn.hidden = true;
    }
    const enabledIds = Array.isArray(currentRuntimeSettings?.promptGatewayProviders)
      ? currentRuntimeSettings.promptGatewayProviders
      : [];
    if (!enabledIds.length) {
      activeSummary.textContent = 'Status: OFF for all subscriptions and API connections (normal provider traffic).';
      return;
    }
    const labelById = new Map(SUBSCRIPTION_ROUTES.map(r => [r.id, r.name]));
    const list = Array.isArray(apiProviders) && apiProviders.length ? apiProviders : (currentStatus?.providers || []);
    for (const p of list) if (p?.id) labelById.set(p.id, p.name || p.id);
    const names = enabledIds.map(id => labelById.get(id) || id);
    activeSummary.textContent = `Active on ${enabledIds.length} route${enabledIds.length === 1 ? '' : 's'}: ${names.join(', ')}.`;
  };

  const render = () => {
    if (destroyed) return;
    renderSummary();
    for (const { control } of subControls) control.render();
    renderApiRoutes();
  };

  const loadApiProviders = async () => {
    try {
      const response = await api('/api/providers', 'GET');
      if (destroyed) return;
      if (Array.isArray(response)) apiProviders = response;
      else if (Array.isArray(response?.providers)) apiProviders = response.providers;
      render();
    } catch {
      // Fall back to status.providers if /api/providers is unavailable.
    }
  };

  return {
    enter() {
      active = true;
      currentRuntimeSettings = props.getRuntimeSettings?.() || currentRuntimeSettings;
      render();
      void loadApiProviders();
    },
    leave() {
      active = false;
    },
    updateStatus(nextStatus) {
      currentStatus = nextStatus || {};
      if (nextStatus?.runtimeSettings) currentRuntimeSettings = nextStatus.runtimeSettings;
      if (active) render();
    },
    updateRuntimeSettings(nextSettings) {
      if (nextSettings && typeof nextSettings === 'object') {
        currentRuntimeSettings = nextSettings;
        if (active) render();
      }
    },
    destroy() {
      destroyed = true;
      active = false;
    },
  };
}
