# Remote access

BLACKICE can expose its running Windows workspace to a remote human browser or an external assistant. Tool execution, credentials, and saved state remain on the host. The host must be running and reachable.

## Network setup

For the guided connection, open **Config → App connections → ChatGPT → Prepare this computer**. Sign in to Tailscale first. This prepares the shared HTTPS endpoint used by incoming apps. BLACKICE shows the address it has actually configured.

- **Private:** Tailscale Serve exposes the service to permitted devices on the tailnet.
- **Public:** Tailscale Funnel exposes an authenticated endpoint to external clients. Confirm publication explicitly.

New configurations normally use HTTPS 443; existing profiles may retain another port. Port 10000 can be selected explicitly when 443/8443 are occupied. BLACKICE should not overwrite unrelated routes or silently change their exposure. Public reachability does not bypass authentication.

## Connect an external assistant

**Config → App connections** contains **ChatGPT**, **Gemini**, **Claude**, and **Other MCP apps** setup guides. Use the exact shared endpoint displayed there, ending in `/mcp/chatgpt`, even when the requesting app has a different name.

For [ChatGPT](CHATGPT-CONNECTOR.md), add the endpoint as a custom MCP server using OAuth and client metadata discovery. [Gemini](docs/GEMINI-CONNECTOR.md) uses an independent Google OAuth grant. The Claude guide and **Other MCP apps** panel provide the current setup and connection status for those clients. Setup availability depends on the external app and account.

Match the callback origin and request code before connecting the app in BLACKICE. Each app has its own grant; disconnecting one leaves the others unchanged. The current incoming MCP connection grants access to the BLACKICE tool catalog, including files, browser, commands, and plans.

Verify the connection from the external assistant with a real `blackice_direct_status` call using a fresh nonce. Check the matching nonce, `app: "BLACKICE"`, `mode: "direct-execution"`, availability, connection identity, and `modelStarted: false`. Authorization and a displayed tool list alone do not establish that the client can execute a tool.

### Other MCP clients

The generic incoming connection supports **Streamable HTTP**, OAuth authorization code with **PKCE S256**, resource indicators, and dynamic client registration (**RFC 7591**). Registered callback URLs must use HTTPS. Local stdio-only clients, HTTP loopback callbacks, and arbitrary client metadata document URLs are unsupported by this route. ChatGPT and Claude have specific client metadata discovery support.

The **Other MCP apps** panel lists pending requests and connected apps. Client-supplied names are labels; use the callback and matching request code to identify the request.

For manually paired agents, BLACKICE also provides one-use codes and credentials from its host-side remote CLI. Codes expire and are consumed; credentials should be stored privately and can be revoked. Legacy scope arguments do not necessarily narrow an agent's actual access—inspect the granted permissions returned by the host. Manual pairing, OAuth app connections, and human-browser pairing are separate authorization paths.

## Pair a browser

When a remote route is already enabled, the installed Windows executable can issue a one-time human-browser code:

```powershell
& "$env:LOCALAPPDATA\Programs\BLACKICE\BLACKICE.exe" --access-code
```

Open the displayed address in the remote browser and enter the code. Browser pairing provides access to BLACKICE's interface; host-native controls remain local. Browser sessions can be revoked separately.

## Recovery

If a connection fails, inspect BLACKICE's displayed route, Tailscale state, and the specific grant before changing the endpoint. An offline network does not mean the grant was revoked. Reuse a healthy connection rather than creating duplicates.

Direct actions can return durable job IDs. Read the saved job until it settles; a timeout or interrupted tool response does not establish that the action failed. If the result may already have reached an external destination, inspect the saved receipt and destination before repeating it. Request-ID recovery must preserve both the original arguments and the original connection grant.

Keep private tokens, pairing codes, and downloaded credential files out of repository documentation and shared logs.
