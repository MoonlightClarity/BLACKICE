import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
export const githubLoginCommand = 'gh auth login --hostname github.com --git-protocol https --web';

function executableCandidates(platform, env) {
  const candidates = ['gh'];
  const variable = name => {
    const key = Object.keys(env).find(key => key.toLowerCase() === name.toLowerCase());
    return typeof env[key] === 'string' && env[key].trim() ? env[key] : null;
  };
  if (platform === 'win32') {
    const local = variable('LOCALAPPDATA');
    if (local) candidates.push(path.win32.join(local, 'Microsoft', 'WinGet', 'Links', 'gh.exe'));
    for (const key of ['ProgramFiles', 'ProgramW6432', 'ProgramFiles(x86)']) {
      const directory = variable(key);
      if (directory) candidates.push(path.win32.join(directory, 'GitHub CLI', 'gh.exe'));
    }
    const profile = variable('USERPROFILE');
    if (profile) candidates.push(path.win32.join(profile, 'scoop', 'shims', 'gh.exe'));
  } else if (platform === 'darwin') {
    candidates.push('/opt/homebrew/bin/gh', '/usr/local/bin/gh');
  } else {
    candidates.push('/usr/local/bin/gh', '/usr/bin/gh');
  }
  return [...new Set(candidates)];
}

/** Check the account available to this BLACKICE process, never browser cookies.
 * A successful /user response proves the effective credential works now.
 * Network errors and rate limits must not be reported as a signed-out account.
 */
export async function checkGitHubCli({run = execute, platform = process.platform, env = process.env} = {}) {
  const args = ['api', '--hostname', 'github.com', 'user', '--jq', '.login'];
  const commandEnv = {...env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1'};
  for (const key of Object.keys(commandEnv)) {
    if (['gh_debug', 'debug', 'gh_force_tty'].includes(key.toLowerCase())) delete commandEnv[key];
  }
  for (const command of executableCandidates(platform, env)) {
    try {
      const {stdout} = await run(command, args, {
        env: commandEnv, timeout: 8000, maxBuffer: 16 * 1024, windowsHide: true, encoding: 'utf8',
      });
      const login = String(stdout || '').trim();
      return /^[a-z\d](?:[a-z\d-]{0,38})$/i.test(login)
        ? {state: 'signed_in', login} : {state: 'unavailable', reason: 'invalid_response'};
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') continue;
      if (error?.killed || error?.code === 'ETIMEDOUT') return {state: 'unavailable', reason: 'timeout'};
      // Inspect only for classification. Never return process output or credentials.
      const detail = String(error?.stderr || '');
      if (Number(error?.code) === 4 || /run:\s*gh auth login|not logged (?:in|into)|HTTP 401\b/i.test(detail)) {
        return {state: 'sign_in_required', loginCommand: githubLoginCommand};
      }
      return {state: 'unavailable', reason: 'check_failed'};
    }
  }
  return {state: 'cli_missing'};
}
