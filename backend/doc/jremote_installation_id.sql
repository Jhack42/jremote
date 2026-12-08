BEGIN;

ALTER TABLE public.jremote_devices
    ADD COLUMN IF NOT EXISTS installation_id VARCHAR(64);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'chk_jremote_installation_id'
          AND conrelid = 'public.jremote_devices'::regclass
    ) THEN
        ALTER TABLE public.jremote_devices
            ADD CONSTRAINT chk_jremote_installation_id
            CHECK (installation_id IS NULL OR installation_id ~ '^[0-9a-f]{64}$');
    END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_jremote_devices_owner_installation
    ON public.jremote_devices(owner_user_id, installation_id)
    WHERE installation_id IS NOT NULL;

COMMIT;
