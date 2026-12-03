# Conversation-owned browser windows: local development checkpoint (2026-12-03)

Status: **Native lifecycle blocker reproduced and fixed. Full Windows source-suite and installer qualification remain separate pending gates.**

## Scope

- Dedicated native browser window per task/conversation, with its own tab strip, URL/navigation controls, and active-tab selection.
- Multiple concurrent browser windows; each contains existing browser tabs without moving their WebContents or stored credentials into a new session.
- Conversation ownership enforced in the main process for all tab operations and native surface attachments.
- Same-page native view reparenting revokes only the previous attachment, leaving other conversation windows visible.
- Background automation never automatically creates or foregrounds OS windows.
- Explicit task browser handoff becomes conversation-scoped; pending handoffs of separate conversations no longer supersede each other.
- Ownership transfers revoke previous windows' native attachments.

## Confirmed tests

- Controller/ownership: 5/5 passed in tests/browser-conversation-windows.test.mjs.
- Real Chromium views in separate BaseWindow hosts: PASS, tests/browser-conversation-native.integration.test.mjs (RELAY_LIVE_BROWSER_QA=1).
- Parallel handoffs: PASS, tests/browser-handoff.test.mjs.
- Existing legacy dynamic native surface cleanup: both previously regressed close tests PASS after fixing allSurfaces() registry coverage.
- Focused browser suite excluding the long contained driver suite: 176 passed, 0 failed, 2 declared native-test skips; see .build/multiwindow-small-suite.log in local checkout.
- npm run docs:check: passed, 134 files/77 local targets.

## Previously observed native lifecycle blocker — resolved in source

The Electron controller fixture previously reached two independent native browser windows and confirmed their respective pages, but the process would not exit. Isolation tests identified the BrowserWindow closed event handler as the cause. It read window.webContents.id after Electron had destroyed webContents, causing TypeError on precisely the same line each time.

The handler now captures the WebContents ID while the window exists, retires both window registries before emitting cleanup events, and never notifies a destroyed renderer. A regression deliberately destroys WebContents before the closed event; both native Electron tests pass and the fixture exits normally.

Full Windows source suite, signed or unsigned installer verification, and installed runtime smoke must qualify separately before publication. The real LinkedIn Ad Options modal remains unverified.
