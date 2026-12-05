ALTER TABLE `admin_users` ADD `totp_secret_enc` text;--> statement-breakpoint
ALTER TABLE `admin_users` ADD `totp_enabled` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `admin_users` ADD `last_used_totp_step` integer;--> statement-breakpoint
ALTER TABLE `admin_users` ADD `recovery_codes_json` text;--> statement-breakpoint
ALTER TABLE `admin_users` ADD `failed_login_count` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `admin_users` ADD `locked_until` integer;--> statement-breakpoint

ALTER TABLE `admin_sessions` ADD `csrf_token` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `admin_sessions` ADD `last_activity_at` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `admin_sessions` ADD `revoked_at` integer;--> statement-breakpoint
UPDATE `admin_sessions` SET `last_activity_at` = `created_at` WHERE `last_activity_at` = 0;--> statement-breakpoint
UPDATE `admin_sessions` SET `csrf_token` = lower(hex(randomblob(32))) WHERE `csrf_token` = '';--> statement-breakpoint

CREATE TABLE IF NOT EXISTS `admin_login_attempts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`ip_address` text NOT NULL,
	`username` text NOT NULL,
	`attempted_at` integer NOT NULL,
	`succeeded` integer NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_admin_login_attempts_ip_time` ON `admin_login_attempts` (`ip_address`, `attempted_at`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_admin_login_attempts_user_time` ON `admin_login_attempts` (`username`, `attempted_at`);--> statement-breakpoint

ALTER TABLE `products` ADD `provider_key` text DEFAULT 'solidlayer' NOT NULL;--> statement-breakpoint
ALTER TABLE `products` ADD `pricing_mode` text DEFAULT 'fixed_variants' NOT NULL;--> statement-breakpoint
ALTER TABLE `products` ADD `min_days` integer DEFAULT 1 NOT NULL CHECK (`min_days` >= 1);--> statement-breakpoint
ALTER TABLE `products` ADD `max_days` integer DEFAULT 100 NOT NULL CHECK (`max_days` >= 1);--> statement-breakpoint
ALTER TABLE `products` ADD `days_step` integer DEFAULT 1 NOT NULL CHECK (`days_step` >= 1);--> statement-breakpoint
ALTER TABLE `products` ADD `min_gb` integer DEFAULT 1 NOT NULL CHECK (`min_gb` >= 1);--> statement-breakpoint
ALTER TABLE `products` ADD `max_gb` integer DEFAULT 1000 NOT NULL CHECK (`max_gb` >= 1);--> statement-breakpoint
ALTER TABLE `products` ADD `gb_step` integer DEFAULT 1 NOT NULL CHECK (`gb_step` >= 1);--> statement-breakpoint
ALTER TABLE `products` ADD `custom_base_price_toman` integer DEFAULT 0 NOT NULL CHECK (`custom_base_price_toman` >= 0);--> statement-breakpoint
ALTER TABLE `products` ADD `custom_price_per_day_toman` integer DEFAULT 0 NOT NULL CHECK (`custom_price_per_day_toman` >= 0);--> statement-breakpoint
ALTER TABLE `products` ADD `custom_price_per_gb_toman` integer DEFAULT 0 NOT NULL CHECK (`custom_price_per_gb_toman` >= 0);--> statement-breakpoint
ALTER TABLE `products` ADD `provider_config_json` text DEFAULT '{}' NOT NULL;--> statement-breakpoint

CREATE TRIGGER IF NOT EXISTS `trg_products_bounds_insert` BEFORE INSERT ON `products`
BEGIN
	SELECT CASE
		WHEN NEW.`max_days` < NEW.`min_days` THEN RAISE(ABORT, 'products.max_days must be >= min_days')
		WHEN NEW.`max_gb` < NEW.`min_gb` THEN RAISE(ABORT, 'products.max_gb must be >= min_gb')
	END;
END;--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `trg_products_bounds_update` BEFORE UPDATE ON `products`
BEGIN
	SELECT CASE
		WHEN NEW.`max_days` < NEW.`min_days` THEN RAISE(ABORT, 'products.max_days must be >= min_days')
		WHEN NEW.`max_gb` < NEW.`min_gb` THEN RAISE(ABORT, 'products.max_gb must be >= min_gb')
	END;
END;--> statement-breakpoint

ALTER TABLE `orders` ADD `provider_key` text DEFAULT 'solidlayer' NOT NULL;--> statement-breakpoint
ALTER TABLE `orders` ADD `product_id` integer REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action;--> statement-breakpoint
ALTER TABLE `orders` ADD `requested_days` integer;--> statement-breakpoint
ALTER TABLE `orders` ADD `requested_gb` integer;--> statement-breakpoint
ALTER TABLE `orders` ADD `renewal_warning_acknowledged` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE `orders` SET `status` = 'paid_provisioning_failed' WHERE `status` = 'provision_failed';--> statement-breakpoint

ALTER TABLE `subscriptions` ADD `provider_key` text DEFAULT 'solidlayer' NOT NULL;--> statement-breakpoint
ALTER TABLE `subscriptions` ADD `product_id` integer REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action;--> statement-breakpoint
ALTER TABLE `subscriptions` ADD `superseded_by_subscription_id` integer;--> statement-breakpoint
DROP INDEX IF EXISTS `subscriptions_upstream_id_unique`;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `idx_subscriptions_provider_upstream` ON `subscriptions` (`provider_key`, `upstream_id`);--> statement-breakpoint

ALTER TABLE `audit_logs` ADD `ip_address` text;--> statement-breakpoint
ALTER TABLE `audit_logs` ADD `user_agent` text;--> statement-breakpoint
ALTER TABLE `audit_logs` ADD `before_json` text;--> statement-breakpoint
ALTER TABLE `audit_logs` ADD `after_json` text;--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `trg_audit_logs_no_update` BEFORE UPDATE ON `audit_logs`
BEGIN
	SELECT RAISE(ABORT, 'audit_logs is immutable');
END;--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `trg_audit_logs_no_delete` BEFORE DELETE ON `audit_logs`
BEGIN
	SELECT RAISE(ABORT, 'audit_logs is immutable');
END;--> statement-breakpoint

CREATE TABLE IF NOT EXISTS `processed_telegram_updates` (
	`update_id` integer PRIMARY KEY NOT NULL,
	`processed_at` integer NOT NULL
);
