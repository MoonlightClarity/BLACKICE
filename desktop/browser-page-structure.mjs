// One opt-in snapshot shares these budgets across all captured frames.
// Bytes count the sum of UTF-8 JSON node-record sizes; depth starts at zero.
export const BROWSER_STRUCTURE_LIMITS = Object.freeze({
  maxNodes: 160, maxDepth: 20, maxBytes: 24000, maxScanned: 16000,
  maxTextCodeUnits: 160, maxAttributeCodeUnits: 120, maxAttributes: 12,
  byteUnit: 'UTF-8 bytes of JSON node records', scope: 'page',
});

// Serialized into the existing frame snapshot. No Node APIs or caller-authored
// code enter the renderer. Refs are copied only from this snapshot's controls.
export function browserPageStructure(root, { query = '', controls = [], refForElement, limits } = {}) {
  const encoder = new TextEncoder(), raw = [], byId = new Map(), reasons = new Set();
  const current = new Map(controls.map(control => [control.ref, control]));
  const needle = String(query).toLowerCase();
  let scanned = 0, usedBytes = 0;
  const clip = (value, max) => {
    const text = String(value ?? '').replace(/\s+/g, ' ').trim();
    if (text.length > max) reasons.add('field-length');
    return text.slice(0, max).replace(/[\uD800-\uDBFF]$/, '');
  };
  const attrNames = ['id','class','role','type','name','form','for','aria-label','aria-labelledby','aria-describedby','aria-controls','aria-expanded','aria-selected','aria-checked','aria-required','aria-disabled','aria-readonly','required','disabled','readonly'];
  function append(record, matches) {
    const node = { id: 's' + (raw.length + 1), ...record };
    const entry = { node, matches }; raw.push(entry); byId.set(node.id, entry);
    return node.id;
  }
  function walk(element, parentId, depth) {
    if (depth > limits.maxDepth) { reasons.add('depth'); return; }
    if (scanned >= limits.maxScanned) { reasons.add('scan'); return; }
    scanned++;
    if (!element?.tagName) return;
    const tag = String(element.tagName).toLowerCase();
    if (['script','style','noscript','template'].includes(tag)) return;
    const ref = refForElement?.(element), control = current.get(ref);
    const style = getComputedStyle(element);
    if ((style.display === 'none' || style.contentVisibility === 'hidden') && !control?.uploadOnly) return;
    const hidden = ['hidden','collapse'].includes(style.visibility) && !control?.uploadOnly;
    const record = { parentId, kind: 'element', tag };
    if (!hidden) {
      const role = control?.role || element.getAttribute?.('role');
      const name = control?.name;
      if (role) record.role = clip(role, 40);
      if (name) record.name = clip(name, limits.maxTextCodeUnits);
      if (control && typeof ref === 'string') record.ref = ref;
      const attributes = {};
      // A button group can expose its current choice via ARIA or a site-defined
      // state attribute. Capture only small enumerated states, never arbitrary data.
      const stateAttributes = role === 'button' && control ? ['aria-pressed','data-state','data-active','data-selected','data-checked'] : [];
      for (const key of [...stateAttributes,...attrNames]) {
        const value = element.getAttribute?.(key);
        if (value === null || value === undefined) continue;
        if (key === 'aria-pressed' && !['true','false','mixed'].includes(value)) continue;
        if (key.startsWith('data-') && !/^(?:|true|false|mixed|on|off|active|inactive|checked|unchecked|selected|unselected|indeterminate|open|closed)$/i.test(value)) continue;
        if (Object.keys(attributes).length >= limits.maxAttributes) { reasons.add('attributes'); break; }
        attributes[key] = clip(value, limits.maxAttributeCodeUnits);
      }
      if (Object.keys(attributes).length) record.attributes = attributes;
      // Field contents remain in the existing flat-control view. A structure
      // record never reads .value or aggregates descendant form contents.
      if (!['input','textarea','select','option'].includes(tag) && !element.isContentEditable) {
        let directText = '';
        for (const child of element.childNodes || []) {
          if (child.nodeType === 3) directText += ' ' + String(child.textContent || '');
          if (directText.length > limits.maxTextCodeUnits * 4) { reasons.add('field-length'); break; }
        }
        const text = clip(directText, limits.maxTextCodeUnits);
        if (text) record.text = text;
      }
    }
    const matches = !needle || !!control || (!hidden && [record.name, record.text, ...Object.values(record.attributes || {})].some(value => String(value || '').toLowerCase().includes(needle)));
    const id = append(record, matches);
    if (style.display === 'none' || style.contentVisibility === 'hidden') return;
    const shadow = element.shadowRoot;
    if (shadow) {
      if (depth + 1 > limits.maxDepth) reasons.add('depth');
      else if (scanned >= limits.maxScanned) reasons.add('scan');
      else {
        scanned++;
        const shadowId = append({ parentId: id, kind: 'shadow-root' }, !needle);
        for (const child of shadow.children || []) walk(child, shadowId, depth + 2);
      }
    }
    for (const child of element.children || []) walk(child, id, depth + 1);
  }
  if (root) walk(root, null, 0);
  const selected = new Set();
  for (const entry of raw) {
    if (!entry.matches) continue;
    const chain = []; let cursor = entry;
    while (cursor && !selected.has(cursor.node.id)) {
      chain.unshift(cursor.node);
      cursor = cursor.node.parentId === null ? null : byId.get(cursor.node.parentId);
    }
    if (!chain.length) continue;
    const bytes = chain.reduce((sum, node) => sum + encoder.encode(JSON.stringify(node)).byteLength, 0);
    if (selected.size + chain.length > limits.maxNodes) { reasons.add('nodes'); continue; }
    if (usedBytes + bytes > limits.maxBytes) { reasons.add('bytes'); continue; }
    for (const node of chain) selected.add(node.id);
    usedBytes += bytes;
  }
  const nodes = raw.filter(entry => selected.has(entry.node.id)).map(entry => entry.node);
  return {
    nodes, truncated: reasons.size > 0, ...(reasons.size ? { reasons: [...reasons] } : {}),
    limits: { ...limits, scope: 'remaining-page', depthRoot: 0, shadowRoots: 'open' },
    used: { nodes: nodes.length, bytes: usedBytes, scanned },
  };
}
