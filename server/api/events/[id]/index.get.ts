import { getDB } from '../../../utils/cloudflare'

// GET /api/events/:id — one public event, with seats left.
// Only returns events that are open for registration (same effective-close
// rule as the list: closes_at if set, otherwise the event start — and the
// event must not have started yet, so old events whose closes_at runs past
// their start never show here either). Anything else is a 404, so the
// detail page shows "活動未開放報名" without leaking whether the event exists.
export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')!
  const db = getDB(event)
  const ev = await db.prepare(`
    SELECT e.*,
      (SELECT COUNT(*) FROM registrations r
        WHERE r.event_id = e.id AND r.status IN ('confirmed','checked_in')) AS taken
    FROM events e
    WHERE e.id = ? AND e.status = 'open'
      AND e.archived = 0
      AND datetime(COALESCE(e.closes_at, e.starts_at)) > datetime('now')
      AND datetime(e.starts_at) > datetime('now')
  `).bind(id).first()
  if (!ev) throw createError({ statusCode: 404, statusMessage: '找不到活動' })
  // Drafts are 404 too (checked in JS so this keeps working before
  // migration 0007 adds the draft column).
  if ((ev as any).draft) throw createError({ statusCode: 404, statusMessage: '找不到活動' })
  const { reminder_hours, ...pub } = ev as any
  return { ...pub, seatsLeft: Math.max(0, (ev as any).capacity - (ev as any).taken) }
})
