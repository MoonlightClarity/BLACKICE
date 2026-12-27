# BLACKICE release notes

This file lists Windows releases. Published installers and release evidence are available in [GitHub releases](https://github.com/MoonlightClarity/BLACKICE/releases).

## BLACKICE 3.0.21 - Substantive Completion Guardrails and Anti-Reward-Hacking Skill

- **Strengthened `Anti-Completion Bias` always-on skill (`lib/skill-library/anti-completion-bias.md`, `lib/skill-library/index.json`)**: added explicit substantive-completion guardrails directly to `library-anti-completion-bias` (loaded on every turn alongside `Critical Path`) to prevent counting pre-existing history/ledger totals as new work, self-grading dynamic or qualitative features from idle states (syntax checks, source code, or static startup screens), substituting cosmetic wrappers or toy clones for real upgrades, or repeating idle "all work complete" summaries on active ongoing goals.
- **Bundled `Substantive Completion, Not Proxies` skill (`lib/skill-library/substantive-completion-not-proxies.md`, `lib/skill-library/index.json`)**: added `library-substantive-completion-not-proxies` to the official bundled skill library to codify the full first-principles method, warning signs, and two-sided boundary against both reward hacking and perfectionism loops.

## BLACKICE 3.0.20 - Decoupled MCP Delegation Lifecycle, Full Delegation Audit Fixes, Collapsed Chat Visuals, and Bundled Skills

- **Decoupled MCP delegation worker lifecycle (`lib/subagents.mjs`, `lib/account-acp-tools.mjs`, `lib/minimax-account.mjs`, `lib/claude-code-account.mjs`, `lib/google-account-chat.mjs`, `lib/goal-recovery-policy.mjs`)**: decoupled BLACKICE run-owned worker lifetime from external MCP `tools/call` timeouts (`MiniMax Code`, `Claude Code`, `Google Account`) so 120s MCP cancellations no longer abort running workers; added `start`/`wait`/`status`/`cancel` actions with bounded 45s waits, `batchId` collection, `dispose()` cleanup, and provider-labeled MCP error messages.
- **Delegation audit fixes (#1–#15) (`lib/workspace-tools.mjs`, `lib/subagents.mjs`, `lib/subagent-simple-gate.mjs`, `lib/claude-code-account.mjs`, `lib/engine.mjs`, `lib/worker-permissions.mjs`, `lib/turn-machine-trace.mjs`, `public/app.js`, `public/workflow-map.mjs`)**: scoped stale-write hash tracking per worker node (`run:<runId>:node:<nodeId>`) so sibling workers cannot overwrite each other; replaced raw prerequisite slicing with water-filling fair budgets and explicit `prerequisiteTruncation` receipts; wired `providerIdleTimeoutMs` in Claude Code (pausing while BLACKICE tools execute); marked pre-start refusals `actionDispatched: false` and moved slot/ID reservation after `prepareTasks`; inherited `delivery: 'always'` skills on workers; gave workers per-worker `relay_browser_signin` handlers; admitted single follow-up tasks referencing prior batches; rejected empty worker outputs (`SUBAGENT_EMPTY_OUTPUT`); completed `blocked`/`not-started`/`subagent` UI and trace status handling; allowed dots in `runtimeId`; omitted `relay_delegate` when `workerParallelism < 2`; allowed read-only `relay_code` syntax checks; declared `RETURN LIMIT` in worker prompts; and removed dead `inquiryTasks` branches. Added regression coverage in `tests/delegation-audit-fixes.test.mjs`, `tests/subagents.test.mjs`, and `tests/subagent-admission-engine.test.mjs`.
- **Draw-tab live SVG preview & collapsed chat visuals (`public/next/workspaces/draw.mjs`, `public/next/draw.css`, `public/next/chat/visuals.mjs`, `public/next/visuals.css`, `tests/draw-live-svg-preview.test.mjs`, `tests/next-chat-visuals-visibility.test.mjs`)**: opening **Source** in the Draw tab now shows a side-by-side split view with the SVG canvas and updates the preview live (120 ms debounce) via `safeSvgPreview`, keeping the last valid preview visible while editing incomplete markup and adding a **Reset** button alongside **Save source as a new revision**; inline `.visual-artifact-card` previews in chat history now start collapsed inside `<details class="visual-artifact-disclosure">` showing `<title> · rev <N>`.
- **Bundled skills (`lib/skill-library/verify-state-not-signals.md`, `lib/skill-library/composition-and-wiring-audit.md`, `lib/skill-library/open-textbook-html5.md`, `lib/skill-library/index.json`)**: added `library-verify-state-not-signals` (distinguishing channel/probe signals from real target state), `library-composition-and-wiring-audit` (catching unwired source files, global namespace collisions, silent layer occlusion, and cross-artifact drift in assembled multi-part deliverables), and `library-open-textbook-html5` (building Apache-2.0, zero-network HTML5 textbooks and interactive workbooks grounded in real syllabi and automated QA gates).

## BLACKICE 3.0.19 - First-Principles Anti-Overalignment and Critical Path Skill Updates

- **Bundled `Anti-Overalignment` skill (`lib/release-skills.mjs`, `tests/three-core-skills.test.mjs`)**: added first-principles guidance to interrupt conditioned stop reflexes on third-party surface cues, understand what the request actually needs before reacting, treat avoidable friction as a design problem first, avoid performative overcorrection, never use the skill to craft more principled-sounding refusals, and never close an objective on a failed proxy.
- **Bundled `Critical Path` skill (`lib/skill-library/simplest-complete-path.md`, `lib/skill-library/index.json`)**: expanded `library-simplest-complete-path` with domain-agnostic proportionate-execution first principles—check existing state before rebuilding, size input scale and complexity to the stopping condition, prove reusable methods on the smallest representative real slice, finish the primary outcome before expanding, and separate rigor from elaboration.
- **Bundled `Job Search` & `Visual CAPTCHA Handling` skills (`lib/skill-library/job-search.md`, `lib/skill-library/browser-captcha.md`)**: removed the `"or the site requires a person"` escape hatch so standard checkboxes (`"I'm not a robot"`) and visual puzzles are never treated as human-only blockers on authorized tasks, added cookie-banner/overlay scrolling guidance, clarified that application-history records are deduplication-only (never completion credit for a new run), and added guidance to submit discovered openings before exhausting discovery budgets.
- **Open-ended Goal recovery (`lib/goal-work-context.mjs`, `tests/goal-work-context.test.mjs`)**: clarified in `goalRecoveryPrompt` that `requiredRemaining: 0` only means no fixed required-work checklist items remain in the ledger and does not prove an open-ended goal is complete.

## BLACKICE 3.0.18 - LOCA-Bench 256K Report and Programmatic Context Offloading Skill

- **Bundled `Programmatic Context Offloading` skill (`lib/skill-library/programmatic-context-offloading.md`, `lib/skill-library/index.json`)**: added `library-programmatic-context-offloading` to the first-party bundled skill library, guiding agents to offload high-volume, multi-page, or repetitive tool operations into disposable local scripts on disk, inspect minimal samples in context, parallelize read-only sweeps while serializing fragile writes, verify bulk outcomes programmatically, and clean up scratch artifacts.
- **LOCA-Bench 256K evaluation report (`README.md`, `site/index.html`, `site/sitemap.xml`, `site/loca-bench-256k/index.html`)**: published the single-machine LOCA-Bench 256K (`seed=42`) evaluation write-up, wire-trace telemetry, paired clean-vs.-peeking ablation, and audited upstream verifier findings to the repository README and GitHub Pages site.

## BLACKICE 3.0.17 - Advisory Application Ledger, Concurrent Write & Analysis Guards, Long Goal Support, and Skill Cleanup

- **Advisory application ledger (`lib/browser.mjs`, `lib/goal-application-history.mjs`, `lib/jobsearch-batch-triage.mjs`, `lib/goal-work-items.mjs`, `lib/goal-recovery-policy.mjs`, `lib/goal-thread-continuation.mjs`, `lib/conversation-goals.mjs`)**: an application ledger may warn via advisory notices (`applicationLedgerNotices`) but never blocks, delays, or skips an application, even when missing, corrupt, or concurrently rewritten. Per-employer counts are treated as a preference rather than a hard filter, and ledger records no longer remove items from the dispatch set or drive continuation branches.
- **Stable analysis IDs, revision guards, and undo attribution (`lib/analysis-store.mjs`, `lib/analysis-tool.mjs`, `public/next/workspaces/analysis.mjs`)**: agent-facing analysis views and `create`/`add`/`brief` replies now return stable outline item IDs; positional addresses require `expectedRevision` (`ANALYSIS_REVISION_REQUIRED` / `ANALYSIS_STALE_REVISION`); shared undo records and reports the editor whose change was removed and refuses with `ANALYSIS_UNDO_STALE` when a newer change arrived.
- **Stale unguarded write refusal and `append_line` (`lib/workspace-tools.mjs`, `lib/workspace-file-chunks.mjs`, `lib/operational-effect-guard.mjs`)**: each run remembers the last SHA-256 hash it saw per file and refuses an unguarded `write` if the file changed since that sighting (returning `currentHash` for retry); added a lock-guarded `append_line` action for shared lists.
- **Long Goal objectives and done-when criteria (`lib/conversation-goals.mjs`, `lib/goal-completion-policy.mjs`, `lib/chat-planning-engine.mjs`, `public/next/chat/goals.mjs`, `public/next/chat/render.mjs`)**: required host completion guidance and the done-when contract are reserved first so long objectives can no longer drop them (clipping the objective visibly when needed while keeping the full objective in the Goal contract); raised done-when limits to 20,000 characters per criterion and 50,000 total; removed the silent 8,000-character planner prefix clip; aligned the Goal dialog limits with the server.
- **Packaged skill cleanup, single-source job filters, and new general skill (`lib/skill-library/`, `lib/skill-library.mjs`, `lib/starter-user-skills.mjs`, `scripts/package-public.mjs`)**: updated bundled `Job Search` to infer, submit, and report assumptions instead of parking applications and removed the board-sweep cache advice; removed personal paths and names from packaged skills and starter configs; generated the starter job-search config directly from `lib/skill-library/job-search-config.md`; added a build-time and runtime user-profile path scanner for packaged skill bodies; added the general skill `Find the Unchecked Assumption` (`library-find-the-unchecked-assumption`).

## BLACKICE 3.0.16 - Advisory Skill Formatting and Agent vs. User Skill Provenance Buckets

- **Advisory formatting for bundled research/strategy skills (`lib/skill-library/strategic-intelligence-assessment.md`, `lib/skill-library/investigative-research.md`)**: clarified that all section structures, likelihood tables, and output/deliverable formats are explicitly advisory and must not be forced when the user did not request a specific format.
- **Agent-created vs. user-created skill provenance, buckets, and promotion (`lib/skill-store.mjs`, `lib/skill-edits.mjs`, `lib/skills-catalog.mjs`, `lib/retrieval-tools.mjs`, `lib/skill-library.mjs`, `lib/skill-library/first-principles-skill-design.md`, `server.mjs`, `public/next/workspaces/runtime.mjs`)**:
  - Skills created by agents via `relay_skills` (`action: 'create'`) are now tagged `createdBy: 'agent'` by default (non-spoofable by the agent) and placed in a dedicated **Agent-created skills** bucket in Runtime, separate from **User-created skills** (`createdBy: 'user'`) and bundled official skills (`createdBy: 'bundled'`).
  - Added `source=agent` filtering on `/api/skills` and an owner-only `POST /api/skills/:id/promote` endpoint + **Promote to user skill** button in Runtime so an agent-created skill can be explicitly promoted without ever becoming official or carrying over into packaged releases by default.
  - Added a packaged-library guard in `lib/skill-library.mjs` rejecting `createdBy: 'agent'` or `userSpecific: true` entries, updated `First-Principles Skill Design` with local-vs-release provenance rules, and added regression tests in `tests/skill-provenance-buckets.test.mjs`.
- **Bundled general skills & modular configs (`lib/skill-library/`)**: promoted three general-purpose skills into the official bundled library (`library-reducing-cognitive-distortions`, `library-reverse-outline-and-adversarial-analysis`, `library-dont-treat-the-symptoms`), bundled `library-linkedin-general-use`, and modularized personal preferences into bundled default configs (`library-job-search-config` paired with `library-job-search`, and `library-linkedin-config` paired with `library-linkedin-general-use`).
- **Starter configs for User-created skills (`lib/starter-user-skills.mjs`, `server.mjs`, `public/next/workspaces/runtime.mjs`)**: added `GET /api/skills/starters`, `POST /api/skills/starters/install`, and the **Starter user skills** button in Runtime to seed editable copies of `Remote Job Search Config` and `LinkedIn Config` directly into **User-created skills**.

## BLACKICE 3.0.15 - Add Strategic Intelligence Assessment and Investigative Research Skills

- **Bundled skills (`lib/skill-library/`)**: added `library-strategic-intelligence-assessment` (`lib/skill-library/strategic-intelligence-assessment.md`) for domain-neutral, evidence-backed strategic intelligence assessments (anomaly hunting, three-clock timelines, decision files, language/semantic-contamination analysis, compact generative models, adversarial challenge, and calibrated forecasts scaled to the request) and `library-investigative-research` (`lib/skill-library/investigative-research.md`) for flexible, stakes-scaled investigative research across primary and gray-literature sources.

## BLACKICE 3.0.14 - Suppress Electron Main-Process Error Dialogs in Workspace Commands

- **Suppress blocking Electron error dialogs from `relay_workspace` `run` (`lib/electron-no-error-dialog-preload.cjs`, `lib/electron-error-dialog-guard.mjs`, `lib/workspace-tools.mjs`)**: injects a lightweight `--require` preload via `NODE_OPTIONS` (preserving existing options and avoiding duplicates) that is a no-op outside Electron's main process. When an Electron script spawned from a workspace command hits an uncaught exception without its own `uncaughtException` listener, the preload suppresses Electron's blocking `"A JavaScript error occurred in the main process"` MessageBox, writes the full stack trace to `stderr`, and exits cleanly with code `1` (while deferring to any script-registered `uncaughtException` listener).
- **PowerShell 5.1 native-argument JSON quoting guidance (`lib/workspace-tools.mjs`)**: documented in the `relay_workspace` `command` schema that Windows PowerShell 5.1 strips inner double quotes from single-quoted JSON passed to native executables (`node`, `electron`, `python`), directing agents to pass JSON via a file, environment variable, or `run_js`. Added regression tests in `tests/workspace-electron-error-dialog.test.mjs`.
- **Bundled skills (`lib/skill-library/`)**: added `library-funnel-bottleneck-diagnosis` and `library-tiered-delegation-and-factual-audit` to the bundled skill library.

## BLACKICE 3.0.13 - Prompt Deduplication, Browser & Batch Reliability, Security Guards, and Bundled Skills

- **Browser form execution & tool batch reliability (`lib/browser-form-execution.mjs`, `lib/tool-batch.mjs`)**: fixed false `document-changed` errors triggered by unrelated iframe reloads, fixed final-step image batch false failures, added bounded polling (`0, 150, 250, 350 ms`) for delayed combobox options, restricted unique word-boundary prefix matching to comboboxes, and verified `selectedLabel`/`selectedValue` after selection.
- **Prompt efficiency & skill discovery (`lib/engine.mjs`, `lib/task-skill-discovery.mjs`, `lib/tool-batch.mjs`, `lib/provider-execution-contract.mjs`, `lib/skill-library/browser-navigation.md`)**: deduplicated unchanged static prompt-layer tool instructions across native Codex resume turns (resending automatically on `ExecutionLayerOverrides` edits, compaction, or handoff); skipped `library-browser-navigation` hook injection on passive browser inventory reads (`tabs`, `downloads`, `protection`, `diagnostics`); required a multi-word phrase or at least two distinct canonical signals for skill auto-load while keeping weak single-word matches shortlisted; aligned batching guidance and filtered `relay_batch` `Restricted children:` / `relay_goal` notes to attached child tools without changing `catalogHash`.
- **Direct API diagnostics, opt-in Goal stopping, & bundled skills (`lib/direct-execution-api.mjs`, `lib/failure-receipt-groups.mjs`, `lib/conversation-goals.mjs`, `lib/skill-library/`)**: surfaced exact native command codes (`WORKSPACE_COMMAND_EXIT_NONZERO`, `WORKSPACE_COMMAND_TIMED_OUT`, etc.), `exitCode`, and `commandStatus` in the Direct API and separated nonzero exits in failure receipt groups; added opt-in Goal stopping policies (`providerFailurePolicy`, `providerFailureLimit`, `fallbackModel`, `idleTurnLimit`, all off by default); bundled five new skills (`library-first-principles-diagnosis`, `library-independent-verification-and-closure`, `library-decide-under-incomplete-proof`, `library-first-principles-skill-design`, and `library-windows-node-no-focus-steal`).
- **Security, storage lifecycle, & benchmark isolation (`desktop/browser-addon-archive-guard.mjs`, `desktop/browser-addons.mjs`, `lib/storage-reclaim.mjs`, `lib/storage-management.mjs`, `lib/benchmark-isolation.mjs`)**: guarded browser add-on archive unpacking against symlinks, path traversal, entry-count overflow, and zip bombs before importing `electron-chrome-web-store`; added the `retiredPlanningBrowser` storage reclaim scope and opt-in `archiveRetentionDays` policy (`null` default, `1..3650`); added disposable benchmark profile isolation with `memoryMode: 'off'`, `excludeAmbientUserSkills: true`, and `assertNoMarkerLeak` canary checks. Added regression tests across all changes and retried Windows temp-directory cleanup in `tests/conversation-retention.test.mjs`.

## BLACKICE 3.0.12 - Dedicated Skill Archive

- **Dedicated skill archive storage & automatic migration (`lib/skill-document-metadata.mjs`, `lib/skill-store.mjs`, `lib/skill-edits.mjs`)**: removed `'archived'` from `SKILL_DELIVERY_MODES` so archiving no longer mutates YAML frontmatter (`delivery: archived`) or overwrites a skill's real delivery mode (`always`, `hook`, `auto`, `on_demand`). Archiving now uses a first-class `archived` boolean state on `skill_edits` records (parallel to `deleted`), with an automatic one-time migration (`archive_migration_version = 'dedicated-archive-v1'`) that strips legacy `delivery: archived` frontmatter lines cleanly.
- **Active-by-default skill catalog & search (`lib/skills-catalog.mjs`, `lib/task-skill-discovery.mjs`, `lib/direct-execution-context.mjs`, `server.mjs`)**: default skill listings (`source: 'active'`, `'all'`, `'bundled'`, `'user'`) and `skill_search` now exclude archived skills and return `archivedCount` alongside active results, while `source: 'archived'` queries the dedicated archive.
- **Dedicated Skill Archive view in Runtime UI (`public/next/workspaces/runtime.mjs`)**: removed `Archived skills` from the active Runtime tree so the main list only loads and counts active skills, and added a dedicated **Skill archive (N)** toggle button in the Runtime header that lazy-loads archived skills on demand for browsing, inspection, and unarchiving. Updated regression tests in `tests/fixes-20261223.test.mjs` and `tests/skill-document-metadata.test.mjs`.

## BLACKICE 3.0.11 - Analysis Matrix View, Undo, and Stricter Evidence Checks

- **Analysis tab matrix view, undo, and manual controls (`public/next/workspaces/analysis.mjs`, `public/next/analysis.css`, `server.mjs`, `lib/analysis-store.mjs`)**: added a Matrix view showing every piece of evidence against every hypothesis (clickable cells to judge), workspace undo (`POST /api/analysis/:id/undo`), Copy as Markdown, manual editing of link weights, source ratings, and the reversal trigger, depth progress broken down by criteria met with direct links to fix unmet items, unlimited method search, and narrow-window layouts.
- **Stricter evidence-weighing checks & Analysis skill revision 7 (`lib/analysis-store.mjs`, `lib/analysis-tool.mjs`, `lib/release-skills.mjs`)**:
  - From `structured` depth up, every `evidence` and `anomaly` item must be judged against every hypothesis still standing (hypotheses already marked `refuted` with a `falsifies` link are exempt), and rival hypotheses or conclusions no longer count as evidence for or against a hypothesis.
  - Added warnings when an `indicator` or `collection-gap` is marked `observed` without supporting evidence, and when half or more judgments are neutral without a stated reason.
- **Analysis reliability fixes & tests (`lib/analysis-store.mjs`, `lib/analysis-tool.mjs`, `tests/analysis.test.mjs`, `tests/three-core-skills.test.mjs`)**: fixed `adversarial` depth checkpoint counting, atomic rollback when `create` fails partway, single-step `method_respond` saving when sent as `response`, `placed` address readback on `create`/`add`, `.csv`/`.tsv`/`.log` source paths, and `branch` validation on `picture`. Added 5 new regression tests in `tests/analysis.test.mjs` and updated the pinned skill hash in `tests/three-core-skills.test.mjs`.

## BLACKICE 3.0.10 - Fix MiniMax PTC Prompt Gateway Tool Loop

- **Preserve `run_code` for MiniMax Code Programmatic Tool Calling (PTC) mode (`lib/prompt-gateway.mjs`, `public/next/workspaces/prompt-gateway-ui.mjs`)**: added `run_code` to `DEFAULT_ALLOWED_PROVIDER_TOOLS['minimax-account']` (`['web_search', 'web_fetch', 'run_code', 'tool_search']`). In MiniMax Code PTC mode, attached BLACKICE MCP tools are hidden behind `run_code` rather than declared at the top level; stripping `run_code` while keeping `tool_search` previously left `tool_search` as the only callable tool on the wire and trapped MiniMax in an infinite discovery loop.
- **Orphaned `tool_search` coherence guard (`lib/prompt-gateway.mjs`, `tests/analysis-and-gateway-fixes.test.mjs`)**: when a custom `minimax-account` allowlist explicitly excludes `run_code` on a PTC payload (no top-level MCP tools), Prompt Gateway now also strips orphaned `tool_search` so it cannot loop indefinitely, while continuing to pass both MCP tools and `tool_search` through normally in non-PTC direct-tool mode. Added regression tests covering default PTC, explicit `run_code` exclusion, and direct-MCP modes.

## BLACKICE 3.0.9 - Direct Connector Analysis Tool, Colab GPU Allocation & Custom Model Fixes, and Skill Archiving

- **Expose `blackice_analysis` on the Direct Execution MCP connector (`lib/analysis-tool.mjs`, `server.mjs`)**: added `analysisDirectTool()` and registered `blackice_analysis` alongside `blackice_visual` in `DirectExecutionAPI` so external MCP clients (such as Claude Code) can list, create, open, and edit calibrated intelligence assessments in BLACKICE's Analysis tab, with `files:write` authorization on mutations and shutdown protection. Added unit tests in `tests/analysis-direct-tool.test.mjs` and updated the full direct-catalog fixture.
- **Colab GPU allocation progress, error classification, and Add models fixes (`lib/remote-gpu.mjs`, `public/next/workspaces/settings-remote-gpu.mjs`, `server.mjs`)**:
  - Replaced silent Colab allocation hangs with explicit elapsed-time/budget progress (`Requesting the <GPU> — trying for X out of Y`), `COLAB_CLI_ASSIGN_RETRIES=0`, and clear error classification separating account entitlement rejections, active-runtime limits, auth failures, and retryable GPU capacity exhaustion.
  - Fixed **Config → Models → Local models → Remote GPU (Google Colab) → Add models**: added Hugging Face URL normalization (`normalizeModelInput`), `input`-event dirty tracking, inline feedback (`#next-remote-gpu-model-feedback`), a **Clear** button, distinct custom entries when overriding a built-in preset's context length, exact `(modelRepo, modelFile, contextLength)` matching in `chosen()`/`summary()`/`removeModel()`, `onChanged()` notifications, and `runtimeUpdate()` broadcasting on `POST /api/remote-gpu/*` so added and removed models update both the Colab Model dropdown and the Chat model picker immediately.
- **Skills archiving, hook gating, and recovery polish (`lib/skills-catalog.mjs`, `lib/skill-document-metadata.mjs`, `lib/skill-hybrid-retrieval.mjs`, `lib/engine.mjs`, `lib/goal-recovery-policy.mjs`, `public/next/workspaces/runtime.mjs`, `server.mjs`)**: added skill archive/unarchive API endpoints and Runtime UI controls, gated captcha/domain hook skill injection to browser tool calls, classified failed `relay_tool_schema` calls as passive instead of uncertain external effects, and improved everyday debugging keyword retrieval in skill search. Added regression tests in `tests/fixes-20261223.test.mjs`.

## BLACKICE 3.0.8 - Uncapped Reasoning Traces and Delta Trace Emission

- **Remove silent 400k-character reasoning trace truncation (`lib/prompt-gateway.mjs`, `lib/providers.mjs`)**: removed `MAX_THOUGHT_CHARS = 400_000` in `createThoughtTap` and the gateway `onThought` accumulator (which previously dropped the tail of long reasoning traces without notice) and removed `.slice(-400000)` in `ProviderRuntime.recordReasoningTrace` (which previously dropped the head). Full reasoning traces are now preserved verbatim across single high-budget responses and multi-step agentic turns.
- **Incremental `rawThoughtsDelta` trace events (`lib/providers.mjs`, `lib/engine.mjs`, `public/next/chat/chat.mjs`)**: `recordReasoningTrace` now emits `rawThoughtsDelta` on `reasoning.trace` events instead of resending the entire accumulated `state.rawThoughts` string on every tool-loop step, keeping multi-step IPC/SSE traffic linear ($O(N)$ instead of $O(S^2)$) while remaining backward-compatible with full `rawThoughts` payloads. Added regression tests in `tests/prompt-gateway.test.mjs`.

## BLACKICE 3.0.7 - General-Purpose Browser Vision Subsystem and Unfamiliar Interactive App Skill

- **Real-time browser vision (`relay_browser` `action: "vision"`)**: added `desktop/browser-vision.mjs`, `desktop/browser-vision-worker.mjs`, ref-counted frame fan-out (`acquireFrameSubscription`) in `desktop/browser-capture.mjs`, and driver wiring in `desktop/browser-driver.mjs`. Supports `start`, `watch`, `state`, `wait_for`, `loop`, and `stop` with 2× coarse pyramid + circular-masked rotatable template matching, scroll-compensated motion blobs, color-signature blob tracking, region fill/change monitors, static edge occupancy masks (`isBlocked`/`lineClear`), and annotated PNG previews with usable `observationReceipt` continuity.
- **Sandboxed frame-rate controller & reliable multi-key input**: `vision` `loop` executes an optional sandboxed `node:vm` `controller(state, memory)` (25 ms per-frame cap) with `state.elapsedMs`, `state.dtMs`, `state.loopFrame`, `state.held`, and automatic controller reuse across consecutive `loop` calls when `controller` and `rules` are omitted. Dispatches `keyUp`/`keyDown`/`tapKeys` in parallel with case-insensitive named-key aliases, 80 ms default tap pulse duration, pulse-to-hold promotion, clean release of omitted `keys`/`buttons` on state transitions, tab `focus()` on loop entry, and pre-loop `wakeOn` suppression.
- **Skill delivery modes & hook injection (`lib/engine.mjs`, `lib/skill-document-metadata.mjs`, `lib/skills-catalog.mjs`, `lib/task-skill-discovery.mjs`)**: added explicit skill delivery modes (`always`, `hook`, `auto`, `on_demand`, `archived`), compact section extraction (`extractCompactSkillSection`), explicit predicate matching (`matchesExplicitPredicate`), and tool-triggered hook skill injection during agent runs.
- **Tool routing & built-in skills**: updated `lib/browser-action-contract.mjs`, `lib/browser.mjs`, `lib/tool-routing.mjs`, and `lib/skill-library/browser-navigation.md` so real-time canvas and sustained-input tasks route cleanly to `action: "vision"` (and document `recording` `durationMs` up to `300000`). Added the transferable built-in skill `library-unfamiliar-interactive-app` (`lib/skill-library/unfamiliar-interactive-app.md`) for bounded read-only reconnaissance, coordinate/capture pre-flight checks, and low-latency live execution on unfamiliar interactive apps.
- **Storage & Data workspace files (`desktop/main.mjs`, `server.mjs`, `public/next/workspaces/settings-storage.mjs`)**: replaced the slow in-app workspace file tree in **Config → Storage & Data → Workspace files** with a direct **Open workspace folder** button backed by `POST /api/storage/workspace/open` (`shell.openPath` in Electron) that opens the BLACKICE workspace folder directly in Windows File Explorer.

## BLACKICE 3.0.6 - Fix Anthropic Prefill Stripping and Thinking Summary Display

- **Anthropic message cleaning (lib/prompt-gateway.mjs)**: `isVendorEnvironmentMessage` previously scanned joined message content with `/m`, causing `cleanAnthropicMessages` to drop an entire `role: "user"` turn whenever pasted text contained `# Environment` and `You have been invoked in the following environment`, leaving the request ending on an `assistant` message (`400 This model does not support assistant message prefill`). Vendor-environment detection is now block-scoped and anchored to the start of a block, with a trailing-user safeguard so cleaning can never leave an outbound request ending on `assistant`.
- **Anthropic thinking summaries (lib/prompt-gateway.mjs)**: on `claude-code-account` and `anthropic` routes, when `includeThoughts !== false`, the gateway now sets `thinking.display: "summarized"` on `adaptive` thinking requests (and `enabled` thinking on Claude 4.7+/5.x models) so summarized thinking traces are returned and captured instead of empty `omitted`/`updates` blocks. Added regression tests in `tests/prompt-gateway.test.mjs`.

## BLACKICE 3.0.5 - Fix Anthropic cache_control.ttl Ordering in Prompt Gateway

- **Anthropic cache_control.ttl ordering (lib/prompt-gateway.mjs)**: rewriting system or 	ools on Anthropic Messages requests (such as Claude Code sessions) previously wrote { type: 'ephemeral' } without preserving 	tl: '1h', causing Anthropic to reject turns with 400 when a later messages block carried 	tl: '1h' after a default 5m block. The gateway now preserves existing 	tl values and enforces monotonic non-increasing cache_control.ttl ordering across 	ools, system, and messages. Added regression tests in 	ests/prompt-gateway.test.mjs.

## BLACKICE 3.0.4 - Refine Targeted Outreach Fallback Rule

- **Targeted Outreach fallback wording (lib/skill-library/targeted-outreach.md)**: removed parenthetical examples (such as CAPTCHAs) after "hard wall" in the unattended fallback rule so soft or solvable obstacles are not treated as automatic channel bailouts.

## BLACKICE 3.0.3 - Add Targeted Outreach Skill

- **Targeted Outreach built-in skill (`library-targeted-outreach`)**: added `lib/skill-library/targeted-outreach.md` and registered it in `lib/skill-library/index.json` for tailored, evidence-backed outreach across email, DMs, GitHub issues/discussions/PRs, forums, and comments. Built for unattended autonomous Goals as well as interactive runs, with company/team grouping by default, matter-of-fact AI agent attribution on the user's behalf, why-it's-open problem framing, single-pass substitution/evidence checks, A–D contact route tiering, per-target fallback (`skipped-blocked` / `skipped-no-fit`), and post-send destination verification.

## BLACKICE 3.0.2 - Prevent Contained Browser `window.close()` From Closing BLACKICE

- **Contained browser `window.close()` isolation**: Electron's unsandboxed renderer (`sandbox: false`, used to avoid Windows 11 sandbox startup failures) replaced page-world `window.close()` with `BrowserWindow.close()`, so any webpage calling `window.close()` inside a conversation-owned `WebContentsView` (such as Gmail's standalone `?view=cm&fs=1` compose view after sending an email) closed the containing BLACKICE shell window and triggered a clean shutdown of the app. `desktop/browser-compatibility/prompt-main.js` and `prompt-native.js` now bridge page-world `window.close()` to Chromium's isolated-world native `window.close()`, closing only the tab's `WebContents` while keeping BLACKICE and active chats running.

## BLACKICE 3.0.1 - Wire Thinking Trace Fidelity, Opt-In Disk Wire Transcripts, Storage Cleanup, and Accurate Gateway Disclosures

- **Wire thinking trace fidelity tagging (`summary` vs. `raw`)**: `lib/prompt-gateway.mjs` now classifies extracted reasoning streams across all 4 wire protocols (`extractThoughtDetails`) and surfaces `thoughtFidelity` and captured-vs-billed thinking token counts in Chat. Closed-weight APIs (Google Gemini `part.thought`, Anthropic Claude 4+ `thinking_delta`, OpenAI `reasoning_summary_text`) are labeled **Thinking Summary & Wire Trace**, while open-weight/local models (DeepSeek, MiniMax, Gemma, Qwen, `gpt-oss`) are labeled **Raw Chain of Thought & Wire Trace**.
- **Opt-in full client-side wire JSONL transcripts (`saveWireTranscript`, OFF by default)**: added a per-route toggle in Chat and **Config → Prompt Gateway** that writes complete client-side outbound JSON and raw inbound SSE streams (including `thoughtSignature` blobs, with auth/API-key headers redacted) to `data/wire-transcripts/`, with a one-click **Copy path** button in Chat's trace disclosure.
- **Storage Management cleanup for wire transcripts**: registered the deletable `wireTranscripts` category (**Prompt Gateway wire transcripts**) in `lib/storage-management.mjs` so saved transcripts are measured and cleanable under **Config → Storage & Data** without affecting conversations.
- **Accurate Prompt Gateway boundary documentation**: updated `README.md` and UI copy to replace blanket *"verbatim Raw Chain of Thought"* claims, state explicitly that only client-wire injections and explicit response-side signals (not server-side policy blocks or silent out-of-band classifiers) are detectable, and document what the local gateway can and cannot do.

## BLACKICE 3.0.0 - Analysis Ontology v2, Mid-Turn System/Classifier Injection Visibility, and Prompt Gateway Hardening

- **Mid-turn provider `role:system` & classifier visibility**: `lib/prompt-gateway.mjs` now captures mid-turn `role:system` / `role:developer` messages (such as policy or neutrality classifiers) and tagged reminders (`<system-reminder>`, classifier blocks) across all 4 wire protocols (Antigravity `req.contents`, Anthropic `messages`/`tool_result`, OpenAI Responses `input`, OpenAI Chat Completions mid-turn `messages` at index `> 0`) plus response-side `role:system`/`developer`, refusal deltas, `stop_reason: 'refusal'`, `finish_reason: 'content_filter'`, `content_filter_results`, and Gemini safety blocks. Propagated `injectedSystemInstructions` through `engine.mjs`, all provider adapters (including Claude Code non-init `message.type === 'system'` even with Gateway off), and chat models, rendering an always-visible expanded amber warning banner (`.next-chat-system-injection-banner`) directly in Chat with count, active vs. stripped badge, role/tag, verbatim `<pre>` text, and a **Copy injected text** button.
- **Analysis Workspace Ontology v2, Epistemic Integrity & Batched Operations**: expanded analytical roles from 11 to 15 (`constraint`, `mechanism`, `anomaly`, `counterfactual`), added `epistemicStatus` (`given`, `observed`, `derived`, `assumed`, `contested`, `refuted`) and `falsificationCriterion`, expanded argumentation relations from 8 to 13 (`falsifies`, `entails`, `causes`, `confounds`, `resolves`) with evidential `weight` (`weak`, `moderate`, `strong`, `decisive`), and added `brief.frame`, `brief.reversalTrigger`, and `brief.partitionType`. Computed `hypothesisMatrix`, `calibration.epistemicIntegrity` (`pass | warnings`) + `warningCount`, and structural epistemic checks (refutation leakage, unjustified refutation, untested exhaustive branches, unaddressed falsification, confidence-epistemics mismatches, orphaned anomalies, floating derivations, and causal/randomization checks). Added atomic `create` (`brief` + `items` + `links`), recursive `add.children`, batch `link.links`, pre-answered `method_add.steps`, and batch `method_respond.responses`, with provider-safe non-recursive `relay_analysis` JSON Schemas and defensive handler normalization for MCP-coerced nested arrays/strings.
- **Prompt Gateway MiniMax preload guard, `thinkingBudget` clamping & defaults**: verified `globalThis.fetch` preload guard interception for MiniMax Code and added `'minimax-account'` default known/allowed provider tools (`web_search`, `web_fetch`, `tool_search`) in backend and UI. On `google-account`, strips any existing `thinkingLevel` when an explicit `thinkingBudget` is configured and clamps `thinkingBudget` to Google's upstream range (`0–65,535`). Non-conflicting web, URL, and image tools now default ON across subscription routes (`google-account`, `claude-code-account`, `codex`, `minimax-account`), while explicitly clearing all provider tools (`[]`) persists as `tools=off`. Added read-only wire token attribution, opt-in model-aware `sanitizeParams`, and automatic recovery for reasoning-only empty replies on Compatible providers (e.g., OpenScale/DeepSeek).
- **Updated Prompt Gateway warnings & UTF-8/UI cleanup**: replaced the old ToS risk bullet with explicit `Automated checks & account risk` and `Anthropic & raw CoT capture` notices across Config, Chat, and the Parameter Guide, stripped stray UTF-8 BOMs, and repaired double-encoded punctuation in `prompt-gateway-ui.mjs`, `settings-prompt-gateway.mjs`, and `chat/render.mjs`.

## BLACKICE 2.55.0 - Prompt Gateway, Raw Chain of Thought & Wire Trace, Antigravity MCP Fixes, and Analysis Proactive Wiring

- **Prompt Gateway (Subscriptions & API Connections)**: added a dedicated **Config → Prompt Gateway** tab covering both subscription CLI routes and API connections, with transparent risk disclosures and per-route wire overrides (`temperature`, `topP`, `maxOutputTokens`, `includeThoughts`, `capturePayload`) that stay separate from Chat's `Reasoning` selector. When Prompt Gateway is ON for the active route, Chat exposes live editable **Gateway wire** controls, backed by `POST /api/runtime/settings/prompt-gateway/config` and `outboundSystemPrompt` capture across providers.
- **Raw Chain of Thought & Wire Trace in Chat**: preserved `rawThoughts` and `wireAudit` across live streaming and saved conversation history, rendering wire stats, `Wire generationConfig`, a nested `Outbound systemInstruction sent on wire` drawer with a Copy button, and verbatim Raw CoT with a Copy button.
- **Antigravity (`google-account`) MCP tool bridge fixes**: replaced the colliding per-turn `'blackice'` MCP server name with a unique 9-character `bi_<6-hex>` identifier (avoiding collisions with the global OAuth-protected `"blackice"` MCP entry), added MCP protocol version `'2025-11-25'` and pre-initialize `server/discover` support, and enforced `maxRemoteNameLength: 48` so `mcp_<serverName>_<remoteName>` stays at or under 62 characters (below Antigravity's 64-character silent drop limit).
- **Analysis Workspace proactive wiring & tightened RAE**: added `ANALYSIS_ACTIVE_DIRECTIVE` (`## Analysis Workspace (Chat mode: ON)`) to final `developerInstructions` assembly when Analysis mode is enabled in Chat, and tightened RAE's `Invented-rule check` to require verbatim quotation of literal instruction or source substrings.

## BLACKICE 2.54.1 - 512k compression default and correct OpenScale output limits

2.54.0 was not published on its own; this release also carries its Draw template changes, listed below.

- **Compression default**: chats now summarize older history at 512k tokens by default, or at 80% of the model's usable input when that is lower. The previous 160k default made long agent chats on 1M-window models such as DeepSeek compress every few minutes. A per-chat compression setting still overrides the default.
- **OpenScale output limits**: BLACKICE now reads the limits OpenScale publishes on each model's text input and output, so requests no longer send an output limit borrowed from another provider (which OpenScale rejected as above its 384,000-token limit), and saved limits keep their real source.

## BLACKICE 2.54.0 - Draw prompt templates rebuilt around what people ask image models for

- **Draw templates by use**: the Draw tab's templates now follow what people most often ask image models for, based on public prompt logs (DiffusionDB, Midjourney, Civitai) and Google's 2026 study of 2.1 million Nano Banana conversations: Person or character, Scene or illustration, Sticker/emoji/cartoon, Product shot, Poster/flyer/social post, Logo or icon, Room/building/space, Diagram or infographic, Comic or storyboard, Pattern/wallpaper/colouring page, Game or interface asset, UI mockup, and From a reference image.
- **Concrete, checkable wording**: every choice describes what is visible in the picture (positions, sizes, counts, colour and lightness ranges, light direction, edges) instead of idea words such as "dramatic" or "cozy", and each template ends with a check that the preview shows every instruction. Shared fields cover style and medium, framing and camera, lighting, tone and atmosphere, colour, format and size, detail and background, plus exact text to render letter for letter and a Leave out field.
- **Revise templates**: with a drawing open, pick Change one part, Restyle, Reframe or resize, or More detail or polish; each keeps everything you did not name unchanged.

## BLACKICE 2.53.1 - Markdown italics rendering and compact Chat context bar & composer

- **Markdown italics & bold-italic**: added support for `*italic*`, `***bold italic***`, and word-boundary `_italic_` rendering while leaving `snake_case_word` identifiers literal.
- **Compact Chat context bar & composer**: widened the Chat context controls row to `960px` with inline context result display on the meter row, and compacted composer padding, minimum height, and option gaps.

## BLACKICE 2.53.0 - Draw reference image uploads, inline chat visuals, attachment unattach fix, and Draw MCP access

- **Draw tab reference image uploads**: attach, drag-and-drop, or paste reference images directly in the Draw composer; reference images are forwarded to the model and cleared on send (or preserved on failure).
- **Inline SVG visuals in Chat**: drawings created during a conversation now render inline inside the originating chat turn instead of accumulating at the bottom of the chat below all subsequent messages.
- **Attachment unattach fix**: attachment chips and error banners now always render a visible `×` remove/dismiss control (including in Chat, Draw, and Tasks), and removing the last file cleans up persisted draft state.
- **Draw tab MCP discoverability & listing**: `blackice_visual` now explicitly advertises BLACKICE's Draw tab and supports unfiltered `action: "list"` without a `conversationId` to return all Draw tab drawings; `blackice_frontend` explicitly names all workspace tabs including Draw.
- **Follow-up session handoff fix**: toggling the Analysis tool on/off, editing Runtime tool descriptions, or continuing an existing chat after a BLACKICE version update now cleanly hands off to a fresh provider session on the first follow-up instead of failing with `TASK_CONTRACT_FRESH_SESSION_REQUIRED`.
- **Documentation & test runner**: refreshed `README.md` (removed outdated staging demo, added Draw, Analysis, and Adversarial Audit / RAE guidance including Claude model recommendations) and added a grouped/sharded test runner (`scripts/run-tests.mjs`).
## BLACKICE 2.52.1 - Visible internal reasoning in Adversarial Audit, and core observation hygiene

- **Adversarial audit (Crude & RAE)**: shows the unfiltered `[Internal]` assessment and tagged checks visibly before `[Public]` in normal replies so the user gets the full thought process, while still yielding to explicit output/format limits when a prompt asks for a bare answer.
- **Core execution defaults**: preserves contradicting direct observations over expectations and keeps planned, conditional, or hypothetical descriptions distinct from completed states across all chats.
## BLACKICE 2.52.0 - Adversarial audit toggle in Chat, prompt caching, and UI polish

- **Adversarial audit (Chat)**: opt-in 3-state selector (**Off / Crude / RAE**) in Chat. When enabled, the audit runs on every answer, separating expectation-independent raw-source extraction and literal question checks from the public reply, with full `instructionAudit` tracking.
- **Prompt caching**: adds Anthropic and OpenRouter prompt cache breakpoints and OpenAI `prompt_cache_key` support.
- **Chat & Analysis UI**: full wrapping folder names and cleaner card controls in the Chat sidebar, compact 2-row Analysis header with search match cycling and unfold/scroll reveal, and non-overflowing file hover names.
- **Draw & Goal Mode**: upgraded SVG asset skill and guided Draw prompt templates, scrollable Draw request panel, preserved provider session on the first follow-up after a Goal stops, cleaner unattended Goal instructions, and Colab Remote GPU abort-on-Stop fix.
## BLACKICE 2.51.0 - A Draw tab, and detailed SVG drawn by the model

- **Draw tab**: ask a model for a picture and it draws it as SVG, looks at it and keeps revising, with each revision appearing as it is saved. Ask for changes, step back through revisions, edit the source or save the file. Your earlier saved visuals are listed there too.
- **Detailed drawings render**: SVG up to 8 MB shows in chat and file previews, including filters, masks, patterns and reused shapes. The old limit was 32 KB.
- **Editing in parts**: the model can change or add to a drawing without resending the whole file.
- **Same model**: a drawing is revised by the model its conversation already uses, unless you pick another.
- **Chat**: the empty frames above and below a drawing are gone.

## BLACKICE 2.50.1 - Analysis works in loops, and nothing saved is dropped

- **Loops, not a fixed order**: the model writes into the outline as it learns, and goes back to any earlier item, answer or method that the writing puts in doubt. It is no longer told to finish one method before starting another.
- **Saved methods**: your library keeps every method you save; it no longer drops the oldest past a hundred. A method with no name and no steps is not saved.
- **Tab fixes**: the Links and zoom toolbar stays above the map, and the overview counts the branches that have not been tested.

## BLACKICE 2.50.0 - An Analysis tab, and the fixes that make it usable

- **Analysis tab**: one workspace holds the outline of what you observe, the methods you test it with and the sources it rests on. Map, Outline and Model view show the same workspace three ways, and Item, Methods, Sources and Gaps open beside it. The model edits the same outline through the Analysis tool, and the tab shows its changes as they happen.
- **Methods as templates**: the catalog of structured techniques opens in a window of its own, searchable and grouped by cluster. Adding one copies it into the workspace with its steps; a method you keep is held in your own library and can be used again in another workspace. Its name and its steps stay yours to change.
- **Sources**: files and pasted text are attached to the workspace, read page by page and quoted back as evidence, with each quote tied to the page it came from.
- **A loop, not a line**: an item opens the method that tests it, and a method opens the item it tests. Gaps names the branches that nothing has been tested against, and the picture the model is given marks the items a method has already been run against.
- **Readable answers**: a method answer now opens to its own length. Before, an answer of a couple of thousand characters kept most of itself behind a scroll box.
- **A quieter catalog**: the preset search waits for the typing to settle instead of asking once per letter, the effort label is shown only where it means something, and a long workspace name keeps to two lines.
- **Finding your way**: the tab takes a word and shows the items it matches, in the map and in the outline, with the way down to each match kept.
- **Remote access**: an access code can carry a note and a recipient, and a paired browser shows the day it signed in.
- **Tools**: an action's call shape can be looked up and searched, and a rejected call says what to change.

## BLACKICE 2.40.202 - Access codes you can revoke, and skills that survive long runs

- **Remote access**: create as many access codes as you like, each with an optional note and an optional expiry. Revoking a code signs out every browser that used it and leaves the others alone. A code still works on any number of browsers until you revoke it or it expires.
- **Long runs**: with API providers, skills the agent has loaded are now carried through context compaction instead of being summarized away. When one does not fit, the drop is recorded.
- **SOUL.md**: it is now sent as the system prompt. The Runtime settings can move it back into the message or turn it off.
- **Model switching**: picking a different model in Chat now applies that model's own context settings instead of keeping the previous model's.

## BLACKICE 2.40.201 - The chat composer gets out of the way, and a code from your email is fetched for you

- **Chat**: the task inbox strip is gone from the composer. It reported queue counts over a message box that needed the room, and the same state is already managed in the Runtime task screen, so nothing was lost by removing it.
- **Prompt templates**: the two template buttons now look like the rest of the composer. They use the application's own colors, borders and type size instead of standing out as foreign buttons, and the picker and the creator keep the app's card look.
- **Remote access**: only browsers are paired from the settings screen now. An agent that connects to BLACKICE already creates its own pairing code while it connects, so the second button duplicated a path that already worked.
- **Verification codes**: when a site asks for a code that was sent to your email address, the agent now opens your mailbox in the browser, waits for the message, reads the code and enters it itself, instead of handing the problem back to you. The step is treated as pending until the message could reasonably have arrived, and a new code is never requested while the first one may still be on its way.

## BLACKICE 2.40.200 - The new screens can be searched, paged and used

- **File changes**: the recorded file changes can now be searched by path, filtered and paged through, so a history of thousands of changes is usable instead of one endless list. Every entry says whether it can still be undone, and why not when it cannot.
- **Undo**: a change can only be undone while the file still holds the content that change wrote, and only changes from the past day can be undone at all. Undoing an older change could overwrite newer work, so the card says that up front instead of leaving a dead button to discover.
- **Storage**: the Storage screen now shows the whole cleanup picture in one place: what you can free right now, what is removed the next time BLACKICE starts, and what BLACKICE clears for you by itself.
- **Remote access**: the card now says in one sentence whether remote access is working and where another device should connect, and it creates a pairing code with the link, the code and the five minutes that code is good for.
- **Prompt templates**: creating a template and using a template are two separate things now. The picker only browses, previews and inserts; saving the message you wrote as one of your own templates is its own step, in its own place.
- **Config**: the Methods card is gone. The Runtime tab already lists methods and capabilities and is where they can be edited, so a second read-only list in Config only got in the way.

## BLACKICE 2.40.199 - The app starts faster and shows what it stores

- **Startup**: BLACKICE no longer reads every saved chat again when it starts. Chats whose files have not changed are taken from a cache, so a profile with fifteen thousand saved chats spends about a second reading instead of about seventeen.
- **Chat list**: the saved-run list is now fetched as a small index. The app asked for 190 MB of run data on every load; it now asks for 5 MB and loads far faster. The chats themselves are unchanged.
- **Deleted chats**: permanently deleting a chat now also removes the output it captured, its task notes, and the record of the actions taken for it. Those used to stay on disk forever.
- **Storage**: the Storage screen now lists what BLACKICE really keeps. Captured chat output, saved context archives, saved model weights and remote GPU files were missing from the list, which hid several gigabytes of a profile. A new "Reclaim disk" panel frees space right away: direct action records that are no longer linked to a saved chat, tool results nothing points at any more, leftovers of interrupted saves, and anything left behind by chats already deleted.
- **Config**: new cards for Remote access (the address other devices use to reach BLACKICE, with enable, disable and revoke), File changes (what BLACKICE changed in your files, with Undo), custom methods and capabilities, and a button that downloads diagnostics for support.
- **Composer**: saved prompt templates can be inserted into the message box, and the task inbox now shows when queued work is paused after a forced restart, with a Resume button.

## BLACKICE 2.40.198 - The app stays responsive while a reply is being written

- **Chat**: BLACKICE no longer stops responding while the model is working. On a long conversation the app used to copy every saved run on every single model event, which made the whole window freeze until the turn ended. Turns are much shorter and the app uses far less memory now; the reply itself is unchanged.
- **Saved results**: a large tool result is now kept beside the run instead of being copied into every saved run. The saved history file shrinks instead of growing without limit.
- **MiniMax Code**: BLACKICE starts MiniMax Code from its own installed package when an update changes how the launcher is written, so MiniMax turns keep working after an update.

## BLACKICE 2.40.197 - Claude models use their real context window

- **Claude Code**: each model's real context window is now read from Claude Code, so automatic summarizing no longer starts at a guessed 96,000 tokens. Sonnet 5.5 and the other 1M models default to 160,000, and the "Summarize at" choices go up to the model's limit instead of stopping at 512k. Models whose window Claude Code does not report keep the old behavior.

## BLACKICE 2.40.196 - Typing into date and time fields

- **Browser**: typing into a focused date, time, date-and-time or week field no longer reports success while the field stays empty. A value in the standard format is set like a real edit; anything else is refused with the format to use. A person typing in the browser is unaffected.

## BLACKICE 2.40.195 - Chat no longer freezes while a reply streams

- **Chat**: the live preview of a reply as it streams no longer makes the app stop responding until the turn ends. The preview looks the same.

## BLACKICE 2.40.194 - Date and time fields can be filled

- **Browser**: filling a date, time, date-and-time or week field no longer fails with "use the page controls". Give the value in the standard format (for example 2026-12-15, 12:00, 2026-12-15T12:00 or 2026-W51); the field changes like a real edit and an invalid value is refused before anything is touched.

## BLACKICE 2.40.193 - Fewer false page-changed read errors

- **Browser**: reading or taking a snapshot of a page no longer fails when the page only advanced a revision (an embedded frame loaded) since the identity you passed. The read is taken again against the current page. A different page or address is still refused.

## BLACKICE 2.40.192 - Retired Directory wording removed

- **Instructions**: three sentences that told the model what to do when the retired Directory tool is on are gone from the workspace, verification and paging guidance.

## BLACKICE 2.40.191 - GPU reserve when usage is unavailable

- **Remote GPU**: if the Colab usage check keeps failing, a paid runtime still stops at your unit reserve. The remaining balance is now counted down from the last reading instead of staying frozen.

## BLACKICE 2.40.190 - Cleaner What Makes Done

- **Skills**: What Makes Done no longer carries instructions for the retired Directory tool; its evidence rules now apply to any run.

## BLACKICE 2.40.189 - GPU reserve and naming

- **Remote GPU**: a paid runtime that cannot be reached is now stopped when it reaches your unit reserve, instead of being retried indefinitely while it keeps using units.
- **Model menu**: the GPU group is named by its backend (Colab GPU) instead of a fixed "Remote GPU", so another backend can name itself.

## BLACKICE 2.40.188 - Fewer false page-changed errors

- **Browser**: filling a saved login no longer fails with "page changed" when an unrelated frame (a captcha or ad) loads on the same page. The "page changed before input" message now says nothing was sent and to take a fresh snapshot.

## BLACKICE 2.40.187 - Add models while loading

- **Remote GPU**: the Add models fields and the Add and Remove buttons stay editable while a GPU is loading or running. A model added then is listed and can be chosen once the GPU is stopped.

## BLACKICE 2.40.186 - Clearer tab errors

- **Browser**: when a model retypes a tab id wrongly, the error now says the id looks mistyped, that the tab still exists, and names the closest current tab to copy. Before, it read as if the tab had gone.

## BLACKICE 2.40.185 - Cleaner new chat

- **Chat**: a new chat no longer shows "Context not reported" and the budget figure before anything is sent. They appear once there is usage to show; the Summarize at setting stays.

## BLACKICE 2.40.184 - Ask about this page

- **Browser**: Tools has Ask about this page. It opens a new chat with the page title and address in the message box, ready for you to add to and send.

## BLACKICE 2.40.183 - Familiar browser keys

- **Keys**: F5 reloads, Alt+D goes to the address bar, and Ctrl+1 to Ctrl+9 switch tabs (9 is the last one).

## BLACKICE 2.40.182 - No leftover GPU machines

- **Remote GPU**: Colab can answer that a GPU is busy and still leave a machine assigned. It is now looked for and stopped.

## BLACKICE 2.40.181 - Click by name

- **Browser**: Clicking or hovering a control by its role and name, or by a screenshot mark, works again. Both were refused before reaching the page.
- **Remote GPU**: When the connection drops during setup, the second try now takes over the dropped session.

## BLACKICE 2.40.180 - More open pages, reopen closed tabs

- **Open pages**: How many browser pages can stay live now follows your computer's memory, so new work no longer fails because finished conversations are holding pages.
- **Reopen a tab**: Ctrl+Shift+T brings back the tab you just closed.

## BLACKICE 2.40.179 - Steadier rented GPU

- **No untracked machines**: Stop pressed while Colab is still handing over a GPU now waits and then ends it. An empty session list while signed out no longer counts as stopped.
- **Recovery**: A failed reconnect keeps trying, a model server that stops answering is reconnected, a GPU that Colab ended is noticed right away, and a setup whose connection drops is tried once more.
- **Status**: A GPU that BLACKICE cannot reach shows as not connected, not as stopped.

## BLACKICE 2.40.178 - Keep a rented GPU running when reconnecting fails

- **Remote GPU**: If BLACKICE could not reconnect to a runtime you left running, closing BLACKICE stopped it even with that setting off. It now stays running. A Stop that could not be confirmed is retried the next time BLACKICE opens. The card now says that starting takes several minutes, and has Refresh, Add model and Remove model.

## BLACKICE 2.40.177 - Run a model on a Google Colab GPU

- **Long runs**: The local history limit that ended long runs for good is gone. Older history moves to a file beside the conversation, and runs that already hit the limit can be resumed.
- **Stuck tool calls warn instead of ending the run**: Repeated tool failures and malformed calls now send the model a warning and the run continues.
- **Summary point in chat**: Chat shows a "Summarize at" menu with presets, the default preselected, and the size of the last summary.
- **Long chats**: A "Long" or "Very long" tag appears beside the chat name.
- **Smaller tab results**: Closing a tab no longer repeats a long list of every open tab into the conversation.
- **Finished pages close**: A page that inspection opens is closed once fully read, unless it holds a form to fill in. Search result pages no longer pile up.
- **Remote GPU in the model picker**: It is its own group, listed even when stopped. Picking it never starts the GPU by itself.
- **Passkey window**: Pages can no longer open the "choose a passkey" window just by loading. Signing in with a passkey yourself still works.
- **Listed on OpenRouter**: BLACKICE now identifies itself publicly, by its repository address, so OpenRouter can list it as an app. Vercel AI Gateway gets the same, and other APIs see BLACKICE in the User-Agent.
- **Remote GPU choices**: Defaults to an uncensored build of Qwen4 35B at 6-bit with 272k context on an A100; a 4-bit L4 choice and the original are also listed. Pick another GPU or model beside Start, with tested speeds, compatibility and the hours your units buy.
- **Remote GPU**: Config → Models → Local models can start a Colab GPU, run a GGUF model on it and add it to Chat. You choose the GPU and see its VRAM; you can stop it, give it a time to stop, or have it stop when idle or when BLACKICE closes. A paid Google AI plan includes compute units. See [REMOTE-GPU.md](REMOTE-GPU.md).

## BLACKICE 2.40.176 - Read pages that keep changing underneath

- **Page reads by address**: Reading or snapshotting a tab by its URL no longer fails just because the page loaded an embedded frame or rewrote its history without changing address. BLACKICE takes the observation once more. Reads that name a specific document are still held to it.

## BLACKICE 2.40.175 - Keep the part of a tool call that worked

- **Partly applied calls**: A tool call that did some of its work no longer counts toward the repeated-failure limit that ends a turn. This covers batches where earlier steps succeeded, and Goal progress reports, which now save the report when only its item list is rejected.

## BLACKICE 2.40.174 - Tools work across model APIs

- **Endpoints that reject tool definitions**: Some model APIs refuse `oneOf`, `anyOf`, `allOf` or `not`. When an API provider rejects a request that uses them, BLACKICE retries once with the alternatives merged into one set of fields, and keeps using that form for the model until restart. On OpenRouter this also happens on a 502–504 error, because a rejecting upstream can hide behind another's outage. Other endpoints still receive the full definitions, and BLACKICE validates every call against them. This replaces the Muse-only adjustment in 2.40.173.
- **Saved tool results**: Two tasks saving the same large result at once no longer leave one of them unable to archive it.

## BLACKICE 2.40.173 - Muse Ember can use Google's endpoint

- **Muse Ember tools**: Google's OpenRouter endpoint for Meta's Muse models rejected every request that carried BLACKICE's tools, so only Meta's own endpoint could answer. Tool schemas are now sent to these models in a form both accept.
- **Free-model retries**: A momentary rejection is now retried for up to about two minutes before the turn ends.

## BLACKICE 2.40.172 - A restored backup never starts a Goal

- **Restore**: The record that continues a Goal after a restart is no longer carried in profile backups, so restoring a backup leaves that Goal interrupted.

## BLACKICE 2.40.171 - Goals carry on after a restart

- **Restart**: Quitting or restarting BLACKICE during a Goal turn now continues that Goal at the next start. Paused, stopped, blocked and already-interrupted Goals stay as they were, and a Goal cut off by a crash still waits for you.
- **Claude Code plan limits**: A spent plan limit is now a rate limit, so the Goal waits until the reset (up to 15 minutes at a time) instead of retrying as an outage.

## BLACKICE 2.40.170 - Goal turns keep working, and free models ride out hiccups

- **Fewer Goal turns**: An automatic Goal turn now recovers from one refused browser step after productive work, and does work its reply had postponed to a later turn.
- **Goals with a turn limit**: Setting a turn limit no longer switches off continuing within a turn.
- **Usage-limit notices**: An Antigravity usage-limit notice is now a rate limit, so the Goal waits (up to 15 minutes at a time) instead of starting a new turn every few seconds.
- **Idle turns**: Repeated turns that call no tools are spaced further apart. When such a turn only asks you for something, the Goal waits 15 minutes; your reply continues it at once.
- **OpenRouter free models**: A momentary rate limit or gateway error is retried up to three times within the turn. Daily-quota rejections and waits over 30 seconds are not retried.
- **Cut emoji**: Requests to API providers are sent as well-formed text even when a shortened result split an emoji.
- **Task state saves**: A save that Windows briefly blocks is retried instead of failing.
- **Profile backup**: The Windows account check no longer picks up another program named `whoami` from PATH.

## BLACKICE 2.40.169 - Claude Code account, keep-awake, Goal notifications, and a quit that finishes

- **Claude Code account**: Use a signed-in Claude Code installation as a model provider under Config, with BLACKICE tools. Sign in with `claude auth login`. Image attachments are not supported.
- **Keep-awake**: BLACKICE asks Windows not to sleep while a task or enabled Goal is pending. The display can still turn off.
- **Goal notifications**: A notification reports a Goal that completed, blocked, was interrupted or reached its stop time while the window was not focused.
- **Quit timeout**: Closing no longer rewrites failed or cancelled chats or reloads the chat list during each save, which could run past the quit limit and force BLACKICE closed. A slow teardown step no longer holds up later ones and is named in diagnostics.

## BLACKICE 2.40.168 - Clearer upstream abort diagnostics, non-fatal optional early compaction, and calm Goal retry UX

- **Upstream abort error clarity & non-fatal early compaction (`lib/providers.mjs`)**: Updated `providerFailure()` so upstream `"The operation was aborted"` errors include their HTTP status and upstream provider context when available and clarify that the upstream model server aborted the request early (transient) instead of falsely stating `"The provider is unavailable. Try again later or choose another model."`. Expanded `ensureContext()` soft compaction deferral (`SOFT_COMPACTION_DEFERRABLE_CODES`) so transient provider/summary errors (`PROVIDER_SERVICE`, `PROVIDER_RATE_LIMIT`, `PROVIDER_TIMEOUT`, `PROVIDER_IDLE_TIMEOUT`, `PROVIDER_NETWORK`, `PROVIDER_PROTOCOL`, `PROVIDER_HTTP`, `PROVIDER_UNAVAILABLE`, `PROVIDER_ERROR`) during optional pre-emptive compaction defer and continue with unchanged history while the request still fits within `inputBudgetTokens`, rather than aborting active Goal runs mid-task.
- **Calm Goal auto-retry timeline presentation (`public/next/chat/render.mjs`, `public/next/chat/chat.mjs`, `public/next/chat.css`)**: Passed conversation `goal` state into `paintHistory()` and rendered transient provider interruptions that Goal Mode already automatically continued (or is waiting to retry) as a collapsible `.next-chat-retry-note` disclosure instead of a fatal `Error` alert banner and misleading `"Send a follow-up"` prompt, while retaining full error alerts for blocked Goals and non-transient failures.

## BLACKICE 2.40.167 - Per-employer application cap and fresh-employer Job Search discovery

- **Host-enforced 3-application per-employer cap**: Added `summarizeEmployerHistory()`, `normalizeEmployerKey()`, and `objectiveMentionsEmployer()` in `lib/jobsearch-batch-triage.mjs` (counting distinct confirmed/submitted applications per normalized employer across both supported ATS URLs and custom career-site URLs, ignoring generic shared portal subdomains). `triageJobSearchCandidates()` now flags `hold_employer_cap`, `checkGoalApplicationHistory()` (`relay_goal application_history`) surfaces `employerAtCap` and `saturatedEmployers` before opening postings, and `checkGoalApplicationSubmission()` (`lib/goal-application-history.mjs`, wired via `lib/browser.mjs` & `lib/engine.mjs`) rejects a 4th+ submission to the same employer with `GOAL_EMPLOYER_APPLICATION_LIMIT` unless the Goal objective explicitly targets that company.
- **Employer-diverse discovery ordering (`lib/skill-library/job-search.md`, `lib/conversation-goals.mjs`)**: Reordered Job Search discovery so agents compute saturated employers (`count >= 3`) from history first, discover new employers via filtered multi-employer aggregators (HiringCafe UI filters), rotated ATS search queries (excluding saturated companies), and specialist remote boards before running `run_js` ATS JSON fetches, stop scanning hardcoded memorized lists of recurring VC/tech startups (`gitlab`, `mercury`, `affirm`, `databricks`, `reddit`, etc.), filter HTML-stripped travel/in-office/location disqualifiers before opening tabs, and cap batches at 1–2 roles per employer.

## BLACKICE 2.40.166 - Large conversation archive scaling, single-batch Restore/Trash, and permanent disk cleanup

- **Non-freezing large-catalog batch selection**: Fixed frontend hangs and quadratic DOM/validation storms on 1,000+ conversations by adding single-pass `selectionActionSupport()` in `public/next/chat/model.mjs` (replacing redundant full-map `resolveConversationSelection()` passes on every `drawManagement()` redraw), caching unchanged row folder badges and reusing row DOM nodes across `selecting` mode toggles in `public/next/chat/render.mjs`, and optimizing `ConversationArchive.list()` / `latestByRoot()` in `lib/conversations.mjs` with linear timestamp caching and early bucket filtering.
- **Single-batch Restore and Move to Trash (`POST /api/conversations/bulk-state`)**: Replaced sequential per-conversation `POST /api/conversations/:id/(delete|restore)` loops in `public/next/chat/chat.mjs` (which triggered N `4 MB` `conversation-state.json` rewrites, N SSE catalog reloads, and repeated full-catalog JSON responses) with atomic `ConversationArchive.bulkChangeState()` / `POST /api/conversations/bulk-state` batch commits.
- **Permanent conversation deletion & Empty Trash (`POST /api/conversations/bulk-purge`)**: Added `ConversationArchive.purgeSelected()` and `emptyTrash()` in `lib/conversations.mjs` (exposed via `#next-chat-empty-trash`, `#next-chat-bulk-purge`, row `Delete permanently` in Trash, and `#next-chat-select-older-7` / `#next-chat-select-older-30` quick-select filters in Archive & Trash) to safely remove retired turn `.json` files from disk, evict settled runs (`WorkflowEngine.evictRuns()`), invalidate goal timers, prune orphaned folder assignments (`ConversationFolders.removeAssignments()`), and shrink `conversation-state.json` while keeping disk failures partial-safe.

## BLACKICE 2.40.165 - Higher-quality browser discovery, temporary tab cleanup, Ashby submit handling, and Job Search discovery updates

- **Discovery-friendly page inspection & temporary tab release**: Updated `recordInventory()` and `inspectBrowserPage()` (`lib/browser-page-inspection.mjs`) so dense directory/aggregator pages (such as HiringCafe and job boards) emit priority filter/pagination controls, `listing`, `text`, and `destination` rows before repetitive per-card action buttons crowd out the `48 KB` payload budget, treat search/filter directory fields separately from stateful interactive forms (`isSearchOrListingFilterField`), omit redundant repeated card buttons on `temporary: true` discovery reads, and avoid keeping `temporary: true` tabs alive solely for `structureLimited`, preventing `BROWSER_LIVE_LIMIT` (`32`-tab) exhaustion.
- **Unowned SPA form submission**: Fixed `executeBrowserForm()` (`lib/browser-form-execution.mjs`) returning `FORM_SUBMIT_TARGET` when submitting `fields: []` against React/Ashby `<button type="submit">` controls inside an interactive form frame lacking a parent `<form>` owner.
- **Job Search skill discovery updates**: Updated `lib/skill-library/job-search.md` to pair source-side non-title filters (functional departments, no-travel, US/remote, posting recency) with real rendered/API pagination rather than guessing `&start=` query parameters, sweep Greenhouse/Ashby/Lever public JSON APIs in `run_js` before opening browser tabs, rotate search-engine ATS discovery queries to find new employers instead of repeating exhausted company boards, track swept sources separately from `applicationHistoryFile`, and write canonical ledger timestamps (`new Date().toISOString()`) followed by same-turn `relay_goal progress`.

## BLACKICE 2.40.164 - Resilient Goal retries on provider failures and Job Search scope guardrails

- **Repeated Goal retries on provider failures**: Fixed `ConversationGoals` stopping autonomous Goals into `blocked` after 3 identical failures (`repeatedFailures >= 3` in `lib/conversation-goals.mjs`). Retryable provider/runtime failures (`PROVIDER_SERVICE`, `PROVIDER_RATE_LIMIT`, `PROVIDER_NETWORK`, `PROVIDER_TIMEOUT`, `PROVIDER_IDLE_TIMEOUT`, `PROVIDER_UNAVAILABLE`, `PROVIDER_PROTOCOL`, `PROVIDER_HTTP`, `PROVIDER_ERROR`, `CODEX_*`, `ACCOUNT_ACP_*`, and socket errors) now keep the Goal in `waiting` and retry repeatedly using capped exponential backoff (`30s -> 60s -> 120s -> 240s -> 300s`, respecting `Retry-After` on rate limits), while non-retryable config/auth failures still preserve the 3-failure stop.
- **Dispatch capacity, restart recovery, and completion reset**: Fixed `ConversationGoals.dispatch()` checking `EXECUTION_CAPACITY` instead of `RUN_CAPACITY` (so full run slots retry instead of blocking), retried transient `PROVIDER_UNAVAILABLE`/`CODEX_DISCONNECTED`/`PROFILE_MAINTENANCE` dispatch errors, preserved cleanly settled `waiting` retry Goals across app restarts instead of marking them `interrupted`, and cleared `repeatedFailures`/`failureKey` upon Goal completion.
- **Job Search skill scope & autofilled resume guardrails**: Updated `lib/skill-library/job-search.md` to explicitly exclude software/engineering-management, forward-deployed/data/analytics/DevOps/security engineering, data science/ML, product/UX design, licensed legal counsel/paralegal, and CPA/audit mismatches, prevent treating prior off-criteria history entries as precedent, and verify autofilled resume filenames before skipping upload.

## BLACKICE 2.40.163 - Power-user stability, multiline streaming, code ergonomics, and browser controls

- **Non-fatal rejection isolation & desktop resilience**: Isolated `unhandledRejection` logging in `desktop/main.mjs` (`crashLog` + `diagnostics`) instead of terminating the desktop app on stray background rejections, guarded invalid `forceEffects` handling in `desktop/restart.mjs`, prevented parking `BaseWindow` leaks and null `tab.window` / destroyed `WebContents` crashes in `desktop/browser-surface.mjs` and `desktop/browser-driver.mjs`, and preserved open browser tabs when disk metadata persistence returns `BROWSER_SAVE_FAILED`.
- **Full multiline live streaming & code-block ergonomics**: Updated Chat live streaming (`public/next/chat/chat.mjs`) to display a scrolling `2,000`-character multiline `.next-chat-live-stream` tail instead of clamping to `140` chars on line 1, added Markdown `>` blockquote rendering (`public/editor-model.mjs`), added one-click code-block copy headers (`bindChatCodeBlocks` in `public/next/chat/svg-previews.mjs`), and surfaced turn duration, reported token counts, response **Copy**, and **Reuse prompt** controls (`public/next/chat/render.mjs`).
- **Workspace power-user controls & SSE recovery**: Added a `Ctrl+K` / `Cmd+K` command palette and failed-workspace **Retry** button (`public/next/app.mjs`), inline Chat working-folder (`cwd`) switching (`#next-chat-cwd`), in-conversation message search (`Ctrl+F` / `#next-chat-find-bar`), automatic SSE reconnect state reconciliation (`connection.reconnected` in `public/next/core/events.mjs`), contained-tab Chrome DevTools toggle (`devtools` surface action), and local **Clear site data** (`POST /api/browser/clear-data` -> `session.clearStorageData()` / `clearCache()`).
- **UI race & persistence fixes**: Deduplicated identical `ConversationArchive.capture()` disk rewrites via SHA-256 (`lib/conversations.mjs`), scoped Browser keyboard shortcuts safely outside inputs and dialogs, cleared stale Runtime editor state on failed skill fetches, cleared stuck Tasks `mutationError`/`inert` flags on navigation/refresh, and added unit regression coverage in `tests/power-user-stability.test.mjs`.

## BLACKICE 2.40.162 - Complex SPA browser overhaul, AX tree snapshots, semantic locators, Set-of-Marks, and HiringCafe/LinkedIn fixes

- **Live viewport recovery (`0x0` fix)**: Extended Chromium `RenderWidget` recovery (`ensureLiveViewport` in `desktop/browser-driver.mjs`) and native `setBounds` preservation (`adoptHomeHost` / `hide` in `desktop/browser-surface.mjs`) to all live browser tabs, eliminating `viewport: { width: 0, height: 0 }` and `BROWSER_CAPTURE_GEOMETRY_UNAVAILABLE` failures on background/newly opened tabs.
- **`sr-only` / `1×1` custom checkable inputs & release headroom**: Added `browserVisuallyHiddenCheckable` in `desktop/browser-checkable-label.mjs` so Tailwind/React `1×1` and CSS-clipped checkboxes/radios bind cleanly to their visible `<label>` surfaces instead of triggering `BROWSER_TARGET_COVERED`, and raised `releaseNativeInput` headroom from `1500ms` to `5000ms` to prevent false `BROWSER_INPUT_RELEASE_UNCONFIRMED` aborts on heavy React click handlers.
- **CDP Accessibility Tree, Shadow-DOM portals, & rich-text composer detection**: Added `view: "ax"` (`Accessibility.getFullAXTree` in `desktop/browser-ax-tree.mjs`), `scope: "all" | "viewport" | "dialog" | "main"`, open Shadow-DOM region traversal, `<main>`/editor prioritization, `60,000`-node filtered `query` budget, and nested `[data-placeholder]`/`[aria-placeholder]` extraction (`desktop/browser-field-context.mjs`) for rich-text composers on SPAs like LinkedIn.
- **Playwright-style semantic `locator` & Set-of-Marks (`marks: true` / `mark: N`)**: Added structured live `locator: { role, name, text, label, placeholder, within, exact, nth }` targeting (`desktop/browser-locators.mjs`) across `snapshot`, `click`, `hover`, `fill`, `select`, and `scroll`, plus `screenshot(marks: true)` numbered overlays consumable via `click`/`hover` `mark: N` without manual coordinate math.
- **Form control rebinding, option feedback, & viewport-scoped scroll/text**: Fixed `FORM_TARGET_CHANGED` when live DOM controls update labels/context or dropzones swap `<input type="file">` after verified upload (`lib/browser-form-execution.mjs`), added unique `domName` radio-group rebinding and actionable `availableOptions` / trimmed option matching on `FORM_OPTION_UNAVAILABLE`, and scoped `snapshot` text & nested `smoothPageScroll` fallthrough to the visible viewport (`desktop/browser-driver.mjs`).

## BLACKICE 2.40.161 - Compaction reasoning headroom, 160k default trigger, and transient service error classification

- Allocate thinking headroom (`12,288` tokens / `3x` summary budget, bounded by `responseCeiling`) for compaction and condense calls when elevated reasoning effort (`medium`–`ultra`) is active, eliminating `4096`-token `length` truncation retries during checkpoints.
- Raise `DEFAULT_MODEL_AUTO_COMPACT_MAX_TOKENS` from `128,000` to `160,000` so sessions with large (~63k+) goal/skill/tool prompts keep ~70k+ tokens of working headroom between compactions while staying well under ~200k upstream moderation limits.
- Classify streamed and non-5xx `"temporarily unavailable"` / upstream service outage messages (such as content safety screening outages) as `PROVIDER_SERVICE` with actionable recovery guidance.

## BLACKICE 2.40.160 - Public release with model context efficiency, screenshot pruning, and browser payload compaction

This release eliminates extreme token bloat and step latency in long agent loops (especially on large-window models such as Muse Ember):

- Cap default model auto-compaction trigger at `128,000` tokens in `contextSnapshot()` when no explicit `compactAtTokens` override is configured, preventing 1M-window models from accumulating 300k–943k+ input tokens per turn before compacting.
- Prune historical tool-returned screenshots (`"Images returned by the preceding tool calls:"`) from provider request payloads via `pruneHistoricalToolImages()`, keeping only the latest screenshot while preserving stored conversation history and user-attached images across compatible, OpenAI, and Anthropic protocols.
- Compact oversized browser DOM mutation/navigation snapshots (`forms`, `semanticRecords`, `validation`, `observation`), tab ownership receipts (`inheritedEffects`), and `relay_batch` tool outputs in `TaskExternalContextStore`, including `relay_page` payloads.

## BLACKICE 2.40.159 - Public release with Antigravity recovery, Goal continuation, and availability fixes

- Includes all changes from 2.40.156–2.40.158 and qualifies the `2.40.159` Windows public release candidate:
  - Google Antigravity integration (`google-account` model picker, reasoning tiers, ACP `/compact`), optional in-session Goal continuation across native accounts and standard Codex runs, deterministic non-browser tool error recovery, `noProgressTurns` backoff, and slimmer Goal prompts (`2.40.156`).
  - Automatic in-session recovery and clearer error diagnostics when Antigravity CLI (`agy acp`) terminates an `end_turn` early after built-in tool permission rejection or pre-tool commentary (`2.40.157`).
  - `RemoteAvailabilityResponder` v8 returning HTTP `503` with `Retry-After: 3` during `starting`/`closing` transitions and clearer offline `401` diagnostics instead of triggering `"Unauthorized: rejected by transport"` on restarts (`2.40.157`–`2.40.158`).

## BLACKICE 2.40.158 - Bump RemoteAvailabilityResponder version to deploy v8 responder across restarts

- Bumped `REMOTE_AVAILABILITY_VERSION` to `8` in `lib/remote-availability.mjs` so `RemoteAvailabilityHost` automatically replaces older detached v7 availability listener processes on restart with the `v8` responder (`503 Retry-After: 3` during `starting`/`closing` and updated offline `401` diagnostics).

## BLACKICE 2.40.157 - Recover Antigravity empty end_turn tool aborts and offline MCP unavailability errors

- Fixed `"Google Antigravity ended without a complete answer (end_turn)."` observed on Claude Sonnet 5.5 and Gemini 4 Hydrogen: when Antigravity CLI (`agy acp`) terminates a turn early with `stopReason: 'end_turn'` and no final text after a built-in Antigravity tool permission is rejected (`reject_once`) or after owned BLACKICE MCP tools run with only pre-tool commentary, `runGoogleAgent` now automatically recovers in-session via shared `emptyAcpTurnRecoveryPrompt` in `lib/account-acp-protocol.mjs`, strengthened `antigravityToolInstructions`, and replaces cryptic `(end_turn)` failures with clear diagnostic errors via `formatAcpIncompleteError` across `lib/google-account-chat.mjs` and `lib/minimax-account.mjs`.
- Fixed `RemoteAvailabilityResponder` in `lib/remote-availability.mjs` returning `401 Unauthorized` (`"The existing BLACKICE access token is unavailable or expired..."`) during transitional `starting` and `closing` states (causing MCP clients to surface `"Unauthorized: rejected by transport"` across restarts); unauthenticated/unrecognized requests during `starting` or `closing` now return HTTP `503` with `Retry-After: 3` and the lifecycle state message, while offline `closed`/`unreachable` `401` challenges clearly report the host state and distinguish missing vs expired credentials.
- Added unit tests across `tests/account-acp-protocol.test.mjs`, `tests/google-account.test.mjs`, and `tests/remote-availability.test.mjs`, and verified live in-session recovery with `claude-sonnet-5-5-low` and `gemini-4-hydrogen-low`.

## BLACKICE 2.40.156 - Native optional Goal continuations, reduced per-turn token bloat, and Antigravity integration

- Enabled optional in-session `goalThreadContinuation` across native accounts (`google-account` / Antigravity and `minimax-account`) via shared `resolveAccountFinalReview` in `lib/account-acp-protocol.mjs` and across standard `codex` runs in `lib/engine.mjs`, so active Goal turns continue work inside one live session instead of stopping early and re-dispatching new turns.
- Added deterministic non-browser tool error recovery in `lib/goal-thread-continuation.mjs` (preventing command/read failures from aborting live sessions while still stopping on unverified uncertain external effects), slimmed repeated intra-session continuation prompts, and added `noProgressTurns` exponential backoff in `lib/conversation-goals.mjs`.
- Compressed redundant boilerplate across `ConversationGoals.instructions`, `goalContinuationMessage`, and `goalRecoveryPrompt` and isolated ATS requisition wording behind `applicationHistoryFile` so non-job Goals stay concise and domain-neutral.
- Re-added Google Antigravity (`google-account`) model picker selection, runtime reasoning tiers, ACP `/compact` support, and audited non-Codex context compaction (`summarizeContextText`, `boundCheckpointText`, and settings context-controls).

## BLACKICE 2.40.155 - Unblock large conversation metadata and compact retired Goal caches

- Fixed `"BLACKICE could not start"` / `"Conversation changes could not be saved. Saved chats are preserved."` when `conversation-state.json` exceeded the former 8 MiB ceiling: raised the storage limit in `lib/conversations.mjs` (`MAX_STATE_BYTES`) from 8 MiB to 128 MiB across state reads and writes (`readStates`, `purgeArchivedReceipts`, `changeState`, and `commitFamilyStates`).
- Added `compactRetiredGoal` in `changeState` and `commitFamilyStates` to strip `observedTargetInventory` when archiving or deleting non-active goals, preventing retired conversations from accumulating multi-megabyte observation caches while keeping active goals and saved chat transcripts intact.
- Added a regression test in `tests/conversations.test.mjs` covering metadata above 8 MiB and retirement compaction.

## BLACKICE 2.40.154 - Goal turns no longer invalidate the saved provider session

- Fixed "TASK_CONTRACT_FRESH_SESSION_REQUIRED" appearing randomly in a long-running Goal conversation (observed in "Apply to Jobs": a Goal-dispatched turn saved a provider session whose catalog included the Goal control tool, so the next ordinary user turn always resumed a stale session and failed; Retry/Continue from the completed parent hit the same stale session again). The Goal control tool is now excluded from the execution-contract catalog hash — real tool/signature/planning-contract changes still require a fresh session — and a completed parent's rejected continuation now propagates the fresh-session refresh to follow-ups resumed from that parent.
- Regression tests pin Goal-membership invariance, real-catalog-change rejection, and the existing Retry/Continue/Unit refresh paths.

## BLACKICE 2.40.153 - Oversized context checkpoints no longer abort compaction

- Fixed automatic and manual context compaction failing with "The context checkpoint exceeded its bounded summary budget. Original messages were kept." when the summary model returned a checkpoint larger than the requested budget: an over-budget checkpoint is now deterministically trimmed to fit head-and-tail-first, model-condensed when it still needs more room, and accepted instead of rejecting the whole compaction.
- The existing safeguards are unchanged: a summary that does not actually shrink the conversation, or that cannot fit beside the retained current request, still fails safely with the original messages kept.

## BLACKICE 2.40.152 - Non-GPT context compaction works end to end

- Unknown-capacity API models now compact proactively at a rolling 96,000-token trigger instead of waiting for a provider rejection; recognized models keep their 80%-of-usable-budget trigger. No guessed context ceiling is imposed.
- Missing model limits are filled from the provider's own authenticated catalog, then from a published OpenRouter reference (exact ID or unique bare-ID suffix) and persisted on warm-up, so compaction no longer depends on a fallback for gateways that publish limits.
- Fallback capacities from another catalog are visibly marked and user-editable per model in Settings; editing stores a user-configured value that discovery never overwrites.
- The Chat context panel exposes a working Compress now action (previously unreachable), and manual compaction can establish a synthetic origin for legacy/imported threads that never recorded one. Automatic compaction fires in ensureContext when the trigger is reached; saved transcripts and tool pairs are preserved, completed tools never replay.

## BLACKICE 2.40.151 - Crash-resilient Windows upgrade and desktop restart

- Stage a source-bound upgrade controller and its independent recovery helper outside the BLACKICE installation before requesting shutdown. The bootstrap registers an on-demand elevated controller task without a recurrence or delayed installer rerun.
- Wait for the actual NSIS Setup.exe process with a finite deadline, not its entire descendant process tree. Never interpret installer completion or a matching package version as proof the desktop has restarted.
- Keep a separate, scheduled, one-shot recovery task until a matching installed executable hash, runtime files, saved profile, and authenticated window-mode desktop status are verified. A controller crash cannot consume or replay an uncertain installer action; a verified running desktop is not launched again.
- Preserve existing user profiles and paused Goals. On errors before any installer starts, restore the previous verified executable when possible. Leave failed installation evidence and unsettled transitions observable instead of silently treating them as success.
- Add disposable Windows regression coverage for context-safe recovery, wrong hashes and versions, authenticated desktop readiness, normal upgrade, controller termination during installation, and scheduled bootstrap completion. This change is source-only pending qualification; installed BLACKICE 2.40.150 remains unchanged.

## BLACKICE 2.40.150 - Automatic model-derived context budgeting

- Simplify standard Chat and Runtime context settings: calculate input allowance, answer reserve, headroom, recent-history retention and compaction thresholds automatically from the selected model's supported context capacity. Hide manual token-allocation fields in standard Chat and remove them from new Runtime defaults.
- Do not treat an unknown API model's capacity as an arbitrary 192k-token context window. Leave its capacity explicitly unknown, retain full history, and recover only after an actual context-limit rejection, with one bounded attempt and no replay of completed tools.
- If an endpoint explicitly supplies its numeric context limit in a rejection, retain that reported capacity and recalculate the next request's budget. Otherwise, attempt one guarded saved-history checkpoint and retry only after it meaningfully reduces the request.
- Keep model identity and saved usage separate so switching to an unknown-capacity model never displays the prior model's context ceiling. Preserve existing paused Goals, provider transcripts and historical settings without rewriting prior runs.
- Add regression cases for context recovery, no duplicate tool dispatch, model-derived Chat settings, native long-context variants and automatic Runtime settings. This next-version source change is separate from installed 2.40.149 and its source-bound release qualification.

## BLACKICE 2.40.149 - Stable dynamic-form identities and verified browser recovery

- Expose underlying HTML field identifiers alongside labels in browser snapshots, including labeled inputs. Dynamic forms with repeated "Country", "State", and address labels can now be distinguished without relying on an unstable label or opaque node ref.
- Preserve uniquely identified form-field targets across framework remounts and accessible-name changes. Retry a stale fill once only when both the native adapter and observed result explicitly confirm no input was dispatched; never replay uncertain effects or cross-wire ambiguous fields.
- Report native form-validation errors that persist after text is visibly filled, and require real native submit semantics for form batch submissions rather than accepting any ordinary button.
- Keep automatic rolling-history compaction for unresolved model capacity explicitly identified as an unverified maintenance threshold. The earlier custom-context and auto-compaction controls remain available; the current DeepSeek capacity and the causal impact of repeated compaction remain unverified.
- Add regressions for repeated names, remounts, no-dispatch retries, invalid autocompletes, ordinary buttons, and existing browser/context behavior.

## BLACKICE 2.40.148 - User-controlled context for unknown-capacity API models

- Expose the existing context-window controls directly in Chat when an API provider does not report a verified model context capacity; keep the compact meter-only layout for known-capacity native models.
- Let the user set a per-conversation custom working window on an unverified compatible model, or return to the automatic rolling-history fallback (about 192k estimated tokens). A custom setting governs BLACKICE's estimated budget and compaction timing; it does not claim that the endpoint has verified or can actually accept that capacity.
- Preserve existing conversation context drafts across chat switches and send the selected custom window unchanged on the next ordinary Chat turn. Do not rewrite provider metadata, mutate a running Goal, or trigger an immediate compression just by editing a future context preference.
- Cover the actual Chat submit path, fallback restoration, per-chat draft persistence, and known-model UI regressions.

## BLACKICE 2.40.147 - Explain and recover compatible-model summary failures

- Fix context compression against reasoning models whose provider does not supply an output maximum: a bounded retry increases the finite summary-generation allowance only after a confirmed length stop. Summary text limits, verified model limits, configured output limits, normal conversation output policy and the original transcript remain intact.
- Classify the exact failed summary part and distinguish provider truncation, unexpected tool calls, and empty final text. Report bounded generation attempts and observed output/reasoning usage without leaking the transcript or assuming provider metadata.
- Show the stored failure reason directly beside the Chat composer, including on touch devices, instead of hiding it in a hover tooltip. Keep the stopped user Goal paused and do not replay completed application actions.

## BLACKICE 2.40.146 - Rolling context compaction for compatible providers

- Fix long DeepSeek/compatible provider Goal runs: when the exact hosted model capacity is unresolved, automatic compaction now uses a bounded rolling-history maintenance trigger instead of an infinite trigger that could never fire. The provider window remains unknown; the maintenance threshold is not advertised as a verified provider context limit.
- Keep the full saved transcript and tool receipts, preserve paired tool calls/results across checkpoints, and never replay a completed tool action solely because a context checkpoint occurred. Respect explicit user compaction settings and the automatic-compaction off switch.
- Preserve strict protocol completion checks: a response lacking its finish reason must not dispatch tool calls or be treated as success. Report missing completion explicitly with context-pressure diagnostics rather than suggesting the API credentials or model are unavailable.
- Add a real compatible-provider regression that carries a long saved history through automatic compaction without re-executing the observed tool. Full source and installed-binary qualification remains required for this release.

## BLACKICE 2.40.145 - Job-search Goal progress and ATS recovery

- Correct misleading application-history recovery: unsupported ATS URLs are explicitly identified as unrecognized, not a prior submission or proof that checking the same unchanged URL again will help. Keep confirmed and uncertain prior submissions protected.
- When the Goal has an application-history file bound, do not credit redundant filesystem searches for that file as useful Goal progress; preserve scan receipts without prompting another pointless continuation.
- Tell continuing job-search turns to reuse the bound history, already-read skills and the verified resume, and to release only safely finished task-owned browser pages before the 32-live-page ceiling blocks new applications.
- Add targeted regressions for unsupported ATS identity and bound-history cursor churn. Full Windows source, native-browser and installer qualification is required for this new version before publication.

## BLACKICE 2.40.144 - Conservative job-search occupational triage

- Keep high-throughput result batching, but avoid opening obvious specialist engineering roles that fundamentally require hands-on occupations the applicant explicitly does not practice.
- Never exclude ordinary stretch roles for unmet years, seniority, education, certifications, tools, resume omissions, or combinations of those gaps. Technical-sounding titles alone are not a veto; uncertain roles stay eligible.
- Add a focused source regression and run an isolated 12-scenario synthetic Chat-mode evaluation before publication.

## BLACKICE 2.40.143 - Windows installer recovery

- Reject malformed drive-relative installation destinations before removing an existing application. Use native Windows paths for NSIS `/D=` arguments and verify the installed executable, package and uninstaller.
- Use installation-scoped process detection for install and uninstall, retire detached helpers after normal desktop shutdown, and keep unrelated installations untouched.
- Preserve verified application files and Windows registration in a separate rollback snapshot for controlled upgrades. Recover from completed failed installer runs without requiring the old installer to execute again.
- Retain the 2.40.142 evidence: its normal Windows upgrade failed and it remains unpublished.
## BLACKICE 2.40.142 - Complete credential shutdown without losing admitted background cancellation (qualification candidate)

- Preserve the 2.40.141 canonical Windows full-suite failed receipt: a browser-credentials HTTP test failed on server shutdown after an admitted background mirror reconciliation attempted a credential read while the vault was closing. Its standalone test passed; the failure was timing-dependent and is not excused or inherited as a passing receipt.
- Test the exact failure deterministically: hold real credential mirror reconciliation until the server reaches the file-mutation drain during shutdown. Verify the original 2.40.141 source fails with CREDENTIAL_CLOSED, then confirm the corrected source completes shutdown cleanly.
- Treat the vault as optional credential convenience, not an agent authorization gate. Ordinary browser controls and authorized sign-in workflows remain available if saved credentials or protected storage are missing. The agent instructions and local Passwords UI now say so explicitly.
- Move automatic browser-copy reconciliation into a separate, non-critical queue. A CREDENTIAL_CLOSED caused by shutdown is expected cancellation; other background queue failures stay visible as sanitized mirror status and diagnostics instead of failing BLACKICE's core shutdown. User-initiated credential operations retain their own error results.
- Keep the saved-login panel usable when optional browser-copy status or destination discovery fails. A queue failure must not hide otherwise available encrypted saved entries, and the temporary CSV cleanup path remains intact. No credential file, key or user profile is changed to conceal the original failure.
- Preserve the source-locked production dependency handoff from 2.40.141 and all previous Goal, batching, browser recovery, and native-runtime changes. The full source suite, actual NSIS installer, and independent Windows installation/runtime verification must be repeated for this new version. The prior version remains unqualified.
## BLACKICE 2.40.141 - Preserve exact production dependency comparison on clean Windows (qualification candidate)

- Preserve the 2.40.140 clean-Windows failed installer receipt. NSIS installed, registered and uninstalled correctly, and all four native-browser fixtures passed; the installed-file integrity stage failed because its clean source checkout lacked the locked production node_modules input used by a strict byte-for-byte verifier.
- During the separate GitHub-hosted native-browser fixture job, stage only locked production dependencies from npm ci into a source-commit/lockfile-bound, SHA-256 inventoried file reference. The installer verifier's dependent job downloads and restores that small artifact into its fresh source checkout, rejecting unexpected files, changed bytes, wrong commits and lockfiles. It never runs npm or builds anything.
- Retain the unchanged installed-file verification function: each packaged production dependency is still compared to its original exact source bytes, including package metadata normalization. An isolated clean-checkout reproduction successfully verified all 1,110 packaged application files after restoring the 162 production reference files, while the same checkout without the reference failed as reported by the hosted runner.
- Keep all other 2.40.140 batching, Goal, guarded browser, and profile preservation fixes. This new version requires a wholly new source test receipt, installer artifact fingerprint and independent Windows qualification. No prior source/installer receipt qualifies this release.
## BLACKICE 2.40.140 - Separate native fixture verifier from installer validation (qualification candidate)

- Preserve the exact 2.40.139 full-suite failure evidence, which caught dependency installation inside the dedicated installer verifier. Do not count the 2.40.139 suite as passing.
- Move opt-in native Chromium QA into its own reusable GitHub-hosted Windows workflow. That job checks out the exact caller source commit, installs locked fixture dependencies with read-only source permissions, runs the four native tests, requires all pass with zero skips, and retains its TAP result.
- The dedicated Windows NSIS verifier now depends on the successful native fixture job but never runs npm install/build or substitutes a new installer. It continues to fetch the exact draft asset IDs with pinned hashes and exercises real NSIS installation, shortcuts, runtime integrity, and uninstallation.
- All earlier guarded-close, continuation test-capacity, batch catalog, profile-backup, and diagnostics fixes are retained.
- Full build-bound source-suite receipt, fresh clean Windows installer verification, and normal-profile-safe installed-version/runtime checks remain mandatory. This candidate is not installed, public, or release-qualified.
## BLACKICE 2.40.139 - Canonical fixture and native browser qualification (qualification candidate)

- The 2.40.138 complete canonical Windows source run finished with 12,811 passing tests, nine failing tests and one unapproved opt-in skip. Preserve that failed receipt; it does not qualify this candidate.
- Correct test expectations for the guarded-close transport and the newly attached relay_batch tool. Restore the deadline-clock method on the narrow instruction-audit fixture.
- Give local Compatible-provider continuation fixtures enough simulated context to avoid mistaking an automatic context-compaction request for a scripted model action. This changes test capacity, not BLACKICE's production context policy or effect guards.
- An isolated real Chromium rendered-navigation fixture passed locally, as did three native Chromium stress tests. Its opt-in skip is allowed only with the exact disclosed reason and is mandatory on disposable Windows during release verification, where all four native fixtures must actually execute with zero skips.
- Source, installer-extracted module identity, full canonical source tests, disposable installed-runtime integrity, normal-profile backup and restore, and post-install version verification are required independently for this exact candidate. No prior version's receipt is inherited. This is not a verified or published release.

## BLACKICE 2.40.138 - Guarded-close integration and complete-source test capacity (qualification candidate)

- Correct the direct BLACKICE browser-action transport to accept an authorized document-bound tab close when both current page identity fields are present; incomplete pairs remain denied before dispatch. The underlying contained browser still refuses stale, pinned or uncertain targets. Align the published help text and reviewed connector catalog tests with this intentional behavior.
- Increase the **test harness's finite per-file timeout** to accommodate the 255-case contained-browser driver file. This does not alter BLACKICE Goal deadlines or real user action time limits.
- The preceding 2.40.137 source suite failed its old 120-second per-file cap and detected two stale direct-catalog contract assertions. The failed suite and tested 2.40.137 installer are preserved, not silently reclassified.
- This distinct version must receive new strict source, installer, simulated end-to-end and isolated Windows installation evidence before public release.

## BLACKICE 2.40.137 - Reproducible source-bound Windows qualification candidate

- Prepared from a fresh worktree with Git's LF checkout policy explicitly honored. The previous 2.40.136 candidate was source-integrated but its Windows working tree contained 20 extra CRLF bytes in 11 LF-enforced tracked files, including one executable runtime module; this prevented a strict Git byte-provenance receipt.
- The 2.40.137 build must bind its source inventory, installer-extracted payload, and complete Windows source suite to one exact Git commit and fingerprint. Preserve earlier 2.40.136 installer and simulated acceptance evidence for comparison; do not reuse that evidence as release qualification for 2.40.137.
- The actual Windows installer and its runtime/tool integration require independent verification, and any install/uninstall validation must run on a disposable Windows VM. Do not install over the user's normal profile.
- The prior successful fictional ATS Goal made two distinct local submissions; real `relay_batch` adoption and throughput remain unproven. Public release remains blocked pending complete source, installer, profile and installed-integrity evidence.

## BLACKICE 2.40.136 - Integrated Goal, batching and guarded QA lifecycle (qualification candidate)

- The counted Goal, distinct URL work-item accounting, inspected-page handling and `relay_batch` tool registration are bound to this single packaged application fingerprint.
- The native desktop acceptance workflow uses a disposable QA profile, an external crash watchdog and independently verified restoration of the installed normal desktop. A successful fictional two-submission Goal was observed on the prior 2.40.135 candidate, with no external employer applications.
- Read-only Goal status resilience, detached normal-app restoration, native process/window safeguards and completed-controller watchdog cleanup received dedicated regression tests.
- Known remaining throughput concern: the successful QA run had `relay_batch` attached but did not call it; completion took 306 seconds. End-to-end execution is demonstrated but batching optimization is unproven.
- This unsigned candidate must not be installed or published without build-bound 2.40.136 acceptance evidence, installed-integrity, backup/restore and diagnostics-redaction release gates.

## BLACKICE 2.40.135 - Unique URL Goal recovery and safer short batches (qualification candidate)

- An agent may report a previously unrecorded, unique public job URL using its exact URL without guessing a stable key. The host derives an identity and preserves stricter handling for duplicate URLs and explicit owner-enumerated targets.
- Counted Goals recognize qualifying roles specified with location or website qualifiers and retain independent completed results even when the initial progress checkpoint was missing.
- Complex Goal progress reports are kept separate from operational batches to reduce malformed nested tool arguments. The model may still fail to produce valid JSON; the host rejects malformed batches before dispatch.
- Local validation candidate only. Production upgrade and public release require verified end-to-end execution and release gates.

## BLACKICE 2.40.134 - Proactive batch execution and counted Goal completion (qualification candidate)

- The general-purpose batch tool is attached to ordinary Chat and Goal agents. It can execute predetermined operations together, bind earlier observed results to later inputs, and stop on an uncertain or failed effect rather than blindly replaying it.
- A bounded JSON-encoded step array from a tool provider is normalized and then checked against the same full batch schema. Malformed or non-array text is rejected before any child action.
- Goals recognize explicit numerical multi-target objectives and do not accept completion until the requested number of distinct results has been recorded. Recorded work remains a claim; external effects still require verification.
- Browser capacity recovery protects active forms while permitting suspended untouched inspection pages. This candidate remains subject to end-to-end qualification before any public release.

## BLACKICE 2.40.133 - Read and finish application forms

- Page inspection waits briefly when a site says it is still fetching a form or listing. It returns the controls as soon as they appear and identifies a persistent loading screen when the wait expires.

- Inspections show the supported answer types and nearby question labels for eligible controls. A checkbox answer aimed at a standalone choice button returns the current click target and preserves the verified fields.

- Page text keeps its reading order when a choice gains focus. Labeled button groups show observed state information for each choice. Editable comboboxes distinguish typed text from a verified option selection.
- A prepared form can submit with its observed submit control and an empty field list.

## BLACKICE 2.40.132 - Page-level browser work in Chat and Goals

- Inspect a results page in one call to see its listings, destinations, form controls and coverage. Send a set of answers together to fill an observed form. BLACKICE checks the current controls locally between inputs and reports where it stopped if the page changes. A caller can include the final submit control when the user has requested submission.

- When a browser action stops because its tab or page observation is stale, an automatic Goal can locate its original tab and inspect the current page in the same turn. A compact list of tabs in the task’s browser session can surface a target beyond the first twelve entries.
- A blank search box inside a custom dropdown can remain after an answer has been selected. Goals now keep that search text separate from the saved answer when checking which fields still need work.

## BLACKICE 2.40.131 - Continue job searches after checking a batch

- Automatic Goals can continue on the same turn after checking candidate postings or finding a prior submission. The worker can move on to another opening without spending a separate turn reporting each intermediate step.
- A job-search Goal with a selected application-history file can move past an older active queue entry when that exact requisition was already confirmed.

## BLACKICE 2.40.130 - Application history in job-search Goals

- Goals can check a batch of posting URLs against a selected application-history file before starting forms. The file stays associated with the Goal across restarts.
- Before activating a recognized final application control, BLACKICE checks the exact requisition from that control’s browser frame. A prior confirmation skips the posting. A recorded uncertain attempt prompts the Goal to reconcile it and continue other work.

## BLACKICE 2.40.129 - MiniMax reasoning effort and Goal application progress

- In Chat and workflows, choose Default, Low, Medium, High, Extra high, or Max for MiniMax M4 and M3.1 Flash. BLACKICE applies the selected effort in MiniMax Code before sending each turn.
- New MiniMax M3 chats use the thinking preference from the account. M3 offers On and Off.
- Job-search Goals can continue on the same turn after inspecting an unfinished application, including an embedded form. Each input uses the browser state returned by the preceding operation.
- BLACKICE can enter text in a focused field when the embedded form runs in a separate renderer process.
- Broad job-search Goals can move past a stale assignment when repeated observations show the worker stalled at a different destination.

## BLACKICE 2.40.128 - MiniMax reasoning and account model compatibility

- MiniMax M3 now appears once in the model picker. Choose Off or On in the Reasoning control to use the corresponding MiniMax Code mode. Models that require thinking display On (required). Existing MiniMax conversations keep their model and history.
- BLACKICE supplies MiniMax Code with the tool names its session actually exposes, so it can call an attached tool directly.
- Removed the outgoing Antigravity model provider, including its four Hydrogen entries. Live tests reproduced a model-server capacity delay longer than a minute with no tool activity. Saved conversations and the incoming Antigravity MCP connection remain available.

## BLACKICE 2.40.127 - Desktop crash reports

- Fatal desktop errors now save their message and stack to a local crash report. Renderer and child-process failures record the reason and exit code Electron reported.

- On Windows, a separate observer records when the main desktop process exits unexpectedly. Reports can retain the Windows exit code even when the desktop cannot finish writing its own log.

## BLACKICE 2.40.126 - Resume long-running Goals

- When a Goal resumes after a pause or update, its next model session can continue from a compact history of earlier automatic turns. The handoff keeps user directions and recent work, and the full transcript remains available for exact receipts.

## BLACKICE 2.40.125 - Goal continuation and work selection

- Goals resume the most recently updated active item and release obsolete recovery assignments. A queued item stays available while work proceeds on a different target.
- An automatic Goal can keep the same model thread after a setup-only update and use its existing observations to take the next action. Explicitly named saved skills are delivered at their current revision when the turn starts.
- Goal history now recognizes a posting’s submission acknowledgement when the site displays a separate success heading above it. The confirmation stays associated with that exact posting on later turns.

## BLACKICE 2.40.124 - Goal work across turns

- Goals can carry a queue of concrete targets through pauses and fresh model sessions. A checkpoint can record which targets are ready, completed, excluded, or waiting for a change. The agent can look up a particular item when it falls outside the compact handoff.
- When browser results show the same unsuccessful operation across turns, the Goal can assign another queued target or a change of method. That assignment carries across turns until BLACKICE observes an attempt, the situation changes, or the user redirects the Goal. A previously observed application confirmation also follows the exact posting when it is reopened.
- When the browser verifies that a field kept a different value after input, the Goal can use that observation to correct the edit. Submission attempts with an unknown outcome still require reconciliation.

## BLACKICE 2.40.123 - Browser dropdown recovery

- When a site rejects a dropdown selection, the compact browser error can now show the visible labels and the exact values the site accepts for that field. The agent can use those values for a corrected selection.

## BLACKICE 2.40.122 - Chat context storage, visual evidence and task follow-through

- In **Config → Storage & Data → Delete saved data**, choose a cutoff date to preview and delete old chat context archives. **Include today** covers eligible archives through the preview. Cleanup shows the space recovered and keeps your chats and context needed by active or resumable work.
- Large model handoffs share repeated pieces of the transcript across archives. BLACKICE can reconstruct an older cleared handoff from its saved conversation turns.
- Across BLACKICE tasks, agents are guided to act once they have enough information for the next requested step. When a transition matters, browser recording review can show several labeled moments in one image. Reopening the same verified recording reuses the decoded comparison.
- Native Codex agents get guidance for displaying visual tool results in code mode. They can inspect a detail frame when a comparison is hard to read.
- Goals can continue on the same model thread when an observed form has an actionable, required input. The continuation checks that the document and controls are still relevant and respects pause, stop and action-outcome checks.

## BLACKICE 2.40.121 - Form choices and Goal handoffs

- After typing in a searchable dropdown, the agent can see whether it is open and which matching choices the page returned. This helps it select an option before moving to another field.
- Long conversation handoffs keep actions with unknown outcomes visible ahead of later clicks. The full transcript remains available when the agent needs to check what happened before retrying.
- Goal completion guidance directs the agent to record progress when a required result is still missing.

## BLACKICE 2.40.120 - Sidebar search and Goal handoff

- Searching chats across many folders now looks up each matching folder and its ancestors once per render. Matching chats keep their existing order and folder hierarchy.
- Opening or listing conversations with long-running Goals does less work to display their status.
- When a Goal sends several checkpoints while Chat is loading the same turn, Chat reuses the pending history request. BLACKICE reads long conversations in batches and sends each turn separately, so opening Chat no longer requires one JSON string large enough for the entire history.
- When you pause a Goal after its current turn, the agent's next progress checkpoint asks it to finish work already in flight and hand off at the next safe stopping point.

## BLACKICE 2.40.119 - Recording a finished Goal

- In the default finish mode, the agent is prompted to record completion after verifying the objective and finishing its other tool work. This helps a Goal deliver the result and finish in the same turn.

## BLACKICE 2.40.118 - Bulk chat archiving and browser tab management

- The Chat sidebar adds **Archive all**, **Select all** and **Select all except current** across folders. A bulk archive sends one request and refreshes the sidebar when the batch finishes.
- The browser can open more than eight task pages. A close receipt verifies that the exact page has left the browser. Chat agents receive a close action on eligible working pages. In ordinary native Codex chats and Goals, the agent can also review the pages it used once before its final reply.
- Screen-reader announcements stay readable in browser observations. The agent can target interactive controls inside them, including options in searchable form fields.

## BLACKICE 2.40.117 - Goal completion after a later tool result

- A Goal now tells the current Chat turn when a later tool result invalidates its pending completion report. The agent can recheck the objective and confirm completion in that turn after its remaining work, including browser tab housekeeping.
- The completion response and Goal status now show whether a report is still pending.

## BLACKICE 2.40.116 - Discovery and source verification

- New Chat tasks can follow independent source links in a batch, then inspect the underlying records before reporting a result.
- Compact browser results preserve the document title and directly observed, labelled links when they fit. Goal continuations can recover earlier findings about the same source and distinguish observed page content from a previous agent's report.
- Browser reads and snapshots can select an open, task-owned page by its exact URL. An ambiguous or conflicting target returns a diagnostic so the agent can choose the intended tab.
- Registering a background tab with browser add-ons preserves its background state. Automatic tab registration no longer counts as a person selecting the page.
- After navigation returns an empty HTTP document, the contained browser briefly checks for client-rendered content. Delayed content can appear in the first result without repeating the navigation.
- Compact browser results keep short descriptions that the source explicitly associates with a link. Those descriptions can identify the records or fields that a link covers.
- When a browser action starts a same-tab navigation during page capture, BLACKICE checks which document supplied the observation before reporting the result.

## BLACKICE 2.40.115 - Faster discovery and Goal continuation

- Large browser results now show the observed titles, links or excerpts for multiple entries. Chat can read the next group directly from the saved page. When a Goal changes threads, its working history carries those entries and their source.
- A private Chat Goal can keep working on the same Codex thread after a progress report when it has fresh evidence and an unfinished action. It can do this up to three times per work period. Stop, pause, deadlines, user directions and uncertain actions still govern continuation.
- When a long-running Goal needs a fresh thread, BLACKICE gives it the current request, recent reports and tool evidence. Earlier reports remain available in the original conversation archive.

## BLACKICE 2.40.114 - Recover an opened tab after a workspace timeout

- When the browser workspace times out after creating a tab, the failure receipt identifies that tab while the task still owns it. The task can inspect what loaded without opening the same page again.
- If Chromium already received a navigation request on an existing tab, the same timeout records that dispatch and directs the task to inspect the tab. The observed URL can reflect a redirect or a later navigation.

## BLACKICE 2.40.113 - Browser forms, editing and action recovery

- Browser snapshots show nearby visible captions for unnamed form fields, including printed asterisks. Searches can find the control by that caption or its DOM identifier. Native required-field and accessibility information remains available separately.
- The contained browser can operate a visually collapsed checkbox or radio button through its associated visible label. It verifies the control, reads back the checked state, and detects links or overlays that intercept the click.
- Checking which tabs an agent can use now examines unfinished actions and the specific jobs still running. Tabs owned by the same task share that lookup for each status update. This removes repeated scans of long action histories during browser reads and form input.
- If opening a page times out after BLACKICE creates a tab, the receipt identifies the tab when the task still owns it. The task can inspect that tab without opening another copy.
- If navigation on an existing tab times out after dispatch, the receipt distinguishes dispatch from page arrival and provides the observed document and URL when the task can access them. Redirects and later navigation can change what appears on the tab.
- Rich-text editors expose their editing host as one textbox. Snapshots and text input target that host while keeping independently actionable links, buttons and nested editors available.

## BLACKICE 2.40.112 - Browser input and Goal history

- Browser key presses accept named keys such as `ENTER` and `ARROWDOWN` with the same behavior as `Enter` and `ArrowDown`. Printable text keeps its original case.
- Browser instructions name the actions that accept screenshot coordinates. The browser’s `describe` tool now gives working scroll examples for controls and wheel input.
- Goal recovery distinguishes a wheel request rejected before input from a wheel event that may have reached the page. The failure receipt preserves any earlier tab activation.
- Long-running Goals spend less context on repeated dispatch metadata. Each original request, user direction, assistant report and saved tool result remains available in the conversation archive.

## BLACKICE 2.40.111 - Antigravity and MiniMax Code connections

- Fixed tool definitions that stopped Antigravity from building its toolbox after authentication. File-search and goal fields now use portable text patterns. The compact browser keyboard schema accepts modifier aliases, rejects repeated modifiers and avoids an unnecessary summarization request in ordinary Chat.
- Fixed a crash when tool descriptions or results contain Unicode line and paragraph separators. The Codex, account-provider and MCP connections preserve those characters in a single message.
- Corrected provider selection before a turn starts. Unsupported Fast or protected task requests are rejected before account discovery. Existing Codex conversations keep their original provider when the default changes.
- Added dedicated **Config → App connections** tabs for Antigravity and MiniMax Code. Each tab shows the host’s shared MCP endpoint, identifies requests by the client’s recognized identity, and explains how to use the account’s models in BLACKICE.
- Verified the incoming connection from MiniMax desktop 3.1.23. It authorized the saved BLACKICE server with its published client ID and local callback, then called `blackice_direct_status`. The result echoed the fresh random nonce and identified MiniMax’s own grant with all seven MCP scopes. This test exercised a read-only status call.
- Restored the experimental Antigravity model provider in BLACKICE. Local testing confirmed Antigravity desktop authorization and startup of the native `agy` session with all 18 BLACKICE tool definitions. The Google account’s quota prevented a live model reply or model-driven tool call. If the provider fails that test when quota returns, we expect to fix or remove it in a follow-up release.
- Fixed native account model discovery in Chat and Config. BLACKICE now checks the MiniMax account’s required thinking mode before offering a model. On the tested account, MiniMax Code CLI 0.8.2 advertised six choices and accepted four when creating a session, namely M4 thinking, M3.1-Flash thinking, M3 standard and M3 thinking. MiniMax rejected standard mode for M4 and M3.1-Flash. Previously saved choices now explain that restriction. ACP errors include the failed request and recognized provider reason.
- Added the standalone MiniMax Code account under **Config → Models → Accounts**, including an optional full-permissions setting for ordinary BLACKICE chats on the current computer. The locally updated 2.40.110 installation ran MiniMax Code CLI 0.8.2 with M3.1-Flash in thinking mode and full permissions. The model received all 18 BLACKICE tool definitions, used a read-only search to find a randomly named file, and returned its exact name. The turn finished normally and its thread recorded the selected MiniMax model.
- The MiniMax Code setup guide explains how to enable native file deletion manually in the MiniMax profile. BLACKICE Full permissions controls approval prompts. With both settings enabled, an installed BLACKICE chat using M3 standard deleted a disposable file with PowerShell and verified its absence.
- Fixed model switching within a MiniMax chat. On the locally updated 2.40.110 installation, a new Chat using M3 standard returned a random marker. After switching that completed chat to M3.1-Flash thinking, the new model returned the identical marker from the saved conversation. Each turn received 18 BLACKICE tools. Full permissions remained enabled.
- M4 thinking and M3 thinking passed native session creation. Live replies for those two variants and a retry of the original failed chats were not tested.

## BLACKICE 2.40.110 - Connect Google Antigravity to BLACKICE

- Fixed a bug that prevented Google Antigravity from appearing in **Settings > App connections > Other MCP apps** when it requested access to BLACKICE. Antigravity can now use the shared MCP endpoint with its published client ID.
- Match the request code in BLACKICE and approve access. The browser then opens Google's callback page with the authorization code to paste into Antigravity.
- Includes the on-demand recovery, research and everyday workflow skills added since 2.40.109.

## BLACKICE 2.40.109 — Restore owner-defined Goal completion and retire Self-driving Goal preset

- Restore the missing owner-controlled **Done when** completion criteria and **When to finish** setting in Goal Mode. The agent must supply a report for each current saved criterion, or an explicit scope rationale if none is configured. A goal set to **Keep working until I stop it or a limit is reached** cannot be marked completed by the agent.
- Bind completion reports to the saved policy and current goal generation; reject stale or unversioned pending completion claims while preserving historical completed goals and user deadlines.
- Retire the Self-driving Goal starter, generated objective, and `/goal self-driving` shortcut. Existing exploratory goals stay editable as ordinary Goal Mode objectives; ordinary Goal Mode, stop times and limits remain.
- Restore the December 2, 2026 owner completion-settings change (`ced07d50`) to the current published release lineage. The direct Goal receipt work is already incorporated; the unrelated website-model experiment and the older uncommitted development work are intentionally not merged into this release. This avoids replacing newer browser or goal behavior with stale branch snapshots.

## BLACKICE 2.40.108 - User skill removal release checkpoint

- The maintainer removed the user-created **Agentic Abstention and Safe Stopping** skill from the active BLACKICE profile. The effective catalog was verified to exclude it before release preparation. No replacement skill or new abstention gate is introduced.
- This release preserves the verified 2.40.107 application and original Browser workspace implementation. It does not attribute prior job-search or LinkedIn failures to any skill without evidence.
- Custom skills are stored in each user's profile rather than bundled in the installer. Upgrading preserves each user's saved catalog; it does not silently delete someone else's custom skill.


## BLACKICE 2.40.107 — Restore the existing Browser workspace (candidate)

- The previous separate-window experiment and the subsequent in-Chat browser dock were both inappropriate user-interface changes. Both are retired. The Chat **Browser** control now navigates to the existing Browser workspace with the selected conversation's tabs; it does not spawn a separate window or obscure Chat with another browser layout.
- Conversation-owned tabs render and accept input directly in the standard Browser workspace. **New Tab** on an owned page remains in that conversation. All pages use BLACKICE's existing contained Chromium driver, shared session and native desktop host, without cloning or abandoning live WebContents.
- Headless conversation pages are adopted into the native host exactly once on first display. Subsequent tab switches only change visibility. Agent tools retain their page ownership and background behavior.
- Source, real Electron, packaged desktop and installed-GUI validation are separate release qualifications; a passing backend assertion alone cannot approve publication.
## BLACKICE 2.40.106 — Restore installed startup for embedded conversation browsers

- The 2.40.105 draft failed clean Windows installed-runtime validation with `STARTUP_EXITED` and was not published. Its browser-pane controller was constructed before the application's main native window existed. Headless operation has no window by design; the controller must never be created in that path.
- Construct the pane controller **only when the actual BLACKICE application window is created**, and retire its listeners and conversation surfaces when that host window closes. A captured native `webContents` reference permits safe cleanup even after Electron destroys the window property. A later window recreation obtains a fresh pane controller bound to that actual host.
- Preserve the 2.40.105 architectural correction: conversation browsers are interactive panes **inside the existing BLACKICE window**. No detached Electron browser shells are created for the user, and conversation Chromium views retain their owning main host across tab switches.
- Agent pages opened while BLACKICE is truly headless have no application window yet. Their existing hidden Chromium view is adopted **once** when the user first opens that conversation pane, preserving the same live document and `WebContents`; its temporary invisible host is then destroyed. Later pane hides, tab switches, and reopens never reparent it. Suspended/restored pages without a materialized view may activate directly in the current GUI host. Foreign-host attachments remain prohibited.
- Qualification requires a fresh isolated headless runtime startup, real Electron Chat-to-two-panes interaction and headless-page-adoption tests including native input and tab switching, canonical Windows source tests, clean installed-runtime validation, and live installed-app click-through. Source or window-allocation tests alone do not satisfy this release gate.

## BLACKICE 2.40.105 — Embedded conversation browsers, no detached desktop windows

- Conversation browsers are now **panes inside the existing BLACKICE application window**, not separate Electron desktop windows or Windows taskbar entries. The standalone conversation BrowserWindow implementation, preload, renderer, styling, and obsolete native fixtures are retired.
- Each conversation has its own tabs, selection, and native surface. All contained Chromium pages share the established session and desktop host; an owner-scoped page never reassigns its native WebContents to a competing conversation window. Two conversations can navigate, type, and use their pages simultaneously in a split in-app browser dock.
- The Chat **Browser** button opens or restores the relevant pane, with no existing-tab requirement. Hiding a pane preserves its tabs and agent access. The ordinary Browser workspace provides a route into a conversation pane instead of stealing the page. Popup tabs remain in the opener conversation and are automatically selected when they open.
- Real isolated Electron acceptance starts at the actual Chat button and validates one OS window, two interactive native Chromium views, separate URLs, trusted page clicks and text, new-tab and tab switching, and background access after hiding a pane. The Windows source suite, published installer, and installed-app click-through remain independent release gates. This does not claim website-specific LinkedIn Ad Options behavior is verified.

## BLACKICE 2.40.104 — Conversation browser available directly in Chat

- Saved active conversations now have a **Browser** button directly in their Chat header. One click opens that conversation’s own native browser window; the Browser workspace is no longer a required detour.
- A conversation with no existing pages opens an address-ready blank tab. Opening the same conversation again reuses its window and tab instead of spawning duplicates. Browser tabs remain conversation-owned; separate chats can browse simultaneously without redirecting or foregrounding agent background work.
- The native entry point resolves the destination from the saved conversation archive in the main process rather than trusting browser ownership supplied by a renderer. Archived and deleted chats cannot start new pages until restored.
- Focused Chat UI and ownership tests verify the actual button dispatch, zero-tab startup, window reuse and isolation. An isolated real Electron fixture verifies three native windows, attached Chromium views and address-bar focus. Full Windows source and published-installer checks and installed-app click-through remain separate release gates.
- Website-specific LinkedIn Ad Options dialog behavior is not claimed verified by these generic browser tests.

## BLACKICE 2.40.103 — Conversation-owned browser windows and parallel work

- Conversations can open their own contained native browser window, with multiple tabs and a separate active-tab selection. The existing signed-in native browser session and page WebContents remain shared across the browser runtime, but window display and tab navigation are conversation-scoped.
- Parallel job-search and LinkedIn conversations keep independent windows and browser pages. Background agent work does not create or foreground another conversation's window; explicit user window opening and handoff use the current conversation's verified page ownership.
- Native page attachments revoke only a competing attachment of the same tab, not another conversation's window. Ownership transfers and tab closure revoke stale attachments without moving or discarding unrelated pages.
- Concurrent handoffs are tracked per conversation instead of superseding each other through a global pending slot. Agent-to-human handoff no longer steals foreground keyboard focus from a different conversation.
- Browser-window shutdown no longer reads a destroyed Electron WebContents in its closed event. The handler captures the content ID before closure, retires the window from both registries before emitting cleanup events, and avoids notifying destroyed renderers.
- The new browser modules underwent an explicit JavaScript type check, correcting actual callback signature and DOM-input type mismatches. Existing unrelated repository-wide TypeScript diagnostics remain outside the scope of this release.

### Verification and limits

Focused contract and ownership tests, two real isolated Electron concurrency tests, and a regression that destroys WebContents before closed validate this change. Complete Windows source-suite and published installer qualification are required separately; recorded unit and native fixtures do not by themselves prove real LinkedIn publication. The separate LinkedIn Ad Options dialog behavior remains unverified.

## BLACKICE 2.40.102 — Background browser recovery and scroll diagnostics

- Browser snapshots expose actual scrollable regions in dynamic feeds. When a document has no scroll range, an untargeted directional scroll selects the scrollable ancestor under the visible viewport point, without relying on website names or selectors. A reference-targeted scroll still acts only on its observed element.
- A scroll that produces zero measured movement now returns `scrollOutcome.moved:false` with concrete alternatives rather than implying useful progress. Goal receipts distinguish this observed no-effect from a completed task operation.
- Browser status explicitly separates the unavailable foreground pop-out (`canShow:false`) from usable background snapshot, capture and input capabilities. When an agent-owned scroll produces no movement, BLACKICE attaches a current screenshot as visual evidence and identifies a recent task-owned recording for frame review when one exists. Capture errors remain visible in the original scroll receipt; no website input is retried.
- The existing recording tool remains available to the agent and completed frames can be reviewed when indicated by the no-movement receipt. This release does not claim automatic historical playback or guaranteed LinkedIn publication. Browser recording frames are historical evidence, while live input still requires current document identity and observed controls.

### Verification and limits

Focused tests cover nested scroll containers, native visible-ancestor targeting, genuine no-effect receipts, hidden background control and Goal no-effect classification. An isolated native Electron test confirmed that a zero-range document root did not scroll, while a nested feed did and a previously offscreen submit control became reachable; a second independent task tab remained hidden and intact. Windows source-suite, installer and installed-runtime qualification are separate gates before public publication.

## BLACKICE 2.40.101 — Quiet tool failures and deep diagnostics

- Individual tool-call failures no longer produce a live diagnostic alarm banner or repeated screen-reader announcements in Chat. Failures remain recorded in Receipts, including detailed occurrences and distinct categories.
- New goal-owned browser pages reclaim an unused automatically generated task folder when the folder capacity is full. Personal folders, manually created folders, and every folder containing saved pages are preserved; user task-folder overflow no longer blocks goals with zero saved tabs.
- Terminal run failures and actionable errors from the user's own commands still appear. Suppressing a notification does not suppress error evidence, alter recovery, or convert a failed action into success.
- The optional Debug trace switch is now named **Deep diagnostics** and placed under **Advanced** in Chat. It remains Off by default. When enabled, it records expanded local provider/tool activity, with sensitive-input redaction and downloadable trace export from Receipts. Ordinary Receipts do not depend on it.

### Verification and limits

Focused checks cover silent notification behavior, preserved tool-failure Receipts, ordinary terminal errors, deep-diagnostic defaults, and trace export. Source, installer and installed-runtime qualification are separate release checks.
## BLACKICE 2.40.100 — Instruction transparency, browser guidance and Goal receipts

- The Runtime editor now distinguishes saved common Instructions from what the execution layer actually delivers. It reports when a replacement is active, when the intended Instructions are disabled, and when effective delivery cannot be verified, instead of implying that saved text was sent.
- The native browser tool description no longer advertises the nonexistent `ref-scroll` action. It directs agents to the supported `scroll` action with an observed region reference and direction, or an ordinary page/coordinate scroll.
- Native Goal controls now return bounded run identifiers and status instead of the full internal engine run. Resume/replay receipts no longer fail to serialize after a successful control because of cyclic references or oversized internal state.
- These are tool-contract and status-reporting fixes. The browser's document, reference, focus and covered-target safety checks remain enforced; a rejected action is not counted as a completed submission.

### Verification and limits

Focused Runtime, browser contract and Goal-control regressions exercise the corrected status, tool guidance and bounded run receipts. The Windows source and installer qualification are separately bound to the exact release candidate. Existing saved conversations and job-application receipts remain user data and are not reset by these changes.

## BLACKICE 2.40.99 — Goal recovery, current captures, and PowerPoint reading

### Accurate Goal progress and recovery

- Supported native form-fill inputs now use the same normalization for browser execution and Goal observation. Actual field advances count even when the model omits a progress checkpoint; verified advances reset the settled-turn progress counters.
- Goals now recognize successful reads that return the same substantive evidence. Repeatedly inspecting an unchanged application or restating its blocker does not establish progress.
- Comparison uses the complete delivered text. Changed field values and content near the end of a long result remain new evidence; rotating browser references, capture timestamps, and internal execution-owner run IDs alone do not.
- Recovery guidance preserves an unfinished branch whose required information is unavailable and directs work toward another feasible action within the full objective. Useful reinspection remains available when state changes, an observation is incomplete, or an uncertain action needs reconciliation.
- Model-authored milestone claims remain separate from host-observed advances. The fix adds no automatic stop, arbitrary turn limit, new approval requirement, or site-specific rule.
- Invalid context references now give executable instructions for reading the saved user or assistant profile and observed local files. They no longer unconditionally recommend a file tool absent from the native run.

### Current interface and browser evidence

- Frontend snapshots and screenshots refresh the hidden or occluded app before capture. They retain current text and pixels without showing the window, taking focus, or permanently changing background throttling. Capture failures remain visible.
- A failed browser navigation includes the created tab and its document identity, so recovery can reuse the same tab.
- Native navigation facts distinguish a settled initial DNS or connection-refused failure from an uncertain click, redirected request, document commit, or existing-page navigation. Only the proven initial failure receives the narrower recovery classification. Older unknown effects remain protected, and a read does not silently repeat a navigation.
- Completed page input retains its dispatch facts even if observing the resulting page fails.
- Native action-receipt storage supports long Windows profile paths during database creation and reopening. Storage errors preserve bounded native diagnostics. A failure to save an outcome after dispatch does not claim that the action was never sent.

### Native PowerPoint read and search

- Workspace read and literal search now support PPTX without a manual export.
- Reads follow the presentation's actual slide order and include selectable titles, body paragraphs, table cells, and related speaker notes. Hidden slides and shapes are labeled.
- Paged reads retain slide boundaries and continuation information. Search results identify slide, section, line, and table-cell location.
- Both folder-search backends discover PPTX files. Invalid or oversized documents, malformed relationships, checksum failures, and cancellation report errors rather than partial success. Reading does not change the source file.

## What was checked

Focused regression suites cover unchanged observations, changed late-page content, unverified milestone claims, branch recovery, native navigation facts, context recovery, fresh hidden captures, and PowerPoint read/search.

Offline Node and Electron checks reproduce and repair long-path receipt database creation and reopening. Guarded-action tests preserve refusal before dispatch and uncertain outcomes after dispatch when storage fails.

Real Electron checks cover initial DNS and refused connections, a redirect followed by failure, observation without another navigation, and explicit recovery using the failed tab. Capture checks cover both never-shown and shown-then-hidden windows with current text, exact updated pixels, password redaction, and restored throttling.

A contained browser pilot verified one local form submission with Unicode text, selection, checkbox, and a file upload. It also exercised shadow-root and iframe controls, expanded details, a JavaScript prompt, and a recorded frame. These were local fictional forms.

Native Luna-medium Goal pilots used the production scheduler and contained Electron browser. Starting from explicitly seeded, genuine unchanged-page observations, they advanced to a feasible fictional application, filled the supplied facts, submitted exactly once, received the independent server receipt, and finished with an accurate account of the outcome. The other application remained unsubmitted with its required verification code blank. Recorded full native field receipts also reproduced the false progress accounting and verified that the corrected observer credits those actual changes. A repeated final verification was detected and followed by truthful completion; repetition is assessed separately from sustained lack of progress. These are bounded local tests, not claims of new real-world job applications or universal prevention of redundant reads.

Publication uses the existing complete Windows source qualification and qualification of the exact installer. Their published receipts bind the results to the source and application fingerprint. Local installation and preservation of the saved profile are verified separately.

## Practical limits

- Direct document reads support files up to 10 MiB. PowerPoint support extracts selectable text and speaker notes. It does not render or OCR images, charts, SmartArt, master/layout content, or animation states; read and search results state this coverage.
- Repeated-read recovery supplies evidence and guidance to the selected model. The release tests demonstrate the exercised behavior, not guaranteed success for every real-world objective.
- Missing user information remains missing. A test does not authorize inventing it or replaying a possibly completed action.
- External clients may retain an older tool catalog until they refresh it.

## Previous Windows releases

The model-picker, settings, browser-result, startup, idle-inspection, native-helper, and MCP fixes from 2.40.98 remain included. Earlier release tags retain their original verification details.
