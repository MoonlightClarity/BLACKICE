import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import {
  AccountAcpConnection,
  emptyAcpTurnRecoveryPrompt,
  formatAcpIncompleteError,
} from '../lib/account-acp-protocol.mjs';

async function peer(t) {
  const requests = [];
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new Writable({
    write(chunk, _encoding, done) { assert.doesNotMatch(chunk.toString(), /[\u2028\u2029]/); requests.push(JSON.parse(chunk)); done(); },
  });
  child.stdin.on('finish', () => child.emit('exit', 0, null));
  const connection = new AccountAcpConnection({
    command:'fixture', spawnImpl:() => child,
  });
  child.emit('spawn');
  await connection.started;
  t.after(() => connection.close());
  return {
    requests, connection,
    send:(method, params) => connection.request(method, params, {timeoutMs:null}).catch(cause => cause),
    reject:(id, error) => child.stdout.write(JSON.stringify({jsonrpc:'2.0', id, error}) + '\n'),
    stderr:text => child.stderr.write(text),
  };
}

test('the real MiniMax error keeps its safe reason and correlates out-of-order replies to their ACP methods', async t => {
  const wire = await peer(t);
  const session = wire.send('session/new', {cwd:'PRIVATE_WORKSPACE'});
  const promptText = 'PRIVATE\u2028PROMPT\u2029';
  const prompt = wire.send('session/prompt', {prompt:[{type:'text', text:promptText}]});
  await Promise.resolve();
  const [a,b] = wire.requests;
  assert.equal(b.params.prompt[0].text, promptText);
  assert.deepEqual([a.method,b.method], ['session/new','session/prompt']);
  wire.reject(b.id, {code:-32603, message:'Internal error', data:{details:'Invalid model reasoning'}});
  wire.reject(a.id, {code:-32602, message:'Invalid params: Runtime rejected the model selection.'});
  const failure = await prompt;
  assert.equal(failure.code, 'ACCOUNT_ACP_RPC');
  assert.equal(failure.rpcCode, -32603);
  assert.equal(failure.rpcMethod, 'session/prompt');
  assert.match(failure.message, /session\/prompt.*-32603.*Internal error.*Invalid model reasoning/);
  assert.doesNotMatch(failure.message, /PRIVATE/);
  const other = await session;
  assert.equal(other.rpcCode, -32602);
  assert.equal(other.rpcMethod, 'session/new');
  assert.match(other.message, /Invalid params: Runtime rejected the model selection/);
});

test('ACP errors project only recognized diagnostic text and keep credentials, echoed parameters and stderr private', async t => {
  const wire = await peer(t);
  wire.stderr('PRIVATE_STDERR');
  const marker = 'PRIVATE_FIXTURE_TOKEN';
  for (const data of [
    'Invalid model reasoning',
    {message:'Invalid model reasoning', headers:{Authorization:'Bearer '+marker}},
    {error:{message:'Invalid model reasoning', body:{prompt:marker}}},
    {code:'local_session_busy', reason:marker, request:{url:'https://example.test?token='+marker}},
    {details:'Invalid model reasoning: '+marker, cwd:marker},
    {details:'x'.repeat(4000)+'Invalid model reasoning', trace:marker},
    {details:{prompt:marker}, request:marker},
    null,
  ]) {
    const error = wire.send('session/set_config_option',{value:marker});
    await Promise.resolve();
    wire.reject(wire.requests.at(-1).id, {code:-32603, message:'Internal error', data});
    const failure = await error;
    assert.doesNotMatch(failure.message, /PRIVATE|https:|xxxx/);
    assert.deepEqual(Object.keys(failure).sort(), ['code','rpcCode','rpcMethod']);
    const recognized = typeof data==='string' || data?.message || data?.error?.message;
    assert.equal(failure.message.includes('Invalid model reasoning'), Boolean(recognized));
    assert.equal(failure.message.includes('Session is busy'), data?.code==='local_session_busy');
  }
  const error = wire.send('session/load',{});
  await Promise.resolve();
  wire.reject(wire.requests.at(-1).id, {code:-32603, message:
    'Auth rejected: Authorization: Bearer '+marker+' '+JSON.stringify({client_secret:marker,access_token:marker})+' https://example.test?code='+marker});
  const failure = await error;
  assert.match(failure.message, /Auth rejected/);
  assert.doesNotMatch(failure.message, /PRIVATE/);
});

test('an unrecognized method and malformed RPC fields cannot become a diagnostic label', async t => {
  const wire = await peer(t);
  const result = wire.send('PRIVATE_METHOD',{});
  await Promise.resolve();
  wire.reject(wire.requests.at(-1).id, {code:'PRIVATE_CODE',message:{value:'PRIVATE_MESSAGE'},data:'PRIVATE_DATA'});
  const failure = await result;
  assert.equal(failure.code, 'ACCOUNT_ACP_RPC');
  assert.equal(failure.rpcMethod, undefined);
  assert.equal(failure.rpcCode, undefined);
  assert.match(failure.message, /ACP request failed/);
  assert.doesNotMatch(failure.message, /PRIVATE/);
});

test('ACP empty-turn recovery prompts and incomplete-turn error messages explain the cause clearly', () => {
  const rejectedPrompt = emptyAcpTurnRecoveryPrompt({ rejectedTools: ['run_command', 'run_command'] });
  assert.match(rejectedPrompt, /run_command/);
  assert.match(rejectedPrompt, /disabled in BLACKICE/);

  const ownedPrompt = emptyAcpTurnRecoveryPrompt({ ownedTools: ['blackice_relay_workspace_123'] });
  assert.match(ownedPrompt, /blackice_relay_workspace_123/);

  const commentaryPrompt = emptyAcpTurnRecoveryPrompt({ hadCommentary: true });
  assert.match(commentaryPrompt, /interim commentary/);
  assert.equal(emptyAcpTurnRecoveryPrompt({}), null);

  assert.match(formatAcpIncompleteError('Google Antigravity', { stopReason: 'cancelled' }), /complete answer \(cancelled\)/);
  const rejectedError = formatAcpIncompleteError('Google Antigravity', { stopReason: 'end_turn', rejectedTools: ['view_file'] });
  assert.match(rejectedError, /view_file/);
  assert.doesNotMatch(rejectedError, /\(end_turn\)/);
  const emptyError = formatAcpIncompleteError('Google Antigravity', { stopReason: 'end_turn', hasOutput: false });
  assert.match(emptyError, /without returning any response text/);
  assert.doesNotMatch(emptyError, /\(end_turn\)/);
});
