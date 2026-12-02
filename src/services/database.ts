// Service layer: ALL Supabase queries live here so pages never talk to the DB directly.
// Every function returns data or throws an error the page can display.
// Row Level Security (RLS) on the DB is the real gate — these calls just go through it.
//
// Section guide:
//   Types          — UserRole, Profile, ActivityLogEntry, Resource, NavItem, etc.
//   Profiles       — ensureProfile, updateProfile, syncDemoRole, fetchAllProfiles
//   Resources      — legacy curriculum records (used by manager role)
//   Strategic Goals — CRUD for admin-managed strategic goals
//   PEOs           — CRUD for admin-managed Program Educational Objectives
//   POs (standalone) — CRUD for admin-managed Program Outcomes list
//   CLOs (standalone) — CRUD for admin-managed Course Learning Outcomes list
//   CMOs           — CRUD for admin-managed CHED Memorandum Orders
//   TOS            — Table of Specification exam blueprints (private per user)
//   Activity Logs  — fetchActivityLogs, addActivityLog (server-stamped via RPC)

import { supabase as _supabase } from '../utils/supabaseClient'
import type { User } from '@supabase/supabase-js'
// The Bloom level union lives with the TOS maths; only the type is needed
// here, and re-declaring it would let the two drift apart.
import type { BloomLevel } from '../utils/tosMath'

// Assert supabase client is configured (throws at runtime if not).
const supabase = _supabase!

// ---------- Types ----------

export type UserRole = 'admin' | 'manager' | 'user'

export interface Profile {
  id: string
  email: string
  full_name: string | null
  nickname: string | null
  avatar_url: string | null
  role: UserRole
  program_id: string | null
  /**
   * Soft delete ('active' | 'archived'). Optional because the column is a
   * migration (008-archived-accounts.sql) a database may predate: absent
   * columns come back undefined, which isActive() then reads as active —
   * the same tolerance Course.year_level gets.
   */
  status?: string
  /**
   * Academic context (migration 013): admin-managed, shown read-only on the
   * Profile page. Optional for the same reason `status` is — a database that
   * predates the migration simply doesn't return the columns.
   */
  department?: string | null
  designation?: string | null
  created_at: string
  updated_at: string
}

// Extra context recorded alongside an audit entry. Everything here is
// optional because not every action has anything meaningful to add —
// `auth.login` only ever carries a `reason` on failure. The actor is
// deliberately absent: it is stamped server-side from the caller's JWT,
// so a client can never attribute an action to someone else.
export interface ActivityDetails {
  // Which record was touched, in the app's vocabulary ('program', 'course',
  // 'clo', ...). Matches the prefix of the `action` string.
  entity?: string
  // Primary key of the row that changed, so an entry can be traced back to
  // the exact record even after the record is later edited or deleted.
  entity_id?: string
  // Human-readable identity for the record at the time of the action
  // (e.g. "BSCS - Intro to Computing"). Snapshotted rather than looked up
  // on read, so renaming a record does not rewrite history.
  label?: string
  // Why an action failed — only used by `auth.login_failed`.
  reason?: string
  // Invite mode for user.created: 'temporary_password' when the inviter
  // typed a starting password (shared privately), omitted for the default
  // email-link flow.
  mode?: string
  // The subject code a CLO belongs to — the faculty history panel groups
  // CLO actions by the subject they touch. The bare digit run of the CLO
  // rides along on created entries.
  course?: string
  code?: string
  // Field names an update touched — the payload diffed against the
  // pre-update row, recorded so the modification history can say WHICH
  // fields moved, not just that something did.
  changes?: string[]
}

export interface ActivityLogEntry {
  id: string
  user_email: string | null
  action: string
  details: ActivityDetails | null
  created_at: string
}

export interface Program {
  id: string
  code: string
  name: string
  description: string | null
  status: string
  created_at: string
}

export interface Course {
    id: string
    code: string
    title: string
    units: number
    credit_lecture: number
    credit_laboratory: number
    description: string | null
    program_id: string | { id: string; code: string; name: string }
    curriculum_id: string | { id: string; code: string } | null
    instructor_id: string | { id: string; full_name: string | null; email: string } | null
    /** Co-instructors through the course_instructors junction (028) — the
     *  embed resolves each row's faculty profile; absent on databases
     *  predating the co-teaching migration. */
    course_instructors?: { id: string; faculty_id: { id: string; full_name: string | null; email: string } | null }[] | null
    prerequisite: string
    corequisite: string
    /**
     * Year level and semester, for the Curriculum Mapping Summary. Optional
     * because the columns are a migration that may not have been applied to the
     * database yet: absent columns come back undefined and the report renders a
     * dash. Nothing writes them yet, so a database without the migration behaves
     * exactly as before.
     */
    year_level?: number | null
    semester?: number | null
    status: string
    created_at: string
    updated_at: string
  }

export interface ProgramOutcome {
  id: string
  code: string
  description: string | null
  program_id: string
  created_at: string
}

export interface CourseLearningOutcome {
  id: string
  code: string
  description: string | null
  course_id: string
  created_at: string
}

export interface CloPoMappingEntry {
  id: string
  level: number
  clo_id: { id: string; code: string; course_id: string }
  po_id: { id: string; code: string; program_id: string }
}

export interface Resource {
    id: string
    title: string
    code: string | null
    description: string | null
    units: number | null
    /**
     * The school year's opening year (2026 for SY 2026-2027). Optional
     * because the column is a migration (020) a database may predate; the
     * map falls back to the year parsed out of the label when it is unset.
     */
    sy_start?: number | null
    /** Start Implementation AY, e.g. "2020-2021". Migration 045. */
    start_implementation_ay?: string | null
    /** Governing CMO, e.g. "CMO 25 series of 2015". Migration 045. */
    cmo_series?: string | null
    status: string
    created_by: string | { full_name: string | null }
    created_at: string
  }

export interface NavItem {
  id: string
  label: string
}

// ---------- Profiles ----------

export async function ensureProfile(user: User): Promise<Profile> {
  const { data: existing, error: getError } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', user.id)
    .maybeSingle()
  if (getError) throw getError
  if (existing) return existing

  const { data, error } = await supabase
    .from('profiles')
    .insert({
      id: user.id,
      email: user.email,
      full_name:
        user.user_metadata?.full_name ||
        user.user_metadata?.name ||
        user.email?.split('@')[0],
    })
    .select()
    .single()
  if (error) throw error
  return data
}

export async function updateProfile(
  profileId: string,
  updates: Partial<Pick<Profile, 'full_name' | 'nickname' | 'avatar_url' | 'department' | 'designation'>>,
): Promise<Profile> {
  const { data, error } = await supabase
    .from('profiles')
    .update(updates)
    .eq('id', profileId)
    .select()
    .single()
  if (error) throw error
  return data
}

