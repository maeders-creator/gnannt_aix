import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import React from 'react'
import Renderer, { act } from 'react-test-renderer'
import { berlinToday } from '../src/productionModel.mjs'

const directory = mkdtempSync(path.resolve('tests/.production-workspace-test-'))
const compiled = await build({ entryPoints: ['src/ProductionWorkspace.jsx'], bundle: true, write: false, format: 'cjs', platform: 'node', jsx: 'automatic', external: ['react', 'react/jsx-runtime'], loader: { '.css': 'empty' } })
const filename = path.join(directory, 'workspace.cjs')
writeFileSync(filename, compiled.outputFiles[0].text)
const module = createRequire(import.meta.url)(filename)
const Workspace = module.default
process.on('exit', () => rmSync(directory, { recursive: true, force: true }))

const project = { id: 8, projekt: 'Testauftrag', kunde: 'Testkunde', status: 'PRODUKTION', lead: 'Testperson', termin: '2027-02-15' }
const job = { id: 'b555125e-1f91-4aeb-9869-e2d8abf1ec35', revision: 3, project_id: 8, title: 'Erdgeschoss', workflow_type: 'inhouse', phase: 'glazing', work_state: 'waiting', owner: 'Testperson', quantity: 8, completed_quantity: 2, planned_start: '2027-02-01', planned_end: '2027-02-10', delivery_date: '2027-02-12', assembly_start: '2027-02-15', assembly_end: '2027-02-16', planned_hours: 12, readiness: { measurement: 'ready', drawings: 'ready', material: 'ready', glass: 'ready', finish: 'ready' }, step_history: [] }
const slide = { id: '4efc6e2b-83b6-489a-9c95-ab45a8e14298', revision: 2, type: 'checklist', title: 'Testkontrolle', body: 'Bestehende Kontrollpunkte', items: [{ id: 'check-a', text: 'Kontrollpunkt A', owner: 'Testperson', detail: 'Details' }], asset_path: null, enabled: true, valid_from: null, valid_until: null, months: [], position: 0, duration_seconds: 30 }
const base = { projects: [project], jobs: [job], issues: [], slides: [], checklist_runs: [], settings: { revision: 1, holidays: [], presentation: { mode: 'split', paused: false, slide_id: null } }, actor: { id: 'test-actor', name: 'Testperson', role: 'planner' } }
const text = node => typeof node === 'string' ? node : node?.children?.map(text).join('') || ''
const button = (root, label) => root.findAllByType('button').find(node => text(node).includes(label))
const field = (root, label, type = 'input') => root.findAllByType('label').find(node => text(node).startsWith(label)).findByType(type)
const click = async node => { assert.ok(node, 'Control exists'); await act(async () => node.props.onClick()) }
const enter = async (node, value) => act(async () => node.props.onChange({ target: { value } }))
const submit = async node => act(async () => node.props.onSubmit({ preventDefault() {} }))
function environment() {
  globalThis.window = { innerWidth: 1920, innerHeight: 1080, addEventListener() {}, removeEventListener() {} }
  globalThis.document = { activeElement: null, hidden: false, addEventListener() {}, removeEventListener() {}, documentElement: {} }
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async () => {} }, onLine: true } })
}
async function render(snapshot, client, extra = {}) {
  environment()
  const { overview = false, ...props } = extra
  let view
  await act(async () => { view = Renderer.create(React.createElement(Workspace, { snapshot, client, onRefresh: async () => {}, online: true, ...props })) })
  if (!overview) await click(button(view.root, 'Aufträge bearbeiten'))
  return view
}

test('production opens with the 16:9 overview, preserves data freshness, and keeps editing one tap away', async () => {
  let screenOpens = 0
  const view = await render(base, { call: async () => { throw new Error('Viewing must not write data') } }, { overview: true, lastUpdated: new Date(), dataError: 'Aktualisierung fehlgeschlagen', onOpenScreen: () => { screenOpens++ } })
  const root = view.root
  assert.equal(button(root, 'Übersicht 16:9').props['aria-pressed'], true)
  assert.ok(root.findByProps({ className: 'pw-overview-display' }))
  assert.match(text(root), /Testauftrag/)
  assert.match(text(root), /Aktualisierung fehlgeschlagen/)
  assert.match(text(root), /Datenstand:/)
  assert.equal(button(root, 'Arbeit starten'), undefined)
  await click(button(root, 'TV-Ansicht 16:9'))
  assert.equal(screenOpens, 1)
  await click(button(root, 'Aufträge bearbeiten'))
  assert.ok(button(root, 'Arbeit starten'))
  assert.equal(root.findAllByProps({ className: 'pw-overview-display' }).length, 0)
  await click(button(root, 'Übersicht 16:9'))
  assert.ok(root.findByProps({ className: 'pw-overview-display' }))
  await act(async () => view.unmount())
})

