ALTER TABLE `users` ADD `bot_blocked_at` integer;
--> statement-breakpoint
ALTER TABLE `users` ADD `custom_commission_percent` real;
--> statement-breakpoint
ALTER TABLE `users` ADD `admin_notes` text;
--> statement-breakpoint
CREATE INDEX `idx_users_bot_blocked` ON `users` (`bot_blocked_at`);
--> statement-breakpoint
ALTER TABLE `product_variants` ADD `cost_price_toman` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `subscriptions` ADD `expiry_3d_notified_at` integer;
--> statement-breakpoint
ALTER TABLE `subscriptions` ADD `expiry_24h_notified_at` integer;
--> statement-breakpoint
ALTER TABLE `subscriptions` ADD `low_traffic_notified_at` integer;
--> statement-breakpoint
CREATE INDEX `idx_subscriptions_status_expires` ON `subscriptions` (`cached_status`, `cached_expires_at`);
--> statement-breakpoint
ALTER TABLE `promo_codes` ADD `starts_at` integer;
--> statement-breakpoint
ALTER TABLE `promo_codes` ADD `applies_to_flow` text DEFAULT 'all' NOT NULL;
--> statement-breakpoint
ALTER TABLE `promo_codes` ADD `first_order_only` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `promo_codes` ADD `restricted_user_id` integer REFERENCES `users`(`id`);
--> statement-breakpoint
ALTER TABLE `promo_redemptions` ADD `status` text DEFAULT 'redeemed' NOT NULL;
--> statement-breakpoint
ALTER TABLE `promo_redemptions` ADD `released_at` integer;
--> statement-breakpoint
ALTER TABLE `promo_redemptions` ADD `release_reason` text;
--> statement-breakpoint
CREATE INDEX `idx_promo_redemptions_promo_user_status` ON `promo_redemptions` (`promo_code_id`, `user_id`, `status`);
--> statement-breakpoint
ALTER TABLE `campaigns` ADD `last_sent_user_id` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `campaigns` ADD `paused_at` integer;
--> statement-breakpoint
ALTER TABLE `campaigns` ADD `cancelled_at` integer;
--> statement-breakpoint
ALTER TABLE `campaigns` ADD `error_summary` text;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `trg_users_prevent_self_referral`
BEFORE UPDATE OF `referred_by_user_id` ON `users`
WHEN NEW.`referred_by_user_id` = NEW.`id`
BEGIN
  SELECT RAISE(ABORT, 'Self-referral is forbidden');
END;
