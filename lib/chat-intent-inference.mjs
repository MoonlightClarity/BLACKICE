import {inferGoalDeadline} from './goal-deadline.mjs';

const clockTime=/\b(?:until|by|before|through)\s+(?:(?:today|tomorrow|tonight|\d{4}-\d\d-\d\d)\s+(?:at\s+)?)?(?:at\s+)?(?:\d{1,2}(?::\d\d)?\s*(?:a\.?\s*m\.?|p\.?\s*m\.?)\b|noon\b|midnight\b)/i;
const explicitZone=/\b(?:EST|EDT|ET|Eastern(?:\s+Time)?|UTC|GMT|America\/New_York)\b/i;
export function intentInferenceSignals(text) {
 if(typeof text!=='string')return [];
 const signals=[];
 if(clockTime.test(text))signals.push('clock-time');
 if(/\b(?:what i meant|i mean|not what i (?:meant|asked)|intent inference|infer (?:my|the) intent|what do i mean)\b/i.test(text))signals.push('explicit-intent');
 if(/\b(?:pick up where we left off|same as (?:before|last time)|continue (?:that|the previous) (?:run|task|work)|resume (?:the|that) (?:goal|run)|use the usual (?:one|version)|whichever makes sense)\b/i.test(text))signals.push('reference-or-continuation');
 return signals;
}

/** The immutable objective carried by an exactly bound Goal turn is a task-method
 * selection input, not additional permission or a controller mutation. Using
 * the run's admitted snapshot avoids losing owner methods during the short
 * currentRunId/epoch synchronization window. All model and tool admissions
 * remain governed by ConversationGoals.assertProviderAdmission. */
export function boundGoalMethodObjective(run) {
 const binding=run?.goalDispatch, goal=run?.goal, rootId=run?.taskId||run?.id;
 if(!binding||!goal||!rootId||binding.conversationId!==rootId
    || binding.goalId!==goal.id || binding.generation!==goal.generation
    || !Number.isSafeInteger(binding.epoch) || binding.epoch<0
    || typeof goal.objective!=='string'||!goal.objective.trim())return null;
 return goal.objective;
}

