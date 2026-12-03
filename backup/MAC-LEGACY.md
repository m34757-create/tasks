# Tasks backups on your Mac

This is the installer for an independent, versioned copy of your Tasks project in Google Drive. **Creating or downloading these files does not install a backup job.** Run the installer on the Mac once; it verifies a complete first snapshot before enabling the hourly schedule.

## Install

1. Download and unzip the complete **Tasks Mac Backup** package on your Mac. Keep its files together.
2. Double-click **Install-Tasks-Backup.command**. It opens Terminal and runs as your usual Mac account; it does not need administrator access.
3. Paste the Google Apps Script web app URL from **Tasks → Settings → Sync**. Choose the default `~/Tasks Backups` destination, or another local folder outside Google Drive and iCloud Drive.
4. Paste your existing Tasks sync secret at the password prompt. The secret is stored in your login Keychain. It is not saved in the scripts, configuration, logs, or command history.
5. Leave the first backup running until you see **“Installed. A complete, verified snapshot exists and hourly backups are enabled.”** A connection or export error prevents the schedule from being enabled and explains the problem.

The Drive notes/backup extension must already be installed in your Google Apps Script backend. An older backend cannot provide the workspace inventory; the installer reports this instead of creating a misleading empty backup.

If macOS opens a `.command` file as text, open Terminal, type `chmod +x `, drag the extracted `.command` files into the window, and press Return. Then double-click the installer again. Only run the package you downloaded from your own Tasks project.

## What runs

- An hourly per-user LaunchAgent, `com.tasksapp.backup`, while you are logged in. It also runs at login. A sleeping or powered-off Mac cannot create a new backup; missed intervals are coalesced when macOS resumes the job.
- A private copy of every supported file under your configured **Tasks App** Drive folder: Markdown notes, images and other attachments, source-code archives, and existing checkpoints.
- A canonical `tasks.json` export of the synced task records, including task/list details and linked-file metadata.
- Native Google Sheets are exported as `.spreadsheet.json` containing worksheet names, cell values and formulas. These snapshots preserve the task database contents. Native Docs and Slides, if placed in this folder, are exported as PDF; they do not preserve the original editable Google document structure. Raw files are stored byte for byte.
- Drive native Apps Script projects and shortcuts are unsupported by the export service and cause a visible backup failure. Keep the actual script project outside the Tasks App folder and save its `.gs` source and manifest there as ordinary files. Do not assume the job backed up a file it could not export.
- The current service supports at most 5,000 files and 20 MB per raw file. An unsupported or oversized file fails the backup explicitly. Previous snapshots remain usable.

The job uses built-in macOS tools: JavaScript for Automation, Keychain, `curl`, `shasum` and `launchd`. No Homebrew, Python or Node installation is required. It sends authenticated, read-only export requests to your existing Google Apps Script, plus a completion timestamp/count after a verified local backup. It does not upload backup contents or local filesystem paths to the app.

## How recovery survives a Drive deletion

Backups are snapshots, not a mirror. When a file disappears from Drive, the next snapshot records that state while all earlier snapshots and their file contents remain on the Mac. The job never propagates a remote deletion to saved versions.

File contents are stored once per SHA-256 checksum under `objects/`; each dated snapshot records the exact versions it references. Unchanged files are reused only after checking their local size and checksum. A new or changed download is verified against the server checksum before use. The job compares the Drive inventory and task revision again at the end, so edits during a run cause a retry on the next scheduled run instead of a “complete” mixed snapshot.

No snapshot or file version is automatically deleted. Check storage periodically; old snapshots can be copied to an external drive. **Keep the entire `Tasks Backups` folder together, including `objects/`.** Individual snapshot folders are not self-contained until recovered/exported with the supplied restore command.

## Check the job

The installer opens `~/Library/Application Support/Tasks Backup`, containing these controls:

| Control | Result |
| --- | --- |
| `Check-Tasks-Backup.command` | Shows whether the schedule is loaded, the last successful backup, any current error, snapshot count and local destination. |
| `Run-Tasks-Backup.command` | Attempts a new backup immediately. |
| `Restore-Tasks-Backup.command` | Lets you choose a snapshot and creates a verified recovery copy in a new folder. |
| `Stop-Tasks-Backup.command` | Stops hourly backups. It preserves snapshots, configuration and the Keychain entry. |

Local `status.json` is the authoritative result for this Mac. The app can show the reported last successful Mac backup; a report can lag if the internet connection fails after the local snapshot was finalized. The installer does not claim success merely because the schedule was registered.

The job cannot capture browser changes that have not yet synced to Drive. Open Tasks online and let its sync finish before relying on a new backup to contain recent edits. When the Mac is offline or its login Keychain is locked, the job records a failure and retains previous snapshots. The next scheduled run tries again.

## Recover a deleted note, image or file

1. Run **Restore-Tasks-Backup.command**.
2. Select a snapshot from before the deletion. Snapshot names are UTC timestamps, newest first.
3. Select a destination. The tool creates a new `Tasks-Recovered-…` folder and verifies every saved file. It never overwrites the live app or Drive files.
4. Open the recovered **Drive files** folder and find the note or attachment. The saved manifest maps each file to its original Drive ID and path. Very deeply nested paths are recovered under **Long paths** so they fit macOS limits; `recovery-map.json` records every original and recovered path.
5. If the item is still in **Google Drive Trash**, restore it there to preserve its file ID and existing links. For a permanently deleted file, upload the recovered copy to the Tasks App folder and reconnect it to the task. A new upload has a new Drive ID.

For a task database recovery, first export the current app state, then use **Tasks → Settings → Import JSON** with the recovered `tasks.json`. Import merges by task ID and can replace current record versions; choose the snapshot deliberately. A raw Google Sheet data recovery is also available in the `.spreadsheet.json` exports, which contain values and formulas for each tab.

You can copy the recovered folder to an external disk as a self-contained archive. The original versioned backup remains unchanged.

## Change or remove the setup

Run the installer again to change the destination, endpoint, or secret. It must complete a backup with the new configuration before registering the new schedule. To pause indefinitely, use **Stop-Tasks-Backup.command**. To remove the saved secret later, delete **Tasks Mac backup sync secret** from Keychain Access; do this only after stopping the schedule.

Configuration and helper files are in `~/Library/Application Support/Tasks Backup`. The LaunchAgent is `~/Library/LaunchAgents/com.tasksapp.backup.plist`. Existing backup history is never removed by the stop command.

## Verification and limits

The shared protocol/path validators and snapshot/recovery logic have automated tests. Shell scripts are syntax checked. Installation, Keychain access, JXA/Foundation bridging, launchd scheduling and a real recovery must still be verified on a Mac; they cannot be executed by the Linux development environment. The first-run verification is a mandatory installation gate for that reason.

### Primary references

- Apple: [Creating Launch Daemons and Agents](https://developer.apple.com/library/archive/documentation/MacOSX/Conceptual/BPSystemStartup/Chapters/CreatingLaunchdJobs.html).
- Apple open source: [launchd.plist manual](https://github.com/apple-oss-distributions/launchd/blob/main/man/launchd.plist.5), including `RunAtLoad` and `StartInterval`.
- Apple open source: [security command help](https://github.com/apple-oss-distributions/Security/blob/main/SecurityTool/macOS/security.c), including the final `-w` password prompt and trusted-tool access.
- Apple: [NSData](https://developer.apple.com/documentation/Foundation/NSData) for binary decoding and atomic file writes.
