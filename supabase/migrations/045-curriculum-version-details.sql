-- 045-curriculum-version-details.sql
--
-- Each curriculum version records when implementation started and which CMO
-- it follows, e.g. "Start Implementation AY 2020-2021" and
-- "CMO 25 series of 2015".
--
-- Some databases never had migration 020 applied, so resources.sy_start may
-- be missing. Add it defensively and backfill it from the version label
-- before deriving the new AY field. Idempotent — safe to re-run.

BEGIN;

-- The structured school year the plan view and the AY backfill rely on.
ALTER TABLE public.resources
    ADD COLUMN IF NOT EXISTS sy_start SMALLINT;

-- Backfill from the label: the first clean year pair in code or title wins.
WITH matched AS (
    SELECT id,
           regexp_match(
               coalesce(code, '') || ' ' || coalesce(title, ''),
               '(1[0-9]{3}|2[0-9]{3})[-–—/ .]((1[0-9]{3}|2[0-9]{3})|[0-9]{2})(?![0-9])'
           ) AS m
    FROM public.resources
    WHERE sy_start IS NULL
)
UPDATE public.resources r
SET sy_start = (m[1])::smallint
FROM matched
WHERE r.id = matched.id
  AND (m[1])::int BETWEEN 1990 AND 2099
  AND (
        (m[2])::int = (m[1])::int + 1
        OR (length(m[2]) = 2
            AND ((m[1])::int / 100) * 100 + (m[2])::int = (m[1])::int + 1)
      );

-- The two version-detail fields.
ALTER TABLE public.resources
    ADD COLUMN IF NOT EXISTS start_implementation_ay TEXT,
    ADD COLUMN IF NOT EXISTS cmo_series TEXT;

UPDATE public.resources
SET start_implementation_ay = sy_start::text || '-' || (sy_start + 1)::text
WHERE start_implementation_ay IS NULL AND sy_start IS NOT NULL;

COMMIT;
