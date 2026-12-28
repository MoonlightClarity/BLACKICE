/**
 * Static GitHub Pages demo Browser workspace.
 * Uses the exact `.next-native-browser` DOM structure and CSS classes from
 * `browser-native.mjs` + `browser.css` so the layout matches BLACKICE Desktop
 * 1:1 while displaying curated sample pages (no live Chromium backend).
 */
import { browserIconButton } from './browser-usage-ui.mjs';

const SAMPLE_FOLDERS = [
  {
    id: 'folder-osint',
    name: 'PJM & ERCOT OSINT',
    tabs: [
      {
        tabId: 'demo-tab-pjm',
        title: 'PJM Inside Lines — 2026 Load Forecast',
        url: 'https://insidelines.pjm.com/2026-long-term-load-forecast',
        source: 'PJM Interconnection · Jan 14, 2026',
        headline: '2026 Long-Term Load Forecast & 2027/28 BRA Summary',
        metrics: [
          ['Greenfield FTM Median', '55.3 months'],
          ['Binding Gate', '99.9% Grid & Regulatory'],
          ['Capacity Clearing', 'At Auction Cap'],
        ],
        bullets: [
          '2027–2029 summer peak load growth revised modestly downward from 2025 projections after large-load screening.',
          'Greenfield front-of-the-meter hyperscale interconnection timelines remain 48–60+ months across constrained transmission zones.',
          'Retiring dispatchable thermal generation keeps 2027/28 and 2028/29 Base Residual Auction clearing prices near cap.',
        ],
      },
      {
        tabId: 'demo-tab-ercot',
        title: 'ERCOT — Batch Zero Filing (180 GW)',
        url: 'https://www.ercot.com/gridinfo/load/batch-zero-2026',
        source: 'ERCOT / PUCT Open Meeting · Dec 17, 2026',
        headline: 'Batch Zero Large-Load Verification Filing (180 GW)',
        metrics: [
          ['Batch Zero Pool', '180 GW Requested'],
          ['Batch Zero Median', '45.1 months (95.4% Grid)'],
          ['Pre-Queued Base', '31.6 months (98.9% Equip)'],
        ],
        bullets: [
          'Consolidates ~180 GW of large-load interconnection requests into staged Batch Zero Studied study groups.',
          'Separates pre-queued ERCOT Base sites with completed studies (31.6-month median) from new greenfield entrants (45.1 months).',
          'Pre-queued sites clear the ISO gate only to encounter large power transformer (>= 100 MVA) delivery bottlenecks.',
        ],
      },
      {
        tabId: 'demo-tab-ferc',
        title: 'FERC — Co-Location Order (EL26-67)',
        url: 'https://www.ferc.gov/news-events/news/el26-67-co-location-fact-sheet',
        source: 'Federal Energy Regulatory Commission · EL26-67',
        headline: 'PJM Co-Location & Behind-the-Meter Tariff Order',
        metrics: [
          ['PJM BTM Median', '34.8 months'],
          ['Binding Gate', '97.7% Physical Equipment'],
          ['Key Signpost', 'Q2 2027 Compliance Filings'],
        ],
        bullets: [
          'Establishes clear network service and ancillary obligation pathways for large loads co-located behind the meter with existing generation.',
          'Shortens grid-queue exposure relative to greenfield FTM builds, shifting the critical path to LPT/GSU transformers (120–160 weeks).',
          'Q2 2027 tariff compliance filings serve as the primary signpost for whether BTM campuses retain their ~34.8-month lead time.',
        ],
      },
    ],
  },
];

const ALL_TABS = SAMPLE_FOLDERS.flatMap((f) => f.tabs);

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

