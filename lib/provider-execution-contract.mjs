import { createHash } from 'node:crypto';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const invalid = message => Object.assign(new Error(message), { code: 'PROVIDER_EXECUTION_CONTRACT_INVALID', status: 400 });

function canonical(value, depth = 0) {
  if (depth > 100) throw invalid('The attached tool catalog is too deeply nested.');
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map(item => canonical(item, depth + 1));
  if (object(value)) return Object.fromEntries(Object.keys(value).sort().filter(key => value[key] !== undefined).map(key => [key, canonical(value[key], depth + 1)]));
  throw invalid('The attached tool catalog must contain only JSON values.');
}

function normalizedContract(value) {
  if (!object(value) || Object.keys(value).some(key => !['version', 'planningContractVersion', 'catalogHash'].includes(key))
    || value.version !== 1 || !Number.isSafeInteger(value.planningContractVersion) || value.planningContractVersion < 1
    || typeof value.catalogHash !== 'string' || !/^[a-f0-9]{64}$/.test(value.catalogHash))
    throw invalid('Use a versioned execution contract bound to the exact attached tool catalog.');
  return { version: 1, planningContractVersion: value.planningContractVersion, catalogHash: value.catalogHash };
}

/**
 * Host metadata, not a model-authored grant or a claim of native schema introspection.
 *
 * The Goal control tool is deliberately excluded from the catalog hash. It is
 * not part of the task's execution surface: whether the current turn is a
 * Goal-dispatched turn or an ordinary user turn flips `relay_goal` membership
 * on every turn, which previously made the hash alternate between two values
 * and forced a fresh provider session on every Goal<->chat switch even though
 * no executable tool had changed. Goal membership changes are already handled
 * by the goal-catalog handoff logic in the engine.
 *
 * `relay_batch` names the child tools it can run, so the Goal tool also has to
 * be removed from that list, or stopping a Goal still changes the hash.
 */
const GOAL_TOOL_NAME = 'relay_goal';
const BATCH_CHILDREN = 'Available child tools in this conversation: ';
const BATCH_RESTRICTED = ' Restricted children: ';
const GOAL_BATCH_GUIDANCE = ' If relay_goal progress includes multiple workItems or lengthy evidence, report it directly before the next operations batch instead of nesting a large checkpoint inside relay_batch. Only batch a small progress report when its JSON structure is straightforward. A checkpoint is nonterminal, not proof of an external outcome; keep complete, wait, and reconcile as standalone control calls.';
const GOAL_BATCH_RESTRICTION = 'relay_goal read/application_history/effects/progress';

// Put the Goal tool into, or take it out of, the child list of relay_batch.
function withBatchGoalChild(tool, attached) {
  const items = tool?.name === 'relay_batch' ? tool.inputSchema?.properties?.steps?.items : null;
  const names = items?.properties?.tool?.enum;
  if (!names || names.includes(GOAL_TOOL_NAME) === attached) return tool;
  const copy = structuredClone(tool);
  copy.inputSchema.properties.steps.items.properties.tool.enum = attached ? [GOAL_TOOL_NAME, ...names] : names.filter(name => name !== GOAL_TOOL_NAME);
  if (attached) {
    if (copy.description.includes(BATCH_RESTRICTED)) {
      if (!copy.description.includes(GOAL_BATCH_GUIDANCE)) {
        copy.description = copy.description.replace(BATCH_RESTRICTED, GOAL_BATCH_GUIDANCE + BATCH_RESTRICTED);
      }
      if (!copy.description.includes(GOAL_BATCH_RESTRICTION)) {
        copy.description = copy.description.replace(BATCH_RESTRICTED, BATCH_RESTRICTED + GOAL_BATCH_RESTRICTION + ', ');
      }
    } else if (copy.description.includes(' ' + BATCH_CHILDREN)) {
      const insert = (copy.description.includes(GOAL_BATCH_GUIDANCE) ? '' : GOAL_BATCH_GUIDANCE)
        + BATCH_RESTRICTED + GOAL_BATCH_RESTRICTION + '.';
      copy.description = copy.description.replace(' ' + BATCH_CHILDREN, insert + ' ' + BATCH_CHILDREN);
    }
    copy.description = copy.description.replace(BATCH_CHILDREN, BATCH_CHILDREN + GOAL_TOOL_NAME + ', ');
  } else {
    copy.description = copy.description
      .replace(GOAL_BATCH_GUIDANCE, '')
      .replace(BATCH_RESTRICTED + GOAL_BATCH_RESTRICTION + '.', '')
      .replace(BATCH_RESTRICTED + GOAL_BATCH_RESTRICTION + ', ', BATCH_RESTRICTED)
      .replace(', ' + GOAL_BATCH_RESTRICTION, '')
      .replace(BATCH_CHILDREN + GOAL_TOOL_NAME + ', ', BATCH_CHILDREN)
      .replace(', ' + GOAL_TOOL_NAME, '');
  }
  return copy;
}

function hashCatalog(dynamicTools, goalInBatch) {
  const catalog = dynamicTools.filter(tool => tool?.name !== GOAL_TOOL_NAME).map(tool => withBatchGoalChild(tool, goalInBatch));
  return createHash('sha256').update(JSON.stringify(canonical(catalog))).digest('hex');
}

export function createProviderExecutionContract({ dynamicTools = [], planningContractVersion } = {}) {
  if (!Array.isArray(dynamicTools) || !Number.isSafeInteger(planningContractVersion) || planningContractVersion < 1)
    throw invalid('Execution contract creation requires an attached tool array and a planning contract version.');
  const catalogHash = hashCatalog(dynamicTools, false);
  return Object.freeze({ version: 1, planningContractVersion, catalogHash });
}

/** A caller must settle the old session and make this boundary explicit; never auto-replay it. */
export function providerExecutionContractRequiresFreshSession(previous, next, dynamicTools) {
  if (next === undefined || next === null) return false; // Existing legacy calls keep their captured behavior.
  const current = normalizedContract(next);
  if (previous === undefined || previous === null) return true;
  let saved;
  try { saved = normalizedContract(previous); } catch { return true; }
  if (saved.planningContractVersion !== current.planningContractVersion) return true;
  // Goal turns saved by 2.51.0 and earlier hashed relay_batch with the Goal tool in its child list.
  return saved.catalogHash !== current.catalogHash
    && !(dynamicTools && saved.catalogHash === hashCatalog(dynamicTools, true));
}

/** Verify the current host catalog; the engine separately owns saved-session compatibility. */
export function validateProviderExecutionContract({ providerExecutionContract, dynamicTools = [], responseOnly = false } = {}) {
  if (providerExecutionContract === undefined) return undefined;
  if (responseOnly) throw invalid('Response-only preparation cannot carry an operational execution contract.');
  const supplied = normalizedContract(providerExecutionContract);
  const actual = createProviderExecutionContract({ dynamicTools, planningContractVersion: supplied.planningContractVersion });
  if (supplied.catalogHash !== actual.catalogHash) throw invalid('The execution contract does not match the exact attached tool catalog.');
  return actual;
}
