import type { LocalDataset } from "./local-workbook-store";
import { matchesFilters } from "./local-workbook-store";
import type { RecordFilters } from "./record-filters";
import { normalizeModelLookup } from "./release-dates";
import { resolveRepairCreatedDate } from "./repair-created-date";
import {
  repairMatchesReturnFilters,
  type ReturnFilters,
} from "./report-return-filters";

export const returnDetailPageSize = 50;

export const returnDetailColumns = [
  ["sr_no", "SR No"],
  ["record_type", "Record Type"],
  ["created_date", "Created Date"],
  ["sales_date", "Sale Date"],
  ["barcode", "Barcode / SL No"],
  ["distributor", "Distributor"],
  ["service_center", "Service Center"],
  ["warranty_status", "Warranty"],
  ["problems", "Problems"],
  ["expert_found_problems", "Expert Found"],
  ["used_spare_parts", "Used Spare Parts"],
  ["solution", "Solution"],
  ["age_slot", "Age Slot"],
] as const;

export type ReturnDetailColumnKey = (typeof returnDetailColumns)[number][0];

export type ReturnDetailRow = Record<ReturnDetailColumnKey, string | null> & {
  id: number;
};

export type ReturnDetailsPage = {
  rows: ReturnDetailRow[];
  total: number;
  pageIndex: number;
  hasNext: boolean;
};

export function collectAllReturnDetailRows(
  dataset: LocalDataset,
  workspaceFilters: RecordFilters,
  targetModel: string,
  returnFilters: ReturnFilters,
): ReturnDetailRow[] {
  const modelKey = normalizeModelLookup(targetModel);
  const rows: ReturnDetailRow[] = [];
  const anyMerged = dataset.sales.some((s) => s.matched_repair !== null);

  if (anyMerged) {
    for (const s of dataset.sales) {
      if (s.modelKey !== modelKey || !s.matched_repair) continue;
      if (!matchesFilters(s, workspaceFilters)) continue;
      if (!repairMatchesReturnFilters(s.matched_repair, returnFilters)) continue;
      const rep = s.matched_repair;
      const effectiveCreated =
        resolveRepairCreatedDate(rep.created_date, rep.qc_end_date).effective ?? rep.created_date;
      rows.push({
        id: rep.id,
        sr_no: rep.sr_no,
        record_type: rep.replacement_id !== null ? "Replacement" : "Repair",
        created_date: effectiveCreated,
        sales_date: s.sale_date ?? rep.sales_date,
        barcode: rep.barcode ?? s.serial_no,
        distributor: s.distributor_name || s.distributor_code,
        service_center: rep.service_center,
        warranty_status: rep.warranty_status,
        problems: rep.problems,
        expert_found_problems: rep.expert_found_problems,
        used_spare_parts: rep.used_spare_parts,
        solution: rep.solution,
        age_slot: s.age_slot,
      });
    }
  } else {
    for (const r of dataset.repairs) {
      if (r.modelKey !== modelKey) continue;
      if (!matchesFilters({ product: r.product, model: r.model }, workspaceFilters)) continue;
      if (!repairMatchesReturnFilters(r, returnFilters)) continue;
      const effectiveCreated =
        resolveRepairCreatedDate(r.created_date, r.qc_end_date).effective ?? r.created_date;
      rows.push({
        id: r.seqId,
        sr_no: r.sr_no,
        record_type: r.replacement_id !== null ? "Replacement" : "Repair",
        created_date: effectiveCreated,
        sales_date: r.sales_date,
        barcode: r.barcode,
        distributor: null,
        service_center: r.service_center,
        warranty_status: r.warranty_status,
        problems: r.problems,
        expert_found_problems: r.expert_found_problems,
        used_spare_parts: r.used_spare_parts,
        solution: r.solution,
        age_slot: null,
      });
    }
  }

  rows.sort((a, b) => (b.created_date ?? "").localeCompare(a.created_date ?? "") || b.id - a.id);
  return rows;
}

export function buildReturnDetailsPage(
  dataset: LocalDataset,
  workspaceFilters: RecordFilters,
  targetModel: string,
  returnFilters: ReturnFilters,
  pageIndex: number,
): ReturnDetailsPage {
  const all = collectAllReturnDetailRows(dataset, workspaceFilters, targetModel, returnFilters);
  const safePage = Math.max(0, pageIndex);
  const start = safePage * returnDetailPageSize;
  const slice = all.slice(start, start + returnDetailPageSize);
  return {
    rows: slice,
    total: all.length,
    pageIndex: safePage,
    hasNext: start + returnDetailPageSize < all.length,
  };
}
