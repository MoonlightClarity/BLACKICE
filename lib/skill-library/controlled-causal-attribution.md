# Controlled Causal Attribution

Use when measuring whether a specific change actually caused an observed improvement or regression across multi-round evaluations.

## When to Use

- Evaluating progress against noisy metrics, multi-round baselines, or external reference benchmarks.
- Whenever attribution is confounded (multiple changes landed together, results are compared against an older table, a metric has run-to-run variance, or a delta is unexpected).

Do NOT use for simple, isolated fixes with a direct deterministic pass/fail check.

## Principles

1. Never attribute gains against a stale baseline. Comparing a new result against a table from an earlier round conflates prior changes, environment drift, and random noise with your latest change.
2. Verify version freshness before measuring. Confirm the exact version being evaluated matches your latest changes before blaming a failure or crediting a win.
3. Align references and measure the noise floor. Confirm your reference benchmark matches the same version, framing, and timing as your test case, and run an unchanged baseline more than once when non-determinism is possible so you know the noise floor before interpreting small deltas.
4. Isolate causality with a minimal A/B toggle when confounded. When multiple changes overlapped or a delta looks suspicious, compare the exact same current state with only the candidate change toggled off on the same live evaluation, and report zero-delta findings honestly.

## Method

1. Before attributing a change to a measured delta, confirm the evaluated artifact/version reflects your exact current edits.
2. Check reference alignment: verify the reference output and test input share the same version, scope, and timing/framing.
3. If the metric can vary between runs, establish the repeatability noise floor on an unchanged build before interpreting small movements.
4. Whenever attribution is ambiguous or confounded (stale baseline, bundled changes, unexpected jump), run a minimal A/B comparison (current state vs. only the new change disabled on the same live harness) and record the honest delta.

## Warning Signs

- Crediting a new change for a metric jump compared against an old summary table without verifying what version produced the old number.
- Treating tiny run-to-run fluctuations as real gains or regressions without knowing baseline variance.
- Blaming your work for a mismatch against a reference produced under a different version, period, or framing.
- Smoothing over a zero-delta result instead of reporting it honestly and diagnosing why.

## Example

After revising a workflow or model, an evaluation score rises from 5% to 11% compared to last week's summary report.

- Wrong: Credit the latest revision with a 6-point win without checking what produced last week's 5%.
- Right: Confirm the evaluated version is fresh, run a controlled A/B check with only the latest revision removed on the same live test set, discover both score 11% (the jump came from an earlier unrecorded change), and report a 0.0 delta honestly.
- Boundary: For an isolated, deterministic fix whose unit check fails cleanly before and passes after, running a full A/B toggle is unnecessary overhead.
