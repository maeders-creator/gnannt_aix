import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, ArrowLeft, Check, Clock3, CloudOff, Maximize, RefreshCw, ShieldCheck } from 'lucide-react'
import { activeSlides, berlinToday, getProductionRows, getProductionWeeks, PHASE_LABELS } from './productionModel.mjs'
import './productionScreen.css'

const WORK_STATES = { waiting: 'Wartet', working: 'Läuft', paused: 'Unterbrochen', done: 'Fertig' }
const WORKFLOW_LABELS = { inhouse: 'Eigenfertigung', purchase: 'Zukauf', service: 'Service / Montage' }
const WEEK_TYPES = { production: 'Fertigung', delivery: 'Lieferung', assembly: 'Montage', legacy: 'Bestandstermin' }
const ROW_PAGE_SECONDS = 24
const WEEK_WINDOW_SECONDS = 32
const SCREEN_WIDTH = 1920
const SCREEN_HEIGHT = 1080

function safeDate(value) {
  if (!value) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

function dayLabel(value, year = false) {
  if (!value) return 'Offen'
  const date = safeDate(/^\d{4}-\d{2}-\d{2}$/.test(String(value)) ? `${value}T12:00:00Z` : value)
  if (!date) return 'Offen'
  return date.toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', ...(year ? { year: 'numeric' } : {}) })
}

function dayRangeLabel(start, end) {
  if (!start || !end || start === end) return dayLabel(start || end)
  if (start.slice(0, 7) === end.slice(0, 7)) return `${start.slice(8, 10)}.–${dayLabel(end)}`
  const acrossYears = start.slice(0, 4) !== end.slice(0, 4)
  return `${dayLabel(start, acrossYears)}–${dayLabel(end, acrossYears)}`
}

function timeLabel(value) {
  const date = safeDate(value)
  return date ? date.toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' }) : ''
}

function issueDeadline(value, today) {
  const date = safeDate(value)
  if (!date) return 'Frist offen'
  const day = berlinToday(date)
  return `${day === today ? 'Heute' : dayLabel(date)} · ${timeLabel(date)}`
}

function useScreenSize(frameRef) {
  const read = () => {
    const node = frameRef.current
    if (node?.clientWidth && node?.clientHeight) return { width: node.clientWidth, height: node.clientHeight }
    return typeof window === 'undefined' ? { width: SCREEN_WIDTH, height: SCREEN_HEIGHT } : { width: window.innerWidth, height: window.innerHeight }
  }
  const [size, setSize] = useState(read)
  useLayoutEffect(() => {
    const changed = () => setSize(read())
    changed()
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(changed) : null
    if (frameRef.current) observer?.observe(frameRef.current)
    window.addEventListener('resize', changed)
    return () => { observer?.disconnect(); window.removeEventListener('resize', changed) }
  }, [])
  return size
}

function usePage(count, seconds, enabled = true) {
  const [page, setPage] = useState(0)
  useEffect(() => { setPage(current => current >= count ? 0 : current) }, [count])
  useEffect(() => {
    if (!enabled || count <= 1) return
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return
      setPage(current => (current + 1) % count)
    }, seconds * 1000)
    return () => clearInterval(timer)
  }, [count, seconds, enabled])
  return count ? page % count : 0
}

function textParts(value, limit = 340) {
  const text = String(value || '').trim()
  if (!text) return []
  const result = []
  let rest = text
  while (rest.length > limit) {
    const space = rest.lastIndexOf(' ', limit)
    const newline = rest.lastIndexOf('\n', limit)
    const cut = Math.max(space, newline) > limit / 2 ? Math.max(space, newline) : limit
    result.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut).trim()
  }
  if (rest) result.push(rest)
  return result
}

