-- Per-event reminder settings (migration 0008).
-- Each event stores its own reminder times as a JSON array of hours
-- before the start, e.g. '[24]' (default, same as the old behaviour) or
-- '[24,4]'; an empty array '[]' means no reminders for that event.
-- Reminder sends are tracked per registration per rule in the new
-- event_reminders table, replacing the single reminded_at column
-- (migration 0004): reminded_at could only record one reminder ever,
-- so a 24h + 4h pair needs one row per rule. The old reminded_at
-- column is left in place, unused; nothing reads it any more.
-- This is a plain ALTER TABLE ADD COLUMN (same safe pattern as the
-- 0006 archive flag and the 0007 draft flag) plus a CREATE TABLE; no
-- table rebuild, so no FOREIGN KEY problem.
-- Run in the D1 Console, one statement at a time.
ALTER TABLE events ADD COLUMN reminder_hours TEXT DEFAULT '[24]';

CREATE TABLE IF NOT EXISTS event_reminders (
  registration_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  PRIMARY KEY (registration_id, kind)
);
