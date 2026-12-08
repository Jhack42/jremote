CREATE TABLE IF NOT EXISTS public.auth_sessions (
    jti VARCHAR(36) NOT NULL PRIMARY KEY,
    created_at TIMESTAMP(6) NOT NULL,
    expires_at TIMESTAMP(6) NOT NULL,
    revoked BOOLEAN NOT NULL,
    user_id BIGINT NOT NULL
);
