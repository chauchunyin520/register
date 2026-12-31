import { getDB, getKV, invalidateEventsListCache, requireAdmin } from './cloudflare'
import { logAdmin } from './audit'
import { normalizeReminderHours, hasReminderHoursColumn } from './reminders'

// Admin event management. The public GET /api/events only lists open events;
// admins need every event (closed / cancelled included) with seat counts.

// Registration close validation: when a close time is set, it must not be
// after the event starts. Equal to the start is allowed — registration
// then closes at the start, exactly like leaving the close time blank
// (the effective close is closes_at ?? starts_at).
// No check on past dates — an admin may legitimately keep a record for an
// event that already happened.
// Callers only validate when times are actually being set or changed, so
// existing events whose close time is already past the start (e.g. copies
// whose registration was deliberately left open) keep working untouched.
export function validateEventTimes(startsAt: string | null | undefined, closesAt: string | null | undefined) {
  if (!closesAt || !startsAt) return
  const start = new Date(startsAt).getTime()
  const close = new Date(closesAt).getTime()
  if (isNaN(start) || isNaN(close)) return // format errors are reported elsewhere
  if (close > start) {
    throw createError({ statusCode: 400, statusMessage: '報名截止時間唔可以遲過活動開始時間' })
  }
}

async function hasArchivedColumn(db: any) {
  const row: any = await db.prepare(
    `SELECT count(*) AS n FROM pragma_table_info('events') WHERE name = 'archived'`
  ).first()
  return (row?.n ?? 0) > 0
}

export async function hasDraftColumn(db: any) {
  const row: any = await db.prepare(
    `SELECT count(*) AS n FROM pragma_table_info('events') WHERE name = 'draft'`
  ).first()
  return (row?.n ?? 0) > 0
}

// Optimistic-locking column (migration 0009). Pre-0009 databases have no
// updated_at column; write paths check for it first and skip the lock
// and the updated_at write when it is missing.
export async function hasUpdatedAtColumn(db: any) {
  const row: any = await db.prepare(
    `SELECT count(*) AS n FROM pragma_table_info('events') WHERE name = 'updated_at'`
  ).first()
  return (row?.n ?? 0) > 0
}

async function listEvents(db: any, where = '', args: any[] = [], limit?: number, offset?: number) {
  let sql = `
    SELECT e.*,
      (SELECT COUNT(*) FROM registrations r
        WHERE r.event_id = e.id AND r.status IN ('confirmed','checked_in')) AS taken,
      (SELECT COUNT(*) FROM registrations r
        WHERE r.event_id = e.id AND r.status = 'waitlisted') AS waitlisted,
      (SELECT COUNT(*) FROM registrations r
        WHERE r.event_id = e.id) AS registrations
    FROM events e
    ${where}
    ORDER BY e.starts_at DESC, e.id DESC
  `
  if (limit !== undefined) {
    sql += ' LIMIT ? OFFSET ?'
    args = [...args, limit, offset ?? 0]
  }
  const { results } = await db.prepare(sql).bind(...args).all()
  return results.map((e: any) => ({ ...e, seatsLeft: Math.max(0, e.capacity - e.taken) }))
}

