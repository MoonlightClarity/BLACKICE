import { renameWithRetry } from './coalescing-persistence.mjs';
import { randomUUID } from 'node:crypto';
import {CONTEXT_READ_ACTIONS as CONTEXT_ACTIONS} from './context-page-actions.mjs';
import {browserFilterGuidance} from './browser-filter-guidance.mjs';
import {browserDiscoveryItems} from './browser-discovery-items.mjs';
import {browserObservedLinks} from './browser-observed-links.mjs';
import { retainedBrowserText } from './browser-retained-text.mjs';
import { toolResultEvent } from './tool-outcomes.mjs';
import {bindWorkspaceCommandExcerpt,readWorkspaceCommandOutcome} from './workspace-command-outcome.mjs';
import {projectContextFailureDiagnostic} from '../public/next/chat/tool-failure.mjs';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

// Match the existing delivered-result continuity omission policy. This metadata
// describes host retention only, never delivery or provider consumption.
const sensitiveFailureTool = name => /credential|password|secret|(?:^|_)sign_?in|(?:^|_)login|(?:^|_)otp/i.test(name);
const failureArchiveBase = Object.freeze({version:1,source:'task-external-context'});
const failureArchiveCodes = new Set(['CONTEXT_ARCHIVE_INVALID','CONTEXT_ARCHIVE_NOT_FOUND','CONTEXT_ARCHIVE_CORRUPT',
  'CONTEXT_ARCHIVE_UNAVAILABLE','EACCES','EPERM','EIO','ENOENT','EEXIST','ENOSPC','ENOTDIR','EISDIR','EROFS',
  'EMFILE','ENFILE','ENAMETOOLONG','EBUSY','EINVAL','ENODEV','EFBIG','EDQUOT','ENOTEMPTY','ENOMEM','ENXIO','EBADF']);
