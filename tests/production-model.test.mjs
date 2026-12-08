import test from 'node:test'
import assert from 'node:assert/strict'
import { getProductionRows, getProductionWeeks, activeSlides, berlinToday, isJobUnplanned } from '../src/productionModel.mjs'
import { createProductionClient } from '../src/productionClient.mjs'

const now = new Date('2026-12-08T11:00:00Z')
const projects = [
  {id:1,projekt:'Vergangener Auftrag',status:'PRODUKTION',termin:'2026-11-25'},
  {id:2,projekt:'Ohne Termin',status:'IN_ARBEIT',termin:null},
  {id:3,projekt:'Erledigt',status:'ERLEDIGT',termin:'2026-12-08'},
  {id:4,projekt:'Montage nächste Woche',status:'MONTAGE',termin:'2026-12-15'},
]
test('all open legacy jobs remain visible; an old generic date never becomes a production date', () => {
  const rows=getProductionRows({projects},now)
  assert.equal(rows.length,3)
  assert.equal(rows.find(row=>row.project.id===1).urgency,'overdue')
  assert.equal(rows.find(row=>row.project.id===1).plannedEnd,null)
  assert.equal(rows.find(row=>row.project.id===2).workState,'working')
  assert(rows.find(row=>row.project.id===2).unplanned)
})
test('a later blocked station warns without falsely stopping the current station', () => {
  const jobs=[{id:'lot1',project_id:1,title:'EG',phase:'surface',work_state:'working',workflow_type:'inhouse',planned_start:'2026-12-08',planned_end:'2026-12-14'}]
  const issues=[{id:'i',project_id:1,job_id:'lot1',title:'Glas fehlt',stage:'glazing',severity:'blocked',state:'open'}]
  const row=getProductionRows({projects:[projects[0]],jobs,issues},now)[0]
  assert.equal(row.urgency,'risk')
  jobs[0].phase='glazing'
  assert.equal(getProductionRows({projects:[projects[0]],jobs,issues},now)[0].urgency,'blocked')
})
test('finishing a production lot keeps the open customer order visible and preserves delivery', () => {
  const jobs=[{id:'lot1',project_id:1,title:'EG',phase:'ready',work_state:'done',planned_end:'2026-12-01',delivery_date:'2026-12-10'}]
  const rows=getProductionRows({projects:[projects[0]],jobs},now)
  assert.equal(rows.length,1)
  assert.notEqual(rows[0].urgency,'overdue')
  const events=getProductionWeeks({projects:[projects[0]],jobs},now).flatMap(week=>week.items)
  assert.deepEqual(events.map(event=>event.type),['delivery'])
  assert.equal(projects[0].status,'PRODUKTION')
})
test('a manually closed parent cannot hide unfinished production or an open issue', () => {
  const project = projects[2]
  const job = {id:'unfinished',project_id:project.id,phase:'quality',work_state:'waiting'}
  assert.equal(getProductionRows({projects:[project],jobs:[job]},now).length,1)
  job.work_state='done'; job.phase='ready'
  assert.equal(getProductionRows({projects:[project],jobs:[job]},now).length,0)
  const issue={id:'open',project_id:project.id,state:'open',severity:'risk',title:'Restpunkt'}
  assert.equal(getProductionRows({projects:[project],jobs:[job],issues:[issue]},now).length,1)
  assert.equal(getProductionRows({projects:[project],issues:[issue]},now).length,1)
  issue.state='resolved'
  assert.equal(getProductionRows({projects:[project],issues:[issue]},now).length,0)
  assert.equal(project.status,'ERLEDIGT')
})
test('a service installation window is scheduled without inventing production dates or effort', () => {
  const project={id:10,projekt:'Montageauftrag',status:'MONTAGE',termin:null}
  const job={id:'assembly-window',project_id:10,title:'KW 51, Tag offen',workflow_type:'service',phase:'installation',work_state:'waiting',assembly_start:'2026-12-14',assembly_end:'2026-12-20',planned_start:null,planned_end:null,planned_hours:null}
  assert.equal(isJobUnplanned(job),false)
  assert.equal(isJobUnplanned({...job,assembly_start:null,assembly_end:null}),true)
  assert.equal(isJobUnplanned({...job,workflow_type:'inhouse'}),true)
  const row=getProductionRows({projects:[project],jobs:[job]},now)[0]
  assert.equal(row.unplanned,false)
  assert.notEqual(row.urgency,'overdue')
  const weeks=getProductionWeeks({projects:[project],jobs:[job]},now)
  const week51=weeks.find(week=>week.number===51)
  assert.equal(week51.start,'2026-12-14')
  assert.equal(week51.end,'2026-12-20')
  assert.deepEqual(week51.items.map(item=>item.type),['assembly'])
  assert.equal(week51.items[0].hours,null)
  assert.equal(getProductionRows({projects:[project],jobs:[job]},new Date('2026-12-21T11:00:00Z'))[0].urgency,'overdue')
})
test('production ranges span weeks, legacy dates remain labelled, and ISO week 53 is correct', () => {
  const jobs=[{id:'lot1',project_id:1,phase:'cutting',work_state:'waiting',planned_start:'2026-12-11',planned_end:'2026-12-16'}]
  const weeks=getProductionWeeks({projects,jobs,settings:{holidays:[{start:'2026-12-24T12:00:00+01:00',end:'2027-01-03T23:59:59+01:00',label:'Betriebsruhe'}]}},now)
  assert.deepEqual(weeks.map(week=>week.number),[50,51,52,53])
  assert(weeks[0].items.some(item=>item.type==='production'))
  assert(weeks[1].items.some(item=>item.type==='production'))
  assert(weeks[1].items.some(item=>item.type==='legacy'&&item.projectId===4))
  assert.equal(weeks[3].holidays.length,1)
})
test('slide validity follows Berlin midnight and month rollover with inclusive end date', () => {
  const instant=new Date('2026-12-31T23:30:00Z')
  assert.equal(berlinToday(instant),'2027-01-01')
  const slides=[{id:'expired',enabled:true,valid_until:'2026-12-31'}, {id:'january',enabled:true,valid_from:'2027-01-01',valid_until:'2027-01-01',months:[1]}, {id:'december',enabled:true,months:[12]}, {id:'draft',enabled:false}]
  assert.deepEqual(activeSlides(slides,instant).map(slide=>slide.id),['january'])
})
test('a twelve-week screen horizon includes January and February without changing the tablet default', () => {
  const project = { id: 20, projekt: 'Montage im Februar', status: 'MONTAGE' }
  const job = { id: 'february', project_id: 20, workflow_type: 'service', phase: 'installation', work_state: 'waiting', assembly_start: '2027-02-08', assembly_end: '2027-02-12' }
  const snapshot = { projects: [project], jobs: [job] }
  assert.equal(getProductionWeeks(snapshot, now).length, 4)
  const weeks = getProductionWeeks(snapshot, now, 12)
  assert.deepEqual(weeks.map(week => [week.year, week.number]), [[2026, 50], [2026, 51], [2026, 52], [2026, 53], [2027, 1], [2027, 2], [2027, 3], [2027, 4], [2027, 5], [2027, 6], [2027, 7], [2027, 8]])
  assert.equal(weeks[9].items[0].projectId, project.id)
  assert.equal(weeks[9].items[0].date, '2027-02-08')
  assert.equal(weeks[9].items[0].endDate, '2027-02-12')
  assert.equal(getProductionWeeks(snapshot, now, 1000).length, 12)
  assert.equal(getProductionWeeks(snapshot, now, NaN).length, 4)
})
test('read-only screen requests never carry a planner or employee credential', async () => {
  let headers
  const client=createProductionClient({plannerSession:'planner-secret',staffToken:'staff-secret',screenToken:'screen-secret',fetcher:async(url,request)=>{headers=request.headers;return new Response(JSON.stringify({data:{actor:{role:'screen'}}}))}})
  await client.snapshot()
  assert.equal(headers['x-screen-token'],'screen-secret')
  assert.equal(headers['x-planer-session'],undefined)
  assert.equal(headers['x-monteur-token'],undefined)
})
test('conflicts are surfaced to the editor instead of returning a successful save', async () => {
  const client=createProductionClient({fetcher:async()=>new Response(JSON.stringify({error:'Zwischenzeitlich geändert',code:'CONFLICT'}),{status:409})})
  await assert.rejects(client.call('job-save',{}),error=>error.status===409&&error.code==='CONFLICT')
})
