// Compare only a settled observation of the exact originally edited ref.
// Native field value sanitization may change the representation of valid input.
function comparableValue(type, value, multiple) {
  if (type === 'textarea' || type === 'contenteditable') return value.replace(/\r\n?/g, '\n');
  if (['text', 'search', 'tel', 'url', 'email', 'password'].includes(type)) {
    const singleLine = value.replace(/[\r\n]/g, '');
    const trimASCII = part => part.replace(/^[\t\f ]+|[\t\f ]+$/g, '');
    if (type === 'email' && multiple) return singleLine.split(',').map(trimASCII).join(',');
    if (type === 'email' || type === 'url') return trimASCII(singleLine);
    return singleLine;
  }
  return value;
}

function decimalValue(value) {
  const parts = /^(-?)(\d*)(?:\.(\d+))?(?:[eE]([+-]?\d{1,4}))?$/.exec(value);
  if (!parts || !parts[2] && !parts[3]) return undefined;
  const fraction = parts[3] || '';
  const digits = (parts[2] + fraction).replace(/^0+/, '');
  if (!digits) return '0';
  const coefficient = digits.replace(/0+$/, '');
  return parts[1] + coefficient + 'e' + (Number(parts[4] || 0) - fraction.length + digits.length - coefficient.length);
}

export function browserFieldEditOutcome(action, expected, observed, receipt) {
  const dispatched = { actionDispatched: true, inputDispatched: true };
  const unknown = { ...dispatched, fieldValueState: 'unobserved',
    fieldEditHint: 'Input was dispatched. The resulting value of the original control could not be verified. Inspect the current page before repeating the edit.' };
  if (!observed || typeof expected !== 'string') return unknown;
  const wanted = action === 'fill' ? comparableValue(observed.type, expected, observed.multiple) : expected;
  const actual = observed.value;
  if (actual.length < observed.length) {
    if (wanted.length === observed.length && wanted.startsWith(actual)) return unknown;
    // Numeric equivalence and rendered rich text require the complete value.
    if (['number','contenteditable'].includes(observed.type)) return unknown;
  } else {
    if (actual === wanted) return {};
    if (action === 'fill' && observed.type === 'number') {
      const numeric = decimalValue(wanted);
      if (numeric !== undefined && numeric === decimalValue(actual)) return {};
    }
    if (observed.type === 'contenteditable' && observed.textContent === wanted && observed.textLength === wanted.length) {
      // CSS case transforms and the empty editing placeholder can change
      // innerText. Structural line breaks may represent a genuine difference.
      if (!wanted || !/[\r\n]/.test(actual)) return {};
      return unknown;
    }
  }
  return { ...dispatched, success: false, code: 'BROWSER_FIELD_VALUE_DIFFERENT',
    fieldValueState: 'different', error: 'Input was dispatched. The same control showed a different value after the page handled the edit. Inspect the field and its validation before repeating the input.',
    ...(action === 'fill' ? { receipt: { ...receipt, filled: false } } : {}) };
}