test('completed projects stay visible only while a production lot or issue remains open', async () => {
  const completedProject = { ...project, status: 'ERLEDIGT' }
  const completedJob = { ...job, work_state: 'done' }
  const openIssue = { id: 'open-point', project_id: project.id, job_id: job.id, title: 'Rückfrage', severity: 'risk', state: 'open' }
  const cases = [
    { jobs: [job], issues: [], visible: true },
    { jobs: [completedJob], issues: [openIssue], visible: true },
    { jobs: [], issues: [{ ...openIssue, job_id: null }], visible: true },
    { jobs: [completedJob], issues: [{ ...openIssue, state: 'resolved' }], visible: false },
    { jobs: [], issues: [], visible: false },
  ]
  for (const scenario of cases) {
    const view = await render({ ...base, projects: [completedProject], jobs: scenario.jobs, issues: scenario.issues }, { call: async () => { throw new Error('No write expected') } })
    const cards = view.root.findAllByType('button').filter(node => node.props.className?.split(' ').includes('pw-job-card'))
    assert.equal(cards.length, Number(scenario.visible))
    if (scenario.visible) assert.match(text(cards[0]), /Auftrag abgeschlossen · Fertigung\/Punkt noch offen/)
    await act(async () => view.unmount())
  }
})

test('service jobs use the assembly window for card dates, order, and planning filters', async () => {
  const projects = [
    { ...project, id: 8, projekt: 'Beispielauftrag Montagezeitraum', termin: '2027-04-01' },
    { ...project, id: 9, projekt: 'Beispielauftrag Eigenfertigung', termin: '2027-04-01' },
    { ...project, id: 10, projekt: 'Beispielauftrag Montagefrist', termin: '2027-04-01' },
    { ...project, id: 11, projekt: 'Beispielauftrag ohne Montageplanung', termin: '2027-04-01' },
  ]
  const jobs = [
    { ...job, id: 'service-window', project_id: 8, workflow_type: 'service', phase: 'installation', planned_start: null, planned_end: null, assembly_start: '2026-12-14', assembly_end: '2026-12-20' },
    { ...job, id: 'inhouse-planned', project_id: 9, planned_start: '2026-12-15', planned_end: '2026-12-16' },
    { ...job, id: 'service-end-only', project_id: 10, workflow_type: 'service', phase: 'installation', planned_start: null, planned_end: null, assembly_start: null, assembly_end: '2026-12-20' },
    { ...job, id: 'service-unplanned', project_id: 11, workflow_type: 'service', phase: 'installation', assembly_start: null, assembly_end: null },
  ]
  const view = await render({ ...base, projects, jobs }, { call: async () => { throw new Error('No write expected') } })
  const cards = () => view.root.findAllByType('button').filter(node => node.props.className?.split(' ').includes('pw-job-card'))
  assert.match(text(cards()[0]), /Beispielauftrag Montagezeitraum/)
  assert.match(text(cards()[0]), /Montage: 14\.12 – 20\.12/)
  assert.match(text(cards()[1]), /Beispielauftrag Eigenfertigung/)
  assert.match(text(cards()[1]), /Fertig: 16\.12/)
  assert.match(text(cards()[2]), /Montage bis: 20\.12/)
  await enter(view.root.findByProps({ 'aria-label': 'Fertigung filtern' }), 'unplanned')
  assert.equal(cards().length, 1)
  assert.match(text(cards()[0]), /Beispielauftrag ohne Montageplanung/)
  await act(async () => view.unmount())
})

