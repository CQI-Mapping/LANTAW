// Manager Curriculum Structure - the plan view from the reference design:
// courses grouped by year level and term, with per-term totals, program and
// academic-year filters, a search box, expand-all, and the evaluation line.
// Keeps its data read-only here; the existing management panel below edits
// curriculum records and the Course page creates subjects.
import { Fragment, useEffect, useMemo, useState } from 'react'
import Icon from '../../components/icons'
import CurriculumPdfImport from '../../components/CurriculumPdfImport'
import {
  fetchPrograms,
  fetchResources,
  fetchCourses,
  fetchCourseLearningOutcomesStandalone,
  fetchCurriculumUploads,
  deleteCurriculumUpload,
  deleteCourse,
  createCourse,
  createResource,
  updateCourse,
  updateResource,
  addActivityLog,
  type CurriculumUpload,
  type Course,
  type Program,
  type Resource,
} from '../../services/database'
import { visiblePrograms } from '../../utils/programScope'
import { philippineNow } from '../../utils/clock'
import { supabase } from '../../utils/supabaseClient'

interface Props {
  profile?: { role?: string | null; program_id?: string | null } | null
  onNavigate?: (page: string) => void
}

const relId = (v: string | { id: string } | null | undefined) =>
  v && typeof v === 'object' ? v.id : v || ''

const TERMS: Array<{ label: string; year: number; sem: number }> = [
  { label: 'First Year - First Semester', year: 1, sem: 1 },
  { label: 'Second Semester', year: 1, sem: 2 },
  { label: 'Second Year - First Semester', year: 2, sem: 1 },
  { label: 'Second Semester', year: 2, sem: 2 },
  { label: '3rd Year - 1st Semester', year: 3, sem: 1 },
  { label: '3rd Year - 2nd Semester', year: 3, sem: 2 },
  { label: '3rd Year Summer', year: 3, sem: 3 },
  { label: '4th Year - 1st Semester', year: 4, sem: 1 },
  { label: '4th Year - 2nd Semester', year: 4, sem: 2 },
]

const subjectOf = (code: string) => (code.match(/^[A-Za-z]+/) || [''])[0]
const sameProgramOf = (c: Course, programId: string) =>
  (typeof c.program_id === 'object' ? c.program_id?.id : c.program_id) === programId

const yearLabel = (y: number) =>
  ['', 'First Year', 'Second Year', 'Third Year', 'Fourth Year'][y] || `Year ${y}`
const semLabel = (s: number) =>
  s === 3 ? 'Midyear' : s === 2 ? 'Second Semester' : 'First Semester'
const termName = (y: number, s: number) => `${yearLabel(y)} — ${semLabel(s)}`
const ordinal = (n: number) => (n === 1 ? '1st' : n === 2 ? '2nd' : n === 3 ? '3rd' : `${n}th`)
const versionStartYear = (v: Resource) => {
  const ay = v.start_implementation_ay || (v.sy_start != null ? String(v.sy_start) : '')
  const year = ay ? Number(ay.slice(0, 4)) : NaN
  return Number.isNaN(year) ? null : year
}

/** A not-yet-saved subject. It lives only in component state until Save. */
interface DraftCourse {
  id: string
  program_id: string
  curriculum_id: string | null
  code: string
  title: string
  units: number
  credit_lecture: number
  credit_laboratory: number
  prerequisite: string
  year_level: number
  semester: number
  description: string
}

/** One row in the plan: a saved course, a staged addition, or a saved course
 *  marked for removal (kept in the table so the change can be undone). */
interface PlanRow {
  course: Course | DraftCourse
  change: 'added' | 'removed' | null
}

let draftSeq = 0
const nextDraftId = () => `draft-${Date.now()}-${++draftSeq}`

