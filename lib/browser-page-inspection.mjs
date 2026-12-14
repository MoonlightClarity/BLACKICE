import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {browserDiscoveryItems} from './browser-discovery-items.mjs';
import {browserObservedLinks, browserUniqueLinkTargets, privateLinkText} from './browser-observed-links.mjs';
import {browserFormFields} from './task-external-context.mjs';
import {browserFormFieldAnswerKinds, isObservedFormSubmitControl} from './browser-form-execution.mjs';
import {observedFormQuestions} from './browser-form-question.mjs';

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

const readinessBudgetMs = 8000;
const loadingResource = /^(?:loading|fetching|retrieving|preparing)\s+(?:(?:the|your)\s+)?(?:application(?:\s+form)?|form|job(?:\s+(?:listings?|openings?|postings?))?s?|listings?|results|positions|openings)(?:\s*[,;:-]\s*please wait)?[.!…\s]*$/iu;
const loadingPage = /^(?:loading(?:\s+(?:page|content|data))?|please wait(?:\s+while (?:the |this )?page loads)?)[.!…\s]*$/iu;

function usablePage(page) {
  return page?.documentId && page.tabId && page.url && Array.isArray(page.frames) && page.frames.length &&
    !page.protectedContent && !page.pendingInteraction && !page.navigationUnsettled && !page.navigationError &&
    !page.externalHandoff && !page.externalContext;
}
function visibleFrame(frame) {
  return frame && Array.isArray(frame.elements) && !frame.error && !frame.protectedContent &&
    frame.observation !== 'not-rendered' && frame.embeddingVisibility?.state !== 'hidden';
}
function hasField(frame) {
  return frame.elements.some(el => (!el.hidden || el.uploadOnly) && !el.disabled &&
    (['textarea','select'].includes(el.tag) || el.tag === 'input' && !['hidden','submit','reset','button','image','search'].includes(el.type) ||
     ['textbox','combobox','radio','checkbox','switch'].includes(el.role)));
}
function loadingFrames(page) {
  return page.frames.flatMap((frame,index) => {
    if (!visibleFrame(frame) || typeof frame.text !== 'string') return [];
    const lines = frame.text.split(/[\r\n]+/).map(line => line.trim()).filter(Boolean);
    const marker = lines.find(line => loadingResource.test(line));
    if (marker) {
      if (hasField(frame)) return [];
      // A listing page may already be usable while its recommendation widget loads.
      if (!/form|application/i.test(marker) && lines.length > 1 &&
          frame.elements.some(el => el.tag === 'a' && el.href && !el.hidden && !el.disabled)) return [];
      return [{frame:frame.frame,marker}];
    }
    if (index === 0 && lines.length === 1 && loadingPage.test(lines[0]) && !hasField(frame) &&
        !frame.elements.some(el => ['a','button'].includes(el.tag) && !el.hidden && !el.disabled)) {
      return [{frame:frame.frame,marker:lines[0]}];
    }
    return [];
  });
}

