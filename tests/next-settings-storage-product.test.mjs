import test from 'node:test';
import assert from 'node:assert/strict';
import { planningDOM } from './fixture-planning-dom.mjs';
import { createStorageSettings } from '../public/next/workspaces/settings-storage.mjs';

const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const until = async predicate => {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await tick();
  }
  throw Error('Storage settings did not settle.');
};
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
};
const category = (id, bytes, extra = {}) => ({ id, title: id, detail: 'Internal detail', bytes, files: bytes ? 1 : 0, deletable: true, unsafe: false, ...extra });
const initial = () => ({
  at: '2026-11-12T18:00:00.000Z',
  categories: [
    category('conversations', 2048), category('temporary', 4096),
    category('workspaceFiles', 8192, { unsafe: true }),
    category('vm', 0, { deletable: false })
  ],
  pending: null, policy: { autoClearTemporaryOnStartup: false }, lastCleanup: null,
  externalWorkspace: null
});
async function setup(t, { state = initial(), beforeApi = async () => {}, waitForScan = true } = {}) {
  const dom = planningDOM(t), calls = [], notices = [];
  const api = async (route, method = 'GET', body, options) => {
    calls.push({ route, method, body, options });
    const response = await beforeApi(route, method, body, options);
    if (response !== undefined) return response;
    if (route === '/api/storage/overview') return structuredClone(state);
    if (route === '/api/storage/cleanup') {
      state.pending = { categories: body.categories, status: 'queued' };
      return { pending: state.pending, applies: 'next-startup' };
    }
    if (route === '/api/storage/cleanup/cancel') {
      const partial = Boolean(state.pending && state.pending.status !== 'queued');
      state.pending = null;
      return { cancelled: true, partial };
    }
    if (route === '/api/storage/policy') return state.policy = { ...body };
    throw Error('Unexpected route ' + route);
  };
  const workspace = createStorageSettings({ mount: dom.mount, api, notify: (...args) => notices.push(args) });
  t.after(() => workspace.destroy());
  workspace.enter();
  if (waitForScan) await until(() => !dom.$('#storage-refresh').disabled);
  const inputFor = id => Array.from(dom.$('#storage-categories').querySelectorAll('input')).find(input => input.value === id);
  return { ...dom, workspace, calls, notices, state, inputFor, posts: () => calls.filter(call => call.method === 'POST') };
}

test('a new install shows an empty saved-data state without empty legacy controls', async t => {
  const state = initial();
  state.categories = state.categories.map(item => ({ ...item, bytes: 0, files: 0, unsafe: false }));
  state.categories.push(category('runtimeSettings', 128, { deletable: false }));
  const d = await setup(t, { state });
  assert.equal(d.$('#storage-total').textContent, '128 B');
  assert.equal(d.$('#storage-empty').hidden, false);
  assert.equal(d.$('#storage-usage').children.length, 0);
  assert.match(d.$('#storage-system').textContent, /App settings/);
  assert.doesNotMatch(d.$('#storage-system').textContent, /Files from earlier versions/);
  assert.equal(d.$('#storage-categories').querySelectorAll('input').length, 0);
  assert.equal(d.$('#storage-delete').open, false);
  assert.equal(d.$('#storage-review-temporary').disabled, true);
  assert.match(d.$('#storage-temporary-state').textContent, /No temporary files/);
  assert.deepEqual(d.posts(), []);
});

test('refresh preserves prior measurements and disables mutations until a successful retry', async t => {
  const hold = deferred();
  let scan = 0;
  const d = await setup(t, { beforeApi: route => route === '/api/storage/overview' && ++scan === 2 ? hold.promise : undefined });
  const checkbox = d.inputFor('conversations');
  checkbox.checked = true; await checkbox.dispatch('change');
  await d.input('#storage-confirm', 'DELETE SELECTED DATA');
  assert.equal(d.$('#storage-schedule').disabled, false);
  const measured = d.$('#storage-total').textContent;
  await d.click('#storage-refresh');
  assert.equal(d.$('#storage-total').textContent, measured);
  assert.match(d.$('#storage-scan-status').textContent, /Refreshing.*Previous measurement/);
  for (const id of ['storage-schedule', 'storage-save-policy', 'storage-review-temporary', 'storage-confirm']) assert.equal(d.$('#' + id).disabled, true);
  hold.reject(Error('Offline'));
  await until(() => /scan failed/i.test(d.$('#storage-scan-status').textContent));
  assert.equal(d.$('#storage-total').textContent, measured);
  assert.equal(d.$('#storage-schedule').disabled, true);
  assert.equal(d.$('#storage-save-policy').disabled, true);
  assert.equal(d.$('#storage-refresh').disabled, false);
  await d.click('#storage-schedule');
  assert.deepEqual(d.posts(), []);
  await d.click('#storage-refresh');
  await until(() => !d.$('#storage-save-policy').disabled);
  assert.equal(d.$('#storage-scan-status').textContent, '');
});

