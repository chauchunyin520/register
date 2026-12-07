import { getDB, getKV, requireAdmin } from '../../../../utils/cloudflare'
import { logAdmin } from '../../../../utils/audit'

// PATCH /api/admin/events/:id — update event settings.
// body may include: title, description, startsAt, location, capacity, closesAt, status
export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  const id = getRouterParam(event, 'id')!
  const body = await readBody(event)
  const db = getDB(event)
  const ev = await db.prepare('SELECT * FROM events WHERE id = ?').bind(id).first()
  if (!ev) throw createError({ statusCode: 404, statusMessage: '找不到活動' })

  const next = {
    title: body?.title !== undefined ? String(body.title).trim() : ev.title,
    description: body?.description !== undefined ? (String(body.description).trim() || null) : ev.description,
    starts_at: ev.starts_at,
    location: body?.location !== undefined ? (String(body.location).trim() || null) : ev.location,
    capacity: ev.capacity,
    closes_at: ev.closes_at,
    status: ev.status
  }
  if (!next.title) throw createError({ statusCode: 400, statusMessage: '活動名稱唔可以係空' })

  if (body?.startsAt !== undefined) {
    if (isNaN(new Date(body.startsAt).getTime())) {
      throw createError({ statusCode: 400, statusMessage: '活動開始時間格式唔正確' })
    }
    next.starts_at = new Date(body.startsAt).toISOString()
  }
  if (body?.closesAt !== undefined) {
    if (body.closesAt === '' || body.closesAt === null) next.closes_at = null
    else if (isNaN(new Date(body.closesAt).getTime())) {
      throw createError({ statusCode: 400, statusMessage: '報名截止時間格式唔正確' })
    } else next.closes_at = new Date(body.closesAt).toISOString()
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
    if (!['open', 'closed', 'cancelled', 'draft'].includes(body.status)) {
      throw createError({ statusCode: 400, statusMessage: '狀態只可以係 open / closed / cancelled / draft' })
    }
    next.status = body.status
  }

  try {
    await db.prepare(
      `UPDATE events SET title = ?, description = ?, starts_at = ?, location = ?, capacity = ?, closes_at = ?, status = ? WHERE id = ?`
    ).bind(next.title, next.description, next.starts_at, next.location, next.capacity, next.closes_at, next.status, id).run()
  } catch (e: any) {
    if (/CHECK constraint/i.test(String(e?.message || ''))) {
      throw createError({ statusCode: 400, statusMessage: '請先喺 D1 Console 執行 migration 0006（加入「編輯中」狀態）' })
    }
    throw e
  }
  await logAdmin(db, 'event_update', 'event', id, next.title)

  const kv = getKV(event)
  if (kv) await kv.delete('cache:events:list')
  return { id, ...next }
})