test('four-week navigation crosses the year boundary to weeks 5 and 6 and shows full assembly windows', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-08T12:00:00Z') })
  const projects = [{ ...project, projekt: 'Beispielauftrag Montagefenster' }, { ...project, id: 9, projekt: 'Beispielauftrag Montagefrist' }]
  const service = { ...job, workflow_type: 'service', phase: 'installation', planned_start: null, planned_end: null, delivery_date: null }
  const jobs = [
    { ...service, assembly_start: '2027-02-01', assembly_end: '2027-02-07' },
    { ...service, id: 'service-end-only', project_id: 9, assembly_start: null, assembly_end: '2027-02-14' },
  ]
  const view = await render({ ...base, projects, jobs }, { call: async () => { throw new Error('No write expected') } })
  const plan = view.root.findByProps({ className: 'pw-week-plan' })
  const weeks = () => plan.findAllByProps({ className: 'pw-week' })
  assert.match(text(plan), /07\.12\.2026 – 03\.01\.2027/)
  assert.match(text(weeks()[0].findByType('h4')), /^KW 50 /)
  assert.equal(button(plan, 'Aktuelle Wochen').props.disabled, true)
  await click(button(plan, 'Weiter'))
  assert.match(text(plan), /04\.01\.2027 – 31\.01\.2027/)
  assert.match(text(weeks()[0].findByType('h4')), /^KW 1 /)
  await click(button(plan, 'Weiter'))
  assert.match(text(weeks()[0].findByType('h4')), /^KW 5 /)
  assert.match(text(weeks()[0]), /Montage · 01\.02 – 07\.02/)
  assert.match(text(weeks()[1].findByType('h4')), /^KW 6 /)
  assert.match(text(weeks()[1]), /Montage · bis 14\.02/)
  await click(button(plan, 'Zurück'))
  assert.match(text(weeks()[0].findByType('h4')), /^KW 1 /)
  await click(button(plan, 'Aktuelle Wochen'))
  assert.match(text(weeks()[0].findByType('h4')), /^KW 50 /)
  assert.equal(button(plan, 'Aktuelle Wochen').props.disabled, true)
  await act(async () => view.unmount())
})

test('staff actions update only the selected job and carry its revision; planning controls remain unavailable', async () => {
  const calls = []
  let refreshes = 0
  const view = await render({ ...base, actor: { name: 'Testperson', role: 'staff' } }, { call: async (action, input) => { calls.push({ action, input }); return { ...job, revision: 4 } } }, { onRefresh: async () => { refreshes++ } })
  const root = view.root
  assert.equal(button(root, 'Planung bearbeiten'), undefined)
  assert.equal(button(root, 'Bildschirminhalte'), undefined)
  await click(button(root, 'Arbeit starten'))
  assert.deepEqual(calls[0], { action: 'job-action', input: { id: job.id, revision: 3, operation: 'start' } })
  await click(button(root, 'Schritt fertig'))
  assert.deepEqual(calls[1], { action: 'job-action', input: { id: job.id, revision: 3, operation: 'complete' } })
  assert.equal(calls.some(call => call.action.includes('project')), false)
  assert.equal(refreshes, 2)
  await act(async () => view.unmount())
})

test('legacy orders start without invented production dates; failed save retains the complete edit', async () => {
  const calls = []
  let fail = true
  const view = await render({ ...base, jobs: [] }, { call: async (action, input) => { calls.push({ action, input }); if (fail) throw new Error('Speichern fehlgeschlagen'); return { ...input.payload, id: input.id, revision: 1 } } })
  const root = view.root
  await click(button(root, 'Planung anlegen'))
  assert.equal(field(root, 'Werkstatt fertig').props.value, '')
  assert.equal(field(root, 'Auftragsart', 'select').props.value, '')
  await submit(root.findAllByType('form')[0])
  assert.equal(calls.length, 0)
  await enter(field(root, 'Auftragsart', 'select'), 'inhouse')
  await enter(field(root, 'Los / Bauabschnitt'), 'Erster Bauabschnitt')
  await enter(field(root, 'Werkstatt fertig'), '2027-02-12')
  await submit(root.findAllByType('form')[0])
  assert.equal(calls.length, 1)
  assert.equal(field(root, 'Los / Bauabschnitt').props.value, 'Erster Bauabschnitt')
  assert.ok(root.findAll(node => node.props.role === 'alert').some(node => text(node).includes('Speichern fehlgeschlagen')))
  fail = false
  await submit(root.findAllByType('form')[0])
  assert.equal(calls[1].action, 'job-save')
  assert.equal(calls[1].input.revision, 0)
  assert.equal(calls[1].input.payload.project_id, 8)
  assert.equal(calls[1].input.payload.planned_end, '2027-02-12')
  assert.equal(calls[1].input.payload.delivery_date, null)
  assert.equal(calls[1].input.payload.assembly_start, null)
  assert.equal(calls[1].input.payload.readiness.glass, 'unchecked')
  assert.equal(root.findAllByProps({ className: 'pw-editor' }).length, 0)
  await act(async () => view.unmount())
})

