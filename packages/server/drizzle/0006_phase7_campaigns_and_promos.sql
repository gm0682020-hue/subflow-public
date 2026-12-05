CREATE TABLE `promo_codes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`code` text NOT NULL,
	`discount_type` text NOT NULL,
	`discount_value` integer NOT NULL,
	`max_discount_toman` integer DEFAULT 0 NOT NULL,
	`min_order_toman` integer DEFAULT 0 NOT NULL,
	`max_total_uses` integer DEFAULT 0 NOT NULL,
	`used_count` integer DEFAULT 0 NOT NULL,
	`max_uses_per_user` integer DEFAULT 1 NOT NULL,
	`applies_to_product_id` integer,
	`expires_at` integer,
	`is_active` integer DEFAULT 1 NOT NULL,
	`created_by_admin_id` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_promo_codes_code` ON `promo_codes` (`code`);
--> statement-breakpoint
CREATE TABLE `promo_redemptions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`promo_code_id` integer NOT NULL REFERENCES `promo_codes`(`id`) ON DELETE CASCADE,
	`user_id` integer NOT NULL REFERENCES `users`(`id`),
	`order_id` integer REFERENCES `orders`(`id`),
	`discount_toman` integer NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_promo_redemptions_order` ON `promo_redemptions` (`order_id`);
--> statement-breakpoint
CREATE INDEX `idx_promo_redemptions_promo_user` ON `promo_redemptions` (`promo_code_id`, `user_id`);
--> statement-breakpoint
ALTER TABLE `orders` ADD `promo_code_id` integer;
--> statement-breakpoint
ALTER TABLE `orders` ADD `discount_toman` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
CREATE TABLE `campaigns` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`title` text NOT NULL,
	`message_text` text NOT NULL,
	`audience` text DEFAULT 'all' NOT NULL,
	`cta_label` text,
	`cta_type` text DEFAULT 'none' NOT NULL,
	`cta_url` text,
	`status` text DEFAULT 'sending' NOT NULL,
	`total_targets` integer DEFAULT 0 NOT NULL,
	`sent_count` integer DEFAULT 0 NOT NULL,
	`failed_count` integer DEFAULT 0 NOT NULL,
	`created_by_admin_id` integer,
	`created_at` integer NOT NULL,
	`completed_at` integer
);
--> statement-breakpoint
CREATE INDEX `idx_campaigns_created` ON `campaigns` (`created_at`);
