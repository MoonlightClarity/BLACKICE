# BLACKICE release notes

This file describes the current Windows release. Historical details and exact installer evidence remain available in the [GitHub releases](https://github.com/MoonlightClarity/BLACKICE/releases) and Git history.

## BLACKICE 2.40.94 — Goal reliability and saved history

- Removes the fixed 2,048-tool-call cutoff from native Codex and API runs. Productive work can continue without a separate application call quota. Explicit provider and Goal limits, deadlines, cancellation, real capacity limits, and repeated tool-failure handling remain in effect.
- Reduces repeated automatic Goal instructions in native working context. The first and latest requests for each Goal generation and objective remain intact; middle automatic requests carry exact archive references. Full saved transcripts, actual user directions, assistant reports, and tool evidence remain available.
- Credits independently observed native form-field changes as intermediate Goal progress even when the model does not send an optional progress report. This corrects inaccurate no-progress feedback; it does not certify an application submission or complete a Goal.
- Repairs Search other chats. When enabled, the tool guidance advertises the actual search and read actions, retrieval reaches the durable archive beyond the recent 100-run cache, and searches can find later passages in saved messages. Off, workspace scope, current-run exclusions, and Trash boundaries remain enforced.
- Classifies native file metadata and image/byte reads as observations. Proven credential rejections before any write now report that no action was dispatched, allowing recovery without creating a false uncertain-effect hold. Genuine unknown outcomes and their original errors remain preserved.
- Corrects browser scroll, upload, and recording guidance. Eligible rejected coordinate actions can return an exact argument correction tied to the current page and observation receipt. The original error remains visible, and the correction never dispatches or replays the action automatically.
- Retires the separate Cronjobs executor and its creation, execution, retry, webhook, and outbound-delivery paths. Goals handle ongoing work. Saved schedules and job results remain available as read-only **Schedule history** under **Config → Storage & Data**, including through old schedule-history links.
- Repairs connector wiring for schedule history. Discovery exposes the history-reading tools; obsolete scheduling calls receive an explicit retirement response through their existing authorization boundary.
- Preserves continuation of saved native chats after the tool-catalog change. Continue, Retry, and automatic Goals use the existing fresh-session handoff for supported retired control catalogs while retaining the same conversation, history, and Goal binding. Unrelated unsupported catalogs still fail explicitly.
- Corrects the classic navigation layout to match its four remaining primary tabs, including narrow screens, and consistently labels the retained archive as Schedule history.
- Clarifies Receipts counts: loaded failure occurrences, total matching occurrences, distinct categories, and reported category occurrences are labeled separately. Paging accumulates the loaded count, search uses filtered totals, and category drilldown distinguishes retained receipts from reported occurrences.
- Adds model-driven creation of durable Runtime skills through the same catalog used by the UI. The tool returns the registered skill ID and revision for readback; loose workspace SKILL.md files and project methods are distinct objects. Read-only runs and benchmarks advertise only skill search/read. Existing-skill saves require the current positive revision, and uncertain creation results must be reconciled before retrying.

## Verification scope

Source regressions cover long native and API tool sequences beyond the former cutoff, receipt checkpoint ordering, explicit limits, cancellation after an action has started, and repeated genuine failures. All three API protocol fixtures complete 2,052 successful callbacks without skipped or replayed identities. Cancellation retains the admitted action's real result and prevents further dispatch.

Projection tests verify exact full-transcript recovery, actual user and steering preservation, first/latest Goal requests, mixed Goal generations, and uncertain-effect identities. Applying the candidate to the actual overnight history reduces its checkpoint from 363,966 to 142,145 characters while preserving the complete original transcript and the tool-evidence section byte-for-byte.

A bounded native gpt-6-luna comparison processed 12 local records from identical starting state, preserved an already-completed row, and verified the final file through real command receipts plus an independent artifact check. Both variants completed correctly with identical output. The candidate completed in one work period with seven tool calls; the full-instruction baseline used two work periods and four calls. Their first prompts were 80,256 and 178,401 characters respectively. This single task verifies recovery and preservation in that fixture; it does not establish a universal causal fix for early stopping.

Cron retirement tests seed overdue schedules and unfinished jobs, then verify that initialization, lifecycle activity, and obsolete routes start no work or outbound deliveries. Historical bytes remain unchanged; unreadable archives report an explicit error. Tool and HTTP tests retain authentication, scope checks, history access, and exact conversation/run identities.

Receipt regressions cover cumulative paging, distinct categories, filtered totals, empty results, and retained-versus-reported counts after pruning. Skill-creation regressions drive the actual engine tool callback through the current catalog, verify exact document contents and discovery after reopening, and retain read-only and benchmark denials. Cancellation before dispatch leaves no entry; cancellation after a durable creation remains uncertain and is reconciled by reading the existing entry without another write.

Publication uses the existing full Windows source qualification and exact-installer qualification, with evidence bound to the source and artifact. The per-user installer preserves the Relay profile. Consult the release manifest for actual signing status and published checksums.

## Current behavior

Goals require BLACKICE and the Windows computer to remain running and awake. Retiring Cronjobs does not recreate old calendar, interval, or webhook triggers as Goals. Existing schedule records remain historical and do not execute.

Goal completion remains an evidence-bearing model report that is applied after its run settles. Improved continuation and progress accounting do not independently prove that every part of an objective has been satisfied; the recorded actions and resulting artifacts remain the evidence.

## Previous Windows release: 2.40.93

Browser recording, historical-frame review, opt-in page structure, direct coordinate-wheel scrolling, and saved-conversation rendering fixes remain included. The earlier browser ownership, add-on, model-selection, runtime, and native extension-namespace improvements remain available. Their exact verification scope is retained with the corresponding release tags.
