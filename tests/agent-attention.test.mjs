import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createAgentAttention } from '../desktop/agent-attention.mjs';

function fixture(states = {}) {
  const engine = Object.assign(new EventEmitter(), { runs:[], listRuns() { return this.runs; } });
  const conversations = { states }, shown = [], blocks = [];
  let watching = false;
  class Notification extends EventEmitter {
    static isSupported() { return true; }
    constructor(options) { super(); this.options = options; }
    show() { shown.push(this.options.title); }
  }
  const attention = createAgentAttention({ engine, conversations, Notification, isWatching:() => watching,
    powerSaveBlocker:{start:type => { blocks.push(type); return 1; }, stop:() => blocks.push('stop')}, setTimer:() => null, clearTimer:() => {} });
  const update = (id, goal) => { states[id] = {goal}; engine.emit('event', {type:'goal.updated', data:{conversationId:id, goal}}); };
  return { attention, engine, shown, blocks, update, watch:value => { watching = value; } };
}

test('the computer stays awake only while runs or enabled Goals are pending', () => {
  const f = fixture();
  assert.deepEqual(f.blocks, []);
  f.update('a', {status:'waiting'});
  f.update('a', {status:'completed'});
  f.engine.runs = [{status:'running'}]; f.attention.refresh();
  f.engine.runs = []; f.attention.refresh();
  assert.deepEqual(f.blocks, ['prevent-app-suspension', 'stop', 'prevent-app-suspension', 'stop']);
});

test('Goal outcomes notify once, not for saved history, own pauses or a focused window', () => {
  const f = fixture({ old:{goal:{status:'completed'}} });
  f.update('old', {status:'completed'});
  f.update('a', {status:'active'});
  f.update('a', {status:'blocked'});
  f.update('a', {status:'blocked'});
  f.update('b', {status:'paused'});
  f.update('c', {status:'paused', deadlineExpiredAt:'2026-12-13T00:00:00.000Z'});
  f.watch(true);
  f.update('d', {status:'completed'});
  assert.deepEqual(f.shown, ['Goal is blocked', 'Goal reached its stop time']);
  f.attention.stop();
  assert.equal(f.engine.listenerCount('event'), 0);
});
