-- updated_at for events (migration 0009).
-- Supports optimistic locking on PATCH: the admin page sends the
-- updated_at it loaded, and the PATCH is rejected with 409 when the row
-- changed in the meantime. Plain ALTER TABLE ADD COLUMN (same safe
-- pattern as the 0006 archive flag and the 0007 draft flag).
-- Existing rows get NULL; the lock only applies once a row has been
-- written after this migration runs. Until then the code skips the lock
-- and the updated_at write, and the old behaviour applies.
ALTER TABLE events ADD COLUMN updated_at TEXT;
