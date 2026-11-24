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
  fetchCurriculumUploads,
  deleteCurriculumUpload,
  deleteCourse,
  createCourse,
  createResource,
  updateResource,
  addActivityLog,
  type CurriculumUpload,
  type Course,
  type Program,
  type Resource,
} from '../../services/database'
import { visiblePrograms } from '../../utils/programScope'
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
  const [programId, setProgramId] = useState('')
  const [yearStart, setYearStart] = useState('')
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
  const [editingVersionId, setEditingVersionId] = useState('')
  const [versionAy, setVersionAy] = useState('')
  const [versionCmo, setVersionCmo] = useState('')
  const [savingVersion, setSavingVersion] = useState(false)
  const [showNewVersion, setShowNewVersion] = useState(false)
  const [newVersionCode, setNewVersionCode] = useState('')
  const [newVersionAy, setNewVersionAy] = useState('')
  const [newVersionCmo, setNewVersionCmo] = useState('')
  const [newVersionActive, setNewVersionActive] = useState(false)
  const [creatingVersion, setCreatingVersion] = useState(false)

  const myProgramId = profile?.program_id ?? null

  useEffect(() => {
    let cancelled = false
    Promise.allSettled([fetchPrograms(), fetchResources(), fetchCourses()]).then(([p, r, c]) => {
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

  const working = useMemo(
    () =>
      resources.find((r) => {
        const pid = relId((r as Resource & { program_id?: string | null }).program_id)
        return (!pid || pid === programId) && String(r.sy_start ?? '') === yearStart
      }) ?? null,
    [resources, programId, yearStart],
  )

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
      if (!inScope(c)) return false
      if ('status' in c && c.status && c.status !== 'active') return false
      if (!q) return true
      return [c.code, c.title, 'description' in c ? c.description : null].some((v) =>
        (v || '').toLowerCase().includes(q),
      )
    })
  }, [courses, pendingAdds, pendingRemoves, programId, working, q])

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

  const handleCreateVersion = async () => {
    const code = newVersionCode.trim()
    if (!code) { setNotice('Curriculum name is required.'); return }
    if (resources.some((r) => (r.code || '').toUpperCase() === code.toUpperCase())) {
      setNotice(`${code} already exists.`)
      return
    }
    setCreatingVersion(true)
    try {
      const { data: auth } = await supabase!.auth.getUser()
      const userId = auth.user?.id
      if (!userId) throw new Error('You are not signed in.')
      const ay = newVersionAy.trim()
      const syStart = ay ? Number(ay.slice(0, 4)) || null : null
      const created = await createResource(code, null, null, userId, syStart)
      await updateResource(created.id, {
        start_implementation_ay: ay || null,
        cmo_series: newVersionCmo.trim() || null,
        status: newVersionActive ? 'active' : 'inactive',
      })
      if (newVersionActive) {
        for (const v of versions) {
          if (v.id !== created.id && (v.status || 'active') !== 'inactive') {
            await updateResource(v.id, { status: 'inactive' })
          }
        }
        if (syStart != null) setYearStart(String(syStart))
      }
      await addActivityLog('curriculum.created', {
        entity: 'resource',
        entity_id: created.id,
        label: `${code}${newVersionActive ? ' — set active' : ''}`,
      })
      const fresh = await fetchResources()
      setResources(fresh.filter((x) => !x.status || x.status === 'active' || x.status === 'inactive'))
      setNewVersionCode('')
      setNewVersionAy('')
      setNewVersionCmo('')
      setNewVersionActive(false)
      setShowNewVersion(false)
      setNotice(`${code} added${newVersionActive ? ' and set as the active version.' : '.'}`)
    } catch (e) {
      setNotice('Failed to add the curriculum version: ' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setCreatingVersion(false)
    }
  }

  const startEditVersion = (v: Resource) => {
    setEditingVersionId(v.id)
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
      setEditingVersionId('')
      setNotice(`Details saved for ${v.code || v.title}.`)
    } catch (e) {
      setNotice('Failed to save version details: ' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setSavingVersion(false)
    }
  }

  const handleSetActive = async (version: Resource) => {
    setBusyVersionId(version.id)
    try {
      for (const v of versions) {
        const next = v.id === version.id ? 'active' : 'inactive'
        if ((v.status || 'active') !== next) await updateResource(v.id, { status: next })
      }
      await addActivityLog('curriculum.activated', {
        entity: 'resource',
        entity_id: version.id,
        label: `${version.code || version.title} — active for ${programLabel?.code || 'the program'}`,
      })
      const fresh = await fetchResources()
      setResources(fresh.filter((x) => !x.status || x.status === 'active' || x.status === 'inactive'))
      if (version.sy_start != null) setYearStart(String(version.sy_start))
      setNotice(`${version.code || version.title} is now the active curriculum version.`)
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
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => setImportOpen(true)}>
            <Icon name="doc" size={13} /> Upload curriculum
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
          <select className="input input--sm" value={yearStart} onChange={(e) => setYearStart(e.target.value)}>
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
        <div className="curriculum26__versions-head">
          <h4>Curriculum versions</h4>
          <span>One active version per program · old versions stay for reference</span>
          <button type="button" className="btn btn--ghost btn--sm curriculum26__versions-add"
            onClick={() => setShowNewVersion((v) => !v)}>
            {showNewVersion ? 'Close' : '+ Add version'}
          </button>
        </div>
        {versions.length === 0 ? (
          <p className="curriculum26__versions-empty">
            No curriculum versions yet for this program. Upload a curriculum to add one.
          </p>
        ) : (
          <ul>
            {versions.map((v) => {
              const active = v.status === 'active'
              return (
                <li key={v.id}>
                  <span className={`curriculum26__version-dot${active ? ' is-active' : ''}`} />
                  <div className="curriculum26__version-info">
                    <span className="curriculum26__version-name">{v.code || v.title}</span>
                    {(v.start_implementation_ay || v.cmo_series) && (
                      <span className="curriculum26__version-meta">
                        {v.start_implementation_ay && `Start Implementation AY ${v.start_implementation_ay}`}
                        {v.start_implementation_ay && v.cmo_series && ' · '}
                        {v.cmo_series}
                      </span>
                    )}
                    {editingVersionId === v.id && (
                      <div className="curriculum26__version-edit">
                        <input className="input input--sm" value={versionAy} placeholder="AY 2020-2021" aria-label="Start implementation AY"
                          onChange={(e) => setVersionAy(e.target.value)} />
                        <input className="input input--sm" value={versionCmo} placeholder="CMO 25 series of 2015" aria-label="CMO series"
                          onChange={(e) => setVersionCmo(e.target.value)} />
                        <button type="button" className="btn btn--primary btn--sm" disabled={savingVersion}
                          onClick={() => void handleSaveVersion(v)}>
                          {savingVersion ? 'Saving…' : 'Save'}
                        </button>
                        <button type="button" className="btn btn--ghost btn--sm" onClick={() => setEditingVersionId('')}>
                          Cancel
                        </button>
                      </div>
                    )}
                  </div>
                  <span className={`curriculum26__version-status${active ? ' is-active' : ''}`}>
                    {active ? 'Active' : 'Inactive'}
                  </span>
                  <button type="button" className="btn btn--ghost btn--sm" onClick={() => startEditVersion(v)}>
                    Edit
                  </button>
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    disabled={active || busyVersionId !== ''}
                    onClick={() => void handleSetActive(v)}
                  >
                    {active ? 'Current' : busyVersionId === v.id ? 'Setting…' : 'Set active'}
                  </button>
                </li>
              )
            })}
          </ul>
        )}

        {showNewVersion && (
          <div className="curriculum26__newversion">
            <div className="curriculum26__newversion-grid">
              <label className="field">
                <span>Curriculum name</span>
                <input className="input input--sm" value={newVersionCode}
                  placeholder={`${programLabel?.code || 'BSIT'} 2026`}
                  onChange={(e) => setNewVersionCode(e.target.value)} />
              </label>
              <label className="field">
                <span>Start Implementation AY</span>
                <input className="input input--sm" value={newVersionAy} placeholder="2020-2021"
                  onChange={(e) => setNewVersionAy(e.target.value)} />
              </label>
              <label className="field">
                <span>CMO series</span>
                <input className="input input--sm" value={newVersionCmo} placeholder="CMO 25 series of 2015"
                  onChange={(e) => setNewVersionCmo(e.target.value)} />
              </label>
              <label className="curriculum26__newtoggle">
                <input type="checkbox" checked={newVersionActive}
                  onChange={(e) => setNewVersionActive(e.target.checked)} />
                <span className="curriculum26__switch" aria-hidden="true" />
                Set as Active
              </label>
            </div>
            <div className="curriculum26__newversion-actions">
              <button type="button" className="btn btn--primary btn--sm" disabled={creatingVersion}
                onClick={() => void handleCreateVersion()}>
                {creatingVersion ? 'Adding…' : 'Add version'}
              </button>
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => setShowNewVersion(false)}>
                Cancel
              </button>
            </div>
          </div>
        )}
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
          curriculumId={working?.id ?? ''}
          curriculumLabel={working?.title || working?.code || undefined}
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
    </div>
  )
}
