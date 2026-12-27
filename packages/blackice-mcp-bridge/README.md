# blackice-mcp-bridge

Lightweight, zero-dependency stdio Model Context Protocol (MCP) bridge for **[BLACKICE](https://github.com/MoonlightClarity/BLACKICE)** — an open-source Windows AI desktop agentic harness, contained Chromium browser workspace, Draw SVG studio, structured Analysis workbench, and bidirectional MCP host.

## Why This Bridge Exists

BLACKICE is a full desktop agentic harness that runs locally on 64-bit Windows and exposes its desktop, contained browser, workspace, shell, and Draw Studio tools over Streamable HTTP MCP when enabled. `blackice-mcp-bridge` lets stdio-only MCP clients (Claude Desktop, VS Code, Cursor, etc.) connect cleanly to your running BLACKICE instance.

## Usage

1. Install and launch [BLACKICE](https://github.com/MoonlightClarity/BLACKICE/releases/latest) on 64-bit Windows.
2. Enable MCP access in **Config** and copy your endpoint URL (and bearer token, if configured).
3. Get the bridge. It is one dependency-free file, `bin/blackice-mcp-bridge.mjs` (Node 22+), so clone this repository or download the `blackice-mcp-bridge-*.mcpb` bundle from [Releases](https://github.com/MoonlightClarity/BLACKICE/releases). The bridge is not published to npm yet, so `npx blackice-mcp-bridge` will not work.
4. Point your stdio MCP client at it.

### Claude Desktop, Cursor, VS Code (JSON config)

```json
{
  "mcpServers": {
    "blackice": {
      "command": "node",
      "args": ["C:\\path\\to\\BLACKICE\\packages\\blackice-mcp-bridge\\bin\\blackice-mcp-bridge.mjs"],
      "env": {
        "BLACKICE_MCP_URL": "http://127.0.0.1:<port>/mcp",
        "BLACKICE_MCP_TOKEN": "<optional-bearer-token>"
      }
    }
  }
}
```

Claude Desktop can also install the `.mcpb` bundle directly (Settings, Extensions).

### OpenAI Codex CLI

Codex CLI registers stdio MCP servers with `codex mcp add`:

```powershell
codex mcp add blackice --env BLACKICE_MCP_URL=http://127.0.0.1:<port>/mcp --env BLACKICE_MCP_TOKEN=<token> -- node C:\path\to\BLACKICE\packages\blackice-mcp-bridge\bin\blackice-mcp-bridge.mjs
codex mcp list
```

This is the same entry as an `[mcp_servers.blackice]` table in `~/.codex/config.toml`, with `command = "node"`, the script path in `args`, and the two variables under `[mcp_servers.blackice.env]`.
## License

Apache-2.0 — see [LICENSE](https://github.com/MoonlightClarity/BLACKICE/blob/main/LICENSE).
