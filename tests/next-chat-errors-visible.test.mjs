import test from 'node:test';
import assert from 'node:assert/strict';
import { projectFamily } from '../public/next/chat/reader-model.mjs';
import { mergeChatRunUpdate,applyChatSkillLoadEvent } from '../public/next/chat/model.mjs';
import { chatRunError, paintHistory } from '../public/next/chat/render.mjs';

// A small DOM fixture exercises the same plain-text chat renderer used by the app.
function fakeTimeline() {
  const document = {
    createElement(tagName) { return element(tagName); },
    createDocumentFragment() { return element('#fragment'); },
  };
  function element(tagName) {
    const node = {
      tagName, ownerDocument: document, className: '', dataset: {}, attributes: {},
      children: [], _text: '',
      classList: { add() {} },
      append(...children) {
        for (const child of children) { child.remove(); child.parentElement = this; this.children.push(child); }
      },
      insertBefore(child, before) {
        child.remove(); child.parentElement = this;
        const index = before ? this.children.indexOf(before) : this.children.length;
        this.children.splice(index, 0, child);
      },
      remove() {
        if (this.parentElement) {
          const siblings = this.parentElement.children;
          siblings.splice(siblings.indexOf(this), 1);
          this.parentElement = null;
        }
      },
      replaceChildren(...children) {
        this.children = children.flatMap(child => child.tagName === '#fragment' ? child.children : [child]);
        this._text = '';
      },
      setAttribute(name, value) { this.attributes[name] = String(value); },
      addEventListener() {},
      querySelectorAll(selector) {
        assert.equal(selector, 'details[data-disclosure-id]');
        return this.children.flatMap(child => descendants(child, item => item.tagName === 'details' && item.dataset.disclosureId !== undefined));
      },
    };
    Object.defineProperty(node, 'childNodes', { get() { return this.children; } });
    Object.defineProperty(node, 'lastChild', { get() { return this.children.at(-1); } });
    Object.defineProperty(node, 'textContent', {
      get() { return this._text + this.children.map(child => child.textContent).join(''); },
      set(value) { this._text = String(value ?? ''); this.children = []; },
    });
    Object.defineProperty(node, 'innerHTML', {
      set(value) { this._html = String(value); this._text = ''; this.children = []; },
      get() { return this._html ?? ''; },
    });
    return node;
  }
  return element('main');
}
function descendants(node, predicate) {
  return [...(predicate(node) ? [node] : []), ...node.children.flatMap(child => descendants(child, predicate))];
}
const savedRun = (id, overrides = {}) => ({
  id, taskId: id, input: 'Diagnose this failure', createdAt: '2026-11-06T20:16:41Z',
  status: 'failed', settled: true, output: '', events: [], attachmentIds: [],
  workflow: { nodes: [{ id: 'agent', type: 'agent' }] },
  nodes: { agent: { status: 'failed' } },
  ...overrides,
});
const errors = timeline => descendants(timeline, node => node.className === 'next-chat-run-error');

test('saved provider error message and code display in the chat after background projection', () => {
  const actual = 'Groq: Request too large: TPM limit 8000, requested 24001. Try again.';
  const source = savedRun('groq', { error: actual, errorCode: 'PROVIDER_RATE_LIMIT' });
  const projected = projectFamily({ runs: [source] }).runs[0];
  assert.equal(projected.error, actual);
  assert.equal(projected.errorCode, 'PROVIDER_RATE_LIMIT');
  const timeline = fakeTimeline();
  paintHistory({ timeline }, [projected]);
  const [alert] = errors(timeline);
  assert.ok(alert, 'show a visible error, not just a failed badge');
  assert.equal(alert.attributes.role, 'alert');
  assert.ok(alert.textContent.includes(actual), 'preserve the real provider response');
  assert.ok(alert.textContent.includes('PROVIDER_RATE_LIMIT'));
  assert.match(timeline.textContent, /PROVIDER_RATE_LIMIT/, 'the error remains visible regardless of the available recovery controls');
});

test('tool and internal failures use the same error surface; node details are preserved', () => {
  const source = savedRun('tool', { nodes: { agent: { status: 'failed', error: 'Tool returned HTTP 502', errorCode: 'TOOL_FAILED' } } });
  const projected = projectFamily({ runs: [source] }).runs[0];
  assert.equal(projected.nodes.agent.error, 'Tool returned HTTP 502');
  assert.equal(projected.nodes.agent.errorCode, 'TOOL_FAILED');
  const timeline = fakeTimeline();
  paintHistory({ timeline }, [projected]);
  assert.match(errors(timeline)[0].textContent, /Tool returned HTTP 502/);
  assert.match(errors(timeline)[0].textContent, /TOOL_FAILED/);
});

