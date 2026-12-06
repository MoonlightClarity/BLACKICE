import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const preload = await readFile(new URL('../desktop/browser-recording-preload.cjs', import.meta.url), 'utf8');
const turn = () => new Promise(resolve => setImmediate(resolve));

function fixture({
  duration = 2, resolvedDuration = 2, currentTime = 0, seeking = false,
  presentedTime = 0, autoSeek = true, seekError = null,
} = {}) {
  const listeners = new Map(), draws = [], requests = [], captions = [];
  const video = {
    duration, _time: currentTime, seeking, presentedTime, readyState: 2,
    videoWidth: 2000, videoHeight: 1000, src: '', removed: false, paused: false,
    addEventListener(type, callback) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(callback);
    },
    removeEventListener(type, callback) { listeners.get(type)?.delete(callback); },
    emit(type) { for (const callback of [...(listeners.get(type) || [])]) callback(); },
    load() { if (this.src) queueMicrotask(() => this.emit('loadedmetadata')); },
    removeAttribute(name) { assert.equal(name, 'src'); this.src = ''; },
    remove() { this.removed = true; },
    pause() { this.paused = true; },
    completeSeek() {
      this.seeking = false;
      if (seekError) {
        this.error = { message: seekError };
        this.emit('error');
        return;
      }
      this.presentedTime = [0, 0.5, 1.25, 2].filter(time => time <= this._time).at(-1);
      this.emit('seeked');
    },
    get currentTime() { return this._time; },
    set currentTime(value) {
      requests.push(value);
      const discovering = !Number.isFinite(this.duration);
      if (discovering) this.duration = resolvedDuration;
      this._time = Math.min(value, this.duration);
      this.seeking = true;
      queueMicrotask(() => {
        if (discovering) this.emit('durationchange');
        if (autoSeek) queueMicrotask(() => this.completeSeek());
      });
    },
  };
  const canvas = {
    width: 0, height: 0,
    getContext(type) {
      assert.equal(type, '2d');
      return { drawImage(target, x, y, width, height) {
        assert.equal(target, video);
        draws.push({ time: video.currentTime, presentedTime: video.presentedTime,
          seeking: video.seeking, x, y, width, height });
      }, fillRect() {}, fillText(text, x, y) { captions.push({ text, x, y }); } };
    },
    toDataURL(type) {
      assert.equal(type, 'image/png');
      return 'data:image/png;base64,' + Buffer.from(String(draws.at(-1).presentedTime)).toString('base64');
    },
  };
  let api;
  vm.runInNewContext(preload, {
    require(name) {
      assert.equal(name, 'electron');
      return { contextBridge: { exposeInMainWorld(name, value) {
        assert.equal(name, 'blackiceTabRecorder'); api = value;
      } }, ipcRenderer: { invoke() { throw Error('Frame decoding must not start recording IPC.'); } } };
    },
    process: { argv: [] },
    document: {
      createElement(tag) {
        if (tag === 'video') return video;
        assert.equal(tag, 'canvas'); return canvas;
      },
      body: { append(value) { assert.equal(value, video); } },
    },
  }, { filename: 'browser-recording-preload.cjs' });
  return {
    api, video, draws, requests, captions,
    assertClean() {
      assert.equal(video.removed, true);
      assert.equal(video.src, '');
      assert.equal([...listeners.values()].reduce((count, rows) => count + rows.size, 0), 0);
    },
  };
}
const pixelTime = result => Number(Buffer.from(result.imageUrl.split(',')[1], 'base64').toString());

for (const atMs of [2000, 3000]) {
  test('saved recording reaches its final encoded frame at requested ' + atMs + ' ms', async () => {
    const f = fixture();
    const result = await f.api.frame({ fileUrl: 'file:///saved.webm', atMs });
    assert.equal(result.requestedTimeMs, atMs);
    assert.equal(result.actualTimeMs, 2000);
    assert.equal(result.durationMs, 2000);
    assert.equal(pixelTime(result), 2);
    assert.deepEqual(f.requests, [2]);
    assert.equal(f.draws[0].seeking, false);
    assert.equal(result.width, 1600);
    assert.equal(result.height, 800);
    assert.match(result.timeBasis, /approximate decoded-frame correlation/);
    f.assertClean();
  });
}

