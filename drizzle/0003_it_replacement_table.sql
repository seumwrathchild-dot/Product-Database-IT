CREATE TABLE `Replacement Imports` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`owner_id` text NOT NULL,
	`saved_at` text,
	`file_count` integer,
	`row_count` integer
);
--> statement-breakpoint
CREATE INDEX `replacement_import_owner` ON `Replacement Imports` (`owner_id`,`id`);--> statement-breakpoint
CREATE TABLE `Replacement Table` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`import_id` integer NOT NULL,
	`source_path` text NOT NULL,
	`source_name` text GENERATED ALWAYS AS (lower(substr(source_path,
    length(rtrim(source_path, replace(source_path, '/', ''))) + 1))) VIRTUAL,
	`source_hash` text NOT NULL,
	`source_row` integer NOT NULL,
	`service_center` text,
	`sr_no` text,
	`product` text,
	`model` text,
	`barcode` text,
	`warranty_status` text,
	`product_grade` text,
	`grade_fault` text,
	`order_no` text,
	`sales_date` text,
	`product_receive_date` text,
	`problems` text,
	`remarks` text,
	`service_expert` text,
	`service_status` text,
	`production_date` text,
	`approval_status` text,
	`approval_date` text,
	`action_date` text,
	`price` text,
	`days_after_activation` text,
	`item_name` text,
	`new_imei` text,
	`replacement_type` text,
	FOREIGN KEY (`import_id`) REFERENCES `Replacement Imports`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `replacement_import_source_row` ON `Replacement Table` (`import_id`,`source_hash`,`source_path`,`source_row`);--> statement-breakpoint
CREATE INDEX `replacement_import_row` ON `Replacement Table` (`import_id`,`id`);--> statement-breakpoint
CREATE INDEX `replacement_workbook_match` ON `Replacement Table` (`source_name`,`sr_no`,`barcode`);