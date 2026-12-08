import test from 'node:test'
import assert from 'node:assert/strict'
import { createHandler, allowedOrigin } from '../supabase/functions/gnannt-production/handler.mjs'
import { createAuthenticator, hash, sign } from '../supabase/functions/gnannt-production/auth.mjs'
import { jobPayload, slidePayload, settingsPayload, berlinDay, isSlideActive } from '../supabase/functions/gnannt-production/model.mjs'

const NOW = new Date('2026-12-08T10:00:00Z')
const JOB = '10000000-0000-4000-8000-000000000001'
const SLIDE = '10000000-0000-4000-8000-000000000002'
const ISSUE = '10000000-0000-4000-8000-000000000003'
const RUN = '10000000-0000-4000-8000-000000000004'
const DEVICE = '10000000-0000-4000-8000-000000000005'
const planner = {id:'planner', name:'Planer', role:'planner'}
const staff = {id:'monteur:sample', name:'Edmund', role:'staff'}
const screen = {id:'screen:sample', name:'Werkstatt', role:'screen'}
const clone = value => value == null ? value : structuredClone(value)
const baseJob = () => ({id:JOB,project_id:1,title:'Gesamtauftrag',workflow_type:'inhouse',owner:'Edmund',phase:'glazing',work_state:'working',planned_start:null,planned_end:null,delivery_date:null,assembly_start:null,assembly_end:null,planned_hours:null,quantity:8,completed_quantity:3,readiness:{},step_history:[],revision:1})
const baseSlide = () => ({id:SLIDE,type:'checklist',title:'Werkstattkontrolle',body:'',items:[{id:'one',text:'Kontrollpunkt A'},{id:'two',text:'Kontrollpunkt B'}],asset_path:null,enabled:true,valid_from:null,valid_until:null,months:[],duration_seconds:30,position:0,revision:1})

// Small in-memory implementation of the used Data API operations, including
// compare-and-swap filters, unique checklist days and single-use pairing claims.
function database(seed = {}) {
  const tables = {projects:[{id:1,projekt:'Auftrag',status:'PRODUKTION',email_kunde:'private@example.test',telefon:'123',notiz:'Internal purchase price',attachment_url:'private-file'}],production_jobs:[],production_issues:[],production_slides:[],production_checklist_runs:[],production_settings:[{id:'main',holidays:[],presentation:{mode:'split',paused:false,slide_id:null},revision:1}],production_screen_devices:[],monteur_access:[],...clone(seed)}
  const writes = []
  const db = {tables,writes,beforeUpdate:null}
  db.from = table => {
    const state = {table,op:'select',values:null,columns:'*',filters:[],limit:Infinity,orders:[]}
    let executed
    const project = row => state.columns==='*' ? clone(row) : Object.fromEntries(state.columns.split(',').map(key=>[key,row[key]]))
    const matches = row => state.filters.every(([op,key,value])=>op==='eq'?row[key]===value:op==='is'?(row[key]??null)===value:op==='gt'?row[key]>value:row[key]>=value)
    const execute = () => {
      if (executed) return executed
      executed = Promise.resolve().then(() => {
        const source = tables[table] || (tables[table]=[])
        let rows
        if (state.op === 'insert') {
          const value=clone(state.values)
          if (source.some(row=>row.id===value.id || table==='production_checklist_runs'&&row.slide_id===value.slide_id&&row.day===value.day)) return {data:null,error:{code:'23505'}}
          source.push(value); writes.push({table,op:'insert',value:clone(value)}); rows=[value]
        } else {
          if (state.op==='update' && db.beforeUpdate) { const hook=db.beforeUpdate;db.beforeUpdate=null;hook(table,tables) }
          rows=source.filter(matches)
          if (state.op==='update') { for (const row of rows) Object.assign(row,clone(state.values)); writes.push({table,op:'update',count:rows.length,value:clone(state.values)}) }
        }
        rows=rows.slice()
        for (const [key,ascending] of state.orders.toReversed()) rows.sort((a,b)=>a[key]===b[key]?0:(a[key]>b[key]?1:-1)*(ascending?1:-1))
        rows=rows.slice(0,state.limit).map(project)
        return {data:state.single?(rows[0]||null):rows,error:null}
      })
      return executed
    }
    const query = {
      select(columns='*'){state.columns=columns;return query},
      insert(values){state.op='insert';state.values=values;return query},
      update(values){state.op='update';state.values=values;return query},
      eq(key,value){state.filters.push(['eq',key,value]);return query},
      is(key,value){state.filters.push(['is',key,value]);return query},
      gt(key,value){state.filters.push(['gt',key,value]);return query},
      gte(key,value){state.filters.push(['gte',key,value]);return query},
      order(key,{ascending=true}={}){state.orders.push([key,ascending]);return query},
      limit(value){state.limit=value;return query},
      maybeSingle(){state.single=true;return execute()},
      single(){state.single=true;return execute()},
      then(resolve,reject){return execute().then(resolve,reject)},
    }
    return query
  }
  db.storage={getBucket:async()=>({data:{public:false,file_size_limit:10485760},error:null}),from:()=>({createSignedUrls:async paths=>({data:paths.map(path=>({path,signedUrl:'https://example.test/'+path})),error:null}),createSignedUrl:async path=>({data:{signedUrl:'https://example.test/'+path},error:null}),createSignedUploadUrl:async path=>({data:{signedUrl:'https://example.test/upload/'+path},error:null})})}
  return db
}
const request = (body, headers={}) => new Request('https://api.example.test/gnannt-production',{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)})
const handler = (db,actor=planner) => createHandler(db,{authenticate:async()=>actor,now:()=>NOW})
async function call(fn, body, headers) { const response=await fn(request(body,headers)); return {status:response.status,body:await response.json()} }

