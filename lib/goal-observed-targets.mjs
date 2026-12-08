import {createHash} from 'node:crypto';
import path from 'node:path';
import {publicDestination,publicLinkDescription,browserObservedLinks} from './browser-observed-links.mjs';
import {sourcePageFromBrowserResult} from './goal-source-observations.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const MAX_TARGETS=1024, MAX_RESULT_BYTES=512000, MAX_VIEW_BYTES=10000;
const object=value=>value&&typeof value==='object'&&!Array.isArray(value);
const readActions=new Set(['open','navigate','back','forward','reload','read','snapshot']);
const safePath=value=>typeof value==='string'&&value.length<=2048&&path.isAbsolute(value)&&!(/[\x00-\x1f\x7f]/u).test(value)?path.normalize(value):null;
const label=value=>publicLinkDescription(value)?.slice(0,160);
const empty=()=>({version:1,items:[],overflow:false});
function body(result){
  const text=result?.contentItems?.[0]?.text;
  if(result?.success!==true||result?.contentItems?.[0]?.type!=='inputText'||typeof text!=='string'||Buffer.byteLength(text)>MAX_RESULT_BYTES)return null;
  try{return JSON.parse(text)}catch{return null}
}
function target(kind,address){
  if(kind==='url'){
    const url=publicDestination(address);
    if(!url)return null;
    return {key:'observed-'+hash('url:'+url.href),kind,address:url.href,urlKey:hash(url.href)};
  }
  const file=safePath(address);
  return file?{key:'observed-'+hash('file:'+file),kind:'file',address:file}:null;
}
function receipt(call,binding,action){
  if(typeof call.callId!=='string'||!call.callId||call.callId.length>200||typeof binding.runId!=='string'||typeof binding.nodeId!=='string')return null;
  return {runId:binding.runId,nodeId:binding.nodeId,callId:call.callId,tool:call.name,action,at:binding.at};
}

// Host execution evidence only. No new authority, inferred eligibility,
// content excerpts, form values, guessed links or model-provided dispositions.
export function observeGoalTargets(call,result,binding){
  if(call?.namespace||!binding?.goalId||!binding?.scope||
    !['relay_page','relay_browser','relay_find_files','relay_workspace'].includes(call?.name))return [];
  let args;try{args=typeof call.arguments==='string'?JSON.parse(call.arguments):call.arguments;}catch{return []}
  const action=call.name==='relay_find_files'?'find':args?.action;
  if(call.name==='relay_page'&&action!=='inspect'||call.name==='relay_browser'&&!readActions.has(action)||
    call.name==='relay_workspace'&&!['find','list','read','stat'].includes(action))return [];
  const data=body(result);
  if(!object(data)||data.error||data.code)return [];
  const observed=receipt(call,binding,action);
  if(!observed)return [];
  const rows=new Map();
  const add=(kind,address,stage,name,source)=>{
    const item=target(kind,address);
    if(!item)return;
    const row={...item,goalId:binding.goalId,scope:binding.scope,
      ...(label(name)?{label:label(name)}:{}),[stage]:{...observed,...(source?{sourceKey:source.key}:{})}};
    const old=rows.get(item.key);
    rows.set(item.key,old?mergeRow(old,row):row);
  };
  if(call.name==='relay_page'&&action==='inspect'){
    if(data.coverage?.scope!=='rendered contents of the current page'||!Array.isArray(data.records))return [];
    const source=target('url',data.url);
    if(!source)return [];
    add('url',data.url,'inspected',data.title);
    for(const row of data.records){
      if(row?.kind==='listing'||row?.kind==='destination')
        add('url',row.href,'discovered',row.title||row.name,source);
    }
    // Stable exact-label projections can contain a destination which fell
    // outside the current records page. They are still native observations.
    if(object(data.linkTargets))
      for(const [name,href] of Object.entries(data.linkTargets))add('url',href,'discovered',name,source);
  }else if(call.name==='relay_browser'&&readActions.has(action)){
    // Do not let a screenshot, failed read, raw model-supplied URL, or
    // unsettled browser page stand in for native document evidence.
    const page=sourcePageFromBrowserResult(action,result);
    const source=page&&target('url',data.url);
    if(!source)return [];
    add('url',data.url,Array.isArray(data.frames)&&data.frames.some(f=>typeof f?.text==='string'||Array.isArray(f?.elements))?'inspected':'discovered',page.title);
    if(Array.isArray(data.frames)&&data.frames.every(f=>Array.isArray(f?.elements)))
      for(const row of browserObservedLinks(data))add('url',row.href,'discovered',row.label,source);
  }else if(call.name==='relay_find_files'||call.name==='relay_workspace'&&['find','list','read','stat'].includes(action)){
    if(action==='find'&&data.searchDomain==='filename-and-path-only'&&Array.isArray(data.matches)){
      for(const row of data.matches)if(row?.type!=='directory')add('file',row?.path,'discovered');
    }else if(action==='list'&&Array.isArray(data.entries)){
      for(const row of data.entries)if(row?.type==='file')add('file',row.path,'discovered');
    }else if(action==='read'||action==='stat'&&data.type==='file'){
      // A read may be paged. "inspected" means a read occurred, not that
      // the whole file or its content was understood or processed.
      add('file',data.path,'inspected');
    }
  }
  return [...rows.values()];
}

