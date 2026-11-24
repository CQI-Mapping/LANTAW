-- 044-curriculum-version-status.sql
--
-- A program keeps several curriculum versions (BSIT 2018, BSIT 2022, ...).
-- Exactly one is Active; the rest are Inactive and stay available for
-- reference. "archived" remains the separate, hidden state.
-- Idempotent.

BEGIN;

ALTER TABLE public.resources DROP CONSTRAINT IF EXISTS resources_status_check;
ALTER TABLE public.resources ADD CONSTRAINT resources_status_check
    CHECK (status IN ('active', 'inactive', 'archived'));

COMMIT;
