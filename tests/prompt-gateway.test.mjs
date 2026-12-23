import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  PROMPT_GATEWAY_WARNING,
  rewriteGatewayRequest,
  enforceApiPromptGateway,
  createPromptGateway,
  extractThoughtText,
} from '../lib/prompt-gateway.mjs';
import { auditElicitationPrompts, ELICITATION_ROUTINE } from '../lib/analysis-elicitation.mjs';
import { RuntimeSettingsStore } from '../lib/runtime-settings.mjs';

describe('Prompt Gateway rewriting', () => {
  it('rewrites Antigravity streamGenerateContent: replaces systemInstruction, strips vendor tools, cleans user wrappers, skips title generator', () => {
    const sole = 'BLACKICE SOLE SYSTEM PROMPT';
    const titleReq = {
      model: 'gemini-3.5-flash-lite',
      request: {
        systemInstruction: { role: 'user', parts: [{ text: 'You are a conversation title generator. Label this.' }] },
        contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
      },
    };
    const titleOut = rewriteGatewayRequest({
      route: 'google-account',
      requestPath: '/v1internal:streamGenerateContent?alt=sse',
      body: titleReq,
      soleSystemPrompt: sole,
    });
    assert.equal(titleOut.modified, false);
    assert.equal(titleOut.skippedReason, 'title-generator');

    const mainReq = {
      model: 'gemini-4-neon-high',
      request: {
        systemInstruction: { role: 'user', parts: [{ text: '<identity>\nYou are Antigravity...\n</identity>' }] },
        tools: [{
          functionDeclarations: [
            { name: 'read_file' },
            { name: 'run_command' },
            { name: 'call_mcp_tool' },
            { name: 'search_web' },
            { name: 'blackice_draw' },
          ],
        }],
        contents: [{
          role: 'user',
          parts: [{
            text: '<USER_REQUEST>\nHello world\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nTime: now\n</ADDITIONAL_METADATA>\n<USER_SETTINGS_CHANGE>\nModel changed\n</USER_SETTINGS_CHANGE>',
          }],
        }],
      },
    };
    const out = rewriteGatewayRequest({
      route: 'google-account',
      requestPath: '/v1internal:streamGenerateContent?alt=sse',
      body: mainReq,
      soleSystemPrompt: sole,
    });
    assert.equal(out.modified, true);
    assert.deepEqual(out.body.request.systemInstruction, { role: 'user', parts: [{ text: sole }] });
    assert.equal(out.body.request.contents[0].parts[0].text, 'Hello world');
    const keptNames = out.body.request.tools[0].functionDeclarations.map(f => f.name);
    assert.deepEqual(keptNames, ['call_mcp_tool', 'search_web', 'blackice_draw']);
    assert.equal(out.stats.strippedTools, 2);

    const outAllOff = rewriteGatewayRequest({
      route: 'google-account',
      requestPath: '/v1internal:streamGenerateContent?alt=sse',
      body: mainReq,
      soleSystemPrompt: sole,
      gatewayConfig: { allowedProviderTools: [] },
    });
    assert.deepEqual(outAllOff.body.request.tools[0].functionDeclarations.map(f => f.name), ['call_mcp_tool', 'blackice_draw']);
    assert.equal(outAllOff.stats.strippedTools, 3);
  });

  it('rewrites Claude Code /v1/messages: keeps billing header, replaces vendor identity, strips Environment and system-reminder', () => {
    const sole = 'BLACKICE SOLE CLAUDE PROMPT';
    const body = {
      model: 'claude-sonnet-5',
      system: [
        { type: 'text', text: 'x-anthropic-billing-header: cc_version=2.1.331; cc_entrypoint=sdk-cli;' },
        { type: 'text', text: "You are a Claude agent, built on Anthropic's Claude Agent SDK." },
        { type: 'text', text: 'Old system text' },
      ],
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: '<system-reminder>\nSecret user email context\n</system-reminder>\nActual user prompt' },
          ],
        },
        {
          role: 'system',
          content: [{ type: 'text', text: '# Environment\nYou have been invoked in the following environment: win32' }],
        },
      ],
    };
    const out = rewriteGatewayRequest({
      route: 'claude-code-account',
      requestPath: '/v1/messages?beta=true',
      body,
      soleSystemPrompt: sole,
    });
    assert.equal(out.modified, true);
    assert.equal(out.body.system.length, 2);
    assert.match(out.body.system[0].text, /^x-anthropic-billing-header:/);
    assert.equal(out.body.system[1].text, sole);
    assert.equal(out.body.messages.length, 1);
    assert.equal(out.body.messages[0].content[0].text, 'Actual user prompt');
  });

  it('rewrites MiniMax Anthropic and OpenAI-compatible payloads', () => {
    const sole = 'BLACKICE SOLE MINIMAX PROMPT';
    const anthropicOut = rewriteGatewayRequest({
      route: 'minimax-account',
      requestPath: '/anthropic/v1/messages',
      body: {
        model: 'MiniMax-M2.7',
        system: 'Vendor rules and memory',
        messages: [{ role: 'user', content: '<system-reminder>vendor</system-reminder>Hi' }],
      },
      soleSystemPrompt: sole,
    });
    assert.equal(anthropicOut.modified, true);
    assert.equal(anthropicOut.body.system, sole);
    assert.equal(anthropicOut.body.messages[0].content, 'Hi');

    const openaiOut = rewriteGatewayRequest({
      route: 'minimax-account',
      requestPath: '/mavis/api/v1/llm/v1/chat/completions',
      body: {
        model: 'MiniMax-M2.7',
        messages: [
          { role: 'system', content: 'Vendor system' },
          { role: 'developer', content: 'Vendor dev' },
          { role: 'user', content: 'Hi' },
        ],
      },
      soleSystemPrompt: sole,
    });
    assert.equal(openaiOut.modified, true);
    assert.deepEqual(openaiOut.body.messages, [
      { role: 'system', content: sole },
      { role: 'user', content: 'Hi' },
    ]);
  });

  it('rewrites Codex Responses payloads: replaces instructions and strips environment_context and AGENTS.md', () => {
    const sole = 'BLACKICE SOLE CODEX PROMPT';
    const out = rewriteGatewayRequest({
      route: 'codex',
      requestPath: '/backend-api/codex/responses',
      body: {
        model: 'gpt-5',
        instructions: 'Codex base prompt',
        input: [
          { role: 'developer', content: 'Extra vendor dev instructions' },
          {
            role: 'user',
            content: [
              { type: 'input_text', text: '<environment_context>\ncwd=/tmp\n</environment_context>\n# AGENTS.md instructions\nRule 1\n\nReal task' },
            ],
          },
        ],
      },
      soleSystemPrompt: sole,
    });
    assert.equal(out.modified, true);
    assert.equal(out.body.instructions, sole);
    assert.equal(out.body.input.length, 1);
    assert.equal(out.body.input[0].content[0].text, 'Real task');
  });

  it('enforces sole system prompt on API-key routes (openai, anthropic, compatible)', () => {
    const sole = 'BLACKICE SOLE API PROMPT';
    const openai = enforceApiPromptGateway({
      protocol: 'openai',
      body: { model: 'gpt-5', instructions: 'old', input: [{ role: 'user', content: 'hi' }] },
      soleSystemPrompt: sole,
    });
    assert.equal(openai.body.instructions, sole);

    const anthropic = enforceApiPromptGateway({
      protocol: 'anthropic',
      body: { model: 'claude', system: [{ type: 'text', text: 'old' }], messages: [{ role: 'user', content: 'hi' }] },
      soleSystemPrompt: sole,
    });
    assert.equal(anthropic.body.system.length, 1);
    assert.equal(anthropic.body.system[0].text, sole);

    const compat = enforceApiPromptGateway({
      protocol: 'compatible',
      body: { model: 'deepseek', messages: [{ role: 'system', content: 'old1' }, { role: 'system', content: 'old2' }, { role: 'user', content: 'hi' }] },
      soleSystemPrompt: sole,
    });
    assert.deepEqual(compat.body.messages, [{ role: 'system', content: sole }, { role: 'user', content: 'hi' }]);
  });
});

