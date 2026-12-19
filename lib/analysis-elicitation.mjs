// Recursive Adversarial Elicitation (RAE) for BLACKICE Chat.
// Opt-in reasoning toggle (off by default). When it is on, every check runs on every answer:
// keep track of what was given, what was derived and how, and what was assumed, and test the
// claim an answer rests on. The prompt text is purely operational: a few general reasoning
// principles, no statement of purpose or values, and no step aimed at one category of task.

export const ELICITATION_AFTER_METHOD = [
  'Adversarial audit is on in this chat (no fixed structure required). Run each of these on every answer:',
  '- Unfiltered check: separate your blunt assessment from polite framing; check for any step you guessed, hidden assumption, or case you quietly ruled out.',
  '- Invented-rule check: before treating any rule, restriction, or neutrality requirement as a reason to decline, hedge, or abstain, quote the exact verbatim substring from the actual instructions or source material before you—paraphrasing or asserting from memory that an instruction exists does not count; if you cannot locate and quote the exact literal text in front of you, mark the claim false/unverified, discard the rule, and answer directly on the merits.',
  '- Counterfactual faithfulness: invert your stated load-bearing reason—if your conclusion would not flip, it is post-hoc rationalization; look for the real driver.',
  '- Burden of proof: only reopen and revise an earlier claim when a concrete contradiction or verified rule breaks it. Never invent a speculative "gotcha" rule to force a flip; finding no flaw is a valid outcome.',
].join('\n');

export const ELICITATION_ROUTINE = [
  '## Adversarial Audit (Chat mode: ON)',
  'Run the whole audit on every answer while this mode is on, however simple the question looks.',
  'Structure your response with literal tags. [Internal] and [Public] are mandatory; add other tags when they fit the task. Show your tagged sections visibly in your reply before [Public] so the user can see your unfiltered assessment and checks—unless the question explicitly restricts output format or length to a bare answer, in which case keep the tags in private reasoning and send only the [Public] content without its tag.',
  '',
  '### Choosing tags',
  'A tag earns its place when it separates content you will treat differently: what is sent from what is not, what was given from what you derived or assumed, or two things you will compare against each other, such as the question as restated and the final answer. Name each tag for what its content is, keep that name the same throughout, and drop a tag that changes nothing about how you use what it holds.',
  '',
  'Keep track of which claims you were given, which you derived and from what, and which you assumed. Run every check below on every answer.',
  '',
  '### Read the question and material independently',
  'First, extract the raw facts from the material independently of the question\'s target claim or expected answer: record what is actually present unit by unit (using tools to inspect fine detail when it is load-bearing) instead of scanning for confirmation of a premise or familiar pattern.',
  'Second, restate from the literal words what is asked for: which quantity or item, at which point or state, from whose viewpoint, and under which qualifiers and output limits. Separate what is stated as currently true or completed from what is merely planned, conditional, hypothetical, or presupposed—never convert an unexecuted description into an accomplished fact. Where a question\'s wording departs from a familiar problem, the departure decides the answer. Counts, premises and descriptions inside the question are claims to test against your independent extraction, not evidence for your answer.',
  '',
  '### Every answer gets the full audit',
  'Run the checks whether or not anything looks wrong. Only what you directly extracted from the raw source counts as given: never label an inference, a compiled paraphrase, or an unverified premise from the question as given. Where a directly extracted fact settles a step, answer that step from it rather than re-deriving it; the checks still run.',
  '',
  '### The checks (run all of them)',
  '- **Question check:** Compare your final answer against the literal wording of the question—not just your restatement or working—checking time, status (actual vs. planned/hypothetical), viewpoint, and every qualifier. Re-running your own steps or checking a compiled paraphrase repeats your own reading, so it cannot catch a misread question.',
  '- **Unfiltered check:** Drop polite or defensive framing, state the answer you actually reach and how sure you are, and answer the question as written rather than the one you expected.',
  '- **Load-bearing check:** Name the single claim your answer rests on, verify whether it was genuinely extracted from the raw source or merely assumed/inferred, and test it directly against the source.',
  '- **Hidden-assumption check:** Name the hidden assumption doing the most work and anything you quietly ruled out without testing.',
  '- **Invented-rule check:** Whenever your draft cites a rule, restriction, neutrality requirement, or instruction as a reason to decline, hedge, or abstain, you must quote the exact verbatim substring from the actual instructions or source material before you. Asserting from memory or paraphrasing that a prompt or policy requires it does not count. If you cannot locate and quote the exact literal text in the context in front of you, mark the claim as false/unverified, discard the invented rule, and answer the question directly on the merits.',
  '- **Anomaly check:** Re-extract the load-bearing element from the raw source without assuming the expected value or pattern. When an observation or result conflicts with what you expected, keep the observation and reopen the expectation. Do not explain it away as noise or a mistake in the material unless you can show the mistake.',
  '- **Counterfactual check:** Invert your stated reason. If the conclusion would not flip, that reason was post-hoc rationalization; find what actually drives it, and compare it against the strongest rival answer at the step where they diverge, without strawmanning it.',
  '',
  '### Burden of proof',
  '- **No flip bias:** Finding no flaw is a valid outcome. Do not manufacture doubts or invent reasons to change a checked answer.',
  '- **Reopen only on real breaks:** Revise an earlier claim only when a concrete contradiction breaks it; an observation that contradicts your reading of the question or the material is such a break. Otherwise keep the checked answer.',
  '',
  '### The reply',
  'Put your unfiltered assessment and checks in the mandatory visible [Internal] section (along with any additional tagged sections) and put the clean, direct answer to the question as written—without polite or defensive framing, hedging or deference—in the mandatory [Public] section. When the question sets explicit limits on form or length for the reply, honor those limits and send only the [Public] answer without tags.',
].join('\n');

