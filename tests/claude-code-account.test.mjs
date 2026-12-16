import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { CLAUDE_ACCOUNT, claudeCodeCatalog, claudeCodePickerRows, claudeCodeThread, claudeLimitError, runClaudeCodeAgent } from '../lib/claude-code-account.mjs';
import { nativeThreadModel } from '../lib/native-accounts.mjs';

const catalog = {source:'Claude Code', models:[{id:'sonnet', name:'Sonnet', effortOptions:['low','high']}]};
const after = (args, flag) => args[args.indexOf(flag) + 1];

function cli(turns, seen = []) {
  return async ({args, input, onMessage}) => {
    const call = {args, input};
    if (args.includes('--mcp-config')) call.mcp = JSON.parse(await readFile(after(args, '--mcp-config'), 'utf8'));
    const promptFlag = ['--system-prompt-file', '--append-system-prompt-file'].find(flag => args.includes(flag));
    if (promptFlag) { call.promptFlag = promptFlag; call.instructions = await readFile(after(args, promptFlag), 'utf8'); }
    seen.push(call);
    for (const message of turns.shift()) onMessage(message);
    return {code:0, stdout:'', stderr:''};
  };
}
const delta = text => ({type:'stream_event', event:{type:'content_block_delta', delta:{type:'text_delta', text}}});
const toolUse = {type:'stream_event', event:{type:'content_block_start', content_block:{type:'tool_use'}}};
const success = {type:'result', subtype:'success', is_error:false, result:'done', usage:{input_tokens:3, cache_read_input_tokens:2, output_tokens:4}};

test('a Claude Code turn runs with BLACKICE tools only and resumes its saved session', async () => {
  const seen = [], events = [];
  const run = cli([[delta('Looking.'), toolUse, delta('Answer.'), success], [delta('Again.'), success]], seen);
  const base = {cwd:process.cwd(), model:'sonnet', effort:'high', developerInstructions:'Be brief.',
    dynamicTools:[{name:'relay_echo', inputSchema:{type:'object'}}], onToolCall:assert.fail, onEvent:event => events.push(event)};
  const first = await runClaudeCodeAgent({...base, prompt:'Hello'}, {run, catalog});
  assert.equal(first.output, 'Answer.');
  assert.equal(first.usage.totalTokens, 9);
  assert.equal(events.find(event => event.phase === 'commentary').text, 'Looking.');
  const [{args, input, mcp, instructions}] = seen;
  assert.equal(input, 'Hello');
  assert.equal(after(args, '--tools'), '');
  assert.equal(after(args, '--allowedTools'), 'mcp__blackice');
  assert.equal(after(args, '--effort'), 'high');
  assert.match(mcp.mcpServers.blackice.headers.Authorization, /^Bearer /);
  assert.match(instructions, /Be brief\.[\s\S]*relay_echo = mcp__blackice__blackice_relay_echo_/);
  assert.equal(seen[0].promptFlag, '--system-prompt-file');
  const {sessionId} = claudeCodeThread(first.threadId);
  assert.equal(after(args, '--session-id'), sessionId);
  assert.equal(nativeThreadModel(first.threadId), CLAUDE_ACCOUNT + '::sonnet');
  await runClaudeCodeAgent({...base, threadId:first.threadId, prompt:'More'}, {run, catalog});
  assert.equal(after(seen[1].args, '--resume'), sessionId);
});

test('BLACKICE instructions replace the CLI default prompt unless the run asks to keep it', async () => {
  const seen = [], run = cli([[success]], seen);
  await runClaudeCodeAgent({cwd:process.cwd(), model:'sonnet', prompt:'Hello', developerInstructions:'Be brief.', vendorPrompt:true}, {run, catalog});
  assert.equal(seen[0].promptFlag, '--append-system-prompt-file');
});

test('a failed Claude Code result reports the CLI reason', async () => {
  const run = cli([[{type:'result', subtype:'success', is_error:true, result:'Not logged in · Please run /login'}]]);
  await assert.rejects(runClaudeCodeAgent({cwd:process.cwd(), model:'sonnet', prompt:'Hello'}, {run, catalog}),
    {code:'PROVIDER_UNAVAILABLE', message:/Not logged in/});
});

test('the Claude Code catalog needs sign-in and lists the CLI models', async () => {
  const signedOut = async () => ({code:1, stdout:'{"loggedIn":false}', stderr:''});
  await assert.rejects(claudeCodeCatalog({run:signedOut}), {code:'PROVIDER_UNAVAILABLE', message:/claude auth login/});
  const run = async ({args, onMessage}) => {
    if (args[0] === 'auth') return {code:0, stdout:'{"loggedIn":true}', stderr:''};
    onMessage({type:'control_response', response:{request_id:'models', response:{models:[
      {value:'sonnet', displayName:'Sonnet', supportsEffort:true, supportedEffortLevels:['low','high']},
      {value:'haiku', displayName:'Haiku'}]}}});
    return {code:0, stdout:'', stderr:''};
  };
  const rows = claudeCodePickerRows(await claudeCodeCatalog({run}));
  assert.deepEqual(rows.map(row => [row.id, row.supportsReasoningSelection]),
    [[CLAUDE_ACCOUNT + '::sonnet', true], [CLAUDE_ACCOUNT + '::haiku', false]]);
});

test('the Claude Code catalog carries each model\'s real window so compaction is not guessed', async () => {
  const windows = {sonnet:1000000, haiku:200000};
  let model;
  const run = async ({args, onMessage, exchange}) => {
    if (args[0] === 'auth') return {code:0, stdout:'{"loggedIn":true}', stderr:''};
    onMessage({type:'control_response', response:{request_id:'models', response:{models:[
      {value:'sonnet', displayName:'Sonnet'}, {value:'haiku', displayName:'Haiku'}, {value:'mystery', displayName:'Mystery'}]}}});
    await exchange({ask:async (id, request) => {
      if (request.subtype === 'set_model') { model = request.model; return {subtype:model === 'mystery' ? 'error' : 'success'}; }
      return {subtype:'success', response:{maxTokens:windows[model], rawMaxTokens:windows[model]}};
    }});
    return {code:0, stdout:'', stderr:''};
  };
  const rows = claudeCodePickerRows(await claudeCodeCatalog({run}));
  assert.deepEqual(rows.map(row => [row.displayName, row.contextWindowTokens, row.contextWindowSource]),
    [['Sonnet', 1000000, 'runtime-reported'], ['Haiku', 200000, 'runtime-reported'], ['Mystery', undefined, undefined]]);
});

test('a spent Claude plan limit is a rate limit that waits until the reset', () => {
  const now = Date.parse('2026-12-14T01:10:00Z'); // 8:10pm in New York
  const limit = claudeLimitError("You've hit your 5-hour limit \u00b7 resets 8:20pm (America/New_York) \u00b7 out of usage credits", now);
  assert.equal(limit.code, 'PROVIDER_RATE_LIMIT');
  assert.match(limit.message, /Wait 600 seconds before trying again\./);
  assert.match(claudeLimitError("Prompt is too long \u00b7 automatic compaction failed: You've hit your weekly limit \u00b7 resets Dec 18, 3pm (America/New_York)", now).message, /Wait 900 seconds/);
  assert.equal(claudeLimitError('API Error: 500 internal server error', now), null);
});
