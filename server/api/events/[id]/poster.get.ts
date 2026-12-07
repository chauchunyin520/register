import { getDB, getBucket } from '../../../utils/cloudflare'

// GET /api/events/:id/poster — public poster image served from R2.
export default defineEventHandler(async (event) => {
  const eventId = getRouterParam(event, 'id')!
  const db = getDB(event)
  const ev = await db.prepare('SELECT poster_key FROM events WHERE id = ?').bind(eventId).first()
  if (!ev?.poster_key) throw createError({ statusCode: 404, statusMessage: '此活動未有海報' })

  const bucket = getBucket(event)
  if (!bucket) throw createError({ statusCode: 500, statusMessage: 'R2 binding BUCKET is not configured' })

  const obj = await bucket.get(ev.poster_key)
  if (!obj) throw createError({ statusCode: 404, statusMessage: '海報檔案唔存在' })

  setHeader(event, 'content-type', obj.httpMetadata?.contentType || 'image/png')
  // Posters can be replaced by an admin, so keep the cache short — the
  // admin page also cache-busts with ?v= after an upload.
  setHeader(event, 'cache-control', 'public, max-age=300')
  return obj.body
})
