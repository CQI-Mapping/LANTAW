-- 045-curriculum-version-details.sql
--
-- Each curriculum version records when implementation started and which CMO
-- it follows, e.g. "Start Implementation AY 2020-2021" and
-- "CMO 25 series of 2015". Idempotent.

BEGIN;

ALTER TABLE public.resources
    ADD COLUMN IF NOT EXISTS start_implementation_ay TEXT,
    ADD COLUMN IF NOT EXISTS cmo_series TEXT;

-- Existing records already carry a school-year opening year (020); derive
-- the readable AY label so the new field is visible right away.
UPDATE public.resources
SET start_implementation_ay = sy_start::text || '-' || (sy_start + 1)::text
WHERE start_implementation_ay IS NULL AND sy_start IS NOT NULL;

COMMIT;
