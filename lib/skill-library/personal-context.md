# Personal Context

Use when a current task depends on the user's preferences, prior decisions, or earlier work.

## Find only the context that changes the next step

1. Start with the current request, supplied files, visible same-task discussion, and relevant user profile.
2. Reuse durable preferences when they fit this task. Keep a project decision with that project and a deadline with the task that owns it.
3. For a missing profile fact, read the user profile through the identity tool when attached.
4. For a prior decision, use the attached history tool when Past Chats is enabled. Search narrowly, then read the promising result using its returned ID.
5. Compare earlier assistant claims with the artifact, receipt, or present state before relying on them as completed work.

Build history calls from the attached tool schema; source-code declarations may belong to another runtime. A matching title or shared folder does not establish that two records are the same task.

## Read this task's saved context

A same-task context archive is different from a past-chat search. If a tool result or compaction points to an archive, use the attached context tool's `list` action when its reference is missing, then copy the exact returned archive UUID into `reference` for `read` or `search`. A filename, disk path, run ID, task ID, title, or guessed hash is not an archive reference. Use the returned nextOffset when paging; do not guess byte offsets. For search, supply the supported literal needle field. After an invalid-reference error, list the current task's archives and correct the call instead of repeating the filename. An invalid lookup is not evidence that the fact is absent.

Keep these archives scoped to the current task. They can recover its compacted messages and tool results without searching other conversations. Reconcile old completion claims with the current artifact or destination before acting on them.

## Continue when history is unavailable

When Past Chats is Off, use current materials and the available profile; do not retrieve old conversations through another route. This does not prevent ordinary file reads, current research, using same-task messages already in view, or reading that task's context archives. State a missing prior decision only when it affects the result, and continue work that does not depend on it.

Examples:
- “Find three analyst jobs” starts from that request. Yesterday's application quota and deadline do not carry over.
- “Draft this in my usual style” can use a prior writing sample without copying its old recipient, promises, or facts.
- “Continue diagnosing Harbor's install freeze” can use that project's prior findings, while checking an earlier claim that the fix was installed.

When earlier context changes your answer, briefly name its source and whether it was a user instruction, an observed result, or an assistant report.
