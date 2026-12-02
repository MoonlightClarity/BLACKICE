# BLACKICE release notes

This file describes the current Windows release. Historical details and exact installer evidence remain available in the [GitHub releases](https://github.com/MoonlightClarity/BLACKICE/releases) and Git history.

## BLACKICE 2.40.98 — Audit-driven interface, browser, and Windows repairs

- Clarifies that the model-picker total counts visible or matching models and connections. Hidden connections remain discoverable separately from Add a provider setup presets. Distinct custom API connections continue to count separately, including connections with identical display names and model identifiers.
- Keeps picker controls, keyboard focus, and scroll stable when unrelated provider health timestamps or unchanged availability checks arrive. Necessary changes still update the displayed results without discarding the selected provider action.
- Prevents an older hide or restore response from replacing a newer settings snapshot. Explicit output limits accept positive safe integers consistently across the UI, store, and direct tool, while actual model/provider request limits remain authoritative. Direct provider configuration can restore the existing provider-default output policy.
- Limits conversation-scoped browser tab responses to the requested conversation's summary. Unscoped discovery still includes saved conversations with no open tabs.
- Excludes controls, text, and semantic records inside closed native details sections from browser observations, while retaining the first summary and exposing descendants after expansion.
- Reports browser dispatch according to the current operation. A later read of a failed page does not inherit an earlier navigation's dispatch flag; an input that actually occurred remains recorded even when its subsequent page observation fails.
- Advertises complete, compact browser argument objects so schema consumers retain shared fields and their bounds. Canonical action-specific validation remains in force. Tool guidance distinguishes page-bound input from history/tab actions and explains observation receipts.
- Reads and renames skill titles from the Markdown body without treating headings in YAML frontmatter as the title. Invalid direct-tool arguments identify constraints in an unambiguous discriminated branch, without echoing arbitrary input values.
- Resets Config panel scroll on an explicit section change, reconciles a saved unfinished restart receipt when Troubleshooting opens, and distinguishes connector loading, confirmed emptiness, failed first load, and stale results after a refresh failure.
- Restores the missing Windows idle-interruption helper. Inspection returns actual power, screen-saver, Dynamic Lock, presence, and policy checks without changing Windows settings. Explicit setup retains backups, unknown-state handling, managed-policy preservation, and verification after attempted changes.
- Diagnoses disabled, unknown, mismatched, and stale BLACKICE startup entries separately. Installation maintenance can repair an enabled, exact current-profile entry whose recognized former installation no longer exists, while preserving its Windows approval state and unrelated or unrecognized startup configuration.
- Includes packaged PowerShell and C# helpers in the application fingerprint. Installer qualification requires both idle-helper assets and executes the installed helper's read-only inspection.

## Verification scope

The pre-change audit covered Chat and model selection, active Goal continuation, the contained Browser, all Config sections, Runtime skills/instructions/tools/layers, installed native assets, startup, and the release/install path before application code changes.

A local browser pilot exercised a single form submission with text, select, checkbox, and file input; confirmation and prompt dialogs; native details; nested scrolling; shadow-root and same-origin iframe controls; and navigation history. It did not use real external submissions as an audit test.

Focused regressions cover custom connection identity, count scope, picker focus and asynchronous updates, stale settings responses, output policy, scoped browser catalogs, collapsed details, dispatch provenance, schema discovery/admission, skill metadata, diagnostics, Config navigation, restart reconciliation, connector loading and errors, and native helper/package integrity. Windows native setup behavior is exercised with isolated adapters; actual-machine acceptance uses read-only inspection. Startup migration is tested using an isolated registry fixture before the authorized installation maintenance step.

Publication requires the complete Windows source qualification and exact-installer qualification, with evidence bound to the source and artifact. The per-user installer preserves the Relay profile. Consult the release manifest for the actual signing status, qualification results, and checksums.

## Current behavior

Configured API connections retain their own model catalogs. Hidden saved connections and providers that still need setup are separate concepts.

External clients must load the current tool catalog to expose newer arguments. This release cannot rewrite a schema already cached by an external client.

Windows policy and unreadable settings remain visible as managed or unverified. Inspecting the feature does not apply settings, and installation does not change power or lock preferences.

Goals still depend on BLACKICE and the Windows computer remaining available, the configured model using its observations correctly, and evidence-bearing completion after a run settles. Audit repairs do not establish that a real-world objective has been completed.

## Previous Windows releases

The provider discovery, concrete reasoning, retained continuation evidence, JavaScript dialog, input binding, screenshot preview, and MCP interoperability changes from 2.40.97 remain included. Exact historical verification scope is retained with the corresponding release tags.
