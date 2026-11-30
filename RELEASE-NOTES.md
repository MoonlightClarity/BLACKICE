# BLACKICE release notes

This file describes the current Windows release. Historical details and exact installer evidence remain available in the [GitHub releases](https://github.com/MoonlightClarity/BLACKICE/releases) and Git history.

## BLACKICE 2.40.92 — browser display and add-on usability

- Corrects stale display work around closing browser tabs. Closing intent revokes the target's attachment before asynchronous destruction, and obsolete status or geometry updates cannot display that target again. Both current and pending native attachments are retired by exact tab identity.
- Validates an attachment target before changing a healthy native view. Missing targets and genuine attachment exceptions retain their original errors and diagnostic path; obsolete callbacks cannot detach a newer selected page.
- Retires a replaced page's current error banner with that page. Successful replacement and add-on-driven selection no longer leave the retired page's failure as the current status. Historical notifications, unrelated errors, receipt validation and genuine Retry behavior remain.
- Reconciles uncertain close outcomes with fresh state without repeating the close. A surviving tab can become usable again; confirmed closed tabs remain excluded if a later status read fails. Background and protected tabs retain their display.
- Places Add-ons in the existing address toolbar with an on-demand disclosure. Installed action buttons are collapsed by default, can be shown or hidden in the same row, and preserve that choice across Reload UI and application restart. Installation does not force a second toolbar row. Action anchors stay stable while an action is pending; failed preference saves preserve the previous choice.
- Corrects an extension popup feedback loop at the native sizing boundary. Chromium's preferred content minimum is converted to outer window dimensions using measured client insets and outward fractional-size rounding. This prevents undersized viewports from repeatedly adding scrollbars and changing preferred size, while preserving legitimate resizing and display-boundary clipping.
- Aligns Chromium's native `browser` extension namespace with the existing patched `chrome` namespace in extension frames and service workers. This repairs the observed uBlock Origin Lite worker startup and dashboard-gear failures. It reuses existing API implementations and preserves their results and errors. Owned preload registrations are cleaned up without removing other registrations.

## Verification scope

Focused regressions cover close and selection ownership, late responses, failed state reconciliation, current versus historical errors, toolbar persistence and save failure, popup content sizing and normal growth/shrinkage, namespace isolation, and registration/disposal failures. Existing rapid-close callback and unregister protections continue to pass.

The full native application passed ordinary and rapid tab closing, automatic survivor attachment, fresh-page input and exact remaining-tab restoration. Original errors and failed diagnostic attempts were retained rather than relabeled as successful.

An isolated native run with the installed uBlock Origin Lite version **2026.1124.1811** at **250% display scaling** verified a running background worker, populated popup and responsive Settings dashboard, trusted gear activation, manager Options, stable popup geometry and content fit. It also verified the expanded toolbar choice after Reload UI, a subsequent native tab selection, and the collapsed choice after application restart. Both test application processes exited normally.

Publication uses the existing full Windows source qualification and exact-installer qualification, with results bound to source and artifact receipts. The extension checks establish the behavior above; they do not establish complete Chrome API compatibility or exhaustively verify content-blocking and permission-management behavior.

The release uses the existing per-user Windows installer and preserves the Relay profile, including owner-edited skills and identity files. Signing remains optional; consult the release manifest for the artifact's actual signing status and the published checksums for its exact bytes.

## Previous Windows release: 2.40.91

The preceding release corrected application shutdown caused by native tab destruction reaching the add-on removal callback after the driver had retired the tab. Its synchronous callback contract, internal-unregistration protection, fatal error handler and diagnostic instrumentation remain included.

The personal browser controls, add-on management, explicit tab debugging recordings, persistent normal and Long Context model choices, and type-specific Runtime Add flow from 2.40.90 also remain included. No browsing-history feature is added.
