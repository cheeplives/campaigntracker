-- 066_session_follow_on.sql — starting the next session from the last one: a session can end on a cliffhanger, and a
-- session can be a flashback.
--
-- play_sessions.cliffhanger: what was left hanging when the session ended mid-scene, a line the GM writes. The next
-- session's notes start with it, and its page shows it under Previously. NULL when it ended cleanly.
-- play_sessions.flashback: 1 for a flashback, a moment pinned to one shift before the campaign clock. It starts and
-- ends on that shift, the clock never moves for it, and the session after it carries on from the last session that
-- was not a flashback.
--
-- Run ONCE on an install created before this change:
--   mysql -u <user> -p <database> < db/migrations/066_session_follow_on.sql
-- (deploy.sh and install.php run it for you when play_sessions has no flashback column.)
-- Fresh installs already get it from db/schema.sql.

ALTER TABLE play_sessions
  ADD COLUMN cliffhanger VARCHAR(500) NULL AFTER undated,
  ADD COLUMN flashback TINYINT(1) NOT NULL DEFAULT 0 AFTER cliffhanger;
