# BLACKICE

**An open-source Windows desktop agent for carrying out your work with AI.**

BLACKICE gives an AI model a browser, local files and commands, document tools, and saved conversations. Goals let it keep working across turns. You can use a signed-in Codex account, an API connection, or a local model. Assistants in other apps can also use BLACKICE's tools on your computer.

The guiding principle is **user sovereignty**: follow your intent, make delegated choices, recover from errors, and carry authorized work through to a result you can check.

[Download for Windows](https://github.com/MoonlightClarity/BLACKICE/releases/latest) · [Release notes](RELEASE-NOTES.md) · [Report an issue](https://github.com/MoonlightClarity/BLACKICE/issues) · [Staging workflow demo](https://gist.github.com/MoonlightClarity/99cb6ae88a411391b9892c7c7c73b0d0)

## What to expect

- **Work alongside your agent.** Browse in one tab while the agent works in another.
- **Keep longer tasks moving.** Goals can continue across turns, including overnight while BLACKICE and the computer stay awake.
- **Leave it running.** While a task or enabled Goal is pending, BLACKICE asks Windows not to sleep; the display can still turn off. A notification reports a Goal that completed, blocked, was interrupted or reached its stop time while the window was not focused.
- **Inspect and change how it works.** Saved action records show tool results and failures. Not all tool failures are bugs. Runtime lets you edit instructions, skills, and the descriptions models receive for internal tools.
- **Connect in either direction.** BLACKICE can use external MCP tools, and another assistant can call BLACKICE's tools. MCP is the connection protocol used for those tools.

## Get started

1. Download and run the latest installer on **64-bit Windows**.
2. Open **Config → Models** and set up a model using one of the routes below. Provider accounts and model weights are separate from the installer.
3. Choose a **Local working folder** in **Config → General**. New chats use this as their default folder.
4. Open **Chat**, select a model, and give it a task. Saved chats keep their own model choice and history.
5. For work that should continue automatically, select **Goal: Off** beside the composer. Set an objective, describe what counts as done, and add a turn limit or stop time if needed.

BLACKICE and the Windows computer must remain running and awake for Goals and remote tools to work.

## Choose a model

| Route | Where to set it up | What you need |
| --- | --- | --- |
| **Codex account** | **Config → Models → Accounts** | A separately installed, signed-in Codex CLI. |
| **Claude Code account** | **Config → Models → Accounts** | A separately installed Claude Code CLI, signed in with `claude auth login`. BLACKICE turns off Claude Code’s own tools, so actions run through BLACKICE’s tools. Text chats only. |
| **API connection** | **Config → Models → Add API** | An API account and endpoint. Supported formats include OpenAI Responses, Anthropic Messages, and OpenAI-compatible Chat Completions. Presets include OpenAI, Anthropic, OpenRouter, Kilo, Google Gemini API, and Mistral API. |
| **Local model** | **Config → Models → Local models** | Model weights and a local runtime. Windows x64 includes a llama.cpp runtime. Expand **More options** to choose llama.cpp, Ollama, or LM Studio. |

Some native Codex models have a separate **Long Context** entry in the picker. Choose that entry to use its larger reported context capacity. The choice stays with the chat when you reopen it.

Reasoning choices depend on the model. Choose one of the levels shown for that model; there is no universal level that applies to every provider.

If a saved provider seems missing, expand **Hidden providers** in the picker. **Add a provider** lists setup options. These are different from saved connections and their selected models; the [API provider guide](docs/API-PROVIDERS.md) explains how to manage both.

Changing the default model in **Config → General** affects new chats. Existing chats keep their settings. A model appearing in a catalog does not by itself prove that its account access, images, tools, or advertised context work.

See [API providers](docs/API-PROVIDERS.md), [local models](docs/local-models.md), and [bundled llama.cpp](docs/BUNDLED-LLAMA.md) for setup details.

## Find your way around

| Main tab | What you can do |
| --- | --- |
| **Chat** | Work with a model, attach files, review saved history, and use Goals. |
| **Browser** | Browse directly or inspect the agent's pages; use bookmarks, downloads, search, zoom, and add-ons. |
| **Runtime** | Edit common instructions, execution guidance, skills, and model-facing internal tool definitions. |
| **Config** | Manage models, the working folder, GitHub CLI, passwords, storage, troubleshooting, and incoming app connections. |

In the Chat sidebar, choose **Archive all** to archive eligible active conversations across folders. To choose a subset, enter selection mode. **Select all** includes chats in every folder in the current history view, even when a search is active. **Select all except current** keeps the open conversation out of the selection.

Goals live inside chats. Use **Turn off** to pause a Goal and **Turn on** to resume it. A stop time does not reset when you resume. Once it passes, BLACKICE stops starting new work and requests cancellation of work in progress. An action already sent to a website or program may still finish. See the [Goal guide](docs/GOAL-MODE.md).

Older saved schedules and their results are available under **Config → Storage & Data → Schedule history**. The separate Cronjobs executor, automatic Planning/Directory orchestration, and in-chat Tasks mode are retired. Saved conversations, Goals, compaction, and context archives remain available.

## Browser and add-ons

Open **Browser** and enter a website address or search in the address bar. The agent's browser tools use this same browser.

An agent can hand its current page to you. The tab keeps its sign-in and unsaved inputs; after you return to Chat, the agent can inspect your changes. Open the BLACKICE window if it is minimized.

| Task | Control |
| --- | --- |
| Save a bookmark | Star button or **Ctrl+D**; manage bookmarks under **Tools → Bookmarks**. |
| Find text on the page | **Ctrl+F** or **Tools**. |
| Zoom | **Ctrl+Plus/Minus/0** or **Tools**. |
| View downloads | Downloads button or **Ctrl+J**; open a finished file or show its folder. |
| Change the address-bar search engine | **Tools**. |
| Install an add-on | **Tools → Add-ons**; paste a Chrome Web Store link or extension ID and choose **Install add-on**. |
| Install a local extension | **Load unpacked folder** in the add-on manager. |

Reload existing pages after installing an add-on. The **Add-ons** button beside the address bar shows or hides the installed add-on actions. The manager lets you open options, enable, disable, or remove an add-on. Installed add-ons, their enabled state, and your toolbar visibility choice survive application restarts.

Add-on compatibility depends on Electron and the extension runtime. Automatic add-on updates are currently disabled, and some Chrome extension features may not work.

## Instructions and skills

Open **Runtime** to inspect the guidance the agent uses. **Add** offers three kinds of item:

- **Skill or method:** instructions for a particular kind of work.
- **Instruction:** custom guidance for future turns, with a choice of model instruction role.
- **Internal tool (configure existing):** the description, input guidance, or enabled state of an existing BLACKICE tool. This does not create a new executable tool handler.

Categories organize these items. Deleting a category moves its contents to its parent; it does not delete the skills or instructions. Runtime also provides historical instruction audits, which show what guidance a run received.

Use **Config → Behavior & profile** to edit how BLACKICE works and what it knows about you. See [instructions and audit history](docs/instruction-audit.md).

Manage saved website logins under **Config → Passwords**. See the [password and authentication guide](docs/credential-authentication.md).

## Connect external tools to BLACKICE

Ask a new BLACKICE chat to connect to an MCP server. Supply its Streamable HTTP address or its local stdio command. For example, ask it to connect to Microsoft Learn at `https://learn.microsoft.com/api/mcp` and search for PowerShell `Get-ChildItem`.

The `relay_mcp` tool saves the connection, reads the server's current tool definitions, and calls the selected tool. Access belongs to the current conversation and can be limited to named tools. Continuing that chat keeps its access; another chat needs its own permission.

You can ask the agent to revoke a connection's access, disconnect its running session, or remove its saved configuration. HTTP connections can use configured authorization headers; local stdio connections can use environment credentials. Credentials stay tied to their destination and use encrypted storage when available, otherwise the current session. BLACKICE records OAuth sign-in requirements but does not yet complete an automatic interactive OAuth flow for these outgoing connections.

Start a new chat after an update to obtain the new tool catalog. Existing native provider sessions keep the tools attached when they started.

## Use BLACKICE from another app

Open **Config → App connections** for the **ChatGPT**, **Gemini**, **Claude**, **Antigravity**, **MiniMax Code**, and **Other MCP apps** setup guides. These connections let another assistant use BLACKICE's tools. Models used inside BLACKICE are set up separately under **Config → Models**.

Connected assistants can read files, run commands, control the browser, and check saved action results. Ordinary tool calls do not start a BLACKICE model; explicit chat and Goal tools can. Each external app has its own saved access permission.

Follow the setup guide, copy the exact address BLACKICE displays, and verify a real status call from the external app. Availability depends on that app and account. See [ChatGPT connection](CHATGPT-CONNECTOR.md), [Gemini connection](docs/GEMINI-CONNECTOR.md), and [remote access and MCP compatibility](REMOTE-ACCESS.md).

To run a model on a Google Colab GPU, which paid Google AI plans include, see [Remote GPU](REMOTE-GPU.md).

### Antigravity and MiniMax Code

| Direction | Antigravity | MiniMax Code |
| --- | --- | --- |
| Use BLACKICE tools in the external app | Open **Config → App connections → Antigravity**. Add its displayed `serverUrl` to your Antigravity MCP configuration and choose **Authenticate**. Match and approve the request in BLACKICE. Paste the separate code from the Google callback page into Antigravity. | Open **Config → App connections → MiniMax Code**. In MiniMax desktop, add a Streamable HTTP server using the displayed URL and scopes. Match and approve the request in BLACKICE, then let the browser return to MiniMax through its local callback. |
| Use the account’s models inside BLACKICE | Model provider retired. Existing conversations retain their original model attribution. | Sign in with the standalone `mcode` CLI, then use **Config → Models → Accounts → Refresh MiniMax Code models**. The desktop app’s bundled `mcode-tools` serves a separate purpose. |

To check the incoming connection, ask the external app to call `blackice_direct_status` with a fresh nonce and confirm it returns the same value. To check the MiniMax account, select its model in a new BLACKICE chat and ask it to find `README.md` in your working folder. A model catalog can load even if the account has exhausted its usage quota.

## Connect GitHub CLI

**Config → GitHub → Check connection** checks which account the GitHub CLI can use from BLACKICE. Signing in to GitHub in the browser does not sign in the CLI.

The Config guide includes installation, sign-in, and account-switching instructions. On Windows:

```powershell
winget install --id GitHub.cli --exact --source winget
```

Open a new terminal after installation, then run:

```powershell
gh auth login --hostname github.com --git-protocol https --web
gh auth setup-git --hostname github.com
```

Complete sign-in and select **Check connection** again. BLACKICE reports whether the account is verified, the CLI is missing, sign-in is needed, or the check could not complete. Existing `GH_TOKEN` or `GITHUB_TOKEN` values can determine which account is used. That account's permissions determine which repositories it can change.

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

On PowerShell systems that block `npm.ps1`, use `npm.cmd`.

For an installer, follow the [Windows packaging and publication guide](SIGNING-AND-RELEASE.md). It includes preparing the pinned llama.cpp repair bundle, checking the source and installer, and requesting automatic publication.

Implementation lives in `lib/`, the desktop host in `desktop/`, the interface in `public/`, tests in `tests/`, and build tools in `scripts/`. Read [development instructions](AGENTS.md) before changing the project and the [frontend guide](docs/frontend-development.md) for interface development.

## Desktop crash logs

On Windows, open `%APPDATA%\Relay\crash-logs` in File Explorer. If you launch BLACKICE with `--profile-dir`, open `crash-logs` inside that profile. These local JSON files survive automatic temporary-file cleanup. They can contain private error messages and file paths.

An `event-*.json` file records a fatal JavaScript error with its available stack, or an Electron child failure with its process type, reason and exit code. A `main-exit-*.json` file records an unexpected desktop exit. When Windows supplies the exit code, the report includes it in decimal and hexadecimal. A shared session ID connects records from the same launch. When a previous session ended without a witnessed exit, the next launch can record that its cause is unknown. Native minidumps, when available, are in the profile’s `Crashpad` folder.

## More documentation

| Topic | Guide |
| --- | --- |
| Storage usage, automatic cleanup, and saved data | [Storage management](docs/STORAGE-MANAGEMENT.md) |
| Diagnosing settings that do not persist | [Persistence diagnostics](docs/persistence-diagnostics.md) |
| Current release changes and verification limits | [Release notes](RELEASE-NOTES.md) |
| Bundled component attribution | [Third-party notices](THIRD-PARTY-NOTICES.md) |

## Status and license

BLACKICE-authored code is licensed under [Apache-2.0](LICENSE). Third-party components retain their own licenses and notices.

# Developer Contact
dylanaoberry@gmail.com | https://www.linkedin.com/in/dylan-o-berry/

