CREATE TABLE IF NOT EXISTS `bank_cards` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`label` text DEFAULT '' NOT NULL,
	`card_number` text NOT NULL,
	`card_holder` text NOT NULL,
	`daily_cap_toman` integer DEFAULT 0 NOT NULL,
	`is_active` integer DEFAULT 1 NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`last_assigned_at` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);--> statement-breakpoint
ALTER TABLE `orders` ADD COLUMN `card_id` integer REFERENCES `bank_cards`(`id`) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE `orders` ADD COLUMN `card_number_snapshot` text;--> statement-breakpoint
ALTER TABLE `orders` ADD COLUMN `card_holder_snapshot` text;--> statement-breakpoint
ALTER TABLE `receipts` ADD COLUMN `card_id` integer REFERENCES `bank_cards`(`id`) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE `receipts` ADD COLUMN `card_number_snapshot` text;--> statement-breakpoint
ALTER TABLE `receipts` ADD COLUMN `card_holder_snapshot` text;--> statement-breakpoint
ALTER TABLE `receipts` ADD COLUMN `approved_amount_toman` integer;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `health_snapshots` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`day_key` text NOT NULL,
	`overall_ok` integer NOT NULL,
	`subsystems_json` text NOT NULL,
	`checked_at` integer NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_health_snapshots_day` ON `health_snapshots` (`day_key`, `checked_at`);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `system_incidents` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`subsystem` text NOT NULL,
	`severity` text NOT NULL,
	`message` text NOT NULL,
	`resolved_at` integer,
	`created_at` integer NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_system_incidents_created` ON `system_incidents` (`created_at`);
