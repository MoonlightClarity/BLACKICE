const MODES = Object.freeze(['directoryActions', 'chatPlanning']);
export const CHAT_CONTROLLER_LAYER_IDS = Object.freeze(['preparation-contract', 'planning-artifact', 'directory-operations']);

// Only trusted engine construction grants the experimental capability.
// Persisted preferences and request bodies remain mode requests, never grants.
export function chatControllerCapability(value = false) {
  if (typeof value !== 'boolean') throw new TypeError('Experimental Chat controllers require a boolean constructor capability.');
  return value;
}

export function resolveChatControllerModes(capability, requested = {}) {
  const enabled = chatControllerCapability(capability);
  const selected = Object.fromEntries(MODES.filter(key => requested[key] !== undefined).map(key => [key, requested[key]]));
  // Explicit requests use existing mode parsers. Legacy inherited fields are
  // projected here without adding another schema or granting a capability.
  if (enabled) return selected;
  const effective = {directoryActions: 'off', chatPlanning: 'off'};
  const downgraded = MODES.some(key => selected[key] === 'on');
  return {...effective, ...(downgraded ? {chatControllerPolicy: {
    version: 1, source: 'host-controller-policy', capability: 'disabled',
    requested: selected, effective, reason: 'production-controllers-retired'
  }} : {})};
}

export function chatControllerModesChanged(previous = {}, next = {}) {
  return MODES.some(key => (previous[key] === 'on') !== (next[key] === 'on'));
}

export function retainedChatControllerContext(state = {}) {
  return state.chatPlanningPass?.mode === 'on'
    || [state.toolNames, state.resumeToolNames].some(names => Array.isArray(names) && names.includes('relay_directory_action'));
}
