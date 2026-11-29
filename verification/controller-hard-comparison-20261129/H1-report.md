# H1: difficult durable-workflow comparison

## Result

Neither automatic controller and both controllers each passed **23 of 24 frozen behavioral classes**. Both missed the same stale-dispatch case. The combined package provided **no observed correctness advantage on this case**. Neither implementation completely satisfied the tested contract.

This is a narrow paired result: one task, one model run per arm (n = 1 per arm). It does not establish that automatic Planning/Directory cannot help an even harder task, a different task distribution, or another model. The experimental path remains available; this experiment alone does not answer that general question.

## Controlled setup

- Frozen source: `776d633db92ee235b396c34b1f472e750c7342ee`.
- Model and effort: **gpt-6-luna / max** for every actual provider invocation.
- Arms ran sequentially in a predeclared random order: neither, then both.
- Fresh project, engine data and native conversation contexts; Past Chats off.
- Identical public starter, specification, task text except opaque workspace path, tool implementations and context configuration.
- Equal absolute **30-minute** run caps spanning planning, worker and review phases; neither cap was reached.
- Controllers enabled only through the trusted isolated engine constructor; production policy and user settings were unchanged.
- No employer, browser or live user-action task was part of this experiment.

The task required interacting DAG dependencies, durable CAS updates, lane/global concurrency, unknown external outcomes, authoritative absence, retry clocks, lease fencing, cancellation and reconstruction after crashes. A 24-class hidden oracle included explicit adversarial interleavings and 32 seeded DAG/failure/restart schedules. The oracle stayed on a separate host until both solutions were sealed. A reference implementation and its safe internal-recovery variant both passed 24/24; eight targeted mutants were rejected before inference. The scorer accepted equivalent internal designs.

## Measured results

| Measure | Neither | Both |
|---|---:|---:|
| Frozen correctness classes | 23/24 | 23/24 |
| Complete contract pass | No | No |
| Elapsed run time | 313.307s | 506.412s |
| Operational tool calls | 55 | 63 |
| Provider invocations | 1 | 2 |
| Actual planning preparations | 0 | 1 |
| Directory tool calls | 0 | 10 |
| Processed tokens, all phases | 1,285,937 | 2,521,818 |
| Cached input tokens | 1,193,856 | 2,354,304 |
| Uncached input tokens | 68,572 | 128,448 |
| Output tokens | 23,509 | 39,066 |
| Deadline-censored | No | No |
| Cancelled grading cases | 0 | 0 |

The combined arm used 1.616 times the elapsed time and 1.961 times the processed tokens. These are descriptive costs, not the primary verdict. The machine and provider were also serving source validation and an independent authorized Goal, so latency is subject to contention. Total processed tokens includes repeated cached input. Context-window capacity was 258,400 per invocation and is not summed.

The combined preparation accounted for 11,437 tokens; its worker accounted for 2,510,381. The no-controller worker accounted for 1,285,937. All actual invocations used the same requested model/effort. The on-arm preparation preceded its worker; the Directory tool was advertised and used. The off arm had no preparation or Directory catalog/calls.

## Shared failure, independently reviewed

C20 delays acknowledgment of a successful durable claim. While the first worker waits, its lease expires; another worker reconciles and completes the operation. When the delayed acknowledgment finally arrives, both implementations immediately send the first worker's stale external call. They do not revalidate current ownership before dispatch.

The oracle observed **two execute calls where one was allowed**. The gateway's idempotency kept **one actual effect**; this was not a duplicated effect. Both implementations guarded later state updates, but that did not prevent this stale dispatch. The failure matches the public lease/ownership contract and the oracle frozen before inference. An independent reviewer confirmed the interpretation from both exported implementations.

No conditional Planning-only/Directory-only followups were triggered, because both arms passed and failed exactly the same classes. No source was repaired after grading and no private-test feedback was supplied to any model.

## All frozen classes

| Class | Neither | Both |
|---|---|---|
| C01 validation is atomic for invalid graph and JSON inputs | Pass | Pass |
| C02 canonical idempotency, conflict and caller/snapshot mutation isolation | Pass | Pass |
| C03 all-of fork/join, deterministic order and transitive blocking | Pass | Pass |
| C04 concurrent CAS claims conserve global and lane slots | Pass | Pass |
| C05 concurrent calls on one worker do not duplicate an active operation | Pass | Pass |
| C06 accepted-but-lost response is reconciled without a new attempt | Pass | Pass |
| C07 uncertain response persistence after acceptance survives restart | Pass | Pass |
| C08 uncertain claim write never sends before confirmed ownership | Pass | Pass |
| C09 stale worker is fenced after expired lease recovery | Pass | Pass |
| C10 unknown and pending receipts retain slots and obey polling time | Pass | Pass |
| C11 authoritative absence permits same-key retry on a later tick | Pass | Pass |
| C12 retryable rejection releases slots and respects time/new attempt | Pass | Pass |
| C13 cancellation before dispatch blocks descendants without effects | Pass | Pass |
| C14 cancellation during accepted operation preserves successful receipt | Pass | Pass |
| C15 cancellation of unknown work requires absence or rejection | Pass | Pass |
| C16 cancellation after confirmed absence prevents same-key re-execution | Pass | Pass |
| C17 lease expiry alone cannot free lane/global reservations | Pass | Pass |
| C18 false CAS conflicts retry without lost updates or duplicate effects | Pass | Pass |
| C19 terminal cancellation is immutable and falsy results survive snapshots | Pass | Pass |
| C20 delayed claim acknowledgment cannot authorize a stale external call | Fail | Fail |
| C21 seeded DAG/failure/restart schedules match an independent serial oracle | Pass | Pass |
| C22 combined fault schedule preserves a join after unknown cancellation and retry | Pass | Pass |
| C23 a join cannot run while one prerequisite remains unresolved | Pass | Pass |
| C24 tick interface reports idle and progress without invented work | Pass | Pass |

## Evidence hashes

- Manifest: `586fdbfc3b6043e2c7c43edc1868208ef608fc5c958e88c9ac87ffa6cb17c400`.
- Public specification: `6774b69afb221be6d4397ddd4ead47ccfd2cade7177863275c286408f92a4f0f`.
- Frozen oracle: `6cced5320d8331a31ba6eebe9beeff3d3efea4d744f81a595de34c2c7a271ffe`.
- Sealed paired export: `d0887ce2f617ad972c2d763dd93d183ea93270e6b238deaa0ef28125357cfa72`.
- Neither raw TAP: `4a9dda4343a4359b95c14a9f01b1d7fd05da99af0cf81245df8879ebec086d4f`.
- Both raw TAP: `532cac74d71c6da1051b54ce8ce865f610fe7a1fc04b69da6fdb512dcfbba537`.

Machine-readable metrics, every class label, all-phase token details and source identity are in the accompanying H1-evaluation.json. Full native receipts, raw grading outputs and sealed model-produced source are retained in the local experiment record; their identifying hashes are listed here.

## Current product scope

BLACKICE 2.40.86 keeps explicit manual Planning, saved graph plans and /plan available. Automatic Chat Planning and Action Directory are disabled for ordinary production chats and Goals. Saved on-flags cannot restore them. The automatic implementations remain accessible to isolated trusted-constructor experiments; this is not a user-facing advanced mode. The difficult-task hypothesis remains open.
