import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createWorkflowWorkspace } from '../public/next/workspaces/workflow-execution.mjs';
import { planningDOM } from './fixture-planning-dom.mjs';

const settle=async()=>{for(let i=0;i<5;i++)await new Promise(resolve=>setImmediate(resolve));};

test('standalone workflows have a scroll panel, return navigation and the same retained editor lifecycle',async t=>{
  const f=planningDOM(t),listeners=new Set(),navigation=[],calls=[];
  const prototype=Object.getPrototypeOf(f.mount);
  Object.defineProperty(prototype,'options',{get(){return this.children;},configurable:true});
  const component=createWorkflowWorkspace({
    mount:f.mount,
    api:async path=>{calls.push(path);if(path==='/api/workflows?view=index')return[];throw Error('Unexpected '+path);},
    events:{subscribe(listener){listeners.add(listener);return()=>listeners.delete(listener);}},
    getStatus:()=>({cwd:'C:\\fixture'}),notify:()=>{},onNavigate:(...args)=>navigation.push(args),
  });
  t.after(()=>component.destroy());
  assert.ok(f.$('.next-workflows-workspace').classList.contains('next-panel'));
  assert.equal(f.$('#next-workflow-form').closest('.next-workflows-workspace'),f.$('.next-workflows-workspace'));
  assert.match(f.$('h1').textContent,/Saved workflows/);
  component.enter();await settle();
  assert.equal(listeners.size,1);
  assert.deepEqual(calls,['/api/workflows?view=index']);
  f.$('#next-workflow-prompt').value='Keep this unsaved workflow intent';
  await f.click('#next-workflows-back');
  assert.deepEqual(navigation,[['schedule-history']]);
  component.leave();assert.equal(listeners.size,0);
  component.enter();await settle();
  assert.equal(listeners.size,1);
  assert.equal(f.$('#next-workflow-prompt').value,'Keep this unsaved workflow intent');
  component.destroy();
  assert.equal(listeners.size,0);
  assert.equal(f.mount.innerHTML,'');
});

test('legacy Tasks, Activity and Cronjobs routes share read-only schedule history without remounting',async()=>{
  const source=readFileSync(new URL('../public/next/app.mjs',import.meta.url),'utf8');
  const actual=source.slice(source.indexOf('function openWorkspaceTarget('),source.indexOf('for(const tab of tabs){\n  tab.addEventListener'));
  const element=()=>({children:[],dialogs:[],querySelectorAll(selector){return selector==='dialog[open]'?this.dialogs.filter(d=>d.open):[];},dataset:{},hidden:false,setAttribute(){},append(...items){this.children.push(...items);},querySelector(){return null;}});
  const lifecycle=[],routes=[],selected=[],instance=name=>({enter(){lifecycle.push(name+':enter');},leave(){lifecycle.push(name+':leave');}});
  const modules={'schedule-history':async()=>()=>instance('history'),workflows:async()=>()=>instance('workflows')};
  const app=new Function('modules','document','stage','routes','selected',
    `let current=null,revision=0,status=null;const spaces=new Map(),api=()=>{},events={},notify=()=>{},history={replaceState(_state,_title,url){routes.push(url);}};function updateTabs(name){selected.push(name);};${actual};return{show,spaces};`)(modules,{createElement:element},element(),routes,selected);
  await app.show('tasks');await app.spaces.get('schedule-history').loading;
  assert.equal(routes.at(-1),'#schedule-history');
  await app.show('activity');await app.show('cronjobs');
  assert.equal(app.spaces.size,1);assert.deepEqual(lifecycle,['history:enter']);
  const dialog={open:true,close(){this.open=false;}};app.spaces.get('schedule-history').mount.dialogs.push(dialog);
  await app.show('workflows');await app.spaces.get('workflows').loading;assert.equal(dialog.open,false);
  assert.equal(app.spaces.get('schedule-history').mount.hidden,true);
  await app.show('cronjobs');
  assert.equal(app.spaces.get('workflows').mount.hidden,true);
  assert.equal(app.spaces.get('schedule-history').mount.hidden,false);
  assert.deepEqual(lifecycle,['history:enter','history:leave','workflows:enter','workflows:leave','history:enter']);
  assert.deepEqual(selected,['schedule-history','workflows','schedule-history']);
});

test('shell removes Cronjobs navigation and exposes retained history through Settings storage',()=>{
  const index=readFileSync(new URL('../public/next/index.html',import.meta.url),'utf8');
  const app=readFileSync(new URL('../public/next/app.mjs',import.meta.url),'utf8');
  const storage=readFileSync(new URL('../public/next/workspaces/settings-storage.mjs',import.meta.url),'utf8');
  assert.doesNotMatch(index,/data-space="(?:cronjobs|tasks|activity|workflows|schedule-history)"/);
  assert.match(app,/m=>m.createScheduleHistoryWorkspace/);
  assert.doesNotMatch(app,/createCronjobsWorkspace|workspaces\/tasks\.mjs/);
  assert.match(app,/m=>m.createWorkflowWorkspace/);
  assert.match(app,/updateWorkspaceTabs\(tabs,name\)/);
  assert.match(storage,/href="#schedule-history"/);
});
