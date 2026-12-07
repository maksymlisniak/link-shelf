ALTER TABLE `links` ADD `scrape_attempts` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `links` ADD `scrape_retry_at` integer;