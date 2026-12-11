-- 067_tome_words.sql — the Library list without reading every tome's text.
--
-- The list shows each tome's word count. It used to read every tome's whole body and count the words on each visit.
-- These columns keep the counts on the row: words for a GM (secret paragraphs included), words_open for a player,
-- and words_at, the tome's version when they were counted. A tome counted at an older version (or never) is counted
-- again the next time the list is opened, so nothing needs filling in here.
--
-- Run ONCE on an install created before this change:
--   mysql -u <user> -p <database> < db/migrations/067_tome_words.sql
-- (deploy.sh and install.php run it for you when library_tomes has no words_at column.)
-- Fresh installs already get it from db/schema.sql.

ALTER TABLE library_tomes
  ADD COLUMN words INT UNSIGNED NULL AFTER body,
  ADD COLUMN words_open INT UNSIGNED NULL AFTER words,
  ADD COLUMN words_at INT UNSIGNED NULL AFTER words_open;
