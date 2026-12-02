import { getDB, verifyToken, requireAdmin } from '../utils/cloudflare'

// POST /api/checkin  header: x-admin-token  body: { token }
// Verifies the QR token signature, then marks the registration checked_in.
// Scanning the same QR twice returns alreadyCheckedIn instead of double-counting.
export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  const body = await readBody(event)
  const config = useRuntimeConfig(event)

  const registrationId = await verifyToken(String(body?.token || ''), config.checkinSecret)
  if (!registrationId) throw createError({ statusCode: 400, statusMessage: 'QR code 無效' })

  const db = getDB(event)
  const reg = await db.prepare('SELECT * FROM registrations WHERE id = ?').bind(registrationId).first()
  if (!reg) throw createError({ statusCode: 404, statusMessage: '找不到報名紀錄' })
  // Include the event so the check-in page can show which event this is for.
  const ev = await db.prepare(
    'SELECT id, title, starts_at, location FROM events WHERE id = ?'
  ).bind(reg.event_id).first()
  if (reg.status === 'cancelled' || reg.status === 'waitlisted') {
    throw createError({ statusCode: 400, statusMessage: `此報名狀態為 ${reg.status}，不能簽到` })
  }
  if (reg.status === 'checked_in') return { ...reg, event: ev, alreadyCheckedIn: true }

  await db.prepare(
    `UPDATE registrations SET status = 'checked_in', checked_in_at = datetime('now') WHERE id = ?`
  ).bind(registrationId).run()

  // Re-read so the reply carries the real checked_in_at, not the pre-update row.
  const updated = await db.prepare('SELECT * FROM registrations WHERE id = ?').bind(registrationId).first()
  return { ...updated, event: ev, alreadyCheckedIn: false }
})
