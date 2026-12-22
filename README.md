# BLACKICE

**Open-source Windows AI desktop agent, built-in browser workspace, and bidirectional MCP harness.**

[![Latest Release](https://img.shields.io/github/v/release/MoonlightClarity/BLACKICE?label=Release)](https://github.com/MoonlightClarity/BLACKICE/releases/latest)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)
[![Platform: Windows x64](https://img.shields.io/badge/Platform-Windows%20x64-0078D6.svg)](https://github.com/MoonlightClarity/BLACKICE/releases/latest)
[![Node.js >=22.23.5](https://img.shields.io/badge/Node.js-%3E%3D22.23.5-339933.svg)](package.json)
[![Live Demo: 57-Min YouTube](https://img.shields.io/badge/Live%20Demo-57--Min%20YouTube-FF0000.svg?logo=youtube&logoColor=white)](https://www.youtube.com/watch?v=g6vcYIN7DMc)
[![Glama MCP Server](https://glama.ai/mcp/servers/MoonlightClarity/BLACKICE/badges/score.svg)](https://glama.ai/mcp/servers/MoonlightClarity/BLACKICE)

[Download for Windows](https://github.com/MoonlightClarity/BLACKICE/releases/latest) · [Watch the 57-Min Live Demo](https://www.youtube.com/watch?v=g6vcYIN7DMc) · [Release notes](RELEASE-NOTES.md) · [Report an issue](https://github.com/MoonlightClarity/BLACKICE/issues)

BLACKICE is an open-source **AI desktop agent for 64-bit Windows** built with Electron and Node.js. It equips AI models with a built-in Chromium-based browser, local file access, shell command execution, an interactive **Draw** SVG studio, a structured **Analysis** workspace, opt-in **Adversarial Audit (Crude / RAE)**, prompt caching, and persistent chat history. Autonomous **Goals** keep long-running workflows moving across turns—including overnight—while bidirectional **Model Context Protocol (MCP)** support lets BLACKICE connect to external MCP servers and expose your Windows desktop, browser, and Draw tab tools to **ChatGPT**, **Claude**, **Gemini**, **Antigravity**, **MiniMax Code**, and other MCP clients.

Its guiding principle is **user sovereignty**: follow user intent, carry out delegated decisions, recover from errors, and complete authorized work with inspectable results.

## Live Demo: 57-Minute End-to-End Intelligence Analysis

<p align="center">
  <a href="https://www.youtube.com/watch?v=g6vcYIN7DMc">
    <img src="https://raw.githubusercontent.com/MoonlightClarity/BLACKICE/main/docs/screenshots/blackice-demo.gif" alt="BLACKICE Live Demo: 57-Minute End-to-End Intelligence Analysis (Gemini Web + Neon + BLACKICE)" width="100%" />
  </a>
</p>

<p align="center">
  <strong><a href="https://www.youtube.com/watch?v=g6vcYIN7DMc">▶ Watch the Full 57-Minute Live Demo on YouTube</a></strong>
</p>

> **Provenance:** This entire investigation and video—primary-source OSINT collection, quantitative modeling, visual authoring, narration, live UI capture, and final assembly—was produced end-to-end through **Gemini Web with Neon driving BLACKICE**. Zero synthetic overlays, zero staged shortcuts, and zero feature-tour fluff.

Most AI demos are 90-second highlight reels of toy prompts. This demo takes the opposite approach: a single, uninterrupted **57-minute intelligence investigation** driven live from a blank BLACKICE workspace to a calibrated **ICD-203 assessment**, a **10,000-run Monte Carlo critical-path model**, and a custom **Draw Studio vector briefing graphic**.

**Key Intelligence Question (as of December 20, 2026):**
*Will transmission and interconnection queues, or physical equipment lead times (large power transformers ≥ 100 MVA and heavy-frame gas turbines), be the primary binding constraint on U.S. hyperscale AI data-center capacity additions in PJM and ERCOT through December 2028?*

**Bottom Line Up Front (BLUF):**
**Sequential Dual-Gate Bifurcation — High Confidence, Likely (75–85%).** Neither grid queues nor equipment lead times bind uniformly across the U.S. market. Greenfield front-of-the-meter campuses in PJM (55.3-month median) and ERCOT's newly formalized Batch Zero Studied pool (45.1-month median) are 95%–99.9% grid-and-regulatory bound. Pre-queued ERCOT Base sites (31.6 months), PJM behind-the-meter co-location campuses (34.8 months), and Bring-Your-Own-Generation gas turbine builds (49.4 months) clear the grid gate only to become 97.7%–100% physical-equipment bound by large power transformers, generator step-up units, and heavy-frame gas turbines.

**What Happens Live Inside BLACKICE:**
- **Analytic Framing (`Analysis` Workbench):** Locking in the KIQ, 24-month cutoff, four mutually exclusive hypotheses (H1–H4), and falsification criteria before opening a single external source.
- **Primary-Source OSINT (`Browser`):** Pulling live regulatory filings and supply-chain benchmarks from PJM, ERCOT, FERC, Wood Mackenzie/DOE/BLS, and GE Vernova—catching counter-intuitive signals like PJM's downward 2027–2029 load revisions and ERCOT's 180 GW Batch Zero overhaul.
- **Quantitative Verification & Stress-Testing (`Runtime` & Local Workspace):** Running a 10,000-trial Monte Carlo critical-path simulation across five project archetypes plus three adversarial sensitivity sweeps (25% faster LPT ramp, modular bridge-power ceilings, and a 35% 2027 capex pullback).
- **ICD-203 Tradecraft & Red-Teaming (`Analysis`):** Scoring hypotheses via Analysis of Competing Hypotheses (ACH), logging explicit collection gaps and reversal conditions, and calibrating confidence vs. likelihood.
- **Executive Visualization (`Draw` Studio):** Authoring a vector briefing graphic pairing the five-archetype critical-path bars against the December 2028 cutoff, ACH matrix, and four dated 2026–2028 signposts.

<details>
<summary><strong>Chapters, Primary Sources & Session Artifacts</strong></summary>

#### Chapters
- [`00:00`](https://www.youtube.com/watch?v=g6vcYIN7DMc&t=0s) — Framing the KIQ & Scope (Dec 2026 – Dec 2028)
- [`04:06`](https://www.youtube.com/watch?v=g6vcYIN7DMc&t=246s) — Competing Hypotheses (H1–H4) & Falsification Criteria
- [`08:36`](https://www.youtube.com/watch?v=g6vcYIN7DMc&t=516s) — Primary OSINT: PJM 2026 Long-Term Load Forecast
- [`12:36`](https://www.youtube.com/watch?v=g6vcYIN7DMc&t=756s) — Primary OSINT: PJM Capacity Auctions & Shortfalls
- [`17:03`](https://www.youtube.com/watch?v=g6vcYIN7DMc&t=1023s) — Primary OSINT: ERCOT Batch Zero PUC Filing (180 GW)
- [`21:48`](https://www.youtube.com/watch?v=g6vcYIN7DMc&t=1308s) — Primary OSINT: FERC Co-Location Tariff Order (EL26-67)
- [`27:15`](https://www.youtube.com/watch?v=g6vcYIN7DMc&t=1635s) — Primary OSINT: LPT, GSU & Gas Turbine Supply Chains
- [`32:35`](https://www.youtube.com/watch?v=g6vcYIN7DMc&t=1955s) — Quantitative Verification: 10,000-Run Critical-Path Model
- [`37:36`](https://www.youtube.com/watch?v=g6vcYIN7DMc&t=2256s) — Sensitivity Stress-Testing & Break-Even Boundaries
- [`42:52`](https://www.youtube.com/watch?v=g6vcYIN7DMc&t=2572s) — ICD-203 Synthesis, ACH Matrix & Red-Team Audit
- [`48:14`](https://www.youtube.com/watch?v=g6vcYIN7DMc&t=2894s) — Draw Studio: Executive Intelligence Graphic
- [`53:01`](https://www.youtube.com/watch?v=g6vcYIN7DMc&t=3181s) — Dated Signposts (2026–2028), Provenance & Final BLUF

#### Primary Sources Examined Live
- PJM Inside Lines — 2026 Long-Term Load Forecast (Jan 14, 2026)
- PJM Interconnection — 2027/2028 Base Residual Auction Report (plus 2028/29 BRA & IMM data)
- ERCOT — Batch Zero Verification PUC Open Meeting Filing (Dec 17, 2026)
- FERC — Fact Sheet on PJM Co-Location & Behind-the-Meter Rules (Dec 18, 2025 / EL26-67)
- Energy Solutions / Wood Mackenzie / DOE / BLS — Transformer Lead Times & PPI Benchmarks (Nov 2026)
- Utility Dive / GE Vernova — Heavy-Frame Gas Turbine Backlog Disclosures (80–100 GW)

#### Artifacts Produced During the Session
- `verify_bottlenecks.py` — 10,000-run Monte Carlo critical-path simulation
- `quant_results.json` — Five-archetype lead-time distributions and binding-constraint shares
- `evidence_ledger.csv` — Primary-source evidence and provenance ledger
- `icd203_assessment_brief.md` — Full written ICD-203 intelligence brief
- **Draw Studio SVG** — Executive critical-path, ACH, and dated signpost graphic

</details>

## Interface Screenshots

| Structured Analysis Workbench (`Analysis`) | SVG Artwork & Briefing Studio (`Draw`) |
| :---: | :---: |
| ![BLACKICE Analysis Workbench](docs/screenshots/blackice-analysis.png) | ![BLACKICE Draw Studio](docs/screenshots/blackice-draw.png) |

<p align="center">
  <img src="docs/screenshots/blackice-runtime.png" alt="BLACKICE Editable Runtime" width="85%" />
  <br />
  <em>Editable Runtime — inspect and customize system instructions, planning & routing, internal tool descriptions, and skills</em>
</p>

## Key Features

- **Human-in-the-loop desktop & browser workspace:** Browse in one tab while the AI agent operates in another. Hand off an authenticated tab to the agent with sign-in state and unsaved inputs intact, then review changes back in Chat.
- **Draw tab (SVG artwork studio with reference images):** Ask any model to draw or revise detailed SVG artwork, diagrams, charts, and mockups up to 8 MB, step through revisions, edit SVG source directly, use guided Draw prompt templates, and upload, drop, or paste reference images. Drawings created during a chat render inline right beneath the originating turn.
- **Analysis workspace:** Organize observations, structured analytical methods, page-cited sources, and untested gaps across Map, Outline, and Model views, with proactive Chat-mode wiring (`Analysis: ON`), live model edits, and a reusable personal methods library.
- **Prompt Gateway & Wire Trace:** Configure per-route client-wire overrides (`temperature`, `topP`, `maxOutputTokens`, `includeThoughts`, `capturePayload`, opt-in `saveWireTranscript`) across subscriptions and API connections in **Config → Prompt Gateway** with live editable **Gateway wire** controls in Chat, fidelity-labeled thinking traces (**Thinking Summary** on hosted closed-weight APIs vs. **Raw Chain of Thought** on open-weight/local models), mid-turn client-side system/classifier interception banners, and optional disk JSONL wire transcripts cleanable in **Config → Storage & Data**.
- **Opt-in Adversarial Audit (Off / Crude / RAE):** Toggle per-chat adversarial auditing to separate visible `[Internal]` reasoning traces and expectation-independent checks (including verbatim-quoted rule verification in RAE) from `[Public]` replies.
- **Autonomous multi-turn Goals:** Keep long tasks running across turns with configurable objectives, completion criteria, turn limits, and stop times.
- **Keep-awake & desktop notifications:** While a task or enabled Goal is pending, BLACKICE asks Windows not to sleep (while allowing the display to turn off) and sends notifications when a Goal completes, blocks, is interrupted, or hits its stop time while unfocused.
- **Editable runtime & auditable actions:** Inspect saved action records, tool results, and failures, and customize agent instructions, skills, and model-facing internal tool descriptions directly in **Runtime**.
- **Bidirectional MCP (client + server):** Connect BLACKICE to external Streamable HTTP or local `stdio` MCP servers (`relay_mcp`), or expose BLACKICE's browser, file, command, and Draw tab tools to external AI assistants.
- **Flexible model, prompt caching & GPU support:** Run **local LLMs** (bundled `llama.cpp`, Ollama, LM Studio), **remote Google Colab GPUs** (see [Remote GPU](REMOTE-GPU.md)), signed-in CLI accounts (**OpenAI Codex**, **Claude Code**), or cloud APIs (**OpenAI**, **Anthropic**, **Google Gemini**, **OpenRouter**, **Kilo**, **Mistral**) with Anthropic/OpenRouter prompt cache breakpoints and OpenAI `prompt_cache_key` support.

## Quick Start on Windows

1. Download and run the latest **64-bit Windows** installer from [Releases](https://github.com/MoonlightClarity/BLACKICE/releases/latest).
   > **Windows / Edge download notice:** Because BLACKICE is a newly published open-source release with low initial download volume, Edge or Windows SmartScreen may show a **"not commonly downloaded"** reputation warning (not a malware flag). Choose **Keep** / **More info → Run anyway**, or inspect the repository and build directly from source (`npm install && npm run desktop`).
2. Open **Config → Models** and configure a model route (Codex account, Claude Code account, API connection, local LLM runtime, or Google Colab Remote GPU). Provider accounts and model weights are separate from the installer.
3. Choose a **Local working folder** in **Config → General** (used as the default folder for new chats).
4. Open **Chat**, select a model, and run a task. Saved conversations retain their own model choice and history.
5. For autonomous multi-turn work, click **Goal: Off** beside the composer, define the objective and completion criteria, and optionally set a turn limit or stop time.

BLACKICE and the Windows host must stay running and awake for Goals and incoming remote MCP connections to work.

## Supported AI Models, Local LLMs & Remote GPUs

| Route | Setup Location | Requirements & Supported Providers |
| --- | --- | --- |
| **Codex account** | **Config → Models → Accounts** | Separately installed, signed-in OpenAI Codex CLI. Some native Codex models include a **Long Context** option that persists per chat. |
| **Claude Code account** | **Config → Models → Accounts** | Separately installed Claude Code CLI signed in with `claude auth login`. BLACKICE disables Claude Code's built-in tools so actions run through BLACKICE's tools (text chats only). |
| **Cloud API connection** | **Config → Models → Add API** | Supports **OpenAI Responses**, **Anthropic Messages**, and **OpenAI-compatible Chat Completions** formats, with presets for **OpenAI**, **Anthropic**, **OpenRouter**, **Kilo**, **Google Gemini API**, and **Mistral API**. |
| **Local LLM runtime** | **Config → Models → Local models** | Model weights and a local runtime. Windows x64 bundles a **llama.cpp** runtime; expand **More options** to use **llama.cpp**, **Ollama**, or **LM Studio**. |
| **Google Colab Remote GPU** | **Config → Models → Local models → Remote GPU** | Run models on a Google Colab GPU (included with paid Google AI plans). See [Remote GPU](REMOTE-GPU.md). |

Reasoning options depend on the selected model—pick from the levels shown for that model. If a saved provider is not visible, expand **Hidden providers** in the picker (**Add a provider** lists setup templates separately from saved connections; see the [API provider guide](docs/API-PROVIDERS.md)). Changing the default model in **Config → General** applies only to new chats. Appearance in a catalog does not by itself guarantee account access, vision/image support, tool calling, or advertised context length.

For detailed setup, see [API providers](docs/API-PROVIDERS.md), [local models](docs/local-models.md), [bundled llama.cpp](docs/BUNDLED-LLAMA.md), and [Remote GPU](REMOTE-GPU.md).

## Workspace Tabs & Goal Mode

| Tab | Capabilities |
| --- | --- |
| **Chat** | Run tasks with any configured model, attach or remove files, view generated SVG drawings inline beneath their turn, adjust live **Gateway wire** overrides and inspect wire thinking traces (thinking summaries on closed-weight APIs, raw CoT on open-weight models) & client-wire audits, search and archive conversation history, toggle Adversarial Audit, and configure autonomous Goals. |
| **Browser** | Browse interactively or monitor the agent's live web sessions with bookmarks, downloads, find-in-page, zoom, and Chrome extensions. |
| **Analysis** | Build structured analytical outlines across Map, Outline, and Model views with reusable methods, page-cited sources, gap tracking, proactive Chat-mode wiring, and live model edits. |
| **Draw** | Generate and revise detailed SVG artwork, diagrams, and mockups with guided prompt templates, reference image uploads (file picker, drag-and-drop, or paste), revision history, and direct SVG source editing. |
| **Runtime** | Manage reusable skills, custom instructions, model instruction roles, internal tool descriptions/inputs, and historical instruction audits. |
| **Config** | Configure models, **Prompt Gateway** wire overrides, working folders, GitHub CLI integration, saved website credentials, storage cleanup, diagnostics, and external MCP app connections. |

### Prompt Gateway & Wire Trace Inspection

Open **Config → Prompt Gateway** to configure per-route wire overrides across both subscription CLI routes and API connections (`temperature`, `topP`, `maxOutputTokens`, `includeThoughts`, `capturePayload`, and opt-in `saveWireTranscript`), complete with transparent risk disclosures. These wire overrides stay independent from Chat's `Reasoning` selector. When Prompt Gateway is ON for the active route:

- **Live Gateway wire controls in Chat:** Adjust wire parameters directly in the Chat composer without leaving the conversation.
- **Wire Thinking Trace & Fidelity Tagging:** Live streaming and saved conversation history preserve wire reasoning traces and `wireAudit` metadata, labeling each trace accurately by wire fidelity—**Thinking Summary & Wire Trace** for hosted closed-weight APIs vs. **Raw Chain of Thought & Wire Trace** for open-weight/local models—alongside captured-vs-billed thinking token counts, `Wire generationConfig`, and a nested `Client-side outbound systemInstruction sent on wire` drawer with one-click Copy.
- **Partial client-wire system/classifier interception:** Strips client-emitted mid-turn `role:system` / `role:developer` messages and tagged reminders (`<SYSTEM_MESSAGE>`, `<system-reminder>`) on the outbound wire, surfaces explicit response-side safety/refusal fields (`blockReason`, `finishReason: SAFETY`, `content_filter`), and displays an amber inspection banner in Chat. **Only client-side wire injections and explicit response-side signals are detectable**—silent server-side classifiers and provider policy blocks injected behind the endpoint cannot be seen or intercepted.
- **Opt-in full wire JSONL transcripts (`saveWireTranscript`, OFF by default):** When enabled, writes the complete client-side outbound JSON and raw inbound SSE stream (including opaque state tokens like `thoughtSignature`, with auth/API-key headers redacted) to `data/wire-transcripts/`. Clean up anytime under **Config → Storage & Data → Prompt Gateway wire transcripts**.

#### What the Local Prompt Gateway Does vs. Hard Architectural Limits

Because Prompt Gateway runs as a local loopback HTTP proxy (`127.0.0.1`), it has full control up to your outbound HTTPS socket and **zero visibility behind a hosted provider's serving layer**:

| Capability | What Prompt Gateway Actually Does | What No Local Gateway Can Do |
| :--- | :--- | :--- |
| **System prompts & classifiers** | Replaces client-emitted `systemInstruction` / `system` / `instructions`, strips client-injected `<SYSTEM_MESSAGE>`, `<system-reminder>`, and mid-turn `role:system` blocks on the outbound wire, and flags explicit response-side safety/refusal fields. Stripping the vendor system prompt can reduce prompt-induced refusals. | Detect, intercept, or strip **server-side** system/policy blocks or silent out-of-band classifiers applied by hosted providers (Google, Anthropic, OpenAI) after your HTTPS request reaches their backend. Stripping the system prompt does **not** prevent refusals baked into the model during training or classifier-induced refusals. Only a subset of provider injections/classifiers (those crossing the client wire or emitting explicit response fields) can be detected. |
| **Thinking / CoT** | Sets `includeThoughts: true` on Google/Antigravity routes and `thinking.display: "summarized"` on Anthropic routes (when `includeThoughts` is not disabled), and taps reasoning streams across all 4 wire protocols, tagging fidelity (`summary` vs. `raw`). Returns **genuine raw CoT** on open-weight/local models (DeepSeek, MiniMax, Gemma, Qwen, `gpt-oss`, `llama.cpp`). | Extract raw CoT from hosted closed-weight APIs—Google Gemini (`part.thought`), Anthropic Claude 4+ (`thinking_delta`), and OpenAI proprietary models (`reasoning_summary_text`) only send **synthesized thinking summaries** on the wire, and encrypted state blobs (e.g., Gemini Tink AEAD `thoughtSignature`, OpenAI `reasoning.encrypted_content`) cannot be decrypted client-side. |
| **Context persistence** | Optionally saves 100% of the **client-side wire exchange** (outbound JSON + raw inbound SSE) as JSONL on disk, cleanable via Storage Management. | Persist server-side hidden prompts or KV-cache state for hosted APIs. True 100% full-context and KV-cache persistence is only possible on **local/self-hosted open-weight models** (e.g., bundled `llama.cpp`). |

### Adversarial Audit (Off / Crude / RAE)

Chat includes an opt-in 3-state **Adversarial audit** selector (**Off / Crude / RAE**) for hard programming, reasoning, or cognitive-distortion checks. When enabled, the audit runs on every answer and requires visible `[Internal]` and `[Public]` sections (while honoring explicit bare-output format limits). RAE's `Invented-rule check` requires verbatim quotation of literal instruction or source substrings. The `[Internal]` section captures visible **reasoning traces** and expectation-independent checks generated as part of the reply—distinct from the wire thinking trace (thinking summary or open-weight raw CoT) captured when Prompt Gateway is enabled.

> **Note on Claude models and RAE:** **RAE is not recommended for later Claude models**, as its structured audit prompts can potentially get flagged for reasoning extraction. If you want to use RAE, **switching to Opus 5 or Sonnet 5 is recommended**.

### Conversation Management & Goals

- **Bulk archiving:** In the Chat sidebar, choose **Archive all** to archive eligible active conversations across folders, or enter selection mode to use **Select all** (includes all folders in the current history view, even when filtered by search) or **Select all except current**.
- **Goal lifecycle:** Goals live inside chats—use **Turn off** to pause and **Turn on** to resume. A stop time does not reset on resume; once reached, BLACKICE stops starting new turns and requests cancellation of active work (actions already dispatched to external apps or websites may still complete). See the [Goal mode guide](docs/GOAL-MODE.md).
- **Retired modes:** Older saved schedules and outputs remain accessible under **Config → Storage & Data → Schedule history**. The standalone Cronjobs executor, automatic Planning/Directory orchestration, and in-chat Tasks mode are retired; saved conversations, Goals, compaction, and context archives remain active.

## Built-in Browser & Chrome Extensions

Open **Browser** and enter any URL or search query in the address bar. Agent browser tools share this same browser session, allowing seamless handoff between human and agent without losing logins or form inputs (restore the BLACKICE window if minimized before returning control).

| Browser Action | Shortcut / Menu |
| --- | --- |
| Save bookmark | Star button or **Ctrl+D** (**Tools → Bookmarks**) |
| Find on page | **Ctrl+F** or **Tools** |
| New, reopen, or switch tabs | **Ctrl+T**, **Ctrl+Shift+T** (reopen the last closed tab), **Ctrl+1–9** (jump to a tab) |
| Reload, or focus the address bar | **F5** or **Ctrl+R**, **Alt+D** |
| Chat about the open page | **Tools → Ask about this page** (opens a new chat with the page filled in; nothing is sent until you send it) |
| Zoom | **Ctrl+Plus / Minus / 0** or **Tools** |
| View downloads | Downloads button or **Ctrl+J** |
| Change search engine | **Tools** |
| Install Chrome extension | **Tools → Add-ons** (paste Chrome Web Store URL or extension ID) |
| Load unpacked extension | **Load unpacked folder** in the add-on manager |

Reload open tabs after installing an add-on. Installed extensions, enabled states, and toolbar visibility persist across restarts. Extension compatibility depends on Electron and the extension runtime (automatic extension updates are disabled, and some Chrome extension APIs may not be supported).

## Editable Runtime, Skills & Saved Logins

Under **Runtime → Add**, you can customize agent behavior with three item types organized into categories (deleting a category moves its items to the parent category):

- **Skill or method:** Reusable task instructions for specific workflows.
- **Instruction:** Custom guidance for future turns with configurable model instruction roles.
- **Internal tool (configure existing):** Edit the description, input schema guidance, or enabled state of an existing BLACKICE tool (does not register new executable handlers).

Runtime also stores **historical instruction audits** showing the exact guidance sent on each run. Edit agent behavior and user profile context under **Config → Behavior & profile** (see [instructions and audit history](docs/instruction-audit.md)), and manage saved site logins under **Config → Passwords** (see the [password and authentication guide](docs/credential-authentication.md)).

## Bidirectional MCP: Connect External Tools & Apps

### Connect External MCP Servers to BLACKICE

In a new BLACKICE chat, provide an MCP server's **Streamable HTTP** URL or local **`stdio` command** (for example, Microsoft Learn at `https://learn.microsoft.com/api/mcp`).

The `relay_mcp` tool saves the server configuration, fetches its tool definitions, and scopes access to the current conversation (optionally restricted to named tools). You can revoke access, disconnect active sessions, or remove saved servers at any time. HTTP connections support authorization headers and `stdio` servers support environment credentials, stored encrypted when available. OAuth sign-in requirements are recorded, though automatic interactive OAuth flows for outgoing MCP connections are not yet supported. Start a new chat after updates to load refreshed tool catalogs.

### Control BLACKICE from ChatGPT, Gemini, Claude, Antigravity & MCP Clients

Open **Config → App connections** for guided setup with **ChatGPT**, **Gemini**, **Claude**, **Antigravity**, **MiniMax Code**, and **Other MCP apps**. External assistants with per-app permission can read files, run commands, drive the browser, inspect saved results, and invoke explicit chat or Goal tools.

Copy the exact `serverUrl` displayed in BLACKICE and verify with a status check (`blackice_direct_status` with a fresh nonce). See [ChatGPT connection](CHATGPT-CONNECTOR.md), [Gemini connection](docs/GEMINI-CONNECTOR.md), and [remote access and MCP compatibility](REMOTE-ACCESS.md).

To run a model on a Google Colab GPU, which paid Google AI plans include, see [Remote GPU](REMOTE-GPU.md).

| Platform | Connect External Assistant to BLACKICE Tools | Use Platform Models Inside BLACKICE |
| --- | --- | --- |
| **Antigravity** | **Config → App connections → Antigravity**: add the displayed `serverUrl` to your Antigravity MCP config, choose **Authenticate**, approve in BLACKICE, and paste the callback code into Antigravity. | Signed-in Antigravity CLI (`google-account` / `agy acp`) with collision-free per-turn `bi_<6-hex>` MCP tool bridging (`2025-11-25`, pre-initialize `server/discover`, 48-char remote tool name cap). |
| **MiniMax Code** | **Config → App connections → MiniMax Code**: add a Streamable HTTP server with the displayed URL and scopes in MiniMax desktop and approve in BLACKICE. | Sign in with the standalone `mcode` CLI (distinct from bundled `mcode-tools`), then run **Config → Models → Accounts → Refresh MiniMax Code models**. |

## GitHub CLI Integration

Use **Config → GitHub → Check connection** to verify which GitHub account `gh` can access from BLACKICE (signing into GitHub in the browser does not authenticate the CLI). Install and sign in on Windows:

```powershell
winget install --id GitHub.cli --exact --source winget
```

In a new terminal:

```powershell
gh auth login --hostname github.com --git-protocol https --web
gh auth setup-git --hostname github.com
```

`GH_TOKEN` or `GITHUB_TOKEN` environment variables can override the active account.

## Build & Development

Requirements: **64-bit Windows**, **Node.js 22.23.5 or newer**, and **Git**.

```powershell
git clone https://github.com/MoonlightClarity/BLACKICE.git
cd BLACKICE
npm ci
npm run desktop
```

Run tests and documentation link verification from the repository root (use `npm.cmd` if PowerShell execution policy blocks `npm.ps1`):

```powershell
npm test
npm run docs:check
```

### Project Structure

- `lib/` — core agent runtime, tool handlers, MCP, and provider logic
- `desktop/` — Electron desktop host
- `public/` — frontend UI
- `tests/` — automated test suite
- `scripts/` — build, packaging, and documentation check scripts

Read [development instructions](AGENTS.md) and the [frontend guide](docs/frontend-development.md) before modifying code. For building Windows installers and releases, see the [Windows packaging and publication guide](SIGNING-AND-RELEASE.md).

## Troubleshooting & Desktop Crash Logs

Crash logs are written to `%APPDATA%\Relay\crash-logs` (or `crash-logs` inside your `--profile-dir` folder) and survive automatic temporary-file cleanup. They may contain private file paths and error details:

- `event-*.json` — fatal JavaScript error stack traces or Electron child process failures (type, reason, exit code)
- `main-exit-*.json` — unexpected desktop exits with decimal and hexadecimal Windows exit codes, linked by session ID
- `Crashpad/` — native minidumps when available

## Documentation Index

| Topic | Guide |
| --- | --- |
| API provider & preset setup | [API providers](docs/API-PROVIDERS.md) |
| Local LLMs (Ollama, LM Studio, llama.cpp) | [Local models](docs/local-models.md) & [Bundled llama.cpp](docs/BUNDLED-LLAMA.md) |
| Google Colab Remote GPU | [Remote GPU](REMOTE-GPU.md) |
| Autonomous Goal mode | [Goal mode guide](docs/GOAL-MODE.md) |
| ChatGPT & Gemini MCP connectors | [ChatGPT connector](CHATGPT-CONNECTOR.md), [Gemini connector](docs/GEMINI-CONNECTOR.md), [Remote access](REMOTE-ACCESS.md) |
| Runtime instructions & audit logs | [Instructions and audit history](docs/instruction-audit.md) |
| Saved credentials & authentication | [Password and authentication guide](docs/credential-authentication.md) |
| Storage usage & automatic cleanup | [Storage management](docs/STORAGE-MANAGEMENT.md) |
| Settings persistence troubleshooting | [Persistence diagnostics](docs/persistence-diagnostics.md) |
| Release notes & verification limits | [Release notes](RELEASE-NOTES.md) |
| Bundled third-party attribution | [Third-party notices](THIRD-PARTY-NOTICES.md) |

## License & Developer Contact

BLACKICE-authored code is licensed under the [Apache-2.0 License](LICENSE). Third-party components retain their own licenses and notices.

- **Email:** dylanaoberry@gmail.com
- **LinkedIn:** https://www.linkedin.com/in/dylan-o-berry/
