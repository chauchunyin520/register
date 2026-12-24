import { getDB, getKV, invalidateEventsListCache, requireAdmin, signToken } from '../../../utils/cloudflare'
import { logAdmin } from '../../../utils/audit'
import { sendMail, fmtHKT } from '../../../utils/mail'
import { sendRegistrationEmail } from '../../../utils/registration-mail'
import { qrToPngBase64 } from '../../../utils/qr-png'
import { escapeHtml } from '../../../utils/escape-html'
import { hkDay } from '../../../utils/hk-date'
// NOTE: no `qrcode` import here — that package cannot run in the Workers
// runtime (its PNG path needs a DOM canvas; its pngjs dependency crashes
// module evaluation). The QR PNG is rendered with the workerd-safe helper
// in server/utils/qr-png.ts instead.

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

  const checkedInAt = next === 'checked_in' ? (reg.checked_in_at || new Date().toISOString()) : reg.checked_in_at
  // A cancelled registration carries no check-in time.
  const nextCheckedInAt = next === 'cancelled' ? null : (next === 'checked_in' ? checkedInAt : reg.checked_in_at)
  if (next === 'confirmed' && !occupiesSeat(reg.status as string)) {
    // Atomic seat claim: check the seat and take it in one conditional
    // UPDATE, or two admins promoting at once can overfill the event
    // (both pass a count check, both update).
    //
    // The claim must match the exact status we read. The old
    // `status IN ('waitlisted','cancelled')` let a concurrent cancel be
    // silently undone (a waitlisted row cancelled in the meantime would
    // still be promoted), and a 0-row update could not tell "no seat"
    // from "status changed". Waitlisted and cancelled promotions now
    // take separate branches, each with its own exact match.
    if (reg.status === 'waitlisted') {
      if (ev) {
        // Capacity is read live from the events table inside the
        // statement, not from the ev row read at handler start: a
        // concurrent capacity shrink between the read and this UPDATE
        // must take effect at once, or the promotion overfills the
        // event. Same pattern as the auto-promotion claim below.
        const claimed = await db.prepare(
          `UPDATE registrations SET status = 'confirmed', checked_in_at = ? WHERE id = ? AND status = 'waitlisted'
           AND (SELECT COUNT(*) FROM registrations WHERE event_id = ? AND status IN ('confirmed','checked_in'))
               < (SELECT capacity FROM events WHERE id = ?)`
        ).bind(nextCheckedInAt, id, reg.event_id, reg.event_id).run()
        if (!claimed.meta?.changes) {
          // Distinguish the two causes: no free seat, or the status
          // changed under us (someone else confirmed, checked in or
          // cancelled it).
          const current = await db.prepare('SELECT status FROM registrations WHERE id = ?').bind(id).first()
          if (!current || String((current as any).status) !== 'waitlisted') {
            throw createError({ statusCode: 409, statusMessage: '此報名狀態剛剛被更改，請重新整理再試' })
          }
          throw createError({ statusCode: 400, statusMessage: '名額已滿，未能改為已確認' })
        }
      } else {
        // No event record: no capacity to check, but still make the
        // update conditional on the status we read, or a concurrent
        // change would be silently overwritten.
        const done = await db.prepare(
          `UPDATE registrations SET status = ?, checked_in_at = ? WHERE id = ? AND status = 'waitlisted'`
        ).bind(next, nextCheckedInAt, id).run()
        if (!done.meta?.changes) {
          throw createError({ statusCode: 409, statusMessage: '此報名狀態剛剛被更改，請重新整理再試' })
        }
      }
    } else {
      // reg.status === 'cancelled': a manual restore to confirmed.
      // Same capacity check as the waitlisted promotion, but a separate
      // branch so a cancelled row can never be promoted through the
      // waitlisted path. No confirmation email is sent here (the
      // waitlisted→confirmed email below only runs for waitlisted rows).
      if (ev) {
        // Capacity is read live from the events table inside the
        // statement (see the waitlisted branch above): a concurrent
        // capacity shrink between the read and this UPDATE must take
        // effect at once, or the restore overfills the event.
        const claimed = await db.prepare(
          `UPDATE registrations SET status = 'confirmed', checked_in_at = ? WHERE id = ? AND status = 'cancelled'
           AND (SELECT COUNT(*) FROM registrations WHERE event_id = ? AND status IN ('confirmed','checked_in'))
               < (SELECT capacity FROM events WHERE id = ?)`
        ).bind(nextCheckedInAt, id, reg.event_id, reg.event_id).run()
        if (!claimed.meta?.changes) {
          const current = await db.prepare('SELECT status FROM registrations WHERE id = ?').bind(id).first()
          if (!current || String((current as any).status) !== 'cancelled') {
            throw createError({ statusCode: 409, statusMessage: '此報名狀態剛剛被更改，請重新整理再試' })
          }
          throw createError({ statusCode: 400, statusMessage: '名額已滿，未能改為已確認' })
        }
      } else {
        const done = await db.prepare(
          `UPDATE registrations SET status = ?, checked_in_at = ? WHERE id = ? AND status = 'cancelled'`
        ).bind(next, nextCheckedInAt, id).run()
        if (!done.meta?.changes) {
          throw createError({ statusCode: 409, statusMessage: '此報名狀態剛剛被更改，請重新整理再試' })
        }
      }
    }
  } else {
    // Conditional on the status we read: two admins changing the same
    // registration at once must not both promote (see the auto-promotion
    // block below). A 0-row update means the status changed under us.
    // (A no-op change to the same status is not a conflict: SQLite may
    // report 0 changes for it, so only treat it as one when the status
    // actually differs.)
    const done = await db.prepare(
      `UPDATE registrations SET status = ?, checked_in_at = ? WHERE id = ? AND status = ?`
    ).bind(next, nextCheckedInAt, id, reg.status).run()
    if (!done.meta?.changes && next !== reg.status) {
      throw createError({ statusCode: 409, statusMessage: '此報名狀態剛剛被更改，請重新整理再試' })
    }
  }

  // A seat was freed: promote the earliest waitlisted (other than this row).
  // Only when the event can still take check-ins — a cancelled, archived
  // or draft event must not gain new confirmed registrations (their QR
  // would be refused at check-in, and the promotion email would promise
  // something that cannot happen). The event day must not have passed
  // either, for the same reason. Manual status changes by the admin are
  // deliberately not gated this way, so records can still be corrected
  // by hand; only the automatic promotion is gated.
  const startMs = (ev as any)?.starts_at ? new Date((ev as any).starts_at).getTime() : NaN
  const dayNotPassed = isNaN(startMs) || hkDay(startMs) >= hkDay(Date.now())
  const promotable = ev && (ev as any).status !== 'cancelled' && !(ev as any).archived && !(ev as any).draft && dayNotPassed
  if (promotable && occupiesSeat(reg.status as string) && !occupiesSeat(next)) {
    // Two concurrent updates can pick the same waitlisted person. The
    // conditional UPDATE makes only one of them win; the loser retries
    // with the next person in line (at most 3 attempts). The UPDATE
    // also claims the seat atomically — capacity is read live from
    // the events table, not from the ev row read above — or a
    // brand-new registration could take the freed seat first and the
    // promotion would still land, overfilling the event.
    for (let attempt = 0; attempt < 3; attempt++) {
      const nextInLine = await db.prepare(
        `SELECT id FROM registrations WHERE event_id = ? AND status = 'waitlisted' AND id != ?
         ORDER BY created_at ASC LIMIT 1`
      ).bind(reg.event_id, id).first()
      if (!nextInLine) break
      const done = await db.prepare(
        `UPDATE registrations SET status = 'confirmed' WHERE id = ? AND status = 'waitlisted'
         AND (SELECT COUNT(*) FROM registrations WHERE event_id = ? AND status IN ('confirmed','checked_in'))
             < (SELECT capacity FROM events WHERE id = ?)`
      ).bind(nextInLine.id, reg.event_id, reg.event_id).run()
      if (!done.meta?.changes) {
        // Distinguish the two causes: if the candidate is still
        // waitlisted, the seat filled up under us (a new registration
        // or another promotion took it) — stop, promoting anyone
        // else would overfill the event. If their status changed,
        // try the next person in line.
        const current = await db.prepare('SELECT status FROM registrations WHERE id = ?').bind(nextInLine.id).first()
        if (current && String((current as any).status) === 'waitlisted') break
        continue
      }
      promoted = String(nextInLine.id)
      // Attach their QR code: a waitlisted person never got one by email, so
      // "show your original QR" would otherwise leave them with nothing to show.
      let emailed = false
      try {
        const promotedRow = await db.prepare('SELECT * FROM registrations WHERE id = ?').bind(nextInLine.id).first()
        if (promotedRow && ev) {
          const config = useRuntimeConfig(event)
          const qrToken = await signToken(String(promotedRow.id), config.checkinSecret)
          let base64 = ''
          try {
            base64 = await qrToPngBase64(qrToken, 260)
          } catch { /* attachment unavailable; email still sends */ }
          emailed = await sendMail({
            to: String(promotedRow.email),
            subject: `【候補轉正】${ev.title} — 你已有確認名額`,
            html: `<p>${escapeHtml(promotedRow.staff_name)}，你好！</p><p>「${escapeHtml(ev.title)}」有空位，你已由候補名單自動轉為<strong>已確認</strong>。</p><p>📍 ${escapeHtml(ev.location || '')}<br/>🕐 ${fmtHKT(ev.starts_at)}</p><p>活動當日請出示附件嘅 QR code 簽到。</p>`,
            attachments: base64 ? [{ filename: 'checkin-qr.png', content: base64 }] : undefined
          })
          if (!emailed && (config as any).resendApiKey && (config as any).mailFrom) {
            // Only record real failures: when Resend is not configured at
            // all, every send "fails" by design and the admin already knows.
            await logAdmin(db, 'email_failed', 'registration', String(promotedRow.id),
              `「${(ev as any)?.title || ''}」候補轉正電郵寄送失敗（${promotedRow.email}）`)
          }
        }
      } catch { /* best-effort only */ }
      break
    }
  }

  await invalidateEventsListCache(getKV(event))

  await logAdmin(db, 'registration_status', 'registration', id,
    `「${(ev as any)?.title || ''}」${reg.staff_name || reg.email}：${reg.status} → ${next}${promoted ? '（候補自動轉正）' : ''}`)
  const updated = await db.prepare('SELECT * FROM registrations WHERE id = ?').bind(id).first()
  // A manual waitlist → confirmed promotion must tell the participant:
  // they need the QR code, and the automatic promotion email above does
  // not run on this path.
  if (next === 'confirmed' && reg.status === 'waitlisted' && ev && updated) {
    try {
      const config = useRuntimeConfig(event)
      const qrToken = await signToken(String(updated.id), config.checkinSecret)
      const emailed = await sendRegistrationEmail({
        ev, reg: updated, qrToken, origin: getRequestURL(event).origin
      })
      if (!emailed && (config as any).resendApiKey && (config as any).mailFrom) {
        await logAdmin(db, 'email_failed', 'registration', String(updated.id),
          `「${(ev as any)?.title || ''}」手動轉正電郵寄送失敗（${updated.email}）`)
      }
    } catch { /* best-effort only */ }
  }
  return { ...updated, promoted }
})
