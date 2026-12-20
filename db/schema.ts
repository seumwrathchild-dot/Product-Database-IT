import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { fields, replacementFields, salesFields, type Field } from "../lib/fields";

const normalizedSourceName = sql`lower(substr(source_path,
    length(rtrim(source_path, replace(source_path, '/', ''))) + 1))`;

export const repairImports = sqliteTable("Repair Imports", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ownerId: text("owner_id").notNull(),
  savedAt: text("saved_at"),
  fileCount: integer("file_count"),
  rowCount: integer("row_count"),
}, (table) => [
  index("repair_import_owner").on(table.ownerId, table.id),
]);

const repairFields = Object.fromEntries(fields.map(([key]) => [key, text(key)])) as Record<Field, ReturnType<typeof text>>;

export const repairRows = sqliteTable("Repair Table", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  importId: integer("import_id").notNull().references(() => repairImports.id, { onDelete: "cascade" }),
  sourcePath: text("source_path").notNull(),
  sourceName: text("source_name").generatedAlwaysAs(normalizedSourceName),
  sourceHash: text("source_hash").notNull(),
  sourceRow: integer("source_row").notNull(),
  ...repairFields,
}, (table) => [
  uniqueIndex("repair_import_source_row").on(table.importId, table.sourceHash, table.sourcePath, table.sourceRow),
  index("repair_import_row").on(table.importId, table.id),
  index("repair_workbook_match").on(table.sourceName, table.sr_no, table.barcode),
]);

export const salesImports = sqliteTable("Sales Imports", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ownerId: text("owner_id").notNull(),
  savedAt: text("saved_at"),
  fileCount: integer("file_count"),
  rowCount: integer("row_count"),
}, (table) => [
  index("sales_import_owner").on(table.ownerId, table.id),
]);

type SaleColumn = (typeof salesFields)[number][0];
const saleFields = Object.fromEntries(salesFields.map(([key]) => [key, text(key)])) as Record<SaleColumn, ReturnType<typeof text>>;

export const salesRows = sqliteTable("Sales Table", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  importId: integer("import_id").notNull().references(() => salesImports.id, { onDelete: "cascade" }),
  sourcePath: text("source_path").notNull(),
  sourceName: text("source_name").generatedAlwaysAs(normalizedSourceName),
  sourceHash: text("source_hash").notNull(),
  sourceRow: integer("source_row").notNull(),
  ...saleFields,
}, (table) => [
  uniqueIndex("sales_import_source_row").on(table.importId, table.sourceHash, table.sourcePath, table.sourceRow),
  index("sales_import_row").on(table.importId, table.id),
  index("sales_workbook_match").on(table.sourceName, table.serial_no),
]);

export const replacementImports = sqliteTable("Replacement Imports", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ownerId: text("owner_id").notNull(),
  savedAt: text("saved_at"),
  fileCount: integer("file_count"),
  rowCount: integer("row_count"),
}, (table) => [
  index("replacement_import_owner").on(table.ownerId, table.id),
]);

type ReplacementColumn = (typeof replacementFields)[number][0];
const replacementColumns = Object.fromEntries(replacementFields.map(([key]) => [key, text(key)])) as Record<ReplacementColumn, ReturnType<typeof text>>;

export const replacementRows = sqliteTable("Replacement Table", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  importId: integer("import_id").notNull().references(() => replacementImports.id, { onDelete: "cascade" }),
  sourcePath: text("source_path").notNull(),
  sourceName: text("source_name").generatedAlwaysAs(normalizedSourceName),
  sourceHash: text("source_hash").notNull(),
  sourceRow: integer("source_row").notNull(),
  ...replacementColumns,
}, (table) => [
  uniqueIndex("replacement_import_source_row").on(table.importId, table.sourceHash, table.sourcePath, table.sourceRow),
  index("replacement_import_row").on(table.importId, table.id),
  index("replacement_workbook_match").on(table.sourceName, table.sr_no, table.barcode),
]);
