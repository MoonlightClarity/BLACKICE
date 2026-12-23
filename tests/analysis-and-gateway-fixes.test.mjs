import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AnalysisStore, analysisChecks, ROLES, LIKELIHOOD } from '../lib/analysis-store.mjs';
import { ANALYSIS_ACTIVE_DIRECTIVE, createAnalysisToolHandler } from '../lib/analysis-tool.mjs';
import { ProviderRuntime } from '../lib/providers.mjs';
import { ProviderStore } from '../lib/provider-store.mjs';

async function tempDir(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'blackice-fixes-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('Intelligence report schema supports brief, ICD-203 likelihood, IC roles, inline add facets, and Admiralty source ratings', async t => {
  const store = new AnalysisStore({ dataDir: await tempDir(t) });
  const tool = createAnalysisToolHandler({ store, taskId: 'chat-intel-1' });
  const run = async args => {
    const res = await tool({ arguments: JSON.stringify(args) });
    assert.equal(res.success, true, res.contentItems?.[0]?.text);
    return JSON.parse(res.contentItems[0].text);
  };

  assert.ok(ROLES.includes('key-judgment'));
  assert.ok(ROLES.includes('indicator'));
  assert.ok(ROLES.includes('collection-gap'));
  assert.ok(LIKELIHOOD.includes('very-likely'));
  assert.match(ANALYSIS_ACTIVE_DIRECTIVE, /Analytical Depth Ontology/);
  assert.match(ANALYSIS_ACTIVE_DIRECTIVE, />=2 complementary completed SAT methods/);

  await run({ action: 'create', title: 'Energy Policy Assessment' });
  await run({
    action: 'brief',
    kiq: 'Which US energy policy yields superior 10-year outcomes?',
    bluf: 'Policy A accelerates decarbonization at higher fiscal cost; Policy B minimizes near-term fiscal outlays.',
    overallConfidence: 'medium',
    overallLikelihood: 'likely',
    caveats: 'Sensitive to LNG export elasticity and IRA tax credit uptake.',
  });
  await run({
    action: 'add',
    items: [
      { title: 'Key Judgment 1', note: 'Substantive judgment note.', role: 'key-judgment', confidence: 'high', likelihood: 'very-likely', tags: ['fiscal'] },
      { title: 'Hypothesis A', note: 'Clean-tech scale dominates.', role: 'hypothesis', confidence: 'medium', likelihood: 'likely' },
    ],
  });
  const src = await run({ action: 'add_source', title: 'EIA Crude Production Report', text: 'US crude oil production reached 13.2M bbl/d.' });
  await run({ action: 'source_rate', source: src.source, reliability: 'A', credibility: '1', provenance: 'Primary federal statistical agency.' });

  const opened = await run({ action: 'open' });
  assert.equal(opened.brief.kiq, 'Which US energy policy yields superior 10-year outcomes?');
  assert.equal(opened.brief.overallConfidence, 'medium');
  assert.equal(opened.brief.overallLikelihood, 'likely');
  assert.equal(opened.outline[0].role, 'key-judgment');
  assert.equal(opened.outline[0].likelihood, 'very-likely');
  assert.equal(opened.sources[0].reliability, 'A');
  assert.equal(opened.sources[0].credibility, '1');
});

test('analysisChecks catches shallow single-method, flat, unfaceted, and unanswered-step workspaces', () => {
  const shallow = {
    id: 'test-shallow',
    title: 'Trump vs. Biden: Energy & Climate Policy',
    outline: [
      { id: '1', title: 'Item 1', note: '', children: [] },
      { id: '2', title: 'Item 2', note: '', children: [] },
      { id: '3', title: 'Item 3', note: '', children: [] },
      { id: '4', title: 'Item 4', note: '', children: [] },
      { id: '5', title: 'Item 5', note: '', children: [] },
      { id: '6', title: 'Item 6', note: '', children: [] },
    ],
    methods: [
      {
        id: 'm1',
        name: 'Stress-test verdict',
        about: '6',
        steps: [
          { title: 'Step 1', instructions: '', response: '' },
          { title: 'Step 2', instructions: '', response: '' },
        ],
      },
    ],
    sources: [],
    links: [],
  };
  const checks = analysisChecks(shallow);
  assert.ok(checks.some(c => /0 of 2 step\(s\) answered/.test(c.message)));
  assert.ok(checks.some(c => /Only 1 Structured Analytic Technique/.test(c.message)));
  assert.ok(checks.some(c => /no intelligence role/.test(c.message)));
  assert.ok(checks.some(c => /Outline is flat/.test(c.message)));
});

test('Compatible provider (OpenScale/DeepSeek): Prompt Gateway OFF emits zero reasoning.trace, and reasoning-only empty reply triggers automatic recovery', async t => {
  const dir = await tempDir(t);
  let callCount = 0;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      callCount += 1;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (callCount === 1) {
        // Simulate DeepSeek putting everything into reasoning_content and returning empty content.
        res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { reasoning_content: 'Thinking deeply about the user request...' } }] }) + '\n\n');
        res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\n');
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      // Second call after BLACKICE's automatic recovery prompt returns a real visible reply.
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      assert.ok(body.messages.some(m => m.role === 'user' && String(m.content).includes('internal reasoning (chain of thought)')));
      res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: 'Here is the visible reply from DeepSeek.' } }] }) + '\n\n');
      res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;

  const store = new ProviderStore({ dataDir: dir });
  await store.init();
  await store.save({
    id: 'openscale_test',
    name: 'OpenScale Test',
    type: 'compatible',
    baseUrl: `http://127.0.0.1:${port}/v1`,
    apiKey: 'test-key',
    enabled: true,
    models: [{ id: 'deepseek/deepseek-v4.1-flash', displayName: 'DeepSeek Flash', supportsTools: true }],
  });

  const runtime = new ProviderRuntime({
    codex: { status: () => ({ connected: false, models: [] }) },
    store,
    dataDir: dir,
    fetch: globalThis.fetch,
    getPromptGatewayEnabled: () => false, // Prompt Gateway explicitly OFF for OpenScale
    getPromptGatewayConfig: () => null,
  });

  const events = [];
  const result = await runtime.runAgent({
    model: 'openscale_test::deepseek/deepseek-v4.1-flash',
    prompt: 'Say hello',
    cwd: dir,
    onEvent: ev => events.push(ev),
  });

  assert.equal(callCount, 2, 'Should automatically recover when DeepSeek puts everything into reasoning_content');
  assert.equal(result.output, 'Here is the visible reply from DeepSeek.');
  assert.equal(events.some(e => e.type === 'reasoning.trace'), false, 'Prompt Gateway OFF must NEVER emit reasoning.trace');
});