// ---------- Profile pictures (public 'avatars' bucket) ----------

/** Max 2 MB — profile pictures are small squares; bigger files waste bandwidth. */
const AVATAR_MAX_BYTES = 2 * 1024 * 1024

/** Browser-sniffed types accepted by the uploader. */
const AVATAR_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])

/**
 * Uploads the picture to the caller's own folder in the public 'avatars'
 * bucket (never a service key, so storage RLS decides what they may write)
 * and returns its public URL. The file name is fixed to 'avatar' so the
 * folder holds exactly one current image, and the URL carries a version
 * stamp so every browser refetches it after a replacement.
 *
 * Throws a human-readable Error for validation problems, so the page can
 * show its message directly.
 */
export async function uploadAvatar(profileId: string, file: File): Promise<string> {
  if (!AVATAR_TYPES.has(file.type)) {
    throw new Error('Only PNG, JPG, or WebP images are allowed.')
  }
  if (file.size > AVATAR_MAX_BYTES) {
    throw new Error('Profile pictures must be under 2 MB.')
  }
  const path = `${profileId}/avatar`
  const { error } = await supabase!.storage
    .from('avatars')
    .upload(path, file, { upsert: true, contentType: file.type })
  if (error) {
    if (error.message.toLowerCase().includes('security')) {
      throw new Error('Could not save the picture — the avatars storage bucket is missing its upload policy. Run migrations/005-profile-picture-and-nickname.sql.')
    }
    throw error
  }
  const { data } = supabase!.storage.from('avatars').getPublicUrl(path)
  const separator = data.publicUrl.includes('?') ? '&' : '?'
  return `${data.publicUrl}${separator}v=${Date.now()}`
}

export async function syncDemoRole(): Promise<UserRole | null> {
  const { data, error } = await supabase.rpc('sync_demo_role')
  if (error) throw error
  return data
}

export async function fetchAllProfiles(): Promise<Profile[]> {
  const { data, error } = await supabase
    .from('profiles')
    .select('*')
    .order('full_name', { ascending: true })
  if (error) throw error
  return data
}

/**
 * The same profile with the account's program join resolved.
 *
 * fetchAllProfilesWithProgram selects `program_id ( id, code, name )`, so an
 * assigned account's program_id is an OBJECT, not the uuid — the same dual
 * shape fetchCourses' join gives course.program_id. Admins, and accounts no
 * one has assigned yet, hold program_id: null.
 */
export interface ProfileWithProgram extends Omit<Profile, 'program_id'> {
  program_id: string | { id: string; code: string; name: string } | null
}

/** The assigned program of a fetched profile, when the join resolved a real
    programs row — null for admins and the unassigned. */
export function profileProgramOf(
  profile: ProfileWithProgram,
): { id: string; code: string; name: string } | null {
  return typeof profile.program_id === 'object' && profile.program_id ? profile.program_id : null
}

/** Admin's Users & Accounts list: every profile with its program code,
    name and id joined for display. Other callers keep plain fetchAllProfiles. */
export async function fetchAllProfilesWithProgram(): Promise<ProfileWithProgram[]> {
  const { data, error } = await supabase
    .from('profiles')
    .select('*, program_id ( id, code, name )')
    .order('full_name', { ascending: true })
  if (error) throw error
  return data
}

export async function updateUserRole(profileId: string, role: UserRole): Promise<Profile> {
  const { data, error } = await supabase
    .from('profiles')
    .update({ role })
    .eq('id', profileId)
    .select()
    .single()
  if (error) throw error
  return data
}

/** Assign an account to a program (profiles.program_id), or null to unassign.
    Same direct pattern as updateUserRole — admins own these columns under
    RLS, which lets the Users & Accounts table assign programs from its rows
    for accounts that were registered before the column existed. */
export async function updateUserProgram(profileId: string, programId: string | null): Promise<Profile> {
  const { data, error } = await supabase
    .from('profiles')
    .update({ program_id: programId })
    .eq('id', profileId)
    .select()
    .single()
  if (error) throw error
  return data
}

/**
 * Archive an account (profiles.status = 'archived') or restore it.
 *
 * The auth user is deliberately untouched: the account stays fully
 * restorable, nothing is ever lost, and the only thing an archived account
 * loses is sign-in — Login refuses it while the status reads archived. The
 * direct-update pattern matches updateUserRole: admins own these columns
 * under RLS, and since migration 012 managers share the right for
 * 'user'-role rows only (the guard trigger rejects any other column change
 * from a manager).
 */
export async function updateUserStatus(
  profileId: string,
  status: 'active' | 'archived',
): Promise<Profile> {
  const { data, error } = await supabase
    .from('profiles')
    .update({ status })
    .eq('id', profileId)
    .select()
    .single()
  if (error) throw error
  return data
}

/** The signed-in user's own profile status, for the Login guard. Only the
    one row its owner may always read is selected (RLS "Users can view own
    profile"), so it works for every role. null when no row exists yet — an
    account created seconds ago is simply not archived. */
export async function fetchOwnProfileStatus(userId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from('profiles')
    .select('status')
    .eq('id', userId)
    .maybeSingle()
  if (error) throw error
  return data?.status ?? null
}

// Privileged account operations run through the admin-users Edge Function.
// The service-role key stays on the server; the function verifies the
// caller's role from their JWT (admins manage all accounts, managers may
// only create faculty accounts) before acting.

export interface AdminCreateUserResult {
  id: string
  email: string
  welcomeEmailSent?: boolean
}

interface AdminUsersFunctionError {
  error?: string
}

async function invokeAdminUsers(body: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await supabase.functions.invoke('admin-users', { body })
  if (error) {
    // FunctionsHttpError: the function responded with a non-2xx status and a
    // JSON body like { error: "message" } — surface its message when possible.
    let message = error.message
    try {
      const payload = (await (error as { context?: Response }).context?.json()) as
        | AdminUsersFunctionError
        | undefined
      if (payload?.error) message = payload.error
    } catch {
      /* keep the generic message */
    }
    throw new Error(message)
  }
  if (data && typeof data === 'object' && 'error' in data) {
    throw new Error(String((data as AdminUsersFunctionError).error))
  }
  return data
}

/**
 * Creates an account through the admin-users Edge Function.
 * `programId` is admin-only and pairs with the manager/faculty roles —
 * the Edge Function verifies the id against the programs table and
 * clears it for admins, so the form can send what it picked as-is.
 */
export async function adminCreateUser(
  email: string,
  password: string,
  fullName: string,
  role: UserRole,
  programId?: string | null,
): Promise<AdminCreateUserResult> {
  const data = (await invokeAdminUsers({
    action: 'create',
    email,
    password,
    fullName,
    role,
    ...(programId ? { programId } : {}),
  })) as AdminCreateUserResult
  return data
}