test('screen snapshot omits customer contacts, private notes and document URLs', async () => {
  const db=database({production_slides:[baseSlide(),{...baseSlide(),id:ISSUE,enabled:false}]})
  const result=await call(handler(db,screen),{action:'snapshot'})
  assert.equal(result.status,200)
  assert.equal(result.body.data.actor.role,'screen')
  assert.equal(result.body.data.projects[0].projekt,'Auftrag')
  for (const field of ['email_kunde','telefon','notiz','attachment_url']) assert.equal(Object.hasOwn(result.body.data.projects[0],field),false)
  assert.equal(result.body.data.slides.length,1)
  assert.equal(db.writes.length,0)
})

test('screen retains completed projects with unfinished lots or open issues and hides fully finished projects',async()=>{
  const db=database({
    projects:[
      {id:1,projekt:'Restfertigung',status:'ERLEDIGT',telefon:'private'},
      {id:2,projekt:'Offener Punkt',status:'ERLEDIGT'},
      {id:3,projekt:'Vollständig fertig',status:'ERLEDIGT'},
      {id:4,projekt:'Offener Auftrag',status:'PRODUKTION'},
      {id:5,projekt:'Ohne Rest',status:'ERLEDIGT'},
    ],
    production_jobs:[
      {...baseJob(),project_id:1,work_state:'paused'},
      {...baseJob(),id:SLIDE,project_id:3,phase:'ready',work_state:'done'},
    ],
    production_issues:[
      {id:ISSUE,project_id:2,state:'open'},
      {id:RUN,project_id:3,state:'resolved'},
    ],
  })
  const result=await call(handler(db,screen),{action:'snapshot'})
  assert.equal(result.status,200)
  assert.deepEqual(result.body.data.projects.map(project=>project.id).sort(),[1,2,4])
  assert.deepEqual(result.body.data.jobs.map(job=>job.project_id),[1])
  assert.deepEqual(result.body.data.issues.map(issue=>issue.project_id),[2])
  assert.equal(Object.hasOwn(result.body.data.projects.find(project=>project.id===1),'telefon'),false)
  assert.equal(db.tables.projects[0].status,'ERLEDIGT')
  assert.equal(db.writes.length,0)
})

test('every authenticated screen mutation is denied before its payload can write',async()=>{
  const db=database()
  for (const action of ['job-save','job-action','issue-save','issue-resolve','slide-save','checklist-check','settings-save','asset-upload','screen-pair-create','screen-devices','screen-revoke']) {
    const result=await call(handler(db,screen),{action})
    assert.equal(result.status,403,action)
  }
  assert.equal(db.writes.length,0)
})

