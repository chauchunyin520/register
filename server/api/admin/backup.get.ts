import { getDB, requireAdmin } from '../../utils/cloudflare'
import { logAdmin } from '../../utils/audit'

// GET /api/admin/backup  (admin only)
// Full-site backup as a single JSON download: every event (including
// archived ones) and every registration in every status. No new columns
// are needed; this reads only the tables that already exist.
export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  const db = getDB(event)
  // A backup exports every registration (including personal details),
  // so it leaves an audit trail like every other admin write. logAdmin
  // is best-effort: the download still works if migration 0005 has
  // not run.
  await logAdmin(db, 'backup_download', 'backup', '', '下載全站備份')
  const { results: events } = await db.prepare(
    'SELECT * FROM events ORDER BY starts_at DESC'
  ).all()
  const { results: registrations } = await db.prepare(
    'SELECT * FROM registrations ORDER BY created_at ASC'
  ).all()
  // The audit log is part of the backup too; if migration 0005 has not
  // run yet the table is missing, so read it best-effort.
  let adminAudit: any[] = []
  let adminAuditMissing = false
  try {
    const r = await db.prepare('SELECT * FROM admin_audit ORDER BY created_at DESC').all()
    adminAudit = r.results as any[]
  } catch { adminAuditMissing = true }
  // Reminder sends (migration 0008) are backed up the same way.
  let eventReminders: any[] = []
  let eventRemindersMissing = false
  try {
    const r = await db.prepare('SELECT * FROM event_reminders ORDER BY sent_at ASC').all()
    eventReminders = r.results as any[]
  } catch { eventRemindersMissing = true }
  const now = new Date()
  const stamp = now.toISOString().slice(0, 10)
  setHeader(event, 'Content-Disposition', `attachment; filename="register-backup-${stamp}.json"`)
  return {
    exportedAt: now.toISOString(),
    site: 'register-25p',
    counts: { events: events.length, registrations: registrations.length, adminAudit: adminAudit.length, eventReminders: eventReminders.length },
    notes: adminAuditMissing
      ? '操作記錄表（admin_audit）未建立（migration 0005 未執行），備份無操作記錄。海報檔案本身唔喺備份入面，poster_key 喺 events 入面。'
      : '海報檔案本身唔喺備份入面，poster_key 喺 events 入面。',
    events,
    registrations,
    adminAudit,
    eventReminders
  }
})
