export class ApiError extends Error {
  constructor(message, status = 400, code) { super(message); this.status = status; this.code = code }
}
export const PHASES = {
  inhouse: ['preparation', 'cutting', 'assembly', 'surface', 'glazing', 'quality', 'ready'],
  purchase: ['ordered', 'receiving', 'quality', 'ready'],
  service: ['preparation', 'installation', 'quality', 'ready'],
}
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
export const READY_KEYS = ['measurement', 'drawings', 'material', 'glass', 'finish']
export const READY_STATES = ['unchecked', 'missing', 'ordered', 'confirmed', 'ready', 'na']
export const ASSET = /^production\/[0-9a-f-]{36}\.(png|jpg|webp|pdf)$/i
export const MEDIA = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'application/pdf': 'pdf' }
export const MEDIA_LIMIT = 10 * 1024 * 1024
const fail = message => { throw new ApiError(message || 'Bitte Eingaben prüfen.') }
export const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export function text(value, max = 500, required = false) {
  if (value == null) value = ''
  if (typeof value !== 'string' || value.length > max) fail('Text ist ungültig oder zu lang.')
  value = value.trim()
  if (required && !value) fail('Ein Pflichtfeld ist noch leer.')
  return value
}
export function enumValue(value, options, fallback) {
  if (value == null && fallback !== undefined) value = fallback
  if (!options.includes(value)) fail('Bitte eine gültige Auswahl treffen.')
  return value
}
export function number(value, min, max, integer = false, nullable = false) {
  if (nullable && (value == null || value === '')) return null
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isSafeInteger(value))) fail('Bitte eine gültige Zahl eintragen.')
  return value
}
export function date(value) {
  if (value == null || value === '') return null
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value + 'T12:00:00Z')) || new Date(value + 'T12:00:00Z').toISOString().slice(0, 10) !== value) fail('Bitte ein gültiges Datum eintragen.')
  return value
}
export function timestamp(value) {
  if (value == null || value === '') return null
  if (typeof value !== 'string' || value.length > 40 || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value))) fail('Bitte Datum und Uhrzeit mit Zeitzone übermitteln.')
  date(value.slice(0, 10))
  return new Date(value).toISOString()
}
export function boolean(value) { if (typeof value !== 'boolean') fail('Bitte Ja oder Nein auswählen.'); return value }
export function id(value) { if (!UUID.test(value || '')) fail('Ungültige Kennung. Bitte neu öffnen.'); return value }
export function revision(value) { return number(value, 0, Number.MAX_SAFE_INTEGER - 1, true) }
function onlyKeys(input, keys) {
  if (!isObject(input) || Object.keys(input).some(key => !keys.includes(key))) fail('Diese Felder können hier nicht gespeichert werden.')
}
export function jobPayload(input) {
  onlyKeys(input, ['project_id','title','workflow_type','owner','phase','work_state','planned_start','planned_end','delivery_date','assembly_start','assembly_end','planned_hours','quantity','completed_quantity','readiness'])
  const workflow_type = enumValue(input.workflow_type, Object.keys(PHASES))
  const readiness = input.readiness || {}
  onlyKeys(readiness, READY_KEYS)
  const out = {
    project_id: number(input.project_id, 1, Number.MAX_SAFE_INTEGER, true),
    title: text(input.title, 200, true), workflow_type, owner: text(input.owner, 120),
    phase: enumValue(input.phase, PHASES[workflow_type], PHASES[workflow_type][0]),
    work_state: enumValue(input.work_state, ['waiting','working','paused','done'], 'waiting'),
    planned_start: date(input.planned_start), planned_end: date(input.planned_end),
    delivery_date: date(input.delivery_date), assembly_start: date(input.assembly_start), assembly_end: date(input.assembly_end),
    planned_hours: number(input.planned_hours, 0, 100000, false, true),
    quantity: number(input.quantity, 1, 10000, true, true),
    completed_quantity: number(input.completed_quantity, 0, 10000, true, true),
    readiness: Object.fromEntries(READY_KEYS.map(key => [key, enumValue(readiness[key], READY_STATES, 'unchecked')])),
  }
  if (out.planned_start && out.planned_end && out.planned_end < out.planned_start) fail('Das Fertigstellungsdatum liegt vor dem Produktionsbeginn.')
  if (out.assembly_start && out.assembly_end && out.assembly_end < out.assembly_start) fail('Das Montageende liegt vor dem Montagebeginn.')
  if (out.quantity !== null && out.completed_quantity !== null && out.completed_quantity > out.quantity) fail('Die fertige Menge übersteigt die Gesamtmenge.')
  if (out.work_state === 'done' && out.phase !== 'ready') fail('Nur ein bereitgestelltes Fertigungslos kann abgeschlossen werden.')
  return out
}
export function issuePayload(input) {
  onlyKeys(input, ['project_id','job_id','title','category','owner','due_at','severity','stage','state'])
  return {
    project_id: number(input.project_id, 1, Number.MAX_SAFE_INTEGER, true), job_id: input.job_id == null || input.job_id === '' ? null : id(input.job_id),
    title: text(input.title, 500, true), category: text(input.category, 80), owner: text(input.owner, 120),
    due_at: timestamp(input.due_at), severity: enumValue(input.severity, ['info','risk','blocked'], 'info'),
    stage: text(input.stage, 80), state: enumValue(input.state, ['open','resolved'], 'open'),
  }
}
export function slidePayload(input) {
  onlyKeys(input, ['type','title','body','items','asset_path','enabled','valid_from','valid_until','months','duration_seconds','position'])
  const type = enumValue(input.type, ['text','checklist','roles','image','pdf'])
  const source = input.items || []
  if (!Array.isArray(source) || source.length > 30) fail('Bitte höchstens 30 Einträge pro Infoseite verwenden.')
  const ids = new Set()
  const items = source.map(item => {
    onlyKeys(item, ['id','text','owner','detail'])
    if (typeof item.id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(item.id) || ['__proto__','constructor','prototype'].includes(item.id) || ids.has(item.id)) fail('Infopunkte benötigen eindeutige Kennungen.')
    ids.add(item.id)
    return { id: item.id, text: text(item.text, 500, true), owner: text(item.owner, 120), detail: text(item.detail, 1000) }
  })
  const months = input.months || []
  if (!Array.isArray(months) || months.length > 12 || months.some(value => !Number.isInteger(value) || value < 1 || value > 12)) fail('Bitte die Anzeigemonate prüfen.')
  const asset_path = input.asset_path || null
  if (asset_path !== null && (typeof asset_path !== 'string' || !ASSET.test(asset_path))) fail('Bitte eine Datei aus der Bildschirmablage wählen.')
  if (['image','pdf'].includes(type) && !asset_path) fail('Bitte zuerst die Datei hochladen.')
  if (type === 'pdf' && !asset_path.endsWith('.pdf')) fail('Für diese Infoseite wird eine PDF benötigt.')
  if (type === 'image' && asset_path.endsWith('.pdf')) fail('Für diese Infoseite wird ein Bild benötigt.')
  if (type === 'checklist' && !items.length) fail('Die Checkliste benötigt mindestens einen Kontrollpunkt.')
  const out = { type, title: text(input.title, 160, true), body: text(input.body, 4000), items, asset_path,
    enabled: boolean(input.enabled ?? false), valid_from: date(input.valid_from), valid_until: date(input.valid_until),
    months: [...new Set(months)].sort((a,b) => a-b), duration_seconds: number(input.duration_seconds ?? 30, 10, 180, true), position: number(input.position ?? 0, 0, 10000, true) }
  if (out.valid_from && out.valid_until && out.valid_until < out.valid_from) fail('Das Ende der Anzeige liegt vor ihrem Beginn.')
  return out
}
export function berlinDay(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {timeZone:'Europe/Berlin',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now)
  return ['year','month','day'].map(type => parts.find(part => part.type === type).value).join('-')
}
export function isSlideActive(slide, day) {
  return slide.enabled === true && (!slide.valid_from || slide.valid_from <= day) && (!slide.valid_until || slide.valid_until >= day) && (!(slide.months || []).length || slide.months.includes(Number(day.slice(5,7))))
}
export function settingsPayload(input) {
  onlyKeys(input, ['holidays','presentation'])
  if (!Array.isArray(input.holidays) || input.holidays.length > 100) fail('Bitte die Betriebsruhe-Zeiten prüfen.')
  const holidays = input.holidays.map(entry => {
    onlyKeys(entry, ['start','end','label'])
    const parse = value => typeof value === 'string' && value.length === 10 ? date(value) : timestamp(value)
    const start = parse(entry.start), end = parse(entry.end)
    if (!start || !end || Date.parse(end) < Date.parse(start)) fail('Bitte Beginn und Ende der Betriebsruhe prüfen.')
    return { start, end, label: text(entry.label, 150, true) }
  })
  const presentation = input.presentation || {}
  onlyKeys(presentation, ['mode','paused','slide_id'])
  return { holidays, presentation: { mode: enumValue(presentation.mode, ['split','full'], 'split'), paused: boolean(presentation.paused ?? false), slide_id: presentation.slide_id ? id(presentation.slide_id) : null } }
}
export function advanceJob(current, input, actor, now) {
  const operation = enumValue(input.operation, ['start','pause','complete','quantity'])
  if (current.work_state === 'done') fail('Dieses Fertigungslos ist bereits abgeschlossen. Die Planung kann es bei Bedarf wieder öffnen.')
  if (operation === 'quantity') return { completed_quantity: number(input.completed_quantity, 0, current.quantity ?? 10000, true) }
  if (operation === 'start') return { work_state: 'working' }
  if (operation === 'pause') return { work_state: 'paused' }
  const quantity = input.completed_quantity == null ? current.quantity : number(input.completed_quantity, 0, current.quantity ?? 10000, true)
  if (current.quantity !== null && quantity !== null && quantity < current.quantity) fail('Für Teilmengen bitte „Menge melden“ verwenden. Der Schritt ist noch nicht vollständig erledigt.')
  const phases = PHASES[current.workflow_type]
  const next = phases[phases.indexOf(current.phase) + 1]
  const history = [...(current.step_history || []), { phase: current.phase, completed_at: now.toISOString(), completed_by: actor.name, completed_quantity: quantity }]
  if (history.length > 1000) fail('Zu viele Rückmeldungen. Bitte das Fertigungslos prüfen.')
  return { phase: next || current.phase, work_state: next ? 'waiting' : 'done', completed_quantity: next ? null : quantity, step_history: history }
}
