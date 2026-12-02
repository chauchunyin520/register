import { getDB, getKV, signToken } from '../../../utils/cloudflare'
import { GROUPS, UNIT_CODES, GRADES } from '../../../../shared/registration-options'

// POST /api/events/:id/register  body: { email }
// Free event, email is the only required field.
// Capacity is enforced inside D1 with a conditional INSERT, never by counting in KV:
//   1) INSERT as 'confirmed' only WHERE confirmed count < capacity
//   2) if that inserted 0 rows, INSERT as 'waitlisted'
// Duplicate email for the same event returns the existing registration (UNIQUE constraint).
export default defineEventHandler(async (event) => {
  const eventId = getRouterParam(event, 'id')!
  const body = await readBody(event)
  const email = String(body?.email || '').trim().toLowerCase()

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw createError({ statusCode: 400, statusMessage: '請輸入有效的電郵地址' })
  }

  // Staff profile fields: name is free text; the other three must be one of
  // the configured dropdown options (shared/registration-options.ts).
  const staffName = String(body?.staffName || '').trim()
  const groupName = String(body?.groupName || '')
  const unitCode = String(body?.unitCode || '')
  const grade = String(body?.grade || '')
  if (!staffName) throw createError({ statusCode: 400, statusMessage: '請填同工姓名' })
  if (!(GROUPS as readonly string[]).includes(groupName)) {
    throw createError({ statusCode: 400, statusMessage: '請選擇組別' })
  }
  if (!(UNIT_CODES as readonly string[]).includes(unitCode)) {
    throw createError({ statusCode: 400, statusMessage: '請選擇單位代碼' })
  }
  if (!(GRADES as readonly string[]).includes(grade)) {
    throw createError({ statusCode: 400, statusMessage: '請選擇職系' })
  }

  const db = getDB(event)
  const ev = await db.prepare('SELECT * FROM events WHERE id = ?').bind(eventId).first()
  if (!ev) throw createError({ statusCode: 404, statusMessage: '找不到活動' })
  if (ev.status !== 'open') throw createError({ statusCode: 400, statusMessage: '此活動已停止報名' })
  if (ev.closes_at && new Date(ev.closes_at) < new Date()) {
    throw createError({ statusCode: 400, statusMessage: '報名已截止' })
  }

  const existing = await db.prepare(
    'SELECT * FROM registrations WHERE event_id = ? AND email = ?'
  ).bind(eventId, email).first()
  if (existing && existing.status !== 'cancelled') {
    const config = useRuntimeConfig(event)
    return { ...existing, qrToken: await signToken(existing.id, config.checkinSecret), duplicate: true }
  }
  // A cancelled registration still occupies the UNIQUE (event_id, email) slot,
  // so remove it first — otherwise re-registering with the same email fails.
  if (existing?.status === 'cancelled') {
    await db.prepare('DELETE FROM registrations WHERE id = ?').bind(existing.id).run()
  }

  const id = crypto.randomUUID()

  // Two simultaneous submits for the same email can both pass the duplicate
  // check above, then collide on UNIQUE (event_id, email). Catch that race
  // and return the original registration instead of a 500.
  let status = 'confirmed'
  try {
    const confirmed = await db.prepare(`
      INSERT INTO registrations (id, event_id, email, staff_name, group_name, unit_code, grade, status)
      SELECT ?, ?, ?, ?, ?, ?, ?, 'confirmed'
      WHERE (SELECT COUNT(*) FROM registrations
             WHERE event_id = ? AND status IN ('confirmed','checked_in')) < ?
    `).bind(id, eventId, email, staffName, groupName, unitCode, grade, eventId, ev.capacity).run()

    if (!confirmed.meta?.changes) {
      await db.prepare(
        `INSERT INTO registrations (id, event_id, email, staff_name, group_name, unit_code, grade, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'waitlisted')`
      ).bind(id, eventId, email, staffName, groupName, unitCode, grade).run()
      status = 'waitlisted'
    }
  } catch (e: any) {
    const msg = String(e?.message || e || '')
    if (/UNIQUE|unique constraint/i.test(msg)) {
      const raced = await db.prepare(
        'SELECT * FROM registrations WHERE event_id = ? AND email = ?'
      ).bind(eventId, email).first()
      if (raced && raced.status !== 'cancelled') {
        const config = useRuntimeConfig(event)
        return { ...raced, qrToken: await signToken(raced.id, config.checkinSecret), duplicate: true }
      }
    }
    throw e
  }

  const config = useRuntimeConfig(event)
  const qrToken = await signToken(id, config.checkinSecret)

  // A registration changes the seats left, so drop the cached event list —
  // otherwise GET /api/events would keep showing the old seatsLeft for up to 60s.
  const kv = getKV(event)
  if (kv) await kv.delete('cache:events:list')

  // TODO (optional): send a confirmation email containing the QR code via Resend.
  // Cloudflare does not send email itself. Set RESEND_API_KEY / MAIL_FROM, then:
  // await $fetch('https://api.resend.com/emails', { method: 'POST', headers: {...}, body: {...} })

  return { id, event_id: eventId, email, status, qrToken, staff_name: staffName, group_name: groupName, unit_code: unitCode, grade }
})