export async function adminDeleteUser(userId: string): Promise<void> {
  await invokeAdminUsers({ action: 'delete', userId })
}

/** Emails an existing user a fresh one-time sign-in link (re-invite).
 *  Admins may re-invite anyone but themselves; managers only faculty.
 *  `inviteSent` is false when neither Resend nor the built-in mailer
 *  accepted the send — the UI then points the admin at Resend invite again or
 *  the Supabase dashboard's password editor (Authentication → Users). */
export async function adminResendInvite(userId: string): Promise<{
  ok?: boolean
  email?: string
  inviteSent?: boolean
}> {
  return (await invokeAdminUsers({
    action: 'resend',
    userId,
  })) as { ok?: boolean; email?: string; inviteSent?: boolean }
}

// ---------- Resources (curriculum records) ----------

export async function fetchResources(): Promise<Resource[]> {
  const { data, error } = await supabase
    .from('resources')
    .select('*, created_by ( full_name )')
    .order('created_at', { ascending: false })
  if (error) throw error
  return data
}

export async function createResource(
    code: string,
    description: string | null,
    units: number | null,
    userId: string,
    syStart: number | null = null
  ): Promise<Resource> {
    const { data, error } = await supabase
    .from('resources')
      .insert({ title: code, code, description, units, sy_start: syStart, created_by: userId })
      .select()
      .single()
    if (error) throw error
    return data
  }

export async function updateResource(
  id: string,
  updates: Partial<Pick<Resource, 'title' | 'code' | 'description' | 'units' | 'status' | 'sy_start' | 'start_implementation_ay' | 'cmo_series'>>
): Promise<Resource> {
  const { data, error } = await supabase
    .from('resources')
    .update(updates)
    .eq('id', id)
    .select()
    .single()
  if (error) throw error
  return data
}

export async function deleteResource(id: string): Promise<void> {
  const { error } = await supabase.from('resources').delete().eq('id', id)
  if (error) throw error
}

// ---------- CQI curriculum domain ----------

// PROGRAMS

export async function fetchPrograms(): Promise<Program[]> {
  const { data, error } = await supabase
    .from('programs')
    .select('*')
    .order('name', { ascending: true })
  if (error) throw error
  return data
}

export async function createProgram(payload: Partial<Program>): Promise<Program> {
  const { data, error } = await supabase
    .from('programs')
    .insert(payload)
    .select()
    .single()
  if (error) throw error
  return data
}

export async function updateProgram(id: string, updates: Partial<Program>): Promise<Program> {
  const { data, error } = await supabase
    .from('programs')
    .update(updates)
    .eq('id', id)
    .select()
    .single()
  if (error) throw error
  return data
}

export async function deleteProgram(id: string): Promise<void> {
  const { error } = await supabase.from('programs').delete().eq('id', id)
  if (error) throw error
}

// COURSES

export async function fetchCourses(): Promise<Course[]> {
  // No explicit column list on purpose: the select is '*' plus relation joins,
  // so an optional column a database predates simply comes back absent rather
  // than making the whole query fail.
  const { data, error } = await supabase
.from('courses')
      .select('*, program_id ( id, code, name ), curriculum_id ( id, code ), instructor_id ( id, full_name, email ), course_instructors ( id, faculty_id ( id, full_name, email ) )')
      .order('code', { ascending: true })
  if (error) throw error
  return data
}

/** A CQI recommendation, for the Overall Report's monitoring panel. */
export interface CqiAction {
  id: string
  code: string
  recommendation: string
  responsible: string
  status: 'pending' | 'in_progress' | 'completed'
  target_date: string | null
  program_id: string | null
  created_at: string
  updated_at: string
}

/** A status a recommendation moves through. */
export type CqiStatus = CqiAction['status']

/** The CQI panel's data: the actions fetched, and whether the table exists. */
export interface CqiResult {
  rows: CqiAction[]
  /** PostgREST answers a table it does not know with PGRST205. */
  missing: boolean
}

const MISSING_TABLE_CODES = new Set(['PGRST205', '42P01'])

/**
 * The CQI actions, latest first.
 *
 * A rejection is no longer swallowed into an empty list: cqi_actions is a
 * migration that may not have been applied to a given database, and a panel
 * that can tell "the table is not here" apart from "nothing has been
 * recorded" can ask for the setup SQL where a plain empty list would lie.
 * A genuinely empty table still reads as no rows, the true state it is.
 */
export async function fetchCqiActions(limit = 5): Promise<CqiResult> {
  try {
    const { data, error } = await supabase
      .from('cqi_actions')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(limit)
    if (error) return { rows: [], missing: MISSING_TABLE_CODES.has(error.code) }
    return { rows: (data ?? []) as CqiAction[], missing: false }
  } catch {
    return { rows: [], missing: false }
  }
}

/**
 * Record a recommendation. RLS lets any authenticated user write, and the
 * one database constraint that matters -- code is unique -- surfaces raw;
 * the form translates it into "take the next code".
 */
export async function createCqiAction(payload: {
  code: string
  recommendation: string
  responsible: string
  status: CqiStatus
  target_date: string | null
  program_id: string | null
}): Promise<CqiAction> {
  const { data, error } = await supabase
    .from('cqi_actions')
    .insert(payload)
    .select('*')
    .single()
  if (error) throw new Error(error.message)
  return data as CqiAction
}

/**
 * Move a recommendation along its pipeline. updated_at is written here: the
 * column has a default but no trigger, so a change that did not stamp it
 * would leave the row claiming it was never touched.
 */
export async function updateCqiActionStatus(
  id: string,
  status: CqiStatus,
): Promise<CqiAction> {
  const { data, error } = await supabase
    .from('cqi_actions')
    .update({ status, updated_at: new Date().toISOString() })
    .eq('id', id)
    .select('*')
    .single()
  if (error) throw new Error(error.message)
  return data as CqiAction
}

export async function assignCourseInstructor(courseId: string, instructorId: string | null): Promise<Course> {
  // Assign (or unassign with null) the faculty user teaching a course.
  // RLS: managers and admins can update courses; the instructor profile
  // join resolves only where profiles RLS allows (own row, or all rows
  // for manager/admin). Sets the denormalized primary instructor.
  return updateCourse(courseId, { instructor_id: instructorId })
}

/** Add a faculty member as an instructor of a subject (co-teaching) —
 *  one junction row; re-adding the same pair is a no-op. RLS lets
 *  managers and admins write the junction. */
export async function addCourseInstructor(courseId: string, facultyId: string): Promise<void> {
  const { error } = await supabase
    .from('course_instructors')
    .insert({ course_id: courseId, faculty_id: facultyId })
  if (error) {
    if ((error as { code?: string }).code === '23505') return // already an instructor
    throw error
  }
}