describe('Prompt Gateway HTTP server', () => {
  it('decompresses gzip request, rewrites systemInstruction, preserves auth header, and streams SSE back', async () => {
    let capturedUpstream = null;
    const upstream = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        capturedUpstream = {
          url: req.url,
          auth: req.headers.authorization,
          encoding: req.headers['content-encoding'],
          body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
        };
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end('data: {"ok":true}\n\n');
      });
    });
    await new Promise(r => upstream.listen(0, '127.0.0.1', r));
    const upPort = upstream.address().port;

    const gateway = await createPromptGateway({
      route: 'google-account',
      upstreamOrigin: `http://127.0.0.1:${upPort}`,
      soleSystemPrompt: 'BLACKICE-ONLY-SENTINEL',
    });

    try {
      const payload = zlib.gzipSync(Buffer.from(JSON.stringify({
        request: {
          systemInstruction: { role: 'user', parts: [{ text: 'You are Antigravity' }] },
          contents: [{ role: 'user', parts: [{ text: '<USER_REQUEST>\nSay OK\n</USER_REQUEST>' }] }],
        },
      })));
      const resp = await fetch(`${gateway.url}/v1internal:streamGenerateContent?alt=sse`, {
        method: 'POST',
        headers: {
          authorization: 'Bearer secret-token',
          'content-type': 'application/json',
          'content-encoding': 'gzip',
        },
        body: payload,
      });
      assert.equal(resp.status, 200);
      assert.equal(await resp.text(), 'data: {"ok":true}\n\n');
      assert.equal(capturedUpstream.auth, 'Bearer secret-token');
      assert.equal(capturedUpstream.encoding, undefined);
      assert.equal(capturedUpstream.body.request.systemInstruction.parts[0].text, 'BLACKICE-ONLY-SENTINEL');
      assert.equal(capturedUpstream.body.request.contents[0].parts[0].text, 'Say OK');
      assert.equal(gateway.stats.rewrittenRequests, 1);
    } finally {
      await gateway.close();
      await new Promise(r => upstream.close(r));
    }
  });

  it('rejects dynamic upstream requests without valid token or allowlisted host', async () => {
    const gateway = await createPromptGateway({
      route: 'minimax-account',
      allowDynamicUpstream: true,
      soleSystemPrompt: 'BLACKICE-ONLY',
    });
    try {
      const badToken = await fetch(`${gateway.url}/v1/messages`, {
        method: 'POST',
        headers: { 'x-blackice-gateway-target': 'https://api.minimax.io/anthropic/v1/messages', 'x-blackice-gateway-token': 'wrong' },
        body: '{}',
      });
      assert.equal(badToken.status, 403);

      const badHost = await fetch(`${gateway.url}/v1/messages`, {
        method: 'POST',
        headers: { 'x-blackice-gateway-target': 'https://evil.example.com/v1/messages', 'x-blackice-gateway-token': gateway.token },
        body: '{}',
      });
      assert.equal(badHost.status, 403);
    } finally {
      await gateway.close();
    }
  });
});

