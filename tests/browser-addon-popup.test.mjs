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

function nativeFixture({ left = 0, right = 0, top = 0, bottom = 0 } = {}) {
  const host = new EventEmitter(), window = new EventEmitter(), popup = new EventEmitter(), screen = new EventEmitter();
  let content = { ...contentBounds }, area = { ...workArea }, current = { x: -166, y: 283, ...popupSize }, closed = false;
  const writes = [], geometryChanges = [], points = [];
  host.isDestroyed = () => false; host.getContentBounds = () => ({ ...content });
  host.getBounds = () => ({ x: 99, y: 99, width: 9999, height: 9999 });
  window.isDestroyed = () => closed; window.getBounds = () => ({ ...current });
  window.getContentBounds = () => ({ x: current.x + left, y: current.y + top,
    width: Math.max(0, current.width - left - right), height: Math.max(0, current.height - top - bottom) });
  window.setBounds = value => {
    const next = { ...current, ...value };
    writes.push({ ...next });
    if (['x', 'y', 'width', 'height'].some(key => next[key] !== current[key])) geometryChanges.push({ ...next });
    current = next;
  };
  screen.getDisplayNearestPoint = point => { points.push(point); return { workArea: { ...area }, scaleFactor: 2.5 }; };
  Object.assign(popup, { browserWindow: window, parent: host, anchorRect: { ...anchorRect } });
  // Replay the pinned PopupView setSize/updatePosition order. Its setBounds calls
  // are unconditional, so geometryChanges records actual movement separately.
  const preferred = rect => {
    const size = { width: Math.floor(Math.min(800, Math.max(rect.width || 0, 25))),
      height: Math.floor(Math.min(600, Math.max(rect.height || 0, 25))) };
    popup.emit('will-resize', size);
    window.setBounds({ ...window.getBounds(), ...size });
    popup.emit('resized');
    const winBounds = host.getBounds(), winContentBounds = host.getContentBounds(), viewBounds = window.getBounds();
    const titlebarHeight = winBounds.height - winContentBounds.height;
    let x = winBounds.x + popup.anchorRect.x + popup.anchorRect.width - viewBounds.width;
    let y = winBounds.y + titlebarHeight + popup.anchorRect.y + popup.anchorRect.height + 5;
    if (popup.alignment?.includes('right')) x = winBounds.x + popup.anchorRect.x;
    if (popup.alignment?.includes('top')) y = winBounds.y + titlebarHeight - viewBounds.height + popup.anchorRect.y - 5;
    const position = { x: Math.floor(x), y: Math.floor(y) };
    popup.emit('will-move', position);
    window.setBounds({ ...window.getBounds(), ...position });
    popup.emit('moved');
  };
  return { host, window, popup, screen, writes, geometryChanges, points, preferred,
    move: value => { content = value; host.emit('move'); },
    area: value => { area = value; screen.emit('display-metrics-changed', {}, ['workArea']); },
    close: () => { closed = true; window.emit('closed'); },
    get bounds() { return { ...current }; },
    get clientBounds() { return window.getContentBounds(); } };
}

test('Native preferred-size changes are clamped before movement and after resizing', () => {
  const f = nativeFixture(); const dispose = bindAddonPopupGeometry(f.popup, { screen: f.screen });
  assert.deepEqual(f.bounds, { x: 27, y: 226, width: 277, height: 582 });
  assert.deepEqual(f.points[0], { x: 69, y: 261 });
  for (let index = 0; index < 3; index++) f.host.emit('resize');
  assert.deepEqual(f.bounds, { x: 27, y: 226, width: 277, height: 582 }, 'initial outer size is not expanded on each re-anchor');
  f.preferred({ width: 350, height: 600 });
  const wrongLibraryPosition = { x: -400, y: 900 }; f.popup.emit('will-move', wrongLibraryPosition);
  assert.deepEqual(wrongLibraryPosition, { x: 27, y: 207 });
  assert.deepEqual(f.bounds, { x: 27, y: 207, width: 351, height: 601 });
  dispose(); assert.equal(f.screen.listenerCount('display-metrics-changed'), 0);
});

