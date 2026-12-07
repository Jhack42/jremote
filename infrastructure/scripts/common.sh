#!/usr/bin/env bash

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
INFRA_DIR="$(dirname "$SCRIPT_DIR")"
ENV_FILE="$INFRA_DIR/.env"
COMPOSE_FILE="$INFRA_DIR/docker/docker-compose.yml"

require_env() {
    if [[ ! -f "$ENV_FILE" ]]; then
        printf 'Missing %s. Run scripts/install.sh, then configure it.\n' "$ENV_FILE" >&2
        return 1
    fi

    local name
    for name in \
        DATABASE_URL DATABASE_USERNAME DATABASE_PASSWORD POSTGRES_DB \
        MAIL_FROM MAIL_HOST MAIL_PORT MAIL_USERNAME MAIL_PASSWORD \
        AUTH_JWT_SECRET NEXT_PUBLIC_API_URL
    do
        if ! grep -Eq "^${name}=.*[^[:space:]].*$" "$ENV_FILE"; then
            printf 'Set a non-empty %s in infrastructure/.env.\n' "$name" >&2
            return 1
        fi
    done
}

compose() {
    local options=(--project-directory "$INFRA_DIR" -f "$COMPOSE_FILE")
    if [[ -f "$ENV_FILE" ]]; then
        options+=(--env-file "$ENV_FILE")
    fi
    docker compose "${options[@]}" "$@"
}