// Every paragraph and checklist item receives a page; long content is never
// silently clipped or presented in workshop-unreadable miniature text.
export function presentationPages(slides, compact = false) {
  return slides.flatMap(slide => {
    const type = slide.type || 'text'
    if (type === 'image' || type === 'pdf') return [{ key: `${slide.id}:media`, slide, body: '', items: [], part: 1, parts: 1 }]
    const items = Array.isArray(slide.items) ? slide.items : []
    const paragraphs = textParts(slide.body, compact ? 170 : 340)
    const groups = []
    if (items.length) {
      // Short introductions share the first page. Longer body text gets its own
      // pages, followed by item pages, so it remains legible from a distance.
      const shortIntro = paragraphs.length === 1 && paragraphs[0].length <= (compact ? 50 : 120) ? paragraphs[0] : ''
      if (!shortIntro) paragraphs.forEach(body => groups.push({ body, items: [] }))
      // The editor permits detailed instructions. Give those more space than
      // short role names, and split a single long point into readable parts.
      const fragments = items.flatMap(item => {
        const titles = textParts(item.text || item.title || 'Kontrollpunkt', compact ? 120 : 180)
        const details = textParts(item.detail, compact ? 140 : 210)
        const parts = titles.map(text => ({ ...item, text, detail: '' }))
        for (const detail of details) {
          const last = parts[parts.length - 1]
          if (last && !last.detail && last.text.length + detail.length <= (compact ? 165 : 230)) last.detail = detail
          else parts.push({ ...item, text: '', context: titles[0].length > 70 ? titles[0].slice(0, 67).trimEnd() + '…' : titles[0], detail })
        }
        return parts.map((part, index) => ({ ...part, continuation: index > 0 }))
      })
      let group = { body: shortIntro, items: [] }
      let used = shortIntro.length
      const flush = () => { if (group.items.length) groups.push(group); group = { body: '', items: [] }; used = 0 }
      for (const item of fragments) {
        const cost = Math.max(75, String(item.text || item.context || '').length + String(item.detail || '').length * 0.8 + String(item.owner || '').length + 38)
        if (group.items.length && (group.items.length >= (compact ? 2 : 4) || used + cost > (compact ? 190 : 310) || group.items.some(previous => previous.id === item.id))) flush()
        group.items.push(item)
        used += cost
      }
      flush()
    } else paragraphs.forEach(body => groups.push({ body, items: [] }))
    if (!groups.length) groups.push({ body: '', items: [] })
    return groups.map((group, index) => ({ ...group, key: `${slide.id}:${index}`, slide, part: index + 1, parts: groups.length }))
  })
}

function usePresentation(pages, settings) {
  const [current, setCurrent] = useState(0)
  const selectedRef = useRef(null)
  const signature = pages.map(page => page.key).join('|')
  const selectedId = settings?.slide_id || ''
  const paused = settings?.paused === true

  useEffect(() => {
    const target = pages.findIndex(page => String(page.slide.id) === String(selectedId))
    if (selectedRef.current !== selectedId) {
      selectedRef.current = selectedId
      setCurrent(target >= 0 ? target : 0)
    } else setCurrent(value => value >= pages.length ? 0 : value)
  }, [signature, selectedId])

  const index = pages.length ? current % pages.length : 0
  const duration = Math.max(10, Math.min(180, Number(pages[index]?.slide.duration_seconds) || 30))
  useEffect(() => {
    if (paused || pages.length < 2) return
    const timer = setTimeout(() => {
      if (typeof document !== 'undefined' && document.hidden) return
      setCurrent(value => (value + 1) % pages.length)
    }, duration * 1000)
    return () => clearTimeout(timer)
  }, [signature, index, paused, duration])

  // Resume a scheduled page change when a display that slept becomes visible.
  useEffect(() => {
    const resume = () => { if (!document.hidden && !paused && pages.length > 1) setCurrent(value => (value + 1) % pages.length) }
    document.addEventListener('visibilitychange', resume)
    return () => document.removeEventListener('visibilitychange', resume)
  }, [paused, signature])

  return { page: pages[index], index, duration, paused }
}

function mediaUrl(value, type) {
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:') return ''
    if (type === 'pdf') url.hash = 'toolbar=0&navpanes=0&view=FitH'
    return url.href
  } catch { return '' }
}

