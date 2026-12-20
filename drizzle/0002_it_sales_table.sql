CREATE TABLE `Sales Imports` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`owner_id` text NOT NULL,
	`saved_at` text,
	`file_count` integer,
	`row_count` integer
);
--> statement-breakpoint
CREATE INDEX `sales_import_owner` ON `Sales Imports` (`owner_id`,`id`);--> statement-breakpoint
CREATE TABLE `Sales Table` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`import_id` integer NOT NULL,
	`source_path` text NOT NULL,
	`source_name` text GENERATED ALWAYS AS (lower(substr(source_path,
    length(rtrim(source_path, replace(source_path, '/', ''))) + 1))) VIRTUAL,
	`source_hash` text NOT NULL,
	`source_row` integer NOT NULL,
	`serial_no` text,
	`product` text,
	`model` text,
	`sale_date` text,
	`customer_name` text,
	`customer_mobile` text,
	`distributor_code` text,
	`distributor_name` text,
	FOREIGN KEY (`import_id`) REFERENCES `Sales Imports`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sales_import_source_row` ON `Sales Table` (`import_id`,`source_hash`,`source_path`,`source_row`);--> statement-breakpoint
CREATE INDEX `sales_import_row` ON `Sales Table` (`import_id`,`id`);--> statement-breakpoint
CREATE INDEX `sales_workbook_match` ON `Sales Table` (`source_name`,`serial_no`);