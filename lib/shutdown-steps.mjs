/** Ordered teardown in which one stuck step cannot keep the later ones from running.
 * A step still pending after the limit is named in diagnostics, the next step
 * starts, and the pending one is awaited again at the end. Nothing is abandoned.
 */
export function createShutdownSteps({ diagnostics, onError, limitMs = 6000, slowMs = 1000, now = Date.now }) {
  const stragglers = [];
  let count = 0;
  // Source text such as "() => runtime.close?.()" identifies the step.
  const nameOf = operation => {
    const match = /([A-Za-z]+)\??\.(?:close|closeAllConnections|setEnabled|cancel|end)\b/.exec(String(operation));
    return match ? match[0].replace('?', '') : 'other';
  };
  const report = (step, started, outcome) => Promise.resolve(diagnostics?.record({ component: 'server', event: 'shutdown_step',
    level: outcome === 'waiting' ? 'warning' : 'info', step, outcome, durationMs: Math.max(0, now() - started) })).catch(() => {});

  async function cleanup(operation) {
    const step = nameOf(operation), started = now();
    let done = false, timer;
    const work = (async () => { try { await operation(); } catch (error) { onError(error); } finally { done = true; } })();
    await Promise.race([work, new Promise(resolve => { timer = setTimeout(resolve, limitMs); })]);
    clearTimeout(timer);
    count++;
    if (!done) {
      stragglers.push(work.then(() => report(step, started, 'finished')));
      await report(step, started, 'waiting');
    } else if (now() - started >= slowMs) await report(step, started, 'slow');
  }

  return { cleanup, settleStragglers: () => Promise.all(stragglers) };
}
