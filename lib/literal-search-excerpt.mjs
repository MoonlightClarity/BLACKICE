// Keep offsets in the original string, including when Unicode case folding changes length.
export function literalExcerpt(query, caseSensitive) {
  const pattern = new RegExp(query.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&'), caseSensitive ? 'u' : 'iu');
  return text => {
    const hit = pattern.exec(text);
    if (!hit) return null;
    const width = Math.max(500, hit[0].length);
    if (text.length <= width) return { text };
    const start = Math.max(0, Math.min(text.length - width, hit.index - Math.floor((width - hit[0].length) / 2)));
    return { text: text.slice(start, start + width), truncated: true, excerptStartChar: start, matchStartChar: hit.index };
  };
}
