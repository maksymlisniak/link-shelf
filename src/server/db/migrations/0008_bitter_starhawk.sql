CREATE TABLE `link_scrapes` (
	`link_id` integer PRIMARY KEY NOT NULL,
	`scrape_status` text DEFAULT 'not_requested' NOT NULL,
	`scrape_key` text,
	`scrape_attempts` integer DEFAULT 0 NOT NULL,
	`scrape_retry_at` integer,
	`scrape_lease` text,
	`scrape_lease_until` integer,
	`scrape_content_key` text,
	`scraped_at` integer,
	FOREIGN KEY (`link_id`) REFERENCES `links`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `link_scrapes` (`link_id`, `scrape_status`, `scrape_key`, `scrape_attempts`, `scrape_retry_at`, `scrape_lease`, `scrape_lease_until`, `scrape_content_key`, `scraped_at`)
SELECT `id`, `scrape_status`, `scrape_key`, `scrape_attempts`, `scrape_retry_at`, `scrape_lease`, `scrape_lease_until`, `scrape_content_key`, `scraped_at` FROM `links`;--> statement-breakpoint
ALTER TABLE `links` DROP COLUMN `scrape_status`;--> statement-breakpoint
ALTER TABLE `links` DROP COLUMN `scrape_key`;--> statement-breakpoint
ALTER TABLE `links` DROP COLUMN `scrape_attempts`;--> statement-breakpoint
ALTER TABLE `links` DROP COLUMN `scrape_retry_at`;--> statement-breakpoint
ALTER TABLE `links` DROP COLUMN `scrape_lease`;--> statement-breakpoint
ALTER TABLE `links` DROP COLUMN `scrape_lease_until`;--> statement-breakpoint
ALTER TABLE `links` DROP COLUMN `scrape_content_key`;--> statement-breakpoint
ALTER TABLE `links` DROP COLUMN `scraped_at`;