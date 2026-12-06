ALTER TABLE `orders` ADD COLUMN `renewal_applied_at` integer;
--> statement-breakpoint
ALTER TABLE `orders` ADD COLUMN `renewal_checkpoint_json` text;
