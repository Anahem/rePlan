-- The "ending soon" banner and its setting are removed (DECISIONS.md #98, Puneet 2026-12-16).
DELETE FROM `settings` WHERE `key` = 'block_end_reminder_days';
