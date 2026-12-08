const fail=(code,message)=>Object.assign(new Error(message),{code});
const retryable=new Set([
  'BROWSER_CLI_UNREACHABLE','BROWSER_CLI_SESSION',
  'BROWSER_CLI_RUNTIME','BROWSER_CLI_RESPONSE'
]);

/** Retries exclusively read-only, exact QA Goal/run GETs when the model makes
 * the local HTTP server transiently unresponsive. The process/window owner is
 * rechecked before every attempt; a failed HTTP observation never causes an
 * application launch or another simulated employer submission. */
export async function readQaEndpoint({
 route,request,reconnect,assertExclusiveQa,record=async()=>{},
 maxAttempts=8,delay=ms=>new Promise(resolve=>setTimeout(resolve,ms)),
 backoffMs=1500
}={}){
 if(typeof route!=='string'||!/^\/api\/(?:conversations\/[A-Za-z0-9_-]+\/goal|runs\/[A-Za-z0-9_-]+)$/.test(route))
  throw fail('QA_READ_NOT_ALLOWED','Only read-only Goal and run-result endpoints may be retried.');
 if(typeof request!=='function'||typeof reconnect!=='function'||typeof assertExclusiveQa!=='function'||
   typeof record!=='function'||typeof delay!=='function'||
   !Number.isInteger(maxAttempts)||maxAttempts<1||maxAttempts>12||
   !Number.isFinite(backoffMs)||backoffMs<1||backoffMs>15000)
  throw fail('QA_READ_INVALID','Read-only QA retries require bounded attempts and exact native identity observations.');
 let current=request,errors=0;
 for(let attempt=1;attempt<=maxAttempts;attempt++){
  await assertExclusiveQa({requireSession:false});
  try{
   if(!current)current=await reconnect();
   // A single route argument requests GET. Do not send a POST or request body.
   return await current(route);
  }catch(error){
   if(!retryable.has(error.code))throw error;
   errors++;
   await record({event:'qa_read_retry',attempt,code:error.code,route});
   if(attempt===maxAttempts)throw fail('QA_READ_RETRIES_EXHAUSTED','The QA local service did not recover after '+errors+' read-only attempts.');
   current=null;
   await delay(backoffMs);
  }
 }
 throw fail('QA_READ_RETRIES_EXHAUSTED','QA did not return a usable read-only response.');
}
