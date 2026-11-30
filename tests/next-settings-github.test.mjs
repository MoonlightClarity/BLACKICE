import test from 'node:test';
import assert from 'node:assert/strict';
import {planningDOM} from './fixture-planning-dom.mjs';
import {createSettingsWorkspace} from '../public/next/workspaces/settings.mjs';
import {createGitHubSettings} from '../public/next/workspaces/settings-github.mjs';
import {githubLoginCommand} from '../lib/github-cli-status.mjs';

const settle = () => new Promise(resolve=>setImmediate(resolve));
const deferred = () => {let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};

test('Config exposes GitHub independently and checks only when the section opens',async t=>{
  const dom=planningDOM(t),calls=[];
  let result={state:'sign_in_required',loginCommand:githubLoginCommand};
  const workspace=createSettingsWorkspace({mount:dom.mount,api:async(route,method='GET')=>{
    calls.push({route,method});
    return route==='/api/github-cli/status'?result:{};
  },getStatus:()=>({}),events:{subscribe:()=>()=>{}}});
  t.after(()=>workspace.destroy());workspace.enter();await settle();
  assert.equal(calls.some(call=>call.route==='/api/github-cli/status'),false);
  await workspace.openSection('github');await settle();
  assert.equal(dom.$('#next-settings-section-github').getAttribute('aria-selected'),'true');
  assert.equal(dom.$('#next-settings-github').hidden,false);
  assert.equal(dom.$('#next-settings-apps').hidden,true);
  assert.match(dom.$('#next-github-status').textContent,/needs sign-in/);
  assert.equal(dom.$('#next-github-guide').open,true);
  assert.equal(dom.$('#next-github-login code').textContent,githubLoginCommand);
  const guide=dom.$('#next-github-guide').textContent;
  assert.match(guide,/winget install --id GitHub.cli --exact/);
  assert.match(guide,/gh auth setup-git --hostname github.com/);
  assert.match(guide,/GH_TOKEN or GITHUB_TOKEN/);
  result={state:'signed_in',login:'example-user'};
  await dom.click('#next-github-check');
  assert.equal(dom.$('#next-github-status').textContent,'Connected to github.com as example-user.');
  assert.equal(dom.$('#next-github-guide').open,false);
  assert.equal(calls.filter(call=>call.route==='/api/github-cli/status').length,2);
  assert.ok(calls.every(call=>call.method==='GET'));
});

test('GitHub Config refreshes on return so changed authentication is observed',async t=>{
  const dom=planningDOM(t);let count=0;
  const panel=createGitHubSettings({mount:dom.mount,api:async()=>{count++;return count===1?{state:'signed_in',login:'first-user'}:{state:'sign_in_required'};}});
  t.after(()=>panel.destroy());
  panel.enter();await settle();assert.match(dom.$('#next-github-status').textContent,/first-user/);
  panel.leave();panel.enter();await settle();
  assert.equal(count,2);
  assert.match(dom.$('#next-github-status').textContent,/needs sign-in/);
});

test('GitHub Config distinguishes missing CLI, timeout, and unverified result',async t=>{
  const dom=planningDOM(t);let result;
  const panel=createGitHubSettings({mount:dom.mount,api:async()=>result});t.after(()=>panel.destroy());
  for(const [value,pattern] of [
    [{state:'cli_missing'},/was not found/],
    [{state:'unavailable',reason:'timeout'},/timed out/],
    [{state:'unavailable',reason:'check_failed'},/Could not verify/],
    [{state:'signed_in',login:'<script>secret</script>'},/Could not verify/],
  ]){
    result=value;panel.enter();await settle();
    assert.match(dom.$('#next-github-status').textContent,pattern);
    assert.doesNotMatch(dom.$('#next-github-status').textContent,/secret/);
    panel.leave();
  }
});

test('GitHub Config ignores a stale request after navigation and prevents duplicate checks',async t=>{
  const dom=planningDOM(t),first=deferred();let count=0;
  const panel=createGitHubSettings({mount:dom.mount,api:()=>++count===1?first.promise:Promise.resolve({state:'signed_in',login:'current-user'})});
  t.after(()=>panel.destroy());
  panel.enter();
  assert.equal(dom.$('#next-github-check').disabled,true);
  await dom.click('#next-github-check');assert.equal(count,1);
  panel.leave();panel.enter();await settle();
  assert.equal(count,2);
  assert.equal(dom.$('#next-github-check').disabled,false);
  first.resolve({state:'signed_in',login:'stale-user'});await settle();
  assert.match(dom.$('#next-github-status').textContent,/current-user/);
});

test('GitHub Config handles request errors without leaking details and ignores destroyed results',async t=>{
  const dom=planningDOM(t),pending=deferred();let count=0;
  const panel=createGitHubSettings({mount:dom.mount,api:()=>++count===1?Promise.reject(Error('token secret')):pending.promise});
  panel.enter();await settle();
  assert.match(dom.$('#next-github-status').textContent,/Could not verify/);
  assert.doesNotMatch(dom.$('#next-github-status').textContent,/secret/);
  const click=dom.click('#next-github-check');
  panel.destroy();
  pending.resolve({state:'signed_in',login:'late-user'});await click;await settle();
  assert.doesNotMatch(dom.$('#next-github-status').textContent,/late-user/);
  await dom.click('#next-github-check');assert.equal(count,2);
});
