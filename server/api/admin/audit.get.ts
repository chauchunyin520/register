import { getDB, requireAdmin } from '../../utils/cloudflare'

// GET /api/admin/audit — latest 100 admin actions, newest first.
// Requires migration 0005 (admin_audit table).
export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  const db = getDB(event)
  try {
    const { results } = await db.prepare(
      'SELECT * FROM admin_audit ORDER BY created_at DESC LIMIT 100'
    ).all()
    return results
  } catch {
    throw createError({ statusCode: 400, statusMessage: '請先喺 D1 Console 執行 migration 0005（建立 admin_audit 表）' })
  }
})
