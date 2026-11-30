# BLACKICE release notes

This file describes the current Windows release. Historical details and exact installer evidence remain available in the [GitHub releases](https://github.com/MoonlightClarity/BLACKICE/releases) and Git history.

## BLACKICE 2.40.90 — personal browsing and persistent model choices

- Adds browser add-on management: Chrome Web Store and unpacked installation, enable/disable, removal, toolbar actions and options pages. Saved add-ons and their enabled state survive restart. Existing pages can be reloaded when a newly installed extension requires it.
- Adds address-bar search, bookmarks, download Open/Show/Cancel controls, find-in-page, zoom and browser shortcuts. Browser managers preserve typed input and focus during updates and restore the native page when closed. No browsing-history feature is added.
- Corrects native extension-popup positioning using the host content origin, display bounds and page zoom. Dark Reader installation, popup controls, page effects, options, restart persistence and removal were exercised in the running candidate.
- Corrects Find next/previous direction and adds an explicit Retry control for native browser-surface failures. A verified attachment clears its matching stale surface error while retaining the original diagnostic event.
- Adds explicit selected-tab debugging recording through the existing frontend development tool. Recordings contain video only, default to 60 seconds and are limited to five minutes. Saved WebM clips and timelines support frame inspection and approximate correlation with tool requests, receipts and error timestamps. Recording does not start or resume automatically. Existing Storage controls can review and remove temporary diagnostic recordings.
- Preserves post-action page-inspection errors through model results and Chat receipts. A completed native input remains recorded separately from an unsuccessful observation, so the original error stays visible and agents can refresh their evidence before considering another action.
- Moves normal and Long Context choices into the Chat model picker, including GPT-6-Luna and GPT-6-Luna Long Context. Both retain the canonical provider model ID and use the existing context presets. Available capacities follow current runtime metadata.
- Removes Chat's separate Context settings panel while retaining the usage meter and diagnostic feedback. Model/context selections persist through Reload UI before a message is sent. Reopening a conversation preserves its saved context, including older custom values; an explicit named choice updates that context.
- Corrects Runtime's Add flow with distinct skill, instruction and existing-tool configuration paths. Each shows the fields it can save, uses the appropriate text limit and preserves separate drafts. New instructions can be placed in System, Planning or Execution groups through the existing persistent category store.
- Preserves an already-created Runtime item when category assignment or a later refresh fails. Recovery uses that item's identity, reports partial completion and retains the original error. Uncertain creation responses require a fresh catalog review before another creation, and obsolete refresh responses cannot overwrite a newer view.
- Packages the pinned browser-extension dependencies with the application and validates the reachable production dependency files. Add-on compatibility depends on the extension APIs implemented by the embedded browser; testing Dark Reader does not establish universal extension compatibility.

## Verification scope

BLACKICE remains in active development. The priority is dependable tool execution, usable interfaces, recoverable actions and accurate evidence of outcomes. A completed tool call does not by itself establish that an entire task succeeded. Recovered and transient errors remain diagnostic evidence.

The browser changes were exercised in the actual native candidate alongside focused regressions. Separate native recording checks covered selected-tab capture, navigation, frame inspection, debugger coexistence, automatic duration stop and cleanup. Normal and Long Context selections were each verified after an actual renderer reload without sending a message. Full Windows source qualification and hosted installer qualification are bound to this release's source and artifact receipts.

Recordings are explicit diagnostic artifacts and may contain private page content. They are stored locally under the profile's temporary development data and remain subject to the selected Storage cleanup policy. Ordinary shutdown finalizes a recording; emergency process termination may leave an incomplete clip.

The release uses the existing per-user Windows installer and preserves the Relay profile, including owner-edited skills and identity files. Signing remains optional; consult the release manifest for the artifact's actual signing status and the published checksums for its exact bytes.

## Previous Windows release: 2.40.89

The preceding release added GitHub CLI connection status and setup guidance, removed the redundant Tasks menu, improved browser form and corrected-call recovery, preserved file-write hash checks, and updated skills and current-interface documentation. Those changes remain included.
