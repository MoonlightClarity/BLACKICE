# BLACKICE release notes

This file describes the current Windows release. Historical details and exact installer evidence remain available in the [GitHub releases](https://github.com/MoonlightClarity/BLACKICE/releases) and Git history.

## BLACKICE 2.40.91 — tab-close stability

- Fixes an application shutdown when closing browser tabs, including several tabs in quick succession. Native tab destruction could reach the add-on removal callback after the driver had already retired the tab, producing an unhandled rejected promise. The callback now follows the extension runtime's synchronous contract and recognizes completed native cleanup.
- Keeps explicit extension requests to close live tabs working, including a live tab being suspended. Missing live references and genuine synchronous close failures remain errors.
- Prevents add-on host re-registration and manager disposal from closing browser-owned pages as a side effect of internal unregistration. Remaining tabs retain their saved identities through ordinary shutdown and restart.
- Preserves the existing fatal error handler and diagnostic instrumentation. This correction addresses the callback lifecycle that produced the error.

## Verification scope

The released 2.40.90 app was independently reproduced quitting after an ordinary native close with the actual pinned extension runtime registered. The captured rejection and native destruction timestamps identify the callback ordering; the app's original fatal handler remained active.

The corrected native app passed ordinary closing, a rapid sequence of native close-button inputs, fresh-page interaction, and shutdown/restart with the exact remaining tab IDs preserved. The same fixture reported no unhandled rejection or uncaught exception. Thirteen new lifecycle regression cases cover removal, suspension, disposal, internal unregistration and genuine failure propagation; the focused six-file check passed all 73 tests.

Publication uses the existing full Windows source qualification and exact-installer qualification, with results bound to the release's source and artifact receipts. These checks establish the tested behavior and do not imply that every browser extension or possible workload has been exercised.

The release uses the existing per-user Windows installer and preserves the Relay profile, including owner-edited skills and identity files. Signing remains optional; consult the release manifest for the artifact's actual signing status and the published checksums for its exact bytes.

## Previous Windows release: 2.40.90

The preceding release added personal browser controls and add-on management, corrected extension popup geometry, added explicit tab debugging recordings, improved post-action error reporting, moved normal and Long Context choices into the persistent model picker, and corrected Runtime's type-specific Add flow. Those changes remain included. No browsing-history feature is added.
