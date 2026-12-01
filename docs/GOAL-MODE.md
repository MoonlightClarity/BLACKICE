# Goal mode

Goal mode is **Off by default**. You can calibrate a chat through ordinary conversation, then turn on autonomous execution without starting a new chat. The existing Goal engine gives that conversation a saved objective and keeps it moving through successive agent turns. Each continuation stays in the same task and conversation, with its saved history, model, working context, and accepted user directions. An ordinary assistant reply is a checkpoint; the goal remains open until completion is recorded or continuation is stopped.

BLACKICE must be running and the Windows host must be awake for work or timed waits to advance. Closing a chat view does not pause its goal. Goals handle ongoing work; the separate Cronjobs executor is retired. Saved schedules and results remain available in **Config → Storage & Data → Schedule history**. Goals do not launch a closed app or automatically recreate old calendar, interval, or webhook triggers. The retired automatic Planning/Directory layer is not required. Ordinary conversation compaction and on-demand same-task context archives remain available. Start a new chat for unrelated work; existing saved task threads remain accessible as individual chats.

## Start in Chat, then enable Goal mode

Start in ordinary Chat with **Goal: Off**. Discuss the objective, constraints, tools, model and success criteria through as many turns as useful. No automatic continuation is started merely because a chat exists.

When ready, choose **Goal: Off** beside the composer. An editor pre-fills an objective from the conversation's original task and reminds you that later corrections and decisions remain available through saved conversation history. Review or revise the objective and completion criteria, optionally set a turn limit, then choose **Start Goal**. BLACKICE continues the *same conversation* using its saved messages, model choice, selected tools and relevant context; no separate chat is spawned.

In **Start from**, choose **Specific objective** or **Self-driving: explore useful work**. Self-driving fills an editable objective focused on useful work in the current workspace. It uses ordinary Goal mode with the same task restrictions, **Stop** control, turn limit, and deadline.

Once enabled, the composer shows **Goal: On**. Choose it to turn autonomy off: the current task is asked to stop, future automatic turns are paused, and the saved goal, history, plans and uncertain-effect receipts remain. Choose **Goal: Off** again to resume the same goal after the current turn has settled. The goal card shows the objective, status, turn count and latest checkpoint. The Goal editor edits the objective or limit without automatically resuming a paused goal. Normal chat directions still take priority and can refine the active task.

| Control | Effect |
| --- | --- |
| **Goal: On / Pause** | Switches off automatic continuation. If a turn is running, BLACKICE requests its cancellation and shows Pausing until it settles; saved progress, pages and uncertain-effect receipts remain. |
| **Goal: Off / Resume** | Resumes a paused, interrupted, blocked or budget-exhausted goal in the same chat and starts a fresh turn allowance. When no goal is saved, opens the calibration editor instead. |
| **Stop** | Cancels the current run. Its goal becomes paused, so cancellation does not immediately launch another turn. **Stop all** also pauses enabled goals. |
| **Clear** | Removes the saved goal and prevents further automatic continuation. It does not cancel an already-running turn or delete conversation history. Use **Stop** as well if that turn must stop. |

Eligible agent-owned browser pages are retained between goal turns and while paused. Completion and Clear apply the normal browser ownership cleanup rules after active work settles.

### Slash commands

These commands are handled by BLACKICE Chat:

| Command | Action |
| --- | --- |
| `/goal <objective>` | Set a new goal, replacing any previous goal and starting a new allowance. |
| `/goal self-driving` | Start a new goal using the workspace-focused self-driving objective. |
| `/goal`, `/goal status`, `/goal show` | Show the saved goal and current status. |
| `/goal pause` | Pause current execution and automatic continuation. |
| `/goal resume` | Resume with a fresh allowance. `continue` and `unpause` are aliases. |
| `/goal clear` | Remove the goal. |
| `/goal -- <objective>` | Set literal objective text, including text that would otherwise be a control word. |

Use the Goal editor to modify the existing goal without replacing it. The optional turn limit is available in the editor.

## Absolute deadlines

