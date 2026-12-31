import { getDB, getKV, invalidateEventsListCache, requireAdmin, signToken } from '../../../../utils/cloudflare'
import { logAdmin } from '../../../../utils/audit'
import { validateEventTimes, hasUpdatedAtColumn } from '../../../../utils/events_admin'
import { normalizeReminderHours, hasReminderHoursColumn, hasEventRemindersTable } from '../../../../utils/reminders'
import { sendMail, fmtHKT } from '../../../../utils/mail'
import { qrToPngBase64 } from '../../../../utils/qr-png'
import { escapeHtml } from '../../../../utils/escape-html'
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

  // Optimistic locking (migration 0009): the admin page sends the
  // updated_at it loaded; if the row changed since, reject with 409 so
  // the second editor refreshes instead of silently overwriting.
  // Pre-0009 databases have no updated_at column — skip the lock and
  // the updated_at write, and the old behaviour applies. A missing or
  // empty updatedAt means "no lock" (old rows have NULL).
  const updatedAtEnabled = await hasUpdatedAtColumn(db)
  if (updatedAtEnabled && typeof body?.updatedAt === 'string' && body.updatedAt.trim() !== '' && body.updatedAt !== (ev as any).updated_at) {
    throw createError({ statusCode: 409, statusMessage: '此活動設定剛剛被更改，請重新整理再試' })
  }

  // title / description / location, when provided, must be strings.
  // String(null) would otherwise store the literal text "null" as the
  // event name. The create endpoint treats null as empty (and rejects
  // an empty title); here a provided non-string is a client bug, so
  // reject it outright instead of guessing what was meant.
  if (body?.title !== undefined && typeof body.title !== 'string') {
    throw createError({ statusCode: 400, statusMessage: '活動名稱格式唔正確' })
  }
  if (body?.description !== undefined && typeof body.description !== 'string') {
    throw createError({ statusCode: 400, statusMessage: '活動簡介格式唔正確' })
  }
  if (body?.location !== undefined && typeof body.location !== 'string') {
    throw createError({ statusCode: 400, statusMessage: '地點格式唔正確' })
  }

  const next = {
    title: body?.title !== undefined ? body.title.trim() : ev.title,
    description: body?.description !== undefined ? (body.description.trim() || null) : ev.description,
    starts_at: ev.starts_at,
    location: body?.location !== undefined ? (body.location.trim() || null) : ev.location,
    capacity: ev.capacity,
    closes_at: ev.closes_at,
    status: ev.status
  }
  if (!next.title) throw createError({ statusCode: 400, statusMessage: '活動名稱唔可以係空' })
  // Only validate the length when the title is actually provided: the
  // merged title is also the stored title, so a copy whose title was
  // derived with a suffix (see duplicate.post.ts) would otherwise make
  // every later PATCH fail even when it does not touch the title.
  if (body?.title !== undefined && next.title.length > 200) throw createError({ statusCode: 400, statusMessage: '活動名稱唔可以超過 200 字' })
  if (next.description && next.description.length > 5000) throw createError({ statusCode: 400, statusMessage: '活動簡介唔可以超過 5000 字' })
  if (next.location && next.location.length > 200) throw createError({ statusCode: 400, statusMessage: '地點唔可以超過 200 字' })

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
    // Reopening an event whose effective close has already passed would
    // be flipped straight back to closed by lazy auto-close on the next
    // list load, so reject it here (the frontend has the same check
    // inline; this is the server backstop). Only when the status is
    // actually changing from non-open to open — keeping an already-open
    // event open must still save. Times set in the same body count, so
    // extending the close and reopening together still works.
    if (body.status === 'open' && ev.status !== 'open') {
      const effCloseMs = new Date(next.closes_at ?? next.starts_at).getTime()
      if (!isNaN(effCloseMs) && effCloseMs <= Date.now()) {
        throw createError({ statusCode: 400, statusMessage: '報名截止時間已過，要改期先可以重新開放' })
      }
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

  const nowIso = new Date().toISOString()
  // Only SET the fields the body actually provided. Writing the
  // read-time values back for the rest would silently overwrite a
  // concurrent edit to those fields whenever no optimistic lock is
  // in play (no updatedAt sent, or a pre-0009 row with NULL) — the
  // lock only protects callers who send it. `next` above is still
  // the merged view used for validation, the promotion gate and the
  // response.
  const setCols: string[] = []
  const setArgs: any[] = []
  const provided: [string, any][] = [
    ...(body?.title !== undefined ? [['title', next.title]] as [string, any][] : []),
    ...(body?.description !== undefined ? [['description', next.description]] as [string, any][] : []),
    ...(body?.startsAt !== undefined ? [['starts_at', next.starts_at]] as [string, any][] : []),
    ...(body?.location !== undefined ? [['location', next.location]] as [string, any][] : []),
    ...(body?.capacity !== undefined ? [['capacity', next.capacity]] as [string, any][] : []),
    ...(body?.closesAt !== undefined ? [['closes_at', next.closes_at]] as [string, any][] : []),
    ...(body?.status !== undefined ? [['status', next.status]] as [string, any][] : [])
  ]
  for (const [col, value] of provided) {
    setCols.push(`${col} = ?`)
    setArgs.push(value)
  }
  if (reminderHoursSql !== null) {
    setCols.push('reminder_hours = ?')
    setArgs.push(reminderHoursSql)
  }
  if (updatedAtEnabled) {
    setCols.push('updated_at = ?')
    setArgs.push(nowIso)
  }
  // Close the TOCTOU gap: the updatedAt check above and this write are
  // separate steps, so two admins submitting with the same stale
  // updatedAt at the same instant would both pass the check and the
  // later write would silently overwrite. The write itself is
  // conditional on updated_at still being the value that was read, so
  // the loser gets a 409 instead of a silent overwrite. Only when the
  // caller actually sent a lock (updatedAt non-empty) — without it, the
  // plain write applies, as before. Pre-0009 the lock is skipped
  // entirely. `IS ?` matches both NULL and string old values.
  const lockInPlay = updatedAtEnabled && typeof body?.updatedAt === 'string' && body.updatedAt.trim() !== ''
  // Same TOCTOU shape for capacity: the shrink check above counted the
  // seats, but a registration landing between that count and this
  // write could push the confirmed count past the new capacity. When
  // the body carries a capacity, the write itself is conditional on
  // the live count still fitting. Only then — a title-only edit on an
  // event that is somehow already over capacity must still save.
  const capacityInBody = body?.capacity !== undefined
  // setCols can only be empty when the body provided nothing, no
  // reminder change was asked for and migration 0009 has not run —
  // in which case neither the lock nor the capacity condition can be
  // in play either, so skipping the write is a plain no-op.
  const upd = setCols.length
    ? await db.prepare(
        `UPDATE events SET ${setCols.join(', ')} WHERE id = ?${lockInPlay ? ' AND updated_at IS ?' : ''}${capacityInBody ? ` AND (SELECT COUNT(*) FROM registrations WHERE event_id = ? AND status IN ('confirmed','checked_in')) <= ?` : ''}`
      ).bind(...setArgs, id, ...(lockInPlay ? [(ev as any).updated_at ?? null] : []), ...(capacityInBody ? [id, next.capacity] : [])).run()
    : { meta: { changes: 1 } }
  if (!upd?.meta?.changes && (lockInPlay || capacityInBody)) {
    // 0 rows: work out which condition refused the write so the admin
    // gets the right message — 409 for a stale lock (refresh and
    // retry), 400 when the seats no longer fit the new capacity. The
    // lock is reported first: after refreshing, the admin sees the
    // current settings and seat count together.
    const current = await db.prepare('SELECT * FROM events WHERE id = ?').bind(id).first()
    if (!current) throw createError({ statusCode: 404, statusMessage: '找不到活動' })
    if (lockInPlay && (current as any).updated_at !== ((ev as any).updated_at ?? null)) {
      throw createError({ statusCode: 409, statusMessage: '此活動設定剛剛被更改，請重新整理再試' })
    }
    if (capacityInBody) {
      const row = await db.prepare(
        `SELECT COUNT(*) AS n FROM registrations WHERE event_id = ? AND status IN ('confirmed','checked_in')`
      ).bind(id).first()
      if ((row?.n ?? 0) > next.capacity) {
        throw createError({ statusCode: 400, statusMessage: `名額唔可以細過已確認人數（${row.n}）` })
      }
    }
    // Neither condition explains it (the row changed and changed back
    // between the write and the re-read): report a conflict when a
    // lock was in play, else the capacity message.
    throw createError(lockInPlay
      ? { statusCode: 409, statusMessage: '此活動設定剛剛被更改，請重新整理再試' }
      : { statusCode: 400, statusMessage: '名額唔可以細過已確認人數' })
  }
  await logAdmin(db, 'event_update', 'event', id, next.title)

  // Fix 5 — reschedule resets reminder claims: claims were made against
  // the old start time, so the new time would never get reminders.
  // Only when starts_at actually changed. Compare instants, not strings:
  // the same instant stored in a different format (e.g. '+08:00' vs
  // ISO-Z) must not reset the claims. Best-effort, so a missing
  // event_reminders table (migration 0008 not run) never fails the PATCH.
  if (new Date(next.starts_at).getTime() !== new Date(ev.starts_at).getTime()) {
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
        let seatsFull = false
        // M-S2 — cap promotions per PATCH at 50: each promotion does a
        // QR render + Resend fetch + several D1 round trips, so an
        // unbounded loop over a large waitlist can exceed the
        // platform's per-request time budget while the capacity change
        // has already landed — the request fails half-applied and the
        // rest of the waitlist is stuck with no retry. The leftover
        // count is returned as remainingWaitlisted so the admin can
        // repeat the action (another capacity change or manual
        // promotion) instead of silently leaving people waitlisted.
        const PROMOTION_CAP_PER_PATCH = 50
        while (promoted.length < freeSeats && promoted.length < PROMOTION_CAP_PER_PATCH && !seatsFull) {
          let claimed: any = null
          // Two concurrent updates can pick the same waitlisted person.
          // The conditional UPDATE makes only one of them win; the loser
          // retries with the next person in line (at most 3 attempts).
          for (let attempt = 0; attempt < 3; attempt++) {
            const nextInLine = await db.prepare(
              `SELECT * FROM registrations WHERE event_id = ? AND status = 'waitlisted' ORDER BY created_at ASC LIMIT 1`
            ).bind(id).first()
            if (!nextInLine) break
            // Atomic seat claim, same as the manual promotion: the
            // UPDATE only lands while a seat is still free, so two
            // concurrent capacity increases cannot promote more people
            // than the new seats. Capacity is read live from the
            // events table — a concurrent shrink must take effect at
            // once, not after this loop finishes.
            const done = await db.prepare(
              `UPDATE registrations SET status = 'confirmed' WHERE id = ? AND status = 'waitlisted'
               AND (SELECT COUNT(*) FROM registrations WHERE event_id = ? AND status IN ('confirmed','checked_in'))
                   < (SELECT capacity FROM events WHERE id = ?)`
            ).bind(nextInLine.id, id, id).run()
            if (!done.meta?.changes) {
              // Distinguish the two causes, same as the cancel and
              // admin-PATCH auto-promotions: candidate still waitlisted
              // means the seats filled up under us — stop entirely.
              // Status changed means someone else took them — try the
              // next person in line.
              const current = await db.prepare('SELECT status FROM registrations WHERE id = ?').bind(nextInLine.id).first()
              if (current && String((current as any).status) === 'waitlisted') { seatsFull = true; break }
              continue
            }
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
              html: `<p>${escapeHtml(claimed.staff_name)}，你好！</p><p>「${escapeHtml(next.title)}」有空位，你已由候補名單自動轉為<strong>已確認</strong>。</p><p>📍 ${escapeHtml(next.location || '')}<br/>🕐 ${fmtHKT(next.starts_at)}</p><p>活動當日請出示附件嘅 QR code 簽到。</p>`,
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

  // Fix M-S1 — cancelling an event notifies its confirmed + waitlisted
  // registrations: without this they keep a confirmation email whose QR
  // the door refuses, and waitlisted people wait for a promotion that
  // can never come. Best-effort throughout: mail must never fail a
  // PATCH that already cancelled the event. Only when the status
  // actually changes to cancelled — re-saving an already-cancelled
  // event does not re-notify. Capped at 200 recipients per request,
  // same spirit as the reminder endpoint's MAX_JOBS_PER_RUN; sends in
  // batches of 5 like the reminder endpoint. QR-free, no cancel link:
  // there is nothing left to cancel. The audit entry is a single
  // summary row (not one row per recipient) so a large event does not
  // flood /admin/audit.
  let cancelNotified: { sent: number; failed: number; total: number; mailConfigured: boolean } | undefined
  if (body?.status === 'cancelled' && ev.status !== 'cancelled') {
    try {
      const { results: recipients } = await db.prepare(
        `SELECT * FROM registrations WHERE event_id = ? AND status IN ('confirmed','waitlisted') ORDER BY created_at ASC LIMIT 200`
      ).bind(id).all()
      const total = recipients.length
      const config = useRuntimeConfig(event)
      const mailConfigured = !!(config as any).resendApiKey && (config as any).mailFrom
      let sent = 0
      let failed = 0
      if (mailConfigured) {
        for (let i = 0; i < recipients.length; i += 5) {
          const batch = recipients.slice(i, i + 5)
          const outcomes = await Promise.all(batch.map(async (r: any) => {
            try {
              return await sendMail({
                to: String(r.email),
                subject: `【活動取消】${next.title}`,
                html: `<p>${escapeHtml(r.staff_name)}，你好！</p><p>「${escapeHtml(next.title)}」已經取消，唔會如期舉行。</p><p>📍 ${escapeHtml(next.location || '')}<br/>🕐 ${fmtHKT(next.starts_at)}</p><p>你之前收到嘅確認電郵同 QR code 已經無效，唔使前往。如有疑問，請聯絡工作人員。</p>`
              })
            } catch { return false }
          }))
          for (const ok of outcomes) { if (ok) sent++; else failed++ }
        }
      }
      cancelNotified = { sent, failed, total, mailConfigured }
      try {
        await logAdmin(db, 'event_cancel_notify', 'event', id,
          mailConfigured
            ? `「${next.title}」取消通知：已寄 ${sent} 封，失敗 ${failed} 封（共 ${total} 人）`
            : `「${next.title}」取消通知：未設定電郵，冇寄出（共 ${total} 人）`)
      } catch { /* best-effort only */ }
    } catch { /* best-effort: notification must not break the PATCH response */ }
  }

  // M-S2 — how many waitlisted remain after this PATCH (0 when the
  // promotion loop cleared the queue or there was no capacity change).
  // Advisory only: the count is read after the promotion loop above,
  // so the admin UI can show what is left. Best-effort; a failure here
  // must not fail a PATCH whose event write already landed.
  let remainingWaitlisted = 0
  try {
    const row = await db.prepare(
      `SELECT COUNT(*) AS n FROM registrations WHERE event_id = ? AND status = 'waitlisted'`
    ).bind(id).first()
    remainingWaitlisted = row?.n ?? 0
  } catch { /* best-effort: count is advisory */ }

  await invalidateEventsListCache(getKV(event))
  return { id, ...next, ...(reminderHoursSql !== null ? { reminder_hours: reminderHoursSql } : {}), ...(updatedAtEnabled ? { updated_at: nowIso } : {}), promoted, promotedCount: promoted.length, remainingWaitlisted, ...(cancelNotified !== undefined ? { cancelNotified } : {}) }
})
