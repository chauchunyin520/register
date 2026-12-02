import { requireAdmin } from '../../utils/cloudflare'

// GET /api/admin/me — used by the admin page guard. 200 when logged in, else 401.
export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  return { admin: true }
})