test('Movement and display changes re-anchor, restore preferred size, and release listeners on close', () => {
  const f = nativeFixture(); bindAddonPopupGeometry(f.popup, { screen: f.screen });
  f.preferred(popupSize);
  f.area({ x: 0, y: 0, width: 320, height: 240 });
  assert.deepEqual(f.bounds, { x: 27, y: 8, width: 278, height: 224 });
  f.area(workArea); assert.equal(f.bounds.height, 583);
  f.move({ x: 400, y: 10, width: 600, height: 500 }); assert.equal(f.bounds.x, 216);
  f.close();
  assert.equal(f.popup.listenerCount('will-resize'), 0); assert.equal(f.popup.listenerCount('will-move'), 0);
  assert.equal(f.host.listenerCount('move'), 0); assert.equal(f.host.listenerCount('resize'), 0);
  assert.equal(f.screen.listenerCount('display-metrics-changed'), 0);
});

test('Preferred content covers native insets and fractional layout without resize feedback', t => {
  const f = nativeFixture({ left: 3, right: 5, top: 2, bottom: 4 });
  t.after(bindAddonPopupGeometry(f.popup, { screen: f.screen }));
  const settle = intrinsic => {
    f.preferred(intrinsic);
    assert.equal(f.clientBounds.width, Math.ceil(intrinsic.width), 'client width covers fractional content without padding');
    assert.equal(f.clientBounds.height, Math.ceil(intrinsic.height), 'client height covers fractional content without clipping');
    assert.ok(f.bounds.x >= 8 && f.bounds.x + f.bounds.width <= 1528);
    assert.ok(f.bounds.y >= 8 && f.bounds.y + f.bounds.height <= 808);
    const settled = f.bounds, changes = f.geometryChanges.length, writes = f.writes.length;
    for (let index = 0; index < 5; index++) f.preferred(intrinsic);
    assert.ok(f.writes.length > writes, 'preferred-size feedback traversed the vendor setters');
    assert.equal(f.geometryChanges.length, changes, 'identical layout feedback cannot resize or move the settled popup');
    assert.deepEqual(f.bounds, settled);
  };
  settle({ width: 237.4, height: 182.6 });
  const original = f.bounds;
  settle({ width: 413.2, height: 319.1 });
  assert.ok(f.bounds.width > original.width && f.bounds.height > original.height, 'real growth applies immediately');
  settle({ width: 192.1, height: 109.8 });
  assert.ok(f.bounds.width < original.width && f.bounds.height < original.height, 'real shrinkage applies immediately');
});

test('Display clipping preserves preferred content for restoration with native insets', t => {
  const f = nativeFixture({ left: 3, right: 5, top: 2, bottom: 4 });
  t.after(bindAddonPopupGeometry(f.popup, { screen: f.screen }));
  const intrinsic = { width: 500.4, height: 380.6 };
  f.preferred(intrinsic);
  const restoredClient = { width: Math.ceil(intrinsic.width), height: Math.ceil(intrinsic.height) };
  assert.deepEqual({ width: f.clientBounds.width, height: f.clientBounds.height }, restoredClient);
  f.area({ x: -640, y: 100, width: 320, height: 240 });
  assert.deepEqual(f.bounds, { x: -632, y: 108, width: 304, height: 224 }, 'the outer window stays inside a small work area');
  const changes = f.geometryChanges.length;
  for (let index = 0; index < 3; index++) f.preferred(intrinsic);
  assert.equal(f.geometryChanges.length, changes, 'clipped feedback does not accumulate insets or drift');
  f.area(workArea);
  assert.deepEqual({ width: f.clientBounds.width, height: f.clientBounds.height }, restoredClient,
    'restoring display space restores content dimensions, not the last clipped outer size');
});
