import {createHash} from 'node:crypto';
import {applicationTarget} from './application-history.mjs';
import {lookupJobSearchSubmissions} from './jobsearch-batch-triage.mjs';
import {TaskExternalContextStore} from './task-external-context.mjs';

const hash = text => createHash('sha256').update(text).digest('hex');
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const positiveDirection = value => String(value || '').replace(/\b(?:do not|don't|never|avoid|without)\s+(?:re-?apply(?:ing)?|re-?submit(?:ting)?|apply(?:ing)? again|submit(?:ting)? again)\b/gi,'');
export function retainsApplicationTarget(value) {
  return /\b(?:re-?apply|re-?submit|apply again|submit again|repeat (?:this|the|an) application)\b/i.test(positiveDirection(value))
    || /\b(?:only (?:this|that|the specified) (?:posting|role|job|target)|(?:stay|focus|remain) (?:on|with) (?:this|that|the same) (?:posting|role|job|target))\b/i.test(String(value||''))
    || /^(?:please\s+)?(?:monitor|watch|poll|wait|track|check (?:the )?status)\b/i.test(String(value||'').trim());
}

function isApplicationWork(row) {
  if(!row.operation)return true;
  const op=String(row.operation).trim().toLowerCase();
  if(/\b(?:status|follow[ -]?up|monitor|watch|receipt|reconcile)\b/.test(op))return false;
  return /^(?:apply(?:$|\s)|submit$|(?:complete|fill|finish|submit|send|resume|start|prepare)\b.*\b(?:application|form)\b|submit(?: the)? form$|application submission$)/.test(op);
}

function postingId(address) {
  let u;try { u=new URL(address); } catch { return null; }
  const segments=u.pathname.split('/').filter(Boolean);
  if (!segments.some(s=>/^(?:jobs?|careers?|positions?|postings?|openings?|requisitions?)$/i.test(s))) return null;
  const id=segments.at(-1)?.match(/(?:^|[-_])([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|\d{4,16})$/i)?.[1];
  if (!id || u.username || u.password || !['http:','https:'].includes(u.protocol)) return null;
  return id.toLowerCase();
}

function directSavedKey(target) {
  // Query and fragment values are intentionally absent from a saved display
  // address. Without a verified alias they cannot select the ATS requisition.
  return target && !target.addressIsDisplayOnly ? applicationTarget(target.address)?.key : null;
}

function safePostingAddress(url) {
  let u;try {u=new URL(url);}catch{return null;}
  const id=postingId(url);
  if(!id)return null;
  // A queryless saved lead can join this exact path only when every query
  // field is the provider's own matching job ID. Other variants stay separate.
  if([...u.searchParams].some(([name,v])=>['ashby_jid','gh_jid'].includes(name) && v.toLowerCase()!==id))return null;
  const base=u.origin+u.pathname;
  const exact=hash(u.href);
  const aliases=[exact];
  if(!u.hash && [...u.searchParams].every(([name,v])=>['ashby_jid','gh_jid'].includes(name) && v.toLowerCase()===id))aliases.push(hash(base));
  return {id,address:base,urls:[...new Set(aliases)]};
}

export function observedApplicationPosting(page) {
  if (!page || page.browser!=='relay' || page.externalContext || page.protectedContent || page.navigationUnsettled ||
      page.loading || page.error || page.frameErrors?.length || page.pendingInteraction || page.interactionSettling ||
      typeof page.tabId!=='string' || !page.tabId || typeof page.documentId!=='string' || !page.documentId.startsWith(page.tabId+':') ||
      typeof page.observationReceipt!=='string' || !/^obs-/i.test(page.observationReceipt) || !uuid.test(page.observationReceipt.slice(4)) ||
      !Array.isArray(page.frames) || page.frames[0]?.url!==page.url) return null;
  const root=safePostingAddress(page.url);
  if(!root || applicationTarget(page.url))return null;
  const candidates=page.frames.filter(f=>Array.isArray(f?.elements) && f.elements.some(el=>
    el && !el.hidden && ['button','input'].includes(el.tag) && el.type==='submit' && /^(?:submit|send|complete)(?: my| your| this)? application$/i.test(el.name||'')));
  if(candidates.length!==1)return null;
  const frame=candidates[0],target=applicationTarget(frame.url);
  if(frame===page.frames[0] || frame.embeddingVisibility?.state!=='visible' || frame.protectedContent || frame.error || !target ||
      target.key.split(':').at(-1)!==root.id)return null;
  return {address:root.address,urls:root.urls,key:target.key};
}

export function noteApplicationPosting(run,nodeId,result) {
  if(!run.goal?.applicationHistoryFile || result?.success!==true)return;
  const item=result.contentItems?.[0];
  if(item?.type!=='inputText' || typeof item.text!=='string' || item.text.length>512000)return;
  let page;try{page=JSON.parse(item.text);}catch{return;}
  const proof=observedApplicationPosting(page);
  if(!proof)return;
  const saved=run.goalApplicationPostingBindings||[];
  if(saved.some(row=>row.nodeId===nodeId && row.key===proof.key && row.urls[0]===proof.urls[0]))return;
  run.goalApplicationPostingBindings=[...saved,{nodeId,...proof}].slice(-24);
}

// Only task-owned, delivered native documents can supply a cross-host association.
// References are read by ID and then re-bound to all four native document fields.
async function findAliases({runs,binding,taskId,dataDir,wanted,previous}) {
  const aliases=new Map(previous?.aliases||[]);
  const newest=new Set();
  for(let i=runs.length-1;i>=0;i--){
    const run=runs[i];
    if(run.id===previous?.throughRunId)break;
    if((run.taskId||run.id)!==taskId || run.goal?.id!==binding.goalId || run.goal.generation>binding.generation || run.settled!==true)continue;
    for(const proof of (run.goalApplicationPostingBindings||[]).slice().reverse()){
      if(proof.nodeId!==binding.nodeId)continue;
      for(const k of proof.urls)if(!newest.has(k) && wanted.get(k)===proof.address){aliases.set(k,proof.key);newest.add(k);}
    }
  }
  const unresolved=new Map([...wanted].filter(([key])=>!aliases.has(key)));
  if(!unresolved.size)return {aliases:[...aliases],checkedTargets:[...wanted.keys()]};
  const addresses=new Set(unresolved.values()), seen=new Set(previous?.pendingReferences||[]);
  const previousTargets=new Set(previous?.checkedTargets||[]);
  let store;
  let priorRuns=false,archives=0,deferred=false;
  for(let i=runs.length-1;i>=0 && unresolved.size;i--){
    const run=runs[i];
    if(run.id===previous?.throughRunId)priorRuns=true;
    if(priorRuns && [...unresolved.keys()].every(k=>previousTargets.has(k)))break;
    if((run.taskId||run.id)!==taskId || run.goal?.id!==binding.goalId || run.goal.generation>binding.generation || run.settled!==true)continue;
    for(const proof of (run.goalApplicationPostingBindings||[]).slice().reverse()){
      if(proof.nodeId!==binding.nodeId)continue;
      for(const k of proof.urls)if(unresolved.get(k)===proof.address){aliases.set(k,proof.key);unresolved.delete(k);}
    }
    for(const row of (run.toolContinuity?.records||[]).slice().reverse()){
      if(!unresolved.size)break;
      if(row?.nodeId!==binding.nodeId || row.runId!==run.id || row.taskId!==taskId || row.namespace || row.tool!=='relay_browser' ||
          row.success!==true || row.source!=='delivered-text' || !['provider-request-accepted-not-provider-consumption','local-stream-write-not-provider-consumption'].includes(row.delivery) ||
          row.effectStatus==='UNKNOWN' || row.sensitiveContentOmitted || row.binaryItemsOmitted || row.binaryUrlsOmitted ||
          typeof row.text!=='string' || row.text.length>12000 || row.text.length!==row.retainedChars ||
          row.sourceChars!==row.retainedChars+row.omittedChars || !/^[a-f0-9]{64}$/.test(row.resultTextSha256) ||
          ![...addresses].some(a=>row.text.slice(0,2600).includes(JSON.stringify(a).slice(0,-1))))continue;
      if(!row.omittedChars && hash(row.text)!==row.resultTextSha256)continue;
      let page;try{page=JSON.parse(row.text.split('\n',1)[0]);}catch{continue;}
      const root=safePostingAddress(page?.url);
      if(!root || !root.urls.some(k=>unresolved.has(k)) || page.tabId!==row.target || page.browser!=='relay')continue;
      if(page.externalContext){
        if(!dataDir || page.tool!=='relay_browser' || page.contentIndex!==0 || !uuid.test(page.reference||'') ||
            seen.has(page.reference))continue;
        if(archives>=12){deferred=true;continue;}
        seen.add(page.reference); archives++;
        let saved;try{
          store??=new TaskExternalContextStore({dataDir,taskId});
          saved=await store.savedBrowserPage(page.reference);
        }catch{continue;}
        if(!['tabId','documentId','observationReceipt','url'].every(k=>saved?.[k]===page[k]))continue;
        page=saved;
      }
      const observed=observedApplicationPosting(page);
      if(observed)for(const k of observed.urls)if(unresolved.get(k)===observed.address){aliases.set(k,observed.key);unresolved.delete(k);}
    }
  }
  return {aliases:[...aliases],checkedTargets:deferred?[...wanted.keys()].filter(k=>!unresolved.has(k)):[...wanted.keys()],
    ...(deferred?{pendingReferences:[...seen]}:{})};
}

export async function applicationQueueHistory({goal,binding,runs,taskId,dataDir}) {
  const rows=(goal.workItems||[]).filter(row=>row.goalId===binding.goalId && row.scope===binding.scope &&
    row.nodeId===binding.nodeId && ['active','pending'].includes(row.status) && isApplicationWork(row) && row.target?.urlKey);
  const lookup=new Set(),wanted=new Map();
  for(const {target} of rows){
    const direct=directSavedKey(target);
    if(direct)lookup.add(direct);
    else if(postingId(target.address))wanted.set(target.urlKey,target.address);
  }
  const saved=goal.applicationWorkHistory;
  const previous=saved?.goalId===binding.goalId && saved.nodeId===binding.nodeId ? saved:null;
  const scanned=await findAliases({runs,binding,taskId,dataDir,wanted,previous});
  const retained=scanned.aliases.filter(([urlKey])=>wanted.has(urlKey));
  for(const [,key] of retained)lookup.add(key);
  const keys=[...lookup],confirmed=[];
  for(let p=0;p<keys.length;p+=200){
    const batch=keys.slice(p,p+200),outcomes=await lookupJobSearchSubmissions(goal.applicationHistoryFile,batch);
    outcomes.forEach((r,i)=>{if(r.disposition==='confirmed')confirmed.push(batch[i]);});
  }
  return {goalId:binding.goalId,nodeId:binding.nodeId,scope:binding.scope,generation:goal.generation,file:goal.applicationHistoryFile,
    ...scanned,aliases:retained,throughRunId:runs.at(-1)?.id,confirmed};
}

export function confirmedApplicationItems(rows,binding,history,checks=[],liveBindings=[]) {
  const confirmed=new Set(history?.confirmed||[]);
  for(const {key,disposition} of checks){if(disposition==='confirmed')confirmed.add(key);else confirmed.delete(key);}
  const aliases=new Map(history?.aliases||[]);
  for(const proof of liveBindings)if(proof.nodeId===binding.nodeId)for(const k of proof.urls)aliases.set(k,proof.key);
  return new Set((rows||[]).filter(row=>row.goalId===binding.goalId && row.nodeId===binding.nodeId && row.scope===binding.scope &&
    ['pending','active'].includes(row.status) && isApplicationWork(row) && row.target && confirmed.has(directSavedKey(row.target) || aliases.get(row.target.urlKey)))
    .map(row=>row.key));
}
