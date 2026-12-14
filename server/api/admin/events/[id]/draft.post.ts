import { getDB, getKV, invalidateEventsListCache, requireAdmin } from '../../../../utils/cloudflare'
import { logAdmin } from '../../../../utils/audit'
import { hasUpdatedAtColumn } from '../../../../utils/events_admin'

// POST /api/admin/events/:id/draft  body: { draft: boolean }
// Publish / unpublish an event: draft events are hidden from the public
// list and detail page, cannot be registered for, and do not appear in the
// admin dropdowns — but all registrations are kept, and publishing is just
// setting draft back to 0. Needs migration 0007 (draft column).
export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  const id = getRouterParam(event, 'id')!
  const body = await readBody(event)
  const draft = body?.draft ? 1 : 0
  const db = getDB(event)
  const ev = await db.prepare('SELECT * FROM events WHERE id = ?').bind(id).first()
  if (!ev) throw createError({ statusCode: 404, statusMessage: '找不到活動' })
  // (Fix 4b) Publishing a draft that the lazy auto-close had flipped to
  // 'closed' (before fix 4a) would otherwise stay invisible on the public
  // site despite the "已發布，前台可以見到" notice. Restore it to 'open'
  // — but only when registration is genuinely still open: the event has
  // not started and its effective close (closes_at ?? starts_at) has not
  // passed. Otherwise it stays 'closed' (reopening then needs the times
  // extended as well, or the next admin list load closes it again).
  let newStatus = ev.status
  if (draft === 0 && ev.status === 'closed') {
    const now = Date.now()
    const start = new Date(ev.starts_at).getTime()
    const close = new Date(ev.closes_at ?? ev.starts_at).getTime()
    if (!isNaN(start) && !isNaN(close) && start > now && close > now) {
      newStatus = 'open'
    }
  }
  try {
    // Optimistic locking (migration 0009): stamp the row so a later
    // PATCH can tell it changed. Skipped before the migration runs.
    const updatedAtEnabled = await hasUpdatedAtColumn(db)
    const nowIso = new Date().toISOString()
    // The write is conditional on the status still being the one read
    // above. Without that, publishing writes the read-time status back
    // over the whole row: if another admin cancelled the event in
    // between, the publish would resurrect it to open/closed. The
    // condition also catches the event being deleted under us
    // (0 rows), which must 404 rather than report success and write
    // an audit entry for an event that no longer exists.
    const upd = await db.prepare(
      updatedAtEnabled
        ? `UPDATE events SET draft = ?, status = ?, updated_at = ? WHERE id = ? AND status IS ?`
        : `UPDATE events SET draft = ?, status = ? WHERE id = ? AND status IS ?`
    ).bind(...(updatedAtEnabled ? [draft, newStatus, nowIso, id, ev.status] : [draft, newStatus, id, ev.status])).run()
    if (!upd?.meta?.changes) {
      const current = await db.prepare('SELECT * FROM events WHERE id = ?').bind(id).first()
      if (!current) throw createError({ statusCode: 404, statusMessage: '找不到活動' })
      // Publishing must never overwrite a cancellation that landed
      // after our read: refuse, so the admin refreshes and sees the
      // event is cancelled instead of silently reviving it.
      if (draft === 0 && (current as any).status === 'cancelled') {
        throw createError({ statusCode: 400, statusMessage: '此活動已取消，唔可以發布' })
      }
      throw createError({ statusCode: 409, statusMessage: '此活動設定剛剛被更改，請重新整理再試' })
    }
  } catch (e: any) {
    if (/no such column/i.test(String(e?.message || ''))) {
      throw createError({ statusCode: 400, statusMessage: '請先喺 D1 Console 執行 migration 0007（加入草稿功能）' })
    }
    throw e
  }
  // The public list is cached in KV for 60s; clear it so a published event
  // appears (or a drafted one disappears) immediately, not on next expiry.
  await invalidateEventsListCache(getKV(event))
  await logAdmin(db, 'event_draft', 'event', id, `${ev.title} → ${draft ? '設為草稿' : '已發布'}`)
  return { id, draft, status: newStatus }
})
