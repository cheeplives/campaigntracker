-- 065_tag_defaults.sql — an event tag can be picked by default on new events
-- (tags.is_default), set by a GM on the Events tab's Manage tags screen. An
-- event's own tags are still chosen in its form; this only decides which tags
-- a new event starts with.
--
-- Run ONCE on an install created before this change:
--   mysql -u <user> -p <database> < db/migrations/065_tag_defaults.sql
-- (install.php runs it for you when tags has no is_default column.)
-- Fresh installs already get it from db/schema.sql.

ALTER TABLE tags
  ADD COLUMN is_default TINYINT(1) NOT NULL DEFAULT 0 AFTER color;
