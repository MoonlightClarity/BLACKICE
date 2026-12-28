/**
 * BLACKICE Static GitHub Pages Demo Bootstrap (Option A)
 * 1. Loads build-verified version provenance (provenance.json).
 * 2. Registers ./demo-sw.js within the demo subpath scope and waits for control.
 * 3. Renders an interactive Version Provenance badge + reset control in the topbar.
 * 4. Boots the unmodified BLACKICE public/next/app.mjs workspace shell.
 */
(async () => {
  const demoRoot = new URL('./', import.meta.url);
  const provenanceUrl = new URL('./provenance.json', demoRoot);
  const swUrl = new URL('./demo-sw.js', demoRoot);

  let provenance = null;
  try {
    const res = await fetch(provenanceUrl, { cache: 'no-store' });
    if (res.ok) provenance = await res.json();
  } catch (err) {
    console.warn('BLACKICE demo provenance load failed:', err);
  }

  function showFatal(message) {
    const box = document.getElementById('next-fatal');
    const detail = document.getElementById('next-fatal-detail');
    if (detail) detail.textContent = message;
    if (box) box.hidden = false;
  }

  async function ensureServiceWorker() {
    if (!('serviceWorker' in navigator)) {
      throw new Error('This browser does not support Service Workers, which are required for the offline sandbox demo.');
    }
    const reg = await navigator.serviceWorker.register(swUrl.href, { scope: demoRoot.pathname });
    await navigator.serviceWorker.ready;
    if (navigator.serviceWorker.controller) return reg;

    // Wait briefly for clients.claim() from the newly activated SW.
    await new Promise((resolve) => {
      let settled = false;
      const done = () => { if (!settled) { settled = true; resolve(); } };
      navigator.serviceWorker.addEventListener('controllerchange', done, { once: true });
      setTimeout(done, 1500);
    });

    if (!navigator.serviceWorker.controller) {
      // First-visit fallback if the browser requires a single navigation to attach controller.
      const reloadKey = 'blackice.demo.sw-reloaded';
      if (!sessionStorage.getItem(reloadKey)) {
        sessionStorage.setItem(reloadKey, '1');
        location.reload();
        return null;
      }
      throw new Error('Demo Service Worker did not take control. Reload the page to start the sandbox.');
    }
    sessionStorage.removeItem('blackice.demo.sw-reloaded');
    return reg;
  }

  function mountProvenanceUI(info) {
    const right = document.querySelector('.next-topbar-right');
    if (!right || !info) return;

    const pill = document.createElement('button');
    pill.type = 'button';
    pill.id = 'blackice-demo-provenance-btn';
    pill.className = 'blackice-demo-pill';
    pill.textContent = `Demo · v${info.appVersion}`;
    pill.title = `BLACKICE v${info.appVersion} (${info.gitCommit || 'local'}) — Click for provenance & reset`;

    const dialog = document.createElement('dialog');
    dialog.id = 'blackice-demo-provenance-dialog';
    dialog.className = 'blackice-demo-dialog';
    dialog.setAttribute('aria-label', 'BLACKICE Demo Provenance');

    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    dialog.innerHTML = `
      <div class="blackice-demo-dialog-head">
        <strong>BLACKICE Static Sandbox Demo</strong>
        <button type="button" class="blackice-demo-close" aria-label="Close">×</button>
      </div>
      <p class="blackice-demo-note">
        Running the real BLACKICE <code>public/next/</code> interface locally in your browser with a Service Worker sandbox backend.
        Changes to Analysis, Draw, Chat, and Runtime persist in browser storage only.
      </p>
      <dl class="blackice-demo-meta">
        <dt>App Version</dt><dd><code>v${esc(info.appVersion)}</code></dd>
        <dt>Git Commit</dt><dd><code>${esc(info.gitCommit || 'unknown')}</code>${info.gitDirty ? ' (dirty)' : ''}</dd>
        <dt>Built At</dt><dd><code>${esc(info.builtAt)}</code></dd>
        <dt>UI SHA-256</dt><dd><code title="${esc(info.uiSha256)}">${esc((info.uiSha256 || '').slice(0, 16))}…</code></dd>
        <dt>Fixture SHA-256</dt><dd><code title="${esc(info.fixtureSha256)}">${esc((info.fixtureSha256 || '').slice(0, 16))}…</code></dd>
      </dl>
      <div class="blackice-demo-actions">
        <button type="button" id="blackice-demo-reset">Reset demo state</button>
        <a href="${esc(info.releaseUrl || 'https://github.com/MoonlightClarity/BLACKICE/releases')}" target="_blank" rel="noopener noreferrer">Download BLACKICE v${esc(info.appVersion)}</a>
      </div>
    `;

    const style = document.createElement('style');
    style.textContent = `
      .next-topbar-right { display: flex; align-items: center; gap: 10px; }
      .blackice-demo-pill {
        appearance: none; border: 1px solid rgba(79, 168, 196, 0.55);
        background: rgba(15, 32, 42, 0.85); color: #bfe8f7;
        font: 600 12px/1 "Blackice Console", ui-monospace, monospace;
        padding: 6px 10px; border-radius: 999px; cursor: pointer;
        letter-spacing: 0.03em; white-space: nowrap;
      }
      .blackice-demo-pill:hover { background: rgba(25, 52, 68, 0.95); border-color: #79cce6; }
      .blackice-demo-dialog {
        max-width: 460px; width: calc(100vw - 32px); padding: 18px 20px;
        border-radius: 12px; border: 1px solid rgba(120, 175, 200, 0.35);
        background: #0d141a; color: #e2eff6; box-shadow: 0 24px 64px rgba(0,0,0,0.65);
      }
      .blackice-demo-dialog::backdrop { background: rgba(4, 8, 12, 0.72); backdrop-filter: blur(3px); }
      .blackice-demo-dialog-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; }
      .blackice-demo-close { background: none; border: none; color: #9bb4c4; font-size: 20px; cursor: pointer; padding: 0 4px; }
      .blackice-demo-note { font-size: 13px; line-height: 1.45; color: #a7c0ce; margin: 0 0 14px; }
      .blackice-demo-meta { display: grid; grid-template-columns: auto 1fr; gap: 6px 14px; font-size: 12px; margin: 0 0 16px; }
      .blackice-demo-meta dt { color: #7f9aab; }
      .blackice-demo-meta dd { margin: 0; color: #d8ecf6; word-break: break-all; }
      .blackice-demo-actions { display: flex; gap: 10px; justify-content: space-between; align-items: center; flex-wrap: wrap; }
      .blackice-demo-actions button {
        background: rgba(217, 154, 78, 0.16); border: 1px solid rgba(217, 154, 78, 0.5);
        color: #f4cb92; border-radius: 8px; padding: 7px 12px; cursor: pointer; font-size: 12px; font-weight: 600;
      }
      .blackice-demo-actions button:hover { background: rgba(217, 154, 78, 0.28); }
      .blackice-demo-actions a { color: #79cce6; font-size: 12px; font-weight: 600; text-decoration: none; }
      .blackice-demo-actions a:hover { text-decoration: underline; }
    `;
    document.head.append(style);
    right.prepend(pill);
    document.body.append(dialog);

    pill.addEventListener('click', () => dialog.showModal());
    dialog.querySelector('.blackice-demo-close')?.addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
    dialog.querySelector('#blackice-demo-reset')?.addEventListener('click', async () => {
      try {
        await fetch(new URL('./api/demo/reset', demoRoot), { method: 'POST' });
        for (const key of Object.keys(localStorage)) {
          if (key.startsWith('blackice.') || key.startsWith('next-analysis-')) localStorage.removeItem(key);
        }
      } catch (err) {
        console.warn('Reset error:', err);
      }
      location.reload();
    });
  }

  try {
    const reg = await ensureServiceWorker();
    if (!reg) return; // reloading to attach controller
    mountProvenanceUI(provenance);
    globalThis.__BLACKICE_DEMO_PROVENANCE__ = provenance;
    await import(new URL('./next/app.mjs', demoRoot).href);
  } catch (err) {
    console.error('BLACKICE demo bootstrap failed:', err);
    showFatal(String(err?.message || err));
  }
})();
