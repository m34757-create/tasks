#!/bin/bash
set -euo pipefail
TASKS_INSTALL_DIR="$HOME/Library/Application Support/Tasks Backup"
if [ "$(/usr/bin/uname -s)" != Darwin ]; then echo 'Run this on your Mac.' >&2; exit 1; fi
if /bin/launchctl print "gui/$(/usr/bin/id -u)/com.tasksapp.backup" >/dev/null 2>&1; then
  echo 'Hourly schedule: loaded'
else
  echo 'Hourly schedule: not loaded (run the installer to enable it)'
fi
/usr/bin/osascript -l JavaScript "$TASKS_INSTALL_DIR/tasks-backup.jxa.js" status "$TASKS_INSTALL_DIR/config.json"
