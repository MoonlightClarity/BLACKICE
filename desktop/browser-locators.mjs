// Playwright-style semantic locators and Set-of-Marks (SoM) overlay helpers.
// Executed cleanly inside the driver and observed renderer frames.

/** Choose one concrete match from cross-frame semantic locator candidates. */
export function selectLocatorMatch(candidates, locator) {
  if (!Array.isArray(candidates) || !candidates.length) {
    return {
      error: {
        code: 'BROWSER_LOCATOR_NOT_FOUND',
        message: 'No visible control matched the supplied locator on the current page. Take a snapshot or inspect with broader criteria.',
        actionDispatched: false,
        inputDispatched: false,
      },
    };
  }
  if (Number.isInteger(locator?.nth)) {
    if (locator.nth < 0 || locator.nth >= candidates.length) {
      return {
        error: {
          code: 'BROWSER_LOCATOR_NOT_FOUND',
          message: `Locator matched ${candidates.length} control(s), so nth:${locator.nth} is out of range.`,
          actionDispatched: false,
          inputDispatched: false,
          candidates: candidates.slice(0, 8),
        },
      };
    }
    return { match: candidates[locator.nth] };
  }
  if (candidates.length === 1) return { match: candidates[0] };
  const exactHits = candidates.filter(candidate => candidate.exactMatch === true);
  if (exactHits.length === 1) return { match: exactHits[0] };
  const enabledHits = (exactHits.length > 1 ? exactHits : candidates).filter(candidate => !candidate.disabled);
  if (enabledHits.length === 1) return { match: enabledHits[0] };
  return {
    error: {
      code: 'BROWSER_LOCATOR_AMBIGUOUS',
      message: `Locator matched ${candidates.length} controls. Supply locator.nth or a more specific name/within scope, or pass an observed ref.`,
      actionDispatched: false,
      inputDispatched: false,
      candidates: candidates.slice(0, 8).map((candidate, index) => ({
        nth: index,
        ref: candidate.ref,
        frame: candidate.frame,
        role: candidate.role,
        name: candidate.name,
        ...(candidate.placeholder ? { placeholder: candidate.placeholder } : {}),
        withinDialog: candidate.withinDialog,
        withinMain: candidate.withinMain,
        inViewport: candidate.inViewport,
        disabled: candidate.disabled,
      })),
    },
  };
}

