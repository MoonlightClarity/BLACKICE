import { REASONING_LEVELS, reasoningSelectionSupported, resolveReasoningEffort } from '../../reasoning-model.mjs';
import { selectPlanningEffort } from '../../planning-mode.mjs';
import { serviceTierSupport } from '../../service-tier-model.mjs';
import { replyTarget } from './model.mjs';

export const isChatEffort = value => value === 'default' || REASONING_LEVELS.includes(value);
export const isChatServiceTier = value => value === 'default' || value === 'fast';

function createChatChoice(storage, { key, field, accepts, newValue, savedValue, invalid }) {
  const choices = new Map();
  function save() {
    try {
      const records = [...choices].map(([owner, choice]) => [owner, choice[field]]);
      storage.setItem(key, JSON.stringify(records));
    } catch { /* Keep the current draft in memory when browser storage is unavailable. */ }
  }
  try {
    const raw = storage.getItem(key);
    if (raw === null) {
      // Older builds saved one global value regardless of which chat was open.
      // Only a concrete preference is distinguishable from a generated default.
      const legacy = JSON.parse(storage.getItem('blackice.next.chatOptions') || '{}')?.[field];
      if (accepts(legacy) && legacy !== 'default') {
        choices.set('new', { [field]: legacy });
        save();
      }
    } else {
      const rows = JSON.parse(raw);
      if (Array.isArray(rows)) for (const row of rows) {
        if (!Array.isArray(row)) continue;
        const [owner, value] = row;
        if (typeof owner === 'string' && owner.length && owner.length <= 200 && accepts(value)) {
          choices.set(owner, { [field]: value });
        }
      }
    }
  } catch { /* Older profiles may have no readable draft preferences. */ }
  function clear(owner) {
    if (choices.delete(owner)) save();
  }
  return {
    clear,
    read(owner, runs, status = {}, model) {
      const draft = choices.get(owner);
      if (draft) return { owner, [field]: draft[field], draft };
      if (owner === 'new') return { owner, [field]: newValue(status, model) };
      const { run, nodeId } = replyTarget(runs);
      const agents = run?.workflow?.nodes?.filter(node => node.type === 'agent') || [];
      const target = agents.find(node => node.id === nodeId) || (agents.length === 1 ? agents[0] : null);
      const saved = savedValue(target, run?.nodes?.[target?.id]);
      return { owner, [field]: accepts(saved) ? saved : 'default' };
    },
    choose(owner, value) {
      if (!accepts(value)) throw Error(invalid);
      choices.set(owner, { [field]: value });
      save();
    },
    consume({ owner, draft }) {
      // New Chat remembers its preference. An acknowledged reply consumes only
      // its own draft, even if the same value was selected again mid-send.
      if (owner !== 'new' && draft && choices.get(owner) === draft) clear(owner);
    },
  };
}

export function createChatEffortSelection(storage) {
  const choices = createChatChoice(storage, {
    key: 'blackice.next.chatEfforts', field: 'effort', accepts: isChatEffort,
    newValue: (status, model) => selectPlanningEffort({ status, model, defaultEffort: status.runtimeSettings?.defaultEffort }).effort,
    savedValue: target => target?.effort,
    invalid: 'Choose a valid reasoning level.',
  });
  return {
    ...choices,
    read(owner, runs, status = {}, model = 'default') {
      const choice = choices.read(owner, runs, status, model);
      return { ...choice, effort: resolveReasoningEffort(status, model, choice.effort) };
    },
  };
}

export function createChatServiceTierSelection(storage) {
  return createChatChoice(storage, {
    key: 'blackice.next.chatServiceTiers', field: 'serviceTier', accepts: isChatServiceTier,
    newValue: (status, model) => status.runtimeSettings?.defaultServiceTier === 'fast' && serviceTierSupport(status, model, 'fast').available ? 'fast' : 'default',
    savedValue: (target, prior) => target?.serviceTier ?? prior?.serviceTier,
    invalid: 'Choose Standard or Fast mode.',
  });
}

export function chatServiceTierRequest(choice, effectiveTier) {
  return choice.draft || choice.serviceTier !== effectiveTier ? effectiveTier : undefined;
}

export function chatEffortRequest(choice, status, model) {
  // A saved provider thread can retain an obsolete override even when the
  // archived workflow did not record it. Reset it on every fixed-route reply.
  if (!reasoningSelectionSupported(status, model)) return choice.owner !== 'new' || choice.draft ? 'default' : undefined;
  // The request captures the concrete value shown, including migrated defaults.
  return resolveReasoningEffort(status, model, choice.effort);
}
