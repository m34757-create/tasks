# Manual Tasks snapshot backups

Open **Tasks → Settings → Backups → Download backup ZIP**. Keep the app open until the download starts, then keep the dated ZIP on your Mac or an external drive. Repeat whenever you want a new recovery point. This download is an ordinary archive: there is no installer or scheduled job to run.

## What the snapshot contains

- `tasks.json`: the canonical synced records, including projects, tasks, subtasks, list notes, tags and active Shopping items. Minimal deletion markers are retained so synchronization can keep removed items removed.
- `settings.json`: selected display and time-zone preferences, roster connection information, the AI provider/model and the sync endpoint for reference. Reapply these settings after a complete rebuild.
- Current Markdown notes, attachments and the private roster snapshot from the configured Tasks App folder, with file IDs and original paths recorded in the manifest.
- The current app source, including the frontend and Google Apps Script backend source, identified by a content fingerprint.
- A manifest with sizes and SHA-256 checksums, plus recovery instructions.

Existing **Backups**, **Source** and **Tools** folders are excluded from the current-data download so old archives do not recursively enter every new snapshot. The matching app source is read separately from the private `Source/Tasks-app-source.zip` package in your Tasks App folder and checked against the release's public integrity metadata. The full source ZIP is not hosted on the public app site. Connection secrets and provider API keys are excluded. Keep these credentials separately so a recovered installation can reconnect.

Native Google Sheets are exported with worksheet names, values and formulas. Native Docs and Slides are exported as PDFs. Raw Markdown, images and other supported files retain their bytes. Unsupported native file types and files above the backend's 20 MB limit fail visibly; they are not silently omitted.

## When a backup is complete

The full ZIP requires an online connection and a configured Drive workspace. The app first finishes pending edits, then verifies the task export and each downloaded file. It checks the task revision, source bundle and Drive inventory again before preparing the ZIP. If files change during the process, it stops with a message so you can retry from a consistent state.

**Last ZIP prepared** records when the app prepared the archive and started the browser download. Check your browser's Downloads list to confirm it was saved. Earlier ZIPs are never changed by a later backup. Keep more than one dated copy so you can recover from an accidental deletion that happened before the latest snapshot.

If you are offline, **Your data → Export JSON** remains available for the task records on that device; it does not include all Drive file bytes or app source.

## Restore data

1. Preserve your current tasks and files before restoring an older snapshot.
2. Unzip the snapshot into a new folder and read the included README and manifest.
3. In Tasks → Settings → Your data, choose **Import JSON** and select the saved `tasks.json`. Import merges by record ID and can replace the current version of an existing record. It does not automatically remove newer records that are absent from the snapshot.
4. Restore deleted Drive files from Drive Trash where possible, because this keeps their IDs. For permanently deleted files, use the recovered file copies. A Markdown note can also be restored through the app's note recovery control. Attach recovered files again through the relevant note if a new Drive file ID is needed.
5. Let synchronization finish and check the recovered tasks and notes before continuing normal use.

Shopping has no completed-item log in the app. A snapshot made before an item was ticked may still contain that active item; historical snapshots remain snapshots of their original state.

## Restore code

The source package includes the complete frontend and backend source. Restore through a new Git commit to preserve project history, and deploy the selected backend only if needed. Keep the current data when rolling back an interface change. Connection secrets and provider API keys need to be configured separately after a complete service rebuild.

## Maintain the source package when releasing the app

Run `python3 scripts/package-source.py --version VERSION` after source changes. Upload the generated `backup/tasks-source.zip` to the private Tasks App **Source** folder as **Tasks-app-source.zip**, replacing the current package after preserving the previous release. Publish the matching `backup/tasks-source.json` with the app. The generated ZIP is ignored by Git and must remain in the private Drive folder; an absent or mismatched package stops a full snapshot with a visible error.

The older hourly Mac helper remains documented in [MAC-LEGACY.md](MAC-LEGACY.md) for existing installations. The manual ZIP feature does not install, enable or depend on that helper.
