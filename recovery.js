// Read-only recovery for the original Tasks browser database. This module has
// no network operations and never writes, upgrades or deletes saved data.
import { createZip, inspectStoredZip } from './zip.js';

const encoder = new TextEncoder();
const MAX_BYTES = 128 * 1024 * 1024;
const MAX_ENTRIES = 5100;
const DB_NAME = 'tasks-db';
const SECRET_META_KEY = /^(?:sync|ai)$|(?:^|[-_:])(?:auth|credentials?|secrets?|tokens?|api[-_]?keys?)(?:$|[-_:])/i;

export class RecoveryError extends Error {
  constructor(code, message) { super(message); this.name = 'RecoveryError'; this.code = code; }
}

const fail = (code, message) => { throw new RecoveryError(code, message); };
const json = value => JSON.stringify(value, null, 2) + '\n';
const pointer = value => String(value).replaceAll('~', '~0').replaceAll('/', '~1');

function readJSON(storage, key) {
  try { const text = storage?.getItem(key); return text ? JSON.parse(text) : null; }
  catch { return null; }
}

function pick(value, names) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(names.filter(name => Object.hasOwn(value, name)).map(name => [name, value[name]]));
}

export function safeSettings(storage) {
  return {
    format: 'kivsu-legacy-preferences-v1',
    preferences: pick(readJSON(storage, 'prefs'), ['tz', 'autoTz', 'theme', 'palette', 'groupToday', 'autoPlan', 'notify', 'collapsedAreas']),
    workspace: pick(readJSON(storage, 'tasksWorkspace'), ['rootFolderId', 'rootFolderUrl', 'rosterFileId', 'rosterAvailable']),
    roster: pick(readJSON(storage, 'roster'), ['sheetUrl', 'tab', 'name', 'codes', 'layout', 'csvUrl']),
    rosterCache: readJSON(storage, 'rosterCache'),
    rosterSnapshot: readJSON(storage, 'notionRosterCacheV1'),
    dayPlan: readJSON(storage, 'plan'),
  };
}

function knownCredentials(storage) {
  const sync = readJSON(storage, 'sync') || {}, ai = readJSON(storage, 'ai') || {};
  const values = [sync.secret, sync.token, sync.apiKey, ai.key, ai.apiKey, ai.token, ai.secret];
  function strings(value) {
    if (typeof value === 'string') values.push(value);
    else if (value && typeof value === 'object') Object.values(value).forEach(strings);
  }
  strings(ai.keys);
  return [...new Set(values.filter(value => typeof value === 'string' && value.length))];
}

function openExisting(indexedDB) {
  return new Promise((resolve, reject) => {
    let request, newlyCreated = false, finished = false;
    const timer = setTimeout(() => finish(new RecoveryError('storage-busy', 'This browser could not open its saved Tasks data. Keep this browser profile and try again.')), 15000);
    function finish(error, value) {
      if (finished) { value?.close?.(); return; }
      finished = true; clearTimeout(timer);
      if (error) reject(error); else resolve(value);
    }
    try { request = indexedDB.open(DB_NAME); }
    catch { finish(new RecoveryError('storage-unavailable', 'Saved browser storage is not accessible here. Your data is unchanged.')); return; }
    request.onupgradeneeded = event => {
      // Without a version, an existing database is never upgraded. If absent,
      // abort creation so a recovery visit does not create an empty Tasks DB.
      newlyCreated = event.oldVersion === 0;
      try { request.transaction.abort(); } catch {}
    };
    request.onsuccess = () => finish(null, request.result);
    request.onerror = () => newlyCreated ? finish(null, null) : finish(new RecoveryError('storage-read', 'Saved Tasks data could not be read. Your browser data is unchanged.'));
    request.onblocked = () => finish(new RecoveryError('storage-busy', 'Saved Tasks data is busy in another tab. Finish editing there, then try the download again.'));
  });
}

