# JRemote Infrastructure

The Compose stack owns a PostgreSQL 16 database and runs the Quarkus backend,
Next.js web app, and Nginx reverse proxy. The Rust agent remains a native host
process. PostgreSQL uses the private `jremote_app` network and the persistent
`jremote_postgres_data` volume; it has no published host port. Nginx is the
only HTTP entry point and binds to `127.0.0.1:8080` by default.

## Database migration status

The two SQL files under `backend/doc/` are the current schema evidence. They
cannot yet be enabled as a complete Flyway baseline:

- The backend maps and uses `auth_sessions`, but neither SQL file creates it.
  Its mapped columns are documented in `backend/src/main/java/org/benchmark/auth/AuthSession.java`.
- Web login can query `applications` when an `appSlug` is supplied. The code
  references `id_applications`, `config_json`, `slug`, and `activo`, but no
  authoritative table definition, constraints, or indexes are present in the
  repository.
- The login template drops and recreates Spring session tables. That destructive
  operation must not be copied into an automatic migration.

Until the authoritative `applications` DDL is available and the initial
migration has been validated, `quarkus.flyway.migrate-at-start` remains
disabled and the backend must not be started against the empty database.
Do not manually execute the SQL templates against an existing database.

The first user registered after a complete fresh install is assigned
`ROLE_ADMIN` by the existing registration flow. There is no seeded admin
account or default administrative password. Email verification still applies.

## Local configuration

From `infrastructure/`, create a private environment file:

```shell
cp -n .env.example .env
chmod 600 .env
```

Set a unique `DATABASE_PASSWORD` and the required SMTP and `AUTH_JWT_SECRET`
values locally. `DATABASE_USERNAME` and `DATABASE_PASSWORD` are also used to
initialize the PostgreSQL container. The database URL must be
`jdbc:jdbc:postgresql://localhost:5432/jremote`; `postgres` is the Compose DNS name.
Never copy secrets into `.env.example`, Dockerfiles, source control, or logs.

The template contains no real credentials. `.env` and database backups are
excluded from Git and Docker build contexts.

`NEXT_PUBLIC_API_URL` is embedded in the web bundle at build time. For a
different hostname or HTTPS origin, update it and rebuild the web image.
Configure `AUTH_CORS_ORIGINS` and `AUTH_FRONTEND_ORIGIN` to the same exact
origin. Set `AUTH_COOKIE_SECURE=true` when using HTTPS.

## Starting services

The backend should only be started after the complete Flyway migration is
available. For now, the isolated database can be initialized and checked
without touching the previous PostgreSQL container:

```shell
docker compose --project-directory . --env-file .env \
  -f docker/docker-compose.yml up -d --wait postgres
```

After the migration is complete, start the full stack from `infrastructure/`:

```shell
docker compose --project-directory . --env-file .env \
  -f docker/docker-compose.yml up -d --build
```

The backend waits for PostgreSQL's `pg_isready` health check. Only Nginx
publishes a host port. It routes `/api/` to Quarkus on port `9035` and other
paths to Next.js on port `3000`. Its WebSocket upgrade headers are ready for
future signaling; no signaling service is implemented yet.

## Operations

The scripts can be run from any working directory:

```shell
./infrastructure/scripts/status.sh
./infrastructure/scripts/logs.sh [postgres|backend|web|nginx]
./infrastructure/scripts/backup.sh
./infrastructure/scripts/restore.sh infrastructure/backups/backup-file.dump
./infrastructure/scripts/stop.sh
```

`install.sh` creates `.env` from the safe template only if it does not exist.
`start.sh` builds and starts the stack; `update.sh` rebuilds and recreates
changed services. `stop.sh` does not delete the database volume.

Backups use PostgreSQL's custom archive format, are created with restrictive
permissions, and are not overwritten. Restore replaces objects represented in
the selected archive and therefore requires typing `RESTORE` interactively.
Back up the current database before restoring. Never use `docker compose down
-v` for normal operation.

The health endpoint `/api/health/connections` also checks SMTP and other
configured integrations. It is not a public health probe and should not be
exposed to the internet.