async function awaitRenderedPage(page, loading, browserCall, signal, {freshOpen=false,recoveries=[]}={}) {
  const {tabId} = page;
  let {url,documentId} = page;
  const nextCall = {action:'inspect',tabId};
  const timeout = AbortSignal.timeout(readinessBudgetMs);
  const active = signal ? AbortSignal.any([timeout,signal]) : timeout;
  let attempts = 0;
  const expired = () => response({tabId,url,documentId,code:'BROWSER_PAGE_STILL_LOADING',
    error:'The page was still loading at the end of the bounded inspection.',readiness:{state:'loading',attempts,loading},nextCall},false);
  // As with native empty-navigation recovery, observe the original page with
  // increasing intervals. Only an explicit loading signal enters this wait.
  try {
    for (const waitMs of [150,350,600,1000,1500,2000,1800,500]) {
      await delay(waitMs,undefined,{signal:active});
      attempts++;
      let raw = await browserCall({action:'snapshot',view:'structure',browser:'relay',tabId,url,
        expectedUrl:url,expectedDocumentId:documentId},{signal:active});
      active.throwIfAborted();
      if(freshOpen&&raw?.success===false&&raw.code==='BROWSER_READ_TARGET_CHANGED'&&!recoveries.length){
        // The caller requested an initial observation, not the old document.
        // Observe the one tab we opened; never navigate or repeat open.
        recoveries.push({code:raw.code,stage:'hydration',previousDocumentId:documentId,previousUrl:url});
        raw=await browserCall({action:'snapshot',view:'structure',browser:'relay',tabId},{signal:active});
        active.throwIfAborted();
        const replacement=nativePage(raw);
        if(raw?.success===true&&usablePage(replacement)&&replacement.tabId===tabId){
          url=replacement.url;documentId=replacement.documentId;
        }
      }
      const observed = nativePage(raw);
      if (!raw?.success || !observed || observed.error || observed.code || observed.success === false) {
        if (raw?.success === false) return {failure:{...raw,contentItems:[...(Array.isArray(raw.contentItems) ? raw.contentItems : []),
          {type:'inputText',text:JSON.stringify({nextCall})}]}};
        return {failure:response({code:'BROWSER_INSPECTION_FAILED',error:'Native page observation unavailable.',nextCall},false)};
      }
      if (observed.tabId !== tabId || observed.url !== url || observed.documentId !== documentId)
        return {failure:response({code:'BROWSER_READ_TARGET_CHANGED',error:'The loading page changed identity.',nextCall},false)};
      if (!usablePage(observed)) return {page:observed};
      const remaining = loadingFrames(observed);
      if (remaining.length) { loading = remaining; continue; }
      // Hydration sometimes removes the loading text one render before placing
      // the fields. Avoid exposing that intermediate blank frame as a ready page.
      if (loading.some(waiting => observed.frames.some(frame => frame.frame === waiting.frame &&
          visibleFrame(frame) && !frame.text?.trim() && !hasField(frame)))) continue;
      return {page:observed};
    }
    return {failure:expired()};
  } catch (error) {
    signal?.throwIfAborted();
    if (timeout.aborted) return {failure:expired()};
    throw error;
  }
}

function isSearchOrListingFilterField(row) {
  if (row.type === 'search' || row.role === 'searchbox') return true;
  if (row.required === true) return false;
  const label = String(row.name || '').trim();
  if (/^(?:search|job title or keyword|keywords?|filter(?:s| by)?)\b/i.test(label)) return true;
  if (['select', 'input'].includes(row.tag) && ['Department', 'Office', 'Location', 'Employment', 'Employment Type', 'Workplace Type', 'Team'].includes(label)) {
    return true;
  }
  return false;
}
function isInteractiveFormField(row) {
  return row.kind === 'field' && Boolean(row.answerKinds?.length) && !row.disabled && !row.readOnly && !isSearchOrListingFilterField(row);
}

// Would closing lose a form someone means to fill in? A search box and its dropdowns carry no
// label and require nothing: they query the page, and its address reopens them.
function isFormToKeep(row) {
  return isInteractiveFormField(row) && !(row.required !== true && !String(row.name || '').trim() &&
    (row.tag === 'select' || row.type === 'text'));
}