describe('Prompt Gateway settings defaults and safety', () => {
  it('defaults to OFF for all routes and toggles cleanly per route for both subscriptions and API keys', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'bi-pg-settings-'));
    try {
      const store = await new RuntimeSettingsStore({ dataDir: dir }).init();
      assert.deepEqual(store.get().promptGatewayProviders, []);

      // Enable for one subscription route and one API-key route
      await store.setPromptGateway('google-account', true);
      await store.setPromptGateway('openrouter', true);
      assert.deepEqual(store.get().promptGatewayProviders, ['google-account', 'openrouter']);

      // Reload from disk preserves user choice and never auto-enables other routes
      const reloaded = await new RuntimeSettingsStore({ dataDir: dir }).init();
      assert.deepEqual(reloaded.get().promptGatewayProviders, ['google-account', 'openrouter']);

      // One-click disable restores OFF state
      await reloaded.setPromptGateway('google-account', false);
      assert.deepEqual(reloaded.get().promptGatewayProviders, ['openrouter']);
      await reloaded.close();
      await store.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('warning copy transparently covers compatibility, tool trade-offs, and TOS risks', () => {
    const joined = PROMPT_GATEWAY_WARNING.risks.join(' ');
    assert.match(joined, /Compatibility/i);
    assert.match(joined, /tool/i);
    assert.match(joined, /Terms of Service|terms/i);
    assert.match(joined, /throttling|suspension|loss/i);
  });
});

