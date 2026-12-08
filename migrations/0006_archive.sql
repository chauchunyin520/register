-- Archive flag for events (manual archiving in the admin event list).
-- Safe one-line migration: ALTER TABLE ADD COLUMN works in D1, no table
-- rebuild is needed (unlike changing a CHECK constraint). New events
-- default to unarchived (0). Run this in the D1 Console for event-db;
-- until then the admin code treats every event as unarchived and hides
-- the archive buttons.
ALTER TABLE events ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;
