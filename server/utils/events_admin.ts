import { getDB, getKV, requireAdmin } from './cloudflare'
import { logAdmin } from './audit'

// Admin event management. The public GET /api/events only lists open events;
// admins need every event (closed / cancelled included) with seat counts.

async function listEvents(db: any) {
  const { results } = await db.prepare(`
    SELECT e.*,
      (SELECT COUNT(*) FROM registrations r
        WHERE r.event_id = e.id AND r.status IN ('confirmed','checked_in')) AS taken,
      (SELECT COUNT(*) FROM registrations r
        WHERE r.event_id = e.id AND r.status = 'waitlisted') AS waitlisted,
      (SELECT COUNT(*) FROM registrations r
        WHERE r.event_id = e.id) AS registrations
    FROM events e
    ORDER BY e.starts_at DESC
  `).all()
  return results.map((e: any) => ({ ...e, seatsLeft: Math.max(0, e.capacity - e.taken) }))
}

// GET /api/admin/events
export const adminListEvents = async (event: any) => {
  await requireAdmin(event)
  return listEvents(getDB(event))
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
