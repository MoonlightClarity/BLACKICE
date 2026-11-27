// Shared pure keyboard contract for model admission and the native driver.
const error = message => new Error(message);
const capacityError = (message, code) => Object.assign(error(message), { code, actionDispatched: false });
const caseInsensitive = text => [...text].map(char => /[a-z]/i.test(char) ? '[' + char.toLowerCase() + char.toUpperCase() + ']' : char).join('');
const selectAllPattern = '^(?:' + ['Ctrl', 'Control', 'Cmd', 'Command', 'Meta'].map(caseInsensitive).join('|') + ')\\s*\\+\\s*[aA]$';
const shiftTabPattern = '^' + caseInsensitive('Shift') + '\\s*\\+\\s*' + caseInsensitive('Tab') + '$';
const selectAllShortcut = new RegExp(selectAllPattern);
const shiftTabShortcut = new RegExp(shiftTabPattern);
const EDITING_KEYS = { Enter: { code: 'Enter', windowsVirtualKeyCode: 13 }, Tab: { code: 'Tab', windowsVirtualKeyCode: 9 }, Escape: { code: 'Escape', windowsVirtualKeyCode: 27 }, Backspace: { code: 'Backspace', windowsVirtualKeyCode: 8 }, Delete: { code: 'Delete', windowsVirtualKeyCode: 46 }, Home: { code: 'Home', windowsVirtualKeyCode: 36 }, End: { code: 'End', windowsVirtualKeyCode: 35 }, PageUp: { code: 'PageUp', windowsVirtualKeyCode: 33 }, PageDown: { code: 'PageDown', windowsVirtualKeyCode: 34 }, ArrowDown: { code: 'ArrowDown', windowsVirtualKeyCode: 40 }, ArrowUp: { code: 'ArrowUp', windowsVirtualKeyCode: 38 }, ArrowLeft: { code: 'ArrowLeft', windowsVirtualKeyCode: 37 }, ArrowRight: { code: 'ArrowRight', windowsVirtualKeyCode: 39 }, Space: { code: 'Space', windowsVirtualKeyCode: 32 }, A: { code: 'KeyA', windowsVirtualKeyCode: 65 } };
const INPUT_MODIFIERS = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };
export function keyboardModifiers(value) {
  if (value === undefined) return 0;
  if (!Array.isArray(value) || value.length > 4 || new Set(value).size !== value.length || value.some(item => !Object.hasOwn(INPUT_MODIFIERS, item))) throw error('Use the supported keyboard modifiers: Alt, Control, Meta or Shift.');
  return value.reduce((mask, item) => mask | INPUT_MODIFIERS[item], 0);
}
export function printableKeyEvent(value, modifiers) {
  let entry;
  if (/^[a-z]$/i.test(value)) entry = [value.toLowerCase(), value.toUpperCase(), 'Key' + value.toUpperCase(), value.toUpperCase().charCodeAt(0)];
  else {
    const pairs = [
      ...Array.from('0123456789', (key, index) => [key, ')!@#$%^&*('[index], 'Digit' + key, 48 + index]),
      [' ', ' ', 'Space', 32], ['`', '~', 'Backquote', 192], ['-', '_', 'Minus', 189], ['=', '+', 'Equal', 187],
      ['[', '{', 'BracketLeft', 219], [']', '}', 'BracketRight', 221], ['\\', '|', 'Backslash', 220],
      [';', ':', 'Semicolon', 186], ["'", '"', 'Quote', 222], [',', '<', 'Comma', 188],
      ['.', '>', 'Period', 190], ['/', '?', 'Slash', 191],
    ];
    entry = pairs.find(([plain, shifted]) => value === plain || value === shifted);
  }
  if (!entry) return null;
  const [plain, shifted, code, windowsVirtualKeyCode] = entry;
  const text = modifiers & 8 ? shifted : value;
  return { key: text, code, windowsVirtualKeyCode, modifiers: modifiers | (text !== plain ? 8 : 0), text, unmodifiedText: text };
}
export function preparePressRequest(args) {
  try {
  // Common single-chord spellings are equivalent to the existing structured
  // key/modifiers contract. Only supported shortcuts are normalized here;
  // arbitrary chords remain rejected before any page input.
  const supplied=String(args.key||'');
  const selectAll=selectAllShortcut.exec(supplied);
  const shiftTab=shiftTabShortcut.exec(supplied);
  if((selectAll||shiftTab)&&Array.isArray(args.modifiers)&&args.modifiers.length)throw capacityError('Use either a supported shortcut spelling or key and modifiers, not both.','BROWSER_VALIDATION');
  const rawKey=selectAll?'a':shiftTab?'Tab':supplied;
  const key=rawKey.toLowerCase()==='a'?'A':rawKey;
  const effectiveModifiers=selectAll?[/^(?:Ctrl|Control)/i.test(supplied)?'Control':'Meta']:shiftTab?['Shift']:args.modifiers;
  const modifiers=keyboardModifiers(effectiveModifiers);
  const keys = Object.fromEntries(Object.entries(EDITING_KEYS).map(([name, value]) => [name, { ...value }]));
  // Printable press delivers the full trusted keyboard sequence. Bulk fill
  // and type retain their efficient insertion path. Modified shortcuts must
  // never also insert their letter; preserve the existing Control/Meta+A
  // contract and reject other modified printable shortcuts.
  const printable = modifiers & 7 ? null : printableKeyEvent(rawKey === 'Space' ? ' ' : rawKey, modifiers);
  if (!printable && (!Object.hasOwn(keys, key) || key === 'A' && (!(modifiers & 6) || modifiers & 1))) throw capacityError('Use one printable character, a supported editing/navigation key, or key: a with modifiers: [Control] or [Meta] to select all. Use type or fill for longer text.', 'BROWSER_VALIDATION');
  return {rawKey,key,modifiers,keys,printable};
  } catch(cause) {
    throw Object.assign(cause,{code:'BROWSER_VALIDATION',actionDispatched:false,inputDispatched:false});
  }
}

