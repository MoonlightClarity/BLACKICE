import { observedFormQuestions } from './browser-form-question.mjs';
import { browserFieldEditOutcome } from './browser-field-edit-outcome.mjs';
import { setTimeout as delay } from 'node:timers/promises';

const boundedString = maxLength => ({ type: 'string', minLength: 1, maxLength });
const properties = {
  ref: boundedString(300), text: { type: 'string', maxLength: 16384 },
  option: boundedString(500), checked: { type: 'boolean' },
  paths: { type: 'array', minItems: 1, maxItems: 10, items: boundedString(32767) },
};
export const formFieldsSchema = {
  type: 'array', minItems: 0, maxItems: 50,
  description: 'For each field ref, use one of its observed answerKinds. text sets a value; option selects an exact displayed label; checked sets a checkable control; paths uploads files. A plain button from a control record uses relay_browser click instead of a field answer.',
  items: { type: 'object', properties, required: ['ref'], additionalProperties: false,
    oneOf: ['text','option','checked','paths'].map(key => ({ required: [key] })) },
};

const stop = (code, message, detail = {}) => Object.assign(new Error(message), { code, ...detail });
const validString = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max;
const own = (object, key) => Object.hasOwn(object, key);
function validate(args) {
  if (!args || !validString(args.tabId, 200) || !validString(args.expectedUrl, 20000) ||
      !validString(args.expectedDocumentId, 200) || !Array.isArray(args.fields) ||
      (!args.fields.length && !args.submitRef) || args.fields.length > 50 ||
      (args.submitRef !== undefined && !validString(args.submitRef, 300))) return false;
  const refs = new Set();
  for (const field of args.fields) {
    if (!field || typeof field !== 'object' || Array.isArray(field) || !validString(field.ref, 300) ||
        refs.has(field.ref) || field.ref === args.submitRef || Object.keys(field).length !== 2) return false;
    refs.add(field.ref);
    if (!(typeof field.text === 'string' && field.text.length <= 16384 || validString(field.option, 500) ||
          typeof field.checked === 'boolean' || Array.isArray(field.paths) && field.paths.length > 0 &&
          field.paths.length <= 10 && field.paths.every(path => validString(path, 32767)))) return false;
  }
  return true;
}

function controls(page) {
  return (page?.frames || []).flatMap(frame => (frame.elements || [])
    .filter(element => typeof element?.ref === 'string').map(element => ({ frame, element })));
}
function checkableControl(element) {
  return ['checkbox', 'radio'].includes(element.type) || ['checkbox', 'radio', 'switch'].includes(element.role);
}
function structuralSignature({ frame, element }) {
  const domId = element.fieldContext?.domId?.trim() || null;
  const domName = element.fieldContext?.domName?.trim() || null;
  return JSON.stringify([frame.frame, frame.url, element.tag, element.type, element.role,
    domId, domName, element.formOwnerRef || element.formId || null,
    checkableControl(element) && element.radioGroup ? element.radioGroup : null]);
}
function signature({ frame, element }) {
  // An accessible name can include a selected value, and React may replace a
  // control on every edit. A unique observed HTML id/name is a stronger identity
  // than its transient node ref or value-dependent accessible label.
  const domId = element.fieldContext?.domId?.trim();
  const domName = element.fieldContext?.domName?.trim();
  if (domId || domName) return JSON.stringify([frame.frame, frame.url,
    element.tag, element.type, element.role,
    domId ? ['id', domId] : checkableControl(element) ? ['name', domName, element.name] : ['name', domName]]);
  return JSON.stringify([frame.frame, frame.url, element.tag, element.type, element.role,
    element.name, element.formOwnerRef, element.formId, element.hasFormOwner, element.radioGroup, element.fieldContext]);
}
function capture(rows, ref) {
  const matches = rows.filter(row => row.element.ref === ref);
  if (matches.length !== 1) throw stop('FORM_TARGET_UNAVAILABLE', 'Requested ref is absent or ambiguous in the starting document.');
  const match = matches[0], identity = signature(match);
  const rebind = Boolean(match.element.name?.trim() || Object.keys(match.element.fieldContext || {}).length) &&
    rows.filter(row => signature(row) === identity).length === 1 && !match.frame.truncated;
  return { ref, identity, structural: structuralSignature(match), rebind, frame: match.frame.frame, formOwner: match.element.formOwnerRef || match.element.formId };
}
function resolve(page, target) {
  const rows = controls(page), same = rows.filter(row => signature(row) === target.identity);
  const exact = same.find(row => row.element.ref === target.ref)
    || rows.find(row => row.element.ref === target.ref && structuralSignature(row) === target.structural);
  if (exact) return exact;
  if (target.rebind && same.length === 1 && !same[0].frame.truncated) return same[0];
  throw stop('FORM_TARGET_CHANGED', 'The current page no longer has a uniquely identifiable requested control.');
}