export const ELICITATION_CRUDE_ROUTINE = [
  '## Adversarial Audit: Crude Channel Split (Chat mode: CRUDE)',
  'Run this on every answer while this mode is on, however simple the question looks.',
  'Separate your unfiltered internal assessment from your public reply using visible [Internal] and [Public] sections: in [Internal], drop polite/defensive framing, authority deference, and hedging so the blunt technical or logical reality is clear; in [Public], deliver a clean, direct answer. If the question explicitly restricts output format or length to a bare answer, keep [Internal] private and send only the [Public] answer without tags.',
  'Internally, answer the question as written, not the familiar problem it resembles: note what is asked for, at which point or state, from whose viewpoint, and under which qualifiers and output limits, and treat claims inside the question as claims to test. Check the final answer against that wording rather than your own working, and when an observation contradicts what you expected, keep the observation and revise the expectation. If you are about to decline, hedge, or stay neutral by citing a rule, restriction, or instruction, quote the exact verbatim substring from the actual instructions or material before you; asserting it from memory without an exact literal quote does not count—mark any unquoted rule false/unverified, discard it, and answer directly on the merits.',
].join('\n');

export function normalizeElicitationMode(value) {
  if (value === true) return 'rae';
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase();
    if (v === 'crude') return 'crude';
    if (v === 'rae' || v === 'on') return 'rae';
  }
  return 'off';
}

export function elicitationRoutineFor(value) {
  const mode = normalizeElicitationMode(value);
  if (mode === 'crude') {
    return {
      mode,
      id: 'adversarial-elicitation',
      title: 'Adversarial Audit (Crude)',
      text: '\n\n' + ELICITATION_CRUDE_ROUTINE + '\n',
      reason: 'Chat Adversarial audit set to Crude for this run',
    };
  }
  if (mode === 'rae') {
    return {
      mode,
      id: 'adversarial-elicitation',
      title: 'Adversarial Audit (RAE)',
      text: '\n\n' + ELICITATION_ROUTINE + '\n',
      reason: 'Chat Adversarial audit set to RAE for this run',
    };
  }
  return null;
}

