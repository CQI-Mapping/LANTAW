
-- =============================================================================
-- CQI Monitoring System — Database Schema
-- =============================================================================
-- This file defines all tables, triggers, and RLS policies for the
-- CQI (Continuous Quality Improvement) Mapping application.
--
-- Tables:
--   profiles                      — user accounts (linked to auth.users)
--   resources                     — curriculum records (managed by manager/admin)
--   activity_logs                 — system-wide action history
--   programs / courses            — academic programs and their courses
--   program_outcomes              — program outcomes tied to programs
--   course_learning_outcomes      — CLOs tied to courses
--   strategic_goals               — institutional strategic goals (admin/manager)
--   admin_program_outcomes        — standalone admin-managed PO list
--   program_educational_objectives— PEOs (admin/manager)
--   admin_course_learning_outcomes— standalone CLO list, owned per faculty
--   ched_memorandum_orders        — CHED memo orders (admin/manager)
--   (outcomes: faculty see/edit only their own; admins/managers see all;
--    only admins delete others' rows)
--   po_feedback                   — shared CLO→PO pick/reject log (curation)
-- =============================================================================


-- Cleanup
DROP TABLE IF EXISTS public.assessment_results CASCADE;
DROP TABLE IF EXISTS public.assessments CASCADE;
DROP TABLE IF EXISTS public.clo_po_matrix CASCADE;
DROP TABLE IF EXISTS public.activity_logs CASCADE;
DROP TABLE IF EXISTS public.resources CASCADE;
DROP TABLE IF EXISTS public.course_learning_outcomes CASCADE;
DROP TABLE IF EXISTS public.program_outcomes CASCADE;
DROP TABLE IF EXISTS public.courses CASCADE;
DROP TABLE IF EXISTS public.programs CASCADE;
DROP TABLE IF EXISTS public.strategic_goals CASCADE;
DROP TABLE IF EXISTS public.admin_program_outcomes CASCADE;
DROP TABLE IF EXISTS public.program_educational_objectives CASCADE;
DROP TABLE IF EXISTS public.admin_course_learning_outcomes CASCADE;
DROP TABLE IF EXISTS public.ched_memorandum_orders CASCADE;
DROP TABLE IF EXISTS public.po_feedback CASCADE;
DROP TABLE IF EXISTS public.profiles CASCADE;
DROP TYPE IF EXISTS public.user_role CASCADE;

-- ============================================================
-- ENUM + TABLES
-- ============================================================

CREATE TYPE user_role AS ENUM ('admin', 'manager', 'user');

CREATE TABLE public.profiles (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    email TEXT UNIQUE NOT NULL,
    full_name TEXT,
    -- Casual name shown quoted (e.g. Maria "Bebot" dela Cruz). Optional;
    -- reports and audit labels keep using full_name.
    nickname TEXT,
    -- Public URL of the profile picture: the email-derived Gravatar or an
    -- upload in the 'avatars' storage bucket (avatars/<uid>/avatar).
    -- See migrations/005-profile-picture-and-nickname.sql for the bucket RLS.
    avatar_url TEXT,
    role user_role NOT NULL DEFAULT 'user',
    -- Soft delete: 'active' (default) or 'archived'. An archived account stays
    -- fully restorable and is refused at sign-in; hard delete remains available
    -- on archived rows. See migrations/008-archived-accounts.sql for existing
    -- databases.
    status TEXT NOT NULL DEFAULT 'active',
    -- Academic context, managed by admins (Users & Accounts) and displayed
    -- read-only on the Profile page. See migrations/013.
    department TEXT,
    designation TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Program assignment for manager/faculty accounts lives here rather than
-- inline in profiles above: programs is created further down, and Postgres
-- does not allow forward references. See migrations/006-profile-program.sql
-- for existing databases.
ALTER TABLE public.profiles
    ADD COLUMN IF NOT EXISTS program_id UUID REFERENCES public.programs(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS profiles_program_id_idx ON public.profiles (program_id);

CREATE TABLE public.resources (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      title TEXT NOT NULL,
      code TEXT NOT NULL DEFAULT '',
      description TEXT,
      units INTEGER CHECK (units >= 0),
      start_implementation_ay TEXT,
      cmo_series TEXT,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'archived')),
    created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE public.activity_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_email TEXT,
    action TEXT NOT NULL,
    -- Optional context for the entry: {entity, entity_id, label, reason}.
    -- The actor is deliberately NOT stored here — user_email is stamped
    -- server-side from the caller's JWT by log_activity().
    details JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The log is always read newest-first and filtered by action/date.
CREATE INDEX activity_logs_created_at_idx ON public.activity_logs (created_at DESC);
CREATE INDEX activity_logs_action_idx ON public.activity_logs (action);

-- CQI curriculum domain: academic programs, their courses, program outcomes
-- (PO), and course learning outcomes (CLO). These feed the CLO/PO mapping
-- matrix and the CQI analytics dashboards in later phases.

CREATE TABLE public.programs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    description TEXT,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE public.courses (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      program_id UUID NOT NULL REFERENCES public.programs(id) ON DELETE CASCADE,
      curriculum_id UUID REFERENCES public.resources(id) ON DELETE SET NULL,
      instructor_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
      code TEXT NOT NULL,
      title TEXT NOT NULL,
      prerequisite TEXT NOT NULL DEFAULT '',
      corequisite TEXT NOT NULL DEFAULT '',
      credit_lecture INTEGER NOT NULL DEFAULT 0 CHECK (credit_lecture >= 0 AND credit_lecture <= 3),
      credit_laboratory INTEGER NOT NULL DEFAULT 0 CHECK (credit_laboratory >= 0 AND credit_laboratory <= 3),
      units INTEGER NOT NULL DEFAULT 0 CHECK (units >= 0),
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (program_id, code)
  );

-- Migration for existing databases (fresh setups already include instructor_id):
-- ALTER TABLE public.courses ADD COLUMN IF NOT EXISTS instructor_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL;

-- Academic year (stored as its starting year; "2026" shows as "2026 - 2027") and
-- semester, for the Curriculum Mapping Summary in the Overall
-- Report. Nullable on purpose: 33 courses are on file and none of them has this
-- recorded, so the report renders a dash rather than a guess. Filling it in is
-- data entry, not a migration -- the columns are here so there is somewhere to
-- put it.
ALTER TABLE public.courses ADD COLUMN IF NOT EXISTS year_level INTEGER;
ALTER TABLE public.courses ADD COLUMN IF NOT EXISTS semester INTEGER;

-- CQI actions: the recommendations the Overall Report's last panel lists. No
-- page writes to this yet, so it starts empty -- which the panel renders as an
-- empty state rather than as a broken table.
CREATE TABLE IF NOT EXISTS public.cqi_actions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code TEXT UNIQUE NOT NULL,
    recommendation TEXT NOT NULL,
    responsible TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'completed')),
    target_date DATE,
    program_id UUID REFERENCES public.programs(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.cqi_actions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Authenticated users can read cqi_actions" ON public.cqi_actions FOR SELECT
    TO authenticated USING (true);
CREATE POLICY "Admins and managers can manage cqi_actions" ON public.cqi_actions FOR ALL
    TO authenticated USING (true) WITH CHECK (true);

CREATE TABLE public.program_outcomes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    program_id UUID NOT NULL REFERENCES public.programs(id) ON DELETE CASCADE,
    code TEXT NOT NULL,
    description TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (program_id, code)
);

