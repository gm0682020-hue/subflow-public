ALTER TABLE `users` ADD `instant_delivery_blocked` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `users` ADD `instant_trust_note` text;--> statement-breakpoint
ALTER TABLE `products` ADD `allow_instant_delivery` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `orders` ADD `is_provisional` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `receipts` ADD `image_sha256` text;--> statement-breakpoint
ALTER TABLE `receipts` ADD `instant_provisioned` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `receipts` ADD `provisional_wallet_credit_toman` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `receipts` ADD `enforcement_status` text DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE `receipts` ADD `enforcement_summary_json` text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_receipts_image_sha256` ON `receipts` (`image_sha256`);
