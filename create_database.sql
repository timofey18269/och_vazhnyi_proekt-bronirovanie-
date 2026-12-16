-- Первоначальное создание схемы PostgreSQL.
-- Если базы ещё нет, сначала выполни в отдельном подключении к базе postgres:
-- CREATE DATABASE booking;
-- Затем подключись к базе booking и выполни этот файл целиком.

BEGIN;

CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TYPE staff_role AS ENUM ('hostess', 'administrator', 'manager');
CREATE TYPE table_feature AS ENUM ('window', 'terrace', 'child_seat', 'quiet_zone');
CREATE TYPE booking_status AS ENUM (
    'pending', 'confirmed', 'arrived', 'completed',
    'cancelled_by_guest', 'cancelled_by_staff', 'no_show'
);
CREATE TYPE booking_source AS ENUM ('online', 'hostess', 'walk_in');
CREATE TYPE notification_type AS ENUM ('created', 'confirmed', 'rescheduled', 'cancelled', 'reminder');
CREATE TYPE notification_channel AS ENUM ('sms', 'email');

CREATE TABLE restaurants (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    owner_admin_id integer NOT NULL,
    owner_role staff_role GENERATED ALWAYS AS ('administrator'::staff_role) STORED,
    name varchar(100) NOT NULL CHECK (btrim(name) <> ''),
    description text,
    address text NOT NULL CHECK (btrim(address) <> ''),
    phone text NOT NULL CHECK (btrim(phone) <> ''),
    time_zone text NOT NULL CHECK (btrim(time_zone) <> ''),
    creation_request_id uuid UNIQUE,
    creation_payload_hash text
);

CREATE TABLE restaurant_weekly_hours (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    restaurant_id integer NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    day_of_week smallint NOT NULL CHECK (day_of_week BETWEEN 1 AND 7),
    opens_at time without time zone,
    closes_at time without time zone,
    is_closed boolean NOT NULL DEFAULT false,
    UNIQUE (restaurant_id, day_of_week),
    CHECK (is_closed OR (opens_at IS NOT NULL AND closes_at IS NOT NULL AND opens_at <> closes_at))
);

COMMENT ON COLUMN restaurant_weekly_hours.day_of_week IS 'ISO: 1 — понедельник, 7 — воскресенье.';

CREATE TABLE restaurant_schedule_exceptions (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    restaurant_id integer NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    schedule_date date NOT NULL,
    opens_at time without time zone,
    closes_at time without time zone,
    is_closed boolean NOT NULL DEFAULT false,
    reason text NOT NULL CHECK (btrim(reason) <> ''),
    UNIQUE (restaurant_id, schedule_date),
    CHECK (is_closed OR (opens_at IS NOT NULL AND closes_at IS NOT NULL AND opens_at <> closes_at))
);

COMMENT ON TABLE restaurant_schedule_exceptions IS 'Запись на дату имеет приоритет над недельным расписанием.';

CREATE TABLE booking_rules (
    restaurant_id integer PRIMARY KEY REFERENCES restaurants (id) ON DELETE CASCADE,
    slot_minutes integer NOT NULL DEFAULT 30 CHECK (slot_minutes > 0),
    min_duration_minutes integer NOT NULL CHECK (min_duration_minutes > 0),
    max_duration_minutes integer NOT NULL,
    buffer_minutes integer NOT NULL DEFAULT 15 CHECK (buffer_minutes >= 0),
    horizon_days integer NOT NULL DEFAULT 30 CHECK (horizon_days > 0),
    lead_time_minutes integer NOT NULL DEFAULT 60 CHECK (lead_time_minutes >= 0),
    late_wait_minutes integer NOT NULL DEFAULT 20 CHECK (late_wait_minutes >= 0),
    auto_confirm boolean NOT NULL DEFAULT false,
    reminder_hours integer NOT NULL DEFAULT 3 CHECK (reminder_hours >= 0),
    CONSTRAINT booking_rules_duration_range_check CHECK (max_duration_minutes >= min_duration_minutes)
);

CREATE TABLE rooms (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    restaurant_id integer NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    name varchar(50) NOT NULL CHECK (btrim(name) <> ''),
    is_closed boolean NOT NULL DEFAULT false,
    floor_plan json NOT NULL CHECK (json_typeof(floor_plan) = 'object')
);

COMMENT ON COLUMN rooms.floor_plan IS
    'Контур, стены, проёмы и геометрия столов. Стол в документе связан с таблицей tables по table_id.';

CREATE TABLE tables (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    room_id integer NOT NULL REFERENCES rooms (id) ON DELETE CASCADE,
    table_number varchar(10) NOT NULL CHECK (btrim(table_number) <> ''),
    max_guests smallint NOT NULL CHECK (max_guests BETWEEN 1 AND 20),
    features table_feature[] NOT NULL DEFAULT '{}',
    is_active boolean NOT NULL DEFAULT true,
    UNIQUE (room_id, table_number)
);

CREATE TABLE guests (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name varchar(50) NOT NULL CHECK (btrim(name) <> ''),
    phone varchar(12) NOT NULL UNIQUE CHECK (phone ~ '^[+]7[0-9]{10}$'),
    email text,
    password_hash text NOT NULL CHECK (btrim(password_hash) <> ''),
    consent_at timestamptz NOT NULL
);

