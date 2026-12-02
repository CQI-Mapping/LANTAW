-- One-off database checks that a browser/API test cannot see.
-- Run in the Supabase SQL editor (or any service-role SQL client), then compare
-- with the expected results below. Read-only — nothing here mutates data.

-- 1. MFA write guard: 022 installs these triggers, 023 drops them.
--    Expected if 022 is live: 18 rows named guard_privileged_write.
--    Expected if 023 won: 0 rows (privileged writes are aal1 again).
SELECT c.relname AS table_name, t.tgname AS trigger_name
FROM pg_trigger t
JOIN pg_class c ON c.oid = t.tgrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND NOT t.tgisinternal
  AND t.tgname IN ('guard_privileged_write', 'lockout_archived_user', 'profiles_edit_guard')
ORDER BY t.tgname, c.relname;

-- 2. Manager program scope (migration 036). Expected: the SELECT policy qual
--    contains "id = (SELECT p.program_id ..." and the permissive role-based
--    "Authenticated users can read programs" policy is gone.
SELECT policyname, cmd, permissive, qual, with_check
FROM pg_policies
WHERE schemaname = 'public' AND tablename = 'programs'
ORDER BY cmd, policyname;

-- 3. Course writes (migration 046). Expected: INSERT WITH CHECK and UPDATE
--    USING/WITH CHECK both contain "program_id = (SELECT p.program_id ...".
SELECT policyname, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'public' AND tablename = 'courses' AND cmd IN ('INSERT', 'UPDATE')
ORDER BY cmd, policyname;

-- 4. Outcome visibility (037 + 038). Expected: manager SELECT reads their
--    program_id OR program_id IS NULL, but INSERT/UPDATE do not allow NULL.
SELECT policyname, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'public' AND tablename = 'admin_program_outcomes'
ORDER BY cmd, policyname;

-- 5. Activity log visibility (039). Expected: manager branch filters by
--    user_email IN (SELECT p.email ... program_id = manager's program).
SELECT policyname, qual
FROM pg_policies
WHERE schemaname = 'public' AND tablename = 'activity_logs' AND cmd = 'SELECT';

-- 6. No naked tables (022). Expected: 0 rows.
SELECT c.relname AS table_without_rls
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity
ORDER BY c.relname;

-- 7. Role helper definition. Expected: SECURITY DEFINER reading profiles.
SELECT p.proname, p.prosecdef, pg_get_functiondef(p.oid) AS definition
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN ('current_user_role', 'has_mfa_session', 'guard_privileged_write');
