CREATE TABLE `ai_user_daily_usage` (
	`day` text NOT NULL,
	`user_id` text NOT NULL,
	`requests` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ai_user_daily_usage_day_user_idx` ON `ai_user_daily_usage` (`day`,`user_id`);--> statement-breakpoint
CREATE TRIGGER `ai_usage_insert_total` AFTER INSERT ON `ai_user_daily_usage` BEGIN
  INSERT INTO `ai_daily_usage` (`day`, `requests`) VALUES (NEW.`day`, NEW.`requests`)
  ON CONFLICT (`day`) DO UPDATE SET `requests` = `requests` + NEW.`requests`;
END;
--> statement-breakpoint
CREATE TRIGGER `ai_usage_update_total` AFTER UPDATE OF `requests` ON `ai_user_daily_usage` BEGIN
  INSERT INTO `ai_daily_usage` (`day`, `requests`) VALUES (NEW.`day`, NEW.`requests` - OLD.`requests`)
  ON CONFLICT (`day`) DO UPDATE SET `requests` = `requests` + NEW.`requests` - OLD.`requests`;
END;
