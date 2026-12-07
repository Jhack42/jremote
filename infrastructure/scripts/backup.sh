#!/usr/bin/env bash
set -euo pipefail
umask 077

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/common.sh"
require_env

if [[ $# -gt 1 ]]; then
    printf 'Usage: %s [backup-file]\n' "$0" >&2
    exit 2
fi

backup_path="${1:-$INFRA_DIR/backups/jremote-$(date -u +%Y%m%dT%H%M%SZ).dump}"
if [[ -e "$backup_path" ]]; then
    printf 'Refusing to overwrite existing backup: %s\n' "$backup_path" >&2
    exit 1
fi

mkdir -p "$(dirname "$backup_path")"
temporary_path="$(mktemp "${backup_path}.tmp.XXXXXX")"
trap 'rm -f -- "$temporary_path"' EXIT

compose exec -T postgres sh -c \
    'pg_dump --format=custom --no-owner --no-acl --username="$POSTGRES_USER" --dbname="$POSTGRES_DB"' \
    > "$temporary_path"

mv -- "$temporary_path" "$backup_path"
printf 'Backup created: %s\n' "$backup_path"
