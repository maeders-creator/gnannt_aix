import { ApiError, PHASES, ASSET, MEDIA, MEDIA_LIMIT, isObject, text, id, revision, number, boolean, date, berlinDay, isSlideActive, jobPayload, issuePayload, slidePayload, settingsPayload, advanceJob } from './model.mjs'
import { createAuthenticator, hash, randomToken, randomCode } from './auth.mjs'

const MAX_BODY = 128 * 1024
const MEDIA_BUCKET = 'production-media'
const SCREEN_PROJECTS = 'id,projekt,kunde,ort,status,termin,lead,mitarbeiter,prioritaet,gewerk'
const defaultSettings = {id:'main', holidays:[], presentation:{mode:'split',paused:false,slide_id:null}, revision:0}
const conflict = () => { throw new ApiError('Die Daten wurden inzwischen geändert. Bitte neu laden und deine Eingabe erneut prüfen.', 409, 'CONFLICT') }
const requirePlanner = actor => { if (actor.role !== 'planner') throw new ApiError('Diese Änderung ist für die Planung im Büro reserviert.', 403) }
const requireWriter = actor => { if (actor.role === 'screen') throw new ApiError('Dieser Bildschirmzugang ist ausschließlich zur Ansicht freigegeben.', 403) }
const mutationStamp = (actor, now) => ({updated_by: actor.name, updated_at: now.toISOString()})

