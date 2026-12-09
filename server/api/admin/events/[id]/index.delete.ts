import { getDB, getKV, getBucket, requireAdmin } from '../../../../utils/cloudflare'
import { logAdmin } from '../../../../utils/audit'

// DELETE /api/admin/events/:id — only when nobody has registered.
// Events with registrations should be cancelled instead (status), so the
// registration history is preserved.
export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  const id = getRouterParam(event, 'id')!
  const db = getDB(event)
  const ev = await db.prepare('SELECT * FROM events WHERE id = ?').bind(id).first()
  if (!ev) throw createError({ statusCode: 404, statusMessage: '找不到活動' })

  const row = await db.prepare('SELECT COUNT(*) AS n FROM registrations WHERE event_id = ?').bind(id).first()
  if ((row?.n ?? 0) > 0) {
    throw createError({
      statusCode: 400,
      statusMessage: `呢個活動已經有 ${row.n} 個報名，唔可以刪除；請改用「已取消」狀態`
    })
  }

  if (ev.poster_key) {
    const bucket = getBucket(event)
    if (bucket) { try { await bucket.delete(ev.poster_key) } catch { /* poster cleanup is best-effort */ } }
  }
  await db.prepare('DELETE FROM events WHERE id = ?').bind(id).run()
  await logAdmin(db, 'event_delete', 'event', id, String(ev.title))

  const kv = getKV(event)
  if (kv) { try { await kv.delete('cache:events:list') } catch { /* best-effort */ } }
  return { deleted: id }
})