A calibrated Goal may carry a persisted absolute `deadlineAt` ISO 8601 UTC instant, its original `deadlineTimeZone`, and the exact resolved expression. Strict objectives such as **"until 6 AM EST"** resolve from the computer clock at Goal creation. **EST** always means UTC−05:00; **EDT** always means UTC−04:00; **Eastern / ET** means `America/New_York` with daylight-saving changes. An unqualified "until 6 AM" uses the computer's local time zone. An explicit ISO 8601 `deadlineAt` with `Z` or UTC offset takes priority. Unsupported or ambiguous date/time clauses must not silently degrade to an unbounded Goal or a partial local-time interpretation: unknown zones, stray date suffixes, spring DST gaps and repeated fall-back wall times are rejected until a supported absolute time is supplied. The datetime-local editor validates gaps and folds rather than silently normalizing them.

Deadlines are independent of the relative `maxMinutes` allowance. An enabled Goal has a timer that expires at its boundary, durably persists a **paused** state before requesting cancellation of the parent turn and delegated children, and prevents further automatic admission. The host rechecks the absolute deadline after asynchronous preparation, immediately before each provider turn (including delegated workers), on the contained browser's serialized final action-dispatch boundary, and before model-authored Goal progress/completion. An already **Completed** Goal remains completed after restart, with its evidence unchanged. A completion reported or actually finished at or after the deadline cannot retroactively certify timely completion; late candidate evidence is retained for inspection. A run whose claim and recorded finish both predate the deadline may be recognized when its settlement notification arrives later.

A real-time cancellation is **not** an undo or proof that all external effects stopped instantaneously. An input already dispatched, a provider or worker already executing, or a third-party commit may finish after a deadline; cancellation signals and tool admission checks are only boundaries on subsequent dispatch. Retain exact success, failure, and UNKNOWN effect receipts and never replay them blindly. Cancellation latency depends on the provider and action already in flight; tests and observations on one task do not establish instantaneous cancellation for every external system.

The deadline is **not reset by Resume or restart**. An expired Goal cannot resume until its deadline is explicitly edited (or cleared) with `deadlineAt` (plus optional `deadlineTimeZone`); ordinary objective edits and relative allowance resets do not move it. An explicit `deadlineAt: null` is a **durable clearance** and remains cleared even if a later ordinary edit includes an old "until" phrase. The editor shows the saved cutoff in local computer time while retaining its original time zone. A past or unresolvable historical cutoff is not silently advanced to the following day. These fields are exposed through `blackice_goal` and `blackice_start_chat.goal`. Inspect the exact stop and effect receipts when evaluating deadline compliance.

After sleep the host checks overdue deadlines when it wakes; it cannot run or cancel while powered down. A monotonic in-process timer protects against a live wall-clock rollback, while the persisted expired latch prevents an already-expired Goal from restarting even if the clock goes backward. A rollback spanning an unobserved shutdown is not proof that real wall time has advanced: verify trusted system time before enabling unattended work. Successful source tests and installation do not prove timely cancellation of every third-party action.

## Turn allowance

The default is **unlimited**: no turn cap is added unless you specify one. `maxTurns` is a positive integer, or `null` for unlimited.

A turn is an admitted agent run, not an individual tool call or message. The initial goal run and later automatic or manual runs admitted while the goal is enabled count toward the current allowance. A turn already in progress when a goal is first attached is not retroactively counted.

BLACKICE checks the allowance before starting another automatic continuation. Reaching it shows **Turn limit reached** and preserves the goal; it does not abort a running turn. **Resume** resets the current allowance counter to zero while retaining the objective, progress, and cumulative turn count. For example, resuming a goal with `maxTurns: 5` permits another allowance of five goal turns.

There is no default limit on tool calls within a turn. Successful calls do not spend a separate application call quota. Explicit provider step or time settings, Goal limits and deadlines, cancellation, actual model and runtime capacity, and repeated tool-failure handling still apply.

Long native Goals can use a compact working context that omits repeated automatic continuation instructions. The complete original transcript remains retrievable, and user directions, assistant reports, and selected tool evidence retain their original provenance.

Unlimited continuation can consume additional model tokens or provider charges. Existing model settings, tool permissions, and execution limits still apply.

## Completion, waits, and recovery

The agent uses its `relay_goal` tool to record progress, wait, or report completion. A completion report must contain a substantive summary and evidence. BLACKICE binds that report and captured recent tool receipts to the current goal, accepted directions, and run, then marks the goal **Completed** only after that same run settles successfully. New user steering, goal changes, or subsequent ordinary tool operations invalidate an earlier completion candidate.

