# Goal Mode

Goal Mode keeps working toward a saved objective in the same chat. It starts another agent turn when more work remains, using that chat's history, model, tools, and your latest directions. It is **off by default**.

BLACKICE must stay running, and the computer must stay awake, for work and timed waits to continue. Closing the chat view does not pause its goal.

## Start a goal

1. Open a chat and describe the outcome you want, any limits, and how to tell when the work is done. You can discuss or refine the task before enabling Goal Mode.
2. Select **Goal: Off** beside the message box.
3. Review **Objective**. The suggested text comes from the conversation's original task; later corrections remain available in its saved history.
4. Optionally add **Done when** criteria, one requirement per line. These add to the objective. Leave them empty when you want the agent to judge the scope and explain its stopping decision.
5. Choose when the agent may finish: when the objective and criteria are met, or only when you stop it or a configured limit is reached.
6. Optionally set a **Turn limit** and **Stop at computer-local time**.
7. Select **Start Goal**.

The goal continues in this chat. Your later messages can change its direction, and existing saved goals and deadlines remain intact.

The goal card shows its objective, completion settings, status, turn count, stop time when set, and latest progress. Use **Edit goal** to change the objective, completion criteria, or limits. Editing a paused goal does not turn it on.

For an exploratory task, useful criteria might be “Compare promising capabilities with what is already installed” and “Report each addition with its identifier and purpose.” You can also define what would justify ending the search. You do not need to invent a numerical target. Choose ongoing work when a finished batch should lead to another batch until you stop it or a limit is reached.

## Pause, resume, or clear a goal

| Control | What it does |
| --- | --- |
| **Goal: On** or **Turn off** | Pauses automatic follow-up turns and asks the current turn to stop. BLACKICE shows **Pausing** until that turn finishes stopping. Saved progress and action results remain. |
| **Goal: Off** or **Turn on** | Resumes the saved goal with a fresh turn allowance. If no goal is saved, opens the goal editor. An expired stop time must be changed or removed first. |
| **Stop** | Cancels the current run and pauses its goal. It does not immediately launch a replacement turn. **Stop all** also pauses enabled goals. |
| **Clear** | Removes the goal and prevents further automatic turns. It keeps the conversation and does not cancel a turn already running; use **Stop** too if that turn must stop. |

Resuming continues from saved progress. It does not undo earlier actions. The agent must check the saved results and current state before repeating any action whose outcome is unclear.

Eligible agent-owned browser pages stay available between turns and while paused. After completion or Clear, normal browser cleanup applies once active work has stopped.

## Set a stop time

Use **Stop at computer-local time** in the editor, or include a supported time phrase in the objective, such as **"until 6 AM Eastern"**. Check the saved stop time on the goal card.

| Time wording | Meaning |
| --- | --- |
| `until 6 AM` | 6 AM in the computer's local time zone |
| `until 6 AM Eastern` or `ET` | Eastern time, including daylight saving changes |
| `until 6 AM EST` | Fixed UTC−05:00 |
| `until 6 AM EDT` | Fixed UTC−04:00 |

BLACKICE saves the resolved date and time. **Resuming the goal or restarting BLACKICE does not move that deadline.** Once it has passed, edit or remove it before resuming. Changing only the objective or turn limit does not extend it.

Unknown time zones and ambiguous date/time expressions are rejected. Times that do not exist when clocks move forward, or occur twice when clocks move back, also need an unambiguous replacement. A past saved deadline is not silently moved to the next day.

At the deadline, BLACKICE saves the goal as paused, requests cancellation of its work and delegated workers, and blocks further work from starting. An action already sent to a website or other external system may still finish. Stopping does not undo that action, so its result still needs checking.

If the computer sleeps, BLACKICE checks overdue deadlines when it wakes. It cannot execute work or cancel it while powered down.

## How long a turn lasts

An automatic goal keeps working inside one turn while it is getting new results. If a reply only postpones open work to a later turn, BLACKICE asks for that work in the same turn. A turn ends when the agent finishes or waits, needs you with nothing else to do, or stops producing new results. When there is nothing left but to wait for you, the next automatic turn is held for 15 minutes; replying continues the goal at once.

## Set a turn limit

The default is **unlimited**. A turn is one agent run, which can contain many tool calls and messages.

