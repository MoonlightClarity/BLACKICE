import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { executeConnectedBrowser } from '../lib/mcp.mjs';
import { ATTACHMENT_LIMITS } from '../lib/attachments.mjs';

const crc = bytes => { let value = 0xffffffff; for (const byte of bytes) { value ^= byte; for (let bit = 0; bit < 8; bit++) value = value & 1 ? value >>> 1 ^ 0xedb88320 : value >>> 1; } return (value ^ 0xffffffff) >>> 0; };
function chunk(name, bytes) { const result = Buffer.alloc(bytes.length + 12); result.writeUInt32BE(bytes.length); result.write(name, 4); bytes.copy(result, 8); result.writeUInt32BE(crc(result.subarray(4, -4)), result.length - 4); return result; }
function png() { const header = Buffer.alloc(13); header.writeUInt32BE(1); header.writeUInt32BE(1, 4); header[8] = 8; header[9] = 6; return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.from([0, 255, 0, 0, 255]))), chunk('IEND', Buffer.alloc(0))]); }
const pixels = png(), image = () => ({ type: 'image', mimeType: 'image/png', data: pixels.toString('base64') });
const call = imageOutputPath => ({ action: 'call', connectionId: 'fixture', name: 'screenshot', arguments: { page: 7 }, ...(imageOutputPath === undefined ? {} : { imageOutputPath }) });
const manager = work => { const config={id:'fixture',name:'BrowserOS Neo',enabled:true},client={tools:[{name:'screenshot'}]};return {configs:new Map([['fixture',config]]),clients:new Map([['fixture',client]]),list:()=>[config],connect:async()=>client,redact:String,async call(...args){args[3]?.onDispatch?.();return work(...args);}}; };
const browserExecutor = options => request => executeConnectedBrowser({...options,...request});
async function folder(t) { const directory = await fs.mkdtemp(path.join(tmpdir(), 'blackice-image-output-')); t.after(async () => { assert.equal(path.dirname(directory), path.resolve(tmpdir())); assert.match(path.basename(directory), /^blackice-image-output-/); await fs.rm(directory, { recursive: true, force: true }); }); return directory; }
const receipt = result => result.contentItems.filter(item => item.type === 'inputText').map(item => { try { return JSON.parse(item.text)?.savedImage; } catch { return null; } }).find(Boolean);

test('explicit screenshot output saves exact first-image bytes with a verified receipt and retains inline pixels', async t => {
  const directory = await folder(t), destination = path.join(directory, 'screenshot.png');
  const handler = browserExecutor({ manager: manager(async (id, name, args) => { assert.equal(id, 'fixture'); assert.equal(name, 'screenshot'); assert.deepEqual(args, { page: 7 }); return { content: [{ type: 'text', text: 'Actual screen.' }, image(), { ...image(), data: 'second-inline-image' }] }; }) });
  const result = await handler(call(destination));
  assert.equal(result.success, true); assert.deepEqual(await fs.readFile(destination), pixels);
  assert.deepEqual(receipt(result), { path: destination, mimeType: 'image/png', bytes: pixels.length, sha256: createHash('sha256').update(pixels).digest('hex'), width: 1, height: 1 });
  assert.equal(result.contentItems[0].text, 'Actual screen.'); assert.equal(result.contentItems[1].imageUrl, `data:image/png;base64,${pixels.toString('base64')}`);
  assert.deepEqual(await fs.readdir(directory), ['screenshot.png']);
});

test('image responses remain observations and write no files unless explicitly requested', async t => {
  const directory = await folder(t), handler = browserExecutor({ manager: manager(async () => ({ content: [image()] })) });
  const result = await handler(call()); assert.equal(result.success, true); assert.equal(receipt(result), undefined); assert.equal(result.contentItems[0].type, 'inputImage'); assert.deepEqual(await fs.readdir(directory), []);
});

test('invalid paths and existing files are rejected before the external tool runs', async t => {
  const directory = await folder(t), destination = path.join(directory, 'existing.png'); await fs.writeFile(destination, 'preserve this file');
  let invoked = 0; const handler = browserExecutor({ manager: manager(async () => { invoked++; return { content: [image()] }; }) });
  for (const target of ['relative.png', '', destination, path.join(directory, 'missing', 'image.png')]) { const result = await handler(call(target)); assert.equal(result.success, false); assert.equal(receipt(result), undefined); }
  const invalidAction = call(path.join(directory, 'unused.png')); invalidAction.action = 'tools'; assert.equal((await handler(invalidAction)).success, false);
  assert.equal(invoked, 0); assert.equal(await fs.readFile(destination, 'utf8'), 'preserve this file'); assert.deepEqual(await fs.readdir(directory), ['existing.png']);
});

