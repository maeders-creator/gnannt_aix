import { ApiError } from './model.mjs'
const enc = new TextEncoder()
export async function hash(value) { return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(value))), byte => byte.toString(16).padStart(2, '0')).join('') }
export async function sign(secret, value) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return Array.from(new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(value))), byte => byte.toString(16).padStart(2, '0')).join('')
}
export function safeEqual(a, b) { if (a.length !== b.length) return false; let different = 0; for (let i=0;i<a.length;i++) different |= a.charCodeAt(i) ^ b.charCodeAt(i); return different === 0 }
export function randomToken() { return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'') }
export function randomCode() { const alphabet='23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; return Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => alphabet[byte % alphabet.length]).join('') }
export function createAuthenticator(db, { secret, now = () => new Date() } = {}) {
  return async request => {
    const planner = request.headers.get('x-planer-session') || ''
    const staff = request.headers.get('x-monteur-token') || ''
    const screen = request.headers.get('x-screen-token') || ''
    if ([planner,staff,screen].filter(Boolean).length !== 1) throw new ApiError('Bitte genau einen gültigen Portalzugang verwenden.', 401)
    if (planner) {
      const parts = planner.split('.')
      if (!secret || planner.length > 500 || parts.length !== 3 || parts[0] !== 'planer' || !/^\d{13}$/.test(parts[1]) || Number(parts[1]) <= now().getTime() || !/^[0-9a-f]{64}$/.test(parts[2]) || !safeEqual(parts[2], await sign(secret, parts[0] + '.' + parts[1]))) throw new ApiError('Planer-Sitzung abgelaufen. Bitte erneut anmelden.', 401)
      return {id:'planner', name:'Planer', role:'planner'}
    }
    const token = staff || screen
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new ApiError('Zugang ist ungültig.', 401)
    if (staff) {
      const result = await db.from('monteur_access').select('id,name').eq('token_hash', await hash(token)).eq('active', true).maybeSingle()
      if (result.error) throw new ApiError('Zugang konnte nicht geprüft werden.', 503)
      if (!result.data) throw new ApiError('Persönlicher Zugang ist ungültig oder deaktiviert.', 401)
      return {id: 'monteur:' + result.data.id, name: result.data.name, role:'staff'}
    }
    const result = await db.from('production_screen_devices').select('id,name,expires_at').eq('token_hash', await hash(token)).is('revoked_at', null).gt('expires_at', now().toISOString()).maybeSingle()
    if (result.error) throw new ApiError('Bildschirmzugang konnte nicht geprüft werden.', 503)
    if (!result.data) throw new ApiError('Bildschirmzugang abgelaufen oder deaktiviert. Bitte am Tablet neu verbinden.', 401)
    return {id:'screen:' + result.data.id, name:result.data.name, role:'screen', expires_at:result.data.expires_at}
  }
}
