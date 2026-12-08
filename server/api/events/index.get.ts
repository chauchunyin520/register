import { getDB, getKV } from '../../utils/cloudflare'

// GET /api/events — public list of open events, with seats left.
// Cached in KV for 60s so the listing page does not hit D1 on every view.
export default defineEventHandler(async (event) => {
  const kv = getKV(event)
  const cacheKey = 'cache:events:list'
  if (kv) {
    const cached = await kv.get(cacheKey)
    if (cached) return JSON.parse(cached)
  }

  const db = getDB(event)
  // Show events whose registration is still open: the effective close is
  // closes_at when set, otherwise the event start — the same rule the
  // register endpoint enforces, so the list and the form never disagree.
  const { results } = await db.prepare(`
    SELECT e.*,
      (SELECT COUNT(*) FROM registrations r
        WHERE r.event_id = e.id AND r.status IN ('confirmed','checked_in')) AS taken
    FROM events e
    WHERE e.status = 'open'
      AND datetime(COALESCE(e.closes_at, e.starts_at)) > datetime('now')
    ORDER BY e.starts_at ASC
  `).all()

  const data = results.map((e: any) => ({ ...e, seatsLeft: Math.max(0, e.capacity - e.taken) }))
  if (kv) await kv.put(cacheKey, JSON.stringify(data), { expirationTtl: 60 })
  return data
})