test('failed tools and absent, damaged, mismatched or oversized images cannot create saved receipts', async t => {
  const directory = await folder(t), damaged = Buffer.from(pixels); damaged[damaged.length - 5] ^= 1;
  const cases = [
    { isError: true, content: [image()] }, { content: [{ type: 'text', text: 'No image.' }] },
    { content: [{ ...image(), mimeType: 'image/gif' }] }, { content: [{ ...image(), mimeType: 'image/jpeg' }] },
    { content: [{ ...image(), data: '!!!!' }] }, { content: [{ ...image(), data: 'Zh==' }] },
    { content: [{ ...image(), data: damaged.toString('base64') }] },
    { content: [{ ...image(), data: Buffer.alloc(ATTACHMENT_LIMITS.fileBytes + 1).toString('base64') }] },
    { content: [{ ...image(), data: 'A'.repeat(Math.ceil(ATTACHMENT_LIMITS.fileBytes / 3) * 4 + 4) }] },
  ];
  for (const [index, value] of cases.entries()) {
    const result = await browserExecutor({ manager: manager(async () => value) })(call(path.join(directory, `invalid-${index}.png`)));
    assert.equal(result.success, false, `case ${index}`); assert.equal(receipt(result), undefined); assert.deepEqual(await fs.readdir(directory), []);
    assert.equal(result.contentItems.some(item => item.type === 'inputImage'), false, 'Unvalidated artifact pixels cannot become an inline tool result.');
  }
});

test('a file created while the external screenshot runs wins the race and is never overwritten', async t => {
  const directory = await folder(t), destination = path.join(directory, 'raced.png');
  const handler = browserExecutor({ manager: manager(async () => { await fs.writeFile(destination, 'concurrent data'); return { content: [image()] }; }) });
  const result = await handler(call(destination)); assert.equal(result.success, false); assert.match(result.contentItems[0].text, /never overwritten/); assert.equal(receipt(result), undefined);
  assert.equal(await fs.readFile(destination, 'utf8'), 'concurrent data'); assert.deepEqual(await fs.readdir(directory), ['raced.png']);
});

test('cancellation preserves a returned native outcome but does not invent a missing response', async t => {
  for (const outcome of ['completed', 'tool-error', 'unknown']) await t.test(outcome, async () => {
    const controller = new AbortController(), dispatched = [], returned = [];
    const handler = browserExecutor({ signal: controller.signal, manager: manager(async (...args) => {
      dispatched.push(args.slice(0, 3));
      if (outcome === 'unknown') {
        controller.abort();
        throw Object.assign(new Error('No native response was received.'), { name: 'AbortError' });
      }
      const value = { ...(outcome === 'tool-error' ? { isError: true } : {}),
        content: [{ type: 'text', text: 'Native response before cancellation: ' + outcome }] };
      returned.push(value); controller.abort(); return value;
    }) });
    await assert.rejects(handler(call()), error => {
      assert.equal(error.name, 'AbortError'); assert.equal(error.receipt.actionDispatched, true);
      assert.equal(error.receipt.outcome, outcome); assert.equal(error.operationOutcome, outcome);
      assert.equal(error.actionDispatched, true);
      if (outcome === 'unknown') assert.equal(error.connectedBrowserResult, undefined);
      else {
        assert.equal(error.connectedBrowserResult.success, outcome === 'completed');
        assert.equal(error.connectedBrowserResult.operationOutcome, outcome);
        assert.ok(error.connectedBrowserResult.contentItems.some(item => item.text === returned[0].content[0].text));
      }
      return true;
    });
    assert.equal(dispatched.length, 1); assert.equal(returned.length, outcome === 'unknown' ? 0 : 1);
  });
});

test('cancellation after image publication removes owned files and retains native completion', async t => {
  const directory = await folder(t), destination = path.join(directory, 'cancelled.png'), controller = new AbortController(), originalLink = fs.link;
  const dispatched = [], returned = [];
  t.mock.method(fs, 'link', async (source, target) => {
    assert.equal(dispatched.length, 1); assert.equal(returned.length, 1);
    assert.deepEqual(await fs.readFile(source), pixels); await assert.rejects(fs.stat(target), { code: 'ENOENT' });
    await originalLink(source, target); controller.abort();
  });
  const handler = browserExecutor({ signal: controller.signal, manager: manager(async (...args) => {
    dispatched.push(args.slice(0, 3)); const value = { content: [image()] }; returned.push(value); return value;
  }) });
  await assert.rejects(handler(call(destination)), error => {
    assert.equal(error.name, 'AbortError'); assert.equal(error.code, 'ABORT_ERR');
    assert.equal(error.receipt.outcome, 'completed'); assert.equal(error.operationOutcome, 'completed');
    assert.equal(error.connectedBrowserResult.success, true);
    assert.deepEqual(error.connectedBrowserResult.artifact, { stage: 'image-save', status: 'cancelled', code: 'ABORT_ERR' });
    assert.equal(error.connectedBrowserResult.contentItems.filter(item => item.type === 'inputImage').length, 1);
    return true;
  });
  assert.deepEqual(await fs.readdir(directory), []); assert.equal(dispatched.length, 1); assert.equal(returned.length, 1);
});