The initial goal run and later automatic or manual runs started while the goal is enabled count toward its current allowance. A turn that was already running when you attached the goal does not count retroactively.

When the allowance runs out, BLACKICE shows **Turn limit reached** and retains the goal. It does not abort a turn already running. Turning the goal on again resets the allowance while keeping its objective, progress, and lifetime turn count. For example, resuming a goal with a limit of five allows another five turns.

There is no default application limit on successful tool calls within one turn. Model capacity, provider limits, explicit runtime settings, deadlines, cancellation, and repeated tool failures still apply. Continued work can use additional model tokens or incur provider charges.

Long conversations can be compressed to make room for more work. The original transcript remains available. Goal Mode does not require the retired automatic Planning/Directory layer.

## Completion and recovery

A normal assistant reply does not complete the goal. In the default finish mode, the agent uses `relay_goal` to report completion with a summary and supporting evidence. If you saved criteria, it must address every criterion with evidence. If you left criteria empty, it must explain why its chosen scope sufficiently covers the whole objective. BLACKICE marks the goal **Completed** only after the accepted report's run finishes successfully.

In ongoing mode, the agent cannot mark the goal complete. A finished batch remains progress toward the goal. You can still pause or stop it, and deadlines, turn limits, and actual execution failures retain their normal behavior. Reaching a limit does not claim the whole objective was achieved.

Completion evidence and the scope explanation are saved in the goal details. They are the agent's claims, with tool results available for review; checking that every criterion was addressed does not prove each claim is true. BLACKICE does not run a separate judge. Before the run finishes, new directions, edits to the objective or completion settings, and further ordinary tool actions invalidate its pending completion report. Existing completed goals stay completed after an upgrade.

Other states explain why work is not currently advancing:

| State or situation | What happens next |
| --- | --- |
| **Waiting** | BLACKICE waits for a known active run or a saved retry time, then continues without spending model turns just to poll. |
| **Needs attention** | Three consecutive execution failures with the same recorded error can pause progress. Review the error, make the needed change, and turn the goal on again. |
| A sign-in or other human step is needed | Complete the stated step, then resume. The agent should recheck the current state and continue from the first unfinished step. |
| **Interrupted** after restart | BLACKICE ended without quitting normally during a turn. Review the saved results, then resume. |

Quitting or restarting BLACKICE during a Goal turn records that turn, and the next start continues that Goal; saved results are checked before an uncertain action is repeated. Goals that were paused, stopped, blocked, or already Interrupted do not start. A goal also recovers when its previous run ended successfully at a known stopping point. Other unfinished, failed, cancelled, or uncertain work, such as after a crash, becomes Interrupted; a missing wait dependency can have the same result. A valid saved completion report can also be recovered.

Goals handle ongoing work. The old Cronjobs executor is retired; saved schedules and results are available under **Config → Storage & Data → Open saved schedule history**. Goals do not launch a closed app or recreate old calendar, interval, or webhook triggers. Use a new chat for unrelated work.

## Chat commands

| Command | Action |
| --- | --- |
| `/goal <objective>` | Replace any previous goal and start a new turn allowance. |
| `/goal`, `/goal status`, `/goal show` | Show the saved goal and its status. |
| `/goal pause` | Pause the current run and automatic continuation. |
| `/goal resume` | Resume with a fresh allowance. `/goal continue` and `/goal unpause` are aliases. |
| `/goal clear` | Remove the saved goal. |
| `/goal -- <objective>` | Treat the following text as an objective, even if it begins with a control word. |

Use **Edit goal** to change an existing goal without replacing it.

## Direct-tool reference

A connected assistant can use the same goal service through BLACKICE's direct tools. Setting or resuming an idle goal, or updating an enabled one, can start the model selected for that conversation.

### Existing conversations

Use `blackice_goal`. Every action requires a stable `requestId` and the actual saved `conversationId`.

```json
{
  "requestId": "goal-example-set-001",
  "conversationId": "saved_conversation_id",
  "action": "set",
  "objective": "Fix the reported bug, run the relevant checks, and summarize the verified result.",
  "maxTurns": null
}
```

Read with `action: "get"` before changing a saved goal, and pass its current `revision` as `expectedRevision`. After a conflict, read again before preparing another change.