test('generic fallback remains informative and successful runs do not show failure messages', () => {
  const failed = savedRun('missing');
  assert.equal(chatRunError(failed).message, 'This operation failed without a recorded error message.');
  const completed = savedRun('ok', { status: 'completed', nodes: { agent: { status: 'completed' } } });
  const timeline = fakeTimeline();
  paintHistory({ timeline }, projectFamily({ runs: [completed] }).runs);
  assert.equal(errors(timeline).length, 0);
});

test('live run updates carry errors and repaint the current turn without a page reload', () => {
  const before = projectFamily({ runs: [savedRun('live', { status: 'running', nodes: { agent: { status: 'running' } } })] }).runs[0];
  const updated = mergeChatRunUpdate(before, {
    id: 'live', status: 'failed', settled: true, error: 'API returned unexpected HTML <script>alert(1)</script>',
    errorCode: 'PROVIDER_PROTOCOL',
    nodes: { agent: { status: 'failed', error: 'API returned unexpected HTML <script>alert(1)</script>' } },
  });
  const timeline = fakeTimeline();
  paintHistory({ timeline }, [updated]);
  const [alert] = errors(timeline);
  assert.ok(alert.textContent.includes('<script>alert(1)</script>'), 'display the actual text');
  assert.equal(alert.children.some(node => node.tagName === 'script'), false, 'never interpret diagnostic text as HTML');
  assert.match(alert.textContent, /PROVIDER_PROTOCOL/);

  updated.error = 'Revised final diagnostic';
  paintHistory({ timeline }, [updated]);
  assert.match(errors(timeline)[0].textContent, /Revised final diagnostic/, 'changed errors invalidate the cached turn');
});


test('a saved stalled-outcome diagnostic shared by run and nodes is displayed exactly once',()=>{
  const message='The task remains incomplete: repeated final candidates produced no new observed work. The request to apply to as many jobs as possible remains unfinished.';
  const source=savedRun('stalled',{error:message,errorCode:'MODULAR_OUTCOME_STALLED',nodes:{
    agent:{status:'failed',error:message,errorCode:'MODULAR_OUTCOME_STALLED'},
    review:{status:'failed',error:message},
  }}),before=structuredClone(source),timeline=fakeTimeline();
  paintHistory({timeline},projectFamily({runs:[source]}).runs);
  const paragraphs=descendants(timeline,node=>['next-chat-run-error-message','next-chat-error'].includes(node.className));
  assert.deepEqual(paragraphs.map(node=>node.textContent),[message]);
  assert.match(errors(timeline)[0].textContent,/MODULAR_OUTCOME_STALLED/);
  assert.deepEqual(source,before,'Display deduplication never alters saved diagnostics.');
});

test('exact duplicate suppression preserves different node errors even when one contains the other',()=>{
  const primary='Search failed',detail='Search failed: the provider returned HTTP 502',other='Browser session expired';
  const source=savedRun('distinct',{error:primary,nodes:{
    agent:{status:'failed',error:primary},search:{status:'failed',error:detail},browser:{status:'failed',error:other},
  }}),run=projectFamily({runs:[source]}).runs[0],timeline=fakeTimeline();
  paintHistory({timeline},[run]);
  const diagnostics=()=>descendants(timeline,node=>['next-chat-run-error-message','next-chat-error'].includes(node.className)).map(node=>node.textContent);
  assert.deepEqual(diagnostics(),[primary,detail,other]);
  const updated=mergeChatRunUpdate(run,{id:run.id,status:'failed',settled:true,error:detail});
  paintHistory({timeline},[updated]);
  assert.deepEqual(diagnostics(),[detail,primary,other],'Live primary changes do not hide a distinct earlier node error.');
});


