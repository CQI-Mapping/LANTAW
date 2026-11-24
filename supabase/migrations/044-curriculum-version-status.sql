-- 044-curriculum-version-status.sql
--
-- A program keeps several curriculum versions (BSIT 2018, BSIT 2022, ...).
-- Exactly one is Active; the rest are Inactive and stay available for
-- reference. "archived" remains the separate, hidden state.
-- Idempotent — safe to re-run.

BEGIN;

-- Drop whichever CHECK on resources mentions status (the auto-generated
-- name can differ between installs), then install the widened one.
DO $$
DECLARE con name;
BEGIN
    FOR con IN
        SELECT conname
        FROM pg_constraint
        WHERE conrelid = 'public.resources'::regclass
          AND contype = 'c'
          AND pg_get_constraintdef(oid) ILIKE '%status%'
    LOOP
        EXECUTE format('ALTER TABLE public.resources DROP CONSTRAINT %I', con);
    END LOOP;
END $$;

ALTER TABLE public.resources ADD CONSTRAINT resources_status_check
    CHECK (status IN ('active', 'inactive', 'archived'));

COMMIT;
