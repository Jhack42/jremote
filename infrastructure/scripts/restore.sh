#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/common.sh"
require_env

if [[ $# -ne 1 ]]; then
    printf 'Usage: %s backup-file\n' "$0" >&2
    exit 2
fi
if [[ ! -f "$1" ]]; then
    printf 'Backup file not found: %s\n' "$1" >&2
    exit 2
fi
if [[ ! -t 0 ]]; then
    printf 'Restore requires an interactive confirmation.\n' >&2
    exit 2
fi

printf 'This restore may replace database objects and data. Type RESTORE to continue: '
read -r confirmation
if [[ "$confirmation" != RESTORE ]]; then
    printf 'Restore cancelled.\n'
    exit 1
fi

compose exec -T postgres sh -c \
    'pg_restore --clean --if-exists --single-transaction --no-owner --no-acl --username="$POSTGRES_USER" --dbname="$POSTGRES_DB"' \
    < "$1"
