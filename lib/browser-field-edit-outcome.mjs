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

// Telephone presentation may add punctuation, but it must preserve every
// digit and the international-prefix marker. Extensions and arbitrary text
// are not formatting and must not be silently discarded.
function telephoneValue(value) {
  return /^\+?[\d ().\t\u00a0-]+$/.test(value) && /\d/.test(value)
    ? value.replace(/[ ().\t\u00a0-]/g, '') : undefined;
}
const numericSpinbutton = observed => observed.type === 'text' && observed.role === 'spinbutton';
const operativeMaximum = observed => ['text','search','tel','url','email','password','textarea'].includes(observed.type)
  && Number.isSafeInteger(observed.maxLength) && observed.maxLength >= 0 ? observed.maxLength : undefined;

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
    if (['number','tel','contenteditable'].includes(observed.type) || numericSpinbutton(observed)) return unknown;
  } else {
    if (actual === wanted) return {};
    if (action === 'fill' && observed.type === 'number') {
      const numeric = decimalValue(wanted);
      if (numeric !== undefined && numeric === decimalValue(actual)) return {};
    }
    if (action === 'fill') {
      let kind;
      if (observed.type === 'tel') {
        const telephone = telephoneValue(wanted);
        if (telephone !== undefined && telephone === telephoneValue(actual)) kind = 'telephone-formatting';
      } else if (numericSpinbutton(observed) && /^-?\d+$/.test(wanted) && /^-?\d+$/.test(actual)
        && decimalValue(wanted) === decimalValue(actual)) kind = 'spinbutton-integer-formatting';
      if (kind) return { ...dispatched, fieldNormalization: { kind, requestedCharacters: wanted.length, observedCharacters: observed.length } };
    }
    if (observed.type === 'contenteditable' && observed.textContent === wanted && observed.textLength === wanted.length) {
      // CSS case transforms and the empty editing placeholder can change
      // innerText. Structural line breaks may represent a genuine difference.
      if (!wanted || !/[\r\n]/.test(actual)) return {};
      return unknown;
    }
  }
  const maxLength = operativeMaximum(observed);
  const truncated = action === 'fill' && maxLength !== undefined && wanted.length > maxLength
    && observed.length === maxLength && actual.length === maxLength && actual === wanted.slice(0, maxLength);
  const lengthHint = truncated
    ? `Input was dispatched, but the control retained only its declared ${maxLength}-character limit (requested ${wanted.length}; observed ${observed.length}). Rewrite the value within this limit before replacing it; do not repeat the unchanged input.`
    : null;
  return { ...dispatched, success: false, code: 'BROWSER_FIELD_VALUE_DIFFERENT',
    fieldValueState: 'different',
    ...(truncated ? { fieldLengthLimit: { maxLength, requestedCharacters: wanted.length, observedCharacters: observed.length }, fieldEditHint: lengthHint } : {}),
    error: lengthHint || 'Input was dispatched. The same control showed a different value after the page handled the edit. Inspect the field and its validation before repeating the input.',
    ...(action === 'fill' ? { receipt: { ...receipt, filled: false } } : {}) };
}
