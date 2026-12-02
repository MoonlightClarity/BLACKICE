# Connect Google Gemini to BLACKICE

Connect Gemini when you want it to use files, commands and the browser on the computer running BLACKICE. Gemini calls BLACKICE through MCP, a protocol for connecting assistants to tools. BLACKICE saves a separate Google authorization for this connection; setting it up does not change an existing ChatGPT connection.

To run a Gemini model **inside BLACKICE**, open **Config → Models → Add API**, choose **Connect another endpoint**, then select the **Google Gemini** provider. This guide covers asking Gemini to use BLACKICE from outside the app.

## Connect and test

1. Keep BLACKICE and its public Tailscale HTTPS address available. Open **Config → App connections → Gemini**.
2. Select **Open Gemini connector setup in BLACKICE Browser**. In Gemini, add a custom MCP connector using the **Shared MCP endpoint** shown in BLACKICE. If that address is unavailable, complete the [remote-access setup](../REMOTE-ACCESS.md) first.
3. Start the connection's authorization in Gemini. Return to the Gemini panel in BLACKICE and find **Pending Google request**.
4. Match the displayed request code and callback with the request you started. Select **Connect Gemini**. This approves access to all BLACKICE MCP tools, including files, browser control, commands and saved plans.
5. Complete the redirect in Gemini. Back in BLACKICE, select **Check status**. An **Active Google grant** means permission is saved. The panel shows its expiry and last use.
6. Select **Copy test prompt**, then use that prompt in a Gemini conversation with BLACKICE connected. The test calls `blackice_direct_status` with a check code called a *nonce*. Confirm the actual tool result returns the same nonce, `available: true`, and a `connectionId`.

The last step confirms that a tool result reached Gemini. The status label **Access approved; verify tools in the app** confirms authorization only.

## Use the connection

Gemini can call the tools exposed by the running BLACKICE host. These include reading and editing local files, using BLACKICE's contained browser, running commands, and reading or editing saved plans. Check the live tool catalog for the functions available in your installed version.

Ordinary direct file, browser and command calls do not start a BLACKICE model worker. A tool that explicitly starts a chat or Goal can start one.

Long actions return a saved job ID. Read that job's result to find out what finished. If a response is lost, inspect the existing job and the resulting page or file before repeating an action.

BLACKICE must be running for tools to execute. A saved connector can remain visible in Gemini while the computer or app is offline.

## Disconnect

In **Config → App connections → Gemini**, select **Disconnect Gemini only**, then **Confirm disconnect Gemini**. This revokes the selected Google authorization. ChatGPT's separate authorization remains in place.

## Troubleshooting

| What you see | What to do |
| --- | --- |
| No pending Google request | Check that Gemini used the exact displayed endpoint and started authorization, then select **Check status**. |
| The request code differs | Match the intended request before approving it. Start the connection again if needed. |
| Access approved, but no tool result | Enable the connector in the Gemini conversation and run **Copy test prompt** there. |
| BLACKICE or the endpoint is offline | Open BLACKICE and check Tailscale and the [remote-access setup](../REMOTE-ACCESS.md). The offline responder cannot run tools. |
| ChatGPT is still connected | Each client has separate authorization. Disconnecting Gemini does not disconnect ChatGPT. |

Related guides: [remote access](../REMOTE-ACCESS.md), [ChatGPT connection](../CHATGPT-CONNECTOR.md), and [API providers](https://github.com/MoonlightClarity/BLACKICE/blob/main/docs/API-PROVIDERS.md).
