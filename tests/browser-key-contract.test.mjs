import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { BROWSER_TOOL, normalizeBrowserFillRequest } from '../lib/browser.mjs';
import { DirectExecutionAPI, validDirectArguments } from '../lib/direct-execution-api.mjs';
import { preparePressRequest, browserPressKeySchema, browserKeyboardModifiersSchema, browserPressArgumentsSchema } from '../lib/browser-key-contract.mjs';

// Check the advertised contract through the project's actual schema validator.
const accepts = validDirectArguments;
const accepted = args => accepts(args.key, browserPressKeySchema) &&
  (args.modifiers === undefined || accepts(args.modifiers, browserKeyboardModifiersSchema)) &&
  accepts(args, browserPressArgumentsSchema);

test('shared press preparation preserves trusted printable events and named editing keys', () => {
  for (const [args, expected] of [
    [{ key: 'x' }, { key: 'x', code: 'KeyX', modifiers: 0, text: 'x' }],
    [{ key: 'x', modifiers: ['Shift'] }, { key: 'X', code: 'KeyX', modifiers: 8, text: 'X' }],
    [{ key: '?' }, { key: '?', code: 'Slash', modifiers: 8, text: '?' }],
    [{ key: '1', modifiers: ['Shift'] }, { key: '!', code: 'Digit1', modifiers: 8, text: '!' }],
    [{ key: 'Space' }, { key: ' ', code: 'Space', modifiers: 0, text: ' ' }],
  ]) {
    const plan = preparePressRequest(args);
    for (const [key, value] of Object.entries(expected)) assert.equal(plan.printable[key], value);
  }
  const edit = preparePressRequest({ key: 'PageDown', modifiers: ['Alt', 'Control', 'Meta', 'Shift'] });
  assert.equal(edit.key, 'PageDown'); assert.equal(edit.modifiers, 15); assert.equal(edit.printable, null);
  assert.equal(edit.keys.PageDown.windowsVirtualKeyCode, 34);
});

test('named key case aliases share schema admission, native events and operation identity', () => {
  const direct = new DirectExecutionAPI({ dataDir: tmpdir(), allowedRoot: tmpdir() }).tools()
    .find(tool => tool.name === 'blackice_browser_action').inputSchema;
  const target = { action: 'press', browser: 'relay', tabId: 'one',
    expectedUrl: 'https://example.test/', expectedDocumentId: 'one:1' };
  for (const [alias, canonical, modifiers] of [
    ['ENTER', 'Enter'], ['ARROWDOWN', 'ArrowDown'], ['sPaCe', 'Space'],
    ['pAgEuP', 'PageUp', []], ['aRrOwLeFt', 'ArrowLeft', ['Shift', 'Ctrl']],
  ]) {
    const args = { ...target, key: alias, ...(modifiers ? { modifiers } : {}) };
    const expected = { ...args, key: canonical };
    assert.equal(accepts({ ...args, observationMode: 'initial' }, BROWSER_TOOL.inputSchema), true, alias);
    assert.equal(accepts({ ...args, requestId: 'key-case' }, direct), true, alias);
    assert.deepEqual(preparePressRequest(args), preparePressRequest(expected), alias);
    assert.deepEqual(normalizeBrowserFillRequest(args), normalizeBrowserFillRequest(expected), alias);
    assert.equal(args.key, alias);
  }
  for (const key of ['X', 'A']) {
    const args = { ...target, key };
    assert.equal(preparePressRequest(args).printable.text, key);
    assert.deepEqual(normalizeBrowserFillRequest(args), args);
  }
  for (const key of ['ENTERX', 'Bac\u212Aspace']) {
    const args = { ...target, key };
    assert.equal(accepts({ ...args, observationMode: 'initial' }, BROWSER_TOOL.inputSchema), false);
    assert.equal(accepts({ ...args, requestId: 'key-case' }, direct), false);
    assert.throws(() => preparePressRequest(args), { code: 'BROWSER_VALIDATION', inputDispatched: false });
    assert.deepEqual(normalizeBrowserFillRequest(args), args);
  }
});

test('select-all and shift-tab aliases retain their exact normalized event plan', () => {
  for (const key of ['Ctrl+A', 'control + a', 'cTrL  +  A']) {
    const plan = preparePressRequest({ key });
    assert.equal(plan.rawKey, 'a'); assert.equal(plan.key, 'A'); assert.equal(plan.modifiers, 2); assert.equal(plan.printable, null);
  }
  for (const key of ['Cmd+A', 'Command + a', 'Meta+A']) assert.equal(preparePressRequest({ key }).modifiers, 4);
  const tab = preparePressRequest({ key: 'sHiFt + tAb' });
  assert.equal(tab.rawKey, 'Tab'); assert.equal(tab.modifiers, 8); assert.equal(tab.printable, null);
});