CREATE TABLE staff_users (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    restaurant_id integer REFERENCES restaurants (id),
    full_name text NOT NULL CHECK (btrim(full_name) <> ''),
    email text NOT NULL CHECK (btrim(email) <> ''),
    password_hash text NOT NULL CHECK (btrim(password_hash) <> ''),
    role staff_role NOT NULL,
    is_blocked boolean NOT NULL DEFAULT false,
    CONSTRAINT staff_users_restaurant_by_role CHECK ((role = 'administrator') = (restaurant_id IS NULL)),
    CONSTRAINT staff_users_id_role_key UNIQUE (id, role)
);

CREATE UNIQUE INDEX staff_users_email_unique_idx ON staff_users (lower(email));
ALTER TABLE restaurants ADD CONSTRAINT restaurants_owner_admin_fkey
    FOREIGN KEY (owner_admin_id, owner_role) REFERENCES staff_users (id, role);
CREATE INDEX restaurants_owner_admin_idx ON restaurants (owner_admin_id);

CREATE TABLE auth_sessions (
    id uuid PRIMARY KEY,
    guest_id integer REFERENCES guests (id) ON DELETE CASCADE,
    staff_user_id integer REFERENCES staff_users (id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL,
    CHECK (num_nonnulls(guest_id, staff_user_id) = 1)
);

CREATE INDEX auth_sessions_guest_idx ON auth_sessions (guest_id) WHERE guest_id IS NOT NULL;
CREATE INDEX auth_sessions_staff_idx ON auth_sessions (staff_user_id) WHERE staff_user_id IS NOT NULL;

CREATE TABLE login_attempts (
    login_key bytea PRIMARY KEY,
    failed_count integer NOT NULL CHECK (failed_count > 0),
    last_failed_at timestamptz NOT NULL,
    locked_until timestamptz
);

CREATE TABLE bookings (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    booking_number text NOT NULL UNIQUE CHECK (btrim(booking_number) <> ''),
    table_id integer NOT NULL REFERENCES tables (id),
    guest_id integer REFERENCES guests (id),
    starts_at timestamptz NOT NULL,
    ends_at timestamptz NOT NULL,
    guest_count smallint NOT NULL CHECK (guest_count BETWEEN 1 AND 20),
    wishes varchar(500),
    status booking_status NOT NULL DEFAULT 'pending',
    source booking_source NOT NULL,
    cancellation_reason text,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    buffer_minutes integer NOT NULL CHECK (buffer_minutes >= 0),
    CHECK (isfinite(starts_at) AND isfinite(ends_at) AND starts_at < ends_at),
    CHECK (guest_id IS NOT NULL OR source = 'walk_in'),
    CONSTRAINT bookings_no_active_overlap EXCLUDE USING gist (
        table_id WITH =,
        tsrange(
            starts_at AT TIME ZONE 'UTC',
            (ends_at AT TIME ZONE 'UTC') + make_interval(mins => buffer_minutes),
            '[)'
        ) WITH &&
    ) WHERE (status IN ('pending', 'confirmed', 'arrived'))
);

-- FR.18 и FR.26. Буфер фиксируется при создании или переносе брони.
-- Изменение правил не пересчитывает уже сохранённые интервалы.
CREATE FUNCTION set_booking_buffer() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF ROW(NEW.table_id, NEW.starts_at, NEW.ends_at)
            IS NOT DISTINCT FROM ROW(OLD.table_id, OLD.starts_at, OLD.ends_at) THEN
            NEW.buffer_minutes := OLD.buffer_minutes;
            RETURN NEW;
        END IF;
    END IF;

    SELECT rules.buffer_minutes INTO NEW.buffer_minutes
    FROM tables AS t
    JOIN rooms AS r ON r.id = t.room_id
    JOIN booking_rules AS rules ON rules.restaurant_id = r.restaurant_id
    WHERE t.id = NEW.table_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Для стола % не найдены правила бронирования', NEW.table_id
            USING ERRCODE = '23503';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER bookings_set_buffer
BEFORE INSERT OR UPDATE OF table_id, starts_at, ends_at, buffer_minutes ON bookings
FOR EACH ROW EXECUTE FUNCTION set_booking_buffer();

CREATE TABLE audit_log (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    occurred_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    staff_user_id integer REFERENCES staff_users (id),
    guest_id integer REFERENCES guests (id),
    object_type text NOT NULL CHECK (btrim(object_type) <> ''),
    object_id integer NOT NULL,
    action text NOT NULL CHECK (btrim(action) <> ''),
    CHECK (num_nonnulls(staff_user_id, guest_id) = 1)
);

CREATE TABLE notifications (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    booking_id integer NOT NULL REFERENCES bookings (id),
    type notification_type NOT NULL,
    channel notification_channel NOT NULL,
    message text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX rooms_restaurant_idx ON rooms (restaurant_id);
CREATE INDEX staff_users_restaurant_idx ON staff_users (restaurant_id);
CREATE INDEX bookings_table_start_idx ON bookings (table_id, starts_at);
CREATE INDEX bookings_guest_start_idx ON bookings (guest_id, starts_at);
CREATE INDEX audit_log_time_idx ON audit_log (occurred_at);
CREATE INDEX audit_log_staff_time_idx ON audit_log (staff_user_id, occurred_at);
CREATE INDEX audit_log_object_time_idx ON audit_log (object_type, object_id, occurred_at);
CREATE INDEX notifications_booking_time_idx ON notifications (booking_id, created_at);

COMMIT;
