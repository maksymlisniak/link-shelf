CREATE TABLE `dead_letter_receipts` (
	`id` text PRIMARY KEY NOT NULL,
	`queue` text NOT NULL,
	`message_id` text NOT NULL,
	`task` text NOT NULL,
	`link_id` integer,
	`job_fingerprint` text,
	`received_at` integer DEFAULT (unixepoch()) NOT NULL,
	`reviewed_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `dead_letter_receipts_message_idx` ON `dead_letter_receipts` (`queue`,`message_id`);--> statement-breakpoint
CREATE INDEX `dead_letter_receipts_reviewed_idx` ON `dead_letter_receipts` (`reviewed_at`,`received_at`);