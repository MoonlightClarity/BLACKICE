import { createContextCleanup } from './settings-context-cleanup.mjs';

const size = bytes => {
  if (!Number.isFinite(bytes) || bytes < 0) return 'Unavailable';
  if (bytes < 1024) return bytes + ' B';
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let value = bytes, unit = -1;
  do { value /= 1024; unit++; } while (value >= 1024 && unit < units.length - 1);
  return value.toLocaleString(undefined, { maximumFractionDigits: 2 }) + ' ' + units[unit];
};

// Settings supplies public-facing copy without changing storage category IDs or
// the deletion boundaries shared by the API and startup cleanup.
const categories = {
  conversations: { title: 'Chats & activity', detail: 'Conversations and saved task runs.', removal: 'Deletes saved conversations and task history.' },
  context: { title: 'Knowledge & plans', detail: 'Saved knowledge, learned preferences, and planning records.', removal: 'Deletes saved knowledge and planning records. App and planning preferences remain.' },
  workspaces: { title: 'Projects & schedules', detail: 'Project records, schedules, workflows, and inbox items.', removal: 'Deletes project and scheduling records. Workspace files remain.' },
  workspaceFiles: { title: 'Workspace files', detail: 'Documents, code, and other files in BLACKICE-managed workspaces.', removal: 'Permanently deletes files in BLACKICE-managed workspaces, including documents and source code.' },
  actions: { title: 'Action history & undo', detail: 'Saved action results and file-change undo records.', removal: 'Deletes undo records and information BLACKICE uses to recognize previous actions.' },
  chatArtifacts: { title: 'Captured chat output', detail: 'Captured tool output, outcome reviews, and modular completion records of saved chats.', removal: 'Deletes captured output and outcome records of saved chats. The chats themselves stay readable.' },
  contextArchives: { title: 'Saved context archives', detail: 'Large saved context files, including parts other chats still reference.', secondary: true },
  localModels: { title: 'Local models & runtimes', detail: 'Downloaded local model weights and the local inference runtime.', removal: 'Deletes downloaded local models and the local runtime. BLACKICE downloads them again when you set up a local model.' },
  remoteGpu: { title: 'Remote GPU helper files', detail: 'Downloaded helper files for remote GPU sessions.', removal: 'Deletes downloaded remote GPU helper files. They are fetched again when you start a remote GPU session.' },
  media: { title: 'Attachments & downloads', detail: 'Files, downloads, and recordings saved through BLACKICE.', removal: 'Deletes saved attachments, downloads, and recordings. Keep a separate copy of files you need.' },
  browserCredentials: { title: 'Saved passwords', detail: 'Passwords saved in BLACKICE.', removal: 'Deletes passwords saved in BLACKICE. Website sessions and browser profiles remain.' },
  browser: { title: 'Browser data', detail: 'Browser profiles, signed-in sessions, and website storage. Usage is shown here; browser data cannot be cleared from this screen.' },
  runtimeSettings: { title: 'App settings', detail: 'Saved app preferences and planning configuration. These are kept during cleanup.', secondary: true },
  temporary: { title: 'Temporary files', detail: 'Temporary diagnostics and troubleshooting captures.', removal: 'Deletes temporary diagnostics and troubleshooting captures. BLACKICE creates new ones when needed.' },
  vm: { title: 'Files from earlier versions', detail: 'Files retained from an earlier BLACKICE feature. They may contain saved work and cannot be cleared from this screen.', secondary: true },
  browserCache: { title: 'Browser cache', detail: 'Cached files used to display BLACKICE. Usage is shown here; this cache cannot be cleared from this screen.', secondary: true }
};
const describe = item => categories[item.id] || { title: item.title, detail: item.detail, removal: item.detail };
const hasData = item => item.bytes > 0 || item.files > 0 || item.unsafe;
const timestamp = value => {
  const date = new Date(value);
  return value && Number.isFinite(date.getTime())
    ? date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : null;
};
const unavailable = item => item.unsafe ? (item.id === 'workspaceFiles' ? 'Some entries are linked or unsupported. Review workspace files to choose safe items.' : 'Cleanup unavailable: contains linked or unsupported files.') : '';

