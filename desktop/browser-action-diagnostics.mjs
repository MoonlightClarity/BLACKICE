// Optional renderer evidence. This function is serialized into the observed
// document; keep it self-contained and never let an inspection change input.
export function browserActionDiagnostics(kind, el, options = {}) {
  const failures = [];
  const stages = ['reveal-before','reveal-after','blocker-inspection','pointer-evidence','keyboard-focus','scroll-position'];
  const categories = ['exception','invalid-value','unavailable'];
  const fail = (stage, category) => {
    if (stages.includes(stage) && categories.includes(category) && failures.length < 4
      && !failures.some(value => value.stage === stage && value.category === category))
      failures.push({ stage, category });
  };
  for (const value of options.before?.diagnosticFailures || [])
    fail(value?.stage, value?.category);
  const attempt = (stage, read) => {
    try { return read(); } catch { fail(stage, 'exception'); return undefined; }
  };
  const number = (value, stage, nonnegative = false, rounded = true) => {
    if (typeof value !== 'number') { fail(stage, 'unavailable'); return undefined; }
    if (!Number.isFinite(value) || Math.abs(value) > 1e7 || nonnegative && value < 0) {
      fail(stage, 'invalid-value'); return undefined;
    }
    return rounded ? Math.round(value * 100) / 100 : value;
  };
  const rect = (node, stage) => attempt(stage, () => {
    if (typeof node?.getBoundingClientRect !== 'function') { fail(stage, 'unavailable'); return; }
    const value = node.getBoundingClientRect();
    const result = {
      x: number(Number.isFinite(value?.x) ? value.x : value?.left, stage),
      y: number(Number.isFinite(value?.y) ? value.y : value?.top, stage),
      width: number(value?.width, stage, true),
      height: number(value?.height, stage, true),
    };
    return Object.values(result).every(item => item !== undefined) ? result : undefined;
  });
  const doc = attempt(kind.startsWith('reveal') ? kind : kind === 'focus' ? 'keyboard-focus' : kind === 'blocker' ? 'blocker-inspection' : 'scroll-position',
    () => el?.ownerDocument || globalThis.document);
  const viewport = stage => attempt(stage, () => {
    const view = doc?.defaultView || globalThis;
    const width = number(view.innerWidth, stage, true), height = number(view.innerHeight, stage, true);
    return width !== undefined && height !== undefined ? { width, height } : undefined;
  });
  const pageScroll = stage => attempt(stage, () => {
    const view = doc?.defaultView || globalThis, node = doc?.scrollingElement || doc?.documentElement;
    const x = number(typeof view.scrollX === 'number' ? view.scrollX : node?.scrollLeft, stage);
    const y = number(typeof view.scrollY === 'number' ? view.scrollY : node?.scrollTop, stage);
    return x !== undefined && y !== undefined ? { x, y } : undefined;
  });
  const position = (node, stage) => attempt(stage, () => {
    const x = number(node?.scrollLeft, stage, false, false), y = number(node?.scrollTop, stage, false, false);
    const width = number(node?.clientWidth, stage, true, false), height = number(node?.clientHeight, stage, true, false);
    const scrollWidth = number(node?.scrollWidth, stage, true, false), scrollHeight = number(node?.scrollHeight, stage, true, false);
    return { ...(x === undefined ? {} : { x }), ...(y === undefined ? {} : { y }),
      ...(width === undefined || scrollWidth === undefined ? {} : { maxX: Math.max(0, scrollWidth - width) }),
      ...(height === undefined || scrollHeight === undefined ? {} : { maxY: Math.max(0, scrollHeight - height) }) };
  });
  const finish = facts => ({ ...facts, ...(failures.length ? { diagnosticFailures: failures } : {}) });
  try {
    if (kind === 'reveal-before') {
      const targetBefore = rect(el, kind), pageScrollBefore = pageScroll(kind), containers = [];
      let node = attempt(kind, () => el?.parentElement || el?.getRootNode?.()?.host);
      const seen = new Set();
      for (let depth = 0; node && depth < 32 && containers.length < 4 && !seen.has(node); depth++) {
        seen.add(node);
        const entry = attempt(kind, () => {
          const view = doc?.defaultView || globalThis;
          if (typeof view.getComputedStyle !== 'function') { fail(kind, 'unavailable'); return; }
          const style = view.getComputedStyle(node);
          const overflow = value => ['visible','auto','scroll','hidden','clip'].includes(value) ? value : undefined;
          const overflowX = overflow(style.overflowX), overflowY = overflow(style.overflowY);
          const scroll = position(node, kind);
          if (!overflowX || !overflowY) fail(kind, 'unavailable');
          if (![overflowX, overflowY].some(value => value && value !== 'visible') && !(scroll?.maxX > 0 || scroll?.maxY > 0)) return;
          return { node, ...(overflowX ? { overflowX } : {}), ...(overflowY ? { overflowY } : {}),
            beforeX: scroll?.x, beforeY: scroll?.y };
        });
        if (entry) containers.push(entry);
        node = attempt(kind, () => node.parentElement || node.getRootNode?.()?.host);
      }
      // DOM handles remain inside this renderer invocation; never return this
      // intermediate value through an action receipt.
      return finish({ ...(targetBefore ? { targetBefore } : {}),
        ...(pageScrollBefore ? { pageScrollBefore } : {}), containers });
    }
    if (kind === 'reveal-after') {
      const before = options.before || {}, targetAfter = rect(el, kind), size = viewport(kind);
      const afterPage = pageScroll(kind), scrollContainers = [];
      for (const entry of (before.containers || []).slice(0, 4)) {
        const after = position(entry.node, kind), bounds = rect(entry.node, kind), safe = {};
        for (const key of ['overflowX','overflowY']) if (['visible','auto','scroll','hidden','clip'].includes(entry[key])) safe[key] = entry[key];
        for (const [key, value] of [['beforeX',entry.beforeX],['beforeY',entry.beforeY],
          ['afterX',after?.x],['afterY',after?.y],['maxX',after?.maxX],['maxY',after?.maxY]]) {
          const n = number(value, kind, key.startsWith('max'));
          if (n !== undefined) safe[key] = n;
        }
        // These flags compare viewport bounding rectangles at this exact read.
        // They do not claim to reconstruct complex transformed clipping paths.
        if (bounds && targetAfter && safe.overflowX)
          safe.clippedX = safe.overflowX !== 'visible'
            && (targetAfter.x < bounds.x || targetAfter.x + targetAfter.width > bounds.x + bounds.width);
        if (bounds && targetAfter && safe.overflowY)
          safe.clippedY = safe.overflowY !== 'visible'
            && (targetAfter.y < bounds.y || targetAfter.y + targetAfter.height > bounds.y + bounds.height);
        scrollContainers.push(safe);
      }
      const revealDiagnostic = {
        ...(['nearest','center'].includes(options.alignment) ? { alignment: options.alignment } : {}),
        ...(size ? { viewport: size } : {}),
        ...(before.targetBefore ? { targetBefore: before.targetBefore } : {}),
        ...(targetAfter ? { targetAfter } : {}),
        ...(before.pageScrollBefore ? { pageScrollBefore: before.pageScrollBefore } : {}),
        ...(afterPage ? { pageScrollAfter: afterPage } : {}),
        ...(scrollContainers.length ? { scrollContainers } : {}),
      };
      return finish({ revealDiagnostic });
    }
    if (kind === 'blocker') {
      const stage = 'blocker-inspection', blocker = {};
      if (typeof options.outOfViewport === 'boolean') blocker.outOfViewport = options.outOfViewport;
      const size = viewport(stage);
      if (!options.blocker) { if (options.outOfViewport === false) blocker.viewportOverlay = false; }
      else {
        const bounds = rect(options.blocker, stage);
        if (bounds && size) blocker.viewportOverlay = bounds.width >= size.width * .85 && bounds.height >= size.height * .85;
      }
      attempt(stage, () => {
        const view = doc?.defaultView || globalThis;
        if (typeof doc?.querySelectorAll !== 'function' || typeof view.getComputedStyle !== 'function') {
          fail(stage, 'unavailable'); return;
        }
        const dialogs = doc.querySelectorAll('dialog,[role="dialog"],[aria-modal="true"]');
        if (!Number.isSafeInteger(dialogs?.length) || dialogs.length < 0) { fail(stage, 'invalid-value'); return; }
        let complete = dialogs.length <= 16, present = false;
        for (let index = 0; index < Math.min(16, dialogs.length); index++) {
          const dialog = dialogs[index];
          const bounds = rect(dialog, stage);
          const visible = attempt(stage, () => {
            const style = view.getComputedStyle(dialog);
            if (typeof style?.display !== 'string' || !['visible','hidden','collapse'].includes(style?.visibility)) {
              fail(stage, 'unavailable'); return undefined;
            }
            return style.display !== 'none' && style.visibility === 'visible';
          });
          if (!bounds || visible === undefined) complete = false;
          else if (bounds.width > 0 && bounds.height > 0 && visible) present = true;
        }
        if (present || complete) blocker.modalPresent = present;
        else if (dialogs.length > 16) fail(stage, 'unavailable');
      });
      return finish({ blocker });
    }
    if (kind === 'focus') {
      const stage = 'keyboard-focus', keyboardFocus = {};
      for (const [key, read] of [
        ['targetConnected', () => el?.isConnected],
        ['targetFocused', () => doc?.activeElement === el || el?.getRootNode?.()?.activeElement === el],
        ['documentFocused', () => typeof doc?.hasFocus === 'function' ? doc.hasFocus() : undefined],
      ]) {
        const value = attempt(stage, read);
        if (typeof value === 'boolean') keyboardFocus[key] = value; else fail(stage, 'unavailable');
      }
      return finish({ keyboardFocus });
    }
    if (kind === 'scroll-before') return finish(position(el, 'scroll-position') || {});
    if (kind === 'scroll-after') {
      const stage = 'scroll-position', before = options.before || {}, after = position(el, stage) || {}, scrollDiagnostic = {};
      for (const [key, value] of [['requestedX',options.left],['requestedY',options.top],
        ['beforeX',before.x],['beforeY',before.y],['afterX',after.x],['afterY',after.y],['maxX',after.maxX],['maxY',after.maxY]]) {
        const n = number(value, stage, key.startsWith('max')); if (n !== undefined) scrollDiagnostic[key] = n;
      }
      // Compare the measured positions before rounding their display values.
      // Sub-centipixel movement must not become a reported no-op or boundary.
      if ([before.x,before.y,after.x,after.y].every(value => typeof value === 'number'))
        scrollDiagnostic.noMovement = before.x === after.x && before.y === after.y;
      const orientation = attempt(stage, () => {
        const view = doc?.defaultView || globalThis;
        if (typeof view.getComputedStyle !== 'function') { fail(stage, 'unavailable'); return; }
        const style = view.getComputedStyle(el), horizontal = style.writingMode === 'horizontal-tb';
        const knownFlex = ['row','row-reverse','column','column-reverse'].includes(style.flexDirection);
        return {
          X: horizontal && knownFlex && style.direction === 'ltr' && style.flexDirection !== 'row-reverse',
          Y: horizontal && knownFlex && style.flexDirection !== 'column-reverse',
        };
      });
      for (const [axis,coordinate] of [['X','x'],['Y','y']]) {
        // RTL, reversed flow and negative offsets need a different range model.
        // Omit an unsupported boundary inference while keeping measured motion.
        if (orientation?.[axis] !== true || !(before[coordinate] >= 0 && after[coordinate] >= 0)) {
          fail(stage, 'unavailable'); continue;
        }
        if ([scrollDiagnostic['requested' + axis],after[coordinate],after['max' + axis]].every(value => typeof value === 'number'))
          scrollDiagnostic['atLimit' + axis] = scrollDiagnostic['requested' + axis] < 0
            ? after[coordinate] <= 0
            : scrollDiagnostic['requested' + axis] > 0 && after[coordinate] >= after['max' + axis];
      }
      return finish({ scrollDiagnostic });
    }
  } catch { fail(stages.includes(kind) ? kind : kind === 'focus' ? 'keyboard-focus' : kind === 'blocker' ? 'blocker-inspection' : 'scroll-position', 'exception'); }
  return finish({});
}
