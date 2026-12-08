BEGIN;

-- =====================================================
-- 1. DISPOSITIVOS REMOTOS
-- =====================================================
-- Equipos que tienen instalado el agente nativo Rust.

CREATE TABLE IF NOT EXISTS jremote_devices (
    id BIGSERIAL PRIMARY KEY,

    public_id UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,

    owner_user_id BIGINT NOT NULL
        REFERENCES "user"(id) ON DELETE CASCADE,

    device_name VARCHAR(150) NOT NULL,
    hostname VARCHAR(255),
    installation_id VARCHAR(64),

    -- WINDOWS, LINUX, MACOS, OTHER
    operating_system VARCHAR(30) NOT NULL,
    os_version VARCHAR(100),

    architecture VARCHAR(50),
    agent_version VARCHAR(50),

    -- ONLINE, OFFLINE, BUSY. is_enabled controls administrative disablement.
    status VARCHAR(20) NOT NULL DEFAULT 'OFFLINE',

    last_seen_at TIMESTAMPTZ,
    last_ip_address INET,

    is_enabled BOOLEAN NOT NULL DEFAULT TRUE,

    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,

    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT chk_jremote_device_os
        CHECK (operating_system IN ('WINDOWS', 'LINUX', 'MACOS', 'OTHER')),

    CONSTRAINT chk_jremote_installation_id
        CHECK (installation_id IS NULL OR installation_id ~ '^[0-9a-f]{64}$'),

    CONSTRAINT chk_jremote_device_status
        CHECK (status IN ('ONLINE', 'OFFLINE', 'BUSY')),

    CONSTRAINT chk_jremote_disabled_device_offline
        CHECK (is_enabled OR status = 'OFFLINE')
);

ALTER TABLE jremote_devices
    ADD COLUMN IF NOT EXISTS installation_id VARCHAR(64);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'chk_jremote_installation_id'
          AND conrelid = 'public.jremote_devices'::regclass
    ) THEN
        ALTER TABLE jremote_devices
            ADD CONSTRAINT chk_jremote_installation_id
            CHECK (installation_id IS NULL OR installation_id ~ '^[0-9a-f]{64}$');
    END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_jremote_devices_owner_installation
    ON jremote_devices(owner_user_id, installation_id)
    WHERE installation_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_jremote_devices_owner
    ON jremote_devices(owner_user_id);

CREATE INDEX IF NOT EXISTS idx_jremote_devices_status
    ON jremote_devices(status);

CREATE INDEX IF NOT EXISTS idx_jremote_devices_last_seen
    ON jremote_devices(last_seen_at);


-- =====================================================
-- 2. CREDENCIALES DE LOS AGENTES
-- =====================================================
-- El agente debe generar un token aleatorio criptográficamente seguro de al
-- menos 256 bits. Entregarlo una sola vez; almacenar aquí solo su SHA-256
-- hexadecimal. En cada autenticación, validar revocación y expiración.
-- Nunca registrar el token original en logs.

CREATE TABLE IF NOT EXISTS jremote_device_credentials (
    id BIGSERIAL PRIMARY KEY,

    device_id BIGINT NOT NULL
        REFERENCES jremote_devices(id) ON DELETE CASCADE,

    credential_hash VARCHAR(64) NOT NULL UNIQUE
        CHECK (credential_hash ~ '^[0-9a-f]{64}$'),

    credential_name VARCHAR(150),

    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMPTZ,
    last_used_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,

    CONSTRAINT chk_jremote_credential_expiry
        CHECK (expires_at IS NULL OR expires_at > created_at),

    CONSTRAINT chk_jremote_credential_revocation
        CHECK (revoked_at IS NULL OR revoked_at >= created_at)
);

CREATE INDEX IF NOT EXISTS idx_jremote_credentials_device
    ON jremote_device_credentials(device_id);

CREATE INDEX IF NOT EXISTS idx_jremote_credentials_unrevoked
    ON jremote_device_credentials(device_id)
    WHERE revoked_at IS NULL;


-- =====================================================
-- 3. PERMISOS DE ACCESO A DISPOSITIVOS
-- =====================================================
-- Permite compartir un equipo con otros usuarios.

