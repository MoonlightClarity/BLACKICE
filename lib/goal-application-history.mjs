import path from 'node:path';
import { applicationTarget } from './application-history.mjs';
import { DEFAULT_EMPLOYER_APPLICATION_CAP, lookupJobSearchSubmission, lookupJobSearchSubmissions, normalizeEmployerKey, objectiveMentionsEmployer, summarizeEmployerHistory } from './jobsearch-batch-triage.mjs';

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

export const applicationHistoryInstructions = 'Before filling or resuming a posting, batch recognized exact ATS requisition URLs with relay_goal application_history. Respect the per-employer application cap (max 3 confirmed applications per company across history unless the user explicitly asks to keep targeting that employer) — exclude saturated employers during discovery and switch to fresh companies instead of repeatedly scanning the same ATS boards. Check an observed embedded application frame once on a branded page. A URL returned as unresolved is not a prior attempt and is not proof of an available exact ATS identity: do not repeatedly inspect that same unchanged URL or search the filesystem for an already bound history file. Instead review the known history file directly for the employer, job and prior effects, preserve any uncertainty, and proceed with an independent eligible opening when the exact identity cannot be verified. Confirmed means skip; employerAtCap means skip that company; uncertain means reconcile before retrying the same submission; neither a draft nor a missing entry proves a new employer receipt. Reuse a known current resume instead of searching again without cause. After logging a confirmed submission or excluding a posting, close or suspend its finished task-owned browser tabs and reuse discovery tabs; preserve unfinished forms, downloads, and uncertain effects. Research and local checks never count as submissions. Count only a new, distinct employer acknowledgement.';

export async function checkGoalApplicationHistory(file, urls, { employerCap = DEFAULT_EMPLOYER_APPLICATION_CAP, objective = '' } = {}) {
  if (!Array.isArray(urls) || !urls.length || urls.length > 32 ||
      urls.some(url => typeof url !== 'string' || !url.trim() || url.length > 2048))
    throw invalid('Supply 1 to 32 candidate posting URLs of at most 2,048 characters each.');
  const targets = urls.map(url => applicationTarget(url));
  const keys = targets.flatMap(target => target ? [target.key] : []);
  const checked = file && keys.length ? await lookupJobSearchSubmissions(file,keys) : [];
  const employerSummary = file ? await summarizeEmployerHistory(file) : null;
  let known = 0;
  const results = targets.map((target, index) => {
    if (!target) return {index:index+1,disposition:'unresolved',reason:'ats_requisition_not_recognized',retrySameUrl:false};
    const row = checked[known++];
    const empKey = normalizeEmployerKey(target.employer);
    const priorCount = empKey ? (employerSummary?.counts.get(empKey)?.size || 0) : 0;
    const atCap = priorCount >= employerCap && !objectiveMentionsEmployer(objective, target.employer);
    return {index:index+1,key:target.key,disposition:row?.reportedStatus === 'draft' ? 'draft' : row?.disposition ?? 'unavailable',
      ...(atCap ? {employerPriorApplications: priorCount, employerAtCap: true} : {})};
  });
  const saturatedEmployers = employerSummary
    ? [...employerSummary.counts.entries()]
        .filter(([, set]) => set.size >= employerCap)
        .sort((a, b) => b[1].size - a[1].size)
        .slice(0, 25)
        .map(([k, set]) => ({ employer: employerSummary.labels.get(k) || k, count: set.size }))
    : [];
  return {sourceBound:Boolean(file),results,
    ...(saturatedEmployers.length ? { employerCap, saturatedEmployers } : {}),
    guidance:'Confirmed means skip that posting. employerAtCap means this employer already has 3+ applications in history — skip it and discover fresh employers instead unless the user explicitly requested that company. Uncertain means reconcile the prior attempt before any repeat. Draft is not a completed submission. None means no matching prior submission in the designated history, not proof of exhaustive coverage. Unresolved means this URL cannot be mapped to a recognized exact ATS requisition: inspect the embedded ATS frame once if not already observed; do not repeatedly retry an unchanged URL, and do not infer a duplicate or a safe resubmission. Preserve any unknown prior effect and continue an independent eligible opening if exact identity remains unavailable. Unavailable means the designated history could not be checked.'};
}

export async function checkGoalApplicationSubmission(file, target, { employerCap = DEFAULT_EMPLOYER_APPLICATION_CAP, objective = '' } = {}) {
  if (!file || !target?.key) return;
  const {disposition} = await lookupJobSearchSubmission(file, target.key);
  if (disposition !== 'none') {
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
  const parts = target.key.split(':');
  const slug = target.employer || (parts.length >= 3 ? parts[parts.length - 2] : '');
  const empKey = normalizeEmployerKey(slug);
  if (!empKey || objectiveMentionsEmployer(objective, slug)) return;
  const summary = await summarizeEmployerHistory(file);
  const priorCount = summary?.counts.get(empKey)?.size || 0;
  if (priorCount >= employerCap) {
    const label = summary.labels.get(empKey) || slug;
    throw Object.assign(new Error(
      `The selected application history already records ${priorCount} applications at "${label}" (per-employer cap: ${employerCap}). Skip remaining openings at this company and discover roles at fresh employers instead. Requisition: ${target.key}`
    ), {
      code: 'GOAL_EMPLOYER_APPLICATION_LIMIT', actionDispatched: false, inputDispatched: false,
    });
  }
}
