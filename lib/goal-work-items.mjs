import {createHash} from 'node:crypto';

const MAX_WORK_ITEM_CHANGES=32;
const dispositions = ['pending','active','deferred','completed','excluded','uncertain'];
const actionable = status => status === 'pending' || status === 'active';
const fields = {key:180,label:240,operation:180,reason:500,nextAction:500,changeEvidence:500};
const invalid = message => Object.assign(new Error(message),{code:'GOAL_WORK_ITEM_INVALID'});

export const goalWorkItemsSchema = {type:'array',minItems:1,maxItems:MAX_WORK_ITEM_CHANGES,
  description:'Changes to tracked work in this progress checkpoint. For a finite set requested in full, account for every item in the current group, including all pending eligible targets and concrete reasons for excluded targets. For unique public URL targets, identify each item directly by its exact targetUrl and OMIT key; the host resolves a saved identity or derives a stable new one. For targets sharing a URL or without URLs, use their exact stable keys. Do not invent list-ordinal keys or alias explicit owner-enumerated targets. Update the same identity after execution. For open-ended work, queue useful alternatives as needed. Reports do not verify an external outcome.',
  items:{type:'object',additionalProperties:false,properties:{
    ...Object.fromEntries(Object.entries(fields).map(([name,maxLength])=>[name,{type:'string',minLength:1,maxLength}])),
    key:{type:'string',minLength:1,maxLength:180,description:'Exact saved item key or a new stable key for a distinct non-URL or shared-address item. Omit for a unique public URL identified by exact targetUrl; the host derives its identity when new. Never guess keys from source-line or record numbers.'},
    reason:{type:'string',minLength:1,maxLength:500,description:'Concrete per-item reason. For excluded, deferred or uncertain dispositions, include the actual exclusion, prerequisite or uncertainty. For completed items, supply the observed result here, or use the enclosing progress/complete evidence field to record the shared verification once. Pending and active items need no reason.'},
    required:{type:'boolean',description:'True when the user requires this item to be accounted for in the current objective, including an explicit finite set. False for optional leads or alternative methods. Omit to preserve the existing classification. This does not require an excluded item to receive an external action.'},
    status:{type:'string',enum:dispositions,description:'Required for a new item. Omit to preserve its existing disposition.'},
    fromStatus:{type:'string',enum:dispositions,description:'When changing a held disposition, supply its current state and changeEvidence explaining the changed facts.'},
    targetUrl:{type:'string',maxLength:2048,description:'Exact public URL. For an existing unique URL target, use this as the selector and OMIT key. If the same URL is shared by multiple work items, supply its exact saved key. For a new unique public URL, the host derives a stable identity when key is omitted, unless the owner enumerated a strict list.'}
  }}};

function cleanText(value,key) {
  if (typeof value !== 'string' || !value.trim() || value.length > fields[key] || /[\u0000-\u001F\u007F]/.test(value))
    throw invalid('Supply a nonempty, single-line '+key+' of at most '+fields[key]+' characters.');
  return value.trim();
}
function publicTarget(value) {
  let url;
  try { url = new URL(value); } catch {}
  if (typeof value !== 'string' || value.length>2048 || !url || !['https:','http:'].includes(url.protocol) ||
      url.username || url.password || [...url.searchParams.keys()].some(key=>/token|password|secret|authorization|signature|credential|api.?key|^code$|session/i.test(key))
      || /(?:token|password|secret|authorization|credential|signature|code)=/i.test(url.hash)) throw invalid('Use a public targetUrl without credentials or private tokens.');
  return {address:url.origin+url.pathname,urlKey:createHash('sha256').update(url.href).digest('hex'),
    ...(url.search || url.hash ? {addressIsDisplayOnly:true} : {})};
}
const owned = (item,binding) => item && item.goalId === binding.goalId && item.nodeId === binding.nodeId;