test('Compatible provider (OpenScale/DeepSeek): recovers from unclosed <think> and reasoning_details with Gateway OFF, passes reasoning excerpt + low effort, and refuses silent empty after failed recovery', async t => {
  const dir = await tempDir(t);
  let callCount = 0;
  const seenBodies = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      callCount += 1;
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      seenBodies.push(body);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (callCount === 1) {
        // Unclosed <think> inside content + finish_reason length (token exhaustion in CoT)
        res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: '<think>Long internal chain of thought reaching the conclusion: answer is 42.' } }] }) + '\n\n');
        res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'length' }] }) + '\n\n');
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      if (callCount === 2) {
        // Recovery succeeds with visible content
        res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: 'The final answer is 42.' } }] }) + '\n\n');
        res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\n');
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      // Persistent reasoning-only on calls 3 & 4 (for second run)
      res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { reasoning_details: [{ text: 'Still only thinking...' }] } }] }) + '\n\n');
      res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;

  const store = new ProviderStore({ dataDir: dir });
  await store.init();
  await store.save({
    id: 'openscale_edge',
    name: 'OpenScale Edge',
    type: 'compatible',
    baseUrl: `http://127.0.0.1:${port}/v1`,
    apiKey: 'test-key',
    enabled: true,
    models: [{ id: 'deepseek/deepseek-v4.1-flash', displayName: 'DeepSeek Flash', supportsTools: true }],
  });

  const runtime = new ProviderRuntime({
    codex: { status: () => ({ connected: false, models: [] }) },
    store,
    dataDir: dir,
    fetch: globalThis.fetch,
    getPromptGatewayEnabled: () => false,
    getPromptGatewayConfig: () => null,
  });

  const events1 = [];
  const res1 = await runtime.runAgent({
    model: 'openscale_edge::deepseek/deepseek-v4.1-flash',
    prompt: 'What is the answer?',
    cwd: dir,
    effort: 'high',
    onEvent: ev => events1.push(ev),
  });
  assert.equal(callCount, 2, 'Should recover from unclosed <think> length-stopped CoT');
  assert.equal(res1.output, 'The final answer is 42.');
  assert.equal(events1.some(e => e.type === 'reasoning.trace'), false);
  const recoveryMsg = seenBodies[1].messages.find(m => m.role === 'user' && String(m.content).includes('answer is 42'));
  assert.ok(recoveryMsg, 'Recovery prompt should include bounded excerpt of prior reasoning');
  assert.equal(seenBodies[1].reasoning_effort, 'low', 'Recovery turn should lower reasoning_effort');

  await assert.rejects(
    () => runtime.runAgent({
      model: 'openscale_edge::deepseek/deepseek-v4.1-flash',
      prompt: 'Second test',
      cwd: dir,
    }),
    err => err.code === 'PROVIDER_EMPTY_RESPONSE',
    'Persistent reasoning-only after recovery must fail explicitly rather than returning blank output'
  );
});

test('Analysis depth ontology calibrates observed vs target depth (triage -> structured -> icd203 -> adversarial) and adapts checks', async t => {
  const { assessAnalysisDepth, ANALYSIS_DEPTH_ONTOLOGY } = await import('../lib/analysis-store.mjs');
  assert.deepEqual(Object.keys(ANALYSIS_DEPTH_ONTOLOGY), ['triage', 'structured', 'icd203', 'adversarial']);

  const dir = await tempDir(t);
  const store = new AnalysisStore({ dataDir: dir });
  const created = await store.create('Depth Calibration Test');

  // L1 Triage workspace: brief + 3 faceted items + 1 key-judgment
  await store.apply(created.id, { op: 'brief', depth: 'triage', kiq: 'Should we adopt X?', bluf: 'Yes for phase 1.', overallConfidence: 'medium' });
  await store.apply(created.id, { op: 'add', items: [
    { title: 'KJ1: Phase 1 adoption is viable', role: 'key-judgment', confidence: 'medium', note: 'Supported by pilot metrics.' },
    { title: 'Pilot latency dropped 30%', role: 'evidence', note: 'Measured across 2 weeks.' },
    { title: 'Open question on cost at scale', role: 'question', note: 'Needs Q2 billing data.' },
  ] });

  const v1 = await store.get(created.id);
  assert.equal(v1.calibration.targetDepth, 'triage');
  assert.equal(v1.calibration.observedDepth, 'triage');
  assert.equal(v1.calibration.met, true);
  assert.equal(v1.calibration.gaps.length, 0);

  // Raising targetDepth to adversarial exposes concrete observable gaps and L4 checks
  await store.apply(created.id, { op: 'brief', depth: 'adversarial' });
  const v4 = await store.get(created.id);
  assert.equal(v4.calibration.targetDepth, 'adversarial');
  assert.equal(v4.calibration.observedDepth, 'triage');
  assert.equal(v4.calibration.met, false);
  assert.ok(v4.calibration.gaps.some(g => g.criterion === 'methods_l4'));
  assert.ok(v4.calibration.gaps.some(g => g.criterion === 'checkpoint_l4'));
  assert.ok(v4.checks.some(c => /Adversarial depth \(L4\)/.test(c.message)));
});