export default function CurriculumStructure({ profile, onNavigate }: Props) {
  const [programs, setPrograms] = useState<Program[]>([])
  const [resources, setResources] = useState<Resource[]>([])
  const [courses, setCourses] = useState<Course[]>([])
  // Active CLO records per subject code, shown on the version's subject cards.
  const [cloCounts, setCloCounts] = useState<Record<string, number>>({})
  const [programId, setProgramId] = useState('')
  const [yearStart, setYearStart] = useState('')
  // Academic Year follows the Active version until the manager explicitly
  // picks a year to inspect an older version.
  const [manualYearPick, setManualYearPick] = useState(false)
  // "View Plan" on a version shows its plan without changing which is Active.
  const [viewingVersionId, setViewingVersionId] = useState('')
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(true)
  const [importOpen, setImportOpen] = useState(false)
  const [notice, setNotice] = useState('')
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [uploads, setUploads] = useState<CurriculumUpload[]>([])
  const [deletingUpload, setDeletingUpload] = useState('')
  const [addingTerm, setAddingTerm] = useState<string | null>(null)
  const [newSubject, setNewSubject] = useState({ code: '', title: '', lec: '0', lab: '0', units: '0', prereq: '' })
  // Draft edits are held here until the manager presses Save changes.
  const [pendingAdds, setPendingAdds] = useState<DraftCourse[]>([])
  const [pendingRemoves, setPendingRemoves] = useState<Course[]>([])
  const [saving, setSaving] = useState(false)
  const [busyVersionId, setBusyVersionId] = useState('')
  const [versionAy, setVersionAy] = useState('')
  const [versionCmo, setVersionCmo] = useState('')
  const [savingVersion, setSavingVersion] = useState(false)
  const [versionQuery, setVersionQuery] = useState('')
  const [detailsVersionId, setDetailsVersionId] = useState('')
  // The version an upload writes into. Prepared when the dialog opens, since
  // a program may have no version yet — imported subjects need one to show up.
  const [importVersionId, setImportVersionId] = useState('')
  const [preparingImport, setPreparingImport] = useState(false)

  const myProgramId = profile?.program_id ?? null

  useEffect(() => {
    let cancelled = false
    Promise.allSettled([
      fetchPrograms(),
      fetchResources(),
      fetchCourses(),
      fetchCourseLearningOutcomesStandalone(),
    ]).then(([p, r, c, clo]) => {
      if (cancelled) return
      const scopedPrograms = p.status === 'fulfilled' ? visiblePrograms(p.value, profile) : []
      setPrograms(scopedPrograms)
      // Inactive versions stay listed so a manager can switch back to them;
      // only archived records leave the plan entirely.
      const activeResources =
        r.status === 'fulfilled'
          ? r.value.filter((x) => !x.status || x.status === 'active' || x.status === 'inactive')
          : []
      setResources(activeResources)
      setCourses(c.status === 'fulfilled' ? c.value : [])
      if (clo.status === 'fulfilled') {
        const counts: Record<string, number> = {}
        for (const row of clo.value) {
          if (row.status && row.status !== 'active') continue
          const code = (row.course || '').trim().toUpperCase()
          if (!code) continue
          counts[code] = (counts[code] || 0) + 1
        }
        setCloCounts(counts)
      }
      setProgramId((prev) =>
        prev && scopedPrograms.some((x) => x.id === prev)
          ? prev
          : myProgramId && scopedPrograms.some((x) => x.id === myProgramId)
            ? myProgramId
            : scopedPrograms[0]?.id ?? '',
      )
      setLoading(false)
    })
    return () => {
      cancelled = true
    }
  }, [profile, myProgramId])

  // Selections belong to the structure on screen; don't carry them over.
  useEffect(() => { setSelectedIds(new Set()) }, [programId, yearStart])

  useEffect(() => {
    if (!programId) { setUploads([]); return }
    let cancelled = false
    fetchCurriculumUploads(programId)
      .then((rows) => { if (!cancelled) setUploads(rows) })
      .catch(() => { if (!cancelled) setUploads([]) })
    return () => { cancelled = true }
  }, [programId])

  const handleDeleteUpload = async (upload: CurriculumUpload) => {
    if (!window.confirm(`Delete the uploaded file "${upload.file_name}"? The imported subjects stay in the plan.`))
      return
    setDeletingUpload(upload.id)
    try {
      await deleteCurriculumUpload(upload)
      setUploads((prev) => prev.filter((u) => u.id !== upload.id))
      setNotice(`Deleted ${upload.file_name}.`)
    } catch (e) {
      setNotice('Failed to delete the file: ' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setDeletingUpload('')
    }
  }

  const years = useMemo(() => {
    const set = new Set<number>()
    for (const r of resources) {
      if (r.sy_start != null) set.add(Number(r.sy_start))
    }
    return [...set].sort((a, b) => a - b)
  }, [resources])

  const programLabel = programs.find((p) => p.id === programId)
  const yearText = yearStart ? `${yearStart}-${Number(yearStart) + 1}` : ''
  const scopeLabel = [programLabel?.code || programLabel?.name, yearText].filter(Boolean).join(' · ')

  // A program can hold several curriculum versions. They are the records its
  // subjects carry — resources themselves have no program_id.
  const versions = useMemo(() => {
    const ids = new Set(
      courses
        .filter((c) => relId(c.program_id) === programId)
        .map((c) => relId(c.curriculum_id))
        .filter(Boolean),
    )
    const prefix = (programLabel?.code || '').toUpperCase()
    return resources.filter((r) => {
      if (ids.has(r.id)) return true
      // A freshly created version has no subjects yet, so recognise it by
      // the program code in its name until subjects get attached.
      const name = (r.code || r.title || '').toUpperCase()
      return prefix.length > 0 && name.startsWith(prefix)
    })
  }, [courses, resources, programId, programLabel?.code])

  const activeVersion = versions.find((v) => v.status === 'active') ?? null
  const viewingVersion = resources.find((r) => r.id === viewingVersionId) ?? null
  // With no Active version (and no View Plan override) there is no current plan.
  const noActivePlan = !activeVersion && !viewingVersionId

  // Switching the Active version (or program) makes that version's plan current.
  useEffect(() => {
    if (!activeVersion) return
    setManualYearPick(false)
    setViewingVersionId('')
    const startYear = versionStartYear(activeVersion)
    setYearStart(startYear == null ? '' : String(startYear))
  }, [programId, activeVersion?.id])

  const working = useMemo(() => {
    if (viewingVersionId) {
      return resources.find((r) => r.id === viewingVersionId) ?? null
    }
    if (!manualYearPick && activeVersion) return activeVersion
    return (
      resources.find((r) => {
        const pid = relId((r as Resource & { program_id?: string | null }).program_id)
        return (!pid || pid === programId) && String(r.sy_start ?? '') === yearStart
      }) ?? null
    )
  }, [resources, programId, yearStart, manualYearPick, activeVersion, viewingVersionId])

  const vq = versionQuery.trim().toLowerCase()
  const filteredVersions = versions.filter((v) =>
    !vq ||
    [v.code, v.title, v.start_implementation_ay, v.cmo_series].some((x) =>
      (x || '').toLowerCase().includes(vq),
    ),
  )
  const detailsVersion = versions.find((v) => v.id === detailsVersionId) ?? null
  const detailsSubjects = useMemo(() => {
    if (!detailsVersion) return []
    return courses
      .filter((c) => {
        if (relId(c.program_id) !== programId) return false
        if (relId(c.curriculum_id) !== detailsVersion.id) return false
        return !c.status || c.status === 'active'
      })
      .sort((a, b) =>
        Number(a.year_level) - Number(b.year_level) ||
        Number(a.semester) - Number(b.semester) ||
        String(a.code).localeCompare(String(b.code)),
      )
  }, [courses, detailsVersion, programId])
  const versionAyText = (v: Resource) =>
    v.start_implementation_ay ||
    (v.sy_start != null ? `${v.sy_start}–${v.sy_start + 1}` : '—')
  const versionOwner = (v: Resource) =>
    typeof v.created_by === 'object' && v.created_by?.full_name ? v.created_by.full_name : 'Unassigned'

  // Each program / academic-year combination is its own curriculum structure.
  // Drafts from other structures stay staged but are saved independently.
  const inScope = (x: {
    program_id: string | { id: string } | null
    curriculum_id?: string | { id: string } | null
  }) =>
    (!programId || relId(x.program_id) === programId) &&
    (!working || relId(x.curriculum_id) === working.id)
  const visibleAdds = pendingAdds.filter(inScope)
  const visibleRemoves = pendingRemoves.filter(inScope)
  const stagedHere = visibleAdds.length + visibleRemoves.length
  const stagedElsewhere = pendingAdds.length + pendingRemoves.length - stagedHere

  const q = query.trim().toLowerCase()
  const scopedRows = useMemo<PlanRow[]>(() => {
    const rows: PlanRow[] = [
      ...courses.map((c): PlanRow => ({
        course: c,
        change: pendingRemoves.some((r) => r.id === c.id) ? 'removed' : null,
      })),
      // A draft only shows in the program / curriculum it was staged for.
      ...visibleAdds.map((d): PlanRow => ({ course: d, change: 'added' })),
    ]
    return rows.filter(({ course: c }) => {
      if (noActivePlan) return false
      if (!inScope(c)) return false
      if ('status' in c && c.status && c.status !== 'active') return false
      if (!q) return true
      return [c.code, c.title, 'description' in c ? c.description : null].some((v) =>
        (v || '').toLowerCase().includes(q),
      )
    })
  }, [courses, pendingAdds, pendingRemoves, programId, working, q, noActivePlan])

  const groups = useMemo(() => {
    const list = TERMS.map((term) => ({
      ...term,
      label: term.year === 1 && term.sem === 1 ? `${yearLabel(term.year)} - ${semLabel(term.sem)}` : term.label,
      rows: scopedRows
        .filter((r) => Number(r.course.year_level) === term.year && Number(r.course.semester) === term.sem)
        .sort((a, b) => String(a.course.code).localeCompare(String(b.course.code))),
    }))
    // Empty terms stay visible so a new structure has somewhere to add.
    return list
  }, [scopedRows])

  const allCollapsed = collapsed.size > 0 && collapsed.size === groups.length
  const toggleAll = () =>
    setCollapsed(allCollapsed ? new Set() : new Set(groups.map((g) => g.label + g.year)))
  const toggle = (key: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })

  const toggleSelected = (id: string) =>
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const toggleTerm = (rows: PlanRow[]) => {
    // Rows already staged for removal cannot be selected again.
    const selectable = rows.filter((r) => r.change !== 'removed').map((r) => r.course.id)
    setSelectedIds((prev) => {
      const next = new Set(prev)
      const allSelected = selectable.length > 0 && selectable.every((id) => next.has(id))
      for (const id of selectable) {
        if (allSelected) next.delete(id)
        else next.add(id)
      }
      return next
    })
  }

  // Adds and removals are staged in component state; nothing reaches the
  // database until Save changes. Clicking a staged row's ✕ again undoes it.
  const stageRemove = (course: Course | DraftCourse) => {
    if (course.id.startsWith('draft-')) {
      setPendingAdds((prev) => prev.filter((d) => d.id !== course.id))
      setSelectedIds((prev) => {
        const next = new Set(prev)
        next.delete(course.id)
        return next
      })
      setNotice(`${course.code} was removed from the draft additions.`)
      return
    }
    const saved = course as Course
    const alreadyStaged = pendingRemoves.some((r) => r.id === saved.id)
    setPendingRemoves((prev) =>
      alreadyStaged ? prev.filter((r) => r.id !== saved.id) : [...prev, saved],
    )
    setNotice(
      alreadyStaged
        ? `Removal of ${saved.code} undone.`
        : `${saved.code} staged for removal. Click Save changes to apply.`,
    )
  }

  const stageRemoveSelected = () => {
    const drafts = pendingAdds.filter((d) => selectedIds.has(d.id))
    const saved = courses.filter(
      (c) => selectedIds.has(c.id) && !pendingRemoves.some((r) => r.id === c.id),
    )
    if (drafts.length === 0 && saved.length === 0) return
    setPendingAdds((prev) => prev.filter((d) => !selectedIds.has(d.id)))
    setPendingRemoves((prev) => [...prev, ...saved])
    setSelectedIds(new Set())
    const count = drafts.length + saved.length
    setNotice(`Staged ${count} change${count === 1 ? '' : 's'}. Click Save changes to apply.`)
  }

  const handleAddSubject = (term: { year: number; sem: number; label: string }) => {
    const code = newSubject.code.trim().toUpperCase()
    const title = newSubject.title.trim()
    if (!code || !title) { setNotice('Code and descriptive title are required.'); return }
    if (
      courses.some((c) => sameProgramOf(c, programId) && c.code.toUpperCase() === code) ||
      pendingAdds.some((d) => d.program_id === programId && d.code.toUpperCase() === code)
    ) {
      setNotice(`${code} already exists in this program (or is already staged).`)
      return
    }
    setPendingAdds((prev) => [
      ...prev,
      {
        id: nextDraftId(),
        program_id: programId,
        curriculum_id: working?.id ?? null,
        code,
        title,
        units: Number(newSubject.units) || 0,
        credit_lecture: Number(newSubject.lec) || 0,
        credit_laboratory: Number(newSubject.lab) || 0,
        prerequisite: newSubject.prereq.trim() || 'None',
        year_level: term.year,
        semester: term.sem,
        description: '',
      },
    ])
    setNewSubject({ code: '', title: '', lec: '0', lab: '0', units: '0', prereq: '' })
    setAddingTerm(null)
    setNotice(`${code} staged for ${termName(term.year, term.sem)}. Click Save changes to apply.`)
  }

  const handleSave = async () => {
    if (stagedHere === 0) {
      // Still respond so the button is useful even on an unchanged plan.
      const latest = await fetchCourses().catch(() => null)
      if (latest) setCourses(latest)
      const where = scopeLabel ? ` for ${scopeLabel}` : ''
      setNotice(`No changes to save${where} — the curriculum structure is up to date.`)
      return
    }
    setSaving(true)
    const appliedAdds = new Set<string>()
    const appliedRemoves = new Set<string>()
    let created = 0
    let removed = 0
    for (const draft of visibleAdds) {
      try {
        await createCourse({
          program_id: draft.program_id,
          curriculum_id: draft.curriculum_id,
          code: draft.code,
          title: draft.title,
          units: draft.units,
          credit_lecture: draft.credit_lecture,
          credit_laboratory: draft.credit_laboratory,
          prerequisite: draft.prerequisite,
          year_level: draft.year_level,
          semester: draft.semester,
          description: draft.description,
        })
        created++
        appliedAdds.add(draft.id)
        try {
          await addActivityLog('course.created', {
            entity: 'course',
            label: `${draft.code} — ${draft.title} (${termName(draft.year_level, draft.semester)})`,
          })
        } catch {
          /* an audit failure must not re-stage an already-applied add */
        }
      } catch {
        /* keeps its place among the staged changes for a retry */
      }
    }
    for (const course of visibleRemoves) {
      try {
        await deleteCourse(course.id)
        removed++
        appliedRemoves.add(course.id)
        try {
          await addActivityLog('course.deleted', {
            entity: 'course',
            entity_id: course.id,
            label: `${course.code} — ${course.title}`,
          })
        } catch {
          /* an audit failure must not re-stage an already-applied removal */
        }
      } catch {
        /* keeps its place among the staged changes for a retry */
      }
    }
    // Re-read after writing so the tables always match the database, even
    // when only part of the batch succeeded. Only this structure's changes
    // are cleared — drafts for other programs / years stay staged.
    const latest = await fetchCourses().catch(() => null)
    if (latest) setCourses(latest)
    setPendingAdds((prev) => prev.filter((d) => !appliedAdds.has(d.id)))
    setPendingRemoves((prev) => prev.filter((c) => !appliedRemoves.has(c.id)))
    setSelectedIds(new Set())
    const failed = stagedHere - created - removed
    const where = scopeLabel ? ` for ${scopeLabel}` : ''
    setNotice(
      failed === 0
        ? `Saved${where}: ${created} subject${created === 1 ? '' : 's'} added, ${removed} removed.`
        : `Saved${where} ${created} added and ${removed} removed. ${failed} change${failed === 1 ? '' : 's'} failed and remain staged — try again.`,
    )
    setSaving(false)
  }

  const handleViewPlan = (v: Resource) => {
    setViewingVersionId(v.id)
    setManualYearPick(true)
    const startYear = versionStartYear(v)
    setYearStart(startYear == null ? '' : String(startYear))
    setNotice(`Viewing the plan for ${v.code || v.title}. The active version is unchanged.`)
  }

  const refreshVersions = async () => {
    const fresh = await fetchResources()
    const list = fresh.filter((x) => !x.status || x.status === 'active' || x.status === 'inactive')
    setResources(list)
    return list
  }

  // An upload needs a version to write into: the plan only shows subjects
  // attached to one. Prepare it before opening the dialog, creating and
  // activating a version when the program has none yet.
  const handleOpenImport = async () => {
    if (!programId) { setNotice('Select a program before uploading a curriculum.'); return }
    setPreparingImport(true)
    try {
      let target = activeVersion?.id ?? versions[0]?.id ?? ''
      if (!target && !supabase) throw new Error('Supabase is not configured.')
      if (!target) {
        const { data: auth, error: authError } = await supabase!.auth.getUser()
        if (authError) throw authError
        const userId = auth.user?.id
        if (!userId) throw new Error('You are not signed in.')
        const startYear = philippineNow(new Date()).getFullYear()
        const ay = `${startYear}-${startYear + 1}`
        const code = `${programLabel?.code || 'CURRICULUM'} ${ay}`
        const created = await createResource(code, programLabel?.name ?? null, null, userId, startYear)
        await updateResource(created.id, { status: 'active', start_implementation_ay: ay })
        target = created.id
        setYearStart(String(startYear))
        setManualYearPick(false)
        setViewingVersionId('')
        setNotice(`${code} created and set active — uploaded subjects will appear in this plan.`)
        await addActivityLog('curriculum.created', {
          entity: 'resource',
          entity_id: created.id,
          label: `${code} — created for curriculum PDF import`,
        }).catch(() => {})
      } else if (!activeVersion) {
        // Versions exist but none is active: activate the import target so
        // the imported subjects aren't hidden behind "no active plan".
        await updateResource(target, { status: 'active' })
        setViewingVersionId('')
        setNotice(
          `${resources.find((r) => r.id === target)?.code || 'Curriculum version'} set active for the import.`,
        )
      }
      // Subjects imported earlier with no version are invisible to the plan.
      // Adopt them into the target version before the new import runs.
      const all = await fetchCourses().catch(() => courses)
      let adopted = 0
      for (const c of all) {
        if (relId(c.program_id) === programId && !relId(c.curriculum_id)) {
          await updateCourse(c.id, { curriculum_id: target })
          adopted++
        }
      }
      if (adopted > 0) {
        setNotice((prev) =>
          `${prev} ${adopted} previously imported subject${adopted === 1 ? '' : 's'} added to the version.`,
        )
        setCourses(await fetchCourses().catch(() => all))
      }
      await refreshVersions()
      setImportVersionId(target)
      setImportOpen(true)
    } catch (e) {
      setNotice('Could not prepare the curriculum for import: ' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setPreparingImport(false)
    }
  }

  const startEditVersion = (v: Resource) => {
    setVersionAy(v.start_implementation_ay ?? (v.sy_start != null ? `${v.sy_start}-${v.sy_start + 1}` : ''))
    setVersionCmo(v.cmo_series ?? '')
  }

  const handleSaveVersion = async (v: Resource) => {
    setSavingVersion(true)
    try {
      await updateResource(v.id, {
        start_implementation_ay: versionAy.trim() || null,
        cmo_series: versionCmo.trim() || null,
      })
      await addActivityLog('curriculum.updated', {
        entity: 'resource',
        entity_id: v.id,
        label: `${v.code || v.title} — AY ${versionAy.trim() || '—'}, ${versionCmo.trim() || 'no CMO'}`,
      })
      const fresh = await fetchResources()
      setResources(fresh.filter((x) => !x.status || x.status === 'active' || x.status === 'inactive'))
      setNotice(`Details saved for ${v.code || v.title}.`)
    } catch (e) {
      setNotice('Failed to save version details: ' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setSavingVersion(false)
    }
  }

  const handleToggleVersion = async (version: Resource) => {
    const turningOff = version.status === 'active'
    setBusyVersionId(version.id)
    try {
      if (turningOff) {
        // A program may have no active version — the switch is a real toggle.
        await updateResource(version.id, { status: 'inactive' })
        await addActivityLog('curriculum.deactivated', {
          entity: 'resource',
          entity_id: version.id,
          label: `${version.code || version.title} — inactive for ${programLabel?.code || 'the program'}`,
        })
        setNotice(`${version.code || version.title} is now Inactive. No version is active for this program.`)
      } else {
        for (const v of versions) {
          const next = v.id === version.id ? 'active' : 'inactive'
          if ((v.status || 'active') !== next) await updateResource(v.id, { status: next })
        }
        await addActivityLog('curriculum.activated', {
          entity: 'resource',
          entity_id: version.id,
          label: `${version.code || version.title} — active for ${programLabel?.code || 'the program'}`,
        })
        const startYear = versionStartYear(version)
        if (startYear != null) setYearStart(String(startYear))
        setNotice(`${version.code || version.title} is now the active curriculum version.`)
      }
      const fresh = await fetchResources()
      setResources(fresh.filter((x) => !x.status || x.status === 'active' || x.status === 'inactive'))
    } catch (e) {
      setNotice('Failed to change the active version: ' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setBusyVersionId('')
    }
  }

  const handleDiscard = () => {
    const ids = new Set([...visibleAdds, ...visibleRemoves].map((x) => x.id))
    setPendingAdds((prev) => prev.filter((d) => !ids.has(d.id)))
    setPendingRemoves((prev) => prev.filter((c) => !ids.has(c.id)))
    setSelectedIds((prev) => {
      const next = new Set(prev)
      for (const id of ids) next.delete(id)
      return next
    })
    setAddingTerm(null)
    const where = scopeLabel ? ` for ${scopeLabel}` : ''
    setNotice(`${stagedHere} staged change${stagedHere === 1 ? '' : 's'}${where} discarded.`)
  }

  return (
    <div className="curriculum26">
      <nav className="curriculum26__crumb" aria-label="Breadcrumb">
        Curriculum Management <span>/</span>{' '}
        <strong>{programLabel?.code || programLabel?.name || 'Curriculum'}</strong>
      </nav>

      <div className="curriculum26__hero">
        <div>
          <span className="curriculum26__kicker">Program curriculum</span>
          <h2>{programLabel?.code || 'Program'} Curriculum Structure</h2>
          <p>View and maintain courses by year level and semester.</p>
        </div>
        <div className="curriculum26__hero-actions">
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => void handleOpenImport()} disabled={preparingImport}>
            <Icon name="doc" size={13} /> {preparingImport ? 'Preparing…' : 'Upload curriculum'}
          </button>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => window.print()}>
            <Icon name="print" size={13} /> Print curriculum
          </button>
          <button
            type="button"
            className="btn btn--primary btn--sm"
            onClick={() => void handleSave()}
            disabled={saving}
            title={scopeLabel ? `Save curriculum structure for ${scopeLabel}` : 'Save curriculum structure'}
          >
            <Icon name="check" size={13} /> {saving ? 'Saving…' : 'Save changes'}
          </button>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => onNavigate?.('course')}>
            <Icon name="plus" size={13} /> Add course
          </button>
        </div>
      </div>

      {notice && <p className="curriculum26__notice" role="status">{notice}</p>}
      {versions.length > 0 && !activeVersion && (
        <p className="curriculum26__notice curriculum26__notice--warn">
          No active curriculum version. Set one active in Curriculum Versions to make it the current plan.
        </p>
      )}
      {viewingVersion && viewingVersion.id !== activeVersion?.id && (
        <p className="curriculum26__notice curriculum26__notice--view">
          Viewing {viewingVersion.code || viewingVersion.title} (Inactive) · Active version:{' '}
          {activeVersion?.code || activeVersion?.title || 'none'}{' '}
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => setViewingVersionId('')}>
            Back to active plan
          </button>
        </p>
      )}

      <div className="curriculum26__filters">
        <label className="field">
          <span>Program</span>
          <select className="input input--sm" value={programId} onChange={(e) => setProgramId(e.target.value)}>
            {programs.length === 0 && <option value="">No programs available</option>}
            {programs.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name || p.code} ({p.code})
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Academic Year</span>
          <select className="input input--sm" value={yearStart}
            onChange={(e) => {
              setYearStart(e.target.value)
              setManualYearPick(true)
              setViewingVersionId('')
            }}>
            <option value="">All years</option>
            {years.map((y) => (
              <option key={y} value={String(y)}>
                {y}-{y + 1}
              </option>
            ))}
          </select>
        </label>
        <span className="curriculum26__status">
          <span className="curriculum26__dot" /> Working curriculum ·{' '}
          {working?.title || working?.code || yearText || 'all years'}
        </span>
        {stagedElsewhere > 0 && (
          <span className="curriculum26__other" title="Switch program or academic year to save these">
            {stagedElsewhere} staged in another structure
          </span>
        )}
      </div>

      <section className="curriculum26__versions no-print" aria-label="Curriculum versions">
        <div className="curriculum26__versions-top">
          <div>
            <h4>{programLabel?.code || 'Program'} Curriculum Versions</h4>
            <p>Only one version per program is active at a time in this prototype.</p>
          </div>
          <label className="program-search" aria-label="Search curriculum">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="7"/><path d="M20 20L15.5 15.5"/></svg>
            <input className="input input--sm" type="search" placeholder="Search curriculum..." value={versionQuery}
              onChange={(e) => setVersionQuery(e.target.value)} />
          </label>
        </div>

        {versions.length === 0 ? (
          <p className="curriculum26__versions-empty">No curriculum versions found for this program.</p>
        ) : (
          <table className="curriculum26__versions-table">
            <thead>
              <tr>
                <th>Curriculum</th>
                <th>Academic Year</th>
                <th>Coordinator</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredVersions.map((v) => {
                const active = v.status === 'active'
                return (
                  <tr key={v.id}>
                    <td>
                      <button type="button" className="curriculum26__version-name-btn"
                        onClick={() => { setDetailsVersionId(v.id); startEditVersion(v) }}>
                        {v.code || v.title}
                      </button>
                      <span className="curriculum26__version-sub">
                        {v.description || programLabel?.name || 'BS Information Technology'}
                      </span>
                    </td>
                    <td>{versionAyText(v)}</td>
                    <td>{versionOwner(v)}</td>
                    <td>
                      <span className={`curriculum26__version-pill${active ? ' is-active' : ''}`}>
                        <span className="curriculum26__version-dot" />{active ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    <td>
                      <div className="curriculum26__version-actions">
                        <label className="curriculum26__toggle-wrap">
                          <input
                            type="checkbox"
                            checked={active}
                            disabled={busyVersionId !== ''}
                            aria-label={`${active ? 'Turn off' : 'Turn on'} ${v.code || v.title}`}
                            title={active ? 'Turn off this version' : `Set ${v.code || v.title} active`}
                            onChange={() => void handleToggleVersion(v)}
                          />
                          <span className="curriculum26__switch" aria-hidden="true" />
                        </label>
                        <button type="button" className="btn btn--ghost btn--sm" onClick={() => handleViewPlan(v)}>
                          View Plan
                        </button>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
        {filteredVersions.length === 0 && versions.length > 0 && (
          <p className="curriculum26__versions-empty">No curriculum versions match your search.</p>
        )}
        <p className="curriculum26__versions-note">
          <strong>How the status works:</strong> Active means this curriculum is the current implementation for its program.
          Inactive versions remain available as historical records. Turn a switch on to make that version current (the others turn off), or turn it off to leave none active.
        </p>
      </section>

      {uploads.length > 0 && (
        <div className="curriculum26__uploads no-print">
          <h4>Uploaded curriculum files</h4>
          <ul>
            {uploads.map((u) => (
              <li key={u.id}>
                <Icon name="doc" size={13} />
                <span className="curriculum26__upload-name">{u.file_name}</span>
                <span className="curriculum26__upload-by">
                  {typeof u.uploaded_by === 'object' && u.uploaded_by
                    ? u.uploaded_by.full_name || u.uploaded_by.email
                    : '—'}
                </span>
                <span className="curriculum26__upload-date">
                  {new Date(u.created_at).toLocaleDateString()}
                </span>
                <button
                  type="button"
                  className="btn btn--ghost btn--sm"
                  disabled={deletingUpload === u.id}
                  onClick={() => void handleDeleteUpload(u)}
                >
                  {deletingUpload === u.id ? 'Deleting…' : 'Delete'}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="curriculum26__plan">
        <div className="curriculum26__plan-head">
          <div>
            <h3>Curriculum Plan</h3>
            <p>Course listing by year level and term</p>
          </div>
          <div className="curriculum26__plan-tools no-print">
            <input
              className="input input--sm"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search course code or description"
              aria-label="Search course code or description"
            />
            <button type="button" className="btn btn--ghost btn--sm" onClick={toggleAll}>
              {allCollapsed ? 'Expand all' : 'Collapse all'}
            </button>
            {selectedIds.size > 0 && (
              <>
                <span className="curriculum26__selected">{selectedIds.size} selected</span>
                <button type="button" className="btn btn--ghost btn--sm" onClick={() => setSelectedIds(new Set())}>
                  Clear
                </button>
                <button type="button" className="btn btn--danger btn--sm" onClick={stageRemoveSelected}>
                  Stage {selectedIds.size} removal{selectedIds.size === 1 ? '' : 's'}
                </button>
              </>
            )}
          </div>
        </div>

        {stagedHere > 0 && (
          <div className="curriculum26__draft no-print" role="status">
            <span className="curriculum26__draft-count">
              {stagedHere} unsaved change{stagedHere === 1 ? '' : 's'} ·{' '}
              {visibleAdds.length} added, {visibleRemoves.length} removed
              {stagedElsewhere > 0 && ` · ${stagedElsewhere} staged in other structures`}
            </span>
            <button type="button" className="btn btn--primary btn--sm" onClick={() => void handleSave()} disabled={saving}>
              {saving ? 'Saving…' : 'Save changes'}
            </button>
            <button type="button" className="btn btn--ghost btn--sm" onClick={handleDiscard} disabled={saving}>
              Discard
            </button>
          </div>
        )}

        {loading ? (
          <p className="curriculum26__empty">Loading curriculum…</p>
        ) : groups.length === 0 ? (
          <p className="curriculum26__empty">
            No courses found for this program and academic year.
          </p>
        ) : noActivePlan ? (
          <p className="curriculum26__empty">
            No active curriculum version — turn one on in Curriculum Versions to see its subjects.
          </p>
        ) : (
          <div className="curriculum26__grid">
            {[1, 2, 3, 4].map((year) => {
              const yearGroups = groups.filter((g) => g.year === year)
              if (yearGroups.length === 0) return null
              return (
                <Fragment key={year}>
                  <h4 className="curriculum26__year">
                    {year === 3
                      ? 'THIRD YEAR'
                      : year === 4
                        ? 'FOURTH YEAR'
                        : `${yearLabel(year).toUpperCase()}`}
                  </h4>
                  {yearGroups.map((g) => {
                    const key = g.label + g.year
                    const open = !collapsed.has(key)
                    // Totals preview the saved result: staged additions count,
                    // staged removals do not.
                    const effective = g.rows.filter((r) => r.change !== 'removed')
                    const totalLec = effective.reduce((s, r) => s + (Number(r.course.credit_lecture) || 0), 0)
                    const totalLab = effective.reduce((s, r) => s + (Number(r.course.credit_laboratory) || 0), 0)
                    const totalUnits = effective.reduce((s, r) => s + (Number(r.course.units) || 0), 0)
                    return (
                      <section key={key} className="curriculum26__term">
                        <button
                          type="button"
                          className={`curriculum26__term-head${year >= 3 ? ' curriculum26__term-head--green' : ''}`}
                          onClick={() => toggle(key)}
                        >
                          <span>{g.label}</span>
                          <span className="curriculum26__term-count">
                            {effective.length} course{effective.length === 1 ? '' : 's'}
                          </span>
                          <span
                            className="curriculum26__add no-print"
                            role="button"
                            tabIndex={0}
                            onClick={(e) => { e.stopPropagation(); setAddingTerm(addingTerm === key ? null : key) }}
                            onKeyDown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); setAddingTerm(addingTerm === key ? null : key) } }}
                          >
                            + Add subject
                          </span>
                        </button>
                        {open && (
                          <table className="curriculum26__table">
                            <thead>
                              <tr>
                                <th>
                                  <input
                                    type="checkbox"
                                    checked={effective.length > 0 && effective.every((r) => selectedIds.has(r.course.id))}
                                    onChange={() => toggleTerm(g.rows)}
                                    aria-label={`Select all subjects in ${g.label}`}
                                  />
                                </th>
                                <th>FG</th>
                                <th>SUBJ</th>
                                <th>Code</th>
                                <th>Descriptive Title</th>
                                <th>Lec</th>
                                <th>Lab</th>
                                <th>Units</th>
                                <th>Pre-Req</th>
                                <th />
                              </tr>
                            </thead>
                            <tbody>
                              {g.rows.map((row) => {
                                const c = row.course
                                const isAdded = row.change === 'added'
                                const isRemoved = row.change === 'removed'
                                const action = isRemoved
                                  ? `Undo removal of ${c.code}`
                                  : isAdded
                                    ? `Cancel adding ${c.code}`
                                    : `Stage ${c.code} for removal`
                                return (
                                  <tr
                                    key={c.id}
                                    className={
                                      isRemoved
                                        ? 'curriculum26__row--removed'
                                        : isAdded
                                          ? 'curriculum26__row--added'
                                          : undefined
                                    }
                                  >
                                    <td className="curriculum26__check-cell">
                                      <input
                                        type="checkbox"
                                        disabled={isRemoved}
                                        checked={selectedIds.has(c.id)}
                                        onChange={() => toggleSelected(c.id)}
                                        aria-label={`Select ${c.code} for removal`}
                                      />
                                    </td>
                                    <td />
                                    <td>{subjectOf(c.code)}</td>
                                    <td className="curriculum26__code">
                                      {c.code}
                                      {isAdded && <span className="curriculum26__badge">new</span>}
                                      {isRemoved && <span className="curriculum26__badge curriculum26__badge--remove">remove</span>}
                                    </td>
                                    <td>{c.title}</td>
                                    <td>{c.credit_lecture}</td>
                                    <td>{c.credit_laboratory}</td>
                                    <td>{c.units}</td>
                                    <td>{c.prerequisite || 'None'}</td>
                                    <td className="curriculum26__remove-cell">
                                      <button
                                        type="button"
                                        className="curriculum26__remove"
                                        title={action}
                                        aria-label={action}
                                        disabled={saving}
                                        onClick={() => stageRemove(c)}
                                      >
                                        {isRemoved ? '↺' : '✕'}
                                      </button>
                                    </td>
                                  </tr>
                                )
                              })}
                              {addingTerm === key && (
                                <tr className="curriculum26__newrow">
                                  <td colSpan={10}>
                                    <div className="curriculum26__newfields">
                                      <input className="input input--sm" value={newSubject.code} placeholder="CODE" aria-label="New subject code"
                                        onChange={(e) => setNewSubject((s) => ({ ...s, code: e.target.value.toUpperCase() }))} />
                                      <input className="input input--sm curriculum26__newtitle" value={newSubject.title} placeholder="Descriptive title" aria-label="New subject title"
                                        onChange={(e) => setNewSubject((s) => ({ ...s, title: e.target.value }))} />
                                      <input className="input input--sm" type="number" value={newSubject.lec} placeholder="Lec" aria-label="New subject lecture credits"
                                        onChange={(e) => setNewSubject((s) => ({ ...s, lec: e.target.value }))} />
                                      <input className="input input--sm" type="number" value={newSubject.lab} placeholder="Lab" aria-label="New subject laboratory credits"
                                        onChange={(e) => setNewSubject((s) => ({ ...s, lab: e.target.value }))} />
                                      <input className="input input--sm" type="number" value={newSubject.units} placeholder="Units" aria-label="New subject units"
                                        onChange={(e) => setNewSubject((s) => ({ ...s, units: e.target.value }))} />
                                      <input className="input input--sm" value={newSubject.prereq} placeholder="Pre-Req" aria-label="New subject prerequisite"
                                        onChange={(e) => setNewSubject((s) => ({ ...s, prereq: e.target.value }))} />
                                      <button type="button" className="btn btn--primary btn--sm"
                                        onClick={() => handleAddSubject(g)}>
                                        Stage add
                                      </button>
                                      <button type="button" className="btn btn--ghost btn--sm" onClick={() => setAddingTerm(null)}>Cancel</button>
                                    </div>
                                  </td>
                                </tr>
                              )}
                              <tr className="curriculum26__total">
                                <td colSpan={5}>TOTAL</td>
                                <td>{totalLec}</td>
                                <td>{totalLab}</td>
                                <td>{totalUnits}</td>
                                <td colSpan={2} />
                              </tr>
                            </tbody>
                          </table>
                        )}
                      </section>
                    )
                  })}
                </Fragment>
              )
            })}
          </div>
        )}

      </div>
      {importOpen && programId && (
        <CurriculumPdfImport
          programId={programId}
          programCode={programLabel?.code ?? undefined}
          curriculumId={importVersionId}
          curriculumLabel={
            resources.find((r) => r.id === importVersionId)?.code ||
            activeVersion?.code ||
            activeVersion?.title ||
            working?.title ||
            working?.code ||
            undefined
          }
          courses={courses}
          onClose={() => setImportOpen(false)}
          onImported={(created, skipped) => {
            setImportOpen(false)
            setNotice(
              `Imported ${created} subject${created === 1 ? '' : 's'}` +
                (skipped ? `, skipped ${skipped} already on file.` : '.'),
            )
            fetchCourses()
              .then(setCourses)
              .catch(() => {})
            fetchCurriculumUploads(programId)
              .then(setUploads)
              .catch(() => {})
          }}
        />
      )}

      {detailsVersion && (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Curriculum version details">
          <div className="modal curriculum26__version-modal" style={{ maxWidth: 520 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
              <div>
                <h2 style={{ fontFamily: "'Manrope', sans-serif", fontSize: 19, margin: '0 0 4px' }}>
                  {detailsVersion.code || detailsVersion.title}
                </h2>
                <p style={{ margin: 0, fontSize: 12, color: 'var(--text-muted)' }}>
                  {detailsVersion.description || programLabel?.name || 'BS Information Technology'}
                </p>
              </div>
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => setDetailsVersionId('')} aria-label="Close">
                ✕
              </button>
            </div>
            <dl className="curriculum26__details-list">
              <div><dt>Academic Year</dt><dd>{versionAyText(detailsVersion)}</dd></div>
              <div><dt>Owner / Coordinator</dt><dd>{versionOwner(detailsVersion)}</dd></div>
              <div>
                <dt>Status</dt>
                <dd>{detailsVersion.status === 'active' ? 'Active' : 'Inactive'}</dd>
              </div>
            </dl>
            <div className="curriculum26__version-subjects">
              <h5>Subjects in this version</h5>
              {detailsSubjects.length === 0 ? (
                <p className="curriculum26__versions-empty">No subjects saved for this version yet.</p>
              ) : (
                <ul>
                  {detailsSubjects.map((c) => {
                    const count = cloCounts[(c.code || '').trim().toUpperCase()] || 0
                    return (
                      <li key={c.id} className="curriculum26__subject-card">
                        <span className="curriculum26__subject-code">{c.code}</span>
                        <div className="curriculum26__subject-main">
                          <strong>{c.title}</strong>
                          <span>
                            {ordinal(Number(c.year_level))} Year - {ordinal(Number(c.semester))} Sem
                          </span>
                        </div>
                        <span className="curriculum26__subject-clo">
                          {count} CLO record{count === 1 ? '' : 's'}
                        </span>
                        <span className="curriculum26__version-pill is-active">Active</span>
                        <button
                          type="button"
                          className="curriculum26__subject-open"
                          aria-label={`Open ${c.code}`}
                          title={`Open ${c.code}`}
                          onClick={() => { setDetailsVersionId(''); onNavigate?.('course') }}
                        >
                          ›
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
            <div className="curriculum26__details-fields">
              <label className="field">
                <span>Start Implementation AY</span>
                <input className="input input--sm" value={versionAy} placeholder="2020-2021"
                  onChange={(e) => setVersionAy(e.target.value)} />
              </label>
              <label className="field">
                <span>CMO series</span>
                <input className="input input--sm" value={versionCmo} placeholder="CMO 25 series of 2015"
                  onChange={(e) => setVersionCmo(e.target.value)} />
              </label>
            </div>
            <div className="curriculum26__details-actions">
              <button type="button" className="btn btn--primary btn--sm" disabled={savingVersion}
                onClick={() => void handleSaveVersion(detailsVersion)}>
                {savingVersion ? 'Saving…' : 'Save details'}
              </button>
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => setDetailsVersionId('')}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
