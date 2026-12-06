import path from 'node:path';

const directories = new Map();

function access(directory, operation, exclusive) {
  const absolute = path.resolve(directory);
  const key = process.platform === 'win32' ? absolute.toLowerCase() : absolute;
  const state = directories.get(key) || { shared: new Set(), barrier: Promise.resolve(), count: 0 };
  directories.set(key, state);
  state.count++;
  const ready = exclusive ? Promise.allSettled([state.barrier, ...state.shared]) : state.barrier;
  const work = ready.then(operation);
  if (exclusive) state.barrier = work.catch(() => {});
  else state.shared.add(work);
  return work.finally(() => {
    state.shared.delete(work);
    if (--state.count === 0) directories.delete(key);
  });
}

// Model turns share the archive. Cleanup waits for earlier readers and writers,
// then later turns wait until its bounded, yielding maintenance operation ends.
export const withContinuityArchiveAccess = (directory, operation) => access(directory, operation, false);
export const withExclusiveContinuityArchiveAccess = (directory, operation) => access(directory, operation, true);
