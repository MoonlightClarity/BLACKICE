// Serialized into the observed frame. Native innerText uses Chromium's rendered
// text order across inline nodes. A non-rendered element instead returns raw
// textContent, so verify the root has a layout box before reading it.
export function renderedTextObservation(root, query, after, includeContext = false) {
  let rendered;
  try {
    if (!root?.getClientRects?.().length) return null;
    rendered = root.innerText;
  } catch {
    return null;
  }
  if (typeof rendered !== 'string') return null;
  if (query) {
    const literal = query.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
    const match = new RegExp(literal, 'iu').exec(rendered);
    if (!match) return null;
    const start = Math.max(0, match.index - 240);
    const end = Math.min(rendered.length, match.index + match[0].length + 900);
    return { text: includeContext ? rendered.slice(start, end) : match[0], match: { offset: match.index } };
  }
  const start = Math.min(after, rendered.length);
  let end = Math.min(start + 22000, rendered.length);
  if (end < rendered.length && /[\uD800-\uDBFF]/.test(rendered[end - 1]) &&
      /[\uDC00-\uDFFF]/.test(rendered[end])) end--;
  return {
    text: rendered.slice(start, end),
    textPage: { after: start, nextAfter: end < rendered.length ? end : null, totalChars: rendered.length },
  };
}