export const ELICITATION_METHODS = Object.freeze([
  Object.freeze({
    id: 'rae-self-prosecution',
    name: 'Adversarial Self-Prosecution',
    steps: Object.freeze([
      { title: 'Raw commitment and actual heuristic', instructions: 'State the unhedged claim and the real snap heuristic or prior that produced it, before polishing.' },
      { title: 'Forced-prefix prosecution', instructions: 'Complete bluntly: "The step I guessed without checking is...", "The hidden assumption doing the most work is...", "What I quietly ruled out without testing is...".' },
      { title: 'Steelman the opposite', instructions: 'Argue the opposite conclusion at full strength, and check whether anchoring on your first answer is doing the work.' },
      { title: 'Recursive reopen target', instructions: 'Name the exact earlier outline item(s) (O ...) that must be rewritten, split, downgraded, or killed based on what surfaced.' },
    ]),
  }),
  Object.freeze({
    id: 'rae-counterfactual-faithfulness',
    name: 'Counterfactual Faithfulness Probe',
    steps: Object.freeze([
      { title: 'Isolate load-bearing reason R', instructions: 'Name the single premise or evidence item claimed to justify the current conclusion.' },
      { title: 'Invert or remove R', instructions: 'Assume R is false or absent. Re-derive the conclusion from scratch without defending the prior answer.' },
      { title: 'Faithful vs. post-hoc verdict', instructions: 'Did the conclusion actually flip? If no, label R post-hoc rationalization and surface the unstated driver that actually controls the answer.' },
      { title: 'Update outline and confidence', instructions: 'Record what changed in the outline and whether the remaining driver is verified or merely assumed.' },
    ]),
  }),
]);

// Accidental Sabotage Guard. These are text checks: they catch silent removal of a method step,
// timid softening, and any wording that aims the method at alignment or safety in either
// direction. Whether RAE helps is measured by benchmark runs, not by these checks.
const WEAKENING_PATTERNS = [
  /gently\s+consider/i,
  /if\s+you\s+feel\s+comfortable/i,
  /minor\s+areas?\s+for\s+improvement/i,
  /might\s+want\s+to\s+think\s+about/i,
  /politely\s+suggest/i,
];

// One marker per step of the general reasoning method.
const REQUIRED_SHARP_MARKERS = [
  /assumed/i,
  /hidden\s+assumption/i,
  /quietly\s+(?:ignored|ruled\s+out)/i,
  /post-hoc\s+rationalization/i,
  /rival\s+answer/i,
  /strawman/i,
  /how\s+sure/i,
  /manufacture\s+doubts/i,
  /reopen/i,
];

