// Small, dependency-free ZIP (STORE) implementation. UTF-8 names, CRC32 and a
// central directory make these ordinary archives readable by Finder/Explorer.
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const LIMIT = 128 * 1024 * 1024;
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let bit = 0; bit < 8; bit++) n = n & 1 ? 0xedb88320 ^ n >>> 1 : n >>> 1;
  return n >>> 0;
});
export function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 255] ^ crc >>> 8;
  return (crc ^ 0xffffffff) >>> 0;
}
export function zipPath(value) {
  if (typeof value !== 'string' || !value || /[\\:\u0000-\u001f\u007f]/u.test(value) || encoder.encode(value).length > 4096) throw new Error('Unsafe or oversized archive path.');
  for (const part of value.split('/')) {
    if (!part || part === '.' || part === '..' || encoder.encode(part.normalize('NFD')).length > 230 || /[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)) throw new Error('Unsafe or oversized archive path.');
    for (const point of part) if (point.codePointAt(0) >= 0xd800 && point.codePointAt(0) <= 0xdfff) throw new Error('An archive path contains incomplete Unicode.');
  }
  return value;
}
const key = path => path.normalize('NFC').toLowerCase();
function bytesOf(value) {
  if (typeof value === 'string') return encoder.encode(value);
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  throw new Error('Archive entries must contain text or bytes.');
}
function dosTime(value) {
  const date = new Date(value ?? Date.now());
  if (!Number.isFinite(date.getTime())) throw new Error('Invalid archive timestamp.');
  const year = Math.max(1980, Math.min(2107, date.getUTCFullYear()));
  return { day: (year - 1980) << 9 | (date.getUTCMonth() + 1) << 5 | date.getUTCDate(), time: date.getUTCHours() << 11 | date.getUTCMinutes() << 5 | Math.floor(date.getUTCSeconds() / 2) };
}
function limits(options) {
  const maxBytes = Math.min(options.maxBytes ?? LIMIT, LIMIT), maxEntries = Math.min(options.maxEntries ?? 5100, 5100);
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 22 || !Number.isSafeInteger(maxEntries) || maxEntries < 1) throw new Error('Invalid archive limits.');
  return { maxBytes, maxEntries };
}
function ensureUnique(paths, path) {
  const normalized = key(path);
  if (paths.has(normalized) || paths.has(normalized + '/')) throw new Error('Archive has duplicate or conflicting paths.');
  const parts = normalized.split('/'); let parent = '';
  for (const part of parts.slice(0, -1)) {
    parent += (parent ? '/' : '') + part;
    if (paths.has(parent)) throw new Error('Archive has duplicate or conflicting paths.');
    paths.add(parent + '/');
  }
  paths.add(normalized);
}

export function createZip(entries, options = {}) {
  const { maxBytes, maxEntries } = limits(options);
  if (!Array.isArray(entries) || entries.length > maxEntries) throw new Error('Too many files for one archive.');
  const names = new Set(); let localSize = 0, directorySize = 0;
  const files = entries.map(entry => {
    const path = zipPath(entry.path); ensureUnique(names, path);
    const name = encoder.encode(path), data = bytesOf(entry.data), stamp = dosTime(entry.modifiedAt ?? options.date);
    const file = { name, data, stamp, offset: localSize };
    localSize += 30 + name.length + data.length; directorySize += 46 + name.length;
    if (localSize + directorySize + 22 > maxBytes) throw new Error('Snapshot exceeds the 128 MB archive limit. No ZIP was created.');
    file.crc = crc32(data);
    return file;
  });
  const bytes = new Uint8Array(localSize + directorySize + 22), view = new DataView(bytes.buffer);
  let directory = localSize;
  for (const file of files) {
    const { name, data, stamp, crc, offset } = file;
    view.setUint32(offset, 0x04034b50, true); view.setUint16(offset + 4, 20, true); view.setUint16(offset + 6, 0x0800, true);
    view.setUint16(offset + 10, stamp.time, true); view.setUint16(offset + 12, stamp.day, true);
    view.setUint32(offset + 14, crc, true); view.setUint32(offset + 18, data.length, true); view.setUint32(offset + 22, data.length, true);
    view.setUint16(offset + 26, name.length, true); bytes.set(name, offset + 30); bytes.set(data, offset + 30 + name.length);
    view.setUint32(directory, 0x02014b50, true); view.setUint16(directory + 4, 20, true); view.setUint16(directory + 6, 20, true); view.setUint16(directory + 8, 0x0800, true);
    view.setUint16(directory + 12, stamp.time, true); view.setUint16(directory + 14, stamp.day, true);
    view.setUint32(directory + 16, crc, true); view.setUint32(directory + 20, data.length, true); view.setUint32(directory + 24, data.length, true);
    view.setUint16(directory + 28, name.length, true); view.setUint32(directory + 42, offset, true); bytes.set(name, directory + 46);
    directory += 46 + name.length;
  }
  view.setUint32(directory, 0x06054b50, true); view.setUint16(directory + 8, files.length, true); view.setUint16(directory + 10, files.length, true);
  view.setUint32(directory + 12, directorySize, true); view.setUint32(directory + 16, localSize, true);
  return bytes;
}