/** Find and register matching controls inside one renderer frame (walking open shadow DOMs). */
export function resolveLocatorInFrame(key, prefix, locator, describeControl, associatedFileInput, controlRole, observeFieldContext, checkableLabel, isEditingHost, visuallyHiddenCheckable) {
  let state = globalThis[key];
  if (!state || state.document !== document || state.prefix !== prefix) {
    state = globalThis[key] = { document, prefix, documentId: Math.random().toString(36).slice(2), elements: new Map(), identities: new Map(), descriptors: new WeakMap(), ids: new WeakMap(), next: 0 };
  }
  const normalize = value => String(value ?? '').replace(/\s+/g, ' ').trim();
  const exact = locator?.exact === true;
  const matchesText = (candidateValue, wanted) => {
    if (!wanted) return true;
    const cand = normalize(candidateValue).toLowerCase();
    const target = normalize(wanted).toLowerCase();
    return exact ? cand === target : cand.includes(target);
  };
  const matchesRole = (actualRole, tag, el, wantedRole) => {
    if (!wantedRole) return true;
    const wanted = normalize(wantedRole).toLowerCase();
    const actual = normalize(actualRole).toLowerCase();
    if (actual === wanted) return true;
    if (wanted === 'textbox' && (actual === 'searchbox' || tag === 'TEXTAREA' || (el.isContentEditable && isEditingHost?.(el)))) return true;
    return false;
  };
  const inDialogScope = element => {
    const seen = new Set();
    for (let node = element; node && seen.size < 128 && !seen.has(node); node = node.assignedSlot || node.parentNode || node.host) {
      seen.add(node);
      if (node.nodeType !== 1) continue;
      const r = node.getAttribute?.('role');
      if (node.tagName === 'DIALOG' && node.open) return true;
      if (r === 'dialog' || r === 'alertdialog') return true;
      if (node.hasAttribute?.('popover')) { try { if (node.matches(':popover-open')) return true; } catch {} }
    }
    return false;
  };
  const inMainScope = element => {
    if (inDialogScope(element)) return true;
    const seen = new Set();
    for (let node = element; node && seen.size < 128 && !seen.has(node); node = node.assignedSlot || node.parentNode || node.host) {
      seen.add(node);
      if (node.nodeType !== 1) continue;
      if (node.tagName === 'MAIN' || node.getAttribute?.('role') === 'main') return true;
    }
    return false;
  };

  const results = [];
  const visited = new Set();
  let scanned = 0;
  const walk = root => {
    for (const el of root?.children || []) {
      if (!el?.tagName || visited.has(el)) continue;
      visited.add(el);
      if (++scanned > 60000 || results.length >= 64) return;
      if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'].includes(el.tagName)) continue;
      const style = getComputedStyle(el);
      const associatedUpload = associatedFileInput?.(el) === true;
      if (style.display === 'none' && !associatedUpload) continue;
      if (style.visibility === 'hidden' && !associatedUpload) {
        if (el.shadowRoot) walk(el.shadowRoot);
        walk(el);
        continue;
      }

      const role = controlRole(el);
      const editor = isEditingHost?.(el) === true;
      const structuralContainer = /^(main|navigation|region|list|listitem|article|group|presentation|none|rowgroup|table|grid|document|application)$/.test(role || '');
      const control = ((Boolean(role) && (locator?.role ? true : !structuralContainer)) || editor || (el.tabIndex >= 0 && !structuralContainer)) && el !== document.body && el !== document.documentElement;
      if (control) {
        const nativeBox = el.getBoundingClientRect();
        const labelSurface = nativeBox && (visuallyHiddenCheckable ? visuallyHiddenCheckable(el) : !(nativeBox.width > 0 && nativeBox.height > 0))
          ? checkableLabel?.(el) : null;
        const box = labelSurface ? labelSurface.getBoundingClientRect() : nativeBox;
        const uploadOnly = associatedUpload && (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || !box || !(box.width > 0 || box.height > 0));
        if (uploadOnly || (box && box.width > 0 && box.height > 0)) {
          const inViewport = Boolean(box && box.right > 0 && box.bottom > 0 && box.left < innerWidth && box.top < innerHeight);
          const withinDialog = inDialogScope(el);
          const withinMain = inMainScope(el);
          const scopeOk = !locator.within || (locator.within === 'dialog' ? withinDialog : locator.within === 'main' ? withinMain : locator.within === 'viewport' ? inViewport : true);
          if (scopeOk) {
            const effectiveRole = role || (editor ? 'textbox' : 'element');
            if (matchesRole(effectiveRole, el.tagName, el, locator.role)) {
              const identity = describeControl(el, role);
              const label = identity[3] || '';
              const fieldContext = observeFieldContext?.(el, label, isEditingHost);
              const placeholder = el.getAttribute?.('placeholder') || el.getAttribute?.('aria-placeholder') || el.getAttribute?.('data-placeholder') || fieldContext?.placeholder || '';
              const visibleText = editor || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) ? label : normalize(el.textContent || label);
              const labelPool = [label, fieldContext?.precedingText || '', placeholder].filter(Boolean).join(' ');
              const okName = matchesText(label, locator.name);
              const okText = matchesText(visibleText, locator.text);
              const okLabel = matchesText(labelPool, locator.label);
              const okPlaceholder = matchesText(placeholder, locator.placeholder);
              if (okName && okText && okLabel && okPlaceholder) {
                const descriptor = JSON.stringify(identity);
                let ref = state.ids.get(el);
                if (!ref || state.descriptors.get(el) !== descriptor || (state.checkableLabels?.get(el) || null) !== (labelSurface || null)) {
                  if (ref) { state.elements.delete(ref); state.identities.delete(ref); }
                  if (labelSurface) (state.checkableLabels ||= new WeakMap()).set(el, labelSurface);
                  else state.checkableLabels?.delete(el);
                  ref = `${prefix}:${state.documentId}:${++state.next}`;
                  state.ids.set(el, ref);
                  state.descriptors.set(el, descriptor);
                }
                state.elements.delete(ref);
                state.elements.set(ref, el);
                state.identities.set(ref, descriptor);
                const exactTarget = locator.name || locator.text || locator.label || locator.placeholder || '';
                const normExact = normalize(exactTarget).toLowerCase();
                const exactMatch = Boolean(normExact && [label, visibleText, placeholder].some(v => normalize(v).toLowerCase() === normExact));
                results.push({
                  ref,
                  role: effectiveRole,
                  name: label.slice(0, 300),
                  tag: el.tagName.toLowerCase(),
                  ...(placeholder ? { placeholder: String(placeholder).slice(0, 200) } : {}),
                  disabled: Boolean(el.disabled || el.matches?.(':disabled') || el.getAttribute('aria-disabled') === 'true'),
                  withinDialog,
                  withinMain,
                  inViewport,
                  exactMatch,
                });
              }
            }
          }
        }
      }
      if (el.shadowRoot) walk(el.shadowRoot);
      walk(el);
    }
  };
  if (document.documentElement) walk(document.documentElement);
  return results;
}

