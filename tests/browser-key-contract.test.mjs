import test from 'node:test';
import assert from 'node:assert/strict';
import { validDirectArguments } from '../lib/direct-execution-api.mjs';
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