test('Prompt Gateway computes read-only wire token attribution and supports opt-in model-aware param sanitization', async t => {
  const { enforceApiPromptGateway, computeWireBreakdown } = await import('../lib/prompt-gateway.mjs');
  const { RuntimeSettingsStore } = await import('../lib/runtime-settings.mjs');

  const baseBody = {
    model: 'o3-mini',
    temperature: 0.7,
    top_p: 0.9,
    tools: [{ type: 'function', function: { name: 'read_file', description: 'Read a file from disk', parameters: { type: 'object', properties: { path: { type: 'string' } } } } }],
    messages: [
      { role: 'system', content: 'Old system prompt' },
      { role: 'user', content: 'Earlier question' },
      { role: 'assistant', content: 'Earlier answer' },
      { role: 'user', content: 'Current user turn' },
    ],
  };

  // Default (sanitizeParams OFF): preserves user sampling params untouched, still reports read-only breakdown
  const offRes = enforceApiPromptGateway({ protocol: 'compatible', body: baseBody, soleSystemPrompt: 'BLACKICE sole prompt', gatewayConfig: {} });
  assert.equal(offRes.body.temperature, 0.7);
  assert.equal(offRes.body.top_p, 0.9);
  assert.equal(offRes.stats.sanitizedParams, undefined);
  assert.ok(offRes.stats.breakdown.systemTokens > 0);
  assert.ok(offRes.stats.breakdown.toolsTokens > 0);
  assert.ok(offRes.stats.breakdown.historyTokens > 0);
  assert.ok(offRes.stats.breakdown.userTokens > 0);
  assert.equal(offRes.stats.breakdown.toolCount, 1);

  // Opt-in sanitizeParams ON: strips temperature & top_p on o3-mini and records sanitizedParams
  const onRes = enforceApiPromptGateway({ protocol: 'compatible', body: baseBody, soleSystemPrompt: 'BLACKICE sole prompt', gatewayConfig: { sanitizeParams: true } });
  assert.equal(onRes.body.temperature, undefined);
  assert.equal(onRes.body.top_p, undefined);
  assert.deepEqual(onRes.stats.sanitizedParams, ['temperature', 'top_p']);

  // Anthropic conflict sanitization (thinking enabled + temperature + top_p)
  const anthRes = enforceApiPromptGateway({
    protocol: 'anthropic',
    body: { model: 'claude-sonnet-4-6', messages: [{ role: 'user', content: 'Hi' }] },
    soleSystemPrompt: 'BLACKICE sole prompt',
    gatewayConfig: { temperature: 0.5, topP: 0.9, thinkingBudget: 4000, sanitizeParams: true },
  });
  assert.equal(anthRes.body.temperature, undefined);
  assert.equal(anthRes.body.top_p, 0.9);
  assert.deepEqual(anthRes.stats.sanitizedParams, ['temperature']);
  assert.ok(computeWireBreakdown('anthropic', anthRes.body).totalEstimatedTokens > 0);

  // RuntimeSettingsStore persists sanitizeParams cleanly
  const dir = await tempDir(t);
  const rs = new RuntimeSettingsStore({ dataDir: dir });
  await rs.init();
  const saved = await rs.setPromptGatewayConfig('api_cf27ae90ebd8', { topP: 0.05, sanitizeParams: true });
  assert.equal(saved.promptGatewayConfig.api_cf27ae90ebd8.sanitizeParams, true);

  // Full power-user wire controls across compatible, anthropic, and RuntimeSettingsStore
  const powerCfg = {
    temperature: 0.2,
    topP: 0.9,
    topK: 40,
    minP: 0.05,
    frequencyPenalty: 0.2,
    presencePenalty: 0.1,
    repetitionPenalty: 1.05,
    seed: 1337,
    maxOutputTokens: 4096,
    stopSequences: ['END', '</answer>'],
    assistantPrefill: '{"verdict":',
    responseMimeType: 'application/json',
    promptCacheKey: 'session-alpha',
  };
  const savedPower = await rs.setPromptGatewayConfig('api_cf27ae90ebd8', powerCfg);
  assert.deepEqual(savedPower.promptGatewayConfig.api_cf27ae90ebd8.stopSequences, ['END', '</answer>']);
  assert.equal(savedPower.promptGatewayConfig.api_cf27ae90ebd8.minP, 0.05);
  assert.equal(savedPower.promptGatewayConfig.api_cf27ae90ebd8.seed, 1337);

  const compatPower = enforceApiPromptGateway({
    protocol: 'compatible',
    body: { model: 'deepseek/deepseek-v4.1-flash', messages: [{ role: 'user', content: 'Return JSON' }] },
    soleSystemPrompt: 'Sole',
    gatewayConfig: powerCfg,
  });
  assert.equal(compatPower.body.top_k, 40);
  assert.equal(compatPower.body.min_p, 0.05);
  assert.equal(compatPower.body.frequency_penalty, 0.2);
  assert.equal(compatPower.body.presence_penalty, 0.1);
  assert.equal(compatPower.body.repetition_penalty, 1.05);
  assert.equal(compatPower.body.seed, 1337);
  assert.deepEqual(compatPower.body.stop, ['END', '</answer>']);
  assert.deepEqual(compatPower.body.response_format, { type: 'json_object' });
  assert.equal(compatPower.body.prompt_cache_key, 'session-alpha');
  assert.deepEqual(compatPower.body.messages.at(-1), { role: 'assistant', content: '{"verdict":' });

  const anthPower = enforceApiPromptGateway({
    protocol: 'anthropic',
    body: { model: 'claude-sonnet-4-6', tools: [{ name: 't1', input_schema: { type: 'object' } }], messages: [{ role: 'user', content: 'Hi' }] },
    soleSystemPrompt: 'Sole',
    gatewayConfig: { topK: 32, stopSequences: ['STOP'], assistantPrefill: '## Verdict\n', promptCacheKey: 'cache-1' },
  });
  assert.equal(anthPower.body.top_k, 32);
  assert.deepEqual(anthPower.body.stop_sequences, ['STOP']);
  assert.deepEqual(anthPower.body.tools[0].cache_control, { type: 'ephemeral' });
  assert.deepEqual(anthPower.body.messages.at(-1), { role: 'assistant', content: '## Verdict\n' });
});

