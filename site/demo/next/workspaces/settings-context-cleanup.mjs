function localDay(date) {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  return year + '-' + month + '-' + String(date.getDate()).padStart(2, '0');
}

export function createContextCleanup({ mount, api, formatSize, onDeleted }) {
  mount.innerHTML = [
    '<h3>Delete old chat context</h3>',
    '<p class="next-help" id="context-cutoff-help">Remove older context archives saved for model handoffs. Your chat messages stay available. BLACKICE keeps archives needed by active or resumable work.</p>',
    '<label class="next-label" for="context-cutoff-date">Delete archives before this date</label>',
    '<div class="next-row"><input class="next-field" type="date" id="context-cutoff-date" aria-describedby="context-cutoff-help context-cutoff-boundary">',
    '<button type="button" id="context-cutoff-today">Include today</button></div>',
    '<p class="next-help" id="context-cutoff-boundary">Includes archives last modified before midnight at the start of this date in your local time.</p>',
    '<div class="next-row"><button type="button" id="context-cutoff-preview" disabled>Preview cleanup</button>',
    '<button type="button" class="next-primary" id="context-cutoff-apply" hidden disabled>Delete archives</button></div>',
    '<p class="next-help" id="context-cutoff-status" role="status" aria-live="polite"></p>'
  ].join('');
  const date = mount.querySelector('#context-cutoff-date');
  const today = mount.querySelector('#context-cutoff-today');
  const review = mount.querySelector('#context-cutoff-preview');
  const apply = mount.querySelector('#context-cutoff-apply');
  const status = mount.querySelector('#context-cutoff-status');
  let visible = false, pending = '', revision = 0, preview = null;

  function tomorrow() {
    const next = new Date();
    next.setDate(next.getDate() + 1);
    return localDay(next);
  }
  function selectedMidnight() {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date.value) || date.value > tomorrow()) return null;
    const midnight = new Date(date.value + 'T00:00:00');
    return localDay(midnight) === date.value ? midnight : null;
  }
  function update() {
    date.max = tomorrow();
    date.disabled = today.disabled = !visible || pending === 'apply';
    review.disabled = !visible || Boolean(pending) || !selectedMidnight();
    apply.hidden = !preview?.eligibleCount && pending !== 'apply';
    apply.disabled = !preview || !visible || Boolean(pending) || preview.beforeDate !== date.value || !preview.eligibleCount;
    if (pending === 'apply') apply.textContent = 'Deleting…';
    else if (!apply.hidden) apply.textContent = 'Delete ' + archives(preview.eligibleCount);
  }
  function archives(count) {
    return count.toLocaleString() + (count === 1 ? ' archive' : ' archives');
  }
  function invalidate() {
    revision++;
    preview = null;
    status.textContent = '';
    update();
  }
  date.addEventListener('input', invalidate);
  today.addEventListener('click', () => {
    if (today.disabled) return;
    date.value = tomorrow();
    invalidate();
  });
  review.addEventListener('click', async () => {
    const midnight = selectedMidnight();
    if (review.disabled || !midnight) return;
    const beforeDate = date.value, current = ++revision;
    preview = null;
    pending = 'preview';
    status.textContent = 'Measuring eligible archives…';
    update();
    try {
      const result = await api('/api/storage/context-retention/preview', 'POST',
        { beforeDate, timezoneOffsetMinutes: midnight.getTimezoneOffset() }, { deadlineMs: 180000 });
      if (current !== revision || beforeDate !== date.value) return;
      preview = result;
      status.textContent = (result.eligibleCount
        ? archives(result.eligibleCount) + ' eligible (' + formatSize(result.eligibleBytes) + '). Estimated space to recover: ' + formatSize(result.recoverableBytes) + '.'
        : 'No eligible archives before this date.') + ' Protected archives: ' + result.protectedCount.toLocaleString() + '.';
    } catch (error) {
      if (current === revision) status.textContent = 'Could not preview cleanup. ' + error.message;
    } finally {
      pending = '';
      update();
    }
  });
  apply.addEventListener('click', async () => {
    if (apply.disabled || !preview || preview.beforeDate !== date.value) return;
    const current = revision, { previewId } = preview;
    preview = null;
    pending = 'apply';
    status.textContent = 'Deleting eligible archives…';
    update();
    try {
      const result = await api('/api/storage/context-retention/apply', 'POST', { previewId }, { deadlineMs: 180000 });
      if (current === revision) {
        status.textContent = 'Deleted ' + archives(result.deletedCount) + ' (' + formatSize(result.deletedBytes) + '). Space recovered: ' +
          formatSize(result.recoveredBytes) + '. Protected archives: ' + result.protectedCount.toLocaleString() + '.';
      }
      onDeleted();
    } catch (error) {
      if (current === revision) status.textContent = 'Cleanup could not be confirmed. ' + error.message + ' Preview again for the current selection.';
    } finally {
      pending = '';
      update();
    }
  });
  update();
  return {
    setVisible(value) {
      if (visible === value) return;
      visible = value;
      date.value = '';
      invalidate();
    }
  };
}
