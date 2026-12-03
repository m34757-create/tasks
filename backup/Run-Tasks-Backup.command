#!/bin/bash
set -euo pipefail
umask 077
TASKS_INSTALL_DIR="$HOME/Library/Application Support/Tasks Backup"
if [ "$(/usr/bin/uname -s)" != Darwin ]; then echo 'Run this on your Mac.' >&2; exit 1; fi
/usr/bin/osascript -l JavaScript "$TASKS_INSTALL_DIR/tasks-backup.jxa.js" run "$TASKS_INSTALL_DIR/config.json"
