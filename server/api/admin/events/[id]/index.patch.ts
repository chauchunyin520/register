import { getDB, getKV, requireAdmin, signToken } from '../../../../utils/cloudflare'
import { logAdmin } from '../../../../utils/audit'
import { validateEventTimes } from '../../../../utils/events_admin'
import { normalizeReminderHours, hasReminderHoursColumn, hasEventRemindersTable } from '../../../../utils/reminders'
import { sendMail, fmtHKT } from '../../../../utils/mail'
import { qrToPngBase64 } from '../../../../utils/qr-png'
import { hkDay } from '../../../../utils/hk-date'

// PATCH /api/admin/events/:id — update event settings.
// body may include: title, description, startsAt, location, capacity, closesAt, status, reminderHours
export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  const id = getRouterParam(event, 'id')!
  const body = await readBody(event)
  const db = getDB(event)
  const ev = await db.prepare('SELECT * FROM events WHERE id = ?').bind(id).first()
  if (!ev) throw createError({ statusCode: 404, statusMessage: '找不到活動' })

  const next = {
    title: body?.title !== undefined ? String(body.title).trim() : ev.title,
    description: body?.description !== undefined ? (String(body.description).trim() || null) : ev.description,
    starts_at: ev.starts_at,
    location: body?.location !== undefined ? (String(body.location).trim() || null) : ev.location,
    capacity: ev.capacity,
    closes_at: ev.closes_at,
    status: ev.status
  }
  if (!next.title) throw createError({ statusCode: 400, statusMessage: '活動名稱唔可以係空' })

  if (body?.startsAt !== undefined) {
    // new Date(null) is the 1970 epoch, not Invalid Date — a null / false
    // / 0 startsAt would silently rewrite the start time to 1970. Require
    // a non-empty string first, like the create endpoint does.
    if (typeof body.startsAt !== 'string' || !body.startsAt.trim() || isNaN(new Date(body.startsAt).getTime())) {
      throw createError({ statusCode: 400, statusMessage: '活動開始時間格式唔正確' })
    }
    next.starts_at = new Date(body.startsAt).toISOString()
  }
  if (body?.closesAt !== undefined) {
    if (body.closesAt === '' || body.closesAt === null) next.closes_at = null
    else if (typeof body.closesAt !== 'string' || !body.closesAt.trim() || isNaN(new Date(body.closesAt).getTime())) {
      throw createError({ statusCode: 400, statusMessage: '報名截止時間格式唔正確' })
    } else next.closes_at = new Date(body.closesAt).toISOString()
  }
  // Only validate when a time is actually being changed: existing events
  // whose close time is already past the start keep working untouched.
  if (body?.startsAt !== undefined || body?.closesAt !== undefined) {
    validateEventTimes(next.starts_at, next.closes_at)
  }
  if (body?.capacity !== undefined) {
    const cap = Number(body.capacity)
    if (!Number.isInteger(cap) || cap <= 0) {
      throw createError({ statusCode: 400, statusMessage: '名額要係正整數' })
    }
    // Never shrink capacity below the seats already taken.
    const row = await db.prepare(
      `SELECT COUNT(*) AS n FROM registrations WHERE event_id = ? AND status IN ('confirmed','checked_in')`
    ).bind(id).first()
    if (cap < (row?.n ?? 0)) {
      throw createError({ statusCode: 400, statusMessage: `名額唔可以細過已確認人數（${row.n}）` })
    }
    next.capacity = cap
  }
  if (body?.status !== undefined) {
    if (!['open', 'closed', 'cancelled'].includes(body.status)) {
      throw createError({ statusCode: 400, statusMessage: '狀態只可以係 open / closed / cancelled' })
    }
    next.status = body.status
  }
  // Per-event reminder times (migration 0008): an array of hours before
  // the start, e.g. [24, 4]; [] means no reminders for this event.
  let reminderHoursSql: string | null = null
  if (body?.reminderHours !== undefined) {
    const hours = normalizeReminderHours(body.reminderHours)
    if (!(await hasReminderHoursColumn(db))) {
      throw createError({ statusCode: 400, statusMessage: '請先喺 D1 Console 執行 migration 0008（提醒個人化設定）' })
    }
    reminderHoursSql = JSON.stringify(hours)
  }

  const setCols = 'title = ?, description = ?, starts_at = ?, location = ?, capacity = ?, closes_at = ?, status = ?'
  const setArgs: any[] = [next.title, next.description, next.starts_at, next.location, next.capacity, next.closes_at, next.status]
  if (reminderHoursSql !== null) {
    setArgs.push(reminderHoursSql)
  }
  await db.prepare(
    `UPDATE events SET ${setCols}${reminderHoursSql !== null ? ', reminder_hours = ?' : ''} WHERE id = ?`
  ).bind(...setArgs, id).run()
  await logAdmin(db, 'event_update', 'event', id, next.title)

  // Fix 5 — reschedule resets reminder claims: claims were made against
  // the old start time, so the new time would never get reminders.
  // Only when starts_at actually changed. Best-effort, so a missing
  // event_reminders table (migration 0008 not run) never fails the PATCH.
  if (next.starts_at !== ev.starts_at) {
    try {
      if (await hasEventRemindersTable(db)) {
        await db.prepare(
          `DELETE FROM event_reminders WHERE registration_id IN (SELECT id FROM registrations WHERE event_id = ?)`
        ).bind(id).run()
      }
    } catch { /* best-effort: reminder claims must not break the update */ }
  }

  // Fix 2 — a capacity increase auto-promotes the earliest waitlisted
  // registrations, up to the free seats, so a new registrant cannot jump
  // the queue. Same gate, same conditional UPDATE + retry pattern and
  // same email as the cancel-triggered auto-promotion in
  // cancel.post.ts. Best-effort throughout: a promotion failure must
  // never fail a PATCH that already increased the capacity.
  const promoted: string[] = []
  const capacityIncreased = body?.capacity !== undefined && next.capacity > Number(ev.capacity)
  if (capacityIncreased) {
    try {
      const occupied = await db.prepare(
        `SELECT COUNT(*) AS n FROM registrations WHERE event_id = ? AND status IN ('confirmed','checked_in')`
      ).bind(id).first()
      const freeSeats = next.capacity - (occupied?.n ?? 0)
      // Gate on the updated event: a cancelled, archived or draft event,
      // or one whose day has passed, must not gain new confirmed
      // registrations — their QR would be refused at check-in, and the
      // promotion email would promise something that cannot happen.
      const startMs = next.starts_at ? new Date(next.starts_at).getTime() : NaN
      const dayNotPassed = isNaN(startMs) || hkDay(startMs) >= hkDay(Date.now())
      const promotable = next.status !== 'cancelled' && !(ev as any).archived && !(ev as any).draft && dayNotPassed
      if (promotable && freeSeats > 0) {
        const config = useRuntimeConfig(event)
        while (promoted.length < freeSeats) {
          let claimed: any = null
          // Two concurrent updates can pick the same waitlisted person.
          // The conditional UPDATE makes only one of them win; the loser
          // retries with the next person in line (at most 3 attempts).
          for (let attempt = 0; attempt < 3; attempt++) {
            const nextInLine = await db.prepare(
              `SELECT * FROM registrations WHERE event_id = ? AND status = 'waitlisted' ORDER BY created_at ASC LIMIT 1`
            ).bind(id).first()
            if (!nextInLine) break
            const done = await db.prepare(
              `UPDATE registrations SET status = 'confirmed' WHERE id = ? AND status = 'waitlisted'`
            ).bind(nextInLine.id).run()
            if (!done.meta?.changes) continue // someone else took them; try the next one
            claimed = nextInLine
            break
          }
          if (!claimed) break // no more waitlisted, or all attempts lost the race
          promoted.push(String(claimed.email))
          // Tell the promoted person they now have a confirmed seat.
          // Same subject/body as cancel.post.ts; attach their QR code —
          // a waitlisted person never got one by email.
          let emailed = false
          try {
            const qrToken = await signToken(String(claimed.id), config.checkinSecret)
            let base64 = ''
            try {
              base64 = await qrToPngBase64(qrToken, 260)
            } catch { /* attachment unavailable; email still sends */ }
            emailed = await sendMail({
              to: String(claimed.email),
              subject: `【候補轉正】${next.title} — 你已有確認名額`,
              html: `<p>${claimed.staff_name || ''}，你好！</p><p>「${next.title}」有空位，你已由候補名單自動轉為<strong>已確認</strong>。</p><p>📍 ${next.location || ''}<br/>🕐 ${fmtHKT(next.starts_at)}</p><p>活動當日請出示附件嘅 QR code 簽到。</p>`,
              attachments: base64 ? [{ filename: 'checkin-qr.png', content: base64 }] : undefined
            })
          } catch { /* email failure must never fail the PATCH */ }
          if (!emailed && (config as any).resendApiKey && (config as any).mailFrom) {
            try {
              await logAdmin(db, 'email_failed', 'registration', String(claimed.id),
                `「${next.title}」候補轉正電郵寄送失敗（${claimed.email}）`)
            } catch { /* best-effort only */ }
          }
        }
      }
    } catch { /* best-effort: promotion must not break the PATCH response */ }
  }

  const kv = getKV(event)
  if (kv) { try { await kv.delete('cache:events:list') } catch { /* best-effort */ } }
  return { id, ...next, ...(reminderHoursSql !== null ? { reminder_hours: reminderHoursSql } : {}), promoted }
})
