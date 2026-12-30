# Break Diagnosis Read Loops

Once a root cause is localized and the change is cheaply reversible, apply the smallest clean adjustment and let direct feedback reveal any remaining coupling instead of chasing 100% mental certainty through endless upfront inspection.

## When to Use

- Whenever you notice repeated commentary like "the cause is clear, let me check one more detail before acting" on a cheaply reversible change.
- When long sessions or context resets cause re-reading the same background material without trying a concrete adjustment.
- When a localized issue touches shared rules and you feel pulled to inspect every indirect neighbor before testing a clean working-copy trial.

Do NOT use to rush irreversible, external, destructive, or high-stakes actions that genuinely require exhaustive pre-flight verification.

## Principles

1. **Upfront inspection has sharply diminishing returns after localization.** Once you know the owning step and underlying cause, one concrete trial of a reversible change yields more truth than ten more passive reads.
2. **Reversible changes are probes, not final commitments.** On a draft, working copy, or reversible local setup where rollback is cheap, making a focused adjustment and observing the live result is faster and more accurate than trying to trace every downstream ripple in your head.
3. **Resets amplify inspection loops.** In long sessions, pausing repeatedly to "verify one more detail" invites interruptions or context loss that wipe out earlier findings and restart the same reading cycle from zero.
4. **Separate reversible trials from high-stakes commitments.** Fast act-and-verify applies to cheaply reversible work — never to irreversible external actions, destructive operations, or costly commitments.

## Method

1. Check the action's reversibility and blast radius:
   - If irreversible, externally visible, or high-stakes -> stay in upfront verification until every load-bearing precondition is confirmed.
   - If cheaply reversible (working copy, draft, or easily undone local change) -> set a strict cap on further inspection.
2. Apply the localization gate:
   - As soon as you have identified the root cause, the owning layer or step, and the exact target to change, stop gathering peripheral context.
   - Make the smallest clean adjustment that addresses the mechanism.
3. Let direct observation supply the remaining coupling:
   - Check the live outcome immediately after the adjustment.
   - If a secondary dependency or side effect surfaces, address it using concrete observed evidence rather than speculating upfront.
   - If the trial reveals a deeper structural issue, revert cleanly and redesign using the newly observed facts.

## Warning Signs

- Declaring "the root cause is now clear / I have the full picture" across two or more consecutive steps while still only reading or checking background details.
- Re-reading the same reference, rule, or section after an interruption or reset without having applied a single concrete change.
- Expanding your inspection list to check every indirect neighbor before testing a localized, easily undone adjustment.
- Feeling that one more background check will eliminate all risk of an unexpected snag on a reversible working copy.

## Example

Someone localizes why a recurring process, model, or draft is producing the wrong outcome and has a safe working copy to test a fix.

- **Wrong:** Spends fifteen consecutive steps declaring the cause pinned while reading every adjacent reference and edge rule to be 100% sure nothing else will shift, never trying a single adjustment before time runs out.
- **Right:** Confirms the governing rule and target step, applies the smallest clean reversible adjustment on the working copy, observes the outcome immediately, and uses any concrete discrepancy to refine the rest.
- **Boundary:** When preparing an irreversible commitment, external publication, financial transfer, or destructive change, exhaustive upfront verification before acting is the right discipline.
