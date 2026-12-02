# BLACKICE release notes

This file describes the current Windows release. Historical details and exact installer evidence remain available in the [GitHub releases](https://github.com/MoonlightClarity/BLACKICE/releases) and Git history.

## BLACKICE 2.40.96 — Provider discovery, concrete reasoning, and browser recovery

- Adds searchable setup entries for supported API providers, including Mistral, directly to the model picker. Set up opens the matching API connection draft in Settings. Existing saved connections remain distinct from providers that still need configuration, and unsaved connection details survive navigation and catalog updates.
- Keeps expanded Hidden providers within the available window space with a scrollable results area and wrapping labels. Searching filters hidden Restore entries as well as provider setup entries, so unrelated hidden providers do not obscure a matching result.
- Removes Automatic and Use application preference from adjustable reasoning choices. Legacy inherited/default choices resolve to a supported concrete effort before display and submission. Model changes save the effort actually shown, including the fixed-model reset; explicit unsupported choices remain visible for correction. Historical request descriptions remain accurate.
- Retains a bounded share of successful source-file observations in continuation checkpoints before repeated newer tool calls can evict the only source evidence. The checkpoint stays within its existing size limit, keeps uncertainty and dispatched-operation identities first, and retains original source, outcome, hash, and partial-content metadata. A newer failed read or potentially applied file change prevents an old read from receiving that priority.
- Accepts snapshot view text as the ordinary text-and-controls view and recognizes unambiguous named-key chords and common modifier aliases through the existing native keyboard plan. Unsupported shortcuts and ambiguous or duplicate modifier combinations remain explicit validation failures.
- Uses a current observed scroll-target reference as the observation binding for reference-based scrolling. An exact currently observed pending dialog identity can likewise bind its accept or dismiss decision. Coordinate scrolling, stale or unknown references, mismatched page identities, explicit stale receipts, concurrent inputs, and already resolved dialogs retain their existing checks. Resolving a dialog does not replay the action that opened it.
- Preserves bounded validation diagnostics in failed-call history, including the rejected control field, safe named value or type, and accepted form. Typed text, credentials, and arbitrary request strings are not copied into those diagnostics.
- Makes oversized app screenshots viewable through a scaled JPEG preview from the same captured frame. The original PNG and complete JSON result remain available as exact artifacts, with dimensions and scale recorded for the preview. Retrieving or reopening the saved job does not capture the screen again.

## Verification scope

Focused tests cover provider setup navigation and asynchronous catalog races, reasoning display/save consistency, browser input alias equivalence, current-reference and dialog observation binding, failure-history diagnostics, retained source evidence, and durable screenshot previews.

A real saved Goal history was replayed through the revised checkpoint without starting a model: the previously evicted source read was retained with its relevant facts, all prior risk identities, and the newest tool observation. This checks context construction; it does not establish that a model will use every retained fact correctly.

Hands-on checks in the contained Chromium browser exercised search navigation, text replacement, select and checkbox controls, a local file attachment, exactly one local form submission, native details, a nested target, a shadow-root control, an iframe control, and a JavaScript confirmation. The actual source model picker was inspected at wide and narrow viewport sizes. Native Electron tests verify screenshot preview encoding and same-frame artifact preservation.

Publication uses the complete Windows source qualification and exact-installer qualification, with evidence bound to the source and artifact. The per-user installer preserves the Relay profile. Consult the release manifest for actual signing status and published checksums.

## Current behavior

Configured API connections load their own provider model catalogs; setup entries are not fabricated model choices. Previously retired native integrations are not reintroduced by the provider picker.

Browser observations and saved tool results distinguish validation, proven no-dispatch rejection, dispatched input, and uncertain effects. Historical evidence is data rather than permission or proof of current external state. External clients must load BLACKICE's current tool catalog to expose newer arguments; this release cannot rewrite schemas already cached by a client.

Goals require BLACKICE and the Windows computer to remain running and awake. Their completion still depends on an evidence-bearing model report after the run settles. Retained source evidence improves continuation context but does not independently prove that an objective has been satisfied.

## Previous Windows release: 2.40.95

Outbound MCP tools in native chats, executable browser contract lookup, semantic popup observations, same-tab user handoff, archived page identity, typed stale-dialog recovery, and prior-result and skill-discovery corrections remain included. Their exact verification scope is retained with the corresponding release tag.