test('an initial scan failure reports unavailable usage and permits retry', async t => {
  let failed = false;
  const d = await setup(t, { beforeApi: route => {
    if (route === '/api/storage/overview' && !failed) { failed = true; throw Error('Cannot measure storage'); }
  } });
  assert.equal(d.$('#storage-total').textContent, 'Unavailable');
  assert.equal(d.$('#storage-temporary-total').textContent, 'Unavailable');
  assert.match(d.$('#storage-scan-status').textContent, /Refresh usage to try again/);
  assert.equal(d.$('#storage-review-temporary').disabled, true);
  assert.equal(d.$('#storage-save-policy').disabled, true);
  assert.deepEqual(d.posts(), []);
  await d.click('#storage-refresh');
  await until(() => !d.$('#storage-review-temporary').disabled);
  assert.notEqual(d.$('#storage-total').textContent, 'Unavailable');
});

test('temporary cleanup reviews only temporary files and requires fresh exact confirmation', async t => {
  const d = await setup(t), chat = d.inputFor('conversations');
  chat.checked = true; await chat.dispatch('change');
  await d.input('#storage-confirm', 'DELETE SELECTED DATA');
  await d.click('#storage-review-temporary');
  assert.equal(d.$('#storage-delete').open, true);
  assert.equal(d.document.activeElement, d.inputFor('temporary'));
  assert.equal(chat.checked, false);
  assert.equal(d.inputFor('temporary').checked, true);
  assert.equal(d.$('#storage-confirm').value, '');
  assert.match(d.$('#storage-selection').textContent, /1 category.*Temporary files/);
  assert.deepEqual(d.posts(), []);
  await d.input('#storage-confirm', 'delete selected data');
  await d.click('#storage-schedule');
  assert.deepEqual(d.posts(), []);
  await d.input('#storage-confirm', 'DELETE SELECTED DATA');
  await d.click('#storage-schedule');
  assert.deepEqual(d.posts().map(call => ({ route: call.route, body: call.body })), [
    { route: '/api/storage/cleanup', body: { categories: ['temporary'], confirmation: 'DELETE SELECTED DATA' } }
  ]);
  assert.match(d.$('#storage-pending').textContent, /Temporary files.*next startup.*still present/);
});


test('queued cleanup, cancellation, and history describe data using public category names', async t => {
  const state = initial();
  state.pending = { categories: ['actions', 'browserCredentials'], status: 'queued' };
  state.lastCleanup = { completedAt: '2026-11-11T18:00:00.000Z', categories: ['context', 'workspaces'], bytesInspected: 2048 };
  const d = await setup(t, { state });
  assert.equal(d.$('#storage-pending-notice').hidden, false);
  assert.match(d.$('#storage-pending').textContent, /Action history & undo, Saved passwords/);
  assert.doesNotMatch(d.$('#storage-pending').textContent, /browserCredentials/);
  assert.equal(d.$('#storage-review-temporary').disabled, true);
  assert.match(d.$('#storage-report').textContent, /Knowledge & plans, Projects & schedules/);
  assert.doesNotMatch(d.$('#storage-report').textContent, /T18:00:00/);
  await d.click('#storage-cancel');
  assert.deepEqual(d.posts().map(call => call.route), ['/api/storage/cleanup/cancel']);
  assert.equal(d.$('#storage-pending-notice').hidden, true);
  assert.match(d.$('#storage-feedback').textContent, /cancelled before startup/);
  assert.equal(d.$('#storage-review-temporary').disabled, false);
});