function linkedOptions({ frame, element }) {
  const context = frame.interactionContext;
  if (!context || context.truncated || context.diagnosticFailures?.length) return [];
  const regions = new Set((context.regions || []).filter(region => region.role === 'listbox').map(region => region.id));
  const relations = context.relationships || [];
  const ownedRegions = new Set(relations.filter(link => link.controllerRef === element.ref && regions.has(link.region) &&
    !relations.some(other => other.region === link.region && other.controllerRef !== element.ref)).map(link => link.region));
  return (frame.elements || []).filter(row => row.role === 'option' && !row.disabled && !row.hidden && ownedRegions.has(row.interactionRegion));
}

function kind(field) {
  return ['text','option','checked','paths'].find(key => own(field, key));
}
// Match the observed native control before fallback accessibility roles. Native file
// inputs, for example, can be reported with role=textbox by the browser driver.
export function browserFormFieldAnswerKinds(element) {
  if (element.tag === 'input' && element.type === 'file') return ['paths'];
  if (['checkbox','radio','switch'].includes(element.role) ||
      element.tag === 'input' && ['checkbox','radio'].includes(element.type)) return ['checked'];
  if (element.tag === 'select') return ['option'];
  const button = element.tag === 'button' || element.role === 'button' ||
    element.tag === 'input' && ['hidden','button','submit','image','reset'].includes(element.type);
  if (element.role === 'combobox') {
    const editable = !element.disabled && !element.readOnly && (element.tag === 'textarea' ||
      element.tag === 'input' && ['text','search','email','url','tel','number','password'].includes(element.type || 'text'));
    return editable ? ['option','text'] : ['option'];
  }
  if (button) return [];
  const textual = element.tag === 'textarea' || element.tag === 'input' ||
    ['textbox','searchbox','spinbutton'].includes(element.role);
  return textual ? ['text'] : [];
}
function standaloneButton(element) {
  return element.tag === 'button' && element.role === 'button' && !element.disabled && !element.readOnly &&
    !element.hidden && !element.formId && !element.formOwnerRef && !element.hasFormOwner && element.name?.trim();
}
function requestedButton(field, element) {
  return standaloneButton(element) && (field.checked === true || field.option === element.name);
}
function buttonRecovery(page, row) {
  const question = observedFormQuestions(row.frame).get(row.element.ref);
  if (!question || question.refs.length < 2 || !page.observationReceipt) return;
  const group = (row.frame.elements || []).filter(element => question.refs.includes(element.ref));
  if (group.length !== question.refs.length || !group.every(standaloneButton) ||
      new Set(group.map(element => element.name)).size !== group.length) return;
  return {
    frame:row.frame.frame, question:question.question, label:row.element.name,
    ...(question.choices ? {choices:question.choices} : {}),
    tool:'relay_browser', nextCall:{action:'click',browser:'relay',tabId:page.tabId,ref:row.element.ref,
      expectedUrl:page.url,expectedDocumentId:page.documentId,observationReceipt:page.observationReceipt},
    guidance:'Use this standalone button only if its question and label match the intended answer and it still needs activation. Inspect the result for selection or validation. A click receipt alone does not verify an answer.',
  };
}
export function isObservedFormSubmitControl(element) {
  return !element.disabled && !element.hidden && Boolean(element.formId || element.hasFormOwner) &&
    (element.tag === 'button' || element.tag === 'input') && !browserFormFieldAnswerKinds(element).length &&
    (element.type === 'submit' || element.tag === 'input' && element.type === 'image');
}
function isSubmitControl(element) {
  // A visual button is not necessarily Submit. Honor native submit semantics
  // even when the application does not expose an explicit form-owner flag.
  return !element.disabled && !element.hidden && ['button','input'].includes(element.tag) &&
    ['submit','image'].includes(element.type) && !browserFormFieldAnswerKinds(element).length;
}
function activeQuestion({element}) {
  return !element.disabled && !element.readOnly && (['textarea','select'].includes(element.tag) ||
    element.tag === 'input' && !['hidden','submit','reset','image','button'].includes(element.type) ||
    ['textbox','searchbox','spinbutton','checkbox','radio','switch','combobox'].includes(element.role));
}
function questionsFor(rows, submit) {
  return rows.filter(row => row.frame.frame === submit.frame &&
    (row.element.formOwnerRef || row.element.formId) === submit.formOwner && activeQuestion(row));
}
function newlyRevealed(starting, current) {
  const counts = new Map();
  for (const row of starting) { const key = signature(row); counts.set(key,(counts.get(key) || 0) + 1); }
  return current.filter(row => {
    const key = signature(row), count = counts.get(key) || 0;
    if (!count) return true;
    counts.set(key,count - 1);
    return false;
  });
}
const normalizeOptionLabel = value => String(value || '').replace(/\s+/g, ' ').trim();
const OPTION_BOUNDARY = /[\s,;:()\/\-–—]/u;
function uniqueOptionMatch(items, requested, labelOf, { allowPrefix = false } = {}) {
  const exact = items.filter(item => labelOf(item) === requested);
  if (exact.length) return exact;
  const needle = normalizeOptionLabel(requested);
  if (!needle) return [];
  const normalized = items.filter(item => normalizeOptionLabel(labelOf(item)) === needle);
  if (normalized.length === 1) return normalized;
  if (normalized.length > 1) return [];
  const lowerNeedle = needle.toLowerCase();
  const folded = items.filter(item => normalizeOptionLabel(labelOf(item)).toLowerCase() === lowerNeedle);
  if (folded.length === 1) return folded;
  if (folded.length > 1 || !allowPrefix) return [];
  const prefixed = items.filter(item => {
    const label = normalizeOptionLabel(labelOf(item)).toLowerCase();
    return label.startsWith(lowerNeedle) && label.length > lowerNeedle.length && OPTION_BOUNDARY.test(label[lowerNeedle.length]);
  });
  return prefixed.length === 1 ? prefixed : [];
}
function nativeOption(row, label) {
  const all = row.element.options || [];
  const options = uniqueOptionMatch(all, label, option => option.label);
  if (options.length !== 1 || all.filter(option => option.value === options[0].value).length !== 1) {
    const availableOptions = all.map(option => option.label).filter(Boolean).slice(0, 24);
    throw stop('FORM_OPTION_UNAVAILABLE', 'The select does not expose a unique matching label and value.',
      availableOptions.length ? { availableOptions } : {});
  }
  return options[0];
}
function textMatches(element, text) {
  if (typeof element.value !== 'string' || element.value.length >= 300) return false;
  const outcome = browserFieldEditOutcome('fill', text, { type: element.type || element.tag,
    role: element.role, value: element.value, length: element.value.length }, {});
  return outcome.fieldValueState === undefined;
}
function checkedOption(row, label) {
  const current = linkedOptions(row);
  if (current.length) return current.filter(option => option.name === label).length === 1 &&
    current.some(option => option.name === label && option.selected === true);
  return row.element.expanded !== true && row.element.expanded !== 'true' && row.element.value === label;
}

