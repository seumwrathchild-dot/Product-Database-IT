CREATE TABLE `Repair Imports` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`owner_id` text NOT NULL,
	`saved_at` text,
	`file_count` integer,
	`row_count` integer
);
--> statement-breakpoint
CREATE INDEX `repair_import_owner` ON `Repair Imports` (`owner_id`,`id`);--> statement-breakpoint
CREATE TABLE `Repair Table` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`import_id` integer NOT NULL,
	`source_path` text NOT NULL,
	`source_hash` text NOT NULL,
	`source_row` integer NOT NULL,
	`service_center` text,
	`sr_no` text,
	`customer_type` text,
	`created_date` text,
	`customer_name` text,
	`product` text,
	`model` text,
	`barcode` text,
	`warranty_status` text,
	`display_product` text,
	`production_date` text,
	`factory_delivery_date` text,
	`sales_date` text,
	`qc_end_date` text,
	`technician` text,
	`se_name` text,
	`used_spare_parts` text,
	`problems` text,
	`expert_found_problems` text,
	`solution` text,
	`customer_comments` text,
	`se_remarks` text,
	`days_service_to_sale` text,
	`days_assign_to_qc` text,
	`days_delivery_to_service` text,
	FOREIGN KEY (`import_id`) REFERENCES `Repair Imports`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `repair_import_source_row` ON `Repair Table` (`import_id`,`source_hash`,`source_path`,`source_row`);--> statement-breakpoint
CREATE INDEX `repair_import_row` ON `Repair Table` (`import_id`,`id`);