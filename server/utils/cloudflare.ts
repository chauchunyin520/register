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
  // Fail closed: with an empty secret anyone could forge QR tokens, so
  // refuse to sign at all instead of signing with an empty key.
  if (!secret) throw createError({ statusCode: 500, statusMessage: 'NUXT_CHECKIN_SECRET is not configured' })
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  )
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(registrationId))
  return `${registrationId}.${b64url(new Uint8Array(sig))}`
}

export async function verifyToken(token: string, secret: string): Promise<string | null> {
  // Fail closed: an empty secret must never verify a token.
  if (!secret) return null
  const [id, sig] = (token || '').split('.')
  if (!id || !sig) return null
  const expected = await signToken(id, secret)
  // Constant-time-ish comparison
  if (expected.length !== token.length) return null
  let diff = 0
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ token.charCodeAt(i)
  return diff === 0 ? id : null
}

// --- Admin session -----------------------------------------------------------
// Login uses the admin token as the password. On success the server sets an
// httpOnly cookie: "<expiryUnix>.<HMAC(expiryUnix)>" signed with the check-in
// secret, so the token itself never lives in the browser. Admin APIs accept
// either the x-admin-token header (scripts) or this session cookie (browser).
export const SESSION_COOKIE = 'admin_session'
const SESSION_TTL_SECONDS = 8 * 60 * 60

export async function createSessionValue(secret: string): Promise<string> {
  // Fail closed: a session signed with an empty secret would be forgeable.
  if (!secret) throw createError({ statusCode: 500, statusMessage: 'NUXT_CHECKIN_SECRET is not configured' })
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS
  const signed = await signToken(`admin:${exp}`, secret)
  return signed.slice('admin:'.length) // "<exp>.<sig>"
}

export async function verifySessionValue(value: string | undefined, secret: string): Promise<boolean> {
  if (!value || !secret) return false
  const exp = Number((value.split('.')[0] || ''))
  if (!exp || exp < Math.floor(Date.now() / 1000)) return false
  const verified = await verifyToken(`admin:${value}`, secret)
  return verified === `admin:${exp}`
}

export async function isAdmin(event: any): Promise<boolean> {
  const config = useRuntimeConfig(event)
  const token = getHeader(event, 'x-admin-token') || getHeader(event, 'authorization')?.replace('Bearer ', '')
  if (config.adminToken && token && token === config.adminToken) return true
  const cookie = getCookie(event, SESSION_COOKIE)
  return verifySessionValue(cookie, config.checkinSecret)
}

export async function requireAdmin(event: any) {
  if (!(await isAdmin(event))) {
    throw createError({ statusCode: 401, statusMessage: 'Admin login required' })
  }
}
