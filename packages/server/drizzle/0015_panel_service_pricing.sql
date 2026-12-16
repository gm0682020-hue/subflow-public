ALTER TABLE `products` ADD `use_panel_pricing` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `products` ADD `cost_mode` text DEFAULT 'inherit_panel' NOT NULL;--> statement-breakpoint
ALTER TABLE `products` ADD `cost_price_per_gb_toman` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `products` ADD `cost_price_toman` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `product_variants` ADD `inherit_price` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `product_variants` ADD `inherit_cost` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
UPDATE `product_variants` SET `inherit_cost` = 0 WHERE `cost_price_toman` > 0;--> statement-breakpoint
ALTER TABLE `orders` ADD `cost_toman_snapshot` integer;
