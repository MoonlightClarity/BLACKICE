import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { electronExitReceipt } from '../desktop/electron-exit-diagnostics.mjs';

const fatalEvents = new Set(['uncaught_exception', 'unhandled_rejection', 'start_failed', 'shutdown_failed', 'shutdown_timeout']);
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const recordName = /^event-\d{13}-[\da-f-]{36}\.json$/;
const partialName = /^event-(\d{13})-[\da-f-]{36}\.json\.partial$/;
const retainedRecords = 32;

// Error messages may include HTTP errors or command arguments. Keep source
// locations and useful text in this private file, never copy it to support exports.
function redact(value, limit) {
  return value.slice(0, 32768)
    .replace(/-----BEGIN [\w ]*PRIVATE KEY-----[\s\S]*?(?:-----END [\w ]*PRIVATE KEY-----|$)/gi, '[REDACTED PRIVATE KEY]')
    .replace(/\b((?:set-cookie|cookie)\s*:\s*)[^\r\n]+/gi, '$1[REDACTED]')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9_+./=~-]+/gi, '$1 [REDACTED]')
    .replace(/((?:\b[a-z][\w+.-]{0,31}):\/\/)[^/\s:@]+:[^/\s@]*@/gi, '$1[REDACTED]@')
    .replace(/(\bhttps?:\/\/[^\s?#)"']+)[?#][^\s)"']*/gi, '$1?[REDACTED]')
    .replace(/((?:["']?(?:[\w-]{1,48}[_-])?(?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|password|passwd|secret|authorization)["']?)\s*[:=]\s*)(?:"[^"\r\n]*(?:"|$)|'[^'\r\n]*(?:'|$)|[^\s,;}\]]+)/gi, '$1[REDACTED]')
    .replace(/\b(?:sk-[\w-]{10,}|gh[pousr]_[\w]{12,}|github_pat_[\w]{12,}|xox[baprs]-[\w-]{10,}|eyJ[\w-]+\.[\w-]+\.[\w-]+)/g, '[REDACTED]')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .slice(0, limit);
}

function field(value, key) {
  try { return value?.[key]; }
  catch { return undefined; } // A thrown value may itself have throwing getters.
}

function describeThrown(value) {
  const detail = {};
  const name = field(value, 'name'), code = field(value, 'code');
  const message = field(value, 'message'), stack = field(value, 'stack');
  if (typeof name === 'string') detail.name = redact(name, 120);
  if (typeof code === 'string') detail.code = redact(code, 120);
  else if (Number.isSafeInteger(code)) detail.code = code;
  if (typeof message === 'string') detail.message = redact(message, 4096);
  else if (typeof value === 'string') detail.message = redact(value, 4096);
  else if (value === null || ['undefined', 'number', 'boolean'].includes(typeof value)) detail.message = String(value);
  else detail.message = 'Thrown value of type ' + typeof value;
  if (typeof stack === 'string') detail.stack = redact(stack, 16384);
  return detail;
}

function prune(directory, newest, now) {
  const records = [];
  for (const name of fs.readdirSync(directory)) {
    if (name !== newest && recordName.test(name)) records.push(name);
    const abandoned = partialName.exec(name);
    if (abandoned && now - Number(abandoned[1]) > 86400000)
      fs.rmSync(path.join(directory, name), { force: true });
  }
  for (const name of records.sort().slice(0, Math.max(0, records.length - retainedRecords + 1)))
    fs.rmSync(path.join(directory, name), { force: true });
}

function reportWriteFailure() {
  // Never let an unavailable logging destination re-enter the fatal handler.
  try { fs.writeSync(2, 'BLACKICE could not persist all local crash diagnostics.\n'); }
  catch { /* The original exception/exit must still be handled. */ }
}

export function createDesktopCrashLog({ profileDir, version, sessionId }) {
  const directory = path.join(profileDir, 'crash-logs');
  let writing = false;
  function record(makeDetails) {
    if (writing) return false;
    writing = true;
    let partial, fd;
    try {
      const details = makeDetails();
      if (!details) return false;
      const now = Date.now();
      const name = 'event-' + now + '-' + randomUUID() + '.json';
      const file = path.join(directory, name);
      const entry = {
        schemaVersion: 1, at: new Date(now).toISOString(), pid: process.pid,
        version: typeof version === 'string' && /^[\w.+-]{1,80}$/.test(version) ? version : 'unknown',
        ...(typeof sessionId === 'string' && uuid.test(sessionId) ? { sessionId } : {}), ...details,
      };
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      partial = file + '.partial';
      fd = fs.openSync(partial, 'wx', 0o600);
      fs.writeFileSync(fd, JSON.stringify(entry, null, 2) + '\n', 'utf8');
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = undefined;
      fs.renameSync(partial, file);
      partial = undefined;
      try { prune(directory, name, now); }
      catch { reportWriteFailure(); } // The new incident is already durable.
      return true;
    } catch {
      reportWriteFailure();
      return false;
    } finally {
      if (fd !== undefined) {
        try { fs.closeSync(fd); } catch { reportWriteFailure(); }
      }
      if (partial) {
        try { fs.rmSync(partial, { force: true }); } catch { reportWriteFailure(); }
      }
      writing = false;
    }
  }

  return {
    recordFatal(event, error) {
      return record(() => fatalEvents.has(event) ? { event, processType: 'main', error: describeThrown(error) } : null);
    },
    recordProcessGone(receipt) {
      return record(() => {
        if (!receipt || receipt.reason === 'clean-exit') return null;
        const { processType, reason, exitCode, webContentsId } = electronExitReceipt(receipt.processType, receipt, receipt.webContentsId);
        return { event: 'process_gone', processType, reason, exitCode, webContentsId };
      });
    },
  };
}