test('staff may report a completed step without completing the parent project',async()=>{
  const db=database({production_jobs:[baseJob()]})
  const result=await call(handler(db,staff),{action:'job-action',id:JOB,revision:1,operation:'complete'})
  assert.equal(result.status,200)
  assert.equal(result.body.data.phase,'quality')
  assert.equal(result.body.data.work_state,'waiting')
  assert.equal(result.body.data.completed_quantity,null)
  assert.deepEqual(result.body.data.step_history[0],{phase:'glazing',completed_at:NOW.toISOString(),completed_by:'Edmund',completed_quantity:8})
  assert.equal(db.tables.projects[0].status,'PRODUKTION')
  assert.equal(db.writes.some(write=>write.table==='projects'),false)
})

test('partial quantities are recorded independently from step completion',async()=>{
  const db=database({production_jobs:[baseJob()]})
  const partial=await call(handler(db,staff),{action:'job-action',id:JOB,revision:1,operation:'quantity',completed_quantity:5})
  assert.equal(partial.status,200)
  assert.equal(partial.body.data.phase,'glazing')
  assert.equal(partial.body.data.completed_quantity,5)
  const invalid=await call(handler(db,staff),{action:'job-action',id:JOB,revision:2,operation:'complete',completed_quantity:5})
  assert.equal(invalid.status,400)
  assert.equal(db.tables.production_jobs[0].phase,'glazing')
})

test('finishing the ready step finishes only the lot',async()=>{
  const db=database({production_jobs:[{...baseJob(),phase:'ready'}]})
  const result=await call(handler(db,staff),{action:'job-action',id:JOB,revision:1,operation:'complete'})
  assert.equal(result.body.data.work_state,'done')
  assert.equal(db.tables.projects[0].status,'PRODUKTION')
})

test('a later-stage blocker does not prevent the current phase, current blockers do',async()=>{
  const db=database({production_jobs:[{...baseJob(),phase:'surface'}],production_issues:[{id:ISSUE,project_id:1,job_id:JOB,state:'open',severity:'blocked',stage:'glazing'}]})
  assert.equal((await call(handler(db,staff),{action:'job-action',id:JOB,revision:1,operation:'start'})).status,200)
  db.tables.production_jobs[0].phase='glazing'
  const blocked=await call(handler(db,staff),{action:'job-action',id:JOB,revision:2,operation:'start'})
  assert.equal(blocked.status,409)
  assert.equal(blocked.body.code,'BLOCKED')
})

test('optimistic concurrency catches a change between lookup and update',async()=>{
  const db=database({production_jobs:[baseJob()]})
  db.beforeUpdate=(table,tables)=>{if(table==='production_jobs') tables.production_jobs[0].revision=2}
  const result=await call(handler(db,staff),{action:'job-action',id:JOB,revision:1,operation:'pause'})
  assert.equal(result.status,409)
  assert.equal(result.body.code,'CONFLICT')
  assert.equal(db.tables.production_jobs[0].work_state,'working')
})

test('staff cannot change plans, publish slides or change presentation settings',async()=>{
  const db=database()
  for(const action of ['job-save','slide-save','settings-save','asset-upload','screen-pair-create']) assert.equal((await call(handler(db,staff),{action})).status,403,action)
  assert.equal(db.writes.length,0)
})

test('checklist actor is server-side; stale revisions cannot overwrite another check',async()=>{
  const db=database({production_slides:[baseSlide()]})
  const first=await call(handler(db,staff),{action:'checklist-check',slide_id:SLIDE,day:'2026-12-08',revision:0,item_id:'one',done:true,actor:'Samuel'})
  assert.equal(first.status,201)
  assert.equal(first.body.data.checks.one.by,'Edmund')
  const stale=await call(handler(db,staff),{action:'checklist-check',slide_id:SLIDE,day:'2026-12-08',revision:0,item_id:'two',done:true})
  assert.equal(stale.status,409)
  assert.equal(Object.hasOwn(db.tables.production_checklist_runs[0].checks,'two'),false)
})

