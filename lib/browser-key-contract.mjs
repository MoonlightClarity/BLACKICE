// Shared pure keyboard contract for model admission and the native driver.
const error = message => new Error(message);
const capacityError = (message, code) => Object.assign(error(message), { code, actionDispatched: false });
const caseInsensitive = text => [...text].map(char => /[a-z]/i.test(char) ? '[' + char.toLowerCase() + char.toUpperCase() + ']' : char).join('');
// Use ECMAScript's whitespace set explicitly: Go's \s omits several valid separators.
const chordWhitespace = '[\\t-\\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]*';
const chordSeparator = chordWhitespace + '\\+' + chordWhitespace;
const selectAllPattern = '^(?:' + ['Ctrl', 'Control', 'Cmd', 'Command', 'Meta'].map(caseInsensitive).join('|') + ')' + chordSeparator + '[aA]$';
const selectAllShortcut = new RegExp(selectAllPattern);
const EDITING_KEYS = { Enter: { code: 'Enter', windowsVirtualKeyCode: 13 }, Tab: { code: 'Tab', windowsVirtualKeyCode: 9 }, Escape: { code: 'Escape', windowsVirtualKeyCode: 27 }, Backspace: { code: 'Backspace', windowsVirtualKeyCode: 8 }, Delete: { code: 'Delete', windowsVirtualKeyCode: 46 }, Home: { code: 'Home', windowsVirtualKeyCode: 36 }, End: { code: 'End', windowsVirtualKeyCode: 35 }, PageUp: { code: 'PageUp', windowsVirtualKeyCode: 33 }, PageDown: { code: 'PageDown', windowsVirtualKeyCode: 34 }, ArrowDown: { code: 'ArrowDown', windowsVirtualKeyCode: 40 }, ArrowUp: { code: 'ArrowUp', windowsVirtualKeyCode: 38 }, ArrowLeft: { code: 'ArrowLeft', windowsVirtualKeyCode: 37 }, ArrowRight: { code: 'ArrowRight', windowsVirtualKeyCode: 39 }, Space: { code: 'Space', windowsVirtualKeyCode: 32 }, A: { code: 'KeyA', windowsVirtualKeyCode: 65 } };

const INPUT_MODIFIERS = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };
const MODIFIER_NAMES = {Alt:['Alt','Option'],Control:['Control','Ctrl'],Meta:['Meta','Cmd','Command'],Shift:['Shift']};
const modifierAliases=Object.fromEntries(Object.entries(MODIFIER_NAMES).flatMap(([name,spellings])=>spellings.map(spelling=>[spelling,name])));
const namedKeys=Object.keys(EDITING_KEYS).filter(key=>key!=='A');
const namedKeySpellings = new Map(namedKeys.map(name => [name.toLowerCase(), name]));
const namedKeySchema = {type:'string', pattern:'^(?:' + namedKeys.map(caseInsensitive).join('|') + ')$'};
const modifierGroups = Object.values(MODIFIER_NAMES).map(spellings =>
  '(?:' + spellings.map(caseInsensitive).join('|') + ')');
const namedShortcutPattern = '^(?:(?:' + modifierGroups.join('|') + ')' + chordSeparator + '){1,4}'
  + '(?:' + namedKeys.map(caseInsensitive).join('|') + ')$';
const namedShortcut = new RegExp(namedShortcutPattern);

