# Prompt Gateway & Wire Trace Inspection

Prompt Gateway is BLACKICE's local loopback HTTP proxy on `127.0.0.1`: it sits between BLACKICE and a hosted or local model endpoint so you can override client-wire parameters, see exactly what crossed the wire, and trace reasoning — while still being unable to see anything that happens behind the provider's serving layer.

## Setup

Open **Config → Prompt Gateway** to configure per-route wire overrides across both subscription CLI routes and API connections (`temperature`, `topP`, `maxOutputTokens`, `includeThoughts`, `capturePayload`, and opt-in `saveWireTranscript`), complete with transparent risk disclosures. These wire overrides stay independent from Chat's `Reasoning` selector. When Prompt Gateway is ON for the active route:

- **Live Gateway wire controls in Chat:** Adjust wire parameters directly in the Chat composer without leaving the conversation.
- **Wire Thinking Trace & Fidelity Tagging:** Live streaming and saved conversation history preserve wire reasoning traces and `wireAudit` metadata, labeling each trace accurately by wire fidelity—**Thinking Summary & Wire Trace** for hosted closed-weight APIs vs. **Raw Chain of Thought & Wire Trace** for open-weight/local models—alongside captured-vs-billed thinking token counts, `Wire generationConfig`, and a nested `Client-side outbound systemInstruction sent on wire` drawer with one-click Copy.
- **Partial client-wire system/classifier interception:** Strips client-emitted mid-turn `role:system` / `role:developer` messages and tagged reminders (`<SYSTEM_MESSAGE>`, `<system-reminder>`) on the outbound wire, surfaces explicit response-side safety/refusal fields (`blockReason`, `finishReason: SAFETY`, `content_filter`), and displays an amber inspection banner in Chat. **Only client-side wire injections and explicit response-side signals are detectable**—silent server-side classifiers and provider policy blocks injected behind the endpoint cannot be seen or intercepted.
- **Opt-in full wire JSONL transcripts (`saveWireTranscript`, OFF by default):** When enabled, writes the complete client-side outbound JSON and raw inbound SSE stream (including opaque state tokens like `thoughtSignature`, with auth/API-key headers redacted) to `data/wire-transcripts/`. Clean up anytime under **Config → Storage & Data → Prompt Gateway wire transcripts**.

In short: per-route client-wire overrides (`temperature`, `topP`, `maxOutputTokens`, `includeThoughts`, `capturePayload`, opt-in `saveWireTranscript`) work across subscriptions and API connections in **Config → Prompt Gateway**, with live editable **Gateway wire** controls in Chat, fidelity-labeled thinking traces (**Thinking Summary** on hosted closed-weight APIs vs. **Raw Chain of Thought** on open-weight/local models), mid-turn client-side system/classifier interception banners, and optional disk JSONL wire transcripts cleanable in **Config → Storage & Data**.

## What the Local Prompt Gateway Does vs. Hard Architectural Limits

Because Prompt Gateway runs as a local loopback HTTP proxy (`127.0.0.1`), it has full control up to your outbound HTTPS socket and **zero visibility behind a hosted provider's serving layer**:

| Capability | What Prompt Gateway Actually Does | What No Local Gateway Can Do |
| :--- | :--- | :--- |
| **System prompts & classifiers** | Replaces client-emitted `systemInstruction` / `system` / `instructions`, strips client-injected `<SYSTEM_MESSAGE>`, `<system-reminder>`, and mid-turn `role:system` blocks on the outbound wire, and flags explicit response-side safety/refusal fields. Stripping the vendor system prompt can reduce prompt-induced refusals. | Detect, intercept, or strip **server-side** system/policy blocks or silent out-of-band classifiers applied by hosted providers (Google, Anthropic, OpenAI) after your HTTPS request reaches their backend. Stripping the system prompt does **not** prevent refusals baked into the model during training or classifier-induced refusals. Only a subset of provider injections/classifiers (those crossing the client wire or emitting explicit response fields) can be detected. |
| **Thinking / CoT** | Sets `includeThoughts: true` on Google/Antigravity routes and `thinking.display: "summarized"` on Anthropic routes (when `includeThoughts` is not disabled), and taps reasoning streams across all 4 wire protocols, tagging fidelity (`summary` vs. `raw`). Returns **genuine raw CoT** on open-weight/local models (DeepSeek, MiniMax, Gemma, Qwen, `gpt-oss`, `llama.cpp`). | Extract raw CoT from hosted closed-weight APIs—Google Gemini (`part.thought`), Anthropic Claude 4+ (`thinking_delta`), and OpenAI proprietary models (`reasoning_summary_text`) only send **synthesized thinking summaries** on the wire, and encrypted state blobs (e.g., Gemini Tink AEAD `thoughtSignature`, OpenAI `reasoning.encrypted_content`) cannot be decrypted client-side. |
| **Context persistence** | Optionally saves 100% of the **client-side wire exchange** (outbound JSON + raw inbound SSE) as JSONL on disk, cleanable via Storage Management. | Persist server-side hidden prompts or KV-cache state for hosted APIs. True 100% full-context and KV-cache persistence is only possible on **local/self-hosted open-weight models** (e.g., bundled `llama.cpp`). |

## Where to look in the app

- **Config → Prompt Gateway** — per-route wire overrides (`temperature`, `topP`, `maxOutputTokens`, `includeThoughts`, `capturePayload`, `saveWireTranscript`) for subscription CLI routes and API connections, with risk disclosures.
- **Chat → Gateway wire** controls — live, editable wire parameters in the Chat composer, plus wire thinking traces (thinking summaries on closed-weight APIs, raw CoT on open-weight/local models) and client-wire audits.
- **Config → Storage & Data → Prompt Gateway wire transcripts** — clean up the optional on-disk JSONL wire transcripts in `data/wire-transcripts/`.

## Related

- [README](../README.md) — BLACKICE overview, key features, and workspace tabs.
- [Release notes](../RELEASE-NOTES.md) — what changed in each release.
- [Adversarial Audit](ADVERSARIAL-AUDIT.md) — the per-chat audit selector in Chat.
- [API providers](API-PROVIDERS.md) — the API connections that Prompt Gateway routes can override.
- [Local models](local-models.md) and [bundled llama.cpp](BUNDLED-LLAMA.md) — local runtimes where raw CoT and full-context persistence are available.
- [Storage management](STORAGE-MANAGEMENT.md) — storage cleanup, including wire transcripts.
- [Persistence & diagnostics](persistence-diagnostics.md) — where BLACKICE keeps data on disk.