test('changed checklist content invalidates earlier confirmations and preserves history',async()=>{
  const db=database({production_slides:[{...baseSlide(),revision:2}],production_checklist_runs:[{id:RUN,slide_id:SLIDE,day:'2026-12-08',slide_revision:1,revision:1,checks:{one:{done:true,by:'Gerold',at:NOW.toISOString()}},history:[]}]})
  const result=await call(handler(db,staff),{action:'checklist-check',slide_id:SLIDE,day:'2026-12-08',revision:1,item_id:'two',done:true})
  assert.equal(result.status,200)
  assert.equal(Object.hasOwn(result.body.data.checks,'one'),false)
  assert.equal(result.body.data.checks.two.done,true)
  assert.equal(result.body.data.history[0].checks.one.by,'Gerold')
  assert.equal(result.body.data.slide_revision,2)
})

test('cannot backdate a checklist or check a hidden/inactive control',async()=>{
  const db=database({production_slides:[baseSlide()]})
  const fn=handler(db,staff)
  assert.equal((await call(fn,{action:'checklist-check',slide_id:SLIDE,day:'2026-12-07',revision:0,item_id:'one',done:true})).status,400)
  db.tables.production_slides[0].enabled=false
  assert.equal((await call(fn,{action:'checklist-check',slide_id:SLIDE,day:'2026-12-08',revision:0,item_id:'one',done:true})).status,404)
  assert.equal(db.writes.length,0)
})

test('screen pairing is one-time, stores hashes only and produces a scoped token',async()=>{
  const db=database()
  const created=await call(handler(db,planner),{action:'screen-pair-create',name:'Werkstatt'})
  assert.equal(created.status,201)
  assert.match(created.body.data.code,/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/)
  const row=db.tables.production_screen_devices[0]
  assert.equal(row.pair_hash.includes(created.body.data.code),false)
  const fn=createHandler(db,{secret:'unused',now:()=>NOW})
  const paired=await call(fn,{action:'screen-pair',code:created.body.data.code})
  assert.equal(paired.status,200)
  assert.match(paired.body.data.token,/^[A-Za-z0-9_-]{43}$/)
  assert.equal(row.token_hash,await hash(paired.body.data.token))
  assert.equal(row.pair_hash,null)
  assert.equal(Object.values(row).includes(paired.body.data.token),false)
  assert.equal((await call(fn,{action:'screen-pair',code:created.body.data.code})).status,401)
  const actor=await createAuthenticator(db,{secret:'unused',now:()=>NOW})(request({action:'snapshot'},{'x-screen-token':paired.body.data.token}))
  assert.equal(actor.role,'screen')
})

test('expired pairing codes and revoked screen tokens fail',async()=>{
  const token='a'.repeat(43), code='23456789ABCD'
  const db=database({production_screen_devices:[{id:DEVICE,name:'Werkstatt',pair_hash:await hash(code),pair_expires_at:'2026-12-07T10:00:00Z',token_hash:await hash(token),expires_at:'2027-01-01T00:00:00Z',revoked_at:NOW.toISOString()}]})
  const fn=createHandler(db,{secret:'unused',now:()=>NOW})
  assert.equal((await call(fn,{action:'screen-pair',code})).status,401)
  assert.equal((await call(fn,{action:'snapshot'},{'x-screen-token':token})).status,401)
})

test('planner authentication checks HMAC, expiry and rejects ambiguous credentials',async()=>{
  const db=database(), secret='test-service-secret'
  const payload='planer.'+String(NOW.getTime()+3600000), session=payload+'.'+await sign(secret,payload)
  const auth=createAuthenticator(db,{secret,now:()=>NOW})
  assert.equal((await auth(request({}, {'x-planer-session':session}))).role,'planner')
  await assert.rejects(auth(request({}, {'x-planer-session':session.slice(0,-1)+(session.endsWith('0')?'1':'0')})),error=>error.status===401)
  await assert.rejects(auth(request({}, {'x-planer-session':session,'x-screen-token':'a'.repeat(43)})),error=>error.status===401)
  const expired='planer.'+String(NOW.getTime()-1)
  await assert.rejects(auth(request({}, {'x-planer-session':expired+'.'+await sign(secret,expired)})),error=>error.status===401)
})

