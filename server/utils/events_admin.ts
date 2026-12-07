import { getDB, requireAdmin } from './cloudflare'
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
  // New events start as 'draft' (not published) until an admin sets them open.
  try {
    await db.prepare(
      `INSERT INTO events (id, title, description, starts_at, location, capacity, closes_at, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'draft')`
    ).bind(id, title, String(body?.description || '').trim() || null,
      new Date(startsAt).toISOString(), String(body?.location || '').trim() || null,
      capacity, closesAt ? new Date(closesAt).toISOString() : null).run()
  } catch (e: any) {
    if (/CHECK constraint/i.test(String(e?.message || ''))) {
      throw createError({ statusCode: 400, statusMessage: '請先喺 D1 Console 執行 migration 0006（加入「編輯中」狀態）' })
    }
    throw e
  }
  await logAdmin(db, 'event_create', 'event', id, title)
  return { id }
}
