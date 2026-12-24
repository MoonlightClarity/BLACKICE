# Adversarial Audit (Off / Crude / RAE)

Adversarial Audit is an opt-in, per-chat check that makes a model show its work before its answer: when it is on, every answer comes back with a visible `[Internal]` section of reasoning traces and expectation-independent checks, and a separate `[Public]` section with the reply you actually read.

## How to turn it on, and where

Chat includes an opt-in 3-state **Adversarial audit** selector (**Off / Crude / RAE**) for hard programming, reasoning, or cognitive-distortion checks. It is toggled per chat, in the Chat tab (alongside the other chat controls). When enabled, the audit runs on every answer and requires visible `[Internal]` and `[Public]` sections (while honoring explicit bare-output format limits).

## The three states

The selector has three states:

- **Off** — the audit does not run for this chat.
- **Crude** — the audit runs for this chat.
- **RAE** — the audit runs for this chat, including RAE's `Invented-rule check`, which requires verbatim quotation of literal instruction or source substrings.

## What each part of the output means

- **`[Internal]`** — captures visible **reasoning traces** and expectation-independent checks generated as part of the reply. This is distinct from the wire thinking trace (thinking summary or open-weight raw CoT) captured when Prompt Gateway is enabled.
- **`[Public]`** — the reply itself, kept separate from the `[Internal]` material.
- **Bare-output format limits** — when a prompt explicitly asks for bare output, the audit honors that format limit.
- **RAE's `Invented-rule check`** — requires verbatim quotation of literal instruction or source substrings, so a claimed rule can be checked against the literal text it came from.

> **Note on Claude models and RAE:** **RAE is not recommended for later Claude models**, as its structured audit prompts can potentially get flagged for reasoning extraction. If you want to use RAE, **switching to Opus 5 or Sonnet 5 is recommended**.

## Related

- [README](../README.md) — BLACKICE overview, key features, and workspace tabs.
- [Prompt Gateway & Wire Trace Inspection](PROMPT-GATEWAY.md) — the wire thinking trace that the `[Internal]` section is distinct from.
- [Goal mode guide](GOAL-MODE.md) — running long tasks with completion criteria in the same chat.
- [Instruction & audit history](instruction-audit.md) — historical instruction audits recorded by the Runtime tab.
