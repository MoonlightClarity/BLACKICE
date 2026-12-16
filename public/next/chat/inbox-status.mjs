/** Task Inbox status for the chat composer. Reads the real GET /api/inbox
 * snapshot and resumes paused work through the real POST /api/inbox/resume route.
 */

export function normalizeInboxStatus(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const source = value.status && typeof value.status === 'object' && !Array.isArray(value.status) ? value.status : value;
  const keys = ['count', 'pending', 'scheduled', 'ready', 'active', 'completed', 'failed', 'deleted', 'retryHeld'];
  if (typeof source.paused !== 'boolean' && !keys.some(key => Object.hasOwn(source, key))) return null;
  const count = key => {
    const number = Number(source[key]);
    return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0;
  };
  return {
    count: count('count'), pending: count('pending'), scheduled: count('scheduled'), ready: count('ready'),
    active: count('active'), completed: count('completed'), failed: count('failed'), deleted: count('deleted'),
    retryHeld: count('retryHeld'),
    paused: source.paused === true,
    pauseReason: typeof source.pauseReason === 'string' ? source.pauseReason.trim() : '',
    autoRun: source.autoRun === true,
    healthy: source.healthy !== false,
    error: typeof source.error === 'string' && source.error ? source.error : null,
  };
}

export function inboxCountsText(status) {
  const parts = [
    'Count: ' + status.count,
    'Queued: ' + status.pending,
    'Active: ' + status.active,
    'Completed: ' + status.completed,
    'Failed: ' + status.failed,
  ];
  if (status.scheduled) parts.push('Scheduled: ' + status.scheduled);
  if (status.ready) parts.push('Ready: ' + status.ready);
  if (status.retryHeld) parts.push('Retry held: ' + status.retryHeld);
  if (status.deleted) parts.push('In Trash: ' + status.deleted);
  return parts.join(' · ');
}

export function inboxIsVisible(status) {
  return Boolean(status && (status.paused || status.pending > 0 || status.active > 0 ||
    status.ready > 0 || status.failed > 0 || status.retryHeld > 0));
}

