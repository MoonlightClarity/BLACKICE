const pending = new WeakMap();
const error = (message, code, dispatched, cause) => Object.assign(new Error(message, cause ? {cause} : undefined),
  {code, actionDispatched:dispatched, inputDispatched:false});

/** Open the existing native page inside BLACKICE; never focus or launch an OS window. */
/** @param {{driver?: any, host?: any, tab?: any, args?: any, signal?: AbortSignal, timeoutMs?: number, surface?: any, sendToRenderer?: (id: string) => unknown}} [options] */
export function requestBrowserHandoff({driver,host,tab,args,signal,timeoutMs=15000,
  surface=driver?.surface, sendToRenderer=id=>host.webContents.send('relay:browser-handoff',id)} = {}) {
  const unavailable = message => error(message,'BROWSER_HANDOFF_UNAVAILABLE',false);
  if (!driver || !surface || !host || host.isDestroyed?.() || !host.webContents || host.webContents.isDestroyed?.())
    return Promise.reject(unavailable('The BLACKICE Browser workspace is unavailable.'));
  const contents = tab?.window?.webContents;
  if (!contents || tab.pendingURL || !tab.window.liveSurface || tab.window.isDestroyed?.() || contents.isDestroyed?.())
    return Promise.reject(unavailable('Inspect the current live page before handing it to the user.'));
  try { driver.assertInputDocument(tab,args); } catch (cause) {
    return Promise.reject(error(cause.message,cause.code || 'BROWSER_INPUT_DOCUMENT_CHANGED',false,cause));
  }
  if (signal?.aborted) return Promise.reject(Object.assign(error('Browser handoff cancelled.','ABORT_ERR',false),{name:'AbortError'}));
  // Pending handoffs are independent across conversations. A newer request
  // supersedes only that conversation's previous unresolved handoff.
  let scopes = pending.get(driver);
  if (!scopes) { scopes = new Map(); pending.set(driver, scopes); }
  const scope = tab?.owner?.taskId || 'personal';
  scopes.get(scope)?.();
  return new Promise((resolve,reject) => {
    let settled=false,dispatched=false,checking=false,timer;
    const ownerBefore=JSON.stringify(tab.owner || null);
    const cleanup=()=>{
      clearTimeout(timer);driver.removeListener('changed',observe);
      contents.removeListener?.('destroyed',closed);host.removeListener?.('closed',closed);
      signal?.removeEventListener('abort',aborted);
      if(scopes.get(scope)===superseded)scopes.delete(scope);
    };
    const fail=(cause,code)=>{if(settled)return;settled=true;cleanup();
      reject(error(cause?.message || String(cause),code || cause?.code || 'BROWSER_HANDOFF_FAILED',dispatched,cause));};
    const closed=()=>fail(new Error('The page or BLACKICE window closed before handoff completed.'),'BROWSER_HANDOFF_CLOSED');
    const aborted=()=>{const cause=new Error('Browser handoff cancelled.');cause.name='AbortError';fail(cause,'ABORT_ERR');};
    const superseded=()=>fail(new Error('A newer browser handoff replaced this request.'),'BROWSER_HANDOFF_SUPERSEDED');
    const unchanged=()=>{
      if(host.isDestroyed?.() || contents.isDestroyed?.())throw error('The page or BLACKICE window closed.','BROWSER_HANDOFF_CLOSED',dispatched);
      if(driver.tabs?.get(tab.id)!==tab || tab.window?.webContents!==contents || tab.pendingURL)
        throw error('The live page changed during handoff. Inspect its current identity.','BROWSER_INPUT_DOCUMENT_CHANGED',dispatched);
      driver.assertInputDocument(tab,args);
    };
    const attached=()=>{const state=surface.status();return state.attached===true && state.tabId===tab.id;};
    const observe=()=>{
      if(settled || checking)return;
      try{unchanged();if(!attached())return;}catch(cause){fail(cause);return;}
      checking=true;
      Promise.resolve().then(()=>driver.savedStatus()).then(()=>{
        checking=false;if(settled)return;
        try{unchanged();if(!attached())return;}catch(cause){fail(cause);return;}
        settled=true;cleanup();
        resolve({tabId:tab.id,url:driver.tabURL(tab),documentId:args.expectedDocumentId,
          handoff:{status:'attached',surface:'browser-workspace',
            windowVisible:host.isVisible?.()===true && host.isMinimized?.()!==true,
            ownershipRetained:JSON.stringify(tab.owner || null)===ownerBefore,
            returnTo:'Chat workspace',
            message:'The same tab is open in BLACKICE Browser. Return to Chat when finished; the page stays open.'}});
      },cause=>{checking=false;fail(cause);});
    };
    driver.on('changed',observe);contents.once?.('destroyed',closed);host.once?.('closed',closed);
    signal?.addEventListener('abort',aborted,{once:true});scopes.set(scope,superseded);
    timer=setTimeout(()=>fail(new Error('The Browser workspace was requested, but attachment was not confirmed. Inspect the current tab before another handoff.'),'BROWSER_HANDOFF_NOT_CONFIRMED'),timeoutMs);
    try{unchanged();dispatched=true;Promise.resolve(sendToRenderer(tab.id)).catch(cause=>fail(cause));}
    catch(cause){fail(cause);}
  });
}