async function getRow(db, table, key) {
  const result = await db.from(table).select('*').eq('id', key).maybeSingle()
  if (result.error) throw new Error('row lookup')
  return result.data
}
async function requireProject(db, projectId) {
  const result = await db.from('projects').select('id').eq('id', projectId).maybeSingle()
  if (result.error) throw new Error('project lookup')
  if (!result.data) throw new ApiError('Auftrag nicht gefunden. Bitte die Liste aktualisieren.', 404)
}
async function saveRow(db, table, key, expected, payload, actor, now, current, extra = {}) {
  if (!current && expected !== 0 || current && current.revision !== expected) conflict()
  const values = {...payload, ...extra, ...mutationStamp(actor, now), revision: expected + 1}
  const result = current
    ? await db.from(table).update(values).eq('id', key).eq('revision', expected).select('*').maybeSingle()
    : await db.from(table).insert({...values, id:key, created_by:actor.name}).select('*').single()
  if (result.error?.code === '23505' || !result.error && !result.data) conflict()
  if (result.error) throw new Error('row save')
  return result.data
}
async function checkStageBlocks(db, job) {
  const result = await db.from('production_issues').select('job_id,stage').eq('project_id', job.project_id).eq('state','open').eq('severity','blocked').limit(2000)
  if (result.error) throw new Error('blockers lookup')
  if ((result.data || []).some(issue => (!issue.job_id || issue.job_id === job.id) && (!issue.stage || issue.stage === job.phase))) throw new ApiError('Für diesen Arbeitsschritt ist eine Sperre offen. Bitte zuerst den zugehörigen Punkt klären.', 409, 'BLOCKED')
}
async function readBody(request) {
  if (Number(request.headers.get('content-length') || 0) > MAX_BODY) throw new ApiError('Die Eingabe ist zu groß.', 413)
  const reader = request.body?.getReader()
  if (!reader) throw new ApiError('Die Eingabe fehlt.')
  const chunks = []; let size = 0
  for (;;) {
    const {value,done} = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_BODY) { await reader.cancel(); throw new ApiError('Die Eingabe ist zu groß.', 413) }
    chunks.push(value)
  }
  const buffer = new Uint8Array(size); let offset = 0
  for (const chunk of chunks) { buffer.set(chunk, offset); offset += chunk.byteLength }
  let input
  try { input = JSON.parse(new TextDecoder().decode(buffer)) } catch { throw new ApiError('Die Eingabe konnte nicht gelesen werden.') }
  if (!isObject(input) || typeof input.action !== 'string') throw new ApiError('Bitte eine gültige Aktion wählen.')
  return input
}
export function allowedOrigin(origin, configured = []) {
  if (!origin || configured.includes(origin)) return true
  return /^https:\/\/gnannt-aix-83xs-[a-z0-9-]+-maeders-9026s-projects\.vercel\.app$/.test(origin)
}
export function createHandler(db, options = {}) {
  const now = options.now || (() => new Date())
  const authenticate = options.authenticate || createAuthenticator(db, {secret:options.secret, now})
  const origins = options.allowedOrigins || ['https://gnannt-aix-83xs.vercel.app','https://gnannt-aix-83xs-maeders-9026s-projects.vercel.app','https://gnannt-aix-83xs-git-main-maeders-9026s-projects.vercel.app']
  return async request => {
    const origin = request.headers.get('origin') || ''
    const headers = {'Content-Type':'application/json','Cache-Control':'private, no-store','Vary':'Origin','Access-Control-Allow-Headers':'content-type,apikey,x-planer-session,x-monteur-token,x-screen-token','Access-Control-Allow-Methods':'POST,OPTIONS','X-Content-Type-Options':'nosniff'}
    if (origin && allowedOrigin(origin, origins)) headers['Access-Control-Allow-Origin'] = origin
    const reply = (data, status = 200) => new Response(JSON.stringify(data), {status, headers})
    if (!allowedOrigin(origin, origins)) return reply({error:'Diese Portal-Adresse ist nicht freigegeben.'},403)
    if (request.method === 'OPTIONS') return new Response(null,{status:204,headers})
    if (request.method !== 'POST') return reply({error:'Aktion nicht verfügbar.'},405)
    try {
      const input = await readBody(request)
      const instant = now(), day = berlinDay(instant)

      // The pairing code is short-lived, high-entropy (about 59 bits), single-use,
      // and only its hash exists in the database. It cannot authorize a mutation.
      if (input.action === 'screen-pair') {
        const code = text(input.code, 30).toUpperCase().replace(/[\s-]/g,'')
        if (!/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{12}$/.test(code)) throw new ApiError('Bitte den zwölfstelligen Verbindungscode vom Tablet eingeben.',401)
        const codeHash = await hash(code)
        const found = await db.from('production_screen_devices').select('id,name').eq('pair_hash',codeHash).is('token_hash',null).is('revoked_at',null).gt('pair_expires_at',instant.toISOString()).maybeSingle()
        if (found.error) throw new Error('pair lookup')
        if (!found.data) throw new ApiError('Der Verbindungscode ist ungültig, abgelaufen oder bereits verwendet.',401)
        const token = randomToken(), expires_at = new Date(instant.getTime()+90*86400000).toISOString()
        const paired = await db.from('production_screen_devices').update({token_hash:await hash(token),expires_at,paired_at:instant.toISOString(),pair_hash:null,pair_expires_at:null}).eq('id',found.data.id).eq('pair_hash',codeHash).is('token_hash',null).is('revoked_at',null).gt('pair_expires_at',instant.toISOString()).select('id,name').maybeSingle()
        if (paired.error) throw new Error('pair claim')
        if (!paired.data) throw new ApiError('Der Verbindungscode wurde bereits verwendet. Bitte einen neuen Code erzeugen.',409)
        return reply({data:{token,device:paired.data,expires_at}})
      }

      const actor = await authenticate(request)
      if (input.action === 'snapshot') {
        const recent = new Date(instant.getTime()-14*86400000).toISOString().slice(0,10)
        const results = await Promise.all([
          db.from('projects').select(actor.role === 'screen' ? SCREEN_PROJECTS : '*').order('created_at',{ascending:false}).limit(3000),
          db.from('production_jobs').select('*').order('updated_at',{ascending:false}).limit(5000),
          db.from('production_issues').select('*').order('state',{ascending:true}).order('updated_at',{ascending:false}).limit(5000),
          db.from('production_slides').select('*').order('position',{ascending:true}).limit(500),
          db.from('production_checklist_runs').select('*').gte('day', actor.role === 'screen' ? day : recent).order('day',{ascending:false}).limit(2000),
          db.from('production_settings').select('*').eq('id','main').maybeSingle(),
        ])
        if (results.some(result => result.error)) throw new Error('snapshot')
        const [projects,jobs,issues,slideResult,checklist,settings] = results
        let slides = (slideResult.data || []).filter(slide => actor.role === 'planner' || isSlideActive(slide,day))
        const paths = [...new Set(slides.map(slide=>slide.asset_path).filter(Boolean))]
        if (paths.length) {
          const urls = await db.storage.from(MEDIA_BUCKET).createSignedUrls(paths, 600)
          const byPath = Object.fromEntries((urls.data || []).filter(row=>!row.error&&row.signedUrl).map(row=>[row.path,row.signedUrl]))
          slides = slides.map(slide=>({...slide, asset_url: byPath[slide.asset_path] || null}))
        }
        const visible = new Set(slides.map(slide=>slide.id))
        const unfinishedProjects = new Set([
          ...(jobs.data || []).filter(job=>job.work_state !== 'done').map(job=>job.project_id),
          ...(issues.data || []).filter(issue=>issue.state === 'open').map(issue=>issue.project_id),
        ])
        const shownProjects = (projects.data || []).filter(project=>actor.role !== 'screen' || project.status !== 'ERLEDIGT' || unfinishedProjects.has(project.id))
        const projectIds = new Set(shownProjects.map(project=>project.id))
        return reply({data:{projects:shownProjects,jobs:(jobs.data || []).filter(job=>actor.role !== 'screen' || projectIds.has(job.project_id)),issues:(issues.data || []).filter(issue=>actor.role !== 'screen' || projectIds.has(issue.project_id)),slides,checklist_runs:(checklist.data || []).filter(run=>visible.has(run.slide_id)),settings:settings.data || defaultSettings,actor,server_time:instant.toISOString()}})
      }

      if (input.action === 'asset-url') {
        if (typeof input.path !== 'string' || !ASSET.test(input.path)) throw new ApiError('Datei ist ungültig.')
        if (actor.role !== 'planner') {
          const used = await db.from('production_slides').select('id,enabled,valid_from,valid_until,months').eq('asset_path',input.path).limit(500)
          if (used.error) throw new Error('asset permission')
          if (!(used.data || []).some(slide=>isSlideActive(slide,day))) throw new ApiError('Diese Datei ist nicht zur Anzeige freigegeben.',403)
        }
        const result = await db.storage.from(MEDIA_BUCKET).createSignedUrl(input.path, 600)
        if (result.error || !result.data?.signedUrl) throw new Error('asset sign')
        return reply({data:{url:result.data.signedUrl}})
      }
      requireWriter(actor)

      if (input.action === 'job-save') {
        requirePlanner(actor)
        const key = id(input.id), expected = revision(input.revision), payload = jobPayload(input.payload)
        const current = await getRow(db,'production_jobs',key)
        if (current && current.project_id !== payload.project_id) throw new ApiError('Ein Fertigungslos kann nicht auf einen anderen Auftrag verschoben werden.')
        await requireProject(db,payload.project_id)
        return reply({data:await saveRow(db,'production_jobs',key,expected,payload,actor,instant,current)},current?200:201)
      }
      if (input.action === 'job-action') {
        const key = id(input.id), expected = revision(input.revision)
        const current = await getRow(db,'production_jobs',key)
        if (!current) throw new ApiError('Fertigungslos nicht gefunden.',404)
        if (current.revision !== expected) conflict()
        if (['start','complete'].includes(input.operation)) await checkStageBlocks(db,current)
        const patch = advanceJob(current,input,actor,instant)
        return reply({data:await saveRow(db,'production_jobs',key,expected,patch,actor,instant,current)})
      }
      if (input.action === 'issue-save') {
        const key=id(input.id), expected=revision(input.revision), payload=issuePayload(input.payload)
        const current=await getRow(db,'production_issues',key)
        if (actor.role !== 'planner' && current) throw new ApiError('Bestehende Punkte kann die Planung bearbeiten. Du kannst einen neuen Punkt melden oder einen Punkt erledigen.',403)
        if (actor.role !== 'planner' && payload.state !== 'open') throw new ApiError('Neue Punkte werden zunächst offen gemeldet.')
        if (current && current.project_id !== payload.project_id) throw new ApiError('Der Auftrag eines offenen Punkts kann nicht geändert werden.')
        await requireProject(db,payload.project_id)
        if (payload.job_id) {
          const job=await getRow(db,'production_jobs',payload.job_id)
          if (!job || job.project_id !== payload.project_id) throw new ApiError('Fertigungslos und Auftrag passen nicht zusammen.')
          if (payload.stage && !PHASES[job.workflow_type].includes(payload.stage)) throw new ApiError('Der Arbeitsschritt gehört nicht zu diesem Fertigungslos.')
        }
        const resolved = payload.state === 'resolved' ? {resolved_at: current?.resolved_at || instant.toISOString(),resolved_by:current?.resolved_by || actor.name} : {resolved_at:null,resolved_by:null}
        return reply({data:await saveRow(db,'production_issues',key,expected,payload,actor,instant,current,resolved)},current?200:201)
      }
      if (input.action === 'issue-resolve') {
        const key=id(input.id), expected=revision(input.revision), resolved=boolean(input.resolved)
        const current=await getRow(db,'production_issues',key)
        if (!current) throw new ApiError('Offener Punkt nicht gefunden.',404)
        return reply({data:await saveRow(db,'production_issues',key,expected,{state:resolved?'resolved':'open',resolved_at:resolved?instant.toISOString():null,resolved_by:resolved?actor.name:null},actor,instant,current)})
      }
      if (input.action === 'slide-save') {
        requirePlanner(actor)
        const key=id(input.id), expected=revision(input.revision), payload=slidePayload(input.payload)
        const current=await getRow(db,'production_slides',key)
        return reply({data:await saveRow(db,'production_slides',key,expected,payload,actor,instant,current)},current?200:201)
      }
      if (input.action === 'checklist-check') {
        const slide_id=id(input.slide_id), expected=revision(input.revision), checked=boolean(input.done)
        if (date(input.day) !== day) throw new ApiError('Kontrollen können nur für den heutigen Tag in Berlin erfasst werden.')
        const slide=await getRow(db,'production_slides',slide_id)
        if (!slide || slide.type !== 'checklist' || !isSlideActive(slide,day)) throw new ApiError('Diese Checkliste ist heute nicht aktiv.',404)
        if (typeof input.item_id !== 'string' || !slide.items.some(item=>item.id===input.item_id)) throw new ApiError('Der Kontrollpunkt gehört nicht zur aktuellen Checkliste.')
        const found=await db.from('production_checklist_runs').select('*').eq('slide_id',slide_id).eq('day',day).maybeSingle()
        if (found.error) throw new Error('checklist lookup')
        const current=found.data
        if ((!current && expected !== 0) || (current && current.revision !== expected)) conflict()
        const changed = current && current.slide_revision !== slide.revision
        const checks=Object.assign(Object.create(null), changed?{}:(current?.checks || {}))
        checks[input.item_id]={done:checked,at:instant.toISOString(),by:actor.name}
        const history=changed?[...(current.history || []),{slide_revision:current.slide_revision,checks:current.checks,replaced_at:instant.toISOString()}]:(current?.history || [])
        if (history.length > 100) throw new ApiError('Die Checkliste wurde heute sehr oft geändert. Bitte in der Planung prüfen.')
        const payload={slide_id,day,slide_revision:slide.revision,checks,history}
        return reply({data:await saveRow(db,'production_checklist_runs',current?.id || crypto.randomUUID(),expected,payload,actor,instant,current)},current?200:201)
      }
      if (input.action === 'settings-save') {
        requirePlanner(actor)
        const expected=revision(input.revision), payload=settingsPayload(input.payload)
        if (payload.presentation.slide_id) {
          const slide=await getRow(db,'production_slides',payload.presentation.slide_id)
          if (!slide || !isSlideActive(slide,day)) throw new ApiError('Bitte eine aktuell aktive Infoseite auswählen.')
        }
        const current=await getRow(db,'production_settings','main')
        if (!current || current.revision !== expected) conflict()
        const result=await db.from('production_settings').update({...payload,...mutationStamp(actor,instant),revision:expected+1}).eq('id','main').eq('revision',expected).select('*').maybeSingle()
        if (!result.error && !result.data) conflict()
        if (result.error) throw new Error('settings save')
        return reply({data:result.data})
      }
      if (input.action === 'asset-upload') {
        requirePlanner(actor)
        const extension=typeof input.content_type === 'string' && Object.hasOwn(MEDIA,input.content_type) ? MEDIA[input.content_type] : null
        if (!extension) throw new ApiError('Bitte PNG, JPEG, WebP oder PDF hochladen.')
        text(input.filename,250,true)
        if (input.size !== undefined) number(input.size,1,MEDIA_LIMIT,true)
        const bucket=await db.storage.getBucket(MEDIA_BUCKET)
        if (bucket.error || bucket.data?.public !== false || !bucket.data.file_size_limit || bucket.data.file_size_limit > MEDIA_LIMIT) throw new ApiError('Die geschützte Bildschirmablage ist noch nicht verfügbar.',503)
        const path='production/'+crypto.randomUUID()+'.'+extension
        const result=await db.storage.from(MEDIA_BUCKET).createSignedUploadUrl(path)
        if (result.error || !result.data?.signedUrl) throw new Error('asset upload')
        return reply({data:{path,signed_url:result.data.signedUrl}})
      }
      if (input.action === 'screen-pair-create') {
        requirePlanner(actor)
        const code=randomCode(), expires_at=new Date(instant.getTime()+10*60000).toISOString()
        const result=await db.from('production_screen_devices').insert({id:crypto.randomUUID(),name:text(input.name,120)||'Werkstattbildschirm',pair_hash:await hash(code),pair_expires_at:expires_at,created_by:actor.name}).select('id,name').single()
        if (result.error) throw new Error('pair create')
        return reply({data:{...result.data,code:code.match(/.{4}/g).join('-'),expires_at}},201)
      }
      if (input.action === 'screen-devices') {
        requirePlanner(actor)
        const result=await db.from('production_screen_devices').select('id,name,created_at,paired_at,pair_expires_at,expires_at,revoked_at').order('created_at',{ascending:false}).limit(100)
        if (result.error) throw new Error('screen list')
        return reply({data:result.data || []})
      }
      if (input.action === 'screen-revoke') {
        requirePlanner(actor)
        const result=await db.from('production_screen_devices').update({revoked_at:instant.toISOString(),pair_hash:null,pair_expires_at:null}).eq('id',id(input.id)).select('id,name,revoked_at').maybeSingle()
        if (result.error) throw new Error('screen revoke')
        if (!result.data) throw new ApiError('Bildschirm nicht gefunden.',404)
        return reply({data:result.data})
      }
      throw new ApiError('Diese Aktion ist nicht verfügbar.')
    } catch (error) {
      return reply({error:error instanceof ApiError?error.message:'Laden oder Speichern fehlgeschlagen. Bitte erneut versuchen.',...(error instanceof ApiError && error.code ? {code:error.code}:{})},error instanceof ApiError?error.status:500)
    }
  }
}
