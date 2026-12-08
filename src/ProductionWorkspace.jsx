import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, ArrowLeft, CalendarDays, Check, CheckSquare, ClipboardList, Copy, FileText, LogIn, Monitor, Pause, Play, Plus, RefreshCw, Search, Settings, Upload, X } from 'lucide-react'
import { PHASE_LABELS, WORKFLOW_PHASES, READINESS_LABELS, berlinToday, dateOnly, isJobUnplanned } from './productionModel.mjs'
import ProductionScreen from './ProductionScreen.jsx'
import './productionWorkspace.css'

const WORKFLOWS = { inhouse: 'Eigenfertigung', purchase: 'Zukauf', service: 'Service / Montage' }
const STATES = { waiting: 'Wartet', working: 'In Arbeit', paused: 'Unterbrochen', done: 'Fertig' }
const READINESS = { unchecked: 'Ungeprüft', missing: 'Fehlt', ordered: 'Bestellt', confirmed: 'Bestätigt', ready: 'Vorhanden / freigegeben', na: 'Nicht erforderlich' }
const READINESS_KEYS = ['measurement', 'drawings', 'material', 'glass', 'finish']
const TYPES = { text: 'Information', checklist: 'Checkliste', roles: 'Zuständigkeiten', image: 'Bild', pdf: 'PDF-Folie' }
const MONTHS = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez']
const CATEGORY = ['Material', 'Glas', 'Beschläge', 'Aufmaß', 'Konstruktion', 'Freigabe', 'Oberfläche', 'Qualität', 'Baustelle', 'Sonstiges']
const uid = () => crypto.randomUUID()
const array = value => Array.isArray(value) ? value : []
const emptyReadiness = () => Object.fromEntries(READINESS_KEYS.map(key => [key, 'unchecked']))
const dateText = value => value ? new Date(String(value).slice(0, 10) + 'T12:00:00Z').toLocaleDateString('de-DE', { timeZone: 'UTC', day: '2-digit', month: '2-digit', year: 'numeric' }) : 'Noch offen'
const stampText = value => value ? new Date(value).toLocaleString('de-DE', { timeZone: 'Europe/Berlin', dateStyle: 'short', timeStyle: 'short' }) : 'Keine Frist'
const numberInput = value => value === '' || value === null || value === undefined ? null : Number(value)

export function berlinInput(value, endOfDay = false) {
  if (!value) return ''
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value + (endOfDay ? 'T23:59' : 'T00:00')
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  const parts = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date)
  const get = type => parts.find(part => part.type === type)?.value
  return get('year') + '-' + get('month') + '-' + get('day') + 'T' + get('hour') + ':' + get('minute')
}

export function berlinInputToIso(value) {
  if (!value) return null
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) throw new Error('Bitte Datum und Uhrzeit prüfen.')
  const target = Date.parse(value + ':00Z')
  let instant = target
  for (let i = 0; i < 3; i++) instant += target - Date.parse(berlinInput(new Date(instant).toISOString()) + ':00Z')
  if (berlinInput(new Date(instant).toISOString()) !== value) throw new Error('Diese Uhrzeit gibt es wegen der Zeitumstellung nicht. Bitte eine andere Uhrzeit wählen.')
  return new Date(instant).toISOString()
}

function activeSlide(slide, today) {
  const month = Number(today.slice(5, 7))
  return slide.enabled && (!slide.valid_from || slide.valid_from <= today) && (!slide.valid_until || slide.valid_until >= today) && (!array(slide.months).length || slide.months.includes(month))
}

function slidePayload(slide) {
  return {
    type: slide.type || 'text', title: slide.title || '', body: slide.body || '', items: array(slide.items), asset_path: slide.asset_path || null,
    enabled: !!slide.enabled, valid_from: slide.valid_from || null, valid_until: slide.valid_until || null,
    months: array(slide.months), duration_seconds: Number(slide.duration_seconds || 30), position: Number(slide.position || 0)
  }
}

function settingsValues(settings) {
  const source = settings?.payload || settings || {}
  return { holidays: array(source.holidays), presentation: { mode: 'split', paused: false, slide_id: null, ...(source.presentation || {}) } }
}

function projectName(project) { return project?.projekt || 'Auftrag ohne Bezeichnung' }
function jobLabel(job, project) { return job?.title && job.title !== projectName(project) ? projectName(project) + ' · ' + job.title : projectName(project) }
function issueBlocks(issue, job) { return issue.state === 'open' && issue.severity === 'blocked' && (!issue.job_id || issue.job_id === job?.id) && (!issue.stage || issue.stage === job?.phase) }
function rowSortDate({ job, project }) { return (job?.workflow_type === 'service' && (job.assembly_start || job.assembly_end)) || job?.planned_end || project.termin || '9999' }
function rowScheduleLabel({ job, project }) {
  if (job?.workflow_type === 'service' && (job.assembly_start || job.assembly_end)) {
    if (!job.assembly_start) return 'Montage bis: ' + dateText(job.assembly_end).slice(0, 5)
    if (!job.assembly_end) return 'Montage ab: ' + dateText(job.assembly_start).slice(0, 5)
    return 'Montage: ' + dateText(job.assembly_start).slice(0, 5) + (job.assembly_end !== job.assembly_start ? ' – ' + dateText(job.assembly_end).slice(0, 5) : '')
  }
  return job?.planned_end ? 'Fertig: ' + dateText(job.planned_end).slice(0, 5) : project.termin ? 'Auftragstermin: ' + dateText(project.termin).slice(0, 5) : 'Termin offen'
}

function makeRows(snapshot) {
  const projects = array(snapshot.projects)
  const jobs = array(snapshot.jobs)
  const issues = array(snapshot.issues)
  const rows = []
  for (const project of projects) {
    const own = jobs.filter(job => String(job.project_id) === String(project.id))
    const openIssues = issues.filter(issue => String(issue.project_id) === String(project.id) && issue.state === 'open')
    if (project.status === 'ERLEDIGT' && !own.some(job => job.work_state !== 'done') && !openIssues.length) continue
    if (!own.length) rows.push({ key: 'project:' + project.id, project, job: null, issues: openIssues })
    else for (const job of own) rows.push({ key: job.id, project, job, issues: openIssues.filter(issue => !issue.job_id || issue.job_id === job.id) })
  }
  return rows.sort((a, b) => Number(b.issues.some(issue => issueBlocks(issue, b.job))) - Number(a.issues.some(issue => issueBlocks(issue, a.job))) || rowSortDate(a).localeCompare(rowSortDate(b)) || projectName(a.project).localeCompare(projectName(b.project), 'de'))
}

function Field({ label, children, wide = false, hint }) {
  return <label className={'pw-field' + (wide ? ' pw-field-wide' : '')}><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>
}

function Editor({ title, children, onClose, busy, id }) {
  const closeRef = useRef(null)
  useEffect(() => {
    const before = document.activeElement
    closeRef.current?.focus()
    return () => { if (before?.isConnected) before.focus?.() }
  }, [])
  return <section className="pw-editor" aria-labelledby={id}>
    <div className="pw-editor-heading"><h3 id={id}>{title}</h3><button ref={closeRef} type="button" className="pw-icon-button" aria-label="Bearbeitung schließen" disabled={busy} onClick={onClose}><X size={20}/></button></div>
    {children}
  </section>
}

