import {currentRequestText} from './chat-intent-inference.mjs';

// Quoted targets are literal identity; normalize only surrounding instruction prose.
const normalizedTask=value=>{
 const input=String(value||'').trim().replace(/^please\s+/i,'').replace(/[.!?]+$/,'');
 const closingQuotes={'"':'"',"'":"'",'“':'”','‘':'’'};
 let normalized='',prose='',literal='',quote=null,escaped=false;
 const flushProse=()=>{normalized+=prose.replace(/’/g,"'").replace(/\s+/g,' ').toLowerCase();prose='';};
 for(let index=0;index<input.length;index++){
  const char=input[index];
  if(quote){
   literal+=char;
   if(escaped)escaped=false;
   else if(char==='\\')escaped=true;
   else if(char===quote){normalized+=literal;literal='';quote=null;}
   continue;
  }
  const closing=closingQuotes[char];
  const apostrophe=(char==="'"||char==='‘')&&/[\p{L}\p{N}_]/u.test(input[index-1]||'');
  if(closing&&!apostrophe){flushProse();literal=char;quote=closing;escaped=false;}
  else prose+=char;
 }
 if(literal)normalized+=literal;
 flushProse();
 return normalized;
};

// Route only a request confined to an explanation through the no-tools path.
// Check requests at clause boundaries so “how to fix it” and “do not fix it”
// remain reports, while an independently requested repair can use its tools.
function requestsOperationalWork(text) {
 const prose=text.replace(/`[^`\n]+`/g,' ');
 const directions=prose.split(/(?:[.!?;](?:\s+|$)|\n+|\s+(?:then|after that)\s+)/i);
 const requestPrefix=/^(?:(?:please|also|first|now|next|instead|actually)\s+)*(?:(?:(?:could|can|would|will)\s+you|i\s+(?:want|need)\s+you\s+to)\s+)?(?:please\s+)?/i;
 const operation=/^(?:resume|continue|retry|rerun|run|search|apply|submit|send|fix|repair|patch|implement|edit|update|correct|write|rebuild|restart|debug|test)\b/i;
 const inspectSource=/^(?:look\s+at|inspect|check|read|examine|open)\s+(?:(?:the|my|our|actual|current|original|saved|existing|relevant|real|underlying)\s+)*(?:source|code|logs?|files?|repo(?:sitory)?|implementation|workspace)\b/i;
 const useTool=/^use\s+(?:(?:the|a|an|existing|current|available|installed|internal)\s+)*(?:tools?|browser|shell|workspace|terminal|debugger)\b/i;
 for(const direction of directions){
  // Coordinated verbs share the first verb's scope in requests such as
  // “do not edit, restart, or rerun” and “explain how to fix and test”.
  let indirect=false;
  for(const clause of direction.split(/,\s*|\s+(?:and|or)\s+/i)){
   const request=clause.trim().replace(requestPrefix,'');
   const prohibition=/^(?:do\s+not|don['’]t|never)\s+(.+)/i.exec(request);
   if(prohibition){
    if(!/^(?:just|merely|only|explain|list|tell|show|report)\b/i.test(prohibition[1]))indirect=true;
    continue;
   }
   if(/\b(?:how|whether)\s+to\b/i.test(request))indirect=true;
   if(indirect||/^\w+\s+(?:nothing|no\b)/i.test(request))continue;
   if(operation.test(request)||inspectSource.test(request)||useTool.test(request))return true;
  }
 }
 return false;
}

/** Only recognize explicit stop/report turns, not constraints on a continuing task. */
export function chatDirectionScope(message,{currentTask}={}) {
 const rawText=String(message||'').trim();
 const text=currentRequestText(rawText,50000).trim();
 if (!text)return null;
 const report=/\b(?:tell me|show me|list|explain|report|what|where|why|asking about|look at)\b/i.test(text);
 const priorFailure=/\b(?:tool (?:failures?|issues?|errors?)|what failed|what went wrong|where (?:it|you) failed|(?:failures?|errors?) (?:in|from) (?:the )?(?:previous|earlier|last|prior)\b)/i.test(text);
 const priorReview=/\b(?:previous|earlier|prior) turns?\b/i.test(text)&&/\bwhere (?:you|it) ran into\b/i.test(text);
 if(report&&(priorFailure||priorReview)&&!requestsOperationalWork(text))return 'diagnose';
 if (/(?:^|[.!?]\s+)(?:please\s+)?stop[.!?]*$/i.test(text))return 'stop';
 const prohibited=/^(?:please\s+)?(?:do not|don['’]t)\s+([\s\S]+?)\s*$/i.exec(rawText)?.[1];
 const objective=normalizedTask(currentTask);
 if(prohibited&&objective&&normalizedTask(prohibited)===objective)return 'stop';
 return null;
}

/** A bare continuation inherits the immediately preceding response-only scope. */
export function isBareChatContinuation(message) {
 return /^(?:please\s+)?(?:continue|contniue|go on|keep going|resume)[.!?]*$/i.test(String(message||'').trim());
}