test('reentry shares an in-flight measurement and a later refresh starts a new scan', async t => {
  const hold = deferred();
  let scan = 0;
  const d = await setup(t, { waitForScan: false, beforeApi: route => route === '/api/storage/overview' && ++scan === 1 ? hold.promise : undefined });
  d.workspace.leave();
  d.workspace.enter();
  assert.equal(d.calls.filter(call => call.route === '/api/storage/overview').length, 1);
  assert.equal(d.calls[0].options.deadlineMs, 180000);
  assert.equal(d.$('#storage-refresh').disabled, true);
  hold.resolve({ ...initial(), categories: [category('conversations', 1024 * 1024)] });
  await until(() => !d.$('#storage-refresh').disabled);
  assert.equal(d.$('#storage-total').textContent, '1 MiB');
  assert.equal(d.$('#storage-pending-notice').hidden, true);
  await d.click('#storage-refresh');
  await until(() => !d.$('#storage-refresh').disabled);
  assert.equal(d.calls.filter(call => call.route === '/api/storage/overview').length, 2);
  assert.equal(d.$('#storage-total').textContent, '14 KiB');
  assert.equal(d.$('#storage-review-temporary').disabled, false);
  assert.deepEqual(d.posts(), []);
});

test('acknowledged cleanup stays cancellable after a scan failure and recovery clears errors', async t => {
  let failScan = false;
  const d = await setup(t, { beforeApi: route => {
    if (route === '/api/storage/overview' && failScan) throw Error('Storage scan interrupted');
  } });
  await d.click('#storage-review-temporary');
  await d.input('#storage-confirm', 'DELETE SELECTED DATA');
  failScan = true;
  await d.click('#storage-schedule');
  assert.match(d.$('#storage-scan-status').textContent, /scan failed/i);
  assert.equal(d.$('#storage-pending-notice').hidden, false);
  assert.match(d.$('#storage-pending').textContent, /Temporary files.*still present/);
  assert.equal(d.$('#storage-cancel').hidden, false);
  assert.equal(d.$('#storage-cancel').disabled, false);
  assert.equal(d.$('#storage-schedule').disabled, true);
  await d.click('#storage-cancel');
  assert.deepEqual(d.posts().map(call => call.route), ['/api/storage/cleanup', '/api/storage/cleanup/cancel']);
  assert.equal(d.$('#storage-pending-notice').hidden, true);
  assert.match(d.$('#storage-feedback').textContent, /cancelled before startup/);
  await d.click('#storage-refresh');
  await until(() => !d.$('#storage-refresh').disabled);
  assert.equal(d.$('#storage-feedback').dataset.state, 'error');
  assert.match(d.$('#storage-feedback').textContent, /Storage scan interrupted/);
  failScan = false;
  await d.click('#storage-refresh');
  await until(() => !d.$('#storage-review-temporary').disabled);
  assert.equal(d.$('#storage-scan-status').textContent, '');
  assert.equal(d.$('#storage-feedback').textContent, '');
  assert.equal(d.$('#storage-feedback').dataset.state, 'info');
});

test('workspace drilldown protects links but permits safe siblings and sends exact item IDs', async t => {
  const root = { parent: null, breadcrumbs: [{id:null,name:'Workspace files'}], nextOffset: null, entries: [
    {id:'folder',name:'experiments',relativePath:'workspace/experiments',kind:'directory',bytes:8192,files:4,selectable:false,reason:'Contains linked items',hasChildren:true},
    {id:'safe',name:'notes.txt',relativePath:'workspace/notes.txt',kind:'file',bytes:128,files:1,selectable:true,hasChildren:false}
  ] };
  const nested = { parent:'folder',breadcrumbs:[{id:null,name:'Workspace files'},{id:'folder',name:'experiments'}], nextOffset:null, entries:[
    {id:'link',name:'node_modules',relativePath:'workspace/experiments/node_modules',kind:'link',bytes:0,files:0,selectable:false,reason:'Linked target is protected',hasChildren:false},
    {id:'report',name:'report.json',relativePath:'workspace/experiments/report.json',kind:'file',bytes:512,files:1,selectable:true,hasChildren:false}
  ]};
  const d = await setup(t, {beforeApi: route => route.startsWith('/api/storage/workspace?') ? structuredClone(route.includes('parent=folder') ? nested : root) : undefined});
  assert.equal(d.inputFor('workspaceFiles'), undefined);
  await d.click('#storage-workspace-open');
  await until(() => d.$('#storage-workspace-entries').querySelectorAll('input').length === 2 && !d.$('#storage-workspace-open').disabled);
  let checks = d.$('#storage-workspace-entries').querySelectorAll('input');
  assert.equal(checks[0].disabled,true); assert.equal(checks[1].disabled,false);
  checks[1].checked=true; await checks[1].dispatch('change');
  await d.$('#storage-workspace-entries').querySelector('button').dispatch('click');
  await until(() => /node_modules/.test(d.$('#storage-workspace-entries').textContent) && !d.$('#storage-workspace-open').disabled);
  checks=d.$('#storage-workspace-entries').querySelectorAll('input');
  assert.equal(checks[0].disabled,true);
  checks[1].checked=true; await checks[1].dispatch('change');
  assert.match(d.$('#storage-selection').textContent,/2 workspace item/);
  assert.match(d.$('#storage-selection').textContent,/notes.txt/);
  assert.match(d.$('#storage-selection').textContent,/report.json/);
  await d.input('#storage-confirm','DELETE SELECTED DATA');
  await d.click('#storage-schedule');
  assert.deepEqual(d.posts()[0].body,{categories:[],confirmation:'DELETE SELECTED DATA',workspaceEntries:['safe','report']});
});

