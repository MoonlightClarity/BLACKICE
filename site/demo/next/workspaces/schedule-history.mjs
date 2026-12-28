const add=(parent,tag,value,className)=>{
  const node=document.createElement(tag);if(value!==undefined)node.textContent=String(value);
  if(className)node.className=className;parent.append(node);return node;
};
const when=value=>value&&Number.isFinite(new Date(value).getTime())?new Date(value).toLocaleString():'Not recorded';
const pageSize=25;

/** Read-only access to the original schedule and job records after retirement. */
export function createScheduleHistoryWorkspace({mount,api,onNavigate}={}){
  mount.innerHTML='<section class="next-panel next-schedule-history" aria-labelledby="schedule-history-heading">'+
    '<header class="next-workspace-header"><div><h1 id="schedule-history-heading">Schedule history</h1>'+
    '<p>Cronjobs have been retired. Use a Goal in a chat for ongoing work.</p></div>'+
    '<button type="button" id="schedule-history-chat">Open chat</button><button type="button" id="schedule-history-workflows">Saved workflows</button>'+
    '<button type="button" id="schedule-history-refresh">Refresh history</button></header>'+
    '<p class="next-help">These are saved records. Enabled, queued, running, and retry statuses describe the last saved state; no Cronjob is executing.</p>'+
    '<p id="schedule-history-error" role="alert"></p><p id="schedule-history-summary" aria-live="polite"></p>'+
    '<section class="next-card"><h2>Saved schedules</h2><div id="schedule-history-schedules"></div></section>'+
    '<section class="next-card"><h2>Saved jobs and results</h2><div class="next-row">'+
    '<label class="next-label">Find a saved job<input class="next-field" type="search" id="schedule-history-search"></label>'+
    '<label class="next-label">Schedule<select class="next-field" id="schedule-history-filter"><option value="">All saved schedules</option></select></label></div>'+
    '<p id="schedule-history-count" aria-live="polite"></p><div id="schedule-history-jobs"></div>'+
    '<div class="next-row"><button type="button" id="schedule-history-previous">Previous</button>'+
    '<button type="button" id="schedule-history-next">Next</button></div></section>'+
    '<section class="next-card" id="schedule-history-detail" aria-label="Saved job details" hidden></section></section>';
  const $=id=>mount.querySelector('#schedule-history-'+id);
  let active=false,destroyed=false,generation=0,snapshot=null,offset=0,selected=null;

  function renderDetail(){
    const detail=$('detail');detail.textContent='';
    const job=snapshot?.jobs?.find(item=>item.id===selected);detail.hidden=!job;if(!job)return;
    add(detail,'h2',job.deploymentName||job.deploymentId||'Saved job');
    add(detail,'p','Saved status: '+job.status+'. Execution retired.','next-help');
    add(detail,'p','Saved job: '+job.id);
    add(detail,'p','Created: '+when(job.createdAt));
    if(job.error)add(detail,'p',job.error);
    if(job.delivery?.preview){
      add(detail,'h3','Saved local result');
      add(detail,'p',job.delivery.preview);
      add(detail,'p','Local receipt: '+job.delivery.state+'. This records local availability.','next-help');
    }
    const ids=[...new Set([job.delivery?.sourceRunId,...(job.attempts||[]).map(attempt=>attempt.runId)].filter(id=>typeof id==='string'&&id))];
    for(const id of ids){
      const open=add(detail,'button','Open saved run');open.type='button';open.dataset.historyRun=id;
      open.addEventListener('click',()=>onNavigate?.('chat',{conversationId:id}));
      add(detail,'p',id,'next-help');
    }
    if(!ids.length)add(detail,'p','No linked run was saved.','next-help');
    for(const attempt of job.attempts||[]){
      add(detail,'p','Saved attempt '+attempt.number+': '+attempt.status+(attempt.error?' · '+attempt.error:''));
    }
  }

  function render(){
    if(!snapshot)return;
    const deployments=snapshot.deployments||[],removed=snapshot.removedDeployments||[],jobs=snapshot.jobs||[];
    const names=new Map([...jobs.map(job=>[job.deploymentId,job.deploymentName||job.deploymentId]),...removed.map(item=>[item.id,item.name]),...deployments.map(item=>[item.id,item.name])]);
    const filter=$('filter'),savedFilter=filter.value||'';filter.textContent='';
    const all=add(filter,'option','All saved schedules');all.value='';
    for(const [id,name] of names){const option=add(filter,'option',name||id);option.value=id;}
    filter.value=savedFilter;
    const schedules=$('schedules');schedules.textContent='';
    for(const item of deployments){
      const row=add(schedules,'article',undefined,'next-card');add(row,'h3',item.name||item.id);
      add(row,'p','Saved state: '+((item.savedEnabled??item.enabled)?'enabled':'disabled')+'. Execution retired.','next-help');
      if(item.input)add(row,'p',item.input);
      add(row,'p','Saved schedule: '+item.id,'next-help');
    }
    for(const item of removed){const row=add(schedules,'article',undefined,'next-card');add(row,'h3',item.name||item.id);add(row,'p','Saved state: removed.','next-help');}
    if(!deployments.length&&!removed.length)add(schedules,'p','No saved schedules.');
    $('summary').textContent=deployments.length+' saved schedules, '+removed.length+' removed schedules, and '+jobs.length+' saved jobs. History is read-only.';
    const query=String($('search').value||'').trim().toLowerCase();
    const found=jobs.filter(job=>(!savedFilter||job.deploymentId===savedFilter)&&(!query||[job.id,names.get(job.deploymentId),job.deploymentName,job.status,job.error,job.delivery?.preview].some(value=>String(value||'').toLowerCase().includes(query))));
    offset=Math.min(offset,Math.max(0,Math.floor((found.length-1)/pageSize)*pageSize));
    const page=found.slice(offset,offset+pageSize),list=$('jobs');list.textContent='';
    for(const job of page){
      const row=add(list,'article',undefined,'next-card');
      const open=add(row,'button',(names.get(job.deploymentId)||job.deploymentName||'Saved job')+' · Saved status: '+job.status);
      open.type='button';open.dataset.historyJob=job.id;open.setAttribute('aria-pressed',String(selected===job.id));
      open.addEventListener('click',()=>{selected=job.id;render();});
      add(row,'p',when(job.createdAt)+' · '+job.id,'next-help');
      if(job.delivery?.preview)add(row,'p',job.delivery.preview);
    }
    if(!page.length)add(list,'p',jobs.length?'No saved jobs match this view.':'No saved jobs.');
    $('count').textContent=found.length?'Showing '+(offset+1)+'–'+(offset+page.length)+' of '+found.length+' saved jobs.':'0 saved jobs.';
    $('previous').disabled=offset===0;$('next').disabled=offset+pageSize>=found.length;
    renderDetail();
  }

  async function refresh(){
    const token=++generation;$('refresh').disabled=true;
    if(!snapshot)$('summary').textContent='Loading saved history…';
    try{
      const value=await api('/api/operations');
      if(!active||destroyed||token!==generation)return;
      snapshot=value;$('error').textContent='';render();
    }catch(error){
      if(!active||destroyed||token!==generation)return;
      $('error').textContent='Saved schedule history is unavailable. '+error.message;
      if(!snapshot)$('summary').textContent='History could not be read.';
    }finally{if(active&&!destroyed&&token===generation)$('refresh').disabled=false;}
  }
  $('refresh').addEventListener('click',()=>refresh());
  $('chat').addEventListener('click',()=>onNavigate?.('chat'));
  $('workflows').addEventListener('click',()=>onNavigate?.('workflows'));
  $('search').addEventListener('input',()=>{offset=0;selected=null;render();});
  $('filter').addEventListener('change',()=>{offset=0;selected=null;render();});
  $('previous').addEventListener('click',()=>{offset=Math.max(0,offset-pageSize);render();});
  $('next').addEventListener('click',()=>{offset+=pageSize;render();});
  return{
    enter(){if(destroyed)return;active=true;return refresh();},
    leave(){active=false;generation++;},
    refresh,
    destroy(){destroyed=true;active=false;generation++;mount.textContent='';},
  };
}
