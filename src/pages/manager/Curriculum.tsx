// Manager Curriculum page: the year/semester plan is the whole page.
// The former "Manage curriculum records" panel (create, edit, archive)
// was removed; curriculum records are still read by the plan view for
// its academic-year filter and working-curriculum label.

import CurriculumStructure from './CurriculumStructure'
import type { Profile } from '../../services/database'

interface CurriculumProps {
  userEmail: string
  profile?: Profile | null
  onNavigate?: (page: string) => void
}

function Curriculum({ profile, onNavigate }: CurriculumProps) {
  return <CurriculumStructure profile={profile} onNavigate={onNavigate} />
}

export default Curriculum
