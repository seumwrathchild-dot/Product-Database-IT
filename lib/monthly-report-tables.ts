import type { LocalDataset } from "./local-workbook-store";
import { matchesFilters } from "./local-workbook-store";
import type { RecordFilters } from "./record-filters";
import { importedCalendarDate, resolveRepairCreatedDate } from "./repair-created-date";

export type MonthlyMatrixRow = {
  model: string;
  product: string;
  months: number[];
  total: number;
};

export type MonthlyReportTable = {
  id: string;
  title: string;
  monthKeys: string[];
  monthLabels: string[];
  rows: MonthlyMatrixRow[];
  columnTotals: number[];
  grandTotal: number;
};

const monthFormatter = new Intl.DateTimeFormat("en-US", {
  month: "short",
  year: "2-digit",
  timeZone: "UTC",
});

function formatMonthLabel(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  if (!y || !m) return ym;
  return monthFormatter.format(new Date(Date.UTC(y, m - 1, 1)));
}

export function buildMonthlyReportTables(
  dataset: LocalDataset,
  filters: RecordFilters,
  selectedProduct: string | null,
): {
  salesTable: MonthlyReportTable;
  repairTable: MonthlyReportTable;
  products: string[];
} {
  const productSet = new Set<string>();
  const salesMonths = new Set<string>();
  const repairMonths = new Set<string>();

  type ModelBucket = { model: string; product: string; counts: Map<string, number> };
  const salesMap = new Map<string, ModelBucket>();
  const repairMap = new Map<string, ModelBucket>();

  const bump = (
    target: Map<string, ModelBucket>,
    modelRaw: string | null,
    productRaw: string | null,
    ym: string,
  ) => {
    const model = (modelRaw ?? "").trim() || "Unknown Model";
    const product = (productRaw ?? "").trim() || "Uncategorized";
    const key = `${product.toLowerCase()}::${model.toLowerCase()}`;
    let entry = target.get(key);
    if (!entry) {
      entry = { model, product, counts: new Map() };
      target.set(key, entry);
    }
    entry.counts.set(ym, (entry.counts.get(ym) ?? 0) + 1);
  };

  for (const s of dataset.sales) {
    if (!matchesFilters(s, filters)) continue;
    const prod = (s.product ?? "").trim() || "Uncategorized";
    productSet.add(prod);
    if (selectedProduct && prod.toLowerCase() !== selectedProduct.toLowerCase()) continue;

    const saleIso = importedCalendarDate(s.sale_date);
    if (saleIso) {
      const ym = saleIso.slice(0, 7);
      salesMonths.add(ym);
      bump(salesMap, s.model, prod, ym);
    }

    if (s.matched_repair) {
      const repIso = resolveRepairCreatedDate(
        s.matched_repair.created_date,
        s.matched_repair.qc_end_date,
      ).isoDate;
      if (repIso) {
        const ym = repIso.slice(0, 7);
        repairMonths.add(ym);
        bump(repairMap, s.model, prod, ym);
      }
    }
  }

  // Fallback to raw repair dates if merge has not run
  if (repairMap.size === 0) {
    for (const r of dataset.repairs) {
      if (!matchesFilters({ product: r.product, model: r.model }, filters)) continue;
      const prod = (r.product ?? "").trim() || "Uncategorized";
      productSet.add(prod);
      if (selectedProduct && prod.toLowerCase() !== selectedProduct.toLowerCase()) continue;
      const repIso = resolveRepairCreatedDate(r.created_date, r.qc_end_date).isoDate;
      if (!repIso) continue;
      const ym = repIso.slice(0, 7);
      repairMonths.add(ym);
      bump(repairMap, r.model, prod, ym);
    }
  }

  const finalize = (
    id: string,
    title: string,
    monthsSet: Set<string>,
    sourceMap: Map<string, ModelBucket>,
  ): MonthlyReportTable => {
    const monthKeys = [...monthsSet].sort().slice(-12);
    const monthLabels = monthKeys.map(formatMonthLabel);
    const columnTotals = new Array<number>(monthKeys.length).fill(0);
    let grandTotal = 0;

    const rows: MonthlyMatrixRow[] = [];
    for (const bucket of sourceMap.values()) {
      const months = monthKeys.map((ym, idx) => {
        const val = bucket.counts.get(ym) ?? 0;
        columnTotals[idx] += val;
        return val;
      });
      const total = months.reduce((a, b) => a + b, 0);
      if (total === 0) continue;
      grandTotal += total;
      rows.push({ model: bucket.model, product: bucket.product, months, total });
    }

    rows.sort(
      (a, b) =>
        a.product.localeCompare(b.product) ||
        b.total - a.total ||
        a.model.localeCompare(b.model),
    );

    return { id, title, monthKeys, monthLabels, rows, columnTotals, grandTotal };
  };

  return {
    salesTable: finalize("monthly-sales", "Monthly Sales by Model", salesMonths, salesMap),
    repairTable: finalize("monthly-repairs", "Monthly Repairs by Model", repairMonths, repairMap),
    products: [...productSet].sort((a, b) => a.localeCompare(b)),
  };
}