test('recovery efficiency tag is visible while steering and removed on terminal failure',()=>{
 const timeline=fakeTimeline();
 const run=savedRun('recovery',{status:'running',settled:false,nodes:{agent:{status:'running'}},outcomeRecoveryByNode:{agent:'recovering',other:'reviewing'},events:[]});
 paintHistory({timeline},[run]);
 const tag=descendants(timeline,n=>n.className==='next-chat-efficiency-warning')[0];
 assert.ok(tag);assert.equal(tag.attributes.role,'status');assert.match(tag.textContent,/Efficiency warning/);assert.equal(errors(timeline).length,0);
 run.status='failed';run.settled=true;run.error='Recovery made no progress';run.errorCode='MODULAR_OUTCOME_STALLED';
 paintHistory({timeline},[run]);
 assert.equal(descendants(timeline,n=>n.className==='next-chat-efficiency-warning').length,0);
 assert.match(errors(timeline)[0].textContent,/MODULAR_OUTCOME_STALLED/);
});

 test('reloaded active recovery preserves only compact warning status',()=>{
 const run=savedRun('reload',{status:'running',settled:false,nodes:{agent:{status:'running',modularReview:{status:'recovering'}}}});
 const projected=projectFamily({runs:[run]}).runs[0];assert.equal(projected.outcomeRecoveryByNode.agent,'recovering');
 const timeline=fakeTimeline();paintHistory({timeline},[projected]);assert.equal(descendants(timeline,n=>n.className==='next-chat-efficiency-warning').length,1);
 });

const loadedSkill=(skillId='library-pdf-evidence',title='Read a PDF for evidence')=>({type:'skill_loaded',skillId,title});
const skillNotices=timeline=>descendants(timeline,node=>node.className==='next-chat-activity next-chat-skill-loaded');

test('a live skill read adds one inline receipt per skill, not an assistant message',()=>{
  const run=savedRun('live-skill',{status:'running',settled:false,nodes:{agent:{status:'running'}}});
  const timeline=fakeTimeline();
  const event=data=>({type:'agent.event',runId:run.id,nodeId:'agent',data});
  paintHistory({timeline},[run]);
  assert.deepEqual(skillNotices(timeline),[]);
  for(const data of [
    {type:'tool.result',tool:'relay_skills',action:'search',success:true,title:'Search hit'},
    {type:'tool.result',tool:'relay_skills',action:'read',success:false,title:'Failed load'},
    {type:'skill_loaded',skillId:'missing-title'},
    loadedSkill('malformed id','Should not appear'),
  ])assert.equal(applyChatSkillLoadEvent(run,event(data)),false);
  assert.equal(applyChatSkillLoadEvent(run,{...event(loadedSkill()),runId:'separate-turn'}),false);
  assert.equal(applyChatSkillLoadEvent(run,event(loadedSkill())),true);
  assert.equal(applyChatSkillLoadEvent(run,event(loadedSkill())),false);
  assert.equal(applyChatSkillLoadEvent(run,event(loadedSkill('library-word-review','Review Word'))),true);
  // A status update that arrived without receipts cannot discard live evidence.
  const updated=mergeChatRunUpdate(run,{id:run.id,status:'running'});
  const snapshot=mergeChatRunUpdate(updated,{id:run.id,skillLoadReceipts:[loadedSkill('library-doc','Compare documents'),loadedSkill()]});
  const stale=mergeChatRunUpdate(snapshot,{id:run.id,skillLoadReceipts:[loadedSkill()]});
  paintHistory({timeline},[stale]);
  const notices=skillNotices(timeline);
  assert.deepEqual(notices.map(row=>row.textContent),['Skill loaded: Read a PDF for evidence','Skill loaded: Review Word','Skill loaded: Compare documents']);
  assert.equal(notices[0].parentElement.attributes.role,'status');
  assert.equal(descendants(timeline,node=>node.dataset.role==='assistant').length,0);
});

test('the reopened Chat timeline renders only projected skill receipt titles in their own turns',()=>{
  const unrelated=savedRun('no-skill');
  const secret='body-must-not-leave-receipt';
  const first=loadedSkill('example-skill','<em>Example skill</em>');
  const source=savedRun('saved-skill',{taskId:unrelated.taskId,status:'completed',output:'Final response',
    skillLoadReceipts:[{...first,body:secret},first,{...first,type:'skill_context_submitted',body:secret},{type:'tool.result',skillId:'search',title:'Search hit'}]});
  const reopened=projectFamily({runs:[unrelated,source]});
  assert.equal(JSON.stringify(reopened).includes(secret),false);
  assert.deepEqual(reopened.runs.find(run=>run.id===source.id).skillLoadReceipts,[first,{...first,type:'skill_context_submitted'}]);
  const timeline=fakeTimeline();
  paintHistory({timeline},reopened.runs);
  const [notice]=skillNotices(timeline);
  assert.equal(skillNotices(timeline).length,2);
  assert.equal(skillNotices(timeline)[1].textContent,'Bundled guidance sent: <em>Example skill</em>');
  assert.equal(notice.textContent,'Skill loaded: <em>Example skill</em>');
  assert.equal(notice.innerHTML,'');
  assert.equal(notice.parentElement.parentElement.dataset.runId,source.id);
  assert.equal(notice.parentElement.attributes.role,undefined);
});

