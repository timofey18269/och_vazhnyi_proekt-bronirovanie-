BEGIN;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'booking_rules' AND column_name = 'duration_minutes'
    ) THEN
        ALTER TABLE public.booking_rules RENAME COLUMN duration_minutes TO min_duration_minutes;
        ALTER TABLE public.booking_rules
            RENAME CONSTRAINT booking_rules_duration_minutes_check TO booking_rules_min_duration_minutes_check;
        ALTER TABLE public.booking_rules
            ALTER COLUMN min_duration_minutes DROP DEFAULT,
            ADD COLUMN max_duration_minutes integer;
        UPDATE public.booking_rules SET max_duration_minutes = min_duration_minutes;
        ALTER TABLE public.booking_rules
            ALTER COLUMN max_duration_minutes SET NOT NULL,
            ADD CONSTRAINT booking_rules_duration_range_check CHECK (max_duration_minutes >= min_duration_minutes);
    END IF;
END;
$$;

COMMIT;
