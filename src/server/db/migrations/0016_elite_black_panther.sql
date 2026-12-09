ALTER TABLE `link_enrichments` ADD `recovery_next_at` integer;--> statement-breakpoint
ALTER TABLE `link_enrichments` ADD `recovery_attempts` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `link_scrapes` ADD `recovery_next_at` integer;--> statement-breakpoint
ALTER TABLE `link_scrapes` ADD `recovery_attempts` integer DEFAULT 0 NOT NULL;
