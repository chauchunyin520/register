import { createSessionValue, SESSION_COOKIE } from '../../utils/cloudflare'

// POST /api/admin/login  body: { token }
// The admin token doubles as the staff password. On success, set a signed
// httpOnly session cookie (8h). The token itself is never stored in a cookie.
export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const body = await readBody(event)
  const token = String(body?.token || '')
  if (!config.adminToken || token !== config.adminToken) {
    throw createError({ statusCode: 401, statusMessage: 'Token 不正確' })
  }
  const value = await createSessionValue(config.checkinSecret)
  const secure = getRequestURL(event).protocol === 'https:'
  setCookie(event, SESSION_COOKIE, value, {
    httpOnly: true, sameSite: 'lax', path: '/', maxAge: 8 * 60 * 60, secure
  })
  return { ok: true }
})
