# Connect ChatGPT to BLACKICE

ChatGPT can call BLACKICE's authenticated tools over MCP while BLACKICE runs on your Windows computer. The ChatGPT conversation does the reasoning; ordinary direct file, command, browser, and task operations do not launch another BLACKICE model. Explicit start-chat or Goal tools can launch one.

## Connect

1. Start BLACKICE and sign in to Tailscale. Open **Config → App connections → ChatGPT**, select **Prepare this computer**, and confirm publishing the authenticated endpoint if needed.
2. Copy the exact address BLACKICE displays, ending in `/mcp/chatgpt`. Use the displayed hostname and port.
3. Add BLACKICE as a custom MCP server in ChatGPT using that address, OAuth, and client metadata discovery.
4. When ChatGPT redirects for authorization, compare its request code with **BLACKICE → Config → App connections → ChatGPT**. Approve the matching request. The current connection grants the available BLACKICE tool catalog; there are no per-tool approval checkboxes.
5. Attach the installed BLACKICE plugin in the intended ChatGPT conversation. Send the unique status prompt from the BLACKICE setup panel.
6. Confirm that the real tool response returns the matching nonce, `app: "BLACKICE"`, `mode: "direct-execution"`, `available: true`, `modelStarted: false`, and `providerTurns: false`. Retain its `connectionId` and granted scopes. OAuth authorization or a displayed tool list alone does not establish a working connection.

A connection stays associated with its address and grant. Reuse a healthy one. If ChatGPT shows old tools, refresh the tools in the existing plugin's settings.

## Address and startup

New public configurations normally use HTTPS 443 through Tailscale Funnel. An existing configuration can retain its saved port. If both 443 and 8443 are occupied, an explicitly configured port 10000 can be used without replacing unrelated routes. Use the actual address shown by BLACKICE.

The Windows host and BLACKICE must be running for tools to work. Tailscale unattended mode and BLACKICE's Windows sign-in startup option are independent; verify each if you need availability after a restart. Execution and saved state stay on the host.

## Direct actions and recovery

- Read the current tool catalog and granted scopes from the live connection.
- Local commands and file changes run with the Windows account's access. They can affect paths outside the default working folder.
- Direct calls return durable job IDs. Read the saved job until it settles. `queued`, `running`, and `cancelling` are pending; `awaiting_input` identifies an interaction to resolve. A timeout or interrupted response alone does not prove the action failed.
- For a tool that takes `requestId`, retain that ID with its arguments and returned `jobId`. If the response was lost, inspect the saved job. When no job ID was received, recover with the same request ID and identical arguments only within the same connection grant.
- If the connection grant changes while an action's effects are uncertain, inspect the original receipt and destination before attempting it again. Reusing a request ID through a different grant does not establish idempotency.
- Browser actions use current page identity and observed controls. After a stale-page rejection, observe the current page. If dispatch was uncertain, inspect the destination before repeating the action.
- Changing the published address or revoking the OAuth grant can require a fresh connection. Disconnecting one external client leaves other clients' independent grants unchanged.

For model accounts, APIs, and local runtimes used **inside** BLACKICE, open **Config → Models**. For other incoming clients and transport requirements, see [remote access](REMOTE-ACCESS.md).

## Limits

Custom MCP setup availability depends on the ChatGPT app and account. A successful connection check establishes that the tool response reached ChatGPT; task success still depends on the selected model, enabled tools, and observed destination result.

This connection lets ChatGPT use BLACKICE's tools. The retired browser-provider experiment that attempted to run ChatGPT as an internal BLACKICE model is separate.
