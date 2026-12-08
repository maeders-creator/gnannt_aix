import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import React from 'react'
import Renderer, { act } from 'react-test-renderer'
import { berlinToday } from '../src/productionModel.mjs'

const directory = mkdtempSync(path.resolve('tests/.production-screen-'))
const compiled = await build({ entryPoints: ['src/ProductionScreen.jsx'], bundle: true, write: false, format: 'cjs', platform: 'node', jsx: 'automatic', external: ['react', 'react/jsx-runtime'], loader: { '.css': 'empty' } })
const filename = path.join(directory, 'screen.cjs')
writeFileSync(filename, compiled.outputFiles[0].text)
const { default: Screen, presentationPages } = createRequire(import.meta.url)(filename)
process.on('exit', () => rmSync(directory, { recursive: true, force: true }))
const text = node => (typeof node === 'string' ? node : node?.children?.map(text).join(' ') || '').replace(/\s+/g, ' ')

function environment() {
  globalThis.window = { innerWidth: 1920, innerHeight: 1080, addEventListener() {}, removeEventListener() {} }
  globalThis.document = { hidden: false, addEventListener() {}, removeEventListener() {}, documentElement: {} }
}

const baseSnapshot = () => ({
  projects: [
    { id: 1, projekt: 'Alter offener Auftrag', status: 'AUFMASS', termin: '2000-01-03', lead: 'Testperson' },
    { id: 2, projekt: 'Auftrag ohne Termin', status: 'KONSTRUKTION', termin: null },
    { id: 3, projekt: 'Bereits erledigter Auftrag', status: 'ERLEDIGT' }
  ],
  jobs: [], issues: [], slides: [], checklist_runs: [], settings: { presentation: { mode: 'split', paused: true }, holidays: [] }
})

test('screen keeps old and undated open orders visible and never offers project mutations', async t => {
  environment()
  let view
  t.after(async () => { if (view) await act(async () => view.unmount()) })
  await act(async () => { view = Renderer.create(React.createElement(Screen, { snapshot: baseSnapshot(), lastUpdated: new Date() })) })
  const contents = text(view.root)
  assert.match(contents, /Alter offener Auftrag/)
  assert.match(contents, /Auftrag ohne Termin/)
  assert.doesNotMatch(contents, /Bereits erledigter Auftrag/)
  assert.match(contents, /Bestandstermin/)
  assert.match(contents, /Noch ungeplant/)
  assert.match(contents, /Fertigungsplanung noch offen/)
  assert.match(contents, /Noch keine aktuellen Informationen/)
  assert.equal(view.root.findAllByType('input').length, 0)
  assert.equal(view.root.findAllByType('button').some(button => /starten|fertigmelden|speichern|erledigen/i.test(text(button))), false)
  await act(async () => view.unmount())
})

test('service orders show their assembly window first and other orders use the available date in priority order', async t => {
  environment()
  const snapshot = {
    ...baseSnapshot(),
    projects: [{ id: 1, projekt: 'Beispielauftrag Montage', status: 'MONTAGE', termin: '2026-12-08' }],
    jobs: [{ id: 'example-installation', project_id: 1, title: 'Fenstermontage · KW 51 (Tag noch offen)', workflow_type: 'service', phase: 'installation', work_state: 'waiting', planned_start: null, planned_end: null, assembly_start: '2026-12-14', assembly_end: '2026-12-20', delivery_date: '2026-12-11' }]
  }
  let view
  t.after(async () => { if (view) await act(async () => view.unmount()) })
  await act(async () => { view = Renderer.create(React.createElement(Screen, { snapshot, lastUpdated: new Date() })) })
  const dateText = () => text(view.root.findByProps({ className: 'pc-order-date' }))
  assert.match(dateText(), /14\.–20\.12\. Montagefenster/)
  assert.doesNotMatch(dateText(), /Offen|Bestandstermin|08\.12\./)
  const update = async patch => {
    snapshot.jobs = [{ ...snapshot.jobs[0], ...patch }]
    await act(async () => view.update(React.createElement(Screen, { snapshot: { ...snapshot }, lastUpdated: new Date() })))
  }
  await update({ planned_end: '2026-12-10' })
  assert.match(dateText(), /14\.–20\.12\. Montagefenster/)
  await update({ workflow_type: 'inhouse' })
  assert.match(dateText(), /10\.12\. Werkstatt fertig/)
  await update({ planned_end: null })
  assert.match(dateText(), /14\.–20\.12\. Montagefenster/)
  await update({ assembly_end: '2026-12-14' })
  assert.match(dateText(), /14\.12\. Montage/)
  assert.doesNotMatch(dateText(), /Montagefenster/)
  await update({ assembly_start: null, assembly_end: null })
  assert.match(dateText(), /11\.12\. Lieferung/)
  await update({ delivery_date: null })
  assert.match(dateText(), /08\.12\. Bestandstermin/)
})

