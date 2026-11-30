import test from 'node:test';
import assert from 'node:assert/strict';
import {checkGitHubCli, githubLoginCommand} from '../lib/github-cli-status.mjs';

const fail = (code, stderr = '', extra = {}) => Object.assign(new Error('private command output'), {code, stderr, ...extra});
const checkWith = run => checkGitHubCli({platform:'linux', env:{}, run});

test('GitHub check verifies current identity with a bounded noninteractive hidden command', async () => {
  const env = Object.freeze({GH_TOKEN:'not-returned', GH_HOST:'enterprise.example', GH_DEBUG:'api', DEBUG:'1'});
  const calls = [];
  const result = await checkGitHubCli({platform:'linux', env, run:async(file,args,options)=>{
    calls.push(file);
    assert.deepEqual(args,['api','--hostname','github.com','user','--jq','.login']);
    assert.equal(options.env.GH_TOKEN,env.GH_TOKEN);
    assert.equal(options.env.GH_PROMPT_DISABLED,'1');
    assert.equal(options.env.GH_NO_UPDATE_NOTIFIER,'1');
    assert.equal(options.env.GH_DEBUG,undefined);
    assert.equal(options.env.DEBUG,undefined);
    assert.equal(options.windowsHide,true);
    assert.equal(options.timeout,8000);
    assert.equal(options.maxBuffer,16*1024);
    assert.equal(options.encoding,'utf8');
    return {stdout:'example-user\r\n', stderr:'not-returned'};
  }});
  assert.deepEqual(calls,['gh']);
  assert.deepEqual(result,{state:'signed_in',login:'example-user'});
  assert.equal(env.GH_DEBUG,'api');
});

test('GitHub check finds the WinGet alias when the app inherited an older PATH', async () => {
  const calls = [];
  const result = await checkGitHubCli({platform:'win32',env:{LocalAppData:'C:\\Users\\test\\AppData\\Local'},run:async file=>{
    calls.push(file);
    if(file==='gh')throw fail('ENOENT');
    return {stdout:'test-user'};
  }});
  assert.deepEqual(calls,['gh','C:\\Users\\test\\AppData\\Local\\Microsoft\\WinGet\\Links\\gh.exe']);
  assert.deepEqual(result,{state:'signed_in',login:'test-user'});
});

test('GitHub check finds a standard Windows installation without requiring PATH changes', async () => {
  const calls = [];
  const result = await checkGitHubCli({platform:'win32',env:{ProgramFiles:'C:\\Program Files',ProgramW6432:'C:\\Program Files'},run:async file=>{
    calls.push(file);
    if(file==='gh')throw fail('ENOENT');
    return {stdout:'example'};
  }});
  assert.deepEqual(calls,['gh','C:\\Program Files\\GitHub CLI\\gh.exe']);
  assert.deepEqual(result,{state:'signed_in',login:'example'});
});

test('GitHub check supports common macOS desktop executable locations', async () => {
  const calls = [];
  const result = await checkGitHubCli({platform:'darwin',env:{},run:async file=>{
    calls.push(file);
    if(file!=='/opt/homebrew/bin/gh')throw fail('ENOENT');
    return {stdout:'example'};
  }});
  assert.deepEqual(calls,['gh','/opt/homebrew/bin/gh']);
  assert.equal(result.state,'signed_in');
});

test('GitHub check reports a missing CLI only when every candidate is absent', async () => {
  const calls = [];
  assert.deepEqual(await checkWith(async file=>{calls.push(file);throw fail('ENOENT');}),{state:'cli_missing'});
  assert.deepEqual(calls,['gh','/usr/local/bin/gh','/usr/bin/gh']);
});

for (const [label,error] of [
  ['missing authentication',fail(4)],
  ['login required',fail(1,'To get started with GitHub CLI, please run: gh auth login')],
  ['expired credentials',fail(1,'gh: Bad credentials (HTTP 401) secret')],
]) test('GitHub check distinguishes '+label,async()=>{
  const calls = [];
  const result = await checkWith(async file=>{calls.push(file);throw error;});
  assert.deepEqual(result,{state:'sign_in_required',loginCommand:githubLoginCommand});
  assert.deepEqual(calls,['gh'],'do not try another installation after an authentication result');
  assert.doesNotMatch(JSON.stringify(result),/secret|private command/);
});

for (const [label,error,reason] of [
  ['rate limit',fail(1,'gh: API rate limit exceeded (HTTP 403) sensitive stderr'),'check_failed'],
  ['network error',fail(1,'error connecting to api.github.com'),'check_failed'],
  ['timeout',fail('ETIMEDOUT'),'timeout'],
  ['terminated check',fail(null,'HTTP 401',{killed:true}),'timeout'],
  ['permission error',fail('EACCES'),'check_failed'],
]) test('GitHub check preserves unverified state for '+label,async()=>{
  const result = await checkWith(async()=>{throw error;});
  assert.deepEqual(result,{state:'unavailable',reason});
  assert.doesNotMatch(JSON.stringify(result),/sensitive|private command/);
});

test('GitHub check never treats unexpected response text as an account or exposes it',async()=>{
  for(const stdout of ['', 'not a GitHub account', '<script>secret</script>', 'x'.repeat(40), 'user\nsecret']){
    assert.deepEqual(await checkWith(async()=>({stdout})),{state:'unavailable',reason:'invalid_response'});
  }
});