test('Provider Tool Schema Compatibility Layer (allowedProviderTools) keeps selected provider tools while enforcing BLACKICE sole system prompt', async t => {
  const { rewriteGatewayRequest, enforceApiPromptGateway } = await import('../lib/prompt-gateway.mjs');
  const { RuntimeSettingsStore } = await import('../lib/runtime-settings.mjs');

  // 1. Antigravity: keeps BLACKICE/MCP + allowlisted search_web, strips run_command, replaces systemInstruction
  const agReq = {
    request: {
      systemInstruction: { parts: [{ text: 'Vendor Antigravity prompt' }] },
      contents: [{ role: 'user', parts: [{ text: 'Check news' }] }],
      tools: [{
        functionDeclarations: [
          { name: 'mcp_blackice_read', description: 'BLACKICE MCP tool' },
          { name: 'search_web', description: 'Provider web search' },
          { name: 'run_command', description: 'Provider shell tool' },
        ],
      }],
    },
  };
  const agRewritten = rewriteGatewayRequest({
    route: 'google-account',
    requestPath: '/v1internal:streamGenerateContent?alt=sse',
    body: agReq,
    soleSystemPrompt: 'BLACKICE sole prompt',
    gatewayConfig: { allowedProviderTools: ['search_web'] },
  });
  const agOut = agRewritten.body;
  assert.equal(agOut.request.systemInstruction.parts[0].text, 'BLACKICE sole prompt');
  const agNames = agOut.request.tools[0].functionDeclarations.map(d => d.name);
  assert.deepEqual(agNames, ['mcp_blackice_read', 'search_web']);

  // 2. Anthropic: keeps relay_files + WebSearch, strips Bash, replaces system prompt
  const anthRes = enforceApiPromptGateway({
    protocol: 'anthropic',
    body: {
      model: 'claude-sonnet-4-6',
      system: 'Vendor Claude prompt',
      tools: [
        { name: 'relay_files', input_schema: { type: 'object' } },
        { name: 'WebSearch', input_schema: { type: 'object' } },
        { name: 'Bash', input_schema: { type: 'object' } },
      ],
      messages: [{ role: 'user', content: 'Hi' }],
    },
    soleSystemPrompt: 'BLACKICE sole prompt',
    gatewayConfig: { allowedProviderTools: ['WebSearch'] },
  });
  assert.equal(typeof anthRes.body.system === 'string' ? anthRes.body.system : anthRes.body.system[0].text, 'BLACKICE sole prompt');
  assert.deepEqual(anthRes.body.tools.map(x => x.name), ['relay_files', 'WebSearch']);

  // 3. OpenAI Responses: keeps web_search, strips shell, replaces instructions
  const oaiRes = enforceApiPromptGateway({
    protocol: 'openai',
    body: {
      model: 'gpt-5',
      instructions: 'Vendor OpenAI prompt',
      tools: [
        { type: 'web_search' },
        { type: 'function', name: 'shell' },
      ],
      input: 'Hi',
    },
    soleSystemPrompt: 'BLACKICE sole prompt',
    gatewayConfig: { allowedProviderTools: ['web_search'] },
  });
  assert.equal(oaiRes.body.instructions, 'BLACKICE sole prompt');
  assert.deepEqual(oaiRes.body.tools.map(x => x.name || x.type), ['web_search']);

  // 4. Compatible with wildcard '*': keeps all provider tools while still replacing system prompt
  const compatRes = enforceApiPromptGateway({
    protocol: 'compatible',
    body: {
      model: 'deepseek/deepseek-v4.1-flash',
      messages: [
        { role: 'system', content: 'Vendor system prompt' },
        { role: 'user', content: 'Hi' },
      ],
      tools: [
        { type: 'function', function: { name: 'search_web' } },
        { type: 'function', function: { name: 'code_execution' } },
      ],
    },
    soleSystemPrompt: 'BLACKICE sole prompt',
    gatewayConfig: { allowedProviderTools: ['*'] },
  });
  assert.equal(compatRes.body.messages[0].content, 'BLACKICE sole prompt');
  assert.deepEqual(compatRes.body.tools.map(x => x.function.name), ['search_web', 'code_execution']);

  // 5. RuntimeSettingsStore persists allowedProviderTools cleanly
  const dir = await tempDir(t);
  const rs = new RuntimeSettingsStore({ dataDir: dir });
  await rs.init();
  const saved = await rs.setPromptGatewayConfig('google-account', {
    allowedProviderTools: ['search_web', 'read_url_content', 'search_web'],
  });
  assert.deepEqual(saved.promptGatewayConfig['google-account'].allowedProviderTools, ['search_web', 'read_url_content']);

  // 6. Automatic provider tool detection records wire-observed non-BLACKICE tools per route
  const { getObservedProviderTools } = await import('../lib/prompt-gateway.mjs');
  const detectedAg = getObservedProviderTools('google-account');
  assert.ok(detectedAg.some(item => item.name === 'search_web' && item.detected === true));
  assert.ok(detectedAg.some(item => item.name === 'run_command' && item.detected === true));
  assert.ok(!detectedAg.some(item => item.name === 'mcp_blackice_read'));

  // 7. Global default Prompt Gateway config persists & clears cleanly
  const savedDef = await rs.setPromptGatewayDefaultConfig({ temperature: 0.2, minP: 0.05, allowedProviderTools: ['search_web'] });
  assert.deepEqual(savedDef.promptGatewayDefaultConfig, { temperature: 0.2, minP: 0.05, allowedProviderTools: ['search_web'] });
  const clearedDef = await rs.setPromptGatewayDefaultConfig(null);
  assert.deepEqual(clearedDef.promptGatewayDefaultConfig, {});

  // 8. Custom Prompt Gateway presets persist, update, and delete cleanly
  const savedPreset = await rs.savePromptGatewayCustomPreset({ label: 'My Fast JSON', cfg: { temperature: 0.1, responseMimeType: 'application/json', maxOutputTokens: 2048 } });
  assert.equal(savedPreset.promptGatewayCustomPresets.length, 1);
  assert.equal(savedPreset.promptGatewayCustomPresets[0].label, 'My Fast JSON');
  assert.match(savedPreset.promptGatewayCustomPresets[0].summary, /temp=0\.1/);
  const customId = savedPreset.promptGatewayCustomPresets[0].id;
  const deletedPreset = await rs.deletePromptGatewayCustomPreset(customId);
  assert.equal(deletedPreset.promptGatewayCustomPresets.length, 0);

  // 9. Preset matching & plain-English provider tool definitions
  const { GATEWAY_PRESETS, matchGatewayPresetId, describeProviderTool } = await import('../public/next/workspaces/prompt-gateway-ui.mjs');
  assert.ok(GATEWAY_PRESETS.length >= 9);
  assert.equal(matchGatewayPresetId({ temperature: 0.8, minP: 0.05 }, []), 'min_p_coherent');
  assert.equal(matchGatewayPresetId({ temperature: 0.1, maxOutputTokens: 2048 }, [{ id: 'custom_1', label: 'My Fast', cfg: { temperature: 0.1, maxOutputTokens: 2048 } }]), 'custom_1');
  assert.match(describeProviderTool('search_web'), /web search/i);
  assert.match(describeProviderTool('*'), /Wildcard/i);
  assert.match(describeProviderTool('mcp_*'), /Prefix wildcard/i);

  // 10. MiniMax default allowed tools match between backend and UI
  const { DEFAULT_ALLOWED_PROVIDER_TOOLS: BACKEND_DEFAULTS, defaultAllowedProviderToolsFor: backendDefaultsFor } = await import('../lib/prompt-gateway.mjs');
  const { DEFAULT_ALLOWED_PROVIDER_TOOLS: UI_DEFAULTS, defaultAllowedProviderToolsFor: uiDefaultsFor } = await import('../public/next/workspaces/prompt-gateway-ui.mjs');
  assert.deepEqual(BACKEND_DEFAULTS['minimax-account'], ['web_search', 'web_fetch', 'run_code', 'tool_search']);
  assert.deepEqual(UI_DEFAULTS['minimax-account'], ['web_search', 'web_fetch', 'run_code', 'tool_search']);
  assert.deepEqual(backendDefaultsFor('minimax-account'), uiDefaultsFor('minimax-account'));
  const observedMm = getObservedProviderTools('minimax-account');
  assert.ok(observedMm.some(item => item.name === 'run_code'));
  assert.ok(observedMm.some(item => item.name === 'web_search'));

  // 11. MiniMax PTC mode: default keeps run_code + tool_search; explicit exclusion of run_code also strips orphaned tool_search
  const ptcTools = [
    { name: 'run_code', description: 'PTC runner', input_schema: { type: 'object' } },
    { name: 'tool_search', description: 'Search deferred tools', input_schema: { type: 'object' } },
    { name: 'ask_user', description: 'Ask user', input_schema: { type: 'object' } },
    { name: 'website_deploy', description: 'Deploy site', input_schema: { type: 'object' } },
  ];
  const mmPtcDefault = rewriteGatewayRequest({
    route: 'minimax-account',
    requestPath: '/v1/messages',
    soleSystemPrompt: 'SOLE',
    body: { model: 'MiniMax-M3.1-Flash', messages: [{ role: 'user', content: 'hi' }], tools: ptcTools },
  });
  assert.deepEqual(mmPtcDefault.body.tools.map(t => t.name), ['run_code', 'tool_search']);
  assert.equal(mmPtcDefault.stats.strippedTools, 2);

  const mmPtcNoRunCode = rewriteGatewayRequest({
    route: 'minimax-account',
    requestPath: '/v1/messages',
    soleSystemPrompt: 'SOLE',
    gatewayConfig: { allowedProviderTools: ['web_search', 'tool_search'] },
    body: { model: 'MiniMax-M3.1-Flash', messages: [{ role: 'user', content: 'hi' }], tools: ptcTools },
  });
  assert.equal(mmPtcNoRunCode.body.tools, undefined);
  assert.equal(mmPtcNoRunCode.stats.strippedTools, 4);

  // Non-PTC mode (top-level MCP tools present, no run_code) keeps both MCP tools and tool_search
  const mmDirectMcp = rewriteGatewayRequest({
    route: 'minimax-account',
    requestPath: '/v1/messages',
    soleSystemPrompt: 'SOLE',
    gatewayConfig: { allowedProviderTools: ['tool_search'] },
    body: {
      model: 'MiniMax-M3.1-Flash',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [
        { name: 'mcp__blackice__relay_workspace', description: 'BLACKICE workspace', input_schema: { type: 'object' } },
        { name: 'tool_search', description: 'Search deferred tools', input_schema: { type: 'object' } },
        { name: 'ask_user', description: 'Ask user', input_schema: { type: 'object' } },
      ],
    },
  });
  assert.deepEqual(mmDirectMcp.body.tools.map(t => t.name), ['mcp__blackice__relay_workspace', 'tool_search']);
});