function project(page) {
  if (!page || typeof page !== 'object') return undefined;
  const rows = controls(page).filter(({element}) => ['input','select','textarea','button'].includes(element.tag) ||
    ['textbox','checkbox','radio','combobox','switch','button','option'].includes(element.role));
  const fields = rows.slice(0,24).map(({element}) => {
    const control = Object.fromEntries(['ref','tag','role','type','name','required','disabled','checked','selected','expanded']
      .filter(key => element[key] !== undefined).map(key => [key, typeof element[key] === 'string' ? element[key].slice(0,300) : element[key]]));
    if (element.options) control.options = element.options.slice(0,6).map(option => String(option.label).slice(0,70));
    return control;
  });
  const validation = (page.frames || []).flatMap(frame => frame.validation || []).slice(0,12)
    .map(item => ({name: String(item.name || '').slice(0,120), message: String(item.message || '').slice(0,300)}));
  return {tabId: page.tabId, url: page.url, documentId: page.documentId,
    ...(page.observationReceipt ? {observationReceipt: page.observationReceipt} : {}), controls: fields,
    ...(rows.length > fields.length ? {additionalControls: rows.length - fields.length} : {}),
    ...(validation.length ? {validation} : {}), ...(page.navigationUnsettled ? {navigationUnsettled:true} : {})};
}