test('workspace refresh and leaving invalidate selections; late folder response is ignored', async t => {
  const hold=deferred(); let reads=0;
  const listing={parent:null,breadcrumbs:[{id:null,name:'Workspace files'}],nextOffset:null,entries:[{id:'safe',name:'notes',bytes:128,files:1,selectable:true}]};
  const d=await setup(t,{beforeApi:route=>route.startsWith('/api/storage/workspace?') ? (++reads===2 ? hold.promise : listing) : undefined});
  await d.click('#storage-workspace-open');
  await until(()=>d.$('#storage-workspace-entries').querySelectorAll('input').length===1 && !d.$('#storage-workspace-open').disabled);
  const check=d.$('#storage-workspace-entries').querySelector('input'); check.checked=true; await check.dispatch('change');
  await d.input('#storage-confirm','DELETE SELECTED DATA');
  await d.click('#storage-refresh'); await until(()=>!d.$('#storage-refresh').disabled);
  assert.equal(d.$('#storage-confirm').value,'');
  assert.equal(d.$('#storage-schedule').disabled,true);
  await d.click('#storage-workspace-open');
  d.workspace.leave(); d.workspace.enter();
  hold.resolve(listing); await tick(); await until(()=>!d.$('#storage-refresh').disabled);
  assert.equal(d.$('#storage-workspace-browser').hidden,true);
  assert.equal(d.$('#storage-schedule').disabled,true);
});

test('workspace listing failure blocks stale deletion and recovers on retry', async t => {
  let reads=0;
  const d=await setup(t,{beforeApi:route=>{
    if(!route.startsWith('/api/storage/workspace?'))return;
    if(++reads===1)throw Error('Folder unavailable');
    return {parent:null,breadcrumbs:[{id:null,name:'Workspace files'}],nextOffset:null,entries:[]};
  }});
  await d.click('#storage-workspace-open');
  await until(()=>/scan failed/.test(d.$('#storage-workspace-status').textContent));
  assert.equal(d.$('#storage-schedule').disabled,true);
  assert.equal(d.$('#storage-workspace-open').disabled,false);
  await d.click('#storage-workspace-open');
  await until(()=>/no entries/.test(d.$('#storage-workspace-status').textContent));
});

