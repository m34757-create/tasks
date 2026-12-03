# Tasks private Drive workspace

`Code.gs` preserves the existing task sync, AI relay, roster, and reminder backend. `TasksWorkspace.gs` adds optional Markdown notes, attachments, a private roster snapshot, and read-only exports for the Mac backup worker.

## Install into the existing deployment

1. Keep a copy of the existing Apps Script source and the task database before changing the deployment.
2. Replace `Code.gs` with this version and add `TasksWorkspace.gs` in the same Apps Script project. The two files can also be concatenated into one `Code.gs`.
3. If Google requests Drive access, run `authorizeWorkspace` in the editor and approve it through the signed-in owner's Google authorization flow. It does not print the sync secret.
4. Edit the existing web-app deployment to use the new version. Preserve the deployment URL, execution identity, access setting, and all existing Script Properties.
5. From the authenticated app call `workspaceSetup` with the existing private project `rootFolderId`. An optional `rosterFileId` identifies a JSON snapshot already stored inside that folder. Neither value belongs in the public source repository.

All new actions go through the existing `SECRET` verification in `doPost`. The workspace dispatcher is called after authentication and before any action-specific lock. Mutating workspace actions use a script lock. Do not move this dispatcher ahead of authentication.

## Organization and data

- `Notes/Tasks`, `Notes/Projects`, `Notes/Areas`, `Notes/Lists`, and `Notes/Subtasks` hold `.md` files.
- `Attachments/<record-id>` holds uploaded files. Every upload is checked against its byte count and SHA-256 digest; retries reuse the same attachment identity.
- `Backups/Note history` holds independent note checkpoints before an external edit is replaced and periodically while a note changes. No history files are automatically deleted.
- The project folder can also hold the current database, readable task export, roster snapshot, code archives, and rollback copies.

The app keeps ordinary task fields compatible with the existing record protocol. Optional `driveNote` references and `attachments` descriptors live on tasks, projects, areas, built-in list-note records, and checklist items. Text is kept in `note`; source links and source details are included in the generated Markdown document. Empty items do not receive a Drive file until a note or attachment is added.

Notes and attachment bytes are saved on the device before upload. Attachment blobs use the existing IndexedDB `meta` store, so the database remains version 1 and the saved v1.2.1 app can still open it after a code rollback. The browser must be open, or reopened, to send queued changes after a device reconnects. A Mac backup does not depend on the browser staying open.

If persistent browser storage is unavailable, text follows the existing session-memory fallback. The note window explicitly identifies that state and blocks new attachment creation instead of claiming its bytes were saved offline. `noteState.persistent` exposes this capability to the app. Removing an attachment link retains its Drive file and device copy for Undo and recovery.

The app uses content hashes to distinguish an unchanged note from a simultaneous Drive edit. A clean local copy can adopt a Drive edit. Conflicting versions require a choice in the note window; the backend does not overwrite a mismatched revision. Deleting a note in Drive places it in a recovery state. **Restore note to Drive** restores or recreates it from the retained device copy. Task deletion does not delete associated Drive files.

## Frontend API

`initDriveNotes()` runs after the record store initializes. `onNotes(callback)` publishes `noteState` changes. `noteState` reports `off`, `offline`, `setup`, `syncing`, `queued`, `attention`, `error`, or `ok`; task sync and note sync have distinct status so an unconfigured note service is not reported as a completed upload.

`openNote(recordId, checklistId?)` opens the note inside the app, and `chooseNoteFiles(recordId, checklistId?)` opens a file picker. `attachFile(recordId, file, checklistId?)` accepts a selected browser `File` after a manual task has been created. Text, Markdown, JSON, images, and PDF files have in-app viewers; other formats offer a download. Scriptable HTML and SVG attachments are not injected into the app.

`connectWorkspace(rootFolderId, {rosterFileId}?)` configures the server folder and caches its observed metadata locally. `workspaceConfig()` returns the device's last observed `rootFolderId`, `rootFolderUrl`, optional `lastBackup`, and `rosterAvailable`. It contains no credential. The existing sync settings continue to hold the deployment URL and secret.

## Mac backup protocol

All requests use the existing authenticated JSON POST envelope `{action, secret, ...payload}`.

- `workspaceBackupManifest` returns `format: "tasks-workspace-backup-v1"`, `createdAt`, `rootFolderId`, `complete: true`, and a complete `files` array. Each entry has `id`, stable relative `path`, original `mimeType`, `size`, and `modifiedTime`. It fails if it cannot enumerate the entire workspace.
- `workspaceBackupFile` accepts `fileId` and returns `id`, the same `path`, exported `mimeType`, `dataBase64`, SHA-256 `sha256`, decoded `size`, and `modifiedTime`. It refuses files outside the configured workspace and exports larger than 20 MB.
- Backup path components preserve stable Drive IDs and are bounded to 230 UTF-8 bytes after Unicode NFD normalization for macOS recovery. Truncating a backup label never changes its actual Drive filename.
- Native Google Sheets are exported as `.spreadsheet.json` with tab names, values, formulas, and time zone. Other supported native documents export to PDF. Raw Markdown, JSON, images, and archives preserve their original bytes. A separate `sync` request with `since: 0` and `changes: []` returns the canonical task records for an app-importable snapshot.
- Native Apps Script projects and shortcuts are explicitly unsupported by the file endpoint. Keep readable `.gs` source copies in the workspace; do not silently count a failed native export as a complete backup.
- `workspaceBackupComplete` accepts `completedAt`, `fileCount`, `taskCount`, and `snapshotId` after the Mac worker has verified and atomically completed its local snapshot. The last reported completion is available through `workspaceBackupStatus` and `workspaceStatus.lastBackup`.

The installer must complete an initial real snapshot before it installs a scheduled job. A prepared installer alone is not a running Mac backup. Snapshots should be append-only and kept outside the mirrored Drive folder so a Drive deletion is not copied into existing backups.

## Validation

`node --test tests/markdown-notes.test.mjs tests/drive-notes-sync.test.mjs tests/workspace-backend.test.mjs` checks escaping, URL filtering, linked content preservation, concurrent edits during task/note sync, focused-editor merging, clear/restore behavior, pending attachments, offline/storage fallback, authentication boundaries, idempotent writes, attachment checksums, scoped downloads, Unicode backup paths, native Sheets exports, and truthful backup metadata. Live Google authorization and deployment are separate integration checks.
