import { getDB, requireAdmin, signToken } from '../../../utils/cloudflare'
import { sendMail } from '../../../utils/mail'
import { logAdmin } from '../../../utils/audit'
import { buildReminderEmail } from '../../../utils/reminder-mail'
import { parseReminderHours, reminderKind, hasEventRemindersTable } from '../../../utils/reminders'

// POST /api/admin/reminders/send (admin only)
// Sends reminders to confirmed registrations, per event and per rule.
// Each event stores its own reminder times in reminder_hours (JSON array
// of hours before the start, e.g. [24,4]; default [24]; [] means none).
// A rule fires when the event starts within that many hours — at most
// once per registration per rule: the send is recorded in event_reminders
// first (atomic claim), so two overlapping runs cannot send the same
// reminder twice, and a failed send releases the claim so a later run
// can retry. Designed to be called every hour (Worker cron); pressing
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
  // Expire stale claims: a run killed mid-flight (timeout, restart,
  // deploy) leaves its claims behind with no record of the failure, and
  // without this the affected (registration, rule) would never be
  // retried — the claim would block every later run forever. Claims
  // older than 2 hours are treated as abandoned and re-claimed. A
  // normal run finishes in minutes, so 2 hours cannot catch a live run.
  try {
    const staleBefore = new Date(now - 2 * 60 * 60 * 1000).toISOString()
    await db.prepare(`DELETE FROM event_reminders WHERE sent_at < ?`).bind(staleBefore).run()
  } catch { /* best-effort: the cleanup must not break the run */ }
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
  const upcoming = (results as any[]).filter((ev) => {
    if ((ev as any).archived || (ev as any).draft) return false
    const t = new Date(ev.starts_at).getTime()
    if (isNaN(t) || t <= now) return false
    return parseReminderHours((ev as any).reminder_hours).some((h) => t <= now + h * 60 * 60 * 1000)
  })

  let sent = 0
  let failed = 0
  const details: { event: string; sent: number; byKind: Record<string, number> }[] = []
  for (const ev of upcoming) {
    let n = 0
    const byKind: Record<string, number> = {}
    let jobsTotal = 0
    let jobsAccounted = 0
    try {
      const startMs = new Date(ev.starts_at).getTime()
      const rules = parseReminderHours((ev as any).reminder_hours)
        .filter((h) => startMs <= now + h * 60 * 60 * 1000)
      const { results: regs } = await db.prepare(
        `SELECT * FROM registrations WHERE event_id = ? AND status = 'confirmed'`
      ).bind(ev.id).all()
      // Send in small concurrent batches (5 at a time) instead of one by one.
      const jobs: { r: any; hours: number }[] = []
      for (const r of regs as any[]) {
        for (const h of rules) jobs.push({ r, hours: h })
      }
      jobsTotal = jobs.length
      for (let i = 0; i < jobs.length; i += 5) {
        const chunk = jobs.slice(i, i + 5)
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
          try {
            // Claim this (registration, rule) first (atomic): only the run
            // whose INSERT lands owns this reminder.
            const claimed = await db.prepare(
              `INSERT INTO event_reminders (registration_id, kind, sent_at)
               SELECT ?, ?, ? WHERE NOT EXISTS
               (SELECT 1 FROM event_reminders WHERE registration_id = ? AND kind = ?)`
            ).bind(r.id, kind, new Date().toISOString(), r.id, kind).run()
            if (!claimed.meta?.changes) return 'skipped'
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
            return 'sent'
          } catch {
            // Any exception (claim, send, or release): release the claim
            // if one was made so a later run can retry, and count this
            // job as failed instead of stranding it as skipped forever.
            await release()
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
            if (mailConfigured) {
              await logAdmin(db, 'email_failed', 'registration', String(chunk[j].r.id),
                `「${ev.title}」提醒電郵寄送失敗（${chunk[j].r.email}）`)
            }
          } else if (o.status === 'rejected') {
            failed++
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
      // failed and move on to the next event.
      failed += Math.max(0, jobsTotal - jobsAccounted)
    }
    details.push({ event: ev.title, sent: n, byKind })
  }
  try {
    await logAdmin(db, 'reminders_send', 'reminder', '', `檢查 ${upcoming.length} 個活動，寄出 ${sent} 封提醒${failed ? `，${failed} 封失敗` : ''}`)
  } catch { /* logAdmin is best-effort; the summary must not fail the reply */ }
  return { checkedEvents: upcoming.length, sent, failed, details, mailConfigured }
})
