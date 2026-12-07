ALTER TABLE `link_enrichments` ADD `attempts` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `link_enrichments` ADD `retry_at` integer;