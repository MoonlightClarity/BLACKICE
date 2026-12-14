// Stops a runtime at its chosen time after BLACKICE has closed. It does nothing further once
// BLACKICE reopens, which clears the token it was started with.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';

const [stateFile, binary, token] = process.argv.slice(2);
function check() {
  let state;
  try { state = JSON.parse(readFileSync(stateFile, 'utf8')); } catch { return; }
  if (state.watcher !== token || !state.session || !state.stopAt) process.exit(0);
  if (Date.now() < state.stopAt) return;
  clearInterval(timer);
  spawn(binary, ['stop', '-s', state.session], { env: process.env, windowsHide: true, stdio: 'ignore' })
    .on('close', code => process.exit(code || 0)).on('error', () => process.exit(1));
}
const timer = setInterval(check, 15000);
check();
