# blackice-mcp-bridge

Lightweight, zero-dependency stdio Model Context Protocol (MCP) bridge for **[BLACKICE](https://github.com/MoonlightClarity/BLACKICE)** — an open-source Windows AI desktop agentic harness, contained Chromium browser workspace, Draw SVG studio, structured Analysis workbench, and bidirectional MCP host.

## Why This Bridge Exists

BLACKICE is a full desktop agentic harness that runs locally on 64-bit Windows and exposes its desktop, contained browser, workspace, shell, and Draw Studio tools over Streamable HTTP MCP when enabled. `blackice-mcp-bridge` lets stdio-only MCP clients (Claude Desktop, VS Code, Cursor, etc.) connect cleanly to your running BLACKICE instance.

## Usage

1. Install and launch [BLACKICE](https://github.com/MoonlightClarity/BLACKICE/releases/latest) on 64-bit Windows.
2. Enable MCP access in **Config** and copy your endpoint URL (and bearer token, if configured).
3. Configure your MCP client:

```json
{
  "mcpServers": {
    "blackice": {
      "command": "npx",
      "args": ["-y", "blackice-mcp-bridge"],
      "env": {
        "BLACKICE_MCP_URL": "http://127.0.0.1:<port>/mcp",
        "BLACKICE_MCP_TOKEN": "<optional-bearer-token>"
      }
    }
  }
}
```

## License

Apache-2.0 — see [LICENSE](https://github.com/MoonlightClarity/BLACKICE/blob/main/LICENSE).