test('invalid press arguments fail before any input and do not share mutable key plans', () => {
  for (const args of [
    { key: '' }, { key: 'Ctrl+V' }, { key: 'Shift+UnsupportedKey' }, { key: 'ab' }, { key: 'é' }, { key: '😀' },
    { key: 'c', modifiers: ['Control'] }, { key: 'a', modifiers: ['Alt'] }, { key: 'A', modifiers: ['Alt', 'Meta'] },
    { key: 'Tab', modifiers: ['Shift', 'Shift'] }, { key: 'Enter', modifiers: ['Super'] },
    { key: 'Ctrl+A', modifiers: ['Control'] }, { key: 'Shift+Tab', modifiers: ['Shift'] },
  ]) {
    assert.throws(() => preparePressRequest(args), { code: 'BROWSER_VALIDATION', actionDispatched: false, inputDispatched: false });
    assert.equal(accepted(args), false, JSON.stringify(args));
  }
  const first = preparePressRequest({ key: 'Enter' });
  first.keys.Enter.code = 'changed externally';
  assert.equal(preparePressRequest({ key: 'Enter' }).keys.Enter.code, 'Enter');
});

test('advertised press arguments match all legally typed legacy modifier combinations', () => {
  const modifierSets = [[]];
  const permutations = (prefix, remaining) => {
    for (const value of remaining) {
      const next = [...prefix, value]; modifierSets.push(next);
      permutations(next, remaining.filter(item => item !== value));
    }
  };
  permutations([], ['Alt', 'Control', 'Meta', 'Shift']);
  const keys = [...Array.from({ length: 95 }, (_, index) => String.fromCharCode(index + 32)),
    'Enter', 'Tab', 'Escape', 'Backspace', 'Delete', 'Home', 'End', 'PageUp', 'PageDown',
    'ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Space',
    'Ctrl+A', 'Control + a', 'Cmd+A', 'Command+A', 'Meta+A', 'Shift+Tab', 'shift + TAB',
    'Ctrl+C', 'Esc', 'Return', 'F1', 'Arrowdown', 'hello', 'é'];
  let checked = 0;
  for (const key of keys) for (const modifiers of [undefined, ...modifierSets]) {
    const args = { key, ...(modifiers === undefined ? {} : { modifiers }) };
    let valid = true; try { preparePressRequest(args); } catch { valid = false; }
    assert.equal(accepted(args), valid, JSON.stringify(args)); checked++;
  }
  assert.ok(checked > 8000);
  for (const modifiers of [null, 'Control', {}, ['Control', 'Control'], ['Unsupported']])
    assert.equal(accepted({ key: 'Enter', modifiers }), false);
  for (const key of [null, 1, {}, []]) assert.equal(accepted({ key }), false);
});

test('named chords enforce distinct modifier groups in every order across both tool catalogs', () => {
  const direct = new DirectExecutionAPI({ dataDir: tmpdir(), allowedRoot: tmpdir() }).tools()
    .find(tool => tool.name === 'blackice_browser_action').inputSchema;
  const identity = { action: 'press', browser: 'relay', tabId: 'one',
    expectedUrl: 'https://example.test/', expectedDocumentId: 'one:1' };
  const groups = [['Alt', 'Option'], ['Control', 'Ctrl'], ['Meta', 'Cmd', 'Command'], ['Shift']];
  let orders = [[]];
  for (let length = 1; length <= groups.length; length++) {
    orders = orders.flatMap(order => groups.map((_, index) => [...order, index]));
    for (const order of orders) {
      const names = order.map((group, i) => groups[group][i % groups[group].length]);
      const key = [...names, 'ArrowDown'].join('+');
      const distinct = new Set(order).size === order.length;
      const args = { ...identity, key };
      assert.equal(accepts({ ...args, observationMode: 'initial' }, BROWSER_TOOL.inputSchema), distinct, key);
      assert.equal(accepts({ ...args, requestId: 'chord-test' }, direct), distinct, key);
      if (distinct) {
        assert.equal(preparePressRequest({ key }).modifiers, order.reduce((mask, group) => mask | (1 << group), 0), key);
      } else {
        assert.throws(() => preparePressRequest({ key }), { code: 'BROWSER_VALIDATION' }, key);
      }
    }
  }
});

test('advertised key schemas exclude repeated alias groups even when other modifiers intervene', () => {
  for (const key of ['Control + Shift + Option + cTrL + Tab', 'Option\u2003+ Ctrl + aLt + ArrowDown', 'Meta + Cmd + Home']) {
    assert.equal(accepts(key, browserPressKeySchema), false, key);
    assert.equal(accepts({key}, browserPressArgumentsSchema), false, key);
    assert.throws(() => preparePressRequest({key}), {code:'BROWSER_VALIDATION'});
  }
});

test('named and select-all chords retain ECMAScript whitespace at separators', () => {
  for (const space of ['\t', '\v', '\f', '\r\n', '\u00a0', '\u1680', '\u2003', '\u2028', '\u2029', '\u202f', '\u205f', '\u3000', '\ufeff']) {
    for (const [key, mask] of [
      ['Ctrl' + space + '+' + space + 'A', 2],
      [['Command', 'Option', 'Shift', 'Tab'].join(space + '+' + space), 13],
    ]) {
      assert.equal(accepted({ key }), true, JSON.stringify(key));
      assert.equal(preparePressRequest({ key }).modifiers, mask);
    }
  }
});
