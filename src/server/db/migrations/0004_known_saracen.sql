ALTER TABLE `links` ADD `scrape_status` text DEFAULT 'not_requested' NOT NULL;--> statement-breakpoint
ALTER TABLE `links` ADD `scrape_key` text;