import type { ModelReport } from "./model-report";
import type { ProductAgeReport } from "./product-age-report";
import type { RecordFilters } from "./record-filters";
import type { ReturnDetailRow } from "./return-details";
import type { ReturnRankingsReport } from "./return-rankings";

export const REPORT_SNAPSHOT_VERSION = 1;
export const DEFAULT_SNAPSHOT_FILENAME = "product-db-it-report-snapshot.json";
export const DEFAULT_RECENT_DELTA_FILENAME = "product-db-it-recent-2m-snapshot.json";
export const DEFAULT_SNAPSHOT_FOLDER_NAME = "Product Database IT Snapshots";

export type ReportSnapshotCounts = {
  repairs: number;
  sales: number;
  replacements: number;
  releaseDates: number;
};

export type ModelSnapshotBundle = {
  ageByMonth: ProductAgeReport;
  ageByDistributor: ProductAgeReport;
  rankings: ReturnRankingsReport;
  details: ReturnDetailRow[];
};

export type ReportSnapshotViewPreferences = {
  productMerges: Record<string, string>;
  afterSalesProducts: string[];
  selectedProduct: string;
};

export type ModelMonthlyBucket = {
  sales: number;
  repairs: number;
  replacements: number;
};

export type MonthlyAgeCohortBucket = {
  sales: number;
  repairs: Record<number, number>;
};

export type MonthlyTokenTally = {
  label: string;
  count: number;
};

export type ModelRecentMonthSlice = {
  model: string;
  product: string;
  series: string | null;
  releaseDate: string | null;
  sales: number;
  repairs: number;
  replacements: number;
  ageByMonth: Record<number, MonthlyAgeCohortBucket>;
  ageByDistributor: Record<string, { distributor: string } & MonthlyAgeCohortBucket>;
  problems: Record<string, MonthlyTokenTally>;
  parts: Record<string, MonthlyTokenTally>;
};

/**
 * Per-month slices keyed by "YYYY-MM" -> modelKey -> slice.
 * Allows merging a rolling last-2-months delta snapshot with zero overlap.
 */
export type ReportSnapshotRecentSlices = Record<string, Record<string, ModelRecentMonthSlice>>;

export type ReportSnapshotV1 = {
  version: 1;
  domain: "product-database-it";
  generatedAt: string;
  generatedBy: "web-app" | "google-apps-script";
  asOfDate: string;
  slotsUpdatedAt: string | null;
  filters: RecordFilters;
  counts: ReportSnapshotCounts;
  modelReport: ModelReport;
  modelsByKey: Record<string, ModelSnapshotBundle>;
  viewPreferences?: ReportSnapshotViewPreferences;
  monthlyByModel?: Record<string, Record<string, ModelMonthlyBucket>>;
  recentSlices?: ReportSnapshotRecentSlices;
  mergedDelta?: {
    fileName: string;
    windowStart: string;
    windowEnd: string;
    generatedAt: string;
    monthsScanned: number;
    mode: "month-replace" | "after-as-of-date";
  };
};

export type RecentDeltaSnapshotV1 = {
  version: 1;
  domain: "product-database-it-delta";
  generatedAt: string;
  generatedBy: "google-apps-script";
  asOfDate: string;
  windowStart: string;
  windowEnd: string;
  monthsScanned: number;
  counts: ReportSnapshotCounts;
  recentSlices: ReportSnapshotRecentSlices;
  detailsByModel: Record<string, ReturnDetailRow[]>;
  viewPreferences?: ReportSnapshotViewPreferences;
  scanMeta?: {
    filesScanned: number;
    filesSkipped: number;
    timedOutEarly?: boolean;
  };
};

export type ActiveDriveSnapshot = {
  fileId: string;
  fileName: string;
  folderName: string;
  modifiedTime: string | null;
  snapshot: ReportSnapshotV1;
  source: "drive" | "cached";
};

const CACHE_KEY_PREFIX = "product-db-it:active-snapshot:v2:";

export function saveCachedActiveSnapshot(uid: string, entry: ActiveDriveSnapshot): void {
  if (typeof window === "undefined") return;
  try {
    const toStore: ActiveDriveSnapshot = { ...entry, source: "cached" };
    window.localStorage.setItem(`${CACHE_KEY_PREFIX}${uid}`, JSON.stringify(toStore));
  } catch {
    // Ignore storage quota issues for very large snapshots
  }
}

