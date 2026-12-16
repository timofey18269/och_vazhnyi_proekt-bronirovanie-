BEGIN;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
            AND table_name = 'restaurants' AND column_name = 'owner_admin_id'
    ) THEN
        RETURN;
    END IF;

    ALTER TABLE public.restaurants ADD COLUMN owner_admin_id integer,
        ADD COLUMN owner_role public.staff_role GENERATED ALWAYS AS ('administrator'::public.staff_role) STORED;

    -- Preserve old ownership when exactly one administrator was assigned to the restaurant.
    UPDATE public.restaurants AS r SET owner_admin_id = owners.staff_id
    FROM (
        SELECT restaurant_id, min(id) AS staff_id FROM public.staff_users
        WHERE role = 'administrator' GROUP BY restaurant_id HAVING count(*) = 1
    ) AS owners
    WHERE owners.restaurant_id = r.id;

    ALTER TABLE public.staff_users ALTER COLUMN restaurant_id DROP NOT NULL;
    UPDATE public.staff_users SET restaurant_id = NULL WHERE role = 'administrator';
    ALTER TABLE public.staff_users
        ADD CONSTRAINT staff_users_restaurant_by_role CHECK ((role = 'administrator') = (restaurant_id IS NULL)),
        ADD CONSTRAINT staff_users_id_role_key UNIQUE (id, role);

    ALTER TABLE public.restaurants ADD CONSTRAINT restaurants_owner_admin_fkey
        FOREIGN KEY (owner_admin_id, owner_role) REFERENCES public.staff_users (id, role);
    CREATE INDEX restaurants_owner_admin_idx ON public.restaurants (owner_admin_id);

    IF EXISTS (SELECT 1 FROM public.restaurants WHERE owner_admin_id IS NULL) THEN
        -- Legacy restaurants with ambiguous ownership can be assigned explicitly by SQL.
        ALTER TABLE public.restaurants ADD CONSTRAINT restaurants_owner_required
            CHECK (owner_admin_id IS NOT NULL) NOT VALID;
    ELSE
        ALTER TABLE public.restaurants ALTER COLUMN owner_admin_id SET NOT NULL;
    END IF;
END;
$$;

COMMIT;
