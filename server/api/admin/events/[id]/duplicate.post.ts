import { getDB, getKV, invalidateEventsListCache, getBucket, requireAdmin } from '../../../../utils/cloudflare'
import { logAdmin } from '../../../../utils/audit'
import { validateEventTimes, hasDraftColumn, hasUpdatedAtColumn } from '../../../../utils/events_admin'
import { hasReminderHoursColumn } from '../../../../utils/reminders'

// POST /api/admin/events/:id/duplicate  (admin only)
// One-click copy of an event: same description, location, capacity and
// poster (copied in R2). The copy starts as 'open' with a fresh id — and
// as a draft (draft = 1) when the draft column exists, so it is not
// published until the admin presses 發布; before migration 0007 the copy
// is open, as before.
// body may include { title, startsAt, closesAt } (ISO strings; closesAt ''
// clears the close time) — when given, the copy uses them instead of the
// source values; otherwise the title defaults to "原標題（副本）" and the
// source times are copied as before. New times are validated (close must
// not be after start); copied times are not re-validated, so old copies
// keep working.
export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  const id = getRouterParam(event, 'id')
  const db = getDB(event)
  const src = await db.prepare('SELECT * FROM events WHERE id = ?').bind(id).first()
  if (!src) throw createError({ statusCode: 404, statusMessage: '找不到活動' })

  const body = await readBody(event).catch(() => ({}))
  // Custom title from the duplicate modal; defaults to "原標題（副本）",
  // capped to 200 chars with the suffix kept (see below).
  const customTitle = String(body?.title || '').trim()
  if (customTitle.length > 200) throw createError({ statusCode: 400, statusMessage: '活動名稱唔可以超過 200 字' })
  // The derived default is capped too, keeping the suffix: a source
  // title near the 200-char limit would otherwise produce a copy no
  // PATCH could save (the merged title was validated unconditionally).
  // The suffix is never dropped silently — a long source title is
  // shortened from the end instead.
  const copySuffix = '（副本）'
  const newTitle = customTitle || (String(src.title).slice(0, 200 - copySuffix.length) + copySuffix)
  let startsAt = src.starts_at as string
  let closesAt = src.closes_at as string | null
  let timesChanged = false
  if (body?.startsAt !== undefined && body.startsAt !== '') {
    // Same 1970 trap as PATCH: new Date(null) is valid. Require a string.
    if (typeof body.startsAt !== 'string' || !body.startsAt.trim() || isNaN(new Date(body.startsAt).getTime())) {
      throw createError({ statusCode: 400, statusMessage: '活動開始時間格式唔正確' })
    }
    startsAt = new Date(body.startsAt).toISOString()
    timesChanged = true
  }
  if (body?.closesAt !== undefined) {
    if (body.closesAt === '' || body.closesAt === null) closesAt = null
    else if (typeof body.closesAt !== 'string' || !body.closesAt.trim() || isNaN(new Date(body.closesAt).getTime())) {
      throw createError({ statusCode: 400, statusMessage: '報名截止時間格式唔正確' })
    } else closesAt = new Date(body.closesAt).toISOString()
    timesChanged = true
  }
  if (timesChanged) validateEventTimes(startsAt, closesAt)
  // A copy starts as a draft (when the draft column exists): it is not
  // published until the admin is happy with it and presses 發布. Before
  // migration 0007 the copy is open, as before.
  const draftEnabled = await hasDraftColumn(db)
  // A copy inherits the source event's reminder settings (migration
  // 0008); before that migration there is nothing to copy.
  const reminderEnabled = await hasReminderHoursColumn(db)
  const reminderHours = reminderEnabled ? ((src as any).reminder_hours || '[24]') : null
  // Optimistic locking (migration 0009): stamp the new row so a later
  // PATCH can tell whether it changed. Skipped before the migration.
  const updatedAtEnabled = await hasUpdatedAtColumn(db)
  const nowIso = new Date().toISOString()

  const insertSql = `INSERT INTO events (id, title, description, starts_at, closes_at, location, capacity, status, poster_key${draftEnabled ? ', draft' : ''}${reminderEnabled ? ', reminder_hours' : ''}${updatedAtEnabled ? ', updated_at' : ''})
     VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?${draftEnabled ? ', 1' : ''}${reminderEnabled ? ', ?' : ''}${updatedAtEnabled ? ', ?' : ''})`
  // Full UUID + retry on UNIQUE conflict. The poster copy runs inside
  // the loop because its key carries the new id; a failed INSERT deletes
  // the just-copied object so a failed duplicate leaves no orphan in R2.
  let newId = ''
  let posterKey: string | null = null
  for (let attempt = 0; attempt < 3; attempt++) {
    newId = `evt-${crypto.randomUUID()}`
    posterKey = null
    if (src.poster_key) {
      const bucket = getBucket(event)
      if (bucket) {
        try {
          const obj = await bucket.get(src.poster_key as string)
          if (obj) {
            const ext = String(src.poster_key).split('.').pop()
            const key = `posters/${newId}.${ext}`
            await bucket.put(key, await obj.arrayBuffer(), {
              httpMetadata: { contentType: obj.httpMetadata?.contentType }
            })
            posterKey = key
          }
        } catch { /* poster copy is best-effort */ }
      }
    }
    try {
      await db.prepare(insertSql).bind(
        newId, newTitle, src.description || '', startsAt, closesAt,
        src.location || '', src.capacity, posterKey,
        ...(reminderEnabled ? [reminderHours] : []),
        ...(updatedAtEnabled ? [nowIso] : [])
      ).run()
      break
    } catch (e: any) {
      // The DB write failed: delete the just-copied poster object (if
      // any) so it does not linger as an orphan in R2.
      if (posterKey) {
        try { await getBucket(event)?.delete(posterKey) } catch { /* best-effort */ }
        posterKey = null
      }
      if (attempt < 2 && /UNIQUE|unique constraint/i.test(String(e?.message || e || ''))) continue
      throw e
    }
  }

  await invalidateEventsListCache(getKV(event))

  await logAdmin(db, 'event_duplicate', 'event', newId, `「${src.title}」→「${newTitle}」`)
  return await db.prepare('SELECT * FROM events WHERE id = ?').bind(newId).first()
})
