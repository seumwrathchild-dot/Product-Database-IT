ALTER TABLE `Repair Table` ADD `source_name` text GENERATED ALWAYS AS (lower(substr(source_path,
    length(rtrim(source_path, replace(source_path, '/', ''))) + 1))) VIRTUAL;--> statement-breakpoint
CREATE INDEX `repair_workbook_match` ON `Repair Table` (`source_name`,`sr_no`,`barcode`);