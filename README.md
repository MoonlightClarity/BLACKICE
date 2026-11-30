# BLACKICE

**An open-source desktop agent harness for carrying out the user's work.**

**Status: active development and real-world testing. Unattended reliability is still being improved.**

BLACKICE gives AI models a Windows execution environment: a contained browser, files and commands, document tools, persistent conversations, Goals, and records of what each action actually did. It works with supported hosted or local models, has native Codex integration, and can expose its direct tools to an external assistant. Codex is an option, not a requirement for the application.

The guiding principle is **user sovereignty**. The agent should follow the user's intent, make delegated choices, recover from errors, and continue authorized work. Repeating a permission question, producing a plan, or reporting an attempt does not by itself fulfill a request.

## Current direction

Development is focused on making ordinary agent execution dependable:

- **Tools that report the actual outcome.** Distinguish rejected input, dispatched actions, partial effects, and confirmed results. Recover from changed browser pages or failed calls without duplicating a submission.
- **Useful judgment and follow-through.** Discover relevant skills, use the current instructions, correct bad arguments, and advance the task instead of repeatedly producing the same handoff.
- **Long-running work with controls.** Persist Goals, progress, deadlines, and interrupted work. Respect Stop and absolute deadlines while preserving evidence of effects already in flight.
- **Coherent everyday use.** Keep setup, model selection, browser work, schedules, and runtime instructions understandable. Local installation and the published release must match the source that was checked.

Real workflows and deliberately difficult tasks are used to find failures. A demanding software port may remain unfinished while still revealing whether file reads, edits, commands, browser controls, and recovery worked correctly. Task completion, tool correctness, and model capability are measured separately. A passing fixture or an agent's completion message is not proof of general unattended reliability.

The earlier automatic **Planning/Directory** orchestration is retired. Ordinary saved conversation history, compaction, and on-demand context archives remain. Experimental replacements are not part of the shipped workflow. The previous MiniCPM-specific experiment is no longer an active development lane; local-model support remains available, with capability depending on the model and hardware.

## The workspace

| Area | Purpose |
| --- | --- |
| **Chat** | Work with a selected model, files, tools, and saved conversation history. Start a new chat for a separate task. |
| **Goal mode** | Keep the current chat working toward an explicit objective. Set completion criteria, an optional turn limit, and an absolute stop time. |
| **Cronjobs** | Schedule recurring or triggered work and inspect its saved results and execution history. |
| **Browser** | Inspect and use BLACKICE's contained browser and its saved task pages. |
| **Runtime** | Inspect and edit instructions, identity documents, and discoverable skills. |
| **Config** | Set the working directory, models and API connections, external assistant connections, GitHub CLI setup, and storage options. |

Saved chats retain their own task history and Goals. Existing conversations created through the retired in-chat Tasks selector remain accessible as chats. There is no separate Tasks mode to learn.

Goal mode and Cronjobs run on the Windows host. BLACKICE must be running and the computer awake for them to execute. Self-driving is an optional starting objective within Goal mode, not a separate execution engine. See the [Goal guide](docs/GOAL-MODE.md).

## Use the browser directly

Open **Browser** and enter a website address or search in the address bar. Use the star or **Ctrl+D** to save a bookmark. The **Tools** button opens bookmarks, add-ons, downloads, find, zoom, and the search-engine choice. **Ctrl+F** finds text in the current page, **Ctrl+J** opens downloads, and **Ctrl+Plus/Minus/0** changes or resets page zoom. Completed downloads can be opened or shown in their folder.

Under **Tools → Add-ons**, paste a Chrome Web Store link or extension ID and choose **Install add-on**, or choose **Load unpacked folder** for a local extension. Installed add-on actions appear beside the browser controls; the manager provides options, enable/disable, and removal. Installation and enabled state persist across restarts. Compatibility depends on the APIs supported by Electron and the extension runtime; not every Chrome extension works. Automatic add-on updates are currently disabled.

## Models and connections

Connect supported model accounts, API providers, or local runtimes in **Config → Models**. Native Codex integration requires a separately installed and signed-in Codex CLI. API protocols and setup are described in [API providers](docs/API-PROVIDERS.md); local runtime and model requirements are in [local models](docs/local-models.md).

A model appearing in a catalog does not establish that its credentials, tool calls, image input, or full context window work in a particular task. Connection checks and model execution are distinct observations. Hosted limits and local memory requirements still apply.

External assistants use BLACKICE's authenticated direct-tool connection under **Config → App connections**. These tools execute on the running BLACKICE computer and return durable action receipts; they do not need to start another BLACKICE model to read a file or run a command. See [ChatGPT connection](CHATGPT-CONNECTOR.md), [Gemini connection](docs/GEMINI-CONNECTOR.md), and [remote access](REMOTE-ACCESS.md).

## Install and start

1. On 64-bit Windows, download the installer from [GitHub Releases](https://github.com/MoonlightClarity/BLACKICE/releases).
2. Open **Config → Models** and configure a supported model. Model weights and provider accounts are separate from the app installer.
3. Choose a working directory in **Config → General**. Open **Chat**, select a model, and give it a task.
4. Inspect the saved files, browser destination, or action receipt that establishes the requested result.
5. Use **Goal: Off** beside the composer to create a persistent Goal when automatic continuation is useful.

### Connect GitHub CLI

**Config → GitHub → Check connection** verifies which GitHub account the CLI can use from BLACKICE. A browser's GitHub sign-in is separate.

The Config guide includes installation and sign-in commands. On Windows, install with:

```powershell
winget install --id GitHub.cli --exact --source winget
```

Open a new terminal window after installation, then run:

```powershell
gh auth login --hostname github.com --git-protocol https --web
gh auth setup-git --hostname github.com
```

Complete GitHub's sign-in, then check the connection again in Config. The check distinguishes a verified account from a missing CLI, required sign-in, and an unavailable check. Existing `GH_TOKEN` or `GITHUB_TOKEN` environment values can determine the account the CLI uses. The guide also explains switching accounts. A connected account is not proof of write access to every repository.

For command details, see the official [GitHub CLI manual](https://cli.github.com/manual/).

## Develop

Requirements: 64-bit Windows, Node.js 22.23.5 or newer, and Git. From the project root:

```powershell
npm ci
npm run desktop
```

Useful commands:

```powershell
npm test
npm run docs:check
npm run package:public
```

`package:public` builds a Windows installer candidate. Publication follows the existing source and installer checks described in [Windows packaging and publication](SIGNING-AND-RELEASE.md). On PowerShell systems that block `npm.ps1`, use `npm.cmd`.

Implementation lives in `lib/`, the desktop host in `desktop/`, the interface in `public/`, tests in `tests/`, and build tooling in `scripts/`. Keep lasting documentation small and current; use Git history for superseded development records.

## Limits and license

BLACKICE can change files, accounts, and external websites through the tools you enable. Tool availability and model quality vary by configuration. Check the observed outcome before repeating an action with an uncertain result. Stopping work does not undo effects already completed.

BLACKICE-authored code is licensed under Apache-2.0. Third-party components retain their own licenses and notices.
