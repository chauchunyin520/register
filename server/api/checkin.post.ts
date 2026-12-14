import { getDB, verifyToken, requireAdmin } from '../utils/cloudflare'
import { hkDay } from '../utils/hk-date'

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
  // SELECT * (not a column list) so this keeps working if the archived
  // column is missing: ev.archived is then undefined, i.e. not archived.
  const ev = await db.prepare(
    'SELECT * FROM events WHERE id = ?'
  ).bind(reg.event_id).first()
  if (reg.status === 'cancelled' || reg.status === 'waitlisted') {
    throw createError({ statusCode: 400, statusMessage: `此報名狀態為 ${reg.status}，不能簽到` })
  }
  // An archived or cancelled event takes no new check-ins, even with a
  // valid QR. A merely closed event still checks in: registration closes
  // before the event starts, and check-in happens at the door.
  // These event checks run before the alreadyCheckedIn reply below:
  // re-scanning after the event was cancelled, archived or has ended
  // must say so, not cheerfully report "already checked in". The
  // record itself never changes either way — only the message.
  if ((ev as any)?.archived) {
    throw createError({ statusCode: 400, statusMessage: '此活動已歸檔，唔可以簽到' })
  }
  if ((ev as any)?.status === 'cancelled') {
    throw createError({ statusCode: 400, statusMessage: '此活動已取消，唔可以簽到' })
  }
  if ((ev as any)?.draft) {
    throw createError({ statusCode: 400, statusMessage: '此活動係草稿，未開放報名，唔可以簽到' })
  }
  // Check-in only works on the event day (Hong Kong date). A QR scanned
  // days early or late would otherwise mark attendance for the wrong day.
  // An invalid start time skips the check (fail open) — all write paths
  // validate the format, so this should not happen.
  const startMs = (ev as any)?.starts_at ? new Date((ev as any).starts_at).getTime() : NaN
  if (!isNaN(startMs)) {
    if (hkDay(startMs) > hkDay(Date.now())) {
      throw createError({ statusCode: 400, statusMessage: '未到活動當日，唔可以簽到' })
    }
    if (hkDay(startMs) < hkDay(Date.now())) {
      throw createError({ statusCode: 400, statusMessage: '活動已經結束，唔可以簽到' })
    }
  }
  // Repeat scan on the day of a live (open or merely closed) event:
  // report the existing check-in instead of double-counting.
  if (reg.status === 'checked_in') return { ...reg, event: ev, alreadyCheckedIn: true }

  // Store the check-in time as an ISO string in UTC, not SQLite
  // datetime('now'): the naive 'YYYY-MM-DD HH:MM:SS' form has no timezone
  // marker and used to display 8 hours early in Hong Kong.
  // The UPDATE is conditional on status = 'confirmed': two scans of the
  // same QR at the same moment must not both succeed. If this update
  // affects 0 rows, the status changed under us — re-read and report
  // the real state instead of overwriting it.
  const done = await db.prepare(
    `UPDATE registrations SET status = 'checked_in', checked_in_at = ? WHERE id = ? AND status = 'confirmed'`
  ).bind(new Date().toISOString(), registrationId).run()
  if (!done.meta?.changes) {
    const current = await db.prepare('SELECT * FROM registrations WHERE id = ?').bind(registrationId).first()
    if (current && (current as any).status === 'checked_in') {
      return { ...current, event: ev, alreadyCheckedIn: true }
    }
    throw createError({ statusCode: 400, statusMessage: `此報名狀態為 ${(current as any)?.status || '未知'}，不能簽到` })
  }

  // Re-read so the reply carries the real checked_in_at, not the pre-update row.
  const updated = await db.prepare('SELECT * FROM registrations WHERE id = ?').bind(registrationId).first()
  return { ...updated, event: ev, alreadyCheckedIn: false }
})