/** Remove a faculty member from a subject's instructors. */
export async function removeCourseInstructor(courseId: string, facultyId: string): Promise<void> {
  const { error } = await supabase
    .from('course_instructors')
    .delete()
    .eq('course_id', courseId)
    .eq('faculty_id', facultyId)
  if (error) throw error
}

/** Faculty edit of the subject's catalog DESCRIPTION (030): the SECURITY
 *  DEFINER helper verifies the assignment server-side and updates only
 *  the description column. */
export async function updateAssignedCourseDescription(courseId: string, description: string): Promise<void> {
  const { error } = await supabase.rpc('update_assigned_course_description', {
    p_course_id: courseId,
    p_description: description,
  })
  if (error) throw error
}

/**
 * Hand many subjects to one faculty member in a single UPDATE (`id in (...)`),
 * returning the updated rows so the caller can name each in the audit trail.
 * The manager's multi-pick builds its whole term load as one press — one
 * round trip instead of one per subject.
 */
export async function assignCourseInstructorsBulk(courseIds: string[], instructorId: string | null): Promise<Course[]> {
  if (courseIds.length === 0) return []
  const { data, error } = await supabase
    .from('courses')
    .update({ instructor_id: instructorId })
    .in('id', courseIds)
    .select()
  if (error) throw error
  return (data ?? []) as Course[]
}

export async function createCourse(payload: Partial<Course>): Promise<Course> {
  const { data, error } = await supabase
    .from('courses')
    .insert(payload)
    .select()
    .single()
  if (error) throw error
  return data
}

export async function updateCourse(id: string, updates: Partial<Course>): Promise<Course> {
  const { data, error } = await supabase
    .from('courses')
    .update(updates)
    .eq('id', id)
    .select()
    .single()
  if (error) throw error
  return data
}

/**
 * Whether the courses table already carries the term columns. The statements
 * ship in supabase-schema.sql, but a live database older than them lacks the
 * columns, and the summary should show a setup note rather than controls
 * that can only fail on save.
 *
 * A missing column is exactly what this probes for; any other error --
 * network, auth -- is not a schema question, so it answers true and lets a
 * real save surface the real problem.
 */
export async function courseTermColumnsExist(): Promise<boolean> {
  const { error } = await supabase.from('courses').select('year_level').limit(1)
  if (!error) return true
  const code = (error as { code?: string }).code
  if (code === '42703' || /does not exist/i.test(error.message)) return false
  return true
}

export async function deleteCourse(id: string): Promise<void> {
  const { error } = await supabase.from('courses').delete().eq('id', id)
  if (error) throw error
}

// CURRICULUM UPLOADS (041): the checklist PDF the manager imported,
// stored privately in Supabase Storage with a record for the list.
export interface CurriculumUpload {
  id: string
  file_name: string
  file_path: string
  program_id: string
  curriculum_id: string | null
  uploaded_by: string | { id: string; full_name: string | null; email: string } | null
  created_at: string
}

export async function fetchCurriculumUploads(programId: string): Promise<CurriculumUpload[]> {
  const { data, error } = await supabase
    .from('curriculum_uploads')
    .select('*, uploaded_by ( id, full_name, email )')
    .eq('program_id', programId)
    .order('created_at', { ascending: false })
  if (error) throw error
  return data ?? []
}

export async function uploadCurriculumFile(
  file: File,
  programId: string,
  curriculumId: string,
): Promise<void> {
  const { data: auth, error: authError } = await supabase.auth.getUser()
  if (authError) throw authError
  const userId = auth.user?.id
  if (!userId) throw new Error('You are not signed in.')
  const safeName = file.name.replace(/[^\w.\-]+/g, '_')
  const filePath = `${userId}/${programId}/${Date.now()}-${safeName}`
  const { error: storageError } = await supabase.storage
    .from('curriculum-files')
    .upload(filePath, file, { upsert: false })
  if (storageError) throw storageError
  const { error } = await supabase.from('curriculum_uploads').insert({
    file_name: file.name,
    file_path: filePath,
    program_id: programId,
    curriculum_id: curriculumId || null,
    uploaded_by: userId,
  })
  if (error) {
    // No orphan object if the record could not be written.
    await supabase.storage.from('curriculum-files').remove([filePath])
    throw error
  }
}

export async function deleteCurriculumUpload(upload: CurriculumUpload): Promise<void> {
  const { error } = await supabase.from('curriculum_uploads').delete().eq('id', upload.id)
  if (error) throw error
  const { error: storageError } = await supabase.storage.from('curriculum-files').remove([upload.file_path])
  if (storageError) throw storageError
}

// PROGRAM OUTCOMES (PO)

export async function fetchProgramOutcomes(programId: string | null = null): Promise<ProgramOutcome[]> {
  let query = supabase.from('program_outcomes').select('*')
  if (programId) query = query.eq('program_id', programId)
  query = query.order('code', { ascending: true })
  const { data, error } = await query
  if (error) throw error
  return data
}

export async function createProgramOutcome(payload: Partial<ProgramOutcome>): Promise<ProgramOutcome> {
  const { data, error } = await supabase
    .from('program_outcomes')
    .insert(payload)
    .select()
    .single()
  if (error) throw error
  return data
}

export async function updateProgramOutcome(id: string, updates: Partial<ProgramOutcome>): Promise<ProgramOutcome> {
  const { data, error } = await supabase
    .from('program_outcomes')
    .update(updates)
    .eq('id', id)
    .select()
    .single()
  if (error) throw error
  return data
}

export async function deleteProgramOutcome(id: string): Promise<void> {
  const { error } = await supabase.from('program_outcomes').delete().eq('id', id)
  if (error) throw error
}

// COURSE LEARNING OUTCOMES (CLO)

export async function fetchCourseLearningOutcomes(courseId: string | null = null): Promise<CourseLearningOutcome[]> {
  let query = supabase.from('course_learning_outcomes').select('*')
  if (courseId) query = query.eq('course_id', courseId)
  query = query.order('code', { ascending: true })
  const { data, error } = await query
  if (error) throw error
  return data
}

export async function createCourseLearningOutcome(payload: Partial<CourseLearningOutcome>): Promise<CourseLearningOutcome> {
  const { data, error } = await supabase
    .from('course_learning_outcomes')
    .insert(payload)
    .select()
    .single()
  if (error) throw error
  return data
}

export async function updateCourseLearningOutcome(id: string, updates: Partial<CourseLearningOutcome>): Promise<CourseLearningOutcome> {
  const { data, error } = await supabase
    .from('course_learning_outcomes')
    .update(updates)
    .eq('id', id)
    .select()
    .single()
  if (error) throw error
  return data
}