test('one decode places transient and later control states in four ordered labeled panels', async () => {
  const f = fixture();
  const result = await f.api.frame({ fileUrl: 'file:///saved.webm', atMs: 100, reviewAtMs: [100, 520, 1440, 2000] });
  assert.deepEqual(f.requests, [0.1, 0.52, 1.44, 2]);
  assert.deepEqual(f.draws.map(draw => [draw.presentedTime, draw.x, draw.y]), [[0, 0, 28], [0.5, 800, 28], [1.25, 0, 456], [2, 800, 456]]);
  assert.deepEqual(f.captions.map(caption => caption.text), ['Before  100 ms', 'During  520 ms', 'After  1440 ms', 'Later  2000 ms']);
  assert.deepEqual(Array.from(result.positions, position => position.actualTimeMs), [100, 520, 1440, 2000]);
  assert.equal(result.width, 1600); assert.equal(result.height, 856);
  f.assertClean();
});

test('scheduled positions beyond the media endpoint share one labeled frame', async () => {
  const f = fixture();
  const result = await f.api.frame({ fileUrl: 'file:///short.webm', atMs: 100, reviewAtMs: [100, 500, 2250, 3000] });
  assert.deepEqual(f.requests, [0.1, 0.5, 2]); assert.equal(f.draws.length, 3);
  assert.equal(f.captions.at(-1).text, 'After / Later  2000 ms');
  assert.deepEqual(Array.from(result.positions.at(-1).phases), ['After', 'Later']); f.assertClean();
});

test('a requested position before the endpoint keeps its own decoded frame', async () => {
  const f = fixture();
  const result = await f.api.frame({ fileUrl: 'file:///saved.webm', atMs: 1200 });
  assert.equal(result.actualTimeMs, 1200);
  assert.equal(pixelTime(result), 0.5);
  assert.deepEqual(f.requests, [1.2]);
  assert.equal(f.draws[0].seeking, false);
  f.assertClean();
});

test('duration discovery waits for its pending endpoint seek without issuing another seek', async () => {
  const f = fixture({ duration: Infinity, autoSeek: false });
  let settled = false;
  const pending = f.api.frame({ fileUrl: 'file:///uncued.webm', atMs: 3000 });
  pending.then(() => { settled = true; }, () => { settled = true; });
  await turn();
  const before = { settled, drawCount: f.draws.length, requests: [...f.requests] };
  f.video.completeSeek();
  const result = await pending;
  assert.deepEqual(before.requests, [1e10]);
  assert.equal(before.settled, false);
  assert.equal(before.drawCount, 0);
  assert.equal(pixelTime(result), 2);
  assert.equal(f.draws[0].seeking, false);
  f.assertClean();
});

test('a seek already at the requested position must finish before canvas reads pixels', async () => {
  const f = fixture({ currentTime: 0.5, seeking: true, presentedTime: 0, autoSeek: false });
  let settled = false;
  const pending = f.api.frame({ fileUrl: 'file:///saved.webm', atMs: 500 });
  pending.then(() => { settled = true; }, () => { settled = true; });
  await turn();
  const before = { settled, drawCount: f.draws.length };
  f.video.completeSeek();
  const result = await pending;
  assert.equal(before.settled, false);
  assert.equal(before.drawCount, 0);
  assert.deepEqual(f.requests, []);
  assert.equal(pixelTime(result), 0.5);
  assert.equal(f.draws[0].seeking, false);
  f.assertClean();
});

test('a media decode failure remains an error and cleans up without drawing pixels', async () => {
  const f = fixture({ seekError: 'corrupt video block' });
  await assert.rejects(f.api.frame({ fileUrl: 'file:///broken.webm', atMs: 500 }),
    /The saved WebM could not be decoded: corrupt video block/);
  assert.equal(f.draws.length, 0);
  f.assertClean();
});
