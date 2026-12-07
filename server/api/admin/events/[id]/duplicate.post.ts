import { getDB, getKV, getBucket, requireAdmin } from '../../../../utils/cloudflare'
import { logAdmin } from '../../../../utils/audit'

// POST /api/admin/events/:id/duplicate  (admin only)
// One-click copy of an event: same description, location, capacity, times
// and poster (copied in R2). The copy starts as 'open' with a fresh id and
// "（副本）" in the title — the admin can edit the times afterwards.
export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  const id = getRouterParam(event, 'id')
  const db = getDB(event)
  const src = await db.prepare('SELECT * FROM events WHERE id = ?').bind(id).first()
  if (!src) throw createError({ statusCode: 404, statusMessage: '找不到活動' })

  const newId = `evt-${crypto.randomUUID().slice(0, 8)}`
  let posterKey: string | null = null
  if (src.poster_key) {
    const bucket = getBucket(event)
    if (bucket) {
      try {
        const obj = await bucket.get(src.poster_key as string)
        if (obj) {
          const ext = String(src.poster_key).split('.').pop()
          posterKey = `posters/${newId}.${ext}`
          await bucket.put(posterKey, await obj.arrayBuffer(), {
            httpMetadata: { contentType: obj.httpMetadata?.contentType }
          })
        }
      } catch { /* poster copy is best-effort */ }
    }
  }

  await db.prepare(
    `INSERT INTO events (id, title, description, starts_at, closes_at, location, capacity, status, poster_key)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?)`
  ).bind(
    newId, `${src.title}（副本）`, src.description || '', src.starts_at, src.closes_at,
    src.location || '', src.capacity, posterKey
  ).run()

  const kv = getKV(event)
  if (kv) { try { await kv.delete('cache:events:list') } catch { /* best-effort */ } }

  await logAdmin(db, 'event_duplicate', 'event', newId, `「${src.title}」→「${src.title}（副本）」`)
  return await db.prepare('SELECT * FROM events WHERE id = ?').bind(newId).first()
})