CREATE TABLE IF NOT EXISTS jremote_device_access (
    id BIGSERIAL PRIMARY KEY,

    device_id BIGINT NOT NULL
        REFERENCES jremote_devices(id) ON DELETE CASCADE,

    user_id BIGINT NOT NULL
        REFERENCES "user"(id) ON DELETE CASCADE,

    granted_by BIGINT NOT NULL
        REFERENCES "user"(id) ON DELETE RESTRICT,

    -- VIEW, CONTROL, ADMIN
    permission VARCHAR(20) NOT NULL DEFAULT 'CONTROL',

    granted_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,

    CONSTRAINT chk_jremote_access_permission
        CHECK (permission IN ('VIEW', 'CONTROL', 'ADMIN')),

    CONSTRAINT chk_jremote_access_expiry
        CHECK (expires_at IS NULL OR expires_at > granted_at),

    CONSTRAINT chk_jremote_access_revocation
        CHECK (revoked_at IS NULL OR revoked_at >= granted_at)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_jremote_device_access_unrevoked
    ON jremote_device_access(device_id, user_id)
    WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_jremote_access_user
    ON jremote_device_access(user_id);

CREATE INDEX IF NOT EXISTS idx_jremote_access_device
    ON jremote_device_access(device_id);


-- =====================================================
-- 4. DISPOSITIVOS FAVORITOS
-- =====================================================

CREATE TABLE IF NOT EXISTS jremote_favorites (
    id BIGSERIAL PRIMARY KEY,

    user_id BIGINT NOT NULL
        REFERENCES "user"(id) ON DELETE CASCADE,

    device_id BIGINT NOT NULL
        REFERENCES jremote_devices(id) ON DELETE CASCADE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT uq_jremote_favorite
        UNIQUE(user_id, device_id)
);

CREATE INDEX IF NOT EXISTS idx_jremote_favorites_user
    ON jremote_favorites(user_id);


-- =====================================================
-- 5. SESIONES DE CONEXIÓN REMOTA
-- =====================================================
-- Cada intento de conexión remota genera una sesión.

CREATE TABLE IF NOT EXISTS jremote_connection_sessions (
    id BIGSERIAL PRIMARY KEY,

    public_id UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,

    requester_user_id BIGINT NOT NULL
        REFERENCES "user"(id) ON DELETE RESTRICT,

    -- Puede ser NULL cuando se conecta desde el navegador
    source_device_id BIGINT
        REFERENCES jremote_devices(id) ON DELETE SET NULL,

    target_device_id BIGINT NOT NULL
        REFERENCES jremote_devices(id) ON DELETE RESTRICT,

    -- REQUESTED, SIGNALING, CONNECTED, DISCONNECTED,
    -- FAILED, REJECTED, CANCELLED
    status VARCHAR(20) NOT NULL DEFAULT 'REQUESTED',

    -- WEBRTC, DIRECT, UNKNOWN
    transport VARCHAR(20) NOT NULL DEFAULT 'UNKNOWN',

    connection_ip INET,

    failure_reason TEXT,
    termination_reason VARCHAR(100),

    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    connected_at TIMESTAMPTZ,
    ended_at TIMESTAMPTZ,

    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,

    CONSTRAINT chk_jremote_session_status
        CHECK (
            status IN (
                'REQUESTED',
                'SIGNALING',
                'CONNECTED',
                'DISCONNECTED',
                'FAILED',
                'REJECTED',
                'CANCELLED'
            )
        ),

    CONSTRAINT chk_jremote_session_transport
        CHECK (transport IN ('WEBRTC', 'DIRECT', 'UNKNOWN')),

    CONSTRAINT chk_jremote_session_timestamps
        CHECK (
            connected_at IS NULL
            OR ended_at IS NULL
            OR ended_at >= connected_at
        )
);

CREATE INDEX IF NOT EXISTS idx_jremote_sessions_requester
    ON jremote_connection_sessions(requester_user_id);

CREATE INDEX IF NOT EXISTS idx_jremote_sessions_target
    ON jremote_connection_sessions(target_device_id);

CREATE INDEX IF NOT EXISTS idx_jremote_sessions_source
    ON jremote_connection_sessions(source_device_id);

CREATE INDEX IF NOT EXISTS idx_jremote_sessions_status
    ON jremote_connection_sessions(status);

CREATE INDEX IF NOT EXISTS idx_jremote_sessions_created
    ON jremote_connection_sessions(created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS uq_jremote_active_session_per_device
    ON jremote_connection_sessions(target_device_id)
    WHERE status IN ('REQUESTED', 'SIGNALING', 'CONNECTED');


-- =====================================================
-- 6. EVENTOS DE CONEXIÓN
-- =====================================================
-- Auditoría de eventos ocurridos durante una sesión.

CREATE TABLE IF NOT EXISTS jremote_connection_events (
    id BIGSERIAL PRIMARY KEY,

    session_id BIGINT NOT NULL
        REFERENCES jremote_connection_sessions(id) ON DELETE CASCADE,

    actor_user_id BIGINT
        REFERENCES "user"(id) ON DELETE SET NULL,

    -- Ejemplos:
    -- CONNECTION_REQUESTED
    -- CONNECTION_ACCEPTED
    -- CONNECTION_REJECTED
    -- WEBRTC_OFFER
    -- WEBRTC_ANSWER
    -- ICE_CONNECTED
    -- CONNECTION_LOST
    -- SESSION_ENDED

    event_type VARCHAR(60) NOT NULL,

    description TEXT,
    details JSONB NOT NULL DEFAULT '{}'::JSONB,

    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_jremote_events_session
    ON jremote_connection_events(session_id, created_at);

CREATE INDEX IF NOT EXISTS idx_jremote_events_type
    ON jremote_connection_events(event_type);


-- =====================================================
-- 7. TRANSFERENCIAS DE ARCHIVOS
-- =====================================================

CREATE TABLE IF NOT EXISTS jremote_file_transfers (
    id BIGSERIAL PRIMARY KEY,

    public_id UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,

    session_id BIGINT
        REFERENCES jremote_connection_sessions(id) ON DELETE SET NULL,

    initiated_by BIGINT NOT NULL
        REFERENCES "user"(id) ON DELETE RESTRICT,

    source_device_id BIGINT
        REFERENCES jremote_devices(id) ON DELETE SET NULL,

    target_device_id BIGINT NOT NULL
        REFERENCES jremote_devices(id) ON DELETE RESTRICT,

    file_name VARCHAR(500) NOT NULL,
    mime_type VARCHAR(150),

    file_size BIGINT NOT NULL,
    checksum_sha256 VARCHAR(64),

    -- PENDING, IN_PROGRESS, COMPLETED, FAILED, CANCELLED
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING',

    transferred_bytes BIGINT NOT NULL DEFAULT 0,

    failure_reason TEXT,

    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,

    CONSTRAINT chk_jremote_transfer_status
        CHECK (
            status IN (
                'PENDING',
                'IN_PROGRESS',
                'COMPLETED',
                'FAILED',
                'CANCELLED'
            )
        ),

    CONSTRAINT chk_jremote_transfer_size
        CHECK (
            file_size >= 0
            AND transferred_bytes >= 0
            AND transferred_bytes <= file_size
        )
);

CREATE INDEX IF NOT EXISTS idx_jremote_transfers_initiated
    ON jremote_file_transfers(initiated_by);

CREATE INDEX IF NOT EXISTS idx_jremote_transfers_session
    ON jremote_file_transfers(session_id);

CREATE INDEX IF NOT EXISTS idx_jremote_transfers_target
    ON jremote_file_transfers(target_device_id);

CREATE INDEX IF NOT EXISTS idx_jremote_transfers_status
    ON jremote_file_transfers(status);


-- =====================================================
-- 8. ACTUALIZACIÓN AUTOMÁTICA DE updated_at
-- =====================================================

CREATE OR REPLACE FUNCTION jremote_update_timestamp()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = CURRENT_TIMESTAMP;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_jremote_devices_updated
    ON jremote_devices;

CREATE TRIGGER trg_jremote_devices_updated
BEFORE UPDATE ON jremote_devices
FOR EACH ROW
EXECUTE FUNCTION jremote_update_timestamp();


COMMIT;