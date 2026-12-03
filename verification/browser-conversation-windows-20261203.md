# Conversation-owned browser windows: local development checkpoint (2026-12-03)

Status: **NOT RELEASE QUALIFIED. Do not publish/install this candidate.**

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

## Blocker

RELAY_LIVE_BROWSER_QA=1 node --test tests/browser-conversation-chrome.integration.test.mjs:

- Real isolated Electron renderer and scoped IPC reached the expected state: two independent windows, each with its own native page attached and correct title and selected tab. A disposable test run wrote a positive result-chrome.json.
- However the child Electron process remained alive until the test harness terminated it. Test exit was null, not 0. This remains a genuine failed native-lifecycle qualification, not a pass.
- Experiments with HTTP server teardown, a custom privileged resource protocol, a retained shell window, and page/window destruction order have not resolved the child exit failure.
- A separate LinkedIn Ad Options modal issue remains out of scope and unverified.

Full Windows source suite and published installer/install verification have **not** run on this candidate. Installed BLACKICE remains v2.40.102. Do not claim release readiness, native chrome lifecycle success, or live two-conversation deployment.
