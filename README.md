# Tasks

A small, offline-capable task app for desktop and phone. The interface is a static site; task data, optional Markdown notes, attachments and roster snapshots remain in the user's Google account.

## v1.4.0

- A manual **Download backup ZIP** action in Settings replaces the Mac installer as the primary backup workflow. It packages current task records, linked Markdown notes, attachments, roster data and the matching application source. Every file and the final snapshot are verified before the download starts.
- A simple synced **Shopping** section below Someday. Checking an item removes it without adding a completed task, Trash item or Undo history. Opaque deletion markers prevent stale devices from restoring purchased items.
- Larger, bolder project group headings and larger progress icons.
- The existing time layout remains in place while alternative layouts are reviewed.

## v1.3.0

- Today, Upcoming, Roster, Anytime, Someday and Trash navigation. Legacy Inbox links redirect to Anytime; unassigned tasks remain available there. Legacy Logbook links redirect to Today without deleting completed records.
- Quiet am/pm time column after task titles and before dates. The stored title is preserved, including fixed-time wording. On narrow screens the time and date wrap below the title.
- New task and Ask AI controls above the work, a separate settings icon, a direct light/dark toggle, and tighter spacing within task groups.
- Editable synced tags, including add, rename, merge and removal with Undo.
- Optional notes for areas, projects, built-in lists, tasks and checklist steps. Long descriptions stay behind the Notes control. Notes support Markdown, links and optional attachments, with in-app viewers.
- Locally saved edits and attachment bytes, visible offline/pending/error states, synchronization on reconnect while the app is open, Drive conflict review and recovery of deleted notes.
- A private Notion roster snapshot with today, the remaining week and upcoming on-calls. Unknown days and provisional entries are explicit. The roster snapshot and source IDs are configured at runtime, never committed here.
- An hourly Mac backup installer with immutable, checksum-verified snapshots and recovery tools. A prepared installer is not a running backup; it must be installed on the Mac.

## Configuration

The existing Settings screen holds the authenticated Apps Script endpoint and secret. Never commit these values, provider API keys, private folder IDs, roster snapshots or personal task exports.

Backend installation and the private Drive folder layout are documented in [apps-script/README.md](apps-script/README.md). The backend preserves the existing task sync and AI relay. Notes and backups require its additional Drive permission.

Use **Settings → Backups → Download backup ZIP** to save a manual snapshot in your browser. Keep dated ZIPs on the Mac or an external drive. See [backup/README.md](backup/README.md) for contents, verification and recovery. The older Mac scripts are retained for existing installations and rollback, but are no longer the primary interface.

Before publishing a source change, run `python3 scripts/package-source.py --version 1.4.0`. Upload the generated `backup/tasks-source.zip` to the private Tasks App **Source** folder as **Tasks-app-source.zip** and commit only the matching `backup/tasks-source.json` integrity metadata. The ZIP is ignored by Git and is read through the existing authenticated Drive backend when making a backup. The archive excludes its own generated outputs, old ZIP archives and runtime/private files. Its content fingerprint identifies the packaged source without a circular dependency on the containing Git commit.

## Validation

```sh
node --test tests/*.test.mjs backup/tests/*.test.cjs
```

The suites cover AI mutation boundaries and Undo, time formatting, Markdown safety, note/attachment merging, offline and concurrent edits, backend authentication and workspace scope, and snapshot verification and recovery. Live Google authorization, deployment and browser layout are separate checks.

## Rollback checkpoint

Before the v1.3.0 work, v1.2.1 was saved at commit `aa0b4ee1f8c8f45ade532dd143b32f16a2639ac7` on branch `backup/pre-redesign-2026-12-03-v1.2.1`. Its tree is `d304bc58809553c4b98f0f0fd8a79ad9f95329e6`.

The private `Tasks App/Backups` folder contains the v1.2.1 source ZIP, the original Apps Script source and a copy of the synced database from that checkpoint. The older palette checkpoint is retained there too.

For an interface rollback, publish a new main-branch commit using the saved v1.2.1 tree. This preserves Git history. The browser database remains version 1, so the rollback app can still open existing task records. Keep the current task database when rolling back code; this preserves edits made after the checkpoint. If the backend itself needs rollback, the Apps Script deployment's version 1 remains available in Manage deployments.

Before v1.4.0, the complete v1.3.0 source and database were also preserved in the private Backups folder. The Git checkpoint is `backup/pre-manual-zip-shopping-2026-12-03-v1.3.0`, commit `162386c449610fc0b8f552bcc44beedd3298d199`.

For data recovery, first preserve the current database and files. Unzip a manual snapshot, read its recovery instructions, then import its canonical `tasks.json` or recover selected Markdown/files. Import merges records by ID; it is not an automatic replacement of the entire current database. A checkpoint database is a point-in-time copy and should only replace current data deliberately. Code rollback and data recovery are separate operations.