function readStores(database) {
  return new Promise((resolve, reject) => {
    const names = ['records', 'meta'].filter(name => database.objectStoreNames.contains(name));
    if (!names.includes('records')) { reject(new RecoveryError('storage-shape', 'The saved database has an unfamiliar format. It has been left unchanged.')); return; }
    let transaction, records = [], keys = [], values = [], error;
    try {
      transaction = database.transaction(names, 'readonly');
      transaction.oncomplete = () => {
        if (!Array.isArray(records) || !Array.isArray(keys) || !Array.isArray(values) || keys.length !== values.length) error = new RecoveryError('storage-read', 'The saved data could not be read completely. No partial recovery ZIP was created.');
        if (error) reject(error); else resolve({ records, metaEntries: keys.map((key, index) => ({ key, value: values[index] })) });
      };
      transaction.onerror = transaction.onabort = () => reject(new RecoveryError('storage-read', 'The saved data could not be read completely. No partial recovery ZIP was created.'));
      function get(request, apply) {
        request.onsuccess = () => apply(request.result);
        request.onerror = () => { error = new RecoveryError('storage-read', 'The saved data could not be read completely. No partial recovery ZIP was created.'); };
      }
      // Queue all reads within one readonly transaction before yielding. Blob
      // objects are captured with the same record/meta snapshot and read later.
      get(transaction.objectStore('records').getAll(), result => { records = result; });
      if (names.includes('meta')) {
        const meta = transaction.objectStore('meta');
        get(meta.getAllKeys(), result => { keys = result; });
        get(meta.getAll(), result => { values = result; });
      }
    } catch { reject(new RecoveryError('storage-read', 'The saved data could not be read completely. No partial recovery ZIP was created.')); }
  });
}

export async function readLocalSnapshot({ indexedDB = globalThis.indexedDB, storage = globalThis.localStorage, location = globalThis.location, now = () => new Date() } = {}) {
  if (!indexedDB) fail('storage-unavailable', 'This browser cannot access saved Tasks data. Use the browser profile where you used Tasks.');
  if (typeof indexedDB.databases === 'function') {
    try {
      const databases = await indexedDB.databases();
      if (!databases.some(database => database.name === DB_NAME)) return { exists: false, records: [], metaEntries: [] };
    } catch { /* Some browsers disallow enumeration but permit opening by name. */ }
  }
  const database = await openExisting(indexedDB);
  if (!database) return { exists: false, records: [], metaEntries: [] };
  try {
    const contents = await readStores(database);
    return {
      exists: true,
      capturedAt: now().toISOString(),
      source: { application: 'Tasks (retired)', database: DB_NAME, databaseVersion: database.version, origin: location?.origin || '', path: location?.pathname || '/tasks/' },
      ...contents,
      settings: safeSettings(storage),
      credentials: knownCredentials(storage), // Memory only; never serialized.
    };
  } finally { database.close(); }
}

async function sha256(bytes) {
  if (!globalThis.crypto?.subtle) fail('integrity-unavailable', 'A verified recovery ZIP needs a secure browser connection. Open this page over HTTPS and try again.');
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(value => value.toString(16).padStart(2, '0')).join('');
}

function secretPatterns(credentials) {
  const texts = new Set();
  for (const value of credentials || []) {
    if (typeof value !== 'string' || !value) continue;
    texts.add(value); texts.add(JSON.stringify(value).slice(1, -1));
  }
  return [...texts].map(value => encoder.encode(value));
}

function containsBytes(haystack, needle) {
  if (!needle.length || needle.length > haystack.length) return false;
  const last = haystack.length - needle.length;
  for (let index = 0; index <= last; index++) {
    if (haystack[index] !== needle[0]) continue;
    let next = 1; while (next < needle.length && haystack[index + next] === needle[next]) next++;
    if (next === needle.length) return true;
  }
  return false;
}

function checkCredentials(bytes, patterns) {
  if (patterns.some(pattern => containsBytes(bytes, pattern))) fail('credential-in-data', 'A current connection credential appears in the saved recovery content. No ZIP was created. Your browser data is unchanged; keep this browser profile for assisted recovery.');
}

function safeAttachmentName(value) {
  const last = String(value || 'attachment.bin').split(/[\\/]/).pop();
  const name = last.normalize('NFKD').replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^[.\-]+|[.\-]+$/g, '').slice(0, 80);
  return name || 'attachment.bin';
}

