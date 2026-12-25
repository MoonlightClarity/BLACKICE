import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { applicationTarget } from './application-history.mjs';
import { classifyJobEngagement } from './jobsearch-engagement.mjs';

const MAX_FILES = 1000;
const MAX_FILE_BYTES = 16 * 1024 * 1024;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const MAX_CANDIDATES = 200;
const MAX_ROWS = 100000;
export const DEFAULT_EMPLOYER_APPLICATION_CAP = 3;
const LEGAL_SUFFIX = /(?:,|\s)+\b(?:inc|llc|ltd|lp|llp|plc|corp|corporation|incorporated|company|limited|gmbh|co)\b\.?$/i;
export function normalizeEmployerKey(value) {
  let text = String(value ?? '').normalize('NFKC').trim().toLowerCase();
  if (!text) return '';
  for (let i = 0; i < 3 && LEGAL_SUFFIX.test(text); i++) text = text.replace(LEGAL_SUFFIX, '').trim();
  return text.replace(/[^a-z0-9]+/g, '');
}
export function objectiveMentionsEmployer(objective, ...names) {
  const haystack = String(objective ?? '').toLowerCase();
  if (!haystack.trim()) return false;
  for (const raw of names) {
    const clean = String(raw ?? '').trim().toLowerCase();
    if (!clean) continue;
    const words = clean.replace(/[-_.]+/g, ' ').replace(/[^a-z0-9\s]+/g, ' ').trim();
    if (words.length >= 2) {
      const escaped = words.split(/\s+/).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s\\-_.]*');
      if (new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i').test(haystack)) return true;
    }
    const key = normalizeEmployerKey(clean);
    if (key.length >= 4 && haystack.replace(/[^a-z0-9]+/g, '').includes(key)) return true;
  }
  return false;
}
const normalize = value => String(value ?? '').trim().toLowerCase();
const statusName = value => normalize(value).replace(/[\s_-]+/g,' ');
const confirmed = /^(?:confirmed|(?:previously )?(?:submitted|applied) confirmed|confirmed (?:submitted|applied)|submitted (?:with )?employer confirmation|application (?:received|confirmed)|successfully submitted)$/;
const notSent = /^(?:not (?:yet )?(?:submitted|sent)|unsubmitted|in progress unsubmitted|held|draft|blocked|excluded|rejected|withdrawn before submit)$/;
const uncertain = /^(?:uncertain|unknown|pending|claimed|attempted|dispatched|dispatch unknown|submit unknown|submission pending|not confirmed|submitted (?:unverified|unconfirmed))$/;
const submitted = /^(?:submitted|applied|sent|application sent|already applied|already submitted)$/;
const exactKey = value => typeof value === 'string' && value.length <= 600 &&
  /^(?:ashby|lever(?:-eu)?|greenhouse(?:-eu)?|icims:[a-z0-9.-]+|workday:[a-z0-9.-]+|workable):[^:\s/?#]+:[^:\s/?#]+$/i.test(value) ? value.toLowerCase() : null;
const confirmationMessage = /^(?:(?:your |the )?application (?:was |has been )?(?:successfully )?(?:received|submitted)(?: successfully)?|we(?: have|['’]ve) received your application)[.!]?$/i;
const siteLimit = /limit applicants|applications? across all roles|already applied|application limit|duplicate application/i;
const safeFile = file => /\.(?:json|jsonl)$/i.test(file) && !file.endsWith('.bak');
const invalid = message => Object.assign(new Error(message), { code: 'JOBSEARCH_TRIAGE_INVALID' });
const safeShort = (value,limit=200) => typeof value === 'string' ? value.slice(0,limit) : null;
function sourcePriority(candidate,requisition){
  const declared=normalize(candidate.sourceType);
  let host='';
  try{host=new URL(candidate.url).hostname.toLowerCase();}catch{}
  if(/^(?:www\.)?(?:google\.[a-z.]+|bing\.com|duckduckgo\.com)$/.test(host))
    return {kind:'search_engine',rank:3};
  if(['indeed.com','linkedin.com','glassdoor.com','ziprecruiter.com','jobgether.com','flexjobs.com','weworkremotely.com','remotive.com']
    .some(domain=>host===domain||host.endsWith('.'+domain)))
    return {kind:'third_party_board',rank:2};
  if(requisition) return {kind:'employer_ats',rank:0};
  if(candidate.isEmployerListing===true||['employer','official','employer_ats','ats'].includes(declared))
    return {kind:'employer',rank:0};
  if(/^(?:careers|jobs)\./.test(host)||/(?:\.myworkdayjobs\.com|\.applytojob\.com)$/.test(host))
    return {kind:'employer',rank:0};
  if(['aggregator','job_board'].includes(declared))return {kind:'third_party_board',rank:2};
  return {kind:'unclassified_source',rank:1};
}

function identityFields(node){
  const urls=[node.applicationUrl,node.postingUrl,node.url,node.jobUrl,node.job_url,node.link].filter(value=>typeof value==='string' && value.trim());
  const keys=[node.key,node.requisitionKey].map(exactKey).filter(Boolean);
  return {declared:urls.length>0||keys.length>0,
    keys:new Set([...keys,...urls.map(url=>applicationTarget(url)?.key).filter(Boolean)])};
}

function recordOutcome(parts){
  const statuses=parts.flatMap(node=>[node.status,node.state,node.submissionStatus,node.applicationStatus,node.disposition,node.result])
    .filter(value=>typeof value==='string' && value.trim());
  const names=statuses.map(statusName);
  const texts=parts.flatMap(node=>[node.confirmationText,node.confirmation,node.evidence,node.receipt])
    .filter(value=>typeof value==='string').map(text=>text.trim());
  const receipt=texts.some(text=>confirmationMessage.test(text));
  const outcome=(state,index=-1)=>({state,status:safeShort(statuses[index]||statuses[0],100)||'',confirmationObserved:receipt});
  const positive=names.findIndex(value=>confirmed.test(value));
  if(positive>=0)return outcome('confirmed_record',positive);
  const doubt=names.findIndex(value=>uncertain.test(value));
  if(doubt>=0)return outcome('unknown',doubt);
  const noSend=names.findIndex(value=>notSent.test(value));
  if(noSend>=0){
    if(texts.some(text=>siteLimit.test(text)))return outcome('blocked_site_limit',noSend);
    return outcome('not_sent',names.includes('draft')?names.indexOf('draft'):noSend);
  }
  if(receipt)return outcome('confirmed_record');
  const sent=names.findIndex(value=>submitted.test(value));
  return sent>=0?outcome('submitted_unverified',sent):outcome('reference_only');
}

const SHARED_PORTAL_SLUGS=new Set(['americas','emea','apac','global','us','usa','careers','jobs','talent','recruiting']);
function atsEmployerSlug(key){
  const parts=String(key||'').split(':');
  return parts.length>=3?parts[parts.length-2]:'';
}
function collectHistory(parsed,source,output,employerRows=null){
  const stack=[{value:parsed,depth:0}];
  while(stack.length){
    const {value,depth}=stack.pop();
    if(!value || typeof value!=='object')continue;
    if(depth>28)throw invalid('Application history nesting exceeds the supported limit.');
    if(!Array.isArray(value)){
      const own=identityFields(value);
      const nested=[value.record,value.result].filter(row=>row && typeof row==='object' && !Array.isArray(row))
        .map(row=>({row,identity:identityFields(row)}));
      const keys=own.declared?own.keys:new Set(nested.flatMap(child=>[...child.identity.keys]));
      const rawEmployer=safeShort(value.employer||value.company||value.record?.employer||value.record?.company,140);
      // Track per-employer application counts across both recognized ATS URLs and custom career-site URLs.
      if(employerRows && !keys.size){
        const urls=[value.applicationUrl,value.postingUrl,value.url,value.jobUrl,value.job_url,value.link].filter(u=>typeof u==='string'&&u.trim());
        const outcome=recordOutcome([value,...nested.map(c=>c.row)]);
        if(rawEmployer && urls.length && ['confirmed_record','submitted_unverified'].includes(outcome.state)){
          const reqId='url:'+urls[0].trim().toLowerCase();
          employerRows.push({employer:rawEmployer,atsSlug:null,requisition:reqId,state:outcome.state});
        }
      }
      // An ambiguous row cannot transfer a disposition to two different requisitions.
      // Independently identified child records are still visited on their own.
      if(keys.size===1){
        const [key]=keys;
        const scoped=nested.filter(({identity})=>!identity.declared || (identity.keys.size===1 && identity.keys.has(key)));
        const outcome=recordOutcome([value,...scoped.map(child=>child.row)]);
        if(output.length>=MAX_ROWS)throw invalid('Application history contains too many entries.');
        const slug=atsEmployerSlug(key)||null;
        const safeSlug=slug&&!(rawEmployer&&SHARED_PORTAL_SLUGS.has(normalizeEmployerKey(slug)))?slug:null;
        if(employerRows && ['confirmed_record','submitted_unverified'].includes(outcome.state)){
          employerRows.push({employer:rawEmployer,atsSlug:safeSlug,requisition:key,state:outcome.state});
        }
        output.push({key,source,...outcome,employer:rawEmployer,
          role:safeShort(value.role||value.title||value.record?.role,160)});
      }
    }
    for(const child of Object.values(value))if(child && typeof child==='object')stack.push({value:child,depth:depth+1});
  }
}
async function listFiles(directory){
  const entries=await fs.readdir(directory,{withFileTypes:true});
  return entries.filter(e=>e.isFile()&&safeFile(e.name)).sort((a,b)=>a.name.localeCompare(b.name));
}
async function readOne(directory,name){
  const file=path.join(directory,name);
  const stat=await fs.lstat(file);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>MAX_FILE_BYTES)throw invalid('Unsupported or oversized source: '+name);
  const bytes=await fs.readFile(file);
  if(bytes.length!==stat.size)throw invalid('Source changed while being read: '+name);
  const after=await fs.lstat(file);
  if(after.size!==stat.size||after.mtimeMs!==stat.mtimeMs||after.ino!==stat.ino)throw invalid('Source changed while being read: '+name);
  return {text:bytes.toString('utf8').replace(/^\uFEFF/,''),size:bytes.length,stamp:[name,stat.size,stat.mtimeMs,stat.ino].join(':')};
}
function parseHistorySource(name,text,rows,employerRows=null){
  const documents=name.toLowerCase().endsWith('.jsonl') ? text.split(/\r?\n/).filter(line=>line.trim()).map(line=>JSON.parse(line)) : [JSON.parse(text)];
  for(const record of documents){
    if(!record || typeof record!=='object')throw invalid('Expected a structured application history.');
    collectHistory(record,name,rows,employerRows);
  }
}
function buildEmployerCounts(employerRows){
  const counts=new Map(),labels=new Map();
  for(const row of employerRows){
    const keys=new Set([normalizeEmployerKey(row.employer),normalizeEmployerKey(row.atsSlug)].filter(Boolean));
    for(const k of keys){
      let set=counts.get(k);
      if(!set){set=new Set();counts.set(k,set);}
      set.add(row.requisition);
      if(!labels.has(k)&&(row.employer||row.atsSlug))labels.set(k,row.employer||row.atsSlug);
    }
  }
  return {counts,labels};
}
export async function summarizeEmployerHistory(file){
  const source=typeof file==='string'&&path.isAbsolute(file)?path.basename(file):null;
  if(!source||!safeFile(source))return null;
  try{
    const item=await readOne(path.dirname(file),source),rows=[],employerRows=[];
    parseHistorySource(source,item.text,rows,employerRows);
    return buildEmployerCounts(employerRows);
  }catch{return null;}
}

// Read one designated history file and expose its rows plus the per-employer
// counts. The caller decides what advisory use to make of them; nothing here
// decides whether a submission may proceed.
export async function readJobSearchHistory(file){
  const source=typeof file==='string'&&path.isAbsolute(file)?path.basename(file):null;
  if(!source||!safeFile(source))throw invalid('Unsupported application history source.');
  const item=await readOne(path.dirname(file),source);
  const rows=[],employerRows=[];
  parseHistorySource(source,item.text,rows,employerRows);
  return {source,rows,employers:buildEmployerCounts(employerRows)};
}

// A cheap fingerprint of the same file, so an unchanged ledger is not reread
// for every recognized submission.
export async function jobSearchHistoryRevision(file){
  const source=typeof file==='string'&&path.isAbsolute(file)?path.basename(file):null;
  if(!source||!safeFile(source))throw invalid('Unsupported application history source.');
  const stat=await fs.lstat(path.join(path.dirname(file),source));
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>MAX_FILE_BYTES)throw invalid('Unsupported or oversized source: '+source);
  return [source,stat.size,stat.mtimeMs,stat.ino].join(':');
}

// Read only the ledger selected for this task, once for the entire batch. Return
// categorical history, never applicant fields or a claim of a new external effect.
export async function lookupJobSearchSubmissions(file,targetKeys){
  if(!Array.isArray(targetKeys)||targetKeys.length>MAX_CANDIDATES)throw invalid('Provide at most 200 requisition keys.');
  const source=typeof file==='string' && path.isAbsolute(file)?path.basename(file):null;
  const keys=targetKeys.map(exactKey);
  const unavailable=()=>({disposition:'unavailable',source});
  if(!source || !safeFile(source) || !keys.some(Boolean))return keys.map(unavailable);
  const rows=[];
  try{
    const item=await readOne(path.dirname(file),source);
    parseHistorySource(source,item.text,rows);
  }catch{return keys.map(unavailable);}
  const wanted=new Set(keys);
  const outcomes=new Map();
  for(const row of rows){
    if(!wanted.has(row.key))continue;
    const states=outcomes.get(row.key)??new Set();
    states.add(row.state);
    if(row.state==='not_sent' && statusName(row.status)==='draft')states.add('draft');
    outcomes.set(row.key,states);
  }
  return keys.map(key=>{
    if(!key)return unavailable();
    const states=outcomes.get(key);
    if(states?.has('confirmed_record'))return {disposition:'confirmed',source};
    if(states && ['unknown','submitted_unverified','blocked_site_limit'].some(value=>states.has(value)))return {disposition:'uncertain',source};
    return {disposition:'none',source,...(states?.has('draft')?{reportedStatus:'draft'}:{})};
  });
}

export async function lookupJobSearchSubmission(file,targetKey){
  const [result]=await lookupJobSearchSubmissions(file,[targetKey]);
  return result;
}

function unavailableHistory(reason){
  return {byKey:new Map(),byEmployer:new Map(),sources:[],errors:[],manifest:null,files:0,parsedRows:0,coverageComplete:false,unavailable:reason};
}
export async function loadJobSearchHistory(selected){
  if(selected==null)return unavailableHistory('not-supplied');
  if(typeof selected!=='string'||!path.isAbsolute(selected))throw invalid('Pass an absolute application-history file or folder.');
  let directory=selected,entries;
  try{
    const stat=await fs.lstat(selected);
    if(stat.isFile()){
      const name=path.basename(selected);
      if(!safeFile(name))throw invalid('Select a JSON or JSONL application-history file.');
      directory=path.dirname(selected);
      entries=[{name}];
    }else entries=await listFiles(directory);
  }catch(error){ if(error.code==='ENOENT')return unavailableHistory('folder-missing'); throw error; }
  if(entries.length>MAX_FILES)throw invalid('Too many application-history sources.');
  const rows=[],employerRows=[],sources=[],errors=[],sha=createHash('sha256');
  let bytes=0;
  for(const entry of entries){
    try{
      const item=await readOne(directory,entry.name);bytes+=item.size;
      if(bytes>MAX_TOTAL_BYTES)throw invalid('Total history size exceeds supported bounds.');
      const before=rows.length;
      const sourceRows=[];
      parseHistorySource(entry.name,item.text,sourceRows,employerRows);
      if(rows.length+sourceRows.length>MAX_ROWS)throw invalid('Application history contains too many entries.');
      for(const row of sourceRows)rows.push(row);
      sources.push({name:entry.name,entries:rows.length-before});
      sha.update(item.stamp+'\n');
    }catch(error){errors.push({source:entry.name,reason:String(error?.message||error).slice(0,150)});}
  }
  const dedup=new Map();
  for(const row of rows){
    const key=JSON.stringify([row.key,row.source,row.status,row.state]);
    if(!dedup.has(key)||(!dedup.get(key).confirmationObserved&&row.confirmationObserved))dedup.set(key,row);
  }
  const byKey=new Map();
  for(const row of dedup.values()){
    const list=byKey.get(row.key)||[];list.push(row);byKey.set(row.key,list);
  }
  const {counts:byEmployer}=buildEmployerCounts(employerRows);
  return {byKey,byEmployer,sources,errors,manifest:sha.digest('hex'),files:entries.length,parsedRows:rows.length,coverageComplete:errors.length===0};
}
function hardConstraints(candidate){
  const reasons=[],verification=[];
  const engagement=classifyJobEngagement(candidate);
  const arrangement=normalize(candidate.workArrangement??candidate.remoteMode);
  const employment=normalize(candidate.employmentType);
  if(engagement.kind==='non_w2')reasons.push('non_W2_engagement');
  if(/\bpart[\s-]?time\b/.test(employment))reasons.push('non_W2_or_non_fulltime');
  if(engagement.kind==='w2_option')verification.push('choose_W2_option');
  if(engagement.kind==='contract_unclear')verification.push('payroll_type_not_stated');
  if(/\b(on.site|onsite|in.office|hybrid)\b/.test(arrangement)&&candidate.remote!==true)reasons.push('office_required');
  if(candidate.remote===false)reasons.push('not_remote');
  if(candidate.requiredTravel===true || Number(candidate.travelPercent)>0)reasons.push('travel_required');
  if(Array.isArray(candidate.allowedStates) && candidate.allowedStates.length
    && !candidate.allowedStates.some(s=>['FL','FLORIDA','ALL','US','USA'].includes(String(s).toUpperCase())))
    reasons.push('florida_excluded');
  if(Array.isArray(candidate.excludedStates) && candidate.excludedStates.some(s=>['FL','FLORIDA'].includes(String(s).toUpperCase())))
    reasons.push('florida_excluded');
  if(Number.isFinite(candidate.baseSalaryMax) && candidate.baseSalaryMax<80000)reasons.push('base_below_floor');
  if(engagement.kind==='unspecified')verification.push('employment_arrangement_not_explicit');
  if(!candidate.employmentType || employment==='unknown')verification.push('fulltime_status_not_explicit');
  if(!candidate.workArrangement && candidate.remote!==true)verification.push('confirm_remote');
  if(!Array.isArray(candidate.allowedStates) && !Array.isArray(candidate.excludedStates))verification.push('confirm_florida_eligibility');
  if(!Number.isFinite(candidate.baseSalaryMax))verification.push('confirm_base_compensation');
  if(Number.isFinite(candidate.baseSalaryMin)&&candidate.baseSalaryMin<80000&&Number(candidate.baseSalaryMax)>=80000)
    verification.push('base_band_crosses_floor');
  if(!Number.isFinite(candidate.travelPercent) && candidate.requiredTravel===undefined)verification.push('confirm_no_required_travel');
  if(arrangement==='hybrid'&&candidate.remote===true)verification.push('resolve_remote_hybrid_conflict');
  return {reasons,verification,engagement};
}
export function triageJobSearchCandidates(history,candidates,{employerCap=DEFAULT_EMPLOYER_APPLICATION_CAP,objective=''}={}){
  if(candidates===undefined && Array.isArray(history)){candidates=history;history=null;}
  history??=unavailableHistory('not-supplied');
  if(!history?.byKey || !(history.byKey instanceof Map))throw invalid('Load a checked history index first.');
  if(!Array.isArray(candidates)||candidates.length>MAX_CANDIDATES)throw invalid('Provide at most 200 candidate objects.');
  const result=[];
  for(let i=0;i<candidates.length;i++){
    const c=candidates[i];
    if(!c||typeof c!=='object'||Array.isArray(c)||typeof c.url!=='string')throw invalid('Each candidate must have a URL.');
    const id=applicationTarget(c.url),observed=id?history.byKey.get(id.key)||[]:[];
    const source=sourcePriority(c,id);
    const constraints=hardConstraints(c);
    const states=[...new Set(observed.map(x=>x.state))];
    const empKeys=[normalizeEmployerKey(c.employer||c.company),normalizeEmployerKey(id?.employer)].filter(Boolean);
    const empPriorCount=Math.max(0,...empKeys.map(k=>history.byEmployer?.get(k)?.size||0));
    const atEmployerCap=empPriorCount>=employerCap&&!objectiveMentionsEmployer(objective,c.employer,c.company,id?.employer);
    let disposition='candidate';
    // Missing exact history, an older draft, or an unsupported ATS URL must not
    // turn a viable application into an expensive reconciliation project.
    // Only an already known effect for this exact requisition is worth skipping.
    // Missing noncritical evidence stays informative, never a new admission gate.
    // Only explicit user-constraint mismatches, exact prior effects, and repeated-company caps alter actionability.
    if(constraints.reasons.length)disposition='not_eligible';
    if(atEmployerCap && disposition==='candidate')disposition='hold_employer_cap';
    if(states.includes('submitted_unverified'))disposition='hold_reconcile';
    if(states.includes('blocked_site_limit'))disposition='hold_site_limit';
    if(states.includes('unknown'))disposition='hold_reconcile';
    if(states.includes('confirmed_record'))disposition='do_not_reapply';
    // A malformed *unrelated* history file is advisory, not proof of a prior
    // submission and not a reason to defer an independently eligible role.
    const reasons=[...constraints.reasons,...constraints.verification];
    if(atEmployerCap)reasons.push('employer_application_cap_reached');
    if(!id)reasons.push('unrecognized_exact_ats_identity');
    if(history.errors.length)reasons.push('history_source_errors');
    if(states.includes('not_sent'))reasons.push('prior_draft_not_submitted');
    if(states.includes('reference_only'))reasons.push('prior_reference_only');
    if(states.includes('unknown'))reasons.push('uncertain_same_requisition');
    if(states.includes('confirmed_record'))reasons.push('previous_confirmed_record');
    if(states.includes('submitted_unverified'))reasons.push('previous_unverified_submit');
    if(states.includes('blocked_site_limit'))reasons.push('previous_site_application_limit');
    // Ordinary skill/tenure requirements are not automatic hard rejections.
    const softGaps=Array.isArray(c.skillGaps)?c.skillGaps.filter(x=>typeof x==='string').slice(0,12):[];
    result.push({position:i,url:c.url,requisitionKey:id?.key??null,disposition,
      sourceKind:source.kind,sourceRank:source.rank,
      engagement:constraints.engagement,reasons:[...new Set(reasons)],softGaps,
      ...(empPriorCount?{employerPriorApplications:empPriorCount}:{}),
      prior:observed.map(({source,status,state,confirmationObserved})=>({source,status,state,confirmationObserved})).slice(0,20),
      fitScore:Number.isFinite(c.fitScore)?Math.max(0,Math.min(100,c.fitScore)):null});
  }
  // Prior same-requisition receipts and over-applied companies sort last; they never stall fresh companies.
  const weight={candidate:0,not_eligible:2,do_not_reapply:3,hold_employer_cap:4,hold_site_limit:4,hold_reconcile:5};
  result.sort((a,b)=>(weight[a.disposition]??7)-(weight[b.disposition]??7)
    ||a.sourceRank-b.sourceRank||(b.fitScore??0)-(a.fitScore??0)||a.position-b.position);
  return {coverage:{files:history.files,parsedRows:history.parsedRows,sources:history.sources.length,
      complete:history.coverageComplete,...(history.unavailable?{unavailable:history.unavailable}:{}),errors:history.errors,manifest:history.manifest},
    coverageScope:'Recognized ATS URL identities in supplied Application History JSON/JSONL files only; not an exhaustive check of emails, other folders or employers',
    candidates:result};
}
