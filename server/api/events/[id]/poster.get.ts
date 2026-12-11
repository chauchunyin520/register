import { getDB, getBucket } from '../../../utils/cloudflare'

// GET /api/events/:id/poster — public poster image served from R2.
export default defineEventHandler(async (event) => {
  const eventId = getRouterParam(event, 'id')!
  const db = getDB(event)
  const ev = await db.prepare('SELECT * FROM events WHERE id = ?').bind(eventId).first()
  if (!ev?.poster_key) throw createError({ statusCode: 404, statusMessage: '此活動未有海報' })
  // A draft, archived or cancelled event's poster is not public — the
  // public detail page 404s for those events, so the poster must too.
  // (archived / draft are separate flags, read in JS so this keeps
  // working if the columns are missing: undefined is falsy.)
  if ((ev as any).draft || (ev as any).archived || ev.status === 'cancelled') {
    throw createError({ statusCode: 404, statusMessage: '此活動未有海報' })
  }
  // When the caller passes ?k=, it must match the stored poster key —
  // the public frontend already sends it. Callers that omit ?k=
  // (e.g. older links) still work.
  const k = getQuery(event).k
  if (typeof k === 'string' && k !== '' && k !== ev.poster_key) {
    throw createError({ statusCode: 404, statusMessage: '此活動未有海報' })
  }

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