function InfoMedia({ slide }) {
  const [failed, setFailed] = useState(false)
  const url = mediaUrl(slide.asset_url, slide.type)
  useEffect(() => setFailed(false), [url])
  if (!url || failed) return <div className="pc-media-empty"><AlertTriangle aria-hidden="true" /><strong>Datei derzeit nicht verfügbar</strong><span>Datei am Tablet prüfen.</span></div>
  if (slide.type === 'pdf') return <iframe className="pc-info-pdf" title={slide.title || 'Information als PDF'} src={url} referrerPolicy="no-referrer" />
  return <img className="pc-info-image" src={url} alt={slide.title || 'Werkstattinformation'} onError={() => setFailed(true)} />
}

function InfoPresentation({ pages, presentation, runs, today }) {
  const { page, index, duration, paused } = usePresentation(pages, presentation)
  const slide = page?.slide
  const checks = (runs || []).find(run => String(run.slide_id) === String(slide?.id) && run.day === today && run.slide_revision === slide?.revision)?.checks || {}
  const checklistItems = Array.isArray(slide?.items) ? slide.items : []
  const confirmed = checklistItems.filter(item => checks[item.id]?.done === true).length
  const typeLabel = { text: 'Werkstattinformation', roles: 'Bereichsverantwortliche', checklist: 'Checkliste', image: 'Information', pdf: 'Dokument' }[slide?.type] || 'Werkstattinformation'

  return <aside className={`pc-info ${slide?.type === 'image' || slide?.type === 'pdf' ? 'pc-info--media' : ''}`} aria-label="Aktuelle Werkstattinformationen">
    <div className="pc-info-top"><span>Aktuelle Informationen</span><strong>{pages.length ? `${index + 1} / ${pages.length}` : '—'}</strong></div>
    {!page ? <div className="pc-info-empty"><ShieldCheck aria-hidden="true" /><h2>Noch keine aktuellen Informationen</h2><p>Infoseiten und Checklisten können am Tablet unter „Bildschirminhalte“ gepflegt werden.</p></div> : <div className="pc-slide" key={page.key}>
      <div className="pc-slide-caption">{typeLabel}{page.parts > 1 && <span>Teil {page.part} / {page.parts}</span>}</div>
      <h2 title={slide.title}>{slide.title || 'Information'}</h2>
      {(slide.type === 'image' || slide.type === 'pdf') ? <InfoMedia slide={slide} /> : <>
        {page.body && <p className="pc-slide-body">{page.body}</p>}
        {page.items.length > 0 && <ul className={`pc-slide-items ${slide.type === 'roles' ? 'pc-slide-items--roles' : ''}`}>{page.items.map((item, index) => {
          const check = checks[item.id]
          const done = slide.type === 'checklist' && check?.done === true
          return <li key={item.id || index} className={done ? 'is-checked' : ''}>
            {slide.type === 'checklist' && <span className="pc-check-state" aria-label={done ? 'Bestätigt' : 'Noch offen'}>{done ? <Check aria-hidden="true" /> : <span aria-hidden="true" />}</span>}
            <div className="pc-item-text">{item.continuation && <small className="pc-item-continuation">Fortsetzung</small>}<strong>{item.text || item.context || item.title || 'Kontrollpunkt'}</strong>{item.detail && <p>{item.detail}</p>}{slide.type !== 'roles' && item.owner && <small>Zuständig: {item.owner}</small>}{done && <small>Bestätigt{check.by ? `: ${check.by}` : ''}{check.at ? ` · ${timeLabel(check.at)}` : ''}</small>}</div>
            {slide.type === 'roles' && <b className="pc-role-owner">{item.owner || 'Zuordnung offen'}</b>}
          </li>
        })}</ul>}
      </>}
      {slide.type === 'checklist' && <div className="pc-check-summary"><span>Heute: {confirmed} von {checklistItems.length} bestätigt</span><small>Rückmeldung am Tablet</small></div>}
    </div>}
    <div className="pc-info-bottom"><span>{paused ? 'Seite am Tablet angehalten' : pages.length > 1 ? `Automatischer Wechsel · ${duration} s` : 'Aktuelle Information'}</span><span>{slide?.valid_until ? `Gültig bis ${dayLabel(slide.valid_until)}` : 'Gnannt intern'}</span></div>
  </aside>
}

