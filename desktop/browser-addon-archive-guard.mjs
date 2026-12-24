import path from 'node:path';
import { createRequire } from 'node:module';

export const DEFAULT_ARCHIVE_LIMITS = Object.freeze({
  maxEntries: 4096,
  maxEntryUncompressedBytes: 64 * 1024 * 1024,
  maxTotalUncompressedBytes: 128 * 1024 * 1024,
});

const S_IFMT = 0o170000;
const S_IFLNK = 0o120000;
const EOCD_SIGNATURE = 0x06054b50;
const CDH_SIGNATURE = 0x02014b50;

function archiveError(code, message) {
  return Object.assign(new Error(message), { code });
}

function isSymlinkExternalAttr(externalAttr) {
  const unixMode = (Number(externalAttr) >>> 16) & S_IFMT;
  return unixMode === S_IFLNK;
}

function assertSafeEntryPath(entryName, targetDir) {
  if (typeof entryName !== 'string' || !entryName.length) {
    throw archiveError('ADDON_ARCHIVE_INVALID_PATH', 'Add-on archive contains an empty entry path.');
  }
  if (entryName.includes('\0')) {
    throw archiveError('ADDON_ARCHIVE_INVALID_PATH', `Add-on archive entry contains a NUL byte: ${JSON.stringify(entryName)}`);
  }
  const slashNormalized = entryName.replaceAll('\\', '/');
  if (slashNormalized.startsWith('/') || /^[a-zA-Z]:/.test(slashNormalized)) {
    throw archiveError('ADDON_ARCHIVE_PATH_TRAVERSAL', `Add-on archive entry uses an absolute path: ${entryName}`);
  }
  const segments = slashNormalized.split('/').filter(Boolean);
  if (segments.some(seg => seg === '..')) {
    throw archiveError('ADDON_ARCHIVE_PATH_TRAVERSAL', `Add-on archive entry escapes the target folder: ${entryName}`);
  }
  if (targetDir) {
    const resolvedRoot = path.resolve(targetDir);
    const resolvedTarget = path.resolve(resolvedRoot, ...segments);
    const rel = path.relative(resolvedRoot, resolvedTarget);
    if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
      throw archiveError('ADDON_ARCHIVE_PATH_TRAVERSAL', `Add-on archive entry resolves outside the target folder: ${entryName}`);
    }
  }
}

export function validateArchiveEntries(entries, targetDir, limits = DEFAULT_ARCHIVE_LIMITS) {
  const maxEntries = limits.maxEntries ?? DEFAULT_ARCHIVE_LIMITS.maxEntries;
  const maxEntryBytes = limits.maxEntryUncompressedBytes ?? DEFAULT_ARCHIVE_LIMITS.maxEntryUncompressedBytes;
  const maxTotalBytes = limits.maxTotalUncompressedBytes ?? DEFAULT_ARCHIVE_LIMITS.maxTotalUncompressedBytes;

  if (!Array.isArray(entries)) {
    throw archiveError('ADDON_ARCHIVE_INVALID', 'Add-on archive entries could not be inspected.');
  }
  if (entries.length > maxEntries) {
    throw archiveError('ADDON_ARCHIVE_TOO_MANY_ENTRIES', `Add-on archive exceeds maximum entry count (${entries.length} > ${maxEntries}).`);
  }

  let totalUncompressedBytes = 0;
  for (const entry of entries) {
    const name = String(entry?.entryName ?? entry?.name ?? '');
    const externalAttr = entry?.header?.attr ?? entry?.externalAttr ?? 0;
    const uncompressedSize = Number(entry?.header?.size ?? entry?.uncompressedSize ?? 0);

    if (isSymlinkExternalAttr(externalAttr)) {
      throw archiveError('ADDON_ARCHIVE_SYMLINK', `Add-on archive contains a symbolic link entry: ${name}`);
    }
    assertSafeEntryPath(name, targetDir);

    if (!Number.isFinite(uncompressedSize) || uncompressedSize < 0) {
      throw archiveError('ADDON_ARCHIVE_INVALID_SIZE', `Add-on archive entry has an invalid uncompressed size: ${name}`);
    }
    if (uncompressedSize > maxEntryBytes) {
      throw archiveError('ADDON_ARCHIVE_SIZE_LIMIT', `Add-on archive entry exceeds maximum expanded size (${uncompressedSize} > ${maxEntryBytes}): ${name}`);
    }
    totalUncompressedBytes += uncompressedSize;
    if (totalUncompressedBytes > maxTotalBytes) {
      throw archiveError('ADDON_ARCHIVE_SIZE_LIMIT', `Add-on archive exceeds maximum total expanded size (${totalUncompressedBytes} > ${maxTotalBytes}).`);
    }
  }
  return { entryCount: entries.length, totalUncompressedBytes };
}