const archiveFailureCode = cause => failureArchiveCodes.has(cause?.code) ? cause.code : 'CONTEXT_ARCHIVE_UNAVAILABLE';
function retainedFailureText(tool, text) {
  let retained=text;
  if(tool==='relay_browser') {
    let root; try { root=JSON.parse(text); } catch {}
    if(root && typeof root==='object') {
      const pending=[root];let changed=false;
      while(pending.length) {
        const value=pending.pop();
        if(!value || typeof value!=='object')continue;
        // Failure recovery observations can be nested. Apply the same browser
        // secret policy to every observed frame set before any bytes are saved.
        if(Array.isArray(value.frames)) {
          const original=JSON.stringify({frames:value.frames});
          const redacted=retainedBrowserText(tool,original);
          if(redacted!==original) { value.frames=JSON.parse(redacted).frames;changed=true; }
        }
        for(const child of Object.values(value))if(child && typeof child==='object')pending.push(child);
      }
      if(changed)retained=JSON.stringify(root);
    }
  }
  return retained.replace(/data:[^;\s"']+;base64,[A-Za-z0-9+/=\r\n]+/g,'[Binary data omitted]');
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TASK_ID = /^[A-Za-z0-9_-]{1,80}$/;
const DEFAULT_THRESHOLD_BYTES = 12000;
// Four bytes fit every UTF-8 code point and guarantee progress at a valid offset.
const MIN_PAGE_BYTES = 4;
const DEFAULT_PAGE_BYTES = 4096;
const MAX_PAGE_BYTES = 8192;
const PAGEABLE = new Set(['relay_workspace', 'relay_find_files', 'relay_browser', 'relay_history', 'relay_agents', 'relay_files', 'relay_directory_action']);
const READ_ACTIONS = new Set(['read', 'search', 'find', 'list', 'snapshot', 'tabs', 'get', 'patch_history']);
const isWorkspaceCommand = (call,args) => call?.name==='relay_workspace' && !call.namespace && ['run','run_js'].includes(args?.action);
const VIEW_FIELDS = ['path', 'cwd', 'startLine', 'endLine', 'nextStartLine', 'nextPage', 'truncated', 'exitCode', 'timedOut', 'query', 'matchMode', 'searchDomain', 'searchScopeNotice'];
const firstChars = (value, length) => Array.from(value).slice(0, length).join('');
const lastChars = (value, length) => Array.from(value).slice(-length).join('');
/** Preview *content*, not the escaped JSON wrapper; logs often put the diagnosis last. */
export function externalResultPreview(text) {
  let payload;
  try { payload = JSON.parse(text); } catch {}
  const obj = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : null;
  const key = obj && ['content', 'stdout', 'stderr', 'text', 'preview'].find(field => typeof obj[field] === 'string' && obj[field].length > 500);
  const source = key ? obj[key] : text;
  const size = Array.from(source).length;
  const head = firstChars(source, 280), tail = size > 400 ? lastChars(source, 480) : '';
  const metadata = obj ? Object.fromEntries(VIEW_FIELDS.filter(field => obj[field] !== undefined).map(field => [field, typeof obj[field] === 'string' ? obj[field].slice(0, 200) : obj[field]])) : {};
  return { ...(key ? {contentField: key} : {}), ...metadata,
    head, ...(tail ? {tail} : {}), omittedMiddle: Math.max(0, size - (tail ? 760 : 280)),
    warning: 'Head and tail are previews, not complete evidence. Retrieve original pages for precise claims.' };
}
const error = (message, code = 'CONTEXT_ARCHIVE_INVALID', contextDiagnostic) =>
  Object.assign(new Error(message), { code, ...(contextDiagnostic?{contextDiagnostic}:{}) });
const contextType=value=>value===null?'null':Array.isArray(value)?'array':typeof value;
function numericFacts(value){
  if(typeof value!=='number')return {providedType:contextType(value)};
  const numericKind=Number.isNaN(value)?'nan':!Number.isFinite(value)?'infinite':
    !Number.isInteger(value)?'finite-fraction':!Number.isSafeInteger(value)?'unsafe-integer':'finite-integer';
  return {providedType:'number',numericKind};
}
function invalidNumberFacts(value,field,lower,upper){
  return {stage:'argument-validation',field,...numericFacts(value),
    reason:typeof value!=='number'?'invalid-type':!Number.isSafeInteger(value)?'non-integer':
      value<lower?'below-minimum':'above-maximum'};
}
function annotateContext(cause,facts){
  if(cause&&typeof cause==='object')cause.contextDiagnostic={...facts,...cause.contextDiagnostic};
  return cause;
}
async function contextIo(operation,stage){
  try{return await operation();}
  catch(cause){throw annotateContext(cause,{stage,reason:'io-error',ioCode:cause?.code});}
}
function referenceFacts(store,args,reference=args.reference,source=reference===undefined?'absent':'explicit'){
  const valid=typeof reference==='string'&&ID.test(reference);
  return {referenceSource:source,referenceFormat:reference===undefined?'absent':valid?'uuid':'invalid',
    exposedCount:store.exposedReferences.size,...(valid?{archiveReference:reference,referenceExposed:store.exposedReferences.has(reference)}:{})};
}
function requestFacts(store,args){
  const facts={...(typeof args.action==='string'&&Object.hasOwn(CONTEXT_ACTIONS,args.action)?{action:args.action}:{})};
  if(args.action==='read'||args.action==='search')Object.assign(facts,referenceFacts(store,args));
  for(const [field,name]of [['maxBytes','requestedMaxBytes'],['offset','requestedOffset'],['startOffset','requestedStartOffset'],['limit','requestedLimit']])
    if(Object.hasOwn(args,field))facts[name]=args[field];
  return facts;
}
const output = value => ({ success: true, contentItems: [{ type: 'inputText', text: JSON.stringify(value) }] });
const digestFor = (taskId, toolName, contents) => createHash('sha256').update(taskId).update('\0').update(toolName).update('\0').update(contents).digest('hex');
const referenceFor = digest => [digest.slice(0,8),digest.slice(8,12),digest.slice(12,16),digest.slice(16,20),digest.slice(20,32)].join('-');
const searchCallTemplate = reference => ({tool:'relay_context_page',arguments:{action:'search',reference,needle:'<target text>'}});
const searchCallHint = 'Use searchCallTemplate; replace needle with target text. Search returns exact matching text.';

function parseBrowserInspection(call, args, retained) {
  if (call.name !== 'relay_browser' || !['snapshot','read'].includes(args.action)) return null;
  try { return JSON.parse(retained); } catch { return null; }
}

function filteredPassage(page) {
  if (page?.protectedContent || page?.navigationUnsettled || page?.pendingInteraction || !Array.isArray(page?.frames)) return null;
  for (const frame of page.frames) {
    const passage = frame?.matchedPassage;
    if (typeof frame?.frame === 'string' && frame.frame.length <= 200 &&
        typeof passage?.match === 'string' && passage.match.length <= 256 &&
        typeof passage.followingText === 'string' && passage.followingText.length <= 256 &&
        typeof passage.truncated === 'boolean')
      return {frame:frame.frame, match:passage.match, followingText:passage.followingText, truncated:passage.truncated};
  }
  return null;
}

// On a filtered inspection the requested evidence can fit in full even when
// the repeated inventory of all open tabs pushes the response over budget.
function filteredFramesView(page, args, saved, index, budget) {
  if (typeof args.query !== 'string' || !args.query.trim() || !Array.isArray(page?.tabs) ||
      !Array.isArray(page.frames) || page.tabId !== args.tabId || page.protectedContent ||
      page.navigationUnsettled || page.pendingInteraction ||
      ['externalContext','reference','bytes','tool','contentIndex','searchCallTemplate','observationProjection','nextAction'].some(key => Object.hasOwn(page,key))) return null;
  const {tabs, ...observed} = page;
  const guidance = browserFilterGuidance(args, page);
  const view = {...observed, ...guidance, externalContext: true, reference: saved.reference,
    bytes: saved.bytes, tool: 'relay_browser', contentIndex: index,
    searchCallTemplate: searchCallTemplate(saved.reference),
    observationProjection: {archivedFields: ['tabs'], archivedTabCount: tabs.length},
    nextAction: 'The returned frames retain the filtered observation. The full tab inventory is in the archive.'};
  const text = JSON.stringify(view);
  return Buffer.byteLength(text) <= budget ? text : null;
}

// Extract the same ordered field records for inline display and archive paging.
// Field names and DOM identities are observations. Never copy free-text answers.
const widgetRoles = new Set(['combobox','listbox','option','checkbox','radio','switch','textbox','searchbox','slider','spinbutton']);
export function browserFormFields(page) {
  if (!Array.isArray(page?.frames) || page.protectedContent || page.pendingInteraction || page.navigationUnsettled ||
      typeof page.documentId !== 'string' || !page.documentId || typeof page.tabId !== 'string' || !page.tabId ||
      new Set(page.frames.map(frame => frame?.frame)).size !== page.frames.length) return null;
  const rows = [];
  for (const frame of page.frames) {
    if (!Array.isArray(frame?.elements) || frame.error || frame.protectedContent ||
        typeof frame.frame !== 'string' || !frame.frame || frame.frame.length > 200) continue;
    const seen = new Set();
    for (const el of frame.elements) {
      if (!el || typeof el.tag !== 'string' || !el.tag || el.tag.length>100 || el.type === 'hidden') continue;
      const native = ['input','textarea','select'].includes(el.tag);
      if (!native && !widgetRoles.has(el.role)) continue;
      if (typeof el.ref !== 'string' || !el.ref || el.ref.length > 200 ||
          typeof el.name !== 'string' || el.name.length > 300) continue;
      if (seen.has(el.ref)) return null;
      seen.add(el.ref);
      const field = {ref:el.ref,name:el.name,tag:el.tag};
      if (typeof el.type === 'string' && el.type.length <= 100) field.type = el.type;
      // A native select accepts an option value. A combobox on another tag is
      // a separate widget with its own observed controls and input behavior.
      if (widgetRoles.has(el.role)) field.role=el.role;
      const pointer=el.pointerObservation;
      if (el.role==='option' && pointer?.scope==='frame-local' &&
          ['sampled-hit','covered-at-sampled-points','offscreen','measurement-unavailable'].includes(pointer.state))
        field.frameLocalPointerState=pointer.state;
      if (['true','false',true,false].includes(el.expanded)) field.expanded=el.expanded;
      if (el.checked==='mixed' && el.role==='checkbox') field.checked='mixed';
      for (const key of ['required','disabled','uploadOnly','hidden','checked','selected','readOnly','hasFormOwner','valueMissing'])
        if (typeof el[key] === 'boolean') field[key] = el[key];
      if (el.type === 'radio' && typeof el.radioGroup === 'string' && el.radioGroup.length <= 200) field.radioGroup = el.radioGroup;
      if (typeof el.formId === 'string' && el.formId.length <= 200) field.formId = el.formId;
      if (Number.isSafeInteger(el.maxLength) && el.maxLength >= 0) field.maxLength = el.maxLength;
      if (el.type !== 'password' && !/one.time|verification code|security code|\botp\b/i.test(el.name)) {
        if ((native || el.role==='textbox' || el.role==='searchbox') &&
            !['checkbox','radio','button','reset','submit'].includes(el.type) && typeof el.value === 'string') {
          // A custom combobox can clear its search input after committing a choice,
          // or retain a query before any choice is committed.
          if (el.role === 'combobox' && el.tag !== 'select') field.inputPopulated = el.value.length > 0;
          else field.populated = el.value.length > 0;
        }
        if (el.tag === 'select' && el.type === 'select-one' && Number.isSafeInteger(el.selectedIndex) && el.selectedIndex >= -1)
          field.selectedIndex = el.selectedIndex;
        else if (el.tag === 'select' && el.type === 'select-one' && typeof el.value === 'string' && el.value.length < 300 &&
                 Array.isArray(el.options) && el.options.length < 80) {
          const indices = el.options.flatMap((option,i) => option?.value === el.value ? [i] : []);
          if (indices.length === 1) field.selectedIndex = indices[0];
        }
      }
      rows.push({frame:frame.frame,field});
    }
  }
  // Options have their own contiguous cursor range. No DOM association is
  // asserted between a frame's options and any of its comboboxes.
  return rows.sort((a,b) => Number(a.field.role==='option') - Number(b.field.role==='option') ||
    Number(b.field.required === true) - Number(a.field.required === true));
}

// A failed sibling frame does not invalidate fields observed in other frames.
// Keep contradictory or malformed frame identities out of this successful view.
function validUnobservedFrameErrors(page) {
  if (!Array.isArray(page?.frames)) return false;
  if (page.frameErrors == null) return true;
  if (!Array.isArray(page.frameErrors)) return false;
  const seen = new Set((page.frames || []).map(frame => frame?.frame));
  for (const failure of page.frameErrors) {
    if (!failure || typeof failure.frame !== 'string' || !failure.frame || failure.frame.length > 200 ||
        typeof failure.error !== 'string' || !failure.error || seen.has(failure.frame)) return false;
    seen.add(failure.frame);
  }
  return true;
}

function partialFormObservationCoverage(page) {
  if (!validUnobservedFrameErrors(page) || !page.frameErrors?.length) return null;
  const failures = page.frameErrors.slice(0,8);
  return {complete:false,observedFrameCount:page.frames.length,unavailableFrameCount:page.frameErrors.length,
    frameErrors:failures.map(({frame,error}) => ({frame,error:error.slice(0,256)})),
    ...(page.frameErrors.length > failures.length ? {omittedFrameErrors:page.frameErrors.length-failures.length} : {}),
    ...(failures.some(failure => failure.error.length > 256) ? {truncatedErrorText:true} : {}),
    notice:'Only successfully observed frames are indexed. Complete marks the end of retained fields; unavailable frames may contain additional fields.'};
}

function nativeFormArchive(page) {
  // Form paging reads saved observations. A receipt authorizes a later mutation
  // and is absent on valid initial snapshots; it is not proof that fields exist.
  // Preserve a supplied receipt exactly and reject malformed capability metadata.
  return page?.browser==='relay' && typeof page.tabId==='string' && ID.test(page.tabId) &&
    typeof page.documentId==='string' && page.documentId.startsWith(page.tabId+':') &&
    /^\d{1,16}$/.test(page.documentId.slice(page.tabId.length+1)) &&
    (!Object.hasOwn(page,'observationReceipt') || typeof page.observationReceipt==='string' &&
      page.observationReceipt.startsWith('obs-') && ID.test(page.observationReceipt.slice(4))) &&
    !page.navigationUnsettled &&
    typeof page.url==='string' && page.url.length>0 && page.url.length<=2000 &&
    !page.error && !page.code && !page.navigationError && !page.externalHandoff && page.success!==false &&
    validUnobservedFrameErrors(page) && !page.externalContext &&
    Array.isArray(page.frames) && page.frames.every(frame=>frame && Array.isArray(frame.elements) &&
      typeof frame.frame==='string' && frame.frame.length>0 && frame.frame.length<=200 && !frame.error && !frame.protectedContent);
}

function discoveryContinuation(reference, nextStart) {
  return {tool:'relay_context_page', arguments:{action:'discovery_items', reference, startItem:nextStart}};
}

function withDiscoveryItems(text, page, maxBytes) {
  if (!nativeFormArchive(page)) return text;
  const base = JSON.parse(text);
  const reference = base.reference;
  if (!reference || Object.hasOwn(base,'discoveryItems')) return text;
  const index = browserDiscoveryItems(page);
  if (!index) return text;
  // Keep all action receipts, control identities and form guidance. Free the
  // generic JSON head/tail preview before squeezing complete entry summaries.
  if (base.preview) {
    delete base.preview.head;
    delete base.preview.tail;
  }
  if (index.items.every(item => item.excerpt) &&
      Buffer.byteLength(JSON.stringify({...base,discoveryItems:index})) > maxBytes) delete base.visibleTextExcerpt;
  const available = maxBytes - Buffer.byteLength(JSON.stringify(base)) - 25;
  let discoveryItems = index;
  let continuation = discoveryContinuation(reference, index.totalItems);
  if (Buffer.byteLength(JSON.stringify(discoveryItems)) > available || index.nextStart !== null) {
    const reserve = Buffer.byteLength(JSON.stringify({nextDiscoveryCallTemplate:continuation})) + 1;
    discoveryItems = browserDiscoveryItems(page, {maxBytes:Math.min(6000,available - reserve)});
  }
  if (!discoveryItems) return text;
  if (discoveryItems.nextStart !== null)
    base.nextDiscoveryCallTemplate = discoveryContinuation(reference, discoveryItems.nextStart);
  base.discoveryItems = discoveryItems;
  const projected = JSON.stringify(base);
  return Buffer.byteLength(projected) <= maxBytes ? projected : text;
}

function withObservedPageSources(text, page, maxBytes) {
  if (!nativeFormArchive(page) || page.protectedContent || page.pendingInteraction || page.loading || page.interactionSettling) return text;
  const view = JSON.parse(text);
  if (!view.reference) return text;
  // The document title identifies this source even when there are no links.
  // Use only the native top-level title and keep existing action and form data.
  if (!Object.hasOwn(view,'title') && typeof page.title === 'string' && page.title.trim() && page.title.length <= 300) {
    const titled = {...view,title:page.title};
    const excess = Buffer.byteLength(JSON.stringify(titled)) - maxBytes;
    if (excess > 0 && typeof view.visibleTextExcerpt?.text === 'string') {
      const originalBytes = Buffer.byteLength(JSON.stringify(view.visibleTextExcerpt.text)) - 2;
      if (originalBytes > excess) titled.visibleTextExcerpt = visibleTextExcerpt(page, originalBytes - excess);
    }
    const projected = JSON.stringify(titled);
    if (Buffer.byteLength(projected) <= maxBytes) {
      Object.assign(view,titled);
      text = projected;
    }
  }
  if (Object.hasOwn(view,'observedLinks')) return text;
  const observed = browserObservedLinks(page, view.discoveryItems?.items);
  const descriptions = new Map(observed.filter(link => link.description).map(link => [link.href,link.description]));
  const links = observed.map(({description,...link}) => link);
  if (!links.length) return text;

  // Keep form, control, filter and collection evidence ahead of optional links.
  // Only the generic raw prefix/suffix can yield space. It remains in the archive.
  const available = maxBytes - Buffer.byteLength(JSON.stringify(view)) - 40;
  const hasPreview = typeof view.preview?.head === 'string' || typeof view.preview?.tail === 'string';
  if (hasPreview && Math.min(2400, Buffer.byteLength(JSON.stringify(links.slice(0, 6)))) > available) {
    delete view.preview.head;
    delete view.preview.tail;
  }
  const budget = Math.min(2400, maxBytes - Buffer.byteLength(JSON.stringify(view)) - 40);
  const rows = [];
  let remaining = budget - 2;
  for (const link of links) {
    const cost = Buffer.byteLength(JSON.stringify(link)) + (rows.length ? 1 : 0);
    if (cost > remaining) continue;
    rows.push(link);
    remaining -= cost;
    if (rows.length === 6) break;
  }
  if (!rows.length) return text;
  // Spend only the bytes left after preserving the same literal destinations.
  for (const row of rows) {
    const description = descriptions.get(row.href);
    if (!description) continue;
    const extra = Buffer.byteLength(JSON.stringify({description})) - 1;
    if (extra <= remaining) {
      row.description = description;
      remaining -= extra;
    }
  }
  view.observedLinks = {items:rows, omitted:links.length - rows.length};
  const projected = JSON.stringify(view);
  return Buffer.byteLength(projected) <= maxBytes ? projected : text;
}

function withFormFields(text, page, maxBytes) {
  const rows = browserFormFields(page);
  if (!rows?.length) return text;
  const view = JSON.parse(text);
  const detail = view.browserObservation || view;
  if (!Array.isArray(detail.frames) || detail.documentId !== page.documentId || detail.tabId !== page.tabId ||
      Object.hasOwn(view,'formFields') || Object.hasOwn(view,'formFieldsCallTemplate')) return text;
  const detailed = new Map(detail.frames.map(f => [f.frame,new Map((f.elements || []).map(el => [el.ref,el]))]));
  // If the page has a detailed browser observation, its primary-frame passage
  // already supplies human-readable text. Prefer fields to repeating raw JSON
  // head/tail snippets on a dense form; the complete source is archived.
  if (rows.length > 24 && view.browserObservation && view.visibleTextExcerpt && view.preview) {
    delete view.preview.head;
    delete view.preview.tail;
  }
  const defaults = {tag:'input',disabled:false,type:'text'};
  if (typeof rows[0].field.required === 'boolean') defaults.required = rows[0].field.required;
  const observationCoverage=partialFormObservationCoverage(page);
  const forms = {total:rows.length,included:0,defaults,frames:[],...(observationCoverage?{observationCoverage}:{})};
  const pageable=nativeFormArchive(page);
  const optionStart=rows.findIndex(row=>row.field.role==='option');
  if (optionStart!==-1) {
    if (pageable) forms.optionStartField=optionStart;
    forms.optionCount=rows.length-optionStart;
  }
  const out = {...view,formFields:forms};
  const continuation = {tool:'relay_context_page',arguments:{action:'form_fields',reference:view.reference,startField:0}};
  const cursorReservation = Buffer.byteLength(JSON.stringify({formFieldsCallTemplate:continuation})) + 12;
  // Reserve the complete cursor initially; release that reservation if the last
  // row fits. A prefix cursor always identifies the next ordered field.
  let remaining = maxBytes - Buffer.byteLength(JSON.stringify(out)) - 12;
  if (remaining < cursorReservation) return text;
  const groups = new Map();
  for (const {frame,field} of rows) {
    const row = {ref:field.ref};
    const prior = detailed.get(frame)?.get(field.ref);
    for (const [key,value] of Object.entries(field)) {
      if (key === 'ref' || prior?.[key] === value || (!prior && defaults[key] === value)) continue;
      row[key] = value;
    }
    for (const key of Object.keys(defaults)) if (!(key in field) && prior?.[key] === undefined) row[key] = null;
    const group = groups.get(frame) || {frame,fields:[]};
    const cost = Buffer.byteLength(JSON.stringify(row)) + 1 +
      (groups.has(frame) ? 0 : Buffer.byteLength(JSON.stringify(group)) + 1);
    const reserve = forms.included + 1 === rows.length ? 0 : cursorReservation;
    if (cost + reserve > remaining) break;
    if (!groups.has(frame)) { groups.set(frame,group); forms.frames.push(group); }
    group.fields.push(row);
    forms.included++;
    remaining -= cost;
  }
  if (forms.included < forms.total && pageable) {
    continuation.arguments.startField = forms.included;
    out.formFieldsCallTemplate = continuation;
  }
  const result = JSON.stringify(out);
  return Buffer.byteLength(result) <= maxBytes ? result : text;
}

// Include primary-frame text alongside controls so a paged result can answer
// ordinary content questions without a second archive lookup.
function visibleTextExcerpt(page, maxBytes = 1800) {
  if (page?.protectedContent || page?.pendingInteraction || page?.navigationUnsettled) return null;
  const frame = page?.frames?.[0];
  if (typeof frame?.frame !== 'string' || frame.frame.length > 200 ||
      typeof frame.text !== 'string' || !frame.text || frame.error || frame.protectedContent) return null;
  let text = '';
  let bytes = 0;
  for (const character of frame.text) {
    const cost = Buffer.byteLength(JSON.stringify(character)) - 2;
    if (bytes + cost > maxBytes) break;
    text += character;
    bytes += cost;
  }
  return {frame: frame.frame, text, truncated: text.length < frame.text.length};
}

// Keep DOM ancestry useful when the full page is archived. This consumes one
// additional bounded budget for the entire model-visible result, not per frame.
function compactBrowserStructures(page, frames) {
  const limits = { maxNodes: 80, maxBytes: 3000, byteUnit: 'UTF-8 bytes added to projected frames', scope: 'model-result' };
  let remainingBytes = limits.maxBytes, remainingNodes = limits.maxNodes, included = 0;
  const attributes = new Set(['id','class','role','type','name','form','for','aria-label','aria-labelledby','aria-describedby','aria-controls','aria-expanded','aria-selected','aria-checked','aria-required','aria-disabled','aria-readonly','required','disabled','readonly']);
  const id = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value);
  for (let i = 0; i < Math.min(30, page.frames.length); i++) {
    const source = page.frames[i], original = source?.structure;
    if (!Array.isArray(original?.nodes) || typeof source.frame !== 'string' || source.frame.length > 200) continue;
    const before = frames.get(i), base = before || { frame: source.frame, elements: [] };
    const allowedRefs = new Set(base.elements.map(element => element.ref)), nodes = new Map();
    for (const raw of original.nodes.slice(0,400)) {
      if (!raw || !id(raw.id) || raw.parentId !== null && !id(raw.parentId) || !['element','shadow-root'].includes(raw.kind) || nodes.has(raw.id)) continue;
      const node = { id: raw.id, parentId: raw.parentId, kind: raw.kind };
      for (const key of ['tag','role','name','text']) if (typeof raw[key] === 'string') node[key] = raw[key].slice(0, ['tag','role'].includes(key) ? 40 : 160).replace(/[\uD800-\uDBFF]$/, '');
      if (typeof raw.ref === 'string' && allowedRefs.has(raw.ref)) node.ref = raw.ref;
      if (raw.attributes && typeof raw.attributes === 'object') {
        const entries = Object.entries(raw.attributes).filter(([key,value]) => attributes.has(key) && typeof value === 'string').slice(0,12);
        if (entries.length) node.attributes = Object.fromEntries(entries.map(([key,value]) => [key,value.slice(0,120).replace(/[\uD800-\uDBFF]$/, '')]));
      }
      nodes.set(node.id, node);
    }
    const selected = new Map(), parentFrame = source.parentFrame === null || typeof source.parentFrame === 'string' && source.parentFrame.length <= 200 ? source.parentFrame : null;
    const makeFrame = values => ({ ...base, parentFrame, structure: { nodes: values, truncated: true, limits } });
    const beforeBytes = before ? Buffer.byteLength(JSON.stringify(before),'utf8') : 0;
    const cost = values => Buffer.byteLength(JSON.stringify(makeFrame(values)),'utf8') - beforeBytes;
    if (cost([]) > remainingBytes) continue;
    const ordered = [...nodes.values()].sort((a,b) => Number(allowedRefs.has(b.ref)) - Number(allowedRefs.has(a.ref)));
    for (const node of ordered) {
      const chain = [], seen = new Set(); let cursor = node, valid = true;
      while (cursor && !selected.has(cursor.id)) {
        if (seen.has(cursor.id) || chain.length > 20) { valid = false; break; }
        seen.add(cursor.id); chain.unshift(cursor);
        if (cursor.parentId === null) break;
        cursor = nodes.get(cursor.parentId);
        if (!cursor) { valid = false; break; }
      }
      if (!valid || !chain.length || selected.size + chain.length > remainingNodes) continue;
      const candidate = [...selected.values(), ...chain];
      if (cost(candidate) > remainingBytes) continue;
      for (const item of chain) selected.set(item.id, item);
    }
    const next = makeFrame([...selected.values()]);
    remainingBytes -= cost(next.structure.nodes); remainingNodes -= selected.size;
    frames.set(i,next); included++;
  }
  return included ? { partial: true, limits, used: { nodes: limits.maxNodes - remainingNodes, bytes: limits.maxBytes - remainingBytes } } : null;
}

// Include exact actionable control identities with a paged browser result.
// This is an explicitly partial observation, not a new DOM inspection.
// This is descriptive frame-local UI context. Only refs delivered in the
// projected controls remain actionable; region IDs never become input refs.
function compactInteractionContext(value) {
  if (!value || value.scope !== 'frame-local' || !Array.isArray(value.regions)) return null;
  const projected = { scope: 'frame-local', regions: [], partial: true };
  if (typeof value.focusedRef === 'string' && value.focusedRef.length <= 200) projected.focusedRef = value.focusedRef;
  if (value.truncated === true) projected.truncated = true;
  for (const region of value.regions.slice(0, 8)) {
    if (!region || typeof region.id !== 'string' || region.id.length > 80) continue;
    const record = { id: region.id };
    for (const key of ['tag','role','name','source'])
      if (typeof region[key] === 'string' && region[key].length <= 120) record[key] = region[key];
    if (Buffer.byteLength(JSON.stringify({ ...projected, regions: [...projected.regions, record] }), 'utf8') > 1600) break;
    projected.regions.push(record);
  }
  const ids = new Set(projected.regions.map(region => region.id));
  for (const relation of (Array.isArray(value.relationships) ? value.relationships : []).slice(0, 16)) {
    if (typeof relation?.controllerRef !== 'string' || relation.controllerRef.length > 200 ||
        !['aria-controls','aria-owns'].includes(relation.attribute) || !ids.has(relation.region)) continue;
    const record = { controllerRef: relation.controllerRef, attribute: relation.attribute, region: relation.region };
    const relationships = [...(projected.relationships || []), record];
    if (Buffer.byteLength(JSON.stringify({ ...projected, relationships }), 'utf8') > 2000) break;
    projected.relationships = relationships;
  }
  if (Array.isArray(value.diagnosticFailures)) projected.diagnosticFailures = value.diagnosticFailures.slice(0, 4)
    .filter(item => typeof item?.stage === 'string' && item.stage.length <= 80 && typeof item?.category === 'string' && item.category.length <= 80)
    .map(({stage, category}) => ({stage, category}));
  return projected;
}

export function compactBrowserObservation(text) {
  let page;try{page=JSON.parse(text);}catch{return null;}
  if(!page||page.protectedContent===true||page.pendingInteraction||page.navigationUnsettled||!Array.isArray(page.frames)
    ||typeof page.tabId!=='string'||typeof page.documentId!=='string'||typeof page.url!=='string')return null;
  if(page.tabId.length>200||page.documentId.length>200||page.url.length>2000)return null;
  const projected={tabId:page.tabId,documentId:page.documentId,url:page.url,
    ...(/^obs-[a-f0-9-]{36}$/.test(page.observationReceipt||'') ? {observationReceipt:page.observationReceipt} : {}),
    frames:[],partial:true,
    notice:'Bounded subset of exact observed controls. Values and options are omitted; use the archive for those and other controls. Reinspect if the document or control changes.'};
  const candidates=[], contexts=new Map();
  for(let i=0;i<Math.min(30,page.frames.length);i++){
    const frame=page.frames[i];if(!Array.isArray(frame?.elements)||typeof frame.frame!=='string'||frame.frame.length>200)continue;
    const context=compactInteractionContext(frame.interactionContext);
    if(context)contexts.set(i,context);
    const regionIds=new Set(context?.regions.map(region=>region.id)||[]);
    for(const e of frame.elements.slice(0,400)){
      if(!e||typeof e.ref!=='string'||e.ref.length>200||typeof e.name!=='string'||e.name.length>300||e.disabled===true)continue;
      const priority=e.uploadOnly||e.type==='file'?0:['input','textarea','select'].includes(e.tag)?1:['button','combobox','checkbox','radio'].includes(e.role)?2:e.role==='link'?3:4;
      const region=typeof e.interactionRegion==='string'&&regionIds.has(e.interactionRegion)?e.interactionRegion:null;
      const rank=e.focused===true?0:region?1:2;
      if(priority===4&&rank===2)continue;
      const control={ref:e.ref,name:e.name};for(const key of ['role','tag','type','required','disabled','uploadOnly','hidden','checked','expanded']){const value=e[key];if(typeof value==='boolean'||typeof value==='string'&&value.length<=100)control[key]=value;}
      if(e.focused===true)control.focused=true;
      if(region)control.interactionRegion=region;
      for(const key of ['pointerObservation','dialogContext'])if(Object.hasOwn(e,key))control[key]=e[key];
      candidates.push({i,priority,rank,control});
    }
  }
  candidates.sort((a,b)=>a.rank-b.rank||a.priority-b.priority||a.i-b.i);
  // Retain current focus, region controls and a mixed set of ordinary actions.
  // Background forms must not displace the popup's observed dismiss control.
  const isButton=({control})=>control.role==='button'||control.tag==='button'||['submit','reset'].includes(control.type);
  const focused=candidates.filter(c=>c.rank===0);
  const regionButtons=candidates.filter(c=>c.rank===1&&isButton(c)).slice(0,4);
  const regionRoots=candidates.filter(c=>c.rank===1&&['dialog','alertdialog','listbox','menu'].includes(c.control.role)).slice(0,4);
  const firstButtons=candidates.filter(isButton).slice(0,4);
  const firstUploads=candidates.filter(c=>c.priority===0).slice(0,4);
  const first=[...new Set([...focused,...regionButtons,...regionRoots,...firstUploads,...firstButtons])], prefer=new Set(first);
  const ordered=[...first,...candidates.filter(c=>!prefer.has(c))];
  const frameView=i=>({frame:page.frames[i].frame,elements:[],...(contexts.has(i)?{interactionContext:contexts.get(i)}:{})});
  const frames=new Map();let remaining=5200-Buffer.byteLength(JSON.stringify(projected),'utf8'),count=0;
  for(const {i,control} of ordered){if(count>=24)break;const cost=Buffer.byteLength(JSON.stringify(control),'utf8')+8+(frames.has(i)?0:Buffer.byteLength(JSON.stringify(frameView(i)),'utf8')+8);if(cost>remaining)continue;
    if(!frames.has(i))frames.set(i,frameView(i));frames.get(i).elements.push(control);remaining-=cost;count++;
  }
  for(const [i,context] of contexts){
    if(!frames.has(i)&&(context.regions.length||context.diagnosticFailures?.length)){
      const cost=Buffer.byteLength(JSON.stringify(frameView(i)),'utf8')+8;
      if(cost<=remaining){frames.set(i,frameView(i));remaining-=cost;}
    }
    const frame=frames.get(i);if(!frame)continue;
    const refs=new Set(frame.elements.map(control=>control.ref));
    if(!refs.has(context.focusedRef))delete context.focusedRef;
    if(context.relationships){context.relationships=context.relationships.filter(relation=>refs.has(relation.controllerRef));if(!context.relationships.length)delete context.relationships;}
  }
  const structureProjection = compactBrowserStructures(page, frames);
  if(!count && !structureProjection && !frames.size)return null;
  if (structureProjection) {
    projected.structureProjection = structureProjection;
    projected.notice = 'Bounded current controls and DOM ancestry. Structure IDs describe this observation only; use only delivered control refs for input. The complete observation remains in the archive.';
  }
  projected.frames=structureProjection ? [...frames].sort((a,b)=>a[0]-b[0]).map(([,frame])=>frame) : [...frames.values()];return projected;
}


const COMPACT_TAB_FIELDS = ['tabId', 'url', 'documentId', 'folderId', 'parentTabId', 'active', 'inUse', 'inUseBy', 'suspended', 'dormant', 'crashed', 'protectedContent', 'purpose', 'observationReceipt', 'observationState', 'uncertainEffects', 'ownershipKind'];

function summarizeInheritedEffects(effects) {
  if (!effects || typeof effects !== 'object' || Array.isArray(effects)) return effects;
  const sources = Array.isArray(effects.sources) ? effects.sources : [];
  const operationCount = sources.reduce((sum, src) => sum + (Array.isArray(src?.operations) ? src.operations.length : 0), 0);
  return {
    uncertain: Boolean(effects.uncertain),
    sourceCount: sources.length,
    operationCount,
  };
}

function compactTabSummary(tab) {
  if (!tab || typeof tab !== 'object' || Array.isArray(tab)) return tab;
  const summary = {};
  for (const key of COMPACT_TAB_FIELDS) {
    if (Object.hasOwn(tab, key) && tab[key] !== undefined) summary[key] = tab[key];
  }
  if (typeof tab.title === 'string') {
    summary.title = tab.title.length > 160 ? tab.title.slice(0, 157) + '...' : tab.title;
  }
  if (tab.owner && typeof tab.owner === 'object' && !Array.isArray(tab.owner)) {
    summary.owner = Object.fromEntries(
      ['taskId', 'nodeId', 'label'].filter(key => tab.owner[key] !== undefined).map(key => [key, tab.owner[key]])
    );
  }
  if (tab.inheritedEffects && typeof tab.inheritedEffects === 'object') {
    summary.inheritedEffects = summarizeInheritedEffects(tab.inheritedEffects);
  }
  return summary;
}

function compactTabInventoryResult(call, text, thresholdBytes = DEFAULT_THRESHOLD_BYTES) {
  if (call?.namespace || call?.name !== 'relay_browser' || typeof text !== 'string') return null;
  if (Buffer.byteLength(text, 'utf8') <= thresholdBytes) return null;
  const retained = retainedBrowserText(call.name, text);
  let page; try { page = JSON.parse(retained); } catch { return null; }
  if (!page || typeof page !== 'object' || Array.isArray(page) || page.protectedContent ||
      Array.isArray(page.frames) || !Array.isArray(page.tabs)) return null;
  if (['externalContext', 'reference', 'bytes', 'tool', 'contentIndex', 'searchCallTemplate',
       'nextAction', 'observationProjection'].some(key => Object.hasOwn(page, key))) return null;
  const projection = { ...page };
  const archivedFields = ['tabs[].inheritedEffects'];
  projection.tabs = page.tabs.map(compactTabSummary);
  if (projection.ownershipReceipt && typeof projection.ownershipReceipt === 'object' && !Array.isArray(projection.ownershipReceipt)) {
    const receipt = { ...projection.ownershipReceipt };
    if (receipt.inheritedEffects) {
      receipt.inheritedEffects = summarizeInheritedEffects(receipt.inheritedEffects);
      archivedFields.push('ownershipReceipt.inheritedEffects');
    }
    if (receipt.adoption && typeof receipt.adoption === 'object' && !Array.isArray(receipt.adoption) && receipt.adoption.inheritedEffects) {
      receipt.adoption = {
        ...receipt.adoption,
        inheritedEffects: summarizeInheritedEffects(receipt.adoption.inheritedEffects),
      };
      archivedFields.push('ownershipReceipt.adoption.inheritedEffects');
    }
    if (receipt.previousOwner && typeof receipt.previousOwner === 'object') {
      receipt.previousOwner = Object.fromEntries(
        ['taskId', 'nodeId', 'runId'].filter(k => receipt.previousOwner[k] !== undefined).map(k => [k, receipt.previousOwner[k]])
      );
    }
    projection.ownershipReceipt = receipt;
  }
  if (projection.browsers?.relay && Array.isArray(projection.browsers.relay.tabs)) {
    projection.browsers = {
      ...projection.browsers,
      relay: { ...projection.browsers.relay, tabs: projection.browsers.relay.tabs.map(compactTabSummary) },
    };
  }
  if (Array.isArray(projection.folders) && Buffer.byteLength(JSON.stringify(projection.folders), 'utf8') > 2048) {
    archivedFields.push('folders');
    projection.folders = projection.folders.slice(0, 12).map(folder =>
      folder && typeof folder === 'object'
        ? Object.fromEntries(['id', 'name', 'kind', 'taskId'].filter(k => folder[k] !== undefined).map(k => [k, folder[k]]))
        : folder
    );
  }
  projection.observationProjection = {
    partial: true,
    archivedFields,
    archivedTabCount: page.tabs.length,
    notice: 'Tab inventory metadata is compacted. The complete tab inventory and inheritedEffects remain in the archive.',
  };
  if (Buffer.byteLength(JSON.stringify(projection), 'utf8') > DEFAULT_THRESHOLD_BYTES - 1600) {
    // Keep active/target tab and up to 16 recent tabs if the tab count itself is very large.
    const keepId = typeof page.tabId === 'string' ? page.tabId : page.activeTab;
    const target = projection.tabs.find(t => t?.tabId === keepId);
    const others = projection.tabs.filter(t => t?.tabId !== keepId).slice(-15);
    projection.tabs = [...(target ? [target] : []), ...others];
    if (projection.browsers?.relay?.tabs) delete projection.browsers.relay.tabs;
    archivedFields.push('tabs');
    if (Buffer.byteLength(JSON.stringify(projection), 'utf8') > DEFAULT_THRESHOLD_BYTES - 1600) return null;
  }
  return { retained, projection };
}

function compactBatchResult(call, text, thresholdBytes = DEFAULT_THRESHOLD_BYTES) {
  if (call?.namespace || call?.name !== 'relay_batch' || typeof text !== 'string') return null;
  if (Buffer.byteLength(text, 'utf8') <= thresholdBytes) return null;
  let body; try { body = JSON.parse(text); } catch { return null; }
  if (!body || typeof body !== 'object' || Array.isArray(body) || !Array.isArray(body.steps)) return null;
  if (['externalContext', 'reference', 'bytes', 'tool', 'contentIndex', 'searchCallTemplate'].some(key => Object.hasOwn(body, key))) return null;
  const stepBudget = Math.max(1200, Math.floor((DEFAULT_THRESHOLD_BYTES - 2400) / Math.max(1, body.steps.length)));
  const steps = body.steps.map(step => {
    if (!step || typeof step !== 'object' || step.data === undefined) return step;
    const serialized = JSON.stringify(step.data);
    if (Buffer.byteLength(serialized, 'utf8') <= stepBudget) return step;
    const { data: _omitted, additionalText: _add, ...rest } = step;
    return {
      ...rest,
      dataOmittedForContextBudget: true,
      dataPreview: externalResultPreview(serialized),
    };
  });
  const projection = { ...body, steps };
  if (Buffer.byteLength(JSON.stringify(projection), 'utf8') > DEFAULT_THRESHOLD_BYTES - 1200) return null;
  return { retained: text, projection };
}

// Browser mutations can return the same large page observation as read/snapshot.
// Classify that payload by structure, not by action names. Only observational
// text/control lists and the repeated tab inventory are replaced; every other
// field (including receipts, uncertainty, warnings and diagnostics) is retained.
function compactBrowserPageResult(call, text) {
  if (call?.namespace || !['relay_browser', 'relay_page'].includes(call?.name) || typeof text !== 'string') return null;
  const retained = retainedBrowserText(call.name, text);
  let page; try { page = JSON.parse(retained); } catch { return null; }
  if (!page || typeof page !== 'object' || Array.isArray(page) || page.protectedContent ||
      !Array.isArray(page.frames) || typeof page.tabId !== 'string' ||
      typeof page.documentId !== 'string' || typeof page.url !== 'string' ||
      page.frames.some(frame => !frame || typeof frame !== 'object' || Array.isArray(frame)) ||
      new Set(page.frames.map(frame => frame.frame)).size !== page.frames.length ||
      (Object.hasOwn(page, 'tabs') && !Array.isArray(page.tabs))) return null;
  // A provider result already using archival metadata is not another raw page.
  if (['externalContext','reference','bytes','tool','contentIndex','searchCallTemplate',
       'nextAction','observationProjection'].some(key => Object.hasOwn(page,key))) return null;
  const observation = compactBrowserObservation(retained);
  const { frames: originalFrames, tabs, ...envelope } = page;
  const archivedFieldSet = new Set(['frames[].text', 'frames[].elements']);
  if (originalFrames.some(frame => frame.structure)) archivedFieldSet.add('frames[].structure');
  if (tabs) archivedFieldSet.add('tabs');
  const projectFrame = frame => {
    const projected = { ...frame };
    if (typeof frame.text === 'string') delete projected.text;
    for (const extraField of ['forms', 'semanticRecords', 'validation', 'observation']) {
      if (Object.hasOwn(frame, extraField)) {
        delete projected[extraField];
        archivedFieldSet.add('frames[].' + extraField);
      }
    }
    const observedFrame = observation?.frames.find(candidate => candidate.frame === frame.frame);
    if (Array.isArray(frame.elements)) projected.elements = observedFrame?.elements || [];
    if (frame.interactionContext) projected.interactionContext = observedFrame?.interactionContext
      || { scope: 'frame-local', regions: [], partial: true };
    if (frame.structure) projected.structure = observedFrame?.structure
      || { nodes: [], truncated: true, reason: 'model-context-budget' };
    return projected;
  };
  let frames = originalFrames.map(projectFrame);
  const buildProjection = frameList => ({
    ...envelope,
    frames: frameList,
    ...(observation?.structureProjection ? { structureProjection: observation.structureProjection } : {}),
    observationProjection: {
      partial: true,
      archivedFields: [...archivedFieldSet],
      originalControlCount: originalFrames.reduce((sum,frame) => sum + (Array.isArray(frame.elements) ? frame.elements.length : 0), 0),
      returnedControlCount: frameList.reduce((sum,frame) => sum + (Array.isArray(frame.elements) ? frame.elements.length : 0), 0),
      ...(tabs ? { archivedTabCount: tabs.length } : {}),
      ...(frameList.length < originalFrames.length ? { archivedFrameCount: originalFrames.length - frameList.length } : {}),
      notice: 'Only the repeated page observation is partial. Original action receipts, outcome state, warnings and diagnostics are unchanged. The complete redacted result is archived.',
    },
  });
  let projection = buildProjection(frames);
  if (Buffer.byteLength(JSON.stringify(projection),'utf8') > DEFAULT_THRESHOLD_BYTES - 1600 && frames.length > 1) {
    // Keep frames that carry projected controls, interactionContext, errors, or the primary frame.
    const primaryFrame = originalFrames[0]?.frame;
    const filtered = frames.filter(f =>
      f.frame === primaryFrame || f.elements?.length || f.interactionContext?.regions?.length || f.error || f.protectedContent
    );
    if (filtered.length && filtered.length < frames.length) {
      archivedFieldSet.add('frames[]');
      frames = filtered;
      projection = buildProjection(frames);
    }
  }
  // Never meet a context budget by truncating authoritative outcome fields.
  // Leave room for the archive reference and retrieval contract added below.
  if (Buffer.byteLength(JSON.stringify(projection),'utf8') > DEFAULT_THRESHOLD_BYTES - 1600) return null;
  const excerpt = visibleTextExcerpt(page);
  if (excerpt && !Object.hasOwn(projection,'visibleTextExcerpt') &&
      Buffer.byteLength(JSON.stringify({...projection,visibleTextExcerpt:excerpt})) <= DEFAULT_THRESHOLD_BYTES - 1600)
    projection.visibleTextExcerpt = excerpt;
  return { retained, projection };
}


// A select accepts the option value, which can differ from its visible label.
// Recover the mapping from the refused control in the fresh observation only.
function withSelectRecoveryOptions(call, body, view, output) {
  const recovery = body.recovery;
  const page = recovery?.observation;
  if (body.code !== 'BROWSER_SELECT_VALUE_UNAVAILABLE' || body.inputDispatched !== false ||
      body.actionDispatched === true || !page || Object.hasOwn(recovery, 'selectOptions') ||
      page.protectedContent || page.pendingInteraction || page.loading || page.interactionSettling ||
      recovery.navigationUnsettled || page.navigationUnsettled || page.navigationError || page.externalHandoff ||
      page.fieldValueState || page.inputWarning) return output;
  let args = call.arguments ?? call.input;
  if (typeof args === 'string') {
    try { args = JSON.parse(args); } catch { return output; }
  }
  if (args?.action !== 'select' || typeof args.value !== 'string' || typeof args.ref !== 'string' || !args.ref ||
      !page.documentId || !page.tabId || page.tabId !== args.tabId ||
      (args.expectedDocumentId !== undefined && args.expectedDocumentId !== page.documentId) ||
      (args.expectedUrl !== undefined && args.expectedUrl !== page.url)) return output;

  const matches = page.frames.flatMap(frame => (Array.isArray(frame?.elements) ? frame.elements : [])
    .filter(field => field?.ref === args.ref).map(field => ({frame, field})));
  if (matches.length !== 1) return output;
  const {frame, field} = matches[0];
  if (typeof frame.frame !== 'string' || !frame.frame || frame.error || frame.protectedContent ||
      field.tag !== 'select' || field.type === 'password' || field.disabled || field.hidden ||
      /one.time|verification code|security code|\botp\b/i.test(field.name || '') ||
      !Array.isArray(field.options) || !field.options.length ||
      !field.options.every(option => typeof option?.label === 'string' && typeof option.value === 'string')) return output;

  const options = field.options.map(({label, value}) => ({label, value}));
  const selectOptions = {frame: frame.frame, ref: field.ref, observedCount: options.length, options: []};
  const response = {...view, recovery: {...view.recovery, selectOptions}};
  let remaining = DEFAULT_THRESHOLD_BYTES - Buffer.byteLength(JSON.stringify(response));
  if (remaining < 0) return output;
  const included = new Set();
  // Spend the remaining bytes on exact label matches first. Render chosen
  // pairs in DOM order and never truncate a label or an opaque value.
  for (const option of [...options].sort((a, b) => Number(b.label === args.value) - Number(a.label === args.value))) {
    const size = Buffer.byteLength(JSON.stringify(option)) + Number(included.size > 0);
    if (size <= remaining) {
      included.add(option);
      remaining -= size;
    }
  }
  selectOptions.options = options.filter(option => included.has(option));
  return JSON.stringify(response);
}

// Failed browser inputs can include the full page again as recovery evidence.
// Bound only that observation after its complete failure archive is durable.
function compactBrowserFailureText(call, text, saved, contentIndex) {
  if (call?.namespace || call?.name !== 'relay_browser' || typeof text !== 'string' ||
      Buffer.byteLength(text,'utf8') <= DEFAULT_THRESHOLD_BYTES) return null;
  const retained = retainedFailureText(call.name,text);
  let body;try { body=JSON.parse(retained); } catch { return null; }
  if (!body || typeof body!=='object' || Array.isArray(body) ||
      ['externalContext','reference','bytes','tool','contentIndex','searchCallTemplate','failureProjection'].some(key=>Object.hasOwn(body,key))) return null;
  const project = page => {
    if (!page || !Array.isArray(page.frames)) return null;
    // The form's field-name inventory duplicates its observed controls. It is
    // source content, not an operation outcome; retain it in the full archive.
    let archivedForms=0;
    const frames=page.frames.map(frame=>{
      if (!frame || !Array.isArray(frame.forms) || !frame.forms.length) return frame;
      const {forms,...rest}=frame;archivedForms+=forms.length;return rest;
    });
    const compact=compactBrowserPageResult(call,JSON.stringify({...page,frames}));
    if (!compact) return null;
    if (archivedForms) {
      compact.projection.observationProjection.archivedFields.push('frames[].forms');
      compact.projection.observationProjection.archivedFormCount=archivedForms;
    }
    return compact.projection;
  };
  let projected=project(body),nested=false;
  if (!projected && body.recovery && typeof body.recovery==='object' && !Array.isArray(body.recovery)) {
    const observation=project(body.recovery.observation);
    if (observation) { projected={...body,recovery:{...body.recovery,observation}}; nested=true; }
  }
  if (!projected) return null;
  const view={...projected,externalContext:true,reference:saved.reference,bytes:saved.bytes,
    tool:call.name,contentIndex,searchCallTemplate:searchCallTemplate(saved.reference),
    failureProjection:{partial:true,
      notice:'Only the repeated page observation is partial. The original failure and dispatch status are unchanged; this is not completed-effect evidence.',
      nextAction:'Inspect the original failure and included recovery observation. Retrieve omitted controls or diagnostics with relay_context_page search using the exact archive reference. Reobserve changed controls before input.'}};
  let output=JSON.stringify(view);
  if (Buffer.byteLength(output,'utf8')>DEFAULT_THRESHOLD_BYTES) {
    const page=nested ? view.recovery.observation : view;
    const original=nested ? body.recovery.observation : body;
    // Optional source text must yield to the original failure envelope.
    // Do not remove a field already supplied by the native response.
    if (Object.hasOwn(page,'visibleTextExcerpt')&&!Object.hasOwn(original,'visibleTextExcerpt')) {
      delete page.visibleTextExcerpt;output=JSON.stringify(view);
    }
  }
  // Preserve large authoritative diagnostics in full rather than shortening
  // the error, operation identity, dispatch certainty or unknown effect.
  if (Buffer.byteLength(output,'utf8') > DEFAULT_THRESHOLD_BYTES) return null;
  return nested ? withSelectRecoveryOptions(call, body, view, output) : output;
}

function comboboxOptions(frame, field) {
  if (field.expanded === false || field.expanded === 'false') return [];
  const context = compactInteractionContext(frame.interactionContext);
  if (!context?.relationships || context.truncated || context.diagnosticFailures?.length) return [];
  const listboxes = new Set(context.regions.filter(region => region.role === 'listbox').map(region => region.id));
  const otherControllers = new Set(frame.interactionContext.relationships
    .filter(relation => relation && relation.controllerRef !== field.ref).map(relation => relation.region));
  const linked = new Set(context.relationships
    .filter(relation => relation.controllerRef === field.ref && listboxes.has(relation.region) && !otherControllers.has(relation.region))
    .map(relation => relation.region));
  return frame.elements.filter(element => element?.role === 'option' && linked.has(element.interactionRegion) &&
    element.disabled !== true && element.hidden !== true && typeof element.ref === 'string' && element.ref.length > 0 && element.ref.length <= 200 &&
    typeof element.name === 'string' && element.name.trim() && element.name.length <= 300)
    .slice(0,8).map(({ref,name,role,selected}) => ({ref,name,role,...(typeof selected === 'boolean' ? {selected} : {})}));
}

// Successful field-edit results include a complete repeated page snapshot.
// Keep the original response in the task archive and preserve the exact
// operation receipt and current identity in a small model-facing projection.
// Never project a submission, navigation, authentication or pending dialog.
export function compactBrowserFieldReceipt(call,text) {
  if(call?.namespace||call?.name!=='relay_browser')return null;
  let args=call.arguments??call.input??{},page;
  try {if(typeof args==='string')args=JSON.parse(args);page=JSON.parse(text);}catch{return null;}
  if(!['fill','select'].includes(args?.action)||typeof args.ref!=='string'||!page||!Array.isArray(page.frames)||page.protectedContent||page.pendingInteraction||
     page.fieldValueState||page.navigationUnsettled||page.navigationError||page.inputWarning||page.frameErrors?.length||page.actionDispatched===false||typeof page.tabId!=='string'||
     page.tabId!==args.tabId||typeof page.documentId!=='string'||typeof page.url!=='string'||
     (args.expectedUrl!==undefined&&args.expectedUrl!==page.url)||(args.expectedDocumentId!==undefined&&args.expectedDocumentId!==page.documentId))return null;
  const receipt=page.receipt;
  if(!receipt||typeof receipt!=='object'||Array.isArray(receipt))return null;
  // Preserve the driver receipt verbatim only for the bounded native field
  // operation shape. Never shorten a non-field or potentially consequential receipt.
  const keys=Object.keys(receipt);
  if(args.action==='fill'?(receipt.filled!==true||keys.some(k=>!['filled','characters','input'].includes(k)))
      :(keys.some(k=>!['selected','value','label','input'].includes(k))||!Object.hasOwn(receipt,'selected')))return null;
  if(Buffer.byteLength(JSON.stringify(receipt),'utf8')>1000)return null;
  const found=page.frames.flatMap(frame=>(Array.isArray(frame?.elements)?frame.elements:[]).filter(e=>e?.ref===args.ref).map(e=>({frame,e})));
  if(found.length!==1)return null;
  const {frame,e}=found[0]; if(e.type==='password'||typeof frame.frame!=='string')return null;
  let fieldNormalization;
  if (Object.hasOwn(page,'fieldNormalization')) {
    const value=page.fieldNormalization;
    if (args.action!=='fill' || !value || typeof value!=='object' || Array.isArray(value) ||
        !['telephone-formatting','spinbutton-integer-formatting'].includes(value.kind) ||
        Object.keys(value).some(key=>!['kind','requestedCharacters','observedCharacters'].includes(key)) ||
        ![value.requestedCharacters,value.observedCharacters].every(count=>Number.isSafeInteger(count)&&count>=0)) return null;
    fieldNormalization={kind:value.kind,requestedCharacters:value.requestedCharacters,observedCharacters:value.observedCharacters};
  }
  const field={ref:e.ref};for(const k of ['name','role','tag','type','required','disabled','checked','value']) {
    const v=e[k];if(typeof v==='boolean'||typeof v==='string'&&v.length<=512)field[k]=v;
  }
  if (Number.isSafeInteger(e.maxLength) && e.maxLength >= 0) field.maxLength=e.maxLength;
  for(const key of ['pointerObservation','dialogContext'])if(Object.hasOwn(e,key))field[key]=e[key];
  const elements=[field];
  let nextAction;
  if (args.action === 'fill' && e.role === 'combobox' && e.tag !== 'select') {
    if ([true,false,'true','false'].includes(e.expanded)) field.expanded=e.expanded;
    if (typeof e.focused === 'boolean') field.focused=e.focused;
    const options=comboboxOptions(frame,field);
    elements.push(...options);
    if (options.length) nextAction='Compare the observed choices. If a listed choice is required, click the matching option by ref and verify the selection before moving on.';
    else if (field.expanded === false || field.expanded === 'false') nextAction='The combobox is closed. If a listed choice is required, open the combobox using its field ref, inspect its choices and select the matching option. Typing can leave the choice unfinished.';
    else nextAction='If this field requires a listed choice, inspect the combobox for current options and select the matching option by ref. Typing can leave the choice unfinished.';
  }
  return {tabId:page.tabId,documentId:page.documentId,url:page.url,
    ...(/^obs-[a-f0-9-]{36}$/.test(page.observationReceipt||'') ? {observationReceipt:page.observationReceipt} : {}),
    receipt,...(fieldNormalization?{fieldNormalization}:{}),frames:[{frame:frame.frame,elements}],partial:true,
    ...(nextAction ? {nextAction} : {}),
    notice:'The tool returned a field-edit receipt and current controls on the same page. The full observation remains in the archive. This is not a submission receipt.'};
}

// One closed action contract drives both provider generation and host validation.
// Root properties remain visible for compatible clients; the disjoint branches
// are also supported by BLACKICE's qualified Qwen3 XML tool grammar.
const CONTEXT_FIELDS={
      action: { type: 'string', enum: Object.keys(CONTEXT_ACTIONS) },
      reference: { type: 'string', description: 'Exact archive UUID from the previous result, NOT a filename, path, runtime ID or tool-call ID. May be omitted only when this run has exposed exactly one archive.' },
      offset: { type: 'integer', minimum: 0, description: 'UTF-8 byte offset from a search match or a previous page nextOffset; zero starts from the beginning.' },
      maxBytes: { type: 'integer', minimum: MIN_PAGE_BYTES, maximum: MAX_PAGE_BYTES,
        description: 'Maximum UTF-8 content bytes for this page, from 4 to 8192. Four bytes fit any complete UTF-8 character; use returned nextOffset to continue.' },
      limit: { type: 'integer', minimum: 1 },
      needle: { type: 'string', minLength: 1, description: 'REQUIRED for action search: literal text to locate inside the archive, not a filename. Search does not accept offset; use startOffset for continuation.' },
      startField: {type:'integer',minimum:0,description:'Zero-based field index for form_fields. Copy nextFieldsCallTemplate for the next page.'},
      startItem: {type:'integer',minimum:0,description:'Zero-based entry index for discovery_items. Copy nextDiscoveryCallTemplate to continue.'},
      startOffset: { type: 'integer', minimum: 0, description: 'UTF-8 byte position to resume a bounded search.' },
};
const contextAllowed=definition=>['action',...definition.required,...definition.optional];
const contextVariants=Object.entries(CONTEXT_ACTIONS).map(([name,definition])=>({
  type:'object',additionalProperties:false,
  required:['action',...definition.required],
  properties:Object.fromEntries(contextAllowed(definition).map(key=>[key,
    key==='action'?{type:'string',const:name}:CONTEXT_FIELDS[key]])),
}));

/** Keep the original host result unchanged until the complete text is durably stored. */
export const EXTERNAL_CONTEXT_TOOL = Object.freeze({
  type: 'function',
  name: 'relay_context_page',
  description: 'Retrieve omitted text from an EXTERNAL CONTEXT RECORD (externalContext:true). Use this tool for archived tool-result contents, not filename search or a new source-file read. For search supply action:search and needle (literal target text); copy the exact archive UUID as reference, or omit reference only when one archive has been exposed in this run. Search returns the first matching passage, offsets and an exact matchedReadCallTemplate. If the current task requires a separate read, use that template; otherwise the verified passage can suffice. sourceContinuation refers to source bytes beyond the archive. For repeated entries in a saved browser observation, use discoveryItems and copy nextDiscoveryCallTemplate for further observed entries. For a saved browser form, copy formFieldsCallTemplate or use form_fields with the exact reference and startField 0. Follow nextFieldsCallTemplate to page through native and ARIA controls. Only tag select accepts native select. For a custom combobox inspect expanded state and the observed option refs. To read captured options use form_fields with the same reference and startField=formFields.optionStartField. Options are grouped by frame without an inferred owner. For inline formFields, match the frame and control ref. Apply formFields.defaults, then the matching detailed element, then the inventory row. A null or still-missing property is unobserved. This only reads the current task.',
  inputSchema: {
    type:'object',additionalProperties:false,required:['action'],
    properties:CONTEXT_FIELDS,oneOf:contextVariants,
  },
});

export const EXTERNAL_CONTEXT_INSTRUCTIONS =
  'Large read-only tool outputs and repeated successful ordinary form-field snapshots may be replaced with EXTERNAL CONTEXT RECORD references. Field edits retain their exact receipt and observed field; the original remains available. ' +
  'These references retain the returned tool text outside the model context for this task. ' +
  'For an exact target phrase or diagnosis, FIRST use relay_context_page search with reference and needle (copy the searchCallTemplate and substitute the actual needle). Search returns firstMatchEvidence containing exact archived text and matchedReadCallTemplate for a separate read. Perform that read if explicitly requested; otherwise use additional pages only when needed. Never pass needle to a read call. A filename/path search does not inspect file contents, and a failed archive lookup is not a no-match result. ' +
  'A browserObservation is a bounded subset of actual returned controls and page identity. Use its current exact references directly instead of rereading the archive merely to find them. Retrieve omitted controls, values or evidence when needed. A preview is not complete evidence; retrieve relevant archived pages. Use read and nextOffset for sequential coverage or list for recent references. Shell and direct JavaScript command outputs may also be archived, but the command exitCode, timeout, signal and capture-truncation fields remain authoritative and visible. Archives retain only bytes already returned by the tool, never omitted bytes. If a complete archive search has no match and sourceContinuation is present, continue the original relay_workspace read from that next source line. For claims of full source coverage, read any omitted source pages even if a match was found. ' +
  'UTF-8 offsets are bytes. Host Directory receipts and task state are unchanged by paging.';

// A server can split a large response across thousands of small text blocks.
// Pack neighboring blocks for paging while keeping their boundaries and order.
// The count comes from the native gateway, before it appends host receipts.
function pageableMcpItems(items, count, thresholdBytes, forcePageBytes) {
  const source = items.slice(0, count);
  let smallBytes = 0;
  for (const item of source) {
    if (item.type !== 'inputText') continue;
    const bytes = Buffer.byteLength(item.text);
    if (bytes <= thresholdBytes) smallBytes += Buffer.byteLength(JSON.stringify(item));
  }
  if (smallBytes < forcePageBytes) return [...items];
  const grouped = [];
  let run = [];
  function flush() {
    if (run.length === 1) grouped.push(run[0]);
    if (run.length > 1) grouped.push({type: 'inputText', text: JSON.stringify({mcpTextBlocks: run.map(item => item.text)})});
    run = [];
  }
  for (const item of source) {
    if (item.type === 'inputText') run.push(item);
    else { flush(); grouped.push(item); }
  }
  flush();
  return grouped.concat(items.slice(count));
}

export function eligibleExternalContextCall(call) {
  if (!call || call.namespace || (!PAGEABLE.has(call.name) && call.name !== 'relay_mcp')) return false;
  let args = call.arguments ?? call.input ?? {};
  if (typeof args === 'string') {
    try { args = JSON.parse(args); } catch { return false; }
  }
  if (call.name === 'relay_mcp') return args?.action === 'call';
  return args && typeof args === 'object' && (READ_ACTIONS.has(args.action) || isWorkspaceCommand(call,args) ||
    (call.name === 'relay_find_files' && typeof args.query === 'string' && args.query.trim().length > 0));
}

function originalWorkspaceCommandResult(call,args,result,text){
 if(!isWorkspaceCommand(call,args)||typeof text!=='string')return null;
 let body;
 try{body=JSON.parse(text);}catch{return null;}
 if(!body||typeof body!=='object'||Array.isArray(body)||
    Object.hasOwn(body,'externalContext')||Object.hasOwn(body,'outputIsExcerpt')||
    typeof body.cwd!=='string'||
    typeof body.stdout!=='string'||typeof body.stderr!=='string'||
    typeof body.timedOut!=='boolean'||typeof body.truncated!=='boolean'||
    !(body.exitCode===null||Number.isInteger(body.exitCode))||
    !(body.signal===null||typeof body.signal==='string'))return null;
 const native=readWorkspaceCommandOutcome(call,result);
 if(Object.hasOwn(result,'commandExecution')&&!native)return null;
 if(args.action==='run_js')return native&&body.directScript===true&&body.language==='javascript'&&body.shell==='none'?body:null;
 // Legacy shell results echo the full command. The native adapter caps the
 // displayed command at 1000 characters and binds the entire request by hash.
 if(typeof args.command!=='string')return null;
 if(body.command!==args.command&&(!native||body.command!==args.command.slice(0,1000)))return null;
 return body;
}

function excerptShellStream(text,streamName){
 const codepoints=Array.from(text);
 if(codepoints.length<=850)return text;
 const head=codepoints.slice(0,300).join(''),tail=codepoints.slice(-450).join('');
 return '[ARCHIVED '+streamName.toUpperCase()+' EXCERPT; NOT COMPLETE OUTPUT]\n'+
   head+'\n[... '+(codepoints.length-750)+' characters omitted ...]\n'+tail;
}

function archivedWorkspaceCommandView(shell,saved,action){
 const {stdout,stderr,...metadata}=shell;
 return {
  ...metadata,
  stdout:excerptShellStream(stdout,'stdout'),
  stderr:excerptShellStream(stderr,'stderr'),
  externalContext:true,reference:saved.reference,bytes:saved.bytes,
  tool:'relay_workspace',action,searchCallTemplate:searchCallTemplate(saved.reference),
  outputIsExcerpt:true,
  originalStdoutBytes:Buffer.byteLength(stdout,'utf8'),
  originalStderrBytes:Buffer.byteLength(stderr,'utf8'),
  archiveCaptureTruncated:shell.truncated,
  nextAction:searchCallHint+' Use relay_context_page read for the complete captured command JSON. The execution metadata, exitCode, signal, timedOut and truncated fields above are the ORIGINAL host outcomes and remain authoritative. If truncated=true, the lower-level command capture already omitted bytes that this archive cannot restore.',
 };
}

function integer(value, fallback, lower, upper, field) {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < lower || value > upper)
    throw error(field==='maxBytes'?'maxBytes must be a whole number of at least '+MIN_PAGE_BYTES+' UTF-8 bytes.':'Invalid context page limit or offset.',
      'CONTEXT_ARCHIVE_INVALID',invalidNumberFacts(value,field,lower,upper));
  return value;
}

export class TaskExternalContextStore {
  constructor({ dataDir, taskId, thresholdBytes = DEFAULT_THRESHOLD_BYTES, visibleResultBudgetBytes = 0, forcePageBytes = 65536, compactFieldEdits = false } = {}) {
    if (typeof dataDir !== 'string' || !path.isAbsolute(dataDir) || !TASK_ID.test(taskId || '')) throw error('A task identity and absolute data directory are required.');
    if (!Number.isSafeInteger(thresholdBytes) || thresholdBytes < 1) throw error('Invalid external context threshold.');
    if(!Number.isSafeInteger(visibleResultBudgetBytes)||visibleResultBudgetBytes<0||visibleResultBudgetBytes>32*1024*1024)throw error('Invalid visible-result budget.');
    if(!Number.isSafeInteger(forcePageBytes)||forcePageBytes<thresholdBytes||forcePageBytes>32*1024*1024)throw error('Invalid large-result cutoff.');
    this.root = path.join(dataDir, 'task-external-context', taskId);
    this.taskId = taskId;
    this.thresholdBytes = thresholdBytes;
    this.visibleResultBudgetBytes=visibleResultBudgetBytes;
    this.forcePageBytes=forcePageBytes;
    this.compactFieldEdits=compactFieldEdits===true;
    this.exposedBytes=0;
    this.pendingSaves = new Map();
    this.exposedReferences = new Set();
    this.archiveProducers = new Map();
  }

  exposeResultReference(reference, tool) {
    this.exposedReferences.add(reference);
    this.archiveProducers.delete(reference);
    this.archiveProducers.set(reference, tool);
  }

  uniqueResultReference() {
    if (this.exposedReferences.size !== 1) return undefined;
    const reference = this.exposedReferences.values().next().value;
    return this.archiveProducers.get(reference) === null ? undefined : reference;
  }

  file(reference, extension) {
    if (typeof reference !== 'string' || !ID.test(reference)) throw error('Invalid external context reference: use the archive UUID, not a filename or runtime ID.','CONTEXT_ARCHIVE_INVALID',{stage:'reference-resolution',field:'reference',reason:'invalid-reference',providedType:contextType(reference),referenceFormat:reference===undefined?'absent':'invalid'});
    return path.join(this.root, reference + extension);
  }

  async save(text, toolName, {browserFailure=false}={}) {
    const digest=digestFor(this.taskId,toolName,text);
    // A failed browser action can return recovery data matching an earlier
    // success. Keep the original text readable without promoting it to a form.
    const reference=referenceFor(browserFailure?createHash('sha256').update('browser-failure:'+digest).digest('hex'):digest);
    const inFlight=this.pendingSaves.get(reference);
    if(inFlight)return inFlight;
    const work=this.saveUnique({text,toolName,digest,reference,browserFailure});
    this.pendingSaves.set(reference,work);
    try{return await work;}
    finally{if(this.pendingSaves.get(reference)===work)this.pendingSaves.delete(reference);}
  }

  async saveUnique({text,toolName,digest,reference,browserFailure}) {
    const contentPath=this.file(reference,'.txt'),metadataPath=this.file(reference,'.json');
    const bytes=Buffer.byteLength(text,'utf8');
    await fs.mkdir(this.root,{recursive:true});
    const reuse=async()=>{
      const saved=await this.metadata(reference);
      if(saved.sha256!==digest||saved.bytes!==bytes||saved.tool!==toolName)
        throw error('Content-addressed context metadata does not match the original result.','CONTEXT_ARCHIVE_CORRUPT');
      const existing=await fs.readFile(contentPath,'utf8');
      if(existing!==text)throw error('Content-addressed context text has changed.','CONTEXT_ARCHIVE_CORRUPT');
      return{reference,bytes};
    };
    try{return await reuse();}
    catch(cause){if(cause.code!=='CONTEXT_ARCHIVE_NOT_FOUND')throw cause;}
    let created=false;
    const pendingMetadata=metadataPath+'.'+randomUUID()+'.tmp';
    try{
      try{
        await fs.writeFile(contentPath,text,{encoding:'utf8',flag:'wx'});
        created=true;
      }catch(cause){
        if(cause.code!=='EEXIST')throw cause;
        // Another writer may have published the content but not the metadata yet.
        // Never replace it, assume success, or delete another writer's file.
        for(let attempt=0;attempt<50;attempt++){
          try{return await reuse();}
          catch(error){if(error.code!=='CONTEXT_ARCHIVE_NOT_FOUND')throw error;}
          await new Promise(resolve=>setTimeout(resolve,20));
        }
        throw error('Concurrent context archive did not settle; retain the full tool result.','CONTEXT_ARCHIVE_UNAVAILABLE');
      }
      // Published in one step: a concurrent reader must never see half a record.
      await fs.writeFile(pendingMetadata,JSON.stringify({
        version:1,taskId:this.taskId,reference,tool:toolName,bytes,...(browserFailure?{outcome:'failed'}:{}),
        sha256:digest,createdAt:new Date().toISOString(),
      }),{encoding:'utf8',flag:'wx'});
      await renameWithRetry(pendingMetadata,metadataPath);
      return{reference,bytes};
    }catch(cause){
      if(created)await Promise.allSettled([fs.rm(contentPath,{force:true}),fs.rm(metadataPath,{force:true}),fs.rm(pendingMetadata,{force:true})]);
      throw cause;
    }
  }

  async archiveFailureResult(call, result) {
    if(sensitiveFailureTool([call?.namespace,call?.name].filter(Boolean).join('_'))) {
      return {...result,failureArchive:{...failureArchiveBase,status:'omitted',reason:'sensitive-tool'}};
    }
    try {
      const blocks=result.contentItems.filter(item=>item?.type==='inputText'&&typeof item.text==='string');
      if(!blocks.some(item=>item.text.length))throw error('No failure text is available for retention.','CONTEXT_ARCHIVE_UNAVAILABLE');
      const text=blocks.map(item=>retainedFailureText(call.name,item.text)).join('\n');
      const saved=await this.save(text,call.name,{browserFailure:call.name==='relay_browser'});
      this.exposedReferences.add(saved.reference);
      // Failure receipts remain explicitly addressable. They cannot stand in for source content.
      if (!this.archiveProducers.has(saved.reference)) this.archiveProducers.set(saved.reference, null);
      const items=result.contentItems.map((item,index)=>{
        if(item?.type!=='inputText'||typeof item.text!=='string')return item;
        const projected=compactBrowserFailureText(call,item.text,saved,index);
        return projected ? {...item,text:projected} : item;
      });
      const changed=items.some((item,index)=>item!==result.contentItems[index]);
      return {...result,...(changed?{success:false,contentItems:items}:{}),
        failureArchive:{...failureArchiveBase,status:'retained',taskId:this.taskId,
          reference:saved.reference,bytes:saved.bytes,contentProjection:'redacted-text-only'}};
    } catch(cause) {
      return {...result,failureArchive:{...failureArchiveBase,status:'unavailable',code:archiveFailureCode(cause)}};
    }
  }

  async archiveResult(call, result) {
    if(!Array.isArray(result?.contentItems))return result;
    // A missing/unknown wire outcome is not a failure. Known failures retain
    // their complete diagnostics; only repeated browser observations may page.
    let failed=result.success===false;
    if(result.success===true) {
      try { failed=toolResultEvent(call,result).success===false; } catch {}
    }
    const eligible=eligibleExternalContextCall(call);
    const mcpSource = eligible && call.name === 'relay_mcp' && Number.isSafeInteger(result.mcpContentItemCount)
      && result.mcpContentItemCount > 0 && result.mcpContentItemCount <= result.contentItems.length;
    if(failed) {
      result=await this.archiveFailureResult(call,result);
      if (!mcpSource) {
        this.exposedBytes+=result.contentItems.filter(item=>item?.type==='inputText'&&typeof item.text==='string')
          .reduce((sum,item)=>sum+Buffer.byteLength(item.text,'utf8'),0);
        return result;
      }
    }
    if(result.success!==true && !(mcpSource && failed))return result;
    const fieldEdit=this.compactFieldEdits&&result.contentItems.length===1&&result.contentItems[0]?.type==='inputText'?compactBrowserFieldReceipt(call,retainedBrowserText(call.name,result.contentItems[0].text)):null;
    const browserPages = new Map();
    const compactProjections = new Map();
    for (let index=0; index<result.contentItems.length; index++) {
      const item=result.contentItems[index];
      if (item?.type!=='inputText') continue;
      if (!eligible) {
        const page=compactBrowserPageResult(call,item.text);
        if(page) { browserPages.set(index,page); continue; }
      }
      const tabOrBatch=compactTabInventoryResult(call,item.text,this.thresholdBytes)
        || compactBatchResult(call,item.text,this.thresholdBytes);
      if (tabOrBatch) compactProjections.set(index,tabOrBatch);
    }
    if(!eligible&&!fieldEdit&&!browserPages.size&&!compactProjections.size)return result;
    const items = mcpSource
      ? pageableMcpItems(result.contentItems, result.mcpContentItemCount, this.thresholdBytes, this.forcePageBytes)
      : [...result.contentItems];
    const originalBytes=items.filter(item=>item?.type==='inputText'&&typeof item.text==='string').reduce((sum,item)=>sum+Buffer.byteLength(item.text,'utf8'),0);
    let charged=0,changed=false;
    const exposedReferences=[];
    let argumentsValue=call?.arguments??call?.input??{};
    try{if(typeof argumentsValue==='string')argumentsValue=JSON.parse(argumentsValue);}catch{argumentsValue={};}
    const shellCall=isWorkspaceCommand(call,argumentsValue);
    try {
      for (let index = 0; index < items.length; index++) {
        const item = items[index];
        if (item?.type !== 'inputText' || typeof item.text !== 'string') continue;
        const bytes = Buffer.byteLength(item.text, 'utf8');
        const browserPage=browserPages.get(index);
        const compactProjection=compactProjections.get(index);
        if(!eligible&&!fieldEdit&&!browserPage&&!compactProjection){this.exposedBytes+=bytes;charged+=bytes;continue;}
        const originalShell=shellCall&&index===0?originalWorkspaceCommandResult(call,argumentsValue,result,item.text):null;
        if(shellCall&&!originalShell){this.exposedBytes+=bytes;charged+=bytes;continue;}
        const compactField=fieldEdit&&bytes>Math.max(3000,Buffer.byteLength(JSON.stringify(fieldEdit),'utf8')+1000);
        if(!compactField&&!compactProjection&&!(browserPage&&bytes>this.thresholdBytes)&&(fieldEdit||bytes<=this.thresholdBytes||(bytes<this.forcePageBytes&&this.exposedBytes+bytes<=this.visibleResultBudgetBytes))){
          this.exposedBytes+=bytes;charged+=bytes;continue;
        }
        // Reserve a bounded pointer budget before asynchronous archival so concurrent
        // calls cannot all spend the same remaining visible-output allowance.
        const pointerReservation=Math.min(bytes,2048);
        this.exposedBytes+=pointerReservation;charged+=pointerReservation;
        const retained = browserPage?.retained ?? compactProjection?.retained ?? retainedBrowserText(call.name, item.text);
        const saved = await this.save(retained, call.name);
        exposedReferences.push(saved.reference);
        const inspection = parseBrowserInspection(call, argumentsValue, retained);
        const filtered = filteredFramesView(inspection, argumentsValue, saved, index, Math.min(bytes - 1, DEFAULT_THRESHOLD_BYTES));
        if (filtered) {
          items[index] = {...item, text:filtered};
        }else if(compactField){
          items[index]={...item,text:JSON.stringify({...fieldEdit,externalContext:true,reference:saved.reference,bytes:saved.bytes,searchCallTemplate:searchCallTemplate(saved.reference),nextAction:fieldEdit.nextAction??'Use the exact field receipt above; inspect other controls only as needed. Retrieve the original result using relay_context_page or take a fresh snapshot before acting on changed controls.'})};
        }else if(browserPage){
          items[index]={...item,text:JSON.stringify({...browserPage.projection,
            externalContext:true,reference:saved.reference,bytes:saved.bytes,tool:call.name,contentIndex:index,
            searchCallTemplate:searchCallTemplate(saved.reference),
            nextAction:'Use the original action outcome and current observed identities above. The page observation is partial; retrieve omitted text, values, controls or tab details from the complete archive when needed. This projection does not verify an effect or change an uncertain outcome.'})};
        }else if(compactProjection){
          items[index]={...item,text:JSON.stringify({...compactProjection.projection,
            externalContext:true,reference:saved.reference,bytes:saved.bytes,tool:call.name,contentIndex:index,
            searchCallTemplate:searchCallTemplate(saved.reference),
            nextAction:'Large metadata or step payloads were compacted. Use the exact fields above; retrieve full omitted details from the archive via relay_context_page search or read when needed.'})};
        }else if(originalShell){
          items[index]={...item,text:JSON.stringify(archivedWorkspaceCommandView(originalShell,saved,argumentsValue.action))};
        }else{
        const preview = externalResultPreview(retained);
        const browserObservation=call.name==='relay_browser'&&['snapshot','read'].includes(argumentsValue.action)?compactBrowserObservation(item.text):null;
        const excerpt = visibleTextExcerpt(inspection);
        const filterGuidance = inspection && browserFilterGuidance(argumentsValue, inspection);
        const passage = argumentsValue.action === 'snapshot' && argumentsValue.query && filteredPassage(inspection);
        const sourceContinuation=call.name==='relay_workspace'&&preview.truncated===true&&typeof preview.path==='string'&&Number.isInteger(preview.nextStartLine)&&preview.nextStartLine>0
          ? {tool:'relay_workspace',action:'read',path:preview.path,startLine:preview.nextStartLine}
          : null;
        items[index] = { ...item, text: JSON.stringify({
          externalContext: true, reference: saved.reference, bytes: saved.bytes,
          tool: call.name, contentIndex: index, searchCallTemplate:searchCallTemplate(saved.reference), preview,
          ...filterGuidance,
          ...(passage ? {matchedPassage:passage} : {}),
          // Identity and a returned capability keep their inline location across archival.
          // Copy only actual top-level observation fields; never derive a new receipt.
          ...(inspection?Object.fromEntries(['browser','tabId','url','documentId','observationReceipt']
            .filter(key=>typeof inspection[key]==='string').map(key=>[key,inspection[key]])):{}),
          ...(typeof inspection?.tabId === 'string' && inspection.pageCleanup?.closeCall?.action === 'close'
            && inspection.pageCleanup.closeCall.browser === 'relay' && inspection.pageCleanup.closeCall.tabId === inspection.tabId
            ? {pageCleanup:inspection.pageCleanup} : {}),
          ...(browserObservation?{browserObservation}:{}),
          ...(excerpt?{visibleTextExcerpt:excerpt}:{}),
          ...(sourceContinuation?{sourceContinuation}:{}),
          nextAction: filterGuidance ? (filterGuidance.contextRead || filterGuidance.filterRecovery).hint : browserObservation?'Use the included exact browser controls and document identity directly when still current. For a needed omitted control, field value or evidence, use relay_context_page search: '+searchCallHint+' Read additional pages only if needed.':sourceContinuation?'The original workspace result was truncated. FIRST use relay_context_page search. '+searchCallHint+' Continue at sourceContinuation for unsearched source.':'FIRST use relay_context_page search. '+searchCallHint+' Read further pages if needed.',
        }) };
        }
        if (!filtered && !compactField && (browserPage || inspection)) {
          const page = inspection || JSON.parse(browserPage.retained);
          const maxBytes = Math.min(bytes - 1, DEFAULT_THRESHOLD_BYTES);
          items[index].text = withFormFields(items[index].text, page, maxBytes);
          if (!argumentsValue.query) items[index].text = withDiscoveryItems(items[index].text, page, maxBytes);
          if (inspection || ['open','navigate','back','forward','reload'].includes(argumentsValue.action))
            items[index].text = withObservedPageSources(items[index].text, page, maxBytes);
        }
        const pointerBytes=Buffer.byteLength(items[index].text,'utf8');
        this.exposedBytes+=pointerBytes-pointerReservation;charged+=pointerBytes-pointerReservation;
        changed = true;
      }
    } catch {
      // All original blocks remain model-visible on failure. Count the bytes not
      // yet charged, preserving increments from other concurrent calls.
      this.exposedBytes+=originalBytes-charged;
      // Do not discard evidence or remove a shared, already-published archive.
      // A failed archive keeps the complete original tool response.
      return result;
    }
    for(const reference of exposedReferences)this.exposeResultReference(reference,call.name);
    if(!changed && items.length === result.contentItems.length)return result;
    const projected={...result,contentItems:items};
    return shellCall?bindWorkspaceCommandExcerpt(call,result,projected):projected;
  }

  async metadata(reference) {
    const metadataPath = this.file(reference, '.json');
    let contents,metadata;
    try { contents = await fs.readFile(metadataPath, 'utf8'); }
    catch (cause) {
      const contextDiagnostic={stage:'metadata-read',reason:cause.code==='ENOENT'?'reference-not-found':'io-error',ioCode:cause.code};
      if (cause.code === 'ENOENT') throw error('Context reference is absent from this task.', 'CONTEXT_ARCHIVE_NOT_FOUND',contextDiagnostic);
      throw error('Could not read the saved context metadata.', 'CONTEXT_ARCHIVE_UNAVAILABLE',contextDiagnostic);
    }
    try { metadata = JSON.parse(contents); }
    catch { throw error('Could not read the saved context metadata.','CONTEXT_ARCHIVE_UNAVAILABLE',{stage:'metadata-parse',reason:'invalid-json'}); }
    const metadataChecks={versionValid:metadata?.version===1,taskMatches:metadata?.taskId===this.taskId,
      referenceMatches:metadata?.reference===reference,byteCountValid:Number.isSafeInteger(metadata?.bytes)&&metadata.bytes>=0,
      digestValid:metadata?.sha256===undefined||/^[a-f0-9]{64}$/.test(metadata.sha256)};
    if(Object.values(metadataChecks).some(valid=>!valid))
      throw error('Saved context metadata is invalid.','CONTEXT_ARCHIVE_CORRUPT',{stage:'metadata-validation',reason:'invalid-metadata',metadataChecks});
    return metadata;
  }

  async read({ reference, offset = 0, maxBytes = DEFAULT_PAGE_BYTES } = {}) {
    const metadata = await this.metadata(reference);
    const start = integer(offset, 0, 0, metadata.bytes,'offset');
    const requested = integer(maxBytes, DEFAULT_PAGE_BYTES, MIN_PAGE_BYTES,undefined,'maxBytes');
    const handle = await contextIo(()=>fs.open(this.file(reference, '.txt'), 'r'),'text-open');
    try {
      const stat = await contextIo(()=>handle.stat(),'text-stat');
      if (!stat.isFile() || stat.size !== metadata.bytes) throw error('Stored text changed since it was saved.', 'CONTEXT_ARCHIVE_CORRUPT',
        {stage:'text-stat',reason:stat.isFile()?'size-changed':'not-file',expectedBytes:metadata.bytes,actualBytes:stat.size});
      if(metadata.sha256){const source=await contextIo(()=>fs.readFile(this.file(reference,'.txt'),'utf8'),'text-integrity');
        if(digestFor(this.taskId,metadata.tool,source)!==metadata.sha256)throw error('Stored context text no longer matches its durable receipt.','CONTEXT_ARCHIVE_CORRUPT',{stage:'text-integrity',reason:'digest-mismatch'});}
      const capacity = Math.min(requested + 4, stat.size - start);
      const buffer = Buffer.alloc(capacity);
      const { bytesRead } = await contextIo(()=>handle.read(buffer, 0, capacity, start),'text-read');
      if (bytesRead && (buffer[0] & 0xc0) === 0x80) throw error('Offset splits a UTF-8 character. Use the prior page nextOffset.','CONTEXT_ARCHIVE_INVALID',{stage:'text-decode',field:'offset',reason:'utf8-boundary'});
      let length = Math.min(requested, bytesRead), text = '';
      if (length) {
        const decoder = new TextDecoder('utf-8', { fatal: true });
        while (length) {
          try { text = decoder.decode(buffer.subarray(0, length)); break; }
          catch { length--; }
        }
        if (!length) throw error('Unable to decode the saved context page.', 'CONTEXT_ARCHIVE_CORRUPT',{stage:'text-decode',reason:'decode-failed'});
      }
      const nextOffset = start + length;
      return {
        reference, tool: metadata.tool, bytes: metadata.bytes, offset: start, nextOffset,
        complete: nextOffset === metadata.bytes, text,
      };
    } finally { await contextIo(()=>handle.close(),'text-close'); }
  }

  async savedBrowserPage(reference) {
    const metadata=await this.metadata(reference);
    if (metadata.tool!=='relay_browser' || metadata.outcome==='failed')
      throw error('Indexing requires the archive of a successful browser page observation.');
    // Old native observations have no outcome flag. Require a canonical browser
    // page envelope rather than interpreting nested failure recovery as success.
    if (metadata.bytes>16*1024*1024)
      throw error('This archive is too large for browser indexing. Use bounded read or search.');
    const handle=await contextIo(()=>fs.open(this.file(reference,'.txt'),'r'),'text-open');
    let contents;
    try {
      const stat=await contextIo(()=>handle.stat(),'text-stat');
      if (!stat.isFile() || stat.size!==metadata.bytes)
        throw error('Stored browser archive size changed.','CONTEXT_ARCHIVE_CORRUPT');
      contents=Buffer.alloc(metadata.bytes);
      let pos=0;
      while (pos<contents.length) {
        const {bytesRead}=await contextIo(()=>handle.read(contents,pos,contents.length-pos,pos),'text-read');
        if (!bytesRead) throw error('Incomplete browser archive.','CONTEXT_ARCHIVE_CORRUPT');
        pos+=bytesRead;
      }
    } finally { await contextIo(()=>handle.close(),'text-close'); }
    const digest=digestFor(this.taskId,metadata.tool,contents);
    if (referenceFor(digest)!==reference || (metadata.sha256!==undefined && metadata.sha256!==digest))
      throw error('Stored browser archive does not match its reference.','CONTEXT_ARCHIVE_CORRUPT');
    let page;
    try { page=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(contents)); }
    catch { throw error('The archive does not contain a native browser page observation.'); }
    return page;
  }

  async discoveryItems({reference,startItem=0}) {
    const page = await this.savedBrowserPage(reference);
    const identity = {reference,tool:'relay_browser',tabId:page?.tabId,documentId:page?.documentId,url:page?.url};
    const reserve = Buffer.byteLength(JSON.stringify({...identity,nextDiscoveryCallTemplate:discoveryContinuation(reference,Number.MAX_SAFE_INTEGER)})) + 32;
    const discoveryItems = nativeFormArchive(page) && browserDiscoveryItems(page,{start:startItem,maxBytes:MAX_PAGE_BYTES-reserve,includeEmpty:true});
    if (!discoveryItems) throw error('No discovery page at this index in the saved browser observation. Use bounded read or search.');
    const view = {...identity, discoveryItems};
    if (discoveryItems.nextStart !== null) view.nextDiscoveryCallTemplate = discoveryContinuation(reference,discoveryItems.nextStart);
    return view;
  }

  async formFields({reference,startField=0}) {
    const page = await this.savedBrowserPage(reference);
    const rows=nativeFormArchive(page)?browserFormFields(page):null;
    if (!rows) throw error('The archive is not a successful, settled native browser form observation.');
    if (startField>rows.length)
      throw error('startField exceeds the archived field count ('+rows.length+').');
    const fields=[];
    const observationCoverage=partialFormObservationCoverage(page);
    const response=count=>{
      const end=startField+count,complete=end===rows.length;
      return {reference,tool:'relay_browser',tabId:page.tabId,documentId:page.documentId,url:page.url,
        observationReceipt:page.observationReceipt,fields,startField,totalFields:rows.length,complete,
        ...(observationCoverage?{observationCoverage}:{}),
        ...(complete?{}:{nextStartField:end,nextFieldsCallTemplate:{tool:'relay_context_page',
          arguments:{action:'form_fields',reference,startField:end}}})};
    };
    for (let i=startField;i<rows.length && fields.length<32;i++) {
      fields.push(rows[i]);
      if (Buffer.byteLength(JSON.stringify(response(fields.length)),'utf8')<=MAX_PAGE_BYTES) continue;
      fields.pop();break;
    }
    if ((startField<rows.length && !fields.length) || Buffer.byteLength(JSON.stringify(response(fields.length)),'utf8')>MAX_PAGE_BYTES)
      throw error('The native identity and field exceed the form page budget. Use raw archive read for this field.');
    return response(fields.length);
  }

  async search({ reference, needle, startOffset = 0, limit = 8 } = {}) {
    const metadata = await this.metadata(reference);
    if (typeof needle !== 'string' || !needle.length) throw error('Supply a short, nonempty literal search needle.','CONTEXT_ARCHIVE_INVALID',
      {stage:'argument-validation',field:'needle',providedType:contextType(needle),reason:typeof needle==='string'?'empty-string':'invalid-type'});
    const pattern = Buffer.from(needle, 'utf8');
    const from = integer(startOffset, 0, 0, metadata.bytes,'startOffset');
    const wanted = integer(limit, 8, 1,undefined,'limit');
    const handle = await contextIo(()=>fs.open(this.file(reference, '.txt'), 'r'),'text-open');
    try {
      const stat = await contextIo(()=>handle.stat(),'text-stat');
      if (!stat.isFile() || stat.size !== metadata.bytes) throw error('Stored text changed since it was saved.', 'CONTEXT_ARCHIVE_CORRUPT',
        {stage:'text-stat',reason:stat.isFile()?'size-changed':'not-file',expectedBytes:metadata.bytes,actualBytes:stat.size});
      let position = from, scanned = 0, tail = Buffer.alloc(0);
      const matches = [];
      while (position < metadata.bytes && matches.length < wanted) {
        const count = Math.min(64 * 1024, metadata.bytes - position);
        const bytes = Buffer.alloc(count);
        const { bytesRead } = await contextIo(()=>handle.read(bytes, 0, count, position),'text-read');
        if (!bytesRead) break;
        const combined = Buffer.concat([tail, bytes.subarray(0, bytesRead)]);
        const base = position - tail.length;
        for (let index = 0; matches.length < wanted;) {
          const found = combined.indexOf(pattern, index);
          if (found === -1) break;
          if (base + found >= from) matches.push({ offset: base + found });
          index = found + 1;
        }
        position += bytesRead;
        scanned += bytesRead;
        tail = combined.subarray(Math.max(0, combined.length - pattern.length + 1));
      }
      const complete = position >= metadata.bytes && matches.length < wanted;
      const nextScanOffset = complete ? null : matches.length === wanted
        ? matches.at(-1).offset + 1
        : Math.max(from, position - pattern.length + 1);
      // Verify the archive through the existing exact-page reader before returning
      // search evidence (including a no-match result). The excerpt is raw archived
      // text, not a generated summary. No second model tool call is required for
      // the common single-match lookup.
      const readArgs={action:'read',reference,offset:matches[0]?.offset??0,maxBytes:Math.max(512,pattern.length+256)};
      const page = await this.read(readArgs);
      if(matches.length&&!page.text.startsWith(needle))
        throw error('Search match changed before evidence retrieval.','CONTEXT_ARCHIVE_CORRUPT',{stage:'search-evidence',reason:'match-changed'});
      return { reference, bytes: metadata.bytes, needle, startOffset: from,
        matches, scannedBytes: scanned, nextScanOffset, complete,
        ...(matches.length?{firstMatchEvidence:page,matchedReadCallTemplate:{tool:'relay_context_page',arguments:readArgs}}:{}),
        nextAction:matches.length
          ? 'firstMatchEvidence is exact archived text. If the task explicitly requests a separate read, call matchedReadCallTemplate now. Otherwise use other offsets or nextScanOffset only as needed.'
          : complete
            ? (from===0?'No literal match in the archived returned bytes. This does not prove absence in omitted original source.':'No literal match in the remainder of this archive from startOffset; earlier bytes are not covered by this call.')
            : 'No match in this bounded scan. Continue search with nextScanOffset before concluding absence.' };
    } finally { await contextIo(()=>handle.close(),'text-close'); }
  }

  async list({ limit = 10 } = {}) {
    const count = integer(limit, 10, 1,undefined,'limit');
    let files;
    try { files = (await fs.readdir(this.root)).filter(name => ID.test(name.slice(0, -5)) && name.endsWith('.json')); }
    catch (cause) {
      if (cause.code === 'ENOENT') return { taskId: this.taskId, items: [] };
      throw annotateContext(cause,{stage:'list',reason:'io-error',ioCode:cause.code});
    }
    const rows = await Promise.all(files.map(async name => {
      try { return await this.metadata(name.slice(0, -5)); } catch { return null; }
    }));
    return { taskId: this.taskId, items: rows.filter(Boolean).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, count) };
  }

  async handle(call) {
    let args = call?.arguments ?? call?.input ?? {},facts={};
    if (typeof args === 'string') {
      try { args = JSON.parse(args); } catch { return { success: false, code: 'CONTEXT_ARCHIVE_INVALID',
        ...projectContextFailureDiagnostic({code:'CONTEXT_ARCHIVE_INVALID',contextDiagnostic:{stage:'argument-parse',field:'arguments',reason:'invalid-json',providedType:'string'}}),
        contentItems: [{ type: 'inputText', text: 'Invalid context tool arguments.' }] }; }
    }
    try {
      if (!args || typeof args !== 'object' || Array.isArray(args))
        throw error('Supply context action arguments as an object.','CONTEXT_ARCHIVE_INVALID',{stage:'argument-validation',field:'arguments',reason:'invalid-type',providedType:contextType(args)});
      facts=requestFacts(this,args);
      // Model-facing result pages must fit the bounded tool contract; the archived store and exact search remain unbounded.
      const requestedMaxBytes = args.action==='read'&&Number.isSafeInteger(args.maxBytes)&&args.maxBytes>MAX_PAGE_BYTES ? args.maxBytes:null;
      if(requestedMaxBytes!==null){args={...args,maxBytes:MAX_PAGE_BYTES};facts.effectiveMaxBytes=MAX_PAGE_BYTES;}
      if(typeof args.action!=='string'||!Object.hasOwn(CONTEXT_ACTIONS,args.action))
        throw error('Choose context action '+Object.keys(CONTEXT_ACTIONS).join(', ')+'.','CONTEXT_ARCHIVE_INVALID',{stage:'argument-validation',field:'action',reason:'invalid-action',providedType:contextType(args.action)});
      const definition=CONTEXT_ACTIONS[args.action],permitted=contextAllowed(definition);
      const ignored = Object.keys(args).filter(name => !permitted.includes(name));
      if (ignored.length) {
        const help = args.action === 'read' && ignored.includes('needle')
          ? 'Use action "search" with reference and needle, then action "read" with reference and returned match offset.'
          : args.action === 'search' && ignored.includes('offset')
            ? 'Use startOffset to resume a search. Use offset only for read.'
            : 'Send only fields used by the selected action.';
        throw error('Context action '+args.action+' does not accept '+ignored.join(', ')+'. '+help,'CONTEXT_ARCHIVE_INVALID',
          {stage:'argument-validation',field:Object.hasOwn(CONTEXT_FIELDS,ignored[0])?ignored[0]:'other',reason:'unexpected-field',ignoredFieldCount:ignored.length});
      }
      for(const name of definition.required)
        if(!Object.hasOwn(args,name))throw error('Context action '+args.action+' requires '+name+(name==='reference'?'. Copy the exact producing archive UUID.':'. Supply the exact literal target text.'),'CONTEXT_ARCHIVE_INVALID',
          {stage:'argument-validation',field:name,reason:'missing-field',providedType:'undefined'});
      for(const name of Object.keys(args)){
        if(name==='action')continue;
        const value=args[name],rule=CONTEXT_FIELDS[name];
        if(rule.type==='string'){
          if(typeof value!=='string'||(rule.minLength!==undefined&&value.length<rule.minLength)||
             (rule.maxLength!==undefined&&value.length>rule.maxLength))
            throw error('Invalid '+name+' for context action '+args.action+'.','CONTEXT_ARCHIVE_INVALID',
               {stage:'argument-validation',field:name,providedType:contextType(value),reason:typeof value!=='string'?'invalid-type':value.length===0?'empty-string':'above-maximum'});
        }else if(rule.type==='integer'&&(!Number.isSafeInteger(value)||
          (rule.minimum!==undefined&&value<rule.minimum)||(rule.maximum!==undefined&&value>rule.maximum)))
          throw error('Invalid '+name+' for context action '+args.action+'.','CONTEXT_ARCHIVE_INVALID',invalidNumberFacts(value,name,rule.minimum,rule.maximum));
      }
      if (args.action === 'list') return output(await this.list(args));
      // Omission is safe only for the unique archive actually exposed by this
      // store in this run. Never replace an explicit invalid or foreign ID.
      const reference=args.reference===undefined ? this.uniqueResultReference() : args.reference;
      Object.assign(facts,referenceFacts(this,args,reference,args.reference===undefined&&reference!==undefined?'unique-exposed':args.reference===undefined?'absent':'explicit'));
      if(reference===undefined)throw error('Supply the exact archive reference (no unique current archive); use action list to discover references.','CONTEXT_ARCHIVE_INVALID',
        {stage:'reference-resolution',field:'reference',reason:this.exposedReferences.size>1?'ambiguous-reference':'reference-required'});
      if (args.action === 'read') {
        const page=await this.read({...args,reference});
        return output(requestedMaxBytes===null?page:{...page,limitAdjusted:true,requestedMaxBytes,effectiveMaxBytes:MAX_PAGE_BYTES,
          nextAction:page.complete?'The archived result is complete.':'Continue read using the returned nextOffset; this page was bounded to the model tool budget.'});
      }
      if (args.action === 'form_fields') return output(await this.formFields({...args,reference}));
      if (args.action === 'discovery_items') return output(await this.discoveryItems({...args,reference}));
      if (args.action === 'search') return output(await this.search({...args,reference}));
      throw error('Choose context action '+Object.keys(CONTEXT_ACTIONS).join(', ')+'.');
    } catch (cause) {
      const code=cause.code||'CONTEXT_ARCHIVE_UNAVAILABLE';
      const message=String(cause.message||'Context read failed.');
      const diagnostic=projectContextFailureDiagnostic({code,contextDiagnostic:{...facts,...cause.contextDiagnostic}});
      if(code==='CONTEXT_ARCHIVE_INVALID' && args?.action==='read' && diagnostic.contextDiagnostic?.field==='maxBytes')
        return {success:false,code,...diagnostic,contentItems:[{type:'inputText',text:
          'Read did not run: maxBytes must be a whole number from '+MIN_PAGE_BYTES+' to '+MAX_PAGE_BYTES+' UTF-8 bytes. '+
          'Retry this read with a size in that range and the same archive reference and valid offset. This failure is not evidence of missing or corrupt archive text.'}]};
      if (code==='CONTEXT_ARCHIVE_INVALID' && args?.action==='search' &&
          (!Object.hasOwn(args,'needle') || typeof args.needle!=='string' || args.needle.length===0)) {
        const current = this.uniqueResultReference();
        return {success:false,code,...diagnostic,contentItems:[{type:'inputText',text:
          'Search did not run: needle must be one nonempty literal string (not an array or object). '+
          (current?'Retry with '+JSON.stringify({action:'search',reference:current,needle:'<literal text>'})+' and replace the needle placeholder.'
            :'Use only an archive already returned for this task, or list archives once. Then retry with '+JSON.stringify({action:'search',reference:'<returned UUID>',needle:'<literal text>'})+'.')+
          ' This unsuccessful lookup is NOT evidence of absence.'}]};
      }
      const recentResults = [...this.archiveProducers]
        .filter(([reference,tool]) => tool && !(code === 'CONTEXT_ARCHIVE_NOT_FOUND' && reference === diagnostic.contextDiagnostic?.archiveReference))
        .slice(-4).reverse()
        .map(([reference,tool]) => ({tool,reference}));
      const recovery = (recentResults.length
        ? 'Successful result archives exposed in this run, newest first: '+JSON.stringify(recentResults)+'. Copy the exact reference for the intended result. '
        : '')+'Use relay_context_page with {"action":"list"} for other task archives, including saved failures. '
          +'Read USER.md using relay_identity with {"action":"read","kind":"user"} and SOUL.md with {"action":"read","kind":"soul"}. '
          +'Read an observed local file with relay_workspace, action:"read", and its exact path. '
          +'For task attachments, use the attachment tools and IDs actually supplied in this run; do not treat an attachment ID as a filesystem path or an archive reference.';
      return { success:false,code,...diagnostic,
        contentItems:[{type:'inputText',text:message+' This unsuccessful lookup is NOT evidence of absence. '+(code==='CONTEXT_ARCHIVE_INVALID'||code==='CONTEXT_ARCHIVE_NOT_FOUND'?recovery:'Do not rely on the unavailable or corrupt archive.')}] };
    }
  }
}