export async function deleteCourseLearningOutcome(id: string): Promise<void> {
  const { error } = await supabase.from('course_learning_outcomes').delete().eq('id', id)
  if (error) throw error
}

// CLO/PO MATRIX

export async function fetchCloPoMatrix(courseId: string | null = null): Promise<CloPoMappingEntry[]> {
  let query = supabase
    .from('clo_po_matrix')
    .select('id, level, clo_id ( id, code, course_id ), po_id ( id, code, program_id )')
  if (courseId) query = query.eq('clo_id.course_id', courseId)
  const { data, error } = await query
  if (error) throw error
  return data as unknown as CloPoMappingEntry[]
}

export async function upsertCloPoMapping(cloId: string, poId: string, level: number): Promise<CloPoMappingEntry> {
  const { data, error } = await supabase
    .from('clo_po_matrix')
    .upsert({ clo_id: cloId, po_id: poId, level }, { onConflict: 'clo_id,po_id' })
    .select()
    .single()
  if (error) throw error
  return data
}

export async function deleteCloPoMapping(cloId: string, poId: string): Promise<void> {
  const { error } = await supabase
    .from('clo_po_matrix')
    .delete()
    .eq('clo_id', cloId)
    .eq('po_id', poId)
  if (error) throw error
}

export interface StrategicGoal {
  id: string
  code: string
  title: string | null
  description: string | null
  status: string
  created_at: string
  updated_at: string
}

export async function fetchStrategicGoals(): Promise<StrategicGoal[]> {
  const { data, error } = await supabase
    .from('strategic_goals')
    .select('*')
    .order('code', { ascending: true })
  if (error) throw error
  return data
}

export async function createStrategicGoal(payload: Partial<StrategicGoal>): Promise<StrategicGoal> {
  const { data, error } = await supabase
    .from('strategic_goals')
    .insert(payload)
    .select()
    .single()
  if (error) throw error
  return data
}

export async function updateStrategicGoal(id: string, updates: Partial<StrategicGoal>): Promise<StrategicGoal> {
  const { data, error } = await supabase
    .from('strategic_goals')
    .update(updates)
    .eq('id', id)
    .select()
    .single()
  if (error) throw error
  return data
}

export async function deleteStrategicGoal(id: string): Promise<void> {
  const { error } = await supabase.from('strategic_goals').delete().eq('id', id)
  if (error) throw error
}

// ---------- Program Educational Objectives ----------

export interface ProgramEducationalObjective {
  id: string
  code: string
  title: string
  description: string | null
  status: string
  created_at: string
  updated_at: string
}

export async function fetchProgramEducationalObjectives(): Promise<ProgramEducationalObjective[]> {
  const { data, error } = await supabase
    .from('program_educational_objectives')
    .select('*')
    .order('code', { ascending: true })
  if (error) throw error
  return data
}

export async function createProgramEducationalObjective(payload: Partial<ProgramEducationalObjective>): Promise<ProgramEducationalObjective> {
  const { data, error } = await supabase
    .from('program_educational_objectives')
    .insert(payload)
    .select()
    .single()
  if (error) throw error
  return data
}

export async function updateProgramEducationalObjective(id: string, updates: Partial<ProgramEducationalObjective>): Promise<ProgramEducationalObjective> {
  const { data, error } = await supabase
    .from('program_educational_objectives')
    .update(updates)
    .eq('id', id)
    .select()
    .single()
  if (error) throw error
  return data
}

export async function deleteProgramEducationalObjective(id: string): Promise<void> {
  const { error } = await supabase.from('program_educational_objectives').delete().eq('id', id)
  if (error) throw error
}

export interface ProgramOutcomeStandalone {
  id: string
  /** The program a manager-authored outcome belongs to (037). */
  program_id?: string | null
  code: string
  title: string
  description: string | null
  cmo_id: string | null
  cmo_text: string | null
  peo_id: string | null
  peo_text: string | null
  sg_id: string | null
  sg_text: string | null
  source: string
  status: string
  created_at: string
  updated_at: string
}

export async function fetchProgramOutcomesStandalone(
  source?: 'admin' | 'manager',
  programId?: string | null,
): Promise<ProgramOutcomeStandalone[]> {
  let query = supabase
    .from('admin_program_outcomes')
    .select('*')
  if (source) query = query.eq('source', source)
  if (programId) query = query.eq('program_id', programId)
  query = query.order('code', { ascending: true })
  const { data, error } = await query
  if (error) throw error
  return data
}

export async function createProgramOutcomeStandalone(payload: Partial<ProgramOutcomeStandalone>): Promise<ProgramOutcomeStandalone> {
  const { data, error } = await supabase
    .from('admin_program_outcomes')
    .insert(payload)
    .select()
    .single()
  if (error) throw error
  return data
}

export async function updateProgramOutcomeStandalone(id: string, updates: Partial<ProgramOutcomeStandalone>): Promise<ProgramOutcomeStandalone> {
  const { data, error } = await supabase
    .from('admin_program_outcomes')
    .update(updates)
    .eq('id', id)
    .select()
    .single()
  if (error) throw error
  return data
}

export async function deleteProgramOutcomeStandalone(id: string): Promise<void> {
  const { error } = await supabase.from('admin_program_outcomes').delete().eq('id', id)
  if (error) throw error
}

// ---------- Course Learning Outcomes (standalone) ----------

export interface CourseLearningOutcomeStandalone {
  id: string
  /**
   * The faculty member who created the row. Optional because the column is
   * a migration (009-private-clos.sql) a database may predate, and rows
   * from before it are unowned. RLS scopes faculty reads to their own
   * owner_id; managers and admins see every row.
   */
  owner_id?: string | null
  code: string
  course: string
  title: string
  description: string | null
  status: string
  created_at: string
  updated_at: string
}

export async function fetchCourseLearningOutcomesStandalone(): Promise<CourseLearningOutcomeStandalone[]> {
  const { data, error } = await supabase
    .from('admin_course_learning_outcomes')
    .select('*')
    .order('code', { ascending: true })
  if (error) throw error
  return data
}

/**
 * The Generate Map's read of the outcome pool (migration 019): a SECURITY
 * DEFINER function returns every row to the signed-in curriculum roles, so
 * the Visualization shows each role the same connected tree. Deliberately
 * separate from the table fetch above, whose owner-scoped RLS keeps the
 * CLO page, dashboard figures and reports per-faculty. Rows are ordered by
 * code inside the function, like the table fetch; callers filter actives.
 */
export async function fetchCourseLearningOutcomePoolForMap(): Promise<CourseLearningOutcomeStandalone[]> {
  const { data, error } = await supabase.rpc('map_outcome_pool')
  if (error) throw error
  return data ?? []
}

