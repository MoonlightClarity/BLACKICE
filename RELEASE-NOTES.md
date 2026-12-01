# BLACKICE release notes

This file describes the current Windows release. Historical details and exact installer evidence remain available in the [GitHub releases](https://github.com/MoonlightClarity/BLACKICE/releases) and Git history.

## BLACKICE 2.40.95 — Browser recovery and connected tools

- Restores outbound MCP tools in ordinary native chats through `relay_mcp`. A chat can register a Streamable HTTP or stdio connection, discover its tools, call them, revoke its grant, disconnect, and remove the configuration. Grants belong to the conversation and can restrict tool names. Destination changes invalidate old grants; revocation is checked again immediately before remote dispatch.
- Keeps outbound tool connections separate from the browser registry and incoming ChatGPT connections. Credentials use the existing encrypted or session-only storage behavior. OAuth-required endpoints return structured sign-in or reauthorization details; automatic interactive OAuth onboarding is not implemented in this release.
- Gives native browser agents an executable contract lookup through `relay_browser` with `action:"describe"`. Selected actions return their attached JSON Schema and generated examples. History navigation and suspension schemas now match the runtime fields they accept.
- Identifies the focused control and visible semantic popup, menu, listbox, popover, or dialog regions in bounded browser observations. Active regions receive priority when a page has many controls, and their context survives archival. Associations are reported only when declared by the page. Covered controls retain their measured blocking state.
- Supports `action:"handoff"` to attach an observed task tab to the existing Browser workspace for the user. The same live page, session, unsaved content, and task ownership survive the handoff and return.
- Preserves the tab ID, top-level URL, document ID, and observation receipt at the top level of archived browser observations. Invalid snapshot views remain explicit failures and now supply valid ordinary and structure snapshot recovery calls.
- Reports a reply to an already closed or cancelled JavaScript dialog as a typed stale-interaction failure with no input dispatched. Actual dispatch failures retain their uncertainty.
- Treats an absent previous turn as an empty historical result on a new conversation. Explicit missing or foreign run IDs and real storage failures remain visible.
- Gives unknown skill IDs a valid catalog-discovery step while retaining `SKILL_NOT_FOUND`, the original error, and the failed-call alarm. Skill reads continue to use exact catalog IDs; no substitute skill is loaded automatically.

## Verification scope

Native runtime tests exercise fresh chats, continuations, separate conversation grants, delegated workers, read-only restrictions, revocation, and transport cleanup. An actual GPT-6 Luna chat discovered all three Microsoft Learn tools, retrieved Get-ChildItem documentation through one remote tool call, and then received a no-dispatch denial after revocation. GitHub's unauthenticated MCP response retained its OAuth challenge metadata.

Disposable hidden and offscreen Chromium regressions cover a search popup over a profile-like page, late popup discovery after a dense background document, declared ARIA relationships, native popovers, modal dialogs, and frame-local observation. They verify that a covered click sends no native input, a trusted Escape dismisses the fixture popup while preserving page state, and a fresh underlying control activates exactly once. These fixture results do not claim that every website handles Escape identically.

Same-tab handoff tests preserve native page identity, session state, ownership, and unsaved text. Recovery tests retain original failures and distinguish proven no-dispatch cases from genuinely uncertain outcomes.

Publication uses the existing full Windows source qualification and exact-installer qualification, with evidence bound to the source and artifact. The per-user installer preserves the Relay profile. Consult the release manifest for actual signing status and published checksums.

## Current behavior

Open a fresh native chat when an older conversation does not have the new `relay_mcp` tool attached. Existing unsupported tool catalogs continue to fail explicitly. The new browser contract lookup does not claim to change how an external client renders JSON Schema types.

Browser observations describe the measured page state. Popup recovery uses observed controls or a supported key followed by a fresh observation; BLACKICE does not remove website DOM, force clicks through overlays, or equate a successful input receipt with a completed external task.

Goals require BLACKICE and the Windows computer to remain running and awake. Their completion still depends on an evidence-bearing model report applied after the run settles; improved observation and recovery do not independently prove that an objective has been satisfied.

## Previous Windows release: 2.40.94

Long-running Goal reliability, compact continuation context with full historical recovery, saved-chat search, Schedule history, native field-progress accounting, durable Runtime skill creation, and corrected browser input guidance remain included. Their exact verification scope is retained with the corresponding release tag.
