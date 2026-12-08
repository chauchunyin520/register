import { getDB, requireAdmin } from '../../../../utils/cloudflare'
import { logAdmin } from '../../../../utils/audit'

// POST /api/admin/events/:id/archive  body: { archived: boolean }
// Manual archiving: archived events are hidden from the admin event list
// (and from the status counts) until the "已歸檔" filter is chosen.
// Archiving never deletes anything and does not touch registrations;
// it also does not change the public list (which already hides finished
// events by time). Needs migration 0006 (archived column).
export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  const id = getRouterParam(event, 'id')!
  const body = await readBody(event)
  const archived = body?.archived ? 1 : 0
  const db = getDB(event)
  const ev = await db.prepare('SELECT * FROM events WHERE id = ?').bind(id).first()
  if (!ev) throw createError({ statusCode: 404, statusMessage: '找不到活動' })
  try {
    await db.prepare(`UPDATE events SET archived = ? WHERE id = ?`).bind(archived, id).run()
  } catch (e: any) {
    if (/no such column/i.test(String(e?.message || ''))) {
      throw createError({ statusCode: 400, statusMessage: '請先喺 D1 Console 執行 migration 0006（加入歸檔功能）' })
    }
    throw e
  }
  await logAdmin(db, 'event_archive', 'event', id, `${ev.title} → ${archived ? '已歸檔' : '取消歸檔'}`)
  return { id, archived }
})
