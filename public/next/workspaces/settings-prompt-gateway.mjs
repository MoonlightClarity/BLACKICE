import { createPromptGatewayControl, PROMPT_GATEWAY_RISKS } from './prompt-gateway-ui.mjs';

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
      'Optional per-route gateway that makes BLACKICE the sole source of the system prompt and exposes wire-level generation controls (temperature, top P, max output tokens, raw Chain of Thought, and outbound payload inspection in Chat). Applies uniformly to both subscription accounts and saved API connections. Reasoning / thinking level stays in Chat\'s Reasoning selector so there is no conflict. Off by default for every route.',
    ),
    riskList,
    activeSummary,
  );

  const subsHeading = el('h3', '', 'Subscription accounts');
  const subsWrap = el('div', 'next-stack');
  subsWrap.id = 'next-prompt-gateway-subscriptions';

  const apiHeading = el('h3', '', 'API connections');
  const apiWrap = el('div', 'next-stack');
  apiWrap.id = 'next-prompt-gateway-apis';

  root.append(introCard, subsHeading, subsWrap, apiHeading, apiWrap);
  mount.innerHTML = '';
  mount.append(root);

  const getEnabled = id => Array.isArray(currentRuntimeSettings?.promptGatewayProviders)
    && currentRuntimeSettings.promptGatewayProviders.includes(id);
  const getConfig = id => currentRuntimeSettings?.promptGatewayConfig?.[id] || null;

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
