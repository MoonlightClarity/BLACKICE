# Connect ChatGPT to BLACKICE

This connection lets ChatGPT use BLACKICE's files, commands, browser, and other tools while BLACKICE runs on your Windows computer. ChatGPT does the reasoning. Ordinary direct tool calls do not start another model in BLACKICE; explicit start-chat and Goal tools can.

## Set up the connection

1. Start BLACKICE and sign in to Tailscale.
2. Open **Config → App connections → ChatGPT** and select **Prepare this computer**. Confirm publishing the authenticated connection address if prompted.
3. Copy the full address BLACKICE displays, including any port number. It ends in `/mcp/chatgpt`.
4. In ChatGPT's custom MCP setup, add that address and use OAuth with client metadata discovery. This lets ChatGPT identify itself during sign-in without a manually supplied client ID or secret.
5. When ChatGPT requests access, compare its request code and callback address with the request shown in **BLACKICE → Config → App connections → ChatGPT**. Approve the matching request. The connection grants access to the available BLACKICE tools; there are no per-tool approval checkboxes.
6. Attach the BLACKICE plugin to the ChatGPT conversation where you want to use it.
7. Copy the status prompt from BLACKICE's setup panel into that conversation. Check the actual tool response using the table below.

Custom MCP setup depends on the ChatGPT app and account. Use the current setup panel for client-specific instructions.

## Check that it works

The setup prompt asks for `blackice_direct_status` with a unique test string called a **nonce**. The response should contain:

| Field | Expected result |
| --- | --- |
| `nonce` | The same test string you sent. |
| `app` | `"BLACKICE"` |
| `mode` | `"direct-execution"` |
| `available` | `true` |
| `modelStarted` | `false` |
| `providerTurns` | `false` |

Keep the returned `connectionId` and `grantedScopes` when diagnosing a connection. They identify the saved permission and the access it actually has.

A successful status response proves that a tool result reached this ChatGPT conversation. Approving access or seeing a tool list does not prove that by itself.

## Keep it available

BLACKICE and the Windows computer must remain running, awake, and connected. Execution and saved state stay on that computer.

Tailscale unattended mode and BLACKICE's Windows sign-in startup option are separate settings. Check both if you need access after a restart.

Use the address displayed by BLACKICE. It may include a saved port. Supported HTTPS ports are 443, 8443, and 10000; an occupied port does not justify replacing another application's route.

Reuse a working connection. If ChatGPT shows old tools or omits a newer argument, refresh the tools in the existing plugin's settings. Refreshing the conversation page is a different action. Changing the published address or revoking the saved OAuth permission may require reconnecting.

## What access allows

Commands and file changes run with the Windows account's access. The default working folder is a starting location, not a restriction on which paths the tools can reach.

Each external app has its own saved permission, also called an **OAuth grant**. Disconnecting one app leaves the other apps' permissions unchanged. For models used *inside* BLACKICE, use **Config → Models**.

## Recover a lost or interrupted result

BLACKICE saves direct actions as jobs. A job ID lets the assistant check the result even if the original response was disconnected.

1. Keep the call's `requestId`, arguments, and returned `jobId`.
2. Read `blackice_get_job` until the job finishes. `queued`, `running`, and `cancelling` are pending. `awaiting_input` means the result describes an interaction that needs attention.
3. If the response was lost, read the saved job first. If no job ID was received, repeat the same request ID with identical arguments only while using the original connection grant.
4. If the grant changed while the result was uncertain, inspect the original job and the affected file, page, or destination before trying again. A request ID on a different grant does not prevent a duplicate action.

A timeout does not prove that an action failed. For browser actions, use controls and page identity from a fresh observation. After an uncertain click or submission, inspect the page and saved result before repeating it.

The [remote access guide](REMOTE-ACCESS.md) covers other apps and connection protocols. Connecting ChatGPT to these tools is separate from the retired experiment that tried to use the ChatGPT website as a model provider inside BLACKICE.
