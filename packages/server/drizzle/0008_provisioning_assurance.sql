ALTER TABLE `orders` ADD `delivered_to_user_at` integer;
--> statement-breakpoint
ALTER TABLE `orders` ADD `next_retry_at` integer;
--> statement-breakpoint
CREATE INDEX `idx_orders_assurance` ON `orders` (`status`, `delivered_to_user_at`, `next_retry_at`);
--> statement-breakpoint
UPDATE `orders` SET `delivered_to_user_at` = COALESCE(`completed_at`, `updated_at`) WHERE `status` = 'completed' AND `delivered_to_user_at` IS NULL;
