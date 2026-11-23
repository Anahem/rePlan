CREATE TABLE `block_pauses` (
	`id` text PRIMARY KEY NOT NULL,
	`block_id` text NOT NULL,
	`start_date` text NOT NULL,
	`end_date` text,
	`reason` text,
	`extend_end` integer DEFAULT false NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`block_id`) REFERENCES `blocks`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `block_pauses_block_idx` ON `block_pauses` (`block_id`);--> statement-breakpoint
CREATE TABLE `block_revisions` (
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
CREATE UNIQUE INDEX `block_revisions_block_version_idx` ON `block_revisions` (`block_id`,`version`);--> statement-breakpoint
CREATE TABLE `blocks` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`purpose_tag` text,
	`status` text NOT NULL,
	`start_date` text,
	`end_date` text,
	`queued_after_block_id` text,
	`origin_block_id` text,
	`lock_through` text,
	`created_at` text NOT NULL,
	`activated_at` text,
	`archived_at` text,
	FOREIGN KEY (`queued_after_block_id`) REFERENCES `blocks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`origin_block_id`) REFERENCES `blocks`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `blocks_kind_status_idx` ON `blocks` (`kind`,`status`);--> statement-breakpoint
CREATE TABLE `day_plans` (
	`id` text PRIMARY KEY NOT NULL,
	`block_id` text NOT NULL,
	`date` text NOT NULL,
	`revision_id` text NOT NULL,
	`plan` text NOT NULL,
	`source` text NOT NULL,
	`replan_proposal_id` text,
	`superseded_by_id` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`block_id`) REFERENCES `blocks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`revision_id`) REFERENCES `block_revisions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`replan_proposal_id`) REFERENCES `replan_proposals`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`superseded_by_id`) REFERENCES `day_plans`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `day_plans_block_date_idx` ON `day_plans` (`block_id`,`date`);--> statement-breakpoint
CREATE TABLE `imports` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`raw` text NOT NULL,
	`preview` text,
	`mapping` text,
	`status` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `journal_posts` (
	`id` text PRIMARY KEY NOT NULL,
	`block_id` text NOT NULL,
	`date` text NOT NULL,
	`text` text,
	`created_at` text NOT NULL,
	`tz` text NOT NULL,
	FOREIGN KEY (`block_id`) REFERENCES `blocks`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `journal_posts_block_date_idx` ON `journal_posts` (`block_id`,`date`);--> statement-breakpoint
CREATE TABLE `library_items` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`aliases` text DEFAULT '[]' NOT NULL,
	`tags` text DEFAULT '[]' NOT NULL,
	`source` text NOT NULL,
	`archived_at` text,
	`merged_into_id` text,
	`data` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`merged_into_id`) REFERENCES `library_items`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `library_items_kind_idx` ON `library_items` (`kind`,`archived_at`);--> statement-breakpoint
CREATE TABLE `metric_definitions` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`unit` text,
	`value_kind` text NOT NULL,
	`scale_min` real,
	`scale_max` real,
	`reminder` text,
	`archived_at` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `metric_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`metric_id` text NOT NULL,
	`value_num` real,
	`value_text` text,
	`note` text,
	`logged_at` text NOT NULL,
	`tz` text NOT NULL,
	`value_source` text DEFAULT 'manual' NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`supersedes_id` text,
	`deleted` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`metric_id`) REFERENCES `metric_definitions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`supersedes_id`) REFERENCES `metric_entries`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `metric_entries_metric_idx` ON `metric_entries` (`metric_id`,`logged_at`);--> statement-breakpoint
CREATE TABLE `photos` (
	`id` text PRIMARY KEY NOT NULL,
	`post_id` text NOT NULL,
	`path` text NOT NULL,
	`thumb_path` text,
	`width` integer,
	`height` integer,
	`bytes` integer,
	`taken_at` text,
	`lat_rounded` real,
	`lng_rounded` real,
	`meta` text,
	`upload_status` text DEFAULT 'pending' NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`post_id`) REFERENCES `journal_posts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `photos_post_idx` ON `photos` (`post_id`);--> statement-breakpoint
CREATE TABLE `replan_proposals` (
	`id` text PRIMARY KEY NOT NULL,
	`request_id` text NOT NULL,
	`block_id` text NOT NULL,
	`summary` text,
	`changes` text NOT NULL,
	`ai_raw` text,
	`validation_errors` text DEFAULT '[]' NOT NULL,
	`status` text NOT NULL,
	`decision` text,
	`decided_at` text,
	FOREIGN KEY (`request_id`) REFERENCES `replan_requests`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`block_id`) REFERENCES `blocks`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `replan_proposals_request_idx` ON `replan_proposals` (`request_id`);--> statement-breakpoint
CREATE TABLE `replan_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`sent_at` text NOT NULL,
	`status` text NOT NULL,
	`lock_through` text NOT NULL,
	`request_payload` text,
	`model` text,
	`input_tokens` integer,
	`output_tokens` integer,
	`cost_gbp` real,
	`error` text
);
--> statement-breakpoint
CREATE INDEX `replan_requests_sent_idx` ON `replan_requests` (`sent_at`);--> statement-breakpoint
CREATE TABLE `slot_logs` (
	`id` text PRIMARY KEY NOT NULL,
	`block_id` text NOT NULL,
	`date` text NOT NULL,
	`session_key` text NOT NULL,
	`slot_key` text,
	`extra_session_name` text,
	`planned_item_id` text,
	`actual_item_id` text,
	`status` text NOT NULL,
	`detail_level` text DEFAULT 'full' NOT NULL,
	`payload` text NOT NULL,
	`value_source` text DEFAULT 'manual' NOT NULL,
	`ai_estimate` text,
	`logged_at` text NOT NULL,
	`tz` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`supersedes_id` text,
	`deleted` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`block_id`) REFERENCES `blocks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`planned_item_id`) REFERENCES `library_items`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actual_item_id`) REFERENCES `library_items`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`supersedes_id`) REFERENCES `slot_logs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `slot_logs_block_date_idx` ON `slot_logs` (`block_id`,`date`);--> statement-breakpoint
CREATE INDEX `slot_logs_actual_item_idx` ON `slot_logs` (`actual_item_id`,`logged_at`);--> statement-breakpoint
CREATE INDEX `slot_logs_supersedes_idx` ON `slot_logs` (`supersedes_id`);--> statement-breakpoint
CREATE TABLE `swap_prompts` (
	`id` text PRIMARY KEY NOT NULL,
	`block_id` text NOT NULL,
	`session_key` text NOT NULL,
	`slot_key` text NOT NULL,
	`item_id` text NOT NULL,
	`trigger` text NOT NULL,
	`count` integer NOT NULL,
	`response` text,
	`responded_at` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`block_id`) REFERENCES `blocks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`item_id`) REFERENCES `library_items`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `swap_prompts_slot_idx` ON `swap_prompts` (`block_id`,`session_key`,`slot_key`);