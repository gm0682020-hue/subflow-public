ALTER TABLE `orders` ADD COLUMN `desired_username` text;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `telegram_admins` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`telegram_user_id` integer UNIQUE,
	`username` text UNIQUE,
	`display_name` text,
	`role` text DEFAULT 'admin' NOT NULL,
	`is_active` integer DEFAULT 1 NOT NULL,
	`added_by` text DEFAULT 'system' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_telegram_admins_username` ON `telegram_admins` (`username`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_telegram_admins_active` ON `telegram_admins` (`is_active`);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `system_logs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`level` text NOT NULL,
	`module` text NOT NULL,
	`message` text NOT NULL,
	`req_id` text,
	`user_id` integer,
	`order_id` integer,
	`provider_key` text,
	`meta_json` text DEFAULT '{}' NOT NULL,
	`created_at` integer NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_system_logs_created` ON `system_logs` (`created_at`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_system_logs_level_module` ON `system_logs` (`level`, `module`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_system_logs_user` ON `system_logs` (`user_id`);