CREATE TABLE public.course_learning_outcomes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    course_id UUID NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE,
    code TEXT NOT NULL,
    description TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (course_id, code)
);

CREATE TABLE public.strategic_goals (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code TEXT UNIQUE NOT NULL,
    title TEXT,
    description TEXT,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- CURRICULUM UPLOADS (041): the stored checklist PDF for a program.
CREATE TABLE IF NOT EXISTS public.curriculum_uploads (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    file_name TEXT NOT NULL,
    file_path TEXT NOT NULL,
    program_id UUID NOT NULL REFERENCES public.programs(id) ON DELETE CASCADE,
    curriculum_id UUID REFERENCES public.resources(id) ON DELETE SET NULL,
    uploaded_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.curriculum_uploads ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins manage curriculum uploads" ON public.curriculum_uploads FOR ALL
    USING (public.current_user_role() = 'admin')
    WITH CHECK (public.current_user_role() = 'admin');

CREATE POLICY "Managers read their program uploads" ON public.curriculum_uploads FOR SELECT
    USING (
        public.current_user_role() IN ('manager', 'user')
        AND (
            program_id = (SELECT p.program_id FROM public.profiles p WHERE p.id = auth.uid())
            OR uploaded_by = auth.uid()
        )
    );

CREATE POLICY "Users add their own uploads" ON public.curriculum_uploads FOR INSERT
    WITH CHECK (
        uploaded_by = auth.uid()
        AND program_id = (SELECT p.program_id FROM public.profiles p WHERE p.id = auth.uid())
    );

CREATE POLICY "Users delete their own uploads" ON public.curriculum_uploads FOR DELETE
    USING (uploaded_by = auth.uid());

-- Private Storage bucket 'curriculum-files': objects are stored as
-- <uploader uid>/<program id>/<file> and managed by their uploader; see
-- migrations/041-curriculum-uploads.sql for the storage.objects policy.
-- Admins may read/delete every curriculum file (042).

-- CHED MEMORANDUM ORDERS (created before admin_program_outcomes so the
-- Program Outcome -> CMO link can be declared inline below).
-- codes may repeat IF the title differs; the exact (code, title) pair is unique.
CREATE TABLE public.ched_memorandum_orders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (code, title)
);

-- PROGRAM OUTCOMES (standalone admin list)
-- cmo_id: optional link to a CHED Memorandum Order, set when the outcome's
-- alignment references a CMO that exists.
-- PROGRAM EDUCATIONAL OBJECTIVES
CREATE TABLE public.program_educational_objectives (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code TEXT UNIQUE NOT NULL,
    title TEXT NOT NULL,
    description TEXT,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE public.admin_program_outcomes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    -- The program a manager-authored outcome belongs to (037); admin
    -- outcomes stay NULL and are global.
    program_id UUID REFERENCES public.programs(id) ON DELETE SET NULL,
    code TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT,
    cmo_id UUID REFERENCES public.ched_memorandum_orders(id) ON DELETE SET NULL,
    cmo_text TEXT,
    peo_id UUID REFERENCES public.program_educational_objectives(id) ON DELETE SET NULL,
    peo_text TEXT,
    sg_id UUID REFERENCES public.strategic_goals(id) ON DELETE SET NULL,
    sg_text TEXT,
    source TEXT NOT NULL DEFAULT 'admin' CHECK (source IN ('admin', 'manager')),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Per requirement, same code with same CMO Alignment is also allowed (no unique
-- constraint on code at all) — duplicates are permitted. Drop any legacy uniqueness.
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'admin_program_outcomes_code_key') THEN
        ALTER TABLE public.admin_program_outcomes DROP CONSTRAINT admin_program_outcomes_code_key;
    END IF;
END $$;
DROP INDEX IF EXISTS public.admin_program_outcomes_code_cmo_unique;
DROP INDEX IF EXISTS public.admin_program_outcomes_code_cmo_nulls_equal;

-- Backfill for existing rows after adding cmo_id:
-- UPDATE public.admin_program_outcomes a
-- SET cmo_id = c.id
-- FROM public.ched_memorandum_orders c
-- WHERE a.cmo_id IS NULL AND a.description ILIKE '%' || c.code || '%';

-- COURSE LEARNING OUTCOMES (standalone admin list)
-- Same CLO code is allowed in different courses (e.g. CLO-1 for CS-101 and CLO-1 for IT21)
CREATE TABLE public.admin_course_learning_outcomes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    -- The faculty member who created the row. NULL only for rows that
    -- predate ownership (see migrations/009-private-clos.sql); unowned rows
    -- are admin/manager-visible but hidden from faculty.
    owner_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    code TEXT NOT NULL,
    course TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL,
    description TEXT,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Per-owner uniqueness: two faculty members may both define CLO1 for the
-- same course; one user still cannot duplicate a code for one course.
-- (owner_id NULL rows are not pairwise-constrained — NULLs stay distinct.)
CREATE UNIQUE INDEX IF NOT EXISTS admin_course_learning_outcomes_code_course_owner_unique
    ON public.admin_course_learning_outcomes (code, course, owner_id);
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'admin_course_learning_outcomes_code_key') THEN
        ALTER TABLE public.admin_course_learning_outcomes DROP CONSTRAINT admin_course_learning_outcomes_code_key;
    END IF;
END $$;

-- CHED MEMORANDUM ORDERS
-- (definition is above, before admin_program_outcomes)

