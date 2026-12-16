-- Reminders and push notifications are removed (DECISIONS.md #96): the notification
-- times, the push keys and subscriptions, and each metric's reminder.
DELETE FROM `settings` WHERE `key` = 'notifications' OR `key` LIKE 'push.%';--> statement-breakpoint
ALTER TABLE `metric_definitions` DROP COLUMN `reminder`;
