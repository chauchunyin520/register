import { getDB, getKV, requireAdmin } from '../../../../utils/cloudflare'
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
    await db.prepare(
      updatedAtEnabled
        ? `UPDATE events SET draft = ?, status = ?, updated_at = ? WHERE id = ?`
        : `UPDATE events SET draft = ?, status = ? WHERE id = ?`
    ).bind(...(updatedAtEnabled ? [draft, newStatus, nowIso, id] : [draft, newStatus, id])).run()
  } catch (e: any) {
    if (/no such column/i.test(String(e?.message || ''))) {
      throw createError({ statusCode: 400, statusMessage: '請先喺 D1 Console 執行 migration 0007（加入草稿功能）' })
    }
    throw e
  }
  // The public list is cached in KV for 60s; clear it so a published event
  // appears (or a drafted one disappears) immediately, not on next expiry.
  const kv = getKV(event)
  if (kv) { try { await kv.delete('cache:events:list') } catch { /* best-effort */ } }
  await logAdmin(db, 'event_draft', 'event', id, `${ev.title} → ${draft ? '設為草稿' : '已發布'}`)
  return { id, draft, status: newStatus }
})
