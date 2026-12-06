DROP INDEX IF EXISTS `idx_free_trials_one_active_per_user_provider`;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_free_trials_active_user_provider` ON `free_trials` (`user_id`, `provider_key`) WHERE `reset_at` IS NULL;
--> statement-breakpoint
ALTER TABLE `products` ADD `delivery_message_fa` text;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `user_messages` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` integer NOT NULL,
	`kind` text DEFAULT 'bot_reply' NOT NULL,
	`method` text DEFAULT 'sendMessage' NOT NULL,
	`text` text NOT NULL,
	`delivery_status` text DEFAULT 'sent' NOT NULL,
	`telegram_message_id` integer,
	`error_message` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_user_messages_user_created` ON `user_messages` (`user_id`, `created_at`, `id`);