test('presentation mode preserves critical issues and offline data status', async t => {
  environment()
  const snapshot = baseSnapshot()
  snapshot.settings.presentation.mode = 'full'
  snapshot.issues = [{ id: 'issue-1', project_id: 1, title: 'Glaslieferung fehlt', stage: 'glazing', severity: 'blocked', state: 'open', owner: 'Testperson', due_at: null }]
  snapshot.slides = [{ id: 'slide-1', type: 'text', title: 'Aktueller Betriebshinweis', body: 'Dieser Hinweis ist für die Werkstatt bestimmt.', enabled: true, revision: 1 }]
  let view
  t.after(async () => { if (view) await act(async () => view.unmount()) })
  await act(async () => { view = Renderer.create(React.createElement(Screen, { snapshot, lastUpdated: new Date(), online: false })) })
  const contents = text(view.root)
  assert.match(contents, /Glaslieferung fehlt/)
  assert.match(contents, /Verglasung/)
  assert.match(contents, /Aktueller Betriebshinweis/)
  assert.match(contents, /Offline/)
  assert.match(contents, /Datenstand:/)
  assert.equal(view.root.findAllByProps({ className: 'pc-orders' }).length, 0)
  await act(async () => view.unmount())
})

test('expired information stays hidden and checklist confirmation requires current day and content revision', async t => {
  environment()
  const snapshot = baseSnapshot()
  snapshot.slides = [
    { id: 'expired', title: 'Abgelaufene Information', type: 'text', enabled: true, valid_until: '2000-01-01', position: 0 },
    { id: 'checklist', title: 'Aktuelle Kontrolle', type: 'checklist', enabled: true, revision: 2, position: 1, items: [{ id: 'a', text: 'Tatsächlicher Kontrollpunkt' }] }
  ]
  snapshot.checklist_runs = [{ slide_id: 'checklist', day: berlinToday(), slide_revision: 1, checks: { a: { done: true, by: 'Testperson' } } }]
  let view
  t.after(async () => { if (view) await act(async () => view.unmount()) })
  await act(async () => { view = Renderer.create(React.createElement(Screen, { snapshot, lastUpdated: new Date() })) })
  assert.doesNotMatch(text(view.root), /Abgelaufene Information/)
  assert.match(text(view.root), /Heute: 0 von 1 bestätigt/)
  const updated = { ...snapshot, checklist_runs: [{ ...snapshot.checklist_runs[0], slide_revision: 2 }] }
  await act(async () => view.update(React.createElement(Screen, { snapshot: updated, lastUpdated: new Date() })))
  assert.match(text(view.root), /Heute: 1 von 1 bestätigt/)
  assert.match(text(view.root), /Bestätigt\s*:\s*Testperson/)
  const old = { ...updated, checklist_runs: [{ ...updated.checklist_runs[0], day: '2000-01-01' }] }
  await act(async () => view.update(React.createElement(Screen, { snapshot: old, lastUpdated: new Date() })))
  assert.match(text(view.root), /Heute: 0 von 1 bestätigt/)
  await act(async () => view.unmount())
})