export function createInboxStatus({ mount, before = null, api, events, notify = () => {} } = {}) {
  if (!mount || typeof mount.querySelector !== 'function') throw Error('Task inbox status needs a mount.');
  const doc = mount.ownerDocument;
  const section = doc.createElement('section');
  section.id = 'next-chat-inbox-status';
  section.className = 'next-card next-chat-inbox-status';
  section.setAttribute('aria-label', 'Task inbox');
  section.hidden = true;
  const heading = doc.createElement('h3');
  heading.textContent = 'Task inbox';
  const stateLine = doc.createElement('p');
  stateLine.id = 'next-chat-inbox-state'; stateLine.className = 'next-help';
  stateLine.setAttribute('role', 'status'); stateLine.setAttribute('aria-live', 'polite');
  const countsLine = doc.createElement('p');
  countsLine.id = 'next-chat-inbox-counts'; countsLine.className = 'next-help';
  const reasonLine = doc.createElement('p');
  reasonLine.id = 'next-chat-inbox-reason'; reasonLine.className = 'next-help';
  const actions = doc.createElement('div'); actions.className = 'next-row';
  const resume = doc.createElement('button');
  resume.type = 'button'; resume.id = 'next-chat-inbox-resume'; resume.className = 'next-primary';
  resume.textContent = 'Resume inbox work'; resume.hidden = true;
  const retry = doc.createElement('button');
  retry.type = 'button'; retry.id = 'next-chat-inbox-retry';
  retry.textContent = 'Retry'; retry.hidden = true;
  actions.append(resume, retry);
  const note = doc.createElement('p');
  note.id = 'next-chat-inbox-note'; note.className = 'next-help';
  note.setAttribute('role', 'status'); note.setAttribute('aria-live', 'polite'); note.hidden = true;
  section.append(heading, stateLine, countsLine, reasonLine, actions, note);
  if (before && before.parentElement === mount) mount.insertBefore(section, before);
  else mount.append(section);

  let active = false, destroyed = false, loading = false, reloadQueued = false;
  let status = null, loadError = '', busy = false, notice = '', resumeError = '';
  let loadToken = 0, resumeToken = 0, unsubscribe = null;

  function paint() {
    if (destroyed) return;
    if (loadError) {
      section.hidden = false;
      stateLine.dataset.error = 'true';
      stateLine.textContent = 'Task inbox status is unavailable: ' + loadError;
      countsLine.hidden = true; reasonLine.hidden = true;
      resume.hidden = true; retry.hidden = false; retry.disabled = loading;
      note.hidden = true; note.textContent = '';
      return;
    }
    retry.hidden = true;
    if (!status) { section.hidden = true; return; }
    const visible = inboxIsVisible(status) || Boolean(resumeError) || Boolean(notice) || busy;
    section.hidden = !visible;
    if (!visible) return;
    stateLine.dataset.error = 'false';
    stateLine.textContent = status.paused
      ? 'Inbox paused — queued work will not start until you resume.'
      : 'Inbox not paused.';
    countsLine.hidden = false;
    countsLine.textContent = inboxCountsText(status);
    reasonLine.hidden = !status.paused;
    reasonLine.textContent = status.paused ? 'Pause reason: ' + (status.pauseReason || 'No reason was recorded.') : '';
    resume.hidden = !status.paused;
    resume.disabled = busy || loading;
    resume.textContent = busy ? 'Resuming…' : 'Resume inbox work';
    note.hidden = !(resumeError || notice);
    note.textContent = resumeError ? 'Resume failed: ' + resumeError : notice;
    note.className = resumeError ? 'next-help next-chat-error' : 'next-help';
  }

  async function load() {
    if (destroyed) return;
    if (loading) { reloadQueued = true; return; }
    const token = ++loadToken;
    loading = true; loadError = ''; notice = ''; resumeError = ''; paint();
    try {
      const result = await api('/api/inbox?items=false');
      if (destroyed || token !== loadToken) return;
      const next = normalizeInboxStatus(result);
      if (!next) throw Error('Task inbox status could not be read.');
      status = next;
    } catch (error) {
      if (!destroyed && token === loadToken)
        loadError = String(error?.message || error || 'Task inbox status could not be loaded.');
    } finally {
      if (!destroyed && token === loadToken) {
        loading = false; paint();
        if (reloadQueued) { reloadQueued = false; void load(); }
      }
    }
  }

  async function resumeWork() {
    if (destroyed || busy || !status?.paused) return;
    busy = true; resumeError = ''; notice = ''; paint();
    const token = ++resumeToken;
    try {
      const result = await api('/api/inbox/resume', 'POST', {});
      if (destroyed || token !== resumeToken) return;
      const next = normalizeInboxStatus(result);
      if (!next) throw Error('The inbox did not confirm its state after resume.');
      status = next; loadError = '';
      notice = next.paused
        ? 'The inbox reported it is still paused.'
        : 'Resume requested. Automatic inbox work can continue.';
      if (!next.paused) notify('Task inbox resumed.');
    } catch (error) {
      if (!destroyed && token === resumeToken) {
        resumeError = String(error?.message || error || 'The task inbox could not be resumed.');
        notify(resumeError, true);
      }
    } finally {
      if (!destroyed && token === resumeToken) { busy = false; paint(); }
    }
  }

  resume.addEventListener('click', () => void resumeWork());
  retry.addEventListener('click', () => void load());

  return {
    enter() {
      if (active || destroyed) return;
      active = true; busy = false;
      unsubscribe = events?.subscribe?.(event => {
        if (!active || destroyed || !event) return;
        if (event.type === 'inbox.updated') {
          const next = normalizeInboxStatus(event.data);
          if (next) { status = next; loadError = ''; paint(); }
          else void load();
        } else if (event.type === 'connection.reconnected') void load();
      }) || null;
      void load();
    },
    leave() {
      active = false; loadToken++; resumeToken++;
      unsubscribe?.(); unsubscribe = null;
      busy = false; loading = false; reloadQueued = false;
    },
    updateStatus(appStatus) {
      if (destroyed || !appStatus || typeof appStatus !== 'object') return;
      const source = appStatus.inbox && typeof appStatus.inbox === 'object' ? appStatus.inbox : appStatus;
      if (source === appStatus && !Object.hasOwn(appStatus, 'paused') && !Object.hasOwn(appStatus, 'count')) return;
      const next = normalizeInboxStatus(source);
      if (next) { status = next; loadError = ''; paint(); }
    },
    destroy() {
      this.leave(); destroyed = true;
      section.remove();
    },
  };
}