// Only an explicit exhaustive request followed by a concrete address list
// is eligible for host seeding. Never extract obligations from ordinary
// inline references, examples, tool output, open-ended discovery or guesses
// about arbitrary prose. These are accounting identities, not permissions
// to visit a URL, mutate a file, or bypass the user's actual conditions.
export function explicitGoalScope(objective) {
  if(typeof objective!=='string')return [];
  const lines=objective.split(/\r?\n/);
  const absolutePath=value=>/^(?:[A-Za-z]:[\\/]|\\\\[^\\]+\\[^\\]+\\|\/[^/])/u.test(value)&&!/[<>\x00-\x1f\x7f]/u.test(value);
  const row=(line,index)=>{
    let value=line.trim().replace(/^(?:[-*+] |\d{1,4}[.)] )/u,'');
    if(!value||value.length>2048)return null;
    const named=/^([A-Za-z0-9][A-Za-z0-9_.-]{0,79}):\s+(.+)$/u.exec(value);
    const label=named?.[1],address=named?.[2]??value;
    const identity=createHash('sha256').update(value).digest('hex');
    if(/^https?:\/\/\S+$/iu.test(address)){
      try {
        const target=publicTarget(address);
        // Avoid duplicating private query/fragment values in the ledger.
        return {sourceLine:index+1,identity,label:label||target.address.slice(0,fields.label),target,...(label?{explicitKey:label}:{})};
      }catch{return null;}
    }
    const paths=address.split(/\s+->\s+/u);
    if(paths.length<=2&&paths.every(absolutePath)){
      return {sourceLine:index+1,identity,label:label||address.slice(0,fields.label),...(label?{explicitKey:label}:{})};
    }
    return null;
  };
  const first=lines.findIndex((line,index)=>row(line,index));
  if(first<1)return [];
  const preamble=lines.slice(0,first).join('\n');
  // Explicit exhaustive language is a conservative positive signal, not a
  // semantic parser. Ambiguous or negative/choice instructions remain ordinary
  // model-directed goals. Require a trailing, fully parseable list.
  const clauses=preamble.split(/[.!?;\n]+/u);
  const exhaustive=clauses.some(clause=>/\b(?:all(?:\s+of)?|each|every)\s+(?:the\s+)?(?:listed|following)\b/iu.test(clause)&&
    !/\b(?:not|never|don['’]t|unless|except|choose|select|sample|optional|examples?)\b/iu.test(clause));
  if(!exhaustive||/\b(?:examples?|optional sources?|choose (?:one|some|among|from)|do not (?:process|inspect|read|visit|check) (?:all|each|every))\b/iu.test(preamble))return [];
  const advisoryHeading=/\b(?:optional|suggested|example|examples|reference|references|alternative|alternatives|candidate|candidates|possible)\b/iu;
  if(advisoryHeading.test(lines[first-1]||''))return [];
  const items=[];
  for(let i=first;i<lines.length;i++){
    const line=lines[i].trim();
    if(!line)continue;
    const parsed=row(line,i);
    if(parsed){items.push(parsed);continue;}
    // Group headings in a concrete list, e.g. "Department B:".
    if(/^[\p{L}\p{N}][\p{L}\p{N} ()_.-]{0,100}:$/u.test(line)&&i+1<lines.length&&!advisoryHeading.test(line))continue;
    return [];
  }
  if(items.length<2||items.length>128)return [];
  const labels=new Map(),seen=new Set();
  for(const item of items)if(item.explicitKey)labels.set(item.explicitKey,(labels.get(item.explicitKey)||0)+1);
  return items.map(item=>{
    const {explicitKey,...data}=item;
    const preferred=explicitKey&&labels.get(explicitKey)===1&&!explicitKey.startsWith('owner-scope-')?explicitKey:null;
    const key=preferred||'owner-scope-'+item.identity.slice(0,24)+'-'+item.sourceLine;
    if(seen.has(key))throw new Error('Duplicate explicit scope key.');
    seen.add(key);
    return {...data,key};
  });
}

// Preserve owner identities before provider admission. Older scopes stay in
// historical run evidence; a revised owner objective starts fresh dispositions.
export function seedExplicitGoalScope(previous=[],entries,binding){
  if(!Array.isArray(entries)||!entries.length)return previous;
  const rows=[...previous];
  for(const entry of entries){
    const index=rows.findIndex(item=>owned(item,binding)&&item.key===entry.key);
    const old=rows[index];
    if(old?.scope===binding.scope&&old.ownerScope?.identity===entry.identity)continue;
    const item={key:entry.key,label:entry.label,status:'pending',required:true,
      ownerScope:{source:'owner-explicit-list',sourceLine:entry.sourceLine,identity:entry.identity},
      ...(old?.ownerScope?.identity===entry.identity?{previousDisposition:{status:old.status,reason:old.reason,at:old.at,runId:old.runId}}:{}),
      ...(entry.target?{target:entry.target}:{}),goalId:binding.goalId,nodeId:binding.nodeId,
      scope:binding.scope,generation:binding.generation,at:binding.at,runId:binding.runId};
    if(index<0)rows.push(item);else rows[index]=item;
  }
  return rows;
}

// The controller serializes and persists the whole batch with its progress record, or rejects it without modifying prior state.
export function updateGoalWorkItems(previous=[],changes,binding,{checkpointEvidence}={}) {
  if (!Array.isArray(changes) || changes.length<1 || changes.length>MAX_WORK_ITEM_CHANGES) throw invalid('Supply between one and '+MAX_WORK_ITEM_CHANGES+' work item changes per progress or completion report.');
  const rows = [...previous], indexes = new Map(), seen = new Set();
  rows.forEach((item,i)=>{if(owned(item,binding)) indexes.set(item.key,i);});
  const strictOwnerList=rows.some(item=>owned(item,binding)&&item.scope===binding.scope&&item.ownerScope) ||
    explicitGoalScope(binding.objective||'').length>0;
  for (const [changeIndex,change] of changes.entries()) {
    if (!change || typeof change !== 'object' || Array.isArray(change) ||
        Object.keys(change).some(key=>!Object.hasOwn(goalWorkItemsSchema.items.properties,key))) throw invalid('Unknown or malformed work item change.');
    const suppliedTarget=Object.hasOwn(change,'targetUrl')?publicTarget(change.targetUrl):null;
    const matching=suppliedTarget?rows.filter(item=>owned(item,binding)&&item.scope===binding.scope&&item.target?.urlKey===suppliedTarget.urlKey):[];
    let key;
    if(Object.hasOwn(change,'key')){
      key=cleanText(change.key,'key');
      const known=rows[indexes.get(key)];
      if(suppliedTarget&&known?.target&&known.target.urlKey!==suppliedTarget.urlKey)
        throw invalid('workItems['+changeIndex+'] key and targetUrl identify different items. Use the exact targetUrl alone when unique, or its matching saved key. No changes were saved.');
      if(!known&&matching.some(item=>item.ownerScope))
        throw invalid('workItems['+changeIndex+'] already has an owner-enumerated identity. Omit key and use its exact unique targetUrl instead of creating an alias. No changes were saved.');
    }else{
      if(matching.length===1)key=matching[0].key;
      else if(suppliedTarget&&matching.length===0&&!strictOwnerList)
        key='url-'+suppliedTarget.urlKey.slice(0,40);
      else throw invalid('workItems['+changeIndex+'] needs an exact saved key or a targetUrl matching exactly one current item. Shared-address items and unknown targets outside an owner-enumerated list need a stable key. No changes were saved.');
    }
    const index=indexes.get(key),old=rows[index];
    if (seen.has(key)) throw invalid('Report only one disposition per identity in a single update.');
    seen.add(key);
    const status = change.status ?? old?.status;
    if (!dispositions.includes(status) || (Object.hasOwn(change,'status') && !dispositions.includes(change.status))) throw invalid('A new work item needs a supported status.');
    if (Object.hasOwn(change,'fromStatus') && change.fromStatus !== old?.status) throw invalid('The recorded disposition changed. Read the exact item before updating it.');
    const details = {};
    for (const field of ['label','operation','reason','nextAction','changeEvidence']) if (Object.hasOwn(change,field)) details[field] = cleanText(change[field],field);
    const changed = old && old.status !== status;
    if(Object.hasOwn(change,'required')&&typeof change.required!=='boolean')
      throw invalid('required must be a boolean.');
    const required=change.required??old?.required??false;
    if(old?.ownerScope&&old.scope===binding.scope&&!required)
      throw invalid('An owner-enumerated item must be accounted for. Record a concrete exclusion if outside the requested action, or follow a changed owner objective. Do not demote its required identity.');
    if(old?.required===true&&!required&&!details.changeEvidence)
      throw invalid('To correct a required classification, supply changeEvidence explaining why this item is outside the current required scope or was only an optional method.');
    if (old && old.scope !== binding.scope && actionable(status) && !details.changeEvidence)
      throw invalid('Reassess this item against the current objective and supply changeEvidence before making it actionable.');
    if (changed && !actionable(old.status) && (!details.changeEvidence || change.fromStatus !== old.status))
      throw invalid('workItems['+changeIndex+'] changes a held disposition from '+old.status+' to '+status+'. Supply its fromStatus and changeEvidence describing the changed facts or owner direction, using fromStatus:"'+old.status+'". No changes were saved.');
    let reasonBasis;
    if (!actionable(status) && !details.reason && !(old?.status===status && old.reason)) {
      // A completion report can already contain shared evidence for several
      // verified results. Preserve that evidence as a model claim, rather
      // than forcing the agent to copy the same text into each item.
      // Exclusions, deferrals and uncertain effects still need their own
      // reason: a generic checkpoint cannot justify a local blocker.
      const evidence=status==='completed' && (details.changeEvidence ||
        (typeof checkpointEvidence==='string' && checkpointEvidence.trim()));
      if(evidence){
        const normalized=evidence.replace(/[\x00-\x1f\x7f]+/g,' ').trim();
        if(normalized){
          details.reason=normalized.length<=fields.reason?normalized:normalized.slice(0,fields.reason-1)+'…';
          reasonBasis=details.changeEvidence?'item-change-evidence':'checkpoint-evidence';
        }
      }
      if(!details.reason)
        throw invalid('workItems['+changeIndex+'].reason is required for status "'+status+'". Supply the concrete outcome, exclusion, prerequisite or uncertainty in that field.'+
          (status==='completed'?' Alternatively, include the observed completion evidence in the enclosing report evidence field.':'')+
          ' No work-item changes in this report were saved.');
    }
    const target = suppliedTarget || old?.target;
    if (target && old?.target && target.urlKey !== old.target.urlKey) throw invalid('A different target needs its own stable item key.');
    if (old && !changed && (old.required??false)===required && old.scope===binding.scope && old.target?.urlKey===target?.urlKey &&
        Object.entries(details).every(([name,value])=>old[name]===value)) continue;
    const item = {...old,...details,key,status,...(required||Object.hasOwn(change,'required')||Object.hasOwn(old||{},'required')?{required}:{}),...(details.changeEvidence?{changeAt:binding.at}:{}),...(target?{target}:{}),
      goalId:binding.goalId,nodeId:binding.nodeId,scope:binding.scope,generation:binding.generation,
      at:binding.at,runId:binding.runId};
    if (changed && !actionable(old.status)) {
      item.previousDisposition = {status:old.status,reason:old.reason,at:old.at,runId:old.runId};
      if (actionable(status) && !details.reason) delete item.reason;
    }
    if(reasonBasis)item.reasonBasis=reasonBasis;
    else if(Object.hasOwn(details,'reason') || changed && !details.reason)delete item.reasonBasis;
    if (changed && !details.nextAction) delete item.nextAction;
    if (index === undefined) rows.push(item); else rows[index] = item;
  }
  return rows;
}

export function goalWorkLedger(rows=[],binding,{after,openEnded=false}={}){
  const current=rows.filter(row=>(owned(row,binding)||row?.goalId===binding.goalId&&row.ownerScope)&&row.scope===binding.scope);
  const counts=Object.fromEntries(dispositions.map(status=>[status,0]));
  for(const item of current)if(Object.hasOwn(counts,item.status))counts[item.status]++;
  const unresolved=item=>item.status!=='completed'&&item.status!=='excluded';
  const outstanding=current.filter(unresolved);
  const required=outstanding.filter(item=>item.required===true);
  const requiredSet=new Set(required);
  // Put required outstanding work first, then other outstanding work, then
  // terminal dispositions. Preserve every identity in the persisted ledger.
  const ordered=[...required,...outstanding.filter(item=>!requiredSet.has(item)),...current.filter(item=>!unresolved(item))];
  const revision=createHash('sha256').update(JSON.stringify([binding.goalId,binding.nodeId,binding.scope,ordered.map(item=>[item.key,item.status,item.required===true,item.label,item.operation,item.at,item.reason,item.reasonBasis,item.nextAction,item.target,item.ownerScope,item.previousDisposition,Boolean(binding.confirmedApplicationItems?.has(item.key))])])).digest('hex').slice(0,24);
  let offset=0;
  if(after!==undefined){
    const match=typeof after==='string'&&/^([a-f0-9]{24}):([0-9]+)$/.exec(after);
    if(!match||match[1]!==revision||!Number.isSafeInteger(Number(match[2]))||Number(match[2])>=ordered.length)
      throw Object.assign(invalid('The saved work inventory changed or the cursor is invalid. Read its current first page.'),{code:'GOAL_WORK_LEDGER_CHANGED'});
    offset=Number(match[2]);
  }
  const items=[];
  let bytes=0;
  for(const item of ordered.slice(offset)){
    const row={key:item.key,status:item.status,...(item.required===true?{required:true}:{}),
      ...(item.label?{label:item.label}:{}),...(item.target?{target:item.target}:{}),...(item.ownerScope?{ownerScope:{source:item.ownerScope.source,sourceLine:item.ownerScope.sourceLine},...(item.nodeId!==binding.nodeId?{ownerNodeId:item.nodeId}:{})}:{}),...(item.previousDisposition?{previousDisposition:item.previousDisposition}:{}),
      ...(item.operation?{operation:item.operation}:{}),
      ...(item.reason?{reason:item.reason}:{}),...(item.reasonBasis?{reasonBasis:item.reasonBasis}:{}),...(item.nextAction?{nextAction:item.nextAction}:{}),
      ...(binding.confirmedApplicationItems?.has(item.key)?{priorConfirmation:'confirmed-in-designated-application-history'}:{})};
    const size=Buffer.byteLength(JSON.stringify(row))+1;
    if(items.length>=24||items.length&&bytes+size>12000)break;
    bytes+=size;items.push(row);
  }
  return {source:'saved-goal-work-items',authority:'none',total:current.length,counts,
    ...(openEnded ? {mode:'open-ended'} : {requiredRemaining:required.length}),items,
    ...(offset+items.length<ordered.length?{nextCursor:revision+':'+(offset+items.length)}:{})};
}

// A self-reported optional candidate is not a new user obligation. Only a
// contradiction with explicitly recorded required work prevents a model
// completion claim. This cannot establish completeness of an empty ledger.
export function requiredGoalWorkRemaining(rows=[],binding){
  return rows.filter(row=>(owned(row,binding)||row?.goalId===binding.goalId&&row.ownerScope)&&row.scope===binding.scope&&row.required===true&&
    row.status!=='completed'&&row.status!=='excluded');
}

function visibleItem(item) {
  if (!item) return null;
  const {scope,goalId,nodeId,...view} = item;
  return view;
}
export function readGoalWorkItem(rows=[],key,binding) {
  const exact = cleanText(key,'key');
  const item = rows.find(row=>owned(row,binding) && row.key===exact);
  return item ? {...visibleItem(item),currentScope:item.scope===binding.scope,source:'agent-work-item-report',authority:'none'} : null;
}


// Scope matching is deliberately conservative. An explicit fixed target or monitoring instruction keeps recovery on that target.
// Unclear objectives are never turned into an instruction to visit a new destination.
function scopeRequest(objective) {
  if (typeof objective!=='string') return '';
  return objective.trim().split(/[.!?](?=\s|$)|[\r\n;]|\s+(?:using|with|without|because|while|whose|which|where|that|matching|under|within|except|excluding|but|do not|don't|never)\s+/i,1)[0].trim();
}
function fixedObjective(objective) {
  if (typeof objective !== 'string') return false;
  if (/\b(?:only (?:this|that|one|the same|the specified)|(?:this|that|the) (?:single|specific|same) (?:target|posting|item|page|file|request|record)|(?:stay|remain|focus) (?:on|with) (?:this|that|the same))\b/i.test(scopeRequest(objective)) ||
      /\bonly (?:this|that|the specified) (?:specific |single )?(?:target|posting|job|item|page|record|endpoint)\b/i.test(objective)) return true;
  const multiple = /\b(?:multiple|several|various|different|other|another|each|every|across)\b/i.test(scopeRequest(objective));
  return !multiple && (/^\s*(?:monitor|watch|wait|poll)\b/i.test(objective) || /^\s*https?:\/\//i.test(objective));
}
export function collectionObjective(objective) {
  if (typeof objective !== 'string' || fixedObjective(objective)) return false;
  const request = scopeRequest(objective);
  if (!request || /https?:\/\/|\b[a-z]{2,16}[-_]\d[a-z0-9_-]*\b/i.test(request) ||
      /\b(?:do not|don't|never)\b[^.!?\n]{0,60}\b(?:other|another)\b/i.test(objective) ||
      /\b(?:one\s+of|(?:a|this|that|the|only)\s+(?:single|specific)\b)/i.test(request)) return false;
  // A count immediately governing plural work identifies a collection, not a target ID.
  // Check this before the numeric-ID guard; "process 100 records" is also a collection.
  const countedPlural =
    /^(?:please\s+)?[\p{L}-]+(?:\s+[\p{L}-]+){0,9}\s+(?:[2-9]|\d{2,4}|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|thirty|forty|fifty|hundred)\s+(?:[\p{L}\d-]+\s+){0,6}[\p{L}-]{2,}s\b/iu.test(request);
  if (countedPlural) return true;
  if (/\b\d{3,}\b/.test(request)) return false;
  return /^(?:please\s+)?[\p{L}-]+(?:\s+and\s+[\p{L}-]+)?(?:\s+(?:to|for|on|through|at|the))?\s+(?:multiple|several|various|different|other|another|both|all|each|every)\s+[\p{L}-]+/iu.test(request) ||
    (!/(?:us|ss|is)$/i.test(request) &&
      (/^[\p{L}-]+(?:\s+(?:to|for|the|eligible|available|relevant|open|new)){0,4}\s+[\p{L}-]{2,}s$/iu.test(request) ||
       /^(?:please\s+)?[\p{L}-]+(?:\s+(?!(?:the|this|that|same|one|single|specific)\b)[\p{L}-]+){0,9}\s+[\p{L}-]{2,}s$/iu.test(request)));
}

// A reported item can describe work but cannot authorize a new destination. Match a narrow user objective
// against the exact URL or an identifiable target ID. Unknown scope leaves the choice with the worker.
function namedTarget(item,objective) {
  if (typeof objective!=='string') return false;
  const request = scopeRequest(objective);
  for(const match of request.matchAll(/https?:\/\/[^\s<>"')\]]+/gi)) {
    try { if (item.target?.urlKey===publicTarget(match[0].replace(/[.,;]+$/,'')).urlKey) return true; } catch {}
  }
  const tokens = value => String(value || '').toLowerCase().match(/[a-z][a-z0-9]{1,20}[-_]\d[a-z0-9_-]*|\b\d{3,}\b/g) || [];
  const requested = new Set(tokens(request)), ids = [...tokens(item.key),...tokens(item.target?.address)];
  return ids.some(id=>requested.has(id));
}

// Only a quantity directly governing plural deliverables in the owner's
// leading imperative is an enforceable count. Numbers in prices, IDs,
// requirements, examples and singular objects do not expand the Goal.
const goalNumberWords=new Map(Object.entries({
  one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10,
  eleven:11,twelve:12,thirteen:13,fourteen:14,fifteen:15,sixteen:16,
  seventeen:17,eighteen:18,nineteen:19,twenty:20,thirty:30,forty:40,
  fifty:50,sixty:60,seventy:70,eighty:80,ninety:90,hundred:100
}));
export function requestedGoalOutcomeCount(objective){
  if(typeof objective!=='string'||!objective.trim()||fixedObjective(objective))return null;
  const request=scopeRequest(objective);
  if(/\b(?:one\s+of|(?:a|this|that|the)\s+(?:single|specific))\b/i.test(request))return null;
  const match=/^(?:please\s+)?[\p{L}-]+(?:\s+and\s+[\p{L}-]+)?\s+(?:(?:to|for)\s+)?(?:(?:all|at\s+least|exactly)\s+)?(?<quantity>\d{1,4}|[\p{L}-]+)\s+(?<unit>(?:[\p{L}\d-]+\s+){0,5}?[\p{L}-]{2,}s)\b/iu.exec(request);
  if(!match)return null;
  // Workflow phases and checkpoints are tracked through Goal progress and
  // milestone evidence, not as separate completed external targets.
  const targetNoun=match.groups.unit.trim().split(/\s+/).at(-1).toLowerCase();
  if(new Set(['stages','steps','turns','milestones','checkpoints','phases','passes','attempts']).has(targetNoun))return null;
  const literal=match.groups.quantity.toLowerCase();
  const count=/^\d+$/.test(literal)?Number(literal):goalNumberWords.get(literal);
  if(!Number.isSafeInteger(count)||count<1)return null;
  // A counted property/field of one designated object is not a request to
  // perform that many independent operations.
  // Scope classification strips qualifiers such as "within". Retain the
  // original trailing relation when deciding whether the count describes
  // parts of a single artifact rather than independent outcomes.
  const tail=objective.trim().slice(match[0].length);
  if(/^\s+(?:in|of|within|with)\s+(?:this|that|one|single)\s+[\p{L}-]+\b/iu.test(tail))return null;
  return count;
}

// Counts model-reported, distinct completed targets; not verified external
// effects. The Goal controller uses this as a conservative lower bound only.
export function reportedGoalOutcomeCount(rows=[],binding){
  const distinct=new Set();
  for(const item of rows){
    if(!item||item.goalId!==binding.goalId||item.scope!==binding.scope||
       !(item.nodeId===binding.nodeId||item.ownerScope)||item.status!=='completed')continue;
    distinct.add(item.target?.urlKey||item.key);
  }
  return distinct.size;
}

export function workItemsForTarget(rows=[],page,binding) {
  if (!page) return [];
  return rows.filter(item=>owned(item,binding) && item.target?.urlKey===page.urlKey && item.target.address===page.address && !actionable(item.status))
    .sort((a,b)=>b.at.localeCompare(a.at)).slice(0,4)
    .map(({key,status,reason,runId,scope})=>({key,status,reason,runId,currentScope:scope===binding.scope}));
}

export function goalWorkSelection(rows=[],binding,branch,preferredKey,earlierStalls=[]) {
  const current = rows.filter(row=>owned(row,binding) && row.scope===binding.scope);
  if (!current.length && !branch) return null;
  const heldTargets = new Map();
  for (const item of current) if (!actionable(item.status) && item.target) {
    const others = heldTargets.get(item.target.urlKey) || [];
    others.push(item); heldTargets.set(item.target.urlKey,others);
  }
  // A ledger-recorded confirmation is advisory. It stays reportable as a prior
  // application, but it never removes an item from the dispatch set: the agent
  // decides a duplicate from the employer site and its own confirmation mail.
  const priorApplications=current.filter(item=>actionable(item.status) && binding.confirmedApplicationItems?.has(item.key));
  const eligible = current.filter(item=>actionable(item.status) &&
    !earlierStalls.some(stall=>stall.urlKey===item.target?.urlKey && !(item.changeEvidence && item.changeAt>stall.at)) &&
    !(heldTargets.get(item.target?.urlKey)||[]).some(other=>
    !(item.operation && other.operation && item.operation!==other.operation) &&
    !(item.changeEvidence && item.changeAt>other.at)));

  // With observed repeated failure, prefer a distinct identified target or a queued independent step over the same active branch.
  const broad = collectionObjective(binding.objective);
  let candidates = broad ? eligible : eligible.filter(row=>namedTarget(row,binding.objective));
  if (branch && !broad) {
    const named = candidates.filter(row=>row.target && row.target.urlKey!==branch.target.urlKey);
    candidates = named.length ? named : eligible.filter(row=>row.target?.urlKey===branch.target.urlKey && row.changeEvidence && row.changeAt>branch.lastAt);
  } else if (branch) {
    candidates = eligible.filter(row=>row.target && row.target.urlKey!==branch.target.urlKey);
    if (!candidates.length) candidates = eligible.filter(row=>!row.target && row.status==='pending');
  }
  // Preserve queue order for untouched alternatives. Resume the most recently updated active item.
  const preferred = candidates.find(row=>row.key===preferredKey);
  const active = candidates.filter(row=>row.status==='active').sort((a,b)=>b.at.localeCompare(a.at))[0];
  const superseded = active && preferred && branch && active.at>branch.lastAt && active.at>preferred.at;
  const next = (superseded ? active : preferred) || active || candidates[0];
  const held = current.filter(row=>!actionable(row.status)).sort((a,b)=>b.at.localeCompare(a.at)).slice(0,4)
    .map(({key,status,reason,runId})=>({key,status,reason,runId}));
  let decision = next ? 'continue-recorded-item' : 'review-remaining-scope';
  if (!next && priorApplications.length && broad) decision='discover-independent-work';
  if (!next && branch) {
    decision = collectionObjective(binding.objective) ? 'discover-independent-work' :
      branch.obstacle?.requiresReconciliation ? 'reconcile-current-target' : 'change-method-on-current-target';
  }
  return {source:'saved-goal-work-selection',authority:'none',decision,
    ...(priorApplications.length?{priorApplications:priorApplications.slice(0,4).map(item=>({key:item.key,source:'confirmed-in-designated-application-history'}))}:{}),
    ...(next ? {nextItem:visibleItem(next)} : {}),availableCount:eligible.length,...(held.length ? {recentDispositions:held} : {})};
}

export function boundWorkAssignment(assignment,binding) {
  return assignment && owned(assignment,binding) && assignment.scope===binding.scope ? assignment : null;
}
export function selectionForAssignment(rows,binding,branch,assignment) {
  const saved = boundWorkAssignment(assignment,binding);
  // Reaching an alternative establishes an attempt; it does not clear the original branch's unchanged obstacle.
  const retained = ['pending','attempted'].includes(saved?.state) ? saved : null;
  const selection = goalWorkSelection(rows,binding,branch || retained?.branch,retained?.itemKey,saved?.earlierStalls);
  if (selection && !branch && saved?.state==='attempted' && saved.decision==='discover-independent-work' && !selection.nextItem)
    selection.decision='continue-alternative-work';
  // A released or superseded assignment can remain stored as a deduplication marker.
  // Project it to the worker only while it still describes the selected work.
  if (!selection || !retained || (saved.itemKey ? selection.nextItem?.key!==saved.itemKey :
      selection.nextItem || ![saved.decision,'continue-alternative-work'].includes(selection.decision))) return selection;
  return {...selection,assignment:{id:saved.id,state:saved.state,decision:saved.decision,
    ...(saved.itemKey ? {itemKey:saved.itemKey} : {}),originalTarget:saved.originalTarget,sourceRunId:saved.branch.lastRunId,
    ...(saved.deviations ? {deviations:saved.deviations} : {}),...(saved.lastObservation ? {lastObservation:saved.lastObservation} : {})}};
}

// A directory can lead to a detail page with a different exact identity. A confirmed stall
// there can retire a stale suggestion, but does not establish arrival at or completion of the assigned item.
function stalledBelowAssignedDirectory(prior,binding,branch,run,feedback) {
  if (prior?.state!=='pending' || prior.decision!=='continue-recorded-item' || !collectionObjective(binding.objective) ||
      run.goalDispatch?.workAssignmentId!==prior.id || feedback?.state!=='unobserved' ||
      branch?.source!=='host-observed-branch-recovery' || branch.lastRunId!==run.id || branch.lastAt<=prior.branch.lastAt ||
      branch.obstacle?.requiresReconciliation || prior.obstacle?.requiresReconciliation) return false;
  const lead = prior.target, observed = branch.target;
  if (!lead?.address || lead.addressIsDisplayOnly || !observed?.address || observed.urlKey===prior.originalTarget.urlKey) return false;
  const prefix = lead.address.endsWith('/') ? lead.address : lead.address+'/';
  return observed.address.length>prefix.length && observed.address.startsWith(prefix);
}

// Keep the automatic assignment until an observed attempt, changed method/state, current-scope item disposition, or user steer releases it.
export function nextWorkAssignment(rows,binding,branch,previous,run,feedback) {
  let prior = boundWorkAssignment(previous,binding);
  if (run.events?.some(event=>event.data?.type==='steer' && event.data.accepted!==false) ||
      (prior && !run.goalDispatch && run.id!==prior.branch.lastRunId)) return null;
  let earlierStalls = prior?.earlierStalls;
  if (stalledBelowAssignedDirectory(prior,binding,branch,run,feedback)) {
    // Both the previous stalled target and the exhausted directory would otherwise immediately
    // win queue priority again. Preserve their dispositions and release them on new target evidence.
    const stalledAt = new Map((earlierStalls || []).map(item=>[item.urlKey,item.at]));
    stalledAt.set(prior.originalTarget.urlKey,prior.branch.lastAt);
    stalledAt.set(prior.target.urlKey,branch.lastAt);
    const recorded = new Set((rows || []).filter(item=>owned(item,binding) && item.scope===binding.scope && actionable(item.status)).map(item=>item.target?.urlKey));
    earlierStalls = [...stalledAt].filter(([urlKey])=>recorded.has(urlKey)).map(([urlKey,at])=>({urlKey,at}));
    prior = {...prior,state:'inapplicable'};
  }
  if (['pending','attempted'].includes(prior?.state)) {
    const choice = goalWorkSelection(rows,binding,branch || prior.branch,prior.itemKey,earlierStalls);
    if (choice?.nextItem?.key!==prior.itemKey) prior = {...prior,state:'inapplicable'};
  }
  if (prior?.state==='pending') {
    if (feedback && run.goalDispatch?.workAssignmentId===prior.id && prior.lastEvaluatedRunId!==run.id) {
      prior = {...prior,lastEvaluatedRunId:run.id};
      if (feedback.state!=='unobserved') prior.lastObservation = {state:feedback.state,runId:run.id,...(feedback.callId?{callId:feedback.callId}:{})};
      if (['attempted','changed'].includes(feedback.state)) prior.state = feedback.state;
      else if (feedback.state==='same-target') prior.deviations++;
    }
    if (prior.state==='pending') return prior;
  }
  if (prior?.state==='attempted' && feedback?.state==='changed' && run.goalDispatch?.workAssignmentId===prior.id) {
    prior = {...prior,state:'changed',lastEvaluatedRunId:run.id,lastObservation:{state:'changed',runId:run.id,...(feedback.callId?{callId:feedback.callId}:{})}};
  }
  if (prior?.state==='attempted' && !branch && (rows || []).some(item=>owned(item,binding) && item.scope===binding.scope &&
      item.target?.urlKey===prior.originalTarget.urlKey && item.changeEvidence && item.changeAt>prior.branch.lastAt)) prior = {...prior,state:'changed'};
  if (!branch && prior?.state==='inapplicable') branch=prior.branch;
  if (!branch || (prior?.state==='changed' && prior.branch.lastRunId===branch.lastRunId)) return prior;
  if (prior?.state==='attempted' && prior.branch.lastRunId===branch.lastRunId &&
      goalWorkSelection(rows,binding,branch,prior.itemKey,earlierStalls)?.nextItem?.key===prior.itemKey) return prior;
  const selected = goalWorkSelection(rows,binding,branch,undefined,earlierStalls);
  const item = selected.nextItem;
  const id = createHash('sha256').update(JSON.stringify([binding.goalId,binding.nodeId,binding.scope,branch.lastRunId,selected.decision,item?.key])).digest('hex');
  return {id,goalId:binding.goalId,nodeId:binding.nodeId,scope:binding.scope,state:'pending',decision:selected.decision,
    branch,originalTarget:branch.target,methods:branch.methods,obstacle:branch.obstacle,stateDigest:branch.stateDigest,
    ...(item?{itemKey:item.key}:{}),...(item?.target?{target:item.target}:{}),...(earlierStalls?.length?{earlierStalls}:{}),deviations:0};
}
