import { getDB, getKV, requireAdmin } from './cloudflare'
import { logAdmin } from './audit'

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
    ORDER BY e.starts_at DESC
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
// counts, archivedEnabled }. Archived events are hidden by default; the
// status filter value 'archived' lists only archived events.
export const adminListEvents = async (event: any) => {
  await requireAdmin(event)
  const db = getDB(event)
  const query = getQuery(event)
  if (query.page === undefined && query.limit === undefined) {
    // Plain array for the admin dropdowns (stats / live / registrations /
    // print). Archived events are hidden there too; unarchive an event
    // first to see it in a dropdown again.
    const archivedEnabled = await hasArchivedColumn(db)
    return archivedEnabled ? listEvents(db, 'WHERE e.archived = 0') : listEvents(db)
  }
  const archivedEnabled = await hasArchivedColumn(db)
  const filter = String(query.status || 'all')
  const isArchivedView = filter === 'archived'
  const status = ['open', 'closed', 'cancelled'].includes(filter) ? filter : null
  const conds: string[] = []
  const args: any[] = []
  if (status) { conds.push('e.status = ?'); args.push(status) }
  if (archivedEnabled) {
    conds.push(isArchivedView ? 'e.archived = 1' : 'e.archived = 0')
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
  const counts: Record<string, number> = { all: 0, open: 0, closed: 0, cancelled: 0, archived: 0 }
  if (archivedEnabled) {
    const { results } = await db.prepare(
      `SELECT status, COUNT(*) AS n FROM events WHERE archived = 0 GROUP BY status`
    ).all()
    for (const r of results as any[]) {
      counts[r.status] = r.n
      counts.all += r.n
    }
    const archivedRow: any = await db.prepare(
      `SELECT COUNT(*) AS n FROM events WHERE archived = 1`
    ).first()
    counts.archived = archivedRow?.n ?? 0
  } else {
    const { results } = await db.prepare(
      `SELECT status, COUNT(*) AS n FROM events GROUP BY status`
    ).all()
    for (const r of results as any[]) {
      counts[r.status] = r.n
      counts.all += r.n
    }
  }
  return { events, total, page, limit, totalPages, counts, archivedEnabled }
}

// POST /api/admin/events  body: { title, description?, startsAt, location?, capacity, closesAt? }
export const adminCreateEvent = async (event: any) => {
  await requireAdmin(event)
  const body = await readBody(event)
  const title = String(body?.title || '').trim()
  const startsAt = String(body?.startsAt || '').trim()
  const capacity = Number(body?.capacity)
  if (!title) throw createError({ statusCode: 400, statusMessage: '請填活動名稱' })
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
  const id = `evt-${crypto.randomUUID().slice(0, 8)}`
  const db = getDB(event)
  // New events start as 'open' (published on the public site) right away.
  await db.prepare(
    `INSERT INTO events (id, title, description, starts_at, location, capacity, closes_at, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'open')`
  ).bind(id, title, String(body?.description || '').trim() || null,
    new Date(startsAt).toISOString(), String(body?.location || '').trim() || null,
    capacity, closesAt ? new Date(closesAt).toISOString() : null).run()
  // A new event changes the public list, so drop the cached list —
  // otherwise GET /api/events would keep showing the old list for up to 60s.
  const kv = getKV(event)
  if (kv) { try { await kv.delete('cache:events:list') } catch { /* best-effort */ } }
  await logAdmin(db, 'event_create', 'event', id, title)
  return { id }
}