function OrderRow({ row }) {
  const firstIssue = row.issues?.find(issue => issue.state !== 'resolved')
  const quantity = Number(row.quantity)
  const quantityKnown = row.quantity !== null && row.quantity !== undefined && Number.isFinite(quantity) && quantity > 0
  const completed = Number(row.completedQuantity)
  const completedKnown = row.completedQuantity !== null && row.completedQuantity !== undefined && Number.isFinite(completed)
  const hasAssembly = Boolean(row.assemblyStart || row.assemblyEnd)
  const showAssembly = hasAssembly && (row.workflowType === 'service' || !row.plannedEnd)
  const assemblyRange = row.assemblyStart && row.assemblyEnd && row.assemblyStart !== row.assemblyEnd
  const date = showAssembly ? dayRangeLabel(row.assemblyStart, row.assemblyEnd) : dayLabel(row.plannedEnd || row.deliveryDate || row.legacyDate)
  const dateLabel = showAssembly ? (assemblyRange ? 'Montagefenster' : 'Montage') : row.plannedEnd ? 'Werkstatt fertig' : row.deliveryDate ? 'Lieferung' : row.legacyDate ? 'Bestandstermin' : 'Noch ungeplant'

  return <div className={`pc-order pc-order--${row.urgency || 'unknown'}`}>
    <div className="pc-order-name"><strong title={row.title}>{row.title || 'Auftrag ohne Bezeichnung'}</strong>{row.subtitle && <span title={row.subtitle}>{row.subtitle}</span>}<small>{[WORKFLOW_LABELS[row.workflowType], row.owner || 'Verantwortung offen'].filter(Boolean).join(' · ')}</small>{row.project?.status === 'ERLEDIGT' && <small className="pc-order-reopened">Auftrag abgeschlossen · Fertigung / Punkt noch offen</small>}</div>
    <div className="pc-order-progress"><span className={`pc-phase pc-phase--${row.urgency === 'blocked' ? 'blocked' : row.workState || 'waiting'}`}>{row.phaseLabel || 'Arbeitsschritt offen'}</span><span className="pc-order-state">{row.urgency === 'blocked' ? 'Blockiert' : WORK_STATES[row.workState] || 'Status offen'}{quantityKnown ? ` · ${completedKnown ? completed : '—'} / ${quantity}` : ''}</span><small>{firstIssue?.title || row.readinessLabel || 'Freigaben noch nicht geprüft'}</small></div>
    <div className="pc-order-date"><strong>{date}</strong><span>{dateLabel}</span>{row.urgency === 'overdue' ? <b>Überfällig</b> : row.urgency === 'risk' || row.urgency === 'blocked' ? <b>Klärung nötig</b> : null}</div>
  </div>
}

function WeekCard({ week, page, today }) {
  const items = [...(week.holidays || []).map(holiday => ({ ...holiday, kind: 'holiday' })), ...(week.items || [])]
  const pages = Math.ceil(items.length / 2)
  const entries = items.slice((page % Math.max(1, pages)) * 2, (page % Math.max(1, pages)) * 2 + 2)
  return <section className={`pc-week ${week.start <= today && week.end >= today ? 'is-current' : ''}`} aria-label={`Kalenderwoche ${week.number}`}>
    <div className="pc-week-head"><strong>KW {week.number} <small>{week.year}</small></strong><span>{dayLabel(week.start)}–{dayLabel(week.end)}</span></div>
    <ul className="pc-week-items">{entries.map((item, index) => {
      if (item.kind === 'holiday') return <li className="pc-week-holiday" key={item.id || `holiday:${item.start}:${index}`}><strong title={item.label}>{item.label || 'Betriebsruhe'}</strong><span>{dayLabel(item.start)}{item.start?.includes('T') ? ` · ${timeLabel(item.start)}` : ''}{item.end && item.end !== item.start ? ` – ${dayLabel(item.end)}` : ''}</span></li>
      const start = item.date < week.start ? week.start : item.date
      const end = (item.endDate || item.date) > week.end ? week.end : (item.endDate || item.date)
      return <li key={`${item.id}:${item.type}:${index}`} className={`pc-week-item--${item.urgency || 'normal'}`}><span>{WEEK_TYPES[item.type] || 'Geplant'} · {dayRangeLabel(start, end)}</span><strong title={item.title}>{item.title || 'Auftrag'}</strong></li>
    })}</ul>
    {!items.length && <p className="pc-week-empty">Keine Termine eingeplant</p>}
    {pages > 1 && <small className="pc-week-more">{items.length} Einträge · Seite {(page % pages) + 1} / {pages}</small>}
  </section>
}