// The positive grammar checks every token. Between two copies of a modifier
// group there can be at most two other tokens, each terminated by a plus.
const repeatedModifierPattern = '(?:^|\\+)' + chordWhitespace + '(?:' + modifierGroups.map(group =>
  group + chordSeparator + '(?:[^+]*\\+){0,2}' + chordWhitespace + group
).join('|') + ')' + chordSeparator;
const namedChordSchema = {type:'string', pattern:namedShortcutPattern, not:{type:'string', pattern:repeatedModifierPattern}};
const modifierSpellings=names=>names.reduce((rows,name)=>rows.flatMap(row=>MODIFIER_NAMES[name].map(spelling=>[...row,spelling])),[[]]);
function modifierArraySchema(names,{selectAll=false}={}){
  return {type:'array',maxItems:names.length,uniqueItems:true,items:{type:'string',enum:names.flatMap(name=>MODIFIER_NAMES[name])},
    anyOf:modifierSpellings(names).map(spellings=>({type:'array',uniqueItems:true,items:{type:'string',enum:spellings},
      ...(selectAll?{anyOf:[
        {type:'array',minItems:1,maxItems:1,items:{type:'string',enum:spellings.filter(name=>name!=='Shift')}},
        {type:'array',minItems:2,maxItems:3,items:{type:'string',enum:spellings}},
      ]}:{})}))};
}
export function keyboardModifiers(value) {
  if (value === undefined) return 0;
  if (!Array.isArray(value) || value.length > 4 || value.some(item => typeof item!=='string'||!Object.hasOwn(modifierAliases,item)))
    throw error('Use Alt, Control, Meta or Shift; Option, Ctrl, Cmd and Command are aliases.');
  const canonical=value.map(item=>modifierAliases[item]);
  if(new Set(canonical).size!==canonical.length)throw error('Use each keyboard modifier once, including aliases.');
  return canonical.reduce((mask, item) => mask | INPUT_MODIFIERS[item], 0);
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
  // Aliases describe the same native key plan; they never add a new shortcut.
  const supplied=String(args.key||'');
  const selectAll=selectAllShortcut.exec(supplied),chord=namedShortcut.exec(supplied);
  if((selectAll||chord)&&Array.isArray(args.modifiers)&&args.modifiers.length)
    throw capacityError('Use either a supported shortcut spelling or key and modifiers, not both.','BROWSER_VALIDATION');
  const parts=chord?supplied.split(/\s*\+\s*/):null;
  const suppliedKey = parts ? parts.at(-1) : supplied;
  // Fold ASCII letters only, matching the catalog grammar and preserving printable keys.
  const spelling = suppliedKey.replace(/[A-Z]/g, letter => letter.toLowerCase());
  const rawKey = selectAll ? 'a' : namedKeySpellings.get(spelling) ?? suppliedKey;
  const key=rawKey.toLowerCase()==='a'?'A':rawKey;
  const effectiveModifiers=selectAll?[/^(?:Ctrl|Control)/i.test(supplied)?'Control':'Meta']:
    chord?parts.slice(0,-1).map(part=>modifierAliases[Object.keys(modifierAliases).find(name=>name.toLowerCase()===part.toLowerCase())]):args.modifiers;
  const modifiers=keyboardModifiers(effectiveModifiers);
  const keys = Object.fromEntries(Object.entries(EDITING_KEYS).map(([name, value]) => [name, { ...value }]));
  // Modified shortcuts never insert their letter. Preserve Control/Meta+A and
  // reject other modified printable shortcuts before any native event.
  const printable = modifiers & 7 ? null : printableKeyEvent(rawKey === 'Space' ? ' ' : rawKey, modifiers);
  if (!printable && (!Object.hasOwn(keys, key) || key === 'A' && (!(modifiers & 6) || modifiers & 1)))
    throw capacityError('Use one printable character, a supported editing/navigation key, or key: a with modifiers: [Control] or [Meta] to select all. Use type or fill for longer text.', 'BROWSER_VALIDATION');
  return {rawKey,key,modifiers,keys,printable};
  } catch(cause) {
    throw Object.assign(cause,{code:'BROWSER_VALIDATION',actionDispatched:false,inputDispatched:false});
  }
}


/** Canonical request identity for aliases; invalid requests keep their original evidence. */
export function normalizeBrowserPressRequest(args){
  if(args?.action!=='press'||typeof args.key!=='string')return args;
  let plan;
  try{plan=preparePressRequest(args);}catch(cause){if(cause?.code==='BROWSER_VALIDATION')return args;throw cause;}
  const key=plan.key==='A'&&(plan.modifiers&6)?'a':plan.rawKey;
  const modifiers=Object.keys(INPUT_MODIFIERS).filter(name=>plan.modifiers&INPUT_MODIFIERS[name]);
  // Printable key plans may infer Shift from the character itself. Preserve that
  // existing spelling; aliases only affect named keys and explicit modifiers.
  const suppliedModifiers = args.modifiers;
  const explicitModifiers = suppliedModifiers !== undefined || modifiers.length ? modifiers : undefined;
  if(key===args.key&&JSON.stringify(explicitModifiers)===JSON.stringify(suppliedModifiers))return args;
  const {modifiers:originalModifiers,...rest}=args;
  return {...rest,key,...(explicitModifiers!==undefined?{modifiers:explicitModifiers}:{})};
}

export const browserPressKeySchema = Object.freeze({
  type:'string',
  description:'For press, use one printable ASCII character, a named editing/navigation key, a named-key chord such as Ctrl+Enter or Control+Shift+Tab, or Ctrl+A/Control+A/Cmd+A/Command+A/Meta+A (named keys and chords are case insensitive). Ctrl=Control, Cmd/Command=Meta, Option=Alt. Do not combine chord spelling with modifiers or repeat equivalent modifiers. Control/Meta+A selects all; other modified printable shortcuts are unsupported. Use fill or type for longer text.',
  anyOf:[
    {type:'string',minLength:1,maxLength:1,pattern:'^[\\x20-\\x7e]$'},
    namedKeySchema,
    {type:'string',pattern:selectAllPattern},
    namedChordSchema,
  ],
});
export const browserKeyboardModifiersSchema=Object.freeze(modifierArraySchema(['Alt','Control','Meta','Shift']));
// Each schema branch chooses one spelling per canonical modifier. Unique items
// then reject duplicate alias groups as well as duplicate literal spellings.
const selectAllModifiersSchema=modifierArraySchema(['Control','Meta','Shift'],{selectAll:true});
export const browserPressArgumentsSchema = Object.freeze({
  type: 'object',
  anyOf: [
    { type: 'object', properties: { key: namedKeySchema,
      modifiers: browserKeyboardModifiersSchema }, required: ['key'] },
    { type: 'object', properties: { key: { type: 'string', minLength: 1, maxLength: 1, pattern: '^[\\x20-\\x7e]$' },
      modifiers: { type: 'array', maxItems: 1, items: { type: 'string', enum: ['Shift'] } } }, required: ['key'] },
    { type: 'object', properties: { key: { type: 'string', enum: ['a', 'A'] }, modifiers: selectAllModifiersSchema },
      required: ['key', 'modifiers'] },
    { type: 'object', properties: { key: { type: 'string', anyOf: [
        { type: 'string', pattern: selectAllPattern }, namedChordSchema] },
      modifiers: { type: 'array', maxItems: 0, items: { type: 'string' } } }, required: ['key'] },
  ],
});
