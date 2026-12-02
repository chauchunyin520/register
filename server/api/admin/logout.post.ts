import { SESSION_COOKIE } from '../../utils/cloudflare'

// POST /api/admin/logout — clear the session cookie.
export default defineEventHandler(async (event) => {
  deleteCookie(event, SESSION_COOKIE, { path: '/' })
  return { ok: true }
})
