import { getDB, requireAdmin } from '../../utils/cloudflare'

// GET /api/admin/backup  (admin only)
// Full-site backup as a single JSON download: every event (including
// archived ones) and every registration in every status. No new columns
// are needed; this reads only the tables that already exist.
export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  const db = getDB(event)
  const { results: events } = await db.prepare(
    'SELECT * FROM events ORDER BY starts_at DESC'
  ).all()
  const { results: registrations } = await db.prepare(
    'SELECT * FROM registrations ORDER BY created_at ASC'
  ).all()
  const now = new Date()
  const stamp = now.toISOString().slice(0, 10)
  setHeader(event, 'Content-Disposition', `attachment; filename="register-backup-${stamp}.json"`)
  return {
    exportedAt: now.toISOString(),
    site: 'register-25p',
    counts: { events: events.length, registrations: registrations.length },
    events,
    registrations
  }
})
