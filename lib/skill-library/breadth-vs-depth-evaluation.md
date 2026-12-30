# Breadth vs. Depth Evaluation

Match the shape of your evaluation (wide and shallow vs. narrow and deep) to the kind of problem you are trying to uncover, rather than assuming a larger multi-case check is automatically more informative.

## When to Use

- Whenever a broad sweep only exercises the opening step or entry gate of a multi-stage process or system.
- When deciding how to measure real progress across coupled stages, handoffs, or ongoing interactions.
- Whenever tempted to treat a high surface pass rate across many cases as proof that the whole process works.

Do NOT use for simple single-stage checks with no downstream handoffs or coupled steps.

## Principles

1. **Entry-gate breadth is not end-to-end depth.** Checking many cases at their opening step, intake, or initial qualification measures surface readiness, not whether later coupled stages work together.
2. **Coupled failures hide behind sustained traversal.** Interactions across handoffs, exceptions, changing state, and downstream dependencies only surface when you follow a representative case all the way through real use.
3. **Broad sweeps have a specific job.** Use wide checks to map population-level surface issues, spot common entry failures, and guard against regressions after a change — not as the sole driver of deep work.
4. **Deep traversal has its own bias.** Following one case end-to-end exposes interrelated mechanics quickly, but risks overfitting to that case's quirks unless periodically cross-checked against a broader set.
5. **Alternate intentionally between depth and breadth.** Go deep when you need to uncover coupled downstream behavior; go wide when you need population coverage or regression assurance.

## Method

1. Name the failure class you are currently trying to observe:
   - Surface or entry-gate issues across varied inputs -> run a wide, shallow sweep.
   - Coupled downstream behavior, multi-step handoffs, or real-use interactions -> run a narrow, deep traversal on one representative case.
2. Audit how far your current check actually reaches:
   - Inspect what stage each checked case stops at (only initial setup/entry, or full execution through exceptions and final outcomes?).
   - If a broad check looks green only because every case stops at the opening gate, do not treat that pass rate as proof of end-to-end health.
3. Close the loop in the opposite direction:
   - After a deep fix resolves a coupled chain on one case, run a wider check to confirm no regressions and see which other cases now unlock.
   - After a wide sweep shows most cases clearing the opening gate, pick one substantive case and push it all the way through rather than chasing the last entry-gate outlier indefinitely.

## Warning Signs

- Celebrating high pass rates across many cases when every check stops at intake, startup, or the first visible step.
- Spending disproportionate effort fixing the last outlier in a wide entry-gate sweep while never tracing downstream steps on the cases that already pass.
- Assuming a larger batch check is always better than a deep end-to-end trace on one complex case.
- Tuning exclusively for one deep case without ever checking whether the fix holds across sibling cases.

## Example

A team is validating a new workflow or replacement process across twenty real cases.

- **Wrong:** Checks all twenty cases at the initial intake step, sees nineteen pass, and spends days fixing the twentieth intake edge case without ever following a single case through execution, exceptions, and completion.
- **Right:** Uses the wide intake check to verify baseline entry and catch regressions, then selects one representative case and traces it end-to-end through every downstream handoff and exception before re-running the broader check.
- **Boundary:** For an independent single-step check with no downstream handoffs or coupled stages, a wide representative sample directly measures what matters.
