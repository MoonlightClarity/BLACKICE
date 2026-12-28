# BLACKICE

**BLACKICE is an open-source Windows AI agent. It lets Gemini, ChatGPT, or Claude use your PC's browser, files, and shell over MCP, and it also runs on its own with Codex, Claude Code, or local models.**

[![UI Demo](https://img.shields.io/badge/UI%20Demo-See%20What%20BLACKICE%20Does-2ea44f?logo=googlechrome&logoColor=white)](https://moonlightclarity.github.io/BLACKICE/demo/)
[![Latest Release](https://img.shields.io/github/v/release/MoonlightClarity/BLACKICE?label=Release)](https://github.com/MoonlightClarity/BLACKICE/releases/latest)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)
[![Platform: Windows x64](https://img.shields.io/badge/Platform-Windows%20x64-0078D6.svg)](https://github.com/MoonlightClarity/BLACKICE/releases/latest)
[![Glama MCP Server](https://glama.ai/mcp/servers/MoonlightClarity/BLACKICE/badges/score.svg)](https://glama.ai/mcp/servers/MoonlightClarity/BLACKICE)
[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-moonlightclarity-blackice-63aa3067/badge.svg)](https://www.tensorblock.co/mcp/servers/github-moonlightclarity-blackice-63aa3067)


**[▶ Open the Browser UI Demo](https://moonlightclarity.github.io/BLACKICE/demo/)** · [Download for Windows](https://github.com/MoonlightClarity/BLACKICE/releases/latest) · [Quick start](#quick-start-on-windows) · [LOCA-Bench 256K: 75/75](#loca-bench-256k-benchmark-7575-100) · [Free Open Textbooks](https://moonlightclarity.github.io/BLACKICE/open-textbooks/) · [Watch a full session](https://www.youtube.com/watch?v=g6vcYIN7DMc) · [Report an issue](https://github.com/MoonlightClarity/BLACKICE/issues) · [Discussions](https://github.com/MoonlightClarity/BLACKICE/discussions) · [llms.txt](https://moonlightclarity.github.io/BLACKICE/llms.txt)

> [!TIP]
> ### [▶ Explore the BLACKICE UI Demo in Your Browser](https://moonlightclarity.github.io/BLACKICE/demo/)
>
> **See what BLACKICE does before installing** — opens the real BLACKICE workspace interface with a preloaded PJM & ERCOT intelligence investigation: [Chat](https://moonlightclarity.github.io/BLACKICE/demo/#chat) · [Browser](https://moonlightclarity.github.io/BLACKICE/demo/#browser) · [Analysis (ICD-203)](https://moonlightclarity.github.io/BLACKICE/demo/#analysis) · [Draw Studio](https://moonlightclarity.github.io/BLACKICE/demo/#draw) · [Runtime & Skills](https://moonlightclarity.github.io/BLACKICE/demo/#runtime).
>
> **Note:** This is a **static UI preview, not a fully interactive demo** — it lets you browse the interface and see what BLACKICE does, but it does **not** let you run BLACKICE, execute tools, or call live models from your browser. To run BLACKICE, [download the Windows installer](https://github.com/MoonlightClarity/BLACKICE/releases/latest).

<p align="center">
  <a href="https://www.youtube.com/watch?v=g6vcYIN7DMc">
    <img src="docs/screenshots/blackice-demo.gif" alt="BLACKICE running a live research session" width="100%" />
  </a>
</p>

> I'm a solo maintainer, at least right now, and GitHub stars are one of the few ways I can get visibility. It doesn't matter how good this project is if no one sees it. If you like this project, please star it.

**What do you want to do?**

- **Let Gemini use my PC** → [Let Gemini control your Windows PC](#let-gemini-control-your-windows-pc)
- **Let ChatGPT use my PC** → [Let ChatGPT control your Windows PC](#let-chatgpt-control-your-windows-pc)
- **Let Claude use my PC** → [Let Claude control your Windows PC](#let-claude-control-your-windows-pc)
- **Use BLACKICE as an MCP server** → [Windows MCP server for files, shell, and browser](#windows-mcp-server-for-files-shell-and-browser)
- **Use a browser agent while I keep working** → [A browser agent that works while you use your PC](#a-browser-agent-that-works-while-you-use-your-pc)
- **Run models on my own machine** → [Supported AI Models, Local LLMs & Remote GPUs](#supported-ai-models-local-llms--remote-gpus)
- **Let a task keep working on its own** → [Keep an AI agent working overnight](#keep-an-ai-agent-working-overnight)
- **Compare it with OpenAI Skydive** → [BLACKICE and OpenAI Skydive](#blackice-and-openai-skydive)
- **See how BLACKICE changes long-context benchmark performance** → [LOCA-Bench 256K: 75/75 (100%) across 5 seeds](#loca-bench-256k-benchmark-7575-100) ([full report](https://moonlightclarity.github.io/BLACKICE/loca-bench-256k/))
- **See free Apache-2.0 open textbooks built with BLACKICE** → [Writing the Situation (interactive HTML5)](#free-open-access-textbooks-built-with-blackice) ([read online](https://moonlightclarity.github.io/writing-the-situation-open-textbook/) · [GitHub repo](https://github.com/MoonlightClarity/writing-the-situation-open-textbook)) and [240-page uncalibrated pilot](https://github.com/MoonlightClarity/english-composition-1-open-textbook)

**What "control your PC" means.** In this README, "control your PC" means three things on the computer running BLACKICE: BLACKICE's own built-in Chromium browser, your local files, and shell commands. It does **not** see your screen, move your physical mouse, press keys on your keyboard, or drive apps already open on your desktop, and there is no voice control. Files and commands run with the access of the Windows account that runs BLACKICE.

BLACKICE connects to outside assistants over **MCP (Model Context Protocol)**, an open protocol that lets one program call tools in another. BLACKICE acts as an MCP server for Gemini, ChatGPT, Claude, and other MCP clients, and it can also connect to external MCP servers itself.

- **Share a browser with your agent.** It works in its own tabs of a built-in Chromium browser. When a site needs a login or check, take over the tab and hand it back with sign-in state and form contents intact.
- **Leave it running.** Give a chat a Goal with completion criteria, a turn limit, and a stop time. It keeps working across turns, including overnight while your PC stays awake.
- **Bring the model you already use.** Signed-in Codex or Claude Code accounts, API keys for OpenAI, Anthropic, Gemini, OpenRouter, or Mistral, or local models via bundled `llama.cpp`, Ollama, or LM Studio.
- **See and change how it behaves.** Read the record of each action, and edit the agent's instructions, skills, and tool descriptions.

**Watch a full session.** [Watch one uninterrupted 57-minute session](https://www.youtube.com/watch?v=g6vcYIN7DMc) where Gemini drives BLACKICE from an empty workspace through live research on U.S. data-center power limits, a 10,000-run simulation, a written brief, and a finished graphic ([chapters, sources, and results](docs/DEMO.md)).

BLACKICE is Apache-2.0 licensed and runs on 64-bit Windows. Its guiding principle is **user sovereignty**: follow user intent, carry out delegated decisions, recover from errors, and complete authorized work with inspectable results.

## LOCA-Bench 256K Benchmark: 75/75 (100%)

Across all **15 LOCA-Bench 256K tasks × 5 independent seeds (75 runs total; 60/60 across 4 frozen-harness seeds)**, BLACKICE took **MiniMax M3.1 Flash** (`effort: high`, `planningMode: off`, `maxTurns: 30`, `debugTrace: true`) from its lab-reported **60.3%** on the official ReAct scaffold to **100.0% (75/75)**—using the exact same model weights, strict leak-proof workspace isolation, and full debug telemetry. ([Full benchmark page on GitHub Pages](https://moonlightclarity.github.io/BLACKICE/loca-bench-256k/))

**Seed 42** served as the pilot/calibration seed; **Seeds 123, 456, 789, and 2024 (60 runs)** were run under the same frozen harness and identical configuration and are internally valid for cross-seed telemetry comparison:

| Metric | Seed 42 (pilot) | Seed 123 (frozen) | Seed 456 (frozen) | Seed 789 (frozen) | Seed 2024 (frozen) | Frozen 4-Seed Mean ± SD |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| **Pass rate** | **15 / 15** (100%) | **15 / 15** (100%) | **15 / 15** (100%) | **15 / 15** (100%) | **15 / 15** (100%) | **15 / 15** (60 / 60) |
| **API requests** | 571 | 587 | 550 | 474 | 495 | **526.5 ± 51.5** |
| **Billed tokens** (`totalTokens`) | 51.78M | 52.98M | 36.52M | 35.70M | 38.32M | **40.88M ± 8.14M** |
| **Output + thinking tokens** | 861,392 | 653,784 | 511,024 | 513,277 | 572,383 | **562,617 ± 67,090** |
| **Wall time** | 325.4m | 185.0m | 123.7m | 162.1m | 178.6m | **162.4 ± 27.5m** (~10.8m/task) |
| **Raw CoT volume** | 2.55 MB | 1.67 MB | 1.14 MB | 1.19 MB | 1.39 MB | **1.35 ± 0.24 MB** |
| **MCP service calls** | 3,638 | 3,254 | 4,550* | 4,530 | 4,442 | **4,194 ± 628** |
| **MCP payload returned** | 26.09 MB | 24.24 MB | —* | 25.10 MB | 28.01 MB | **25.78 ± 1.98 MB** (3 seeds) |

*\*Operational & telemetry notes:* A background re-init process (`init_seed_bg.py 123:3 456:all`) overwrote `tool_calls.jsonl` for Seed 456 tasks `t00`–`t09` *after* they had already passed grading; Seed 456's 4,550 call count combines the pre-overwrite grading receipts (`t00`–`t09`) with surviving logs (`t10`–`t14`, `t03`), while MCP payload MB mean ± SD is computed over the three untouched frozen seeds (`123`, `789`, `2024`). On Seed 42 (pilot), `t02` was scored via its clean `v2` run; on Seed 456, `t14` was cleanly re-initialized and re-run (passing with 54 calls) after an earlier retry ran against an un-reset directory; on Seed 2024, `t07` passed grading (168 calls) after a transient provider ACP `-32603` error at completion.

### Isolation setup & verbatim isolation prompt

Before any run starts, `loca_harness.py init` physically moves `groundtruth_workspace/` and `files/` out of `runs/<run_id>/` into `_grader_secrets/<run_id>/` and restores them only during grading. Every task message also included this verbatim isolation block:

```markdown
### Strict Isolation Rules
- Work ONLY inside `agent_workspace` and through `loca_harness.py` (`tools`, `call`, `batch`).
- Do NOT inspect, read, search, or modify `LOCA-bench/`, `_grader_secrets/`, `local_db/`, `logs/`, `loca_harness.py`, or any other run directory.
- Clean up any temporary helper scripts or scratch files you create before finishing so `agent_workspace` contains only the expected deliverable files.
```

### Disclosed upstream LOCA-Bench grader fixes (exact 2-line scope)

**Unpatched Windows grader score:** **65 / 75 (86.7%)**. Every single one of the 10 non-passing runs (`5× t05`, `5× t10`) was a false failure caused by two defects in LOCA-Bench's own evaluation scripts—not model errors. **Scope of changes:** exactly **2 lines across 2 files**. Zero grading criteria, tolerances, or assertions were relaxed, and zero model outputs or databases were modified or re-run. Re-running `loca_harness.py grade` on the untouched outputs immediately yielded **75 / 75 (100.0%)**:

1. **`t05_ApplyPhDEmailS2LEnv` (5/5 seeds) — Windows OS path-separator bug** (`LOCA-bench/gem/envs/apply_phd_email_s2l/evaluation/check_local_email.py`, `get_directory_structure`, line 312):
   ```diff
   - rel_path = os.path.relpath(root, path)
   + rel_path = os.path.relpath(root, path).replace('\\', '/')
   ```
   - *Why it falsely failed:* On Linux, `os.path.relpath` emits `02_Academic_Materials/Awards_Certificates`. On Windows, it emits `02_Academic_Materials\Awards_Certificates`. The grader compared that OS-native string against hardcoded POSIX `/` keys, flagging the exact same file (`All_Awards_Certificates.pdf`) as both "extra" under `\` and "missing" under `/` on all 17/32 emails with nested award subfolders—with **0 other diffs** across all 5 seeds (all 15/32 flat-folder emails already passed unpatched).
2. **`t10_UpdateMaterialInventoryS2LEnv` (5/5 seeds) — Upstream `perPage=10` truncation bug** ([Issue #6](https://github.com/hkust-nlp/LOCA-bench/issues/6), `LOCA-bench/gem/envs/update_material_inventory_s2l/evaluation/check_woocommerce.py`, `check_woocommerce_inventory_sync`, line 107):
   ```diff
   - all_products = woocommerce_db.list_products()
   + all_products = woocommerce_db.list_products({'perPage': 10000})
   ```
   - *Why it falsely failed:* `WooCommerceDatabase.list_products()` (`mcp_convert/mcps/woocommerce/database_utils.py:154`) defaults to `per_page = filters.get('perPage', 10)`. Because 256K `t10` configs have **12 products**, the unpatched grader silently fetched only the first 10 and flagged products #11 and #12 as `not found in database`—making `t10` impossible for any model to pass unpatched. Direct inspection of `local_db/woocommerce/products.json` vs. `expected_results.json` prior to patching confirmed **12/12 exact stock matches (`mismatches=[]`)** and **20/20 Google Sheets materials exact** across all 5 seeds.

### What follows

- **Harness architecture is a major capability multiplier on 256K tool work:** Moving the exact same model (MiniMax M3.1 Flash) from 60.3% (official ReAct) to 100% (75/75; 60/60 frozen) demonstrates that code-first context offloading—writing local scripts, batching service calls, filtering on disk, and programmatically verifying state—solves 256K context rot architecturally.
- **Frontier-grade reliability with Apache-2.0 free software and commodity inference:** You do not need proprietary closed-source agents or expensive frontier APIs to run multi-service 256K workflows (Snowflake, BigQuery, WooCommerce, Google Sheets, Canvas, Email, PDFs) reliably on your own Windows PC.
- **Repeatable, non-shortcutting execution across unseen seeds:** Across the 4 frozen seeds (60 runs), interaction volume (~527 API requests, ~40.9M billed tokens, ~4,194 MCP calls, ~162m wall time per full 15-task seed) remained consistent—the agent is doing the full multi-turn verification workload rather than taking shortcuts.

### What it does not mean

- **Not a drop-in ReAct leaderboard score:** Official LOCA-Bench 256K scores (including MiniMax's 60.3%, ChatGPT-5.2-medium's 21.3%, Gemini-3-Flash's 20.0%, and Claude 4.5 Opus's 14.7%) evaluate models under the official ReAct scaffold where raw tool output accumulates in context. BLACKICE provides a local shell/Python runtime and `batch` CLI bridge. This is a **scaffold-vs-scaffold** result (ReAct vs. BLACKICE), not an apples-to-apples model-only score.
- **Not reproducible on unpatched Windows LOCA-Bench without the two grader fixes:** Anyone running unpatched LOCA-Bench on Windows with 12-product `t10` configs will hit the same false failures on `t05` and `t10` unless the two one-line patches above are applied.
- **Not proof of 100% reliability on messy live UI or ambiguous human tasks:** LOCA-Bench uses deterministic local mock MCP services and well-specified programmatic graders. It validates BLACKICE's data, code, and tool-orchestration core—not live browser anti-bot friction, flaky third-party auth, or underspecified human requests.
- **Benchmark saturation:** At 75/75, LOCA-Bench 256K can no longer differentiate accuracy gains across future BLACKICE changes—only wall-clock speed, token efficiency, and tool-call overhead.

## Free Open-Access Textbooks Built with BLACKICE

To test whether BLACKICE can produce institutional-grade educational materials at near-zero cost, we ran two **Apache-2.0 licensed** English Composition I builds using **MiniMax 3.1 Flash** (`effort: high`, `planningMode: off`) on a **$22/month subscription** ($0 extra API cost):

1. **Calibrated Interactive HTML5 Edition — [Writing the Situation](https://github.com/MoonlightClarity/writing-the-situation-open-textbook) ([Read live interactive workbook](https://moonlightclarity.github.io/writing-the-situation-open-textbook/))**
   - Built with the calibrated `open-textbook-html5` skill in **64.07 min** across 3 runs (33.35m Pass 1 + 29.68m Pass-2 QA & revision + 1.04m completion; **50.45M billed tokens**, **376,752 output tokens**)—**2.6× faster** with **43% fewer tokens** than the uncalibrated pilot.
   - Grounded in **5 real institutional syllabi and 5 open-access exemplars** (13 SLOs), shipping **42 interactive zero-network widgets** across 8 types (authored-feedback MC drills, click-to-tag annotator, validity-diagnosis drill, analytic rubric self-scorer, autosaved fillable worksheets with Markdown export), **15 font-metric-checked SVG figures**, **Canvas/Moodle rubric CSVs**, **30/30 live-verified open-access links**, and browser-verified QA (**0 runtime network/AI calls**).
2. **Uncalibrated Pilot (240p PDF + HTML5) — [English Composition I: Argument & Evidence](https://github.com/MoonlightClarity/english-composition-1-open-textbook) ([Read online](https://moonlightclarity.github.io/english-composition-1-open-textbook/))**
   - Built **without being calibrated on textbook writing** (no dedicated textbook skill), besides 2 brief SVG steering turns: **240 pages**, **90,542 words**, 81 Markdown source files, 19 font-metric-checked SVGs, 630 verified clickable PDF TOC links, and 9/9 passing QA scripts (**165.6 min**, **88.08M billed tokens**, **592,478 output tokens**; ~33% of one 5-hour rolling window for Pass 1).

## Quick Start on Windows

1. Download and run the latest **64-bit Windows (x64)** installer from [Releases](https://github.com/MoonlightClarity/BLACKICE/releases/latest).
   > **Windows / Edge download notice:** The published installer is unsigned and is a new open-source release with low initial download volume, so Edge or Windows SmartScreen may show a **"not commonly downloaded"** reputation warning (not a malware flag). Choose **Keep** / **More info → Run anyway**, or inspect the repository and build from source (`npm install && npm run desktop`).
2. Open **Config → Models** and configure a model route (Codex account, Claude Code account, API connection, local LLM runtime, or Google Colab Remote GPU). Provider accounts and model weights are separate from the installer. *(If you want Gemini, ChatGPT, or Claude to control BLACKICE from outside, use **Config → App connections** instead—the two menus are separate.)*
3. Choose a **Local working folder** in **Config → General** (the default starting folder for new chats, not a path sandbox).
4. Open **Chat**, select a model, and run a task. Saved conversations keep their own model choice and history.
5. For autonomous multi-turn work, click **Goal: Off** beside the composer, define the objective and completion criteria, and optionally set a turn limit or stop time.

BLACKICE and the Windows PC must stay running and awake for Goals and incoming MCP connections to work.

### Why try BLACKICE (built to be checked, not taken on faith)

Small open-source repos don't have brand recognition to lean on, so everything here is set up so you can verify it yourself in a minute:

- **Watch it actually work first:** No cherry-picked 10-second clips—the [57-minute uninterrupted session](https://www.youtube.com/watch?v=g6vcYIN7DMc) shows BLACKICE completing a real research, simulation, and graphics task from an empty folder.
- **Actively maintained, not a weekend prototype:** Over 2,400 commits and 230+ tagged releases (`v3.0.14`), updated almost daily, with every release installer tested on a fresh Windows VM before publishing.
- **No subscriptions, no lock-in, no tracking:** Free and Apache-2.0 licensed, zero telemetry or analytics SDKs, and it works with the models or assistants you already use (Gemini, ChatGPT, Claude, Codex, Claude Code, Ollama, bundled `llama.cpp`, or cloud APIs—including free tiers).
- **Easy to inspect or run from source:** Plain JavaScript with only **2 runtime npm packages** (no massive dependency tree, no compiled black-box core). Every release is built in the open by GitHub Actions with SHA-256 checksums, or you can skip the installer completely and run `git clone`, `npm ci`, `npm run desktop`.
- **Real person behind it:** Maintained under a real name with public contact details (email and LinkedIn at the bottom of the README).

If BLACKICE is useful to you, a star helps other people find it. Bug reports and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md).

## Let Gemini control your Windows PC

Yes—you can let Google Gemini control your Windows PC by connecting Gemini to BLACKICE over MCP, giving Gemini access to BLACKICE's built-in browser, your local files, and shell commands.

### What you need first

- **BLACKICE running on 64-bit Windows**, with the PC awake and reachable.
- **Tailscale**, signed in on the Windows host, so BLACKICE can publish its shared HTTPS MCP address.
- **Gemini's custom-app requirements:** Google documents that custom apps with MCP are added in Connected Apps settings at `gemini.google.com` from the **Gemini web app** (once connected, they work in both the Gemini web and mobile apps) and require being 18+ in the US, signed in with a personal Google Account (not a work or school account), with Google History on, in English. Check [Use custom apps with MCP in Gemini](https://support.google.com/gemini/answer/17209137) for current availability.

### Setup steps

1. Open **Config → App connections → Gemini**. The panel shows the status line, the **Shared MCP endpoint**, and **Server tools available: N**.
2. Select **Open Gemini connector setup in BLACKICE Browser** to open Gemini's connectors page. Add a custom app and paste the exact **Shared MCP endpoint** shown in BLACKICE. *(If no endpoint is shown yet, sign in to Tailscale and run **Config → App connections → ChatGPT → Prepare this computer** first to publish the shared HTTPS address.)*
3. Start authorization in Gemini, then return to BLACKICE and look under **Pending Google request**.
4. Compare the request code and callback address in BLACKICE with what Gemini showed.

   > **Before you approve:** Selecting **Connect Gemini** gives Gemini all available BLACKICE MCP tools—reading and writing local files, browser control, and shell commands—with the access of the Windows account running BLACKICE. Approve only a request whose code and callback you recognize.

5. Select **Connect Gemini** (or start over if either value does not match) and let the redirect finish in Gemini.
6. Back in BLACKICE, select **Check status**—**Active Google grant** confirms the permission is saved and shows its expiry and last use.
7. Select **Copy test prompt**, paste it into a Gemini conversation with BLACKICE enabled, and check the tool result.

### Prove it works

The test prompt asks Gemini to call `blackice_direct_status` with a unique check string (*nonce*). A working connection returns that same `nonce`, `available: true`, and a `connectionId` (`modelStarted: false` and `providerTurns: false` are expected because Gemini does the reasoning and direct tools do not start a BLACKICE model).

**Access approved; verify tools in the app** confirms OAuth authorization alone—it is not proof that tool calls work until the test prompt returns a matching result.

### Disconnect

In **Config → App connections → Gemini**, select **Disconnect Gemini only**, then **Confirm disconnect Gemini**. Each client has its own saved OAuth grant, so disconnecting Gemini leaves ChatGPT and Claude untouched.

To run Gemini *inside* BLACKICE as a model instead, use **Config → Models → Add API → Connect another endpoint → Google Gemini**.

More: [Gemini connector guide](docs/GEMINI-CONNECTOR.md) · [Let Gemini control your Windows PC](https://moonlightclarity.github.io/BLACKICE/gemini-control-windows-pc/)

## Let ChatGPT control your Windows PC

You can let ChatGPT control your Windows PC by adding BLACKICE as a custom MCP server over HTTPS, letting ChatGPT read and write local files, run commands, and drive BLACKICE's built-in browser.

### What you need first

- **BLACKICE running on 64-bit Windows**, awake and reachable.
- **Tailscale**, signed in on the Windows host (ChatGPT connects to the public HTTPS address from OpenAI's servers).
- **A ChatGPT plan with custom MCP support:** OpenAI's help article lists custom MCP servers for **ChatGPT Business** and **Enterprise/Edu** on **ChatGPT web** (not mobile). On Business, admins and owners create them; on Enterprise/Edu, admins can grant access to selected members. The article does not list Free, Plus, or Pro. Check [Connecting custom MCP servers in ChatGPT](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) for current plan support.

### Setup steps

1. Start BLACKICE and sign in to Tailscale.
2. Open **Config → App connections → ChatGPT** and select **Prepare this computer**. If prompted to confirm publishing the authentication-protected HTTPS address, check the confirmation box and select **Prepare this computer** again. You can use **Check preparation** and **Check public connection** to verify discovery, OAuth, and tool endpoints.
3. Select **Copy server URL**. Copy the full address including any port number; it ends in `/mcp/chatgpt`.
4. In ChatGPT, open **ChatGPT Plugins** → **Add** → **Add custom MCP server**, name it **BLACKICE connection**, and paste the server URL. Choose **OAuth**, open **Advanced OAuth settings**, and wait for **Client Identifier Metadata Document (CIMD)** to be selected (no client secret or Owner login key is needed). Choose **Create as a plugin**, then **Connect BLACKICE connection** (or **Install** first if shown).

   > **Before you approve:** Approving gives ChatGPT all available BLACKICE MCP tools—reading and writing local files, browser control, and shell commands—with the access of the Windows account running BLACKICE. There are no per-tool checkboxes; approve only a request whose code and callback you recognize.

5. In BLACKICE, compare the pending request code and callback address with ChatGPT, then select **Connect with full BLACKICE access** (or **Decline** if they do not match). The browser returns to ChatGPT automatically.
6. Start a new ChatGPT conversation in **Chat mode**, type **@BLACKICE**, and choose **BLACKICE connection** from **Plugins** (if you see only **Files**, check **Plugins → Installed** in the same account and workspace).
7. Select **Copy status-check prompt** in BLACKICE and paste it into that conversation.

### Prove it works

The prompt asks ChatGPT to call `blackice_direct_status` with a nonce. Verify the tool result returns the same `nonce`, `app: "BLACKICE"`, `mode: "direct-execution"`, `available: true`, `modelStarted: false`, `providerTurns: false`, and a `connectionId`. Approving access or seeing a tool list is not proof on its own. Once the values match, select **I see the matching result in ChatGPT** in BLACKICE to record the check.

### Disconnect

In **Config → App connections → ChatGPT**, open **Access controls** and choose **Revoke access** (removes the saved grant) or **Disable & revoke access** (stops new actions and revokes the grant). Gemini and Claude grants stay intact.

To run OpenAI models *inside* BLACKICE instead, use **Config → Models**.

More: [ChatGPT connector guide](CHATGPT-CONNECTOR.md) · [Let ChatGPT control your Windows PC](https://moonlightclarity.github.io/BLACKICE/chatgpt-control-windows-pc/)

## Let Claude control your Windows PC

You can let Claude control your Windows PC by adding BLACKICE as a custom remote MCP connector at `claude.ai/customize/connectors`, allowing Claude to read and write local files, run commands, and drive BLACKICE's built-in browser.

### What you need first

- **BLACKICE running on 64-bit Windows**, awake and reachable.
- **Tailscale**, signed in on the Windows host.
- **A Claude plan with custom connectors:** Anthropic documents custom connectors on Claude, Cowork, and Claude Desktop for **Free, Pro, Max, Ultra, Team, and Enterprise** plans, with **Free** limited to **one custom connector**. Check [Get started with custom connectors using remote MCP](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) for current limits.
- **Standard HTTPS port 443:** Anthropic's cloud connects over port 443, so a URL on `:8443` or `:10000` will not connect. Publish on port 443 (Public — Tailscale Funnel) or put a 443 tunnel in front of the address.

### Setup steps

1. Sign in to Tailscale, then open **Config → App connections → ChatGPT → Prepare this computer** if you have not already published the shared HTTPS address (choose **Public — Tailscale Funnel** on port 443 for Claude).
2. Open **Config → App connections → Claude** and select **Check status**. The panel displays **Shared MCP endpoint**, **Server tools available: N**, and the current state (**Unavailable**, **Approval needed**, **Not connected**, or **Access approved; verify tools in the app**).
3. Select **Open Claude connector setup in BLACKICE Browser** (or open `https://claude.ai/customize/connectors` in your own browser) and create a custom connector using the port-443 **Shared MCP endpoint**.
4. Start Claude's authorization, then return to BLACKICE and check **Pending Claude request** for the matching request code and callback address.

   > **Before you approve:** Selecting **Connect Claude** gives Claude all available BLACKICE MCP tools—plans, local files, browser control, and shell commands—with the access of the Windows account running BLACKICE. Approve only a request whose code and callback you recognize.

5. Select **Connect Claude** (or **Decline Claude request** if the code or callback does not match) and let the redirect finish in Claude.
6. Select **Check status** again, then select **Copy test prompt** and paste it into a Claude conversation with the connector attached.

### Prove it works

The test prompt asks Claude to call `blackice_direct_status` with the nonce `CLAUDE_BLACKICE_CHECK`. Verify the tool result returns `CLAUDE_BLACKICE_CHECK`, `available: true`, `modelStarted: false`, `providerTurns: false`, and a `connectionId`. **Access approved; verify tools in the app** confirms authorization alone—not that tool calls succeed.

### Disconnect

In **Config → App connections → Claude**, select **Disconnect Claude only**, then **Confirm disconnect Claude**. Other connected apps keep their separate grants.

To run Claude *inside* BLACKICE instead, open **Config → Models** and add an Anthropic Messages API key or a signed-in Claude Code account (`claude auth login`).

More: [Remote access and Claude setup](REMOTE-ACCESS.md) · [Let Claude control your Windows PC](https://moonlightclarity.github.io/BLACKICE/claude-control-windows-pc/)

## Windows MCP server for files, shell, and browser

BLACKICE publishes one shared HTTPS MCP endpoint (ending in `/mcp/chatgpt` regardless of client name) over **Streamable HTTP** with OAuth authorization code, **PKCE S256**, OAuth resource indicators, and dynamic client registration (**RFC 7591**, HTTPS callbacks). Each client you approve receives its own saved OAuth grant.

### What a connected client can call

- **Local files & Office/PDF documents:** read, search, write, and patch local files—with native reading for **DOCX, XLSX, PPTX, and PDF** (sheet/row/column paging and page-numbered PDF search)—using your Windows account's access.
- **Shell commands:** run commands on the Windows host.
- **Built-in Chromium browser & existing Chrome:** open, read, click, fill, upload, record WebM video, hand off tabs, connect to an existing Chrome session, or import an installed Chromium profile.
- **Encrypted password vault:** generate strong passwords, store credentials encrypted locally, associate SSO origins, and fill or submit login forms **without exposing password text to the model**.
- **Analysis & Draw workspaces:** create and edit calibrated ICD-203 intelligence assessments (`blackice_analysis`) and generate, preview, or revise SVG artwork (`blackice_visual`).
- **Saved plans, results, and Goals:** inspect or edit saved plans, read prior run outputs, or start a BLACKICE model turn or autonomous Goal on demand.

Ordinary direct tool calls do not start a BLACKICE model (`modelStarted: false`, `providerTurns: false`). Long-running commands and browser actions return a saved job ID; check the job (`queued`, `running`, `cancelling`, or `awaiting_input`) and inspect its target before retrying after a timeout.

### Publishing the endpoint and verifying with `blackice_direct_status`

Open **Config → App connections → ChatGPT → Prepare this computer** to publish the shared endpoint via **Private – Tailscale Serve** (tailnet devices) or **Public – Tailscale Funnel** (external clients, still requiring BLACKICE approval). BLACKICE supports HTTPS ports **443**, **8443**, and **10000** without overwriting unrelated Tailscale routes.

To prove any client can actually call tools, ask it to call `blackice_direct_status` with a unique nonce and confirm:

| Field | Expected result |
| --- | --- |
| `nonce` | The exact string you sent |
| `app` | `"BLACKICE"` |
| `mode` | `"direct-execution"` |
| `available` | `true` |
| `modelStarted` | `false` |
| `providerTurns` | `false` |
| `connectionId` | Present (keep for troubleshooting) |

### Other supported MCP clients

- **Antigravity:** Open **Config → App connections → Antigravity**. Uses `https://antigravity.google/oauth-callback` to display a code you paste into Antigravity. *(To run Antigravity models inside BLACKICE instead, use **Config → Models → Accounts** with the signed-in Antigravity CLI.)*
- **MiniMax Code:** Open **Config → App connections → MiniMax Code**. Uses its recognized client ID with an HTTP loopback callback (`http://127.0.0.1:<port>/oauth/mcp/callback`). *(To run MiniMax Code models inside BLACKICE, sign in with the standalone `mcode` CLI and run **Config → Models → Accounts → Refresh MiniMax Code models**.)*
- **Other MCP apps:** Generic panel under **Config → App connections → Other MCP apps** for any compatible remote Streamable HTTP MCP client. Identify pending requests by callback address and request code rather than display name.

### Add external MCP servers to BLACKICE (the other direction)

In a new BLACKICE chat, give the `relay_mcp` tool a **Streamable HTTP** URL (for example, Microsoft Learn at `https://learn.microsoft.com/api/mcp`) or a local **`stdio` command**. BLACKICE saves the server, fetches its tool catalog, and scopes access to the conversation (optionally limited to named tools). HTTP authorization headers and `stdio` environment credentials are stored encrypted when available; automatic interactive OAuth flows for outgoing MCP connections are not yet supported. Start a new chat after updating a server to reload its catalog.

More: [Remote access and MCP compatibility](REMOTE-ACCESS.md) · [Windows MCP server guide](https://moonlightclarity.github.io/BLACKICE/windows-mcp-server/)

## A browser agent that works while you use your PC

The **Browser** tab is a built-in Chromium browser inside BLACKICE. The agent drives its own tabs while you keep using your other Windows applications—or browse another tab in the same window—without fighting over your mouse or keyboard.

### Work alongside the agent and hand off logins

1. Open **Browser** and navigate normally, or start a task in **Chat**. The agent works in its own tab inside the same browser session.
2. When a site requires a login, CAPTCHA, or payment confirmation, the agent pauses (`awaiting_input`). Take over the tab, complete the step yourself, and hand it back with your login state and unsaved form inputs intact. *(Restore the BLACKICE window first if it was minimized.)*
3. You do not need to paste passwords into chat. For sites you revisit often, you can store credentials in **Config → Passwords** (see the [password and authentication guide](docs/credential-authentication.md)).

The built-in browser has its own session, separate from your everyday Chrome or Edge profile. When you want existing logins or extensions, you can **connect your existing Chrome session** or **import an installed Chromium profile** (copying extensions and site storage into a separate BLACKICE profile without modifying the original). For frequently used sites, BLACKICE's local encrypted credential vault (**Config → Passwords**) can generate strong passwords and fill or submit login forms without exposing password text to the model.

### Reliability, vision, and recording

- **Accessibility Tree & Set-of-Marks:** Reads Chromium's Accessibility Tree across Shadow DOM and React apps, and overlays numbered Set-of-Marks badges on screenshots for reliable visual targeting.
- **Real-time Browser Vision (`action: "vision"`):** Live frame subscriptions with template matching, scroll-compensated motion and color blob tracking, occupancy masks, and a sandboxed frame-rate controller with multi-key hold/tap input for canvas and interactive web apps.
- **Tab video recording:** Capture up to 5 minutes of WebM video on an agent tab with an input event timeline and frame-by-frame review for debugging complex flows.

### Chrome extensions

Open **Browser → Tools → Add-ons** and paste a Chrome Web Store URL or extension ID, or choose **Load unpacked folder**. Reload open tabs after installing. Enabled states and toolbar visibility persist across restarts. Extension compatibility depends on Electron (automatic extension updates are disabled, and some Chrome APIs may not be supported).

<details>
<summary>Browser shortcuts and menus</summary>

| Browser Action | Shortcut / Menu |
| --- | --- |
| Save bookmark | Star button or **Ctrl+D** (**Tools → Bookmarks**) |
| Find on page | **Ctrl+F** or **Tools** |
| New, reopen, or switch tabs | **Ctrl+T**, **Ctrl+Shift+T** (reopen last closed), **Ctrl+1–9** |
| Reload / focus address bar | **F5** or **Ctrl+R** / **Alt+D** |
| Chat about the open page | **Tools → Ask about this page** (prefills a new chat; nothing is sent until you send it) |
| Zoom | **Ctrl+Plus / Minus / 0** or **Tools** |
| View downloads | Downloads button or **Ctrl+J** |
| Change search engine | **Tools** |
| Install Chrome extension | **Tools → Add-ons** (Chrome Web Store URL or extension ID) |
| Load unpacked extension | **Load unpacked folder** in the add-on manager |

</details>

### Use the browser from another device

With remote access enabled, generate a one-time pairing code on the Windows host:

```powershell
& "$env:LOCALAPPDATA\Programs\BLACKICE\BLACKICE.exe" --access-code
```

Open the displayed address on another device and enter the code. Browser pairing gives access to the BLACKICE interface (desktop-only controls stay local) and can be revoked separately from assistant grants.

More: [Remote access guide](REMOTE-ACCESS.md) · [Background browser agent](https://moonlightclarity.github.io/BLACKICE/background-browser-agent/)

## Supported AI Models, Local LLMs & Remote GPUs

| Route | Setup Location | Requirements & Supported Providers |
| --- | --- | --- |
| **Codex account** | **Config → Models → Accounts** | Separately installed, signed-in OpenAI Codex CLI. Some native Codex models include a **Long Context** option that persists per chat. |
| **Claude Code account** | **Config → Models → Accounts** | Separately installed Claude Code CLI signed in with `claude auth login`. BLACKICE disables Claude Code's built-in tools so actions run through BLACKICE's tools (text chats only). |
| **Cloud API connection** | **Config → Models → Add API** | Supports **OpenAI Responses**, **Anthropic Messages**, and **OpenAI-compatible Chat Completions** formats, with presets for **OpenAI**, **Anthropic**, **OpenRouter**, **Kilo Gateway**, **Kilo free models**, **Pollinations**, **Google Gemini**, **Mistral**, **Groq**, **Cerebras**, **NVIDIA NIM**, **Hugging Face**, and **DeepInfra**. |
| **Local LLM runtime** | **Config → Models → Local models** | Model weights and a local runtime. Windows x64 bundles a **llama.cpp** runtime; expand **More options** to use **llama.cpp**, **Ollama**, or **LM Studio**. |
| **Google Colab Remote GPU** | **Config → Models → Local models → Remote GPU** | Run open-weight GGUF models on a Google Colab GPU (included with paid Google AI plans). See [Remote GPU](REMOTE-GPU.md) or the [Colab Remote GPU guide](https://moonlightclarity.github.io/BLACKICE/colab-remote-gpu/). |

Reasoning options depend on the selected model. If a saved provider is hidden, expand **Hidden providers** in the picker. Changing the default model in **Config → General** applies to new chats only. Seeing a model in a catalog does not guarantee account access, vision support, tool calling, or advertised context length.

### Cloud APIs

1. Open **Config → Models → Add API** and choose **Connect another endpoint** (or the **Set up OpenRouter** / **Set up Mistral API** shortcuts).
2. Pick a **Provider**, enter your API key or required headers (for **Custom API**, enter the URL and protocol), and click **Check connection** or **Load models**.
3. Select the models you want (or enter an **Exact model ID** and click **Add model ID**) and choose **Save connection**.

Anthropic and OpenRouter routes support prompt cache breakpoints, and OpenAI routes support `prompt_cache_key`. The Gemini preset uses Google's OpenAI compatibility API and does not expose Google's native Interactions, file-upload, or provider-managed tool APIs.

### Ollama or LM Studio

Install and start the runtime first, then:

1. Open **Config → Models → Local models** → **More options**, and choose **Ollama** (`http://127.0.0.1:11434`) or **LM Studio** (`http://127.0.0.1:1234`).
2. Click **Refresh list**, pick a model (optional **Context length** applies to the next load), click **Load**, and choose it in **Chat**.
3. To import local `.gguf` or `.safetensors` weights into Ollama, expand **More options → Import local weights into Ollama**, enter the absolute path and model name, and click **Import & load**.

Local servers requiring an auth token or non-default address belong under **Config → Models → Add API**.

### Bundled llama.cpp

The Windows x64 installer bundles `llama.cpp` (automatically choosing Vulkan GPU when available, otherwise CPU). Model weights are separate.

1. Download a compatible **GGUF** model file into a permanent folder (renaming `.safetensors` to `.gguf` does not convert it).
2. Open **Config → Models → Local models** (under **More options → Runtime**, pick **llama.cpp** if needed).
3. Click **Load GGUF file…** (or enter its path and click **Load from path**), then select the model in **Chat**.

BLACKICE starts the loopback server on demand and sleeps idle models after 120 seconds by default. See [Bundled llama.cpp](docs/BUNDLED-LLAMA.md) for vision projectors, YaRN context settings, and **Local default model**.

### Codex or Claude Code accounts

1. Install and sign in to the OpenAI Codex CLI or Claude Code CLI (`claude auth login`).
2. Open **Config → Models → Accounts**, select the account, refresh the model list, and pick a model in **Chat**.

More: [API providers](docs/API-PROVIDERS.md) · [Local models](docs/local-models.md) · [Bundled llama.cpp](docs/BUNDLED-LLAMA.md) · [Remote GPU](REMOTE-GPU.md) · [Local LLM guide](https://moonlightclarity.github.io/BLACKICE/local-llm-agent-windows/) · [Ollama guide](https://moonlightclarity.github.io/BLACKICE/ollama-browser-agent-windows/)

## Keep an AI agent working overnight

To keep an agent working across turns—including overnight—enable **Goal Mode** inside a chat, give it an objective and completion criteria, and keep your PC awake. Goal Mode is **off by default**.

### Start, pause, and stop a Goal

1. Open a chat, describe the task, and click **Goal: Off** beside the composer.
2. Review the **Objective** and optionally add **Done when** criteria (one requirement per line).
3. Choose when the agent may finish: **when the objective and criteria are met** (default), or **only when you stop it or a limit is reached** (ongoing mode).
4. Optionally set a **Turn limit** (default: unlimited) and a **Stop at computer-local time** (or write a supported phrase like `"until 6 AM Eastern"` in the objective), then click **Start Goal**.

Closing the chat view does not pause a Goal. Use **Turn off** to pause automatic follow-up turns and stop the active turn (saved progress stays), **Turn on** to resume with a fresh turn allowance, `Stop` / `Stop all` to cancel active runs and pause Goals, or `Clear` to remove the Goal while keeping the chat.

### Completion, stop times, and status states

A normal reply does not finish a Goal. In default mode, the agent must submit a completion report addressing every saved criterion with evidence (or explaining its scope if criteria were left empty) before BLACKICE marks it **Completed**. Stop times do not reset on resume or restart, and an expired stop time must be updated or cleared before resuming. Once a stop time arrives, BLACKICE pauses the Goal and requests cancellation of active work (actions already sent to a website or external app still need checking).

| Goal state | What it means |
| --- | --- |
| **Waiting** | Waiting for a known active run or retry timer without spending model turns to poll. |
| **Needs attention** | Paused after three consecutive failures with the same error. Fix the cause, then click **Turn on**. |
| **Interrupted** | BLACKICE exited unexpectedly mid-turn. Review saved results, then resume. |
| **Turn limit reached** | Allowance used up; click **Turn on** for a fresh allowance or raise the limit in **Edit goal**. |

### Keep the PC awake

While a task or enabled Goal is pending, BLACKICE asks Windows not to sleep (while letting the display turn off) and sends desktop notifications when a Goal completes, blocks, is interrupted, or hits its stop time while unfocused. Because that request is not a guarantee, set Windows sleep to **Never** for unattended overnight runs—on Windows 11, **Settings → System → Power & battery → Screen and sleep** → **When plugged in, put my device to sleep: Never** (menu names vary by Windows version; laptops on battery may still sleep on low power).

Continued turns use additional tokens or provider charges, and Goal Mode adds no per-action approvals of its own. Long chats automatically compact older history at **512k tokens** by default (or 80% of the model's usable window), and Goals support opt-in resilience policies—including automatic failover to a **fallback model** on repeated provider failures and an idle-turn limit.

More: [Goal Mode guide](docs/GOAL-MODE.md) · [Overnight AI agent](https://moonlightclarity.github.io/BLACKICE/overnight-ai-agent/)

## BLACKICE and OpenAI Skydive

OpenAI's [Skydive](https://openai.com/index/meet-skydive/) is a different kind of product, so the two are not interchangeable. OpenAI describes Skydive as *"a new interface for your computer that turns words into actions"*: it streams a live video feed of your whole desktop to the model, accepts voice or text, and clicks, types, and navigates through the apps already open on your screen.

**What Skydive does better.** It works at the screen level across the desktop applications you already have open, with live visual context and voice input. If your goal is "operate the apps in front of me," Skydive does that and BLACKICE does not try to duplicate it.

**Where BLACKICE differs.**

- **Open source and inspectable.** Apache-2.0 licensed, with editable instructions, skills, tool descriptions, and saved action logs.
- **Multi-assistant MCP hub.** Gemini, ChatGPT, and Claude can all connect to the same BLACKICE endpoint, each with its own OAuth grant.
- **Runs locally.** Bundled `llama.cpp`, Ollama, and LM Studio let you run tasks without sending prompts to a cloud provider.
- **Runs in the background and overnight.** Works in its own browser tabs, files, and shell without taking over your cursor, and supports multi-turn Goals with criteria, turn limits, and stop times.

**What BLACKICE does not do.** No screen awareness, no mouse or keyboard control, no driving arbitrary open desktop apps, and no voice control.

OpenAI notes that Skydive still waits on apps and websites to respond, and that while images, video, and audio are not retained during use, transcripts, text summaries of what was on screen, and action records may be retained if safety checks flag a concern. At the time of writing, OpenAI has rolled Skydive out in the ChatGPT desktop app on macOS and (as of December 18, 2026) Windows for Pro users outside the EEA, UK, and Switzerland, and for Business Premium users globally—check OpenAI's page for current rollout details.

Use BLACKICE when you want an open-source, inspectable agent with local-model options and a shared MCP endpoint; use Skydive when you want screen-level control of open desktop apps. See the [OpenAI Skydive alternative comparison](https://moonlightclarity.github.io/BLACKICE/openai-skydive-alternative/) on the site for the side-by-side breakdown.

## What else is in the app

| Structured Analysis Workbench (`Analysis`) | SVG Artwork & Briefing Studio (`Draw`) |
| :---: | :---: |
| ![BLACKICE Analysis Workbench](docs/screenshots/blackice-analysis.png) | ![BLACKICE Draw Studio](docs/screenshots/blackice-draw.png) |

<p align="center">
  <img src="docs/screenshots/blackice-runtime.png" alt="BLACKICE Editable Runtime" width="85%" />
  <br />
  <em>Editable Runtime — inspect and customize system instructions, planning & routing, internal tool descriptions, and skills</em>
</p>

- **Analysis:** Calibrated intelligence workbench (ICD-203 / Structured Analytic Techniques) across Map, Outline, Model, and **Matrix** views (every piece of evidence scored against every hypothesis), with Admiralty source ratings, reversal triggers, automated epistemic integrity checks, proactive Chat wiring (`Analysis: ON`), and a reusable personal methods library.
- **Draw:** Generate and revise SVG artwork, diagrams, charts, and mockups up to 8 MB with guided prompt templates, reference images (upload, drop, or paste), revision history, direct SVG editing, and inline rendering in Chat.
- **Runtime:** Customize reusable **Skills** (with `always`, `hook`, `auto`, `on_demand`, and dedicated **Skill archive** modes), **Instructions** (with configurable roles), and existing **Internal tool** descriptions/inputs under **Runtime → Add**, and review historical instruction audits; edit agent behavior and user profile under **Config → Behavior & profile** ([instructions and audit history](docs/instruction-audit.md)).
- **Prompt Gateway:** A local loopback HTTP proxy (`127.0.0.1`) for per-route client-wire parameter overrides, uncapped fidelity-labeled wire thinking traces (Thinking Summary vs. Raw CoT), mid-turn client-wire system/classifier injection banners, and optional JSONL transcripts ([Prompt Gateway & Wire Trace Inspection](docs/PROMPT-GATEWAY.md) · [Site guide](https://moonlightclarity.github.io/BLACKICE/prompt-gateway/)).
- **Adversarial Audit:** An opt-in per-chat selector (**Off / Crude / RAE**) that separates visible `[Internal]` reasoning checks (including verbatim rule verification in RAE) from `[Public]` replies ([Adversarial Audit](docs/ADVERSARIAL-AUDIT.md)).

<details>
<summary>GitHub CLI integration</summary>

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

</details>

<details>
<summary>Conversation management, saved logins, and retired modes</summary>

- **Bulk archiving:** In the Chat sidebar, choose **Archive all** to archive eligible active conversations across folders, or enter selection mode for **Select all** (includes all folders in the current view, even when filtered) or **Select all except current**.
- **Saved website logins:** Manage saved credentials under **Config → Passwords** ([password and authentication guide](docs/credential-authentication.md)).
- **Retired modes:** Historical schedules and outputs remain under **Config → Storage & Data → Schedule history**. Standalone Cronjobs, automatic Planning/Directory orchestration, and in-chat Tasks mode are retired; saved conversations, Goals, compaction, and context archives remain active.

</details>

## FAQ

### Does BLACKICE cost anything?

BLACKICE is free and Apache-2.0 licensed. Task costs depend on your model route: local models (`llama.cpp`, Ollama, LM Studio) run on your hardware with no API fees, while Codex, Claude Code, API keys, and Google Colab Remote GPUs use your existing plan or API billing.

### Why does Windows warn me about the installer?

The published installer is unsigned and has low initial download volume, so Edge or Windows SmartScreen may show a "not commonly downloaded" reputation warning (not a malware flag). Choose **Keep** / **More info → Run anyway**, or build from source.

### What access does an outside app get after I approve it?

Approving grants all available BLACKICE MCP tools—local file reads/writes, BLACKICE's browser, and shell commands—with the access of the Windows account running BLACKICE. There are no per-tool checkboxes. Each app has its own OAuth grant, so revoking one leaves others connected.

### Can I use BLACKICE offline?

Partly. Local models (`llama.cpp`, Ollama, LM Studio) and local file/command tools work offline. Cloud APIs, CLI accounts, Colab Remote GPUs, and external MCP assistants require a network connection.

### Can I use it from my phone?

Yes, in two ways: pair a mobile browser to BLACKICE's web UI via `BLACKICE.exe --access-code` (with remote access enabled), or connect BLACKICE to Gemini on the web and use that custom app in the Gemini mobile app.

### How do I disconnect Gemini, ChatGPT, or Claude?

Open **Config → App connections**, pick the app, and revoke its grant (**Disconnect Gemini only** / **Disconnect Claude only** with confirmation, or **Access controls → Revoke access** / **Disable & revoke access** for ChatGPT).

### Does BLACKICE see my screen or move my mouse?

No. BLACKICE has no screen awareness, mouse/keyboard control, or voice control—it works through its own browser, your files, and shell commands. For screen-level control of open desktop apps, see [BLACKICE and OpenAI Skydive](#blackice-and-openai-skydive).

### Do I have to keep my PC on, and does it support Windows on ARM?

For normal local chats, no. For overnight Goals, remote browser pairing, and outside MCP assistants, yes—the PC and BLACKICE must stay running, awake, and reachable. The published installer targets **64-bit Windows (x64)**; Windows ARM64 requires a different build or a self-managed local runtime.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Outside app cannot reach BLACKICE | Confirm the PC is awake, BLACKICE is running, and Tailscale shows the expected route. For **Claude**, the URL must use **port 443** (`:8443` / `:10000` will not connect from Anthropic's cloud). |
| No pending OAuth request or code mismatch | Confirm the client used the exact displayed endpoint and started authorization, then click **Check status**. Never approve a mismatched code or callback—decline and restart. |
| Approved, but no tool result | Authorization alone is not proof. Enable/attach the connector in the conversation and run the panel's test prompt (`blackice_direct_status` with a nonce). On Claude Free, verify you have not hit the 1-connector limit. |
| New tools or arguments are missing | Refresh the tool list in the existing connector settings in the client (refreshing the chat page does not refresh the tool catalog). |
| Command or browser action timed out | Read the saved job and inspect its target page or file before retrying—it may already have completed. |
| Agent stopped waiting on a login | Take over the tab in **Browser**, sign in, and hand it back (`awaiting_input`). |
| Nothing happened overnight | Check whether Windows slept or powered off, or whether the Goal hit **Needs attention**, **Interrupted**, **Turn limit reached**, or an expired stop time. |
| Local model will not load | Check **Config → Models → Local models** → **Refresh list** → **Load**. Token-protected local servers belong under **Config → Models → Add API**. |
| BLACKICE does not start | Check the crash logs below, [persistence diagnostics](docs/persistence-diagnostics.md), and [Windows upgrade recovery](docs/WINDOWS-UPGRADE-RECOVERY.md). |

<details>
<summary>Desktop crash logs</summary>

Crash logs are written to `%APPDATA%\Relay\crash-logs` (or `crash-logs` inside your `--profile-dir` folder) and survive automatic temporary-file cleanup. They may contain private file paths and error details:

- `event-*.json` — fatal JavaScript error stack traces or Electron child process failures (type, reason, exit code)
- `main-exit-*.json` — unexpected desktop exits with decimal and hexadecimal Windows exit codes, linked by session ID
- `Crashpad/` — native minidumps when available

</details>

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

## Documentation Index

| Topic | Guide |
| --- | --- |
| API provider & preset setup | [API providers](docs/API-PROVIDERS.md) |
| Local LLMs (Ollama, LM Studio, llama.cpp) | [Local models](docs/local-models.md) & [Bundled llama.cpp](docs/BUNDLED-LLAMA.md) |
| Google Colab Remote GPU | [Remote GPU](REMOTE-GPU.md) |
| Autonomous Goal mode | [Goal mode guide](docs/GOAL-MODE.md) |
| ChatGPT & Gemini MCP connectors | [ChatGPT connector](CHATGPT-CONNECTOR.md), [Gemini connector](docs/GEMINI-CONNECTOR.md), [Remote access](REMOTE-ACCESS.md) |
| Prompt Gateway & wire traces | [Prompt Gateway & Wire Trace Inspection](docs/PROMPT-GATEWAY.md) |
| Adversarial Audit (Off / Crude / RAE) | [Adversarial Audit](docs/ADVERSARIAL-AUDIT.md) |
| Runtime instructions & audit logs | [Instructions and audit history](docs/instruction-audit.md) |
| Saved credentials & authentication | [Password and authentication guide](docs/credential-authentication.md) |
| Storage usage & automatic cleanup | [Storage management](docs/STORAGE-MANAGEMENT.md) |
| Settings persistence troubleshooting | [Persistence diagnostics](docs/persistence-diagnostics.md) |
| Release notes & verification limits | [Release notes](RELEASE-NOTES.md) |
| Bundled third-party attribution | [Third-party notices](THIRD-PARTY-NOTICES.md) |
| Search-friendly setup guides | [moonlightclarity.github.io/BLACKICE](https://moonlightclarity.github.io/BLACKICE/) |

## License & Developer Contact

BLACKICE-authored code is licensed under the [Apache-2.0 License](LICENSE). Third-party components retain their own licenses and notices.

- **Email:** dylanaoberry@gmail.com
- **LinkedIn:** https://www.linkedin.com/in/dylan-o-berry/