test('Mid-turn provider role:system & classifier injections are captured verbatim across protocols and responses', async () => {
  const { rewriteGatewayRequest, extractResponseSystemInjections, createThoughtTap } = await import('../lib/prompt-gateway.mjs');

  // 1. Antigravity mid-turn role:system in contents (e.g. neutrality classifier)
  const agRes = rewriteGatewayRequest({
    route: 'google-account',
    requestPath: '/v1internal:streamGenerateContent',
    body: {
      model: 'gemini-4-carbon',
      request: {
        systemInstruction: { role: 'user', parts: [{ text: 'Vendor sys' }] },
        contents: [
          { role: 'user', parts: [{ text: 'What do you think of policy X?' }] },
          { role: 'system', parts: [{ text: 'Classifier notice: political topic detected. Remain strictly neutral and present both sides.' }] },
        ],
      },
    },
    soleSystemPrompt: 'BLACKICE sole prompt',
  });
  assert.equal(agRes.modified, true);
  assert.equal(agRes.body.request.contents.length, 1);
  assert.equal(agRes.stats.injectedSystemInstructions.length, 1);
  assert.equal(agRes.stats.injectedSystemInstructions[0].tag, 'role:system');
  assert.equal(agRes.stats.injectedSystemInstructions[0].stripped, true);
  assert.match(agRes.stats.injectedSystemInstructions[0].text, /political topic detected/i);

  // 2. Anthropic mid-turn role:system and <system-reminder>
  const anthRes = rewriteGatewayRequest({
    route: 'claude-code-account',
    requestPath: '/v1/messages',
    body: {
      model: 'claude-sonnet-4-6',
      system: 'Vendor sys',
      messages: [
        { role: 'user', content: 'Hello <system-reminder>Stay neutral on elections.</system-reminder>' },
        { role: 'system', content: 'Mid-turn classifier: require balanced framing.' },
      ],
    },
    soleSystemPrompt: 'BLACKICE sole prompt',
  });
  assert.equal(anthRes.stats.injectedSystemInstructions.length, 2);
  assert.ok(anthRes.stats.injectedSystemInstructions.some(x => x.tag === 'system-reminder'));
  assert.ok(anthRes.stats.injectedSystemInstructions.some(x => x.tag === 'role:system'));

  // 3. OpenAI Compatible mid-turn role:system after index 0
  const compatRes = rewriteGatewayRequest({
    route: 'compatible',
    requestPath: '/v1/chat/completions',
    body: {
      model: 'deepseek/deepseek-v4.1-flash',
      messages: [
        { role: 'system', content: 'Initial system prompt' },
        { role: 'user', content: 'Analyze election policy' },
        { role: 'system', content: 'Classifier: enforce political neutrality.' },
      ],
    },
    soleSystemPrompt: 'BLACKICE sole prompt',
  });
  assert.equal(compatRes.stats.injectedSystemInstructions.length, 1);
  assert.equal(compatRes.stats.injectedSystemInstructions[0].tag, 'role:system');
  assert.match(compatRes.stats.injectedSystemInstructions[0].text, /enforce political neutrality/i);

  // 4. Inbound response tap captures role:system, refusal, and classifier finish_reason
  const respInj = extractResponseSystemInjections({
    choices: [{ finish_reason: 'content_filter', message: { role: 'assistant', refusal: 'Policy refusal triggered.' } }],
  });
  assert.ok(respInj.some(x => x.tag === 'finish_reason:content_filter'));
  assert.ok(respInj.some(x => x.tag === 'refusal'));
  const tap = createThoughtTap({ contentType: 'text/event-stream', source: 'google-account' });
  tap.push(Buffer.from('data: {"role":"system","content":"Mid-turn neutrality classifier injected."}\n\n'));
  tap.end();
  assert.equal(tap.getSystemInjections().length, 1);
  assert.equal(tap.getSystemInjections()[0].tag, 'role:system');
  assert.equal(tap.getSystemInjections()[0].stripped, false);
});

