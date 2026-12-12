// Injected into the observed frame. Nearby text is a description of the DOM
// layout and is kept separate from accessible names and browser validation.
export function browserFieldContext(el, accessibleName = '', isEditingHost) {
  const role = el.getAttribute?.('role');
  const editing = Boolean(el?.isContentEditable && (typeof isEditingHost === 'function' ? isEditingHost(el) : true));
  const widgetRole = ['textbox', 'searchbox', 'combobox'].includes(role);
  if (!['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName) && !editing && !widgetRole
      || ['hidden', 'submit', 'reset', 'button', 'image'].includes(el.type)) return;
  const context = {};
  for (const [attribute, key] of [['id', 'domId'], ['name', 'domName']]) {
    const value = el.getAttribute(attribute);
    if (value && value.length <= 200) context[key] = value;
  }
  const ownPlaceholder = el.getAttribute?.('placeholder') || el.getAttribute?.('aria-placeholder') || el.getAttribute?.('data-placeholder') || '';
  const nestedPlaceholderEl = !ownPlaceholder && (editing || widgetRole)
    ? el.querySelector?.('[data-placeholder],[aria-placeholder]') : null;
  const nestedPlaceholder = nestedPlaceholderEl
    ? (nestedPlaceholderEl.getAttribute('data-placeholder') || nestedPlaceholderEl.getAttribute('aria-placeholder') || '') : '';
  const placeholder = String(ownPlaceholder || nestedPlaceholder).replace(/\s+/g, ' ').trim().slice(0, 200);
  if (placeholder && placeholder !== accessibleName) context.placeholder = placeholder;

  // Named controls need their stable DOM identity even when their accessible
  // label is present. Avoid the expensive caption walk for those controls.
  if (accessibleName || placeholder) return Object.keys(context).length ? context : undefined;

  // Allow a small tree of plain, rendered caption text. Never read another
  // field's value, select options, an interactive subtree, or hidden prose.
  function captionText(caption) {
    const parts = [];
    let nodes = 0, characters = 0;
    function collect(node) {
      if (++nodes > 32) return false;
      if (node.nodeType === 3) {
        const value = node.textContent || '';
        characters += value.length;
        if (characters > 300) return false;
        parts.push(value);
        return true;
      }
      if (node.nodeType === 8) return true;
      if (!['DIV','SPAN','LABEL','P','B','STRONG','EM','I','SMALL','SUP','ABBR'].includes(node.tagName)
          || node.shadowRoot || node.isContentEditable || node.tabIndex >= 0 || node.getAttribute('role')
          || node.getAttribute('onclick') !== null || typeof node.onclick === 'function') return false;
      if (node.tagName === 'LABEL' && ((node.control && node.control !== el)
          || (node.htmlFor && node.htmlFor !== el.id))) return false;
      const style = getComputedStyle(node);
      if (node.hidden || style.display === 'none' || ['hidden','collapse'].includes(style.visibility)
          || style.contentVisibility === 'hidden' || style.opacity === '0') return false;
      for (const child of node.childNodes) if (!collect(child)) return false;
      return true;
    }
    const box = caption.getBoundingClientRect();
    if (!(box.width > 0 && box.height > 0) || !collect(caption)) return '';
    return parts.join('').replace(/\s+/g, ' ').trim();
  }

  // Move only through a single-control branch. A container with two children
  // can contribute its first child only when the second is that exact branch.
  // parentElement stops at the current document or shadow root.
  let branch = el;
  for (let depth = 0; depth < 4; depth++) {
    const parent = branch.parentElement;
    if (!parent || !['DIV', 'SPAN', 'LI', 'TD'].includes(parent.tagName)
        || parent.childNodes.length > 12
        || [...parent.childNodes].some(node => node.nodeType === 3 && /\S/.test(node.textContent))) break;
    const children = parent.children;
    if (children.length === 2 && children[1] === branch) {
      const precedingText = captionText(children[0]);
      if (precedingText) context.precedingText = precedingText;
      break;
    }
    if (children.length !== 1 || children[0] !== branch) break;
    branch = parent;
  }
  return Object.keys(context).length ? context : undefined;
}
