import {createHash} from 'node:crypto';
import {browserDiscoveryItems} from './browser-discovery-items.mjs';
import {browserObservedLinks, privateLinkText} from './browser-observed-links.mjs';
import {browserFormFields} from './task-external-context.mjs';

const RESULT_BYTES = 48 * 1024;
const TEXT_CHUNK = 2400;
const moreLink = /^(?:next(?: page)?|previous(?: page)?|prev|show more|load more|view more|more results|older|newer|[‹›«»←→]|\d+)$/iu;
const bytes = value => Buffer.byteLength(JSON.stringify(value));
const response = (data, success = true) => ({
  success, ...(!success && data.code ? {code:data.code} : {}),
  contentItems:[{type:'inputText',text:JSON.stringify(data)}],
});

function nativePage(result) {
  const item = result?.contentItems?.find(entry => entry.type === 'inputText');
  if (typeof item?.text !== 'string') return null;
  try { return JSON.parse(item.text); } catch { return null; }
}

function recordInventory(page) {
  const frames = page.frames.filter(frame => frame && Array.isArray(frame.elements) && !frame.error &&
    !frame.protectedContent && frame.observation !== 'not-rendered' && frame.embeddingVisibility?.state !== 'hidden');
  const visible = {...page, frames};
  const records = [];
  const issues = [];
  if (page.frameCoverage) issues.push({frameCoverage:page.frameCoverage});
  for (const issue of page.frameErrors || []) {
    const message = String(issue.error || 'Frame unavailable');
    issues.push({frame:issue.frame,error:message.slice(0,500),
      ...(message.length > 500 ? {omittedErrorChars:message.length - 500} : {})});
  }
  for (const frame of page.frames) {
    if (!frames.includes(frame)) issues.push({frame:frame?.frame,observation:frame?.observation || 'unavailable'});
  }
  for (const frame of frames) {
    if (frame.truncated || frame.structure?.truncated || frame.textPage?.nextAfter != null ||
        frame.textPage?.unavailable || frame.observation === 'unknown') {
      issues.push({frame:frame.frame,
        ...(frame.truncated ? {nativeCaptureLimited:true} : {}),
        ...(frame.structure?.truncated ? {structureLimited:true,reasons:frame.structure.reasons} : {}),
        ...(frame.observation === 'unknown' ? {observation:'unknown'} : {}),
        ...(frame.textPage ? {textPage:frame.textPage} : {})});
    }
    records.push({kind:'frame',frame:frame.frame,url:frame.url,title:frame.title});
  }

  const elements = new Map(frames.map(frame => [frame.frame,new Map(frame.elements.map(el => [el.ref,el]))]));
  const fieldRows = browserFormFields(visible);
  if (!fieldRows) issues.push({formInventory:'unavailable or ambiguous native field identities'});
  for (const {frame,field} of fieldRows || []) {
    const el = elements.get(frame).get(field.ref);
    if (field.hidden && !field.uploadOnly || ['submit','reset','button'].includes(field.type)) continue;
    const row = {kind:'field',frame,...field};
    if (el.fieldContext && !field.name) row.fieldContext = el.fieldContext;
    records.push(row);
    if (field.tag !== 'select' || !Array.isArray(el.options)) continue;
    // Native capture retains at most 80 options. Exactly 80 does not prove
    // that the original select had only 80.
    if (el.options.length >= 80) issues.push({frame,ref:field.ref,capturedOptions:el.options.length,optionLimitReached:true});
    const options = el.options.map(({label,value}) => ({label,value}));
    if (bytes(options) < 6000) row.options = options;
    else for (const [index,option] of options.entries())
      records.push({kind:'option',frame,fieldRef:field.ref,index,...option});
  }

  for (const frame of frames) {
    for (const el of frame.elements) {
      if (!el.ref || el.hidden || el.type === 'hidden') continue;
      const pagination = moreLink.test((el.name || '').trim());
      const button = el.role === 'button' || el.tag === 'button' ||
        el.tag === 'input' && ['submit','image','reset','button'].includes(el.type);
      if (!button && !(el.tag === 'a' && pagination)) continue;
      records.push({kind:'control',frame:frame.frame,ref:el.ref,name:el.name,tag:el.tag,type:el.type,
        ...(el.disabled ? {disabled:true} : {}),...(pagination ? {pagination:true} : {}),
        ...(el.formId ? {formId:el.formId} : {}),...(el.hasFormOwner ? {hasFormOwner:true} : {}),
        ...((el.type === 'submit' || el.tag === 'input' && el.type === 'image') &&
          (el.formId || el.hasFormOwner) && !el.disabled ? {submitRef:el.ref} : {})});
    }
  }

  const links = browserObservedLinks(visible);
  const byUrl = new Map(links.map(link => [link.href,link]));
  const represented = new Set();
  // Capture already bounds nodes and controls. Page the projection below, after
  // computing the inventory, so a small preview never becomes the source.
  const discovery = browserDiscoveryItems(visible, {limit:2000,maxBytes:4*1024*1024,includeEmpty:true});
  if (discovery?.omittedItems) issues.push({discoveryItemsNotIndexed:discovery.omittedItems});
  for (const item of discovery?.items || []) {
    if (privateLinkText.test(item.title)) continue;
    const {href, ...observed} = item;
    const link = byUrl.get(href);
    if (link) represented.add(href);
    records.push({kind:'listing',...observed,...(link ? {href,description:link.description} : {})});
  }
  for (const link of links) {
    if (represented.has(link.href)) continue;
    const el = frames.find(frame => frame.frame === link.frame)?.elements.find(candidate =>
      candidate.href === link.href && candidate.name === link.label && !candidate.disabled && !candidate.hidden);
    records.push({kind:'destination',frame:link.frame,name:link.label,href:link.href,description:link.description,ref:el?.ref});
  }
  for (const frame of frames) {
    const text = typeof frame.text === 'string' ? frame.text : '';
    for (let offset=0; offset<text.length;) {
      let end = Math.min(text.length,offset + TEXT_CHUNK);
      if (end < text.length && /[\uD800-\uDBFF]/.test(text[end-1])) end--;
      records.push({kind:'text',frame:frame.frame,offset,text:text.slice(offset,end)});
      offset=end;
    }
  }
  return {records,issues};
}

