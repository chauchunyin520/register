// Admin audit log. Writes are best-effort: if the admin_audit table does
// not exist yet (migration 0005 not run), the log is skipped silently and
// the admin action itself is never blocked or failed because of it.
export async function logAdmin(db: any, action: string, targetType: string, targetId: string, detail: string) {
  try {
    await db.prepare(
      `INSERT INTO admin_audit (id, action, target_type, target_id, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).bind(`aud-${crypto.randomUUID().slice(0, 8)}`, action, targetType, targetId, detail, new Date().toISOString()).run()
  } catch { /* audit must never break the action it records */ }
}
