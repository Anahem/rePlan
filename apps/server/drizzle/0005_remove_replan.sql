-- Replan is removed (DECISIONS.md #94). Revisions and day plans that Replan wrote stay as
-- ordinary edits and plans; its events go with its tables. openDb runs migrations with
-- foreign keys off and checks them afterwards.
UPDATE `block_revisions` SET `reason` = 'edit' WHERE `reason` = 'replan';--> statement-breakpoint
DELETE FROM `events` WHERE `type` LIKE 'replan.%' OR `type` = 'proposal.decided';--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_block_revisions` (
	`id` text PRIMARY KEY NOT NULL,
	`block_id` text NOT NULL,
	`version` integer NOT NULL,
	`effective_from` text NOT NULL,
	`reason` text NOT NULL,
	`definition` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`block_id`) REFERENCES `blocks`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_block_revisions`("id", "block_id", "version", "effective_from", "reason", "definition", "created_at") SELECT "id", "block_id", "version", "effective_from", "reason", "definition", "created_at" FROM `block_revisions`;--> statement-breakpoint
DROP TABLE `block_revisions`;--> statement-breakpoint
ALTER TABLE `__new_block_revisions` RENAME TO `block_revisions`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `block_revisions_block_version_idx` ON `block_revisions` (`block_id`,`version`);--> statement-breakpoint
CREATE TABLE `__new_day_plans` (
	`id` text PRIMARY KEY NOT NULL,
	`block_id` text NOT NULL,
	`date` text NOT NULL,
	`revision_id` text NOT NULL,
	`plan` text NOT NULL,
	`superseded_by_id` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`block_id`) REFERENCES `blocks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`revision_id`) REFERENCES `block_revisions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`superseded_by_id`) REFERENCES `day_plans`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_day_plans`("id", "block_id", "date", "revision_id", "plan", "superseded_by_id", "created_at") SELECT "id", "block_id", "date", "revision_id", "plan", "superseded_by_id", "created_at" FROM `day_plans`;--> statement-breakpoint
DROP TABLE `day_plans`;--> statement-breakpoint
ALTER TABLE `__new_day_plans` RENAME TO `day_plans`;--> statement-breakpoint
CREATE INDEX `day_plans_block_date_idx` ON `day_plans` (`block_id`,`date`);--> statement-breakpoint
ALTER TABLE `blocks` DROP COLUMN `lock_through`;--> statement-breakpoint
DROP TABLE `replan_proposals`;--> statement-breakpoint
DROP TABLE `replan_requests`;
