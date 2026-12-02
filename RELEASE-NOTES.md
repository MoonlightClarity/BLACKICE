# BLACKICE release notes

This file describes the current Windows release. Historical details and exact installer evidence remain available in the [GitHub releases](https://github.com/MoonlightClarity/BLACKICE/releases) and Git history.

## BLACKICE 2.40.97 — Provider discovery, concrete reasoning, and browser decisions

- Fixes a direct browser preflight failure after form activity. A pending JavaScript confirmation or prompt can be inspected and answered using its exact current identity without querying the blocked page. Reads return the pending interaction and diagnostics remain available. Unrelated page input remains blocked, and resolving the dialog does not repeat the opening click or an earlier form submission. Switching to the Browser workspace retains a pending confirmation and presents explicit accept/dismiss controls instead of silently cancelling it.
- Adds searchable setup entries for supported API providers, including Mistral, directly to the model picker. Set up opens the matching API connection draft in Settings. Existing saved connections remain distinct from providers that still need configuration, and unsaved connection details survive navigation and catalog updates.
- Keeps expanded Hidden providers within the available window space with a scrollable results area and wrapping labels. Searching filters hidden Restore entries as well as provider setup entries, so unrelated hidden providers do not obscure a matching result.
- Removes Automatic and Use application preference from adjustable reasoning choices. Legacy inherited/default choices resolve to a supported concrete effort before display and submission. Model changes save the effort actually shown, including the fixed-model reset; explicit unsupported choices remain visible for correction. Historical request descriptions remain accurate.
- Retains a bounded share of successful source-file observations in continuation checkpoints before repeated newer tool calls can evict the only source evidence. The checkpoint stays within its existing size limit, keeps uncertainty and dispatched-operation identities first, and retains original source, outcome, hash, and partial-content metadata. A newer failed read or potentially applied file change prevents an old read from receiving that priority.
- Accepts snapshot view text as the ordinary text-and-controls view and recognizes unambiguous named-key chords and common modifier aliases through the existing native keyboard plan. Unsupported shortcuts and ambiguous or duplicate modifier combinations remain explicit validation failures.
- Uses a current observed scroll-target reference as the observation binding for reference-based scrolling. An exact currently observed pending dialog identity can likewise bind its accept or dismiss decision. Coordinate scrolling, stale or unknown references, mismatched page identities, explicit stale receipts, concurrent inputs, and already resolved dialogs retain their existing checks. Resolving a dialog does not replay the action that opened it.
- Preserves bounded validation diagnostics in failed-call history, including the rejected control field, safe named value or type, and accepted form. Typed text, credentials, and arbitrary request strings are not copied into those diagnostics.
- Makes oversized app screenshots viewable through a scaled JPEG preview from the same captured frame. The original PNG and complete JSON result remain available as exact artifacts, with dimensions and scale recorded for the preview. Retrieving or reopening the saved job does not capture the screen again.

- Adds negotiated support for the MCP 2026-07-28 discovery and per-request metadata lifecycle while keeping legacy servers compatible. Modern HTTP tool routing honors validated schema header bindings; cancellation, incomplete results, authentication, throttling, and transport failures retain explicit outcomes. Protocol probing never replays an application tool call, and catalog pagination remains bounded even when definitions are rejected.
- Accepts the documented empty `?login` flag for the official Hugging Face MCP endpoint without treating it as a credential-bearing query. Other endpoint query restrictions remain enforced, and configured secrets continue to use headers or the existing secret store.

## Verification scope

Focused tests cover provider setup navigation and asynchronous catalog races, reasoning display/save consistency, browser input alias equivalence, current-reference and dialog observation binding, failure-history diagnostics, retained source evidence, durable screenshot previews, MCP protocol negotiation and routing, bounded catalog validation, and Hugging Face endpoint normalization.

A real saved Goal history was replayed through the revised checkpoint without starting a model: the previously evicted source read was retained with its relevant facts, all prior risk identities, and the newest tool observation. This checks context construction; it does not establish that a model will use every retained fact correctly.

Hands-on checks in the contained Chromium browser exercised search navigation, text replacement, select and checkbox controls, a local file attachment, exactly one local form submission, native details, a nested target, a shadow-root control, an iframe control, and a JavaScript confirmation. The actual source model picker was inspected at wide and narrow viewport sizes. Native Electron tests verify screenshot preview encoding and same-frame artifact preservation. Additional live and offscreen browser tests exercise the complete direct execution API after one real local form submission, then inspect and resolve confirmations and prompts. They check exact dialog identity, explicit decision dispatch, settlement of the opening job, no replay, and no operating-system focus. Native surface attachment is checked to preserve a pending confirmation without sending a decision; the existing dialog form covers both confirmation choices and prompt text.

Interoperability checks use the official MCP TypeScript SDK 2.4.0 with modern-only, dual-protocol, and legacy stdio servers plus a strict modern HTTP handler. They verify discovery, tool listing and a single tool call, Unicode header routing, and the absence of the legacy initialization/session lifecycle in modern mode.

Publication uses the complete Windows source qualification and exact-installer qualification, with evidence bound to the source and artifact. The per-user installer preserves the Relay profile. Consult the release manifest for actual signing status and published checksums.

## Current behavior

Configured API connections load their own provider model catalogs; setup entries are not fabricated model choices. Previously retired native integrations are not reintroduced by the provider picker.

Browser observations and saved tool results distinguish validation, proven no-dispatch rejection, dispatched input, and uncertain effects. Historical evidence is data rather than permission or proof of current external state. External clients must load BLACKICE's current tool catalog to expose newer arguments; this release cannot rewrite schemas already cached by a client.

MCP servers that require OAuth or a subsequent interactive input step report that requirement explicitly. This compatibility update does not add an OAuth onboarding flow or automatically repeat a tool call to answer a server interaction.

Goals require BLACKICE and the Windows computer to remain running and awake. Their completion still depends on an evidence-bearing model report after the run settles. Retained source evidence improves continuation context but does not independently prove that an objective has been satisfied.

## Previous Windows releases

The provider, reasoning, continuation, screenshot, browser input, and MCP compatibility changes from 2.40.96 remain included. Outbound MCP tools in native chats, executable browser contract lookup, semantic popup observations, same-tab user handoff, archived page identity, typed stale-dialog recovery, and prior-result and skill-discovery corrections from earlier releases remain included. Their exact verification scope is retained with the corresponding release tags.
