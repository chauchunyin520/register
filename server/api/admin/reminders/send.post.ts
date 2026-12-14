import { getDB, requireAdmin, signToken } from '../../../utils/cloudflare'
import { sendMail } from '../../../utils/mail'
import { logAdmin } from '../../../utils/audit'
import { buildReminderEmail } from '../../../utils/reminder-mail'
import { parseReminderHours, reminderKind, hasEventRemindersTable, hasReminderSentColumn } from '../../../utils/reminders'

// POST /api/admin/reminders/send (admin only)
// Sends reminders to confirmed registrations, per event and per rule.
// Each event stores its own reminder times in reminder_hours (JSON array
// of hours before the start, e.g. [24,4]; default [24]; [] means none).
// A rule fires when the event starts within that many hours — at most
// once per registration per rule: the send is recorded in event_reminders
// first (atomic claim), so two overlapping runs cannot send the same
// reminder twice, and a failed send releases the claim so a later run
// can retry. Since migration 0010 the claim row carries sent = 0 while
// in flight and is marked sent = 1 once the email has gone out, so the
// stale-claim cleanup below can expire stranded claims without ever
// touching a sent reminder. Designed to be called every hour (Worker cron); pressing
// the dashboard button any time works the same way.
// Archived and draft events never send reminders — same rule as
// promotion and resend.
export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  const db = getDB(event)
  const config = useRuntimeConfig(event)
  const mailConfigured = Boolean((config as any).resendApiKey && (config as any).mailFrom)
  if (!(await hasEventRemindersTable(db))) {
    throw createError({ statusCode: 400, statusMessage: '請先喺 D1 Console 執行 migration 0008（提醒個人化設定）' })
  }
  const now = Date.now()
  // Migration 0010 adds event_reminders.sent. Until it has run, skip
  // the stale-claim cleanup and the sent marking entirely: without
  // the marker a stranded claim cannot be told apart from a sent
  // reminder, and expiring a sent row would send the reminder again
  // (the bug this guard exists to prevent). Stranded claims simply
  // wait for the migration; no reminder is ever duplicated.
  const sentColumn = await hasReminderSentColumn(db)
  // Expire stale claims: a run killed mid-flight (timeout, restart,
  // deploy) leaves its claims behind with no record of the failure, and
  // without this the affected (registration, rule) would never be
  // retried — the claim would block every later run forever. Only
  // in-flight claims (sent = 0) older than 2 hours are treated as
  // abandoned and re-claimed; a sent reminder (sent = 1) never
  // expires. A normal run finishes in minutes, so 2 hours cannot
  // catch a live run.
  if (sentColumn) {
    try {
      const staleBefore = new Date(now - 2 * 60 * 60 * 1000).toISOString()
      await db.prepare(`DELETE FROM event_reminders WHERE sent = 0 AND sent_at < ?`).bind(staleBefore).run()
    } catch { /* best-effort: the cleanup must not break the run */ }
  }
  // Request origin for the cancel link in the reminder email — same
  // pattern as the register endpoint, so it works on any deployment.
  const origin = getRequestURL(event).origin

  const { results } = await db.prepare(
    `SELECT * FROM events WHERE status IN ('open','closed') AND starts_at IS NOT NULL`
  ).all()
  // Archived and draft events never send reminders. Filtered in JS (not
  // SQL) so this keeps working if the columns are missing: ev.archived
  // is then undefined. reminder_hours is likewise read in JS: a missing
  // column (before migration 0008) parses to the [24] default.
  // Nearest start first: under the per-run job cap below, a large event
  // starting in 24 hours must not eat the whole budget while an event
  // starting in half an hour queues behind it and misses its reminder
  // for good. Every row that survives the filter has a valid future
  // starts_at, so the numeric sort is safe.
  const upcoming = (results as any[]).filter((ev) => {
    if ((ev as any).archived || (ev as any).draft) return false
    const t = new Date(ev.starts_at).getTime()
    if (isNaN(t) || t <= now) return false
    return parseReminderHours((ev as any).reminder_hours).some((h) => t <= now + h * 60 * 60 * 1000)
  }).sort((a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime())

  let sent = 0
  let failed = 0
  // One run processes at most this many (registration, rule) jobs: a
  // very large event could otherwise hit the platform timeout. Jobs
  // beyond the cap stay unclaimed and are retried on the next run.
  const MAX_JOBS_PER_RUN = 200
  let jobsStarted = 0
  const details: { event: string; sent: number; byKind: Record<string, number>; failed: number }[] = []
  for (const ev of upcoming) {
    let n = 0
    let eventFailed = 0
    const byKind: Record<string, number> = {}
    let jobsTotal = 0
    let jobsAccounted = 0
    try {
      const startMs = new Date(ev.starts_at).getTime()
      const rules = parseReminderHours((ev as any).reminder_hours)
        .filter((h) => startMs <= now + h * 60 * 60 * 1000)
      // Deterministic order: when the per-run cap cuts an event's jobs
      // short, the earliest registrants are served first and the rest
      // retry next run — never an arbitrary subset.
      const { results: regs } = await db.prepare(
        `SELECT * FROM registrations WHERE event_id = ? AND status = 'confirmed' ORDER BY created_at ASC, id ASC`
      ).bind(ev.id).all()
      // Send in small concurrent batches (5 at a time) instead of one by one.
      const jobs: { r: any; hours: number }[] = []
      for (const r of regs as any[]) {
        for (const h of rules) jobs.push({ r, hours: h })
      }
      // Per-run cap: only claim up to the remaining budget; the rest
      // stays unclaimed and is retried on the next run.
      const remaining = MAX_JOBS_PER_RUN - jobsStarted
      const runnable = remaining > 0 ? jobs.slice(0, remaining) : []
      jobsTotal = runnable.length
      jobsStarted += runnable.length
      for (let i = 0; i < runnable.length; i += 5) {
        const chunk = runnable.slice(i, i + 5)
        const outcomes = await Promise.allSettled(chunk.map(async ({ r, hours }) => {
          const kind = reminderKind(hours)
          // Release this (registration, rule) claim. Best-effort and
          // never throws, so a release failure cannot mask the outcome.
          const release = async () => {
            try {
              await db.prepare(
                `DELETE FROM event_reminders WHERE registration_id = ? AND kind = ?`
              ).bind(r.id, kind).run()
            } catch { /* release failure must not crash the handler */ }
          }
          // Only release a claim this run actually owns. If the claim
          // INSERT itself threw, this run never owned one — releasing
          // would delete another parallel run's legitimate claim and
          // the reminder would be sent twice.
          let didClaim = false
          try {
            // Claim this (registration, rule) first (atomic): only the run
            // whose INSERT lands owns this reminder. With migration 0010
            // the claim starts as sent = 0 (in flight) and is marked
            // sent = 1 below once the email has gone out.
            const ins = sentColumn
              ? await db.prepare(
                  `INSERT INTO event_reminders (registration_id, kind, sent_at, sent)
                   SELECT ?, ?, ?, 0 WHERE NOT EXISTS
                   (SELECT 1 FROM event_reminders WHERE registration_id = ? AND kind = ?)`
                ).bind(r.id, kind, new Date().toISOString(), r.id, kind).run()
              : await db.prepare(
                  `INSERT INTO event_reminders (registration_id, kind, sent_at)
                   SELECT ?, ?, ? WHERE NOT EXISTS
                   (SELECT 1 FROM event_reminders WHERE registration_id = ? AND kind = ?)`
                ).bind(r.id, kind, new Date().toISOString(), r.id, kind).run()
            if (!ins.meta?.changes) return 'skipped'
            didClaim = true
            // Sign the QR token (fail-closed when the secret is unset —
            // same as registration) and build the reminder email with
            // inline QR + attachment, calendar link and cancel link.
            const qrToken = await signToken(String(r.id), (config as any).checkinSecret)
            const mail = await buildReminderEmail({ ev, reg: r, qrToken, origin, hours })
            const ok = await sendMail({
              to: String(r.email),
              subject: mail.subject,
              html: mail.html,
              attachments: mail.attachments
            })
            if (!ok) {
              // Release the claim so a later run can retry.
              await release()
              return 'failed'
            }
            if (sentColumn) {
              // Mark the reminder sent so the stale-claim cleanup
              // never expires this row and sends it again. Best-effort
              // with its own guard: the email has already gone out, so
              // a failure here must not fall into the catch below and
              // release the claim (that would guarantee a duplicate).
              try {
                await db.prepare(
                  `UPDATE event_reminders SET sent = 1, sent_at = ? WHERE registration_id = ? AND kind = ?`
                ).bind(new Date().toISOString(), r.id, kind).run()
              } catch { /* row stays sent = 0; worst case one duplicate after the cleanup window */ }
            }
            return 'sent'
          } catch {
            // Any exception (claim, send, or release): release the claim
            // only if this run made one, so a later run can retry, and
            // count this job as failed instead of stranding it as
            // skipped forever.
            if (didClaim) await release()
            return 'failed'
          }
        }))
        for (let j = 0; j < outcomes.length; j++) {
          const o = outcomes[j]
          jobsAccounted++
          if (o.status === 'fulfilled' && o.value === 'sent') {
            sent++; n++
            const k = reminderKind(chunk[j].hours)
            byKind[k] = (byKind[k] || 0) + 1
          } else if (o.status === 'fulfilled' && o.value === 'failed') {
            failed++
            eventFailed++
            if (mailConfigured) {
              await logAdmin(db, 'email_failed', 'registration', String(chunk[j].r.id),
                `「${ev.title}」提醒電郵寄送失敗（${chunk[j].r.email}）`)
            }
          } else if (o.status === 'rejected') {
            failed++
            eventFailed++
            if (mailConfigured) {
              await logAdmin(db, 'email_failed', 'registration', String(chunk[j].r.id),
                `「${ev.title}」提醒電郵寄送失敗（${chunk[j].r.email}）`)
            }
          }
        }
      }
    } catch {
      // One event failing (e.g. its registrations query) must not abort
      // the whole run: count the jobs that never got an outcome as
      // failed, and mark the event failed in details. When the failure
      // hit before any job existed, the event itself counts as one
      // failure so it shows up in the summary and audit instead of
      // silently disappearing.
      const unaccounted = Math.max(0, jobsTotal - jobsAccounted)
      failed += unaccounted
      eventFailed += unaccounted
      if (eventFailed === 0) { eventFailed = 1; failed += 1 }
    }
    details.push({ event: ev.title, sent: n, byKind, failed: eventFailed })
  }
  try {
    await logAdmin(db, 'reminders_send', 'reminder', '', `檢查 ${upcoming.length} 個活動，寄出 ${sent} 封提醒${failed ? `，${failed} 封失敗` : ''}`)
  } catch { /* logAdmin is best-effort; the summary must not fail the reply */ }
  return { checkedEvents: upcoming.length, sent, failed, details, mailConfigured }
})
