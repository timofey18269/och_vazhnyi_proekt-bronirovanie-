BEGIN;

CREATE TABLE IF NOT EXISTS auth_sessions (
    id uuid PRIMARY KEY,
    guest_id integer REFERENCES guests (id) ON DELETE CASCADE,
    staff_user_id integer REFERENCES staff_users (id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL,
    CHECK (num_nonnulls(guest_id, staff_user_id) = 1)
);

CREATE INDEX IF NOT EXISTS auth_sessions_guest_idx ON auth_sessions (guest_id) WHERE guest_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS auth_sessions_staff_idx ON auth_sessions (staff_user_id) WHERE staff_user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS login_attempts (
    login_key bytea PRIMARY KEY,
    failed_count integer NOT NULL CHECK (failed_count > 0),
    last_failed_at timestamptz NOT NULL,
    locked_until timestamptz
);

COMMIT;