test('cancellation after successful image save retains the published file and completed projection', async t => {
  const directory = await folder(t), destination = path.join(directory, 'completed.png'), controller = new AbortController();
  const originalUnlink = fs.unlink, dispatched = [], returned = [];
  let cancellationScheduled = false, failure;
  t.mock.method(fs, 'unlink', async file => {
    await originalUnlink(file);
    if (!cancellationScheduled && path.dirname(file) === directory && path.basename(file).startsWith('.completed.png.')) {
      cancellationScheduled = true;
      // Let saveToolImage finish its post-unlink check and return. Cancel before
      // the gateway resumes from the completed projection.
      queueMicrotask(() => queueMicrotask(() => controller.abort()));
    }
  });
  const handler = browserExecutor({ signal: controller.signal, manager: manager(async (...args) => {
    dispatched.push(args.slice(0, 3));
    const value = { content: [{ type: 'text', text: 'Native screenshot completed before local save.' }, image()] };
    returned.push(value); return value;
  }) });
  await assert.rejects(handler(call(destination)), error => { failure = error; return error.name === 'AbortError'; });
  assert.equal(cancellationScheduled, true); assert.equal(dispatched.length, 1); assert.equal(returned.length, 1);
  assert.deepEqual(await fs.readFile(destination), pixels, 'Publication returned before cancellation; its completed file remains.');
  assert.deepEqual(await fs.readdir(directory), ['completed.png']);
  assert.equal(failure.operationOutcome, 'completed'); assert.equal(failure.receipt.outcome, 'completed');
  assert.deepEqual(failure.artifact, { stage: 'image-save', status: 'saved' });
  assert.deepEqual(failure.connectedBrowserResult.artifact, failure.artifact);
  const saved = receipt(failure.connectedBrowserResult);
  assert.deepEqual(saved, { path: destination, mimeType: 'image/png', bytes: pixels.length,
    sha256: createHash('sha256').update(pixels).digest('hex'), width: 1, height: 1 });
  assert.deepEqual(failure.connectedBrowserResult.savedImage, saved); assert.deepEqual(failure.receipt.savedImage, saved);
  assert.equal(failure.connectedBrowserResult.contentItems.filter(item => item.type === 'inputImage').length, 1);
});

test('cancellation after a returned image-save failure retains its failed artifact outcome', async t => {
  const directory = await folder(t), destination = path.join(directory, 'failed-before-cancel.png'), controller = new AbortController();
  let dispatched = 0, failure;
  const native = manager(async () => { dispatched++; return { content: [image()] }; });
  t.mock.method(fs, 'link', async () => { throw Object.assign(new Error('Publication failed before cancellation.'), { code: 'EIO' }); });
  native.redact = value => {
    const text = String(value);
    if (text === 'Publication failed before cancellation.') controller.abort();
    return text;
  };
  await assert.rejects(browserExecutor({ manager: native, signal: controller.signal })(call(destination)), error => {
    failure = error; return error.name === 'AbortError';
  });
  assert.equal(dispatched, 1); assert.deepEqual(await fs.readdir(directory), []);
  assert.equal(failure.operationOutcome, 'completed'); assert.equal(failure.connectedBrowserResult.success, false);
  assert.equal(failure.artifact.status, 'failed'); assert.equal(failure.artifact.code, 'EIO');
  assert.equal(failure.connectedBrowserResult.artifact.status, 'failed'); assert.equal(receipt(failure.connectedBrowserResult), undefined);
});

test('publication failure retains the completed upstream operation and inline result without replay', async t => {
  const directory = await folder(t), destination = path.join(directory, 'failed.png');
  const dispatched = [], returned = [];
  t.mock.method(fs, 'link', async () => {
    assert.equal(dispatched.length, 1); assert.equal(returned.length, 1, 'The native operation returned before local saving failed.');
    throw Object.assign(new Error('Publication unavailable.'), { code: 'EIO' });
  });
  const result = await browserExecutor({ manager: manager(async (id, name, args) => {
    dispatched.push({ id, name, args });
    const value = { content: [{ type: 'text', text: 'Exact upstream screenshot receipt.' }, image()] };
    returned.push(value); return value;
  }) })(call(destination));
  assert.equal(result.success, false); assert.equal(result.operationOutcome, 'completed');
  assert.equal(result.actionDispatched, true);
  assert.equal(result.receipt.actionDispatched, true); assert.equal(result.receipt.outcome, 'completed');
  assert.deepEqual(result.artifact, { stage: 'image-save', status: 'failed', code: 'EIO', message: 'Publication unavailable.' });
  assert.match(result.contentItems[0].text, /Publication unavailable/);
  assert.ok(result.contentItems.some(item => item.type === 'inputText' && item.text === returned[0].content[0].text));
  assert.ok(result.contentItems.some(item => item.type === 'inputImage' && item.imageUrl === `data:image/png;base64,${pixels.toString('base64')}`));
  assert.equal(receipt(result), undefined); assert.deepEqual(await fs.readdir(directory), []);
  assert.equal(dispatched.length, 1); assert.equal(returned.length, 1);
});
