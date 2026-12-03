import { execFileSync } from 'node:child_process';
import path from 'node:path';

// Git status and clean/smudge filters intentionally normalize text. A
// byte-bound source receipt must also match the checkout's declared line-ending
// policy; otherwise local tests can certify bytes that CI never sees.
export function assessTrackedCheckoutBytes(records, gitEolOutput, changedOutput = '') {
  if (!Array.isArray(records) || records.length === 0) throw Error('Source inventory is required before checking the checkout.');
  const tracked = new Map();
  for (const entry of String(gitEolOutput).split('\0').filter(Boolean)) {
    const tab = entry.indexOf('\t');
    const header = entry.slice(0, tab).trim();
    const matched = /^i\/(\S+)\s+w\/(\S+)\s+attr\/(.*)$/.exec(header);
    if (tab < 0 || !matched || !entry.slice(tab + 1)) throw Error('Cannot parse Git checkout line-ending metadata.');
    tracked.set(entry.slice(tab + 1), { index: matched[1], worktree: matched[2], attributes: matched[3] });
  }
  if (tracked.size === 0) throw Error('Git reported no tracked files for source checkout verification.');
  const changed = new Set(String(changedOutput).split('\0').filter(Boolean));
  const failures = [];
  for (const record of records) {
    const filename = record?.path;
    if (typeof filename !== 'string' || !filename || filename.includes('\\')) throw Error('Invalid path in source inventory.');
    const details = tracked.get(filename);
    if (!details) { failures.push(filename + ': not tracked by the source commit'); continue; }
    if (changed.has(filename)) { failures.push(filename + ': tracked contents differ from HEAD'); continue; }
    const eol = /(?:^|\s)eol=(lf|crlf)(?=\s|$)/.exec(details.attributes)?.[1];
    // i/lf proves Git stored text with normalized LF. Binary and -text
    // sources are deliberately not changed or reinterpreted here.
    if (eol && details.index === 'lf' && details.worktree !== eol) {
      failures.push(filename + ': committed text is LF but the worktree is ' + details.worktree + ' (expected ' + eol + ')');
    }
  }
  if (failures.length) throw Error('Source checkout is not byte-consistent with its Git commit (' + failures.length + ' mismatches): ' + failures.slice(0, 8).join('; ') + '. Restore committed file bytes and rerun the full source suite.');
  return { checked: records.length, tracked: tracked.size, checkoutConsistent: true };
}

export function verifyTrackedCheckoutBytes(directory, records) {
  const root = path.resolve(directory);
  const run = args => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  const source = run(['ls-files', '--eol', '-z']);
  const changed = run(['diff', '--name-only', '-z', 'HEAD', '--']);
  return assessTrackedCheckoutBytes(records, source, changed);
}