/** Paint temporary Set-of-Marks badges over visible viewport controls and register their refs. */
export function paintScreenshotMarksInFrame(key, prefix, scope, describeControl, associatedFileInput, pointerHitMatches, controlRole, checkableLabel, isEditingHost, visuallyHiddenCheckable) {
  document.querySelector('[data-blackice-mark-overlay="1"]')?.remove();
  let state = globalThis[key];
  if (!state || state.document !== document || state.prefix !== prefix) {
    state = globalThis[key] = { document, prefix, documentId: Math.random().toString(36).slice(2), elements: new Map(), identities: new Map(), descriptors: new WeakMap(), ids: new WeakMap(), next: 0 };
  }
  const inDialogScope = element => {
    const seen = new Set();
    for (let node = element; node && seen.size < 128 && !seen.has(node); node = node.assignedSlot || node.parentNode || node.host) {
      seen.add(node);
      if (node.nodeType !== 1) continue;
      const r = node.getAttribute?.('role');
      if (node.tagName === 'DIALOG' && node.open || r === 'dialog' || r === 'alertdialog') return true;
      if (node.hasAttribute?.('popover')) { try { if (node.matches(':popover-open')) return true; } catch {} }
    }
    return false;
  };
  const inMainScope = element => {
    if (inDialogScope(element)) return true;
    const seen = new Set();
    for (let node = element; node && seen.size < 128 && !seen.has(node); node = node.assignedSlot || node.parentNode || node.host) {
      seen.add(node);
      if (node.nodeType === 1 && (node.tagName === 'MAIN' || node.getAttribute?.('role') === 'main')) return true;
    }
    return false;
  };

  const candidates = [];
  const visited = new Set();
  let scanned = 0;
  const walk = root => {
    for (const el of root?.children || []) {
      if (!el?.tagName || visited.has(el)) continue;
      visited.add(el);
      if (++scanned > 40000 || candidates.length >= 80) return;
      if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'].includes(el.tagName)) continue;
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') {
        if (style.visibility === 'hidden') {
          if (el.shadowRoot) walk(el.shadowRoot);
          walk(el);
        }
        continue;
      }
      const role = controlRole(el);
      const editor = isEditingHost?.(el) === true;
      const containerRole = /^(dialog|alertdialog|menu|menubar|listbox|tablist|toolbar|tree|grid|table|main|navigation|region|list|listitem|article|group|presentation|none|rowgroup|heading|document|application)$/.test(role || '');
      const control = ((Boolean(role) && !containerRole) || editor || (el.tabIndex >= 0 && !containerRole)) && el !== document.body && el !== document.documentElement;
      if (control && !el.disabled && !el.matches?.(':disabled') && el.getAttribute('aria-disabled') !== 'true') {
        const nativeBox = el.getBoundingClientRect();
        const labelSurface = nativeBox && (visuallyHiddenCheckable ? visuallyHiddenCheckable(el) : !(nativeBox.width > 0 && nativeBox.height > 0))
          ? checkableLabel?.(el) : null;
        const box = labelSurface ? labelSurface.getBoundingClientRect() : nativeBox;
        const surface = labelSurface || el;
        if (box && box.width > 1 && box.height > 1 && box.right > 2 && box.bottom > 2 && box.left < innerWidth - 2 && box.top < innerHeight - 2) {
          const scopeOk = !scope || scope === 'all' || scope === 'viewport'
            || (scope === 'dialog' ? inDialogScope(el) : scope === 'main' ? inMainScope(el) : true);
          if (scopeOk) {
            const cx = Math.max(1, Math.min(innerWidth - 2, (Math.max(0, box.left) + Math.min(innerWidth, box.right)) / 2));
            const cy = Math.max(1, Math.min(innerHeight - 2, (Math.max(0, box.top) + Math.min(innerHeight, box.bottom)) / 2));
            const hit = document.elementFromPoint(cx, cy);
            const hitOk = hit && (pointerHitMatches(el, hit, { x: cx, y: cy }) || (labelSurface && checkableLabel(el, hit) === labelSurface) || surface.contains?.(hit));
            if (hitOk) {
              const identity = describeControl(el, role);
              const descriptor = JSON.stringify(identity);
              let ref = state.ids.get(el);
              if (!ref || state.descriptors.get(el) !== descriptor || (state.checkableLabels?.get(el) || null) !== (labelSurface || null)) {
                if (ref) { state.elements.delete(ref); state.identities.delete(ref); }
                if (labelSurface) (state.checkableLabels ||= new WeakMap()).set(el, labelSurface);
                else state.checkableLabels?.delete(el);
                ref = `${prefix}:${state.documentId}:${++state.next}`;
                state.ids.set(el, ref);
                state.descriptors.set(el, descriptor);
              }
              state.elements.delete(ref);
              state.elements.set(ref, el);
              state.identities.set(ref, descriptor);
              candidates.push({
                mark: candidates.length + 1,
                ref,
                role: role || (editor ? 'textbox' : 'element'),
                name: String(identity[3] || '').slice(0, 140),
                box: {
                  x: Math.round(Math.max(0, box.left)),
                  y: Math.round(Math.max(0, box.top)),
                  width: Math.round(Math.min(innerWidth - Math.max(0, box.left), box.width)),
                  height: Math.round(Math.min(innerHeight - Math.max(0, box.top), box.height)),
                },
              });
            }
          }
        }
      }
      if (el.shadowRoot) walk(el.shadowRoot);
      walk(el);
    }
  };
  if (document.documentElement) walk(document.documentElement);
  if (!candidates.length) return [];

  const overlay = document.createElement('div');
  overlay.setAttribute('data-blackice-mark-overlay', '1');
  overlay.setAttribute('aria-hidden', 'true');
  overlay.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;margin:0;padding:0;border:0;background:transparent;';
  for (const item of candidates) {
    const outline = document.createElement('div');
    outline.style.cssText = `position:fixed;left:${item.box.x}px;top:${item.box.y}px;width:${Math.max(4, item.box.width)}px;height:${Math.max(4, item.box.height)}px;box-sizing:border-box;border:1.5px solid #ff5722;border-radius:3px;pointer-events:none;`;
    const badge = document.createElement('span');
    const bx = Math.max(0, Math.min(innerWidth - 28, item.box.x));
    const by = Math.max(0, item.box.y >= 16 ? item.box.y - 16 : item.box.y);
    badge.textContent = String(item.mark);
    badge.style.cssText = `position:fixed;left:${bx}px;top:${by}px;background:#111111;color:#ffd54f;border:1px solid #ff5722;font:700 11px/14px ui-monospace,Consolas,monospace;padding:0 4px;border-radius:3px;pointer-events:none;white-space:nowrap;`;
    overlay.appendChild(outline);
    overlay.appendChild(badge);
  }
  (document.documentElement || document.body)?.appendChild(overlay);
  return candidates;
}

/** Remove temporary Set-of-Marks overlay after capture. */
export function clearScreenshotMarksInFrame() {
  document.querySelector('[data-blackice-mark-overlay="1"]')?.remove();
}
