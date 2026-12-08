import { createClient } from 'npm:@supabase/supabase-js@2.117.3'
import { createHandler } from './handler.mjs'

const keys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') || '{}')
const secret = keys.default || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const db = createClient(Deno.env.get('SUPABASE_URL')!, secret, {auth:{persistSession:false,autoRefreshToken:false}})
const defaults = 'https://gnannt-aix-83xs.vercel.app,https://gnannt-aix-83xs-maeders-9026s-projects.vercel.app,https://gnannt-aix-83xs-git-main-maeders-9026s-projects.vercel.app'
const allowedOrigins = (Deno.env.get('PRODUCTION_ALLOWED_ORIGINS') || defaults).split(',').map(value=>value.trim()).filter(Boolean)
Deno.serve(createHandler(db, {secret, allowedOrigins}))
