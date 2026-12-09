// Per-event reminder settings (migration 0008).
// Each event stores its reminder times as a JSON array of hours before
// the start, e.g. '[24]' or '[24,4]'; '[]' means no reminders.
// Sends are tracked per registration per rule in event_reminders
// (registration_id, kind '24h'/'4h', sent_at).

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
