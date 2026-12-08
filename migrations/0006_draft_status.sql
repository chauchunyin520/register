-- Migration 0006 v2 — allow 'draft' (編輯中) as an event status.
-- REPLACES migrations/0006_draft_status.sql — do NOT run that file on D1.
--
-- Why a v2: the v1 script relies on PRAGMA foreign_keys=OFF to let
-- DROP TABLE events succeed while registrations.event_id references
-- events.id. That works in local SQLite, which is why v1 passed local
-- verification — but Cloudflare D1 silently ignores
-- PRAGMA foreign_keys=OFF (D1 enforces foreign keys always-on), so on
-- the live database the DROP fails with exactly the error Chau saw:
--   FOREIGN KEY constraint failed: SQLITE_CONSTRAINT_FOREIGNKEY
-- PRAGMA defer_foreign_keys=ON does not help either: the FK in
-- registrations is an immediate (non-deferrable) NO ACTION constraint,
-- so deferring has no effect on DROP TABLE. Verified locally 2026-12-08
-- against a copy of the live schema: v1 succeeds with FK OFF, fails
-- with FK always-on, and the defer variant also fails.
--
-- This version removes the blocker instead of trying to switch it off:
--   1. Rebuild registrations WITHOUT the FK (data copied over), so
--      nothing references events any more.
--   2. Rebuild events with 'draft' in the status CHECK.
--   3. Rebuild registrations again WITH the FK restored, and recreate
--      its two indexes.
-- No PRAGMA is needed, so it works whether the statements run as one
-- batch in the D1 Console or one at a time.
--
-- Before running, check reminded_at is all NULL (it should be — no
-- reminder email has ever been sent, Resend is not set up yet):
--   SELECT count(*) FROM registrations WHERE reminded_at IS NOT NULL;
-- If that returns 0, nothing is lost: this script does not copy
-- reminded_at (it cannot know whether migration 0004 has run yet), so
-- the rebuilt table starts with reminded_at NULL for every row — which
-- is also what migration 0004 gives a fresh column. If it returns > 0,
-- stop and tell Marlowe first.
-- After this script, migration 0004 is effectively done too
-- (reminded_at exists), and migration 0005 (admin_audit) is untouched.
--
-- Run the WHOLE script in one go in the D1 Console (event-db). D1 runs
-- a pasted script as one atomic batch: if any step fails, nothing
-- changes. A previous failed 0006 attempt leaves a stray events_new
-- table; the DROP TABLE IF EXISTS at the top clears it.
DROP TABLE IF EXISTS events_new;
DROP TABLE IF EXISTS registrations_tmp;
DROP TABLE IF EXISTS registrations_fk;

-- 1. registrations without the FK (same columns, same UNIQUE + CHECKs).
CREATE TABLE registrations_tmp (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  email TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed','waitlisted','cancelled','checked_in')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  checked_in_at TEXT,
  staff_name TEXT,
  group_name TEXT,
  unit_code TEXT,
  grade TEXT,
  reminded_at TEXT,
  UNIQUE (event_id, email)
);
INSERT INTO registrations_tmp (id, event_id, email, status, created_at, checked_in_at, staff_name, group_name, unit_code, grade)
  SELECT id, event_id, email, status, created_at, checked_in_at, staff_name, group_name, unit_code, grade FROM registrations;
DROP TABLE registrations;
ALTER TABLE registrations_tmp RENAME TO registrations;

-- 2. events with 'draft' allowed (default 'draft', hidden from public).
CREATE TABLE events_new (
  id          TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  description TEXT,
  starts_at   TEXT NOT NULL,
  location    TEXT,
  capacity    INTEGER NOT NULL CHECK (capacity > 0),
  closes_at   TEXT,
  status      TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('open','closed','cancelled','draft')),
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  poster_key  TEXT
);
INSERT INTO events_new (id, title, description, starts_at, location, capacity, closes_at, status, created_at, poster_key)
  SELECT id, title, description, starts_at, location, capacity, closes_at, status, created_at, poster_key FROM events;
DROP TABLE events;
ALTER TABLE events_new RENAME TO events;

-- 3. registrations again, with the FK to events restored.
CREATE TABLE registrations_fk (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id),
  email TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed','waitlisted','cancelled','checked_in')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  checked_in_at TEXT,
  staff_name TEXT,
  group_name TEXT,
  unit_code TEXT,
  grade TEXT,
  reminded_at TEXT,
  UNIQUE (event_id, email)
);
INSERT INTO registrations_fk (id, event_id, email, status, created_at, checked_in_at, staff_name, group_name, unit_code, grade, reminded_at)
  SELECT id, event_id, email, status, created_at, checked_in_at, staff_name, group_name, unit_code, grade, reminded_at FROM registrations;
DROP TABLE registrations;
ALTER TABLE registrations_fk RENAME TO registrations;
CREATE INDEX idx_reg_event_status ON registrations(event_id, status);
CREATE INDEX idx_reg_event_created ON registrations(event_id, created_at);

-- Verification: must return no rows (no broken FKs after the rebuild).
PRAGMA foreign_key_check;
