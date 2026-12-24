import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { crc32 } from 'node:zlib';
import { createRequire } from 'node:module';
import {
  validateZipBuffer,
  validateArchiveEntries,
  installAddonArchiveGuard,
} from '../desktop/browser-addon-archive-guard.mjs';

const require = createRequire(import.meta.url);

/** Build a minimal uncompressed ZIP buffer preserving exact raw entry names and Unix attributes. */
function buildRawZip(entries) {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;
  for (const item of entries) {
    const nameBuf = Buffer.from(item.name, 'utf8');
    const dataBuf = Buffer.from(item.content ?? 'ok', 'utf8');
    const crc = crc32(dataBuf) >>> 0;
    const externalAttr = item.externalAttr ?? 0;

    const lfh = Buffer.alloc(30 + nameBuf.length);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0, 6);
    lfh.writeUInt16LE(0, 8);
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(dataBuf.length, 18);
    lfh.writeUInt32LE(dataBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);
    nameBuf.copy(lfh, 30);

    const cdh = Buffer.alloc(46 + nameBuf.length);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(0x031e, 4); // Unix creator
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0, 8);
    cdh.writeUInt16LE(0, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(dataBuf.length, 20);
    cdh.writeUInt32LE(dataBuf.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(externalAttr >>> 0, 38);
    cdh.writeUInt32LE(offset, 42);
    nameBuf.copy(cdh, 46);

    localChunks.push(lfh, dataBuf);
    centralChunks.push(cdh);
    offset += lfh.length + dataBuf.length;
  }
  const centralBuf = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, centralBuf, eocd]);
}

test('validateZipBuffer accepts a normal add-on archive', () => {
  const buf = buildRawZip([
    { name: 'manifest.json', content: JSON.stringify({ manifest_version: 3, name: 'Safe', version: '1.0' }) },
    { name: 'scripts/background.js', content: 'console.log("safe");' },
  ]);
  const res = validateZipBuffer(buf, path.join(os.tmpdir(), 'safe-target'));
  assert.equal(res.entryCount, 2);
  assert.ok(res.totalUncompressedBytes > 0);
});

test('validateZipBuffer rejects symbolic link entries before extraction', () => {
  const symlinkAttr = (0o120777 << 16) >>> 0;
  const buf = buildRawZip([
    { name: 'manifest.json', content: '{}' },
    { name: 'evil-link', content: '/etc/passwd', externalAttr: symlinkAttr },
  ]);
  assert.throws(
    () => validateZipBuffer(buf, path.join(os.tmpdir(), 'symlink-target')),
    err => err.code === 'ADDON_ARCHIVE_SYMLINK',
  );
});

test('validateZipBuffer rejects path traversal and absolute entries before extraction', () => {
  for (const badPath of ['../escape.txt', 'dir/../../escape.txt', '/etc/passwd', 'C:\\Windows\\evil.dll']) {
    const buf = buildRawZip([{ name: badPath, content: 'x' }]);
    assert.throws(
      () => validateZipBuffer(buf, path.join(os.tmpdir(), 'traversal-target')),
      err => err.code === 'ADDON_ARCHIVE_PATH_TRAVERSAL',
      `expected traversal rejection for ${badPath}`,
    );
  }
});

test('validateArchiveEntries rejects oversized expanded archives and excessive entry counts', () => {
  assert.throws(
    () => validateArchiveEntries(
      [{ entryName: 'huge.bin', header: { attr: 0, size: 100 * 1024 * 1024 } }],
      path.join(os.tmpdir(), 'size-target'),
      { maxEntryUncompressedBytes: 1024, maxTotalUncompressedBytes: 2048 },
    ),
    err => err.code === 'ADDON_ARCHIVE_SIZE_LIMIT',
  );

  assert.throws(
    () => validateArchiveEntries(
      [
        { entryName: 'a.bin', header: { attr: 0, size: 700 } },
        { entryName: 'b.bin', header: { attr: 0, size: 700 } },
      ],
      path.join(os.tmpdir(), 'total-target'),
      { maxEntryUncompressedBytes: 1000, maxTotalUncompressedBytes: 1000 },
    ),
    err => err.code === 'ADDON_ARCHIVE_SIZE_LIMIT',
  );

  assert.throws(
    () => validateArchiveEntries(
      [{ entryName: 'a.txt', header: { attr: 0, size: 1 } }, { entryName: 'b.txt', header: { attr: 0, size: 1 } }],
      path.join(os.tmpdir(), 'count-target'),
      { maxEntries: 1 },
    ),
    err => err.code === 'ADDON_ARCHIVE_TOO_MANY_ENTRIES',
  );
});

test('installAddonArchiveGuard blocks malicious AdmZip.extractAllTo without writing files and permits safe archives', async t => {
  installAddonArchiveGuard();
  const GuardedAdmZip = require('adm-zip');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'blackice-archive-guard-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  // Malicious symlink archive fails without creating any file
  const badDir = path.join(dir, 'bad');
  await fs.mkdir(badDir);
  const badZip = new GuardedAdmZip(buildRawZip([
    { name: 'manifest.json', content: '{}' },
    { name: 'link', content: '../outside', externalAttr: (0o120777 << 16) >>> 0 },
  ]));
  assert.throws(() => badZip.extractAllTo(badDir, true), err => err.code === 'ADDON_ARCHIVE_SYMLINK');
  assert.deepEqual(await fs.readdir(badDir), []);

  // Malicious traversal archive fails without creating any file
  const travDir = path.join(dir, 'trav');
  await fs.mkdir(travDir);
  const travZip = new GuardedAdmZip(buildRawZip([
    { name: '../outside.txt', content: 'nope' },
  ]));
  assert.throws(() => travZip.extractAllTo(travDir, true), err => err.code === 'ADDON_ARCHIVE_PATH_TRAVERSAL');
  assert.deepEqual(await fs.readdir(travDir), []);

  // Safe archive extracts normally
  const goodDir = path.join(dir, 'good');
  await fs.mkdir(goodDir);
  const goodZip = new GuardedAdmZip(buildRawZip([
    { name: 'manifest.json', content: '{"manifest_version":3,"name":"OK","version":"1.0"}' },
  ]));
  goodZip.extractAllTo(goodDir, true);
  assert.deepEqual(await fs.readdir(goodDir), ['manifest.json']);
});