export function createBrowserWorkspace({ mount, onNavigate }) {
  let selectedId = ALL_TABS[0].tabId;
  const collapsed = new Set();

  mount.innerHTML = [
    '<div class="next-native-browser" data-browser-mode="native">',
    '<div class="next-browser-navigation" aria-label="Browser navigation">',
    '<div class="next-browser-management">',
    '<div class="next-browser-usage"><span>Sample sites preview · Static demo</span></div>',
    '<button type="button" id="next-browser-close-all" class="next-browser-bulk-close" disabled title="Available in BLACKICE Desktop">Close all unused tabs</button>',
    '</div>',
    '<form id="next-browser-form" class="next-row next-browser-address" role="search">',
    '<button type="button" id="next-browser-back" aria-label="Back" title="Back" disabled>←</button>',
    '<button type="button" id="next-browser-forward" aria-label="Forward" title="Forward" disabled>→</button>',
    '<button type="button" id="next-browser-reload" aria-label="Reload page" title="Reload page">↻</button>',
    '<input class="next-field" type="text" id="next-browser-url" autocomplete="url" spellcheck="false" inputmode="url" aria-label="Website address" readonly>',
    '<button type="submit" id="next-browser-go" class="next-primary">Go</button>',
    '<button type="button" id="next-browser-new" aria-label="New tab" title="New tab">+ Tab</button>',
    '<button type="button" id="next-browser-passwords" title="Passwords">Passwords</button>',
    '<button type="button" id="next-browser-tools-toggle" aria-expanded="false" aria-controls="next-browser-tools">Tools</button>',
    '</form>',
    '<div id="next-browser-tools" class="next-browser-tools" aria-label="Browser tools" hidden>',
    '<button type="button" id="next-browser-ask">Ask about this page</button>',
    '</div></div>',
    '<div class="next-native-browser-body">',
    '<aside class="next-native-browser-sidebar" aria-label="Tabs and folders">',
    '<div class="next-browser-folder-tree" id="next-browser-tabs" role="tablist" aria-label="Browser tabs"></div>',
    '</aside>',
    '<div class="next-native-browser-content">',
    '<p id="next-browser-status" class="next-native-browser-status" role="status" aria-live="polite">Sample pages only — live contained Chromium browsing runs in BLACKICE Desktop.</p>',
    '<div id="next-browser-native-page" class="next-native-browser-page" tabindex="-1" aria-label="Browser page" style="overflow:auto;"></div>',
    '</div></div></div>',
  ].join('');

  const $ = (id) => mount.querySelector('#' + id);
  const tabsEl = $('next-browser-tabs');
  const urlEl = $('next-browser-url');
  const statusEl = $('next-browser-status');
  const pageEl = $('next-browser-native-page');
  const formEl = $('next-browser-form');
  const toolsToggle = $('next-browser-tools-toggle');
  const toolsPanel = $('next-browser-tools');

  for (const [id, icon, label] of [
    ['back', 'back', 'Back'],
    ['forward', 'forward', 'Forward'],
    ['reload', 'reload', 'Reload sample'],
    ['go', 'go', 'Go to address'],
    ['new', 'plus', 'New tab'],
    ['passwords', 'key', 'Passwords'],
    ['tools-toggle', 'tools', 'Browser tools'],
  ]) {
    const btn = $('next-browser-' + id);
    if (btn) browserIconButton(btn, icon, label, btn.title || label);
  }

  function setStatus(msg) {
    statusEl.textContent = msg;
  }

  function currentTab() {
    return ALL_TABS.find((t) => t.tabId === selectedId) || ALL_TABS[0];
  }

  function renderSidebar() {
    const html = [
      '<div class="next-browser-folder-toolbar"><strong>Tabs</strong><span class="next-browser-folder-count">' + ALL_TABS.length + '</span></div>',
    ];
    for (const folder of SAMPLE_FOLDERS) {
      const isClosed = collapsed.has(folder.id);
      html.push('<div class="next-browser-folder-group">');
      html.push(
        '<div class="next-browser-folder-heading">' +
        `<button type="button" class="next-browser-folder-toggle next-browser-icon-button" data-folder-toggle="${esc(folder.id)}" aria-expanded="${String(!isClosed)}">${isClosed ? '▸' : '▾'}</button>` +
        `<span class="next-browser-folder-name">${esc(folder.name)}</span>` +
        `<span class="next-browser-folder-count">${folder.tabs.length}</span>` +
        '</div>'
      );
      html.push(`<div class="next-browser-folder-children"${isClosed ? ' hidden' : ''}>`);
      for (const tab of folder.tabs) {
        const active = tab.tabId === selectedId;
        html.push(
          '<div class="next-browser-tab-group">' +
          `<button type="button" class="next-browser-tab" role="tab" data-tab-id="${esc(tab.tabId)}" aria-selected="${String(active)}" title="${esc(tab.url)}">${esc(tab.title)}</button>` +
          '</div>'
        );
      }
      html.push('</div></div>');
    }
    tabsEl.innerHTML = html.join('');
    tabsEl.querySelectorAll('[data-tab-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedId = btn.dataset.tabId;
        render();
      });
    });
    tabsEl.querySelectorAll('[data-folder-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const fid = btn.dataset.folderToggle;
        if (collapsed.has(fid)) collapsed.delete(fid);
        else collapsed.add(fid);
        renderSidebar();
      });
    });
  }

  function renderPage() {
    const tab = currentTab();
    urlEl.value = tab.url;
    const metricsHtml = tab.metrics
      .map(
        ([k, v]) =>
          '<div style="flex:1 1 180px;padding:12px 14px;border:1px solid var(--line);border-radius:8px;background:var(--panel);">' +
          `<div style="font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.05em;">${esc(k)}</div>` +
          `<div style="font-size:17px;font-weight:700;margin-top:4px;color:var(--text-primary,#eef4fa);">${esc(v)}</div>` +
          '</div>'
      )
      .join('');
    const bulletsHtml = tab.bullets.map((b) => `<li style="margin:8px 0;line-height:1.6;">${esc(b)}</li>`).join('');

    pageEl.innerHTML =
      '<article style="max-width:860px;margin:24px auto;padding:24px 28px;border:1px solid var(--line);border-radius:10px;background:var(--panel);color:var(--text-primary,#e2ecf4);">' +
      `<div style="font-size:12px;color:var(--muted);margin-bottom:6px;">${esc(tab.source)}</div>` +
      `<h1 style="margin:0 0 16px;font-size:22px;line-height:1.25;">${esc(tab.headline)}</h1>` +
      `<div style="display:flex;flex-wrap:wrap;gap:12px;margin:0 0 18px;">${metricsHtml}</div>` +
      `<ul style="margin:0 0 20px;padding-left:20px;font-size:14px;">${bulletsHtml}</ul>` +
      '<div style="padding:10px 14px;border-radius:8px;border:1px solid var(--line);background:var(--raised);font-size:12px;color:var(--muted);">' +
      'Static sample page preview · Live contained Chromium navigation, logins, and DOM automation are available in BLACKICE Desktop.' +
      '</div></article>';
  }

  function render() {
    renderSidebar();
    renderPage();
  }

  formEl.addEventListener('submit', (e) => {
    e.preventDefault();
    setStatus('Live navigation is not available in the static demo — select a sample page from the left rail.');
  });
  $('next-browser-new').addEventListener('click', () => {
    setStatus('Opening new live tabs is not available in the static demo.');
  });
  $('next-browser-reload').addEventListener('click', () => {
    renderPage();
    setStatus('Reloaded sample page preview.');
  });
  $('next-browser-passwords').addEventListener('click', () => {
    setStatus('Local encrypted password autofill is available in BLACKICE Desktop.');
  });
  toolsToggle.addEventListener('click', () => {
    toolsPanel.hidden = !toolsPanel.hidden;
    toolsToggle.setAttribute('aria-expanded', String(!toolsPanel.hidden));
  });
  $('next-browser-ask').addEventListener('click', () => {
    const tab = currentTab();
    onNavigate?.('chat', { draftText: `Summarize key findings from ${tab.title} (${tab.url})` });
  });

  render();

  return {
    enter() { render(); },
    leave() {},
    updateStatus() {},
    openTabId(id) {
      if (ALL_TABS.some((t) => t.tabId === id)) {
        selectedId = id;
        render();
      }
    },
  };
}
