# quarkus-java-native

This project uses Quarkus, the Supersonic Subatomic Java Framework.

If you want to learn more about Quarkus, please visit its website: <https://quarkus.io/>.

## Required configuration

The following values must be non-empty before normal application startup.
Missing or blank values are rejected during startup; the error names the
variables but never prints their values.

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | JDBC URL for the existing PostgreSQL database |
| `DATABASE_USERNAME` | PostgreSQL account |
| `DATABASE_PASSWORD` | PostgreSQL password |
| `MAIL_FROM` | Sender address used by email flows |
| `MAIL_HOST` | SMTP server |
| `MAIL_PORT` | SMTP server port |
| `MAIL_USERNAME` | SMTP account |
| `MAIL_PASSWORD` | SMTP password or provider app password |

`MAIL_USERNAME` and `MAIL_PASSWORD` are not needed by the mocked mailer in the
test profile. In normal dev and production profiles, the configuration is
required even if no email is sent. SMTP network access is only needed by
verification and password-reset flows; if SMTP is unavailable, those sends
fail, while ordinary login and JRemote API operations do not send email.

For local development, Quarkus reads a `.env` file from the backend working
directory. Start with the non-secret template, then edit the ignored local file:

```shell
cp -n .env.example .env
chmod 600 .env
```

Fill in the values locally using a trusted editor or secret manager. Do not
paste credentials into chat, terminal commands, source files, or logs. `.env`
is ignored by Git; `.env.example` contains no real credentials. Quarkus reads
`.env` in dev mode, but production deployments should inject secrets through
their service manager or secret store.

The PostgreSQL schema is managed manually with pgModeler. Flyway migrations
are disabled at startup and Hibernate schema management is `none`; starting
the application does not change the schema.

For Desktop's stable device registration, apply
[`doc/jremote_installation_id.sql`](doc/jremote_installation_id.sql) once to
existing databases before deploying the updated backend. It adds a nullable
installation identity and a per-owner unique index; existing devices are
associated with the local installation when Desktop can identify exactly one
legacy record by hostname and operating system.

The backend authentication service requires the `public.auth_sessions` table.
For databases created before that table was added, apply
[`doc/auth_sessions.sql`](doc/auth_sessions.sql) manually, then restart the
backend. Without it, login and session validation cannot persist or recover a
JRemote session.

## Running and checking the backend

From `backend/`, start Quarkus in dev mode:

```shell
./gradlew quarkusDev
```

The helper `bash run-with-env.sh` runs the same Quarkus dev task. Quarkus Dev UI
is available at <http://localhost:9011/q/dev/>.

The server binds to `0.0.0.0` so other devices on the trusted local network can
reach it. Do not forward the dev server to the public internet. If a frontend
on another device calls the API directly, allow only its exact origin in
`AUTH_CORS_ORIGINS` and `AUTH_FRONTEND_ORIGIN`; do not use wildcard origins
with credentialed cookies. The development profile includes
`http://192.168.1.51:3000` for this machine's current LAN address. If that
address changes, update the `%dev` origin defaults in
`src/main/resources/application.properties`, or set both environment variables
to the exact new frontend origin and restart Quarkus.

Build and run the JVM production package after providing the same required
configuration through the deployment environment:

```shell
./gradlew build
java -jar build/quarkus-app/quarkus-run.jar
```

For the JVM container image, build and run it from `backend/` after filling
`.env` locally:

```shell
docker build -f src/main/docker/Dockerfile.jvm -t jremote-backend .
docker run --rm -p 9011:9011 --env-file .env jremote-backend
```

The Dockerfiles use port `9011`, matching `application.properties`; there is no
Compose configuration or bundled PostgreSQL service. `.dockerignore` excludes
local secrets and configuration files from the build context.

To check the health endpoint's HTTP response without printing its diagnostic
body:

```shell
curl -sS -o /dev/null -w '%{http_code}\n' http://localhost:9011/api/health/connections
```

That endpoint performs read-only database counts and network checks to the
configured SMTP, MinIO, Python, and video services. Do not expose it publicly.
To check that the database and SMTP checks report connected without printing
other diagnostic data, use:

```shell
curl -fsS http://localhost:9011/api/health/connections \
  | jq -r '.checks[] | select(.name == "PostgreSQL" or .name == "SMTP") | "\(.name): \(.status)"'
```

Unauthenticated auth check should return HTTP 200 with `authenticated: false`;
the device API must reject a request without a session:

```shell
curl -sS http://localhost:9011/api/auth/check \
  | jq -r '"authenticated: \(.authenticated)"'
curl -sS -o /dev/null -w '%{http_code}\n' http://localhost:9011/api/jremote/devices
```

The expected device API status is `401`. A successful connection-health check
does not validate login credentials; verify login in the browser with a test
account and do not share its cookie.

