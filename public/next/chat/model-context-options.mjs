import { contextModelInfo } from '../core/context-controls.mjs';
import { modelIsDefaultPickerVisible } from '../../model-browser.mjs';

const positive = value => Number.isSafeInteger(value) && value > 0;

/** Picker variants carry a context preset; execution and saved model IDs stay canonical. */
export function modelContextChoices(status = {}, choices = {}, context = {}) {
  const selected = choices.selected?.model || 'default';
  const catalog = [...(status.models || []), ...(status.codex?.models || [])];
  const originals = choices.models || [];
  const used = new Set(originals.map(row => row.id));
  const models = [];
  let modelValue = selected;
  for (const choice of originals) {
    const info = contextModelInfo(status, choice.id);
    const metadata = catalog.find(row => (row.id || row.model) === info.id) || {};
    const label = choice.label || metadata.displayName || choice.id;
    const normal = {
      ...metadata, ...choice, id: choice.id, value: choice.id,
      modelId: choice.id, contextPreset: info.native ? 'model' : null,
      label, displayName: label,
    };
    const canExtend = info.native && !info.automaticOnly && choice.disabled !== true &&
      choice.historical !== true && metadata.available !== false && choice.available !== false &&
      positive(info.defaultWindow) && positive(info.maxWindow) && info.maxWindow > info.defaultWindow &&
      modelIsDefaultPickerVisible({ id: info.id });
    let extended;
    if (canExtend) {
      const base = choice.id + '-long-context';
      let id = base, suffix = 1;
      while (used.has(id)) id = base + ':' + suffix++;
      used.add(id);
      const longLabel = label + ' Long Context';
      extended = {
        ...normal, id, value: id, contextPreset: 'extended', available: true,
        label: longLabel, displayName: longLabel,
        contextWindowTokens: info.maxWindow,
      };
    }
    if (choice.id === selected) {
      if (context?.preset === 'extended' && extended) modelValue = extended.id;
      else if (['custom', '900k', 'extended'].includes(context?.preset)) {
        normal.label = normal.displayName = label + ' · Saved context';
      }
    }
    models.push(normal);
    if (extended) models.push(extended);
  }
  return { ...choices, models, modelValue };
}

/** Resolve only a current generated choice; a suffix never becomes a provider model ID. */
export function modelContextSelection(choices, uiValue) {
  const row = choices?.models?.find(choice => choice.id === uiValue);
  if (!row || row.disabled === true || row.available === false || row.historical === true ||
      typeof row.modelId !== 'string' || !row.modelId ||
      ![null, 'model', 'extended'].includes(row.contextPreset)) {
    throw Error('Choose an available model.');
  }
  return { model: row.modelId, contextPreset: row.contextPreset };
}
