BEGIN;

CREATE OR REPLACE FUNCTION public.app_delete_train(p_train_id TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
    PERFORM 1 FROM public.trains WHERE "trainID" = p_train_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN false;
    END IF;

    IF EXISTS (SELECT 1 FROM public.tickets WHERE "trainID" = p_train_id) THEN
        RAISE EXCEPTION USING ERRCODE = '23503', MESSAGE = 'This route has ticket records.';
    END IF;

    DELETE FROM public.trains WHERE "trainID" = p_train_id;
    RETURN true;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.app_delete_train(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.app_delete_train(TEXT) TO service_role;

COMMIT;
