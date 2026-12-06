ALTER TABLE `push_subscription` ADD `location_id` text NOT NULL DEFAULT '';--> statement-breakpoint
ALTER TABLE `push_subscription` ADD `near_sent_at` integer;--> statement-breakpoint
ALTER TABLE `push_subscription` ADD `called_sent_at` integer;--> statement-breakpoint
CREATE INDEX `push_location` ON `push_subscription` (`location_id`);