test('long information and checklist items are paged without losing content', () => {
  const body = Array.from({ length: 130 }, (_, i) => `Abschnitt${i}`).join(' ')
  const items = Array.from({ length: 11 }, (_, i) => ({ id: `point-${i}`, text: `Kontrollpunkt ${i}` }))
  const pages = presentationPages([{ id: 'long', type: 'checklist', body, items }])
  assert.equal(pages.map(page => page.body).filter(Boolean).join(' '), body)
  assert.deepEqual(pages.flatMap(page => page.items).map(item => item.id), items.map(item => item.id))
  assert.ok(pages.every(page => page.items.length <= 4))
  assert.ok(pages.length > 3)
})

test('one lengthy instruction receives several readable pages without losing its confirmation identity', () => {
  const text = Array.from({ length: 60 }, (_, i) => `Punkt${i}`).join(' ')
  const detail = Array.from({ length: 55 }, (_, i) => `Detail${i}`).join(' ')
  const pages = presentationPages([{ id: 'detailed', type: 'checklist', title: 'Ausführliche Kontrolle', items: [{ id: 'same-check', text, detail, owner: 'Zuständige Person' }] }])
  const fragments = pages.flatMap(page => page.items)
  assert.ok(pages.length > 3)
  assert.equal(fragments.map(item => item.text).filter(Boolean).join(' '), text)
  assert.equal(fragments.map(item => item.detail).filter(Boolean).join(' '), detail)
  assert.ok(fragments.every(item => item.id === 'same-check' && item.owner === 'Zuständige Person'))
  assert.ok(pages.every(page => page.items.length === 1))
})

test('tablet embeds the same 16:9 canvas without display controls or losing nonurgent issues', async t => {
  environment()
  window.innerWidth = 1024
  window.innerHeight = 768
  const snapshot = baseSnapshot()
  snapshot.issues = [{ id: 'info', project_id: 1, title: 'Ausführung mit dem Kunden abstimmen', state: 'open', severity: 'info', owner: 'Testperson' }]
  let view
  t.after(async () => { if (view) await act(async () => view.unmount()) })
  await act(async () => { view = Renderer.create(React.createElement(Screen, { snapshot, lastUpdated: new Date(), embedded: true, onRefresh() {}, onExit() {} })) })
  const frame = view.root.findByProps({ className: 'production-screen-frame production-screen-frame--embedded' })
  assert.equal(frame.props.style['--pc-scale'], 1024 / 1920)
  assert.match(text(view.root), /Ausführung mit dem Kunden abstimmen/)
  assert.match(text(view.root), /Offene Punkte/)
  assert.match(text(view.root), /12 Wochen Vorschau/)
  assert.equal(view.root.findAllByType('button').length, 0)
})

test('unattended screen rotates all twelve weeks while keeping the most critical issue visible', async t => {
  environment()
  const oldInterval = globalThis.setInterval
  const oldClear = globalThis.clearInterval
  const timers = new Map()
  let nextTimer = 1
  globalThis.setInterval = (callback, delay) => { const id = nextTimer++; timers.set(id, { callback, delay }); return id }
  globalThis.clearInterval = id => timers.delete(id)
  const snapshot = baseSnapshot()
  snapshot.issues = [
    { id: 'critical', title: 'Fertigung gesperrt', severity: 'blocked', state: 'open' },
    ...Array.from({ length: 5 }, (_, i) => ({ id: `routine-${i}`, title: `Rückfrage ${i}`, severity: 'info', state: 'open' }))
  ]
  let view
  t.after(async () => {
    if (view) await act(async () => view.unmount())
    globalThis.setInterval = oldInterval
    globalThis.clearInterval = oldClear
  })
  await act(async () => { view = Renderer.create(React.createElement(Screen, { snapshot, lastUpdated: new Date() })) })
  assert.match(text(view.root), /Ansicht 1 \/ 3/)
  const rotateWeeks = [...timers.values()].find(timer => timer.delay === 32000).callback
  const rotateIssues = [...timers.values()].find(timer => timer.delay === 20000).callback
  await act(async () => { rotateWeeks(); rotateIssues() })
  assert.match(text(view.root), /Ansicht 2 \/ 3/)
  assert.match(text(view.root), /Fertigung gesperrt/)
  assert.match(text(view.root), /Rückfrage 3/)
  await act(async () => rotateWeeks())
  assert.match(text(view.root), /Ansicht 3 \/ 3/)
  await act(async () => rotateWeeks())
  assert.match(text(view.root), /Ansicht 1 \/ 3/)
})

