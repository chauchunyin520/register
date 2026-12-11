import { SESSION_COOKIE, getKV, revokeSessionValue } from '../../utils/cloudflare'

// POST /api/admin/logout — revoke the session and clear the cookie.
export default defineEventHandler(async (event) => {
  // Record the session signature in KV so a copied cookie cannot be
  // reused until the 8-hour expiry; best-effort, never blocks logout.
  await revokeSessionValue(getCookie(event, SESSION_COOKIE), getKV(event))
  deleteCookie(event, SESSION_COOKIE, { path: '/' })
  return { ok: true }
})
