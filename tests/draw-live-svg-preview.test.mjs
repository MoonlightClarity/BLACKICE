import test from 'node:test';
import assert from 'node:assert/strict';
import { createDrawWorkspace } from '../public/next/workspaces/draw.mjs';

function makeDom() {
  const createEl = tag => {
    const listeners = new Map();
    const classes = new Set();
    const node = {
      tagName: String(tag).toUpperCase(),
      className: '',
      dataset: {},
      attributes: {},
      style: {},
      children: [],
      hidden: false,
      disabled: false,
      readOnly: false,
      value: '',
      textContent: '',
      href: '',
      src: '',
      alt: '',
      options: [],
      classList: {
        add: (...names) => names.forEach(n => classes.add(n)),
        remove: (...names) => names.forEach(n => classes.delete(n)),
        toggle: (name, force) => {
          const next = force === undefined ? !classes.has(name) : Boolean(force);
          if (next) classes.add(name); else classes.delete(name);
          return next;
        },
        contains: name => classes.has(name),
      },
      setAttribute(k, v) { this.attributes[k] = String(v); if (k === 'src') this.src = String(v); },
      getAttribute(k) { return k === 'src' ? this.src : this.attributes[k] ?? null; },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatch(type, event = {}) {
        for (const fn of listeners.get(type) || []) fn(event);
        if (type === 'click' && typeof this.onclick === 'function') this.onclick(event);
      },
      append(...kids) {
        for (const kid of kids) {
          if (typeof kid === 'string') { this.textContent += kid; continue; }
          kid.parentElement = this;
          this.children.push(kid);
          if (this.tagName === 'SELECT' && kid.tagName === 'OPTION') this.options.push(kid);
        }
      },
      replaceChildren(...kids) {
        this.children = [];
        if (this.tagName === 'SELECT') this.options = [];
        this.append(...kids);
      },
      focus() {},
      contains() { return false; },
      closest() { return null; },
      remove() {},
      after() {},
      insertAdjacentElement() {},
      getBoundingClientRect() { return { top: 0, left: 0, right: 100, bottom: 100, width: 100, height: 100 }; },
      set innerHTML(html) {
        this._innerHTML = String(html);
        this.children = [];
        for (const m of this._innerHTML.matchAll(/class="([^"]+)"/g)) {
          const stub = createEl('div');
          stub.className = m[1];
          this.append(stub);
        }
      },
      get innerHTML() { return this._innerHTML || ''; },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
      querySelectorAll(sel) {
        const cls = sel.startsWith('.') ? sel.slice(1) : null;
        const out = [];
        const walk = cur => {
          for (const child of cur.children) {
            const match = cls
              ? (String(child.className).split(/\s+/).includes(cls) || child.classList.contains(cls))
              : child.tagName === sel.toUpperCase();
            if (match) out.push(child);
            walk(child);
          }
        };
        walk(this);
        return out;
      },
    };
    return node;
  };
  return {
    createElement: createEl,
    addEventListener() {},
    removeEventListener() {},
    body: createEl('body'),
  };
}

test('Draw tab keeps canvas visible alongside SVG source and updates preview live', async t => {
  const prevDoc = globalThis.document;
  globalThis.document = makeDom();
  t.after(() => { globalThis.document = prevDoc; });

  const initialSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="30" fill="#22aa88"/></svg>';
  const editedSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect x="10" y="10" width="80" height="80" fill="#dd5533"/></svg>';
  const mount = globalThis.document.createElement('div');
  const api = async url => {
    if (url === '/api/status') return { models: [], providers: [] };
    if (url === '/api/prompts') return { templates: [] };
    if (url === '/api/visuals') return { drawings: [{ id: 'art-1', conversationId: 'conv-1', title: 'Test Figure', revision: 1, updatedAt: '2026-12-26T20:00:00Z' }] };
    if (url.startsWith('/api/conversations/conv-1/visuals')) {
      return { id: 'art-1', conversationId: 'conv-1', revision: 1, currentRevision: 1, svg: initialSvg, document: { kind: 'svg', title: 'Test Figure', summary: 'Circle' } };
    }
    if (url === '/api/conversations/conv-1') return { runs: [] };
    return {};
  };

  const view = createDrawWorkspace({
    mount,
    api,
    events: { subscribe: () => () => {} },
    getStatus: () => ({ models: [], providers: [] }),
  });
  t.after(() => view.leave());
  await view.enter();

  const stage = mount.querySelector('.next-draw-stage');
  const canvas = mount.querySelector('.next-draw-canvas');
  const picture = mount.querySelector('.next-draw-picture');
  const sourcePane = mount.querySelector('.next-draw-source-pane');
  const source = mount.querySelector('.next-draw-source');
  const statusEl = mount.querySelector('.next-draw-source-status');
  const buttons = mount.querySelectorAll('button');
  const sourceBtn = buttons.find(b => b.textContent === 'Source');
  const saveBtn = buttons.find(b => b.textContent === 'Save source as a new revision');
  const resetBtn = buttons.find(b => b.textContent === 'Reset');

  assert.equal(canvas.hidden, false);
  assert.equal(sourcePane.hidden, true);
  assert.equal(stage.classList.contains('split'), false);
  const initialSrc = picture.src;
  assert.ok(initialSrc.startsWith('data:image/svg+xml'));

  // Opening Source enters split view without hiding the canvas
  sourceBtn.dispatch('click');
  assert.equal(canvas.hidden, false, 'canvas stays visible when editing SVG source');
  assert.equal(sourcePane.hidden, false);
  assert.equal(stage.classList.contains('split'), true);

  // Typing valid SVG updates the live preview automatically
  source.value = editedSvg;
  source.dispatch('input');
  await new Promise(r => setTimeout(r, 170));
  assert.notEqual(picture.src, initialSrc, 'live preview updates from edited SVG code');
  assert.ok(picture.src.includes(encodeURIComponent('rect')), 'preview reflects new SVG markup');
  assert.equal(picture.classList.contains('stale'), false);
  assert.equal(statusEl.classList.contains('invalid'), false);
  assert.match(statusEl.textContent, /Live preview/i);
  assert.equal(saveBtn.disabled, false);
  assert.equal(resetBtn.disabled, false);

  const editedSrc = picture.src;

  // Typing incomplete/invalid SVG keeps last valid preview instead of blanking out
  source.value = '<svg xmlns="http://www.w3.org/2000/svg"><rect x="10"';
  source.dispatch('input');
  await new Promise(r => setTimeout(r, 170));
  assert.equal(picture.src, editedSrc, 'last valid preview stays visible while SVG is incomplete');
  assert.equal(picture.classList.contains('stale'), true);
  assert.equal(statusEl.classList.contains('invalid'), true);
  assert.equal(saveBtn.disabled, true);

  // Reset restores the saved revision and clears the invalid state
  resetBtn.dispatch('click');
  assert.equal(source.value, initialSvg);
  assert.equal(picture.src, initialSrc);
  assert.equal(picture.classList.contains('stale'), false);
  assert.equal(statusEl.classList.contains('invalid'), false);
});