function mergeRow(old,row){
  const merged={...old,...(!old.label&&row.label?{label:row.label}:{})};
  for(const stage of ['discovered','inspected']){
    if(row[stage]&&(!old[stage]||(stage==='discovered'?row[stage].at<old[stage].at:row[stage].at>=old[stage].at)))merged[stage]=row[stage];
  }
  return merged;
}

// Idempotent, bounded identity index. Never evict a previously retained
// identity in favor of a new one; expose saturation instead of implying full
// coverage. The original tool receipts remain the source for actual details.
export function mergeGoalObservedTargets(previous,additions,binding){
  const matches=value=>value?.version===1&&value.goalId===binding.goalId&&value.scope===binding.scope&&Array.isArray(value.items);
  const prior=matches(previous)?previous:empty();
  const incoming=Array.isArray(additions)?{items:additions,overflow:false}:matches(additions)?additions:empty();
  const rows=new Map();
  let overflow=Boolean(prior.overflow||incoming.overflow);
  for(const row of [...prior.items,...incoming.items]){
    if(!row||row.goalId!==binding.goalId||row.scope!==binding.scope||typeof row.key!=='string')continue;
    const old=rows.get(row.key);
    if(old){rows.set(row.key,mergeRow(old,row));continue;}
    if(rows.size>=MAX_TARGETS){overflow=true;continue;}
    rows.set(row.key,row);
  }
  return {version:1,goalId:binding.goalId,scope:binding.scope,items:[...rows.values()],overflow};
}

export function goalObservedTargetView(inventory,workItems=[],binding,{after}={}){
  const index=mergeGoalObservedTargets(null,inventory,binding);
  if(!index.items.length&&!index.overflow&&after===undefined)return null;
  const byKey=new Map(),byUrl=new Map();
  for(const item of workItems||[]){
    if(item.goalId!==binding.goalId||item.scope!==binding.scope||item.nodeId!==binding.nodeId&&!item.ownerScope)continue;
    byKey.set(item.key,item);
    if(item.target?.urlKey){
      const key=item.target.urlKey;
      // Shared target addresses can represent distinct operations.
      byUrl.set(key,byUrl.has(key)?null:item);
    }
  }
  const projected=index.items.map(row=>{
    const report=byKey.get(row.key)||byUrl.get(row.urlKey);
    return {key:row.key,kind:row.kind,address:row.address,...(row.label?{label:row.label}:{}),
      observed:row.inspected?'inspected':'discovered',receipt:row.inspected||row.discovered,
      ...(row.inspected&&row.discovered?{discoveryReceipt:row.discovered}:{}),
      ...(report?{reportedWork:{key:report.key,status:report.status,required:report.required===true}}:{})};
  });
  // Focus first on inspected identities not connected to a model disposition.
  // This is an accounting view, not a queue or a completion obligation.
  const ordered=[...projected.filter(r=>!r.reportedWork&&r.observed==='inspected'),
    ...projected.filter(r=>!r.reportedWork&&r.observed==='discovered'),...projected.filter(r=>r.reportedWork)];
  const revision=hash(JSON.stringify([binding.goalId,binding.scope,binding.nodeId,index.overflow,ordered])).slice(0,24);
  let offset=0;
  if(after!==undefined){
    const match=typeof after==='string'&&/^([a-f0-9]{24}):([0-9]+)$/.exec(after);
    if(!match||match[1]!==revision||!Number.isSafeInteger(Number(match[2]))||Number(match[2])>=ordered.length)
      throw Object.assign(new Error('Observed target inventory changed; read the current first page.'),{code:'GOAL_OBSERVED_TARGETS_CHANGED'});
    offset=Number(match[2]);
  }
  const items=[];let bytes=0;
  for(const row of ordered.slice(offset)){
    const size=Buffer.byteLength(JSON.stringify(row))+1;
    if(items.length>=16||items.length&&bytes+size>MAX_VIEW_BYTES)break;
    items.push(row);bytes+=size;
  }
  return {source:'host-observed-targets',authority:'none',total:index.items.length,
    inspected:projected.filter(r=>r.observed==='inspected').length,
    withoutWorkReport:projected.filter(r=>!r.reportedWork).length,
    overflow:index.overflow,items,...(offset+items.length<ordered.length?{nextCursor:revision+':'+(offset+items.length)}:{})};
}
