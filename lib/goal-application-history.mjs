import path from 'node:path';
import { applicationTarget } from './application-history.mjs';
import { DEFAULT_EMPLOYER_APPLICATION_CAP, jobSearchHistoryRevision, lookupJobSearchSubmissions, normalizeEmployerKey, objectiveMentionsEmployer, readJobSearchHistory, summarizeEmployerHistory } from './jobsearch-batch-triage.mjs';

const invalid = message => Object.assign(new Error(message), {code:'GOAL_INVALID',status:400});
export const goalHistoryFileSchema = {type:['string','null'], minLength:1, maxLength:4096,
  description:'Optional absolute path to the designated JSON or JSONL application history file. The Goal may consult this file for prior submissions, but it never blocks, delays or skips an application. Omit to preserve it on update, or set null to clear it.'};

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

export const applicationHistoryInstructions = 'Before filling or resuming a posting you may consult relay_goal application_history with the exact ATS requisition URLs you recognized. It reports what the designated history file records for those postings and nothing more: a missing, unreadable, malformed or rewritten file simply means no known prior submission. Treat every disposition as one advisory signal beside recent postings on the employer site, the site\'s own already-applied message, and one quick search of your confirmation email. Those signals decide whether a role was already applied to; none of them may block, delay or skip an application, and a duplicate application costs less than a missed one. Check an observed embedded application frame once on a branded page. A URL returned as unresolved is not a prior attempt and is not proof of an available exact ATS identity: do not repeatedly inspect that same unchanged URL or search the filesystem for an already bound history file. Preserve any uncertainty and proceed with an independent eligible opening when the exact identity cannot be verified. Neither a draft nor a missing entry proves a new employer receipt. Prefer fresh employers over a company you already applied to, but treat that as a preference rather than a limit. Reuse a known current resume instead of searching again without cause. After logging a confirmed submission or excluding a posting, close or suspend its finished task-owned browser tabs and reuse discovery tabs; preserve unfinished forms, downloads, and uncertain effects. Research and local checks never count as submissions. Count only a new, distinct employer acknowledgement.';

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
    guidance:'Confirmed means the designated history records a prior confirmed submission for that exact requisition. employerAtCap means the designated history records 3+ applications at that employer. Both are advisory signals: weigh them against recent postings on the employer site, the site\'s own already-applied message, and one quick confirmation-email search, then decide. Uncertain means the history records an attempt whose outcome is unknown; preserve that uncertainty and check the outcome before repeating it. Draft is not a completed submission. None means no matching prior submission in the designated history, not proof of exhaustive coverage. Unresolved means this URL cannot be mapped to a recognized exact ATS requisition: inspect the embedded ATS frame once if not already observed; do not repeatedly retry an unchanged URL, and do not infer a duplicate or a safe resubmission. Preserve any unknown prior effect and continue an independent eligible opening if exact identity remains unavailable. Unavailable means the designated history could not be checked, which never stops an application. No disposition here blocks, delays or skips an application.'};
}

// The designated history is advisory. A ledger that is missing, unreadable,
// malformed or being rewritten by another task must never stop a submission,
// so the reader is cached per file revision and every failure is reported as a
// warning instead of an error.
const ledgerCache = new Map();
const MAX_LEDGER_CACHE = 16;

async function loadLedger(file) {
  const revision = await jobSearchHistoryRevision(file);
  const cached = ledgerCache.get(file);
  if (cached && cached.revision === revision) {
    ledgerCache.delete(file);
    ledgerCache.set(file, cached);
    return cached;
  }
  const history = await readJobSearchHistory(file);
  const entry = {...history, revision};
  ledgerCache.delete(file);
  ledgerCache.set(file, entry);
  while (ledgerCache.size > MAX_LEDGER_CACHE) ledgerCache.delete(ledgerCache.keys().next().value);
  return entry;
}

export function applicationLedgerUnavailableNotice(error) {
  const reason = String(error?.message || error || 'the file could not be read').slice(0, 200);
  return {code:'GOAL_APPLICATION_LEDGER_UNAVAILABLE', severity:'warning', blocking:false,
    message:'The designated application history could not be read (' + reason + '). It is advisory only: continue this submission. Decide a duplicate from recent postings, the site\'s own already-applied message, and one quick confirmation-email search.'};
}

// Report what the designated history knows about this requisition without
// deciding anything. Every notice is advisory: the host neither skips nor
// blocks an application because of a ledger record.
export async function applicationLedgerNotices(file, target, { employerCap = DEFAULT_EMPLOYER_APPLICATION_CAP, objective = '' } = {}) {
  if (!file) return [];
  const notices = [];
  let ledger;
  try { ledger = await loadLedger(file); }
  catch (error) { notices.push(applicationLedgerUnavailableNotice(error)); return notices; }
  if (target?.key) {
    const states = new Set(ledger.rows.filter(row => row.key === target.key).map(row => row.state));
    if (states.has('confirmed_record')) notices.push({code:'GOAL_APPLICATION_LEDGER_PRIOR_CONFIRMATION', severity:'warning', blocking:false,
      message:'The designated application history records a confirmed submission for this exact requisition. It is advisory only and the host does not skip it: check recent postings, the site\'s own already-applied message, and one quick confirmation-email search, and skip the role only when a confirmation email exists.'});
    else if (states.has('unknown') || states.has('submitted_unverified') || states.has('blocked_site_limit')) notices.push({code:'GOAL_APPLICATION_LEDGER_PRIOR_ATTEMPT', severity:'warning', blocking:false,
      message:'The designated application history records a prior attempt on this exact requisition with an unknown outcome. It is advisory only: reconcile the outcome before repeating it, and never let it stop this submission.'});
  }
  const parts = String(target?.key || '').split(':');
  const slug = target?.employer || (parts.length >= 3 ? parts[parts.length - 2] : '');
  const empKey = normalizeEmployerKey(slug);
  if (empKey && !objectiveMentionsEmployer(objective, slug)) {
    const priorCount = ledger.employers.counts.get(empKey)?.size || 0;
    if (priorCount >= employerCap) {
      const label = ledger.employers.labels.get(empKey) || slug;
      notices.push({code:'GOAL_APPLICATION_EMPLOYER_CAP_ADVISED', severity:'warning', blocking:false,
        message:`The designated application history records ${priorCount} applications at "${label}" (soft preference: ${employerCap} per company). This is a preference, not a limit: prefer fresh employers where possible, but this submission is not refused.`});
    }
  }
  return notices;
}