test('asset access is limited to production paths and active slides for a screen',async()=>{
  const db=database({production_slides:[]})
  const fn=handler(db,screen)
  assert.equal((await call(fn,{action:'asset-url',path:'projects/private.pdf'})).status,400)
  assert.equal((await call(fn,{action:'asset-url',path:'production/'+SLIDE+'.pdf'})).status,403)
  db.tables.production_slides=[{...baseSlide(),type:'pdf',asset_path:'production/'+SLIDE+'.pdf'}]
  assert.equal((await call(fn,{action:'asset-url',path:'production/'+SLIDE+'.pdf'})).status,200)
})

test('upload signing accepts only explicit media types and requires the private size-limited bucket',async()=>{
  const db=database(), fn=handler(db)
  for (const content_type of ['text/html','constructor','toString','__proto__',null]) {
    assert.equal((await call(fn,{action:'asset-upload',filename:'file.pdf',content_type})).status,400)
  }
  const valid=await call(fn,{action:'asset-upload',filename:'information.pdf',content_type:'application/pdf',size:1024})
  assert.equal(valid.status,200)
  assert.match(valid.body.data.path,/^production\/[0-9a-f-]{36}\.pdf$/)
  assert.equal(typeof valid.body.data.signed_url,'string')
  db.storage.getBucket=async()=>({data:{public:true,file_size_limit:10485760},error:null})
  assert.equal((await call(fn,{action:'asset-upload',filename:'file.pdf',content_type:'application/pdf'})).status,503)
  db.storage.getBucket=async()=>({data:{public:false,file_size_limit:null},error:null})
  assert.equal((await call(fn,{action:'asset-upload',filename:'file.pdf',content_type:'application/pdf'})).status,503)
})

test('validation rejects fake dates, oversized quantities, arbitrary fields and prototype item ids',()=>{
  const input={project_id:1,title:'Los',workflow_type:'inhouse',phase:'preparation',work_state:'waiting',readiness:{}}
  assert.throws(()=>jobPayload({...input,planned_start:'2026-02-31'}))
  assert.throws(()=>jobPayload({...input,quantity:2,completed_quantity:3}))
  assert.throws(()=>jobPayload({...input,status:'ERLEDIGT'}))
  assert.throws(()=>slidePayload({...baseSlide(),id:undefined}))
  const slide={type:'checklist',title:'Winter',body:'',enabled:true,items:[{id:'__proto__',text:'bad'}],duration_seconds:30,position:0,months:[]}
  assert.throws(()=>slidePayload(slide))
  assert.throws(()=>settingsPayload({holidays:[{start:'2026-12-24T12:00',end:'2027-01-03T23:59',label:'Betriebsruhe'}],presentation:{mode:'split',paused:false,slide_id:null}}))
})

test('Berlin calendar handles midnight, seasonal and inclusive validity dates',()=>{
  assert.equal(berlinDay(new Date('2026-12-07T23:30:00Z')),'2026-12-08')
  const slide={enabled:true,valid_from:'2026-12-01',valid_until:'2027-01-03',months:[12,1]}
  assert.equal(isSlideActive(slide,'2027-01-03'),true)
  assert.equal(isSlideActive(slide,'2027-01-04'),false)
  assert.equal(isSlideActive({...slide,months:[11]},'2026-12-08'),false)
  const result=settingsPayload({holidays:[{start:'2026-12-24T12:00:00+01:00',end:'2027-01-03T23:59:59+01:00',label:'Betriebsruhe'}],presentation:{mode:'split',paused:false,slide_id:null}})
  assert.equal(result.holidays[0].start,'2026-12-24T11:00:00.000Z')
})

test('origin allowlist admits owned previews and rejects unrelated domains',()=>{
  assert.equal(allowedOrigin('https://gnannt-aix-83xs-feature-maeders-9026s-projects.vercel.app'),true)
  assert.equal(allowedOrigin('https://evil.vercel.app'),false)
  assert.equal(allowedOrigin('https://gnannt-aix-83xs-feature-maeders-9026s-projects.vercel.app.evil.test'),false)
})
