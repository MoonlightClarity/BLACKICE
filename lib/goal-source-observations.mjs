import {createHash} from 'node:crypto';
import {applicationTarget} from './application-history.mjs';
import {incompleteBrowserTextCapture} from './browser-filter-guidance.mjs';

const hash = text => createHash('sha256').update(text).digest('hex');
const digest = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const deliveries = new Set(['provider-request-accepted-not-provider-consumption','local-stream-write-not-provider-consumption']);
const reads = new Set(['open','navigate','back','forward','reload','read','snapshot']);
const maxSources = 16;
const maxBytes = 10000;

function sourceIdentity(value) {
  if (typeof value !== 'string' || value.length > 2048 || !/^https?:\/\//i.test(value) || /[\s\\]/.test(value)) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.username || url.password || [...url.searchParams.keys()].some(key =>
    /token|password|secret|authorization|signature|credential|api.?key|^code$|session/i.test(key)) ||
    /(?:token|password|secret|authorization|credential|signature|code)=/i.test(url.hash)) return null;
  return {address:url.origin + url.pathname, urlKey:hash(url.href)};
}

function excerpt(text, limit) {
  if (typeof text !== 'string') return null;
  // A title or a report may echo an entire signed URL. Do not copy URL parameters
  // or embedded binary into a second presentation surface.
  const clean = text.slice(0,limit * 8).replace(/https?:\/\/[^\s<>"\x27]+/gi, url => sourceIdentity(url)?.address || '[link omitted]')
    .replace(/data:[^\s]+/gi, '[data omitted]').replace(/\s+/g,' ').trim();
  return clean.slice(0,limit).replace(/[\uD800-\uDBFF]$/,'') || null;
}

function validTab(id) {
  return typeof id === 'string' && id.length > 0 && id.length <= 200 && !/[\u0000-\u001f]/.test(id);
}

function settledSurface(page) {
  return page && !page.protectedContent && !page.navigationUnsettled && !page.pendingInteraction &&
    !page.externalHandoff && !page.navigationError && !page.interactionSettling && !page.loading && !page.error && !page.code && page.success !== false;
}

// Continuity joins the native content blocks with a newline. The native page is
// emitted as compact JSON, followed in some runs by a host-authored recovery note.
function unpack(text) {
  try { return JSON.parse(text); } catch {
    const lines = text.split('\n');
    if (lines.length < 2 || lines.length > 3) return null;
    try {
      const native = JSON.parse(lines.shift());
      if (lines[0]?.startsWith('{')) {
        const supplemental = JSON.parse(lines.shift());
        if (supplemental?.authority !== 'none' || supplemental.historical !== true) return null;
        const known = supplemental.source === 'prior-goal-browser-observations' && Array.isArray(supplemental.matches)
          || supplemental.source === 'prior-goal-website-status' && supplemental.observation && typeof supplemental.observation === 'object'
          || supplemental.source === 'prior-goal-work-dispositions' && supplemental.workItemSource === 'agent-work-item-report' && Array.isArray(supplemental.workItems);
        if (!known) return null;
      }
      return lines.length === 0 || lines.length === 1 && lines[0].startsWith('GOAL RECOVERY (') ? native : null;
    } catch { return null; }
  }
}

function retainedIntegrity(row) {
  return typeof row.text === 'string' && row.text.length <= 12000 && row.retainedChars === row.text.length &&
    Number.isSafeInteger(row.omittedChars) && row.omittedChars >= 0 &&
    row.sourceChars === row.retainedChars + row.omittedChars && digest.test(row.resultTextSha256) &&
    (row.omittedChars > 0 || hash(row.text) === row.resultTextSha256);
}

function receiptMatches(page) {
  return typeof page.observationReceipt === 'string' &&
    page.observationReceipt.startsWith('obs-') && uuid.test(page.observationReceipt.slice(4));
}

function tabIndex(tabs) {
  const entries = new Map();
  for (const tab of tabs.slice(0,256)) {
    if (!validTab(tab?.tabId)) continue;
    entries.set(tab.tabId, entries.has(tab.tabId) || !settledSurface(tab) ? null : tab);
  }
  // A truncated enumeration cannot establish uniqueness beyond the cutoff.
  return tabs.length > 256 ? new Map() : entries;
}

function documentIdentity(page) {
  if (!settledSurface(page) || !validTab(page.tabId) || typeof page.documentId !== 'string' ||
      !page.documentId.startsWith(page.tabId + ':') || !/^\d{1,16}$/.test(page.documentId.slice(page.tabId.length + 1)) ||
      page.observationReceipt !== undefined && !receiptMatches(page)) return null;
  const identity = sourceIdentity(page.url);
  if (!identity) return null;
  const title = excerpt(page.title,160);
  return {...identity,...(title ? {title} : {})};
}
// The caller supplies a successfully delivered, unnamespaced host browser result.
// No additional text block, same-origin child, custom action or form field can
// assert the parent document's identity or make a passage authoritative.
function nativePage(result) {
  if (result?.success !== true || !Array.isArray(result.contentItems)) return null;
  const native = result.contentItems[0];
  if (native?.type !== 'inputText' || typeof native.text !== 'string' || native.text.length > 512000) return null;
  try { return JSON.parse(native.text); } catch { return null; }
}
export function sourcePageFromBrowserResult(action,result) {
  if (!reads.has(action)) return null;
  const page = nativePage(result), view = documentIdentity(page);
  if (!view || !(receiptMatches(page) || page.browser === 'relay' ||
      ['read','snapshot'].includes(action) && Array.isArray(page.frames))) return null;
  return completePageView(page,view);
}

// Unlike a simple input receipt, these two browser actions may return a settled post-input snapshot.
function postInputStatus(action,page,tabId) {
  if (!page || page.browser !== 'relay' || page.tabId !== tabId || !receiptMatches(page) || page.observationUnavailable ||
      page.actionDispatched !== true || page.inputDispatched !== true || !Array.isArray(page.frames)) return null;
  const receipt = page.receipt;
  const matched = action === 'click' && (receipt?.clicked === true ||
      (typeof receipt?.clicked === 'string' && receipt.clicked.length > 0 && receipt.clicked.length <= 200 && receipt.input === 'browser protocol'))
    || action === 'press' && ['Enter','Space',' '].includes(receipt?.pressed);
  const view = matched && documentIdentity(page);
  if (!view) return null;
  const statusText = observedApplicationStatus(page);
  return statusText ? {...view,statusText,postInputAction:action,postInputReceipt:page.observationReceipt} : null;
}
export function sourceStatusFromBrowserInput(action,result,tabId) {
  if (!['click','press'].includes(action) || !validTab(tabId)) return null;
  return postInputStatus(action,nativePage(result),tabId);
}

const coverageStates = new Set(['no-filter-match','capture-unknown','partial-frame-coverage']);

function storedView(row,view) {
  const saved = row.sourcePage;
  if (!saved || saved.resultTextSha256 !== row.resultTextSha256 || saved.address !== view.address ||
      saved.urlKey !== view.urlKey || (view.title && saved.title !== view.title) ||
      (saved.title !== undefined && (typeof saved.title !== 'string' || excerpt(saved.title,160) !== saved.title))) return null;
  if ((saved.passage !== undefined && (typeof saved.passage !== 'string' || saved.passage.length > 240 ||
      excerpt(saved.passage,240) !== saved.passage)) || (saved.filterCoverage !== undefined && !coverageStates.has(saved.filterCoverage))) return null;
  return {...view,...(saved.title ? {title:saved.title} : {}),...(saved.passage ? {passage:saved.passage} : {}),
    ...(saved.filterCoverage ? {filterCoverage:saved.filterCoverage} : {}),
    ...(applicationStatus(saved.statusText) === saved.statusText && saved.statusText ? {statusText:saved.statusText} : {})};
}

function retainedPage(row,tabs,{postInput=false}={}) {
  if (!retainedIntegrity(row)) return null;
  let page;
  if (!row.omittedChars) {
    page = unpack(row.text);
  } else {
    // Recover complete top-level identity fields only, before the first native
    // frames array. The stored digest still refers to the original full result.
    const cut = row.text.startsWith('{"externalContext":true,') ? row.text.indexOf(',"browserObservation":{') : row.text.indexOf(',"frames":[');
    if (cut < 0 || row.text[0] !== '{') return null;
    try { page = JSON.parse(row.text.slice(0,cut) + '}'); } catch { return null; }
  }
  const view = documentIdentity(page);
  if (!view) return null;
  if (postInput) {
    if (!row.omittedChars) return postInputStatus(row.action,page,row.target);
    // Clipped legacy inputs have no independently extracted status. A new sidecar binds the input and post-action observation.
    if (page.tabId !== row.target || !receiptMatches(page) || row.sourcePage?.postInputAction !== row.action ||
        row.sourcePage?.postInputReceipt !== page.observationReceipt) return null;
  }
  // Compare a host projection against the native header and the whole-result
  // digest. A sidecar alone cannot introduce a source or change its identity.
  const saved = row.omittedChars && storedView(row,view);
  if (saved) {
    if (saved.statusText && !specificPosting(page.url)) delete saved.statusText;
    return saved;
  }
  if (!receiptMatches(page) && page.browser !== 'relay') {
    const tab = tabs.get(page.tabId);
    if (!tab || tab.browser !== 'relay' || !tab.owner || tab.owner.taskId !== row.taskId || tab.owner.nodeId !== row.nodeId ||
        tab.documentId !== page.documentId || tab.url !== page.url || tab.title !== page.title ||
        row.target !== page.tabId || !['read','snapshot'].includes(row.action)) return null;
  }
  return row.omittedChars ? {...view,retainedHeaderOnly:true} : completePageView(page,view);
}

// Return only the literal acknowledgement. Follow-up copy can contain names, form data or instructions.
function applicationStatus(value) {
  if (typeof value !== 'string' || value.length > 90) return null;
  const heading = value.trim();
  return /^(?:(?:your )?application (?:(?:has been|was) )?(?:successfully )?(?:submitted|received)(?: successfully)?|we(?: have|['’]ve) received your application)[.!]?$/i.test(heading) ? heading : null;
}

function specificPosting(value) {
  const url = new URL(value);
  const segments = url.pathname.split('/').filter(Boolean);
  if (segments.some(part => /^(?:thanks?|thank-you|confirmation|success|submitted|receipt)$/i.test(part))) return false;
  if (applicationTarget(value)) return true;
  const id = /^(?:[a-z]{1,10}[-_]?)?\d{3,16}$|^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  const namedIds = [...url.searchParams].filter(([key]) => /^(?:job|posting|requisition|req|position)(?:_?id)?$/i.test(key));
  if (namedIds.length === 1 && id.test(namedIds[0][1])) return true;
  const marker = segments.findLastIndex(part => /^(?:jobs?|careers?|postings?|positions?|requisitions?)$/i.test(part));
  if (marker < 0) return false;
  return segments.slice(marker + 1).some(part => id.test(part) ||
    /(?:^|[_-])(?:[a-z]{1,8}-\d{3,16}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.test(part));
}

function observedApplicationStatus(page) {
  if (!specificPosting(page.url)) return null;
  let frame = page.frames?.[0];
  const excerpt = page.visibleTextExcerpt;
  const archivedControls = page.externalContext && !Array.isArray(page.frames);
  if (page.externalContext && (page.externalContext !== true || page.tool !== 'relay_browser' || page.contentIndex !== 0 ||
      !receiptMatches(page) || (!archivedControls && page.observationProjection?.partial !== true))) return null;
  if (archivedControls) {
    const observed = page.browserObservation;
    if (page.browser !== 'relay' || !settledSurface(observed) || observed.partial !== true ||
        !['tabId','documentId','url','observationReceipt'].every(key => observed[key] === page[key]) ||
        !Array.isArray(observed.frames) || !excerpt || typeof excerpt.frame !== 'string') return null;
    // The archived control subset is ordered by priority. The separately captured text identifies the original primary frame.
    const matched = observed.frames.filter(candidate => candidate?.frame === excerpt.frame);
    if (matched.length !== 1) return null;
    [frame] = matched;
  }
  if (!frame || !/^(?:main|\d+-\d+)$/.test(frame.frame) || !settledSurface(frame) || frame.parentFrame ||
      (!archivedControls && page.frames.filter(candidate => candidate?.frame === frame.frame).length !== 1) ||
      frame.embeddingVisibility || page.frameErrors?.length || !Array.isArray(frame.elements) ||
      (frame.url !== undefined && frame.url !== page.url)) return null;
  const visible = typeof frame.text === 'string' && !page.externalContext ? frame.text :
    excerpt?.frame === frame.frame && typeof excerpt.text === 'string' ? excerpt.text : '';
  const [first, second = '', third = ''] = visible.slice(0,700).split(/\r?\n/,3).map(line => line.trim());
  const successBanner = /^success$/i.test(first) && frame.elements.some(el => el?.role === 'heading' &&
    /^h[1-6]$/.test(el.tag) && el.name === first && !el.hidden && !el.disabled && !el.editable && !Object.hasOwn(el,'value'));
  // Some live regions display a short success heading above the acknowledgement and follow-up copy.
  // Match just the first complete sentence. Only the acknowledgement belongs in the status history.
  const literalHeading = successBanner
    ? applicationStatus(second) || applicationStatus(second.match(/^[^.!?]{1,89}[.!](?=\s)/)?.[0])
    : applicationStatus(first);
  // A live region can be part of a help page or template. Require independent visible primary text with the exact heading.
  const qualifiesSubmission = /\b(?:draft|unsent|example|sample|simulation|will appear|(?:submission|application) (?:is |was |has |has been )?(?:pending|not|failed|unsuccessful)|(?:not|never|unable to) (?:yet |been |successfully )?(?:submit|sent|received)|(?:if|once|when|until|unless)\b.{0,100}\bsubmit(?:s|ted|ting)?\b)/i;
  if (!literalHeading || qualifiesSubmission.test(second) || (successBanner && qualifiesSubmission.test(third))) return null;
  for (const el of frame.elements) {
    if (!el || !['status','alert'].includes(el.role) || el.hidden || el.disabled || el.editable || Object.hasOwn(el,'value') ||
        !['div','span','p','section','output','h1','h2','h3'].includes(el.tag) || typeof el.name !== 'string' || el.name.length > 300) continue;
    if (archivedControls || frame.url === undefined && frame.frame !== 'main') {
      // The native driver stamps refs with main revision, the revision of every ancestor, and frame label.
      // Exactly one lineage revision denotes the main document. A descendant keeps an underscore even if its parent read failed.
      const binding = typeof el.ref === 'string' && el.ref.match(/^\d{1,16}-\d{1,16}-(\d{1,16}-\d{1,16}):[a-z0-9]{1,24}:\d{1,16}$/);
      if (!binding || binding[1] !== frame.frame) continue;
    }
    if (successBanner) {
      if ([first + second,first + ' ' + second,first + '\n' + second].includes(el.name.trim())) return literalHeading;
      continue;
    }
    const heading = applicationStatus(el.name);
    if (heading && heading === literalHeading) return heading;
    // Accessible names sometimes concatenate a heading and the following sentence with no separator.
    if (/^(?:thanks|thank you)\b/i.test(second || '') &&
        [first + second,first + ' ' + second,first + '\n' + second].includes(el.name.trim())) return literalHeading;
  }
  return null;
}

function completePageView(page,view) {
  const statusText = observedApplicationStatus(page);
  if (statusText) view.statusText = statusText;
  const frames = Array.isArray(page.frames) ? page.frames : [];
  const privateFields = frames.some(frame => frame?.protectedContent || frame?.editedField || frame?.forms?.length || Array.isArray(frame?.elements) && frame.elements.some(item =>
    item && (Object.hasOwn(item,'value') || item.editable || ['input','textarea','select'].includes(item.tag))));
  if (!privateFields && !page.frameErrors?.length) {
    const main = frames[0];
    const passage = !page.externalContext && main && !main.embeddingVisibility && !main.parentFrame &&
      (main.frame === 'main' && (main.url === undefined || main.url === page.url) ||
        /^\d+-\d+$/.test(main.frame) && main.url === page.url) ? main.matchedPassage : null;
    if (typeof passage?.match === 'string' && passage.match.length <= 256 &&
        typeof passage.followingText === 'string' && passage.followingText.length <= 256) {
      const text = excerpt(passage.match + ' ' + passage.followingText,240);
      if (text) view.passage = text;
    }
  }
  const reason = page.filterRecovery?.reason;
  if (['no-filter-match','capture-unknown','partial-frame-coverage'].includes(reason))
    view.filterCoverage = reason === 'no-filter-match' && incompleteBrowserTextCapture(page) ? 'capture-unknown' : reason;
  return view;
}

const wordsOf = value => typeof value === 'string' ? value.match(/[\p{L}\p{N}]+/gu) || [] : [];
const normalized = value => ' ' + wordsOf(value).join(' ').toLowerCase() + ' ';
const commonTitleWords = new Set(['a','an','the','for','at','by','of','and','in','on','or','to']);

function namedTitlePhrases(title) {
  // A complete title or its final, explicitly separated source name can bind
  // a sentence. Ordinary adjacent role/category words do not identify a source.
  return [...new Set([title,title?.split(/\s+(?:at|by|for|[|—–-])\s+|\s*[|—–]\s*/u).at(-1)])].flatMap(part => {
    const words = wordsOf(part);
    return words.length >= 2 && words.length <= 12 && words.some(word => /^\p{Lu}/u.test(word) &&
      !commonTitleWords.has(word.toLowerCase())) ? [normalized(part)] : [];
  });
}

function followingReport(run, nodeId, observations, row, tabs) {
  if (!run.settled || run.toolContinuity.omittedRecords || run.toolContinuity.unavailable ||
      observations.some(entry => entry.urlKey !== row.urlKey)) return null;
  const state = run.nodes?.[nodeId], report = state?.output;
  if (typeof report !== 'string' || report.length > 8000 || state.status !== 'completed') return null;
  const final = (run.events || []).slice(-64).findLast(event => event.nodeId === nodeId && event.data?.type === 'message' &&
    event.data.phase === 'final_answer' && event.data.text === report);
  if (!final || !(Date.parse(final.at) >= Date.parse(row.at))) return null;
  const other = [...tabs.values()].filter(tab => !tab || sourceIdentity(tab.url)?.urlKey !== row.urlKey);
  if (other.some(tab => !tab || (sourceIdentity(tab.url) && !tab.title))) return null;
  const titles = other.map(tab => normalized(tab.title));
  const ownTitle = normalized(row.title);
  const pairs = namedTitlePhrases(row.title).filter(phrase => !titles.some(title => title.includes(phrase)));
  const otherWords = new Set(other.flatMap(tab => wordsOf(tab.title)).filter(word =>
    /^\p{Lu}[\p{L}\p{N}]+$/u.test(word) && !commonTitleWords.has(word.toLowerCase()) &&
    !ownTitle.includes(' '+word.toLowerCase()+' ')));
  const sentences = [...new Intl.Segmenter('en',{granularity:'sentence'}).segment(report)].map(({segment}) => segment.trim());
  const named = sentences.filter(sentence => {
    const words = normalized(sentence);
    return !sentence.includes(';') && pairs.some(pair => words.includes(pair)) &&
      !wordsOf(sentence).some(word => otherWords.has(word));
  });
  if (named.length !== 1 || named[0].length > 420 ||
      /(?:https?:\/\/|@|[\w.-]+\.(?:com|org|net)\b)|\b(?:filled|entered|typed|password|email|phone|address|credential|verification code)\b/i.test(named[0])) return null;
  return {source:'same-run-assistant-report',status:'unverified',runId:run.id,at:final.at,text:excerpt(named[0],420)};
}

function scanRun(run, nodeId) {
  const observations = [];
  const records = run?.toolContinuity?.records;
  if (!Array.isArray(records)) return observations;
  let tabs = new Map(), reportEligible = records.length <= 24;
  for (const row of records.slice(-24)) {
    if (row?.namespace || row?.runId !== run.id || row.taskId !== (run.taskId || run.id) || row.nodeId !== nodeId) continue;
    if (row.sensitiveContentOmitted || row.binaryItemsOmitted || row.binaryUrlsOmitted) { reportEligible = false; continue; }
    if (row.tool !== 'relay_browser') {
      if (!['relay_goal','relay_skills'].includes(row.tool)) reportEligible = false;
      continue;
    }
    if (row.source !== 'delivered-text' || !deliveries.has(row.delivery)) { reportEligible = false; continue; }
    if (row.action === 'tabs') {
      tabs = new Map();
      if (row.success === true && row.source === 'delivered-text' && !row.omittedChars && retainedIntegrity(row)) {
        const inventory = unpack(row.text);
        if (settledSurface(inventory) && Array.isArray(inventory.tabs)) tabs = tabIndex(inventory.tabs);
      }
      continue;
    }
    if (!reads.has(row.action)) { reportEligible = false; continue; }
    if (row.success !== true) continue;
    if (row.effectStatus === 'UNKNOWN' ||
        typeof row.callId !== 'string' || !row.callId.length || row.callId.length > 200 ||
        typeof row.at !== 'string' || !Number.isFinite(Date.parse(row.at))) { reportEligible = false; continue; }
    if (/"value":\s*(?!"")["\w]/.test(row.text) || /"protectedContent"\s*:\s*true/.test(row.text)) reportEligible = false;
    const page = retainedPage(row,tabs);
    if (!page) { reportEligible = false; continue; }
    observations.push({source:'historical-browser-observation',authority:'none',...page,runId:run.id,
      callId:row.callId,at:row.at,resultTextSha256:row.resultTextSha256});
  }
  const last = observations.at(-1);
  const report = reportEligible && last && followingReport(run,nodeId,observations,last,tabs);
  if (report) last.followingAssistantReport = report;
  return observations;
}

// A stale input can return a separately observed recovery document. Its receipt is fresh even though the input was never sent.
function staleRecoveryStatus(row) {
  if (row.kind !== 'recoverable_no_dispatch' || row.code !== 'BROWSER_REF_STALE' || row.success !== false ||
      row.actionDispatched !== false || row.inputDispatched !== false || row.omittedChars || !retainedIntegrity(row)) return null;
  const data = unpack(row.text);
  const recovery = data?.recovery, page = recovery?.observation;
  if (data?.code !== row.code || data.actionDispatched !== false || data.inputDispatched !== false ||
      !page || page.browser !== 'relay' || !receiptMatches(page) || recovery.observationReceipt !== page.observationReceipt ||
      page.tabId !== row.target || recovery.nextCall?.action !== 'snapshot' || recovery.nextCall.browser !== 'relay' ||
      recovery.nextCall.tabId !== page.tabId) return null;
  const view = documentIdentity(page);
  return view && completePageView(page,view);
}

// The caller provides settled, chronological history for this conversation and Goal. Ordinary later browsing never erases a status.
export function goalSourceStatusIndex(runs,nodeId) {
  const index = new Map();
  if (!Array.isArray(runs) || typeof nodeId !== 'string') return index;
  for (const run of runs) {
    if (run?.settled !== true || !Array.isArray(run.toolContinuity?.records)) continue;
    for (const row of run.toolContinuity.records.slice(-24)) {
      if (row?.tool !== 'relay_browser' || row.namespace || row.nodeId !== nodeId || row.runId !== run.id ||
          row.taskId !== (run.taskId || run.id) || row.source !== 'delivered-text' || !deliveries.has(row.delivery) ||
          row.effectStatus === 'UNKNOWN' || row.sensitiveContentOmitted || row.binaryItemsOmitted || row.binaryUrlsOmitted ||
          typeof row.callId !== 'string' || !row.callId || row.callId.length > 200 || typeof row.at !== 'string' ||
          !Number.isFinite(Date.parse(row.at))) continue;
      // Most history has no such text. Only candidate receipts need parsing and whole-delivery digest validation.
      if (!row.sourcePage?.statusText && (typeof row.text !== 'string' || !/submitted|received/i.test(row.text))) continue;
      let page;
      if (row.success === true && reads.has(row.action) && row.kind === 'observation') page = retainedPage(row,new Map());
      else if (row.success === true && ['click','press'].includes(row.action) && row.kind === 'tool_executed_unverified' &&
          row.actionDispatched === true && row.effectStatus === 'UNVERIFIED') page = retainedPage(row,new Map(),{postInput:true});
      else page = staleRecoveryStatus(row);
      if (!page?.statusText) continue;
      const {urlKey,address,title,statusText} = page;
      index.delete(urlKey);
      index.set(urlKey,{urlKey,address,...(title ? {title} : {}),statusText,at:row.at,runId:run.id,
        callId:row.callId,resultTextSha256:row.resultTextSha256});
    }
  }
  return index;
}

export function sourceStatusForPage(action,result,index) {
  if (!(index instanceof Map) || !index.size) return null;
  const page = sourcePageFromBrowserResult(action,result);
  const previous = page && index.get(page.urlKey);
  if (!previous || previous.address !== page.address || (previous.title && page.title && previous.title !== page.title)) return null;
  return previous;
}

// Callers supply the chronological, same-Goal/generation history. Only recent
// observed sources compete for this bounded view; the original receipts remain
// available in their conversation. A report is a subsequent utterance in the
// same run. It is never an assertion about a page or an instruction to skip it.
export function goalSourceObservations(runs,nodeId) {
  if (!Array.isArray(runs) || typeof nodeId !== 'string') return [];
  const latest = new Map();
  for (let i=runs.length-1; i>=Math.max(0,runs.length-64); i--) {
    for (const row of scanRun(runs[i],nodeId).reverse()) {
      const previous = latest.get(row.urlKey);
      if (previous) {
        if (!previous.passage && !previous.priorPassage && row.passage)
          previous.priorPassage = {passage:row.passage,runId:row.runId,callId:row.callId,at:row.at,resultTextSha256:row.resultTextSha256};
        if (!previous.followingAssistantReport && row.followingAssistantReport)
          previous.followingAssistantReport = {...row.followingAssistantReport,callId:row.callId,resultTextSha256:row.resultTextSha256};
        continue;
      }
      if (latest.size < maxSources) latest.set(row.urlKey,row);
    }
  }
  let used = 2;
  return [...latest.values()].filter(row => {
    const size = Buffer.byteLength(JSON.stringify(row)) + 1;
    if (used + size > maxBytes) return false;
    used += size;
    return true;
  });
}

export function sourceHistoryForTabs(result,observations) {
  if (result?.success !== true || !Array.isArray(observations) || !observations.length ||
      !Array.isArray(result.contentItems)) return [];
  const native = result.contentItems[0];
  if (native?.type !== 'inputText' || typeof native.text !== 'string' || native.text.length > 512000) return [];
  const page = unpack(native.text);
  if (!settledSurface(page) || !Array.isArray(page.tabs)) return [];
  const byKey = new Map(observations.slice(0,maxSources).filter(row => row && typeof row.urlKey === 'string').map(row => [row.urlKey,row]));
  const matched = [];
  let used = 2;
  for (const tab of tabIndex(page.tabs).values()) {
    if (!tab) continue;
    const identity = sourceIdentity(tab.url);
    const observation = identity && byKey.get(identity.urlKey);
    if (!observation || observation.address !== identity.address) continue;
    // The native tabId is the only actionable selector. Complete historical
    // run/call IDs and integrity digests remain in Goal recovery and the archive.
    const {title,at,passage,filterCoverage,priorPassage,followingAssistantReport} = observation;
    const match = {tabId:tab.tabId,observation:{source:observation.source,authority:'none',at,
      ...(title ? {title} : {}),...(passage ? {passage} : {}),...(filterCoverage ? {filterCoverage} : {}),
      ...(priorPassage ? {priorPassage:{passage:priorPassage.passage,at:priorPassage.at}} : {}),
      ...(followingAssistantReport ? {followingAssistantReport:{source:followingAssistantReport.source,
        status:'unverified',at:followingAssistantReport.at,text:followingAssistantReport.text}} : {})}};
    const size = Buffer.byteLength(JSON.stringify(match)) + 1;
    if (used + size > 6000) continue;
    used += size;
    matched.push(match);
    if (matched.length === maxSources) break;
  }
  return matched;
}