function JobEditor({ value, project, owners, busy, onClose, onSave }) {
  const initial = value?.id ? value : null
  const [form, setForm] = useState(() => ({
    id: initial?.id || uid(), revision: initial?.revision || 0, project_id: Number(project.id),
    title: initial?.title || 'Gesamtauftrag', workflow_type: initial?.workflow_type || '', owner: initial?.owner || project.lead || '',
    phase: initial?.phase || '', work_state: initial?.work_state || 'waiting', planned_start: initial?.planned_start || '', planned_end: initial?.planned_end || '',
    delivery_date: initial?.delivery_date || '', assembly_start: initial?.assembly_start || '', assembly_end: initial?.assembly_end || '',
    planned_hours: initial?.planned_hours ?? '', quantity: initial?.quantity ?? '', completed_quantity: initial?.completed_quantity ?? '',
    readiness: { ...emptyReadiness(), ...(initial?.readiness || {}) }
  }))
  const [error, setError] = useState('')
  const set = (key, val) => setForm(current => ({ ...current, [key]: val }))
  const submit = event => {
    event.preventDefault(); setError('')
    const payload = { ...form, title: form.title.trim(), owner: form.owner.trim(), planned_hours: numberInput(form.planned_hours), quantity: numberInput(form.quantity), completed_quantity: numberInput(form.completed_quantity) }
    delete payload.id; delete payload.revision
    for (const key of ['planned_start', 'planned_end', 'delivery_date', 'assembly_start', 'assembly_end']) payload[key] = payload[key] || null
    if (!payload.title || !WORKFLOWS[payload.workflow_type] || !WORKFLOW_PHASES[payload.workflow_type]?.includes(payload.phase)) { setError('Bitte Bezeichnung, Auftragsart und Arbeitsschritt auswählen.'); return }
    if (payload.quantity !== null && (!Number.isInteger(payload.quantity) || payload.quantity < 1 || payload.quantity > 10000)) { setError('Die Gesamtmenge muss eine ganze Zahl zwischen 1 und 10.000 sein.'); return }
    if (payload.completed_quantity !== null && (!Number.isInteger(payload.completed_quantity) || payload.completed_quantity < 0 || (payload.quantity !== null && payload.completed_quantity > payload.quantity))) { setError('Die erledigte Menge muss zwischen 0 und der Gesamtmenge liegen.'); return }
    if (payload.planned_hours !== null && (!Number.isFinite(payload.planned_hours) || payload.planned_hours < 0)) { setError('Bitte den geplanten Aufwand prüfen.'); return }
    if (payload.planned_start && payload.planned_end && payload.planned_start > payload.planned_end) { setError('Das Produktionsende muss nach dem Produktionsbeginn liegen.'); return }
    if (payload.assembly_start && payload.assembly_end && payload.assembly_start > payload.assembly_end) { setError('Das Montageende muss nach dem Montagebeginn liegen.'); return }
    onSave({ id: form.id, revision: form.revision, payload })
  }
  return <Editor title={initial ? 'Fertigungsplanung bearbeiten' : 'Fertigungslos anlegen'} id="pw-job-editor-title" busy={busy} onClose={onClose}>
    <p className="pw-editor-context">{projectName(project)}</p>
    <form onSubmit={submit}>
      <fieldset disabled={busy}><legend className="pw-sr-only">Fertigungslos</legend><div className="pw-form-grid">
        <Field label="Los / Bauabschnitt"><input autoComplete="off" required maxLength={180} value={form.title} onChange={event => set('title', event.target.value)}/></Field>
        <Field label="Auftragsart"><select required value={form.workflow_type} onChange={event => { const type = event.target.value; setForm(current => ({ ...current, workflow_type: type, phase: WORKFLOW_PHASES[type]?.[0] || '', work_state: 'waiting', completed_quantity: '' })) }}><option value="">Bitte auswählen</option>{Object.entries(WORKFLOWS).map(([key, label]) => <option value={key} key={key}>{label}</option>)}</select></Field>
        <Field label="Verantwortlich"><input list="pw-owners" maxLength={120} value={form.owner} onChange={event => set('owner', event.target.value)}/></Field>
        <Field label="Aktueller Arbeitsschritt"><select value={form.phase} required onChange={event => set('phase', event.target.value)}><option value="">Bitte auswählen</option>{array(WORKFLOW_PHASES[form.workflow_type]).map(phase => <option key={phase} value={phase}>{PHASE_LABELS[phase] || phase}</option>)}</select></Field>
        <Field label="Bearbeitungsstand"><select value={form.work_state} onChange={event => set('work_state', event.target.value)}>{Object.entries(STATES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></Field>
        <Field label="Geplanter Aufwand (Stunden)"><input type="number" min="0" max="100000" step="0.25" value={form.planned_hours} onChange={event => set('planned_hours', event.target.value)} placeholder="Noch nicht geschätzt"/></Field>
        <Field label="Gesamtmenge (Elemente)"><input type="number" min="1" max="10000" step="1" value={form.quantity} onChange={event => set('quantity', event.target.value)} placeholder="Noch offen"/></Field>
        <Field label="Davon im aktuellen Schritt erledigt"><input type="number" min="0" max={form.quantity || 10000} step="1" value={form.completed_quantity} onChange={event => set('completed_quantity', event.target.value)} placeholder="Noch nicht erfasst"/></Field>
        <Field label="Produktion / Bearbeitung ab"><input type="date" value={form.planned_start} onChange={event => set('planned_start', event.target.value)}/></Field>
        <Field label="Werkstatt fertig / bereitgestellt bis"><input type="date" value={form.planned_end} onChange={event => set('planned_end', event.target.value)}/></Field>
        <Field label="Liefertermin"><input type="date" value={form.delivery_date} onChange={event => set('delivery_date', event.target.value)}/></Field>
        <div className="pw-field pw-field-placeholder" aria-hidden="true"/>
        <Field label="Montage ab"><input type="date" value={form.assembly_start} onChange={event => set('assembly_start', event.target.value)}/></Field>
        <Field label="Montage bis"><input type="date" value={form.assembly_end} onChange={event => set('assembly_end', event.target.value)}/></Field>
      </div>
      <h4>Freigaben &amp; Material</h4><div className="pw-form-grid">{READINESS_KEYS.map(key => <Field label={READINESS_LABELS[key] || key} key={key}><select value={form.readiness[key] || 'unchecked'} onChange={event => setForm(current => ({ ...current, readiness: { ...current.readiness, [key]: event.target.value } }))}>{Object.entries(READINESS).map(([val, label]) => <option key={val} value={val}>{label}</option>)}</select></Field>)}</div>
      </fieldset>
      {error && <p className="pw-error" role="alert">{error}</p>}
      <div className="pw-form-actions"><button className="pw-button pw-primary" type="submit" disabled={busy}>Planung speichern</button><button className="pw-button" type="button" disabled={busy} onClick={onClose}>Abbrechen</button></div>
    </form>
  </Editor>
}

function IssueEditor({ value, projects, jobs, busy, planner, onClose, onSave }) {
  const [form, setForm] = useState(() => ({ id: value.id || uid(), revision: value.revision || 0, project_id: value.project_id || projects[0]?.id || '', job_id: value.job_id || '', title: value.title || '', category: value.category || 'Material', owner: value.owner || '', due_at: berlinInput(value.due_at), severity: value.severity || 'risk', stage: value.stage || '', state: value.state || 'open' }))
  const [error, setError] = useState('')
  const set = (key, val) => setForm(current => ({ ...current, [key]: val }))
  const selectedJob = jobs.find(job => job.id === form.job_id)
  const phases = selectedJob ? array(WORKFLOW_PHASES[selectedJob.workflow_type]) : [...new Set(Object.values(WORKFLOW_PHASES).flat())]
  const submit = event => {
    event.preventDefault(); setError('')
    if (!Number(form.project_id) || !form.title.trim()) { setError('Bitte einen Auftrag wählen und den offenen Punkt beschreiben.'); return }
    try { onSave({ id: form.id, revision: form.revision, payload: { project_id: Number(form.project_id), job_id: form.job_id || null, title: form.title.trim(), category: form.category, owner: form.owner.trim(), due_at: berlinInputToIso(form.due_at), severity: form.severity, stage: form.stage, state: form.state } }) }
    catch (err) { setError(err.message) }
  }
  return <Editor title={value.revision ? 'Offenen Punkt bearbeiten' : 'Problem oder offenen Punkt melden'} id="pw-issue-editor-title" busy={busy} onClose={onClose}>
    <form onSubmit={submit}><fieldset disabled={busy}><legend className="pw-sr-only">Offener Punkt</legend><div className="pw-form-grid">
      <Field label="Auftrag"><select value={form.project_id} required onChange={event => setForm(current => ({ ...current, project_id: Number(event.target.value), job_id: '', stage: '' }))}><option value="">Bitte auswählen</option>{projects.map(project => <option key={project.id} value={project.id}>{projectName(project)}</option>)}</select></Field>
      <Field label="Fertigungslos"><select value={form.job_id} onChange={event => setForm(current => ({ ...current, job_id: event.target.value, stage: '' }))}><option value="">Gesamter Auftrag</option>{jobs.filter(job => String(job.project_id) === String(form.project_id)).map(job => <option key={job.id} value={job.id}>{job.title || 'Fertigungslos'}</option>)}</select></Field>
      <Field label="Was fehlt oder ist zu klären?" wide><textarea required maxLength={500} rows={3} value={form.title} onChange={event => set('title', event.target.value)} placeholder="Problem und benötigte Entscheidung kurz beschreiben"/></Field>
      <Field label="Kategorie"><select value={form.category} onChange={event => set('category', event.target.value)}>{CATEGORY.map(category => <option key={category}>{category}</option>)}</select></Field>
      <Field label="Auswirkung"><select value={form.severity} onChange={event => set('severity', event.target.value)}><option value="info">Hinweis / Klärung</option><option value="risk">Kommender Schritt gefährdet</option><option value="blocked">Arbeit blockiert</option></select></Field>
      <Field label="Wer kümmert sich?"><input list="pw-owners" maxLength={120} value={form.owner} onChange={event => set('owner', event.target.value)} placeholder="Zuständige Person"/></Field>
      <Field label="Zu klären bis (Berliner Zeit)"><input type="datetime-local" value={form.due_at} onChange={event => set('due_at', event.target.value)}/></Field>
      <Field label="Betroffener Arbeitsschritt" wide><select value={form.stage} onChange={event => set('stage', event.target.value)}><option value="">Gesamter Ablauf / noch offen</option>{phases.map(phase => <option key={phase} value={phase}>{PHASE_LABELS[phase] || phase}</option>)}</select></Field>
    </div></fieldset>{error && <p role="alert" className="pw-error">{error}</p>}<div className="pw-form-actions"><button className="pw-button pw-primary" type="submit" disabled={busy}>Offenen Punkt speichern</button><button className="pw-button" type="button" disabled={busy} onClick={onClose}>Abbrechen</button></div></form>
  </Editor>
}

function AssetButton({ slide, client }) {
  const [url, setUrl] = useState(slide.asset_url || '')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => setUrl(slide.asset_url || ''), [slide.asset_url, slide.asset_path])
  const open = async () => { setBusy(true); setError(''); try { const result = await client.assetUrl(slide.asset_path); setUrl(typeof result === 'string' ? result : result.url) } catch (err) { setError(err.message || 'Datei konnte nicht geöffnet werden.') } finally { setBusy(false) } }
  return <div className="pw-asset">{url ? <a className="pw-button" href={url} target="_blank" rel="noopener noreferrer"><FileText size={16}/> Datei ansehen</a> : <button className="pw-button" type="button" disabled={busy} onClick={open}><FileText size={16}/>{busy ? 'Lädt…' : 'Dateivorschau laden'}</button>}{error && <p role="alert" className="pw-error">{error}</p>}</div>
}

function SlideEditor({ value, busy, client, onClose, onSave }) {
  const [form, setForm] = useState(() => ({ id: value?.id || uid(), revision: value?.revision || 0, ...slidePayload(value || { enabled: false, duration_seconds: 30 }) }))
  const [uploading, setUploading] = useState(false)
  const [fileName, setFileName] = useState('')
  const [error, setError] = useState('')
  const set = (key, val) => setForm(current => ({ ...current, [key]: val }))
  const upload = async event => {
    const file = event.target.files?.[0]
    if (!file) return
    event.target.value = ''; setError('')
    if (!['image/png', 'image/jpeg', 'image/webp', 'application/pdf'].includes(file.type)) { setError('Bitte PNG, JPG, WebP oder PDF auswählen.'); return }
    if (file.size > 10 * 1024 * 1024) { setError('Die Datei darf höchstens 10 MB groß sein.'); return }
    setUploading(true)
    try { const result = await client.uploadAsset(file); const path = typeof result === 'string' ? result : result.path; if (!path) throw new Error('Upload nicht bestätigt. Bitte erneut versuchen.'); setForm(current => ({ ...current, asset_path: path, type: file.type === 'application/pdf' ? 'pdf' : 'image' })); setFileName(file.name) }
    catch (err) { setError(err.message || 'Datei konnte nicht hochgeladen werden.') }
    finally { setUploading(false) }
  }
  const submit = event => {
    event.preventDefault(); setError('')
    const payload = slidePayload(form)
    payload.title = payload.title.trim()
    payload.items = payload.items.map(item => ({ id: item.id, text: String(item.text || '').trim(), owner: String(item.owner || '').trim(), detail: String(item.detail || '').trim() }))
    if (!payload.title) { setError('Bitte eine Überschrift eingeben.'); return }
    if (payload.valid_from && payload.valid_until && payload.valid_from > payload.valid_until) { setError('Der letzte Anzeigetag muss nach dem ersten Anzeigetag liegen.'); return }
    if (!Number.isInteger(payload.duration_seconds) || payload.duration_seconds < 10 || payload.duration_seconds > 180) { setError('Die Anzeigedauer muss zwischen 10 und 180 Sekunden liegen.'); return }
    if (['image', 'pdf'].includes(payload.type) && !payload.asset_path) { setError('Bitte zuerst die passende Datei hochladen.'); return }
    if (['checklist', 'roles'].includes(payload.type) && (!payload.items.length || payload.items.some(item => !item.text))) { setError('Bitte mindestens einen vollständigen Punkt eintragen.'); return }
    onSave({ id: form.id, revision: form.revision, payload })
  }
  const updateItem = (id, key, val) => setForm(current => ({ ...current, items: current.items.map(item => item.id === id ? { ...item, [key]: val } : item) }))
  return <Editor title={value?.id ? 'Bildschirminhalt bearbeiten' : 'Neue Infoseite'} id="pw-slide-editor-title" busy={busy || uploading} onClose={onClose}>
    <form onSubmit={submit}><fieldset disabled={busy || uploading}><legend className="pw-sr-only">Infoseite</legend><div className="pw-form-grid">
      <Field label="Überschrift"><input required maxLength={160} value={form.title} onChange={event => set('title', event.target.value)}/></Field>
      <Field label="Art der Infoseite"><select value={form.type} onChange={event => set('type', event.target.value)}>{Object.entries(TYPES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></Field>
      <Field label="Text / Einleitung" wide><textarea rows={3} maxLength={3000} value={form.body} onChange={event => set('body', event.target.value)} placeholder="Kurze Sätze, die auf dem Bildschirm gut lesbar sind"/></Field>
      <Field label="Anzeigen ab"><input type="date" value={form.valid_from || ''} onChange={event => set('valid_from', event.target.value)}/></Field>
      <Field label="Anzeigen bis einschließlich"><input type="date" value={form.valid_until || ''} onChange={event => set('valid_until', event.target.value)}/></Field>
      <Field label="Anzeigedauer (Sekunden)"><input type="number" min="10" max="180" step="1" value={form.duration_seconds} onChange={event => set('duration_seconds', event.target.value)}/></Field>
      <Field label="Reihenfolge"><input type="number" min="0" max="10000" step="1" value={form.position} onChange={event => set('position', event.target.value)}/></Field>
    </div>
    <div className="pw-months"><strong>Saisonale Anzeige</strong><span>Keine Auswahl: ganzjährig innerhalb des Anzeigezeitraums.</span><div>{MONTHS.map((month, i) => <label key={month}><input type="checkbox" checked={form.months.includes(i + 1)} onChange={event => set('months', event.target.checked ? [...form.months, i + 1].sort((a, b) => a - b) : form.months.filter(value => value !== i + 1))}/>{month}</label>)}</div></div>
    {['checklist', 'roles', 'text'].includes(form.type) && <div className="pw-slide-items"><h4>{form.type === 'roles' ? 'Bereiche und Verantwortliche' : 'Punkte auf dieser Seite'}</h4>{form.items.map((item, index) => <div className="pw-slide-item" key={item.id}><div className="pw-item-number">{index + 1}</div><div className="pw-form-grid"><Field label={form.type === 'roles' ? 'Bereich' : 'Punkt'}><input maxLength={500} required value={item.text || ''} onChange={event => updateItem(item.id, 'text', event.target.value)}/></Field><Field label="Verantwortlich"><input list="pw-owners" maxLength={120} value={item.owner || ''} onChange={event => updateItem(item.id, 'owner', event.target.value)}/></Field><Field label={form.type === 'roles' ? 'Vertretung / Hinweis' : 'Ergänzung'} wide><input maxLength={500} value={item.detail || ''} onChange={event => updateItem(item.id, 'detail', event.target.value)}/></Field></div><button className="pw-icon-button" type="button" aria-label={'Punkt ' + (index + 1) + ' entfernen'} onClick={() => set('items', form.items.filter(row => row.id !== item.id))}><X size={18}/></button></div>)}<button className="pw-button" type="button" disabled={form.items.length >= 20} onClick={() => set('items', [...form.items, { id: uid(), text: '', owner: '', detail: '' }])}><Plus size={16}/> Punkt hinzufügen</button></div>}
    {['image', 'pdf'].includes(form.type) && <div className="pw-upload"><label className="pw-button"><Upload size={17}/>{uploading ? 'Wird hochgeladen…' : 'Bild oder PDF auswählen'}<input type="file" accept="image/png,image/jpeg,image/webp,application/pdf" onChange={upload} disabled={busy || uploading}/></label><span>{fileName || (form.asset_path ? 'Datei hinterlegt' : 'PNG, JPG, WebP oder PDF · maximal 10 MB')}</span>{form.asset_path && <AssetButton slide={form} client={client}/>}<p>Für Präsentationen jede Folie als Bild oder einzelne PDF-Seite verwenden.</p></div>}
    <label className="pw-check-field"><input type="checkbox" checked={form.enabled} onChange={event => set('enabled', event.target.checked)}/><span>Für die Bildschirmpräsentation aktivieren</span></label>
    </fieldset>{error && <p className="pw-error" role="alert">{error}</p>}<div className="pw-form-actions"><button type="submit" className="pw-button pw-primary" disabled={busy || uploading}>Infoseite speichern</button><button type="button" className="pw-button" disabled={busy || uploading} onClick={onClose}>Abbrechen</button></div></form>
  </Editor>
}

function SettingsEditor({ settings, slides, busy, onSave, onClose }) {
  const source = settingsValues(settings)
  const [revision] = useState(settings?.revision || 0)
  const [form, setForm] = useState(() => ({ ...source, holidays: source.holidays.map(holiday => ({ ...holiday, start: berlinInput(holiday.start), end: berlinInput(holiday.end, true) })) }))
  const [error, setError] = useState('')
  const submit = event => {
    event.preventDefault(); setError('')
    try {
      const holidays = form.holidays.map(holiday => {
        if (!holiday.label.trim() || !holiday.start || !holiday.end) throw new Error('Bitte Betriebsruhe mit Bezeichnung, Beginn und Ende vollständig eintragen.')
        const start = berlinInputToIso(holiday.start), end = berlinInputToIso(holiday.end)
        if (start > end) throw new Error('Das Ende der Betriebsruhe muss nach dem Beginn liegen.')
        return { label: holiday.label.trim(), start, end }
      })
      onSave({ revision, payload: { holidays, presentation: { ...form.presentation, slide_id: form.presentation.slide_id || null } } })
    } catch (err) { setError(err.message) }
  }
  return <Editor title="Bildschirm und Betriebsruhe" id="pw-settings-title" busy={busy} onClose={onClose}><form onSubmit={submit}><fieldset disabled={busy}><legend className="pw-sr-only">Bildschirmeinstellungen</legend><div className="pw-form-grid">
    <Field label="Bildschirmansicht"><select value={form.presentation.mode} onChange={event => setForm(current => ({ ...current, presentation: { ...current.presentation, mode: event.target.value } }))}><option value="split">Produktionscockpit mit Informationen</option><option value="full">Große Informationspräsentation</option></select></Field>
    <Field label="Ausgewählte Infoseite"><select value={form.presentation.slide_id || ''} onChange={event => setForm(current => ({ ...current, presentation: { ...current.presentation, slide_id: event.target.value || null } }))}><option value="">Automatische Reihenfolge</option>{slides.filter(slide => slide.enabled).map(slide => <option key={slide.id} value={slide.id}>{slide.title}</option>)}</select></Field>
  </div><label className="pw-check-field"><input type="checkbox" checked={form.presentation.paused} onChange={event => setForm(current => ({ ...current, presentation: { ...current.presentation, paused: event.target.checked } }))}/><span>Infopräsentation auf der ausgewählten Seite anhalten</span></label>
  <h4>Betriebsruhe und gesperrte Zeiträume</h4><div className="pw-holidays">{form.holidays.map((holiday, index) => <div className="pw-holiday" key={index}><Field label="Bezeichnung"><input required maxLength={150} value={holiday.label} onChange={event => setForm(current => ({ ...current, holidays: current.holidays.map((row, i) => i === index ? { ...row, label: event.target.value } : row) }))}/></Field><Field label="Beginn (Berliner Zeit)"><input required type="datetime-local" value={holiday.start} onChange={event => setForm(current => ({ ...current, holidays: current.holidays.map((row, i) => i === index ? { ...row, start: event.target.value } : row) }))}/></Field><Field label="Ende (Berliner Zeit)"><input required type="datetime-local" value={holiday.end} onChange={event => setForm(current => ({ ...current, holidays: current.holidays.map((row, i) => i === index ? { ...row, end: event.target.value } : row) }))}/></Field><button type="button" className="pw-icon-button" aria-label={'Zeitraum ' + (index + 1) + ' entfernen'} onClick={() => setForm(current => ({ ...current, holidays: current.holidays.filter((_, i) => i !== index) }))}><X size={18}/></button></div>)}</div><button type="button" className="pw-button" onClick={() => setForm(current => ({ ...current, holidays: [...current.holidays, { label: '', start: '', end: '' }] }))}><Plus size={16}/> Zeitraum hinzufügen</button>
  </fieldset>{error && <p className="pw-error" role="alert">{error}</p>}<div className="pw-form-actions"><button className="pw-button pw-primary" type="submit" disabled={busy}>Einstellungen speichern</button><button className="pw-button" type="button" disabled={busy} onClick={onClose}>Abbrechen</button></div></form></Editor>
}

function weekNumber(day) {
  const date = new Date(day + 'T12:00:00Z'); date.setUTCDate(date.getUTCDate() + 3 - (date.getUTCDay() + 6) % 7)
  return Math.ceil(((date - new Date(Date.UTC(date.getUTCFullYear(), 0, 1, 12))) / 86400000 + 1) / 7)
}

function WeekPlan({ snapshot, onSelect }) {
  const [block, setBlock] = useState(0)
  const today = berlinToday()
  const monday = new Date(today + 'T12:00:00Z'); monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7 + block * 28)
  const blockEnd = new Date(monday); blockEnd.setUTCDate(blockEnd.getUTCDate() + 27)
  const projects = array(snapshot.projects), jobs = array(snapshot.jobs)
  const holidays = settingsValues(snapshot.settings).holidays
  return <details className="pw-week-plan"><summary><CalendarDays size={18}/><span>Vier-Wochen-Planung</span><small>Fertigung, Lieferung und Montage</small></summary><div className="pw-week-navigation" aria-label="Planungszeitraum"><button type="button" className="pw-button" onClick={() => setBlock(value => value - 1)} title="Vier Wochen zurück">Zurück</button><button type="button" className="pw-button" disabled={block === 0} onClick={() => setBlock(0)}>Aktuelle Wochen</button><button type="button" className="pw-button" onClick={() => setBlock(value => value + 1)} title="Vier Wochen weiter">Weiter</button><span aria-live="polite">{dateText(monday.toISOString())} – {dateText(blockEnd.toISOString())}</span></div><div className="pw-week-grid">{[0, 1, 2, 3].map(offset => {
    const startDate = new Date(monday); startDate.setUTCDate(startDate.getUTCDate() + offset * 7)
    const endDate = new Date(startDate); endDate.setUTCDate(endDate.getUTCDate() + 6)
    const start = startDate.toISOString().slice(0, 10), end = endDate.toISOString().slice(0, 10)
    const events = []
    for (const job of jobs) {
      const project = projects.find(row => String(row.id) === String(job.project_id))
      if (!project) continue
      if (job.work_state !== 'done' && (job.planned_start || job.planned_end) && (job.planned_start || job.planned_end) <= end && (job.planned_end || job.planned_start) >= start) events.push({ id: job.id + ':production', key: job.id, label: jobLabel(job, project), kind: job.workflow_type === 'purchase' ? 'Bereitstellung' : 'Fertigung', date: job.planned_end || job.planned_start })
      if (job.delivery_date && job.delivery_date >= start && job.delivery_date <= end) events.push({ id: job.id + ':delivery', key: job.id, label: jobLabel(job, project), kind: 'Lieferung', date: job.delivery_date })
      const assemblyStart = job.assembly_start || job.assembly_end
      const assemblyEnd = job.assembly_end || job.assembly_start
      if (assemblyStart && assemblyStart <= end && assemblyEnd >= start) {
        const period = assemblyStart !== assemblyEnd ? dateText(assemblyStart).slice(0, 5) + ' – ' + dateText(assemblyEnd).slice(0, 5) : (job.assembly_start ? (job.assembly_end ? '' : 'ab ') : 'bis ') + dateText(assemblyStart).slice(0, 5)
        events.push({ id: job.id + ':assembly', key: job.id, label: jobLabel(job, project), kind: 'Montage', date: assemblyStart, dateLabel: period })
      }
    }
    for (const project of projects) if (project.status !== 'ERLEDIGT' && !jobs.some(job => String(job.project_id) === String(project.id)) && project.termin && project.termin >= start && project.termin <= end) events.push({ id: 'legacy:' + project.id, key: 'project:' + project.id, label: projectName(project), kind: 'Bestehender Termin', date: project.termin })
    const closures = holidays.filter(holiday => dateOnly(holiday.start) <= end && dateOnly(holiday.end) >= start)
    return <section className="pw-week" key={start}><h4>KW {weekNumber(start)} <small>{dateText(start).slice(0, 5)} – {dateText(end).slice(0, 5)}</small></h4>{closures.map((holiday, i) => <p className="pw-closure" key={i}><strong>{holiday.label}</strong><span>{String(holiday.start).includes('T') ? stampText(holiday.start) : dateText(holiday.start)} – {String(holiday.end).includes('T') ? stampText(holiday.end) : dateText(holiday.end)}</span></p>)}{events.length ? <ul>{events.sort((a, b) => a.date.localeCompare(b.date)).map(event => <li key={event.id}><button type="button" onClick={() => onSelect(event.key)}><span>{event.kind} · {event.dateLabel || dateText(event.date).slice(0, 5)}</span><strong>{event.label}</strong></button></li>)}</ul> : <p className="pw-muted">Noch keine Termine eingeplant.</p>}</section>
  })}</div></details>
}

function JobDetail({ row, busy, online, planner, canWrite, onAction, onEdit, onAddLot, onProblem, onOpenProject }) {
  const { project, job, issues } = row
  const [quantity, setQuantity] = useState(job?.completed_quantity ?? '')
  useEffect(() => setQuantity(job?.completed_quantity ?? ''), [job?.id, job?.revision])
  const blocking = issues.filter(issue => issueBlocks(issue, job))
  return <section className="pw-job-detail" aria-label="Ausgewählter Auftrag"><div className="pw-detail-heading"><div><p>{job ? WORKFLOWS[job.workflow_type] : 'Planung offen'}</p><h3>{projectName(project)}</h3>{job?.title && <span>{job.title}</span>}</div><span className={'pw-pill ' + (blocking.length ? 'pw-danger' : job?.work_state === 'working' ? 'pw-running' : '')}>{blocking.length ? 'Blockiert' : job ? STATES[job.work_state] : 'Noch nicht eingeplant'}</span></div>
    <p className="pw-customer">{[project.kunde, project.ort].filter(Boolean).join(' · ')}</p>
    {project.status === 'ERLEDIGT' && <p className="pw-card-issues">Auftrag abgeschlossen · Fertigung/Punkt noch offen</p>}
    {!job ? <div className="pw-empty-plan"><ClipboardList size={28}/><h4>Fertigungsplanung ergänzen</h4><p>Auftragsart, Arbeitsschritte und eigene Produktions-, Liefer- und Montageterminen sind noch offen.</p>{project.termin && <p>Bestehender Auftragstermin: <strong>{dateText(project.termin)}</strong></p>}{planner ? <button className="pw-button pw-primary" type="button" disabled={busy || !online} onClick={onEdit}><Plus size={17}/> Planung anlegen</button> : <p>Die Planung kann im Büro ergänzt werden.</p>}</div> : <>
      <div className="pw-current-step"><span>Aktueller Arbeitsschritt</span><h4>{PHASE_LABELS[job.phase] || job.phase}</h4><p>{job.owner || 'Verantwortung noch offen'}{job.quantity !== null && job.quantity !== undefined ? ' · ' + (job.completed_quantity ?? '–') + ' / ' + job.quantity + ' Elemente' : ' · Menge noch offen'}</p></div>
      {blocking.length > 0 && <div className="pw-inline-warning"><AlertTriangle size={18}/><div><strong>Vor dem Weiterarbeiten klären</strong>{blocking.map(issue => <p key={issue.id}>{issue.title}{issue.owner ? ' · ' + issue.owner : ''}</p>)}</div></div>}
      {job.work_state !== 'done' && canWrite && <div className="pw-work-actions"><button type="button" className="pw-button pw-primary" disabled={busy || !online || job.work_state === 'working' || blocking.length > 0} onClick={() => onAction(job, 'start')}><Play size={18}/> {job.work_state === 'paused' ? 'Weiterarbeiten' : 'Arbeit starten'}</button><button type="button" className="pw-button" disabled={busy || !online || job.work_state !== 'working'} onClick={() => onAction(job, 'pause')}><Pause size={18}/> Unterbrechen</button><button type="button" className="pw-button pw-done" disabled={busy || !online || blocking.length > 0} onClick={() => onAction(job, 'complete')}><Check size={18}/> {job.phase === 'ready' ? 'Los fertigmelden' : 'Schritt fertig'}</button></div>}
      {job.work_state !== 'done' && canWrite && <form className="pw-quantity" onSubmit={event => { event.preventDefault(); onAction(job, 'quantity', numberInput(quantity)) }}><Field label="Erledigte Menge im aktuellen Schritt"><input type="number" min="0" max={job.quantity || 10000} step="1" required value={quantity} disabled={busy || !online} onChange={event => setQuantity(event.target.value)}/></Field><button className="pw-button" type="submit" disabled={busy || !online || quantity === ''}>Teilmenge melden</button></form>}
      <dl className="pw-date-grid"><div><dt>Produktion ab</dt><dd>{dateText(job.planned_start)}</dd></div><div><dt>Werkstatt fertig bis</dt><dd>{dateText(job.planned_end)}</dd></div><div><dt>Lieferung</dt><dd>{dateText(job.delivery_date)}</dd></div><div><dt>Montage</dt><dd>{dateText(job.assembly_start)}{job.assembly_end && job.assembly_end !== job.assembly_start ? ' – ' + dateText(job.assembly_end) : ''}</dd></div><div><dt>Geplanter Aufwand</dt><dd>{job.planned_hours === null || job.planned_hours === undefined ? 'Noch nicht geschätzt' : Number(job.planned_hours).toLocaleString('de-DE') + ' Stunden'}</dd></div></dl>
      <div className="pw-readiness"><h4>Freigaben &amp; Material</h4>{READINESS_KEYS.map(key => <div key={key}><span>{READINESS_LABELS[key] || key}</span><strong className={job.readiness?.[key] === 'missing' ? 'pw-text-danger' : ''}>{READINESS[job.readiness?.[key]] || 'Ungeprüft'}</strong></div>)}</div>
      {array(job.step_history).length > 0 && <details className="pw-history"><summary>Rückmeldungsverlauf</summary><ul>{job.step_history.slice().reverse().map((entry, index) => <li key={index}><strong>{PHASE_LABELS[entry.phase] || entry.phase || 'Arbeitsschritt'}</strong><span>{entry.completed_by || entry.by || entry.actor || ''}{entry.at || entry.completed_at ? ' · ' + stampText(entry.at || entry.completed_at) : ''}</span></li>)}</ul></details>}
    </>}
    {issues.length > 0 && <div className="pw-associated-issues"><h4>Offene Punkte</h4>{issues.map(issue => <p key={issue.id}><span className={'pw-issue-marker ' + issue.severity}/><span>{issue.title}<small>{issue.owner || 'Verantwortung offen'} · {stampText(issue.due_at)}</small></span></p>)}</div>}
    <div className="pw-detail-tools">{canWrite && <button className="pw-button" type="button" disabled={busy || !online} onClick={onProblem}><AlertTriangle size={16}/> Problem melden</button>}{planner && job && <button className="pw-button" type="button" disabled={busy || !online} onClick={onEdit}>Planung bearbeiten</button>}{planner && job && <button className="pw-button" type="button" disabled={busy || !online} onClick={onAddLot}><Plus size={16}/> Weiteres Los</button>}{onOpenProject && <button className="pw-button" type="button" onClick={() => onOpenProject(project)}><FileText size={16}/> Auftrag / Unterlagen</button>}</div>
  </section>
}

export default function ProductionWorkspace({ snapshot = {}, client, onRefresh = async () => {}, onOpenScreen, onOpenProject, onGoPortal, onPlannerLogin, online = true, lastUpdated = null, dataError = '' }) {
  const [tab, setTab] = useState('overview')
  const overviewDisplayRef = useRef(null)
  const [overviewMaxWidth, setOverviewMaxWidth] = useState(null)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('all')
  const [selectedKey, setSelectedKey] = useState('')
  const [jobEditor, setJobEditor] = useState(null)
  const [issueEditor, setIssueEditor] = useState(null)
  const [slideEditor, setSlideEditor] = useState(null)
  const [settingsEditor, setSettingsEditor] = useState(false)
  const [issueState, setIssueState] = useState('open')
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [pairing, setPairing] = useState(null)
  const [devices, setDevices] = useState(null)
  const activeDevices = array(devices).filter(device => !device.revoked_at && Date.parse(device.paired_at ? device.expires_at : device.pair_expires_at) > Date.now())
  const projects = array(snapshot.projects), jobs = array(snapshot.jobs), issues = array(snapshot.issues), slides = array(snapshot.slides)
  const actor = snapshot.actor || {}
  const planner = actor.role === 'planner'
  const canWrite = planner || actor.role === 'staff'
  const today = berlinToday()
  const rows = useMemo(() => makeRows(snapshot), [snapshot])
  const owners = useMemo(() => [...new Set([actor.name, ...projects.flatMap(project => [project.lead, ...String(project.mitarbeiter || '').split(/[,;/&+]+/)]), ...jobs.map(job => job.owner), ...issues.map(issue => issue.owner)].filter(Boolean).map(name => name.trim()).filter(name => name && name !== 'Planer'))].sort((a, b) => a.localeCompare(b, 'de')), [snapshot])
  const shown = rows.filter(row => {
    if (search && ![row.project.projekt, row.project.kunde, row.project.ort, row.job?.title, row.job?.owner, row.project.lead].filter(Boolean).join(' ').toLowerCase().includes(search.toLowerCase().trim())) return false
    if (filter === 'unplanned') return isJobUnplanned(row.job)
    if (filter === 'working') return row.job?.work_state === 'working'
    if (filter === 'blocked') return row.issues.some(issue => issueBlocks(issue, row.job))
    if (filter === 'ready') return row.job?.phase === 'ready' || row.job?.work_state === 'done'
    return true
  })
  const selected = rows.find(row => row.key === selectedKey) || (selectedKey ? null : shown[0]) || null
  const perform = async (action, input, success, after) => {
    if (busyRef.current || !online) return null
    busyRef.current = true; setBusy(true); setError(''); setNotice('')
    let saved = false
    try {
      const result = await client.call(action, input)
      saved = true
      if (after) await after(result)
      await onRefresh()
      if (success) setNotice(success)
      return result
    } catch (err) {
      setError(saved ? 'Die Änderung ist gespeichert. Die Ansicht konnte noch nicht aktualisiert werden. Bitte neu laden.' : err.message || 'Die Änderung konnte nicht gespeichert werden. Bitte erneut versuchen.')
      if (!saved && (err.code === 'CONFLICT' || /zwischenzeitlich|inzwischen geändert|neu laden|Konflikt/i.test(err.message || ''))) { if (jobEditor || issueEditor || slideEditor || settingsEditor) setError((err.message || 'Der Stand wurde inzwischen geändert.') + ' Deine Eingaben bleiben erhalten. Bitte die Bearbeitung schließen und den aktuellen Stand erneut öffnen.'); try { await onRefresh() } catch {} }
      return null
    } finally { busyRef.current = false; setBusy(false) }
  }
  const jobAction = (job, operation, completed_quantity) => {
    if (operation === 'quantity' && (!Number.isInteger(completed_quantity) || completed_quantity < 0 || (job.quantity != null && completed_quantity > job.quantity))) { setError('Bitte eine gültige erledigte Menge eintragen.'); return }
    perform('job-action', { id: job.id, revision: job.revision, operation, ...(operation === 'quantity' ? { completed_quantity } : {}) }, operation === 'complete' ? 'Arbeitsschritt fertiggemeldet. Der Gesamtauftrag bleibt separat bestehen.' : operation === 'quantity' ? 'Teilmenge gespeichert.' : operation === 'pause' ? 'Arbeit unterbrochen.' : 'Arbeit gestartet.')
  }
  const newIssue = row => { setIssueEditor({ project_id: row?.project.id || projects.find(project => project.status !== 'ERLEDIGT')?.id, job_id: row?.job?.id || null, stage: row?.job?.phase || '' }); setTab('issues'); setError(''); setNotice('') }
  const visibleIssues = issues.filter(issue => issue.state === issueState).sort((a, b) => ({ blocked: 0, risk: 1, info: 2 }[a.severity] ?? 2) - ({ blocked: 0, risk: 1, info: 2 }[b.severity] ?? 2) || (a.due_at || '9999').localeCompare(b.due_at || '9999'))
  const checklistSlides = slides.filter(slide => slide.type === 'checklist' && activeSlide(slide, today)).sort((a, b) => a.position - b.position)
  const presentation = settingsValues(snapshot.settings).presentation
  const changePresentation = patch => perform('settings-save', { revision: snapshot.settings?.revision || 0, payload: { ...settingsValues(snapshot.settings), presentation: { ...presentation, ...patch } } }, 'Bildschirmansicht aktualisiert.')
  const openDevices = async () => { setError(''); try { setDevices(await client.call('screen-devices', {})) } catch (err) { setError(err.message || 'Bildschirme konnten nicht geladen werden.') } }

  useLayoutEffect(() => {
    if (tab !== 'overview' || !overviewDisplayRef.current) return
    const node = overviewDisplayRef.current
    const measure = () => {
      const height = window.visualViewport?.height || window.innerHeight
      const available = Math.max(100, height - node.getBoundingClientRect().top - 36)
      setOverviewMaxWidth(Math.floor(available * 16 / 9))
    }
    measure()
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    const workspace = node.closest('.production-workspace')
    for (const element of workspace?.querySelectorAll('.pw-header, .pw-tabs') || []) observer?.observe(element)
    window.addEventListener('resize', measure)
    window.visualViewport?.addEventListener('resize', measure)
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure); window.visualViewport?.removeEventListener('resize', measure) }
  }, [tab, online, error, notice, dataError])

  return <section className={'production-workspace' + (tab === 'overview' ? ' pw-overview-active' : '')} aria-label="Gnannt Fertigung und Bildschirmverwaltung">
    <datalist id="pw-owners">{owners.map(name => <option key={name} value={name}/>)}</datalist>
    <header className="pw-header"><div><p>GNANNT · WERKSTATT</p><h2>Produktion</h2><span>{actor.name ? 'Angemeldet als ' + actor.name : 'Aufträge und Rückmeldungen'} · {online ? 'Verbunden' : 'Offline'}</span></div><div className="pw-header-actions">{onGoPortal && <button className="pw-button" type="button" onClick={onGoPortal}><ArrowLeft size={17}/> Portal</button>}<button className="pw-button" type="button" disabled={busy || !online} onClick={async () => { setError(''); try { await onRefresh(); setNotice('Ansicht aktualisiert.') } catch (err) { setError(err.message || 'Aktualisierung fehlgeschlagen.') } }}><RefreshCw size={17}/> Aktualisieren</button>{onOpenScreen && <button className="pw-button" type="button" onClick={onOpenScreen}><Monitor size={17}/> TV-Ansicht 16:9</button>}{onPlannerLogin && !planner && <button className="pw-button" type="button" onClick={onPlannerLogin}><LogIn size={17}/> Planer anmelden</button>}</div></header>
    <nav className="pw-tabs" aria-label="Produktionsbereiche">{[['overview', 'Übersicht 16:9', Monitor], ['jobs', 'Aufträge bearbeiten', ClipboardList], ['issues', 'Offene Punkte', AlertTriangle], ['checklists', 'Checklisten', CheckSquare], ...(planner ? [['slides', 'Bildschirminhalte', Monitor]] : [])].map(([key, label, Icon]) => <button type="button" key={key} aria-pressed={tab === key} className={tab === key ? 'selected' : ''} onClick={() => { setTab(key); setError(''); setNotice('') }}><Icon size={18}/>{label}{key === 'issues' && issues.some(issue => issue.state === 'open') && <span>{issues.filter(issue => issue.state === 'open').length}</span>}</button>)}</nav>
    {!online && <p className="pw-offline" role="status">Keine Verbindung. Die zuletzt geladenen Daten bleiben sichtbar. Rückmeldungen können gespeichert werden, sobald die Verbindung wieder besteht.</p>}
    {error && <p className="pw-error" role="alert">{error}</p>}{notice && <p className="pw-success" role="status"><Check size={17}/>{notice}</p>}

    {tab === 'overview' && <section className="pw-overview" aria-label="Produktionsübersicht im Format 16 zu 9">
      <div className="pw-overview-display" ref={overviewDisplayRef} style={overviewMaxWidth ? { maxWidth: overviewMaxWidth } : undefined}><ProductionScreen snapshot={snapshot} lastUpdated={lastUpdated} online={online} error={dataError} embedded/></div>
      <div className="pw-overview-caption"><span>Aufträge, Wochenplanung und Informationen wechseln automatisch.</span><span>Rückmeldungen und Planung unter „Aufträge bearbeiten“.</span></div>
      <details className="pw-screen-help"><summary>Werkstattbildschirm in 16:9 einrichten</summary><p>Die TV-Ansicht auf dem Gerät öffnen, das den Fernseher ansteuert, und dort den Vollbildmodus aktivieren. Am Tablet bleibt die Produktion zum Bearbeiten geöffnet.</p><p>Bei einfacher Bildschirmspiegelung zeigt der Fernseher dieselbe Ansicht wie das Tablet. Für eine unabhängige Anzeige braucht der Fernseher einen eigenen Browser oder einen vom Tablet unterstützten erweiterten Bildschirm.</p>{planner && <button className="pw-button" type="button" onClick={() => setTab('slides')}><Monitor size={17}/> Bildschirm verbinden und Inhalte verwalten</button>}</details>
    </section>}

    {tab === 'jobs' && <>
      {jobEditor && <JobEditor key={jobEditor.value?.id || 'new:' + jobEditor.project.id} value={jobEditor.value} project={jobEditor.project} owners={owners} busy={busy || !online} onClose={() => setJobEditor(null)} onSave={input => perform('job-save', input, 'Fertigungsplanung gespeichert.', result => { setSelectedKey(result?.id || input.id); setJobEditor(null) })}/>}
      <WeekPlan snapshot={snapshot} onSelect={key => setSelectedKey(key)}/>
      <div className="pw-toolbar"><label className="pw-search"><Search size={18}/><input aria-label="Aufträge durchsuchen" value={search} onChange={event => setSearch(event.target.value)} placeholder="Auftrag, Kunde oder Verantwortlicher…"/></label><select aria-label="Fertigung filtern" value={filter} onChange={event => setFilter(event.target.value)}><option value="all">Alle offenen Aufträge</option><option value="working">In Arbeit</option><option value="unplanned">Noch einzuplanen</option><option value="blocked">Blockiert</option><option value="ready">Bereit / Los fertig</option></select><span>{shown.length} {shown.length === 1 ? 'Eintrag' : 'Einträge'}</span></div>
      <div className="pw-job-layout"><div className="pw-job-list" aria-label="Auftragsauswahl">{shown.length ? shown.map(row => {
        const blocked = row.issues.some(issue => issueBlocks(issue, row.job))
        return <button key={row.key} className={'pw-job-card' + (selected?.key === row.key ? ' selected' : '')} type="button" aria-pressed={selected?.key === row.key} onClick={() => setSelectedKey(row.key)}><span className="pw-job-card-top"><strong>{projectName(row.project)}</strong><span className={'pw-pill ' + (blocked ? 'pw-danger' : row.job?.work_state === 'working' ? 'pw-running' : '')}>{blocked ? 'Blockiert' : row.job ? STATES[row.job.work_state] : 'Ungeplant'}</span></span>{row.project.status === 'ERLEDIGT' && <span className="pw-card-issues">Auftrag abgeschlossen · Fertigung/Punkt noch offen</span>}{row.job?.title && <span className="pw-lot-title">{row.job.title}</span>}<span>{row.job ? PHASE_LABELS[row.job.phase] || row.job.phase : 'Fertigungsplanung offen'}</span><span className="pw-job-card-meta"><span>{row.job?.owner || row.project.lead || 'Verantwortung offen'}</span><span>{rowScheduleLabel(row)}</span></span>{row.issues.length > 0 && <span className="pw-card-issues"><AlertTriangle size={14}/>{row.issues.length} offene {row.issues.length === 1 ? 'Frage' : 'Punkte'}</span>}</button>
      }) : <div className="pw-empty"><h3>Keine Aufträge für diese Auswahl</h3><p>{rows.length ? 'Suche oder Filter anpassen.' : 'Offene Aufträge aus dem Portal erscheinen hier automatisch.'}</p>{rows.length > 0 && <button className="pw-button" type="button" onClick={() => { setSearch(''); setFilter('all') }}>Alle Aufträge anzeigen</button>}</div>}</div>{selected ? <JobDetail key={selected.key} row={selected} busy={busy} online={online} planner={planner} canWrite={canWrite} onAction={jobAction} onEdit={() => { setJobEditor({ value: selected.job, project: selected.project }); setError('') }} onAddLot={() => { setJobEditor({ value: null, project: selected.project }); setError('') }} onProblem={() => newIssue(selected)} onOpenProject={onOpenProject}/> : <div className="pw-empty pw-select-hint"><ClipboardList size={30}/><p>Einen Auftrag auswählen, um den nächsten Schritt zu bearbeiten.</p></div>}</div>
    </>}

    {tab === 'issues' && <>
      <div className="pw-section-toolbar"><div><h3>Was muss geklärt werden?</h3><p>Verantwortung, Frist und betroffenen Arbeitsschritt festhalten.</p></div>{canWrite && <button className="pw-button pw-primary" disabled={busy || !online || !projects.length} type="button" onClick={() => newIssue(null)}><Plus size={17}/> Offenen Punkt melden</button>}</div>
      {issueEditor && <IssueEditor key={issueEditor.id || 'new-issue'} value={issueEditor} projects={projects} jobs={jobs} busy={busy || !online} planner={planner} onClose={() => setIssueEditor(null)} onSave={input => perform('issue-save', input, 'Offenen Punkt gespeichert.', () => setIssueEditor(null))}/>}
      <div className="pw-segmented"><button type="button" aria-pressed={issueState === 'open'} onClick={() => setIssueState('open')}>Offen</button><button type="button" aria-pressed={issueState === 'resolved'} onClick={() => setIssueState('resolved')}>Erledigt</button></div>
      <div className="pw-issues-list">{visibleIssues.map(issue => {
        const project = projects.find(row => String(row.id) === String(issue.project_id))
        const job = jobs.find(row => row.id === issue.job_id)
        return <article className={'pw-issue-card ' + issue.severity} key={issue.id}><div className="pw-issue-card-heading"><span className={'pw-pill ' + (issue.severity === 'blocked' ? 'pw-danger' : issue.severity === 'risk' ? 'pw-warning' : '')}>{issue.severity === 'blocked' ? 'Blockiert' : issue.severity === 'risk' ? 'Risiko' : 'Klärung'}</span><span>{issue.category || 'Offener Punkt'}</span></div><h4>{issue.title}</h4><p>{jobLabel(job, project)}{issue.stage ? ' · ' + (PHASE_LABELS[issue.stage] || issue.stage) : ''}</p><dl><div><dt>Verantwortlich</dt><dd>{issue.owner || 'Noch zuordnen'}</dd></div><div><dt>Frist</dt><dd>{stampText(issue.due_at)}</dd></div></dl><div className="pw-form-actions">{canWrite && <button className="pw-button" type="button" disabled={busy || !online} onClick={() => perform('issue-resolve', { id: issue.id, revision: issue.revision, resolved: issue.state !== 'resolved' }, issue.state === 'resolved' ? 'Punkt wieder geöffnet.' : 'Punkt als erledigt bestätigt.')}><Check size={16}/>{issue.state === 'resolved' ? 'Wieder öffnen' : 'Als erledigt bestätigen'}</button>}{planner && <button className="pw-button" type="button" disabled={busy || !online} onClick={() => setIssueEditor(issue)}>Bearbeiten</button>}</div>{issue.resolved_by && <p className="pw-muted">Erledigt durch {issue.resolved_by}{issue.resolved_at ? ' · ' + stampText(issue.resolved_at) : ''}</p>}</article>
      })}</div>{!visibleIssues.length && <div className="pw-empty"><CheckSquare size={28}/><h3>{issueState === 'open' ? 'Keine offenen Punkte erfasst' : 'Noch keine erledigten Punkte'}</h3><p>{issueState === 'open' ? 'Ein Problem direkt am betroffenen Auftrag melden.' : 'Erledigte Klärungen bleiben hier nachvollziehbar.'}</p></div>}
    </>}

    {tab === 'checklists' && <><div className="pw-section-toolbar"><div><h3>Checklisten für heute</h3><p>{dateText(today)} · Eine Anzeige auf dem Bildschirm bestätigt noch keine durchgeführte Kontrolle.</p></div></div><div className="pw-checklists">{checklistSlides.map(slide => {
      const run = array(snapshot.checklist_runs).find(row => row.slide_id === slide.id && row.day === today)
      const checks = run?.slide_revision === slide.revision ? run.checks || {} : {}
      const done = array(slide.items).filter(item => checks[item.id]?.done).length
      return <section className="pw-checklist" key={slide.id}><div className="pw-section-toolbar"><div><h3>{slide.title}</h3>{slide.body && <p>{slide.body}</p>}</div><span className="pw-pill">{done} / {slide.items.length} erledigt</span></div>{slide.items.map(item => { const entry = checks[item.id]; return <label className={'pw-checklist-item' + (entry?.done ? ' completed' : '')} key={item.id}><input type="checkbox" checked={!!entry?.done} disabled={busy || !online || !canWrite} onChange={event => perform('checklist-check', { slide_id: slide.id, day: today, revision: run?.revision || 0, item_id: item.id, done: event.target.checked }, event.target.checked ? 'Kontrolle bestätigt.' : 'Kontrolle wieder geöffnet.')}/><span><strong>{item.text}</strong>{item.detail && <span>{item.detail}</span>}<small>{item.owner ? 'Zuständig: ' + item.owner : 'Verantwortung noch offen'}{entry?.at ? ' · ' + (entry.by || 'Rückmeldung') + ': ' + stampText(entry.at) : ''}</small></span></label>})}</section>
    })}</div>{!checklistSlides.length && <div className="pw-empty"><CheckSquare size={30}/><h3>Keine aktive Checkliste für heute</h3><p>{planner ? 'Unter Bildschirminhalte eine Checkliste anlegen, Kontrollpunkte eintragen und den gültigen Zeitraum festlegen.' : 'Aktivierte Checklisten mit passendem Gültigkeitszeitraum erscheinen hier.'}</p>{planner && <button type="button" className="pw-button" onClick={() => { setTab('slides'); setSlideEditor({ type: 'checklist', enabled: false, items: [] }) }}>Checkliste vorbereiten</button>}</div>}</>}

    {tab === 'slides' && planner && <>
      <div className="pw-section-toolbar"><div><h3>Informationen für die Werkstatt</h3><p>Infoseiten wechseln automatisch. Auf einem separat verbundenen Werkstattbildschirm bleibt die Anzeige während der Tablet-Bedienung sichtbar.</p></div><div className="pw-header-actions"><button className="pw-button" type="button" disabled={busy || !online} onClick={() => setSettingsEditor(!settingsEditor)}><Settings size={17}/> Bildschirm einstellen</button><button className="pw-button pw-primary" type="button" disabled={busy || !online} onClick={() => setSlideEditor({ enabled: false })}><Plus size={17}/> Infoseite anlegen</button></div></div>
      {settingsEditor && <SettingsEditor settings={snapshot.settings} slides={slides} busy={busy || !online} onClose={() => setSettingsEditor(false)} onSave={input => perform('settings-save', input, 'Bildschirmeinstellungen gespeichert.', () => setSettingsEditor(false))}/>}
      {slideEditor && <SlideEditor key={slideEditor.id || 'new-slide:' + (slideEditor.type || 'text')} value={slideEditor} client={client} busy={busy || !online} onClose={() => setSlideEditor(null)} onSave={input => perform('slide-save', input, 'Infoseite gespeichert.', () => setSlideEditor(null))}/>}
      <div className="pw-presentation-bar"><div><strong>{presentation.mode === 'full' ? 'Große Informationspräsentation' : 'Cockpit mit Infobereich'}</strong><span>{presentation.paused ? 'Rotation angehalten' : 'Rotation läuft'}</span></div><button className="pw-button" type="button" disabled={busy || !online} onClick={() => changePresentation({ paused: !presentation.paused })}>{presentation.paused ? <Play size={17}/> : <Pause size={17}/>} {presentation.paused ? 'Rotation starten' : 'Rotation anhalten'}</button></div>
      <div className="pw-slides-grid">{slides.slice().sort((a, b) => a.position - b.position).map(slide => <article className={'pw-slide-card' + (!slide.enabled ? ' draft' : '')} key={slide.id}><div className="pw-slide-card-top"><span>{TYPES[slide.type] || 'Information'}</span><span className="pw-pill">{!slide.enabled ? 'Entwurf / deaktiviert' : activeSlide(slide, today) ? 'Wird angezeigt' : 'Außerhalb des Zeitraums'}</span></div><h4>{slide.title}</h4>{slide.body && <p className="pw-slide-body">{slide.body}</p>}{array(slide.items).length > 0 && <ul>{slide.items.slice(0, 5).map(item => <li key={item.id}>{item.text}{item.owner && <strong>{item.owner}</strong>}</li>)}{slide.items.length > 5 && <li>Weitere {slide.items.length - 5} Punkte</li>}</ul>}{slide.asset_path && <AssetButton slide={slide} client={client}/>}<div className="pw-slide-meta"><span>{slide.duration_seconds} Sekunden · Reihenfolge {slide.position}</span><span>{slide.valid_from ? dateText(slide.valid_from) : 'Ab sofort'} – {slide.valid_until ? dateText(slide.valid_until) : 'ohne Enddatum'}</span>{array(slide.months).length > 0 && <span>{slide.months.map(month => MONTHS[month - 1]).join(', ')}</span>}</div><div className="pw-form-actions"><button className="pw-button" type="button" disabled={busy || !online} onClick={() => setSlideEditor(slide)}>Bearbeiten</button><button className="pw-button" type="button" disabled={busy || !online} onClick={() => perform('slide-save', { id: slide.id, revision: slide.revision, payload: { ...slidePayload(slide), enabled: !slide.enabled } }, slide.enabled ? 'Infoseite deaktiviert.' : 'Infoseite aktiviert.')}>{slide.enabled ? 'Deaktivieren' : 'Aktivieren'}</button>{activeSlide(slide, today) && <button className="pw-button" type="button" disabled={busy || !online} onClick={() => changePresentation({ slide_id: slide.id, paused: true })}>Jetzt am TV zeigen</button>}</div></article>)}</div>
      {!slides.length && <div className="pw-empty"><Monitor size={28}/><h3>Noch keine Infoseiten</h3><p>Wintercheckliste, Zuständigkeiten und aktuelle Hinweise hier vorbereiten.</p></div>}
      <section className="pw-pairing"><div className="pw-section-toolbar"><div><h3>Werkstattbildschirm verbinden</h3><p>Am Bildschirm die Ansicht „Screen“ öffnen und den Verbindungscode eingeben. Der Bildschirm erhält ausschließlich Leserechte.</p></div><button className="pw-button pw-primary" type="button" disabled={busy || !online} onClick={() => perform('screen-pair-create', { name: 'Werkstatt' }, 'Verbindungscode erstellt.', result => setPairing(result))}><Monitor size={17}/> Verbindungscode erzeugen</button></div>{pairing && <div className="pw-pair-code"><strong>{String(pairing.code || '').replaceAll('-', ' ')}</strong><span>Gültig bis {stampText(pairing.expires_at)}</span><button className="pw-button" type="button" onClick={async () => { try { await navigator.clipboard.writeText(pairing.code); setNotice('Verbindungscode kopiert.') } catch { setError('Kopieren ist hier nicht verfügbar. Den angezeigten Code am Bildschirm eingeben.') } }}><Copy size={16}/> Code kopieren</button></div>}<button className="pw-button" type="button" disabled={!online} onClick={openDevices}>Verbundene Bildschirme anzeigen</button>{devices && <ul className="pw-device-list">{activeDevices.length ? activeDevices.map(device => <li key={device.id}><span><strong>{device.name || 'Werkstattbildschirm'}</strong><small>{device.paired_at ? 'Verbunden · gültig bis ' + stampText(device.expires_at) : 'Verbindungscode bereit · gültig bis ' + stampText(device.pair_expires_at)}</small></span><button className="pw-button" type="button" disabled={busy || !online} onClick={() => perform('screen-revoke', { id: device.id }, 'Bildschirmverbindung beendet.', async () => setDevices(await client.call('screen-devices', {})))}>Verbindung beenden</button></li>) : <li>Noch kein Bildschirm verbunden.</li>}</ul>}</section>
    </>}
  </section>
}
