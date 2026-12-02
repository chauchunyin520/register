// Helpers for Cloudflare bindings + QR check-in tokens.
// Runs on the Workers / Pages edge runtime: Web Crypto only, no Node APIs.

export function getDB(event: any) {
  const db = event.context.cloudflare?.env?.DB
  if (!db) throw createError({ statusCode: 500, statusMessage: 'D1 binding DB is not configured' })
  return db
}

export function getKV(event: any) {
  return event.context.cloudflare?.env?.KV ?? null
}

export function getBucket(event: any) {
  return event.context.cloudflare?.env?.BUCKET ?? null
}

function b64url(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

// QR token = registrationId + '.' + HMAC-SHA256(registrationId) in base64url.
// The QR code itself carries no personal data (no email).
export async function signToken(registrationId: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  )
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(registrationId))
  return `${registrationId}.${b64url(new Uint8Array(sig))}`
}

export async function verifyToken(token: string, secret: string): Promise<string | null> {
  const [id, sig] = (token || '').split('.')
  if (!id || !sig) return null
  const expected = await signToken(id, secret)
  // Constant-time-ish comparison
  if (expected.length !== token.length) return null
  let diff = 0
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ token.charCodeAt(i)
  return diff === 0 ? id : null
}

export function requireAdmin(event: any) {
  const config = useRuntimeConfig(event)
  const token = getHeader(event, 'x-admin-token') || getHeader(event, 'authorization')?.replace('Bearer ', '')
  if (!config.adminToken || token !== config.adminToken) {
    throw createError({ statusCode: 401, statusMessage: 'Admin token required' })
  }
}
