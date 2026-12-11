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

  // Delete the row first, then the poster: if a registration lands
  // between the count check and the delete, the DELETE fails on the
  // registrations foreign key — and the poster is still intact, instead
  // of the old order (poster first) which left a dangling poster_key
  // on a 500.
  let deleted: any
  try {
    deleted = await db.prepare('DELETE FROM events WHERE id = ?').bind(id).run()
  } catch (e: any) {
    if (/FOREIGN KEY/i.test(String(e?.message || ''))) {
      throw createError({ statusCode: 400, statusMessage: '已有報名，唔可以刪除' })
    }
    throw e
  }
  if (!(deleted as any).meta?.changes) {
    throw createError({ statusCode: 404, statusMessage: '找不到活動' })
  }
  if (ev.poster_key) {
    const bucket = getBucket(event)
    if (bucket) { try { await bucket.delete(ev.poster_key) } catch { /* poster cleanup is best-effort */ } }
  }
  await logAdmin(db, 'event_delete', 'event', id, String(ev.title))

  const kv = getKV(event)
  if (kv) { try { await kv.delete('cache:events:list') } catch { /* best-effort */ } }
  return { deleted: id }
})
