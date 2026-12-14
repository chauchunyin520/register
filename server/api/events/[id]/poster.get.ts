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
  // Public visibility follows the detail page's rule: open for
  // registration, effective close (closes_at ?? starts_at) still ahead,
  // and not started yet. Once an event is no longer public (closed,
  // close passed, or already started), its poster is only served to a
  // caller carrying the exact stored key in ?k= — the admin preview
  // always sends it, so staff keep seeing the poster while the bare
  // URL stops working for everyone else. Invalid dates parse to NaN
  // and fail the > now comparisons, i.e. not public — same outcome as
  // the detail page's SQL datetime() returning NULL.
  const now = Date.now()
  const startMs = new Date(ev.starts_at).getTime()
  const closeMs = new Date(ev.closes_at ?? ev.starts_at).getTime()
  const isPublic = ev.status === 'open' && startMs > now && closeMs > now
  const k = getQuery(event).k
  if (isPublic) {
    // When the caller passes ?k=, it must match the stored poster key —
    // the public frontend already sends it. Callers that omit ?k=
    // (e.g. older links) still work while the event is public.
    if (typeof k === 'string' && k !== '' && k !== ev.poster_key) {
      throw createError({ statusCode: 404, statusMessage: '此活動未有海報' })
    }
  } else if (k !== ev.poster_key) {
    throw createError({ statusCode: 404, statusMessage: '此活動未有海報' })
  }

  const bucket = getBucket(event)
  if (!bucket) throw createError({ statusCode: 500, statusMessage: 'R2 binding BUCKET is not configured' })

  const obj = await bucket.get(ev.poster_key)
  if (!obj) throw createError({ statusCode: 404, statusMessage: '海報檔案唔存在' })

  setHeader(event, 'content-type', obj.httpMetadata?.contentType || 'image/png')
  // The stored content type comes from the uploader's claim, so stop
  // browsers sniffing the body into some other type.
  setHeader(event, 'x-content-type-options', 'nosniff')
  // Posters can be replaced by an admin, so keep the cache short — the
  // admin page also cache-busts with ?v= after an upload.
  setHeader(event, 'cache-control', 'public, max-age=300')
  return obj.body
})