export default function ProductionScreen({ snapshot = {}, lastUpdated = null, online = true, error = '', onExit, onRefresh, embedded = false }) {
  const [now, setNow] = useState(() => new Date())
  const [screenNotice, setScreenNotice] = useState('')
  const [listHeight, setListHeight] = useState(null)
  const frameRef = useRef(null)
  const orderListRef = useRef(null)
  const size = useScreenSize(frameRef)
  const scale = Math.min(size.width / SCREEN_WIDTH, size.height / SCREEN_HEIGHT)
  const today = berlinToday(now)
  const rows = useMemo(() => getProductionRows(snapshot, now), [snapshot, today])
  const allWeeks = useMemo(() => getProductionWeeks(snapshot, now, 12), [snapshot, today])
  const slides = useMemo(() => activeSlides(snapshot.slides || [], now), [snapshot.slides, today])
  const presentation = snapshot.settings?.presentation || {}
  const fullPresentation = presentation.mode === 'full'
  const pages = useMemo(() => presentationPages(slides, !fullPresentation), [slides, fullPresentation])
  const rowLimit = listHeight ? Math.min(4, Math.max(1, Math.floor(listHeight / 142))) : 3
  const rowPages = Math.ceil(rows.length / rowLimit)
  const orderPage = usePage(rowPages, ROW_PAGE_SECONDS, !fullPresentation)
  const visibleRows = rows.slice(orderPage * rowLimit, orderPage * rowLimit + rowLimit)
  // Finish every entry page in a four-week window before advancing. Independent
  // window and entry timers can otherwise skip pages in a busy week indefinitely.
  const weekViews = useMemo(() => Array.from({ length: Math.ceil(allWeeks.length / 4) }, (_, window) => {
    const windowWeeks = allWeeks.slice(window * 4, window * 4 + 4)
    const count = Math.max(1, ...windowWeeks.map(week => Math.ceil(((week.items || []).length + (week.holidays || []).length) / 2)))
    return Array.from({ length: count }, (_, page) => ({ window, page, count }))
  }).flat(), [allWeeks])
  const weekViewIndex = usePage(weekViews.length, WEEK_WINDOW_SECONDS, !fullPresentation)
  const weekView = weekViews[weekViewIndex] || { window: 0, page: 0, count: 1 }
  const weekWindow = weekView.window
  const weeks = allWeeks.slice(weekWindow * 4, weekWindow * 4 + 4)
  const weekPage = weekView.page
  const projectsById = useMemo(() => new Map((snapshot.projects || []).map(project => [String(project.id), project])), [snapshot.projects])
  const openIssues = useMemo(() => (snapshot.issues || []).filter(issue => issue.state !== 'resolved'), [snapshot.issues])
  const urgent = useMemo(() => openIssues.filter(issue => issue.severity === 'blocked' || issue.severity === 'risk' || (issue.due_at && safeDate(issue.due_at)?.getTime() < now.getTime())).sort((a, b) => {
    const priority = { blocked: 0, risk: 1, info: 2 }
    return (priority[a.severity] ?? 2) - (priority[b.severity] ?? 2) || String(a.due_at || '9999').localeCompare(String(b.due_at || '9999'))
  }), [openIssues, now])
  const remainingIssues = openIssues.filter(issue => issue.id !== urgent[0]?.id).sort((a, b) => {
    const priority = { blocked: 0, risk: 1, info: 2 }
    return (priority[a.severity] ?? 2) - (priority[b.severity] ?? 2) || String(a.due_at || '9999').localeCompare(String(b.due_at || '9999'))
  })
  const alertSlots = urgent.length ? 2 : 3
  const alertPages = Math.max(1, Math.ceil(remainingIssues.length / alertSlots))
  const alertPage = usePage(alertPages, 20)
  // The most critical issue remains pinned. Additional issues rotate alongside it.
  const visibleIssues = [...(urgent.length ? [urgent[0]] : []), ...remainingIssues.slice(alertPage * alertSlots, (alertPage + 1) * alertSlots)]
  const activeProjectCount = new Set(rows.map(row => String(row.project?.id || row.job?.project_id || row.id))).size
  const runningCount = rows.filter(row => row.workState === 'working').length
  const unplannedCount = rows.filter(row => row.unplanned).length
  const lateCount = rows.filter(row => row.urgency === 'overdue').length
  const updated = safeDate(lastUpdated)
  const stale = updated && now.getTime() - updated.getTime() > 120000
  const connectionText = !online ? 'Offline' : error ? 'Aktualisierung fehlgeschlagen' : !updated ? 'Daten werden geladen' : stale ? 'Datenstand veraltet' : 'Aktuell'
  const dateText = now.toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin', weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' })

  useEffect(() => { const timer = setInterval(() => setNow(new Date()), 15000); return () => clearInterval(timer) }, [])
  useLayoutEffect(() => {
    const node = orderListRef.current
    if (!node || fullPresentation) return
    const measure = () => { const height = node.clientHeight; if (height > 0) setListHeight(height) }
    measure()
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    observer?.observe(node)
    window.addEventListener('resize', measure)
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure) }
  }, [fullPresentation])

  async function fullscreen() {
    setScreenNotice('')
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else if (document.documentElement.requestFullscreen) await document.documentElement.requestFullscreen()
      else setScreenNotice('Vollbild über den Browser aktivieren.')
    } catch { setScreenNotice('Vollbild über den Browser aktivieren.') }
  }

  return <div ref={frameRef} className={`production-screen-frame ${embedded ? 'production-screen-frame--embedded' : ''}`} style={{ '--pc-scale': scale }}><main className={`production-cockpit ${fullPresentation ? 'pc-presentation-full' : ''}`} aria-label="Gnannt Produktionscockpit">
    <header className="pc-header">
      <div className="pc-brand"><img src="/gnannt-logo.png" alt="Gnannt" /><div><p>Produktion &amp; Werkstatt</p><h1>Produktionscockpit</h1></div></div>
      <div className="pc-header-right"><div className="pc-clock"><span>{dateText}</span><strong>{timeLabel(now)}</strong></div>{!embedded && <div className="pc-maintenance">{onRefresh && <button type="button" onClick={onRefresh} aria-label="Produktionsdaten neu laden" title="Neu laden"><RefreshCw aria-hidden="true" /></button>}<button type="button" onClick={fullscreen} aria-label="Vollbild umschalten" title="Vollbild"><Maximize aria-hidden="true" /></button>{onExit && <button type="button" onClick={onExit} aria-label="Bildschirmansicht verlassen" title="Zurück"><ArrowLeft aria-hidden="true" /></button>}</div>}</div>
    </header>

    <div className="pc-summary" aria-label="Aktueller Auftragsüberblick"><div><strong>{activeProjectCount}</strong><span>offene Aufträge</span></div><div><strong>{runningCount}</strong><span>Arbeitsschritte laufen</span></div><div className={urgent.length ? 'pc-summary-attention' : ''}><strong>{urgent.length}</strong><span>dringende Punkte</span></div><div><strong>{unplannedCount}</strong><span>noch ungeplant</span>{lateCount > 0 && <small>{lateCount} überfällig</small>}</div></div>

    {visibleIssues.length > 0 && <section className={`pc-alerts ${urgent.length ? '' : 'pc-alerts--info'}`} aria-label={`${openIssues.length} offene Punkte, davon ${urgent.length} dringend`}><div className="pc-alerts-label"><AlertTriangle aria-hidden="true" /><strong>{urgent.length ? 'Heute klären' : 'Offene Punkte'}</strong><span>{openIssues.length} offen{alertPages > 1 && ` · ${alertPage + 1} / ${alertPages}`}</span></div><div className="pc-alert-items" data-count={visibleIssues.length}>{visibleIssues.map(issue => <article key={issue.id} className={`pc-alert pc-alert--${issue.severity}`}><strong title={issue.title}>{issue.title}</strong><p>{projectsById.get(String(issue.project_id))?.projekt || 'Betrieblicher Hinweis'}{issue.stage ? ` · ${PHASE_LABELS[issue.stage] || issue.stage}` : ''}</p><span>{issue.owner || 'Verantwortung offen'} · {issueDeadline(issue.due_at, today)}</span></article>)}</div></section>}

    {(error || !online || stale || screenNotice) && <div className={`pc-data-notice ${!online || error ? 'is-error' : ''}`} role="status">{(!online || error) && <CloudOff aria-hidden="true" />}<span>{screenNotice || (!online ? 'Offline. Die zuletzt geladenen Daten bleiben sichtbar.' : error || 'Die letzte erfolgreiche Aktualisierung liegt länger als zwei Minuten zurück.')}</span></div>}

    <div className="pc-content">
      {!fullPresentation && <div className="pc-production-column">
        <section className="pc-orders" aria-labelledby="pc-orders-heading"><div className="pc-panel-heading"><h2 id="pc-orders-heading">Jetzt &amp; als Nächstes</h2><span>{rows.length ? `${orderPage * rowLimit + 1}–${Math.min((orderPage + 1) * rowLimit, rows.length)} von ${rows.length} Aufträgen / Losen` : 'Offene Aufträge'}{rowPages > 1 && ` · Seite ${orderPage + 1} / ${rowPages}`}</span></div><div className="pc-order-columns" aria-hidden="true"><span>Auftrag / Fertigungslos</span><span>Arbeitsschritt &amp; Freigabe</span><span>Termin</span></div><div className="pc-order-list" ref={orderListRef}>{visibleRows.map(row => <OrderRow key={row.id} row={row} />)}{!rows.length && <div className="pc-orders-empty"><ShieldCheck aria-hidden="true" /><strong>{updated ? 'Keine offenen Aufträge vorhanden' : 'Auftragsdaten werden geladen'}</strong><p>{updated ? 'Neue Aufträge erscheinen nach dem Anlegen im Portal.' : 'Der letzte Datenstand wird nach erfolgreicher Verbindung angezeigt.'}</p></div>}</div><div className="pc-orders-footer"><span>{rowPages > 1 ? `Seitenwechsel alle ${ROW_PAGE_SECONDS} Sekunden` : 'Alle offenen Aufträge berücksichtigt'}</span><span>Rückmeldungen am Tablet</span></div></section>
      </div>}
      <InfoPresentation pages={pages} presentation={presentation} runs={snapshot.checklist_runs} today={today} />
    </div>

    {!fullPresentation && <section className="pc-planning" aria-labelledby="pc-planning-heading"><div className="pc-panel-heading"><h2 id="pc-planning-heading">Wochenplanung · KW {weeks[0]?.number}–{weeks.at(-1)?.number}</h2><span>12 Wochen Vorschau · Ansicht {weekWindow + 1} / {Math.ceil(allWeeks.length / 4)}{weekView.count > 1 && ` · Seite ${weekPage + 1} / ${weekView.count}`} · Wechsel alle {WEEK_WINDOW_SECONDS} s</span></div><div className="pc-week-grid">{weeks.map(week => <WeekCard key={week.start} week={week} page={weekPage} today={today} />)}</div></section>}

    <footer className="pc-footer"><span className={`pc-connection ${!online || error || stale ? 'is-stale' : updated ? 'is-current' : ''}`}><span aria-hidden="true" />{connectionText}</span><span><Clock3 aria-hidden="true" />Datenstand: {updated ? `${dayLabel(updated, true)} · ${timeLabel(updated)}` : 'noch nicht verfügbar'}</span><span>Bildschirm · reine Anzeige</span></footer>
  </main></div>
}
