import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, Monitor, RefreshCw, LogIn } from 'lucide-react'
import ProductionScreen from './ProductionScreen.jsx'
import ProductionWorkspace from './ProductionWorkspace.jsx'
import { createProductionClient, SCREEN_TOKEN_KEY } from './productionClient.mjs'
import { plannerCalculatorLogin } from './Calculator.jsx'
import { MONTEUR_SESSION, readMonteurToken } from './monteurApi.js'
import './productionRoute.css'

const PLANNER_SESSION = 'gnannt_planner_session_v1'
function readStorage(storage, key) { try { return storage.getItem(key) || '' } catch { return '' } }
function plannerSession() {
  const value = readStorage(sessionStorage, PLANNER_SESSION)
  const expiry = Number(value.split('.')[1])
  return expiry > Date.now() ? value : ''
}

export default function ProductionRoute({ mode = 'workspace' }) {
  const isScreen = mode === 'screen'
  const [planner, setPlanner] = useState(plannerSession)
  const [staff, setStaff] = useState(() => { try { return readMonteurToken() || '' } catch { return '' } })
  const [screenToken, setScreenToken] = useState(() => readStorage(localStorage, SCREEN_TOKEN_KEY))
  const [snapshot, setSnapshot] = useState(null)
  const [lastUpdated, setLastUpdated] = useState(null)
  const [online, setOnline] = useState(navigator.onLine)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(false)
  const [password, setPassword] = useState('')
  const [pairCode, setPairCode] = useState('')
  const [showPlannerLogin, setShowPlannerLogin] = useState(false)
  const [screenLaunchBlocked, setScreenLaunchBlocked] = useState(false)
  const request = useRef(0)
  const submitting = useRef(false)
  const client = useMemo(() => createProductionClient(isScreen ? { screenToken } : { plannerSession: planner, staffToken: planner ? '' : staff }), [isScreen, screenToken, planner, staff])
  const hasAccess = isScreen ? Boolean(screenToken) : Boolean(planner || staff)
  const load = useCallback(async () => {
    if (!hasAccess) return null
    const version = ++request.current
    setLoading(true)
    try {
      const data = await client.snapshot()
      if (version === request.current) { setSnapshot(data); setLastUpdated(new Date()); setError('') }
      return data
    } catch (problem) {
      if (version !== request.current) return null
      setError(problem.message || 'Die Daten konnten nicht aktualisiert werden.')
      if (problem.status === 401) {
        setSnapshot(null)
        if (isScreen) { try { localStorage.removeItem(SCREEN_TOKEN_KEY) } catch {} setScreenToken('') }
        else if (planner) { try { sessionStorage.removeItem(PLANNER_SESSION) } catch {} setPlanner(''); setShowPlannerLogin(true) }
        else if (staff) { try { localStorage.removeItem(MONTEUR_SESSION) } catch {} setStaff(''); setShowPlannerLogin(true) }
      }
      return null
    } finally { if (version === request.current) setLoading(false) }
  }, [hasAccess, client, isScreen, planner, staff])
  const refreshWorkspace = useCallback(async () => {
    const data = await load()
    if (!data) throw new Error('Der neue Datenstand konnte noch nicht geladen werden. Bitte aktualisieren, bevor du weiterarbeitest.')
    return data
  }, [load])
  useEffect(() => {
    load()
    const refresh = () => { if (!document.hidden && navigator.onLine) load() }
    const connectivity = () => { setOnline(navigator.onLine); if (navigator.onLine) refresh() }
    const timer = setInterval(refresh, 15000)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('online', connectivity)
    window.addEventListener('offline', connectivity)
    return () => { ++request.current; clearInterval(timer); window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', refresh); window.removeEventListener('online', connectivity); window.removeEventListener('offline', connectivity) }
  }, [load])
  const goPortal = () => { window.location.hash = staff && !planner ? '#monteur' : '#buero' }
  const showRouteHeader = isScreen || !snapshot || showPlannerLogin
  const openScreen = () => {
    const url = new URL(window.location.href)
    url.hash = '#screen'
    const screen = window.open(url.href, 'gnannt-production-screen')
    setScreenLaunchBlocked(!screen)
    screen?.focus()
  }
  const run = async action => {
    if (submitting.current) return
    submitting.current = true; setBusy(true); setError('')
    try { await action() } catch (problem) { setError(problem.message || 'Bitte erneut versuchen.') }
    finally { submitting.current = false; setBusy(false) }
  }
  const storeScreen = data => {
    if (!data?.token) throw new Error('Der Bildschirm konnte nicht verbunden werden.')
    try { localStorage.setItem(SCREEN_TOKEN_KEY, data.token) } catch { throw new Error('Der Browser kann den Bildschirmzugang nicht speichern. Bitte lokale Speicherung zulassen.') }
    setScreenToken(data.token); setPairCode('')
  }
  const pairScreen = event => {
    event.preventDefault()
    run(async () => storeScreen(await createProductionClient().call('screen-pair', { code: pairCode.toUpperCase().replace(/[^A-Z0-9]/g, '') })))
  }
  const connectThisScreen = () => run(async () => {
    const source = createProductionClient({ plannerSession: planner })
    const pairing = await source.call('screen-pair-create', { name: 'Produktionsbildschirm' })
    storeScreen(await createProductionClient().call('screen-pair', { code: pairing.code }))
  })
  const login = event => {
    event.preventDefault()
    run(async () => {
      const session = await plannerCalculatorLogin('Planer', password)
      try { sessionStorage.setItem(PLANNER_SESSION, session) } catch {}
      setPlanner(session); setPassword(''); setShowPlannerLogin(false)
    })
  }
  if (isScreen && screenToken && snapshot) return <ProductionScreen snapshot={snapshot} lastUpdated={lastUpdated} online={online} error={error} onExit={goPortal} onRefresh={load}/>

  return <main className="production-route">
    {showRouteHeader && <header className="production-route-header"><div className="production-route-brand"><img src="/gnannt-logo.png" alt="Gnannt"/><div><h1>{isScreen ? 'Produktionsbildschirm' : 'Produktionscockpit'}</h1><p>{isScreen ? 'Aufträge · Wochenplanung · aktuelle Informationen' : snapshot?.actor ? 'Angemeldet als ' + snapshot.actor.name : 'Fertigung · Planung · Rückmeldungen'}</p></div></div><div className="production-route-tools"><button onClick={goPortal}><ArrowLeft size={17}/> Portal</button>{!isScreen && <button onClick={openScreen}><Monitor size={17}/> TV-Ansicht 16:9</button>}{!isScreen && snapshot?.actor?.role === 'staff' && <button onClick={() => setShowPlannerLogin(true)}><LogIn size={17}/> Planer anmelden</button>}{hasAccess && <button aria-label="Daten aktualisieren" disabled={loading} onClick={load}><RefreshCw size={17}/></button>}</div></header>}
    {screenLaunchBlocked && <div className="production-route-message" role="status">Der Browser hat das neue Fenster blockiert. <a href="#screen" target="gnannt-production-screen">TV-Ansicht 16:9 in einem eigenen Tab öffnen</a>. Die Bedienansicht bleibt hier geöffnet.</div>}
    {!online && <div className="production-route-message" role="status">Offline · Der zuletzt geladene Stand bleibt sichtbar. Zum Speichern bitte wieder verbinden.</div>}
    {error && <div className="production-route-message production-route-error" role="alert">{error}</div>}
    {isScreen && !screenToken ? <section className="production-route-login"><Monitor size={34}/><h2>Bildschirm verbinden</h2><p>Im Portal am Tablet unter <strong>Produktion → Bildschirminhalte</strong> einen Verbindungscode erzeugen und hier eingeben.</p><form onSubmit={pairScreen}><label>Verbindungscode<input autoComplete="off" autoCapitalize="characters" spellCheck={false} required minLength={12} maxLength={18} value={pairCode} onChange={event => setPairCode(event.target.value)} placeholder="Code vom Tablet"/></label><button className="production-route-primary" disabled={busy || !online}>{busy ? 'Verbinde…' : 'Bildschirm verbinden'}</button></form>{planner && <div className="production-route-same-device"><p>Der Planer ist bereits in diesem Browser angemeldet.</p><button disabled={busy || !online} onClick={connectThisScreen}>Diesen Bildschirm direkt verbinden</button></div>}<p className="production-route-small">Der Zugang erlaubt ausschließlich die Anzeige. Bearbeitet wird am Tablet oder Büro-PC.</p></section> : !isScreen && (!hasAccess || showPlannerLogin) ? <section className="production-route-login"><h2>Planer anmelden</h2><p>Verwende deinen bisherigen Planer-Zugang. Mitarbeiter öffnen die Produktion über ihren persönlichen Portalzugang.</p><form onSubmit={login}><label>Benutzername<input value="Planer" readOnly autoComplete="username"/></label><label>Passwort<input type="password" autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} required/></label><button className="production-route-primary" disabled={busy || !online}>{busy ? 'Anmeldung läuft…' : 'Anmelden'}</button>{hasAccess && <button type="button" onClick={() => setShowPlannerLogin(false)}>Zurück</button>}</form></section> : snapshot ? <><ProductionWorkspace snapshot={snapshot} client={client} lastUpdated={lastUpdated} dataError={error} onRefresh={refreshWorkspace} onOpenScreen={openScreen} onGoPortal={goPortal} onPlannerLogin={snapshot.actor?.role === 'staff' ? () => setShowPlannerLogin(true) : undefined} online={online} onOpenProject={project => { try { sessionStorage.setItem('gnannt_open_project_v1', String(project.id)) } catch {} goPortal() }}/></> : <section className="production-route-login"><h2>{loading ? 'Aufträge werden geladen…' : 'Verbindung prüfen'}</h2><p>Die Aufträge werden aus dem Gnannt-Portal übernommen.</p><button onClick={load} disabled={loading || !online}>Erneut laden</button></section>}
  </main>
}