// GET /api/admin/events
// Without pagination params returns the plain array (used by admin
// dropdowns on the stats / live / registrations / print pages). With
// ?status=&page=&limit= returns { events, total, page, limit, totalPages,
// counts, archivedEnabled, draftEnabled }. Archived events are hidden by
// default; the status filter value 'archived' lists only archived events.
// Draft events are hidden everywhere except the 'draft' filter, same idea.
// The plain-array path also accepts ?includeArchived=1 (registrations,
// stats and print pass it): an archived event's roster stays reachable
// after archiving, the recommended post-event step. It also accepts
// ?includeDrafts=1 (same three pages pass it): an event set to draft
// after it already has registrations keeps its roster reachable instead
// of vanishing from the dropdowns. The live board, dashboard and door
// kiosk use the parameter-less call and keep excluding archived events
// and drafts.
export const adminListEvents = async (event: any) => {
  await requireAdmin(event)
  const db = getDB(event)
  // Lazy status transition: an event whose registration has closed is
  // 'closed', even if nobody updated it by hand — so the admin badge,
  // filters and counts all agree with the public site. Idempotent and
  // best-effort; never blocks the list. (Reopening needs the close time
  // extended as well, or the next list load closes it again.)
  // Deliberately does NOT stamp updated_at: that column is the
  // optimistic-lock token for human edits (PATCH compares it), and a
  // system transition stamping it would make an in-flight edit fail
  // with a misleading 409 ("just changed by someone") although no
  // person changed anything. Human actions (PATCH, poster upload,
  // archive, draft) still stamp it, so genuine concurrent edits keep
  // their 409. The flip itself is idempotent, so nothing else needs
  // the stamp to tell it happened.
  // (Fix 4a) Drafts must not be auto-closed: a draft whose close time
  // has passed stays 'open' until it is published, otherwise publishing
  // it later would leave it 'closed' and invisible on the public site.
  // Pre-0007 databases have no draft column, so check for it first —
  // referencing the column unconditionally would make the UPDATE fail
  // (caught below, but it would also stop auto-closing every non-draft
  // event on those databases).
  try {
    const draftEnabledForClose = await hasDraftColumn(db)
    const res: any = await db.prepare(
      draftEnabledForClose
        ? `UPDATE events SET status = 'closed' WHERE status = 'open' AND draft = 0
           AND datetime(COALESCE(closes_at, starts_at)) <= datetime('now')`
        : `UPDATE events SET status = 'closed' WHERE status = 'open'
           AND datetime(COALESCE(closes_at, starts_at)) <= datetime('now')`
    ).run()
    // The auto-close changed statuses, so the cached public list is
    // stale: drop it, or the closed event keeps showing for up to 60s.
    if (res?.meta?.changes) {
      await invalidateEventsListCache(getKV(event))
    }
  } catch { /* best-effort */ }
  const query = getQuery(event)
  const archivedEnabled = await hasArchivedColumn(db)
  const draftEnabled = await hasDraftColumn(db)
  const reminderEnabled = await hasReminderHoursColumn(db)
  if (query.page === undefined && query.limit === undefined) {
    // Plain array for the admin dropdowns (stats / live / registrations /
    // print). Archived and draft events are hidden there by default;
    // ?includeArchived=1 keeps archived ones in (registrations, stats
    // and print pass it, so an archived event's roster stays reachable
    // after archiving). ?includeDrafts=1 keeps drafts in (same three
    // pages pass it): an event set to draft after it already has
    // registrations keeps its roster reachable instead of vanishing
    // from the dropdowns.
    const conds: string[] = []
    if (archivedEnabled && String(query.includeArchived) !== '1') conds.push('e.archived = 0')
    if (draftEnabled && String(query.includeDrafts) !== '1') conds.push('e.draft = 0')
    return listEvents(db, conds.length ? `WHERE ${conds.join(' AND ')}` : '')
  }
  const filter = String(query.status || 'all')
  const isArchivedView = filter === 'archived'
  const isDraftView = filter === 'draft'
  // 'upcoming': events that have not started yet — their start day in
  // Hong Kong time is after today. Same day-granularity as the 已開始 /
  // 已結束 badges on the rows, so the three views agree. Cancelled,
  // archived and draft events are not happening, so they never appear
  // here (archived / draft are excluded by the conds below, cancelled
  // by the extra condition).
  const isUpcomingView = filter === 'upcoming'
  // Start of tomorrow in Hong Kong time, as a UTC instant: an event is
  // upcoming exactly when starts_at >= this instant.
  const nowHKT = new Date(Date.now() + 8 * 60 * 60 * 1000)
  const tomorrowHKT = new Date(Date.UTC(nowHKT.getUTCFullYear(), nowHKT.getUTCMonth(), nowHKT.getUTCDate() + 1) - 8 * 60 * 60 * 1000).toISOString()
  const status = ['open', 'closed', 'cancelled'].includes(filter) ? filter : null
  const conds: string[] = []
  const args: any[] = []
  if (status) { conds.push('e.status = ?'); args.push(status) }
  if (isUpcomingView) {
    conds.push("e.status != 'cancelled'")
    conds.push('datetime(e.starts_at) >= datetime(?)')
    args.push(tomorrowHKT)
  }
  if (archivedEnabled) {
    conds.push(isArchivedView ? 'e.archived = 1' : 'e.archived = 0')
  }
  // In the archived view, show archived events whatever their draft flag
  // is: an event that is both archived and a draft must still appear
  // somewhere, otherwise it vanishes from every view (the draft view
  // requires archived = 0). The archived count already counts
  // archived = 1, so this keeps the pill count and the list in agreement.
  if (draftEnabled && !isArchivedView) {
    conds.push(isDraftView ? 'e.draft = 1' : 'e.draft = 0')
  }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : ''
  const limit = Math.min(50, Math.max(1, Number(query.limit) || 10))
  let page = Math.max(1, Number(query.page) || 1)
  const totalRow: any = await db.prepare(
    `SELECT COUNT(*) AS n FROM events e ${where}`
  ).bind(...args).first()
  const total = totalRow?.n ?? 0
  const totalPages = Math.max(1, Math.ceil(total / limit))
  if (page > totalPages) page = totalPages
  const events = await listEvents(db, where, args, limit, (page - 1) * limit)
  const counts: Record<string, number> = { all: 0, open: 0, closed: 0, cancelled: 0, archived: 0, draft: 0, upcoming: 0 }
  const countWhere: string[] = []
  if (archivedEnabled) countWhere.push('archived = 0')
  if (draftEnabled) countWhere.push('draft = 0')
  const countClause = countWhere.length ? `WHERE ${countWhere.join(' AND ')}` : ''
  const { results } = await db.prepare(
    `SELECT status, COUNT(*) AS n FROM events ${countClause} GROUP BY status`
  ).all()
  for (const r of results as any[]) {
    counts[r.status] = r.n
    counts.all += r.n
  }
  if (archivedEnabled) {
    const archivedRow: any = await db.prepare(
      `SELECT COUNT(*) AS n FROM events WHERE archived = 1`
    ).first()
    counts.archived = archivedRow?.n ?? 0
  }
  if (draftEnabled) {
    const draftClause = archivedEnabled ? 'WHERE draft = 1 AND archived = 0' : 'WHERE draft = 1'
    const draftRow: any = await db.prepare(
      `SELECT COUNT(*) AS n FROM events ${draftClause}`
    ).first()
    counts.draft = draftRow?.n ?? 0
  }
  // Upcoming count: same conditions as the 'upcoming' view — not
  // cancelled, start day in the future (HKT), not archived, not draft.
  {
    const upConds = ["status != 'cancelled'", 'datetime(starts_at) >= datetime(?)']
    if (archivedEnabled) upConds.push('archived = 0')
    if (draftEnabled) upConds.push('draft = 0')
    const upcomingRow: any = await db.prepare(
      `SELECT COUNT(*) AS n FROM events WHERE ${upConds.join(' AND ')}`
    ).bind(tomorrowHKT).first()
    counts.upcoming = upcomingRow?.n ?? 0
  }
  return { events, total, page, limit, totalPages, counts, archivedEnabled, draftEnabled, reminderEnabled }
}

