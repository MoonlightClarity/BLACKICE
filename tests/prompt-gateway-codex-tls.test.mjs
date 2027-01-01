import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { createPromptGateway, getLoopbackGatewayTls, computeWireBreakdown } from '../lib/prompt-gateway.mjs';
import { CodexRuntime } from '../lib/codex.mjs';

test('getLoopbackGatewayTls generates a valid CA + loopback leaf chain and preserves root CAs', () => {
  const bundle = getLoopbackGatewayTls();
  assert.match(bundle.key, /BEGIN PRIVATE KEY/);
  assert.match(bundle.cert, /BEGIN CERTIFICATE/);
  assert.match(bundle.caCertPem, /BEGIN CERTIFICATE/);
  assert.equal(fs.existsSync(bundle.caBundlePath), true);
  const pemText = fs.readFileSync(bundle.caBundlePath, 'utf8');
  assert.ok(pemText.includes(bundle.caCertPem.trim()), 'CA bundle must include the ephemeral loopback CA');
  assert.ok(pemText.split('BEGIN CERTIFICATE').length > 2, 'CA bundle must preserve system root certificates');
});

test('createPromptGateway serves HTTPS when tls is supplied and preserves /backend-api paths', async () => {
  const seen = [];
  const upstream = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, body: Buffer.concat(chunks).toString('utf8') });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise(r => upstream.listen(0, '127.0.0.1', r));
  const upstreamOrigin = `http://127.0.0.1:${upstream.address().port}/backend-api`;
  const tlsInfo = getLoopbackGatewayTls();
  const gateway = await createPromptGateway({
    route: 'codex',
    upstreamOrigin,
    tls: { key: tlsInfo.key, cert: tlsInfo.cert },
    soleSystemPrompt: 'BLACKICE sole system prompt',
  });
  try {
    assert.match(gateway.url, /^https:\/\/127\.0\.0\.1:\d+$/);
    const getStatus = await new Promise((resolve, reject) => {
      const req = https.request(`${gateway.url}/backend-api/wham/accounts/check`, { method: 'GET', ca: tlsInfo.caCertPem }, res => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', reject);
      req.end();
    });
    assert.equal(getStatus, 200);
    assert.equal(seen[0].url, '/backend-api/wham/accounts/check');

    const postStatus = await new Promise((resolve, reject) => {
      const payload = JSON.stringify({ model: 'gpt-6-luna', instructions: 'vendor prompt', input: [{ role: 'user', content: 'hi' }] });
      const req = https.request(`${gateway.url}/backend-api/codex/responses`, {
        method: 'POST',
        ca: tlsInfo.caCertPem,
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) },
      }, res => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', reject);
      req.end(payload);
    });
    assert.equal(postStatus, 200);
    assert.equal(seen[1].url, '/backend-api/codex/responses');
    assert.equal(JSON.parse(seen[1].body).instructions, 'BLACKICE sole system prompt');
  } finally {
    await gateway.close();
    upstream.close();
  }
});

test('CodexRuntime configures CODEX_CA_CERTIFICATE with the loopback gateway CA bundle', () => {
  const rt = new CodexRuntime({ isolatedHistory: true, nativeModelMetadata: false });
  assert.ok(rt.loopbackGatewayTls?.caBundlePath);
  assert.equal(rt.codexEnv.CODEX_CA_CERTIFICATE, rt.loopbackGatewayTls.caBundlePath);
  assert.equal(fs.existsSync(rt.codexEnv.CODEX_CA_CERTIFICATE), true);
});

test('Codex Prompt Gateway preserves additional_tools code-mode host tools while stripping vendor tools and developer prose', async () => {
  let received = null;
  const upstream = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      received = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise(r => upstream.listen(0, '127.0.0.1', r));
  const gateway = await createPromptGateway({
    route: 'codex',
    upstreamOrigin: `http://127.0.0.1:${upstream.address().port}/backend-api`,
    soleSystemPrompt: 'BLACKICE sole system prompt',
  });
  try {
    const payload = JSON.stringify({
      model: 'gpt-6-luna',
      input: [
        {
          type: 'additional_tools',
          id: 'at_1',
          role: 'developer',
          tools: [
            {
              type: 'namespace',
              name: 'functions',
              description: '',
              tools: [
                { type: 'custom', name: 'exec', description: 'Run JS with tools.relay_browser and tools.relay_workspace' },
                { type: 'function', name: 'wait', description: 'Wait for exec cell' },
                { type: 'function', name: 'request_user_input_async', description: 'Vendor prompt' },
              ],
            },
            {
              type: 'namespace',
              name: 'collaboration',
              description: '',
              tools: [
                { type: 'function', name: 'spawn_agent', description: 'Vendor subagent' },
              ],
            },
          ],
        },
        {
          type: 'message',
          id: 'msg_dev',
          role: 'developer',
          content: [{ type: 'input_text', text: 'You are Codex, an agent based on GPT-6.' }],
        },
        {
          type: 'message',
          id: 'msg_user',
          role: 'user',
          content: [{ type: 'input_text', text: 'apply to jobs' }],
        },
      ],
    });
    const status = await new Promise((resolve, reject) => {
      const req = http.request(`${gateway.url}/backend-api/codex/responses`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) },
      }, res => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', reject);
      req.end(payload);
    });
    assert.equal(status, 200);
    assert.equal(received.instructions, 'BLACKICE sole system prompt');
    assert.equal(received.input.length, 2, 'keeps additional_tools + user message, strips developer prose');
    const at = received.input[0];
    assert.equal(at.type, 'additional_tools');
    assert.equal(at.tools.length, 1, 'drops empty collaboration namespace');
    assert.equal(at.tools[0].name, 'functions');
    assert.deepEqual(at.tools[0].tools.map(t => t.name), ['exec', 'wait']);
    const lr = gateway.getTrace().wireAudit.lastRewrite;
    assert.equal(lr.strippedTools, 2);
    assert.deepEqual(lr.keptTools, ['exec', 'wait']);
    const breakdown = computeWireBreakdown('openai', received);
    assert.equal(breakdown.toolCount, 2);
    assert.ok(breakdown.toolsTokens > 0);
  } finally {
    await gateway.close();
    upstream.close();
  }
});
