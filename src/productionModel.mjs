export const WORKFLOW_PHASES = Object.freeze({
  inhouse: ['preparation', 'cutting', 'assembly', 'surface', 'glazing', 'quality', 'ready'],
  purchase: ['ordered', 'receiving', 'quality', 'ready'],
  service: ['preparation', 'installation', 'quality', 'ready']
})
export const PHASE_LABELS = Object.freeze({ preparation: 'Arbeitsvorbereitung', cutting: 'Zuschnitt / Bearbeitung', assembly: 'Zusammenbau', surface: 'Oberfläche', glazing: 'Verglasung', quality: 'Endkontrolle', ready: 'Bereitstellung', ordered: 'Bestellt', receiving: 'Wareneingang', installation: 'Montage' })
export const READINESS_LABELS = Object.freeze({ measurement: 'Aufmaß', drawings: 'Zeichnung / Ausführung', material: 'Material / Beschläge', glass: 'Glas', finish: 'Farbe / Oberfläche' })
export const READINESS_STATES = Object.freeze({ unchecked: 'Ungeprüft', missing: 'Fehlt', ordered: 'Bestellt', confirmed: 'Liefertermin bestätigt', ready: 'Vorhanden / freigegeben', na: 'Nicht erforderlich' })
export const WORKFLOW_LABELS = Object.freeze({ inhouse: 'Eigenfertigung', purchase: 'Zukauf', service: 'Service / Montage' })
export const WORK_STATE_LABELS = Object.freeze({ waiting: 'Geplant', working: 'Läuft', paused: 'Unterbrochen', done: 'Fertig' })
const LEGACY_PHASES = { AUFMASS: 'Aufmaß', KONSTRUKTION: 'Konstruktion', PRODUKTION: 'Produktion · Schritt offen', MONTAGE: 'Montage', IN_ARBEIT: 'In Arbeit · Schritt offen' }
const array = value => Array.isArray(value) ? value : []

