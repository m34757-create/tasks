/* Shared validation. Runs in macOS JavaScript for Automation and Node tests. */
var TasksBackupCore = (function () {
  'use strict';
  var FORMAT = 'tasks-workspace-backup-v1';
  function fail(message) { throw new Error(message); }
  function object(value, name) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail(name + ' is not an object.');
    return value;
  }
  function id(value) {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,250}$/.test(value)) fail('Invalid Drive file identifier.');
    return value;
  }
  function utf8Length(value) {
    return Array.from(String(value)).reduce(function (total, c) {
      var cp = c.codePointAt(0);
      if (cp >= 0xd800 && cp <= 0xdfff) fail('A filename contains incomplete Unicode text.');
      return total + (cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4);
    }, 0);
  }
  function clipUtf8(value, maxBytes) {
    var result = '', count = 0;
    Array.from(String(value)).some(function (c) {
      var length = utf8Length(c.normalize('NFD'));
      if (count + length > maxBytes) return true;
      result += c; count += length; return false;
    });
    return result;
  }
  function relativePath(value) {
    if (typeof value !== 'string' || !value || value.length > 1800 || /[\\:\u0000-\u001f\u007f]/.test(value)) fail('Unsafe backup file path.');
    var parts = value.split('/');
    if (parts.some(function (p) { return !p || p === '.' || p === '..' || utf8Length(p.normalize('NFD')) > 230; })) fail('Unsafe or oversized backup file path.');
    return value;
  }
  function endpoint(value) {
    if (typeof value !== 'string' || !/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(value)) {
      fail('Use the Google Apps Script web app URL from Tasks Settings, ending in /exec.');
    }
    return value;
  }
  function manifest(value) {
    object(value, 'Manifest');
    if (value.ok !== true || value.format !== FORMAT || value.complete !== true || !Array.isArray(value.files)) fail('The server did not return a complete supported backup inventory. Update the Tasks backend first.');
    if (!Number.isFinite(Date.parse(value.createdAt))) fail('The backup inventory has no valid creation time.');
    id(value.rootFolderId);
    if (value.files.length > 5000) fail('This backup supports at most 5,000 files. No complete snapshot was created.');
    var ids = Object.create(null), paths = Object.create(null);
    value.files.forEach(function (file) {
      object(file, 'File'); id(file.id); relativePath(file.path);
      var pathKey = file.path.normalize('NFC').toLowerCase();
      if (ids[file.id] || paths[pathKey]) fail('Duplicate file identifier or case-insensitive path in the backup inventory.');
      ids[file.id] = true; paths[pathKey] = true;
      if (!Number.isFinite(Date.parse(file.modifiedTime))) fail('A file is missing its modification time.');
      if (typeof file.mimeType !== 'string' || !file.mimeType) fail('A file is missing its content type.');
    });
    return value;
  }
  function inventoryKey(value) {
    manifest(value);
    return JSON.stringify([value.rootFolderId, value.files.map(function (file) {
      return [file.id, file.path, file.mimeType, file.modifiedTime, String(file.size == null ? '' : file.size)];
    }).sort(function (a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0; })]);
  }
  function unchanged(first, second) {
    if (inventoryKey(first) !== inventoryKey(second)) fail('Drive files changed during backup. The previous snapshots are safe; a fresh attempt will run next hour.');
    return true;
  }
  function fileResponse(entry, value) {
    object(value, 'File download');
    if (value.ok !== true || value.id !== entry.id || value.path !== entry.path || value.modifiedTime !== entry.modifiedTime) fail('A file changed during download, or the server returned the wrong file.');
    if (typeof value.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(value.sha256)) fail('A downloaded file is missing its checksum.');
    if (!Number.isSafeInteger(value.size) || value.size < 0 || value.size > 25 * 1024 * 1024) fail('A downloaded file has an unsupported size.');
    if (typeof value.dataBase64 !== 'string' || value.dataBase64.length % 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value.dataBase64)) fail('A downloaded file has invalid encoded data.');
    var padding = value.dataBase64.endsWith('==') ? 2 : value.dataBase64.endsWith('=') ? 1 : 0;
    if (value.dataBase64.length / 4 * 3 - padding !== value.size) fail('A downloaded file is incomplete.');
    return value;
  }
  function taskExport(response) {
    object(response, 'Task export');
    if (response.ok !== true || !Array.isArray(response.records) || !Number.isSafeInteger(response.rev) || response.rev < 0) fail('The task database could not be exported.');
    var seen = Object.create(null);
    var records = response.records.map(function (item) {
      object(item, 'Task record'); object(item.data, 'Task record data');
      // Back up every record kind, including list notes, settings and future schemas.
      // The export is data, never code; whitelisting current UI kinds would lose new records.
      if (typeof item.data.id !== 'string' || !item.data.id || item.id !== item.data.id || seen[item.id] || typeof item.data.kind !== 'string' || !item.data.kind || item.data.kind.length > 100) fail('The task export contains an invalid or duplicate record.');
      seen[item.id] = true;
      // Only the three known browser sync markers are transient. Preserve every
      // other server field, even one introduced by a later app version.
      var result = JSON.parse(JSON.stringify(item.data));
      delete result._dirty; delete result._baseRev; delete result._base;
      return result;
    });
    return { format: 'tasks-json-v1', exportedAt: new Date().toISOString(), serverRevision: response.rev, records: records };
  }
  function snapshot(value) {
    object(value, 'Snapshot');
    if (value.format !== FORMAT || value.complete !== true || !Array.isArray(value.files) || typeof value.createdAt !== 'string') fail('Choose a completed Tasks backup snapshot.');
    var paths = Object.create(null);
    value.files.forEach(function (f) {
      relativePath(f.path); id(f.id);
      if (typeof f.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(f.sha256) || !Number.isSafeInteger(f.size) || f.size < 0) fail('A snapshot file has invalid metadata.');
      var key = f.path.normalize('NFC').toLowerCase();
      if (paths[key]) fail('The snapshot has duplicate file paths.');
      paths[key] = true;
    });
    if (typeof value.tasksSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.tasksSha256)) fail('The snapshot has no task database checksum.');
    return value;
  }
  function xml(value) { return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;'); }
  return { FORMAT: FORMAT, endpoint: endpoint, manifest: manifest, inventoryKey: inventoryKey, unchanged: unchanged, fileResponse: fileResponse, taskExport: taskExport, snapshot: snapshot, relativePath: relativePath, utf8Length: utf8Length, clipUtf8: clipUtf8, xml: xml };
}());
if (typeof module !== 'undefined' && module.exports) module.exports = TasksBackupCore;
