import { getDB, requireAdmin } from '../../utils/cloudflare'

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
    const rows = [['id', 'email', 'status', 'created_at', 'checked_in_at'],
      ...results.map((r: any) => [r.id, r.email, r.status, r.created_at, r.checked_in_at || ''])]
    setHeader(event, 'content-type', 'text/csv; charset=utf-8')
    setHeader(event, 'content-disposition', 'attachment; filename="registrations.csv"')
    return rows.map(r => r.join(',')).join('\n')
  }
  return results
})
