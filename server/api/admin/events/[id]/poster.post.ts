import { getDB, getKV, getBucket, requireAdmin } from '../../../../utils/cloudflare'
import { hasUpdatedAtColumn } from '../../../../utils/events_admin'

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
  // The MIME type must be present and on the allowlist: an empty type
  // used to skip the check entirely and was stored as image/png.
  if (!file.type || !ALLOWED.includes(file.type)) {
    throw createError({ statusCode: 400, statusMessage: '只接受 PNG / JPEG / WebP / GIF 圖片' })
  }
  if (file.data.length > MAX_BYTES) {
    throw createError({ statusCode: 400, statusMessage: '圖片唔可以大過 5MB' })
  }

  const ext = file.type.split('/')[1].replace('jpeg', 'jpg')
  // Versioned key: every upload gets a new URL, so browsers/CDN can never
  // serve a stale poster on any page (public list, event page, admin list).
  const key = `posters/${eventId}-${Date.now()}.${ext}`
  await bucket.put(key, file.data, { httpMetadata: { contentType: file.type } })
  const oldKey = (ev as any).poster_key as string | null
  // Optimistic locking (migration 0009): stamp the row so a later PATCH
  // can tell it changed. Skipped before the migration runs.
  const updatedAtEnabled = await hasUpdatedAtColumn(db)
  const nowIso = new Date().toISOString()
  const upd: any = await (async () => {
    try {
      return await db.prepare(
        updatedAtEnabled
          ? 'UPDATE events SET poster_key = ?, updated_at = ? WHERE id = ?'
          : 'UPDATE events SET poster_key = ? WHERE id = ?'
      ).bind(...(updatedAtEnabled ? [key, nowIso, eventId] : [key, eventId])).run()
    } catch (e) {
      // The DB write itself threw: delete the just-uploaded R2 object
      // so it does not linger as an orphan, then rethrow the original
      // error — the cleanup must never mask it.
      try { await bucket.delete(key) } catch { /* best-effort */ }
      throw e
    }
  })()
  if (!upd?.meta?.changes) {
    // The event vanished between the read and the write: remove the
    // orphaned R2 object and report 404 instead of a poster URL that
    // was never recorded.
    try { await bucket.delete(key) } catch { /* best-effort */ }
    throw createError({ statusCode: 404, statusMessage: '找不到活動' })
  }
  if (oldKey && oldKey !== key) {
    try { await bucket.delete(oldKey) } catch { /* old poster cleanup is best-effort */ }
  }

  const kv = getKV(event)
  if (kv) { try { await kv.delete('cache:events:list') } catch { /* best-effort */ } }

  return { eventId, poster_key: key, url: `/api/events/${eventId}/poster?k=${encodeURIComponent(key)}` }
})
