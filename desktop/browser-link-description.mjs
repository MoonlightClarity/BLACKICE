// Serialized into the observed frame. Keep only complete, explicitly associated
// descriptions. An adjacent caption or a neighbouring link is not its source.
export function browserLinkDescription(anchor, allowedText) {
  const value = anchor.getAttribute('aria-describedby');
  if (!value || value.length > 200) return;
  const ids = value.trim().split(/\s+/);
  if (ids.length > 3 || new Set(ids).size !== ids.length) return;

  const root = anchor.getRootNode();
  const parts = [];
  let remainingNodes = 24, remainingText = 200;
  const forbidden = '[hidden],[inert],[aria-hidden="true"],input,textarea,select,button,[contenteditable]:not([contenteditable="false"])';
  const visible = node => node.checkVisibility({opacityProperty:true,visibilityProperty:true,contentVisibilityAuto:true});
  const clipped = node => {
    const style = getComputedStyle(node);
    return style.clipPath !== 'none' || style.clip !== 'auto' || style.maskImage !== 'none';
  };
  // CSS clip and mask can hide laid-out text that checkVisibility accepts.
  function permitted(node) {
    if (!visible(node)) return false;
    let depth = 0;
    for (let ancestor = node; ancestor; ancestor = ancestor.assignedSlot || ancestor.parentElement || ancestor.getRootNode().host) {
      if (++depth > 64 || ancestor.matches(forbidden) || clipped(ancestor)) return false;
    }
    return true;
  }
  if (!permitted(anchor) || anchor.isContentEditable) return;
  for (const id of ids) {
    const target = root.getElementById(id);
    if (!target || root.querySelectorAll('#' + CSS.escape(id)).length !== 1 || !permitted(target)) return;
    const nodes = [target];
    while (nodes.length) {
      const node = nodes.pop();
      if (--remainingNodes < 0) return;
      if (node.nodeType === 3) {
        remainingText -= node.length;
        if (remainingText < 0) return;
      } else if (node.nodeType === 1) {
        if (!['SPAN','P','DIV','DD','SMALL','EM','STRONG','B','I','ABBR'].includes(node.tagName) ||
            node.shadowRoot || node.isContentEditable || node.tabIndex >= 0 || node.hasAttribute('role') ||
            node.matches(forbidden) || clipped(node) || !visible(node) ||
            node.childNodes.length > remainingNodes - nodes.length) return;
        nodes.push(...node.childNodes);
      } else if (node.nodeType !== 8) return;
    }
    const box = target.getBoundingClientRect();
    if (!(box.width > 1 && box.height > 1)) return;
    const text = target.innerText?.replace(/\s+/g,' ').trim();
    if (!text) return;
    parts.push(text);
  }
  return allowedText(parts.join(' '));
}