test('storage task tabs isolate controls, preserve selection across views, and never mutate on navigation', async t => {
 const d=await setup(t);
 const tabs=['usage','workspace','automatic','delete','history'];
 for(const id of tabs)assert.equal(d.$('#storage-view-'+id).hidden,id!=='usage');
 assert.equal(d.$('#storage-tab-usage').getAttribute('aria-selected'),'true');
 await d.click('#storage-tab-delete');
 assert.equal(d.$('#storage-delete').open,true);
 const checkbox=d.inputFor('conversations');checkbox.checked=true;await checkbox.dispatch('change');
 await d.input('#storage-confirm','DELETE SELECTED DATA');
 await d.click('#storage-tab-history');
 assert.equal(d.$('#storage-view-delete').hidden,true);
 assert.equal(d.$('#storage-view-history').hidden,false);
 await d.$('#storage-tab-history').dispatch('keydown',{key:'Home'});
 assert.equal(d.$('#storage-tab-usage').getAttribute('aria-selected'),'true');
 assert.equal(document.activeElement,d.$('#storage-tab-usage'));
 await d.click('#storage-tab-delete');
 assert.equal(checkbox.checked,true);assert.equal(d.$('#storage-confirm').value,'DELETE SELECTED DATA');
 assert.deepEqual(d.posts(),[]);
 d.workspace.leave();d.workspace.enter();await until(()=>!d.$('#storage-refresh').disabled);
 assert.equal(d.$('#storage-view-usage').hidden,false);
 assert.equal(d.$('#storage-confirm').value,'');assert.equal(d.$('#storage-schedule').disabled,true);
 assert.deepEqual(d.posts(),[]);
});
test('temporary cleanup review switches to deletion view but never schedules automatically',async t=>{
 const d=await setup(t);await d.click('#storage-review-temporary');
 assert.equal(d.$('#storage-view-delete').hidden,false);assert.equal(d.$('#storage-tab-delete').getAttribute('aria-selected'),'true');
 assert.equal(d.inputFor('temporary').checked,true);assert.equal(d.$('#storage-confirm').value,'');assert.equal(d.$('#storage-schedule').disabled,true);
 assert.deepEqual(d.posts(),[]);
});

test('a folder scan failing after a tab switch stays visible and clears after retry',async t=>{
 const hold=deferred();let reads=0;
 const d=await setup(t,{beforeApi:route=>route.startsWith('/api/storage/workspace?')?(++reads===1?hold.promise:{entries:[],breadcrumbs:[],nextOffset:null}):undefined});
 await d.click('#storage-tab-workspace');await d.click('#storage-workspace-open');await d.click('#storage-tab-delete');
 assert.equal(d.$('#storage-workspace-notice').hidden,false);
 hold.reject(Error('Synthetic access failure'));await until(()=>/Folder scan failed/.test(d.$('#storage-workspace-notice').textContent));
 assert.equal(d.$('#storage-view-workspace').hidden,true);assert.equal(d.$('#storage-workspace-notice').hidden,false);
 assert.match(d.$('#storage-workspace-notice').textContent,/Open Workspace files/);
 assert.equal(d.$('#storage-schedule').disabled,true);
 await d.click('#storage-tab-workspace');await d.click('#storage-workspace-open');await until(()=>d.$('#storage-workspace-notice').hidden);
 assert.deepEqual(d.posts(),[]);
});

test('dated context cleanup previews local midnight and deletes only the reviewed archives', async t => {
  const previewRoute = '/api/storage/context-retention/preview';
  const applyRoute = '/api/storage/context-retention/apply';
  const result = { eligibleCount: 3, eligibleBytes: 4096, recoverableBytes: 2048, protectedCount: 1 };
  const d = await setup(t, { beforeApi: (route, method, body) => {
    if (route === previewRoute) return { ...result, beforeDate: body.beforeDate, previewId: 'review-3' };
    if (route === applyRoute) return { deletedCount: 2, deletedBytes: 3500, recoveredBytes: 1024, protectedCount: 2 };
  } });
  await d.click('#storage-tab-cleanup');
  assert.equal(d.$('#context-cutoff-date').getAttribute('type'), 'date');
  assert.equal(d.$('#context-cutoff-preview').disabled, true);
  await d.input('#context-cutoff-date', '2020-02-31');
  assert.equal(d.$('#context-cutoff-preview').disabled, true);
  await d.input('#context-cutoff-date', '2020-03-08');
  await d.click('#context-cutoff-preview');
  assert.deepEqual(d.posts().map(call => [call.route, call.body]), [[previewRoute, {
    beforeDate: '2020-03-08', timezoneOffsetMinutes: new Date(2020, 2, 8).getTimezoneOffset()
  }]]);
  assert.match(d.$('#context-cutoff-status').textContent, /3 archives.*4 KiB.*2 KiB.*1/);
  assert.equal(d.$('#context-cutoff-apply').textContent, 'Delete 3 archives');
  await d.input('#context-cutoff-date', '2020-03-09');
  assert.equal(d.$('#context-cutoff-apply').hidden, true);
  await d.click('#context-cutoff-apply');
  assert.equal(d.posts().length, 1);
  await d.click('#context-cutoff-preview');
  await d.click('#context-cutoff-apply');
  assert.deepEqual(d.posts().slice(-1).map(call => [call.route, call.body]), [[applyRoute, { previewId: 'review-3' }]]);
  assert.match(d.$('#context-cutoff-status').textContent, /Deleted 2 archives.*Space recovered: 1 KiB.*2/);
  assert.equal(d.$('#context-cutoff-apply').hidden, true);
  assert.equal(d.posts().some(call => call.route === '/api/storage/cleanup'), false);
});