function serializer({ entries, typedValues, patterns, maxBytes, maxEntries }) {
  let totalBytes = 0, binaryCount = 0;
  const binarySeen = new WeakMap();
  function budget(size) {
    if (!Number.isSafeInteger(size) || size < 0 || totalBytes + size > maxBytes) fail('too-large', 'The saved data is too large for one 128 MB recovery ZIP. No partial ZIP was created. Keep this browser profile for assisted recovery.');
    if (entries.length + 3 > maxEntries) fail('too-many-files', 'The saved data contains too many files for one recovery ZIP. No partial ZIP was created.');
    totalBytes += size;
  }
  async function binary(value, file, path, kind) {
    if (binarySeen.has(value)) { typedValues.push({ file, pointer: path, ...binarySeen.get(value) }); return null; }
    const blob = kind === 'Blob' || kind === 'File';
    const size = blob ? value.size : value.byteLength;
    budget(size);
    let bytes;
    try { bytes = blob ? new Uint8Array(await value.arrayBuffer()) : value instanceof ArrayBuffer ? new Uint8Array(value.slice(0)) : new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength)); }
    catch { fail('attachment-read', 'A local attachment could not be read completely. No partial recovery ZIP was created.'); }
    if (bytes.length !== size) fail('attachment-read', 'A local attachment could not be read completely. No partial recovery ZIP was created.');
    checkCredentials(bytes, patterns);
    const entryPath = `attachments/${String(++binaryCount).padStart(6, '0')}-${safeAttachmentName(value.name)}`;
    const info = { type: kind, archivePath: entryPath, size, sha256: await sha256(bytes), ...(blob ? { mimeType: value.type || '', ...(kind === 'File' ? { name: value.name, lastModified: value.lastModified } : {}) } : {}) };
    entries.push({ path: entryPath, data: bytes }); binarySeen.set(value, info);
    typedValues.push({ file, pointer: path, ...info });
    return null;
  }
  async function encode(value, file, path = '', ancestors = new Set()) {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
    if (typeof value === 'number') {
      if (Number.isFinite(value) && !Object.is(value, -0)) return value;
      typedValues.push({ file, pointer: path, type: 'Number', value: Object.is(value, -0) ? '-0' : String(value) }); return null;
    }
    if (typeof value === 'undefined') { typedValues.push({ file, pointer: path, type: 'Undefined' }); return null; }
    if (typeof value === 'bigint') { typedValues.push({ file, pointer: path, type: 'BigInt', value: value.toString() }); return null; }
    if (typeof value !== 'object') fail('unsupported-data', 'The saved data contains an unfamiliar value. No partial recovery ZIP was created.');
    if (ancestors.has(value) || ancestors.size > 100) fail('unsupported-data', 'The saved data has an unfamiliar structure. No partial recovery ZIP was created.');
    if (typeof Blob !== 'undefined' && value instanceof Blob) return binary(value, file, path, typeof File !== 'undefined' && value instanceof File ? 'File' : 'Blob');
    if (value instanceof ArrayBuffer) return binary(value, file, path, 'ArrayBuffer');
    if (ArrayBuffer.isView(value)) return binary(value, file, path, value.constructor.name);
    if (value instanceof Date) { typedValues.push({ file, pointer: path, type: 'Date', value: Number.isFinite(value.getTime()) ? value.toISOString() : null }); return null; }
    const next = new Set(ancestors); next.add(value);
    if (value instanceof Map || value instanceof Set) {
      typedValues.push({ file, pointer: path, type: value instanceof Map ? 'Map' : 'Set' });
      value = [...value];
    }
    if (Array.isArray(value)) {
      const result = [];
      for (let index = 0; index < value.length; index++) {
        const child = `${path}/${index}`;
        if (!(index in value)) { typedValues.push({ file, pointer: child, type: 'ArrayHole' }); result.push(null); }
        else result.push(await encode(value[index], file, child, next));
      }
      return result;
    }
    if (![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail('unsupported-data', 'The saved data contains an unfamiliar object. No partial recovery ZIP was created.');
    const result = Object.create(null);
    for (const key of Object.keys(value)) result[key] = await encode(value[key], file, `${path}/${pointer(key)}`, next);
    return result;
  }
  async function document(path, value) {
    const data = encoder.encode(json(await encode(value, path)));
    budget(data.length); checkCredentials(data, patterns); entries.push({ path, data });
  }
  return { document, budget };
}

const RECOVERY_README = `# Kivsu local recovery

This ZIP preserves saved data from one browser profile at the retired Tasks origin. It does not download the current Drive workspace or app source, contact the backend, or change browser storage. Use Kivsu's manual backup for a complete current data-and-code snapshot.

## Contents

- records.json: every saved record, including revision ancestry (_base, _baseRev), pending flags (_dirty), deleted records, projects, notes, tags and Shopping deletion markers.
- meta.json: saved note base hashes/Markdown, conflict copies, source revision and local attachment descriptors. Credential containers are excluded.
- settings.json: an explicit allowlist of display preferences, workspace IDs, roster information and a saved day plan. Sync connection settings and AI keys are excluded.
- attachments/: exact bytes of local Blobs, Files, ArrayBuffers and typed arrays. Empty files are included. Existing original filenames remain in meta.json or typedValues metadata.
- manifest.json: scope, counts, exclusions, per-file SHA-256 hashes and typed-value pointers.
- checksums.sha256: integrity checks for every other ZIP entry, including manifest.json.

## Preserve and recover

Keep this ZIP privately and keep the original browser profile until recovery is complete. The page only starts a download; check that the file reached Downloads. It does not delete browser data or mark pending edits as synced.

Do not blindly import this archive over the latest Kivsu records. Compare each pending record with its original _base and the current canonical record, preserve note conflicts, and merge by stable ID and revision. Unchanged stale fields must not overwrite newer migrated notes or restore deleted items. Restore attachment bytes and update their links only as part of that reviewed merge.

An archive is a snapshot at its capturedAt time. Finish edits in any older open Tasks tabs before downloading another copy. An edit that only exists in an old tab's memory is not accessible to this page.

## Typed values

JSON-compatible record and metadata values are preserved directly. manifest.json typedValues uses JSON Pointer paths into the named JSON file for values JSON cannot represent. Blob/File/ArrayBuffer/typed-array positions contain null; restore their exact bytes from archivePath using the listed type, MIME type and File properties. Date, Undefined, BigInt, special Number and ArrayHole positions contain null with their type/value in the manifest. Map and Set positions contain arrays; restore children first, then their container type. No object properties are silently removed. Cyclic or unsupported structures stop the export without changing the source.

The checksums can be verified on macOS by opening Terminal in the extracted folder and running: shasum -a 256 -c checksums.sha256

This is a local recovery copy, not an automatic backup schedule.
`;

export async function createRecoveryArchive(snapshot, { maxBytes = MAX_BYTES, maxEntries = MAX_ENTRIES } = {}) {
  if (!snapshot?.exists || !Array.isArray(snapshot.records) || !Array.isArray(snapshot.metaEntries)) fail('no-data', 'No saved Tasks data was found in this browser.');
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 22 || maxBytes > MAX_BYTES || !Number.isSafeInteger(maxEntries) || maxEntries < 7 || maxEntries > MAX_ENTRIES) fail('invalid-limit', 'The recovery limits are invalid. No ZIP was created.');
  const createdAt = new Date(snapshot.capturedAt || Date.now());
  if (!Number.isFinite(createdAt.getTime())) fail('invalid-time', 'The saved snapshot time is invalid. No ZIP was created.');
  const entries = [], typedValues = [], patterns = secretPatterns(snapshot.credentials);
  const excludedMetadataKeys = [];
  const metaEntries = snapshot.metaEntries.filter(entry => {
    if (typeof entry.key === 'string' && SECRET_META_KEY.test(entry.key)) { excludedMetadataKeys.push(entry.key); return false; }
    return true;
  });
  const encode = serializer({ entries, typedValues, patterns, maxBytes, maxEntries });
  await encode.document('records.json', { format: 'kivsu-legacy-records-v1', capturedAt: createdAt.toISOString(), source: snapshot.source || {}, records: snapshot.records });
  await encode.document('meta.json', { format: 'kivsu-legacy-metadata-v1', entries: metaEntries });
  await encode.document('settings.json', snapshot.settings || {});
  const readme = encoder.encode(RECOVERY_README); encode.budget(readme.length); checkCredentials(readme, patterns); entries.push({ path: 'README.md', data: readme });
  const manifest = {
    format: 'kivsu-local-recovery-v1', capturedAt: createdAt.toISOString(), source: snapshot.source || {},
    counts: { records: snapshot.records.length, pendingRecords: snapshot.records.filter(record => record?._dirty).length, deletedRecords: snapshot.records.filter(record => record?.deleted).length, metaEntries: metaEntries.length, attachmentFiles: entries.filter(entry => entry.path.startsWith('attachments/')).length },
    scope: 'Saved browser data only. No backend sync, Drive fetch or source-code backup. No browser data was changed.',
    credentials: 'Connection settings and AI keys excluded; any configured credential detected in recovered content stops archive creation.',
    excludedMetadataKeys, typedValues,
    files: await Promise.all(entries.map(async entry => ({ path: entry.path, bytes: entry.data.length, sha256: await sha256(entry.data) }))),
  };
  const manifestBytes = encoder.encode(json(manifest)); checkCredentials(manifestBytes, patterns); entries.push({ path: 'manifest.json', data: manifestBytes });
  const checksums = encoder.encode((await Promise.all(entries.map(async entry => `${await sha256(entry.data)}  ${entry.path}`))).join('\n') + '\n');
  checkCredentials(checksums, patterns); entries.push({ path: 'checksums.sha256', data: checksums });
  let bytes;
  try {
    bytes = createZip(entries, { date: createdAt, maxBytes, maxEntries });
    const verified = inspectStoredZip(bytes, { maxBytes, maxEntries });
    if (verified.length !== entries.length || verified.some((entry, index) => entry.path !== entries[index].path || entry.size !== entries[index].data.length)) throw new Error('Verification mismatch');
  } catch { fail('archive-verification', 'The recovery ZIP could not be completed and verified. No partial ZIP was created. Your browser data is unchanged.'); }
  return { bytes, filename: `Kivsu-local-recovery-${createdAt.toISOString().replaceAll(':', '-').replace(/\.\d{3}Z$/, 'Z')}.zip`, sha256: await sha256(bytes) };
}
