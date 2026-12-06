import path from 'node:path';

export const archiveFilename = /^[a-f0-9]{64}\.(?:txt|manifest\.json)$/;

export function runArchiveReferences(run, directory) {
  const names = new Set();
  function add(value) {
    if (typeof value !== 'string' || !path.isAbsolute(value)) return;
    const relative = path.relative(directory,value);
    const name = process.platform === 'win32' ? relative.toLowerCase() : relative;
    if (archiveFilename.test(name)) names.add(name);
  }
  for (const handoff of [run.modelHandoff, ...Object.values(run.nodeHandoffs || {})]) {
    add(handoff?.archivePath);
    add(handoff?.checkpointPath);
  }
  for (const node of Object.values(run.nodes || {})) {
    add(node?.continuity?.transcriptPath);
    add(node?.continuity?.checkpointPath);
  }
  return [...names];
}

const unsettled = run => run.settled === false ||
  ['queued','running','waiting','paused','awaiting_input','awaiting-user'].includes(run.status);

export function createArchiveReferenceReader(conversations, engine, directory) {
  let previousRevision, previousMetadata, selected = new Set();
  return () => {
    if (conversations.stateRecoveryRequired || conversations.error || conversations.writeFailures?.size)
      throw Object.assign(new Error('Saved conversation history needs attention before context cleanup.'), {status: 409});
    if (previousRevision !== conversations.contextArchiveRevision || previousMetadata !== conversations.metadataRevision) {
      const latest = new Map();
      selected = new Set();
      for (const entry of conversations.entries.values()) {
        const root = entry.taskId || conversations.rootIdFor(entry);
        if ((conversations.states[root]?.state || 'active') !== 'active') continue;
        const prior = latest.get(root);
        if (!prior || String(entry.updatedAt || entry.createdAt) > String(prior.updatedAt || prior.createdAt)) latest.set(root, entry);
        if (unsettled(entry)) { selected.add(entry.id); selected.add(entry.parentRunId); }
      }
      for (const entry of latest.values()) selected.add(entry.id);
      for (const state of Object.values(conversations.states)) {
        const goal = state?.goal;
        if (!goal || state.state === 'deleted' || ['completed','cancelled','stopped'].includes(goal.status)) continue;
        for (const key of ['currentRunId','lastSettledRunId','waitForRunId']) if (goal[key]) selected.add(goal[key]);
      }
      previousRevision = conversations.contextArchiveRevision;
      previousMetadata = conversations.metadataRevision;
    }
    const ids = new Set(selected);
    const live = engine.runs || new Map();
    for (const run of live.values()) {
      if (unsettled(run)) { ids.add(run.id); ids.add(run.parentRunId); }
      else if (['failed','cancelled'].includes(run.status) && (conversations.states[run.taskId || run.id]?.state || 'active') === 'active') ids.add(run.id);
    }
    const names = new Set();
    for (const id of ids) {
      if (!id) continue;
      for (const name of conversations.contextArchiveRefs.get(id) || []) names.add(name);
      if (live.has(id)) for (const name of runArchiveReferences(live.get(id), directory)) names.add(name);
    }
    return names;
  };
}
