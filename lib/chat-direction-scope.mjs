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

/** Only recognize explicit stop/report turns, not constraints on a continuing task. */
export function chatDirectionScope(message,{currentTask}={}) {
 const rawText=String(message||'').trim();
 const text=currentRequestText(rawText,50000).trim();
 if (!text || /\b(?:then|after that)\b[^.!?]*\b(?:resume|continue|retry|search|apply|submit|send|run|fix)\b/i.test(text))return null;
 const report=/\b(?:tell me|show me|list|explain|report|what|where|why|asking about|look at)\b/i.test(text);
 const priorFailure=/\b(?:tool (?:failures?|issues?|errors?)|what failed|what went wrong|where (?:it|you) failed|(?:failures?|errors?) (?:in|from) (?:the )?(?:previous|earlier|last|prior)\b)/i.test(text);
 const priorReview=/\b(?:previous|earlier|prior) turns?\b/i.test(text)&&/\bwhere (?:you|it) ran into\b/i.test(text);
 if(report&&(priorFailure||priorReview) && !/\b(?:and|also)\s+(?:resume|continue|retry|apply|submit|send|run|fix)\b/i.test(text))return 'diagnose';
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
