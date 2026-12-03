#!/bin/bash
set -euo pipefail
umask 077

if [ "$(/usr/bin/uname -s)" != Darwin ]; then
  echo 'This installer must be run on your Mac. No backup job has been installed.' >&2
  exit 1
fi
if [ "$(/usr/bin/id -u)" = 0 ]; then
  echo 'Run this installer as your usual Mac account, without sudo.' >&2
  exit 1
fi

TASKS_BUNDLE_DIR="$(cd "$(dirname "$0")" && pwd -P)"
TASKS_INSTALL_DIR="$HOME/Library/Application Support/Tasks Backup"
TASKS_AGENT_DIR="$HOME/Library/LaunchAgents"
TASKS_CONFIG_FILE="$TASKS_INSTALL_DIR/config.json"
TASKS_PENDING_CONFIG="$TASKS_INSTALL_DIR/config.pending.json"
TASKS_AGENT_FILE="$TASKS_AGENT_DIR/com.tasksapp.backup.plist"
TASKS_ACCOUNT="$(/usr/bin/id -un)"

echo 'Tasks: private, versioned Mac backups'
echo
echo 'This installs an hourly backup while you are logged in. The first backup'
echo 'must finish successfully before the schedule is enabled. Files deleted'
echo 'from Drive remain recoverable from earlier snapshots.'
echo
echo 'Copy the Google Apps Script web app URL from Tasks → Settings → Sync.'
printf 'Web app URL (https://script.google.com/macros/s/…/exec): '
IFS= read -r TASKS_ENDPOINT
printf 'Local backup folder [default: %s/Tasks Backups]: ' "$HOME"
IFS= read -r TASKS_BACKUP_DIR
TASKS_BACKUP_DIR="${TASKS_BACKUP_DIR:-$HOME/Tasks Backups}"
case "$TASKS_BACKUP_DIR" in
  /*) ;;
  *) echo 'Please enter a full local folder path, beginning with /.' >&2; exit 1 ;;
esac

/bin/mkdir -p "$TASKS_INSTALL_DIR" "$TASKS_AGENT_DIR"
for TASKS_FILE in backup-core.js tasks-backup.jxa.js Run-Tasks-Backup.command Restore-Tasks-Backup.command Check-Tasks-Backup.command Stop-Tasks-Backup.command README.md; do
  /bin/cp "$TASKS_BUNDLE_DIR/$TASKS_FILE" "$TASKS_INSTALL_DIR/$TASKS_FILE.new"
  /bin/mv "$TASKS_INSTALL_DIR/$TASKS_FILE.new" "$TASKS_INSTALL_DIR/$TASKS_FILE"
done
/bin/chmod 700 "$TASKS_INSTALL_DIR" "$TASKS_INSTALL_DIR/"*.command
if [ -f "$TASKS_CONFIG_FILE" ]; then
  TASKS_ACCOUNT="$(/usr/bin/osascript -l JavaScript "$TASKS_INSTALL_DIR/tasks-backup.jxa.js" keychain-account "$TASKS_CONFIG_FILE")"
fi

TASKS_REPLACE_SECRET=yes
if /usr/bin/security find-generic-password -a "$TASKS_ACCOUNT" -s com.tasksapp.backup.sync >/dev/null 2>&1; then
  printf 'Use the sync secret already saved in Keychain? [Y/n]: '
  IFS= read -r TASKS_USE_SAVED
  case "$TASKS_USE_SAVED" in n|N|no|NO) ;; *) TASKS_REPLACE_SECRET=no ;; esac
fi
if [ "$TASKS_REPLACE_SECRET" = yes ]; then
  # A candidate secret gets its own entry; a failed setup cannot replace a working secret.
  TASKS_ACCOUNT="$(/usr/bin/id -un)-$(/bin/date +%s)-$$"
  echo
  echo 'Paste your existing Tasks sync secret at the password prompt below.'
  echo 'It will not be shown or saved in a script/configuration file.'
  # -w MUST be last: security prompts securely instead of putting the secret in argv.
  /usr/bin/security add-generic-password -U -a "$TASKS_ACCOUNT" -s com.tasksapp.backup.sync -l 'Tasks Mac backup sync secret' -T /usr/bin/security -w
fi
/usr/bin/osascript -l JavaScript "$TASKS_INSTALL_DIR/tasks-backup.jxa.js" configure "$TASKS_PENDING_CONFIG" "$TASKS_ENDPOINT" "$TASKS_BACKUP_DIR" "$TASKS_ACCOUNT"

echo
echo 'Creating and verifying the first snapshot…'
if ! /usr/bin/osascript -l JavaScript "$TASKS_INSTALL_DIR/tasks-backup.jxa.js" run "$TASKS_PENDING_CONFIG"; then
  echo
  echo 'The first backup did not complete, so the hourly schedule was not enabled.' >&2
  echo 'Check the error, update the Tasks backend if needed, and run this installer again.' >&2
  echo 'Any previous completed snapshots remain safe.' >&2
  exit 1
fi
/bin/mv "$TASKS_PENDING_CONFIG" "$TASKS_CONFIG_FILE"

/usr/bin/osascript -l JavaScript "$TASKS_INSTALL_DIR/tasks-backup.jxa.js" launch-agent "$TASKS_CONFIG_FILE" "$TASKS_AGENT_FILE"
/usr/bin/plutil -lint "$TASKS_AGENT_FILE"
/bin/launchctl bootout "gui/$(/usr/bin/id -u)/com.tasksapp.backup" >/dev/null 2>&1 || true
/bin/launchctl bootstrap "gui/$(/usr/bin/id -u)" "$TASKS_AGENT_FILE"

echo
echo 'Installed. A complete, verified snapshot exists and hourly backups are enabled.'
echo "Backups: $TASKS_BACKUP_DIR"
echo "Controls: $TASKS_INSTALL_DIR"
echo 'Open Check-Tasks-Backup.command for status or Restore-Tasks-Backup.command to recover a copy.'
/usr/bin/open "$TASKS_INSTALL_DIR"