/**
 * Parses a ZIP central directory directly from raw bytes and validates all entries
 * for symlinks, path traversal, and expanded size bounds without extracting anything.
 */
export function validateZipBuffer(buffer, targetDir, limits = DEFAULT_ARCHIVE_LIMITS) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    throw archiveError('ADDON_ARCHIVE_INVALID', 'Add-on archive is not a valid ZIP buffer.');
  }
  const minOffset = Math.max(0, buffer.length - 65557);
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= minOffset; i--) {
    if (buffer.readUInt32LE(i) === EOCD_SIGNATURE) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw archiveError('ADDON_ARCHIVE_INVALID', 'Add-on archive is missing a ZIP end-of-central-directory record.');
  }
  const entryCount = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);
  const maxEntries = limits.maxEntries ?? DEFAULT_ARCHIVE_LIMITS.maxEntries;
  if (entryCount > maxEntries) {
    throw archiveError('ADDON_ARCHIVE_TOO_MANY_ENTRIES', `Add-on archive exceeds maximum entry count (${entryCount} > ${maxEntries}).`);
  }
  if (cdOffset + cdSize > buffer.length) {
    throw archiveError('ADDON_ARCHIVE_INVALID', 'Add-on archive central directory extends past end of buffer.');
  }

  const entries = [];
  let pos = cdOffset;
  const cdEnd = cdOffset + cdSize;
  while (pos < cdEnd && entries.length < entryCount) {
    if (pos + 46 > cdEnd || buffer.readUInt32LE(pos) !== CDH_SIGNATURE) {
      throw archiveError('ADDON_ARCHIVE_INVALID', 'Add-on archive central directory header is malformed.');
    }
    const uncompressedSize = buffer.readUInt32LE(pos + 24);
    const nameLen = buffer.readUInt16LE(pos + 28);
    const extraLen = buffer.readUInt16LE(pos + 30);
    const commentLen = buffer.readUInt16LE(pos + 32);
    const externalAttr = buffer.readUInt32LE(pos + 38);
    const headerEnd = pos + 46 + nameLen + extraLen + commentLen;
    if (headerEnd > cdEnd) {
      throw archiveError('ADDON_ARCHIVE_INVALID', 'Add-on archive central directory entry is truncated.');
    }
    const name = buffer.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    entries.push({ entryName: name, externalAttr, uncompressedSize });
    pos = headerEnd;
  }
  return validateArchiveEntries(entries, targetDir, limits);
}

const GUARDED = Symbol.for('blackice.admZipArchiveGuardInstalled');

export function wrapAdmZipInstance(instance, limits = DEFAULT_ARCHIVE_LIMITS) {
  if (!instance || typeof instance !== 'object') return instance;
  if (typeof instance.extractAllTo === 'function') {
    const origExtractAllTo = instance.extractAllTo.bind(instance);
    instance.extractAllTo = function guardedExtractAllTo(targetPath, ...rest) {
      validateArchiveEntries(instance.getEntries(), targetPath, limits);
      return origExtractAllTo(targetPath, ...rest);
    };
  }
  if (typeof instance.extractAllToAsync === 'function') {
    const origExtractAllToAsync = instance.extractAllToAsync.bind(instance);
    instance.extractAllToAsync = function guardedExtractAllToAsync(targetPath, ...rest) {
      validateArchiveEntries(instance.getEntries(), targetPath, limits);
      return origExtractAllToAsync(targetPath, ...rest);
    };
  }
  if (typeof instance.extractEntryTo === 'function') {
    const origExtractEntryTo = instance.extractEntryTo.bind(instance);
    instance.extractEntryTo = function guardedExtractEntryTo(entry, targetPath, ...rest) {
      const targetEntry = typeof entry === 'string' ? instance.getEntry(entry) : entry;
      if (targetEntry) validateArchiveEntries([targetEntry], targetPath, limits);
      return origExtractEntryTo(entry, targetPath, ...rest);
    };
  }
  return instance;
}

export function installAddonArchiveGuard(limits = DEFAULT_ARCHIVE_LIMITS) {
  const require = createRequire(import.meta.url);
  const resolved = require.resolve('adm-zip');
  const OriginalAdmZip = require(resolved);
  if (OriginalAdmZip?.[GUARDED]) return OriginalAdmZip;
  function GuardedAdmZip(...args) {
    const instance = new OriginalAdmZip(...args);
    return wrapAdmZipInstance(instance, limits);
  }
  Object.assign(GuardedAdmZip, OriginalAdmZip);
  GuardedAdmZip[GUARDED] = true;
  if (require.cache[resolved]) {
    require.cache[resolved].exports = GuardedAdmZip;
  }
  return GuardedAdmZip;
}
