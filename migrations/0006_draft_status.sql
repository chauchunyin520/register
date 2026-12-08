-- Allow 'draft' (編輯中) as an event status. New events default to draft
-- (not published on the public site) until an admin sets them to open.
-- SQLite cannot alter a CHECK constraint, so the events table is rebuilt.
-- The DROP fails with FOREIGN KEY constraint unless foreign keys are
-- switched off for the rebuild (registrations.event_id references
-- events.id), so run the WHOLE script in one go in the D1 Console — do
-- not run it one statement at a time, or the PRAGMA will not apply to
-- the DROP. Existing rows keep their current status. If a previous
-- attempt already failed, the leftover events_new table is dropped first.
PRAGMA foreign_keys=OFF;
DROP TABLE IF EXISTS events_new;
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
PRAGMA foreign_keys=ON;
