# Problem Structure Before Execution

Prevent premature collapse into fluent production by modeling what actually governs a problem before making high-leverage commitments.

## When to Use

- Open-ended, multi-part, or high-leverage tasks where early structural choices are expensive to unwind.
- Tasks anchored to an existing baseline, reference, or implicit quality standard where preserving or exceeding what works matters more than checking off a list of parts.
- Any moment you feel pulled to start producing output immediately after skimming inputs or collecting a list of components.

Do NOT use on transparent, low-leverage, or cheaply reversible tasks where trying and revising costs less than upfront analysis, or where deeper framing will not change your first concrete move.

## Principles

1. **Enumeration is not decomposition.** Listing parts, features, facts, or requirements tells you what is present, not how the system works, what its center of gravity is, or which property is load-bearing.
2. **Model the invariant before changing the surface.** Before altering style, wording, architecture, or form, identify what actually produces quality or effectiveness in the problem space so surface originality does not silently erase core strength.
3. **Anchor key parameters in observation, not plausibility.** Models readily invent values, rules, or trade-offs that sound coherent in prose or code while diverging sharply from reality. Measure or observe the governing baseline before tuning from intuition.
4. **Separate structural alignment from local competence.** Clean execution, passing checks, and polished details verify internal consistency of the path you chose, not that you chose the right problem structure.
5. **Commit proportionally to reversibility.** Use progressive, testable vertical slices when uncertainty is structural. Avoid big-bang commitments that bury the primary user-facing or outcome-defining element until late in execution.

## Method

Before locking in an approach on a nontrivial task, run a brief metacognitive gate:

1. **Name the center of gravity:** State in one sentence what the core job or governing objective actually is, distinct from supporting machinery. Verify your execution order puts that center first rather than last.
2. **Identify the load-bearing invariants and the primary failure mode:**
   - What 2 to 4 properties actually determine whether the outcome is genuinely good rather than merely complete?
   - What is the sharpest known weakness, bottleneck, or failure mode in the problem space that a naive solution would reproduce or amplify?
3. **Check your grounding:** For each load-bearing property or parameter, mark whether it is *observed/measured* or *assumed from intuition*. Resolve any high-leverage intuition before building on top of it.
4. **Test the core structure before scaling:** Validate a thin slice of the primary mechanism against the real success standard (or baseline) before investing in breadth, polish, or auxiliary verification.
5. **Audit framing mid-flight:** When you notice heavy effort going into fixing edge cases, optimizing proxies, or polishing secondary layers, pause and ask: *Did I ever verify the core structural assumption this work rests on?*

## Warning Signs

Stop and re-examine problem structure if you catch any of these live reasoning habits:

- **Catalog-as-understanding:** "I have the full list of components/requirements, so the design is set."
- **Surface-change bias:** "The existing version looks like X, so I will make mine look like Y to differentiate it" without analyzing how X achieved depth or effectiveness.
- **Inverted build order:** "I will build the underlying infrastructure or secondary pieces first and get to the main thing later."
- **Plausibility tuning:** "These numbers, rules, or thresholds feel reasonable; I will adjust them later if needed."
- **Proxy complacency:** "All my internal checks pass and edge cases are clean, so the result must be strong."

## Example

An agent is asked to overhaul a complex workflow or system without losing what currently makes it effective.

- **Wrong:** Skims the inputs for five minutes to inventory every component, picks a clean new structure, spends most of its budget building infrastructure and verifying internal consistency, and only discovers after external feedback that it sidelined the primary use case, lost the original's craft, and worsened its biggest flaw.
- **Right:** Pauses before committing to identify the single center of gravity, observes what actually drives quality and where the worst friction lives, tests a thin slice of the core experience against that baseline, and expands only once the structure holds.
- **Boundary:** If the user asks for a localized, easily reversible edit to a well-understood part, skip the structural gate and execute directly.
