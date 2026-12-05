BEGIN;

ALTER TABLE public.restaurants
    ADD COLUMN IF NOT EXISTS description text,
    ADD COLUMN IF NOT EXISTS creation_request_id uuid,
    ADD COLUMN IF NOT EXISTS creation_payload_hash text;

CREATE UNIQUE INDEX IF NOT EXISTS restaurants_creation_request_id_key
    ON public.restaurants (creation_request_id);

COMMIT;
