import { getDB, getKV, requireAdmin, signToken } from '../../../utils/cloudflare'
import { logAdmin } from '../../../utils/audit'
import { sendMail, fmtHKT } from '../../../utils/mail'
// NOTE: no top-level `import QRCode from 'qrcode'` — that package pulls in
// pngjs, whose Node stream base class does not resolve in the Workers
// bundle, crashing module evaluation and 500ing every request to this
// route. The QR PNG is generated lazily inside the try block below.

// PATCH /api/admin/registrations/:id  body: { status }
// Admin status management with the same seat rules as the public flows:
// - promoting to confirmed needs a free seat (checked against capacity)
// - freeing a confirmed/checked-in seat (cancel or demote to waitlist)
//   promotes the earliest waitlisted registration, excluding the moved one
// - checked_in can only come from confirmed (or stay checked_in)
const STATUSES = ['confirmed', 'waitlisted', 'checked_in', 'cancelled']

export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  const id = getRouterParam(event, 'id')
  const body = await readBody(event)
  const next = String(body?.status || '')
  if (!STATUSES.includes(next)) {
    throw createError({ statusCode: 400, statusMessage: '狀態不正確' })
  }
  const db = getDB(event)
  const reg = await db.prepare('SELECT * FROM registrations WHERE id = ?').bind(id).first()
  if (!reg) throw createError({ statusCode: 404, statusMessage: '找不到報名紀錄' })
  if (reg.status === next) return { ...reg, promoted: null }

  const ev = await db.prepare('SELECT * FROM events WHERE id = ?').bind(reg.event_id).first()
  const occupiesSeat = (s: string) => s === 'confirmed' || s === 'checked_in'
  let promoted: string | null = null

  if (next === 'checked_in' && reg.status !== 'confirmed') {
    throw createError({ statusCode: 400, statusMessage: '只有已確認的報名可以簽到' })
  }
  if (next === 'confirmed' && !occupiesSeat(reg.status as string)) {
    const { results } = await db.prepare(
      `SELECT COUNT(*) AS c FROM registrations WHERE event_id = ? AND status IN ('confirmed','checked_in')`
    ).bind(reg.event_id).all()
    const taken = Number((results[0] as any)?.c || 0)
    if (ev && taken >= Number(ev.capacity)) {
      throw createError({ statusCode: 400, statusMessage: '名額已滿，未能改為已確認' })
    }
  }

  const checkedInAt = next === 'checked_in' ? (reg.checked_in_at || new Date().toISOString()) : reg.checked_in_at
  await db.prepare('UPDATE registrations SET status = ?, checked_in_at = ? WHERE id = ?')
    .bind(next, next === 'checked_in' ? checkedInAt : reg.checked_in_at, id).run()

  // A seat was freed: promote the earliest waitlisted (other than this row).
  if (occupiesSeat(reg.status as string) && !occupiesSeat(next)) {
    const nextInLine = await db.prepare(
      `SELECT id FROM registrations WHERE event_id = ? AND status = 'waitlisted' AND id != ?
       ORDER BY created_at ASC LIMIT 1`
    ).bind(reg.event_id, id).first()
    if (nextInLine) {
      await db.prepare(`UPDATE registrations SET status = 'confirmed' WHERE id = ?`).bind(nextInLine.id).run()
      promoted = String(nextInLine.id)
      // Attach their QR code: a waitlisted person never got one by email, so
      // "show your original QR" would otherwise leave them with nothing to show.
      try {
        const promotedRow = await db.prepare('SELECT * FROM registrations WHERE id = ?').bind(nextInLine.id).first()
        if (promotedRow && ev) {
          const config = useRuntimeConfig(event)
          const qrToken = await signToken(String(promotedRow.id), config.checkinSecret)
          let base64 = ''
          try {
            const { default: QRCode } = await import('qrcode')
            const qrPng = await QRCode.toDataURL(qrToken, { width: 260 })
            base64 = qrPng.split(',')[1] || ''
          } catch { /* attachment unavailable; email still sends */ }
          await sendMail({
            to: String(promotedRow.email),
            subject: `【候補轉正】${ev.title} — 你已有確認名額`,
            html: `<p>${promotedRow.staff_name || ''}，你好！</p><p>「${ev.title}」有空位，你已由候補名單自動轉為<strong>已確認</strong>。</p><p>📍 ${ev.location || ''}<br/>🕐 ${fmtHKT(ev.starts_at)}</p><p>活動當日請出示附件嘅 QR code 簽到。</p>`,
            attachments: base64 ? [{ filename: 'checkin-qr.png', content: base64 }] : undefined
          })
        }
      } catch { /* best-effort only */ }
    }
  }

  const kv = getKV(event)
  if (kv) { try { await kv.delete('cache:events:list') } catch { /* cache is best-effort */ } }

  await logAdmin(db, 'registration_status', 'registration', id,
    `「${(ev as any)?.title || ''}」${reg.staff_name || reg.email}：${reg.status} → ${next}${promoted ? '（候補自動轉正）' : ''}`)
  const updated = await db.prepare('SELECT * FROM registrations WHERE id = ?').bind(id).first()
  return { ...updated, promoted }
})
