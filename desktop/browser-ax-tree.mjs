// Accessibility-tree snapshot helpers for complex JS/React/Shadow-DOM SPAs.
// Uses CDP Accessibility.getFullAXTree to find interactive controls directly
// without wasting budget on thousands of decorative wrapper DOM nodes.

const INTERACTIVE_AX_ROLES = new Set([
  'button', 'link', 'textbox', 'searchbox', 'combobox', 'checkbox', 'radio',
  'switch', 'option', 'menuitem', 'menuitemcheckbox', 'menuitemradio',
  'tab', 'slider', 'spinbutton', 'listbox', 'menu', 'treeitem',
  'disclosureTriangle', 'dialog', 'alertdialog',
]);

const DIALOG_ROLES = new Set(['dialog', 'alertdialog']);

function axProp(node, name) {
  const entry = node?.properties?.find(prop => prop?.name === name);
  return entry?.value?.value;
}

/** Select, prioritize, and bound interactive/semantic AX nodes cleanly in JS. */
export function selectAccessibilityCandidates(nodes, { query = '', scope = 'all', maxControls = 200 } = {}) {
  if (!Array.isArray(nodes) || !nodes.length) return [];
  const byId = new Map();
  const parentById = new Map();
  for (const node of nodes) {
    if (!node || typeof node.nodeId !== 'string') continue;
    byId.set(node.nodeId, node);
    if (Array.isArray(node.childIds)) {
      for (const childId of node.childIds) parentById.set(childId, node.nodeId);
    }
  }

  const ancestryFlags = node => {
    let withinDialog = false, withinMain = false;
    const seen = new Set();
    let cursor = node;
    while (cursor && !seen.has(cursor.nodeId)) {
      seen.add(cursor.nodeId);
      const role = cursor.role?.value;
      if (DIALOG_ROLES.has(role) || axProp(cursor, 'modal') === true) withinDialog = true;
      if (role === 'main') withinMain = true;
      const parentId = cursor.parentId || parentById.get(cursor.nodeId);
      cursor = parentId ? byId.get(parentId) : null;
    }
    return { withinDialog, withinMain };
  };

  const needle = String(query || '').trim().toLowerCase();
  const candidates = [];
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index];
    if (!node || node.ignored) continue;
    const role = node.role?.value;
    if (!INTERACTIVE_AX_ROLES.has(role) || !Number.isInteger(node.backendDOMNodeId)) continue;
    if (axProp(node, 'hidden') === true) continue;
    const name = String(node.name?.value || '').replace(/\s+/g, ' ').trim();
    const value = node.value?.value !== undefined ? String(node.value.value) : '';
    const description = String(node.description?.value || '').replace(/\s+/g, ' ').trim();
    const focused = axProp(node, 'focused') === true;
    const { withinDialog, withinMain } = ancestryFlags(node);
    if (scope === 'dialog' && !withinDialog) continue;
    if (scope === 'main' && !withinMain && !withinDialog) continue;
    if (needle) {
      const haystack = `${role} ${name} ${value} ${description}`.toLowerCase();
      if (!haystack.includes(needle)) continue;
    }
    const isEditor = role === 'textbox' || role === 'searchbox' || role === 'combobox';
    const priority = (focused ? 8 : 0) + (withinDialog ? 4 : 0) + (isEditor ? 2 : 0) + (withinMain ? 1 : 0);
    candidates.push({
      node,
      role,
      name: name.slice(0, 300),
      ...(value ? { value: value.slice(0, 300) } : {}),
      ...(description ? { description: description.slice(0, 300) } : {}),
      focused,
      withinDialog,
      withinMain,
      backendDOMNodeId: node.backendDOMNodeId,
      disabled: axProp(node, 'disabled') === true,
      required: axProp(node, 'required') === true ? true : undefined,
      readonly: axProp(node, 'readonly') === true ? true : undefined,
      checked: axProp(node, 'checked'),
      expanded: axProp(node, 'expanded'),
      selected: axProp(node, 'selected'),
      priority,
      order: index,
    });
  }

  candidates.sort((left, right) => right.priority - left.priority || left.order - right.order);
  return candidates.slice(0, Math.max(1, maxControls));
}

