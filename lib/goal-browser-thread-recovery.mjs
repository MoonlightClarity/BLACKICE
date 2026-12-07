import {createHash} from 'node:crypto';
import {agentTabs,ownsTab} from './browser-tab-selection.mjs';
import {browserFormDocumentBinding} from './goal-recovery-policy.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const id = value => typeof value === 'string' && value.length > 0 && value.length <= 200 && !/[\u0000-\u001f\u007f]/.test(value);
const webUrl = value => {
  if (typeof value !== 'string' || value.length > 20000) return false;
  try { const u=new URL(value); return ['http:','https:'].includes(u.protocol) && !u.username && !u.password; }
  catch { return false; }
};

// Capture only the native first error envelope, together with its independent
// outcome flags. Caller arguments describe a requested target, never ownership.
export function browserThreadRecoveryReceipt(call,args,result,outcome,nodeId,priorPage) {
  if (call.namespace || call.name!=='relay_browser' || (args?.browser!==undefined && args.browser!=='relay') ||
      outcome?.kind!=='recoverable_no_dispatch' || outcome.actionDispatched!==false ||
      result?.success!==false || result.actionDispatched!==false || outcome.code!==result.code ||
      !['BROWSER_TAB_NOT_FOUND','BROWSER_REOBSERVE_REQUIRED'].includes(result.code)) return null;
  const block=result.contentItems?.[0];
  if (block?.type!=='inputText' || typeof block.text!=='string' || block.text.length>64000) return null;
  let error;try{error=JSON.parse(block.text);}catch{return null;}
  if (error?.code!==result.code || error.actionDispatched!==false || error.inputDispatched===true || result.inputDispatched===true) return null;
  const next=error.recovery?.nextCall;
  if (next?.browser!=='relay') return null;
  if (result.code==='BROWSER_TAB_NOT_FOUND') {
    const url=args.url??args.expectedUrl;
    const read=['read','snapshot'].includes(args.action);
    const refusedInput=['click','fill','select','type','press','upload','scroll','hover'].includes(args.action) && id(args.tabId) && result.inputDispatched===false &&
      error.inputDispatched===false && outcome.inputDispatched===false;
    if ((!read && !refusedInput) || (!id(args.tabId) && !webUrl(args.url)) ||
        (args.expectedDocumentId!==undefined && !id(args.expectedDocumentId)) ||
        (args.url!==undefined && args.expectedUrl!==undefined && args.url!==args.expectedUrl) ||
        error.recovery.replayOriginal!==false) return null;
    const inventory=next.action==='tabs' && Object.keys(next).every(k=>['action','browser'].includes(k));
    const exactRead=read && next.action==='snapshot' && webUrl(url) && next.url===url &&
      next.expectedDocumentId===args.expectedDocumentId &&
      Object.keys(next).every(k=>['action','browser','url','expectedDocumentId'].includes(k));
    if(!inventory && !exactRead)return null;
    return {nodeId,action:'tabs',...(id(args.tabId)?{failedTabId:args.tabId}:{}),
      ...(read && webUrl(url)?{urlKey:digest(url)}:{}),...(read && args.expectedDocumentId?{expectedDocumentId:args.expectedDocumentId}:{})};
  }
  if (!['click','fill','select','type','press','upload','scroll','hover'].includes(args.action) ||
      !id(args.tabId) || next.action!=='snapshot' || next.tabId!==args.tabId ||
      Object.keys(next).some(k=>!['action','browser','tabId'].includes(k)) ||
      result.inputDispatched!==false || error.inputDispatched!==false || outcome.inputDispatched!==false ||
      (result.receiptState!==undefined && result.receiptState!==error.receiptState) ||
      !['missing-after-observation','superseded-or-invalid','new-observation-needed'].includes(error.receiptState)) return null;
  const requested=browserFormDocumentBinding(args.tabId,args.expectedUrl,args.expectedDocumentId);
  if (priorPage?.nativeBinding && (args.expectedUrl!==undefined && args.expectedUrl!==priorPage.url ||
      args.expectedDocumentId!==undefined && args.expectedDocumentId!==priorPage.documentId))return null;
  const binding=priorPage?.nativeBinding || requested;
  return binding ? {nodeId,action:'snapshot',tabId:args.tabId,binding} : null;
}

export function currentBrowserThreadRecovery(run,nodeId,goals,last) {
  const saved=last?.browserThreadRecovery;
  if (!saved || saved.nodeId!==nodeId || last.tool!=='relay_browser' || last.success!==false ||
      last.kind!=='recoverable_no_dispatch' || last.actionDispatched!==false ||
      run.goal?.automatic!==true || run.goal.completionMode!=='objective' || !run.goalDispatch) return null;
  const owner={taskId:run.taskId||run.id,nodeId};
  let tabs;
  try {
    const state=goals.engine.browser.status();
    if(state.acceptingActions===false)return null;
    tabs=agentTabs(state).filter(t=>ownsTab(t,owner) && t.purpose!=='chat-mode' && !t.protectedContent &&
      !t.loading && !t.crashed && !t.suspended && !t.dormant && !t.pendingInteraction && !t.navigationUnsettled &&
      !t.interactionSettling && !t.externalHandoff && id(t.tabId) && id(t.documentId) && webUrl(t.url));
  } catch { return null; }
  if (!tabs.length) return null;
  const binding = tab => browserFormDocumentBinding(tab.tabId,tab.url,tab.documentId);
  if (saved.action==='snapshot' && (last.code!=='BROWSER_REOBSERVE_REQUIRED' || last.inputDispatched!==false))return null;
  if (saved.action==='tabs' && last.code!=='BROWSER_TAB_NOT_FOUND') return null;
  const matches = saved.action==='snapshot' ? tabs.filter(t=>t.tabId===saved.tabId && binding(t)===saved.binding)
    : saved.urlKey ? tabs.filter(t=>digest(t.url)===saved.urlKey) : [];
  if (matches.length===1 && (!saved.expectedDocumentId || saved.expectedDocumentId===matches[0].documentId)) {
    const tab=matches[0],document=binding(tab);
    if(!goals.formReviewCurrent(run,{tabId:tab.tabId,binding:document}))return null;
    const url=new URL(tab.url);
    const selector=saved.urlKey && !url.search && !url.hash ? {url:tab.url} : {tabId:tab.tabId};
    return {key:digest([last.code,document]),nextCall:{action:'snapshot',browser:'relay',...selector,expectedDocumentId:tab.documentId}};
  }
  if(saved.action!=='tabs')return null;
  const outstanding=goals.conversations?.states?.[owner.taskId]?.goalUnresolvedEffects||[];
  if(outstanding.some(r=>r.tool==='relay_browser' && !['occurred','not_occurred'].includes(r.resolution?.outcome) &&
      typeof r.target==='string' && (r.target===saved.failedTabId || (saved.urlKey && digest(r.target)===saved.urlKey))))return null;
  // Changed punctuation or another shortened handle does not entitle the same
  // unchanged owned inventory to more retries. Never select a partial-ID match.
  return {key:digest([last.code,saved.urlKey||null,tabs.map(binding).sort()]),nextCall:{action:'tabs',browser:'relay'}};
}
