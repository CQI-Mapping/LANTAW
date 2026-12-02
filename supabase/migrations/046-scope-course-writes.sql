-- 046: program-scope manager course writes
--
-- The UI limits a manager's program picker to their own program, but the
-- database policies only checked the role. A crafted PostgREST call could
-- therefore create or edit a course in a different program. This mirrors the
-- UI rule in RLS so the boundary holds for direct API calls too.
--
-- Idempotent — safe to re-run. Apply in the Supabase SQL editor (service role
-- context) or with `supabase db push`. Faculty/student reads are untouched.
--
-- NOTE: this file only changes the repository. Check the live project's
-- policies with docs/security-checks.sql before assuming it is applied there.

BEGIN;

DROP POLICY IF EXISTS "Managers and admins can create courses" ON public.courses;
CREATE POLICY "Admins create any course, managers only in their program" ON public.courses FOR INSERT
    WITH CHECK (
        public.current_user_role() = 'admin'
        OR (
            public.current_user_role() = 'manager'
            AND program_id = (SELECT p.program_id FROM public.profiles p WHERE p.id = auth.uid())
        )
    );

DROP POLICY IF EXISTS "Managers and admins can update courses" ON public.courses;
CREATE POLICY "Admins update any course, managers only in their program" ON public.courses FOR UPDATE
    USING (
        public.current_user_role() = 'admin'
        OR (
            public.current_user_role() = 'manager'
            AND program_id = (SELECT p.program_id FROM public.profiles p WHERE p.id = auth.uid())
        )
    )
    WITH CHECK (
        public.current_user_role() = 'admin'
        OR (
            public.current_user_role() = 'manager'
            AND program_id = (SELECT p.program_id FROM public.profiles p WHERE p.id = auth.uid())
        )
    );

COMMIT;