test('context cleanup includes today on request and discards stale previews and duplicate deletions', async t => {
  const first = deferred(), applying = deferred();
  let previews = 0, applies = 0;
  const d = await setup(t, { beforeApi: async (route, method, body) => {
    if (route.endsWith('/context-retention/preview')) {
      if (++previews === 1) await first.promise;
      return { previewId: 'review-' + previews, beforeDate: body.beforeDate, eligibleCount: 1,
        eligibleBytes: 2048, recoverableBytes: 1024, protectedCount: 0 };
    }
    if (route.endsWith('/context-retention/apply')) {
      applies++;
      await applying.promise;
      throw Error('Preview expired.');
    }
  } });
  await d.click('#storage-tab-cleanup');
  await d.click('#context-cutoff-today');
  const end = new Date();
  end.setDate(end.getDate() + 1);
  const expectedDate = [end.getFullYear(), ...[end.getMonth() + 1, end.getDate()].map(n => String(n).padStart(2, '0'))].join('-');
  assert.equal(d.$('#context-cutoff-date').value, expectedDate);
  assert.equal(d.posts().length, 0);
  const pending = d.click('#context-cutoff-preview');
  await until(() => previews === 1);
  await d.input('#context-cutoff-date', '2020-01-01');
  first.resolve();
  await pending;
  assert.equal(d.$('#context-cutoff-apply').hidden, true);
  await d.click('#context-cutoff-preview');
  const deleting = d.click('#context-cutoff-apply');
  await until(() => applies === 1);
  await d.click('#context-cutoff-apply');
  assert.equal(applies, 1);
  applying.resolve();
  await deleting;
  assert.match(d.$('#context-cutoff-status').textContent, /Preview expired.*Preview again/);
  assert.equal(d.$('#context-cutoff-apply').disabled, true);
  await d.click('#context-cutoff-preview');
  await d.click('#storage-tab-usage');
  await d.click('#storage-tab-delete');
  assert.equal(d.$('#context-cutoff-apply').hidden, true);
  assert.equal(d.$('#context-cutoff-date').value, '');
});

test('the Clean up view shows what can be freed now, what waits for the next start and what BLACKICE clears itself', async t => {
  const d = await setup(t, { beforeApi: async route => {
    if (route !== '/api/storage/reclaim') return undefined;
    return {
      at: '2026-12-16T10:00:00.000Z',
      buckets: [
        { id: 'unlinkedJobRecords', scope: 'unlinkedJobRecords', title: 'Direct action records not linked to a saved chat', detail: 'Idempotency records.', bytes: 1024, files: 2, reclaimable: true },
        { id: 'staleTemporaryFiles', scope: 'staleTemporaryFiles', title: 'Leftover temporary files', detail: 'Half-written files.', bytes: 512, files: 1, reclaimable: true },
      ],
      problems: [], total: 1536,
    };
  } });
  await d.click('#storage-tab-cleanup');
  await until(() => d.$('#storage-reclaim-list').children.length > 0);
  const panel = d.$('#storage-cleanup-panel');
  assert.match(panel.textContent, /Free space now/);
  assert.match(panel.textContent, /Removed on the next start/);
  assert.match(panel.textContent, /Cleaned automatically/);
  assert.match(d.$('#storage-reclaim-list').textContent, /Direct action records/);
  assert.match(d.$('#storage-cleanup-scheduled').textContent, /Chats & activity/);
  assert.match(d.$('#storage-cleanup-scheduled').textContent, /2 KiB/);
  assert.match(d.$('#storage-cleanup-automatic').textContent, /Temporary files are cleared when BLACKICE starts/);
  assert.match(d.$('#storage-cleanup-automatic').textContent, /interrupted save/);
  await d.click('#storage-cleanup-choose');
  assert.equal(d.$('#storage-view-delete').hidden, false);
  await d.click('#storage-tab-cleanup');
  await d.click('#storage-cleanup-policy');
  assert.equal(d.$('#storage-view-automatic').hidden, false);
});
