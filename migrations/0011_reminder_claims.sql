-- Separate transient reminder claims from sent records (fixes the
-- stranded-claim hole found in the 2026-12-22 audit).
--
-- Until now a claim row in event_reminders doubled as the sent record,
-- so before migration 0010 a stranded claim (run killed mid-flight
-- after the INSERT) could not be told apart from a sent reminder and
-- blocked that (registration, rule) forever; running 0010 afterwards
-- marked every surviving row sent = 1, cementing the loss.
--
-- From here on a claim lives only in event_reminder_claims while the
-- email is in flight. A sent reminder is recorded in event_reminders
-- only after the email has gone out, so the two states are never
-- confused: a later run may safely expire claims older than 2 hours
-- (a normal run finishes in minutes) and retry, and a sent record is
-- never expired. Rows stranded BEFORE this migration (in the old
-- event_reminders-only scheme) are still indistinguishable from sent
-- records and are not auto-recovered; the reschedule path, which
-- deletes an event's event_reminders rows wholesale, remains the
-- recovery for those.
--
-- event_reminder_runs records one row per run so a killed run is
-- observable: finished_at stays NULL when the run never completed.
--
-- Safe to run whether or not migration 0010 has run: neither table
-- depends on the event_reminders.sent column.
CREATE TABLE IF NOT EXISTS event_reminder_claims (
  registration_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  claimed_at TEXT NOT NULL,
  PRIMARY KEY (registration_id, kind)
);
CREATE TABLE IF NOT EXISTS event_reminder_runs (
  id TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  sent INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0
);
