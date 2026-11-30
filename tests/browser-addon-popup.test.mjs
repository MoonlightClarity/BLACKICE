import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { addonAnchorToDip, addonPopupBounds, bindAddonPopupGeometry } from '../desktop/browser-addon-popup.mjs';

const contentBounds = { x: 18, y: 0, width: 1500, height: 816 };
const anchorRect = { x: 9, y: 244.2, width: 84.881, height: 34.1 };
const workArea = { x: 0, y: 0, width: 1536, height: 816 };
const popupSize = { width: 277, height: 582 };
const bounds = patch => addonPopupBounds({ contentBounds, anchorRect, workArea, popupSize, ...patch });

test('The measured Dark Reader popup stays fully visible at its intrinsic size', () => {
  assert.deepEqual(bounds(), { x: 27, y: 226, width: 277, height: 582 });
});

test('CSS anchors use only page zoom and retain the real native content origin', () => {
  const converted = addonAnchorToDip({ x: 10, y: 20, width: 30, height: 40 }, 1.25);
  assert.deepEqual(converted, { x: 12.5, y: 25, width: 37.5, height: 50 });
  assert.deepEqual(addonAnchorToDip(anchorRect, 1), anchorRect);
  assert.deepEqual(bounds({ contentBounds: { x: 116, y: 139, width: 900, height: 600 },
    anchorRect: converted, popupSize: { width: 200, height: 100 } }), { x: 129, y: 219, width: 200, height: 100 });
  assert.throws(() => addonAnchorToDip(anchorRect, 0));
});

test('Placement flips above a bottom anchor only when the full popup fits', () => {
  assert.deepEqual(bounds({ anchorRect: { x: 1200, y: 770, width: 60, height: 30 }, popupSize: { width: 277, height: 300 } }),
    { x: 1001, y: 465, width: 277, height: 300 });
});

test('Right-side anchors and explicit alignment remain inside the display', () => {
  const value = bounds({ anchorRect: { x: 1480, y: 20, width: 30, height: 30 }, alignment: 'right' });
  assert.equal(value.x, 1251); assert.equal(value.y, 55); assert.equal(value.width, 277);
  assert.deepEqual(bounds({ anchorRect: { x: 500, y: 700, width: 30, height: 30 }, popupSize: { width: 200, height: 100 }, alignment: 'top-right' }),
    { x: 518, y: 595, width: 200, height: 100 });
});

test('A compact host does not shrink the popup when its display has room', () => {
  const value = bounds({ contentBounds: { x: 300, y: 100, width: 480, height: 360 } });
  assert.equal(value.width, 277); assert.equal(value.height, 582);
  assert.ok(value.x >= 8 && value.x + value.width <= 1528 && value.y >= 8 && value.y + value.height <= 808);
});

test('Negative display origins and small work areas use DIP bounds without a scale multiplier', () => {
  const negative = bounds({ contentBounds: { x: -1500, y: 40, width: 1400, height: 900 },
    workArea: { x: -1536, y: 0, width: 1536, height: 960 } });
  assert.ok(negative.x >= -1528 && negative.x + negative.width <= -8);
  assert.equal(negative.width, 277); assert.equal(negative.height, 582);
  assert.deepEqual(bounds({ contentBounds: { x: 0, y: 0, width: 300, height: 200 },
    workArea: { x: 0, y: 0, width: 320, height: 240 }, popupSize: { width: 800, height: 600 } }),
    { x: 8, y: 8, width: 304, height: 224 });
});

function nativeFixture() {
  const host = new EventEmitter(), window = new EventEmitter(), popup = new EventEmitter(), screen = new EventEmitter();
  let content = { ...contentBounds }, area = { ...workArea }, current = { x: -166, y: 283, ...popupSize }, closed = false;
  const writes = [], points = [];
  host.isDestroyed = () => false; host.getContentBounds = () => ({ ...content });
  host.getBounds = () => ({ x: 99, y: 99, width: 9999, height: 9999 });
  window.isDestroyed = () => closed; window.getBounds = () => ({ ...current });
  window.setBounds = value => { current = { ...value }; writes.push({ ...value }); };
  screen.getDisplayNearestPoint = point => { points.push(point); return { workArea: { ...area }, scaleFactor: 2.5 }; };
  Object.assign(popup, { browserWindow: window, parent: host, anchorRect: { ...anchorRect } });
  return { host, window, popup, screen, writes, points,
    move: value => { content = value; host.emit('move'); },
    area: value => { area = value; screen.emit('display-metrics-changed', {}, ['workArea']); },
    close: () => { closed = true; window.emit('closed'); },
    get bounds() { return current; } };
}

test('Native preferred-size changes are clamped before movement and after resizing', () => {
  const f = nativeFixture(); const dispose = bindAddonPopupGeometry(f.popup, { screen: f.screen });
  assert.deepEqual(f.bounds, { x: 27, y: 226, width: 277, height: 582 });
  assert.deepEqual(f.points[0], { x: 69, y: 261 });
  const size = { width: 350, height: 600 };
  f.popup.emit('will-resize', size); f.window.setBounds({ ...f.bounds, ...size }); f.popup.emit('resized');
  const wrongLibraryPosition = { x: -400, y: 900 }; f.popup.emit('will-move', wrongLibraryPosition);
  assert.deepEqual(wrongLibraryPosition, { x: 27, y: 208 });
  assert.deepEqual(f.bounds, { x: 27, y: 208, width: 350, height: 600 });
  dispose(); assert.equal(f.screen.listenerCount('display-metrics-changed'), 0);
});

test('Movement and display changes re-anchor, restore preferred size, and release listeners on close', () => {
  const f = nativeFixture(); bindAddonPopupGeometry(f.popup, { screen: f.screen });
  const preferred = { ...popupSize }; f.popup.emit('will-resize', preferred);
  f.area({ x: 0, y: 0, width: 320, height: 240 });
  assert.deepEqual(f.bounds, { x: 27, y: 8, width: 277, height: 224 });
  f.area(workArea); assert.equal(f.bounds.height, 582);
  f.move({ x: 400, y: 10, width: 600, height: 500 }); assert.equal(f.bounds.x, 217);
  f.close();
  assert.equal(f.popup.listenerCount('will-resize'), 0); assert.equal(f.popup.listenerCount('will-move'), 0);
  assert.equal(f.host.listenerCount('move'), 0); assert.equal(f.host.listenerCount('resize'), 0);
  assert.equal(f.screen.listenerCount('display-metrics-changed'), 0);
});