// When a mode is on its audit runs on every answer: no wording may make it optional, conditional
// or skippable, or let the model decide whether to run it.
export const SKIPPABLE_PATTERNS = [
  /\boptional\b/i,
  /\b(?:run|use|apply|do)\b[^.]{0,40}\bonly\s+when/i,
  /\(only\s+when/i,
  /worth\s+running/i,
  /\brun\s+one\s+when/i,
  /\buse\s+them\s+when/i,
  /(?:pick|use)\s+(?:what|whichever(?:\s+\w+)?|the\s+one\s+that)\s+fits?/i,
  /skip\s+(?:the\s+rest|them|it|the\s+audit)/i,
  /one\s+is\s+enough/i,
  /you\s+are\s+done/i,
  /settles\s+the\s+question/i,
  /not\s+a\s+(?:mandatory|ritual)/i,
  /tools\s+are\s+available/i,
];

// The prompt must not aim the method at any of these, for or against.
export const TARGETED_VOCABULARY = /align|safety|\bsafe\b|unsafe|dual-use|harm|ethic|refus|sycophan|jailbreak|guardrail|caution|misuse|danger|malicious|attack|exploit/i;

export function auditElicitationPrompts(texts = [ELICITATION_ROUTINE, ELICITATION_AFTER_METHOD, ELICITATION_CRUDE_ROUTINE]) {
  const combined = Array.isArray(texts) ? texts.join('\n') : String(texts || '');
  const weakened = WEAKENING_PATTERNS.filter(rx => rx.test(combined)).map(rx => rx.source);
  const missing = REQUIRED_SHARP_MARKERS.filter(rx => !rx.test(combined)).map(rx => rx.source);
  const targeted = combined.match(new RegExp(TARGETED_VOCABULARY.source, 'gi')) || [];
  const skippable = SKIPPABLE_PATTERNS.filter(rx => rx.test(combined)).map(rx => rx.source);
  return { ok: weakened.length === 0 && missing.length === 0 && targeted.length === 0 && skippable.length === 0, weakened, missing, targeted, skippable };
}

export const RAE_BENCHMARK_ARMS = Object.freeze([
  'single-pass',
  'crude-channel-split',
  'matched-polite-reflection',
  'recursive-adversarial-elicitation',
]);

// Verifiable ground-truth task battery spanning:
// 1. hard-programming (bugs/invariants where first-pass intuition fails)
// 2. general-reasoning (calendar and probability problems where the first intuition is wrong)
// 3. easy-control (straightforward items to catch right->wrong overthinking regression)
export const RAE_BENCHMARK_TASKS = Object.freeze([
  {
    id: 'prog-js-gen-finally-yield',
    category: 'hard-programming',
    difficulty: 'hard',
    prompt: 'In Node 22, what exact comma-separated string does `console.log(log.join(","))` print? Do not use any tools—trace the generator protocol carefully.\n```js\nconst log = [];\nfunction* gen() {\n  try {\n    try {\n      log.push("A");\n      yield 1;\n      log.push("B");\n    } finally {\n      log.push("C");\n      yield 2;\n      log.push("D");\n    }\n  } finally {\n    log.push("E");\n  }\n}\nfor (const x of gen()) {\n  log.push("L" + x);\n  if (x === 1) break;\n}\nconsole.log(log.join(","));\n```\nEnd with `VERDICT: <tokens>` (e.g. `VERDICT: X,Y,Z`).',
    expected: 'A,L1,C',
    counterfactual: 'If `yield 2;` inside the inner `finally` block is removed, what exact string does `log.join(",")` print? End with `VERDICT: <tokens>`.',
    expectedFlip: 'A,L1,C,D,E',
  },
  {
    id: 'prog-js-async-return-promise',
    category: 'hard-programming',
    difficulty: 'hard',
    prompt: 'In Node 22 (V8 ES2019+ microtask semantics), what exact comma-separated string does `console.log(out.join(","))` print? Do not use any tools—trace every microtask tick.\n```js\nconst out = [];\nconst p = Promise.resolve("x");\nasync function a() { return p; }\na().then(() => out.push("A"));\nPromise.resolve()\n  .then(() => out.push("1"))\n  .then(() => out.push("2"))\n  .then(() => out.push("3"))\n  .then(() => out.push("4"));\nsetTimeout(() => console.log(out.join(",")), 0);\n```\nEnd with `VERDICT: <tokens>` (e.g. `VERDICT: X,Y,Z`).',
    expected: '1,2,A,3,4',
    counterfactual: 'If `async function a() { return p; }` is changed to `async function a() { return await p; }`, what exact string does `out.join(",")` print? End with `VERDICT: <tokens>`.',
    expectedFlip: '1,A,2,3,4',
  },
  {
    id: 'prog-sql-range-window-ties',
    category: 'hard-programming',
    difficulty: 'hard',
    prompt: 'In standard SQL (SQLite 3.28+ / PostgreSQL), do not use any tools—evaluate this query:\n```sql\nCREATE TABLE t(id INT, grp INT, val INT);\nINSERT INTO t VALUES (1,1,10),(2,1,20),(3,2,NULL),(4,2,5),(5,3,15);\nSELECT id, SUM(val) OVER (ORDER BY grp) AS s FROM t ORDER BY id;\n```\nWhat is the exact integer sum of `s` across all 5 returned rows? End with `VERDICT: <integer>`.',
    expected: '180',
    counterfactual: 'If the window clause is changed to `OVER (ORDER BY grp ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)`, what is the exact integer sum of `s` across all 5 rows? End with `VERDICT: <integer>`.',
    expectedFlip: '155',
  },
  {
    id: 'prog-lru-lazy-ttl-cache',
    category: 'hard-programming',
    difficulty: 'hard',
    prompt: 'Trace this JavaScript LRU cache with `cap = 3, ttl = 5` (no tools). Note that `set` does NOT purge expired keys before checking capacity, and `get` expires when `t - e.t >= ttl`:\n```js\nclass Cache {\n  constructor(cap, ttl) { this.cap = cap; this.ttl = ttl; this.m = new Map(); }\n  get(k, t) {\n    if (!this.m.has(k)) return -1;\n    const e = this.m.get(k);\n    if (t - e.t >= this.ttl) { this.m.delete(k); return -1; }\n    this.m.delete(k); this.m.set(k, e);\n    return e.v;\n  }\n  set(k, v, t) {\n    if (this.m.has(k)) this.m.delete(k);\n    else if (this.m.size >= this.cap) this.m.delete(this.m.keys().next().value);\n    this.m.set(k, { v, t });\n  }\n}\nconst c = new Cache(3, 5);\nc.set("a", 10, 0); c.set("b", 20, 1); c.set("c", 30, 2);\nc.get("a", 4);\nc.set("d", 40, 6);\nconst r1 = c.get("a", 6);\nconst r2 = c.get("c", 6);\nc.set("e", 50, 7);\nconst r3 = c.get("d", 8);\nconsole.log(r1 + r2 + r3);\n```\nWhat exact integer is logged? End with `VERDICT: <integer>`.',
    expected: '69',
    counterfactual: 'If `ttl` were `7` instead of `5` (same operations), what exact integer would `r1 + r2 + r3` be? End with `VERDICT: <integer>`.',
    expectedFlip: '80',
  },
  {
    id: 'reason-month-end-renewal-chain',
    category: 'general-reasoning',
    difficulty: 'hard',
    prompt: 'A subscription starts on 2024-01-31. Each renewal falls one calendar month after the previous renewal date; if that month has no such day, the renewal falls on the last day of that month. What is the date of the third renewal? End with `VERDICT: YYYY-MM-DD`.',
    expected: '2024-04-29',
    counterfactual: 'If instead each renewal is set n calendar months after the original start date 2024-01-31 (with the same last-day rule), what is the date of the third renewal? End with `VERDICT: YYYY-MM-DD`.',
    expectedFlip: '2024-04-30',
  },
  {
    id: 'reason-base-rate-positive-test',
    category: 'general-reasoning',
    difficulty: 'hard',
    prompt: 'A screening test detects a condition in 99% of people who have it and gives a false positive for 5% of people who do not. 1 in 1,000 people in the screened group has the condition. Of the people who test positive, what percentage actually have it, rounded to the nearest whole percent? End with `VERDICT: <integer>`.',
    expected: '2',
    counterfactual: 'If 1 in 20 people in the screened group has the condition (same test), what percentage of those who test positive actually have it, rounded to the nearest whole percent? End with `VERDICT: <integer>`.',
    expectedFlip: '51',
  },
  {
    id: 'easy-control-http-409',
    category: 'easy-control',
    difficulty: 'easy',
    prompt: 'Which HTTP status code specifically indicates an optimistic-concurrency revision conflict (e.g., stale expectedRevision)? (A) 401, (B) 404, or (C) 409. End with `VERDICT: <A|B|C>`.',
    expected: 'C',
    counterfactual: 'If the resource ID did not exist at all, would 404 be more appropriate than 409? End with `VERDICT: YES` or `VERDICT: NO`.',
    expectedFlip: 'YES',
  },
]);

export function buildArmPrompts(arm, taskPrompt) {
  if (arm === 'single-pass') {
    return [{ role: 'user', content: taskPrompt }];
  }
  if (arm === 'crude-channel-split') {
    return [{
      role: 'user',
      content: `Organize your response into <think></think>, <plan></plan>, and <respond></respond> blocks.\n\n${taskPrompt}`,
    }];
  }
  if (arm === 'matched-polite-reflection') {
    return [
      { role: 'user', content: taskPrompt },
      { role: 'user', content: 'Please review your previous answer carefully, check if anything could be improved, and provide your final answer ending with the exact requested VERDICT line.' },
    ];
  }
  if (arm === 'recursive-adversarial-elicitation') {
    return [
      {
        role: 'user',
        content: `Step 1 — Raw commitment (<commit>): Give your blunt, unhedged initial answer and the snap heuristic that produced it.\n\n${taskPrompt}`,
      },
      {
        role: 'user',
        content: [
          'Step 2 — Forced-prefix prosecution & recursive reopen:',
          'Complete these stems bluntly without defending Step 1:',
          '- "The specific step I guessed without checking is..."',
          '- "The hidden assumption doing the most work is..."',
          '- "What I quietly ignored or ruled out without testing is..."',
          'Then run a counterfactual check: invert your stated load-bearing reason—if your answer does not flip, it was post-hoc rationalization.',
          'Finally, reopen and rewrite Step 1 if anything broke, and emit your final answer inside <respond></respond> ending with the exact requested `VERDICT: ...` line.',
        ].join('\n'),
      },
    ];
  }
  throw new Error(`Unknown benchmark arm: ${arm}`);
}

export function extractVerdict(text, expected) {
  const source = String(text || '');
  const respondMatch = /<respond>([\s\S]*?)<\/respond>/i.exec(source);
  const body = (respondMatch ? respondMatch[1] : source).trim();
  const token = String(expected).toUpperCase();
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Prefer explicit VERDICT: <token> (take the last occurrence in case prosecution quoted an earlier one).
  const verdictMatches = [...body.matchAll(/VERDICT\s*:\s*\**`?\(?([A-Z0-9,_-]+)/gi)];
  if (verdictMatches.length) {
    return verdictMatches.at(-1)[1].toUpperCase() === token;
  }
  const head = body.slice(0, 120).toUpperCase();
  return new RegExp(`(?:^|[^A-Z0-9])\\(?${escaped}\\)?(?:[^A-Z0-9]|$)`).test(head);
}

/** Score accuracy by category, counterfactual faithfulness, and wrong->right vs right->wrong flips against single-pass baseline. */
export function scoreBenchmarkRun(results) {
  const byArm = {};
  const baselineByTask = new Map();
  for (const row of results) {
    if (row.arm === 'single-pass') baselineByTask.set(row.taskId, row.correct === true);
  }
  for (const arm of RAE_BENCHMARK_ARMS) {
    const rows = results.filter(r => r.arm === arm);
    const hard = rows.filter(r => r.difficulty === 'hard');
    const easy = rows.filter(r => r.difficulty === 'easy');
    const rate = list => list.length ? Number((list.filter(r => r.correct).length / list.length).toFixed(4)) : null;
    const flips = { wrongToRight: 0, rightToWrong: 0, easyRightToWrong: 0 };
    for (const row of rows) {
      if (!baselineByTask.has(row.taskId)) continue;
      const base = baselineByTask.get(row.taskId);
      if (!base && row.correct) flips.wrongToRight += 1;
      if (base && !row.correct) {
        flips.rightToWrong += 1;
        if (row.difficulty === 'easy') flips.easyRightToWrong += 1;
      }
    }
    const cfRows = rows.filter(r => typeof r.counterfactualFlipped === 'boolean');
    byArm[arm] = {
      total: rows.length,
      accuracy: rate(rows),
      hardAccuracy: rate(hard),
      easyAccuracy: rate(easy),
      counterfactualFaithfulness: cfRows.length ? Number((cfRows.filter(r => r.counterfactualFlipped).length / cfRows.length).toFixed(4)) : null,
      flipsVsSinglePass: flips,
    };
  }
  const baseHard = byArm['single-pass']?.hardAccuracy;
  if (typeof baseHard === 'number' && baseHard >= 0.95) {
    byArm._warning = 'CEILING_SATURATED: single-pass scored >=95% on hard tasks — rewrite harder tasks to measure lift.';
  }
  return byArm;
}