This is an evidence-bearing **model report**, not an independent verification model or judge. The tool receipts make the claim inspectable; they do not prove that every part of an objective was satisfied. Review the actual artifacts, checks, and observed outcomes. A normal final message alone does not complete a goal.

A repeated handoff is not new progress. If sign-in or another human prerequisite is genuinely needed, save the prepared result and one concrete required action. Once the prerequisite changes, recheck current state and resume the first unmet step.

An agent can enter **Waiting** for an observed active BLACKICE run or a real future retry time. BLACKICE checks that dependency and resumes when it is ready, without spending model turns merely to poll. Temporary execution failures use delayed retries. Three consecutive execution failures with the same recorded error can produce **Needs attention**; the saved goal remains available for adjustment and Resume. No-progress counters remain diagnostic and do not impose an additional turn cap.

Goals persist with conversation metadata. After an app restart, a goal at a clean, successfully settled boundary can recover and continue, including applying a saved valid completion report. For a goal still enabled at shutdown, an uncertain dispatch, unfinished/failed/cancelled run, or unavailable wait handle instead leaves it **Interrupted**. Choose **Resume** after reviewing its saved state. Resumption instructs the agent to inspect saved receipts and current effects before retrying; it does not blindly replay the interrupted turn.

## Direct tools

A configured direct connection can use the same goal service. These actions use the existing authorized connection. Setting or resuming an idle goal, or updating an enabled one, can start BLACKICE model work.

Use `blackice_goal` for an existing conversation:

```json
{
  "requestId": "goal-example-set-001",
  "conversationId": "saved_conversation_id",
  "action": "set",
  "objective": "Fix the reported bug, run the relevant checks, and summarize the verified result.",
  "maxTurns": null
}
```

Replace `saved_conversation_id` with the actual saved conversation ID. Supported actions are `get`, `set`, `update`, `pause`, `pause_after_turn`, `resume`, and `clear`. All require `requestId` and `conversationId`. Read with `get` before editing and pass the returned goal's `revision` as `expectedRevision` to reject stale changes. `update` preserves the current allowance and status; `set` replaces the goal. On `update`, omitting `maxTurns` preserves the existing limit; use `null` to remove it.

For a new conversation, explicit `goal: {}` enables autonomy in `blackice_start_chat` (omitting `goal` leaves it Off):

```json
{
  "requestId": "goal-example-start-001",
  "message": "Fix the reported bug, run the relevant checks, and summarize the verified result.",
  "goal": {}
}
```

The `message` becomes the objective. An empty goal object means unlimited; use `"goal": {"maxTurns": 5}` for an explicit allowance. The internal `relay_agents` start action also defaults to manual execution; set `autonomous:true` for deliberate autonomous child runs. Supply a configured `model` ID when needed, or omit it to use BLACKICE's current default. Do not call Start Chat to resume an existing goal.

Use one stable `requestId` per logical action. Retry an uncertain request with identical arguments and the same ID on the same connection, then inspect its durable result before submitting replacement work. A successful direct job or returned run ID confirms **admission**, not completion of the goal. Inspect `blackice_get_job` for the action receipt, `blackice_get_run_result` for an individual run, and `blackice_goal` with `action: "get"` for current goal status.

## Design references

The design follows the persistent, conversation-scoped continuation pattern documented by [Codex Goals](https://developers.openai.com/cookbook/examples/codex/using_goals_in_codex) and [Hermes persistent goals](https://github.com/nousresearch/hermes-agent/blob/main/website/docs/user-guide/features/goals.md). BLACKICE's controls and completion rules are described above; those upstream implementations have their own budgets and verification mechanisms.

### Pause receipt and recovery

`pause` records its exact target before interrupting it. Pass the observed `currentRunId` as `pauseRunId` to reject a changed target. `pauseRequest.status` is `pausing` until the run settles, then `paused`; Resume is unavailable during settlement. Pause is not proof of a completed checkpoint and cannot undo an external effect. Resume continues from saved state and must inspect uncertain receipts before any retry. Replaying the same control request never interrupts a later resumed turn. For an explicitly requested finish-current-turn policy, `pause_after_turn` prevents only the next automatic turn.
