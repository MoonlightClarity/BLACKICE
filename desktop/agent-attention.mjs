/** Keeps Windows awake while agent work is pending, and reports Goal outcomes. */
const WORKING_RUN = new Set(['queued', 'running', 'waiting']);
const WORKING_GOAL = new Set(['active', 'waiting']);
const TITLES = { completed: 'Goal completed', blocked: 'Goal is blocked', interrupted: 'Goal was interrupted', deadline: 'Goal reached its stop time' };

const outcomeOf = goal => !goal ? null : goal.status === 'paused' && goal.deadlineExpiredAt ? 'deadline' : goal.status;

export function createAgentAttention({ engine, conversations, powerSaveBlocker, Notification, isWatching = () => false, onOpen = () => {},
  onError = () => {}, intervalMs = 15_000, setTimer = setInterval, clearTimer = clearInterval }) {
  let blocker = null, stopped = false;
  const shown = new Set();
  // Seed with saved outcomes so reopening the app does not repeat old news.
  const outcomes = new Map(Object.entries(conversations.states || {}).filter(([, state]) => state?.goal).map(([id, state]) => [id, outcomeOf(state.goal)]));

  const working = () => Object.values(conversations.states || {}).some(state => WORKING_GOAL.has(state?.goal?.status))
    || engine.listRuns().some(run => WORKING_RUN.has(run.status));

  function refresh() {
    if (stopped) return;
    try {
      const needed = working();
      if (needed && blocker === null) blocker = powerSaveBlocker.start('prevent-app-suspension');
      else if (!needed && blocker !== null) { powerSaveBlocker.stop(blocker); blocker = null; }
    } catch (error) { onError(error); }
  }

  function announce(goal, outcome) {
    if (!TITLES[outcome] || isWatching() || !Notification.isSupported()) return;
    const note = new Notification({ title: TITLES[outcome], body: String(goal.objective || '').replace(/\s+/g, ' ').slice(0, 160) });
    // Electron drops the click handler if the notification is garbage collected.
    shown.add(note);
    note.on('click', () => { shown.delete(note); onOpen(); });
    note.on('close', () => shown.delete(note));
    note.show();
  }

  const listener = event => {
    if (stopped) return;
    try {
      if (event?.type === 'goal.updated') {
        const { conversationId, goal } = event.data || {};
        const outcome = outcomeOf(goal);
        if (conversationId && outcomes.get(conversationId) !== outcome) {
          outcomes.set(conversationId, outcome);
          if (goal) announce(goal, outcome);
        }
      }
    } catch (error) { onError(error); }
    refresh();
  };

  engine.on('event', listener);
  const timer = setTimer(refresh, intervalMs);
  timer?.unref?.();
  refresh();

  return {
    refresh,
    stop() {
      if (stopped) return;
      stopped = true;
      engine.off('event', listener);
      clearTimer(timer);
      shown.clear();
      try { if (blocker !== null) powerSaveBlocker.stop(blocker); } catch (error) { onError(error); }
      blocker = null;
    },
  };
}
