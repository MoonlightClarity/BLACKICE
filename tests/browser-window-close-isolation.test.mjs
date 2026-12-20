import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const promptNativeSource = await readFile(new URL('../desktop/browser-compatibility/prompt-native.js', import.meta.url), 'utf8');
const promptMainSource = await readFile(new URL('../desktop/browser-compatibility/prompt-main.js', import.meta.url), 'utf8');

function createTwoWorldFixture() {
  class FakeEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.relatedTarget = init.relatedTarget ?? null;
      this.cancelable = Boolean(init.cancelable);
      this.defaultPrevented = false;
    }
    preventDefault() {
      if (this.cancelable) this.defaultPrevented = true;
    }
  }

  class FakeEventTarget {
    constructor() { this._listeners = new Map(); }
    addEventListener(type, fn, opts) {
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push({ fn, once: Boolean(opts?.once) });
    }
    dispatchEvent(event) {
      const list = (this._listeners.get(event.type) || []).slice();
      for (const entry of list) {
        if (entry.once) {
          const cur = this._listeners.get(event.type) || [];
          const idx = cur.indexOf(entry);
          if (idx >= 0) cur.splice(idx, 1);
        }
        entry.fn.call(this, event);
      }
      return !event.defaultPrevented;
    }
  }

  class FakeElement extends FakeEventTarget {
    constructor(doc) {
      super();
      this.ownerDocument = doc;
      this._attrs = new Map();
    }
    getAttribute(k) { return this._attrs.has(k) ? this._attrs.get(k) : null; }
    setAttribute(k, v) { this._attrs.set(k, String(v)); }
  }

  class FakeSpanElement extends FakeElement {}

  const doc = new FakeEventTarget();
  doc.createElement = tag => {
    assert.equal(tag, 'span');
    return new FakeSpanElement(doc);
  };

  let isolatedCloseCalls = 0;
  let mainElectronCloseCalls = 0;
  const promptCalls = [];

  const isolatedWindow = {
    document: doc,
    HTMLSpanElement: FakeSpanElement,
    Event: FakeEvent,
    FocusEvent: FakeEvent,
    prompt(msg, init) {
      promptCalls.push([msg, init]);
      return `answered:${msg}:${init}`;
    },
    close() {
      isolatedCloseCalls++;
    },
  };
  isolatedWindow.window = isolatedWindow;

  const mainWindow = {
    document: doc,
    EventTarget: FakeEventTarget,
    Element: FakeElement,
    Event: FakeEvent,
    FocusEvent: FakeEvent,
    prompt() {
      throw new Error('Electron unsandboxed main-world prompt should not be called');
    },
    close() {
      mainElectronCloseCalls++;
    },
  };
  mainWindow.window = mainWindow;

  const isolatedCtx = vm.createContext(isolatedWindow);
  const mainCtx = vm.createContext(mainWindow);

  vm.runInContext(promptNativeSource, isolatedCtx);
  vm.runInContext(promptMainSource, mainCtx);

  return {
    mainCtx,
    get isolatedCloseCalls() { return isolatedCloseCalls; },
    get mainElectronCloseCalls() { return mainElectronCloseCalls; },
    promptCalls,
  };
}

test('page-world window.close delegates to isolated-world native close instead of Electron host close', () => {
  const fx = createTwoWorldFixture();
  vm.runInContext('window.close()', fx.mainCtx);
  assert.equal(fx.isolatedCloseCalls, 1);
  assert.equal(fx.mainElectronCloseCalls, 0);

  // Calling with a foreign receiver must not close this window or the host window.
  vm.runInContext('window.close.call({})', fx.mainCtx);
  assert.equal(fx.isolatedCloseCalls, 1);
  assert.equal(fx.mainElectronCloseCalls, 0);

  // Detached invocation (this === undefined) still closes this window safely.
  vm.runInContext('const c = window.close; c();', fx.mainCtx);
  assert.equal(fx.isolatedCloseCalls, 2);
  assert.equal(fx.mainElectronCloseCalls, 0);

  // window.prompt continues to bridge synchronously through the same detached port.
  const answer = vm.runInContext('window.prompt("Ask?", "yes")', fx.mainCtx);
  assert.equal(answer, 'answered:Ask?:yes');
  assert.deepEqual(fx.promptCalls, [['Ask?', 'yes']]);
});