test('changed checklist revisions do not display old confirmations and checks use the current run revision', async () => {
  const calls = []
  const run = { id: 'run', slide_id: slide.id, day: berlinToday(), revision: 4, slide_revision: 1, checks: { 'check-a': { done: true, by: 'Old person', at: new Date().toISOString() } } }
  const view = await render({ ...base, actor: { name: 'Testperson', role: 'staff' }, slides: [slide], checklist_runs: [run] }, { call: async (action, input) => { calls.push({ action, input }); return {} } })
  const root = view.root
  await click(button(root, 'Checklisten'))
  const checkbox = root.findAllByType('input').find(node => node.props.type === 'checkbox')
  assert.equal(checkbox.props.checked, false)
  assert.equal(text(root).includes('Old person'), false)
  await act(async () => checkbox.props.onChange({ target: { checked: true } }))
  assert.deepEqual(calls[0], { action: 'checklist-check', input: { slide_id: slide.id, day: berlinToday(), revision: 4, item_id: 'check-a', done: true } })
  await act(async () => view.unmount())
})

test('editing an information page preserves stable checklist IDs and sends full payload with revision', async () => {
  const calls = []
  const view = await render({ ...base, slides: [slide] }, { call: async (action, input) => { calls.push({ action, input }); return { ...input.payload, id: input.id, revision: 3 } } })
  const root = view.root
  await click(button(root, 'Bildschirminhalte'))
  await click(button(root, 'Bearbeiten'))
  await enter(field(root, 'Überschrift'), 'Überarbeitete Kontrolle')
  await submit(root.findAllByType('form')[0])
  assert.equal(calls[0].action, 'slide-save')
  assert.equal(calls[0].input.revision, 2)
  assert.equal(calls[0].input.payload.items[0].id, 'check-a')
  assert.equal(calls[0].input.payload.items[0].text, 'Kontrollpunkt A')
  assert.equal(calls[0].input.payload.title, 'Überarbeitete Kontrolle')
  assert.equal(calls[0].input.payload.enabled, true)
  assert.equal(calls[0].input.payload.type, 'checklist')
  await act(async () => view.unmount())
})

test('offline controls cannot send changes, and rapid duplicate actions submit only once', async () => {
  let calls = 0
  const offline = await render(base, { call: async () => { calls++; return {} } }, { online: false })
  assert.equal(button(offline.root, 'Arbeit starten').props.disabled, true)
  await click(button(offline.root, 'Arbeit starten'))
  assert.equal(calls, 0)
  await act(async () => offline.unmount())
  let release
  const view = await render(base, { call: async () => { calls++; return new Promise(resolve => { release = resolve }) } })
  await act(async () => {
    button(view.root, 'Arbeit starten').props.onClick()
    button(view.root, 'Arbeit starten').props.onClick()
  })
  assert.equal(calls, 1)
  await act(async () => { release({ ...job, revision: 4 }); await Promise.resolve() })
  await act(async () => view.unmount())
})

test('Berlin date inputs are independent of device timezone and reject the missing DST hour', () => {
  assert.equal(module.berlinInputToIso('2026-12-24T12:00'), '2026-12-24T11:00:00.000Z')
  assert.equal(module.berlinInputToIso('2026-07-14T12:00'), '2026-07-14T10:00:00.000Z')
  assert.equal(module.berlinInput('2026-12-24T11:00:00Z'), '2026-12-24T12:00')
  assert.throws(() => module.berlinInputToIso('2027-03-28T02:30'), /Zeitumstellung/)
})