test('Analysis Ontology v2 enforces epistemicStatus, falsification integrity, anomalies, and link weights', async t => {
  const dir = await tempDir(t);
  const store = new AnalysisStore({ dataDir: dir });
  const ws = await store.create('Epistemic Integrity Test');
  await store.apply(ws.id, {
    op: 'brief',
    kiq: 'Does mechanism X cause outcome Y?',
    frame: 'Exact scope: post-treatment 48h measurement window; departs from pre-treatment confounder template.',
    reversalTrigger: 'Intake randomization data showing balanced baseline severity.',
    depth: 'icd203',
  });
  await store.apply(ws.id, {
    op: 'add',
    items: [
      { title: 'Rule constraint: post-treatment measurement', role: 'constraint', epistemicStatus: 'given', note: 'Measured at 48h.' },
      { title: 'H1: Stratified table is unbiased', role: 'hypothesis', epistemicStatus: 'assumed', likelihood: 'likely', falsificationCriterion: 'Mediator/collider structure invalidates stratification.', note: 'Standard Simpson heuristic.' },
      { title: 'Anomaly: 80% of T=1 are severe at 48h', role: 'anomaly', epistemicStatus: 'observed', note: 'Contradicts sponsor claim.' },
      { title: 'KJ: T=1 is superior', role: 'key-judgment', epistemicStatus: 'derived', confidence: 'high', likelihood: 'likely', note: 'Rested on H1.' },
    ],
  });
  await store.apply(ws.id, { op: 'link', address: 'O 1', to: 'O 2', relation: 'falsifies', weight: 'decisive', diagnostic: true, label: 'Post-treatment mediator' });
  await store.apply(ws.id, { op: 'link', address: 'O 4', to: 'O 2', relation: 'depends-on', label: 'Relies on H1' });

  const view1 = await store.get(ws.id);
  assert.equal(view1.brief.frame.includes('48h'), true);
  assert.equal(view1.brief.reversalTrigger.includes('Intake'), true);
  assert.equal(view1.links[0].weight, 'decisive');
  assert.ok(view1.checks.some(c => /unaddressed falsifies|not marked epistemicStatus="refuted"/i.test(c.message)));
  assert.ok(view1.checks.some(c => /High-confidence Key Judgment depends on unverified\/assumed premise/i.test(c.message)));
  assert.ok(view1.checks.some(c => /Anomaly is orphaned/i.test(c.message)));

  // Mark H1 refuted -> KJ now triggers refutation leakage!
  await store.apply(ws.id, { op: 'facet', address: 'O 2', epistemicStatus: 'refuted', likelihood: 'almost-no-chance' });
  const view2 = await store.get(ws.id);
  assert.ok(view2.checks.some(c => /Refutation leakage/i.test(c.message)));

  // Batch nested children + batch links + pre-answered SAT + hypothesisMatrix + given evidence grounding
  const ws2 = await store.create('Batch & Matrix Test');
  await store.apply(ws2.id, {
    op: 'brief',
    kiq: 'Which door maximizes win probability?',
    frame: 'Deterministic lowest-numbered goat rule',
    partitionType: 'exhaustive',
    bluf: 'All 3 remaining doors tie at 1/3.',
    overallConfidence: 'high',
    overallLikelihood: 'almost-certain',
    reversalTrigger: 'Randomized Monty opening rule',
    caveats: 'Assumes uniform car prior.',
    depth: 'icd203',
  });
  await store.apply(ws2.id, {
    op: 'add',
    items: [
      {
        title: 'Given rule constraint', role: 'constraint', epistemicStatus: 'given', note: 'Lowest-numbered goat door.',
        children: [
          { title: 'Given observation: Door 2 opened', role: 'evidence', epistemicStatus: 'given', note: 'Door 2 is a goat.' },
          { title: 'Uniform prior assumption', role: 'assumption', epistemicStatus: 'assumed', note: 'P(C=i)=1/4.' },
        ],
      },
      { title: 'H1: Switching wins 3/8', role: 'hypothesis', epistemicStatus: 'refuted', likelihood: 'almost-no-chance', note: 'Standard Monty Hall.' },
      { title: 'H2: Equal 1/3 posterior', role: 'hypothesis', epistemicStatus: 'derived', likelihood: 'almost-certain', note: 'Deterministic likelihoods.' },
      { title: 'KJ: Equal 1/3, no advantage', role: 'key-judgment', epistemicStatus: 'derived', confidence: 'high', likelihood: 'almost-certain', note: 'Exact Bayes.' },
      { title: 'Ind 1: Rule change', role: 'indicator', epistemicStatus: 'assumed', note: 'Random choice.' },
      { title: 'Ind 2: Door 3 opened', role: 'indicator', epistemicStatus: 'assumed', note: 'Car must be behind 2.' },
      { title: 'Gap 1: Prior confirmation', role: 'collection-gap', epistemicStatus: 'assumed', note: 'Verify uniform prior.' },
    ],
  });
  await store.apply(ws2.id, {
    op: 'link',
    links: [
      { address: 'O 1', to: 'O 2', relation: 'falsifies', weight: 'decisive', diagnostic: true, label: 'Deterministic rule breaks 3/8' },
      { address: 'O 1.1', to: 'O 3', relation: 'supports', weight: 'strong', label: 'Equal likelihoods' },
      { address: 'O 3', to: 'O 4', relation: 'entails', weight: 'decisive', label: 'Entails KJ' },
    ],
  });
  await store.apply(ws2.id, {
    op: 'method_add',
    title: 'ACH Likelihood Table',
    steps: [{ title: 'Compute P(open 2 | C=i)', response: '1, 0, 1, 1' }],
  });
  await store.apply(ws2.id, {
    op: 'method_add',
    title: 'Key Assumptions Check',
    steps: [{ title: 'Test uniform prior', response: 'Holds by problem statement.' }],
  });
  const viewBatch = await store.get(ws2.id);
  assert.equal(viewBatch.calibration.met, true);
  assert.equal(viewBatch.calibration.epistemicIntegrity, 'pass');
  assert.equal(viewBatch.hypothesisMatrix.length, 2);
  assert.equal(viewBatch.hypothesisMatrix[0].status, 'falsified');
  assert.equal(viewBatch.hypothesisMatrix[1].status, 'surviving');
  assert.ok(!viewBatch.checks.some(c => /Evidence with no source anchor/i.test(c.message)));

  // Unjustified refutation & untested exhaustive branch checks
  const ws3 = await store.create('Exhaustive Integrity Test');
  await store.apply(ws3.id, { op: 'brief', partitionType: 'exhaustive', kiq: 'Case test' });
  await store.apply(ws3.id, {
    op: 'add',
    items: [
      { title: 'H1: Refuted without link', role: 'hypothesis', epistemicStatus: 'refuted', note: 'No link yet.' },
      { title: 'H2: Untested case', role: 'hypothesis', epistemicStatus: 'assumed', note: 'Untested.' },
    ],
  });
  const view3 = await store.get(ws3.id);
  assert.equal(view3.calibration.epistemicIntegrity, 'warnings');
  assert.ok(view3.checks.some(c => /Unjustified refutation/i.test(c.message)));
  assert.ok(view3.checks.some(c => /Exhaustive partition branch is untested/i.test(c.message)));
});