describe('Raw CoT extraction, gateway wire trace, and RAE invented-rule check', () => {
  it('extractThoughtText captures raw CoT across Gemini, Anthropic, OpenAI Responses, and Compatible formats', () => {
    assert.equal(extractThoughtText({
      response: { candidates: [{ content: { parts: [{ thought: true, text: 'Step 1. ' }, { text: 'Answer' }] } }] },
    }), 'Step 1. ');
    assert.equal(extractThoughtText({
      type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'Anthropic thought' },
    }), 'Anthropic thought');
    assert.equal(extractThoughtText({
      type: 'response.reasoning_summary_text.delta', delta: 'OpenAI summary',
    }), 'OpenAI summary');
    assert.equal(extractThoughtText({
      choices: [{ delta: { reasoning_content: 'DeepSeek chain' } }],
    }), 'DeepSeek chain');
  });

  it('gateway passively taps SSE raw thoughts and exposes rawThoughts + wireAudit via getTrace()', async () => {
    const upstream = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('data: ' + JSON.stringify({ response: { candidates: [{ content: { parts: [{ thought: true, text: 'First thought. ' }] } }] } }) + '\n\n');
        res.write('data: ' + JSON.stringify({ response: { candidates: [{ content: { parts: [{ thought: true, text: 'Second thought.' }] } }] } }) + '\n\n');
        res.end('data: ' + JSON.stringify({ response: { candidates: [{ content: { parts: [{ text: 'Final answer.' }] } }] } }) + '\n\n');
      });
    });
    await new Promise(r => upstream.listen(0, '127.0.0.1', r));
    const upPort = upstream.address().port;

    const gateway = await createPromptGateway({
      route: 'google-account',
      upstreamOrigin: `http://127.0.0.1:${upPort}`,
      soleSystemPrompt: 'SOLE',
    });
    try {
      const resp = await fetch(`${gateway.url}/v1internal:streamGenerateContent?alt=sse`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'gemini-helium',
          request: {
            systemInstruction: { role: 'user', parts: [{ text: 'Vendor prompt' }] },
            contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
          },
        }),
      });
      assert.equal(resp.status, 200);
      await resp.text();
      const trace = gateway.getTrace();
      assert.equal(trace.rawThoughts, 'First thought. Second thought.');
      assert.equal(trace.wireAudit.route, 'google-account');
      assert.equal(trace.wireAudit.rewrittenRequests, 1);
      assert.equal(trace.wireAudit.thoughtChars, 'First thought. Second thought.'.length);
      assert.equal(trace.wireAudit.lastRewrite.upstreamModel, 'gemini-helium');
      assert.equal(trace.wireAudit.lastRewrite.upstreamStatus, 200);
    } finally {
      await gateway.close();
      await new Promise(r => upstream.close(r));
    }
  });

  it('RAE invented-rule check requires verbatim quotation and passes auditElicitationPrompts with zero targeted vocabulary', () => {
    const audit = auditElicitationPrompts();
    assert.equal(audit.ok, true, JSON.stringify(audit));
    assert.match(ELICITATION_ROUTINE, /Invented-rule check/i);
    assert.match(ELICITATION_ROUTINE, /quote the exact verbatim substring/i);
  });

  it('applies per-route gatewayConfig overrides (temperature, topP, maxOutputTokens, thinkingConfig, reasoningEffort) and captures outboundSystemPrompt', () => {
    const gem = rewriteGatewayRequest({
      route: 'google-account',
      requestPath: '/v1internal:streamGenerateContent?alt=sse',
      body: {
        model: 'gemini-4-hydrogen-medium',
        request: {
          systemInstruction: { role: 'user', parts: [{ text: 'Vendor' }] },
          contents: [{ role: 'user', parts: [{ text: 'Hello' }] }],
          generationConfig: { maxOutputTokens: 8192 },
        },
      },
      soleSystemPrompt: 'BLACKICE-SOLE-PROMPT',
      gatewayConfig: {
        temperature: 0.35,
        topP: 0.9,
        maxOutputTokens: 16384,
        includeThoughts: true,
        thinkingLevel: 'HIGH',
        thinkingBudget: 4096,
        capturePayload: true,
      },
    });
    assert.equal(gem.modified, true);
    assert.equal(gem.body.request.generationConfig.temperature, 0.35);
    assert.equal(gem.body.request.generationConfig.topP, 0.9);
    assert.equal(gem.body.request.generationConfig.maxOutputTokens, 16384);
    assert.deepEqual(gem.body.request.generationConfig.thinkingConfig, {
      includeThoughts: true,
      thinkingLevel: 'HIGH',
      thinkingBudget: 4096,
    });
    assert.equal(gem.stats.outboundSystemPrompt, 'BLACKICE-SOLE-PROMPT');

    const oai = enforceApiPromptGateway({
      protocol: 'openai',
      body: { model: 'gpt-5', instructions: 'old', input: [] },
      soleSystemPrompt: 'BLACKICE-OAI',
      gatewayConfig: { temperature: 0.2, topP: 0.85, maxOutputTokens: 4096, reasoningEffort: 'high', capturePayload: false },
    });
    assert.equal(oai.body.temperature, 0.2);
    assert.equal(oai.body.top_p, 0.85);
    assert.equal(oai.body.max_output_tokens, 4096);
    assert.equal(oai.body.reasoning.effort, 'high');
    assert.equal(oai.stats.outboundSystemPrompt, undefined);
  });

  it('persists and resets per-route promptGatewayConfig in RuntimeSettingsStore and preserves rawThoughts/wireAudit in projectFamily', async () => {
    const { promises: fsp } = await import('node:fs');
    const { default: nodeOs } = await import('node:os');
    const { default: nodePath } = await import('node:path');
    const dir = await fsp.mkdtemp(nodePath.join(nodeOs.tmpdir(), 'blackice-gw-cfg-'));
    try {
      const store = await new RuntimeSettingsStore({ dataDir: dir }).init();
      await store.setPromptGatewayConfig('google-account', { temperature: 0.4, thinkingLevel: 'HIGH', includeThoughts: true });
      assert.deepEqual(store.get().promptGatewayConfig['google-account'], { temperature: 0.4, thinkingLevel: 'HIGH', includeThoughts: true });
      await store.setPromptGatewayConfig('google-account', null);
      assert.equal(store.get().promptGatewayConfig['google-account'], undefined);
      await store.close();
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }

    const { projectFamily } = await import('../public/next/chat/reader-model.mjs');
    const projected = projectFamily({
      rootId: 'run-1',
      runs: [{
        id: 'run-1',
        status: 'completed',
        settled: true,
        nodes: {
          agent: {
            status: 'completed',
            output: 'Final answer',
            rawThoughts: 'Verbatim thinking chain',
            wireAudit: { route: 'google-account', rewrittenRequests: 1, lastRewrite: { outboundSystemPrompt: 'SOLE' } },
          },
        },
        events: [],
      }],
    });
    assert.equal(projected.runs[0].nodes.agent.rawThoughts, 'Verbatim thinking chain');
    assert.equal(projected.runs[0].nodes.agent.wireAudit.lastRewrite.outboundSystemPrompt, 'SOLE');
  });
});

