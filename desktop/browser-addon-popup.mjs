const rectangle = (value, name) => {
  if (!value || !['x', 'y', 'width', 'height'].every(key => Number.isFinite(value[key]))
      || value.width <= 0 || value.height <= 0) throw new TypeError('Provide a valid ' + name + ' rectangle.');
  return value;
};
const clamp = (value, minimum, maximum) => Math.max(minimum, Math.min(maximum, value));

/** DOM rectangles are CSS pixels. Window/display geometry already uses DIPs:
 * multiply only the shell's page zoom, never devicePixelRatio or display scale. */
export function addonAnchorToDip(rect, zoomFactor = 1) {
  rectangle(rect, 'add-on anchor');
  if (!Number.isFinite(zoomFactor) || zoomFactor <= 0) throw new TypeError('Provide a positive shell zoom factor.');
  return Object.fromEntries(['x', 'y', 'width', 'height'].map(key => [key, rect[key] * zoomFactor]));
}

export function addonPopupBounds({ contentBounds, anchorRect, popupSize, workArea, alignment = '', margin = 8, gap = 5 }) {
  rectangle(contentBounds, 'host content'); rectangle(anchorRect, 'add-on anchor'); rectangle(workArea, 'display work area');
  if (!popupSize || ![popupSize.width, popupSize.height].every(value => Number.isFinite(value) && value > 0)
      || !Number.isFinite(margin) || margin < 0 || !Number.isFinite(gap) || gap < 0)
    throw new TypeError('Provide a positive popup size and nonnegative spacing.');
  const insetX = Math.min(margin, Math.max(0, (workArea.width - 1) / 2));
  const insetY = Math.min(margin, Math.max(0, (workArea.height - 1) / 2));
  const left = Math.ceil(workArea.x + insetX), top = Math.ceil(workArea.y + insetY);
  const right = Math.max(left + 1, Math.floor(workArea.x + workArea.width - insetX));
  const bottom = Math.max(top + 1, Math.floor(workArea.y + workArea.height - insetY));
  const width = Math.min(Math.ceil(popupSize.width), right - left);
  const height = Math.min(Math.ceil(popupSize.height), bottom - top);
  const anchorLeft = contentBounds.x + anchorRect.x, anchorRight = anchorLeft + anchorRect.width;
  const anchorTop = contentBounds.y + anchorRect.y, anchorBottom = anchorTop + anchorRect.height;
  const alignLeft = anchorLeft, alignRight = anchorRight - width;
  const preferredX = String(alignment).includes('right') ? alignLeft : alignRight;
  const alternateX = preferredX === alignLeft ? alignRight : alignLeft;
  const fitsX = value => value >= left && value + width <= right;
  let x = fitsX(preferredX) ? preferredX : fitsX(alternateX) ? alternateX : preferredX;
  const below = anchorBottom + gap, above = anchorTop - gap - height;
  const preferredY = String(alignment).includes('top') ? above : below;
  const alternateY = preferredY === above ? below : above;
  const fitsY = value => value >= top && value + height <= bottom;
  let y = fitsY(preferredY) ? preferredY : fitsY(alternateY) ? alternateY : preferredY;
  x = clamp(Math.round(x), left, right - width); y = clamp(Math.round(y), top, bottom - height);
  return { x, y, width, height };
}

/** Adapt the pinned popup's native geometry events before it is shown.
 * Preferred content minima are converted to outer native window bounds. */
export function bindAddonPopupGeometry(popup, { screen } = {}) {
  const window = popup?.browserWindow, host = popup?.parent;
  if (!window || !host || !screen || typeof screen.getDisplayNearestPoint !== 'function')
    throw new TypeError('Add-on popup geometry needs its native host, window, and screen.');
  let disposed = false, preferredSize = null;
  const live = () => !disposed && !window.isDestroyed() && !host.isDestroyed();
  const boundsFor = (size = preferredSize) => {
    const outer = window.getBounds(), client = size ? window.getContentBounds() : null;
    // Chromium's preferred size is a content minimum and can truncate a
    // fractional layout pixel. Native window borders consume additional space.
    const popupSize = size ? {
      width: size.width + Math.max(0, outer.width - client.width) + 1,
      height: size.height + Math.max(0, outer.height - client.height) + 1,
    } : outer;
    const contentBounds = host.getContentBounds(), anchorRect = popup.anchorRect;
    const point = { x: Math.round(contentBounds.x + anchorRect.x + anchorRect.width / 2),
      y: Math.round(contentBounds.y + anchorRect.y + anchorRect.height / 2) };
    const display = screen.getDisplayNearestPoint(point);
    return addonPopupBounds({ contentBounds, anchorRect, popupSize, workArea: display.workArea, alignment: popup.alignment });
  };
  const reposition = () => {
    if (!live()) return;
    const next = boundsFor(), current = window.getBounds();
    if (['x', 'y', 'width', 'height'].some(key => next[key] !== current[key])) window.setBounds(next);
  };
  const willResize = size => {
    if (!live()) return;
    preferredSize = { width: size.width, height: size.height };
    const next = boundsFor(size); size.width = next.width; size.height = next.height;
  };
  const willMove = position => {
    if (!live()) return;
    const next = boundsFor(); position.x = next.x; position.y = next.y;
  };
  function dispose() {
    if (disposed) return; disposed = true;
    popup.off('will-resize', willResize); popup.off('will-move', willMove); popup.off('resized', reposition);
    host.off('move', reposition); host.off('resize', reposition); host.off('closed', dispose);
    screen.off('display-metrics-changed', reposition); window.off('closed', dispose);
  }
  popup.on('will-resize', willResize); popup.on('will-move', willMove); popup.on('resized', reposition);
  host.on('move', reposition); host.on('resize', reposition); host.once('closed', dispose);
  screen.on('display-metrics-changed', reposition); window.once('closed', dispose);
  reposition();
  return dispose;
}