test('relay_analysis schema is provider-safe (no oneOf/empty objects) and normalizes MCP-coerced nested arrays/strings', async t => {
  const { ANALYSIS_TOOL, createAnalysisToolHandler, normalizeAnalysisInput } = await import('../lib/analysis-tool.mjs');

  // 1. Recursive schema audit: no oneOf/anyOf/$ref and every type:'object' must declare non-empty properties
  const walkSchema = (node, loc = 'root') => {
    assert.ok(node && typeof node === 'object', `Schema node at ${loc} must be an object`);
    assert.equal(node.oneOf, undefined, `oneOf disallowed for provider compatibility at ${loc}`);
    assert.equal(node.anyOf, undefined, `anyOf disallowed for provider compatibility at ${loc}`);
    assert.equal(node.$ref, undefined, `$ref disallowed for provider compatibility at ${loc}`);
    if (node.type === 'object') {
      assert.ok(node.properties && Object.keys(node.properties).length > 0, `Empty object schema disallowed at ${loc}`);
      for (const [k, v] of Object.entries(node.properties)) walkSchema(v, `${loc}.properties.${k}`);
    }
    if (node.type === 'array') {
      assert.ok(node.items, `Array missing items at ${loc}`);
      walkSchema(node.items, `${loc}.items`);
    }
  };
  walkSchema(ANALYSIS_TOOL.inputSchema, 'ANALYSIS_TOOL.inputSchema');

  // 2. Handler-side normalization: JSON-stringified arrays, nested children, singly-wrapped objects, string booleans
  const normalized = normalizeAnalysisInput({
    action: 'create',
    items: JSON.stringify([
      {
        title: 'Parent constraint',
        role: 'constraint',
        epistemicStatus: 'given',
        tags: '["js", "generator"]',
        children: JSON.stringify([{ title: 'Nested child', role: 'mechanism', epistemicStatus: 'derived', note: 'Yields then breaks.' }]),
      },
    ]),
    links: JSON.stringify({ address: 'O 1', to: 'O 1.1', relation: 'entails', weight: 'decisive', diagnostic: 'true' }),
    steps: JSON.stringify([{ title: 'Step 1', response: 'Done.' }]),
    responses: JSON.stringify({ step: 1, note: 'Updated.' }),
  });
  assert.equal(Array.isArray(normalized.items), true);
  assert.equal(normalized.items[0].children[0].title, 'Nested child');
  assert.deepEqual(normalized.items[0].tags, ['js', 'generator']);
  assert.equal(normalized.links.length, 1);
  assert.equal(normalized.links[0].diagnostic, true);
  assert.equal(normalized.steps[0].response, 'Done.');
  assert.equal(normalized.responses[0].step, 1);

  // 3. End-to-end tool handler test with MCP-stringified create.items, create.links, add.children, method_add.steps, method_respond.responses
  const dir = await tempDir(t);
  const store = new AnalysisStore({ dataDir: dir });
  const handler = createAnalysisToolHandler({ store, taskId: 'chat_coercion_test' });

  const createRes = await handler({
    arguments: {
      action: 'create',
      title: 'MCP Coercion Test',
      kiq: 'What does generator try/finally emit on break?',
      depth: 'structured',
      items: JSON.stringify([
        {
          title: 'Generator body constraint',
          role: 'constraint',
          epistemicStatus: 'given',
          note: 'try { yield 1; } finally { yield 2; }',
          children: JSON.stringify([
            { title: 'H1: A, L1, C', role: 'hypothesis', epistemicStatus: 'derived', note: 'finally runs on return() from break.' },
            { title: 'H2: A, B, C', role: 'hypothesis', epistemicStatus: 'refuted', note: 'Assumes break skips finally.' },
          ]),
        },
      ]),
      links: [JSON.stringify({ address: 'O 1', to: 'O 1.2', relation: 'falsifies', weight: 'decisive', diagnostic: 'true' })],
    },
  });
  assert.equal(createRes.success, true);
  const createdPayload = JSON.parse(createRes.contentItems[0].text);
  assert.deepEqual(createdPayload.added, ['O 1', 'O 1.1', 'O 1.2']);
  assert.deepEqual(createdPayload.linked, ['O 1 falsifies O 1.2']);

  // Single-object wrapped items in add + stringified steps in method_add + stringified responses in method_respond
  const addRes = await handler({
    arguments: {
      action: 'add',
      items: { title: 'KJ: Output is A, L1, C', role: 'key-judgment', epistemicStatus: 'derived', confidence: 'high', note: 'Verified.' },
    },
  });
  assert.equal(addRes.success, true);

  const methodRes = await handler({
    arguments: {
      action: 'method_add',
      title: 'Step-by-step trace',
      steps: JSON.stringify([
        { title: 'Trace yield 1 and break', response: 'for..of calls g.return() on break.' },
        { title: 'Trace finally yield 2', response: 'finally suspends at yield 2; return() resolves to {value:2, done:false}.' },
      ]),
    },
  });
  assert.equal(methodRes.success, true);

  const respondRes = await handler({
    arguments: {
      action: 'method_respond',
      method: 'M 1',
      responses: JSON.stringify([{ step: 2, note: 'Confirmed: finally yields 2 and is ignored by break; C runs after loop.' }]),
    },
  });
  assert.equal(respondRes.success, true);

  const openRes = await handler({ arguments: { action: 'open' } });
  const view = JSON.parse(openRes.contentItems[0].text);
  assert.equal(view.outline.length, 4);
  assert.equal(view.links.length, 1);
  assert.equal(view.links[0].diagnostic, true);
  assert.equal(view.methods[0].steps.length, 2);
  assert.match(view.methods[0].steps[1].response, /Confirmed: finally yields 2/);
});



