#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/common.sh"

if ! command -v docker >/dev/null 2>&1; then
    printf 'Docker is required; install it using your operating-system instructions.\n' >&2
    exit 1
fi

docker compose version

if [[ ! -f "$ENV_FILE" ]]; then
    cp "$INFRA_DIR/.env.example" "$ENV_FILE"
    chmod 600 "$ENV_FILE"
    printf 'Created infrastructure/.env. Fill its required values before starting JRemote.\n'
else
    chmod 600 "$ENV_FILE"
    printf 'Using the existing ignored infrastructure/.env; it was not overwritten.\n'
fi

printf 'No containers or databases were started by install.sh.\n'
