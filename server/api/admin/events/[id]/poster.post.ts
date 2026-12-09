import { getDB, getKV, getBucket, requireAdmin } from '../../../../utils/cloudflare'

// POST /api/admin/events/:id/poster   header: x-admin-token   multipart form field: file
// Stores the event poster image in R2 and records its key on the event row.
const ALLOWED = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
const MAX_BYTES = 5 * 1024 * 1024

export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  const eventId = getRouterParam(event, 'id')!

  const bucket = getBucket(event)
  if (!bucket) throw createError({ statusCode: 500, statusMessage: 'R2 binding BUCKET is not configured' })

  const db = getDB(event)
  const ev = await db.prepare('SELECT * FROM events WHERE id = ?').bind(eventId).first()
  if (!ev) throw createError({ statusCode: 404, statusMessage: '找不到活動' })

  const form = await readMultipartFormData(event)
  const file = form?.find((f) => f.name === 'file' && f.data?.length)
  if (!file) throw createError({ statusCode: 400, statusMessage: '請選擇圖片檔案（欄位 file）' })
  if (file.type && !ALLOWED.includes(file.type)) {
    throw createError({ statusCode: 400, statusMessage: '只接受 PNG / JPEG / WebP / GIF 圖片' })
  }
  if (file.data.length > MAX_BYTES) {
    throw createError({ statusCode: 400, statusMessage: '圖片唔可以大過 5MB' })
  }

  const ext = (file.type || 'image/png').split('/')[1].replace('jpeg', 'jpg')
  // Versioned key: every upload gets a new URL, so browsers/CDN can never
  // serve a stale poster on any page (public list, event page, admin list).
  const key = `posters/${eventId}-${Date.now()}.${ext}`
  await bucket.put(key, file.data, { httpMetadata: { contentType: file.type || 'image/png' } })
  const oldKey = (ev as any).poster_key as string | null
  await db.prepare('UPDATE events SET poster_key = ? WHERE id = ?').bind(key, eventId).run()
  if (oldKey && oldKey !== key) {
    try { await bucket.delete(oldKey) } catch { /* old poster cleanup is best-effort */ }
  }

  const kv = getKV(event)
  if (kv) { try { await kv.delete('cache:events:list') } catch { /* best-effort */ } }

  return { eventId, poster_key: key, url: `/api/events/${eventId}/poster?k=${encodeURIComponent(key)}` }
})
