export const PRODUCTION_ENDPOINT = 'https://xhpwmebwvjpdhsjeyrug.supabase.co/functions/v1/gnannt-production'
export const SCREEN_TOKEN_KEY = 'gnannt_production_screen_token_v1'
export function createProductionClient({ plannerSession = '', staffToken = '', screenToken = '', endpoint = PRODUCTION_ENDPOINT, fetcher = globalThis.fetch } = {}) {
  async function call(action, payload = {}) {
    const headers = { 'Content-Type': 'application/json' }
    if (screenToken) headers['x-screen-token'] = screenToken
    else if (plannerSession) headers['x-planer-session'] = plannerSession
    else if (staffToken) headers['x-monteur-token'] = staffToken
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 25000)
    try {
      const response = await fetcher(endpoint, { method: 'POST', headers, body: JSON.stringify({ ...payload, action }), signal: controller.signal, cache: 'no-store' })
      let result
      try { result = await response.json() } catch { throw new Error('Der Server hat keine gültige Antwort gesendet. Bitte erneut versuchen.') }
      if (!response.ok || result.error) {
        const error = new Error(typeof result.error === 'string' ? result.error : result.error?.message || 'Die Änderung konnte nicht gespeichert werden.')
        error.code = result.code || result.error?.code
        error.status = response.status
        throw error
      }
      return result.data
    } catch (error) {
      if (error.name === 'AbortError') throw new Error('Die Verbindung dauert zu lange. Bitte den aktuellen Stand neu laden, bevor du erneut speicherst.')
      throw error
    } finally { clearTimeout(timeout) }
  }
  return {
    call,
    snapshot: () => call('snapshot'),
    assetUrl: async path => (await call('asset-url', { path })).url,
    async uploadAsset(file) {
      if (!file || file.size > 10 * 1024 * 1024 || !['image/png', 'image/jpeg', 'image/webp', 'application/pdf'].includes(file.type)) throw new Error('Bitte ein Bild (PNG/JPG/WebP) oder PDF mit höchstens 10 MB auswählen.')
      const result = await call('asset-upload', { filename: file.name, content_type: file.type })
      const response = await fetcher(result.signed_url, { method: 'PUT', headers: { 'Content-Type': file.type }, body: file })
      if (!response.ok) throw new Error('Die Datei konnte nicht hochgeladen werden. Die Infoseite wurde noch nicht geändert.')
      return result.path
    }
  }
}
