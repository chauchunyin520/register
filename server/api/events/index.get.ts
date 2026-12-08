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
  const { results } = await db.prepare(`
    SELECT e.*,
      (SELECT COUNT(*) FROM registrations r
        WHERE r.event_id = e.id AND r.status IN ('confirmed','checked_in')) AS taken
    FROM events e
    WHERE e.status = 'open'
      AND datetime(e.starts_at) > datetime('now')
      AND (e.closes_at IS NULL OR datetime(e.closes_at) > datetime('now'))
    ORDER BY e.starts_at ASC
  `).all()

  const data = results.map((e: any) => ({ ...e, seatsLeft: Math.max(0, e.capacity - e.taken) }))
  if (kv) await kv.put(cacheKey, JSON.stringify(data), { expirationTtl: 60 })
  return data
})
