import { getDB, requireAdmin } from '../../utils/cloudflare'
import { fmtHKTShort } from '../../utils/hk-format'

// GET /api/admin/checkins?eventId=xxx        (checked-in registrations only)
// GET /api/admin/checkins?eventId=xxx&format=csv
export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  const q = getQuery(event)
  if (!q.eventId) throw createError({ statusCode: 400, statusMessage: 'eventId is required' })

  const db = getDB(event)
  const { results } = await db.prepare(
    `SELECT * FROM registrations WHERE event_id = ? AND status = 'checked_in' ORDER BY checked_in_at ASC`
  ).bind(q.eventId).all()

  if (q.format === 'csv') {
    const csvCell = (v: any) => {
      const s = String(v ?? '')
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
    }
    const rows = [['staff_name', 'email', 'group_name', 'unit_code', 'grade', 'checked_in_at'],
      // checked_in_at is Hong Kong time, matching what the admin UI shows.
      ...results.map((r: any) => [r.staff_name || '', r.email, r.group_name || '', r.unit_code || '', r.grade || '', fmtHKTShort(r.checked_in_at)])]
    setHeader(event, 'content-type', 'text/csv; charset=utf-8')
    setHeader(event, 'content-disposition', 'attachment; filename="checkins.csv"')
    return rows.map(r => r.map(csvCell).join(',')).join('\n')
  }
  return results
})
