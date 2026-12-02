// Curriculum PDF import: pick a curriculum checklist PDF, read it in the
// browser (pdf.js), then confirm what was found before writing anything.
// Codes already in that program/term are skipped and counted; on success the
// dialog closes and the plan view refreshes with the new subjects.

import { useMemo, useState } from 'react'
import { parseCurriculumPdf, parseCurriculumCmoSeries, type ParsedCurriculumSubject } from '../utils/curriculumPdf'
import { createCourse, addActivityLog, uploadCurriculumFile } from '../services/database'
import type { Course } from '../services/database'

interface CurriculumPdfImportProps {
  programId: string
  programCode?: string
  curriculumId: string
  curriculumLabel?: string
  /** The page's loaded courses — codes already in this program are skipped. */
  courses: Course[]
  onClose: () => void
  onImported: (created: number, skipped: number, cmo: string | null) => void
}

export default function CurriculumPdfImport({
  programId,
  programCode,
  curriculumId,
  curriculumLabel,
  courses,
  onClose,
  onImported,
}: CurriculumPdfImportProps) {
  const [parsing, setParsing] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<{ created: number; skipped: number } | null>(null)
  // Parsed rows wait here until the manager confirms the target and sample.
  const [preview, setPreview] = useState<{ rows: ParsedCurriculumSubject[]; file: File; cmo: string | null } | null>(null)

  // The same code can legitimately appear in two terms of one program —
  // the checklist uses IT44 for both 4th year 1st sem and 4th year 2nd sem
  // (OJT). Key existing rows by code + year + semester, not code alone.
  const existingKeys = useMemo(
    () =>
      new Set(
        courses
          .filter((c) =>
            typeof c.program_id === 'object' ? c.program_id.id === programId : c.program_id === programId,
          )
          .map((c) => `${c.code.trim().toUpperCase()}|${c.year_level}|${c.semester}`),
      ),
    [courses, programId],
  )

  const importAll = async (parsed: ParsedCurriculumSubject[], file: File, cmo: string | null) => {
    setParsing(true)
    setError('')
    let created = 0
    let skipped = 0
    try {
      for (const row of parsed) {
        if (existingKeys.has(`${row.code.trim().toUpperCase()}|${row.year}|${row.semester}`)) {
          skipped++
          continue
        }
        await createCourse({
          program_id: programId,
          curriculum_id: curriculumId || null,
          code: row.code.toUpperCase(),
          title: row.title,
          units: row.units,
          // Credit columns cap at 3 in the schema; OJT carries 9 units but
          // can't be written as 9 lecture credits.
          credit_lecture: Math.min(row.units, 3),
          credit_laboratory: 0,
          prerequisite: row.prereq,
          year_level: row.year,
          semester: row.semester,
          description: '',
        })
        created++
      }
      await addActivityLog('course.imported', {
        entity: 'course',
        label: `Curriculum PDF import — ${created} subject${created === 1 ? '' : 's'} added to ${programCode || 'the program'}`,
      })
      // Keep the checklist on the server so the manager can delete it
      // later. A storage hiccup must not undo an already-finished import.
      try {
        await uploadCurriculumFile(file, programId, curriculumId)
      } catch {
        /* imported subjects stay; only the saved-file copy is missing */
      }
      setResult({ created, skipped })
      onImported(created, skipped, cmo)
      // Straight back to the Curriculum Structure with the tables refreshed.
      onClose()
    } catch (e) {
      setError('Import failed: ' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setParsing(false)
    }
  }

  const handleFile = async (file: File | undefined) => {
    if (!file) return
    setParsing(true)
    setError('')
    setResult(null)
    setPreview(null)
    try {
      const [parsed, cmo] = await Promise.all([
        parseCurriculumPdf(file),
        parseCurriculumCmoSeries(file),
      ])
      if (parsed.length === 0) {
        setError(
          'No subject rows were found in this PDF — check that it is a curriculum checklist (Year Level tables with CODE / Course Description / Units / Pre-Req).',
        )
        return
      }
      // Nothing is written yet — the manager gets to inspect the target and
      // a sample of the rows first.
      setPreview({ rows: parsed, file, cmo })
    } catch (e) {
      setError('Failed to read the PDF: ' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setParsing(false)
    }
  }

  const previewNewCount = preview
    ? preview.rows.filter((r) => !existingKeys.has(`${r.code.trim().toUpperCase()}|${r.year}|${r.semester}`)).length
    : 0

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Import curriculum from PDF">
      <div className="modal curriculum-import" style={{ maxWidth: 560 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
          <div>
            <h2 style={{ fontFamily: "'Manrope', sans-serif", fontSize: 19, margin: '0 0 4px' }}>
              Import curriculum from PDF
            </h2>
            <p style={{ margin: 0, fontSize: 12, color: 'var(--text-muted)' }}>
              {programCode ? `${programCode} · ` : ''}
              {curriculumLabel || 'No curriculum selected'} — subjects import directly into this program and curriculum.
            </p>
          </div>
          <button type="button" className="btn btn--ghost btn--sm" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>

        <div style={{ marginTop: 16 }}>
          <label className="field" style={{ marginBottom: 10 }}>
            <span>Curriculum checklist (PDF)</span>
            <input
              className="input input--sm"
              type="file"
              accept="application/pdf,.pdf"
              onChange={(e) => void handleFile(e.target.files?.[0])}
              disabled={parsing}
            />
          </label>
          <p style={{ margin: 0, fontSize: 12, color: 'var(--text-muted)' }}>
            The file is read in your browser. Nothing is written until you confirm the preview below;
            subjects already in this program/term are skipped automatically.
          </p>
          {preview && !parsing && (
            <div className="curriculum-import__preview">
              <b>Found {preview.rows.length} subject{preview.rows.length === 1 ? '' : 's'}</b>
              <p>
                Target: {programCode || 'the program'} · {curriculumLabel || 'No curriculum selected'}
              </p>
              <p>
                {previewNewCount} new · {preview.rows.length - previewNewCount} already on file (skipped)
              </p>
              {preview.cmo && <p>CMO Series in PDF: <strong>{preview.cmo}</strong></p>}
              <ul>
                {preview.rows.slice(0, 8).map((r, i) => (
                  <li key={`${r.code}-${r.year}-${r.semester}-${i}`}>
                    <strong>{r.code}</strong> {r.title} <small>Year {r.year} · Sem {r.semester}</small>
                  </li>
                ))}
                {preview.rows.length > 8 && <li className="curriculum-import__more">…and {preview.rows.length - 8} more</li>}
              </ul>
              <p className="curriculum-import__warn">
                This writes directly to the curriculum plan. Check that the PDF and program are correct.
              </p>
              <div className="curriculum-import__actions">
                <button type="button" className="btn btn--primary btn--sm"
                  onClick={() => void importAll(preview.rows, preview.file, preview.cmo)}>
                  Import {previewNewCount} subject{previewNewCount === 1 ? '' : 's'}
                </button>
                <button type="button" className="btn btn--ghost btn--sm" onClick={() => setPreview(null)}>
                  Cancel
                </button>
              </div>
            </div>
          )}
          {parsing && (
            <p className="msg" style={{ margin: '12px 0 0' }}>
              Reading the PDF and importing subjects…
            </p>
          )}
          {error && (
            <p className="msg msg--error" style={{ margin: '12px 0 0' }}>
              {error}
            </p>
          )}
          {result && (
            <p className="msg msg--success" style={{ margin: '12px 0 0' }}>
              Imported {result.created} subject{result.created === 1 ? '' : 's'} · skipped {result.skipped}{' '}
              already in this program.
            </p>
          )}
        </div>
      </div>
    </div>
  )
}
