// Per-event reminder settings (migration 0008).
// Each event stores its reminder times as a JSON array of hours before
// the start, e.g. '[24]' or '[24,4]'; '[]' means no reminders.
// Sends are tracked per registration per rule in event_reminders
// (registration_id, kind '24h'/'4h', sent_at). Since migration 0010 a
// row also carries sent: 0 while the claim is in flight, 1 once the
// email has gone out — the stale-claim cleanup must only expire
// sent = 0 rows, or a sent reminder would be sent again.
// Since migration 0011 the in-flight claim lives in its own table,
// event_reminder_claims, instead: the claim is inserted before sending
// and the sent record is written to event_reminders only after the
// email has gone out, so a run killed mid-flight leaves a claim row
// (expirable after 2h) and never a fake sent record. The old
// event_reminders-only claim path is kept as a fallback for databases
// where 0011 has not run yet.

// The hours an event wants reminders for. Anything missing, unparsable
// or empty falls back to [24] — the behaviour before personalisation,
// so events created before migration 0008 (and events whose column is
// missing) keep working untouched.
export function parseReminderHours(raw: unknown): number[] {
  if (Array.isArray(raw)) return normalizeHours(raw, [24])
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) return normalizeHours(parsed, [24])
    } catch { /* fall through to the default */ }
  }
  return [24]
}

// Validate hours supplied by the admin (create / PATCH body). Accepts an
// array of whole hours, 1..168 (one week), at most 5 entries, deduplicated
// and sorted largest-first. An empty array is valid: it means no reminders
// for that event. Throws a 400 on anything else.
export function normalizeReminderHours(input: unknown): number[] {
  if (!Array.isArray(input)) {
    throw createError({ statusCode: 400, statusMessage: '提醒時間要係一組小時數，例如 [24, 4]' })
  }
  return normalizeHours(input, null)
}

function normalizeHours(values: unknown[], fallback: number[] | null): number[] {
  const hours: number[] = []
  for (const v of values) {
    const n = Number(v)
    if (!Number.isInteger(n) || n < 1 || n > 168) {
      if (fallback) return fallback
      throw createError({ statusCode: 400, statusMessage: '提醒時間要係 1 至 168 之間嘅整數小時' })
    }
    if (!hours.includes(n)) hours.push(n)
  }
  if (hours.length > 5) {
    if (fallback) return fallback
    throw createError({ statusCode: 400, statusMessage: '提醒時間最多揀 5 個' })
  }
  hours.sort((a, b) => b - a)
  return hours
}

// '24h' / '4h' — the kind stored in event_reminders for one rule.
export function reminderKind(hours: number): string {
  return `${hours}h`
}

export async function hasReminderHoursColumn(db: any) {
  const row: any = await db.prepare(
    `SELECT count(*) AS n FROM pragma_table_info('events') WHERE name = 'reminder_hours'`
  ).first()
  return (row?.n ?? 0) > 0
}

export async function hasEventRemindersTable(db: any) {
  const row: any = await db.prepare(
    `SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'event_reminders'`
  ).first()
  return (row?.n ?? 0) > 0
}

// Migration 0010 adds event_reminders.sent (0 = claim in flight,
// 1 = email sent). Before it runs, the reminder endpoint skips the
// stale-claim cleanup entirely: without the marker it cannot tell a
// stranded claim from a sent reminder, and expiring a sent row would
// send the reminder again.
export async function hasReminderSentColumn(db: any) {
  const row: any = await db.prepare(
    `SELECT count(*) AS n FROM pragma_table_info('event_reminders') WHERE name = 'sent'`
  ).first()
  return (row?.n ?? 0) > 0
}

// Migration 0011 adds event_reminder_claims (the transient claim, one
// row per in-flight reminder) and event_reminder_runs (one row per run,
// finished_at NULL when the run never completed). Both are
// independent of the event_reminders.sent column, so they work whether
// or not migration 0010 has run.
export async function hasReminderClaimsTable(db: any) {
  const row: any = await db.prepare(
    `SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'event_reminder_claims'`
  ).first()
  return (row?.n ?? 0) > 0
}

export async function hasReminderRunsTable(db: any) {
  const row: any = await db.prepare(
    `SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'event_reminder_runs'`
  ).first()
  return (row?.n ?? 0) > 0
}
