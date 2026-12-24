import { getDB, requireAdmin, signToken } from '../../../utils/cloudflare'
import { sendMail } from '../../../utils/mail'
import { logAdmin } from '../../../utils/audit'
import { buildReminderEmail } from '../../../utils/reminder-mail'
import { parseReminderHours, reminderKind, hasEventRemindersTable, hasReminderSentColumn, hasReminderClaimsTable, hasReminderRunsTable } from '../../../utils/reminders'

// POST /api/admin/reminders/send (admin only)
// Sends reminders to confirmed registrations, per event and per rule.
// Each event stores its own reminder times in reminder_hours (JSON array
// of hours before the start, e.g. [24,4]; default [24]; [] means none).
// A rule fires when the event starts within that many hours — at most
// once per registration per rule: the send is claimed first (atomic),
// so two overlapping runs cannot send the same reminder twice, and a
// failed send releases the claim so a later run can retry. Since
// migration 0011 the claim lives in its own table
// (event_reminder_claims) and the sent record is written to
// event_reminders only after the email has gone out, so a run killed
// mid-flight leaves an expirable claim instead of a fake sent record,
// and a sent reminder is never expired. Before 0011 the claim row in
// event_reminders doubled as the sent record: the stale-claim cleanup
// then only runs once migration 0010 has added the sent marker, and
// rows stranded before 0011 stay indistinguishable from sent records.
// Designed to be called every hour (Worker cron); pressing the
// dashboard button any time works the same way.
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
  // Migration 0010 adds event_reminders.sent. Until it has run, the old
  // claim path below skips the stale-claim cleanup and the sent marking
  // entirely: without the marker a stranded claim cannot be told apart
  // from a sent reminder, and expiring a sent row would send the
  // reminder again. A claim stranded in that old scheme (run killed
  // after the INSERT) blocks that (registration, rule) forever, and
  // running 0010 afterwards marks it sent = 1 — it is NOT merely
  // "waiting". Only migration 0011 (separate claims table) recovers
  // future strandings; rows stranded before 0011 need the reschedule
  // path or a manual D1 delete.
  const sentColumn = await hasReminderSentColumn(db)
  // Migration 0011 separates the transient claim from the sent record.
  // When its claims table exists, a stale claim is recognisably just a
  // claim — never a sent reminder — so expiring claims older than
  // 2 hours is always safe, whether or not migration 0010 has run.
  // Without the claims table, fall back to the old behaviour above.
  // Expire stale claims: a run killed mid-flight (timeout, restart,
  // deploy) leaves its claims behind with no record of the failure, and
  // without this the affected (registration, rule) would never be
  // retried — the claim would block every later run forever. Only
  // in-flight claims older than 2 hours are treated as abandoned and
  // re-claimed; a sent reminder never expires. A normal run finishes
  // in minutes, so 2 hours cannot catch a live run.
  const useClaims = await hasReminderClaimsTable(db)
  if (useClaims) {
    try {
      const staleBefore = new Date(now - 2 * 60 * 60 * 1000).toISOString()
      await db.prepare(`DELETE FROM event_reminder_claims WHERE claimed_at < ?`).bind(staleBefore).run()
    } catch { /* best-effort: the cleanup must not break the run */ }
  } else if (sentColumn) {
    try {
      const staleBefore = new Date(now - 2 * 60 * 60 * 1000).toISOString()
      await db.prepare(`DELETE FROM event_reminders WHERE sent = 0 AND sent_at < ?`).bind(staleBefore).run()
    } catch { /* best-effort: the cleanup must not break the run */ }
  }
  // Record this run (migration 0011): a row whose finished_at stays
  // NULL means the run was killed mid-flight, so a stranded run is
  // visible in D1 instead of silently disappearing. Best-effort —
  // recording must never break the run.
  const useRuns = await hasReminderRunsTable(db)
  let runId: string | null = null
  if (useRuns) {
    try {
      runId = crypto.randomUUID()
      await db.prepare(
        `INSERT INTO event_reminder_runs (id, started_at) VALUES (?, ?)`
      ).bind(runId, new Date(now).toISOString()).run()
    } catch { runId = null }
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
      // When several rules fall due in the same run — e.g. an event
      // created 30 minutes before start with [24,4] — only the
      // shortest fires. The longer ones would send near-identical
      // emails in the same run, and with the actual time left now in
      // the copy they would say the same thing. The longer rules are
      // recorded as sent once the short email goes out (see
      // recordSuppressed below), so they never fire on a later run
      // either. A normally-created event is unaffected: its rules fall
      // due in different runs, one at a time.
      const activeRule = Math.min(...rules)
      const suppressedRules = rules.filter((h) => h !== activeRule)
      // Deterministic order: when the per-run cap cuts an event's jobs
      // short, the earliest registrants are served first and the rest
      // retry next run — never an arbitrary subset.
      const { results: regs } = await db.prepare(
        `SELECT * FROM registrations WHERE event_id = ? AND status = 'confirmed' ORDER BY created_at ASC, id ASC`
      ).bind(ev.id).all()
      // Send in small concurrent batches (5 at a time) instead of one by one.
      // Only the shortest due rule is a job (see above); the longer due
      // rules are recorded as sent when the short email goes out.
      const jobs: { r: any; hours: number }[] = []
      for (const r of regs as any[]) jobs.push({ r, hours: activeRule })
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
          // Record the longer due rules (suppressed this run, see
          // above) as sent, now that the short email has gone out:
          // their reminder obligation was discharged by it, so they
          // must never fire on a later run. Guarded the same way as
          // the sent record, best-effort — a failure here only means
          // the longer rule may still fire later, exactly the old
          // behaviour, never a missed short reminder.
          const recordSuppressed = async () => {
            for (const h of suppressedRules) {
              try {
                const k = reminderKind(h)
                if (sentColumn) {
                  await db.prepare(
                    `INSERT INTO event_reminders (registration_id, kind, sent_at, sent)
                     SELECT ?, ?, ?, 1 WHERE NOT EXISTS
                     (SELECT 1 FROM event_reminders WHERE registration_id = ? AND kind = ?)`
                  ).bind(r.id, k, new Date().toISOString(), r.id, k).run()
                } else {
                  await db.prepare(
                    `INSERT INTO event_reminders (registration_id, kind, sent_at)
                     SELECT ?, ?, ? WHERE NOT EXISTS
                     (SELECT 1 FROM event_reminders WHERE registration_id = ? AND kind = ?)`
                  ).bind(r.id, k, new Date().toISOString(), r.id, k).run()
                }
              } catch { /* best-effort only */ }
            }
          }
          // Release this (registration, rule) claim. Best-effort and
          // never throws, so a release failure cannot mask the outcome.
          // With migration 0011 the claim lives in
          // event_reminder_claims; without it, the claim IS the
          // event_reminders row.
          const release = async () => {
            try {
              if (useClaims) {
                await db.prepare(
                  `DELETE FROM event_reminder_claims WHERE registration_id = ? AND kind = ?`
                ).bind(r.id, kind).run()
              } else {
                await db.prepare(
                  `DELETE FROM event_reminders WHERE registration_id = ? AND kind = ?`
                ).bind(r.id, kind).run()
              }
            } catch { /* release failure must not crash the handler */ }
          }
          // Only release a claim this run actually owns. If the claim
          // INSERT itself threw, this run never owned one — releasing
          // would delete another parallel run's legitimate claim and
          // the reminder would be sent twice.
          let didClaim = false
          try {
            // Claim this (registration, rule) first (atomic): only the run
            // whose INSERT lands owns this reminder. With migration 0011
            // the claim goes into event_reminder_claims and is blocked by
            // an existing sent record OR a live claim; without 0011 it
            // goes into event_reminders as before (sent = 0 while in
            // flight once migration 0010 has run).
            const ins = useClaims
              ? await db.prepare(
                  `INSERT INTO event_reminder_claims (registration_id, kind, claimed_at)
                   SELECT ?, ?, ? WHERE NOT EXISTS
                   (SELECT 1 FROM event_reminders WHERE registration_id = ? AND kind = ?)
                   AND NOT EXISTS
                   (SELECT 1 FROM event_reminder_claims WHERE registration_id = ? AND kind = ?)`
                ).bind(r.id, kind, new Date().toISOString(), r.id, kind, r.id, kind).run()
              : sentColumn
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
            if (useClaims) {
              // Record the send in event_reminders (the sent record) and
              // then drop the claim — sent record first: a kill between
              // the two leaves a stale claim that expires harmlessly,
              // while the sent record still blocks any duplicate. The
              // insert is guarded the same way as the claim, so an
              // overlapping run that already recorded this reminder
              // cannot create a second row. A transient D1 failure must
              // not turn a successful send into a duplicate, so the
              // write is retried a bounded number of times (3): only a
              // throw is retried — 0 changes means another run already
              // recorded it, which is not an error.
              let recorded = false
              let alreadyRecorded = false
              for (let attempt = 0; attempt < 3 && !recorded && !alreadyRecorded; attempt++) {
                try {
                  const rec = sentColumn
                    ? await db.prepare(
                        `INSERT INTO event_reminders (registration_id, kind, sent_at, sent)
                         SELECT ?, ?, ?, 1 WHERE NOT EXISTS
                         (SELECT 1 FROM event_reminders WHERE registration_id = ? AND kind = ?)`
                      ).bind(r.id, kind, new Date().toISOString(), r.id, kind).run()
                    : await db.prepare(
                        `INSERT INTO event_reminders (registration_id, kind, sent_at)
                         SELECT ?, ?, ? WHERE NOT EXISTS
                         (SELECT 1 FROM event_reminders WHERE registration_id = ? AND kind = ?)`
                      ).bind(r.id, kind, new Date().toISOString(), r.id, kind).run()
                  if (!rec.meta?.changes) alreadyRecorded = true
                  else recorded = true
                } catch {
                  // Transient write failure: retry, up to 3 attempts.
                  // After the last attempt the claim stays (see below).
                }
              }
              if (alreadyRecorded) {
                // Another run recorded this reminder already; drop our
                // claim and do not count a second send.
                await release()
                await recordSuppressed()
                return 'skipped'
              }
              if (!recorded) {
                // The email has already gone out, so this failure must
                // not fall into the catch below and release the claim
                // (that would guarantee a duplicate on the next run).
                // The claim stays: it expires after 2h, and with no
                // sent record the next run retries — one duplicate at
                // most, and only after three failed write attempts (or
                // a kill between the send and the write, which no
                // retry can cover).
                await recordSuppressed()
                return 'sent'
              }
              await release()
            } else if (sentColumn) {
              // Mark the reminder sent so the stale-claim cleanup
              // never expires this row and sends it again. Best-effort
              // with its own guard: the email has already gone out, so
              // a failure here must not fall into the catch below and
              // release the claim (that would guarantee a duplicate).
              // Retried a bounded number of times (3) for the same
              // reason as the insert above.
              for (let attempt = 0; attempt < 3; attempt++) {
                try {
                  await db.prepare(
                    `UPDATE event_reminders SET sent = 1, sent_at = ? WHERE registration_id = ? AND kind = ?`
                  ).bind(new Date().toISOString(), r.id, kind).run()
                  break
                } catch {
                  // Retry; after the last attempt the row stays
                  // sent = 0 — worst case one duplicate after the
                  // cleanup window.
                }
              }
            }
            await recordSuppressed()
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
  // Close the run record (migration 0011): a run killed mid-flight
  // never reaches here, so its row keeps finished_at NULL.
  if (runId) {
    try {
      await db.prepare(
        `UPDATE event_reminder_runs SET finished_at = ?, sent = ?, failed = ? WHERE id = ?`
      ).bind(new Date().toISOString(), sent, failed, runId).run()
    } catch { /* best-effort; the summary must not fail the reply */ }
  }
  try {
    await logAdmin(db, 'reminders_send', 'reminder', '', `檢查 ${upcoming.length} 個活動，寄出 ${sent} 封提醒${failed ? `，${failed} 封失敗` : ''}`)
  } catch { /* logAdmin is best-effort; the summary must not fail the reply */ }
  return { checkedEvents: upcoming.length, sent, failed, details, mailConfigured }
})