export function berlinToday(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now)
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date)
  return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type).value).join('-')
}
export function dateOnly(value) {
  if (!value) return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : berlinToday(date)
}
export function addDays(day, count) {
  const date = new Date(day + 'T12:00:00Z')
  date.setUTCDate(date.getUTCDate() + count)
  return date.toISOString().slice(0, 10)
}
export function formatProductionDate(value, year = false) {
  if (!value) return 'Offen'
  return new Date(dateOnly(value) + 'T12:00:00Z').toLocaleDateString('de-DE', { timeZone: 'UTC', day: '2-digit', month: '2-digit', ...(year ? { year: 'numeric' } : {}) })
}
export function readinessLabel(readiness) {
  const states = Object.keys(READINESS_LABELS).map(key => readiness?.[key] || 'unchecked')
  if (states.some(state => state === 'missing')) return 'Freigabe / Material fehlt'
  if (states.some(state => state === 'unchecked')) return 'Freigaben noch ungeprüft'
  if (states.some(state => ['ordered', 'confirmed'].includes(state))) return 'Material noch ausstehend'
  return 'Voraussetzungen geprüft'
}
export function isJobUnplanned(job) {
  if (job?.work_state === 'done') return false
  if (!job) return true
  if (job.workflow_type === 'service') return !job.assembly_start && !job.assembly_end
  return !job.planned_start || !job.planned_end
}
export function getProductionRows(snapshot = {}, now = new Date()) {
  const today = berlinToday(now)
  const rows = []
  for (const project of array(snapshot.projects)) {
    const jobs = array(snapshot.jobs).filter(job => String(job.project_id) === String(project.id))
    const projectIssues = array(snapshot.issues).filter(issue => issue.state === 'open' && String(issue.project_id) === String(project.id))
    if (project.status === 'ERLEDIGT' && !jobs.some(job => job.work_state !== 'done') && !projectIssues.length) continue
    for (const job of jobs.length ? jobs : [null]) {
      const phase = job?.phase || project.status || ''
      const issues = projectIssues.filter(issue => !issue.job_id || String(issue.job_id) === String(job?.id))
      const currentBlock = issues.some(issue => issue.severity === 'blocked' && (!issue.stage || issue.stage === phase))
      const futureRisk = issues.some(issue => ['risk', 'blocked'].includes(issue.severity) || (issue.due_at && new Date(issue.due_at).getTime() < new Date(now).getTime()))
      const legacyDate = dateOnly(project.termin)
      const end = dateOnly(job?.planned_end)
      const isDone = job?.work_state === 'done'
      const deadline = job?.workflow_type === 'service' ? dateOnly(job.assembly_end || job.assembly_start) : end
      const overdue = !isDone && ((deadline && deadline < today) || (!job && legacyDate && legacyDate < today))
      const missingReadiness = !job || Object.keys(READINESS_LABELS).some(key => !['ready', 'na'].includes(job.readiness?.[key]))
      const unplanned = isJobUnplanned(job)
      const risk = futureRisk || (job && Object.values(job.readiness || {}).includes('missing'))
      rows.push({
        id: job?.id || 'project-' + project.id, project, job,
        title: project.projekt || 'Auftrag ohne Bezeichnung', subtitle: job?.title || '',
        phase, phaseLabel: job ? (PHASE_LABELS[phase] || phase || 'Arbeitsschritt offen') : (LEGACY_PHASES[project.status] || 'Planung offen'),
        workState: job?.work_state || (project.status === 'IN_ARBEIT' ? 'working' : 'waiting'),
        owner: job?.owner || project.lead || '', workflowType: job?.workflow_type || '',
        plannedStart: dateOnly(job?.planned_start), plannedEnd: end,
        deliveryDate: dateOnly(job?.delivery_date), assemblyStart: dateOnly(job?.assembly_start), assemblyEnd: dateOnly(job?.assembly_end),
        legacyDate, quantity: job?.quantity ?? null, completedQuantity: job?.completed_quantity ?? null, issues,
        urgency: currentBlock ? 'blocked' : overdue ? 'overdue' : risk ? 'risk' : missingReadiness || unplanned ? 'unknown' : 'normal',
        unplanned, readinessLabel: job ? readinessLabel(job.readiness) : 'Fertigungsplanung noch offen'
      })
    }
  }
  const ranks = { blocked: 0, overdue: 1, risk: 2, normal: 3, unknown: 4 }
  const sortDate = row => (row.workflowType === 'service' ? row.assemblyStart || row.assemblyEnd : null) || row.plannedEnd || row.deliveryDate || row.assemblyStart || row.legacyDate || '9999'
  return rows.sort((a, b) => ranks[a.urgency] - ranks[b.urgency] || sortDate(a).localeCompare(sortDate(b)) || a.title.localeCompare(b.title, 'de') || String(a.id).localeCompare(String(b.id)))
}
export function activeSlides(slides, now = new Date()) {
  const today = berlinToday(now)
  const month = Number(today.slice(5, 7))
  return array(slides).filter(slide => slide.enabled && (!slide.valid_from || slide.valid_from <= today) && (!slide.valid_until || slide.valid_until >= today) && (!array(slide.months).length || slide.months.map(Number).includes(month)))
    .sort((a, b) => (a.position || 0) - (b.position || 0) || String(a.id).localeCompare(String(b.id)))
}
export function getProductionWeeks(snapshot = {}, now = new Date(), count = 4) {
  const today = berlinToday(now)
  const day = new Date(today + 'T12:00:00Z')
  const monday = addDays(today, -((day.getUTCDay() + 6) % 7))
  const rows = getProductionRows(snapshot, now)
  const requested = Number(count)
  const length = Number.isFinite(requested) ? Math.min(12, Math.max(1, Math.floor(requested))) : 4
  return Array.from({ length }, (_, index) => {
    const start = addDays(monday, index * 7), end = addDays(start, 6)
    const thursday = new Date(addDays(start, 3) + 'T12:00:00Z')
    const first = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 1, 12))
    const number = Math.ceil(((thursday - first) / 86400000 + 1) / 7)
    const items = []
    const add = (row, type, from, to = from) => {
      if (!from || !to || from > end || to < start) return
      items.push({ id: row.id + '-' + type, projectId: row.project.id, title: [row.title, row.subtitle].filter(Boolean).join(' · '), type, date: from, endDate: to, owner: row.owner, urgency: row.urgency, hours: row.job?.planned_hours ?? null })
    }
    rows.forEach(row => {
      if (row.job) {
        if (row.workState !== 'done') add(row, 'production', row.plannedStart || row.plannedEnd, row.plannedEnd || row.plannedStart)
        add(row, 'delivery', row.deliveryDate)
        add(row, 'assembly', row.assemblyStart || row.assemblyEnd, row.assemblyEnd || row.assemblyStart)
      } else add(row, 'legacy', row.legacyDate)
    })
    const holidays = array(snapshot.settings?.holidays).filter(holiday => dateOnly(holiday.start) <= end && dateOnly(holiday.end) >= start)
    return { number, year: thursday.getUTCFullYear(), start, end, items: items.sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title, 'de')), holidays }
  })
}
