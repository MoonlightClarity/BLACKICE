/** Bounded projection of a saved run for the renderer's catalog.
 *
 * A saved turn can hold a large event history, the captured instructions of
 * every agent, and the server-side goal and tool-continuity books. The chat
 * list, the conversation sidebar and the recovery controls never read those,
 * and copying them for every saved turn made listing a long profile cost
 * hundreds of megabytes on the main thread. The catalog keeps identity,
 * lifecycle and the metadata the renderer actually reads; the full turn is
 * still available from the single-run read.
 */
const OMITTED_RUN_FIELDS = new Set([
  'events',
  'goalObservedTargets',
  'goalEvidence',
  'goalRouteEvidence',
  'toolContinuity',
  'turnMachineTrace',
]);
const OMITTED_NODE_FIELDS = new Set(['instructionAudit']);

/** Copy one node without its captured instruction audit. */
export function projectRunCatalogNode(node) {
  if (!node || typeof node !== 'object') return node;
  const result = {};
  for (const [key, value] of Object.entries(node)) {
    if (OMITTED_NODE_FIELDS.has(key)) continue;
    result[key] = value;
  }
  return result;
}

/** Copy the node map without copying any node's captured instructions. */
export function projectRunCatalogNodes(nodes) {
  if (!nodes || typeof nodes !== 'object') return nodes;
  const result = {};
  for (const [id, node] of Object.entries(nodes)) result[id] = projectRunCatalogNode(node);
  return result;
}

/** Project one saved run into its catalog entry. */
export function projectRunCatalogEntry(run) {
  if (!run || typeof run !== 'object') return run;
  const result = {};
  for (const [key, value] of Object.entries(run)) {
    if (OMITTED_RUN_FIELDS.has(key)) continue;
    result[key] = key === 'nodes' ? projectRunCatalogNodes(value) : value;
  }
  return result;
}
