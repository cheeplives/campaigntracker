-- 063_event_rich_text.sql — an event's Details (events.body) can hold rich text from
-- the word-processor editor, the same as a day's notes: HTML cleaned to a strict
-- allow-list by api/richtext.php. body_format says which events are rich ('html');
-- existing events stay 'plain' and show as before. MEDIUMTEXT because markup makes
-- the text longer.
--
-- Run ONCE on an install created before this change:
--   mysql -u <user> -p <database> < db/migrations/063_event_rich_text.sql
-- (install.php runs it for you when events has no body_format column.)
-- Fresh installs already get it from db/schema.sql.

ALTER TABLE events
  MODIFY body MEDIUMTEXT NULL,
  ADD COLUMN body_format VARCHAR(8) NOT NULL DEFAULT 'plain' AFTER body;
