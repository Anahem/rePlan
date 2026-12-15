-- Workout and diet are removed (DECISIONS.md #95). This deletes every row that belongs to
-- them, the seeded exercises and diet staples included. Skincare, metrics and
-- auth are untouched. Take a copy of the database before deploying this.
CREATE TEMP TABLE `gone_blocks` AS SELECT `id` FROM `blocks` WHERE `kind` IN ('workout', 'diet');--> statement-breakpoint
CREATE TEMP TABLE `gone_items` AS SELECT `id` FROM `library_items` WHERE `kind` IN ('exercise', 'staple');--> statement-breakpoint
CREATE TEMP TABLE `gone_logs` AS SELECT `id` FROM `slot_logs` WHERE `block_id` IN (SELECT `id` FROM `gone_blocks`);--> statement-breakpoint
CREATE TEMP TABLE `gone_posts` AS SELECT `id` FROM `journal_posts` WHERE `block_id` IN (SELECT `id` FROM `gone_blocks`);--> statement-breakpoint
CREATE TEMP TABLE `gone_photos` AS SELECT `id` FROM `photos` WHERE `post_id` IN (SELECT `id` FROM `gone_posts`);--> statement-breakpoint
CREATE TEMP TABLE `gone_other` AS
  SELECT `id` FROM `block_revisions` WHERE `block_id` IN (SELECT `id` FROM `gone_blocks`)
  UNION SELECT `id` FROM `block_pauses` WHERE `block_id` IN (SELECT `id` FROM `gone_blocks`)
  UNION SELECT `id` FROM `swap_prompts` WHERE `block_id` IN (SELECT `id` FROM `gone_blocks`)
    OR `item_id` IN (SELECT `id` FROM `gone_items`);--> statement-breakpoint
DELETE FROM `events` WHERE `entity_id` IN (
  SELECT `id` FROM `gone_blocks` UNION SELECT `id` FROM `gone_items` UNION SELECT `id` FROM `gone_logs`
  UNION SELECT `id` FROM `gone_posts` UNION SELECT `id` FROM `gone_photos` UNION SELECT `id` FROM `gone_other`
) OR json_extract(`payload`, '$.block_id') IN (SELECT `id` FROM `gone_blocks`);--> statement-breakpoint
DELETE FROM `photos` WHERE `id` IN (SELECT `id` FROM `gone_photos`);--> statement-breakpoint
DELETE FROM `journal_posts` WHERE `id` IN (SELECT `id` FROM `gone_posts`);--> statement-breakpoint
DELETE FROM `slot_logs` WHERE `id` IN (SELECT `id` FROM `gone_logs`);--> statement-breakpoint
DELETE FROM `swap_prompts` WHERE `id` IN (SELECT `id` FROM `gone_other`);--> statement-breakpoint
DELETE FROM `day_plans` WHERE `block_id` IN (SELECT `id` FROM `gone_blocks`);--> statement-breakpoint
DELETE FROM `block_pauses` WHERE `block_id` IN (SELECT `id` FROM `gone_blocks`);--> statement-breakpoint
DELETE FROM `block_revisions` WHERE `block_id` IN (SELECT `id` FROM `gone_blocks`);--> statement-breakpoint
UPDATE `blocks` SET `queued_after_block_id` = NULL WHERE `queued_after_block_id` IN (SELECT `id` FROM `gone_blocks`);--> statement-breakpoint
UPDATE `blocks` SET `origin_block_id` = NULL WHERE `origin_block_id` IN (SELECT `id` FROM `gone_blocks`);--> statement-breakpoint
DELETE FROM `blocks` WHERE `id` IN (SELECT `id` FROM `gone_blocks`);--> statement-breakpoint
UPDATE `library_items` SET `merged_into_id` = NULL WHERE `merged_into_id` IN (SELECT `id` FROM `gone_items`);--> statement-breakpoint
DELETE FROM `library_items` WHERE `id` IN (SELECT `id` FROM `gone_items`);--> statement-breakpoint
DELETE FROM `imports` WHERE `kind` = 'block' AND json_valid(`raw`) AND json_extract(`raw`, '$.kind') IN ('workout', 'diet');--> statement-breakpoint
-- Logs keep only their notes; settings lose the workout and diet keys.
UPDATE `slot_logs` SET `payload` = json_remove(`payload`, '$.sets', '$.set_count', '$.text');--> statement-breakpoint
UPDATE `settings` SET `value` = json_remove(`value`, '$.workout', '$.diet') WHERE `key` = 'swap_prompts';--> statement-breakpoint
UPDATE `settings` SET `value` = json_remove(`value`, '$.workout', '$.meals') WHERE `key` = 'notifications';--> statement-breakpoint
UPDATE `library_items` SET `source` = 'user' WHERE `source` = 'seed';--> statement-breakpoint
DROP TABLE `gone_blocks`;--> statement-breakpoint
DROP TABLE `gone_items`;--> statement-breakpoint
DROP TABLE `gone_logs`;--> statement-breakpoint
DROP TABLE `gone_posts`;--> statement-breakpoint
DROP TABLE `gone_photos`;--> statement-breakpoint
DROP TABLE `gone_other`;--> statement-breakpoint
ALTER TABLE `slot_logs` DROP COLUMN `detail_level`;--> statement-breakpoint
ALTER TABLE `slot_logs` DROP COLUMN `value_source`;--> statement-breakpoint
ALTER TABLE `slot_logs` DROP COLUMN `ai_estimate`;