# BLACKICE

## THE BLUF

1. Browse the web while your agent works in another tab. You can automate some tasks. Not all agents are smart when it comes to navigating sites. The agents are smarter though when you let them write their own instructions.
2. Sovereignty over security - the design does not break workflows for security reasons.
3. Zealously auditable. All tool failures are auditable in receipts. The entire runtime is editable. This makes it MUCH easier to develop. If you see a bug, you can ask your agent to fix it.
4. Long-horizon: Goals keep working across turns and can run overnight.
5. Bidirectional. Codex, Claude, and so on can call it.
6. Actively being developed. Not stable. Will probably be stable in about a week.
7. Tested on GPT-6 Luna Medium. Performance is not guaranteed on models worse than that.

**An open-source Windows desktop agent for carrying out your work with AI.**

BLACKICE gives models a contained browser, local files and commands, document tools, persistent conversations, and Goals that can continue working across turns. Use a signed-in Codex account, an API connection, or a local model. External assistants can also call BLACKICE's tools directly on your computer.

The guiding principle is **user sovereignty**: follow the user's intent, make delegated choices, recover from errors, and carry authorized work through to an observable result.

[Download for Windows](https://github.com/MoonlightClarity/BLACKICE/releases/latest) · [Release notes](RELEASE-NOTES.md) · [Report an issue](https://github.com/MoonlightClarity/BLACKICE/issues) · [Staging workflow demo](https://gist.github.com/MoonlightClarity/99cb6ae88a411391b9892c7c7c73b0d0)

## Get started

1. Download and run the latest installer on **64-bit Windows**.
2. Open **Config → Models** and configure a model using one of the routes below. Provider accounts and model weights are separate from the installer.
3. Choose a **Local working folder** in **Config → General**. This is the default folder for new chats.
4. Open **Chat**, select a model, and give it a task. Saved chats keep their own model selection and task history.
5. For work that should continue automatically, select **Goal: Off** beside the composer and define the objective, completion criteria, and optional limits.

BLACKICE and the Windows computer must remain running and awake for Goals and remote tools to execute.

## Models

| Route | Setup | What it uses |
| --- | --- | --- |
| **Codex account** | **Config → Models → Accounts** | Native integration with a separately installed, signed-in Codex CLI. |
| **API connection** | **Config → Models → Add API** | OpenAI Responses, Anthropic Messages, or an OpenAI-compatible Chat Completions endpoint. Presets include OpenAI, Anthropic, OpenRouter, Kilo, Google Gemini API, Mistral API, and other providers. |
| **Local model** | **Config → Models → Local models** | Bundled llama.cpp on Windows x64, or a configured llama.cpp, Ollama, or LM Studio runtime. Expand **More options** to choose the runtime. Model weights are separate. |

For supported native Codex models with a larger reported context capacity, the model picker offers a separate **Long Context** choice. The selection is saved with the chat and restored after refresh or reopening. Context limits come from the model's reported capabilities.

Changing the default model in **Config → General** affects new chats. Existing chats retain their settings. API credentials, image support, tool support, and available context depend on the selected provider and model; a catalog entry alone does not verify them.

See [API providers](docs/API-PROVIDERS.md), [local models](docs/local-models.md), and [bundled llama.cpp](docs/BUNDLED-LLAMA.md) for setup and runtime details.

## The workspace

| Area | What you can do |
| --- | --- |
| **Chat** | Work with a selected model, attachments, tools, saved history, and on-demand context archives. |
| **Goal mode** | Keep a chat working toward an explicit objective, record progress, and set an optional turn limit or absolute stop time. |
| **Schedule history** | Inspect saved schedules and job results from **Config → Storage & Data**. The separate Cronjobs executor is retired. |
| **Browser** | Browse directly or inspect the agent's pages; use bookmarks, downloads, search, zoom, and add-ons. |
| **Runtime** | Edit common instructions, execution guidance, skills, and model-facing internal tool definitions. |
| **Config** | Manage models, the working folder, GitHub CLI, passwords, storage, troubleshooting, and incoming app connections. |

Goal mode supports pausing, resuming, stopping, and an optional self-driving starting objective. An absolute deadline prevents new work admission and requests cancellation; an action already dispatched may still finish. The [Goal guide](docs/GOAL-MODE.md) explains the controls and continuation behavior.

## Browser and add-ons

Open **Browser** and enter a website address or search in the address bar. The contained browser is shared with the agent's browser tools.

An agent can hand its current page to you in the Browser workspace. The same tab retains its session and unsaved inputs; after you return to Chat, the agent can inspect your changes. If BLACKICE is minimized, open its window to interact with the page.

- **Bookmarks:** use the star or **Ctrl+D**; manage saved bookmarks under **Tools → Bookmarks**.
- **Find and zoom:** use **Ctrl+F** and **Ctrl+Plus/Minus/0**, or the controls under **Tools**.
- **Downloads:** use the downloads button or **Ctrl+J**. Completed downloads can be opened or shown in their folder.
- **Search:** choose the address-bar search engine under **Tools**.
- **Add-ons:** open **Tools → Add-ons**, paste a Chrome Web Store link or extension ID, and choose **Install add-on**. **Load unpacked folder** accepts a local extension.

The **Add-ons** button beside the address bar shows or hides installed add-on actions in the same toolbar row. Actions start collapsed, and your visibility choice persists across Reload UI and application restart. The manager provides options, enable/disable, and removal; installed add-ons and enabled state also persist.

Extension compatibility depends on Electron and the extension runtime. Automatic add-on updates are currently disabled, and complete Chrome extension compatibility is not guaranteed.

## Instructions and skills

Open **Runtime** to inspect the guidance the agent uses. **Add** distinguishes a **Skill or method**, an **Instruction**, and an **Internal tool**, with fields appropriate to each. Internal tool configuration edits an existing BLACKICE tool's description, input guidance, or enabled state.

Categories organize Runtime items without changing how their content is delivered. Historical instruction audits are available from Runtime. **Config → Behavior & profile** provides the identity editors for how BLACKICE works and what it knows about you. See [instructions and audit history](docs/instruction-audit.md).

Saved credentials are managed under **Config → Passwords**. The [authentication guide](docs/credential-authentication.md) explains credential references, browser sign-in helpers, and SSO associations.

## Connect external tools to a chat

Ask a new BLACKICE chat to connect to an MCP server using its Streamable HTTP endpoint or local stdio command. The native `relay_mcp` tool saves a named connection, discovers its current tool schemas, and calls the selected tool. For example, ask it to connect Microsoft Learn at `https://learn.microsoft.com/api/mcp` and search for PowerShell `Get-ChildItem`.

Access is scoped to the current conversation and can be limited to named tools. A continuation keeps that conversation's grant; another chat needs its own grant. Ask the agent to revoke a connection's access when finished, disconnect its running session, or remove its saved configuration. Revocation is checked again immediately before a tool call is dispatched.

Stdio connections support environment credentials; HTTP connections support configured authorization headers. Credentials remain bound to the configured destination and use encrypted storage when available, otherwise the current session. OAuth authentication challenges retain sign-in or reauthorization metadata; an automatic interactive OAuth authorization flow is not yet implemented.

Start a new chat after updating to obtain the new tool catalog. Existing native provider sessions retain their original attached tools. Outbound MCP tools are separate from the incoming app connections below and from inference providers under **Models**.

## Use BLACKICE from another app

Open **Config → App connections** for the **ChatGPT**, **Gemini**, **Claude**, and **Other MCP apps** setup guides. These are incoming connections to BLACKICE's tools. Model providers used inside BLACKICE are configured separately under **Models**.

Connected assistants can read files, run commands, control the browser, and inspect durable action receipts without starting a BLACKICE model for each tool call. Explicit chat or Goal tools can start a model. Each external app has its own authorization grant, and client support depends on the app and account.

Prepare the shared HTTPS endpoint using the ChatGPT guide, use the exact address BLACKICE displays, and verify a real status call from the external app. See [ChatGPT connection](CHATGPT-CONNECTOR.md), [Gemini connection](docs/GEMINI-CONNECTOR.md), and [remote access and MCP compatibility](REMOTE-ACCESS.md).

## Connect GitHub CLI

**Config → GitHub → Check connection** verifies which account the GitHub CLI can use from BLACKICE. Browser sign-in and CLI sign-in are separate.

The Config guide includes installation, sign-in, and account-switching instructions. On Windows:

```powershell
winget install --id GitHub.cli --exact --source winget
```

Open a new terminal after installation, then run:

```powershell
gh auth login --hostname github.com --git-protocol https --web
gh auth setup-git --hostname github.com
```

Complete sign-in and check the connection again in Config. The check distinguishes a verified account, a missing CLI, required sign-in, and an unavailable check. Existing `GH_TOKEN` or `GITHUB_TOKEN` values can determine the account used. Repository write access depends on that account's permissions. See the [GitHub CLI manual](https://cli.github.com/manual/) for command details.

## Develop

Requirements: **64-bit Windows**, **Node.js 22.23.5 or newer**, and **Git**.

```powershell
git clone https://github.com/MoonlightClarity/BLACKICE.git
cd BLACKICE
npm ci
npm run desktop
```

From the project root:

```powershell
npm test
npm run docs:check
```

For an installer build, follow the complete [Windows packaging and publication](SIGNING-AND-RELEASE.md) recipe, including materializing the pinned llama.cpp repair bundle. That guide also explains the existing source and installer qualification and automatic release-request workflow. On PowerShell systems that block `npm.ps1`, use `npm.cmd`.

Implementation lives in `lib/`, the desktop host in `desktop/`, the interface in `public/`, tests in `tests/`, and build tooling in `scripts/`. Read [development instructions](AGENTS.md) before changing the project and the [frontend guide](docs/frontend-development.md) for frontend tooling.

## More documentation

| Topic | Guide |
| --- | --- |
| Storage usage, individual files, automatic cleanup, and saved data | [Storage management](docs/STORAGE-MANAGEMENT.md) |
| Browser-settings persistence diagnostics | [Persistence diagnostics](docs/persistence-diagnostics.md) |
| Current release behavior and fixes | [Release notes](RELEASE-NOTES.md) |
| Bundled component attribution | [Third-party notices](THIRD-PARTY-NOTICES.md) |

## Status and license

BLACKICE is under active development and real-world testing. Tool behavior and model capability are assessed separately: a completed model response or passing fixture does not establish that an external task succeeded. Inspect the saved file, destination, or action receipt when an outcome is uncertain, especially before repeating a submission. Stopping work does not undo completed effects.

The earlier automatic Planning/Directory orchestration and separate in-chat Tasks mode are retired. Saved conversations, Goals, compaction, and context archives remain available.

BLACKICE-authored code is licensed under [Apache-2.0](LICENSE). Third-party components retain their own licenses and notices.