// POST /api/admin/events  body: { title, description?, startsAt, location?, capacity, closesAt?, draft? }
// New events start as 'open'. With draft: true they are saved as drafts
// instead: hidden from the public site until published (draft = 0).
// Drafts need migration 0007; asking for one before it runs is a clear
// error rather than silently publishing.
export const adminCreateEvent = async (event: any) => {
  await requireAdmin(event)
  const body = await readBody(event)
  const title = String(body?.title || '').trim()
  const description = String(body?.description || '').trim()
  const location = String(body?.location || '').trim()
  const startsAt = String(body?.startsAt || '').trim()
  const capacity = Number(body?.capacity)
  if (!title) throw createError({ statusCode: 400, statusMessage: '請填活動名稱' })
  if (title.length > 200) throw createError({ statusCode: 400, statusMessage: '活動名稱唔可以超過 200 字' })
  if (description.length > 5000) throw createError({ statusCode: 400, statusMessage: '活動簡介唔可以超過 5000 字' })
  if (location.length > 200) throw createError({ statusCode: 400, statusMessage: '地點唔可以超過 200 字' })
  if (!startsAt || isNaN(new Date(startsAt).getTime())) {
    throw createError({ statusCode: 400, statusMessage: '請填有效的活動開始時間' })
  }
  if (!Number.isInteger(capacity) || capacity <= 0) {
    throw createError({ statusCode: 400, statusMessage: '名額要係正整數' })
  }
  const closesAt = body?.closesAt ? String(body.closesAt) : null
  if (closesAt && isNaN(new Date(closesAt).getTime())) {
    throw createError({ statusCode: 400, statusMessage: '報名截止時間格式唔正確' })
  }
  validateEventTimes(startsAt, closesAt)
  const db = getDB(event)
  const wantDraft = body?.draft ? 1 : 0
  const draftEnabled = await hasDraftColumn(db)
  if (wantDraft && !draftEnabled) {
    throw createError({ statusCode: 400, statusMessage: '請先喺 D1 Console 執行 migration 0007（加入草稿功能）' })
  }
  // Per-event reminder times (migration 0008). Not given means the column
  // default '[24]' — the old behaviour. Asking for a setting before the
  // migration runs is a clear error rather than silently ignoring it.
  const reminderEnabled = await hasReminderHoursColumn(db)
  let reminderHours: number[] | null = null
  if (body?.reminderHours !== undefined) {
    reminderHours = normalizeReminderHours(body.reminderHours)
    if (!reminderEnabled) {
      throw createError({ statusCode: 400, statusMessage: '請先喺 D1 Console 執行 migration 0008（提醒個人化設定）' })
    }
  }
  const cols = ['id', 'title', 'description', 'starts_at', 'location', 'capacity', 'closes_at', 'status']
  const vals: any[] = [null, title, description || null,
    new Date(startsAt).toISOString(), location || null,
    capacity, closesAt ? new Date(closesAt).toISOString() : null, 'open']
  if (draftEnabled) { cols.push('draft'); vals.push(wantDraft) }
  if (reminderEnabled && reminderHours !== null) { cols.push('reminder_hours'); vals.push(JSON.stringify(reminderHours)) }
  // Optimistic locking (migration 0009): stamp the new row so a later
  // PATCH can tell whether it changed. Skipped before the migration.
  if (await hasUpdatedAtColumn(db)) { cols.push('updated_at'); vals.push(new Date().toISOString()) }
  // Full UUID: an 8-hex id is only 32 bits of entropy. Retry with a
  // fresh id on a UNIQUE conflict instead of failing with a 500.
  let id = ''
  for (let attempt = 0; attempt < 3; attempt++) {
    id = `evt-${crypto.randomUUID()}`
    vals[0] = id
    try {
      await db.prepare(
        `INSERT INTO events (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`
      ).bind(...vals).run()
      break
    } catch (e: any) {
      if (attempt < 2 && /UNIQUE|unique constraint/i.test(String(e?.message || e || ''))) continue
      throw e
    }
  }
  // A new event changes the public list, so drop the cached list —
  // otherwise GET /api/events would keep showing the old list for up to 60s.
  await invalidateEventsListCache(getKV(event))
  await logAdmin(db, 'event_create', 'event', id, wantDraft ? `${title}（草稿）` : title)
  return { id, draft: wantDraft }
}
