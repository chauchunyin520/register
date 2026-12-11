// Admin audit log. Writes are best-effort: if the admin_audit table does
// not exist yet (migration 0005 not run), the log is skipped silently and
// the admin action itself is never blocked or failed because of it.
export async function logAdmin(db: any, action: string, targetType: string, targetId: string, detail: string) {
  // Full UUID: an 8-hex id is only 32 bits of entropy and a collision
  // would silently drop the audit row. Retry a fresh id on a UNIQUE
  // conflict; any other failure is swallowed as before (the audit table
  // may not exist yet when migration 0005 has not run).
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await db.prepare(
        `INSERT INTO admin_audit (id, action, target_type, target_id, detail, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).bind(`aud-${crypto.randomUUID()}`, action, targetType, targetId, detail, new Date().toISOString()).run()
      return
    } catch (e: any) {
      if (attempt < 2 && /UNIQUE|unique constraint/i.test(String(e?.message || e || ''))) continue
      return
    }
  }
}
