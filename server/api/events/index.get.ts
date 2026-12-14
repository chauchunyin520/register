import { getDB, getKV, EVENTS_LIST_CACHE_KEY, getEventsListCacheVersion } from '../../utils/cloudflare'

// GET /api/events — public list of open events, with seats left.
// Cached in KV for 60s so the listing page does not hit D1 on every view.
// Paginated: ?page=1&limit=10 (limit capped at 50). Returns
// { events, total, page, limit, totalPages }.
export default defineEventHandler(async (event) => {
  const query = getQuery(event)
  const limit = Math.min(50, Math.max(1, Number(query.limit) || 10))
  let page = Math.max(1, Number(query.page) || 1)

  const kv = getKV(event)
  const cacheKey = EVENTS_LIST_CACHE_KEY
  let full: any[] | null = null
  if (kv) {
    // KV is only an accelerator: if it fails, fall through to D1
    // instead of failing the whole listing.
    try {
      const cached = await kv.get(cacheKey)
      if (cached) {
        try { full = JSON.parse(cached) } catch { full = null }
      }
    } catch { full = null }
  }
  if (!full) {
    // Remember the cache version before reading D1. Mutations bump the
    // version when they invalidate; if it changed by the time we put
    // the list back, a mutation landed during our read and the list
    // may already be stale — skip the put instead of resurrecting it
    // for another 60s after the mutation deleted it.
    const versionBefore = await getEventsListCacheVersion(kv)
    const db = getDB(event)
    // Show events whose registration is still open: the effective close is
    // closes_at when set, otherwise the event start — the same rule the
    // register endpoint enforces, so the list and the form never disagree.
    // The event must also not have started yet: old events duplicated
    // before the close-time validation can carry a closes_at after their
    // start, and those stayed listed (and registrable) after the event
    // had already happened.
    // Drafts are filtered out in JS (not in SQL) so this keeps working
    // before migration 0007 adds the draft column: e.draft is then
    // undefined, i.e. not a draft.
    const { results } = await db.prepare(`
      SELECT e.*,
        (SELECT COUNT(*) FROM registrations r
          WHERE r.event_id = e.id AND r.status IN ('confirmed','checked_in')) AS taken
      FROM events e
      WHERE e.status = 'open'
        AND e.archived = 0
        AND datetime(COALESCE(e.closes_at, e.starts_at)) > datetime('now')
        AND datetime(e.starts_at) > datetime('now')
      ORDER BY e.starts_at ASC
    `).all()
    full = results.filter((e: any) => !e.draft).map((e: any) => {
      const { reminder_hours, ...pub } = e as any
      return { ...pub, seatsLeft: Math.max(0, e.capacity - e.taken) }
    })
    if (kv && (await getEventsListCacheVersion(kv)) === versionBefore) {
      try { await kv.put(cacheKey, JSON.stringify(full), { expirationTtl: 60 }) } catch { /* caching is best-effort */ }
    }
  }

  const total = full.length
  const totalPages = Math.max(1, Math.ceil(total / limit))
  if (page > totalPages) page = totalPages
  const start = (page - 1) * limit
  return { events: full.slice(start, start + limit), total, page, limit, totalPages }
})
