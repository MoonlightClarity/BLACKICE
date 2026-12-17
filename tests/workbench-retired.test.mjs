import { updateWorkspaceTabs } from '../public/next/core/workspace-navigation.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { HarnessEngine } from '../lib/engine.mjs';
import { approvedWindowsPackageFile } from '../scripts/windows-release-inputs.mjs';

const read = relative => readFileSync(fileURLToPath(new URL('../' + relative, import.meta.url)), 'utf8');

test('the Windows VM launcher and renderer IPC are removed from BLACKICE', () => {
  const index = read('public/next/index.html');
  const app = read('public/next/app.mjs');
  const preload = read('desktop/preload.cjs');
  const main = read('desktop/main.mjs');
  const server = read('server.mjs');
  assert.doesNotMatch(index, /data-space="workbench"|workbench\.css/);
  assert.doesNotMatch(app, /createWorkbenchWorkspace|workspaces\/workbench\.mjs/);
  assert.doesNotMatch(preload, /relay:vm-surface|relay:workbench-features/);
  assert.doesNotMatch(main, /WorkbenchNativeSurface|relay:vm-surface|bindWorkbench/);
  assert.doesNotMatch(server, /\/api\/workbench|new WindowsWorkbench|workbenchVideo/);
});

test('explicit retired VM control requests are rejected before task execution', () => {
  assert.throws(
    () => HarnessEngine.prototype.startRun.call({}, { workbench: true }),
    { code: 'WORKBENCH_RETIRED', status: 410 }
  );
});

test('retired virtual machine resources are not approved as Windows installer inputs', () => {
  for (const file of [
    'lib/windows-workbench.mjs',
    'lib/workbench-agent-tools.mjs',
    'desktop/workbench-native-runtime.mjs',
    'desktop/workbench-freerdp-host.mjs',
    'scripts/workbench-headless-broker.ps1',
    'scripts/package-workbench-freerdp.mjs',
    'resources/workbench-native/package.json',
    'resources/guest/workbench-guest-video.exe',
    'public/next/workbench.css',
    'public/next/workspaces/workbench.mjs',
  ]) assert.equal(approvedWindowsPackageFile(file, '2.39.60'), false, file);
});

test('current navigation omits retired Workbench and Skills tabs and retains one Runtime workspace', () => {
  const index = read('public/next/index.html');
  const app = read('public/next/app.mjs');
  const server = read('server.mjs');
  const spaces = [...index.matchAll(/data-space="([^"]+)"/g)].map(match => match[1]);
  // Retained deep links do not restore retired top-level controls.
  const retained = ['chat','browser','analysis','draw','runtime','settings'];
  assert.deepEqual(spaces.filter(name=>retained.includes(name)),retained);
  assert.deepEqual(spaces,retained);
  assert.equal(spaces.includes('swarm'),false);assert.equal(spaces.includes('knowledge'),false);
  assert.doesNotMatch(app,/todos:|createTodosWorkspace|userWorkflows:|createUserWorkflowsWorkspace/);
  assert.equal(spaces.filter(name=>name==='runtime').length,1);assert.equal(spaces.includes('skills'),false);
  assert.doesNotMatch(index,/data-space="planning"/);
  assert.match(app,/planning:\(\)=>import\('\.\/workspaces\/planning-current\.mjs'\)/);
  assert.match(index,/<button[^>]*data-space="runtime"[^>]*>Runtime<\/button>/);
  assert.match(index,/<link[^>]*href="\/next\/runtime\.css"/);
  assert.match(app,/runtime:\(\)=>import\('\.\/workspaces\/runtime\.mjs'\)\.then\(m=>m\.createRuntimeWorkspace\)/);
  assert.match(server,/'runtime\.css','workspaces\/runtime\.mjs'/);
  assert.doesNotMatch(app,/createWorkbenchWorkspace|workspaces\/workbench\.mjs/);
});

test('saved schedule history retains the workflow manager and retired route aliases', async () => {
  const source=read('public/next/app.mjs').replace(/\r\n/g,'\n');
  const routes=source.slice(source.indexOf('function updateTabs('),source.indexOf("for(const tab of tabs){\n  tab.addEventListener"));
  assert.ok(routes.includes('async function show('));
  assert.match(source,/'schedule-history':.*createScheduleHistoryWorkspace/);
  assert.match(source,/workflows:.*createWorkflowWorkspace/);
  const manager=read('public/next/workspaces/schedule-history.mjs');
  assert.match(manager,/id="schedule-history-workflows"/);
  assert.match(manager,/Saved workflows/);
  assert.ok(manager.includes("onNavigate?.('workflows')"));

  const opened=[],hashes=[];
  const element=()=>({children:[],dataset:{},hidden:false,setAttribute(name,value){this[name]=value;},append(...items){this.children.push(...items);},querySelector(){return null;},querySelectorAll(){return [];}});
  const tabs=['chat','browser','runtime','settings'].map(name=>Object.assign(element(),{dataset:{space:name}}));
  const modules=Object.fromEntries(['schedule-history','workflows'].map(name=>[name,async()=>()=>({enter(){opened.push(name);},leave(){},updateStatus(){}})]));
  const app=new Function('modules','document','stage','tabs','history','updateWorkspaceTabs',
    'let current=null,revision=0,status=null;const spaces=new Map(),api=()=>{},events={},notify=()=>{};'+routes+';return{show,spaces};'
  )(modules,{createElement:element},element(),tabs,{replaceState(_state,_title,hash){hashes.push(hash);}},updateWorkspaceTabs);

  await app.show('tasks');await app.spaces.get('schedule-history').loading;
  assert.deepEqual(opened,['schedule-history']);assert.equal(hashes.at(-1),'#schedule-history');
  assert.equal(app.spaces.has('tasks'),false);
  await app.show('workflows');await app.spaces.get('workflows').loading;
  assert.equal(opened.at(-1),'workflows');assert.equal(hashes.at(-1),'#workflows');
  assert.deepEqual(tabs.filter(tab=>tab['aria-selected']==='true').map(tab=>tab.dataset.space),[]);
  await app.show('activity');
  assert.equal(opened.at(-1),'schedule-history');assert.equal(hashes.at(-1),'#schedule-history');
  assert.deepEqual([...app.spaces.keys()],['schedule-history','workflows']);
});

test('Windows installer validation and release workflow do not require VM companions', () => {
  for (const file of [
    'scripts/package-public.mjs',
    'scripts/verify-windows-release.ps1',
    '.github/workflows/publish-windows-release.yml',
    'desktop/electron-builder.yml',
  ]) {
    const content=read(file);
    assert.doesNotMatch(content, /package-workbench|workbench-native|workbench-guest|release-native-source-assets|Native-Sources\.tar/i,file);
  }
});
