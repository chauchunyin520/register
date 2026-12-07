-- Admin audit log (run in the D1 Console).
-- Records admin actions: event create/update/delete/duplicate, registration
-- status changes, reminder sends. Writes are best-effort, so the table being
-- absent never breaks an admin action; the /admin/audit page reports it.
CREATE TABLE IF NOT EXISTS admin_audit (
  id TEXT PRIMARY KEY,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  detail TEXT,
  created_at TEXT NOT NULL
);
