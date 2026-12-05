ALTER TABLE `users` ADD `referred_by_user_id` integer REFERENCES `users`(`id`);
--> statement-breakpoint
ALTER TABLE `users` ADD `referral_code` text;
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_users_referral_code` ON `users` (`referral_code`);
--> statement-breakpoint
ALTER TABLE `free_trials` ADD `provider_key` text NOT NULL DEFAULT 'solidlayer';
--> statement-breakpoint
DROP INDEX IF EXISTS `idx_free_trials_one_active_per_user`;
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_free_trials_one_active_per_user_provider` ON `free_trials` (`user_id`, `provider_key`) WHERE `reset_at` IS NULL;
