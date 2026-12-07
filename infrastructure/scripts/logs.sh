#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/common.sh"

for service in "$@"; do
    case "$service" in
        postgres|backend|web|nginx) ;;
        *)
            printf 'Unknown service: %s\n' "$service" >&2
            printf 'Usage: %s [postgres|backend|web|nginx ...]\n' "$0" >&2
            exit 2
            ;;
    esac
done

compose logs --tail "${JREMOTE_LOG_TAIL:-100}" "$@"
