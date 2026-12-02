-- Registration form: add staff profile fields (migration 0003).
-- Run in the D1 Console, one statement at a time.
ALTER TABLE registrations ADD COLUMN staff_name TEXT;
ALTER TABLE registrations ADD COLUMN group_name TEXT;
ALTER TABLE registrations ADD COLUMN unit_code TEXT;
ALTER TABLE registrations ADD COLUMN grade TEXT;
