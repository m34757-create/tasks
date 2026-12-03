#!/bin/bash
set -euo pipefail
if [ "$(/usr/bin/uname -s)" != Darwin ]; then echo 'Run this on your Mac.' >&2; exit 1; fi
/bin/launchctl bootout "gui/$(/usr/bin/id -u)/com.tasksapp.backup" >/dev/null 2>&1 || true
TASKS_AGENT_FILE="$HOME/Library/LaunchAgents/com.tasksapp.backup.plist"
if [ -f "$TASKS_AGENT_FILE" ]; then /bin/mv "$TASKS_AGENT_FILE" "$TASKS_AGENT_FILE.disabled"; fi
echo 'Hourly Tasks backups stopped. Existing snapshots, configuration and Keychain secret are retained.'
echo 'Run Install-Tasks-Backup.command again to re-enable the schedule.'
