#!/bin/bash
set -euo pipefail
umask 077
TASKS_INSTALL_DIR="$HOME/Library/Application Support/Tasks Backup"
if [ "$(/usr/bin/uname -s)" != Darwin ]; then echo 'Run this on your Mac.' >&2; exit 1; fi
# Creates a verified recovery folder. Never overwrites Drive or live task records.
/usr/bin/osascript -l JavaScript "$TASKS_INSTALL_DIR/tasks-backup.jxa.js" restore-dialog "$TASKS_INSTALL_DIR/config.json"