function registerAxNodeInPage(key, prefix, describeControl, associatedFileInput, controlRole, observeFieldContext, checkableLabel, isEditingHost, visuallyHiddenCheckable, axMeta) {
  const el = this;
  if (!el?.isConnected || el.nodeType !== 1) return null;
  let state = globalThis[key];
  if (!state || state.document !== document || state.prefix !== prefix) {
    state = globalThis[key] = { document, prefix, documentId: Math.random().toString(36).slice(2), elements: new Map(), identities: new Map(), descriptors: new WeakMap(), ids: new WeakMap(), next: 0 };
  }
  const style = getComputedStyle(el);
  const associatedUpload = associatedFileInput?.(el) === true;
  if ((style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') && !associatedUpload) return null;
  const nativeBox = el.getBoundingClientRect();
  const labelSurface = nativeBox && (visuallyHiddenCheckable ? visuallyHiddenCheckable(el) : !(nativeBox.width > 0 && nativeBox.height > 0))
    ? checkableLabel?.(el) : null;
  const box = labelSurface ? labelSurface.getBoundingClientRect() : nativeBox;
  const uploadOnly = associatedUpload && (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || !box || !(box.width > 0 || box.height > 0));
  if (!uploadOnly && (!box || !(box.width > 0 || box.height > 0))) return null;

  const inViewport = Boolean(box && box.right > 0 && box.bottom > 0 && box.left < innerWidth && box.top < innerHeight);
  if (axMeta.scope === 'viewport' && !inViewport) return null;

  const role = controlRole(el) || axMeta.role;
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

  const label = (identity[3] || axMeta.name || '').slice(0, 300);
  const editor = isEditingHost?.(el) === true;
  const value = 'value' in el ? String(el.value) : editor ? el.textContent : axMeta.value;
  const fieldContext = observeFieldContext?.(el, label, isEditingHost);
  return {
    ref,
    axBacked: true,
    role: role || (editor ? 'textbox' : 'element'),
    name: label,
    tag: el.tagName.toLowerCase(),
    ...(el.type ? { type: el.type } : {}),
    ...(value !== undefined ? { value: String(value).slice(0, 300) } : {}),
    ...(fieldContext ? { fieldContext } : {}),
    ...(uploadOnly ? { uploadOnly: true, hidden: true } : {}),
    disabled: Boolean(el.disabled || el.matches?.(':disabled') || el.getAttribute('aria-disabled') === 'true' || axMeta.disabled),
    ...(axMeta.required ? { required: true } : {}),
    ...(axMeta.focused || document.activeElement === el ? { focused: true } : {}),
    ...(axMeta.withinDialog ? { dialogContext: { state: 'within-dialog' } } : {}),
    ...(inViewport ? { inViewport: true } : {}),
    ...(el.tagName === 'INPUT' && ['checkbox', 'radio'].includes(el.type) ? { checked: Boolean(el.checked) }
      : axMeta.checked !== undefined ? { checked: axMeta.checked === 'true' || axMeta.checked === true ? true : axMeta.checked === 'mixed' ? 'mixed' : false } : {}),
    ...(axMeta.expanded === true || axMeta.expanded === false ? { expanded: String(axMeta.expanded) } : {}),
    ...(axMeta.selected === true || axMeta.selected === false ? { selected: axMeta.selected } : {}),
    ...(el.tagName === 'A' ? { href: el.href } : {}),
  };
}

/** Query Chromium's CDP AXTree and resolve matched backend nodes into live action refs on the page. */
export async function captureAccessibilityElements(driver, tab, {
  prefix, key, rendererControlDescriptor, browserAssociatedFileInput, rendererControlRole,
  browserFieldContext, browserCheckableLabel, browserEditingHost, browserVisuallyHiddenCheckable,
  query = '', scope = 'all', maxControls = 160, signal,
} = {}) {
  const tree = await driver.cdp(tab, 'Accessibility.getFullAXTree', {}, signal);
  const allNodes = Array.isArray(tree?.nodes) ? tree.nodes : [];
  const selected = selectAccessibilityCandidates(allNodes, { query, scope, maxControls: Math.min(250, maxControls + 40) });
  const elements = [];
  const batchSize = 16;
  for (let start = 0; start < selected.length && elements.length < maxControls; start += batchSize) {
    const chunk = selected.slice(start, start + batchSize);
    const resolved = await Promise.all(chunk.map(async candidate => {
      let objectId;
      try {
        const nodeResult = await driver.cdp(tab, 'DOM.resolveNode', { backendNodeId: candidate.backendDOMNodeId }, signal);
        objectId = nodeResult?.object?.objectId;
        if (!objectId) return null;
        const call = await driver.cdp(tab, 'Runtime.callFunctionOn', {
          objectId,
          functionDeclaration: `function(key,prefix,axMeta){return (${registerAxNodeInPage.toString()}).call(this,key,prefix,${rendererControlDescriptor},${browserAssociatedFileInput.toString()},${rendererControlRole},${browserFieldContext.toString()},${browserCheckableLabel.toString()},${browserEditingHost.toString()},${browserVisuallyHiddenCheckable.toString()},axMeta);}`,
          arguments: [
            { value: key },
            { value: prefix },
            { value: {
              role: candidate.role,
              name: candidate.name,
              value: candidate.value,
              disabled: candidate.disabled,
              required: candidate.required,
              focused: candidate.focused,
              withinDialog: candidate.withinDialog,
              checked: candidate.checked,
              expanded: candidate.expanded,
              selected: candidate.selected,
              scope,
            } },
          ],
          returnByValue: true,
        }, signal);
        if (call?.exceptionDetails) return null;
        return call?.result?.value || null;
      } catch {
        return null;
      } finally {
        if (objectId) void driver.cdp(tab, 'Runtime.releaseObject', { objectId }).catch(() => {});
      }
    }));
    for (const item of resolved) if (item && elements.length < maxControls) elements.push(item);
  }
  return {
    elements,
    axObserved: true,
    axTotalNodes: allNodes.length,
    truncated: selected.length >= maxControls || elements.length >= maxControls,
  };
}
