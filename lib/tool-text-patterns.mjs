// ECMAScript whitespace encoded for both JavaScript and Go regular expressions.
// The non-ASCII string escapes become literal code points in the wire pattern.
const whitespace = '\\x09-\\x0d\\x20\\xa0' + '\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';

export const nonblankTextPattern = '^[^\\x00]*[^\\x00' + whitespace + '][^\\x00]*$';
export const nonblankSingleLinePattern = '^[^\\r\\n\\x00]*[^\\x00' + whitespace + '][^\\r\\n\\x00]*$';
