import { StringDecoder } from 'node:string_decoder';

// Some JSON-RPC peers use readline, which also treats U+2028 and U+2029 as delimiters.
export function encodeJsonRpcLine(message) {
  return JSON.stringify(message).replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029') + '\n';
}

// JSON-RPC stdio frames end at LF. Unicode separators inside JSON strings are data.
export function readJsonRpcLines(input, onLine) {
  const decoder = new StringDecoder('utf8');
  const parts = [];
  let closed = false;

  function accept(text) {
    let start = 0;
    let end;
    while (!closed && (end = text.indexOf('\n', start)) !== -1) {
      parts.push(text.slice(start, end));
      const line = parts.join('');
      parts.length = 0;
      onLine(line.endsWith('\r') ? line.slice(0, -1) : line);
      start = end + 1;
    }
    if (!closed && start < text.length) parts.push(text.slice(start));
  }
  function onData(chunk) {
    accept(decoder.write(chunk));
  }
  function onEnd() {
    accept(decoder.end());
    if (!closed && parts.length) onLine(parts.join(''));
    close();
  }
  function close() {
    closed = true;
    parts.length = 0;
    input.off('data', onData);
    input.off('end', onEnd);
    input.pause();
  }

  input.on('end', onEnd);
  input.on('data', onData);
  return { close };
}