export function createStorageSettings({ mount, api, notify = () => {} }) {
  mount.innerHTML = [
    '<section class="next-card storage-overview" id="storage-overview">',
    '<div class="storage-heading"><div><h2>Storage usage</h2>',
    '<p class="next-help">Manage local storage.</p></div>',
    '<button type="button" id="storage-refresh">Refresh usage</button></div>',
    '<div class="storage-summary"><div><span class="storage-caption">Measured app storage</span>',
    '<strong id="storage-total">Measuring…</strong><span class="next-help" id="storage-measured"></span></div>',
    '<div><span class="storage-caption">Temporary files</span><strong id="storage-temporary-total">—</strong>',
    '<span id="storage-temporary-state" class="next-help">Measuring temporary files…</span>',
    '<button type="button" id="storage-review-temporary" disabled>Review temporary cleanup</button></div></div>',
    '<p class="next-help" id="storage-scan-status" role="status" aria-live="polite"></p>',
    '<div id="storage-pending-notice" class="storage-notice" hidden><strong id="storage-pending-title"></strong>',
    '<p class="next-help" id="storage-pending"></p><button type="button" id="storage-cancel" hidden>Cancel scheduled cleanup</button></div>',
    '<p id="storage-feedback" class="next-help" role="status" aria-live="polite"></p></section>',
    '<section class="next-card" id="storage-saved-usage"><h3>Your saved data</h3><p><a href="#schedule-history">Open saved schedule history</a> · Cronjobs are retired; use Goals for ongoing work.</p><div id="storage-usage" class="storage-usage-list"></div>',
    '<p id="storage-empty" class="next-help storage-empty" hidden>Saved chats and files will appear here as you use BLACKICE.</p>',
    '<p class="next-help">Usage covers the app-managed categories shown here.</p>',
    '<details id="storage-details" class="storage-details"><summary>Other app data &amp; technical details</summary>',
    '<div id="storage-system" class="storage-usage-list"></div><p class="next-help" id="storage-count"></p>',
    '<p class="next-help" id="storage-external"></p></details></section>',
    '<section class="next-card" id="storage-workspace-panel"><div class="storage-heading"><div><h3>Workspace files</h3>',
    '<p class="next-help">Select files or folders to review. Nothing is preselected; linked and unsupported items stay protected.</p></div>',
    '<button type="button" id="storage-workspace-open">Review workspace files</button></div>',
    '<div id="storage-workspace-browser" hidden><nav id="storage-workspace-breadcrumbs" aria-label="Workspace folders"></nav>',
    '<p id="storage-workspace-status" class="next-help" role="status" aria-live="polite"></p>',
    '<div id="storage-workspace-entries" class="storage-removal-list"></div>',
    '<button type="button" id="storage-workspace-more" hidden>Load more</button>',
    '<div id="storage-workspace-selected" class="next-help"></div></div></section>',
    '<section class="next-card storage-cleanup" id="storage-automatic"><h3>Automatic cleanup</h3>',
    '<div class="storage-policy"><label class="storage-checkbox-row"><input type="checkbox" id="storage-auto">',
    '<span>Automatically clear temporary files when BLACKICE starts</span></label>',
    '<p class="next-help">Applies to temporary diagnostics and troubleshooting files. Your chats, workspace files, action history, passwords, and browser data stay saved.</p>',
    '<div class="next-row"><button type="button" id="storage-save-policy">Save preference</button>',
    '<span class="next-help" id="storage-policy-feedback" role="status"></span></div></div></section>',
    '<section class="next-card" id="storage-cleanup-panel"><h3>Clean up</h3>',
    '<p class="next-help">Everything BLACKICE can clear: what you can free right now, what is removed the next time BLACKICE starts, and what BLACKICE clears for you.</p>',
    '<h4>Free space now</h4>',
    '<p class="next-help">Reclaimed as soon as you press Reclaim. Your chats and your workspace files are not touched.</p>',
    '<div id="storage-reclaim-list" class="storage-usage-list"></div>',
    '<p id="storage-reclaim-status" class="next-help" role="status" aria-live="polite"></p>',
    '<div class="next-row"><button type="button" id="storage-reclaim-refresh">Measure reclaimable space</button></div>',
    '<div id="storage-context-cutoff"></div>',
    '<h4>Removed on the next start</h4>',
    '<p class="next-help">Saved data you choose is deleted the next time BLACKICE starts. You can cancel that before it runs.</p>',
    '<div id="storage-cleanup-scheduled" class="storage-usage-list"></div>',
    '<div class="next-row"><button type="button" id="storage-cleanup-choose">Choose what to remove</button></div>',
    '<h4>Cleaned automatically</h4>',
    '<div id="storage-cleanup-automatic" class="storage-usage-list"></div>',
    '<div class="next-row"><button type="button" id="storage-cleanup-policy">Change the automatic rules</button></div>',
    '</section>',
    '<details class="next-card storage-delete" id="storage-delete"><summary>Delete saved data</summary>',
    '<div class="storage-delete-body"><p class="next-help">Choose categories or individual workspace items to remove. Their contents will be permanently deleted on the next startup of BLACKICE. You can cancel a scheduled cleanup before it starts.</p>',
    '<div id="storage-categories" class="storage-removal-list"></div>',
    '<p id="storage-selection" class="next-help storage-selection" role="status" aria-live="polite">No categories selected.</p>',
    '<label class="next-label" for="storage-confirm">Type DELETE SELECTED DATA to confirm</label>',
    '<input class="next-field" id="storage-confirm" autocomplete="off" spellcheck="false" placeholder="DELETE SELECTED DATA" aria-describedby="storage-selection">',
    '<div class="next-row"><button type="button" class="next-primary" id="storage-schedule" disabled>Schedule deletion on next startup</button></div>',
    '</div></details>',
    '<section class="next-card storage-details" id="storage-history"><h3>Cleanup history</h3>',
    '<p class="next-help" id="storage-report">No cleanup has been recorded.</p></section>'
  ].join('');
  const $ = id => mount.querySelector('#' + id);

  // Each task gets a separate view. Navigation never selects data or writes a setting.
  const sections=[['usage','Usage',['storage-overview','storage-saved-usage']],['workspace','Workspace files',['storage-workspace-panel']],['cleanup','Clean up',['storage-cleanup-panel']],['automatic','Automatic cleanup',['storage-automatic']],['delete','Delete saved data',['storage-delete']],['history','Cleanup history',['storage-history']]];
  const contextCleanup = createContextCleanup({ mount: $('storage-context-cutoff'), api, formatSize: size, onDeleted: refresh });
  const navigation=mount.ownerDocument.createElement('nav');
  navigation.className='next-settings-sections';navigation.setAttribute('role','tablist');navigation.setAttribute('aria-label','Storage and data');
  const notices=mount.ownerDocument.createElement('div');
  const workspaceNotice=mount.ownerDocument.createElement('p');workspaceNotice.id='storage-workspace-notice';workspaceNotice.className='next-help';workspaceNotice.setAttribute('role','status');workspaceNotice.hidden=true;
  notices.append($('storage-pending-notice'),$('storage-feedback'),workspaceNotice);
  mount.insertBefore(navigation,mount.children[0]);mount.insertBefore(notices,navigation);
  const views=new Map(),tabs=[];
  for(const [id,label,contents] of sections){
    const button=mount.ownerDocument.createElement('button');button.type='button';button.id='storage-tab-'+id;button.textContent=label;
    button.setAttribute('role','tab');button.setAttribute('aria-controls','storage-view-'+id);navigation.append(button);tabs.push(button);
    const panel=mount.ownerDocument.createElement('div');panel.id='storage-view-'+id;panel.setAttribute('role','tabpanel');panel.setAttribute('aria-labelledby',button.id);
    for(const content of contents)panel.append($(content));mount.append(panel);views.set(id,panel);
    button.addEventListener('click',()=>selectView(id));
    button.addEventListener('keydown',event=>{
      const index=tabs.indexOf(button);let next;
      if(event.key==='ArrowRight')next=(index+1)%tabs.length;
      else if(event.key==='ArrowLeft')next=(index+tabs.length-1)%tabs.length;
      else if(event.key==='Home')next=0;
      else if(event.key==='End')next=tabs.length-1;
      else return;
      event.preventDefault();tabs[next].focus();selectView(sections[next][0]);
    });
  }
  function selectView(id){
    if(!views.has(id))return;
    for(const [name,panel] of views){panel.hidden=name!==id;const button=$('storage-tab-'+name);button.setAttribute('aria-selected',String(name===id));button.tabIndex=name===id?0:-1;}
    contextCleanup.setVisible(id === 'cleanup');
    if (id === 'cleanup' && !reclaimSnapshot) void loadReclaim();
    if(id==='delete')$('storage-delete').open=true;
  }
  const reviewWorkspace=mount.ownerDocument.createElement('button');reviewWorkspace.type='button';reviewWorkspace.id='storage-review-workspace-selection';reviewWorkspace.textContent='Review selected files for deletion';
  reviewWorkspace.addEventListener('click',()=>{selectView('delete');$('storage-tab-delete').focus();});
  $('storage-workspace-browser').append(reviewWorkspace);
  selectView('usage');
  const refreshButton = $('storage-refresh'), list = $('storage-categories');
  const reclaimList = $('storage-reclaim-list'), reclaimStatus = $('storage-reclaim-status'), reclaimRefresh = $('storage-reclaim-refresh');
  const cleanupScheduled = $('storage-cleanup-scheduled'), cleanupAutomatic = $('storage-cleanup-automatic');
  let reclaimSnapshot = null, reclaimBusy = false;
  const renderReclaim = result => {
    const buckets = (result && result.buckets) || [];
    reclaimList.replaceChildren();
    // A source that could not be measured is reported, not silently left out.
    for (const problem of (result && result.problems) || []) {
      reclaimList.append(element('p', 'next-help storage-empty', (problem.scope || 'One source') + ' could not be measured: ' + (problem.message || 'unknown reason')));
    }
    if (!buckets.length) { reclaimList.append(element('p', 'next-help storage-empty', 'There is nothing to reclaim right now.')); return; }
    for (const bucket of buckets) {
      const row = element('div', 'storage-usage-row'), text = element('div');
      text.append(element('strong', '', bucket.title), element('p', 'next-help', bucket.detail));
      row.append(text, element('span', 'storage-size', size(bucket.bytes || 0)));
      const button = element('button', '', 'Reclaim');
      button.setAttribute('type', 'button');
      button.disabled = reclaimBusy || !bucket.reclaimable;
      button.addEventListener('click', () => { if (!button.disabled) void reclaimBucket(bucket.scope || bucket.id, button); });
      row.append(button);
      reclaimList.append(row);
    }
  };
  const renderCleanupGroups = () => {
    cleanupScheduled.replaceChildren();
    const removable = (snapshot?.categories || []).filter(item => item.deletable && !item.unsafe && hasData(item) && item.id !== 'workspaceFiles');
    if (!removable.length) cleanupScheduled.append(element('p', 'next-help storage-empty', 'There is no saved data waiting to be removed.'));
    else for (const item of removable) {
      const copy = describe(item), row = element('div', 'storage-usage-row'), text = element('div');
      text.append(element('strong', '', copy.title), element('p', 'next-help', copy.removal || copy.detail));
      row.append(text, element('span', 'storage-size', size(item.bytes)));
      cleanupScheduled.append(row);
    }
    cleanupAutomatic.replaceChildren();
    const categories = snapshot?.categories || [];
    const temporary = categories.find(item => item.id === 'temporary');
    const captured = categories.find(item => item.id === 'chatArtifacts');
    const bucket = scope => (reclaimSnapshot?.buckets || []).find(item => item.scope === scope || item.id === scope);
    const rules = [
      { title: 'Temporary files are cleared when BLACKICE starts.', detail: snapshot?.policy?.autoClearTemporaryOnStartup === true ? 'This is on.' : 'This is off. You can turn it on in Automatic cleanup.', bytes: temporary?.bytes },
      { title: 'Deleting a chat also removes what it captured.', detail: 'Captured output, outcome records, task notes and action records go with the chat.', bytes: captured?.bytes },
      { title: 'A file left behind by an interrupted save is removed after six hours.', detail: 'Nothing reads these files.', bytes: bucket('staleTemporaryFiles')?.bytes },
    ];
    for (const rule of rules) {
      const row = element('div', 'storage-usage-row'), text = element('div');
      text.append(element('strong', '', rule.title), element('p', 'next-help', rule.detail));
      row.append(text, element('span', 'storage-size', size(rule.bytes || 0)));
      cleanupAutomatic.append(row);
    }
  };
  const loadReclaim = async () => {
    if (destroyed || !active) return;
    reclaimStatus.textContent = 'Measuring reclaimable space…';
    try {
      const result = await api('/api/storage/reclaim', 'GET', undefined, { deadlineMs: 300000 });
      if (destroyed || !active) return;
      reclaimSnapshot = result;
      renderReclaim(result);
      renderCleanupGroups();
      reclaimStatus.textContent = result.at ? 'Measured ' + timestamp(result.at) : '';
    } catch (error) {
      if (!destroyed && active) reclaimStatus.textContent = 'Could not measure reclaimable space. ' + error.message;
    }
  };
  const reclaimBucket = async (scope, button) => {
    if (reclaimBusy || destroyed || !active) return;
    reclaimBusy = true;
    button.disabled = true;
    reclaimStatus.textContent = 'Reclaiming…';
    try {
      const result = await api('/api/storage/reclaim', 'POST', { scope });
      if (destroyed || !active) return;
      reclaimStatus.textContent = 'Reclaimed ' + size(result.bytes || 0) + '.';
      notify('Reclaimed ' + size(result.bytes || 0) + '.');
      await loadReclaim();
    } catch (error) {
      if (!destroyed && active) reclaimStatus.textContent = 'Reclaim failed. ' + error.message;
    } finally {
      reclaimBusy = false;
      if (!destroyed && active) renderReclaim(reclaimSnapshot);
    }
  };
  reclaimRefresh.addEventListener('click', () => { if (!reclaimBusy) void loadReclaim(); });
  $('storage-cleanup-choose').addEventListener('click', () => { selectView('delete'); $('storage-tab-delete').focus(); });
  $('storage-cleanup-policy').addEventListener('click', () => { selectView('automatic'); $('storage-tab-automatic').focus(); });
  const confirm = $('storage-confirm'), schedule = $('storage-schedule'), cancel = $('storage-cancel');
  const auto = $('storage-auto'), savePolicy = $('storage-save-policy'), reviewTemporary = $('storage-review-temporary');
  let active = false, destroyed = false, busy = false, loading = false, scanFailed = false;
  let snapshot = null, readSequence = 0, lifecycle = 0, overviewRead = null;
  const selected = new Set(), selectedWorkspace = new Map();
  let workspaceLoading = false, workspaceSequence = 0, workspaceResult = null, workspaceFailed = false;
  const workspaceOpen = $('storage-workspace-open'), workspaceMore = $('storage-workspace-more');
  const pendingNames = pending => [names(pending?.categories), ...(pending?.workspaceEntries || []).map(item => item.relativePath || item.name)].filter(Boolean).join(', ');
  const names = ids => (ids || []).map(id => categories[id]?.title || snapshot?.categories?.find(item => item.id === id)?.title || id).join(', ');
  const element = (tag, className, text) => {
    const node = mount.ownerDocument.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const updateControls = () => {
    if (destroyed) return;
    const ready = active && Boolean(snapshot) && !loading && !scanFailed;
    const pending = Boolean(snapshot?.pending || snapshot?.pendingError);
    const temporary = snapshot?.categories?.find(item => item.id === 'temporary');
    schedule.disabled = busy || !ready || pending || (!selected.size && !selectedWorkspace.size) || workspaceLoading || workspaceFailed || confirm.value !== 'DELETE SELECTED DATA';
    cancel.hidden = !pending;
    cancel.disabled = busy || loading || !active;
    savePolicy.disabled = auto.disabled = busy || !ready;
    confirm.disabled = busy || !ready || pending;
    refreshButton.disabled = busy || loading || workspaceLoading || !active;
    workspaceOpen.disabled = busy || !ready || pending || workspaceLoading;
    workspaceMore.disabled = busy || !ready || pending || workspaceLoading;
    for (const input of $('storage-workspace-entries').querySelectorAll('input')) {
      const item = workspaceResult?.entries?.find(value => value.id === input.value);
      input.disabled = busy || !ready || pending || workspaceLoading || !item?.selectable;
    }
    for (const button of $('storage-workspace-breadcrumbs').querySelectorAll('button')) button.disabled = busy || !ready || workspaceLoading;
    for (const button of $('storage-workspace-entries').querySelectorAll('button')) button.disabled = busy || !ready || workspaceLoading;
    reviewTemporary.disabled = busy || !ready || pending || !temporary?.deletable || temporary.unsafe || !hasData(temporary);
    for (const input of list.querySelectorAll('input')) {
      const item = snapshot?.categories?.find(value => value.id === input.value);
      input.disabled = busy || !ready || pending || !item?.deletable || item.unsafe;
    }
    const chosen = (snapshot?.categories || []).filter(item => selected.has(item.id));
    $('storage-workspace-selected').replaceChildren();
    for (const [id, item] of selectedWorkspace) {
      const row = element('div', 'next-row'), remove = element('button', '', 'Keep this item');
      remove.setAttribute('type', 'button'); remove.disabled = busy || !ready || pending;
      remove.addEventListener('click', () => {
        if (remove.disabled) return;
        selectedWorkspace.delete(id); confirm.value = ''; renderWorkspace(); updateControls();
      });
      row.append(element('span', '', (item.relativePath || item.name) + ' (' + size(item.bytes) + ')'), remove);
      $('storage-workspace-selected').append(row);
    }
    $('storage-selection').textContent = chosen.length
      ? chosen.length + (chosen.length === 1 ? ' category' : ' categories') + ' selected · ' + size(chosen.reduce((sum, item) => sum + item.bytes, 0)) + ' measured. Removes: ' + names(chosen.map(item => item.id)) + '.'
      : 'No categories selected.';
    if (selectedWorkspace.size) $('storage-selection').textContent += ' ' + selectedWorkspace.size + ' workspace item(s) selected (' +
      size([...selectedWorkspace.values()].reduce((sum, item) => sum + item.bytes, 0)) + '): ' +
      [...selectedWorkspace.values()].map(item => item.relativePath || item.name).join(', ') + '.';
    if (selectedWorkspace.size) $('storage-delete').open = true;
  };
  const note = (message, error = false) => {
    if (destroyed || !active) return;
    $('storage-feedback').textContent = message;
    $('storage-feedback').dataset.state = error ? 'error' : 'info';
    if (error) notify(message, true);
  };
  const usageRow = item => {
    const copy = describe(item), row = element('div', 'storage-usage-row'), text = element('div');
    row.dataset.category = item.id;
    text.append(element('strong', '', copy.title), element('p', 'next-help', copy.detail));
    if (item.unsafe) text.append(element('span', 'storage-status', unavailable(item)));
    row.append(text, element('span', 'storage-size', size(item.bytes)));
    return row;
  };
  function render(result) {
    const items = result.categories || [], visible = items.filter(hasData);
    const primary = visible.filter(item => item.id !== 'temporary' && !describe(item).secondary);
    const secondary = visible.filter(item => describe(item).secondary);
    const total = items.reduce((sum, item) => sum + (item.bytes || 0), 0);
    const temporary = items.find(item => item.id === 'temporary');
    $('storage-usage').replaceChildren(...primary.map(usageRow));
    $('storage-system').replaceChildren(...secondary.map(usageRow));
    $('storage-empty').hidden = primary.length > 0;
    $('storage-total').textContent = size(total);
    $('storage-temporary-total').textContent = temporary ? size(temporary.bytes) : 'Unavailable';
    $('storage-measured').textContent = timestamp(result.at) ? 'Measured ' + timestamp(result.at) : 'Latest measurement';
    $('storage-count').textContent = items.reduce((sum, item) => sum + (item.files || 0), 0).toLocaleString() + ' files measured. Linked files are excluded from the measurement.';
    $('storage-external').textContent = result.externalWorkspace
      ? 'Custom workspace: ' + result.externalWorkspace + '. Cleanup applies only to app-managed folders.'
      : 'Cleanup applies to BLACKICE-managed data. Other folders on your computer are kept.';
    $('storage-temporary-state').textContent = !temporary ? 'Temporary-file usage is unavailable.'
      : temporary.unsafe ? unavailable(temporary)
      : hasData(temporary) ? 'Diagnostics and troubleshooting files. Cleanup runs on the next startup.'
      : 'No temporary files to clear.';
    list.replaceChildren();
    const removable = visible.filter(item => item.deletable && item.id !== 'workspaceFiles');
    for (const id of selected) if (!removable.some(item => item.id === id && !item.unsafe) || result.pending || result.pendingError) selected.delete(id);
    for (const item of removable) {
      const copy = describe(item), label = element('label', 'storage-removal-row');
      const input = element('input'); input.setAttribute('type', 'checkbox'); input.value = item.id;
      input.checked = selected.has(item.id);
      input.setAttribute('aria-label', 'Delete ' + copy.title);
      input.addEventListener('change', () => {
        if (input.disabled) return;
        if (input.checked) selected.add(item.id); else selected.delete(item.id);
        confirm.value = '';
        updateControls();
      });
      const text = element('span', 'storage-removal-copy');
      text.append(element('strong', '', copy.title), element('span', 'next-help', copy.removal));
      if (item.unsafe) text.append(element('span', 'storage-status', unavailable(item)));
      label.append(input, text, element('span', 'storage-size', size(item.bytes)));
      list.append(label);
    }
    if (!removable.length) list.append(element('p', 'next-help storage-empty', 'There is no saved data available to delete.'));
    if (result.pending || result.pendingError) selectedWorkspace.clear();
    const pending = result.pending, attention = result.pendingError || pending && pending.status !== 'queued';
    $('storage-pending-notice').hidden = !pending && !result.pendingError && !result.startupWarning;
    $('storage-pending-title').textContent = attention || result.startupWarning ? 'Cleanup needs attention' : 'Cleanup scheduled';
    $('storage-pending').textContent = pending
      ? pending.status === 'queued'
        ? pendingNames(pending) + '. Runs on the next startup of BLACKICE. Your data is still present.'
        : pendingNames(pending) + '. Cleanup was interrupted. Some files may already have been deleted. Cancel this request before scheduling another cleanup.'
      : result.pendingError ? 'The saved cleanup request needs repair. Cancel it before scheduling another cleanup.' : '';
    if (result.startupWarning) $('storage-pending').textContent += ' The last startup could not complete cleanup: ' + result.startupWarning;
    auto.checked = result.policy?.autoClearTemporaryOnStartup === true;
    $('storage-policy-feedback').textContent = '';
    renderCleanupGroups();
    const report = result.lastCleanup;
    $('storage-report').textContent = report
      ? 'Completed ' + (timestamp(report.completedAt) || 'at an unavailable time') + ' · ' + pendingNames(report) + '. ' + size(report.bytesInspected) + ' measured before cleanup.'
      : 'No cleanup has been recorded.';
    updateControls();
  }
  function renderWorkspace() {
    if (!workspaceResult || destroyed) return;
    const entries = $('storage-workspace-entries'), crumbs = $('storage-workspace-breadcrumbs');
    crumbs.replaceChildren();
    for (const crumb of workspaceResult.breadcrumbs || []) {
      const button = element('button', '', crumb.name); button.setAttribute('type', 'button');
      button.addEventListener('click', () => { if (!button.disabled) void browseWorkspace(crumb.id); });
      crumbs.append(button);
    }
    entries.replaceChildren();
    for (const item of workspaceResult.entries || []) {
      const row = element('div', 'storage-removal-row'), label = element('label', 'storage-checkbox-row');
      const check = element('input'); check.value = item.id;
      check.setAttribute('type', 'checkbox'); check.setAttribute('aria-label', 'Delete ' + (item.relativePath || item.name));
      check.checked = selectedWorkspace.has(item.id);
      check.addEventListener('change', () => {
        if (check.disabled) return;
        if (check.checked) selectedWorkspace.set(item.id, item); else selectedWorkspace.delete(item.id);
        confirm.value = ''; updateControls();
      });
      label.append(check, element('span', '', item.name));
      const copy = element('div', 'storage-removal-copy'); copy.append(label);
      if (!item.selectable) copy.append(element('span', 'next-help', item.reason || 'Linked or unsupported item. This item will not be deleted.'));
      row.append(copy, element('span', 'storage-size', size(item.bytes)));
      if (item.hasChildren) {
        const open = element('button', '', 'Open folder'); open.setAttribute('type', 'button');
        open.addEventListener('click', () => { if (!open.disabled) void browseWorkspace(item.id); });
        row.append(open);
      }
      entries.append(row);
    }
    workspaceMore.hidden = workspaceResult.nextOffset == null;
    $('storage-workspace-status').textContent = workspaceResult.entries?.length ? 'Sizes exclude linked targets. Select only items you want permanently deleted on next startup.' : 'This folder has no entries.';
    updateControls();
  }
  async function browseWorkspace(parent = null, more = false) {
    if (destroyed || !active || busy || workspaceLoading || loading) return;
    const sequence = ++workspaceSequence, view = lifecycle;
    workspaceLoading = true; workspaceFailed = false; confirm.value = '';
    workspaceNotice.textContent='Measuring workspace files. Deletion is unavailable until this check finishes.';workspaceNotice.hidden=false;
    $('storage-workspace-browser').hidden = false;
    $('storage-workspace-status').textContent = 'Measuring folder contents...'; updateControls();
    try {
      const offset = more ? workspaceResult?.nextOffset || 0 : 0;
      const result = await api('/api/storage/workspace?parent=' + encodeURIComponent(parent || '') + '&offset=' + offset, 'GET', undefined, { deadlineMs: 180000 });
      if (!active || destroyed || sequence !== workspaceSequence || view !== lifecycle) return;
      workspaceResult = more ? { ...result, entries: [...workspaceResult.entries, ...result.entries] } : result;
      // Reconcile visible selections against the fresh measurement. Other folders
      // are revalidated by the server when scheduling and again at startup.
      for (const item of result.entries || []) if (selectedWorkspace.has(item.id)) {
        if (item.selectable) selectedWorkspace.set(item.id, item); else selectedWorkspace.delete(item.id);
      }
      renderWorkspace();
    } catch (error) {
      if (active && !destroyed && sequence === workspaceSequence && view === lifecycle) {
        workspaceFailed = true; $('storage-workspace-status').textContent = 'Folder scan failed. Review workspace files to retry. ' + error.message;
        workspaceNotice.textContent='Folder scan failed. Open Workspace files and choose Review workspace files to retry. '+error.message;workspaceNotice.hidden=false;
      }
    } finally { if (!destroyed && sequence === workspaceSequence) { workspaceLoading = false;if(!workspaceFailed){workspaceNotice.textContent='';workspaceNotice.hidden=true;} updateControls(); } }
  }
  workspaceOpen.addEventListener('click', () => { if (!workspaceOpen.disabled) void browseWorkspace(); });
  workspaceMore.addEventListener('click', () => { if (!workspaceMore.disabled) void browseWorkspace(workspaceResult?.parent, true); });
  async function refresh() {
    if (destroyed || !active) return;
    const read = ++readSequence;
    selectedWorkspace.clear(); confirm.value = ''; workspaceFailed = false;workspaceNotice.textContent='';workspaceNotice.hidden=true;
    workspaceResult = null; workspaceSequence++; workspaceLoading = false;
    $('storage-workspace-browser').hidden = true;
    loading = true;
    updateControls();
    $('storage-scan-status').textContent = snapshot ? 'Refreshing usage… Previous measurement shown.' : 'Measuring saved files… Large workspaces can take a minute.';
    try {
      // A scan walks files on disk and continues on the server if this panel is
      // left. Reuse that read on reentry instead of starting overlapping scans.
      overviewRead ||= api('/api/storage/overview', 'GET', undefined, { deadlineMs: 180000 })
        .finally(() => { overviewRead = null; });
      const result = await overviewRead;
      if (!active || destroyed || read !== readSequence) return;
      snapshot = result;
      scanFailed = false;
      render(result);
      $('storage-scan-status').textContent = '';
      if ($('storage-feedback').dataset.state === 'error') {
        $('storage-feedback').textContent = '';
        $('storage-feedback').dataset.state = 'info';
      }
    } catch (error) {
      if (active && !destroyed && read === readSequence) {
        scanFailed = true;
        if (!snapshot) {
          $('storage-total').textContent = 'Unavailable';
          $('storage-temporary-total').textContent = 'Unavailable';
          $('storage-temporary-state').textContent = 'Refresh usage to measure temporary files.';
        }
        $('storage-scan-status').textContent = 'Storage scan failed. ' + (snapshot ? 'Previous measurement shown. ' : '') + 'Refresh usage to try again.';
        note(error.message, true);
      }
    } finally {
      if (!destroyed && read === readSequence) { loading = false; updateControls(); }
    }
  }
  confirm.addEventListener('input', updateControls);
  refreshButton.addEventListener('click', () => { if (!busy && !loading) void refresh(); });
  reviewTemporary.addEventListener('click', () => {
    if (reviewTemporary.disabled) return;
    selected.clear(); selectedWorkspace.clear(); selected.add('temporary'); confirm.value = '';
    for (const input of list.querySelectorAll('input')) input.checked = input.value === 'temporary';
    selectView('delete');
    updateControls();
    $('storage-delete').scrollIntoView?.({ block: 'start' });
    Array.from(list.querySelectorAll('input')).find(input => input.value === 'temporary')?.focus();
  });
  schedule.addEventListener('click', async () => {
    if (schedule.disabled || destroyed || !active || busy) return;
    busy = true; updateControls();
    const ids = [...selected], view = lifecycle;
    try {
      const saved = await api('/api/storage/cleanup', 'POST', { categories: ids, confirmation: confirm.value,
        ...(selectedWorkspace.size ? { workspaceEntries: [...selectedWorkspace.keys()] } : {}) });
      if (destroyed || !active || view !== lifecycle) return;
      selected.clear(); confirm.value = '';
      snapshot = { ...snapshot, pending: saved.pending, pendingError: null, startupWarning: null };
      render(snapshot);
      await refresh();
      if (destroyed || !active || view !== lifecycle) return;
      note('Scheduled ' + pendingNames(saved.pending) + ' for deletion on the next startup. No data has been deleted yet.');
      notify('Storage cleanup scheduled for the next startup.');
    } catch (error) { if (!destroyed && active && view === lifecycle) { scanFailed = true; note(error.message, true); } }
    finally {
      busy = false;
      if (!destroyed && active && view !== lifecycle) await refresh();
      updateControls();
    }
  });
  cancel.addEventListener('click', async () => {
    if (cancel.disabled || destroyed || !active || busy) return;
    busy = true; updateControls();
    const view = lifecycle;
    try {
      const outcome = await api('/api/storage/cleanup/cancel', 'POST', {});
      if (destroyed || !active || view !== lifecycle) return;
      snapshot = { ...snapshot, pending: null, pendingError: null, startupWarning: null };
      render(snapshot);
      await refresh();
      if (destroyed || !active || view !== lifecycle) return;
      note(outcome.partial
        ? 'Cleanup cancelled. Some files may already have been removed; cancellation cannot restore them.'
        : outcome.cancelled ? 'Scheduled cleanup cancelled before startup.' : 'No scheduled cleanup remains.');
    } catch (error) { if (!destroyed && active && view === lifecycle) note(error.message, true); }
    finally {
      busy = false;
      if (!destroyed && active && view !== lifecycle) await refresh();
      updateControls();
    }
  });
  auto.addEventListener('change', () => { $('storage-policy-feedback').textContent = 'Unsaved change.'; });
  savePolicy.addEventListener('click', async () => {
    if (savePolicy.disabled || destroyed || !active || busy) return;
    busy = true; updateControls();
    const view = lifecycle, enabled = auto.checked;
    try {
      await api('/api/storage/policy', 'POST', { autoClearTemporaryOnStartup: enabled });
      if (destroyed || !active || view !== lifecycle) return;
      snapshot.policy = { autoClearTemporaryOnStartup: enabled };
      $('storage-policy-feedback').textContent = enabled ? 'Saved. Temporary files will be cleared at startup.' : 'Saved. Automatic cleanup is off.';
      notify('Automatic cleanup preference saved.');
    } catch (error) {
      if (!destroyed && active && view === lifecycle) { $('storage-policy-feedback').textContent = error.message; notify(error.message, true); }
    } finally {
      busy = false;
      if (!destroyed && active && view !== lifecycle) await refresh();
      updateControls();
    }
  });
  return {
    enter() { if (destroyed || active) return; active = true; lifecycle++; void refresh(); },
    leave() {
      if (destroyed) return;
      active = false; lifecycle++; readSequence++; loading = false;
      selected.clear(); selectedWorkspace.clear(); workspaceResult = null; workspaceSequence++; workspaceLoading = false; workspaceFailed = false; $('storage-workspace-browser').hidden = true; confirm.value = ''; snapshot = null; scanFailed = false; reclaimSnapshot = null;
      $('storage-delete').open = false; selectView('usage');workspaceNotice.textContent='';workspaceNotice.hidden=true;
      $('storage-feedback').textContent = ''; $('storage-policy-feedback').textContent = '';
      updateControls();
    },
    updateStatus() {},
    destroy() { this.leave(); destroyed = true; mount.replaceChildren(); }
  };
}
