import { getDB, requireAdmin } from '../../utils/cloudflare'
import { fmtHKTShort } from '../../utils/hk-format'

// GET /api/admin/registrations?eventId=xxx        header: x-admin-token
// GET /api/admin/registrations?eventId=xxx&format=csv
export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  const q = getQuery(event)
  if (!q.eventId) throw createError({ statusCode: 400, statusMessage: 'eventId is required' })

  const db = getDB(event)
  const { results } = await db.prepare(
    'SELECT * FROM registrations WHERE event_id = ? ORDER BY created_at ASC'
  ).bind(q.eventId).all()

  if (q.format === 'csv') {
    // Quote fields containing a comma, quote or newline (RFC 4180) — an
    // email address may legally contain a comma, which would otherwise
    // shift the CSV columns.
    const csvCell = (v: any) => {
      const s = String(v ?? '')
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
    }
    const rows = [['id', 'staff_name', 'email', 'group_name', 'unit_code', 'grade', 'status', 'created_at', 'checked_in_at'],
      // Times are Hong Kong time, matching what the admin UI shows.
      // created_at is a naive UTC string, checked_in_at is ISO-Z (new)
      // or naive UTC (old) — fmtHKTShort parses both as UTC.
      ...results.map((r: any) => [r.id, r.staff_name || '', r.email, r.group_name || '', r.unit_code || '', r.grade || '', r.status, fmtHKTShort(r.created_at), fmtHKTShort(r.checked_in_at)])]
    setHeader(event, 'content-type', 'text/csv; charset=utf-8')
    setHeader(event, 'content-disposition', 'attachment; filename="registrations.csv"')
    return rows.map(r => r.map(csvCell).join(',')).join('\n')
  }
  return results
})
