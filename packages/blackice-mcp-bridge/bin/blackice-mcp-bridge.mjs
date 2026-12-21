#!/usr/bin/env node
import readline from 'node:readline';

const SERVER_INFO = {
  name: 'blackice-mcp-bridge',
  version: '3.0.2',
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
    description:
      'Check availability, connectionId, granted scopes, browser readiness, and tool catalog version of the local BLACKICE Windows agentic harness. Read-only and side-effect free; reads no files or web pages and starts no LLM inference. Call this first to verify connectivity before invoking browser, workspace, or command tools; returns status synchronously without creating an async job.',
    annotations: {
      title: 'BLACKICE Direct Status',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        nonce: {
          type: 'string',
          description: 'Optional alphanumeric echo string (max 120 chars) returned verbatim to verify live round-trip responses.',
          maxLength: 120,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'blackice_browser_read',
    description:
      'Inspect the contained BLACKICE background Chromium browser: list open tabs, capture DOM/accessibility snapshots with control refs, read page text, take screenshots, or check downloads and diagnostics. Read-only with no page mutations; use blackice_browser_action to click, fill, navigate, or close tabs. Start with action "tabs" to obtain a tabId before calling snapshot, read, or screenshot. Returns a durable jobId; poll blackice_get_job for the result.',
    annotations: {
      title: 'BLACKICE Browser Read',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      required: ['requestId', 'action'],
      properties: {
        requestId: {
          type: 'string',
          description: 'Caller-generated idempotency key (1-120 chars). Reuse the exact ID to recover an uncertain result; use a new ID for a fresh read.',
          minLength: 1,
          maxLength: 120,
        },
        action: {
          type: 'string',
          enum: ['tabs', 'snapshot', 'read', 'screenshot', 'downloads', 'diagnostics'],
          description: 'Read operation: "tabs" lists open tabs and tabIds; "snapshot" returns interactive element refs; "read" extracts page text; "screenshot" captures an image; "downloads" and "diagnostics" inspect browser state.',
        },
        tabId: {
          type: 'string',
          description: 'Target tab identifier returned by action "tabs". Required for snapshot, read, and screenshot; omit for "tabs".',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'blackice_browser_action',
    description:
      'Operate the contained BLACKICE background Chromium browser to open, navigate, click, fill, scroll, wait on, or close tabs. Mutates live browser and website state within BLACKICE isolated profile; use blackice_browser_read instead when only inspecting pages or listing tabs. Requires an existing tabId from blackice_browser_read for all actions except "open". Returns a durable jobId; poll blackice_get_job to confirm completion and inspect the resulting page.',
    annotations: {
      title: 'BLACKICE Browser Action',
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      required: ['requestId', 'action'],
      properties: {
        requestId: {
          type: 'string',
          description: 'Caller-generated idempotency key (1-120 chars). Identical retries recover the saved job instead of repeating clicks or form fills.',
          minLength: 1,
          maxLength: 120,
        },
        action: {
          type: 'string',
          enum: ['open', 'navigate', 'click', 'fill', 'scroll', 'wait', 'close'],
          description: 'Browser mutation to execute: "open" creates a new tab; "navigate" loads url in tabId; "click"/"fill"/"scroll"/"wait" interact with page controls; "close" closes tabId.',
        },
        tabId: {
          type: 'string',
          description: 'Target tab identifier obtained from blackice_browser_read (action "tabs"). Required for navigate, click, fill, scroll, wait, and close; omit for "open".',
        },
        url: {
          type: 'string',
          description: 'Full http(s) URL to load. Required for action "navigate" and optional initial URL for action "open".',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'blackice_workspace_read',
    description:
      'List folders, read UTF-8 text or Office/PDF files, search file contents, or find filenames on the local BLACKICE Windows machine. Strictly read-only with no filesystem mutations; use blackice_workspace_write to create or modify files and blackice_run_command for shell tools. Relative paths resolve against BLACKICE configured working folder while absolute paths are accepted directly. Returns a durable jobId; poll blackice_get_job for contents and file hashes.',
    annotations: {
      title: 'BLACKICE Workspace Read',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      required: ['requestId', 'action'],
      properties: {
        requestId: {
          type: 'string',
          description: 'Caller-generated idempotency key (1-120 chars). Reuse with identical arguments to recover a lost response; use a new ID for a fresh read.',
          minLength: 1,
          maxLength: 120,
        },
        action: {
          type: 'string',
          enum: ['list', 'read', 'search', 'find'],
          description: 'Filesystem read mode: "list" enumerates directory entries; "read" returns file text and SHA-256 hash; "search" matches literal text inside path; "find" searches filenames.',
        },
        path: {
          type: 'string',
          description: 'File or folder path (absolute or relative to the working folder). Required for "read" and "search"; optional for "list" and "find".',
        },
        query: {
          type: 'string',
          description: 'Literal search string. Required for "search" (file content match) and "find" (filename/path match); omit for "list" and "read".',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'blackice_workspace_write',
    description:
      'Write a full UTF-8 file or apply an atomic text patch on the local BLACKICE Windows filesystem. Mutates files on disk (can overwrite existing content); always inspect the target with blackice_workspace_read first rather than guessing contents. Returns a durable jobId; poll blackice_get_job for the saved path, SHA-256 hash, and patch receipt.',
    annotations: {
      title: 'BLACKICE Workspace Write',
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      required: ['requestId', 'action', 'path'],
      properties: {
        requestId: {
          type: 'string',
          description: 'Caller-generated idempotency key (1-120 chars). Identical retries recover the saved write receipt without duplicating edits.',
          minLength: 1,
          maxLength: 120,
        },
        action: {
          type: 'string',
          enum: ['write', 'patch'],
          description: 'Write mode: "write" creates or replaces the entire file with text; "patch" applies an atomic targeted edit.',
        },
        path: {
          type: 'string',
          description: 'Target UTF-8 file path (absolute or relative to BLACKICE working folder). Parent directories must exist or be writable.',
        },
        text: {
          type: 'string',
          description: 'Complete UTF-8 replacement content for action "write". Omit when using "patch".',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'blackice_run_command',
    description:
      'Execute a shell command in BLACKICE configured Windows working folder with a bounded timeout and durable job receipt. Can mutate local files, git state, or processes using the local user account; prefer blackice_workspace_read or blackice_workspace_write for simple file I/O. Starts no LLM inference. Returns a durable jobId; poll blackice_get_job for stdout, stderr, exitCode, and timeout status.',
    annotations: {
      title: 'BLACKICE Run Command',
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      required: ['requestId', 'command'],
      properties: {
        requestId: {
          type: 'string',
          description: 'Caller-generated idempotency key (1-120 chars). Identical retries recover the saved job receipt rather than re-running the command.',
          minLength: 1,
          maxLength: 120,
        },
        command: {
          type: 'string',
          description: 'Shell command string executed in PowerShell/shell inside BLACKICE working folder (1-20000 chars).',
          minLength: 1,
          maxLength: 20000,
        },
        timeoutMs: {
          type: 'integer',
          minimum: 100,
          maximum: 120000,
          description: 'Maximum execution duration in milliseconds (100 to 120000). Commands exceeding this limit are terminated and marked timedOut.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'blackice_visual',
    description:
      'Create, preview, inspect, or edit interactive SVG artwork, diagrams, charts, and mockups inside BLACKICE Draw Studio. Actions "describe", "list", and "read" are read-only; "create" and "edit" save drawings in the workspace, and "preview" renders PNG previews. Use this instead of writing raw SVG files with blackice_workspace_write when creating visual assets for the user to inspect in Draw Studio. Returns a durable jobId; poll blackice_get_job for results.',
    annotations: {
      title: 'BLACKICE Draw Studio Visual',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      required: ['requestId', 'action'],
      properties: {
        requestId: {
          type: 'string',
          description: 'Caller-generated idempotency key (1-120 chars). Reuse with identical arguments to recover an uncertain create or edit receipt.',
          minLength: 1,
          maxLength: 120,
        },
        action: {
          type: 'string',
          enum: ['describe', 'list', 'read', 'create', 'edit', 'preview'],
          description: 'Draw Studio operation: "describe" returns the SVG authoring guide; "list"/"read" inspect saved drawings; "create"/"edit" save SVG revisions; "preview" renders PNG output.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'blackice_start_chat',
    description:
      'Start a new saved conversation inside the BLACKICE desktop agentic harness and run its configured model on the provided message. Consumes provider or local model tokens and creates a persistent chat session; use direct tools (blackice_browser_*, blackice_workspace_*, blackice_run_command) instead when you want deterministic execution without launching another LLM turn. Returns a run/job receipt; poll blackice_get_job for admission and progress.',
    annotations: {
      title: 'BLACKICE Start Chat',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      required: ['requestId', 'message'],
      properties: {
        requestId: {
          type: 'string',
          description: 'Caller-generated idempotency key (1-120 chars). Prevents starting duplicate model runs on retry.',
          minLength: 1,
          maxLength: 120,
        },
        message: {
          type: 'string',
          description: 'Initial user prompt sent verbatim to the new BLACKICE conversation (min 1 char).',
          minLength: 1,
        },
        model: {
          type: 'string',
          description: 'Optional model identifier formatted as "providerId::modelId" (for example "local_llamacpp::my-model"). Omit to use BLACKICE saved default model.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'blackice_get_job',
    description:
      'Retrieve the current status, settlement state, effects, errors, and output payload for an asynchronous BLACKICE direct tool job. Strictly read-only and idempotent; starts no work and mutates no state. Call this after any async blackice_* tool (browser, workspace, command, visual, chat) returns a jobId, and repeat while status is "queued", "running", or "cancelling" until settled is true.',
    annotations: {
      title: 'BLACKICE Get Job Receipt',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      required: ['jobId'],
      properties: {
        jobId: {
          type: 'string',
          description: 'Exact durable job identifier (format "direct_<64-hex-chars>") returned by a prior asynchronous blackice_* tool call.',
          pattern: '^direct_[a-f0-9]{64}$',
        },
      },
      additionalProperties: false,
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