test('compact information pages preserve every paragraph and checklist fragment', () => {
  const body = Array.from({ length: 65 }, (_, i) => `Absatz${i}`).join(' ')
  const title = Array.from({ length: 30 }, (_, i) => `Prüfpunkt${i}`).join(' ')
  const detail = Array.from({ length: 40 }, (_, i) => `Hinweis${i}`).join(' ')
  const pages = presentationPages([{ id: 'compact', type: 'checklist', body, items: [{ id: 'same-check', text: title, detail }] }], true)
  assert.equal(pages.map(page => page.body).filter(Boolean).join(' '), body)
  assert.equal(pages.flatMap(page => page.items).map(item => item.text).filter(Boolean).join(' '), title)
  assert.equal(pages.flatMap(page => page.items).map(item => item.detail).filter(Boolean).join(' '), detail)
  assert.ok(pages.every(page => page.body.length <= 170 && page.items.length <= 2))
})

test('busy weeks display every order and holiday page before the next four-week window', async t => {
  environment()
  const oldInterval = globalThis.setInterval
  const oldClear = globalThis.clearInterval
  const timers = new Map()
  let nextTimer = 1
  globalThis.setInterval = (callback, delay) => { const id = nextTimer++; timers.set(id, { callback, delay }); return id }
  globalThis.clearInterval = id => timers.delete(id)
  const day = berlinToday()
  const snapshot = {
    ...baseSnapshot(),
    projects: Array.from({ length: 6 }, (_, index) => ({ id: index + 10, projekt: `Wochenauftrag ${index + 1}`, status: 'MONTAGE', termin: day })),
    settings: { presentation: { mode: 'split', paused: true }, holidays: [
      { start: day, end: day, label: 'Wochenhinweis Alpha' },
      { start: day, end: day, label: 'Wochenhinweis Beta' }
    ] }
  }
  let view
  t.after(async () => {
    if (view) await act(async () => view.unmount())
    globalThis.setInterval = oldInterval
    globalThis.clearInterval = oldClear
  })
  await act(async () => { view = Renderer.create(React.createElement(Screen, { snapshot, lastUpdated: new Date() })) })
  const rotateWeeks = [...timers.values()].find(timer => timer.delay === 32000).callback
  const planning = () => text(view.root.findByProps({ className: 'pc-planning' }))
  const seen = []
  for (let page = 1; page <= 4; page++) {
    const contents = planning()
    assert.match(contents, /Ansicht 1 \/ 3/)
    assert.match(contents, new RegExp(`Seite ${page} / 4`))
    seen.push(contents)
    await act(async () => rotateWeeks())
  }
  const allDisplayed = seen.join(' ')
  for (let index = 1; index <= 6; index++) assert.match(allDisplayed, new RegExp(`Wochenauftrag ${index}`))
  assert.match(allDisplayed, /Wochenhinweis Alpha/)
  assert.match(allDisplayed, /Wochenhinweis Beta/)
  assert.match(planning(), /Ansicht 2 \/ 3/)
  await act(async () => rotateWeeks())
  assert.match(planning(), /Ansicht 3 \/ 3/)
  await act(async () => rotateWeeks())
  assert.match(planning(), /Ansicht 1 \/ 3.*Seite 1 \/ 4/)
})