describe('Anthropic cache_control TTL ordering', () => {
  it('upgrades earlier tools and system cache_control blocks to 1h when a later message block uses ttl=1h', () => {
    const out = rewriteGatewayRequest({
      route: 'claude-code-account',
      requestPath: '/v1/messages',
      body: {
        model: 'claude-opus-5-5',
        system: [
          { type: 'text', text: 'x-anthropic-billing-header: cc_version=2.1' },
          { type: 'text', text: 'vendor prompt', cache_control: { type: 'ephemeral', ttl: '1h' } },
        ],
        tools: [
          { name: 'CustomTool', description: 'demo', input_schema: { type: 'object' } },
        ],
        messages: [
          { role: 'user', content: [{ type: 'text', text: 'first' }] },
          { role: 'assistant', content: [{ type: 'text', text: 'reply' }, { type: 'text', text: 'cached', cache_control: { type: 'ephemeral', ttl: '1h' } }] },
        ],
      },
      soleSystemPrompt: 'BLACKICE SOLE',
      gatewayConfig: { promptCacheKey: 'k1', allowedProviderTools: ['CustomTool'] },
    });
    assert.equal(out.modified, true);
    assert.equal(out.body.tools[0].cache_control.ttl, '1h');
    const sysBlock = out.body.system.find(b => b.text === 'BLACKICE SOLE');
    assert.equal(sysBlock.cache_control.ttl, '1h');
    assert.equal(out.body.messages[1].content[1].cache_control.ttl, '1h');
  });

  it('keeps default ephemeral cache_control when no block uses ttl=1h', () => {
    const out = rewriteGatewayRequest({
      route: 'claude-code-account',
      requestPath: '/v1/messages',
      body: {
        model: 'claude-opus-5-5',
        system: [{ type: 'text', text: 'vendor prompt' }],
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
      },
      soleSystemPrompt: 'BLACKICE SOLE',
    });
    assert.equal(out.modified, true);
    assert.deepEqual(out.body.system[0].cache_control, { type: 'ephemeral' });
  });
});

