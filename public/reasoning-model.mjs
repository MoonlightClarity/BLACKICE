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
  return models.find(model => model.id === id) || models.find(model => model.model === id);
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
  const levels = advertised.length ? [...new Set(advertised.filter(level => protocol.includes(level)))] : protocol;
  const fixed = REASONING_LEVELS.includes(model?.fixedEffort) ? model.fixedEffort : null;
  const retired = isChatModeModel(selection, status);
  const adjustable = !retired && modelReasoningAdjustable(model);
  const declared = levels.includes(model?.defaultReasoningEffort) ? model.defaultReasoningEffort : null;
  return { model, fixed, retired, adjustable, declared, levels, advertised };
}

export function reasoningSelectionSupported(status = {}, selection = 'default') {
  return reasoningCapabilities(status, selection).adjustable;
}

function automaticLabel({ fixed, declared, adjustable, model }) {
  if (fixed) return reasoningLabel(fixed) + ' (fixed)';
  if (model?.reasoningDefaultEnabled === false) return adjustable ? 'Automatic (Off)' : 'Off by default (no effort control)';
  if (!adjustable) return declared ? reasoningLabel(declared) + ' (fixed)' : 'Not adjustable';
  return declared ? 'Automatic (' + reasoningLabel(declared) + ')' : 'No override';
}

export function defaultReasoningLabel(status = {}, selection = 'default') {
  return automaticLabel(reasoningCapabilities(status, selection));
}

function supportFor(capabilities, effort) {
  if (effort === 'default' || effort == null) return { available: true, verified: true, error: '' };
  if (!capabilities.adjustable) return { available: false, verified: true, error: 'Reasoning effort is not adjustable for this model.' };
  if (!REASONING_LEVELS.includes(effort)) return { available: false, verified: true, error: 'Choose a valid reasoning level.' };
  if (!capabilities.levels.includes(effort)) {
    const model = capabilities.model;
    const name = model?.displayName || model?.id || model?.model || 'This model';
    return { available: false, verified: true, error: `${name} does not offer ${reasoningLabel(effort)} reasoning. Choose another level or model.` };
  }
  return { available: true, verified: capabilities.advertised.length > 0, error: '' };
}

export function reasoningSupport(status = {}, selection = 'default', effort = 'default') {
  return supportFor(reasoningCapabilities(status, selection), effort);
}

export function reasoningChoices(status = {}, selection = 'default', selected = 'default') {
  const capabilities = reasoningCapabilities(status, selection);
  const values = capabilities.adjustable ? ['default', ...capabilities.levels] : ['default'];
  if (!capabilities.retired && selected && !values.includes(selected)) values.push(selected);
  return values.map(value => ({
    value,
    label: value === 'default' ? automaticLabel(capabilities) : reasoningLabel(value),
    ...supportFor(capabilities, value),
  }));
}