export const browserPressKeySchema = Object.freeze({
  type: 'string',
  description: 'For press, use one printable ASCII character, a named editing/navigation key, Ctrl+A/Control+A/Cmd+A/Command+A/Meta+A, or Shift+Tab (aliases are case insensitive). Supply modifiers separately for other supported key forms; do not combine a shortcut spelling with modifiers. Control/Meta+A selects all; other modified printable shortcuts are unsupported. Use fill or type for longer text.',
  anyOf: [
    { type: 'string', minLength: 1, maxLength: 1, pattern: '^[\\x20-\\x7e]$' },
    { type: 'string', enum: Object.keys(EDITING_KEYS) },
    { type: 'string', pattern: selectAllPattern },
    { type: 'string', pattern: shiftTabPattern },
  ],
});
export const browserKeyboardModifiersSchema = Object.freeze({
  type: 'array', maxItems: 4, uniqueItems: true,
  items: { type: 'string', enum: Object.keys(INPUT_MODIFIERS) },
});

// Explicit types keep the model schema and the direct/native validators aligned.
// Unique choices of two or three Control/Meta/Shift modifiers necessarily include
// Control or Meta; the single-modifier case excludes Shift alone.
const selectAllModifiersSchema = {
  type: 'array', uniqueItems: true,
  items: { type: 'string', enum: ['Control', 'Meta', 'Shift'] },
  anyOf: [
    { type: 'array', minItems: 1, maxItems: 1, items: { type: 'string', enum: ['Control', 'Meta'] } },
    { type: 'array', minItems: 2, maxItems: 3, items: { type: 'string', enum: ['Control', 'Meta', 'Shift'] } },
  ],
};
export const browserPressArgumentsSchema = Object.freeze({
  type: 'object',
  anyOf: [
    { type: 'object', properties: { key: { type: 'string', enum: Object.keys(EDITING_KEYS).filter(key => key !== 'A') },
      modifiers: browserKeyboardModifiersSchema }, required: ['key'] },
    { type: 'object', properties: { key: { type: 'string', minLength: 1, maxLength: 1, pattern: '^[\\x20-\\x7e]$' },
      modifiers: { type: 'array', maxItems: 1, items: { type: 'string', enum: ['Shift'] } } }, required: ['key'] },
    { type: 'object', properties: { key: { type: 'string', enum: ['a', 'A'] }, modifiers: selectAllModifiersSchema },
      required: ['key', 'modifiers'] },
    { type: 'object', properties: { key: { type: 'string', anyOf: [
        { type: 'string', pattern: selectAllPattern }, { type: 'string', pattern: shiftTabPattern }] },
      modifiers: { type: 'array', maxItems: 0, items: { type: 'string' } } }, required: ['key'] },
  ],
});
