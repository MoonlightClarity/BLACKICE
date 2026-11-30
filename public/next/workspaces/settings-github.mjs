export function createGitHubSettings({mount, api}) {
  mount.innerHTML = [
    '<section class="next-card"><h2>GitHub CLI</h2>',
    '<p class="next-help">Connect GitHub command-line tools on the computer running BLACKICE. Signing in to a browser does not connect the CLI.</p>',
    '<button type="button" id="next-github-check">Check connection</button>',
    '<p class="next-help" id="next-github-status" role="status" aria-live="polite"></p>',
    '<p class="next-help">The check verifies the account that GitHub CLI can use now. Access to a particular repository depends on that account’s permissions.</p></section>',
    '<details class="next-card" id="next-github-guide"><summary>Connect GitHub CLI</summary>',
    '<ol><li>Install GitHub CLI if needed. In Windows PowerShell, run:',
    '<pre><code>winget install --id GitHub.cli --exact --source winget</code></pre>',
    '<p class="next-help">Open a new terminal window after installation. Other systems and installer downloads: <a href="https://cli.github.com/" target="_blank" rel="noopener noreferrer">GitHub CLI installation guide</a>.</p></li>',
    '<li>Sign in from a terminal on the computer running BLACKICE:',
    '<pre id="next-github-login"><code>gh auth login --hostname github.com --git-protocol https --web</code></pre>',
    '<p class="next-help">Complete the device-code sign-in flow shown by GitHub CLI.</p></li>',
    '<li>For HTTPS Git operations, configure Git to use that account:',
    '<pre><code>gh auth setup-git --hostname github.com</code></pre></li>',
    '<li>Return here and select <strong>Check connection</strong>. You should see your GitHub username.</li></ol>',
    '<p class="next-help">If the CLI is still not found after installation, restart BLACKICE to pick up the updated PATH. To change an already connected account, use <code>gh auth switch --hostname github.com</code>, then check again.</p>',
    '<p class="next-help">If you use GH_TOKEN or GITHUB_TOKEN, that environment token takes precedence over saved CLI sign-in. Update that token in the environment used to start BLACKICE if it has expired.</p>',
    '</details>',
  ].join('');
  const check = mount.querySelector('#next-github-check');
  const status = mount.querySelector('#next-github-status');
  const guide = mount.querySelector('#next-github-guide');
  let revision = 0, active = false, destroyed = false;

  async function refresh() {
    if (!active || destroyed || check.disabled) return;
    const token = ++revision;
    check.disabled = true;
    status.textContent = 'Checking GitHub CLI connection…';
    try {
      const result = await api('/api/github-cli/status');
      if (!active || destroyed || token !== revision) return;
      const connected = result?.state === 'signed_in' && /^[a-z\d](?:[a-z\d-]{0,38})$/i.test(result.login || '');
      guide.open = !connected;
      if (connected) status.textContent = 'Connected to github.com as ' + result.login + '.';
      else if (result?.state === 'sign_in_required') {
        status.textContent = 'GitHub CLI needs sign-in. Follow the connection guide below, then check again.';
      } else if (result?.state === 'cli_missing') {
        status.textContent = 'GitHub CLI was not found. Install it using the guide below, then check again.';
      } else if (result?.reason === 'timeout') {
        status.textContent = 'The GitHub connection check timed out. Check your network and try again.';
      } else {
        status.textContent = 'Could not verify GitHub sign-in. Check your connection and try again.';
      }
    } catch {
      if (active && !destroyed && token === revision) {
        status.textContent = 'Could not verify GitHub sign-in from this app session. Try again.';
      }
    } finally {
      if (token === revision) check.disabled = false;
    }
  }
  check.addEventListener('click', refresh);
  return {
    enter() { if (destroyed || active) return; active = true; void refresh(); },
    leave() { active = false; revision++; check.disabled = false; },
    destroy() { this.leave(); destroyed = true; check.removeEventListener('click', refresh); },
  };
}
