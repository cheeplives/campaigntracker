-- 064_event_colour.sql — an event can have a colour of its own and a look on the
-- calendar. color: '#rrggbb', or NULL to take the colour of the event's first tag
-- as before. display: 'dot' (a coloured dot before the title, as before) or 'fill'
-- (the event's line is tinted in its colour, to stand out among the others).
--
-- Run ONCE on an install created before this change:
--   mysql -u <user> -p <database> < db/migrations/064_event_colour.sql
-- (install.php runs it for you when events has no color column.)
-- Fresh installs already get it from db/schema.sql.

ALTER TABLE events
  ADD COLUMN color VARCHAR(16) NULL AFTER is_secret,
  ADD COLUMN display VARCHAR(8) NOT NULL DEFAULT 'dot' AFTER color;