export async function executeBrowserForm(args, {browserCall, signal}) {
  const fields = [], proofs = [], recoveries = [];
  let page, pending, submission, dispatched = false, uncertain = false;
  function result(status, error) {
    const childDispatched = uncertain ? undefined : dispatched;
    const observation = project(page);
    const body = {status, fields, ...(recoveries.length?{recoveries}:{}), requestedFields:Array.isArray(args?.fields) ? args.fields.length : 0, ...(pending ? {stopped:pending} : {}), ...(submission ? {submission} : {}),
      ...(error ? {code:error.code, message:String(error.message).slice(0,650)} : {}),
      ...(observation ? {page:observation} : {})};
    return {success: !error, ...(error ? {code:error.code} : {}),
      ...(childDispatched === undefined ? {} : {actionDispatched:childDispatched}),
      contentItems:[{type:'inputText',text:JSON.stringify(body)}]};
  }
  function sameLiveDocument() {
    const token = ref => /^[^:]+:([^:]+):\d+$/.exec(String(ref))?.[1];
    const wanted = [...(args.fields || []).map(field => field.ref), args.submitRef]
      .filter(Boolean).map(token);
    const live = new Set((page.frames || [])
      .flatMap(frame => frame.elements || []).map(element => token(element.ref)));
    return wanted.length > 0 && wanted.every(value => value && live.has(value));
  }
  function current() {
    if (page && page.tabId === args.tabId && page.url === args.expectedUrl &&
        page.documentId && page.documentId !== args.expectedDocumentId &&
        sameLiveDocument())
      args = {...args, expectedDocumentId: page.documentId};
    if (!page || page.tabId !== args.tabId || page.url !== args.expectedUrl || page.documentId !== args.expectedDocumentId ||
        !page.frames?.length || page.protectedContent || page.pendingInteraction || page.navigationUnsettled ||
        page.navigationError || page.externalHandoff || page.observationUnavailable)
      throw stop('FORM_DOCUMENT_CHANGED','The original form document or its usable observation changed.');
  }
  async function call(action, extra = {}, final = false) {
    if (signal?.aborted) throw stop('FORM_CANCELLED','The form operation was cancelled.');
    const mutating = action !== 'snapshot';
    let raw;
    try {
      raw = await browserCall({ action, browser:'relay', tabId:args.tabId,
        ...(mutating ? {expectedUrl:args.expectedUrl,expectedDocumentId:args.expectedDocumentId} : {}),
        ...extra });
    } catch (error) {
      if (mutating && error?.actionDispatched !== false) uncertain = true;
      throw stop(error?.code || 'FORM_CHILD_ERROR', error?.message || 'Browser child outcome unavailable.');
    }
    const item = raw?.contentItems?.find(part => part.type === 'inputText');
    let body;
    try { body = JSON.parse(item?.text); } catch { /* Native failures can also carry a plain message. */ }
    const didDispatch = raw?.actionDispatched ?? body?.actionDispatched;
    if (mutating && didDispatch === true) dispatched = true;
    if (!raw?.success || body?.success === false) {
      const focusRefusal = action==='fill' && raw?.code==='BROWSER_INPUT_FOCUS_CHANGED' &&
        body?.code===raw.code && raw.inputDispatched===false && body.inputDispatched===false &&
        body.keyboardStage==='pre-key-input' && raw.actionDispatched!==true && body.actionDispatched!==true;
      // React remounts can invalidate the next field ref without dispatching
      // any input. A retry is permitted only with matching explicit no-input
      // evidence from both the adapter and its returned browser observation.
      const staleRefusal = action === 'fill' && raw?.code === 'BROWSER_REF_STALE' &&
        body?.code === raw.code && raw.actionDispatched === false && body.actionDispatched === false &&
        raw.inputDispatched === false && body.inputDispatched === false;
      if (mutating && didDispatch === undefined && !focusRefusal && !staleRefusal) uncertain = true;
      if (body?.recovery?.observation) page = body.recovery.observation;
      throw stop(raw?.code || body?.code || 'FORM_CHILD_ERROR', body?.error || item?.text || 'Browser child failed.',
        focusRefusal ? {focusRefusal:true} : staleRefusal ? {staleRefusal:true} : {});
    }
    if (mutating) {
      if (didDispatch === false) throw stop('FORM_CHILD_UNDISPATCHED','The requested input did not dispatch.');
      const receipt = body?.receipt;
      const confirmed = action === 'click' ? receipt?.clicked === extra.ref || receipt?.clicked === true :
        action === 'fill' ? receipt?.filled === true : action === 'select' ? receipt?.selected === extra.value :
        action === 'upload' && receipt?.deliveryVerified === true;
      if (didDispatch === true || confirmed) dispatched = true;
      else {
        uncertain = true;
        throw stop('FORM_CHILD_UNVERIFIED','The browser did not return an input dispatch receipt.');
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        uncertain = true;
        throw stop('FORM_CHILD_UNVERIFIED','The browser input returned without its observation.');
      }
    }
    page = body;
    if (final && (body.tabId !== args.tabId || !body.documentId || !body.url || !body.frames?.length ||
        body.navigationUnsettled || body.observationUnavailable || body.protectedContent || body.navigationError ||
        body.pendingInteraction || (body.receipt?.clicked !== extra.ref && body.receipt?.clicked !== true))) {
      uncertain = true;
      throw stop('FORM_SUBMISSION_UNVERIFIED','Submit was attempted. Its receipt or destination observation is incomplete. Inspect the destination before any further input.');
    }
    if (!final) current();
    return body;
  }
  function editable(row) {
    if (row.element.disabled || row.element.readOnly) throw stop('FORM_CONTROL_UNAVAILABLE','The current control is disabled or read-only.');
  }
  async function verifyCombo(target, field) {
    let row = resolve(page,target);
    if (checkedOption(row,field.option)) return;
    if (row.element.expanded !== 'true' && row.element.expanded !== true) {
      await call('click',{ref:row.element.ref});
      row = resolve(page,target);
    }
    if (!checkedOption(row,field.option)) throw stop('FORM_VALUE_UNVERIFIED','The selected option could not be verified on this control.');
    // If verification reopened the list, dismiss it through the same control.
    if (row.element.expanded === 'true' || row.element.expanded === true) await call('click',{ref:row.element.ref});
  }
  async function apply(field,target) {
    let row = resolve(page,target);
    const accepted = browserFormFieldAnswerKinds(row.element);
    if (!accepted.includes(kind(field))) {
      pending.answerKinds = accepted;
      if (requestedButton(field,row.element)) {
        // This read is only for recovery. An answer-shaped request never
        // authorizes this executor to infer a button action or its effect.
        if (!row.frame.structure) {
          await call('snapshot',{view:'structure'});
          row = resolve(page,target);
        }
        if (requestedButton(field,row.element)) {
          const recovery = buttonRecovery(page,row);
          if (recovery) pending.recovery = recovery;
        }
      }
      const guidance = pending.recovery ? 'This is a standalone choice button. Review the returned guarded click and verify its result.' :
        accepted.length ? 'Use one of the returned answerKinds for this field.' :
        'This control does not accept a field answer. Inspect the current page control for its supported action.';
      throw stop('FORM_CONTROL_TYPE',guidance);
    }
    if (own(field,'text')) {
      if (textMatches(row.element,field.text)) return {already:true};
      editable(row);
      let editedRef = row.element.ref, observed;
      try{observed=await call('fill',{ref:editedRef,text:field.text});}
      catch(error){
        if(!error.focusRefusal && !error.staleRefusal)throw error;
        // The native handler proved the requested text was not dispatched.
        // Re-observe the exact document and uniquely identify the same field.
        // One retry only; never replay a possibly dispatched input or Submit.
        recoveries.push({ref:field.ref,code:error.code,state:'no-input-dispatched'});
        await call('snapshot',{view:'structure'});
        row=resolve(page,target);editable(row);
        if(!browserFormFieldAnswerKinds(row.element).includes('text'))throw error;
        if(textMatches(row.element,field.text))return {already:true};
        editedRef=row.element.ref;
        observed=await call('fill',{ref:editedRef,text:field.text});
        recoveries.at(-1).state='retry-returned';
      }
      row = resolve(page,target);
      if (!textMatches(row.element,field.text) && !(observed.receipt?.filled === true &&
          !observed.fieldValueState && row.element.ref === editedRef && observed.fieldValueVerified === true && Number.isSafeInteger(row.element.valueRevision)))
        throw stop('FORM_VALUE_UNVERIFIED','The supplied text could not be verified.');
      return {editedRef:row.element.ref,valueRevision:row.element.valueRevision};
    }
    if (own(field,'checked')) {
      if (row.element.checked === field.checked) return {already:true};
      editable(row);
      if (typeof row.element.checked !== 'boolean' && row.element.checked !== 'mixed' ||
          (row.element.role === 'radio' || row.element.type === 'radio') && !field.checked)
        throw stop('FORM_CHECK_UNAVAILABLE','This control cannot be toggled to the requested observed state.');
      await call('click',{ref:row.element.ref});
      if (resolve(page,target).element.checked !== field.checked) throw stop('FORM_VALUE_UNVERIFIED','The requested checked state was not observed.');
      return {};
    }
    if (own(field,'paths')) {
      editable(row);
      const upload = await call('upload',{ref:row.element.ref,paths:field.paths});
      if (upload.receipt?.deliveryVerified !== true || upload.receipt.inputSelection !== 'retained')
        throw stop('FORM_UPLOAD_UNVERIFIED','The upload did not return verified delivery and retention.');
      try {
        row = resolve(page,target);
        return {uploadedRef:row.element.ref, observedValue:row.element.value};
      } catch (error) {
        if (error?.code === 'FORM_TARGET_CHANGED' && !args.submitRef) {
          return {uploadedRef:target.ref, replacedAfterVerifiedUpload:true};
        }
        throw error;
      }
    }
    if (row.element.tag === 'select') {
      const option = nativeOption(row,field.option);
      if (row.element.value === option.value && row.element.selectedIndex !== -1) return {already:true,selectedLabel:option.label,selectedValue:option.value};
      editable(row);
      await call('select',{ref:row.element.ref,value:option.value});
      row = resolve(page,target);
      if (row.element.value !== option.value || row.element.selectedIndex === -1)
        throw stop('FORM_VALUE_UNVERIFIED','The requested native option was not selected.');
      return {selectedLabel:option.label,selectedValue:option.value};
    }
    if (linkedOptions(row).length && checkedOption(row,field.option)) return {already:true,selectedLabel:field.option};
    editable(row);
    if (row.element.expanded !== 'true' && row.element.expanded !== true && !linkedOptions(row).length) {
      await call('click',{ref:row.element.ref});
      row = resolve(page,target);
    }
    let choices = uniqueOptionMatch(linkedOptions(row), field.option, option => option.name, { allowPrefix: true });
    // A searchable combobox may materialize or filter options only after typing.
    // The search string is a query, never evidence of selection.
    if (!choices.length && row.element.tag === 'input' && ['text','search'].includes(row.element.type) &&
        !row.element.readOnly && row.element.value !== field.option) {
      await call('fill',{ref:row.element.ref,text:field.option});
      row = resolve(page,target);
      let options = linkedOptions(row);
      choices = uniqueOptionMatch(options, field.option, option => option.name, { allowPrefix: true });
      if (!choices.length) {
        let previous = JSON.stringify(options.map(option => option.name));
        for (const waitMs of [0, 150, 250, 350]) {
          if (waitMs > 0) await delay(waitMs, undefined, { signal }).catch(() => {
            if (signal?.aborted) throw stop('FORM_CANCELLED','The form operation was cancelled.');
          });
          await call('snapshot');
          row = resolve(page,target);
          options = linkedOptions(row);
          choices = uniqueOptionMatch(options, field.option, option => option.name, { allowPrefix: true });
          const current = JSON.stringify(options.map(option => option.name));
          if (choices.length === 1 || (options.length > 0 && current === previous)) break;
          previous = current;
        }
      }
    }
    if (choices.length !== 1) {
      const availableOptions = linkedOptions(row).map(option => option.name).filter(Boolean).slice(0, 24);
      throw stop('FORM_OPTION_UNAVAILABLE','The linked listbox has no unique enabled option with the supplied label.',
        availableOptions.length ? { availableOptions } : {});
    }
    await call('click',{ref:choices[0].ref});
    await verifyCombo(target, { ...field, option: choices[0].name });
    return {selectedLabel:choices[0].name};
  }

  try {
    if (!validate(args)) throw stop('FORM_ARGUMENTS','Supply one current document, distinct refs and exactly one answer per field.');
    await call('snapshot');
    const starting = controls(page);
    const targets = args.fields.map((field,index) => {
      pending = {index,ref:field.ref,kind:kind(field),stage:'identify'};
      return capture(starting,field.ref);
    });
    pending = undefined;
    const submit = args.submitRef ? capture(starting,args.submitRef) : null;
    if (submit) {
      const element = resolve(page,submit).element;
      // Modern React/SPA forms (e.g. Ashby) may emit <button type="submit">
      // without a parent <form> element. Allow submitting with fields:[] when
      // the frame itself holds unowned interactive form controls.
      const unownedFormFrame = !targets.length && starting.some(row => row.frame.frame === submit.frame &&
        !row.element.formId && !row.element.hasFormOwner && activeQuestion(row) && row.element.type !== 'search');
      const validSubmit = (targets.length || unownedFormFrame) ? isSubmitControl(element) : isObservedFormSubmitControl(element);
      if (!validSubmit || targets.some(target => target.frame !== submit.frame || target.formOwner !== submit.formOwner))
        throw stop('FORM_SUBMIT_TARGET','The requested submit control does not belong to the observed form.');
    }
    for (const [index,field] of args.fields.entries()) {
      pending = {index,ref:field.ref,kind:kind(field)};
      const proof = await apply(field,targets[index]);
      proofs.push(proof);
      const outcome = {...pending,status:proof.already ? 'already-set' : 'verified'};
      if (kind(field) === 'option' && proof.selectedLabel && proof.selectedLabel !== field.option) {
        outcome.requested = field.option;
        outcome.selected = proof.selectedLabel;
      }
      if (kind(field) === 'text') {
        const row = resolve(page,targets[index]);
        // A typed value can be visible while HTML validity still rejects the
        // field (for example, an autocomplete whose choice was not committed).
        // Surface this discrepancy instead of implying form acceptance.
        const nativeName = row.element.fieldContext?.domName || row.element.fieldContext?.domId;
        const invalid = nativeName && (row.frame.validation || []).filter(item => item.name === nativeName);
        if (invalid?.length === 1) outcome.nativeValidation = {
          state:'invalid', message:String(invalid[0].message || '').slice(0,300),
        };
        if (row.element.role === 'combobox') {
          outcome.verification = 'text-entry-only';
          outcome.optionSelection = 'unverified';
          const choices = linkedOptions(row).map(option => option.name).filter(Boolean);
          if (choices.length) outcome.visibleOptionLabels = choices.slice(0,8).map(label => label.slice(0,200));
        }
      }
      fields.push(outcome);
    }
    pending = undefined;
    if (submit) {
      // Some custom controls expose their selection only while open. Perform
      // these checks first so their events cannot invalidate a text or check
      // value after the final read-only comparison.
      for (const [index,field] of args.fields.entries()) {
        if (own(field,'option') && resolve(page,targets[index]).element.tag !== 'select') {
          pending = {index,ref:field.ref,kind:'option',stage:'before-submit'};
          await verifyCombo(targets[index],{...field,option:proofs[index]?.selectedLabel || field.option});
        }
      }
      for (const [index,field] of args.fields.entries()) {
        pending = {index,ref:field.ref,kind:kind(field),stage:'before-submit'};
        const target = targets[index], row = resolve(page,target), proof = proofs[index];
        let verified;
        if (own(field,'text')) verified = textMatches(row.element,field.text) ||
          Number.isSafeInteger(proof.valueRevision) && row.element.ref === proof.editedRef && row.element.valueRevision === proof.valueRevision;
        else if (own(field,'paths')) verified = row.element.ref === proof.uploadedRef && row.element.value === proof.observedValue;
        else if (own(field,'checked')) verified = row.element.checked === field.checked;
        else if (row.element.tag === 'select') verified = row.element.value === (proof.selectedValue ?? nativeOption(row,proof.selectedLabel || field.option).value) && row.element.selectedIndex !== -1;
        else verified = !row.element.value || checkedOption(row,proof.selectedLabel || field.option);
        if (!verified) throw stop('FORM_VALUE_CHANGED','A previously verified field changed before submission.');
      }
      pending = {ref:args.submitRef,stage:'submit'};
      const newQuestions = newlyRevealed(questionsFor(starting,submit),questionsFor(controls(page),submit));
      if (newQuestions.length) {
        pending.newQuestions = newQuestions.slice(0,20).map(({element}) => ({
          ref:element.ref, name:String(element.name || '').slice(0,300), type:element.type, role:element.role,
          ...(element.fieldContext ? {fieldContext:element.fieldContext} : {}), required:element.required,
        }));
        throw stop('FORM_NEW_FIELDS','New questions appeared on this form. Review them before submitting.');
      }
      const row = resolve(page,submit);
      editable(row);
      submission = {status:'requested',ref:row.element.ref};
      const final = await call('click',{ref:row.element.ref},true);
      submission = {status:'click-returned',ref:row.element.ref,
        ...(final?.frames ? {visibleText:final.frames.map(frame=>String(frame.text || '').slice(0,600)).join('\n').slice(0,1200)} : {})};
      pending = undefined;
    }
    return result(submission ? 'submit-click-returned' : 'fields-verified');
  } catch (error) {
    if (pending && Array.isArray(error?.availableOptions) && error.availableOptions.length) {
      pending.availableOptions = error.availableOptions;
    }
    return result(uncertain ? 'unknown-effect' : dispatched || fields.length ? 'partial' : 'stopped',
      stop(error?.code || 'FORM_EXECUTION_ERROR',error?.message || 'Form execution failed.'));
  }
}