export async function createCourseLearningOutcomeStandalone(payload: Partial<CourseLearningOutcomeStandalone>): Promise<CourseLearningOutcomeStandalone> {
  // Ownership is stamped here, not left to the caller: every creator owns
  // what they make, so the RLS policies can scope faculty visibility to
  // their own rows ("a new user can't see another user's outcomes").
  // The form payload never carries owner_id, so the spread cannot override it.
  let ownerId: string | null = null
  try {
    const { data: userData } = await supabase.auth.getUser()
    ownerId = userData.user?.id ?? null
  } catch {
    // An unowned insert is rejected by RLS with a readable permission
    // error — better than a raw auth-service failure message here.
  }
  const { data, error } = await supabase
    .from('admin_course_learning_outcomes')
    .insert({ ...payload, owner_id: ownerId })
    .select()
    .single()
  if (error) throw error
  return data
}

export async function updateCourseLearningOutcomeStandalone(id: string, updates: Partial<CourseLearningOutcomeStandalone>): Promise<CourseLearningOutcomeStandalone> {
  const { data, error } = await supabase
    .from('admin_course_learning_outcomes')
    .update(updates)
    .eq('id', id)
    .select()
    .single()
  if (error) throw error
  return data
}

export async function deleteCourseLearningOutcomeStandalone(id: string): Promise<void> {
  const { error } = await supabase.from('admin_course_learning_outcomes').delete().eq('id', id)
  if (error) throw error
}

// ---------- CHED Memorandum Orders ----------

export interface ChedMemoOrder {
  id: string
  code: string
  title: string
  description: string | null
  status: string
  created_at: string
  updated_at: string
}

export async function fetchChedMemoOrders(): Promise<ChedMemoOrder[]> {
  const { data, error } = await supabase
    .from('ched_memorandum_orders')
    .select('*')
    .order('code', { ascending: true })
  if (error) throw error
  return data
}

export async function createChedMemoOrder(payload: Partial<ChedMemoOrder>): Promise<ChedMemoOrder> {
  const { data, error } = await supabase
    .from('ched_memorandum_orders')
    .insert(payload)
    .select()
    .single()
  if (error) throw error
  return data
}

export async function updateChedMemoOrder(id: string, updates: Partial<ChedMemoOrder>): Promise<ChedMemoOrder> {
  const { data, error } = await supabase
    .from('ched_memorandum_orders')
    .update(updates)
    .eq('id', id)
    .select()
    .single()
  if (error) throw error
  return data
}

export async function deleteChedMemoOrder(id: string): Promise<void> {
  const { error } = await supabase.from('ched_memorandum_orders').delete().eq('id', id)
  if (error) throw error
}

// ---------- PO feedback (shared pick/reject log for suggestion curation) ----------

export type PoVerdict = 'picked' | 'rejected'

export interface PoFeedback {
  id: string
  draft_sig: string
  po_code: string
  verdict: PoVerdict
  created_at: string
}

export async function recordPoFeedback(
  draftSig: string,
  poCode: string,
  verdict: PoVerdict
): Promise<void> {
  const { error } = await supabase
    .from('po_feedback')
    .insert({ draft_sig: draftSig, po_code: poCode, verdict })
  if (error) console.warn('PO feedback not recorded:', error.message)
}

export async function fetchPoFeedback(): Promise<PoFeedback[]> {
  const { data, error } = await supabase
    .from('po_feedback')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(200)
  if (error) throw error
  return data
}

// ---------- Activity logs (server-stamped via log_activity RPC) ----------

/**
 * Server-side filters for the activity log.
 *
 * These used to be applied in the browser over a fixed 100-row page, which
 * meant the filters could only ever narrow what was already in memory — a
 * record whose entry sat at position 101 was invisible no matter what you typed.
 * Pushing them into the query is what makes the log usable for oversight.
 */
export interface ActivityLogFilters {
  /** Exact actor. The log is global, so this is how you isolate one person. */
  userEmail?: string
  /** Restrict to these actors (a manager's program faculty). */
  userEmails?: string[]
  /** Exact action string, e.g. 'course.viewed'. */
  action?: string
  /**
   * Free text, matched server-side against the actor and the action only.
   *
   * PostgREST's `or()` takes a comma-separated grammar, so the term has to be
   * stripped of the characters that would end the condition early — an
   * unescaped comma in the box would otherwise turn one search into two
   * unrelated ones. The record's `details.label` is NOT searched here: it is
   * jsonb, and reaching into it costs a cast that fails loudly rather than
   * quietly. The page still matches labels over the rows it fetched.
   */
  search?: string
  /** Inclusive start, 'YYYY-MM-DD'. Interpreted in the browser's timezone. */
  from?: string
  /** Inclusive end, 'YYYY-MM-DD'. Covers the whole day, not just midnight. */
  to?: string
  limit?: number
}

/** Default page size once filtering is server-side. */
export const ACTIVITY_LOG_LIMIT = 500

/**
 * 'YYYY-MM-DD' to an ISO instant, in local time.
 *
 * `new Date('2026-10-14')` alone parses as UTC midnight, which in a timezone
 * behind UTC lands the "From" boundary on the following day and silently drops
 * that day's entries. Pinning the time component makes the boundary local,
 * matching what the date input shows the user.
 */
function localDayBoundary(date: string, endOfDay: boolean): string {
  const d = new Date(`${date}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}`)
  return isNaN(d.getTime()) ? '' : d.toISOString()
}

/**
 * Applies the filter set to a query. Shared so the log and the rollup cannot
 * drift on what "filtered by these dates" means.
 */
interface ActivityQuery {
  eq(column: string, value: string): ActivityQuery
  in(column: string, values: string[]): ActivityQuery
  or(condition: string): ActivityQuery
  gte(column: string, value: string): ActivityQuery
  lte(column: string, value: string): ActivityQuery
}

interface ActivityQueryResult {
  data: ActivityLogEntry[] | null
  error: { message: string } | null
}

