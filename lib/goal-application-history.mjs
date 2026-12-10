import path from 'node:path';
import { applicationTarget } from './application-history.mjs';
import { lookupJobSearchSubmission, lookupJobSearchSubmissions } from './jobsearch-batch-triage.mjs';

const invalid = message => Object.assign(new Error(message), {code:'GOAL_INVALID',status:400});
export const goalHistoryFileSchema = {type:['string','null'], minLength:1, maxLength:4096,
  description:'Optional absolute path to the designated JSON or JSONL application history file. The Goal reads this file for prior submissions. Omit to preserve it on update, or set null to clear it.'};

export function normalizeGoalHistoryFile(value) {
  if (value === null) return null;
  if (typeof value !== 'string' || value.length > 4096 || /[\x00-\x1f\x7f]/.test(value) ||
      !path.isAbsolute(value) || !/\.jsonl?$/i.test(value)) throw invalid('Choose an absolute .json or .jsonl application history file.');
  const normalized = path.normalize(value);
  if (process.platform === 'win32') {
    const root = path.parse(normalized).root;
    const drive = /^[A-Z]:\\$/i.test(root);
    const share = /^\\\\(?![?.]\\)[^\\]+\\[^\\]+\\$/.test(root);
    if (!drive && !share) throw invalid('Choose a fully qualified drive or network share path for the application history file.');
  }
  return normalized;
}

export const applicationHistoryInstructions = 'Before filling or resuming a posting, batch recognized exact ATS requisition URLs with relay_goal application_history. Check an observed embedded application frame once on a branded page. A URL returned as unresolved is not a prior attempt and is not proof of an available exact ATS identity: do not repeatedly inspect that same unchanged URL or search the filesystem for an already bound history file. Instead review the known history file directly for the employer, job and prior effects, preserve any uncertainty, and proceed with an independent eligible opening when the exact identity cannot be verified. Confirmed means skip; uncertain means reconcile before retrying the same submission; neither a draft nor a missing entry proves a new employer receipt. Reuse a known current resume instead of searching again without cause. After logging a confirmed submission or excluding a posting, close or suspend its finished task-owned browser tabs and reuse discovery tabs; preserve unfinished forms, downloads, and uncertain effects. Research and local checks never count as submissions. Count only a new, distinct employer acknowledgement.';

export async function checkGoalApplicationHistory(file, urls) {
  if (!Array.isArray(urls) || !urls.length || urls.length > 32 ||
      urls.some(url => typeof url !== 'string' || !url.trim() || url.length > 2048))
    throw invalid('Supply 1 to 32 candidate posting URLs of at most 2,048 characters each.');
  const targets = urls.map(url => applicationTarget(url));
  const keys = targets.flatMap(target => target ? [target.key] : []);
  const checked = file && keys.length ? await lookupJobSearchSubmissions(file,keys) : [];
  let known = 0;
  const results = targets.map((target, index) => {
    if (!target) return {index:index+1,disposition:'unresolved',reason:'ats_requisition_not_recognized',retrySameUrl:false};
    const row = checked[known++];
    return {index:index+1,key:target.key,disposition:row?.reportedStatus === 'draft' ? 'draft' : row?.disposition ?? 'unavailable'};
  });
  return {sourceBound:Boolean(file),results,
    guidance:'Confirmed means skip that posting. Uncertain means reconcile the prior attempt before any repeat. Draft is not a completed submission. None means no matching prior submission in the designated history, not proof of exhaustive coverage. Unresolved means this URL cannot be mapped to a recognized exact ATS requisition: inspect the embedded ATS frame once if not already observed; do not repeatedly retry an unchanged URL, and do not infer a duplicate or a safe resubmission. Preserve any unknown prior effect and continue an independent eligible opening if exact identity remains unavailable. Unavailable means the designated history could not be checked.'};
}

export async function checkGoalApplicationSubmission(file, target) {
  if (!file || !target?.key) return;
  const {disposition} = await lookupJobSearchSubmission(file, target.key);
  if (disposition === 'none') return;

  const reasons = {
    confirmed: ['GOAL_APPLICATION_ALREADY_CONFIRMED', 'The selected application history already records a confirmed submission for this exact requisition. Skip it, take the next eligible opening, and count this as a prior application.'],
    uncertain: ['GOAL_APPLICATION_PRIOR_ATTEMPT', 'The selected application history records a prior attempt on this exact requisition. Check the existing outcome before any retry. Continue with other eligible openings.'],
    unavailable: ['GOAL_APPLICATION_HISTORY_UNAVAILABLE', 'The selected application history could not be read. Recover the selected file before submitting this requisition. Other research and application preparation can continue.'],
  };
  const [code, message] = reasons[disposition] ?? reasons.unavailable;
  throw Object.assign(new Error(message + ' Requisition: ' + target.key), {
    code, actionDispatched: false, inputDispatched: false,
  });
}
