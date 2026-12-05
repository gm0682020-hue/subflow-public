ALTER TABLE `receipts` ADD COLUMN `archive_status` text DEFAULT 'not_queued' NOT NULL;--> statement-breakpoint
ALTER TABLE `receipts` ADD COLUMN `archive_channel_id` text;--> statement-breakpoint
ALTER TABLE `receipts` ADD COLUMN `archive_message_id` integer;--> statement-breakpoint
ALTER TABLE `receipts` ADD COLUMN `archive_attempts` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `receipts` ADD COLUMN `archive_error` text;--> statement-breakpoint
ALTER TABLE `receipts` ADD COLUMN `archived_at` integer;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_receipts_archive_status` ON `receipts` (`archive_status`);
