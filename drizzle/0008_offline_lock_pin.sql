-- Offline Lock PIN, Administrator Override, and Terminal Enrollment (additive)

ALTER TABLE business_settings
  ADD COLUMN IF NOT EXISTS pos_lock_timeout_minutes integer NOT NULL DEFAULT 5;

ALTER TABLE memberships
  ADD COLUMN IF NOT EXISTS pin_hash text,
  ADD COLUMN IF NOT EXISTS pin_updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS pin_failed_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS pin_locked_until timestamptz;

CREATE TABLE IF NOT EXISTS offline_terminal_enrollments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  terminal_id text NOT NULL,
  offline_verifier text NOT NULL,
  revoked_at timestamptz,
  last_synced_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS offline_terminal_enrollments_biz_user_term_uq
  ON offline_terminal_enrollments (business_id, user_id, terminal_id);

CREATE INDEX IF NOT EXISTS offline_terminal_enrollments_biz_term_idx
  ON offline_terminal_enrollments (business_id, terminal_id);
