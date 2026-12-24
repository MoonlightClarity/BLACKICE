# BLACKICE

**BLACKICE is an open-source Windows AI agent. It lets Gemini, ChatGPT, or Claude use your PC's browser, files, and shell over MCP, and it also runs on its own with Codex, Claude Code, or local models.**

[![Latest Release](https://img.shields.io/github/v/release/MoonlightClarity/BLACKICE?label=Release)](https://github.com/MoonlightClarity/BLACKICE/releases/latest)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)
[![Platform: Windows x64](https://img.shields.io/badge/Platform-Windows%20x64-0078D6.svg)](https://github.com/MoonlightClarity/BLACKICE/releases/latest)
[![Glama MCP Server](https://glama.ai/mcp/servers/MoonlightClarity/BLACKICE/badges/score.svg)](https://glama.ai/mcp/servers/MoonlightClarity/BLACKICE)

[Download for Windows](https://github.com/MoonlightClarity/BLACKICE/releases/latest) · [Quick start](#quick-start-on-windows) · [Watch a full session](https://www.youtube.com/watch?v=g6vcYIN7DMc) · [Report an issue](https://github.com/MoonlightClarity/BLACKICE/issues)

<p align="center">
  <a href="https://www.youtube.com/watch?v=g6vcYIN7DMc">
    <img src="docs/screenshots/blackice-demo.gif" alt="BLACKICE running a live research session" width="100%" />
  </a>
</p>

**What do you want to do?**

- **Let Gemini use my PC** → [Let Gemini control your Windows PC](#let-gemini-control-your-windows-pc)
- **Let ChatGPT use my PC** → [Let ChatGPT control your Windows PC](#let-chatgpt-control-your-windows-pc)
- **Let Claude use my PC** → [Let Claude control your Windows PC](#let-claude-control-your-windows-pc)
- **Use BLACKICE as an MCP server** → [Windows MCP server for files, shell, and browser](#windows-mcp-server-for-files-shell-and-browser)
- **Use a browser agent while I keep working** → [A browser agent that works while you use your PC](#a-browser-agent-that-works-while-you-use-your-pc)
- **Run models on my own machine** → [Supported AI Models, Local LLMs & Remote GPUs](#supported-ai-models-local-llms--remote-gpus)
- **Let a task keep working on its own** → [Keep an AI agent working overnight](#keep-an-ai-agent-working-overnight)
- **Compare it with OpenAI Skydive** → [BLACKICE and OpenAI Skydive](#blackice-and-openai-skydive)

**What "control your PC" means.** In this README, "control your PC" means three things on the computer running BLACKICE: BLACKICE's own built-in Chromium browser, your files, and your commands. It does not mean seeing your screen, moving your physical mouse, pressing keys on your keyboard, or driving the apps already open on your desktop, and there is no voice control. Files and commands run with the access of the Windows account that runs BLACKICE.

The link between BLACKICE and those assistants is MCP (Model Context Protocol), an open protocol that lets one program call tools in another. BLACKICE serves it to outside assistants such as Gemini, ChatGPT, and Claude, and it also connects to other MCP servers. Each section below shows the real steps for one of those connections.

- **Share a browser with your agent.** It works in its own tabs of a built-in Chromium browser. When a site needs you to sign in or check something, take over the tab and hand it back with the login and form contents intact.
- **Leave it running.** Give a chat a Goal with completion criteria, a turn limit, and a stop time. It keeps working across turns, including overnight while your PC stays awake.
- **Bring the model you already use.** Signed-in Codex or Claude Code accounts, API keys for OpenAI, Anthropic, Gemini, OpenRouter, or Mistral, or local models through the bundled llama.cpp, Ollama, or LM Studio.
- **Connect it over MCP, in both directions.** Add MCP servers to BLACKICE, or let ChatGPT, Claude, or Gemini use its browser, files, and shell.
- **See and change how it behaves.** Read the record of each action, and edit the agent's instructions, skills, and tool descriptions.

**Watch a full session.** [Watch one uninterrupted 57-minute session](https://www.youtube.com/watch?v=g6vcYIN7DMc). Gemini drives BLACKICE from an empty workspace through live research on U.S. data-center power limits, a 10,000-run simulation, a written brief, and a finished graphic. [Chapters, sources, and results](docs/DEMO.md) are in the demo notes.

BLACKICE is Apache-2.0 licensed and runs on 64-bit Windows. Its guiding principle is **user sovereignty**: follow user intent, carry out delegated decisions, recover from errors, and complete authorized work with inspectable results.

## Quick Start on Windows

1. Download and run the latest **64-bit Windows** installer from [Releases](https://github.com/MoonlightClarity/BLACKICE/releases/latest).
   > **Windows / Edge download notice:** Because BLACKICE is a newly published open-source release with low initial download volume, Edge or Windows SmartScreen may show a **"not commonly downloaded"** reputation warning (not a malware flag). Choose **Keep** / **More info → Run anyway**, or inspect the repository and build directly from source (`npm install && npm run desktop`).
2. Open **Config → Models** and configure a model route (Codex account, Claude Code account, API connection, local LLM runtime, or Google Colab Remote GPU). Provider accounts and model weights are separate from the installer.
3. Choose a **Local working folder** in **Config → General** (used as the default folder for new chats).
4. Open **Chat**, select a model, and run a task. Saved conversations retain their own model choice and history.
5. For autonomous multi-turn work, click **Goal: Off** beside the composer, define the objective and completion criteria, and optionally set a turn limit or stop time. See [Keep an AI agent working overnight](#keep-an-ai-agent-working-overnight).

BLACKICE and the Windows host must stay running and awake for Goals and incoming remote MCP connections to work.

If BLACKICE is useful to you, a star helps other people find it. Bug reports and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md).

## Let Gemini control your Windows PC

Yes - you can let Gemini use your PC. You connect Google Gemini to BLACKICE over MCP (Model Context Protocol), a protocol that lets an AI assistant call tools on another program, and Gemini then reaches three things on the computer running BLACKICE: BLACKICE's own browser, your files, and your commands.

That is the whole scope of "control your PC" here. It is not your screen, not your physical mouse or keyboard, not the apps already open on your desktop, and there is no voice control. Gemini reads and writes local files, opens and reads pages in BLACKICE's built-in Chromium browser, and runs shell commands with the access of the Windows account that runs BLACKICE.

### What you need first

- **64-bit Windows** and BLACKICE installed and running. The published installer is unsigned, so Windows SmartScreen or Edge may show a "not commonly downloaded" warning. Choose **More info → Run anyway**, or build from source.
- **A Tailscale account**, signed in. The shared HTTPS address that Gemini calls comes from Tailscale.
- **A reachable PC.** BLACKICE and the computer must be running, awake, and reachable, or Gemini's tool calls will not execute.
- **Gemini's own conditions**, confirmed by Google for custom apps with MCP: you add a custom app by entering its MCP server URL in the Connected Apps settings at `gemini.google.com`; custom apps can only be connected from the Gemini web app, and are then usable in the Gemini mobile app and the Gemini web app; and the requirements are being 18 or over and in the US, signed in with a personal Google Account rather than a work or school account, with Google History on, in English only. Google's own wording is in [Use custom apps with MCP in Gemini](https://support.google.com/gemini/answer/17209137). Check that article for the current wording before you rely on it.
- **A model inside BLACKICE** if you also want Gemini to run inside the app. That is a separate menu: **Config → Models → Add API**, then **Connect another endpoint**, then the **Google Gemini** provider.

### Setup steps

1. Open **Config → App connections → Gemini**. The panel shows the status line, the **Shared MCP endpoint**, and **Server tools available: N**.
2. Select **Open Gemini connector setup in BLACKICE Browser**. That opens Gemini's connectors page in BLACKICE's own browser. In Gemini, add a custom app and enter the **Shared MCP endpoint** address exactly as BLACKICE shows it. If that address is unavailable, complete the remote access setup first: sign in to Tailscale, then run **Config → App connections → ChatGPT → Prepare this computer** so the shared HTTPS address exists.
3. Start the connection's authorization in Gemini. Return to the Gemini panel in BLACKICE and look for **Pending Google request**.
4. Compare the request code and callback address in the panel with the request you started in Gemini, then select **Connect Gemini**. If either does not match, do not approve it. Start the connection again instead.

   > **Before you approve:** selecting **Connect Gemini** gives Gemini all available BLACKICE MCP tools, including reading and writing your local files, browser control, and running commands, with the access of the Windows account running BLACKICE. Approve only the request whose code and callback you recognize.
5. Complete the redirect in Gemini. Back in BLACKICE, select **Check status**. **Active Google grant** means the permission is saved; the panel then shows the grant's expiry and last use.
6. Select **Copy test prompt**, paste it into a Gemini conversation with BLACKICE connected, and check the tool result.

### Prove it works

The copied test prompt asks Gemini to call `blackice_direct_status` with a check code called a *nonce*. The tool result should show the same nonce you sent, `available: true`, and a `connectionId`.

The status label **Access approved; verify tools in the app** is not proof. It confirms authorization only, so run the test prompt and read the returned tool result before you call the connection working.

### What Gemini can do once connected

Gemini can call the tools the running BLACKICE host exposes: reading and editing local files, using BLACKICE's contained browser, running commands, and reading or editing saved plans. Check the live tool catalog in the panel for the functions your installed version exposes.

Ordinary direct file, browser, and command calls do not start a BLACKICE model worker. A tool that explicitly starts a chat or a Goal does.

Long actions return a saved job ID. Read that job's result to see what finished. If a response is lost, inspect the existing job and the resulting page or file before repeating the action.

### Disconnect

In **Config → App connections → Gemini**, select **Disconnect Gemini only**, then **Confirm disconnect Gemini**. That revokes the selected Google authorization. ChatGPT's separate authorization stays in place, because each client keeps its own saved permission.

### Troubleshooting

| What you see | What to do |
| --- | --- |
| No pending Google request | Check that Gemini used the exact displayed endpoint and started authorization, then select **Check status**. |
| The request code differs | Match the intended request before approving it. Start the connection again if needed. |
| Access approved, but no tool result | Enable the connector in the Gemini conversation and run **Copy test prompt** there. |
| BLACKICE or the endpoint is offline | Open BLACKICE and check Tailscale and the [remote access setup](REMOTE-ACCESS.md). The offline responder cannot run tools. |
| ChatGPT is still connected | Each client has separate authorization. Disconnecting Gemini does not disconnect ChatGPT. |
| Gemini's custom app list is empty | Custom apps can only be connected from the Gemini web app, and Google's documented conditions apply. Check them against the support article above. |

### More

- [Gemini connector guide](docs/GEMINI-CONNECTOR.md)
- [Let Gemini control your PC on the BLACKICE site](https://moonlightclarity.github.io/BLACKICE/gemini-control-windows-pc/)

## Let ChatGPT control your Windows PC

You let ChatGPT control your Windows PC by adding BLACKICE to ChatGPT as a custom MCP (Model Context Protocol) server over HTTPS, so ChatGPT can call BLACKICE's tools to read and write your files, run shell commands, and drive BLACKICE's own browser.

Here "control your PC" means exactly three things on the machine that runs BLACKICE: BLACKICE's own browser, your files, and your commands. ChatGPT does not see your screen, move your physical mouse, press keys, drive apps that are already open on your desktop, and there is no voice control. ChatGPT is the client that reasons and calls tools; BLACKICE executes them and keeps the results on that Windows computer.

### What you need first

- **64-bit Windows (x64)** running BLACKICE. If you have not installed it yet, get the installer from [Releases](https://github.com/MoonlightClarity/BLACKICE/releases/latest). The installer is unsigned, so Windows SmartScreen or Edge may show a "not commonly downloaded" warning: choose **More info → Run anyway**, or build from source.
- **Tailscale, signed in.** The public HTTPS address BLACKICE publishes comes from Tailscale, and ChatGPT has to reach it from the internet.
- **A ChatGPT plan that supports custom MCP servers.** OpenAI's help article confirms that custom MCP server connections and full MCP support are available for **ChatGPT Business** and **Enterprise/Edu** customers on ChatGPT **web**, not mobile. On Business, only admins and owners can create them; on Enterprise/Edu, admins can also give selected members permission. The article does not list Free, Plus, or Pro. Source: [OpenAI help: connecting custom MCP servers in ChatGPT](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt).

The computer and BLACKICE must stay running, awake, and reachable for the whole setup and afterwards, because every tool call executes on that machine.

### Set up the connection

1. Start BLACKICE and sign in to Tailscale.
2. Open **Config → App connections → ChatGPT** and select **Prepare this computer**. This enables ChatGPT access and publishes the computer's authentication-protected HTTPS address. If the panel asks you to confirm publication, tick the box that says you agree to publish this computer's authentication-protected HTTPS address and access still requires my approval in BLACKICE, then select **Prepare this computer** again. **Check preparation** re-runs the preparation checks, and **Check public connection** tests the discovery, OAuth, and tool endpoints.
3. Select **Copy server URL**. Copy the full address including any port number. It ends in `/mcp/chatgpt`.
4. In ChatGPT, open **ChatGPT Plugins**, choose **Add** → **Add custom MCP server**, name it **BLACKICE connection**, and paste the server URL. Choose **OAuth**, open **Advanced OAuth settings**, and wait for **Client Identifier Metadata Document (CIMD)** to be selected. That is the client metadata discovery the connector expects, so no client secret and no Owner login key is needed. Choose **Create as a plugin**, then **Connect BLACKICE connection** in the connection dialog. If ChatGPT offers **Install** first, install it and then connect.

> **Before you approve:** approving the request gives ChatGPT all available BLACKICE MCP tools, including reading and writing your local files, browser control, and running commands, with the access of the Windows account that runs BLACKICE. There are no per-tool approval checkboxes. The grant is one permission over the whole tool set, so approve only the request whose code and callback you recognize.

5. When ChatGPT requests access, the BLACKICE panel shows the request code and the requesting app's callback address. Compare both with what ChatGPT is showing, then select **Connect with full BLACKICE access** on the matching request. If the code or callback does not match, select **Decline** and start the connection again. The browser returns to ChatGPT on its own after your choice.
6. Attach the BLACKICE plugin to the conversation where you want to use it. Start a new conversation in **Chat mode**, type **@BLACKICE**, and choose **BLACKICE connection** from **Plugins**. If the picker shows only **Files**, check **Plugins → Installed** in the same account and workspace.
7. Select **Copy status-check prompt** and paste it into that conversation with BLACKICE selected.

### Check that it works

The status prompt asks ChatGPT to call `blackice_direct_status` with a unique test string called a **nonce**. The tool result should contain:

| Field | Expected result |
| --- | --- |
| `nonce` | The same nonce that was sent. |
| `app` | `"BLACKICE"` |
| `mode` | `"direct-execution"` |
| `available` | `true` |
| `modelStarted` | `false` |
| `providerTurns` | `false` |
| `connectionId` | Present. Keep it for diagnosis. |

Keep the returned `connectionId` and `grantedScopes`. They identify the saved permission and the access it actually has. In one line: the tool result must return the same nonce you sent, `available: true`, and a `connectionId`.

A successful status response proves that a tool result reached this ChatGPT conversation. Approving access or seeing a tool list does not prove that by itself. `modelStarted: false` and `providerTurns: false` are the expected values, not a fault: ChatGPT does the reasoning, and an ordinary direct tool call does not start another model inside BLACKICE. When the values match, select **I see the matching result in ChatGPT** in the panel to record the confirmation.

### Keep it available, and disconnect

Reuse a working connection; you do not need a new one for each task. If ChatGPT shows old tools or omits a newer argument, refresh the tools in the existing plugin's settings. Changing the published address or revoking the saved OAuth permission is what forces a reconnect.

To disconnect, open **Config → App connections → ChatGPT**. Under **Access controls**, **Revoke access** removes the saved grant for a connected app, and **Disable & revoke access** stops new actions and revokes this connection. Each outside app keeps its own saved permission, so disconnecting ChatGPT leaves a Gemini or Claude grant untouched.

If you want to run an OpenAI model *inside* BLACKICE instead, that is a different menu: **Config → Models**.

More: [ChatGPT connector guide (CHATGPT-CONNECTOR.md)](CHATGPT-CONNECTOR.md) · [Let ChatGPT control your Windows PC](https://moonlightclarity.github.io/BLACKICE/chatgpt-control-windows-pc/)

## Let Claude control your Windows PC

Claude can control your Windows PC through BLACKICE: you add Claude as a custom connector that points at BLACKICE's remote MCP endpoint, and Claude then calls BLACKICE's tools to read and write your files, run commands, and drive BLACKICE's own browser.

MCP (Model Context Protocol) is the protocol an assistant and a tool server speak. Claude is the client that reasons; BLACKICE is the host that executes. Everything Claude asks for runs on the Windows machine running BLACKICE, and the results are saved there.

### What "control your PC" means here

It means three things: BLACKICE's own browser, your files, and your commands. Claude can open and read pages in the built-in Chromium browser, read, write and patch local files, and run shell commands with the access of the Windows account that runs BLACKICE. It does not see your screen, move your physical mouse, press keys on your keyboard, drive apps already open on your desktop, and there is no voice control.

Adding a model to BLACKICE itself is a different menu: **Config → Models**. Connecting Claude is **Config → App connections**. The two are not interchangeable.

### What you need first

- **BLACKICE running on 64-bit Windows.** The computer and BLACKICE must be running, awake, and reachable for the whole setup and afterwards, because every tool call executes there.
- **A Tailscale account**, signed in on the Windows host. BLACKICE publishes its shared HTTPS address through Tailscale.
- **A Claude plan that supports custom connectors.** Anthropic's support article states the feature is available on Claude, Cowork and Claude Desktop for **Free, Pro, Max, Ultra, Team and Enterprise** plans, and that Free users are limited to **one custom connector**. You add a connector from the connectors page at `claude.ai/customize/connectors`. Source: [Anthropic support: get started with custom connectors using remote MCP](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp).
- **Port 443.** Anthropic's cloud connects to remote MCP servers over standard HTTPS on port 443, so a URL with another port, for example `:8443`, will not connect. BLACKICE publishes on **443, 8443 and 10000**, so for Claude you need the 443 route, or a tunnel in front of the address. See the port note below.

> **Installer notice:** The published BLACKICE installer is unsigned, so Windows SmartScreen or Edge may show a "not commonly downloaded" warning. Choose **More info → Run anyway**, or build from source.

### Prepare the address

1. Sign in to Tailscale on the Windows host.
2. Open **Config → App connections → ChatGPT → Prepare this computer**. This prepares the shared HTTPS address used by incoming apps.
3. Pick the connection type: **Private — Tailscale Serve** (permitted devices on your tailnet) or **Public — Tailscale Funnel** (external clients that can reach the address, and who must still authenticate with BLACKICE). Claude connects from Anthropic's cloud, so it needs the public route on 443.
4. Copy the exact address BLACKICE displays, including the port number.

### Set up the Claude connection

1. Open **Config → App connections → Claude** and select **Check status**. The panel starts on **Checking connection…**, then reads **Unavailable**, **Approval needed**, **Not connected**, or **Access approved; verify tools in the app**. It also shows the **Shared MCP endpoint** and **Server tools available: N**.
2. Select **Open Claude connector setup in BLACKICE Browser**. That opens `https://claude.ai/customize/connectors` in BLACKICE's browser, where you add the connector. You can also open that address in your own browser and sign in as you normally would.
3. Create the custom connector in Claude with the **Shared MCP endpoint** address, on port 443, and let Claude walk you through its authorization step.
4. Return to the Claude panel and match the pending request. Under **Pending Claude request** the panel shows a request code and a callback address, and asks you to check the callback and match the request code in Claude. Compare both with what Claude is showing.

> **Before you approve:** approving a pending request gives Claude all available BLACKICE MCP tools, including plans, local files, browser control and commands, with the access of the Windows account running BLACKICE. Approve only the request whose code and callback you recognize.

5. Select **Connect Claude**. If the code or callback does not match, select **Decline Claude request** and start again.
6. Let the browser complete the redirect in Claude, then select **Check status** again. **Access approved; verify tools in the app** confirms the authorization only, so run the test prompt before you call the connection finished.
7. Select **Copy test prompt**, paste it into a Claude conversation with the connector attached, and compare the returned values.

### Check that it works

The copied prompt asks Claude to call `blackice_direct_status` with the nonce `CLAUDE_BLACKICE_CHECK` and return the actual nonce, `available` and `connectionId` from the tool result. The result should show:

| Field | Expected |
| --- | --- |
| nonce | `CLAUDE_BLACKICE_CHECK`, the same string you sent |
| app | `BLACKICE` |
| mode | `direct-execution` |
| available | `true` |
| modelStarted | `false` |
| providerTurns | `false` |
| connectionId | present; keep it for troubleshooting |

In one line: the tool result must return the same nonce you sent, `available: true`, and a `connectionId`.

A visible tool list or an approved grant is not proof that a tool call works. The status response is the proof.

### What the grant covers

The Claude panel lists the permissions behind the grant: reading plans and action receipts, editing saved plans, reading local files, writing local files, reading the BLACKICE browser, controlling the BLACKICE browser, and running local commands. Relative paths use the configured working folder; absolute paths are allowed, still with your Windows account's access.

### Troubleshooting

| What you see | What to do |
| --- | --- |
| Claude says the URL cannot be reached | Check the port first. A connector URL with `:8443` or `:10000` will not connect from Anthropic's cloud; publish on 443 or add a tunnel. |
| The panel says **Unavailable** | The status could not be read. Confirm BLACKICE and Tailscale are running, then select **Check status** again. |
| No pending Claude request | Start the connection flow on the connectors page at `claude.ai/customize/connectors`, then select **Check status**. |
| The request code does not match | Identify the request by its callback address and matching code, then **Decline Claude request** and connect again. |
| Approved but no tool result | **Access approved; verify tools in the app** confirms authorization only. Attach the connector to a Claude conversation and run the test prompt there. |
| Free plan and the connector is missing | Anthropic's article states Free users are limited to one custom connector. Check your connector list at `claude.ai/customize/connectors`. |
| An action timed out | Read the saved job and inspect the resulting page or file before repeating it. A timeout does not prove the action failed. |

### Disconnect Claude

In **Config → App connections → Claude**, select **Disconnect Claude only**, then **Confirm disconnect Claude**. That revokes the Claude grant and leaves other apps connected. Each app has its own saved permission, so disconnecting Claude leaves ChatGPT and the others connected.

### Running Claude inside BLACKICE

To use a Claude model inside BLACKICE, open **Config → Models**: use **Add API** with the Anthropic Messages protocol, or connect a Claude Code account in **Config → Models → Accounts** by signing in with `claude auth login` in a separately installed Claude Code CLI.

Guides: [remote access and Claude setup in the repo](REMOTE-ACCESS.md) · [Let Claude control your Windows PC](https://moonlightclarity.github.io/BLACKICE/claude-control-windows-pc/)

## Windows MCP server for files, shell, and browser

BLACKICE can act as a Windows MCP server, so an external AI client can use its browser, your files, and your commands while BLACKICE keeps running on your PC.

MCP stands for Model Context Protocol. It is a way for an AI client to call tools on another program over a network connection. BLACKICE publishes one MCP address, and each client you connect signs in to that address and gets its own saved permission.

### What "control your PC" means here

An incoming client reaches three things on the computer running BLACKICE: BLACKICE's own Chromium browser, your local files, and your commands. It can open and read pages in that built-in browser, read and write local files, and run shell commands with the access of the Windows account that runs BLACKICE. It does not see your screen, move your physical mouse, press keys on your keyboard, or drive apps that are already open on your desktop, and there is no voice control. The default working folder is a starting location, not a restriction on which paths the tools can reach.

Files and commands run on the Windows host. The PC and BLACKICE must be running, awake, and reachable for incoming connections to work, and a sleeping or powered-off computer stops the work even while the client still shows the connection as saved.

### What a client can call

A connected client can call the available BLACKICE tools:

- file reads and writes
- shell commands
- the built-in browser
- saved plans and saved results from earlier runs
- the explicit chat and Goal tools

Ordinary direct tool calls do not start a BLACKICE model. The client does the reasoning itself, and a status check reports `modelStarted: false` and `providerTurns: false`. The explicit start-chat and Goal tools are what start a model inside BLACKICE.

### Publish the address

1. Sign in to Tailscale.
2. Open **Config → App connections → ChatGPT → Prepare this computer**. That prepares the shared HTTPS address used by every incoming app, including generic MCP clients. Confirm publishing the authenticated connection address if you are asked.
3. Copy the exact address BLACKICE displays, including any port number. It ends in `/mcp/chatgpt` even when the connecting app has a different name.

The address is published in one of two ways:

| Connection type | Who can reach it |
| --- | --- |
| **Private – Tailscale Serve** | Permitted devices on your Tailscale network, also called a tailnet. |
| **Public – Tailscale Funnel** | External clients that can reach the address. They must still authenticate with BLACKICE. Confirm publication when it is requested. |

BLACKICE supports HTTPS ports **443**, **8443**, and **10000**, and it can keep a previously saved port. If a port is already in use, BLACKICE leaves unrelated routes unchanged instead of replacing another application's route. A client that insists on standard port 443 needs a 443 address or a tunnel.

### Connect a client and approve it

1. Open **Config → App connections** and pick the guide for your client: **ChatGPT**, **Gemini**, **Claude**, **Antigravity**, **MiniMax Code**, or **Other MCP apps**.
2. Add the displayed MCP address in the client.
3. Start the client's authorization. It shows a request code and a callback address.
4. Compare that code and callback with the pending request in BLACKICE, then approve the matching request.

Each client has its own step-by-step flow: [Gemini](#let-gemini-control-your-windows-pc), [ChatGPT](#let-chatgpt-control-your-windows-pc), and [Claude](#let-claude-control-your-windows-pc) each show their own panel, buttons, and plan requirements.

**Before you approve:** approving a pending request gives that app all available BLACKICE MCP tools, including reading and writing local files, browser control, and running commands, with the access of the Windows account running BLACKICE. Approve the request whose code and callback you recognize. In the **Other MCP apps** panel the names are supplied by the clients themselves, so identify a request by its callback address and matching code rather than by its display name.

### Check that the server actually answers

Ask the client to call `blackice_direct_status` with a unique test string, called a nonce. The response should report:

| Field | Expected result |
| --- | --- |
| `nonce` | The same string you sent. |
| `app` | `"BLACKICE"` |
| `mode` | `"direct-execution"` |
| `available` | `true` |
| `modelStarted` | `false` |
| `providerTurns` | `false` |
| `connectionId` | Present. Keep it for troubleshooting. |

Approval alone, or a visible tool list, does not prove that a tool call works. A successful status response does.

### The other supported clients

- **Antigravity** uses `https://antigravity.google/oauth-callback`. It shows a code that you paste back into Antigravity. Setup lives in **Config → App connections → Antigravity**.
- **MiniMax Code** uses its recognized client ID with an HTTP loopback callback on an ephemeral port, for example `http://127.0.0.1:<port>/oauth/mcp/callback`. Setup lives in **Config → App connections → MiniMax Code**.
- **Other MCP apps** is the generic panel for any remote Streamable HTTP MCP client with a supported identity and callback. It lists pending requests and connected apps.

The Antigravity and MiniMax Code panels also cover the other direction: to run those vendors' models inside BLACKICE, open **Config → Models → Accounts**. Antigravity uses the signed-in Antigravity CLI (`google-account` / `agy acp`) with collision-free per-turn `bi_<6-hex>` MCP tool bridging and a 48-character remote tool name cap; MiniMax Code uses the standalone `mcode` CLI (distinct from the bundled `mcode-tools`), then **Config → Models → Accounts → Refresh MiniMax Code models**.

The generic incoming route supports **Streamable HTTP** transport, OAuth authorization code with **PKCE S256**, OAuth resource indicators, and dynamic client registration, **RFC 7591**. Dynamically registered callback URLs must use HTTPS.

### Add MCP servers to BLACKICE (the other direction)

In a new BLACKICE chat, give the `relay_mcp` tool an MCP server's **Streamable HTTP** URL or a local **`stdio` command**, for example Microsoft Learn at `https://learn.microsoft.com/api/mcp`. The `relay_mcp` tool saves the server configuration, fetches its tool definitions, and scopes access to the current conversation, optionally restricted to named tools.

- HTTP connections support authorization headers, and `stdio` servers support environment credentials, stored encrypted when available.
- OAuth sign-in requirements are recorded, but automatic interactive OAuth flows for outgoing MCP connections are not yet supported.
- You can revoke access, disconnect active sessions, or remove saved servers at any time.
- Start a new chat after updates so refreshed tool catalogs load.

Note the two menus: outside assistants and external MCP servers are set up in **Config → App connections**, while adding a model to BLACKICE is done in **Config → Models**. They are not interchangeable.

### Disconnect and troubleshoot

Each app has its own saved permission, called an **OAuth grant**, so disconnecting one app leaves the others connected.

| Symptom | What to check |
| --- | --- |
| The address cannot be reached | Confirm the host is awake, BLACKICE is running, and Tailscale shows the intended route. |
| The app needs sign-in again | Inspect that app's saved grant in BLACKICE. A network outage alone does not mean permission was revoked. |
| New tools or arguments are missing | Refresh the existing connection's tool catalog in the client instead of publishing a new address. |
| A command or browser action timed out | Read the saved job and inspect its destination before repeating it. It may already have completed. |

Long actions come back as saved jobs. Keep the request ID, the arguments, and the job ID, then read the job: `queued`, `running`, and `cancelling` mean the work is still pending, and `awaiting_input` means the result needs your attention. A timeout does not prove the action failed.

If you are installing BLACKICE for this, the published installer is unsigned, so Windows SmartScreen or Edge may show a "not commonly downloaded" warning. Choose **More info → Run anyway**, or build from source.

Read more in the [remote access and MCP compatibility guide](REMOTE-ACCESS.md), and see the same setup on the web at [moonlightclarity.github.io/BLACKICE/windows-mcp-server/](https://moonlightclarity.github.io/BLACKICE/windows-mcp-server/).

## A browser agent that works while you use your PC

An AI browser agent that works while you use your PC is what the **Browser** tab in BLACKICE is for: the agent drives its own tabs of a built-in Chromium browser inside the app, and you keep working in your own windows and applications at the same time.

Here, "control your PC" means BLACKICE's own browser, your files, and your commands. The agent does not read the contents of your screen, move or click your physical mouse, press keys for you, or drive applications that are already open on your desktop.

### Work alongside the agent in the same browser

1. Open the **Browser** tab and type a URL or a search query in the address bar.
2. Start a task in **Chat**. The agent's browser tools share that same browser session, so the agent works in its own tab.
3. Browse in a second tab yourself while the agent keeps working in the first one.
4. When a site needs you - a login, a payment confirmation, a captcha - take the tab over, do the step yourself, and hand it back with the sign-in state and any unsaved form contents intact.
5. If you minimized the BLACKICE window, restore it before taking a tab back or handing it back.
6. Review what the agent did back in **Chat** before you accept the result.

The agent pauses on an interaction that needs a person. A direct tool job can come back with the status `awaiting_input`, meaning it is waiting on you.

Long browser actions return a saved job ID instead of an answer. Read the job result to see what actually finished. If a response is lost, inspect the existing job and the page or file it targeted before repeating the action - the action may already have completed, and repeating it can duplicate the work.

### Logins: hand off the tab instead of sharing passwords

You do not need to paste a password into a chat. Use the tab hand-off described above: the agent hands you the tab, you sign in yourself, and you hand it back with the login intact.

For sites you return to often, BLACKICE can store website credentials for you. Saved website credentials live in **Config → Passwords** (see the [password and authentication guide](docs/credential-authentication.md)), along with the CLI and saved-login details that are already there.

If you connect an outside assistant such as ChatGPT, Claude, or Gemini to BLACKICE, that is **Config → App connections** - a different menu from **Config → Models**, which is where you add a model. Before you approve a connection, know this: approving gives that app all BLACKICE MCP tools, including files and commands, with the access of the Windows account that runs BLACKICE.

### Chrome extensions

1. Open the **Browser** tab and choose **Tools → Add-ons**.
2. Paste a Chrome Web Store URL or an extension ID, or pick **Load unpacked folder** to load an unpacked extension from disk.
3. Reload the open tabs after installing an add-on.
4. Installed extensions, their enabled states, and toolbar visibility persist across restarts.

Limits worth knowing: extension compatibility depends on Electron and the extension runtime, automatic extension updates are disabled, and some Chrome extension APIs may not be supported.

<details>
<summary>Browser shortcuts and menus</summary>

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

</details>

### Use the browser from another device

With remote access enabled, you can drive the same built-in browser from another device. On the Windows host, run:

```powershell
& "$env:LOCALAPPDATA\Programs\BLACKICE\BLACKICE.exe" --access-code
```

Open the displayed address on the other device and enter the one-time code. Browser pairing gives access to the BLACKICE interface; controls that need the Windows desktop stay local. You can revoke browser sessions separately from assistant connections. For a remote browser session, the PC and BLACKICE must be running, awake, and reachable. See [remote access and MCP compatibility](REMOTE-ACCESS.md) for the full setup.

### Requirements and limits

| Item | What it means |
| --- | --- |
| Windows 64-bit | The installer targets 64-bit Windows (x64). |
| A model route | The agent needs a model configured in **Config → Models**: an account, an API connection, a local runtime, or a remote GPU. |
| Its own browser session | The built-in Chromium browser is a separate session from your everyday browser, so a site you are signed into elsewhere may need a fresh sign-in here. |
| Account access | Pages, files, and commands run with the access of the Windows account that runs BLACKICE. |
| Remote use | The PC and BLACKICE must be running, awake, and reachable. Issuing a pairing code does not publish an address by itself. |

### Troubleshooting

| Symptom | What to do |
| --- | --- |
| The agent stops and waits on a login | Take the tab over, sign in, and hand it back with the login state intact. A job that returned `awaiting_input` is waiting on you. |
| A browser action timed out | Read the saved job and inspect the page or file it targeted before repeating the action. It may already have completed. |
| An extension does not work | Reload open tabs after installing it. Some Chrome extension APIs are not supported by the Electron runtime. |
| The remote address cannot be reached | Confirm the host is awake, BLACKICE is running, and your remote network shows the intended route. |

More detail lives on the search site page for this guide: [Background browser agent](https://moonlightclarity.github.io/BLACKICE/background-browser-agent/).

## Supported AI Models, Local LLMs & Remote GPUs

| Route | Setup Location | Requirements & Supported Providers |
| --- | --- | --- |
| **Codex account** | **Config → Models → Accounts** | Separately installed, signed-in OpenAI Codex CLI. Some native Codex models include a **Long Context** option that persists per chat. |
| **Claude Code account** | **Config → Models → Accounts** | Separately installed Claude Code CLI signed in with `claude auth login`. BLACKICE disables Claude Code's built-in tools so actions run through BLACKICE's tools (text chats only). |
| **Cloud API connection** | **Config → Models → Add API** | Supports **OpenAI Responses**, **Anthropic Messages**, and **OpenAI-compatible Chat Completions** formats, with presets for **OpenAI**, **Anthropic**, **OpenRouter**, **Kilo**, **Google Gemini API**, and **Mistral API**. |
| **Local LLM runtime** | **Config → Models → Local models** | Model weights and a local runtime. Windows x64 bundles a **llama.cpp** runtime; expand **More options** to use **llama.cpp**, **Ollama**, or **LM Studio**. |
| **Google Colab Remote GPU** | **Config → Models → Local models → Remote GPU** | Run models on a Google Colab GPU (included with paid Google AI plans). See [Remote GPU](REMOTE-GPU.md). |

Every route above is set up in **Config → Models**. Connecting an outside assistant such as Gemini, ChatGPT, or Claude is a different menu: **Config → App connections** (see [Let Gemini control your Windows PC](#let-gemini-control-your-windows-pc) and the other connector sections).

Reasoning options depend on the selected model—pick from the levels shown for that model. If a saved provider is not visible, expand **Hidden providers** in the picker (**Add a provider** lists setup templates separately from saved connections; see the [API provider guide](docs/API-PROVIDERS.md)). Changing the default model in **Config → General** applies only to new chats. Appearance in a catalog does not by itself guarantee account access, vision/image support, tool calling, or advertised context length.

### Add a cloud API connection

1. Open **Config → Models → Add API** and choose **Connect another endpoint**. There are also **Set up OpenRouter** and **Set up Mistral API** shortcuts.
2. Choose a **Provider**. The form fills in the provider's address and protocol, and links to that provider's documentation and key page.
3. Enter the API key or the request headers the service requires. For **Custom API**, enter the address and pick the protocol yourself.
4. Select **Check connection** or **Load models**. Both read the form and ask the service for a live model list; neither saves the connection or sends a model prompt.
5. Select the models you want, then choose **Save connection**. If the service does not list models, enter its **Exact model ID** and choose **Add model ID** before saving.
6. Choose the saved model in **Chat**.

Limits worth knowing: a preset fills in the connection settings for one protocol, not every feature of that provider's own API. Anthropic and OpenRouter routes support prompt cache breakpoints, and OpenAI routes support `prompt_cache_key`. The Gemini preset uses Google's OpenAI compatibility API, so it does not expose Google's native Interactions, file-upload, or provider-managed tool APIs. A catalog check reports what the service returned; it does not test model generation, so a real request can still fail on account access, credits, or rate limits.

### Use Ollama or LM Studio

Install and start the runtime first, then:

1. Open **Config → Models → Local models** and expand **More options**.
2. Choose the **Runtime**: **Ollama** (`http://127.0.0.1:11434`) or **LM Studio** (`http://127.0.0.1:1234`).
3. Select **Refresh list**, pick a model, then select **Load**. Ollama and LM Studio accept the optional **Context length** for the next load.
4. Choose the loaded model in the **Chat** model picker. Loading a model does not change the app-wide default or the model saved in an existing conversation.

**Import weights into Ollama.** Expand **More options → Import local weights into Ollama**, enter an absolute path to a `.gguf` file (or a folder with `config.json` and `.safetensors` weights), enter a **Local Ollama model name**, and select **Import & load**. BLACKICE writes a temporary Modelfile with `FROM "<absolute path>"` and runs `ollama create <name> -f <Modelfile>`. It does not request quantization, so an FP16 workflow needs FP16 weights.

The local loading controls have no authentication-token field. A server that needs a token or uses another address belongs in **Config → Models → Add API**, where you manage loading in that runtime yourself.

### Use the bundled llama.cpp runtime

The Windows x64 installer includes **llama.cpp**, so there is no separate install, server address, or API key for this path. Model weights are separate from the installer and are downloaded only when you ask for them.

1. Download a compatible text-generation model in **GGUF** format and keep it in a permanent folder.
2. Open **Config → Models → Local models**. If needed, expand **More options** and choose **llama.cpp** under **Runtime**.
3. Select **Load GGUF file…** and confirm the file, or enter its absolute path and use **Load from path**.
4. After loading finishes, choose the model in **Chat**.

How it runs, and what to watch:

- BLACKICE checks the bundled files against the shipped manifest, then looks for a usable Vulkan GPU. It uses the GPU build when that check succeeds and the CPU build when Vulkan is unavailable.
- The local server starts when needed and listens only on loopback. By default a model sleeps after **120 idle seconds**; stopping the whole server after idle time is a separate advanced setting and is off by default. Closing BLACKICE stops the server process tree it started, while servers you started yourself keep running.
- BLACKICE uses the original file rather than copying it. Renaming a Safetensors or PyTorch file to `.gguf` does not convert it; use a compatible external runtime or API for those formats.
- **Context tokens: 0** lets the runtime choose the model's context. A requested maximum can be larger than the memory actually allocated, because GPU fitting can reduce it and parallel slots can divide it. **Context length** for Ollama and LM Studio applies to the next load; llama.cpp takes context settings when its server starts.
- Vision models may need a matching **projector** file. Under **Advanced runtime & model settings → Vision projector (per model)**, set the **Local model ID**, the absolute **Matching projector file**, and **Projector placement** (**GPU**, **CPU**, or **Runtime default**), then **Set vision projector** and **Save launch defaults**. The model, projector, chat template, and runtime build must support the same architecture.
- **YaRN context extension (per model)** can extend the window for models that support it, up to 262,144 tokens, but a larger requested window needs more memory and is not a measured usable context.
- A model appearing in the list does not establish its tool calling, vision support, or quality for your task.

**Use a separate Local default.** Under **Local default model**, select a registered llama.cpp model and choose **Use as local default**; Chat then offers **Local · model name**. Only registered models on the managed llama.cpp route at `http://127.0.0.1:8080/v1` are eligible. **Clear local default** removes the preference.

### Use a Codex or Claude Code account

1. Install the CLI yourself: the OpenAI Codex CLI or the Claude Code CLI.
2. Sign in. For Claude Code, run `claude auth login`; for Codex, sign in through the CLI's own sign-in flow.
3. Open **Config → Models → Accounts** and select the account, then refresh the model list and choose a model in **Chat**.

BLACKICE disables Claude Code's built-in tools so that actions run through BLACKICE's tools (text chats only). A **Long Context** option on some native Codex models persists per chat.

For detailed setup, see [API providers](docs/API-PROVIDERS.md), [local models](docs/local-models.md), [bundled llama.cpp](docs/BUNDLED-LLAMA.md), and [Remote GPU](REMOTE-GPU.md). The same setups are on the web at [local models](https://moonlightclarity.github.io/BLACKICE/local-llm-agent-windows/) and [Ollama](https://moonlightclarity.github.io/BLACKICE/ollama-browser-agent-windows/).

## Keep an AI agent working overnight

To keep an AI agent working overnight, open a chat in BLACKICE, turn on Goal Mode beside the message box, give it an objective and completion criteria, and let it run across turns while your PC stays awake.

"Working" here means BLACKICE's own browser, your files, and your commands, running as the Windows account that runs BLACKICE. It does not mean watching your screen, moving your physical mouse, typing on your keyboard, or driving apps already open on your desktop, and there is no voice control.

Goal Mode is **off by default**, and a Goal lives inside a chat.

### Start a Goal

1. **Open a chat and describe the outcome.** Say what you want, any limits, and how you would tell when the work is done. You can refine the task before enabling Goal Mode.
2. Click **Goal: Off** beside the composer. That opens the goal editor.
3. Review the **Objective**. The suggested text comes from the conversation's original task, and later corrections stay in the saved history.
4. Optionally add **Done when** criteria, one requirement per line. These add to the objective. Leave them empty if you want the agent to judge the scope and explain its stopping decision.
5. **Choose when the agent may finish:** when the objective and criteria are met, or only when you stop it or a limit is reached.
6. Optionally set a **Turn limit** and a **Stop at computer-local time**. Both are optional, and **Edit goal** changes them later.
7. Select **Start Goal**. The goal continues in that chat, and your later messages can change its direction while saved goals and deadlines stay intact.

The goal card shows the objective, the completion settings, the status, the turn count, the stop time when one is set, and the latest progress.

The agent keeps working across turns until the criteria are met, the turn limit is reached, or the stop time arrives. Closing the chat view does not pause a goal.

### Pause, resume, and stop

- **Turn off** pauses automatic follow-up turns and asks the current turn to stop. BLACKICE shows **Pausing** until that turn finishes stopping. Saved progress and action results stay.
- **Turn on** resumes the saved goal with a fresh turn allowance. If no goal is saved it opens the goal editor, and an expired stop time must be changed or removed first.
- `Stop` cancels the current run and pauses its goal. `Stop all` also pauses enabled goals.
- `Clear` removes the goal and prevents further automatic turns. It keeps the conversation and does not cancel a turn already running, so use `Stop` as well if that turn must stop.

Resuming continues from saved progress. It does not undo earlier actions, so the agent checks the saved results and the current state before repeating an action whose outcome is unclear.

### The stop time

Use **Stop at computer-local time** in the editor, or put a supported time phrase in the objective, such as **"until 6 AM Eastern"**. Check the saved stop time on the goal card.

A stop time does not reset when you resume, and restarting BLACKICE does not move it either. Changing only the objective or the turn limit does not extend it. Unknown time zones and ambiguous date or time expressions are rejected, and a past saved deadline is not silently moved to the next day.

Once the stop time is reached, BLACKICE saves the goal as paused, stops starting new turns, and requests cancellation of its work and any delegated workers. An action already dispatched to a website or another external app may still complete, so its result still needs checking. If the computer sleeps, an overdue deadline is only checked when it wakes.

### Turn limits

The default is unlimited, and a turn is one agent run that can contain many tool calls and messages. When the allowance runs out, BLACKICE shows **Turn limit reached** and keeps the goal. It does not abort a turn that is already running. Turning the goal on again resets the allowance while keeping the objective, the progress, and the lifetime turn count, so resuming a goal with a limit of five allows another five turns.

### How a Goal is marked complete

A normal assistant reply does not complete a Goal. In the default finish mode the agent reports completion with a summary and supporting evidence, and it has to address every saved criterion with evidence. If you left the criteria empty, it has to explain why its chosen scope covers the whole objective. BLACKICE marks the goal **Completed** only after that accepted report's run finishes successfully. In the ongoing finish mode the agent cannot mark the goal complete; a finished batch stays progress toward the goal.

When progress is not advancing, the goal card shows why:

| State | What it means |
| --- | --- |
| **Waiting** | BLACKICE waits for a known active run or a saved retry time, then continues without spending model turns just to poll. |
| **Needs attention** | Three consecutive execution failures with the same recorded error paused progress. Review the error, make the change, and turn the goal on again. |
| A sign-in or other human step is needed | Complete the step, then resume. The agent rechecks the current state and continues from the first unfinished step. |
| **Interrupted** after a restart | BLACKICE ended without quitting normally during a turn. Review the saved results, then resume. |

### Keep the PC awake and get notified

While a task or an enabled Goal is pending, BLACKICE asks Windows not to sleep while still letting the display turn off, and it sends notifications when a Goal completes, blocks, is interrupted, or hits its stop time while the app is unfocused.

That request is not a guarantee. For unattended overnight work, set the sleep option in Windows power settings to **Never**: on Windows 11 that is **Settings → System → Power & battery → Screen and sleep**, then set **When plugged in, put my device to sleep** to **Never**. Menu names differ on other Windows versions, and a laptop running on battery may still sleep or shut down on a low battery.

### Requirements and limits

- **64-bit Windows (x64).** Windows ARM64 needs a different build or a self-managed local runtime.
- **The installer is unsigned**, so Windows SmartScreen or Edge may show a "not commonly downloaded" warning. Choose **More info → Run anyway**, or build from source.
- **A model route in Config → Models:** a Codex account, a Claude Code account, an API connection, a local model, or a remote GPU.
- **The PC and BLACKICE must stay running and awake.** A sleeping or powered-off computer stops the work: BLACKICE cannot execute work or cancel it while powered down. An incoming remote connection needs the same, so a remote session over a sleeping machine cannot run either.
- **Files and commands run with the access of the Windows account that runs BLACKICE.** The default working folder is a starting point, not a restriction.
- **Cost:** continued work can use additional model tokens or incur provider charges. Goal Mode adds no action approvals of its own.

### Troubleshooting

| What you see | What to do |
| --- | --- |
| **Turn limit reached** | The allowance is used up and the goal is kept. Select **Turn on** to resume with a fresh allowance, or raise the limit with **Edit goal**. |
| The goal will not resume | An expired stop time must be changed or removed first. Open **Edit goal**, clear or move **Stop at computer-local time**, then turn the goal on again. |
| The status is **Needs attention** | Three consecutive execution failures with the same recorded error paused the work. Review that error, fix the cause, and turn the goal on again. |
| The status is **Interrupted** | BLACKICE ended without quitting normally during a turn. Review the saved results, then resume from the first unfinished step. |
| Nothing happened overnight | Check whether the computer slept or shut down. BLACKICE cannot execute work or cancel it while powered down, and it only checks overdue deadlines when it wakes. |
| A batch finished but the objective is not met | That is the ongoing finish mode, where the agent cannot mark the goal complete. Change the completion setting, or stop it and keep the progress for a new chat. |

Read the [Goal Mode guide](docs/GOAL-MODE.md) for the full reference, or the [overnight agent page](https://moonlightclarity.github.io/BLACKICE/overnight-ai-agent/) on the site.

## BLACKICE and OpenAI Skydive

OpenAI's [Skydive](https://openai.com/index/meet-skydive/) is a different kind of product, so the two are not interchangeable. In OpenAI's own words, Skydive is "a new interface for your computer that turns words into actions": you speak or type, and it acts on the desktop in real time. OpenAI describes it as seeing what is on your screen and clicking, typing, and navigating through your apps on your desktop. It streams a live video feed of the whole desktop to the model instead of taking a screenshot, acting, and taking another screenshot, and you can switch between text and voice during a session.

**What Skydive does better.** It works at the screen level. It operates the applications you already have open, in the arrangement you already have them, with live visual context about what is on the display. It accepts voice as well as typed input, and OpenAI reports it running desktop tasks faster than its earlier ChatGPT computer-use implementation. If your goal is "work the apps in front of me", that is the capability Skydive has and BLACKICE does not try to duplicate.

**Where BLACKICE differs.**

- **Open source and inspectable.** BLACKICE is Apache-2.0 licensed, its source is on GitHub, and its instructions, skills, tool descriptions, and saved action records are readable and editable inside the app.
- **Works with more than one assistant.** Gemini, ChatGPT, and Claude all connect to the same BLACKICE MCP endpoint, each with its own saved permission, so you are not tied to one vendor's desktop app.
- **Can run entirely on your machine.** The bundled llama.cpp runtime, Ollama, and LM Studio let the agent run with a local model, so the work does not have to reach a cloud model provider.
- **Keeps working across turns.** A Goal with completion criteria, a turn limit, and a stop time keeps the agent working in the same chat, including overnight while the computer stays awake.

**What BLACKICE does not do.** BLACKICE does not see your screen, move your physical mouse, type on your keyboard, control applications that are open on your desktop, and it has no voice control. It works on its own built-in browser, your files, and your commands.

OpenAI's own limitations section says Skydive still has to wait for apps and websites to respond, and that some apps limit how fast users can operate them. OpenAI states that the images, video, and audio in the Skydive app are not stored or retained during use, while a transcript of what was prompted or said, a text-based summary of what was on screen, and a record of actions may be retained if safety checks flag a concern. At the time of writing OpenAI has rolled Skydive out to Pro users outside the European Economic Area, the United Kingdom and Switzerland, and to Business Premium users globally, in the ChatGPT desktop app on macOS, with an update on December 18, 2026 that it is also available in the ChatGPT desktop app for Windows. Check OpenAI's own page for the current rollout rather than relying on this summary.

Use BLACKICE when you want a real agent with inspectable tools, local-model options, and one MCP endpoint that several assistants can share. Use Skydive when you want screen-level control of the apps in front of you. See the [OpenAI Skydive alternative comparison](https://moonlightclarity.github.io/BLACKICE/openai-skydive-alternative/) on the site for the full side-by-side breakdown.

## What else is in the app

| Structured Analysis Workbench (`Analysis`) | SVG Artwork & Briefing Studio (`Draw`) |
| :---: | :---: |
| ![BLACKICE Analysis Workbench](docs/screenshots/blackice-analysis.png) | ![BLACKICE Draw Studio](docs/screenshots/blackice-draw.png) |

<p align="center">
  <img src="docs/screenshots/blackice-runtime.png" alt="BLACKICE Editable Runtime" width="85%" />
  <br />
  <em>Editable Runtime — inspect and customize system instructions, planning & routing, internal tool descriptions, and skills</em>
</p>

- **Analysis.** Organize observations, structured analytical methods, page-cited sources, and untested gaps across Map, Outline, and Model views, with proactive Chat-mode wiring (`Analysis: ON`), live model edits, and a reusable personal methods library.
- **Draw.** Ask any model to draw or revise detailed SVG artwork, diagrams, charts, and mockups up to 8 MB, step through revisions, edit the SVG source directly, use the guided Draw prompt templates, and upload, drop, or paste reference images. Drawings created during a chat render inline right beneath the originating turn.
- **Runtime.** Manage reusable skills, custom instructions, model instruction roles, internal tool descriptions and inputs, and historical instruction audits. Under **Runtime → Add** you can add a **Skill or method** (reusable task instructions), an **Instruction** (custom guidance for future turns), or edit the description, input schema guidance, or enabled state of an existing internal tool. Edit agent behavior and user profile context under **Config → Behavior & profile**; see [instructions and audit history](docs/instruction-audit.md).
- **Prompt Gateway.** A local loopback HTTP proxy that lets you override client-wire parameters per route, see exactly what crossed the wire, and inspect reasoning traces with clear fidelity labels. Full reference, including what a local gateway cannot do behind a provider's serving layer: [Prompt Gateway & Wire Trace Inspection](docs/PROMPT-GATEWAY.md).
- **Adversarial Audit.** An opt-in per-chat selector (**Off / Crude / RAE**) that splits each answer into a visible `[Internal]` reasoning section and a `[Public]` reply, with RAE's `Invented-rule check` requiring verbatim quotation of the literal text a claimed rule came from. Full reference: [Adversarial Audit](docs/ADVERSARIAL-AUDIT.md).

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

- **Bulk archiving:** In the Chat sidebar, choose **Archive all** to archive eligible active conversations across folders, or enter selection mode to use **Select all** (includes all folders in the current history view, even when filtered by search) or **Select all except current**.
- **Goal lifecycle:** Goals live inside chats—use **Turn off** to pause and **Turn on** to resume. A stop time does not reset on resume; once reached, BLACKICE stops starting new turns and requests cancellation of active work (actions already dispatched to external apps or websites may still complete). See the [Goal mode guide](docs/GOAL-MODE.md).
- **Retired modes:** Older saved schedules and outputs remain accessible under **Config → Storage & Data → Schedule history**. The standalone Cronjobs executor, automatic Planning/Directory orchestration, and in-chat Tasks mode are retired; saved conversations, Goals, compaction, and context archives remain active.
- **Saved website logins:** Manage saved site logins under **Config → Passwords**, and read the [password and authentication guide](docs/credential-authentication.md) for how credentials are stored and used.

</details>

## FAQ

### Does BLACKICE cost anything?

The app is free and Apache-2.0 licensed. What a task costs depends on the model you use: a **local model** (bundled llama.cpp, Ollama, LM Studio) runs on your own hardware and adds no API fees, while a **Codex account**, a **Claude Code account**, or an **API connection** uses the plan or the API billing you already have with that provider. Remote GPUs on Google Colab need a paid Google AI plan. A Goal that keeps working overnight can also keep spending tokens while it runs, so a turn limit or stop time is a useful guard.

### Why does Windows warn me about the installer?

The published installer is unsigned, and it is a new release with a low download count, so Edge or Windows SmartScreen may show a "not commonly downloaded" reputation warning. It is not a malware flag. Choose **More info → Run anyway**, or build from source with `npm install && npm run desktop`.

### What access does an outside app get after I approve it?

Approving gives that app all available BLACKICE MCP tools, including reading and writing your local files, controlling BLACKICE's browser, and running commands, with the access of the Windows account that runs BLACKICE. There are no per-tool approval checkboxes. Each app has its own saved permission (an OAuth grant), so you can disconnect one and leave the others connected.

### Can I use BLACKICE offline?

Partly. A local model (bundled llama.cpp, Ollama, LM Studio) works without a network connection, and the tools it calls run on your own machine. Hosted models (API connections, Codex, Claude Code, Colab) need a network connection, and the outside-assistant connectors need to reach your PC's published HTTPS address. The agent's own browser, files, and commands never leave your computer.

### Can I use it from my phone?

Yes, in two ways. With remote access enabled, run `BLACKICE.exe --access-code` on the Windows host to get a one-time code, open the displayed address on your phone, and enter the code; browser pairing gives you the BLACKICE interface, while controls that need the Windows desktop stay local. Separately, a Gemini custom app connected from the Gemini web app can then be used in the Gemini mobile app.

### How do I disconnect Gemini, ChatGPT, or Claude?

Open **Config → App connections** and pick the app. Gemini and Claude have **Disconnect Gemini only** / **Disconnect Claude only** followed by a confirmation button; the ChatGPT panel has **Access controls** with **Revoke access** and **Disable & revoke access**. Each app has its own saved permission, so disconnecting one leaves the others connected.

### Does BLACKICE see my screen or move my mouse?

No. BLACKICE has no screen awareness, no mouse or keyboard control, and no voice control. It works on its own built-in Chromium browser, your files, and your commands. If you want an assistant that works at the screen level, [OpenAI's Skydive](https://openai.com/index/meet-skydive/) is a different product; see [BLACKICE and OpenAI Skydive](#blackice-and-openai-skydive).

### Do I have to keep my PC on?

For normal use, no. For Goals, for remote connections, and for anything an outside assistant asks for, yes: the computer and BLACKICE must be running, awake, and reachable, and a sleeping or powered-off machine stops the work.

### Does BLACKICE support Windows on ARM?

The bundled installer targets 64-bit Windows (x64). Windows ARM64 needs a different build or a self-managed local runtime.

## Troubleshooting

Each section above has its own troubleshooting table for the setup it covers. In general:

| Symptom | What to check |
| --- | --- |
| An outside app cannot reach BLACKICE | Confirm the host is awake, BLACKICE is running, and Tailscale shows the intended route. Reuse a healthy connection instead of creating another one. |
| Approval succeeded but no tool ran | Run the setup panel's test prompt, which calls `blackice_direct_status` with a nonce, and check that the tool result returns the same nonce with `available: true`. |
| A command or browser action timed out | Read the saved job and inspect its destination before repeating the action. The action may already have completed. |
| New tools or arguments are missing | Refresh the tool list in the existing connection inside the outside app. Refreshing the conversation page is a different action. |
| Nothing happened overnight | Check whether the computer slept or shut down. BLACKICE cannot execute work or cancel it while powered down. |
| A model will not load | Check the runtime in **Config → Models → Local models**, then **Refresh list** and **Load**. A token-protected local server belongs under **Config → Models → Add API**. |
| BLACKICE does not start | Read the crash logs below, then the [persistence diagnostics](docs/persistence-diagnostics.md) and [Windows upgrade recovery](docs/WINDOWS-UPGRADE-RECOVERY.md) guides. |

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

