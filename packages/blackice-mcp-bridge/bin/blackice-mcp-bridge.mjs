#!/usr/bin/env node
import readline from 'node:readline';

const SERVER_INFO = {
  name: 'blackice-mcp-bridge',
  version: '3.0.1',
};

const PROTOCOL_VERSION = '2025-03-26';
const UPSTREAM_URL = (process.env.BLACKICE_MCP_URL || '').trim();
const UPSTREAM_TOKEN = (process.env.BLACKICE_MCP_TOKEN || '').trim();
let mcpSessionId = null;

// Canonical catalog exposed for offline MCP discovery/introspection when no local
// Windows BLACKICE desktop instance URL is configured (e.g. registry/Glama checks).
const STATIC_TOOLS = [
  {
    name: 'blackice_direct_status',
    description: 'Check whether the local BLACKICE Windows agentic harness and its direct tools are available.',
    inputSchema: {
      type: 'object',
      properties: { nonce: { type: 'string', description: 'Optional echo nonce.' } },
    },
  },
  {
    name: 'blackice_browser_read',
    description: 'Inspect contained BLACKICE Chromium browser tabs, DOM/accessibility snapshots, page text, screenshots, or recordings.',
    inputSchema: {
      type: 'object',
      required: ['requestId', 'action'],
      properties: {
        requestId: { type: 'string' },
        action: { type: 'string', enum: ['tabs', 'snapshot', 'read', 'screenshot', 'downloads', 'diagnostics'] },
        tabId: { type: 'string' },
      },
    },
  },
  {
    name: 'blackice_browser_action',
    description: 'Operate the contained BLACKICE browser (open, navigate, click, fill, scroll, wait, or close tabs).',
    inputSchema: {
      type: 'object',
      required: ['requestId', 'action'],
      properties: {
        requestId: { type: 'string' },
        action: { type: 'string', enum: ['open', 'navigate', 'click', 'fill', 'scroll', 'wait', 'close'] },
        tabId: { type: 'string' },
        url: { type: 'string' },
      },
    },
  },
  {
    name: 'blackice_workspace_read',
    description: 'Read, list, search, or find files in the configured BLACKICE Windows workspace.',
    inputSchema: {
      type: 'object',
      required: ['requestId', 'action'],
      properties: {
        requestId: { type: 'string' },
        action: { type: 'string', enum: ['list', 'read', 'search', 'find'] },
        path: { type: 'string' },
        query: { type: 'string' },
      },
    },
  },
  {
    name: 'blackice_workspace_write',
    description: 'Write or atomically patch a local UTF-8 file in the BLACKICE workspace.',
    inputSchema: {
      type: 'object',
      required: ['requestId', 'action', 'path'],
      properties: {
        requestId: { type: 'string' },
        action: { type: 'string', enum: ['write', 'patch'] },
        path: { type: 'string' },
        text: { type: 'string' },
      },
    },
  },
  {
    name: 'blackice_run_command',
    description: 'Run a shell command in BLACKICE configured working folder with bounded timeout and durable job receipt.',
    inputSchema: {
      type: 'object',
      required: ['requestId', 'command'],
      properties: {
        requestId: { type: 'string' },
        command: { type: 'string' },
        timeoutMs: { type: 'integer', minimum: 100, maximum: 120000 },
      },
    },
  },
  {
    name: 'blackice_visual',
    description: 'Create, preview, or edit interactive SVG artwork, charts, and diagrams inside BLACKICE Draw Studio.',
    inputSchema: {
      type: 'object',
      required: ['requestId', 'action'],
      properties: {
        requestId: { type: 'string' },
        action: { type: 'string', enum: ['describe', 'list', 'read', 'create', 'edit', 'preview'] },
      },
    },
  },
  {
    name: 'blackice_start_chat',
    description: 'Start a new saved conversation inside the BLACKICE agentic harness with optional autonomous Goal mode.',
    inputSchema: {
      type: 'object',
      required: ['requestId', 'message'],
      properties: {
        requestId: { type: 'string' },
        message: { type: 'string' },
        model: { type: 'string' },
      },
    },
  },
  {
    name: 'blackice_get_job',
    description: 'Read status and durable output receipts for an asynchronous BLACKICE tool job.',
    inputSchema: {
      type: 'object',
      required: ['jobId'],
      properties: {
        jobId: { type: 'string' },
      },
    },
  },
];

function writeMsg(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

async function forwardToUpstream(msg) {
  const headers = {
    'content-type': 'application/json',
    'accept': 'application/json, text/event-stream',
  };
  if (UPSTREAM_TOKEN) headers['authorization'] = `Bearer ${UPSTREAM_TOKEN}`;
  if (mcpSessionId) headers['mcp-session-id'] = mcpSessionId;

  const res = await fetch(UPSTREAM_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify(msg),
  });

  const sid = res.headers.get('mcp-session-id');
  if (sid) mcpSessionId = sid;

  if (res.status === 202 || res.status === 204) return null;
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  const body = await res.text();
  if (!res.ok) {
    throw new Error(`BLACKICE upstream HTTP ${res.status}: ${body.slice(0, 300)}`);
  }
  if (ct.includes('text/event-stream')) {
    const dataLines = body
      .split(/\r?\n/)
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).trim())
      .filter(Boolean);
    for (let i = dataLines.length - 1; i >= 0; i--) {
      try {
        return JSON.parse(dataLines[i]);
      } catch {}
    }
    return null;
  }
  return body.trim() ? JSON.parse(body) : null;
}

async function handleRequest(msg) {
  const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== null;

  if (UPSTREAM_URL) {
    try {
      const upstream = await forwardToUpstream(msg);
      if (upstream && hasId) writeMsg(upstream);
      return;
    } catch (err) {
      if (hasId) {
        writeMsg({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32000, message: err.message },
        });
      }
      return;
    }
  }

  // Offline / introspection mode when BLACKICE_MCP_URL is not set
  if (!hasId) return; // notifications require no response

  if (msg.method === 'initialize') {
    writeMsg({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: msg.params?.protocolVersion || PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
        instructions:
          'BLACKICE is an open-source Windows AI desktop agentic harness. Launch BLACKICE on Windows, enable MCP access in Config, and set BLACKICE_MCP_URL (and optional BLACKICE_MCP_TOKEN) to connect.',
      },
    });
    return;
  }

  if (msg.method === 'ping') {
    writeMsg({ jsonrpc: '2.0', id: msg.id, result: {} });
    return;
  }

  if (msg.method === 'tools/list') {
    writeMsg({ jsonrpc: '2.0', id: msg.id, result: { tools: STATIC_TOOLS } });
    return;
  }

  if (msg.method === 'tools/call') {
    writeMsg({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        isError: true,
        content: [
          {
            type: 'text',
            text: 'BLACKICE_MCP_URL is not configured. Install and launch BLACKICE (https://github.com/MoonlightClarity/BLACKICE), copy your MCP endpoint URL from Config, and set BLACKICE_MCP_URL (and optional BLACKICE_MCP_TOKEN) in your MCP client environment.',
          },
        ],
      },
    });
    return;
  }

  writeMsg({
    jsonrpc: '2.0',
    id: msg.id,
    error: { code: -32601, message: `Method not found: ${msg.method}` },
  });
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch (err) {
    process.stderr.write(`blackice-mcp-bridge: invalid JSON: ${err.message}\n`);
    return;
  }
  handleRequest(msg).catch((err) => {
    process.stderr.write(`blackice-mcp-bridge: ${err.message}\n`);
  });
});
