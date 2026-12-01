# BLACKICE release notes

This file describes the current Windows release. Historical details and exact installer evidence remain available in the [GitHub releases](https://github.com/MoonlightClarity/BLACKICE/releases) and Git history.

## BLACKICE 2.40.93 — browser recovery and conversation reliability

- Repairs a saved-conversation render exception in the Files disclosure. Artifact-bearing conversations now mount their transcript when reopened or refreshed, including when two goals are running. The fix preserves conversation selection, separate drafts, Plan/Files expansion state and artifact ownership; it does not change goal scheduling or message storage.
- Makes browser recording available through ordinary model and direct browser tools. A model can start recording proactively before forms or other stateful work, stop it, inspect status and timestamped events, retrieve actual recorded-frame images, and delete a recording. These operations use ordinary browser grants and do not require developer mode, command access or a prior error.
- Correlates recording events with browser request, job and operation identities while retaining original errors and dispatch facts. Historical frames remain inspectable after the tab closes or the application restarts. A historical image does not supply current page references or an observation receipt, and reviewing it never repeats the original website action.
- Preserves recording ownership across lifetime changes. Capture stops when the source tab is retired, transferred or protected, including during startup. Completed artifacts are integrity-checked before review. Video has no audio, defaults to a 60-second capture, is bounded to five minutes, and is retained temporarily with a 24-hour expiry and completed-recording count/size limits. No browsing-history feature is added.
- Corrects the recording decoder's final-frame boundary. Requests at or past the end can now retrieve the last encoded frame, and a pending seek completes before pixels are read. The original recording timeline remains approximate; no artificial capture delay or rewritten error outcome is introduced.
- Adds opt-in page structure to ordinary snapshots with `view:"structure"`. Bounded parent/child relationships, frame and open-shadow boundaries supplement existing controls. Limits and truncation remain explicit, only delivered control refs are actionable, and the full bounded result remains available through the existing context archive. Default snapshots are unchanged.
- Exposes existing signed horizontal and vertical coordinate-wheel scrolling through the direct browser connector, including the same page guards and validation used by the model/native path. Ordinary model and direct descriptions explain screenshot-pixel to CSS-coordinate conversion and obtaining a fresh screenshot after scrolling, zooming or resizing.

## Verification scope

Focused regressions exercise recording ownership, persistence, retention and errors; ordinary model discovery and direct permission boundaries; durable request replay; historical versus live observations; page-structure bounds, ancestry and frame identity; saved artifact rendering with two running goal families; and coordinate-wheel connector admission and forwarding.

A disposable native browser journey started recording before filling two local forms. Independent server counters confirmed one submission per form. The second submission deliberately returned an error after its effect completed; its original error and dispatch evidence were retained. Ordinary browser tools retrieved the same recording after tab closure and process restart. Visual inspection verified the normal confirmation and both confirmations at the final encoded frame. A past-end request returned the same final image without another capture or submission.

The final-frame defect was found during that visual review. Its initial failed evidence, independent same-clip decode probe, and regression results remain preserved. Passing tool responses alone were not treated as proof of correct recorded pixels.

Publication uses the existing full Windows source qualification and exact-installer qualification, with results bound to source and artifact receipts. The release uses the existing per-user Windows installer and preserves the Relay profile, including owner-edited skills and identity files. Consult the release manifest for actual signing status and published checksums.

## Current limits

Coordinate inputs use current document guards and CSS viewport coordinates; they do not bind an old screenshot to an unchanged layout after same-document movement. Models should use fresh screenshots after layout changes and current element refs when available. Canvas and image-only content can be inspected visually, but screenshot geometry and coordinate dispatch still require a responsive renderer. This release does not add arbitrary DevTools access, general bounding-box output, full-page/element crops, coordinate dragging or extra mouse-button actions.

## Previous Windows release: 2.40.92

The browser close/selection race fixes, on-demand add-on toolbar with persistent visibility, extension-popup scaling correction, and repaired native `browser`/`chrome` extension namespace remain included. The native uBlock Origin Lite popup/settings checks at 250% display scaling remain described in that release's evidence; this release does not claim complete Chrome API compatibility.

Personal browser controls, add-on management, persistent normal and Long Context model choices, and the type-specific Runtime Add flow from 2.40.90 also remain included.