// Main-turn guidance for an explicit change of direction, not a topic classifier.
// Keep the input bounded and ignore quoted examples or pasted history.
export function currentRequestText(input, limit = 8000) {
 if(typeof input!=='string')return '';
 let fence=null;
 return input.slice(0,limit).split(/\r?\n/).flatMap(line=>{
  const delimiter=/^\s*(`\x60{2,}|~{3,})/.exec(line)?.[1][0];
  if(delimiter){if(!fence)fence=delimiter;else if(fence===delimiter)fence=null;return [];}
  if(fence||/^\s*>/.test(line))return [];
  return [line.replace(/["“][^"”\n]*["”]/g,' ')];
 }).join('\n');
}
export function wantsIntentInferenceSkill(input) {
 const current=currentRequestText(input);
 return /(?:^|[.!?]\s+|\n)\s*(?:please\s+)?(?:use|load|read)\s+(?:the\s+)?intent inference skill\b/i.test(current)
  || /\b(?:(?:i|we)\s+(?:(?:am|are)\s+(?:trying|looking)|want|need|plan|would like)|(?:i['\u2019]m|we['\u2019]re)\s+(?:trying|looking)|(?:the|my|our)\s+goal\s+is)\s+to\s+(?:get\s+out\s+of|move\s+(?:away\s+from|out\s+of)|transition\s+(?:away\s+from|out\s+of)|stop\s+\w+ing\b|replace\s+(?:our|my|the)\s+(?:workflow|process|approach)\b)(?:\s+\S|[.!?]|$)/i.test(current);
}
// Exact, explicitly requested method names. Do not select from quoted examples,
// model reports, or loose keyword matches against skill bodies. The engine
// resolves these names against the effective catalog for the bound request.
export function explicitMethodTitles(input) {
 // Normalize explicit method selection in an affirmative task, such as
 // "process the invoices using my saved ... skill". Descriptions of a method
 // (e.g. "review the benefits of using ...") do not select it.
 const methodClause=/(?:^|[.!?]\s+|\n)\s*(?:please\s+)?(?:continue|resume|perform|process|complete|finish|run|check|verify|analy[sz]e|prepare|draft|write|create|build|edit|update|review|compare|inspect|find|research|apply|reconcile)\s+([^.!?;\r\n]{1,160}?)\s+using\s+(?=(?:my|our|the)\s+(?:saved|current)\s+)/gi;
 const current=currentRequestText(input,50000).replace(methodClause,(clause,task)=>{
   if (/\b(?:not|never|without|avoid|stop|rather|instead|whether|if|discuss\w*|quot\w*|explain\w*)\b/i.test(task) ||
       /\b(?:of|about|for|against|over|by|before|after|considering)$/.test(task.trim().toLowerCase())) return clause;
   return '\nUse ';
 });
 const names=[];
 const command=/(?:^|[.!?]\s+|\n)\s*(?:please\s+)?(?:read\s+and\s+use|load\s+and\s+use|read|load|use)\s+(?:(?:my|our|the)\s+)?(?:(?:current|saved)\s+)?([^.!?;\r\n]{1,500})/gi;
 for(const match of current.matchAll(command)){
  const parts=match[1].split(/\s+skill(?:\s*\(revision\s+\d+\))?\s*(?:,\s*(?:and\s+)?|\s+and\s+|$)/i);
  // A trailing coordinated reference to the user's constraints does not
  // negate an explicit selection. Keep other incomplete clauses excluded
  // (e.g. editing, critiquing or discussing a named skill).
  const tail=parts.at(-1).trim();
  const constraints=/^(?:the\s+)?(?:(?:existing|current|established|saved|stated|prior)\s+)*(?:(?:user(?:['’]s)?|applicant(?:['’]s)?|my|our)\s+)?(?:constraints|requirements|preferences|instructions)\s*$/i;
  const methodInstructions=/^its\s+(?:(?:existing|current|saved)\s+)?(?:[\p{L}-]+\s+){0,5}instructions$/iu;
  if(parts.length<2||(tail&&!constraints.test(tail)&&!methodInstructions.test(tail)))continue;
  for(const part of parts.slice(0,-1)){
   const title=part.trim().replace(/^(?:the\s+)?(?:current\s+)?/i,'');
   if(title&&title.length<=200&&!names.some(name=>name.toLowerCase()===title.toLowerCase()))names.push(title);
  }
 }
 return names;
}
export function wantsBrowserNavigationSkill(input, { previousTask } = {}) {
 const current=currentRequestText(input);
 if (typeof previousTask==='string' && /^\s*(?:please\s+)?(?:continue|resume|go on|keep going)[.!]?\s*$/i.test(current))
  return wantsBrowserNavigationSkill(previousTask);
 return /(?:^|[.!?]\s+|\n)\s*(?:please\s+)?(?:use|load|read)\s+(?:the\s+)?browser navigation(?: and continuity)? skill\b/i.test(current)
  || /(?:^|[.!?]\s+|\n)\s*(?:(?:can|could|would)\s+you\s+)?(?:please\s+)?(?:open|visit|navigate to|inspect|check|resume|continue|use|search)\s+[^.!?;\r\n]{0,100}?(?:\b(?:browser|website|web page|portal|tab)\b|https?:\/\/)/i.test(current);
}
export function chatIntentContext(run,boundGoal) {
 const signals=intentInferenceSignals(run.input);
 if(!signals.length)return null;
 const epoch=Date.parse(run.createdAt);
 const context={signals,referenceTime:Number.isFinite(epoch)?new Date(epoch).toISOString():null,
  requestKind:boundGoal?'bound-goal':run.retryOf?'retry':run.parentRunId?'current-follow-up':'fresh-request'};
 if(boundGoal){
  context.activeGoalDeadline=boundGoal.deadlineAt||null;
  return context;
 }
 // Use the existing parser as a clock calculation only. This object does not
 // create a Goal, change admission, authorize tools, or move any saved cutoff.
 if(!run.retryOf&&signals.includes('clock-time')&&explicitZone.test(run.input)&&Number.isFinite(epoch)){
  try {
   const parsed=inferGoalDeadline(run.input,epoch);
   if(parsed&&explicitZone.test(parsed.deadlineExpression))context.clockCandidate={instant:parsed.deadlineAt,timeZone:parsed.deadlineTimeZone,expression:parsed.deadlineExpression,
    alreadyElapsed:Date.parse(parsed.deadlineAt)<=epoch};
  } catch(error) {
   if(['GOAL_DEADLINE_AMBIGUOUS','GOAL_DEADLINE_INVALID'].includes(error?.code))context.clockCandidateUnresolved=true;
  }
 }
 return context;
}

