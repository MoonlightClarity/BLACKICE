# Privacy Policy for BLACKICE

**Effective Date:** January 1, 2027

**Repository:** <https://github.com/MoonlightClarity/BLACKICE>

**Your data is stored on disk and disk only.**

BLACKICE is a local-first, open-source (Apache-2.0) Windows desktop application. There are no developer-hosted servers, no BLACKICE user accounts, no telemetry, and no analytics or crash-reporting SDKs. The developer does not collect, receive, sell, or have access to your data.

## 1. Data Stored Locally on Your Device

All data created or persisted by BLACKICE remains strictly on your local Windows disk, including:

* **Conversations, Goals, and workspaces:** Saved chats, Goal definitions and run outputs, Analysis and Draw workspaces, custom instructions, skills, and audit histories.

* **WebM video recordings (`record WebM video`):** When you or an agent uses the built-in browser's tab recording feature (up to 5 minutes of WebM video and its input event timeline for debugging), the recording is written solely to your local disk. It is never uploaded to the developer.

* **Saved credentials and MCP auth:** Optional website logins stored under `Config → Passwords`, as well as outgoing MCP server authorization headers and environment credentials (where supported), are stored encrypted locally on your device.

* **Built-in browser session and profile imports:** The built-in Chromium browser keeps its own local session separate from your everyday browser. If you choose to import an installed Chromium profile, extensions and site storage are copied locally into a separate BLACKICE profile folder on disk without modifying the original profile.

* **Crash logs:** Desktop crash logs (`event-*.json`, `main-exit-*.json`, and native `Crashpad/` minidumps when available) are written locally to `%APPDATA%\Relay\crash-logs` (or `crash-logs` inside your `--profile-dir` folder). They are never sent automatically. Because crash logs may contain local file paths and error details, review them before voluntarily attaching them to a public issue report.

## 2. User-Configured Network Connections and Third-Party Services

BLACKICE never transmits your data to the developer. Data leaves your PC only when you explicitly direct the app or configure a third-party connection:

* **Browser actions (including `upload`):** References to `upload` in BLACKICE's documentation describe the built-in browser's ability to upload a local file to a third-party website you instruct the browser to use (just like a standard web browser). Files are never uploaded to BLACKICE or its developer. Websites you visit are governed by their own privacy policies.

* **AI model providers:** If you use local models (`llama.cpp`, Ollama, or LM Studio), prompts and tool outputs stay on your machine. If you explicitly configure a cloud API key, custom endpoint, or signed-in CLI account (such as OpenAI/Codex, Anthropic/Claude Code, Google Gemini, OpenRouter, Mistral, or other supported providers), your prompts and task context are sent directly from your PC to the provider you selected, subject to that provider's privacy policy.

* **External MCP clients and servers:** If you explicitly enable remote access (for example, via Tailscale Serve or Funnel) and approve an OAuth grant for an external MCP client (such as Gemini, ChatGPT, Claude, Antigravity, MiniMax Code, or another MCP client), or connect BLACKICE to an external MCP server, tool calls and results are transmitted directly between your PC and that service. Each connected client has its own OAuth grant, which you can revoke independently at any time under `Config → App connections`.

## 3. Data Retention and Deletion

Because all BLACKICE-managed data is stored locally on your disk, you have full control over retention and deletion. You can clear or manage stored data directly inside the app (`Config → Storage & Data`, `Config → Passwords`, `Config → App connections`), revoke external OAuth grants at any time, or delete your local profile and `%APPDATA%\Relay` folders from Windows.

## 4. Changes to This Policy

Updates to this policy will be published in this file in the [BLACKICE repository](https://github.com/MoonlightClarity/BLACKICE) with an updated effective date.

## 5. Contact

If you have questions about this privacy policy or BLACKICE's data practices, contact the maintainer:

* **Email:** dylanaoberry@gmail.com

* **Issues:** <https://github.com/MoonlightClarity/BLACKICE/issues>
