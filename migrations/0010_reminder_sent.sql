-- Distinguish an in-flight reminder claim from a sent reminder.
-- A claim row is inserted before sending (sent = 0) and marked
-- sent = 1 once the email has gone out. The stale-claim cleanup in
-- the reminder endpoint only expires sent = 0 rows older than
-- 2 hours; expiring a sent row would send the reminder again.
-- Existing rows are sent records (a failed send always released its
-- claim), so they default to sent = 1.
ALTER TABLE event_reminders ADD COLUMN sent INTEGER NOT NULL DEFAULT 1;
