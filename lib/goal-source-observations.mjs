import {createHash} from 'node:crypto';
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
        if (supplemental?.source !== 'prior-goal-browser-observations' || supplemental.authority !== 'none' ||
            supplemental.historical !== true || !Array.isArray(supplemental.matches)) return null;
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
export function sourcePageFromBrowserResult(action,result) {
  if (!reads.has(action) || result?.success !== true || !Array.isArray(result.contentItems)) return null;
  const native = result.contentItems[0];
  if (native?.type !== 'inputText' || typeof native.text !== 'string' || native.text.length > 512000) return null;
  let page;
  try { page = JSON.parse(native.text); } catch { return null; }
  const view = documentIdentity(page);
  if (!view || !(receiptMatches(page) || page.browser === 'relay' ||
      ['read','snapshot'].includes(action) && Array.isArray(page.frames))) return null;
  return completePageView(page,view);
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
    ...(saved.filterCoverage ? {filterCoverage:saved.filterCoverage} : {})};
}

function retainedPage(row,tabs) {
  if (!retainedIntegrity(row)) return null;
  let page;
  if (!row.omittedChars) {
    page = unpack(row.text);
  } else {
    // Recover complete top-level identity fields only, before the first native
    // frames array. The stored digest still refers to the original full result.
    const cut = row.text.indexOf(',"frames":[');
    if (cut < 0 || row.text[0] !== '{') return null;
    try { page = JSON.parse(row.text.slice(0,cut) + '}'); } catch { return null; }
  }
  const view = documentIdentity(page);
  if (!view) return null;
  // Compare a host projection against the native header and the whole-result
  // digest. A sidecar alone cannot introduce a source or change its identity.
  const saved = row.omittedChars && storedView(row,view);
  if (saved) return saved;
  if (!receiptMatches(page) && page.browser !== 'relay') {
    const tab = tabs.get(page.tabId);
    if (!tab || tab.browser !== 'relay' || !tab.owner || tab.owner.taskId !== row.taskId || tab.owner.nodeId !== row.nodeId ||
        tab.documentId !== page.documentId || tab.url !== page.url || tab.title !== page.title ||
        row.target !== page.tabId || !['read','snapshot'].includes(row.action)) return null;
  }
  return row.omittedChars ? {...view,retainedHeaderOnly:true} : completePageView(page,view);
}

function completePageView(page,view) {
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
