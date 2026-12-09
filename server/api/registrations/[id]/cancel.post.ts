import { getDB, getKV, signToken, verifyToken } from '../../../utils/cloudflare'
import { sendMail, fmtHKT } from '../../../utils/mail'
import { qrToPngBase64 } from '../../../utils/qr-png'
// NOTE: no `qrcode` import here — that package cannot run in the Workers
// runtime (its PNG path needs a DOM canvas; its pngjs dependency crashes
// module evaluation). The QR PNG is rendered with the workerd-safe helper
// in server/utils/qr-png.ts instead.

// POST /api/registrations/:id/cancel  body: { token }
// The QR token doubles as the owner's proof, so no login is needed to cancel.
// If a confirmed or checked-in seat is freed, the earliest waitlisted
// registration is promoted (both statuses occupy a seat).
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
  if (reg.status === 'confirmed' || reg.status === 'checked_in') {
    // Only promote when the event can still take check-ins. A cancelled,
    // archived or draft event must not gain new confirmed registrations:
    // their QR would be refused at check-in, and the promotion email
    // would promise something that cannot happen.
    const ev = await db.prepare('SELECT * FROM events WHERE id = ?').bind(reg.event_id).first()
    const promotable = ev && (ev as any).status !== 'cancelled' && !(ev as any).archived && !(ev as any).draft
    if (promotable) {
      const next = await db.prepare(
        `SELECT * FROM registrations WHERE event_id = ? AND status = 'waitlisted' ORDER BY created_at ASC LIMIT 1`
      ).bind(reg.event_id).first()
      if (next) {
        await db.prepare(`UPDATE registrations SET status = 'confirmed' WHERE id = ?`).bind(next.id).run()
        promoted = next.email
        // Tell the promoted person they now have a confirmed seat (best-effort).
        // Attach their QR code: a waitlisted person never got one by email, so
        // "show your original QR" would otherwise leave them with nothing to show.
        try {
          const qrToken = await signToken(String(next.id), config.checkinSecret)
          let base64 = ''
          try {
            base64 = await qrToPngBase64(qrToken, 260)
          } catch { /* attachment unavailable; email still sends */ }
          await sendMail({
            to: String(next.email),
            subject: `【候補轉正】${ev.title} — 你已有確認名額`,
            html: `<p>${next.staff_name || ''}，你好！</p><p>「${ev.title}」有空位，你已由候補名單自動轉為<strong>已確認</strong>。</p><p>📍 ${ev.location || ''}<br/>🕐 ${fmtHKT(ev.starts_at)}</p><p>活動當日請出示附件嘅 QR code 簽到。</p>`,
            attachments: base64 ? [{ filename: 'checkin-qr.png', content: base64 }] : undefined
          })
        } catch { /* email failure must never fail the cancel */ }
      }
    }
  }
  return { cancelled: id, promoted }
})
