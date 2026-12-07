CREATE TABLE `scrape_cleanup` (
	`key` text PRIMARY KEY NOT NULL,
	`not_before` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `links` ADD `scrape_lease` text;--> statement-breakpoint
ALTER TABLE `links` ADD `scrape_lease_until` integer;--> statement-breakpoint
ALTER TABLE `links` ADD `scrape_content_key` text;