import { getDB, getKV, invalidateEventsListCache, requireAdmin } from '../../../../utils/cloudflare'
import { logAdmin } from '../../../../utils/audit'
import { hasUpdatedAtColumn } from '../../../../utils/events_admin'

// POST /api/admin/events/:id/archive  body: { archived: boolean }
// Manual archiving: archived events are hidden from the admin event list
// (and from the status counts) until the "已歸檔" filter is chosen, and
// from the public list and detail page as well.
// Archiving never deletes anything and does not touch registrations;
// it does not change the event status. Needs migration 0006 (archived column).
export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  const id = getRouterParam(event, 'id')!
  const body = await readBody(event)
  const archived = body?.archived ? 1 : 0
  const db = getDB(event)
  const ev = await db.prepare('SELECT * FROM events WHERE id = ?').bind(id).first()
  if (!ev) throw createError({ statusCode: 404, statusMessage: '找不到活動' })
  try {
    // Optimistic locking (migration 0009): stamp the row so a later
    // PATCH can tell it changed. Skipped before the migration runs.
    const updatedAtEnabled = await hasUpdatedAtColumn(db)
    const nowIso = new Date().toISOString()
    const upd = await db.prepare(
      updatedAtEnabled
        ? `UPDATE events SET archived = ?, updated_at = ? WHERE id = ?`
        : `UPDATE events SET archived = ? WHERE id = ?`
    ).bind(...(updatedAtEnabled ? [archived, nowIso, id] : [archived, id])).run()
    // The event may have been deleted between the read above and this
    // write: 0 rows means there is nothing to archive — 404 instead of
    // reporting success and writing an audit entry for a gone event.
    if (!upd?.meta?.changes) {
      throw createError({ statusCode: 404, statusMessage: '找不到活動' })
    }
  } catch (e: any) {
    if (/no such column/i.test(String(e?.message || ''))) {
      throw createError({ statusCode: 400, statusMessage: '請先喺 D1 Console 執行 migration 0006（加入歸檔功能）' })
    }
    throw e
  }
  // The public list is cached in KV for 60s; clear it so the archived
  // event disappears from the homepage immediately, not on next expiry.
  await invalidateEventsListCache(getKV(event))
  await logAdmin(db, 'event_archive', 'event', id, `${ev.title} → ${archived ? '已歸檔' : '取消歸檔'}`)
  return { id, archived }
})
