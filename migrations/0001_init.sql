-- Event registration system — D1 schema (v1)
-- Free events, registration by email only, QR check-in.

CREATE TABLE IF NOT EXISTS events (
  id          TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  description TEXT,
  starts_at   TEXT NOT NULL,          -- ISO 8601, e.g. 2026-12-20T19:00:00+08:00
  location    TEXT,
  capacity    INTEGER NOT NULL CHECK (capacity > 0),
  closes_at   TEXT,                   -- registration deadline, ISO 8601; NULL = until start
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed','cancelled')),
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS registrations (
  id          TEXT PRIMARY KEY,       -- UUID, also embedded in the QR code
  event_id    TEXT NOT NULL REFERENCES events(id),
  email       TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'confirmed'
              CHECK (status IN ('confirmed','waitlisted','cancelled','checked_in')),
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  checked_in_at TEXT,
  UNIQUE (event_id, email)            -- one registration per email per event
);

CREATE INDEX IF NOT EXISTS idx_reg_event_status ON registrations(event_id, status);
CREATE INDEX IF NOT EXISTS idx_reg_event_created ON registrations(event_id, created_at);

-- Seed example (delete before real use)
INSERT OR IGNORE INTO events (id, title, description, starts_at, location, capacity)
VALUES ('demo-event', '示範活動', '這是骨架內置的示範活動，可在 D1 刪除。',
        '2026-12-20T19:00:00+08:00', '香港', 100);