export function loadCachedActiveSnapshot(uid: string): ActiveDriveSnapshot | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(`${CACHE_KEY_PREFIX}${uid}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ActiveDriveSnapshot>;
    if (!parsed || !parsed.snapshot || !parsed.fileName) return null;
    const validated = parseReportSnapshotJson(JSON.stringify(parsed.snapshot));
    return {
      fileId: parsed.fileId ?? "",
      fileName: parsed.fileName,
      folderName: parsed.folderName ?? DEFAULT_SNAPSHOT_FOLDER_NAME,
      modifiedTime: parsed.modifiedTime ?? null,
      snapshot: validated,
      source: "cached",
    };
  } catch {
    return null;
  }
}

export function clearCachedActiveSnapshot(uid: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(`${CACHE_KEY_PREFIX}${uid}`);
  } catch {
    // Ignore
  }
}

function parseViewPreferences(raw: unknown): ReportSnapshotViewPreferences | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const src = raw as Partial<ReportSnapshotViewPreferences>;
  const productMerges: Record<string, string> = {};
  if (src.productMerges && typeof src.productMerges === "object" && !Array.isArray(src.productMerges)) {
    for (const [k, v] of Object.entries(src.productMerges)) {
      const cleanKey = k.trim().replace(/\s+/g, " ").toLowerCase();
      if (cleanKey && typeof v === "string" && v.trim()) {
        productMerges[cleanKey] = v.trim();
      }
    }
  }
  const afterSalesProducts = Array.isArray(src.afterSalesProducts)
    ? [
        ...new Set(
          src.afterSalesProducts
            .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
            .map((v) => v.trim().replace(/\s+/g, " ").toLowerCase()),
        ),
      ]
    : [];
  const selectedProduct =
    typeof src.selectedProduct === "string" ? src.selectedProduct.trim() : "";

  return {
    productMerges,
    afterSalesProducts,
    selectedProduct,
  };
}

export function isRecentDeltaSnapshotObject(raw: unknown): boolean {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  return (raw as { domain?: unknown }).domain === "product-database-it-delta";
}

export function parseRecentDeltaSnapshotJson(raw: string): RecentDeltaSnapshotV1 {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("The selected delta snapshot file is not valid JSON.");
  }
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Invalid delta snapshot structure.");
  }
  const obj = parsed as Partial<RecentDeltaSnapshotV1>;
  if (obj.version !== REPORT_SNAPSHOT_VERSION || obj.domain !== "product-database-it-delta") {
    throw new Error(
      "This file is not a compatible Product Database (IT) v1 last-2-months delta snapshot.",
    );
  }
  if (!obj.windowStart || !obj.recentSlices || typeof obj.recentSlices !== "object") {
    throw new Error("The delta snapshot is missing its windowStart or recentSlices data.");
  }
  const viewPreferences = parseViewPreferences(obj.viewPreferences);
  return {
    version: 1,
    domain: "product-database-it-delta",
    generatedAt: obj.generatedAt ?? new Date().toISOString(),
    generatedBy: "google-apps-script",
    asOfDate: obj.asOfDate ?? obj.windowEnd ?? "",
    windowStart: obj.windowStart,
    windowEnd: obj.windowEnd ?? obj.asOfDate ?? "",
    monthsScanned: typeof obj.monthsScanned === "number" ? obj.monthsScanned : 2,
    counts: obj.counts ?? { repairs: 0, sales: 0, replacements: 0, releaseDates: 0 },
    recentSlices: obj.recentSlices,
    detailsByModel:
      obj.detailsByModel && typeof obj.detailsByModel === "object" ? obj.detailsByModel : {},
    ...(viewPreferences ? { viewPreferences } : {}),
    ...(obj.scanMeta ? { scanMeta: obj.scanMeta } : {}),
  };
}

export function parseReportSnapshotJson(raw: string): ReportSnapshotV1 {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("The selected snapshot file is not valid JSON.");
  }
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Invalid report snapshot structure.");
  }
  const obj = parsed as Partial<ReportSnapshotV1>;
  if (obj.version !== REPORT_SNAPSHOT_VERSION || obj.domain !== "product-database-it") {
    throw new Error(
      "This snapshot file is not a compatible Product Database (IT) v1 report snapshot.",
    );
  }
  if (!obj.modelReport || !Array.isArray(obj.modelReport.rows)) {
    throw new Error("The report snapshot is missing its model summary rows.");
  }
  const viewPreferences = parseViewPreferences(obj.viewPreferences);
  return {
    version: 1,
    domain: "product-database-it",
    generatedAt: obj.generatedAt ?? new Date().toISOString(),
    generatedBy: obj.generatedBy === "google-apps-script" ? "google-apps-script" : "web-app",
    asOfDate: obj.asOfDate ?? obj.modelReport.asOfDate ?? "",
    slotsUpdatedAt: obj.slotsUpdatedAt ?? null,
    filters: obj.filters ?? { products: [], models: [], distributors: [] },
    counts: obj.counts ?? { repairs: 0, sales: 0, replacements: 0, releaseDates: 0 },
    modelReport: obj.modelReport,
    modelsByKey: obj.modelsByKey && typeof obj.modelsByKey === "object" ? obj.modelsByKey : {},
    ...(viewPreferences ? { viewPreferences } : {}),
    ...(obj.monthlyByModel && typeof obj.monthlyByModel === "object"
      ? { monthlyByModel: obj.monthlyByModel }
      : {}),
    ...(obj.recentSlices && typeof obj.recentSlices === "object"
      ? { recentSlices: obj.recentSlices }
      : {}),
    ...(obj.mergedDelta ? { mergedDelta: obj.mergedDelta } : {}),
  };
}

export function serializeReportSnapshot(snapshot: ReportSnapshotV1): string {
  return JSON.stringify(snapshot);
}
