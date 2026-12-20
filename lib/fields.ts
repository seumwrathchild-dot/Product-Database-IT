import type { RepairCreatedDate } from "./repair-created-date";

export const fields = [
  ["service_center", "Service Center"],
  ["sr_no", "SR No"],
  ["customer_type", "Customer Type"],
  ["created_date", "Created Date"],
  ["customer_name", "Customer Name"],
  ["product", "Product"],
  ["model", "Model"],
  ["barcode", "Barcode"],
  ["warranty_status", "Warranty Status"],
  ["display_product", "Display Product"],
  ["production_date", "Production Date"],
  ["factory_delivery_date", "Factory Delivery Date"],
  ["sales_date", "Sales Date"],
  ["qc_end_date", "Qc End Date"],
  ["technician", "Technician"],
  ["se_name", "SE Name"],
  ["used_spare_parts", "Used Spare Parts"],
  ["problems", "Problems"],
  ["expert_found_problems", "Expert Found Problems"],
  ["solution", "Solution"],
  ["customer_comments", "Customer Comments"],
  ["se_remarks", "SE Remarks"],
  ["days_service_to_sale", "DIF Between Service Date and Sale Date"],
  ["days_assign_to_qc", "DIF Between Assign Date and Qc Date"],
  ["days_delivery_to_service", "DIF Between Fac DLV Date and Service Date"],
] as const;

export type Field = (typeof fields)[number][0];

export const salesFields = [
  ["serial_no", "SL No"],
  ["product", "Product"],
  ["model", "Model"],
  ["sale_date", "Sale Date"],
  ["customer_name", "Customer Name"],
  ["customer_mobile", "Customer Mobile No"],
  ["distributor_code", "Plaza / Distributor Code"],
  ["distributor_name", "Plaza / Distributor Name"],
] as const;

export type SalesField = (typeof salesFields)[number][0];

export const replacementFields = [
  ["service_center", "Service Center"],
  ["sr_no", "SR No"],
  ["product", "Product"],
  ["model", "Model"],
  ["barcode", "Barcode"],
  ["warranty_status", "Warranty Status"],
  ["product_grade", "Product Grade"],
  ["grade_fault", "Grade Fault"],
  ["order_no", "Order No"],
  ["sales_date", "Sales Date"],
  ["product_receive_date", "Product Receive Date"],
  ["problems", "Problems"],
  ["remarks", "Remarks"],
  ["service_expert", "Service Expert"],
  ["service_status", "Service Status"],
  ["production_date", "Production Date"],
  ["approval_status", "Approval Status"],
  ["approval_date", "Approval Date"],
  ["action_date", "Action Date"],
  ["price", "Price"],
  ["days_after_activation", "Day Passed After Activation"],
  ["item_name", "Item Name"],
  ["new_imei", "New IMEI"],
  ["replacement_type", "Replacement Type"],
] as const;

export type ReplacementField = (typeof replacementFields)[number][0];

export const slotFields = [
  ["sales_slot", "Sales Slot"],
  ["repair_slot", "Repair Slot"],
  ["age_slot", "Age Slot"],
] as const;

export type SlotField = (typeof slotFields)[number][0];

export type MatchedRepair = Record<Field, string | null> & {
  id: number;
  source_path: string;
  source_row: number;
  replacement_id: number | null;
  release_date: string | null;
  created_date_resolution: RepairCreatedDate;
};

type WorkbookField = Field | SalesField | ReplacementField;

export type WorkbookRow = Partial<Record<WorkbookField | SlotField, string | null>> & {
  id: number;
  source_path: string;
  source_row: number;
  source_sheet?: string | null;
  replacement_id?: number | null;
  release_date?: string | null;
  created_date_resolution?: RepairCreatedDate;
  matched_repair?: MatchedRepair | null;
  imported_at?: string;
};

export const workbookBodyLimit = 800_000;

export const workbookTypes = {
  repair: {
    name: "Repair",
    endpoint: "/api/repairs",
    fields,
    visible: ["sr_no", "product", "model", "barcode", "created_date", "qc_end_date", "problems"],
    search: ["sr_no", "barcode", "product", "model"],
    searchHint: "SR No, barcode, product, or model",
    identifier: "sr_no",
    batchSize: 500,
  },
  sales: {
    name: "Sales",
    endpoint: "/api/sales",
    fields: salesFields,
    visible: ["serial_no", "product", "model", "sale_date", "distributor_name"],
    search: ["serial_no", "product", "model", "distributor_name"],
    searchHint: "Serial number, product, model, or distributor",
    identifier: "serial_no",
    batchSize: 1500,
  },
  replacement: {
    name: "Replacement",
    endpoint: "/api/replacements",
    fields: replacementFields,
    visible: ["sr_no", "product", "model", "barcode", "action_date", "service_status"],
    search: ["sr_no", "barcode", "new_imei", "product", "model"],
    searchHint: "SR No, barcode, IMEI, product, or model",
    identifier: "sr_no",
    batchSize: 500,
  },
} as const satisfies Record<
  string,
  {
    name: string;
    endpoint: string;
    fields: readonly (readonly [WorkbookField, string])[];
    visible: readonly WorkbookField[];
    search: readonly WorkbookField[];
    searchHint: string;
    identifier: WorkbookField;
    batchSize: number;
  }
>;

export type WorkbookKind = keyof typeof workbookTypes;
export type ImportKind = WorkbookKind;
