# Remote access

You can use BLACKICE from a browser or assistant on another device. BLACKICE still runs on the Windows computer: that is where commands execute and state is saved. Keep the computer and BLACKICE running, awake, and reachable.

## Prepare the connection address

Sign in to Tailscale, then open **Config → App connections → ChatGPT → Prepare this computer**. This prepares the shared HTTPS address used by incoming apps.

| Connection type | Who can reach it |
| --- | --- |
| **Private — Tailscale Serve** | Permitted devices on your Tailscale network, also called a tailnet. |
| **Public — Tailscale Funnel** | External clients that can reach the address. They must still authenticate with BLACKICE. Confirm publication when requested. |

Copy the exact address BLACKICE displays, including any port number. BLACKICE supports HTTPS ports 443, 8443, and 10000 and can retain a previously saved port. It leaves unrelated routes unchanged if a port is already in use.

## Connect another assistant

1. Open **Config → App connections**.
2. Choose the **ChatGPT**, **Gemini**, **Claude**, **Antigravity**, **MiniMax Code**, or **Other MCP apps** guide.
3. Add the displayed MCP address in the external app. The address ends in `/mcp/chatgpt` even when the connecting app has a different name.
4. Compare the callback address and request code shown by that app with the pending request in BLACKICE, then approve the matching request.
5. Ask the external assistant to call `blackice_direct_status` with a unique test string, or **nonce**. Check that the response returns the same string.

A working response also reports `app: "BLACKICE"`, `mode: "direct-execution"`, `available: true`, `modelStarted: false`, and `providerTurns: false`. Keep the returned `connectionId` for troubleshooting. Approval or a visible tool list alone does not prove that a tool call works.

Each app has its own saved permission, called an **OAuth grant**. Disconnecting one app leaves the others connected. Incoming MCP access covers the available BLACKICE tools, including files, browser, commands, and plans.

The **Antigravity** and **MiniMax Code** tabs include both directions. To run an account’s models inside BLACKICE, open **Config → Models → Accounts**. The [ChatGPT guide](CHATGPT-CONNECTOR.md) and [Gemini guide](docs/GEMINI-CONNECTOR.md) cover those clients’ setup flows.

## Pair a remote browser

Once remote access is enabled, run this on the Windows host to issue a one-time browser code:

```powershell
& "$env:LOCALAPPDATA\Programs\BLACKICE\BLACKICE.exe" --access-code
```

Open the displayed address on the other device and enter the code. Browser pairing gives access to BLACKICE's interface. Controls that require the Windows desktop remain local. You can revoke browser sessions separately from assistant connections.

The command uses the running desktop or headless instance. Add `--profile-dir ABSOLUTE_PATH` if you use a custom profile. Issuing a code does not turn on remote access or publish a new address.

## Troubleshoot a connection

| Symptom | What to check |
| --- | --- |
| The address cannot be reached | Confirm the host is awake, BLACKICE is running, and Tailscale shows the intended route. |
| The app needs sign-in again | Inspect that app's saved permission in BLACKICE. A network outage alone does not mean permission was revoked. |
| New tools or arguments are missing | Refresh the existing connection's tool catalog in the external app. |
| A command or browser action timed out | Read the saved job and inspect its destination before repeating the action. It may already have completed. |

Reuse a healthy connection. Creating another connection is not needed for each new task.

Direct actions return saved job IDs. Read the job until it finishes. If a call needs recovery, keep its original request ID, arguments, and connection grant together; using the same ID under a new grant does not prevent duplicate execution. The [ChatGPT guide](CHATGPT-CONNECTOR.md#recover-a-lost-or-interrupted-result) explains the recovery steps.

## Technical reference for other MCP clients

The generic incoming route supports:

- **Streamable HTTP** for MCP transport.
- OAuth authorization code with **PKCE S256**.
- OAuth resource indicators.
- Dynamic client registration, **RFC 7591**.

Dynamically registered callback URLs must use HTTPS. BLACKICE also recognizes specific client metadata IDs. Antigravity uses `https://antigravity.google/oauth-callback` to display a code that you paste into Antigravity. MiniMax Code uses its recognized client ID with an HTTP loopback callback on an ephemeral port, for example `http://127.0.0.1:<port>/oauth/mcp/callback`. Use **Config → App connections → Antigravity** or **MiniMax Code** for the client-specific steps. The generic route requires a remote Streamable HTTP client with a supported identity and callback.

The **Other MCP apps** panel lists pending requests and connected apps. Names are supplied by clients; identify the request by its callback address and matching code.

### Manually paired agents

The host's remote CLI can also issue an agent pairing code. Run `BLACKICE.exe remote --help` for its supported commands and options.

Codes work once and expire after five minutes. The old `--scope` option is accepted for compatibility but does not restrict agent actions. Paired agents can use all BLACKICE actions. The CLI stores connection credentials privately and supports revocation through the host.

Manual agent pairing, OAuth app connections, and human-browser pairing use separate permissions. Keep tokens, pairing codes, and credential files out of shared logs and repository documentation.