test('a saved skill title is bounded without leaving half of a surrogate pair',()=>{
  const title='x'.repeat(199)+'\u{1F50E}'+'extra';
  const projected=projectFamily({runs:[savedRun('long-title',{skillLoadReceipts:[loadedSkill('skill-1',title)]})]}).runs[0];
  assert.equal(projected.skillLoadReceipts[0].title,'x'.repeat(199));
});

test('owner-edited accepted guidance is not labeled as bundled',()=>{
  const timeline=fakeTimeline();
  const edited={type:'skill_context_submitted',skillId:'library-what-makes-done',title:'What Makes Done',source:'user',sourceRevision:4};
  const run=projectFamily({runs:[savedRun('owner-skill',{skillLoadReceipts:[edited]})]}).runs[0];
  assert.deepEqual(run.skillLoadReceipts,[edited]);
  paintHistory({timeline},[run]);
  assert.equal(skillNotices(timeline)[0].textContent,'Owner-edited guidance sent: What Makes Done');
});

test('live and stored skill receipts retain the first 32 without evicting displayed evidence',()=>{
  const run=savedRun('many-skills',{status:'running',settled:false});
  for(let i=1;i<=33;i++){
    const added=applyChatSkillLoadEvent(run,{type:'agent.event',runId:run.id,data:loadedSkill('skill-'+i,'Title '+i)});
    assert.equal(added,i<=32);
  }
  const projected=projectFamily({runs:[run]}).runs[0];
  assert.equal(projected.skillLoadReceipts.length,32);
  assert.equal(projected.skillLoadReceipts[0].skillId,'skill-1');
  assert.equal(projected.skillLoadReceipts.at(-1).skillId,'skill-32');
});

test('transient Goal interruptions waiting for retry or followed by auto-continuation render calmly instead of fatal alerts',()=>{
  const retryNotes=timeline=>descendants(timeline,node=>node.className==='next-chat-retry-note');
  const first=projectFamily({runs:[savedRun('g1',{
    autonomy:{automatic:true},
    error:'OpenRouter · Free models: HTTP 500: The operation was aborted.',
    errorCode:'PROVIDER_SERVICE',
  })]}).runs[0];

  const waitingTimeline=fakeTimeline();
  paintHistory({timeline:waitingTimeline},[first],{goal:{status:'waiting',currentRunId:'g1'}});
  assert.equal(errors(waitingTimeline).length,0);
  assert.equal(retryNotes(waitingTimeline).length,1);
  assert.match(retryNotes(waitingTimeline)[0].textContent,/Goal Mode will retry automatically/);
  assert.doesNotMatch(waitingTimeline.textContent,/Send a follow-up to continue/);

  const second=projectFamily({runs:[savedRun('g2',{
    parentRunId:'g1',
    autonomy:{automatic:true},
    status:'completed',
    output:'Submitted LiveKit application.',
    nodes:{agent:{status:'completed',output:'Submitted LiveKit application.'}},
  })]}).runs[0];
  const recoveredTimeline=fakeTimeline();
  paintHistory({timeline:recoveredTimeline},[first,second],{goal:{status:'active',currentRunId:'g2'}});
  assert.equal(errors(recoveredTimeline).length,0);
  assert.equal(retryNotes(recoveredTimeline).length,1);
  assert.match(retryNotes(recoveredTimeline)[0].textContent,/Goal Mode continued automatically/);
  assert.match(recoveredTimeline.textContent,/Submitted LiveKit application/);

  const blockedTimeline=fakeTimeline();
  paintHistory({timeline:blockedTimeline},[first],{goal:{status:'blocked',currentRunId:'g1'}});
  assert.equal(errors(blockedTimeline).length,1,'blocked goals keep full alert');
  assert.equal(retryNotes(blockedTimeline).length,0);

  const authFailure=projectFamily({runs:[savedRun('auth',{
    autonomy:{automatic:true},
    error:'Invalid API key.',
    errorCode:'PROVIDER_AUTH',
  })]}).runs[0];
  const authTimeline=fakeTimeline();
  paintHistory({timeline:authTimeline},[authFailure],{goal:{status:'waiting',currentRunId:'auth'}});
  assert.equal(errors(authTimeline).length,1,'non-transient failures keep full alert');
});