## Packaging and running the application

The application can be packaged using:

```shell script
./gradlew build
```

It produces the `quarkus-run.jar` file in the `build/quarkus-app/` directory.
Be aware that it’s not an _über-jar_ as the dependencies are copied into the `build/quarkus-app/lib/` directory.

The application is now runnable using `java -jar build/quarkus-app/quarkus-run.jar`.

If you want to build an _über-jar_, execute the following command:

```shell script
./gradlew build -Dquarkus.package.jar.type=uber-jar
```

The application, packaged as an _über-jar_, is now runnable using `java -jar build/*-runner.jar`.

## Creating a native executable

You can create a native executable using:

```shell script
./gradlew build -Dquarkus.native.enabled=true
```

Or, if you don't have GraalVM installed, you can run the native executable build in a container using:

```shell script
./gradlew build -Dquarkus.native.enabled=true -Dquarkus.native.container-build=true
```

You can then execute your native executable with: `./build/quarkus-java-native-1.0.0-SNAPSHOT-runner`

If you want to learn more about building native executables, please consult <https://quarkus.io/guides/gradle-tooling>.

## Related Guides

- REST Jackson ([guide](https://quarkus.io/guides/rest#json-serialisation)): Jackson serialization support for Quarkus REST. This extension is not compatible with the quarkus-resteasy extension, or any of the extensions that depend on it

## Authentication

The authentication API is implemented in Java and uses the existing PostgreSQL
authentication schema from `spring_boot_kotlin`. Password hashes remain BCrypt
compatible. Browser clients receive a revocable JWT in an HttpOnly cookie;
mobile clients receive the same JWT in the response and send it as a Bearer token.

Controllers are separated by client and operation, following the Spring project:

```text
src/main/java/org/benchmark/controller/login/
├── appkotlin/
│   ├── MobileAuthController.java       # Mobile email/password, check, logout
│   └── MobileOAuth2Controller.java     # Google sign-in for mobile
├── nextjs/
│   ├── WebAuthController.java          # Web login, check, logout
│   ├── GoogleOAuth2Controller.java     # Google OAuth browser flow
│   ├── RegisterController.java         # Register and verify email
│   ├── PasswordResetController.java    # Forgot, validate, and reset password
│   └── SetPasswordController.java      # Set password on an OAuth account
├── AuthRequests.java                   # Shared request DTOs
└── AuthControllerSupport.java          # Shared response and token helpers
```

Services and persistence models remain in `src/main/java/org/benchmark/auth/`.

The migrated endpoints are:

- `POST /api/auth/login`, `GET /api/auth/check`, `POST /api/auth/logout`
- `POST /api/mobile/auth/login`, `GET /api/mobile/auth/check`, `POST /api/mobile/auth/logout`
- `POST /api/auth/register`, `GET /api/auth/verify-email`,
  `POST /api/auth/resend-verification`, and
  `POST /api/mobile/auth/resend-verification`
- `POST /api/auth/forgot-password`, `GET /api/auth/validate-reset-token`,
  `POST /api/auth/reset-password`, and authenticated `POST /api/auth/set-password`
- Google web OAuth at `/api/auth/google/{prepare,redirect,callback}` and mobile
  Google sign-in at `POST /api/mobile/auth/google`

Configuration overrides used by authentication:

| Variable | Purpose |
| --- | --- |
| `AUTH_JWT_SECRET` | Required outside dev mode; at least 32 UTF-8 bytes |
| `AUTH_FRONTEND_ORIGIN` | Optional comma-separated allowlist for frontend links |
| `AUTH_CORS_ORIGINS` | Optional exact origins allowed to call the API with credentials |
| `AUTH_COOKIE_SECURE` | Set to `true` behind HTTPS; use `false` only for local development |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `AUTH_GOOGLE_DESKTOP_REDIRECT_URI` | Required only when Google OAuth is enabled; register both callback URIs with Google |

The `auth_sessions` table and the existing user, role, provider, user-role,
user-provider, and password-reset tables must already exist in the manually
managed PostgreSQL schema. Quarkus does not create them.
Set `AUTH_DEV_EXPOSE_TOKENS=true` only in a local development environment to
include verification/reset tokens in responses when email delivery is unavailable.

Do not use wildcard origins with credentialed cookies.

## Application configuration

The Spring `application.yml` settings have been translated to Quarkus
properties in `src/main/resources/application.properties`. The HTTP server listens on port `9011` and accepts request bodies up to `5G`,
matching the Spring multipart upload limit. Quarkus does not use Tomcat's
`max-swallow-size` setting.

Other environment overrides for optional infrastructure settings include:

- Device policy: `JREMOTE_DEVICE_CREDENTIAL_TTL`,
  `JREMOTE_DEVICE_OFFLINE_AFTER`, `JREMOTE_DEVICE_OFFLINE_CHECK_INTERVAL`
- OAuth: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`,
  `AUTH_GOOGLE_DESKTOP_REDIRECT_URI`
- MinIO: `MINIO_ENDPOINT`, `MINIO_ACCESS_KEY`, `MINIO_SECRET_KEY`,
  `MINIO_BUCKET`, `MINIO_PUBLIC_URL`, `MINIO_FFMPEG_CONTAINER_NAME`,
  `MINIO_FFMPEG_USE_SSH`
- Local storage: `STORAGE_BASE_PATH`, `STORAGE_MOVIES_PATH`,
  `STORAGE_SERIES_PATH`, `STORAGE_MUSIC_PATH`, `STORAGE_LOCAL_ENABLED`
- Python/video services: `PYTHON_SERVICE_BASE_URL`,
  `PYTHON_SERVICE_INTERNAL_URL`, `PYTHON_CALLBACK_URL`,
  `PYTHON_QUEUE_CALLBACK_URL`, `PYTHON_PLATFORM_IMAGE_CALLBACK_URL`,
  `PYTHON_MATH_URL`, `VIDEO_WINDOWS_HOST`, `VIDEO_WINDOWS_PORT`,
  `VIDEO_WINDOWS_BASE_URL`, `VIDEO_WINDOWS_OUTPUT_DIRECTORY`,
  `VIDEO_BACKEND_HOST`, `VIDEO_BACKEND_PORT`, `VIDEO_BACKEND_BASE_URL`
- Logging and local auth: `APP_LOG_LEVEL`, `AUTH_SQL_LOG`,
  `AUTH_DEV_EXPOSE_TOKENS`

Spring Session JDBC is not carried over: Quarkus authentication uses signed JWTs
with revocable session records in `auth_sessions`. The existing Spring
configuration contained credentials. Treat any credentials previously stored
there as exposed, rotate them with their providers, and keep replacements in a
secret manager or ignored local `.env`; do not put them in source control.

## Manual JRemote agent E2E check

This procedure uses a test account and a device deliberately registered from
the web UI. Do not run `enroll` against production unintentionally: it sends an
initial heartbeat. Never put the one-time agent credential in a command-line
argument, file, log, or chat.

1. Fill the ignored `backend/.env` locally, then start Quarkus from `backend/`:

   ```shell
   ./gradlew quarkusDev
   ```

2. In another terminal, start Next.js from `web/`:

   ```shell
   NEXT_PUBLIC_API_URL=http://localhost:9011 pnpm dev
   ```

3. Sign in to the local web app with a test account, register a device, and
   copy its initial credential from the one-time confirmation.
4. From `agent/`, run the enrollment command and paste the credential only into
   the hidden interactive prompt:

   ```shell
   cargo run -- enroll --server-url http://localhost:9011
   ```

   On Linux, use the same OS account with an unlocked Secret Service keyring
   when enrolling and running the agent.
5. Start the agent:

   ```shell
   cargo run -- run
   ```

   Confirm that the device appears as `ONLINE` in the web UI.
6. Stop the agent with `Ctrl+C`, wait at least 120 seconds (the backend's
   offline threshold is 90 seconds and its scan interval is 30 seconds), then
   refresh the device list and confirm `OFFLINE`.

The equivalent Windows commands are `cargo run -- enroll --server-url
http://localhost:9011` and `cargo run -- run` from PowerShell in `agent/`.
No device is created automatically by the backend or this documentation.

## Remote screen sessions

The web UI creates authorized `VIEW` sessions with
`POST /api/jremote/sessions`. It then opens the authenticated WebSocket
`/api/jremote/signaling/{sessionId}/viewer`; the agent polls
`GET /api/jremote/agent/sessions/pending` and connects to the matching
`/agent` signaling endpoint. Apply the JRemote schema in
`doc/segunda capa.sql` before using session APIs; this project does not run
schema migrations automatically.

Quarkus persists session state and relays WebRTC signaling only. The browser
and agent exchange H.264 RTP video and control over their WebRTC peer
connection; Quarkus does not relay media. Linux uses JPEG over the WebRTC data
channel only after the viewer explicitly enables compatibility mode when H.264
is unavailable. STUN is configured for direct connectivity; TURN fallback is
not included in this version.
Reloading the viewer keeps the session available and renegotiates WebRTC with
the still-running agent; use **Finalizar sesión** when you want to end it.

After confirming that the device is `ONLINE`, use **Conectar** in the web UI
and verify that the remote desktop appears. On Linux, run the agent inside the
logged-in graphical session; headless services and Wayland portal restrictions
can prevent screen capture even when the heartbeat is healthy.

## Provided Code

### REST

Easily start your REST Web Services

[Related guide section...](https://quarkus.io/guides/getting-started-reactive#reactive-jax-rs-resources)
