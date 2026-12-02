import { getDB, getKV, verifyToken } from '../../../utils/cloudflare'

// POST /api/registrations/:id/cancel  body: { token }
// The QR token doubles as the owner's proof, so no login is needed to cancel.
// If a confirmed seat is freed, the earliest waitlisted registration is promoted.
export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')!
  const body = await readBody(event)
  const config = useRuntimeConfig(event)
  const verified = await verifyToken(String(body?.token || ''), config.checkinSecret)
  if (verified !== id) throw createError({ statusCode: 403, statusMessage: 'Token 無效' })

  const db = getDB(event)
  const reg = await db.prepare('SELECT * FROM registrations WHERE id = ?').bind(id).first()
  if (!reg) throw createError({ statusCode: 404, statusMessage: '找不到報名紀錄' })
  // Already cancelled: return without promoting again, or a second cancel
  // would wrongly promote another waitlisted person without freeing a seat.
  if (reg.status === 'cancelled') return { cancelled: id, promoted: null, alreadyCancelled: true }

  await db.prepare(`UPDATE registrations SET status = 'cancelled' WHERE id = ?`).bind(id).run()

  // Cancelling (and a promotion) changes the seats left, so drop the cached
  // event list — otherwise GET /api/events would keep showing the old seatsLeft for up to 60s.
  const kv = getKV(event)
  if (kv) await kv.delete('cache:events:list')

  let promoted = null
  if (reg.status === 'confirmed') {
    const next = await db.prepare(
      `SELECT * FROM registrations WHERE event_id = ? AND status = 'waitlisted' ORDER BY created_at ASC LIMIT 1`
    ).bind(reg.event_id).first()
    if (next) {
      await db.prepare(`UPDATE registrations SET status = 'confirmed' WHERE id = ?`).bind(next.id).run()
      promoted = next.email
      // TODO: email the promoted person (Resend), same hook as in register.post.ts
    }
  }
  return { cancelled: id, promoted }
})