function recordInventory(page, { temporary = false } = {}) {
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
  const questions = new Map(frames.map(frame => [frame.frame,observedFormQuestions(frame)]));
  const fieldRows = browserFormFields(visible);
  if (!fieldRows) issues.push({formInventory:'unavailable or ambiguous native field identities'});
  for (const {frame,field} of fieldRows || []) {
    const el = elements.get(frame).get(field.ref);
    const answerKinds = browserFormFieldAnswerKinds(el);
    if (field.hidden && !field.uploadOnly || !answerKinds.length && ['submit','reset','button'].includes(field.type)) continue;
    const question = questions.get(frame)?.get(el.ref);
    const row = {kind:'field',frame,...field,answerKinds,
      ...(question && question.question !== el.name ? {questionContext:question} : {})};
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

  const controls = [];
  for (const frame of frames) {
    for (const el of frame.elements) {
      if (!el.ref || el.hidden || el.type === 'hidden') continue;
      const pagination = moreLink.test((el.name || '').trim());
      const button = (el.role === 'button' || el.tag === 'button' ||
        el.tag === 'input' && ['submit','image','reset','button'].includes(el.type)) && !browserFormFieldAnswerKinds(el).length;
      if (!button && !(el.tag === 'a' && pagination)) continue;
      const question = questions.get(frame.frame)?.get(el.ref);
      controls.push({kind:'control',frame:frame.frame,ref:el.ref,name:el.name,tag:el.tag,type:el.type,
        ...(question ? {questionContext:question} : {}),
        ...(button && !el.disabled && !((el.type === 'submit' || el.type === 'image') && (el.formId || el.hasFormOwner))
          ? {browserAction:'click'} : {}),
        ...(el.disabled ? {disabled:true} : {}),...(pagination ? {pagination:true} : {}),
        ...(el.formId ? {formId:el.formId} : {}),...(el.hasFormOwner ? {hasFormOwner:true} : {}),
        ...(isObservedFormSubmitControl(el) ? {submitRef:el.ref} : {})});
    }
  }

  const links = browserObservedLinks(visible);
  const byUrl = new Map(links.map(link => [link.href,link]));
  const represented = new Set();
  // Capture already bounds nodes and controls. Page the projection below, after
  // computing the inventory, so a small preview never becomes the source.
  const discovery = browserDiscoveryItems(visible, {limit:2000,maxBytes:4*1024*1024,includeEmpty:true});
  if (discovery?.omittedItems) issues.push({discoveryItemsNotIndexed:discovery.omittedItems});
  const listingRecords = [];
  for (const item of discovery?.items || []) {
    if (privateLinkText.test(item.title)) continue;
    const {href, ...observed} = item;
    const link = byUrl.get(href);
    if (link) represented.add(href);
    listingRecords.push({kind:'listing',...observed,...(link ? {href,description:link.description} : {})});
  }
  const destinationRecords = [];
  for (const link of links) {
    if (represented.has(link.href)) continue;
    const el = frames.find(frame => frame.frame === link.frame)?.elements.find(candidate =>
      candidate.href === link.href && candidate.name === link.label && !candidate.disabled && !candidate.hidden);
    destinationRecords.push({kind:'destination',frame:link.frame,name:link.label,href:link.href,description:link.description,ref:el?.ref});
  }
  const textRecords = [];
  for (const frame of frames) {
    const text = typeof frame.text === 'string' ? frame.text : '';
    for (let offset=0; offset<text.length;) {
      let end = Math.min(text.length,offset + TEXT_CHUNK);
      if (end < text.length && /[\uD800-\uDBFF]/.test(text[end-1])) end--;
      textRecords.push({kind:'text',frame:frame.frame,offset,text:text.slice(offset,end)});
      offset=end;
    }
  }

  // On dense listing/discovery pages with many card-action buttons (Save, Hide,
  // Apply, etc.), emitting all controls first can crowd out job card text and
  // destinations past the 48 KB page budget. Keep form/filter/pagination and
  // unique controls up front, surface listings/text/destinations first, and put
  // repetitive card buttons at the tail (or omit them for temporary reads).
  const hasInteractiveForm = records.some(isInteractiveFormField);
  const heavyButtonDirectory = controls.length > 35 && (listingRecords.length > 0 || destinationRecords.length >= 10);
  if (heavyButtonDirectory) {
    const nameCounts = new Map();
    for (const row of controls) {
      const key = String(row.name || '').trim().toLowerCase();
      nameCounts.set(key, (nameCounts.get(key) || 0) + 1);
    }
    const primaryControls = [];
    const deferredControls = [];
    for (const row of controls) {
      const key = String(row.name || '').trim().toLowerCase();
      const essential = Boolean(row.submitRef || row.questionContext || row.pagination);
      const uniqueFilter = !row.disabled && (nameCounts.get(key) || 0) <= 2 && primaryControls.length < 40 && !/\b(?:job|post|item|card)\s+\d+\b/i.test(key);
      if (essential || uniqueFilter) primaryControls.push(row);
      else deferredControls.push(row);
    }
    records.push(...primaryControls, ...listingRecords, ...textRecords, ...destinationRecords);
    if (!(temporary && !hasInteractiveForm)) records.push(...deferredControls);
  } else {
    records.push(...controls, ...listingRecords, ...destinationRecords, ...textRecords);
  }
  return {records,issues};
}

export async function inspectBrowserPage(args, {browserCall,signal,formAvailable=true}) {
  const {tabId,url,expectedDocumentId,expectedUrl,inspectionRevision,start=0,temporary=false} = args;
  if ((!tabId && !url) || !Number.isSafeInteger(start) || start < 0 ||
      Boolean(expectedDocumentId) !== Boolean(expectedUrl) ||
      start > 0 && (!tabId || !expectedDocumentId || !inspectionRevision) ||
      temporary && (tabId || !url || expectedDocumentId || inspectionRevision || start)) {
    return response({code:'BROWSER_VALIDATION',error:'Select a tab or exact URL. Temporary inspection is for a new URL-only observation. To continue, copy the complete returned cursor.'},false);
  }
  const capacityReclamations=[];
  const call = async input => {
    signal?.throwIfAborted();
    const returned=await browserCall({browser:'relay',...input},{signal});
    const reclaim=nativePage(returned)?.capacityReclamation;
    if(reclaim?.suspended===true&&typeof reclaim.tabId==='string'&&!capacityReclamations.some(row=>row.tabId===reclaim.tabId))
      capacityReclamations.push(reclaim);
    return returned;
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
  const recoveries=[];
  if (shouldOpen) {
    result = await call({action:'open',url});
    page = nativePage(result);
    if (result?.success && page?.tabId) {
      openedTabId=page.tabId;
      // Inspect the settled structure using the newly returned tab. Opening
      // is never repeated, including when the inspection fails.
      if (!page.protectedContent && !page.pendingInteraction && !page.navigationUnsettled && !page.navigationError &&
          !page.externalHandoff && page.url && page.documentId) {
        const opened=page;
        result = await call({action:'snapshot',view:'structure',tabId:opened.tabId,url:opened.url,
          expectedUrl:opened.url,expectedDocumentId:opened.documentId});
        if(result?.success===false&&result.code==='BROWSER_READ_TARGET_CHANGED'){
          recoveries.push({code:result.code,stage:'after-open',previousDocumentId:opened.documentId,previousUrl:opened.url});
          result=await call({action:'snapshot',view:'structure',tabId:opened.tabId});
        }
        page=nativePage(result);
        if(result?.success===true&&page?.tabId!==openedTabId)
          return response({code:'BROWSER_READ_TARGET_CHANGED',error:'The opened tab returned a different tab identity.',openedTabId,nextCall:{action:'inspect',tabId:openedTabId}},false);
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
  if (!inspectionRevision && !start && usablePage(page) && (!tabId || tabId === page.tabId) &&
      (!expectedDocumentId || page.documentId === expectedDocumentId && page.url === expectedUrl)) {
    const loading = loadingFrames(page);
    if (loading.length) {
      const hydrated = await awaitRenderedPage(page,loading,browserCall,signal,{freshOpen:Boolean(openedTabId),recoveries});
      if (hydrated.failure) return hydrated.failure;
      page = hydrated.page;
    }
  }
  const identity = {tabId:page.tabId,url:page.url,documentId:page.documentId,observationReceipt:page.observationReceipt};
  if ((tabId && page.tabId !== tabId) || (expectedDocumentId && (page.documentId !== expectedDocumentId || page.url !== expectedUrl)))
    return response({code:'BROWSER_READ_TARGET_CHANGED',error:'The observed page identity changed.'},false);
  if (!usablePage(page)) {
    return response({...identity,code:'BROWSER_INSPECTION_UNAVAILABLE',openedTabId,
      protectedContent:page.protectedContent,pendingInteraction:page.pendingInteraction,navigationUnsettled:page.navigationUnsettled,
      navigationError:page.navigationError,externalHandoff:page.externalHandoff,frameErrors:page.frameErrors,
      error:'The browser did not return a settled, inspectable page.'},false);
  }
  const {records,issues} = recordInventory(page, { temporary });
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
    ...(capacityReclamations.length?{capacityReclamations}:{}),
    ...(recoveries.length?{inspectionRecovery:recoveries}:{}),
    coverage:{scope:'rendered contents of the current page',start,totalRecords:records.length,omittedAfter:records.length-start,
      sourceIssues:inlineIssues,totalSourceIssues:issues.length,
      ...(title.length > 500 ? {omittedTitleChars:title.length-500} : {}),
      ...(issues.some(issue=>issue.nativeCaptureLimited || issue.structureLimited) ? {
        preferredNavigationGuidance: 'For complex React or Shadow-DOM pages, use relay_browser snapshot with view:"ax" or scope:"dialog"|"main"|"viewport", use semantic locator:{role,name,text,label,placeholder,within}, or use screenshot with marks:true instead of repeating broad inspect pagination.',
      } : {}),
      ...(issues.some(issue=>issue.nativeCaptureLimited || issue.textPage) ? {sourceContinuation:{tool:'relay_browser',
        arguments:{action:'read',tabId:page.tabId,expectedUrl:page.url,expectedDocumentId:page.documentId,after:0},
        scope:'Main rendered text. For a virtualized region, scroll that region and inspect again.'}} : {})},nextCall:{action:'inspect',tabId:page.tabId,expectedDocumentId:page.documentId,
        expectedUrl:page.url,inspectionRevision:revision,start:records.length}};
  // Predictable link labels can bind the next read without pre-knowing
  // a record index or returning to the model to copy a URL.
  if(!start&&!inspectionRevision){
    const targets=browserUniqueLinkTargets(page);
    if(targets)view.linkTargets=targets;
  }
  // Return the actual calling shape alongside the observed fields. This is
  // a template, never a decision to fill an answer or submit a page.
  if(formAvailable && records.some(row=>row.kind==='field' && row.answerKinds?.length && !row.disabled)){
    view.formCall={action:'form',tabId:identity.tabId,expectedUrl:identity.url,expectedDocumentId:identity.documentId,fields:[]};
    view.formCallGuide='Copy formCall and replace fields with an array of objects using the observed ref and exactly one answer key from answerKinds: text (string), option (exact label string), checked (boolean), or paths (array of file paths). Example field: {"ref":"OBSERVED_REF","text":"YOUR_ANSWER"}. Include all known answers together. Do not add a submitRef unless submission is intended.';
  }
  let remaining = RESULT_BYTES - bytes(view) - 32 - (temporary||args.temporary===undefined&&openedTabId?768:0);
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
  // A page this call opened is released once fully read, unless the caller keeps it.
  const released = temporary || args.temporary === undefined && Boolean(openedTabId);
  if(released){
    const hint=page.pageCleanup?.closeCall;
    // A read can release only the page opened
    // by this call. A pre-existing page, interactive form, partial inventory,
    // pending effect, or unavailable cleanup receipt remains live.
    const interactive=records.some(isFormToKeep);
    const incomplete=Boolean(view.nextCall||view.coverage.sourceContinuation||
      issues.some(issue=>issue.error||issue.observation||
        issue.formInventory||issue.optionLimitReached||
        issue.frameCoverage&&(issue.frameCoverage.skippedByTimeLimit>0||issue.frameCoverage.skippedByFrameLimit>0)));
    if(!openedTabId||openedTabId!==page.tabId||interactive||incomplete||
       hint?.action!=='close'||hint.browser!=='relay'||hint.tabId!==page.tabId){
      if(temporary)view.retention={state:'kept',reason:!openedTabId?'existing-tab':interactive?'interactive-form':incomplete?'partial-observation':'cleanup-unavailable'};
    }else{
      const closed=await call({...hint,expectedUrl:page.url,expectedDocumentId:page.documentId,
        ...(page.observationReceipt?{observationReceipt:page.observationReceipt}:{})});
      const receipt=nativePage(closed)?.closeReceipt;
      if(closed?.success===true&&receipt?.verifiedAbsent===true&&receipt.tabId===page.tabId){
        // Evidence survives, but no closed-page live handles or continuations.
        delete view.tabId;delete view.documentId;delete view.observationReceipt;
        delete view.openedTabId;delete view.inspectionRevision;
        delete view.formCall;delete view.formCallGuide;
        const historical=row=>{
          if(Array.isArray(row))return row.map(historical);
          if(!row||typeof row!=='object')return row;
          return Object.fromEntries(Object.entries(row).filter(([k])=>!['ref','refs','fieldRef','submitRef','browserAction'].includes(k)).map(([k,v])=>[k,historical(v)]));
        };
        view.records=view.records.map(historical);
        view.retention={state:'closed',closeReceipt:receipt,sourceDocumentId:page.documentId,
          guidance:'Observation retained. To interact with this page, inspect its URL again with temporary:false; no live page refs remain.'};
      }else if(temporary){
        view.retention={state:'close-unconfirmed',code:closed?.code||'BROWSER_CLOSE_UNCONFIRMED'};
        view.code=view.retention.code;
        view.error='The temporary observation was read, but release of its tab was not verified. Inspect the current owned inventory before another close.';
        return response(view,false);
      }
    }
  }
  return response(view);
}
