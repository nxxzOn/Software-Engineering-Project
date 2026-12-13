BEGIN;

ALTER TABLE public.trains
    ADD COLUMN IF NOT EXISTS repeat_daily BOOLEAN NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.app_shift_train_dates(p_date DATE, p_repeat_daily BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    today DATE := (now() AT TIME ZONE 'Asia/Riyadh')::date;
    automatic BOOLEAN := p_date IS NULL AND p_repeat_daily IS NULL;
    target_date DATE := COALESCE(p_date, today);
    train_id TEXT;
    updated_count INTEGER := 0;
    skipped_count INTEGER := 0;
BEGIN
    IF NOT automatic AND (p_date IS NULL OR p_date < today) THEN
        RAISE EXCEPTION USING ERRCODE = '22007', MESSAGE = 'Choose a departure date today or later.';
    END IF;

    FOR train_id IN
        SELECT "trainID"
        FROM public.trains
        WHERE status IS DISTINCT FROM 'Cancelled'
          AND (NOT automatic OR (repeat_daily AND "departureDate" < today))
        ORDER BY "trainID"
        FOR UPDATE
    LOOP
        -- Booking takes the same train lock before inserting tickets.
        IF EXISTS (SELECT 1 FROM public.tickets WHERE "trainID" = train_id) THEN
            skipped_count := skipped_count + 1;
            CONTINUE;
        END IF;

        UPDATE public.trains
        SET "departureDate" = target_date,
            repeat_daily = COALESCE(p_repeat_daily, repeat_daily)
        WHERE "trainID" = train_id;
        updated_count := updated_count + 1;
    END LOOP;

    RETURN jsonb_build_object('updated', updated_count, 'skipped', skipped_count);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.app_shift_train_dates(DATE, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.app_shift_train_dates(DATE, BOOLEAN) TO service_role;

COMMIT;
