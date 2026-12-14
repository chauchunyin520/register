import { getDB, getKV, signToken, verifyToken } from '../../../utils/cloudflare'
import { logAdmin } from '../../../utils/audit'
import { sendMail, fmtHKT } from '../../../utils/mail'
import { qrToPngBase64 } from '../../../utils/qr-png'
import { escapeHtml } from '../../../utils/escape-html'
import { hkDay } from '../../../utils/hk-date'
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

  // A cancelled registration carries no check-in time.
  // The UPDATE is conditional on the status not already being 'cancelled':
  // two concurrent cancels must not both promote. If this update affects
  // 0 rows, the other cancel (or an admin change) got there first —
  // re-read and report the real state instead of promoting again.
  const done = await db.prepare(
    `UPDATE registrations SET status = 'cancelled', checked_in_at = NULL WHERE id = ? AND status != 'cancelled'`
  ).bind(id).run()
  if (!done.meta?.changes) {
    const current = await db.prepare('SELECT * FROM registrations WHERE id = ?').bind(id).first()
    if (current && (current as any).status === 'cancelled') {
      return { cancelled: id, promoted: null, alreadyCancelled: true }
    }
    throw createError({ statusCode: 400, statusMessage: `此報名狀態為 ${(current as any)?.status || '未知'}，不能取消` })
  }

  // Cancelling (and a promotion) changes the seats left, so drop the cached
  // event list — otherwise GET /api/events would keep showing the old seatsLeft for up to 60s.
  const kv = getKV(event)
  if (kv) { try { await kv.delete('cache:events:list') } catch { /* best-effort */ } }

  let promoted = null
  if (reg.status === 'confirmed' || reg.status === 'checked_in') {
    // Only promote when the event can still take check-ins. A cancelled,
    // archived or draft event must not gain new confirmed registrations:
    // their QR would be refused at check-in, and the promotion email
    // would promise something that cannot happen.
    const ev = await db.prepare('SELECT * FROM events WHERE id = ?').bind(reg.event_id).first()
    // No promotion once the event day has passed: the promoted person would
    // get a QR the check-in time window refuses, and the past event's
    // confirmed count would be wrong. Same-day promotion is still useful
    // (the check-in window allows the whole event day).
    const startMs = (ev as any)?.starts_at ? new Date((ev as any).starts_at).getTime() : NaN
    const dayNotPassed = isNaN(startMs) || hkDay(startMs) >= hkDay(Date.now())
    const promotable = ev && (ev as any).status !== 'cancelled' && !(ev as any).archived && !(ev as any).draft && dayNotPassed
    if (promotable) {
      // Two concurrent cancels can pick the same waitlisted person. The
      // conditional UPDATE makes only one of them win; the loser retries
      // with the next person in line (at most 3 attempts). The UPDATE
      // also claims the seat atomically — capacity is read live from
      // the events table, not from the ev row read above — or a
      // brand-new registration could take the freed seat first and the
      // promotion would still land, overfilling the event.
      for (let attempt = 0; attempt < 3; attempt++) {
        const next = await db.prepare(
          `SELECT * FROM registrations WHERE event_id = ? AND status = 'waitlisted' ORDER BY created_at ASC LIMIT 1`
        ).bind(reg.event_id).first()
        if (!next) break
        const done = await db.prepare(
          `UPDATE registrations SET status = 'confirmed' WHERE id = ? AND status = 'waitlisted'
           AND (SELECT COUNT(*) FROM registrations WHERE event_id = ? AND status IN ('confirmed','checked_in'))
               < (SELECT capacity FROM events WHERE id = ?)`
        ).bind(next.id, reg.event_id, reg.event_id).run()
        if (!done.meta?.changes) {
          // Distinguish the two causes: if the candidate is still
          // waitlisted, the seat filled up under us (a new registration
          // or another promotion took it) — stop, promoting anyone
          // else would overfill the event. If their status changed,
          // try the next person in line.
          const current = await db.prepare('SELECT status FROM registrations WHERE id = ?').bind(next.id).first()
          if (current && String((current as any).status) === 'waitlisted') break
          continue
        }
        // Return the promoted registration's id, not their email: the
        // caller only holds a QR token (no login) and must not learn
        // another participant's email address. Same as the admin PATCH
        // side, which returns the id.
        promoted = String(next.id)
        // Tell the promoted person they now have a confirmed seat (best-effort).
        // Attach their QR code: a waitlisted person never got one by email, so
        // "show your original QR" would otherwise leave them with nothing to show.
        let emailed = false
        try {
          const qrToken = await signToken(String(next.id), config.checkinSecret)
          let base64 = ''
          try {
            base64 = await qrToPngBase64(qrToken, 260)
          } catch { /* attachment unavailable; email still sends */ }
          emailed = await sendMail({
            to: String(next.email),
            subject: `【候補轉正】${ev.title} — 你已有確認名額`,
            html: `<p>${escapeHtml(next.staff_name)}，你好！</p><p>「${escapeHtml(ev.title)}」有空位，你已由候補名單自動轉為<strong>已確認</strong>。</p><p>📍 ${escapeHtml(ev.location || '')}<br/>🕐 ${fmtHKT(ev.starts_at)}</p><p>活動當日請出示附件嘅 QR code 簽到。</p>`,
            attachments: base64 ? [{ filename: 'checkin-qr.png', content: base64 }] : undefined
          })
        } catch { /* email failure must never fail the cancel */ }
        if (!emailed && (config as any).resendApiKey && (config as any).mailFrom) {
          // Only record real failures: when Resend is not configured at
          // all, every send "fails" by design and the admin already knows.
          await logAdmin(db, 'email_failed', 'registration', String(next.id),
            `「${(ev as any)?.title || ''}」候補轉正電郵寄送失敗（${next.email}）`)
        }
        break
      }
    }
  }
  return { cancelled: id, promoted }
})
