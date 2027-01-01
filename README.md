<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/blackice-logo-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/blackice-logo-light.svg" />
  <img src="docs/screenshots/blackice-logo-dark.svg" alt="BLACKICE" width="380" />
</picture>

<br />

[![Latest Release](https://img.shields.io/github/v/release/MoonlightClarity/BLACKICE?label=Release)](https://github.com/MoonlightClarity/BLACKICE/releases/latest)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)
[![Platform: Windows x64](https://img.shields.io/badge/Platform-Windows%20x64-0078D6.svg)](https://github.com/MoonlightClarity/BLACKICE/releases/latest)
[![Glama MCP Server](https://glama.ai/mcp/servers/MoonlightClarity/BLACKICE/badges/score.svg)](https://glama.ai/mcp/servers/MoonlightClarity/BLACKICE)
[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-moonlightclarity-blackice-63aa3067/badge.svg)](https://www.tensorblock.co/mcp/servers/github-moonlightclarity-blackice-63aa3067)
[![GitHub Stars](https://img.shields.io/github/stars/MoonlightClarity/BLACKICE?style=flat)](https://github.com/MoonlightClarity/BLACKICE/stargazers)

<h3>The open-source Windows AI agent built for long-horizon tasks—without approval fatigue or browser focus steal.</h3>

<p>
  Run autonomous multi-turn agents with <strong>Codex</strong>, <strong>Claude Code</strong>, <strong>llama.cpp</strong>, <strong>Ollama</strong>, or any cloud API—or connect <strong>Gemini</strong>, <strong>ChatGPT</strong>, and <strong>Claude</strong> over MCP to a background Chromium browser, local files, and shell, with clear upfront boundaries instead of constant permission popups.
</p>

<p>
  <a href="https://github.com/MoonlightClarity/BLACKICE/releases/latest"><strong>Download for Windows</strong></a> ·
  <a href="#quickstart">Quickstart</a> ·
  <a href="https://moonlightclarity.github.io/BLACKICE/">Website &amp; Guides</a> ·
  <a href="https://www.youtube.com/watch?v=g6vcYIN7DMc">57-Min Demo</a> ·
  <a href="https://moonlightclarity.github.io/BLACKICE/loca-bench-256k/">LOCA-Bench 75/75</a> ·
  <a href="https://github.com/MoonlightClarity/BLACKICE/discussions">Discussions</a>
</p>

</div>

<p align="center">
  <a href="https://www.youtube.com/watch?v=g6vcYIN7DMc">
    <img src="docs/screenshots/blackice-demo.gif" alt="BLACKICE running a live end-to-end research, simulation, and briefing session" width="100%" />
  </a>
  <br />
  <em>Live session: Gemini driving BLACKICE from an empty workspace through research, a 10,000-run simulation, a written brief, and a finished graphic (<a href="https://www.youtube.com/watch?v=g6vcYIN7DMc">57-min unedited video</a> · <a href="docs/DEMO.md">chapters &amp; sources</a>).</em>
</p>

## Highlights

- **Background Browser Agent (No Focus Steal):** Built-in Chromium tabs with Accessibility Tree inspection, Set-of-Marks visual targeting, real-time Browser Vision, 5-minute WebM recording, seamless human login handoff, and a local encrypted password vault that fills forms without exposing passwords to models.
- **Shared MCP Hub for External Assistants:** One Tailscale HTTPS Streamable HTTP endpoint (OAuth + PKCE S256) with isolated per-client grants for **Gemini**, **ChatGPT**, **Claude**, **Antigravity**, **MiniMax Code**, and custom MCP clients—plus outgoing HTTP/`stdio` MCP support.
- **Bring Any Model—Local or Cloud:** Use signed-in **Codex** or **Claude Code** accounts, 12+ cloud API presets (OpenAI, Anthropic, Gemini, OpenRouter, Mistral, Groq, Cerebras, NVIDIA NIM, DeepInfra, Kilo, Hugging Face, Pollinations), or offline local models via bundled **`llama.cpp`** (Vulkan GPU/CPU), **Ollama**, or **LM Studio**.
- **Autonomous Overnight Goals:** Turn any chat into a persistent multi-turn **Goal** with explicit completion criteria, turn limits, computer-local stop times, automatic fallback models, and 512K native context compaction.
- **Proven 256K Long-Context Harness:** Took MiniMax M3.1 Flash from **60.3%** (official ReAct) to **100% (75/75 across 5 seeds; 60/60 frozen)** on LOCA-Bench 256K using the same model weights and strict workspace isolation ([full report](https://moonlightclarity.github.io/BLACKICE/loca-bench-256k/)).
- **Inspectable & Editable Runtime:** Built-in **Analysis** workbench (ICD-203), **Draw** SVG studio, **Prompt Gateway** wire-trace proxy, **Adversarial Audit**, and editable skills/instructions—written in plain JavaScript with only **2 runtime npm packages**.

## Quickstart

### Option 1: Windows Installer (Recommended)

1. Download and run the latest **64-bit Windows (x64)** installer from [Releases](https://github.com/MoonlightClarity/BLACKICE/releases/latest).
   > **SmartScreen notice:** Because the open-source installer is unsigned, Edge or Windows SmartScreen may show a *"not commonly downloaded"* reputation warning. Choose **Keep** / **More info → Run anyway**, verify the GitHub Actions SHA-256 checksum, or run from source below.
2. Open **Config → Models** to connect a model route (Codex, Claude Code, API key, or local `llama.cpp`/Ollama/LM Studio)—or open **Config → App connections** to connect Gemini, ChatGPT, or Claude over MCP.
3. Set your default **Local working folder** in **Config → General**, open **Chat**, and run your first task (or click **Goal: Off** for autonomous multi-turn work).

### Option 2: Run from Source

Requires **64-bit Windows**, **Node.js 22.23.5+**, and **Git**:

```powershell
git clone https://github.com/MoonlightClarity/BLACKICE.git
cd BLACKICE
npm ci
npm run desktop
```

## Why BLACKICE?

BLACKICE was built to solve three specific frustrations with existing AI agent harnesses:

- **Escape over-engineered approvals:** Too many harnesses interrupt real work with constant per-command, per-click permission gates that turn autonomy into babysitting. BLACKICE replaces approval fatigue with clear upfront boundaries—authorize a client or launch a Goal with explicit criteria and limits, then let it actually finish the job.
- **Stop browser focus steal:** Screen-driven desktop agents hijack your physical mouse, keyboard, and active window. BLACKICE runs its own built-in Chromium tabs in the background so your agent can browse, research, and work while you keep using your PC uninterrupted.
- **Enable true long-horizon tasks:** Most chat agents stall after a handful of turns or drown in context rot. BLACKICE combines persistent multi-turn **Goals** (completion criteria, turn limits, stop times, automatic model failover) with 512K context compaction and code-first offloading so multi-hour and overnight runs actually complete.

All of it stays Apache-2.0 licensed, free of telemetry, model-agnostic (local or cloud), and plain JavaScript with only **2 runtime npm packages** so every instruction, tool schema, and action log can be inspected directly.

> **Scope boundary — what "control your PC" means:** BLACKICE gives models access to its own built-in Chromium browser, your local files (including native DOCX/XLSX/PPTX/PDF reading), and shell commands under your Windows user account. It does **not** capture your desktop screen, move your physical mouse, type into other open apps, or offer voice control. If you want screen-level control of open desktop apps, see the [BLACKICE vs. OpenAI Skydive comparison](https://moonlightclarity.github.io/BLACKICE/openai-skydive-alternative/).

## Backstory

BLACKICE started as a solo project by [Dylan O'Berry](https://www.linkedin.com/in/dylan-o-berry/) after trying to automate real-world job searching with existing AI agent harnesses—and watching them break down at every turn. They interrupted constantly for every tiny attestation, weird application form, sponsorship question, and CAPTCHA, hijacked the desktop while browsing, and couldn't sustain long-horizon runs without babysitting.

BLACKICE was built to fix those exact failure modes: clear upfront boundaries instead of over-engineered approval loops, a background Chromium browser with clean human handoff only when a login or CAPTCHA genuinely needs you, and persistent Goal Mode for long-horizon work. Now **2,500+ commits** and **250+ tagged releases** (`v3.0.31`) deep, every Windows release is tested on a fresh VM before publishing and backed by verifiable proof—an unedited [57-minute session](https://www.youtube.com/watch?v=g6vcYIN7DMc), a 5-seed [LOCA-Bench 256K evaluation (75/75)](https://moonlightclarity.github.io/BLACKICE/loca-bench-256k/), and two complete [Apache-2.0 open textbooks](https://moonlightclarity.github.io/BLACKICE/open-textbooks/) produced end-to-end inside BLACKICE.

## Getting Started

### 1. Connect Gemini, ChatGPT, or Claude over MCP

BLACKICE publishes one shared HTTPS MCP endpoint (ending in `/mcp/chatgpt` over Tailscale Serve/Funnel) with OAuth + PKCE S256 and per-client approval.

| Client | Key Requirement | Setup Guide |
| --- | --- | --- |
| **Google Gemini** | Personal Google Account (US, 18+, Connected Apps on web) | [Gemini Connector](docs/GEMINI-CONNECTOR.md) · [Web Guide](https://moonlightclarity.github.io/BLACKICE/gemini-control-windows-pc/) |
| **ChatGPT** | Business / Enterprise / Edu plan on web (CIMD OAuth) | [ChatGPT Connector](CHATGPT-CONNECTOR.md) · [Web Guide](https://moonlightclarity.github.io/BLACKICE/chatgpt-control-windows-pc/) |
| **Claude** | Free (1 connector) or paid plans; requires HTTPS port **443** | [Remote Access](REMOTE-ACCESS.md) · [Web Guide](https://moonlightclarity.github.io/BLACKICE/claude-control-windows-pc/) |
| **Other MCP Clients** | Streamable HTTP (Antigravity, MiniMax Code, custom) | [Windows MCP Server](https://moonlightclarity.github.io/BLACKICE/windows-mcp-server/) |

**Verify any connection:** Run the panel's test prompt so the assistant calls `blackice_direct_status` with a unique `nonce` and confirms `available: true`, `mode: "direct-execution"`, and `modelStarted: false`. Revoke any client independently under **Config → App connections**.

### 2. Configure Local or Cloud Models

Inside BLACKICE, models live under **Config → Models** (separate from **Config → App connections**):

| Route | Setup Path | Guide |
| --- | --- | --- |
| **Codex & Claude Code** | **Config → Models → Accounts** (uses signed-in CLIs) | [Codex & Claude Code Guide](https://moonlightclarity.github.io/BLACKICE/codex-claude-code-windows-app/) |
| **Cloud APIs (12+ presets)** | **Config → Models → Add API** (OpenAI, Anthropic, OpenRouter, Gemini, Mistral, etc.) | [API Providers](docs/API-PROVIDERS.md) |
| **Bundled `llama.cpp` (GGUF)** | **Config → Models → Local models** (Vulkan GPU / CPU) | [Bundled llama.cpp](docs/BUNDLED-LLAMA.md) |
| **Ollama & LM Studio** | **Config → Models → Local models → More options** | [Local Models](docs/local-models.md) · [Ollama Guide](https://moonlightclarity.github.io/BLACKICE/ollama-browser-agent-windows/) |

### 3. Run Autonomous Overnight Goals

1. Describe your task in **Chat** and click **Goal: Off** beside the composer.
2. Add **Done when** criteria, an optional **Turn limit**, and an optional **Stop at** time (e.g., `"until 6 AM Eastern"`).
3. Click **Start Goal** and keep Windows awake (**Settings → Power & battery → Sleep: Never** for overnight runs).

Goals require an explicit completion report addressing every saved criterion before finishing, support automatic fallback models on provider errors, and compact long history at 512K tokens by default. See the [Goal Mode Guide](docs/GOAL-MODE.md).

### 4. Inside the Workspace

| Analysis Workbench (`Analysis`) | SVG Artwork & Briefing Studio (`Draw`) |
| :---: | :---: |
| ![BLACKICE Analysis Workbench](docs/screenshots/blackice-analysis.png) | ![BLACKICE Draw Studio](docs/screenshots/blackice-draw.png) |

<p align="center">
  <img src="docs/screenshots/blackice-runtime.png" alt="BLACKICE Editable Runtime" width="85%" />
  <br />
  <em>Editable Runtime — customize system instructions, reusable skills, and internal tool descriptions with full audit history.</em>
</p>

- **Analysis:** Calibrated ICD-203 intelligence workbench with Map, Outline, Model, and Hypothesis-vs-Evidence Matrix views, Admiralty source ratings, and reversal triggers.
- **Draw:** Generate and iteratively edit SVG diagrams, charts, and mockups up to 8 MB with reference images and revision history.
- **Prompt Gateway & Adversarial Audit:** Local loopback proxy (`127.0.0.1`) for uncapped wire thinking traces (Thinking Summary vs. Raw CoT), mid-turn injection banners, and per-chat **Off / Crude / RAE** audit mode ([Prompt Gateway](docs/PROMPT-GATEWAY.md) · [Adversarial Audit](docs/ADVERSARIAL-AUDIT.md)).

### 5. Benchmarks & Open Artifacts

| Benchmark / Artifact | Result | Notes & Full Report |
| --- | --- | --- |
| **LOCA-Bench 256K** (MiniMax M3.1 Flash) | **75 / 75 (100%)** across 5 seeds (**60/60** frozen) | Up from **60.3%** on official ReAct (+39.7 pp, scaffold-vs-scaffold); strict isolation + 2 disclosed 1-line upstream Windows/`perPage` grader fixes ([Full 5-Seed Report](https://moonlightclarity.github.io/BLACKICE/loca-bench-256k/)). |
| **Writing the Situation** (HTML5 Textbook) | **42 interactive widgets**, 15 SVGs, 0 network calls | Apache-2.0 college workbook built in **64.1 min** on a $22/mo plan ($0 extra API cost) ([Read Online](https://moonlightclarity.github.io/writing-the-situation-open-textbook/) · [Overview](https://moonlightclarity.github.io/BLACKICE/open-textbooks/)). |
| **English Composition I** (Uncalibrated Pilot) | **240 pages**, 90,542 words, 9/9 QA passing | Built without a dedicated textbook skill ([Read Online](https://moonlightclarity.github.io/english-composition-1-open-textbook/) · [Repo](https://github.com/MoonlightClarity/english-composition-1-open-textbook)). |

## Documentation Index

| Topic | Guide |
| --- | --- |
| Full web documentation & search-friendly guides | [moonlightclarity.github.io/BLACKICE](https://moonlightclarity.github.io/BLACKICE/) |
| API providers & presets | [docs/API-PROVIDERS.md](docs/API-PROVIDERS.md) |
| Local LLMs (`llama.cpp`, Ollama, LM Studio) | [docs/local-models.md](docs/local-models.md) · [docs/BUNDLED-LLAMA.md](docs/BUNDLED-LLAMA.md) |
| Autonomous Goal Mode | [docs/GOAL-MODE.md](docs/GOAL-MODE.md) |
| MCP connectors (Gemini, ChatGPT, Claude, Remote) | [docs/GEMINI-CONNECTOR.md](docs/GEMINI-CONNECTOR.md) · [CHATGPT-CONNECTOR.md](CHATGPT-CONNECTOR.md) · [REMOTE-ACCESS.md](REMOTE-ACCESS.md) |
| Prompt Gateway & Adversarial Audit | [docs/PROMPT-GATEWAY.md](docs/PROMPT-GATEWAY.md) · [docs/ADVERSARIAL-AUDIT.md](docs/ADVERSARIAL-AUDIT.md) |
| Runtime instructions & audit logs | [docs/instruction-audit.md](docs/instruction-audit.md) |
| Saved credentials & password vault | [docs/credential-authentication.md](docs/credential-authentication.md) |
| Storage, diagnostics & upgrade recovery | [docs/STORAGE-MANAGEMENT.md](docs/STORAGE-MANAGEMENT.md) · [docs/persistence-diagnostics.md](docs/persistence-diagnostics.md) · [docs/WINDOWS-UPGRADE-RECOVERY.md](docs/WINDOWS-UPGRADE-RECOVERY.md) |
| Release notes & packaging | [RELEASE-NOTES.md](RELEASE-NOTES.md) · [SIGNING-AND-RELEASE.md](SIGNING-AND-RELEASE.md) |
| Privacy & third-party notices | [PRIVACY.md](PRIVACY.md) · [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) |

## Contributing

Contributions—bug reports, documentation fixes, local-model reports, and pull requests—are welcome!

- Read [CONTRIBUTING.md](CONTRIBUTING.md) for setup, testing (`npm test`, `npm run docs:check`), and PR workflow.
- Read [AGENTS.md](AGENTS.md) and [docs/frontend-development.md](docs/frontend-development.md) before modifying runtime or UI code.
- Look for [`good first issue`](https://github.com/MoonlightClarity/BLACKICE/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) items to get started.

## Security & Code of Conduct

- **Security:** Please report vulnerabilities privately via [GitHub Security Advisories](https://github.com/MoonlightClarity/BLACKICE/security/advisories/new) or email. See [SECURITY.md](SECURITY.md) for our security model and response timeline.
- **Code of Conduct:** Participation in this project is governed by the [Contributor Covenant Code of Conduct](CODE_OF_CONDUCT.md).

## Support & Community

- **Questions & Ideas:** [GitHub Discussions](https://github.com/MoonlightClarity/BLACKICE/discussions)
- **Bug Reports & Feature Requests:** [GitHub Issues](https://github.com/MoonlightClarity/BLACKICE/issues/new/choose)
- **Maintainer:** Dylan O'Berry — [dylanaoberry@gmail.com](mailto:dylanaoberry@gmail.com) · [LinkedIn](https://www.linkedin.com/in/dylan-o-berry/)

## License

BLACKICE is licensed under the [Apache License 2.0](LICENSE). Third-party components retain their respective licenses in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