function applyActivityFilters(
  query: ActivityQuery,
  filters: ActivityLogFilters,
): ActivityQuery {
  let q = query
  if (filters.userEmail) q = q.eq('user_email', filters.userEmail)
  // A manager narrows the log to the faculty of their program by email.
  if (filters.userEmails) q = q.in('user_email', filters.userEmails)
  if (filters.action) q = q.eq('action', filters.action)
  if (filters.search) {
    // Strip the characters PostgREST's or() grammar treats as structure, so a
    // pasted email or a label with a comma cannot rewrite the query.
    const term = filters.search.replace(/[,()%*'"\s]+/g, ' ').trim()
    if (term) {
      q = q.or(`user_email.ilike.%${term}%,action.ilike.%${term}%`)
    }
  }
  if (filters.from) {
    const iso = localDayBoundary(filters.from, false)
    if (iso) q = q.gte('created_at', iso)
  }
  if (filters.to) {
    const iso = localDayBoundary(filters.to, true)
    if (iso) q = q.lte('created_at', iso)
  }
  return q
}

/**
 * Audit entries, newest first.
 *
 * With no filters this returns the latest page for the dashboards. Callers that
 * pass filters get a query narrowed by the database, so a search for one user
 * or one week reaches entries the old fixed 100-row page could not.
 */
export async function fetchActivityLogs(
  filters: ActivityLogFilters = {},
): Promise<ActivityLogEntry[]> {
  const composed = applyActivityFilters(
    // The Postgrest builder's inferred type is enormous and is re-evaluated on
    // every chain step, which TypeScript gives up on (TS2589). Going through
    // `unknown` short-circuits that inference entirely: the filter helpers only
    // ever need eq/or/gte/lte, and awaiting only needs the result shape.
    supabase
      .from('activity_logs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(filters.limit ?? ACTIVITY_LOG_LIMIT) as unknown as ActivityQuery,
    filters,
  )
  const { data, error } = await (composed as unknown as Promise<ActivityQueryResult>)
  if (error) throw error
  return data ?? []
}

/** One actor's activity, summarised. */
export interface ActivityRollupRow {
  user_email: string
  total: number
  /** Failed sign-in attempts by this actor — the number worth flagging. */
  failedLogins: number
  successfulLogins: number
  /** Most recent entry's timestamp, ISO. */
  lastSeen: string
  /** Entry counts keyed by the action prefix: 'course', 'auth', 'peo', … */
  byCategory: Record<string, number>
}


/**
 * The distinct actors present in the log, for the user filter's dropdown.
 *
 * Read separately from the table so the options do not shrink as the other
 * filters narrow the rows on screen — a filter that can only ever offer the
 * values currently visible cannot be widened.
 */
export async function fetchActivityActors(): Promise<string[]> {
  const { data, error } = await supabase
    .from('activity_logs')
    .select('user_email')
    .order('created_at', { ascending: false })
    .limit(ACTIVITY_LOG_LIMIT)
  if (error) throw error
  const set = new Set<string>()
  for (const row of data ?? []) if (row.user_email) set.add(row.user_email)
  return [...set].sort((a, b) => a.localeCompare(b))
}

export async function recordLoginEvent(
  email: string,
  success: boolean,
  reason: string | null = null
): Promise<void> {
  const { error } = await supabase.rpc('record_login_event', {
    p_email: email,
    p_success: success,
    p_reason: reason,
  })
  if (error) console.warn('Login event not recorded:', error.message)
}

// Audit entries are written by the SECURITY DEFINER log_activity() function,
// which stamps the caller's real email from their JWT. The client supplies
// only the action and a details blob — never the actor — so entries can't be
// forged. `details` is optional; the RPC's second parameter defaults to NULL,
// so older single-argument calls keep working.
export async function addActivityLog(action: string, details?: ActivityDetails): Promise<void> {
  const { error } = await supabase.rpc('log_activity', {
    p_action: action,
    p_details: details ?? null,
  })
  if (error) console.warn('Audit log insert failed:', error.message)
}

// ---------- Table of Specification ----------
//
// The hour weighting is deliberately absent from these tables. It is
// derived on read from topic hours and the sheet total (tosMath), so
// editing either input moves every weight for free and nothing can go
// stale in storage.

export interface TosExamRow {
  id: string
  user_id: string
  code: string
  title: string
  exam_type: string
  /** Stored and kept in sync with semester + school_year. */
  term: string
  semester: string | null
  school_year: string | null
  coverage: string | null
  prepared_by: string | null
  total_hours: number
  status: string
  created_at: string
  updated_at: string
}

export interface TosSheetRow {
  id: string
  exam_id: string
  kind: 'items' | 'points'
  label: string
  total: number
  note: string | null
  position: number
}

export interface TosTopicRow {
  id: string
  sheet_id: string
  position: number
  title: string
  slo: string | null
  hours: number
  bloom: Partial<Record<BloomLevel, number>>
  created_at: string
  updated_at: string
}

/**
 * The caller's blueprints, in the order they were filed — oldest first.
 *
 * The panel below the editor reads as a record of what was built, so a new
 * card appends at its bottom instead of jumping over the others, and a
 * blueprint's place does not shift every time it is edited. RLS already
 * restricts this to rows the caller owns, so no user filter is needed here
 * and adding one would only risk disagreeing with the policy.
 *
 * `status` defaults to 'active' because that is what every caller wants: an
 * archived blueprint is out of the way, not deleted. Pass 'all' for the
 * Archive tab, which is the only way archived rows are reachable at all.
 */
export async function fetchTosExams(
  status: 'active' | 'archived' | 'all' = 'active',
): Promise<TosExamRow[]> {
  let query = supabase.from('tos_exams').select('*')
  if (status !== 'all') query = query.eq('status', status)
  const { data, error } = await query.order('created_at', { ascending: true })
  if (error) throw error
  return data as TosExamRow[]
}

/**
 * The owner is taken from the caller rather than trusted from the payload:
 * user_id is the value the RLS policy checks, so a caller that guessed or
 * omitted it would either be denied (a NULL policy result reads as a
 * violation) or claim someone else's row. Taking it as a separate argument
 * keeps it out of the object the caller spreads.
 */
export async function createTosExam(
  payload: Partial<TosExamRow>,
  userId: string,
): Promise<TosExamRow> {
  const { data, error } = await supabase
    .from('tos_exams')
    .insert({ ...payload, user_id: userId })
    .select()
    .single()
  if (error) throw error
  return data as TosExamRow
}

/**
 * One blueprint by id. RLS scopes the read to its owner like every other
 * query here.
 *
 * Exists because the row a card is rendered from is the saved-blueprints
 * panel's last snapshot, which can lag the newest autosave. The card editor
 * and the page's editor both reload the row through this, so the form is
 * always built from what the database actually holds rather than from a
 * snapshot the next refresh has not arrived to correct.
 */
export async function fetchTosExam(id: string): Promise<TosExamRow> {
  const { data, error } = await supabase.from('tos_exams').select('*').eq('id', id).single()
  if (error) throw error
  return data as TosExamRow
}

export async function updateTosExam(
  id: string,
  updates: Partial<TosExamRow>,
): Promise<TosExamRow> {
  const { data, error } = await supabase
    .from('tos_exams')
    .update(updates)
    .eq('id', id)
    .select()
    .single()
  if (error) throw error
  return data as TosExamRow
}

export async function deleteTosExam(id: string): Promise<void> {
  const { error } = await supabase.from('tos_exams').delete().eq('id', id)
  if (error) throw error
}

export async function fetchTosSheets(examId: string): Promise<TosSheetRow[]> {
  const { data, error } = await supabase
    .from('tos_sheets')
    .select('*')
    .eq('exam_id', examId)
    .order('position', { ascending: true })
  if (error) throw error
  return data as TosSheetRow[]
}

/**
 * Every sheet belonging to any of the given exams, keyed by exam id.
 *
 * The library panel needs each blueprint's papers to title it the way the
 * document does. One query for all of them, rather than one per card, which is
 * the difference between a single round trip and one per row as the list grows.
 *
 * Returns an empty map for an empty id list — `.in()` with no values is a
 * syntax error server-side, and the common case on a fresh account is zero.
 */
export async function fetchTosSheetsByExam(
  examIds: string[],
): Promise<Record<string, TosSheetRow[]>> {
  const byExam: Record<string, TosSheetRow[]> = {}
  if (examIds.length === 0) return byExam
  const { data, error } = await supabase
    .from('tos_sheets')
    .select('*')
    .in('exam_id', examIds)
    .order('position', { ascending: true })
  if (error) throw error
  for (const row of (data ?? []) as TosSheetRow[]) {
    ;(byExam[row.exam_id] ??= []).push(row)
  }
  return byExam
}

export async function createTosSheet(
  payload: Partial<TosSheetRow>,
): Promise<TosSheetRow> {
  const { data, error } = await supabase
    .from('tos_sheets')
    .insert(payload)
    .select()
    .single()
  if (error) throw error
  return data as TosSheetRow
}

export async function updateTosSheet(
  id: string,
  updates: Partial<TosSheetRow>,
): Promise<TosSheetRow> {
  const { data, error } = await supabase
    .from('tos_sheets')
    .update(updates)
    .eq('id', id)
    .select()
    .single()
  if (error) throw error
  return data as TosSheetRow
}

export async function fetchTosTopics(sheetId: string): Promise<TosTopicRow[]> {
  const { data, error } = await supabase
    .from('tos_topics')
    .select('*')
    .eq('sheet_id', sheetId)
    .order('position', { ascending: true })
  if (error) throw error
  return data as TosTopicRow[]
}

/**
 * Replace a sheet's topics wholesale, in one round trip.
 *
 * Position is part of the unique key, so reordering in place would
 * collide on intermediate states. Deleting the missing ids and
 * upserting the survivors sidesteps that: the set is replaced rather
 * than transformed.
 *
 * This is the only topic writer the page needs -- a per-row upsert and
 * delete were written first and then superseded once it became clear that
 * the grid always has the whole set in hand.
 */
export async function replaceTosTopics(
  sheetId: string,
  topics: { id?: string; title: string; slo: string; hours: number; bloom: Partial<Record<BloomLevel, number>> }[],
): Promise<void> {
  const keep = topics.filter((t) => t.id).map((t) => t.id as string)
  const { data: existing } = await supabase
    .from('tos_topics')
    .select('id')
    .eq('sheet_id', sheetId)
  const stale = (existing ?? [])
    .map((r) => r.id as string)
    .filter((id) => !keep.includes(id))

  if (stale.length > 0) {
    const { error } = await supabase.from('tos_topics').delete().in('id', stale)
    if (error) throw error
  }

  if (topics.length > 0) {
    const { error } = await supabase.from('tos_topics').upsert(
      topics.map((t, i) => ({
        ...(t.id ? { id: t.id } : {}),
        sheet_id: sheetId,
        position: i + 1,
        title: t.title,
        slo: t.slo,
        hours: t.hours,
        bloom: t.bloom,
      })),
    )
    if (error) throw error
  }
}

// ---------- GRASPS performance tasks ----------
//
// The Create GRASPS page's saved performance tasks: one row per document,
// carrying the six GRASPS components as plain text. Private to their owner,
// like TOS blueprints — migration 025 scopes every read and write to the
// caller, so these functions never filter by user themselves and the page
// never shows a colleague's task.

/** One analytic-rubric criterion row: the criterion, its point value, and
 *  the four performance-level descriptors (grasps_tasks.rubric, 034). */
export interface GraspsRubricRow {
  criteria: string
  /** A number, or text such as a range ("18-20") — the heading sums it
 *  only while every scored row is numeric. */
  points: number | string | null
  excellent: string
  proficient: string
  developing: string
  beginning: string
}

export interface GraspsTaskRow {
  id: string
  user_id: string
  code: string
  title: string
  task_type: string
  /** Stored and kept in sync with semester + school_year on every write. */
  term: string
  semester: string | null
  school_year: string | null
  goal: string | null
  role: string | null
  audience: string | null
  situation: string | null
  product: string | null
  standards: string | null
  /** The analytic rubric (034); absent on rows saved before it. */
  rubric?: GraspsRubricRow[] | null
  /** The bullet library choice (035); NULL reads as the default disc. */
  bullet_style?: string | null
  /** The editable Scoring Interpretation rows (040). */
  scoring_interpretation?: Array<{ range: string; level: string }> | null
  status: 'active' | 'archived'
  created_at: string
  updated_at: string
}

/**
 * The caller's tasks, oldest first, scoped by status the same way
 * fetchTosExams is: 'active' for the page's default view, 'archived' for the
 * Archive tab's count, 'all' when the panel needs both in one read.
 */
export async function fetchGraspsTasks(
  status: 'active' | 'archived' | 'all' = 'active',
): Promise<GraspsTaskRow[]> {
  let query = supabase.from('grasps_tasks').select('*')
  if (status !== 'all') query = query.eq('status', status)
  const { data, error } = await query.order('created_at', { ascending: true })
  if (error) throw error
  return data as GraspsTaskRow[]
}

/** One task by id, scoped to its owner by RLS like every query here. */
export async function fetchGraspsTask(id: string): Promise<GraspsTaskRow> {
  const { data, error } = await supabase.from('grasps_tasks').select('*').eq('id', id).single()
  if (error) throw error
  return data as GraspsTaskRow
}

/**
 * The owner is taken from the caller rather than trusted from the payload —
 * the same contract createTosExam keeps, so a caller cannot claim another
 * user's row by guessing the user_id column.
 */
export async function createGraspsTask(
  payload: Partial<GraspsTaskRow>,
  userId: string,
): Promise<GraspsTaskRow> {
  const { data, error } = await supabase
    .from('grasps_tasks')
    .insert({ ...payload, user_id: userId })
    .select()
    .single()
  if (error) throw error
  return data as GraspsTaskRow
}

export async function updateGraspsTask(
  id: string,
  updates: Partial<GraspsTaskRow>,
): Promise<GraspsTaskRow> {
  const { data, error } = await supabase
    .from('grasps_tasks')
    .update(updates)
    .eq('id', id)
    .select()
    .single()
  if (error) throw error
  return data as GraspsTaskRow
}