export async function inspectBrowserPage(args, {browserCall,signal}) {
  const {tabId,url,expectedDocumentId,expectedUrl,inspectionRevision,start=0} = args;
  if ((!tabId && !url) || !Number.isSafeInteger(start) || start < 0 ||
      Boolean(expectedDocumentId) !== Boolean(expectedUrl) ||
      start > 0 && (!tabId || !expectedDocumentId || !inspectionRevision)) {
    return response({code:'BROWSER_VALIDATION',error:'Select a tab or exact URL. To continue, copy the complete returned cursor.'},false);
  }
  const call = async input => {
    signal?.throwIfAborted();
    return browserCall({browser:'relay',...input},{signal});
  };
  // URL-bound inspection checks both identity and ownership in the native
  // browser. Never open another tab for a changed identity or ambiguous match.
  const selector = {...(tabId ? {tabId} : {}),...(url || expectedUrl ? {url:url || expectedUrl} : {}),
    ...(expectedDocumentId ? {expectedDocumentId,expectedUrl} : {})};
  let shouldOpen = false;
  if (!tabId && url && !expectedDocumentId && !start) {
    const tabs = await call({action:'tabs'});
    if (!tabs?.success) return tabs;
    const owned = nativePage(tabs);
    if (!Array.isArray(owned?.tabs) || owned.externalContext || owned.truncated)
      return response({code:'BROWSER_INSPECTION_UNAVAILABLE',error:'No complete owned tab inventory was returned.'},false);
    shouldOpen = !owned.tabs.some(tab => tab.url === url);
  }
  let result, page, openedTabId;
  if (shouldOpen) {
    result = await call({action:'open',url});
    page = nativePage(result);
    if (result?.success && page?.tabId) {
      openedTabId=page.tabId;
      // Inspect the settled structure using the newly returned tab. Opening
      // is never repeated, including when the inspection fails.
      if (!page.protectedContent && !page.pendingInteraction && !page.navigationUnsettled && !page.navigationError &&
          !page.externalHandoff && page.url && page.documentId) {
        result = await call({action:'snapshot',view:'structure',tabId:page.tabId,url:page.url,
          expectedUrl:page.url,expectedDocumentId:page.documentId});
        page=nativePage(result);
      }
    }
  }
  else {
    result = await call({action:'snapshot',view:'structure',...selector});
    page = nativePage(result);
  }
  if (!result?.success || !page || page.error || page.code || page.success === false) {
    if (openedTabId) return response({code:result?.code || page?.code || 'BROWSER_INSPECTION_FAILED',
      error:page?.error || 'The opened tab could not be inspected.',openedTabId,recovery:page?.recovery,
      nextCall:{action:'inspect',tabId:openedTabId}},false);
    return result?.success === false ? result : response({code:'BROWSER_INSPECTION_FAILED',error:'Native page observation unavailable.'},false);
  }
  const identity = {tabId:page.tabId,url:page.url,documentId:page.documentId,observationReceipt:page.observationReceipt};
  if ((tabId && page.tabId !== tabId) || (expectedDocumentId && (page.documentId !== expectedDocumentId || page.url !== expectedUrl)))
    return response({code:'BROWSER_READ_TARGET_CHANGED',error:'The observed page identity changed.'},false);
  if (!page.documentId || !page.tabId || !page.url || !Array.isArray(page.frames) || !page.frames.length ||
      page.protectedContent || page.pendingInteraction || page.navigationUnsettled || page.navigationError || page.externalHandoff || page.externalContext) {
    return response({...identity,code:'BROWSER_INSPECTION_UNAVAILABLE',openedTabId,
      protectedContent:page.protectedContent,pendingInteraction:page.pendingInteraction,navigationUnsettled:page.navigationUnsettled,
      navigationError:page.navigationError,externalHandoff:page.externalHandoff,frameErrors:page.frameErrors,
      error:'The browser did not return a settled, inspectable page.'},false);
  }
  const {records,issues} = recordInventory(page);
  // Keep the coverage header bounded even if many fields hit native capture
  // limits. Remaining issues use the same resumable inventory as other rows.
  const inlineIssues = issues.slice(0,8);
  for (const issue of issues.slice(8)) records.push({kind:'coverage',...issue});
  const revision = createHash('sha256').update(JSON.stringify([page.tabId,page.documentId,records,issues])).digest('hex');
  if (inspectionRevision && revision !== inspectionRevision)
    return response({...identity,code:'BROWSER_INSPECTION_CHANGED',error:'The observed contents changed while paging. Read the current inventory from its beginning.',
      nextCall:{action:'inspect',tabId:page.tabId}},false);
  if (start > records.length) return response({code:'BROWSER_VALIDATION',error:'Inspection offset exceeds observed records.'},false);
  const title = typeof page.title === 'string' ? page.title : '';
  const view = {...identity,title:title.slice(0,500),openedTabId,inspectionRevision:revision,records:[],
    coverage:{scope:'rendered contents of the current page',start,totalRecords:records.length,omittedAfter:records.length-start,
      sourceIssues:inlineIssues,totalSourceIssues:issues.length,
      ...(title.length > 500 ? {omittedTitleChars:title.length-500} : {}),
      ...(issues.some(issue=>issue.nativeCaptureLimited || issue.textPage) ? {sourceContinuation:{tool:'relay_browser',
        arguments:{action:'read',tabId:page.tabId,expectedUrl:page.url,expectedDocumentId:page.documentId,after:0},
        scope:'Main rendered text. For a virtualized region, scroll that region and inspect again.'}} : {})},nextCall:{action:'inspect',tabId:page.tabId,expectedDocumentId:page.documentId,
        expectedUrl:page.url,inspectionRevision:revision,start:records.length}};
  let remaining = RESULT_BYTES - bytes(view) - 32;
  for (let i=start; i<records.length; i++) {
    const size = bytes(records[i]) + 1;
    if (size > remaining) break;
    remaining -= size;
    view.records.push(records[i]);
  }
  if (start < records.length && !view.records.length) {
    return response({...identity,code:'BROWSER_INSPECTION_RECORD_TOO_LARGE',
      error:'This record exceeds the inspection budget. Use a native read or snapshot filtered to the desired control or text.',
      recordIndex:start,totalRecords:records.length},false);
  }
  const end = start + view.records.length;
  view.coverage.omittedAfter = records.length - end;
  if (end < records.length) view.nextCall.start = end;
  else delete view.nextCall;
  return response(view);
}