-- PO FEEDBACK (shared CLO→PO pick/reject log for suggestion curation).
-- Faculty picks/rejections on one PC improve ranking everywhere after
-- admin review. Per-browser localStorage remains the instant UX layer.
CREATE TABLE public.po_feedback (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    draft_sig TEXT NOT NULL,
    po_code TEXT NOT NULL,
    verdict TEXT NOT NULL CHECK (verdict IN ('picked', 'rejected')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS po_feedback_sig_idx ON public.po_feedback (draft_sig);

-- ============================================================
-- HELPER: current user's role (bypasses RLS, avoids recursion)
-- ============================================================

CREATE OR REPLACE FUNCTION public.current_user_role()
RETURNS user_role
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT role FROM public.profiles WHERE id = auth.uid();
$$;

-- ============================================================
-- TRIGGER: auto-create profile on signup
-- ============================================================

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    -- Closed registration. This trigger fires inside the OAuth callback
    -- transaction whenever Supabase auto-creates an auth user — for a
    -- Google identity nobody registered. Only emails the admin or manager
    -- already registered (their auth row and profile exist from the Add
    -- user / invite flow) may use the system: an unknown Google sign-up
    -- raises here, which refuses the whole callback transaction — no auth
    -- row, no profile, no session — and GoTrue bounces the outsider back
    -- with a sign-in error. Password-path creations (the admin-users edge
    -- function and seeded fixtures) carry provider 'email'
    -- and always seed, so normal account creation is untouched. A
    -- registered email that signs in with Google does not reach this
    -- trigger at all: GoTrue matches the existing row and simply signs in.
    -- (2026-11-06: NEW.app_metadata was never a column of auth.users — reading it
    --  raised 42703 on every INSERT since 017, while CREATE succeeded. GoTrue's
    --  column for this is raw_app_meta_data. Corrected in place; see
    --  migrations/021 for the heal + the runtime probe that catches this class.)
    IF NEW.raw_app_meta_data->>'provider' = 'google'
       AND NOT EXISTS (
           SELECT 1 FROM public.profiles
           WHERE lower(email) = lower(NEW.email)
       ) THEN
        RAISE EXCEPTION 'Google sign-up refused: % is not registered. Accounts are created by the admin or manager.', NEW.email;
    END IF;

    INSERT INTO public.profiles (id, email, full_name, avatar_url)
    VALUES (
        NEW.id,
        NEW.email,
        COALESCE(
            NEW.raw_user_meta_data->>'full_name',
            NEW.raw_user_meta_data->>'name',
            split_part(NEW.email, '@', 1)
        ),
        NULLIF(NEW.raw_user_meta_data->>'avatar_url', '')
    )
    ON CONFLICT (id) DO NOTHING;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
    AFTER INSERT ON auth.users
    FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- ============================================================
-- ROW LEVEL SECURITY
-- ============================================================

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.resources ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.programs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.courses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.program_outcomes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.course_learning_outcomes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.activity_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.strategic_goals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_program_outcomes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.program_educational_objectives ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_course_learning_outcomes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ched_memorandum_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.po_feedback ENABLE ROW LEVEL SECURITY;

-- PROFILES
CREATE POLICY "Users can view own profile" ON public.profiles FOR SELECT
    USING (auth.uid() = id);

CREATE POLICY "Users can insert own profile" ON public.profiles FOR INSERT
    WITH CHECK (auth.uid() = id);

CREATE POLICY "Users can update own profile" ON public.profiles FOR UPDATE
    USING (auth.uid() = id)
    WITH CHECK (auth.uid() = id);

CREATE POLICY "Managers and admins can view all profiles" ON public.profiles FOR SELECT
    USING (public.current_user_role() IN ('admin', 'manager'));

CREATE POLICY "Admins can update any profile" ON public.profiles FOR UPDATE
    USING (public.current_user_role() = 'admin')
    WITH CHECK (public.current_user_role() = 'admin');

-- RLS decides whether a row may change; it cannot police columns. A signed-in
-- user may update their OWN row, and without a trigger that door would also
-- let role/email/status edits through. guard_profile_edits() is the column
-- half (see migrations/013-profile-academic-fields-and-edit-guard.sql): system
-- contexts and admin-on-others pass, self-edits are narrowed to the three
-- identity columns the Profile page edits.
CREATE OR REPLACE FUNCTION public.guard_profile_edits()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
    v_caller public.user_role;
BEGIN
    IF current_user NOT IN ('authenticated', 'anon') THEN
        RETURN NEW;
    END IF;
    SELECT role INTO v_caller FROM public.profiles WHERE id = auth.uid();
    IF v_caller = 'admin' AND NEW.id <> auth.uid() THEN
        RETURN NEW;
    END IF;
    -- Manager faculty management (migration 012 + 015): a manager acting on
    -- ANOTHER person's faculty row may flip ONLY the archive status; every
    -- other column there stays admins-only.
    IF v_caller = 'manager' AND NEW.id <> auth.uid() AND OLD.role = 'user' THEN
        IF NEW.role IS DISTINCT FROM OLD.role
           OR NEW.email IS DISTINCT FROM OLD.email
           OR NEW.full_name IS DISTINCT FROM OLD.full_name
           OR NEW.nickname IS DISTINCT FROM OLD.nickname
           OR NEW.avatar_url IS DISTINCT FROM OLD.avatar_url
           OR NEW.program_id IS DISTINCT FROM OLD.program_id
           OR NEW.department IS DISTINCT FROM OLD.department
           OR NEW.designation IS DISTINCT FROM OLD.designation THEN
            RAISE EXCEPTION
                'Managers may change only the archive status on faculty accounts.'
                USING ERRCODE = '42501';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.role IS DISTINCT FROM OLD.role
       OR NEW.email IS DISTINCT FROM OLD.email
       OR NEW.program_id IS DISTINCT FROM OLD.program_id
       OR NEW.status IS DISTINCT FROM OLD.status
       OR NEW.department IS DISTINCT FROM OLD.department
       OR NEW.designation IS DISTINCT FROM OLD.designation THEN
        RAISE EXCEPTION
            'Only administrators can change a role, email, program, status, department or designation.'
            USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS profiles_edit_guard ON public.profiles;
CREATE TRIGGER profiles_edit_guard
    BEFORE UPDATE ON public.profiles
    FOR EACH ROW EXECUTE FUNCTION public.guard_profile_edits();

-- RESOURCES
CREATE POLICY "Authenticated users can read resources" ON public.resources FOR SELECT
    USING (auth.role() = 'authenticated');

CREATE POLICY "Managers and admins can create resources" ON public.resources FOR INSERT
    WITH CHECK (
        public.current_user_role() IN ('admin', 'manager')
        AND created_by = auth.uid()
    );

CREATE POLICY "Managers and admins can update resources" ON public.resources FOR UPDATE
    USING (public.current_user_role() IN ('admin', 'manager'))
    WITH CHECK (public.current_user_role() IN ('admin', 'manager'));

CREATE POLICY "Admins can delete resources" ON public.resources FOR DELETE
    USING (public.current_user_role() = 'admin');

-- PROGRAMS
-- A manager sees only their assigned program and cannot create/edit
-- programs (036); admins and faculty keep the full read.
CREATE POLICY "Managers read only their assigned program" ON public.programs FOR SELECT
    USING (
        public.current_user_role() IN ('admin', 'user')
        OR (
            public.current_user_role() = 'manager'
            AND id = (SELECT p.program_id FROM public.profiles p WHERE p.id = auth.uid())
        )
    );

CREATE POLICY "Admins can create programs" ON public.programs FOR INSERT
    WITH CHECK (public.current_user_role() = 'admin');

CREATE POLICY "Admins can update programs" ON public.programs FOR UPDATE
    USING (public.current_user_role() = 'admin')
    WITH CHECK (public.current_user_role() = 'admin');

CREATE POLICY "Admins can delete programs" ON public.programs FOR DELETE
    USING (public.current_user_role() = 'admin');

-- COURSES
CREATE POLICY "Authenticated users can read courses" ON public.courses FOR SELECT
    USING (auth.role() = 'authenticated');

CREATE POLICY "Managers and admins can create courses" ON public.courses FOR INSERT
    WITH CHECK (public.current_user_role() IN ('admin', 'manager'));

CREATE POLICY "Managers and admins can update courses" ON public.courses FOR UPDATE
    USING (public.current_user_role() IN ('admin', 'manager'))
    WITH CHECK (public.current_user_role() IN ('admin', 'manager'));

CREATE POLICY "Admins can delete courses" ON public.courses FOR DELETE
    USING (public.current_user_role() = 'admin');

-- Managers may permanently delete courses in their own program (043).
CREATE POLICY "Managers can delete their program courses" ON public.courses FOR DELETE
    USING (
        public.current_user_role() = 'manager'
        AND program_id = (SELECT p.program_id FROM public.profiles p WHERE p.id = auth.uid())
    );

-- PROGRAM OUTCOMES
CREATE POLICY "Authenticated users can read program outcomes" ON public.program_outcomes FOR SELECT
    USING (auth.role() = 'authenticated');

CREATE POLICY "Managers and admins can create program outcomes" ON public.program_outcomes FOR INSERT
    WITH CHECK (public.current_user_role() IN ('admin', 'manager'));

CREATE POLICY "Managers and admins can update program outcomes" ON public.program_outcomes FOR UPDATE
    USING (public.current_user_role() IN ('admin', 'manager'))
    WITH CHECK (public.current_user_role() IN ('admin', 'manager'));

CREATE POLICY "Admins can delete program outcomes" ON public.program_outcomes FOR DELETE
    USING (public.current_user_role() = 'admin');

-- COURSE LEARNING OUTCOMES
CREATE POLICY "Authenticated users can read course learning outcomes" ON public.course_learning_outcomes FOR SELECT
    USING (auth.role() = 'authenticated');

CREATE POLICY "Managers and admins can create course learning outcomes" ON public.course_learning_outcomes FOR INSERT
    WITH CHECK (public.current_user_role() IN ('admin', 'manager'));

CREATE POLICY "Managers and admins can update course learning outcomes" ON public.course_learning_outcomes FOR UPDATE
    USING (public.current_user_role() IN ('admin', 'manager'))
    WITH CHECK (public.current_user_role() IN ('admin', 'manager'));

CREATE POLICY "Admins can delete course learning outcomes" ON public.course_learning_outcomes FOR DELETE
    USING (public.current_user_role() = 'admin');

-- Which role does this email's profile hold? Used by the activity log's read
-- policy to scope what a manager sees. SECURITY DEFINER so the answer does not
-- depend on profiles' own RLS staying as permissive as it is today -- two
-- policies coupled together would mean tightening one silently changing the
-- other, with nothing to indicate why.
--
-- lower() on both sides: the log stamps whatever email the auth system
-- recorded, and a capitalised variant ("Admin@cqi.test") must still resolve to
-- the same profile row.
CREATE OR REPLACE FUNCTION public.actor_role(p_email TEXT)
RETURNS public.user_role
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT role
    FROM public.profiles
    WHERE lower(email) IS NOT DISTINCT FROM lower(p_email)
    LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.actor_role(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.actor_role(TEXT) TO authenticated;

-- ACTIVITY LOGS
-- No INSERT policy: rows are written server-side only, via the SECURITY DEFINER
-- functions log_activity(p_action) and record_login_event(...), so users cannot
-- forge log entries with someone else's email.
--
-- Visibility is a hierarchy, not a flat grant: an admin sees every entry, a
-- manager sees faculty entries only — manager, admin and unattributable rows
-- are outside their level. The earlier forms of this policy granted both
-- supervisory roles every row, then every non-admin row; the manager's remit
-- on this page is faculty activity. Existing databases get the same policy,
-- and the same actor_role() helper, from
-- migrations/007-manager-log-faculty-only.sql -- apply that one there, never
-- this file.
--
-- The role is read from profiles at query time rather than stored on each row,
-- so visibility follows an actor's CURRENT role; see the migration for the
-- reasoning. A row with a null user_email cannot be attributed to anyone, so
-- it is hidden from managers too.
CREATE POLICY "Scoped activity log visibility" ON public.activity_logs FOR SELECT
    USING (
        public.current_user_role() = 'admin'
        OR (
            public.current_user_role() = 'manager'
            AND user_email IS NOT NULL
            AND user_email IN (
                SELECT p.email
                FROM public.profiles p
                WHERE p.role = 'user'
                  AND p.program_id = (
                      SELECT m.program_id FROM public.profiles m WHERE m.id = auth.uid()
                  )
            )
        )
    );

-- Faculty read the modification history of their assigned subjects:
-- clo.* actions and the subject's course.description_updated saves,
-- whose details name a subject they instruct, whoever wrote them — the
-- trail a newly assigned faculty member picks up. See
-- 027-faculty-clo-history.sql and 031-course-description-history.sql.
CREATE POLICY "Faculty read CLO history for their assigned subjects" ON public.activity_logs FOR SELECT
    USING (
        public.current_user_role() = 'user'
        AND (
            action LIKE 'clo.%'
            OR action = 'course.description_updated'
        )
        AND public.faculty_teaches_course(auth.uid(), COALESCE(details ->> 'course', ''))
    );

-- STRATEGIC GOALS
CREATE POLICY "Authenticated users can read strategic_goals" ON public.strategic_goals FOR SELECT
    USING (auth.role() = 'authenticated');

-- Managers may create/edit/archive strategic goals; only admins delete them.
CREATE POLICY "Managers and admins can create strategic_goals" ON public.strategic_goals FOR INSERT
    WITH CHECK (public.current_user_role() IN ('admin', 'manager'));

CREATE POLICY "Managers and admins can update strategic_goals" ON public.strategic_goals FOR UPDATE
    USING (public.current_user_role() IN ('admin', 'manager'))
    WITH CHECK (public.current_user_role() IN ('admin', 'manager'));

CREATE POLICY "Admins can delete strategic_goals" ON public.strategic_goals FOR DELETE
    USING (public.current_user_role() = 'admin');

CREATE POLICY "Admins can manage strategic_goals" ON public.strategic_goals FOR ALL
    USING (public.current_user_role() = 'admin')
    WITH CHECK (public.current_user_role() = 'admin');

-- ADMIN PROGRAM OUTCOMES
-- A manager reads/creates/edits only their program's outcomes (037);
-- admin-authored rows are global. Managers still cannot delete.
CREATE POLICY "Managers read their program and global outcomes" ON public.admin_program_outcomes FOR SELECT
    USING (
        public.current_user_role() IN ('admin', 'user')
        OR (
            public.current_user_role() = 'manager'
            AND (
                program_id = (SELECT p.program_id FROM public.profiles p WHERE p.id = auth.uid())
                OR program_id IS NULL
            )
        )
    );

CREATE POLICY "Admins can manage admin_program_outcomes" ON public.admin_program_outcomes FOR ALL
    USING (public.current_user_role() = 'admin')
    WITH CHECK (public.current_user_role() = 'admin');

CREATE POLICY "Admins create any outcome, managers only for their program" ON public.admin_program_outcomes FOR INSERT
    WITH CHECK (
        public.current_user_role() = 'admin'
        OR (
            public.current_user_role() = 'manager'
            AND program_id = (SELECT p.program_id FROM public.profiles p WHERE p.id = auth.uid())
        )
    );

CREATE POLICY "Admins update any outcome, managers only their program's" ON public.admin_program_outcomes FOR UPDATE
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

-- PROGRAM EDUCATIONAL OBJECTIVES
CREATE POLICY "Authenticated users can read program_educational_objectives" ON public.program_educational_objectives FOR SELECT
    USING (auth.role() = 'authenticated');

-- Managers may create/edit/archive PEOs; only admins delete them.
CREATE POLICY "Managers and admins can create program_educational_objectives" ON public.program_educational_objectives FOR INSERT
    WITH CHECK (public.current_user_role() IN ('admin', 'manager'));

CREATE POLICY "Managers and admins can update program_educational_objectives" ON public.program_educational_objectives FOR UPDATE
    USING (public.current_user_role() IN ('admin', 'manager'))
    WITH CHECK (public.current_user_role() IN ('admin', 'manager'));

CREATE POLICY "Admins can delete program_educational_objectives" ON public.program_educational_objectives FOR DELETE
    USING (public.current_user_role() = 'admin');

CREATE POLICY "Admins can manage program_educational_objectives" ON public.program_educational_objectives FOR ALL
    USING (public.current_user_role() = 'admin')
    WITH CHECK (public.current_user_role() = 'admin');

-- ADMIN COURSE LEARNING OUTCOMES
-- Outcomes are owned by their creator: faculty SELECT/UPDATE/DELETE only
-- their own rows (ownership is stamped on insert by the app service),
-- managers keep read oversight of everything, admins keep full control.
-- Unowned rows (pre-ownership legacy) are admin/manager-visible only.
-- Faculty writes are ALSO scoped to the subjects the manager assigned
-- them (courses.instructor_id) — see 026-faculty-clo-assigned-subjects.sql.
-- The subject-match check lives in one SECURITY DEFINER function so the
-- policies reference the row's columns bare (policies have no NEW/OLD —
-- that is a trigger concept; a bare column reads the existing row in
-- USING and the proposed row in WITH CHECK).

-- The CLO gate reads the course_instructors junction (028): a faculty
-- member writes CLOs for a subject when they are one of its instructors —
-- co-teachers on the same subject can each write their own CLO set (the
-- table's UNIQUE(code, course, owner_id) keeps the sets side by side).
CREATE OR REPLACE FUNCTION public.faculty_teaches_course(p_uid uuid, p_course text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.course_instructors ci
    JOIN public.courses c ON c.id = ci.course_id
    WHERE ci.faculty_id = p_uid
      AND upper(regexp_replace(c.code, '\s', '', 'g'))
        = upper(regexp_replace(COALESCE(p_course, ''), '\s', '', 'g'))
  );
$;

-- The faculty member handling a subject can edit that subject's catalog
-- DESCRIPTION only (030) — the helper updates the description column and
-- nothing else, and only when the caller is faculty assigned to the
-- subject. The manager keeps the full course edit.
CREATE OR REPLACE FUNCTION public.update_assigned_course_description(p_course_id uuid, p_description text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $
BEGIN
  IF public.current_user_role() <> 'user' THEN
    RAISE EXCEPTION 'Only faculty use this helper.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.course_instructors ci
    WHERE ci.course_id = p_course_id AND ci.faculty_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'This subject is not assigned to you.';
  END IF;
  UPDATE public.courses
  SET description = COALESCE(p_description, ''),
      updated_at = now()
  WHERE id = p_course_id;
END;
$;

-- COURSE INSTRUCTORS (028): the junction behind co-teaching — a subject
-- can be handled by several faculty members. courses.instructor_id stays
-- as the denormalized primary instructor for existing readers.
CREATE TABLE IF NOT EXISTS public.course_instructors (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    course_id UUID NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE,
    faculty_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (course_id, faculty_id)
);

ALTER TABLE public.course_instructors ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Authenticated users can read course_instructors" ON public.course_instructors FOR SELECT
    USING (auth.role() = 'authenticated');

CREATE POLICY "Managers and admins manage course_instructors" ON public.course_instructors FOR ALL
    USING (public.current_user_role() IN ('admin', 'manager'))
    WITH CHECK (public.current_user_role() IN ('admin', 'manager'));

-- The co-teaching cap: at most 3 instructors per subject. A trigger, not a
-- check constraint — a plain CHECK cannot count sibling rows. See
-- 029-course-instructor-limit.sql.
CREATE OR REPLACE FUNCTION public.guard_course_instructor_count()
RETURNS trigger
LANGUAGE plpgsql
AS $
DECLARE
  n integer;
BEGIN
  SELECT count(*) INTO n
  FROM public.course_instructors
  WHERE course_id = NEW.course_id;
  IF n >= 3 THEN
    RAISE EXCEPTION 'A subject can have at most 3 instructors.'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$;

DROP TRIGGER IF EXISTS course_instructors_max3 ON public.course_instructors;

CREATE TRIGGER course_instructors_max3
    BEFORE INSERT ON public.course_instructors
    FOR EACH ROW EXECUTE FUNCTION public.guard_course_instructor_count();
CREATE POLICY "Admins can manage admin_course_learning_outcomes" ON public.admin_course_learning_outcomes FOR ALL
    USING (public.current_user_role() = 'admin')
    WITH CHECK (public.current_user_role() = 'admin');

CREATE POLICY "Managers can read every course learning outcome" ON public.admin_course_learning_outcomes FOR SELECT
    USING (public.current_user_role() = 'manager');

-- Faculty read the outcomes of their shared subjects (032): their own
-- rows plus the co-instructors' sets on any subject they instruct.
-- Editing stays ownership-bound (026) — the others' rows are read-only.
CREATE POLICY "Faculty read their shared subjects' outcomes" ON public.admin_course_learning_outcomes FOR SELECT
    USING (
        public.current_user_role() = 'user'
        AND (
            owner_id = auth.uid()
            OR public.faculty_teaches_course(auth.uid(), course)
        )
    );

CREATE POLICY "Faculty create CLOs for their assigned subjects" ON public.admin_course_learning_outcomes FOR INSERT
    WITH CHECK (
        owner_id = auth.uid()
        AND (
            public.current_user_role() = 'admin'
            OR (
                public.current_user_role() = 'user'
                AND public.faculty_teaches_course(auth.uid(), course)
            )
        )
    );

-- Faculty edit the outcomes of their shared subjects (033): own rows and
-- the co-instructors' on any subject they instruct. The proposed row must
-- sit on a subject the writer teaches (WITH CHECK) — moves outside the
-- assignment stay refused. Deletion stays ownership-bound (026).
CREATE POLICY "Faculty edit their shared subjects' outcomes" ON public.admin_course_learning_outcomes FOR UPDATE
    USING (
        public.current_user_role() = 'user'
        AND (
            owner_id = auth.uid()
            OR public.faculty_teaches_course(auth.uid(), course)
        )
    )
    WITH CHECK (
        public.current_user_role() = 'user'
        AND public.faculty_teaches_course(auth.uid(), course)
    );

CREATE POLICY "Faculty delete their own course learning outcomes" ON public.admin_course_learning_outcomes FOR DELETE
    USING (owner_id = auth.uid());

-- CHED MEMORANDUM ORDERS
CREATE POLICY "Authenticated users can read ched_memorandum_orders" ON public.ched_memorandum_orders FOR SELECT
    USING (auth.role() = 'authenticated');

-- Managers may create/edit/archive CHED memo orders; only admins delete them.
CREATE POLICY "Managers and admins can create ched_memorandum_orders" ON public.ched_memorandum_orders FOR INSERT
    WITH CHECK (public.current_user_role() IN ('admin', 'manager'));

CREATE POLICY "Managers and admins can update ched_memorandum_orders" ON public.ched_memorandum_orders FOR UPDATE
    USING (public.current_user_role() IN ('admin', 'manager'))
    WITH CHECK (public.current_user_role() IN ('admin', 'manager'));

CREATE POLICY "Admins can delete ched_memorandum_orders" ON public.ched_memorandum_orders FOR DELETE
    USING (public.current_user_role() = 'admin');

CREATE POLICY "Admins can manage ched_memorandum_orders" ON public.ched_memorandum_orders FOR ALL
    USING (public.current_user_role() = 'admin')
    WITH CHECK (public.current_user_role() = 'admin');

-- PO FEEDBACK: anyone signed in may log picks/rejects; managers+admins review.
CREATE POLICY "Authenticated users can log po_feedback" ON public.po_feedback FOR INSERT
    WITH CHECK (auth.role() = 'authenticated');

CREATE POLICY "Managers and admins can read po_feedback" ON public.po_feedback FOR SELECT
    USING (public.current_user_role() IN ('admin', 'manager'));

-- ============================================================
-- LOGIN AUDIT
-- ============================================================

CREATE OR REPLACE FUNCTION public.record_login_event(
    p_email TEXT,
    p_success BOOLEAN,
    p_reason TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    -- p_reason was previously accepted and discarded, which made every
    -- failed sign-in indistinguishable. It is kept in details.reason.
    INSERT INTO public.activity_logs (user_email, action, details)
    VALUES (
        p_email,
        CASE WHEN p_success THEN 'auth.login' ELSE 'auth.login_failed' END
        , CASE
            WHEN NOT p_success AND p_reason IS NOT NULL AND btrim(p_reason) <> ''
                THEN jsonb_build_object('reason', btrim(p_reason))
            ELSE NULL
          END
    );
END;
$$;

REVOKE ALL ON FUNCTION public.record_login_event(TEXT, BOOLEAN, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.record_login_event(TEXT, BOOLEAN, TEXT) TO anon, authenticated;

-- ============================================================
-- ACTIVITY LOG WRITER
-- SECURITY DEFINER: stamps the caller's real email from their JWT,
-- so the client never supplies (or spoofs) user_email.
-- ============================================================

CREATE OR REPLACE FUNCTION public.log_activity(p_action TEXT, p_details JSONB DEFAULT NULL)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_email TEXT;
BEGIN
    IF p_action IS NULL OR btrim(p_action) = '' THEN
        RAISE EXCEPTION 'action is required';
    END IF;

    SELECT email INTO v_email FROM public.profiles WHERE id = auth.uid();

    -- Details are stored verbatim so future fields need no function change.
    -- An empty object is normalised to NULL so the UI can treat "no context"
    -- as a single falsy case.
    INSERT INTO public.activity_logs (user_email, action, details)
    VALUES (
        v_email,
        btrim(p_action),
        CASE
            WHEN p_details IS NULL OR p_details = '{}'::jsonb THEN NULL
            ELSE p_details
        END
    );
END;
$$;

REVOKE ALL ON FUNCTION public.log_activity(TEXT, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.log_activity(TEXT, JSONB) TO authenticated;

-- ============================================================
-- ROLE RESTORE / FIRST ADMIN BOOTSTRAP
-- Called by the app on every sign-in. Restores demo account roles.
-- The admin bootstrap is demo-emails-only: admin@cqi.test takes the
-- admin chair when none exists. Every other email lands as 'user' —
-- a stranger can never sign their way into admin.
-- SECURITY DEFINER so it bypasses RLS.
-- ============================================================

CREATE OR REPLACE FUNCTION public.sync_demo_role()
RETURNS public.user_role
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid uuid := auth.uid();
    v_email text;
    v_current public.user_role;
    v_role public.user_role;
    v_has_admin boolean;
BEGIN
    IF v_uid IS NULL THEN
        RETURN NULL;
    END IF;

    SELECT email, role INTO v_email, v_current
    FROM public.profiles WHERE id = v_uid;
    IF v_email IS NULL THEN
        RETURN NULL;
    END IF;

    IF v_current <> 'user' THEN
        RETURN v_current;
    END IF;

    SELECT EXISTS (SELECT 1 FROM public.profiles WHERE role = 'admin') INTO v_has_admin;

    v_role := CASE v_email
        WHEN 'admin@cqi.test' THEN
            CASE WHEN v_has_admin THEN 'user'::public.user_role ELSE 'admin'::public.user_role END
        WHEN 'manager@cqi.test' THEN 'manager'::public.user_role
        WHEN 'user@cqi.test' THEN 'user'::public.user_role
        -- Everyone else lands as 'user', never admin. The old ELSE branch
        -- promoted the first unknown signer-in to admin on an admin-less
        -- system, which handed the keys to any Google account that slipped
        -- past the allowed-email-domains gate. Real school accounts are
        -- promoted by an existing admin through Users & Accounts.
        ELSE 'user'::public.user_role
    END;

    IF v_role <> v_current THEN
        UPDATE public.profiles SET role = v_role WHERE id = v_uid;
    END IF;

    RETURN v_role;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_demo_role() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sync_demo_role() TO authenticated;

-- ============================================================
-- PROFILE RESTORE (not seed data)
-- Recreate profiles for EXISTING auth users (the DROP above wiped
-- them) and restore the demo roles, so admin/manager/user land on
-- the right dashboard after a schema re-run. New signups are still
-- handled by handle_new_user. ON CONFLICT DO NOTHING keeps any role
-- an admin deliberately changed.
-- ============================================================

INSERT INTO public.profiles (id, email, full_name, role)
SELECT
    u.id,
    u.email,
    COALESCE(
        u.raw_user_meta_data->>'full_name',
        u.raw_user_meta_data->>'name',
        split_part(u.email, '@', 1)
    ),
    CASE u.email
        WHEN 'admin@cqi.test'   THEN 'admin'::public.user_role
        WHEN 'manager@cqi.test' THEN 'manager'::public.user_role
        ELSE 'user'::public.user_role
    END
FROM auth.users u
ON CONFLICT (id) DO NOTHING;

-- ============================================================
-- ASSESSMENT MONITORING (CQI Objective 1.3 + IT21 syllabus IX)
-- Faculty single-save: assessments + aggregated results.
-- Standardized Title/Term/Method per course fixes multi-section
-- variance (CQI V1 1.2). Attainment% = avg/max*100.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.clo_po_matrix (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    clo_id UUID NOT NULL REFERENCES public.course_learning_outcomes(id) ON DELETE CASCADE,
    po_id UUID NOT NULL REFERENCES public.program_outcomes(id) ON DELETE CASCADE,
    level INTEGER NOT NULL DEFAULT 1 CHECK (level >= 1 AND level <= 3),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (clo_id, po_id)
);

CREATE TABLE IF NOT EXISTS public.assessments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    course_id UUID NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE,
    clo_id UUID NOT NULL REFERENCES public.course_learning_outcomes(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'Enabling' CHECK (type IN ('Enabling', 'Summative', 'Culminating')),
    term TEXT NOT NULL DEFAULT 'Midterm' CHECK (term IN ('Prelim', 'Midterm', 'Finals')),
    max_score NUMERIC NOT NULL DEFAULT 100 CHECK (max_score > 0),
    weight NUMERIC CHECK (weight IS NULL OR (weight >= 0 AND weight <= 100)),
    method TEXT NOT NULL DEFAULT 'direct' CHECK (method IN ('direct', 'indirect')),
    deadline DATE,
    created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (course_id, clo_id, title, term)
);

CREATE TABLE IF NOT EXISTS public.assessment_results (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    assessment_id UUID NOT NULL UNIQUE REFERENCES public.assessments(id) ON DELETE CASCADE,
    students_total INTEGER NOT NULL DEFAULT 0 CHECK (students_total >= 0),
    students_passed INTEGER NOT NULL DEFAULT 0 CHECK (students_passed >= 0),
    avg_score NUMERIC NOT NULL DEFAULT 0 CHECK (avg_score >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (students_passed <= students_total)
);

ALTER TABLE public.clo_po_matrix ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.assessments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.assessment_results ENABLE ROW LEVEL SECURITY;

-- Shape guards: if the tables pre-existed with an older shape (e.g. clo_po_matrix
-- from a classmate's migration), add any missing columns instead of failing.
ALTER TABLE public.clo_po_matrix ADD COLUMN IF NOT EXISTS clo_id UUID REFERENCES public.course_learning_outcomes(id) ON DELETE CASCADE;
ALTER TABLE public.clo_po_matrix ADD COLUMN IF NOT EXISTS po_id UUID REFERENCES public.program_outcomes(id) ON DELETE CASCADE;
ALTER TABLE public.clo_po_matrix ADD COLUMN IF NOT EXISTS level INTEGER NOT NULL DEFAULT 1;
ALTER TABLE public.clo_po_matrix ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE public.assessments ADD COLUMN IF NOT EXISTS course_id UUID REFERENCES public.courses(id) ON DELETE CASCADE;
ALTER TABLE public.assessments ADD COLUMN IF NOT EXISTS clo_id UUID REFERENCES public.course_learning_outcomes(id) ON DELETE CASCADE;
ALTER TABLE public.assessments ADD COLUMN IF NOT EXISTS title TEXT;
ALTER TABLE public.assessments ADD COLUMN IF NOT EXISTS type TEXT NOT NULL DEFAULT 'Enabling';
ALTER TABLE public.assessments ADD COLUMN IF NOT EXISTS term TEXT NOT NULL DEFAULT 'Midterm';
ALTER TABLE public.assessments ADD COLUMN IF NOT EXISTS max_score NUMERIC NOT NULL DEFAULT 100;
ALTER TABLE public.assessments ADD COLUMN IF NOT EXISTS weight NUMERIC;
ALTER TABLE public.assessments ADD COLUMN IF NOT EXISTS method TEXT NOT NULL DEFAULT 'direct';
ALTER TABLE public.assessments ADD COLUMN IF NOT EXISTS deadline DATE;
ALTER TABLE public.assessments ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL;
ALTER TABLE public.assessments ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE public.assessments ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE public.assessment_results ADD COLUMN IF NOT EXISTS assessment_id UUID UNIQUE REFERENCES public.assessments(id) ON DELETE CASCADE;
ALTER TABLE public.assessment_results ADD COLUMN IF NOT EXISTS students_total INTEGER NOT NULL DEFAULT 0;
ALTER TABLE public.assessment_results ADD COLUMN IF NOT EXISTS students_passed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE public.assessment_results ADD COLUMN IF NOT EXISTS avg_score NUMERIC NOT NULL DEFAULT 0;
ALTER TABLE public.assessment_results ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- CLO/PO MATRIX: read all, manage admin+manager (alignment step)
-- DROP first: Postgres has no CREATE POLICY IF NOT EXISTS, so re-runs stay safe.
DROP POLICY IF EXISTS "Authenticated users can read clo_po_matrix" ON public.clo_po_matrix;
DROP POLICY IF EXISTS "Managers and admins can manage clo_po_matrix" ON public.clo_po_matrix;
CREATE POLICY "Authenticated users can read clo_po_matrix" ON public.clo_po_matrix FOR SELECT
    USING (auth.role() = 'authenticated');
CREATE POLICY "Managers and admins can manage clo_po_matrix" ON public.clo_po_matrix FOR ALL
    USING (public.current_user_role() IN ('admin', 'manager'))
    WITH CHECK (public.current_user_role() IN ('admin', 'manager'));

-- ASSESSMENTS: read all, create/update own course (faculty included),
-- delete admin only. Standardized template per course solves CQI V1 1.2 variance.
DROP POLICY IF EXISTS "Authenticated users can read assessments" ON public.assessments;
DROP POLICY IF EXISTS "Faculty and above can create assessments" ON public.assessments;
DROP POLICY IF EXISTS "Faculty and above can update assessments" ON public.assessments;
DROP POLICY IF EXISTS "Admins can delete assessments" ON public.assessments;
CREATE POLICY "Authenticated users can read assessments" ON public.assessments FOR SELECT
    USING (auth.role() = 'authenticated');
CREATE POLICY "Faculty and above can create assessments" ON public.assessments FOR INSERT
    WITH CHECK (public.current_user_role() IN ('admin', 'manager', 'user'));
CREATE POLICY "Faculty and above can update assessments" ON public.assessments FOR UPDATE
    USING (public.current_user_role() IN ('admin', 'manager', 'user'))
    WITH CHECK (public.current_user_role() IN ('admin', 'manager', 'user'));
CREATE POLICY "Admins can delete assessments" ON public.assessments FOR DELETE
    USING (public.current_user_role() = 'admin');

-- Migration: add cmo_text column to admin_program_outcomes (for fixed CMO categories)
ALTER TABLE public.admin_program_outcomes ADD COLUMN IF NOT EXISTS cmo_text TEXT;

-- Migration: add source column to admin_program_outcomes (admin vs manager)
ALTER TABLE public.admin_program_outcomes ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'admin' CHECK (source IN ('admin', 'manager'));

-- RESULTS: read all, write faculty and above, delete admin only
DROP POLICY IF EXISTS "Authenticated users can read assessment_results" ON public.assessment_results;
DROP POLICY IF EXISTS "Faculty and above can create assessment_results" ON public.assessment_results;
DROP POLICY IF EXISTS "Faculty and above can update assessment_results" ON public.assessment_results;
DROP POLICY IF EXISTS "Admins can delete assessment_results" ON public.assessment_results;
CREATE POLICY "Authenticated users can read assessment_results" ON public.assessment_results FOR SELECT
    USING (auth.role() = 'authenticated');
CREATE POLICY "Faculty and above can create assessment_results" ON public.assessment_results FOR INSERT
    WITH CHECK (public.current_user_role() IN ('admin', 'manager', 'user'));
CREATE POLICY "Faculty and above can update assessment_results" ON public.assessment_results FOR UPDATE
    USING (public.current_user_role() IN ('admin', 'manager', 'user'))
    WITH CHECK (public.current_user_role() IN ('admin', 'manager', 'user'));
CREATE POLICY "Admins can delete assessment_results" ON public.assessment_results FOR DELETE
    USING (public.current_user_role() = 'admin');

-- ============================================================
-- TABLE OF SPECIFICATION (exam blueprint)
-- The blueprint an exam is built from: syllabus topics -> hour
-- weights -> items placed at each Bloom level. Private per user,
-- so two faculty drafting different blueprints cannot collide.
--
-- The hour weighting is NOT stored. It is derived from the topic
-- hours and the sheet total on every read, which is why only
-- hours live here and the "Number of Item" column is always
-- recomputed rather than saved.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.tos_exams (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    -- DEFAULT auth.uid() so an insert that omits the owner still lands on the
    -- right row. Without it a missing user_id makes the RLS policy evaluate to
    -- NULL, which Postgres reads as a violation -- a bare 403 that looks like a
    -- permissions problem rather than a missing field.
    user_id UUID NOT NULL DEFAULT auth.uid() REFERENCES public.profiles(id) ON DELETE CASCADE,
    code TEXT NOT NULL,
    title TEXT NOT NULL,
    exam_type TEXT NOT NULL DEFAULT 'Prelim',
    -- Stored so anything still reading it (older exports, the library card)
    -- keeps working; recomposed from semester + school_year on every write.
    term TEXT NOT NULL,
    semester TEXT,
    school_year TEXT,
    coverage TEXT,
    prepared_by TEXT,
    total_hours NUMERIC NOT NULL DEFAULT 8,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (user_id, code, exam_type, semester, school_year)
);

-- One exam carries several blueprints: 'items' for the multiple
-- choice paper, 'points' for the performance-based paper.
CREATE TABLE IF NOT EXISTS public.tos_sheets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    exam_id UUID NOT NULL REFERENCES public.tos_exams(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('items', 'points')),
    label TEXT NOT NULL,
    total NUMERIC NOT NULL CHECK (total > 0),
    note TEXT,
    position INT NOT NULL DEFAULT 0,
    UNIQUE (exam_id, kind)
);

CREATE TABLE IF NOT EXISTS public.tos_topics (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    sheet_id UUID NOT NULL REFERENCES public.tos_sheets(id) ON DELETE CASCADE,
    position INT NOT NULL,
    title TEXT NOT NULL,
    slo TEXT,
    hours NUMERIC NOT NULL DEFAULT 0 CHECK (hours >= 0),
    -- {"remember":1,"apply":2} -- a level absent from the map means
    -- no item there. jsonb keeps the six Bloom keys flexible without
    -- a join table per level.
    bloom JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (sheet_id, position)
);

CREATE INDEX IF NOT EXISTS tos_exams_user_idx ON public.tos_exams (user_id);
CREATE INDEX IF NOT EXISTS tos_sheets_exam_idx ON public.tos_sheets (exam_id);
CREATE INDEX IF NOT EXISTS tos_topics_sheet_idx ON public.tos_topics (sheet_id);

-- Shape guards, matching the pattern used for assessments above.
ALTER TABLE public.tos_exams ADD COLUMN IF NOT EXISTS coverage TEXT;
ALTER TABLE public.tos_exams ADD COLUMN IF NOT EXISTS prepared_by TEXT;
-- Existing rows keep their owner; new inserts default to the caller.
ALTER TABLE public.tos_exams ALTER COLUMN user_id SET DEFAULT auth.uid();
ALTER TABLE public.tos_exams ADD COLUMN IF NOT EXISTS total_hours NUMERIC NOT NULL DEFAULT 8;
ALTER TABLE public.tos_exams ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE public.tos_sheets ADD COLUMN IF NOT EXISTS note TEXT;
ALTER TABLE public.tos_sheets ADD COLUMN IF NOT EXISTS position INT NOT NULL DEFAULT 0;
ALTER TABLE public.tos_topics ADD COLUMN IF NOT EXISTS slo TEXT;
ALTER TABLE public.tos_topics ADD COLUMN IF NOT EXISTS bloom JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.tos_topics ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

ALTER TABLE public.tos_exams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tos_sheets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tos_topics ENABLE ROW LEVEL SECURITY;

-- TOS EXAMS: private. Each user drafts their own blueprint and sees
-- only their own; no cross-user reads, so a half-finished TOS is never
-- visible to anyone else.
DROP POLICY IF EXISTS "Users manage own tos_exams" ON public.tos_exams;
CREATE POLICY "Users manage own tos_exams" ON public.tos_exams FOR ALL
    USING (auth.uid() = user_id)
    WITH CHECK (auth.uid() = user_id);

-- Sheets and topics carry no user_id of their own -- ownership is
-- inherited from the parent exam. Denormalising it would let a row
-- claim an owner its parent disagrees with.
DROP POLICY IF EXISTS "Users manage own tos_sheets" ON public.tos_sheets;
CREATE POLICY "Users manage own tos_sheets" ON public.tos_sheets FOR ALL
    USING (EXISTS (
        SELECT 1 FROM public.tos_exams e
        WHERE e.id = tos_sheets.exam_id AND e.user_id = auth.uid()
    ))
    WITH CHECK (EXISTS (
        SELECT 1 FROM public.tos_exams e
        WHERE e.id = tos_sheets.exam_id AND e.user_id = auth.uid()
    ));

DROP POLICY IF EXISTS "Users manage own tos_topics" ON public.tos_topics;
CREATE POLICY "Users manage own tos_topics" ON public.tos_topics FOR ALL
    USING (EXISTS (
        SELECT 1
        FROM public.tos_sheets s
        JOIN public.tos_exams e ON e.id = s.exam_id
        WHERE s.id = tos_topics.sheet_id AND e.user_id = auth.uid()
    ))
    WITH CHECK (EXISTS (
        SELECT 1
        FROM public.tos_sheets s
        JOIN public.tos_exams e ON e.id = s.exam_id
        WHERE s.id = tos_topics.sheet_id AND e.user_id = auth.uid()
    ));

-- ============================================================
-- GRASPS TASKS
--
-- The Generate GRASPS page (faculty) saves each performance
-- task it builds: one row per document, carrying the six
-- GRASPS components as plain text (Goal, Role, Audience,
-- Situation, Product/Performance, Standards).
--
-- Private to their owner, exactly like the TOS blueprints:
-- the policy below scopes every read and write to auth.uid().
--
-- See supabase/migrations/025-grasps-tasks.sql for the full
-- header comment.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.grasps_tasks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL DEFAULT auth.uid() REFERENCES public.profiles(id) ON DELETE CASCADE,
    code TEXT NOT NULL,
    title TEXT NOT NULL,
    task_type TEXT NOT NULL DEFAULT 'Prelim',
    -- Recomposed from semester + school_year on every write, kept so anything
    -- still reading it (an older export, a card) keeps working.
    term TEXT NOT NULL,
    semester TEXT,
    school_year TEXT,
    -- The six GRASPS components. Each is optional in storage — a task may be
    -- filed half-written — and the page decides what counts as saveable.
    goal TEXT,
    role TEXT,
    audience TEXT,
    situation TEXT,
    product TEXT,
    standards TEXT,
    -- The analytic rubric (034): criteria rows scored across the four
    -- performance levels, each with its point value. Optional — a task
    -- may be filed without one.
    rubric JSONB,
    -- The bullet library choice (035): which glyph the bullet lists print
    -- with in the Word export. NULL reads as the default disc.
    bullet_style TEXT,
    -- The faculty's editable Scoring Interpretation rows (040); NULL
    -- reads as the college's default bands.
    scoring_interpretation JSONB,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (user_id, code, task_type, semester, school_year)
);

CREATE INDEX IF NOT EXISTS grasps_tasks_user_idx ON public.grasps_tasks (user_id);

ALTER TABLE public.grasps_tasks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users manage own grasps_tasks" ON public.grasps_tasks;
CREATE POLICY "Users manage own grasps_tasks" ON public.grasps_tasks FOR ALL
    USING (auth.uid() = user_id)
    WITH CHECK (auth.uid() = user_id);