// Verify the public source bundle before including it. Source packaging uses
// STORE too; reject encryption, alternate filenames, links and unsupported ZIP
// features rather than silently treating an unverified archive as app source.
export function inspectStoredZip(value, options = {}) {
  const bytes = bytesOf(value), { maxBytes, maxEntries } = limits(options);
  if (bytes.length < 22 || bytes.length > maxBytes) throw new Error('Invalid or oversized source ZIP.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), end = bytes.length - 22;
  if (view.getUint32(end, true) !== 0x06054b50 || view.getUint16(end + 20, true) !== 0) throw new Error('Source ZIP is incomplete or uses unsupported metadata.');
  const count = view.getUint16(end + 10, true), size = view.getUint32(end + 12, true), start = view.getUint32(end + 16, true);
  if (view.getUint16(end + 4, true) || view.getUint16(end + 6, true) || view.getUint16(end + 8, true) !== count || count > maxEntries || start + size !== end) throw new Error('Invalid source ZIP directory.');
  const names = new Set(), files = [], spans = []; let offset = start;
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || view.getUint32(offset, true) !== 0x02014b50) throw new Error('Invalid source ZIP entry.');
    const flags = view.getUint16(offset + 8, true), method = view.getUint16(offset + 10, true), checksum = view.getUint32(offset + 16, true);
    const compressed = view.getUint32(offset + 20, true), length = view.getUint32(offset + 24, true), nameLength = view.getUint16(offset + 28, true), extra = view.getUint16(offset + 30, true), comment = view.getUint16(offset + 32, true);
    const local = view.getUint32(offset + 42, true), external = view.getUint32(offset + 38, true);
    const kind = external >>> 16 & 0xf000;
    if ((flags & ~0x0800) || method !== 0 || compressed !== length || extra || comment || view.getUint16(offset + 34, true) || (kind && kind !== 0x8000) || offset + 46 + nameLength > end) throw new Error('Source ZIP must contain ordinary uncompressed files only.');
    const path = zipPath(decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength))); ensureUnique(names, path);
    if (local + 30 > start || view.getUint32(local, true) !== 0x04034b50 || view.getUint16(local + 6, true) !== flags || view.getUint16(local + 8, true) !== 0 || view.getUint32(local + 14, true) !== checksum || view.getUint32(local + 18, true) !== length || view.getUint32(local + 22, true) !== length || view.getUint16(local + 26, true) !== nameLength || view.getUint16(local + 28, true)) throw new Error('Source ZIP headers do not agree.');
    const dataStart = local + 30 + nameLength, dataEnd = dataStart + length;
    if (dataEnd > start || decoder.decode(bytes.subarray(local + 30, dataStart)) !== path) throw new Error('Invalid source ZIP file bounds.');
    const data = bytes.subarray(dataStart, dataEnd);
    if (crc32(data) !== checksum) throw new Error('Source ZIP failed its file checksum check.');
    files.push({ path, data, size: length, crc32: checksum }); spans.push([local, dataEnd]); offset += 46 + nameLength;
  }
  if (offset !== end) throw new Error('Source ZIP directory size does not match.');
  spans.sort((a, b) => a[0] - b[0]); let position = 0;
  for (const span of spans) { if (span[0] !== position) throw new Error('Source ZIP contains overlapping or unlisted data.'); position = span[1]; }
  if (position !== start) throw new Error('Source ZIP contains unlisted data.');
  return files;
}
