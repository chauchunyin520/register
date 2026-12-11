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
  // Random nonce: the signature alone is a pure function of the expiry,
  // so two logins in the same second would otherwise get the identical
  // session value — and revoking one would revoke the other. The nonce
  // makes every login unique even within the same second.
  const nonce = b64url(crypto.getRandomValues(new Uint8Array(16)))
  const signed = await signToken(`admin:${exp}:${nonce}`, secret)
  return signed.slice('admin:'.length) // "<exp>:<nonce>.<sig>"
}

export async function verifySessionValue(value: string | undefined, secret: string, kv?: any): Promise<boolean> {
  if (!value || !secret) return false
  const [head, sig] = value.split('.')
  if (!head || !sig) return false
  const exp = Number(head.split(':')[0] || '')
  if (!exp || exp < Math.floor(Date.now() / 1000)) return false
  // verifyToken splits on '.', so the id is everything before it:
  // "admin:<exp>" for old-format values, "admin:<exp>:<nonce>" for new
  // ones. Old sessions (no nonce) keep verifying until they expire.
  const verified = await verifyToken(`admin:${value}`, secret)
  if (verified !== `admin:${head}`) return false
  // Revocation check (best-effort, fail open): a KV failure must not lock
  // admins out, but a revoked hit fails closed.
  if (kv) {
    try {
      if (await kv.get(`${REVOKED_SESSION_PREFIX}${sig}`)) return false
    } catch { /* fail open on KV error */ }
  }
  return true
}

// --- Session revocation ------------------------------------------------------
// Sessions are stateless HMAC values, so logout alone cannot invalidate a
// cookie the browser already holds (or one copied before logout). On
// logout, record the session signature in KV until the session would
// have expired anyway; verifySessionValue rejects revoked sessions.
const REVOKED_SESSION_PREFIX = 'revoked-session:'

export async function revokeSessionValue(value: string | undefined, kv: any): Promise<void> {
  if (!value || !kv) return
  const parts = value.split('.')
  if (parts.length !== 2) return
  // Expiry is the first field of the head: "<exp>" (old format) or
  // "<exp>:<nonce>" (new format).
  const exp = Number(parts[0].split(':')[0] || '')
  if (!exp) return
  const ttl = exp - Math.floor(Date.now() / 1000)
  if (ttl <= 0) return // already expired — nothing to revoke
  try {
    await kv.put(`${REVOKED_SESSION_PREFIX}${parts[1]}`, '1', { expirationTtl: ttl })
  } catch { /* best-effort: revocation must never break logout */ }
}

export async function isAdmin(event: any): Promise<boolean> {
  const config = useRuntimeConfig(event)
  const token = getHeader(event, 'x-admin-token') || getHeader(event, 'authorization')?.replace('Bearer ', '')
  if (config.adminToken && token && token === config.adminToken) return true
  const cookie = getCookie(event, SESSION_COOKIE)
  return verifySessionValue(cookie, config.checkinSecret, getKV(event))
}

export async function requireAdmin(event: any) {
  if (!(await isAdmin(event))) {
    throw createError({ statusCode: 401, statusMessage: 'Admin login required' })
  }
}