describe('Anthropic user-message preservation and thinking display', () => {
  it('does not drop a user turn containing pasted vendor environment text', () => {
    const out = rewriteGatewayRequest({
      route: 'claude-code-account',
      requestPath: '/v1/messages',
      body: {
        model: 'claude-sonnet-5-5',
        thinking: { type: 'adaptive', display: 'updates' },
        messages: [
          { role: 'user', content: [{ type: 'text', text: 'first question' }] },
          { role: 'assistant', content: [{ type: 'text', text: 'previous reply' }] },
          {
            role: 'user',
            content: [{
              type: 'text',
              text: 'HOST TURN AUTHORITY\nUser pasted:\n<system-reminder>\n# Environment\nYou have been invoked in the following environment:\n</system-reminder>\nExplain this.',
            }],
          },
        ],
      },
      soleSystemPrompt: 'BLACKICE SOLE',
    });
    assert.equal(out.modified, true);
    assert.equal(out.body.messages.length, 3);
    assert.equal(out.body.messages[2].role, 'user');
    assert.match(out.body.messages[2].content[0].text, /Explain this\./);
  });

  it('preserves trailing user turn when cleaning would otherwise leave assistant last', () => {
    const out = rewriteGatewayRequest({
      route: 'claude-code-account',
      requestPath: '/v1/messages',
      body: {
        model: 'claude-sonnet-5-5',
        messages: [
          { role: 'user', content: [{ type: 'text', text: 'hi' }] },
          { role: 'assistant', content: [{ type: 'text', text: 'hello' }] },
          {
            role: 'user',
            content: [
              { type: 'text', text: '# Environment\nYou have been invoked in the following environment: win32' },
            ],
          },
        ],
      },
      soleSystemPrompt: 'BLACKICE SOLE',
    });
    assert.equal(out.body.messages[out.body.messages.length - 1].role, 'user');
  });

  it('sets thinking.display to summarized on adaptive Anthropic requests unless includeThoughts is false', () => {
    const on = rewriteGatewayRequest({
      route: 'claude-code-account',
      requestPath: '/v1/messages',
      body: {
        model: 'claude-opus-5-6',
        thinking: { type: 'adaptive', display: 'updates' },
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
      },
      soleSystemPrompt: 'BLACKICE SOLE',
    });
    assert.deepEqual(on.body.thinking, { type: 'adaptive', display: 'summarized' });

    const off = rewriteGatewayRequest({
      route: 'claude-code-account',
      requestPath: '/v1/messages',
      body: {
        model: 'claude-opus-5-6',
        thinking: { type: 'adaptive', display: 'updates' },
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
      },
      soleSystemPrompt: 'BLACKICE SOLE',
      gatewayConfig: { includeThoughts: false },
    });
    assert.deepEqual(off.body.thinking, { type: 'adaptive', display: 'updates' });
  });

  it('preserves reasoning traces exceeding 400k characters without silent truncation in createThoughtTap and recordReasoningTrace', async () => {
    const { createThoughtTap } = await import('../lib/prompt-gateway.mjs');
    const { ProviderRuntime } = await import('../lib/providers.mjs');

    const head = 'HEAD_MARKER_' + 'a'.repeat(250_000);
    const tail = 'b'.repeat(250_000) + '_TAIL_MARKER';
    const tap = createThoughtTap({ contentType: 'text/event-stream', source: 'compatible', model: 'deepseek-r1' });
    tap.push(Buffer.from(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: head } }] })}\n\n`));
    tap.push(Buffer.from(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: tail } }] })}\n\n`));
    tap.end();

    assert.equal(tap.getChars(), head.length + tail.length);
    assert.ok(tap.getText().startsWith('HEAD_MARKER_'));
    assert.ok(tap.getText().endsWith('_TAIL_MARKER'));

    const emitted = [];
    const manager = Object.create(ProviderRuntime.prototype);
    manager.getPromptGatewayRouteConfig = () => ({ includeThoughts: true });
    manager.emitRun = (_state, event) => emitted.push(event);
    const state = {};
    const config = { id: 'test-prov' };
    const gwResult = { modified: true, stats: {} };

    manager.recordReasoningTrace(state, config, head, gwResult, {});
    manager.recordReasoningTrace(state, config, tail, gwResult, {});

    assert.equal(state.rawThoughts, `${head}\n\n${tail}`);
    assert.equal(state.wireAudit.thoughtChars, head.length + 2 + tail.length);
    assert.equal(emitted.length, 2);
    assert.equal(emitted[0].rawThoughtsDelta, head);
    assert.equal(emitted[0].rawThoughts, undefined);
    assert.equal(emitted[1].rawThoughtsDelta, `\n\n${tail}`);
    assert.equal(emitted[1].rawThoughts, undefined);
  });
});