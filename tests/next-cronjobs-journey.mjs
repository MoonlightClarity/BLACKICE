import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';

async function capture(send,name){
  if(!process.env.BLACKICE_NEXT_CRONJOBS_SCREENSHOT_DIR)return;
  const image=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
  await writeFile(join(process.env.BLACKICE_NEXT_CRONJOBS_SCREENSHOT_DIR,name+'.png'),Buffer.from(image.data,'base64'));
}

/** Runs inside the caller's disposable hidden browser and synthetic fixture. */
export async function exerciseWorkflowManager({evaluate,send,until,fixture,counts}) {
  const click=selector=>evaluate('document.querySelector('+JSON.stringify(selector)+').click();true');
  const writes=()=>({runs:fixture.state.submittedRuns.length,workflows:fixture.state.postedWorkflows.length,deletes:fixture.state.workflowDeletes.length,tasks:fixture.state.taskLifecycleMutations.length});
  const before=writes();
  await until(()=>evaluate('Boolean(document.querySelector("#next-workflow-choice option[value=sample-workflow]"))'),'Workflow catalog loaded after lazy selection');
  await evaluate('(()=>{const field=document.querySelector("#next-workflow-choice");field.value="sample-workflow";field.dispatchEvent(new Event("change",{bubbles:true}));return true})()');
  await until(()=>evaluate('document.querySelectorAll("#next-workflow-map [data-stage-id]").length===3'),'Read-only workflow map ready');

  await evaluate('document.querySelector("#next-workflow-launch").open=false;document.querySelector("#next-workflow-edit-details").open=false;document.querySelector("#next-workflow-graph-author").open=false;true');
  await evaluate('document.querySelector("#next-workflow-map [data-stage-id=agent]").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}));true');
  assert.equal(await evaluate('document.querySelector("#next-workflow-map [data-stage-id=agent]").getAttribute("aria-pressed")'),'true');
  assert.equal(await evaluate('[...document.querySelectorAll("#next-workflow-map [data-stage-id]")].filter(node=>node.tabIndex===0).length'),1,'Map has one keyboard entry point.');
  await evaluate('document.querySelector("#next-workflow-map [data-stage-id=agent]").dispatchEvent(new KeyboardEvent("keydown",{key:"End",bubbles:true}));true');
  assert.equal(await evaluate('document.activeElement?.dataset.stageId'),'output');
  await evaluate('document.querySelector("#next-workflow-map [data-stage-id=output]").dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowLeft",bubbles:true}));true');
  assert.equal(await evaluate('document.activeElement?.dataset.stageId'),'agent');
  assert.match(await evaluate('document.querySelector("#next-workflow-stage-inspector").textContent'),/Review saved fixture evidence/);
  assert.equal(await evaluate('document.querySelector("#next-workflow-edit-details").open'),false,'Inspecting a stage cannot open the editor.');
  assert.equal(await evaluate('document.querySelector("#next-workflow-graph-author").open'),false);
  assert.deepEqual(writes(),before,'Selecting the map cannot create, edit, start or delete work.');
  await click('#next-workflow-stage-edit');
  assert.equal(await evaluate('document.querySelector("#next-workflow-edit-details").open'),true);
  assert.equal(await evaluate('document.querySelector("#next-workflow-edit-node").value'),'agent');
  await evaluate('document.querySelector("#next-workflow-edit-details").open=false;true');
  assert.deepEqual(writes(),before,'Opening the explicit editor cannot save changes.');

  await capture(send,'cronjobs-workflow-manager-desktop');
  for(const width of [780,390]){
    await send('Emulation.setDeviceMetricsOverride',{width,height:560,deviceScaleFactor:1.5,mobile:false});
    try{
      await evaluate('document.querySelector("#next-toast").replaceChildren();true');
      for(const selector of ['#next-workflows-back','#next-workflow-choice','#next-workflow-new']){
        const geometry=await evaluate('(()=>{const n=document.querySelector('+JSON.stringify(selector)+');n.scrollIntoView({block:"center"});const r=n.getBoundingClientRect();return {hit:document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===n,top:r.top,bottom:r.bottom,overflow:document.documentElement.scrollWidth>innerWidth+1}})()');
        assert.ok(geometry.hit&&geometry.top>=0&&geometry.bottom<=560&&!geometry.overflow,selector+' reachable at '+width+'px');
      }
      if(width===390)await capture(send,'cronjobs-workflow-manager-narrow');
    }finally{await send('Emulation.clearDeviceMetricsOverride');}
  }
  const originalPrompt=await evaluate('document.querySelector("#next-workflow-prompt").value');
  const draft='Unsubmitted workflow manager navigation draft';
  await evaluate('(()=>{document.querySelector("#next-workflow-launch").open=true;const field=document.querySelector("#next-workflow-prompt");field.value='+JSON.stringify(draft)+';field.dispatchEvent(new Event("input",{bubbles:true}));return true})()');
  await click("#next-workflows-back");
  await until(()=>evaluate('!document.querySelector("[data-workspace=schedule-history]").hidden'),"Back to saved schedule history");
  await click("#schedule-history-workflows");
  await until(()=>evaluate('document.querySelectorAll("#next-workflow-map [data-stage-id]").length===3'),'Workflow map returns');
  assert.equal(await evaluate('document.querySelector("#next-workflow-prompt").value'),draft,'Launch draft survives panel and workspace navigation.');
  assert.deepEqual(writes(),before);

  await evaluate('document.querySelector("#next-workflow-run-lookup").open=true;document.querySelector("#next-workflow-run-id").value="sample-run-49";document.querySelector("#next-workflow-inspect").click();true');
  await until(()=>evaluate('document.querySelector("#next-workflow-focus-kind").textContent==="Selected run" && document.querySelector("#next-workflow-focus-meta").textContent.includes("sample-run-49")'),'Selected saved run becomes primary');
  assert.equal(await evaluate('document.querySelector("#next-workflow-map [data-stage-id=agent]").dataset.state'),'running','Map status comes from the actual saved run node.');
  assert.equal(await evaluate('document.querySelector("#next-workflow-stop").hidden'),false);
  assert.equal(await evaluate('Boolean(document.querySelector("#next-workflow-stage-edit"))'),false,'Saved run inspection does not offer mutation of its snapshot.');
  await evaluate('document.querySelector("#next-workflow-run-actions").open=true;true');
  const stopsBefore=fixture.calls.filter(call=>call==='POST /api/runs/sample-run-49/cancel').length;
  await click('#next-workflow-stop');
  await until(()=>fixture.calls.filter(call=>call==='POST /api/runs/sample-run-49/cancel').length===stopsBefore+1,'Explicit Stop targets the selected saved run once');
  await until(()=>evaluate('!document.querySelector("#next-workflow-template").disabled'),'Run action response settled');
  counts.workflowStopRequested=true;
  await click('#next-workflow-template');
  await until(()=>evaluate('document.querySelectorAll("#next-workflow-map [data-stage-id]").length===3 && document.querySelector("#next-workflow-focus-kind").textContent==="Saved workflow"'),'Explicitly return to template');
  assert.deepEqual(writes(),before,'Inspecting saved runs and changing workflow manager surfaces must not create, edit, run, or delete workflows or tasks.');
  await evaluate('(()=>{const field=document.querySelector("#next-workflow-prompt");field.value='+JSON.stringify(originalPrompt)+';field.dispatchEvent(new Event("input",{bubbles:true}));document.querySelector("#next-workflow-launch").open=false;document.querySelector("#next-workflow-run-lookup").open=false;return true})()');
  counts.workflowManagerVisual={readOnlyMap:true,explicitEdit:true,draftPreserved:true,actualRunStatus:true,noImplicitWrites:true};
}

