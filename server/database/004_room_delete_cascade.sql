BEGIN;

ALTER TABLE public.rooms
    DROP CONSTRAINT rooms_restaurant_id_fkey,
    ADD CONSTRAINT rooms_restaurant_id_fkey
        FOREIGN KEY (restaurant_id) REFERENCES public.restaurants (id) ON DELETE CASCADE;

ALTER TABLE public.tables
    DROP CONSTRAINT tables_room_id_fkey,
    ADD CONSTRAINT tables_room_id_fkey
        FOREIGN KEY (room_id) REFERENCES public.rooms (id) ON DELETE CASCADE;

COMMIT;
