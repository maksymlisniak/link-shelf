CREATE TABLE `links` (
	`id` integer PRIMARY KEY NOT NULL,
	`url` text NOT NULL,
	`title` text NOT NULL,
	`host` text NOT NULL,
	`description` text,
	`image` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL
);
