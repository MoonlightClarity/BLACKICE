export function browserVisuallyHiddenCheckable(el) {
  if (!el?.isConnected || el.tagName !== 'INPUT' || !['checkbox', 'radio'].includes(el.type)) return false;
  const box = el.getBoundingClientRect?.();
  if (!box || !(box.width > 0 && box.height > 0)) return true;
  if (box.width <= 1.5 && box.height <= 1.5) return true;
  const style = el.ownerDocument?.defaultView?.getComputedStyle?.(el);
  if (!style) return false;
  return style.clip === 'rect(0px, 0px, 0px, 0px)' || style.clipPath === 'inset(50%)'
    || (style.opacity === '0' && box.width <= 2 && box.height <= 2);
}

// Renderer-only. Only a native association can supply a pointer surface for
// an input without a usable box. The observed ref still belongs to the input.
export function browserCheckableLabel(input, hit) {
  if (input?.tagName !== 'INPUT' || !['checkbox', 'radio'].includes(input.type) || !input.isConnected
    || input.matches(':disabled') || input.closest('[hidden], [inert], [aria-hidden="true"], [aria-disabled="true"]')) return null;

  let visibleLabel = null;
  for (const label of input.labels || []) {
    if (label.control !== input || !label.isConnected || label.getRootNode() !== input.getRootNode()
      || label.closest('[hidden], [inert], [aria-hidden="true"], [aria-disabled="true"]')) continue;
    const style = input.ownerDocument.defaultView.getComputedStyle(label);
    const box = label.getBoundingClientRect();
    if (!(box.width > 0 && box.height > 0) || style.display === 'none' || style.visibility !== 'visible'
      || style.pointerEvents === 'none' || !label.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    if (visibleLabel) return null;
    visibleLabel = label;
  }
  if (!visibleLabel || hit === undefined) return visibleLabel;

  // HTML label activation excludes interactive descendants. A terms link,
  // button or separately focusable widget is never a hit for this input.
  const node = hit?.nodeType === 3 ? hit.parentElement : hit;
  if (!node?.isConnected || !visibleLabel.contains(node)) return null;
  for (let current = node; current !== visibleLabel; current = current.parentElement) {
    if (!current || current.matches('a, button, input, select, textarea, label, summary, iframe, audio[controls], video[controls], [tabindex], [contenteditable]:not([contenteditable="false"]), [role="link"], [role="button"], [role="checkbox"], [role="radio"], [role="switch"]')) return null;
  }
  return visibleLabel;
}
