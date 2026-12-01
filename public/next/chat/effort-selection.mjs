import { REASONING_LEVELS, reasoningSelectionSupported } from '../../reasoning-model.mjs';
import { selectPlanningEffort } from '../../planning-mode.mjs';
import { replyTarget } from './model.mjs';

const STORAGE_KEY = 'blackice.next.chatEfforts';
export const isChatEffort = value => value === 'default' || REASONING_LEVELS.includes(value);

export function createChatEffortSelection(storage) {
  const choices = new Map();
  function save() {
    try {
      const records = [...choices].map(([owner, choice]) => [owner, choice.effort]);
      storage.setItem(STORAGE_KEY, JSON.stringify(records));
    } catch { /* Keep the current draft in memory when browser storage is unavailable. */ }
  }
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (raw === null) {
      // The previous composer saved one global value, even when editing a reply.
      // A concrete legacy preference is usable for new chats only.
      const legacy = JSON.parse(storage.getItem('blackice.next.chatOptions') || '{}')?.effort;
      if (isChatEffort(legacy) && legacy !== 'default') {
        choices.set('new', { effort: legacy });
        save();
      }
    } else {
      const rows = JSON.parse(raw);
      if (Array.isArray(rows)) for (const row of rows) {
        if (!Array.isArray(row)) continue;
        const [owner, effort] = row;
        if (typeof owner === 'string' && owner.length && owner.length <= 200 && isChatEffort(effort)) {
          choices.set(owner, { effort });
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
      if (draft) return { owner, effort: draft.effort, draft };
      if (owner === 'new') {
        const { effort } = selectPlanningEffort({ status, model, defaultEffort: status.runtimeSettings?.defaultEffort });
        return { owner, effort };
      }
      const { run, nodeId } = replyTarget(runs);
      const agents = run?.workflow?.nodes?.filter(node => node.type === 'agent') || [];
      const target = agents.find(node => node.id === nodeId) || (agents.length === 1 ? agents[0] : null);
      return { owner, effort: isChatEffort(target?.effort) ? target.effort : 'default' };
    },
    choose(owner, effort) {
      if (!isChatEffort(effort)) throw Error('Choose a valid reasoning level.');
      choices.set(owner, { effort });
      save();
    },
    consume({ owner, draft }) {
      // New Chat remembers its preference. An acknowledged reply consumes only
      // its own draft, even if the user selected the same level again mid-send.
      if (owner !== 'new' && draft && choices.get(owner) === draft) {
        clear(owner);
      }
    },
  };
}

export function chatEffortRequest(choice, status, model) {
  // A saved provider thread can retain an obsolete override even when the
  // archived workflow did not record it. Reset it on every fixed-route reply.
  if (!reasoningSelectionSupported(status, model) && (choice.owner !== 'new' || choice.draft)) return 'default';
  return choice.draft?.effort;
}
