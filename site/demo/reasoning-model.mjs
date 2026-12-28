import { isChatModeModel } from './model-routes.mjs';

export const REASONING_LEVELS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const MESSAGES_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
export const reasoningLevelsForProtocol = type => type === 'anthropic' ? MESSAGES_LEVELS : REASONING_LEVELS;

export function reasoningLabel(value) {
  if (value === 'default') return 'No override';
  if (value === 'xhigh') return 'Extra high';
  return String(value || '').replace(/^./, letter => letter.toUpperCase());
}

export function reasoningModel(status = {}, selection = 'default') {
  const id = selection === 'default' ? status.defaultModel : selection === 'codex' ? (status.codex || status).defaultModel : selection;
  if (!id) return undefined;
  const models = status.models || [];
  const exact = models.find(model => model.id === id) || models.find(model => model.model === id);
  if (exact) return exact;
  for (const model of models) {
    const alias = model.reasoningAliases?.find(item => item.id === id);
    if (alias) return {...model, defaultReasoningEffort:alias.effort};
  }
}

export function modelReasoningAdjustable(model, providerType = model?.providerType) {
  if (model?.supportsReasoningSelection === false || REASONING_LEVELS.includes(model?.fixedEffort)) return false;
  const parameters = model?.supportedParameters;
  if (providerType !== 'compatible' || !Array.isArray(parameters)) return true;
  return parameters.some(name => ['reasoning', 'reasoning_effort', 'reasoning.effort'].includes(name));
}

function reasoningCapabilities(status, selection) {
  const model = reasoningModel(status, selection);
  const advertised = (model?.supportedReasoningEfforts || [])
    .map(item => typeof item === 'string' ? item : item?.reasoningEffort)
    .filter(Boolean);
  const protocol = reasoningLevelsForProtocol(model?.providerType);
  const levels = advertised.length ? [...new Set(advertised.filter(level => protocol.includes(level)))] : [...protocol];
  if (model?.providerDefaultEffort === true) levels.unshift('default');
  const fixed = REASONING_LEVELS.includes(model?.fixedEffort) ? model.fixedEffort : null;
  const retired = isChatModeModel(selection, status);
  const adjustable = !retired && modelReasoningAdjustable(model) && levels.length > 0;
  const declared = levels.includes(model?.defaultReasoningEffort) ? model.defaultReasoningEffort : null;
  return { model, fixed, retired, adjustable, declared, levels, advertised };
}

export function reasoningSelectionSupported(status = {}, selection = 'default') {
  return reasoningCapabilities(status, selection).adjustable;
}

function fixedReasoningLabel({ fixed, declared, model }) {
  if (model?.reasoningToggle && typeof model.reasoningDefaultEnabled === 'boolean')
    return model.reasoningDefaultEnabled ? 'On (required)' : 'Off (not adjustable)';
  if (fixed) return reasoningLabel(fixed) + ' (fixed)';
  if (model?.reasoningDefaultEnabled === false) return 'Off (not adjustable)';
  return declared ? reasoningLabel(declared) + ' (fixed)' : 'Not adjustable';
}

/** Resolve legacy defaults before displaying or submitting an adjustable effort.
 * Explicit unsupported levels remain visible so their intent is never replaced.
 */
export function resolveReasoningEffort(status = {}, selection = 'default', selected = 'inherit') {
  const capabilities = reasoningCapabilities(status, selection);
  if (!capabilities.adjustable) return 'default';
  if (selected != null && selected !== 'default' && selected !== 'inherit') return selected;
  const { levels, declared, model } = capabilities;
  // For a provider with a selectable Default, resetting a prior grade must reach the provider.
  if (selected === 'default' && model?.providerDefaultEffort === true) return 'default';
  // A stored MiniMax route can encode a concrete native thinking variant.
  if (model?.reasoningToggle && declared) return declared;
  const preference = status.runtimeSettings?.defaultEffort;
  if (levels.includes(preference)) return preference;
  if (model?.reasoningDefaultEnabled === false && levels.includes('none')) return 'none';
  if (declared) return declared;
  return levels.includes('medium') ? 'medium' : levels[0];
}

function effortLabel(model, effort) {
  if (effort === 'default' && model?.providerDefaultEffort === true) return 'Default';
  if (model?.reasoningToggle) {
    if (effort === 'none') return 'Off';
    if (effort === 'medium') return 'On';
  }
  return reasoningLabel(effort);
}

export function defaultReasoningLabel(status = {}, selection = 'default') {
  const capabilities = reasoningCapabilities(status, selection);
  return capabilities.adjustable ? effortLabel(capabilities.model, resolveReasoningEffort(status, selection)) : fixedReasoningLabel(capabilities);
}

function supportFor(capabilities, effort) {
  if (effort === 'default' || effort == null) return { available: true, verified: true, error: '' };
  if (!capabilities.adjustable) return { available: false, verified: true, error: 'Reasoning effort is not adjustable for this model.' };
  if (!REASONING_LEVELS.includes(effort)) return { available: false, verified: true, error: 'Choose a valid reasoning level.' };
  if (!capabilities.levels.includes(effort)) {
    const model = capabilities.model;
    const name = model?.displayName || model?.id || model?.model || 'This model';
    return { available: false, verified: true, error: name + ' does not offer ' + reasoningLabel(effort) + ' reasoning. Choose another level or model.' };
  }
  return { available: true, verified: capabilities.advertised.length > 0, error: '' };
}

export function reasoningSupport(status = {}, selection = 'default', effort = 'default') {
  return supportFor(reasoningCapabilities(status, selection), effort);
}

export function reasoningChoices(status = {}, selection = 'default', selected = 'default') {
  const capabilities = reasoningCapabilities(status, selection);
  const values = capabilities.adjustable ? [...capabilities.levels] : ['default'];
  if (!capabilities.retired && selected && selected !== 'default' && selected !== 'inherit' && !values.includes(selected)) values.push(selected);
  return values.map(value => ({
    value,
    label: value === 'default' && !capabilities.adjustable ? fixedReasoningLabel(capabilities) : effortLabel(capabilities.model, value),
    ...supportFor(capabilities, value),
  }));
}
