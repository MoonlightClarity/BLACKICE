# Evaluate code review feedback

Use when a reviewer has already commented on a change. Work from the comments, the revision they refer to and the current diff.

1. For each substantive comment, identify the behavior the reviewer predicts, the input or caller affected, and the proposed remedy. Check whether a newer commit already addressed it. Group comments that describe the same defect.
2. Inspect the current contract and affected callers. Try the smallest observation that would distinguish an actual defect from an assumption. A preference about naming or style can be resolved from the project's conventions.
3. For a supported finding, fix the underlying issue when implementation was requested and rerun the relevant check. A valid diagnosis can have a proposed fix that breaks another caller. Preserve that caller and explain the adjustment.
4. For a disputed comment, show the concrete evidence on which the decision turns. If evidence is incomplete, name the missing case and make progress on the other comments.
5. Account for each thread with its disposition, patch or location, and observed result. Draft a reply when requested. Post or resolve threads when the user has asked for that action.

For example, before removing an apparently unused fallback, find which persisted versions can reach it. An older fixture that still reads through the fallback gives the reviewer a reproducible reason to retain it.
