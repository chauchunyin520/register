-- Reminder tracking (migration 0004).
-- Run in the D1 Console, one statement at a time.
ALTER TABLE registrations ADD COLUMN reminded_at TEXT;
