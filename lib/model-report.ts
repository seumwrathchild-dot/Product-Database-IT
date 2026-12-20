import type { LocalDataset } from "./local-workbook-store";
import { extractFirstSalesDatesByModel, matchesFilters } from "./local-workbook-store";
import { normalizeModelLookup, type ReleaseDateRow } from "./release-dates";
import type { RecordFilters } from "./record-filters";

export const defaultReleaseYears = ["2024", "2025", "2026"] as const;

export type ModelReportRow = {
  model: string;
  product: string;
  series: string | null;
  releaseDate: string | null;
  sales: number;
  repairs: number;
  replacements: number;
  returnRate: number | null;
  ageMonths: number | null;
};

export type ModelReport = {
  asOfDate: string;
  products: string[];
  years: string[];
  rows: ModelReportRow[];
};

const dhakaDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Dhaka",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function reportDate(): string {
  const parts = Object.fromEntries(
    dhakaDate.formatToParts().map(({ type, value }) => [type, value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function completedMonths(releaseDate: string | null, today: string): number | null {
  if (!releaseDate || releaseDate > today) return null;
  const [releaseYear, releaseMonth, releaseDay] = releaseDate.split("-").map(Number);
  const [year, month, day] = today.split("-").map(Number);
  const months = (year - releaseYear) * 12 + month - releaseMonth;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return Math.max(0, months - Number(day < Math.min(releaseDay, lastDay)));
}

function normalizeProductKey(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

function preferredProductLabel(existing: string, incoming: string): string {
  const isAllUpper = (s: string) => s === s.toUpperCase() && s !== s.toLowerCase();
  if (isAllUpper(existing) && !isAllUpper(incoming)) return incoming;
  return existing;
}

export function buildModelReport(
  dataset: LocalDataset,
  releaseDates: ReleaseDateRow[],
  filters: RecordFilters,
  useFirstSalesDateAsReleaseDate = false,
): ModelReport {
  const today = reportDate();
  const releaseByKey = new Map<string, ReleaseDateRow>();
  for (const rd of releaseDates) {
    releaseByKey.set(normalizeModelLookup(rd.model), rd);
  }
  const firstSalesByModel = useFirstSalesDateAsReleaseDate
    ? extractFirstSalesDatesByModel(dataset)
    : null;

  const canonicalProducts = new Map<string, string>();
  const registerProduct = (raw: string | null | undefined): string => {
    const cleaned = (raw ?? "").trim().replace(/\s+/g, " ");
    if (!cleaned) return "Uncategorized";
    const key = normalizeProductKey(cleaned);
    const prev = canonicalProducts.get(key);
    const chosen = prev ? preferredProductLabel(prev, cleaned) : cleaned;
    canonicalProducts.set(key, chosen);
    return key;
  };

  type Acc = {
    model: string;
    productKey: string;
    series: string | null;
    releaseDate: string | null;
    sales: number;
    repairs: number;
    replacements: number;
  };

  const map = new Map<string, Acc>();
  const ensure = (modelRaw: string | null, productRaw: string | null): Acc | null => {
    const model = (modelRaw ?? "").trim();
    if (!model) return null;
    const key = normalizeModelLookup(model);
    let acc = map.get(key);
    const rawProduct = (productRaw ?? "").trim();
    if (!acc) {
      const rd = releaseByKey.get(key);
      const productKey = registerProduct(rawProduct || rd?.product || "");
      const resolvedReleaseDate = firstSalesByModel
        ? firstSalesByModel.get(key) ?? null
        : rd?.releaseDate ?? null;
      acc = {
        model: rd?.model ?? model,
        productKey,
        series: rd?.series ?? null,
        releaseDate: resolvedReleaseDate,
        sales: 0,
        repairs: 0,
        replacements: 0,
      };
      map.set(key, acc);
    } else if (rawProduct) {
      const nextKey = registerProduct(rawProduct);
      if (acc.productKey === "Uncategorized") {
        acc.productKey = nextKey;
      }
    }
    return acc;
  };

  for (const s of dataset.sales) {
    if (!matchesFilters(s, filters)) continue;
    const acc = ensure(s.model, s.product);
    if (!acc) continue;
    acc.sales += 1;
    if (s.matched_repair) {
      acc.repairs += 1;
      if (s.matched_repair.replacement_id !== null) {
        acc.replacements += 1;
      }
    }
  }

  // If merge hasn't been run yet, also surface raw repair/replacement counts per model
  const anyMerged = dataset.sales.some((s) => s.matched_repair !== null);
  if (!anyMerged) {
    for (const r of dataset.repairs) {
      if (!matchesFilters({ product: r.product, model: r.model }, filters)) continue;
      const acc = ensure(r.model, r.product);
      if (!acc) continue;
      acc.repairs += 1;
      if (r.replacement_id !== null) acc.replacements += 1;
    }
    for (const rp of dataset.replacements) {
      if (!matchesFilters({ product: rp.product, model: rp.model }, filters)) continue;
      const acc = ensure(rp.model, rp.product);
      if (!acc) continue;
      if (!dataset.repairs.some((r) => r.replacement_id === rp.seqId)) {
        acc.replacements += 1;
      }
    }
  }

  const productSet = new Set<string>();
  const yearSet = new Set<string>();
  const rows: ModelReportRow[] = [];

  for (const acc of map.values()) {
    const product =
      acc.productKey === "Uncategorized"
        ? "Uncategorized"
        : canonicalProducts.get(acc.productKey) ?? "Uncategorized";
    productSet.add(product);
    if (acc.releaseDate) yearSet.add(acc.releaseDate.slice(0, 4));
    rows.push({
      model: acc.model,
      product,
      series: acc.series,
      releaseDate: acc.releaseDate,
      sales: acc.sales,
      repairs: acc.repairs,
      replacements: acc.replacements,
      returnRate: acc.sales > 0 ? acc.repairs / acc.sales : null,
      ageMonths: completedMonths(acc.releaseDate, today),
    });
  }

  rows.sort(
    (a, b) =>
      a.product.localeCompare(b.product) ||
      b.sales - a.sales ||
      a.model.localeCompare(b.model),
  );

  return {
    asOfDate: today,
    products: [...productSet].sort((a, b) => a.localeCompare(b)),
    years: [...yearSet].sort((a, b) => b.localeCompare(a)),
    rows,
  };
}