export async function exerciseCronjobs({evaluate,send,until,fixture,counts}) {
  const click=selector=>evaluate('document.querySelector('+JSON.stringify(selector)+').click();true');
  const field=(selector,value)=>evaluate('(()=>{const f=document.querySelector('+JSON.stringify(selector)+');f.value='+JSON.stringify(value)+';f.dispatchEvent(new Event("input",{bubbles:true}));return true})()');
  const writes=()=>({creates:fixture.state.scheduledWrites.length,mutations:fixture.state.scheduleMutations.length,acknowledgements:fixture.state.resultAcknowledgements.length,runs:fixture.state.submittedRuns.length});
  const before=writes(),saved=JSON.stringify({deployments:fixture.state.deployments,jobs:fixture.state.jobs});
  await until(()=>evaluate('Boolean(document.querySelector("#schedule-history-heading"))'),'Saved history module served and mounted');
  assert.equal(await evaluate('document.querySelector(".next-tab[data-space=cronjobs]")'),null);
  assert.equal(await evaluate('Boolean(document.querySelector("#next-tasks-form"))'),false);
  assert.match(await evaluate('document.querySelector(".next-schedule-history").textContent'),/Cronjobs have been retired.*Goal/);
  assert.ok(await evaluate('performance.getEntriesByType("resource").some(entry=>entry.name.includes("/next/workspaces/schedule-history.mjs"))'),'Browser imported the served history module');
  for(const hash of ['tasks','activity','cronjobs']){
    await evaluate('location.hash='+JSON.stringify(hash)+';true');
    await until(()=>evaluate('location.hash==="#schedule-history"'),'Retired hash normalized to history');
  }
  assert.equal(await evaluate('document.querySelectorAll("[data-workspace=\\\"schedule-history\\\"]").length'),1);
  await click('[data-space="settings"]');
  await until(()=>evaluate('Boolean(document.querySelector("#next-settings-section-storage"))'),'Storage settings navigation');
  await click('#next-settings-section-storage');
  await until(()=>evaluate('Boolean(document.querySelector("#storage-saved-usage a[href=\\\"#schedule-history\\\"]"))'),'Saved history link in Storage');
  await click('#storage-saved-usage a[href="#schedule-history"]');
  await until(()=>evaluate('!document.querySelector("[data-workspace=\\\"schedule-history\\\"]").hidden'),'History reentry from Settings');
  await until(()=>evaluate('document.querySelectorAll("[data-history-job]").length===25'),'Bounded saved jobs page');
  await click('#schedule-history-next');
  assert.equal(await evaluate('document.querySelectorAll("[data-history-job]").length'),15);
  await field('#schedule-history-search','saved failure 39');
  assert.equal(await evaluate('document.querySelectorAll("[data-history-job]").length'),1);
  await field('#schedule-history-search','');
  await click('[data-history-job="retired-job-0"]');
  assert.match(await evaluate('document.querySelector("#schedule-history-detail").textContent'),/Saved status: running. Execution retired/);
  assert.match(await evaluate('document.querySelector("#schedule-history-detail").textContent'),/Verified saved cronjob result/);
  await click('[data-history-run="sample-run-49"]');
  await until(()=>evaluate('document.querySelector(".next-tab[data-space=chat]").getAttribute("aria-selected")==="true"'),'Saved result opens Chat');
  await until(()=>evaluate('Boolean(document.querySelector("[data-run-id=sample-run-49]"))'),'Exact recorded run visible');
  await evaluate('location.hash="schedule-history";true');
  await until(()=>evaluate('!document.querySelector("[data-workspace=\\\"schedule-history\\\"]").hidden'),'Return to saved history');
  await capture(send,'cronjobs-retired-history-desktop');
  for(const width of [780,390]){
    await send('Emulation.setDeviceMetricsOverride',{width,height:560,deviceScaleFactor:1.5,mobile:false});
    try{
      await evaluate('document.querySelector("#next-toast").replaceChildren();true');
      for(const selector of ['#schedule-history-chat','#schedule-history-workflows','#schedule-history-search','#schedule-history-next']){
        const geometry=await evaluate('(()=>{const n=document.querySelector('+JSON.stringify(selector)+');n.scrollIntoView({block:"center"});const r=n.getBoundingClientRect();return {hit:document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===n,top:r.top,bottom:r.bottom,overflow:document.documentElement.scrollWidth>innerWidth+1}})()');
        assert.ok(geometry.hit&&geometry.top>=0&&geometry.bottom<=560&&!geometry.overflow,selector+' reachable at '+width+'px');
      }
      if(width===390)await capture(send,'cronjobs-retired-history-narrow');
    }finally{await send('Emulation.clearDeviceMetricsOverride');}
  }
  assert.deepEqual(writes(),before,'History navigation cannot create, edit, acknowledge, retry or start work');
  assert.equal(JSON.stringify({deployments:fixture.state.deployments,jobs:fixture.state.jobs}),saved,'Saved record states remain unchanged');
  counts.cronjobsRetired={legacyHashes:true,settingsLink:true,servedModule:true,historicalStates:true,readOnly:true,exactRun:true,pagination:true,search:true,narrow:true};
}
