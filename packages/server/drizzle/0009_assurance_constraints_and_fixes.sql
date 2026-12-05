ALTER TABLE `orders` ADD `delivery_claimed_at` integer;
--> statement-breakpoint
UPDATE `orders` SET `status` = 'rejected', `last_error` = 'historical_trial_closed' WHERE `order_type` = 'trial' AND `status` IN ('paid_provisioning', 'paid_provisioning_failed');
--> statement-breakpoint
DELETE FROM `subscriptions` WHERE `order_id` IS NOT NULL AND `id` NOT IN (SELECT MIN(`id`) FROM `subscriptions` WHERE `order_id` IS NOT NULL GROUP BY `order_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_subscriptions_order_unique` ON `subscriptions` (`order_id`) WHERE `order_id` IS NOT NULL;
--> statement-breakpoint
CREATE INDEX `idx_orders_type_status` ON `orders` (`order_type`, `status`);
