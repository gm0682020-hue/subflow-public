CREATE TABLE IF NOT EXISTS `provider_instances` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`instance_key` text NOT NULL,
	`adapter_type` text NOT NULL,
	`display_name` text NOT NULL,
	`base_url` text NOT NULL,
	`credentials_enc` text NOT NULL,
	`config_json` text DEFAULT '{}' NOT NULL,
	`is_enabled` integer DEFAULT 1 NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `idx_provider_instances_key` ON `provider_instances` (`instance_key`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_provider_instances_enabled` ON `provider_instances` (`is_enabled`, `sort_order`);
--> statement-breakpoint
ALTER TABLE `promo_codes` ADD COLUMN `restricted_user_ids_json` text;
--> statement-breakpoint
ALTER TABLE `promo_codes` ADD COLUMN `required_referrer_user_id` integer REFERENCES `users`(`id`);
--> statement-breakpoint
ALTER TABLE `promo_codes` ADD COLUMN `note` text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_orders_created` ON `orders` (`created_at`, `id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_wallet_tx_created` ON `wallet_transactions` (`created_at`, `id`);
