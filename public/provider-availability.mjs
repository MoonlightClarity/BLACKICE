/** Historical subscription IDs can also belong to separately configured API connections. */
export function retiredAccountProvider(status, id) {
  return ['antigravity', 'qwen_code'].includes(id) ||
    (['mistral-vibe', 'google-account'].includes(id) && !status?.providers?.some(provider => provider.id === id));
}

export function retiredAccountModel(status, modelId) {
  if (typeof modelId !== 'string') return false;
  const [provider, model] = modelId.split('::');
  return Boolean(model) && retiredAccountProvider(status, provider);
}

/** Credential readiness is separate from the user's enabled/disabled choice. */
export function providerCredentialsReady(provider) {
  if (typeof provider?.credentialsReady === 'boolean') return provider.credentialsReady;
  return provider?.requiresApiKey === false || provider?.hasApiKey === true
    || (provider?.headerNames || []).some(name => /^(authorization|api-key|x-api-key)$/i.test(name));
}
export function readyDisabledProvider(status, modelId) {
  if (typeof modelId !== 'string' || retiredAccountModel(status, modelId)) return null;
  const delimiter = modelId.indexOf('::');
  if (delimiter < 1) return null;
  const id = modelId.slice(0, delimiter), model = modelId.slice(delimiter + 2);
  const provider = (status?.providers || []).find(item => item.id === id);
  return provider?.enabled === false && providerCredentialsReady(provider)
    && (provider.models || []).some(item => item.id === model) ? provider : null;
}
export async function enableProviderConnection(api, provider) {
  if (!provider || !providerCredentialsReady(provider)) throw Error('Add the required API credentials in Settings > Models.');
  if (!provider.updatedAt) throw Error('Refresh connections before enabling this provider.');
  return api('/api/providers/' + encodeURIComponent(provider.id) + '/enable', 'POST', { expectedUpdatedAt: provider.updatedAt });
}
export async function enableProviderForModel(api, status, modelId) {
  const provider = readyDisabledProvider(status, modelId);
  if (!provider) throw Error('Refresh the model list or set up this connection in Settings > Models.');
  await enableProviderConnection(api, provider);
  const fresh = await api('/api/status');
  const model = (fresh.models || []).find(item => (item.id || item.model) === modelId);
  if (model?.available !== true) throw Error(model?.availabilityReason || 'This model is still unavailable. Check its connection in Settings > Models.');
  return fresh;
}

/** A missing connection is not a provider group or a selectable model. */
export function missingApiModelConnection(status, modelId) {
  if (!Array.isArray(status?.providers) || typeof modelId !== 'string') return false;
  const delimiter = modelId.indexOf('::');
  if (delimiter < 1) return false;
  const id = modelId.slice(0, delimiter);
  // Ownership survives a cold or failed catalog refresh. Older hosts only list discovered accounts.
  const nativeAccounts = Array.isArray(status.nativeAccountIds) ? status.nativeAccountIds : [];
  if (nativeAccounts.includes(id) || status.subscriptionProviders?.some(provider => provider.id === id)) return false;
  if (id === 'codex' || retiredAccountModel(status, modelId)) return false;
  return !status.providers.some(provider => provider.id === id);
}