| Action | Effect |
| --- | --- |
| `get` | Read the goal, revision, state, and latest reason. |
| `set` | Replace the goal and start a new allowance. |
| `update` | Edit the goal while preserving its current allowance and status. |
| `pause` | Interrupt the current run and pause continuation. |
| `pause_after_turn` | Let the current turn finish and prevent the next automatic turn. A subsequent progress checkpoint asks the agent to hand off at the next safe stopping point. |
| `resume` | Resume with a fresh allowance. |
| `clear` | Remove the goal without cancelling a run already in progress. |

For `pause`, pass the observed `currentRunId` as `pauseRunId`. For pause/resume, the optional `expectedControl` identifies the observed goal using `goalId`, `generation`, `status`, and `runId`; it allows the host to recognize that goal even when progress updates advance its revision. Copy those values from the current result.

A pause records its target before requesting interruption. Wait for `pauseRequest.settled`; its status changes from `pausing` to `paused`. Resume is unavailable while the run is still stopping. Repeating the same control request does not interrupt a later resumed turn.

### New conversations

Use `blackice_start_chat` with an explicit `goal` object:

```json
{
  "requestId": "goal-example-start-001",
  "message": "Fix the reported bug, run the relevant checks, and summarize the verified result.",
  "goal": {}
}
```

The message becomes the objective. Omitting `goal` leaves Goal Mode off; `goal: {}` enables it with unlimited turns. Use `"goal": {"maxTurns": 5}` for a five-turn allowance. Supply a configured `model` ID or omit it to use the current default.

The internal `relay_agents` start action also defaults to manual execution; `autonomous: true` enables autonomous child runs. Resume an existing goal through `blackice_goal`, rather than starting another chat.

### Limits, deadlines, and saved results

| Field | Meaning |
| --- | --- |
| `completionMode` | `objective` allows completion when the whole objective and criteria are met. `manual` keeps working until stopped or an existing limit is reached; it adds no action approvals. Omission on update preserves the saved mode. |
| `completionCriteria` | Optional array of plain-language requirements. Omission on update preserves them; `[]` clears them. The agent reads stable IDs in `completionChecklist` and supplies `criteriaEvidence` for every current criterion. With no criteria, completion requires `scopeRationale`. |
| `maxTurns` | Positive integer, or `null` for unlimited. On update, omission keeps the current limit; `null` removes it. |
| `deadlineAt` | Absolute ISO 8601 time with `Z` or a UTC offset. An explicit value takes priority over a time phrase in the objective. |
| `deadlineTimeZone` | Original zone, supplied with an explicit `deadlineAt`. The editor displays the stop time in the computer's local zone. |
| `deadlineAt: null` | Explicitly remove the deadline. A later ordinary edit containing an old "until" phrase does not restore it. |

The deadline is separate from the internal relative `maxMinutes` allowance. The host checks it after asynchronous preparation, before provider turns and delegated workers, before dispatching contained-browser actions, and before accepting goal progress or completion.

Completion claims must match the current goal, directions, and run. A claim or recorded finish at or after the deadline cannot establish timely completion; the late evidence is retained. A claim and finish both recorded before the deadline may be recognized when the completion notification arrives later. Goals already marked Completed keep that status after restart.

While the app is running, an elapsed-time clock also detects expiry if the system clock moves backward. Once expiry has been saved, a later clock rollback does not make the goal resumable. A clock change during shutdown cannot be reconstructed reliably from these records; system time still matters.

Use one `requestId` for one exact action. After a lost response, inspect the saved job. If no job ID was received, recover with the same ID and identical arguments only on the same connection grant. A new grant does not share that request's duplicate-prevention record.

A successful direct job or returned run ID means the request was accepted, not that the goal is finished. Read `blackice_get_job` for the action result, `blackice_get_run_result` for a run, and `blackice_goal` with `action: "get"` for the goal's current status. Progress counters used for diagnostics do not add a hidden turn limit.

Implementation: [goal service](../lib/conversation-goals.mjs), [direct-tool contract](../lib/conversation-goals-direct-tool.mjs), [deadline handling](../lib/goal-deadline.mjs), and [Goal controls](../public/next/chat/goals.mjs).
