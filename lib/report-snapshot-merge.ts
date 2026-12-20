import {
  extractFirstSalesDatesByModel,
  matchesFilters,
  type LocalDataset,
} from "./local-workbook-store";
import { completedMonths, reportDate, type ModelReportRow } from "./model-report";
import type { ProductAgeCohort, ProductAgeReport } from "./product-age-report";
import type { RecordFilters } from "./record-filters";
import { normalizeModelLookup, type ReleaseDateRow } from "./release-dates";
import { splitReturnValues } from "./report-return-filters";
import {
  DEFAULT_RECENT_DELTA_FILENAME,
  type ModelMonthlyBucket,
  type ModelRecentMonthSlice,
  type ModelSnapshotBundle,
  type MonthlyAgeCohortBucket,
  type MonthlyTokenTally,
  type RecentDeltaSnapshotV1,
  type ReportSnapshotRecentSlices,
  type ReportSnapshotV1,
} from "./report-snapshot";
import type { ReturnDetailRow } from "./return-details";
import type { ReturnRanking } from "./return-rankings";
import { parseSlotMonth } from "./slot-calculation";

function tallyStrings(
  map: Record<string, MonthlyTokenTally>,
  raw: string | null | undefined,
): void {
  const tokens = splitReturnValues(raw);
  const seen = new Set<string>();
  for (const token of tokens) {
    const key = token.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const existing = map[key];
    if (existing) existing.count += 1;
    else map[key] = { label: token, count: 1 };
  }
}

function trimTopTokens(
  map: Record<string, MonthlyTokenTally>,
  limit = 25,
): Record<string, MonthlyTokenTally> {
  const entries = Object.entries(map)
    .sort((a, b) => b[1].count - a[1].count || a[1].label.localeCompare(b[1].label))
    .slice(0, limit);
  const out: Record<string, MonthlyTokenTally> = {};
  for (const [k, v] of entries) out[k] = v;
  return out;
}

function isoMonth(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}/.test(trimmed)) return trimmed.slice(0, 7);
  return null;
}

function shiftYearMonth(ym: string, deltaMonths: number): string {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + deltaMonths, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * Extracts compact per-month totals (`monthlyByModel`) and detailed slices for the
 * most recent months (`recentSlices`) from the local dataset so future nightly
 * last-2-months delta snapshots can replace overlapping months with zero overlap.
 */
export function buildBaseMonthlySlices(
  dataset: LocalDataset,
  releaseDates: ReleaseDateRow[],
  filters: RecordFilters,
  useFirstSalesDateAsReleaseDate: boolean,
  recentMonthsBack = 4,
): {
  monthlyByModel: Record<string, Record<string, ModelMonthlyBucket>>;
  recentSlices: ReportSnapshotRecentSlices;
} {
  const todayYm = reportDate().slice(0, 7);
  const minRecentYm = shiftYearMonth(todayYm, -(recentMonthsBack - 1));

  const releaseByKey = new Map<string, ReleaseDateRow>();
  for (const rd of releaseDates) {
    releaseByKey.set(normalizeModelLookup(rd.model), rd);
  }
  const firstSalesByModel = useFirstSalesDateAsReleaseDate
    ? extractFirstSalesDatesByModel(dataset)
    : null;

  const monthlyByModel: Record<string, Record<string, ModelMonthlyBucket>> = {};
  const recentSlices: ReportSnapshotRecentSlices = {};

  const ensureMonthly = (modelKey: string, ym: string): ModelMonthlyBucket => {
    let byMonth = monthlyByModel[modelKey];
    if (!byMonth) {
      byMonth = {};
      monthlyByModel[modelKey] = byMonth;
    }
    let bucket = byMonth[ym];
    if (!bucket) {
      bucket = { sales: 0, repairs: 0, replacements: 0 };
      byMonth[ym] = bucket;
    }
    return bucket;
  };

  const ensureSlice = (
    ym: string,
    modelKey: string,
    modelLabel: string,
    productLabel: string,
  ): ModelRecentMonthSlice => {
    let monthMap = recentSlices[ym];
    if (!monthMap) {
      monthMap = {};
      recentSlices[ym] = monthMap;
    }
    let slice = monthMap[modelKey];
    if (!slice) {
      const rd = releaseByKey.get(modelKey);
      const releaseDate = firstSalesByModel
        ? firstSalesByModel.get(modelKey) ?? null
        : rd?.releaseDate ?? null;
      slice = {
        model: rd?.model ?? modelLabel,
        product: productLabel || rd?.product || "Uncategorized",
        series: rd?.series ?? null,
        releaseDate,
        sales: 0,
        repairs: 0,
        replacements: 0,
        ageByMonth: {},
        ageByDistributor: {},
        problems: {},
        parts: {},
      };
      monthMap[modelKey] = slice;
    }
    return slice;
  };

  for (const s of dataset.sales) {
    if (!matchesFilters(s, filters)) continue;
    const model = (s.model ?? "").trim();
    if (!model) continue;
    const mKey = s.modelKey || normalizeModelLookup(model);
    const saleYm = isoMonth(s.sale_date) ?? isoMonth(s.matched_repair?.created_date) ?? todayYm;
    const bucket = ensureMonthly(mKey, saleYm);
    bucket.sales += 1;
    if (s.matched_repair) {
      bucket.repairs += 1;
      if (s.matched_repair.replacement_id !== null) bucket.replacements += 1;
    }

    if (saleYm >= minRecentYm) {
      const slice = ensureSlice(
        saleYm,
        mKey,
        model,
        (s.product ?? "").trim() || "Uncategorized",
      );
      slice.sales += 1;

      const salesMonth = parseSlotMonth(s.sales_slot);
      const ageMonth = s.matched_repair ? parseSlotMonth(s.age_slot) : null;

      if (salesMonth !== null) {
        const entry = slice.ageByMonth[salesMonth] ?? { sales: 0, repairs: {} };
        entry.sales += 1;
        if (s.matched_repair && ageMonth !== null) {
          entry.repairs[ageMonth] = (entry.repairs[ageMonth] ?? 0) + 1;
        }
        slice.ageByMonth[salesMonth] = entry;
      }

      const dist = (s.distributor_name || s.distributor_code || "").trim();
      if (dist) {
        const dKey = dist.toLowerCase();
        const entry = slice.ageByDistributor[dKey] ?? {
          distributor: dist,
          sales: 0,
          repairs: {},
        };
        entry.sales += 1;
        if (s.matched_repair && ageMonth !== null) {
          entry.repairs[ageMonth] = (entry.repairs[ageMonth] ?? 0) + 1;
        }
        slice.ageByDistributor[dKey] = entry;
      }

      if (s.matched_repair) {
        slice.repairs += 1;
        if (s.matched_repair.replacement_id !== null) slice.replacements += 1;
        tallyStrings(
          slice.problems,
          s.matched_repair.problems || s.matched_repair.expert_found_problems,
        );
        tallyStrings(slice.parts, s.matched_repair.used_spare_parts);
      }
    }
  }

  for (const monthMap of Object.values(recentSlices)) {
    for (const slice of Object.values(monthMap)) {
      slice.problems = trimTopTokens(slice.problems, 25);
      slice.parts = trimTopTokens(slice.parts, 25);
    }
  }

  return { monthlyByModel, recentSlices };
}

function addAgeBucket(
  target: MonthlyAgeCohortBucket,
  source: MonthlyAgeCohortBucket,
  sign: 1 | -1,
): void {
  target.sales = Math.max(0, target.sales + sign * source.sales);
  for (const [ageStr, count] of Object.entries(source.repairs)) {
    const age = Number(ageStr);
    const next = (target.repairs[age] ?? 0) + sign * count;
    if (next > 0) target.repairs[age] = next;
    else delete target.repairs[age];
  }
}

function mergeAgeMonthReport(
  baseReport: ProductAgeReport,
  subtract: Record<number, MonthlyAgeCohortBucket>[],
  add: Record<number, MonthlyAgeCohortBucket>[],
): ProductAgeReport {
  const byMonth = new Map<number, MonthlyAgeCohortBucket>();
  for (const cohort of baseReport.cohorts) {
    if ("salesMonth" in cohort) {
      byMonth.set(cohort.salesMonth, {
        sales: cohort.sales,
        repairs: { ...cohort.repairs },
      });
    }
  }
  for (const slice of subtract) {
    for (const [mStr, bucket] of Object.entries(slice)) {
      const m = Number(mStr);
      const cur = byMonth.get(m);
      if (cur) addAgeBucket(cur, bucket, -1);
    }
  }
  for (const slice of add) {
    for (const [mStr, bucket] of Object.entries(slice)) {
      const m = Number(mStr);
      let cur = byMonth.get(m);
      if (!cur) {
        cur = { sales: 0, repairs: {} };
        byMonth.set(m, cur);
      }
      addAgeBucket(cur, bucket, 1);
    }
  }
  let lastMonth = 1;
  const cohorts: ProductAgeCohort[] = [];
  for (const [salesMonth, bucket] of [...byMonth.entries()].sort((a, b) => a[0] - b[0])) {
    if (bucket.sales <= 0 && Object.keys(bucket.repairs).length === 0) continue;
    for (const ageStr of Object.keys(bucket.repairs)) {
      lastMonth = Math.max(lastMonth, Number(ageStr));
    }
    cohorts.push({ salesMonth, sales: bucket.sales, repairs: bucket.repairs });
  }
  return { lastMonth, cohorts };
}

function mergeAgeDistributorReport(
  baseReport: ProductAgeReport,
  subtract: Record<string, { distributor: string } & MonthlyAgeCohortBucket>[],
  add: Record<string, { distributor: string } & MonthlyAgeCohortBucket>[],
): ProductAgeReport {
  const byDist = new Map<string, { distributor: string } & MonthlyAgeCohortBucket>();
  for (const cohort of baseReport.cohorts) {
    if ("distributor" in cohort) {
      byDist.set(cohort.distributor.toLowerCase(), {
        distributor: cohort.distributor,
        sales: cohort.sales,
        repairs: { ...cohort.repairs },
      });
    }
  }
  for (const slice of subtract) {
    for (const [dKey, bucket] of Object.entries(slice)) {
      const cur = byDist.get(dKey);
      if (cur) addAgeBucket(cur, bucket, -1);
    }
  }
  for (const slice of add) {
    for (const [dKey, bucket] of Object.entries(slice)) {
      let cur = byDist.get(dKey);
      if (!cur) {
        cur = { distributor: bucket.distributor, sales: 0, repairs: {} };
        byDist.set(dKey, cur);
      }
      addAgeBucket(cur, bucket, 1);
    }
  }
  let lastMonth = 1;
  const cohorts: ProductAgeCohort[] = [];
  const entries = [...byDist.values()]
    .filter((entry) => entry.sales > 0 || Object.keys(entry.repairs).length > 0)
    .sort((a, b) => b.sales - a.sales || a.distributor.localeCompare(b.distributor));
  for (const entry of entries) {
    for (const ageStr of Object.keys(entry.repairs)) {
      lastMonth = Math.max(lastMonth, Number(ageStr));
    }
    cohorts.push({
      distributor: entry.distributor,
      sales: entry.sales,
      repairs: entry.repairs,
    });
  }
  return { lastMonth, cohorts };
}

function mergeRankingList(
  baseRankings: ReturnRanking[],
  subtract: Record<string, MonthlyTokenTally>[],
  add: Record<string, MonthlyTokenTally>[],
): ReturnRanking[] {
  const map = new Map<string, { label: string; count: number }>();
  for (const item of baseRankings) {
    map.set(item.label.toLowerCase(), { label: item.label, count: item.count });
  }
  for (const slice of subtract) {
    for (const [k, item] of Object.entries(slice)) {
      const cur = map.get(k);
      if (cur) {
        cur.count = Math.max(0, cur.count - item.count);
        if (cur.count === 0) map.delete(k);
      }
    }
  }
  for (const slice of add) {
    for (const [k, item] of Object.entries(slice)) {
      const cur = map.get(k);
      if (cur) cur.count += item.count;
      else map.set(k, { label: item.label, count: item.count });
    }
  }
  return [...map.values()]
    .filter((item) => item.count > 0)
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    .slice(0, 10);
}

function detailDedupKey(row: ReturnDetailRow): string {
  const sr = (row.sr_no ?? "").trim().toUpperCase();
  if (sr) return `sr:${sr}`;
  return `bc:${(row.barcode ?? "").trim().toUpperCase()}|${row.created_date ?? ""}|${row.record_type ?? ""}`;
}

function detailEffectiveDate(row: ReturnDetailRow): string {
  return (row.created_date || row.sales_date || "").slice(0, 10);
}

/**
 * Merges a full base snapshot with a nightly rolling last-2-months delta snapshot
 * with ZERO overlap:
 * - When `base` contains `monthlyByModel` / `recentSlices`, months >= `delta.windowStart`
 *   in the base are subtracted and replaced cleanly by the delta's exact monthly slices.
 * - When `base` is an older snapshot without monthly slices, only delta detail rows
 *   strictly newer than `base.asOfDate` are appended so nothing is double-counted.
 */
export function mergeSnapshotWithRecentDelta(
  base: ReportSnapshotV1,
  delta: RecentDeltaSnapshotV1,
  deltaFileName = DEFAULT_RECENT_DELTA_FILENAME,
): ReportSnapshotV1 {
  const today = delta.asOfDate > base.asOfDate ? delta.asOfDate : base.asOfDate;
  const hasBaseMonthly = Boolean(
    base.monthlyByModel && Object.keys(base.monthlyByModel).length > 0,
  );
  const windowStartYm = delta.windowStart.slice(0, 7);

  if (!hasBaseMonthly) {
    // Fallback mode for legacy base snapshots: merge strictly newer details only (zero overlap).
    const modelsByKey: Record<string, ModelSnapshotBundle> = { ...base.modelsByKey };
    const rowByKey = new Map<string, ModelReportRow>();
    for (const row of base.modelReport.rows) {
      rowByKey.set(normalizeModelLookup(row.model), { ...row });
    }
    let addedSales = 0;
    let addedRepairs = 0;
    let addedReplacements = 0;

    for (const [ym, monthMap] of Object.entries(delta.recentSlices)) {
      if (ym <= base.asOfDate.slice(0, 7)) continue;
      for (const [mKey, slice] of Object.entries(monthMap)) {
        const existing = rowByKey.get(mKey);
        if (existing) {
          existing.sales += slice.sales;
          existing.repairs += slice.repairs;
          existing.replacements += slice.replacements;
          existing.returnRate = existing.sales > 0 ? existing.repairs / existing.sales : null;
          existing.ageMonths = completedMonths(existing.releaseDate, today);
        } else {
          rowByKey.set(mKey, {
            model: slice.model,
            product: slice.product,
            series: slice.series,
            releaseDate: slice.releaseDate,
            sales: slice.sales,
            repairs: slice.repairs,
            replacements: slice.replacements,
            returnRate: slice.sales > 0 ? slice.repairs / slice.sales : null,
            ageMonths: completedMonths(slice.releaseDate, today),
          });
        }
        addedSales += slice.sales;
        addedRepairs += slice.repairs;
        addedReplacements += slice.replacements;
      }
    }

    for (const [mKey, deltaRows] of Object.entries(delta.detailsByModel)) {
      const existingBundle = modelsByKey[mKey];
      const baseDetails = existingBundle?.details ?? [];
      const seen = new Set(baseDetails.map(detailDedupKey));
      const fresh = deltaRows.filter(
        (r) => detailEffectiveDate(r) > base.asOfDate && !seen.has(detailDedupKey(r)),
      );
      if (fresh.length === 0) continue;
      const mergedDetails = [...fresh, ...baseDetails]
        .sort(
          (a, b) =>
            (b.created_date ?? "").localeCompare(a.created_date ?? "") || b.id - a.id,
        )
        .slice(0, 500);
      modelsByKey[mKey] = {
        ageByMonth: existingBundle?.ageByMonth ?? { lastMonth: 1, cohorts: [] },
        ageByDistributor: existingBundle?.ageByDistributor ?? { lastMonth: 1, cohorts: [] },
        rankings: existingBundle?.rankings ?? {
          salesTotal: 0,
          srTotal: 0,
          problems: [],
          parts: [],
        },
        details: mergedDetails,
      };
    }

    const rows = [...rowByKey.values()].sort(
      (a, b) =>
        a.product.localeCompare(b.product) ||
        b.sales - a.sales ||
        a.model.localeCompare(b.model),
    );
    const products = [...new Set(rows.map((r) => r.product))].sort((a, b) => a.localeCompare(b));
    const years = [
      ...new Set(rows.map((r) => (r.releaseDate ? r.releaseDate.slice(0, 4) : "")).filter(Boolean)),
    ].sort((a, b) => b.localeCompare(a));

    return {
      ...base,
      asOfDate: today,
      generatedAt: delta.generatedAt > base.generatedAt ? delta.generatedAt : base.generatedAt,
      counts: {
        ...base.counts,
        sales: base.counts.sales + addedSales,
        repairs: base.counts.repairs + addedRepairs,
        replacements: base.counts.replacements + addedReplacements,
      },
      modelReport: { asOfDate: today, products, years, rows },
      modelsByKey,
      mergedDelta: {
        fileName: deltaFileName,
        windowStart: delta.windowStart,
        windowEnd: delta.windowEnd,
        generatedAt: delta.generatedAt,
        monthsScanned: delta.monthsScanned,
        mode: "after-as-of-date",
      },
    };
  }

  // Exact month-level zero-overlap replacement
  const rowByKey = new Map<string, ModelReportRow>();
  for (const row of base.modelReport.rows) {
    rowByKey.set(normalizeModelLookup(row.model), { ...row });
  }

  const allModelKeys = new Set<string>(Object.keys(base.monthlyByModel ?? {}));
  for (const monthMap of Object.values(delta.recentSlices)) {
    for (const mKey of Object.keys(monthMap)) allModelKeys.add(mKey);
  }
  for (const mKey of Object.keys(base.modelsByKey)) allModelKeys.add(mKey);

  const deltaYms = Object.keys(delta.recentSlices).filter((ym) => ym >= windowStartYm);
  const baseRecentSlices = base.recentSlices ?? {};
  const mergedMonthly: Record<string, Record<string, ModelMonthlyBucket>> = {};
  const modelsByKey: Record<string, ModelSnapshotBundle> = { ...base.modelsByKey };

  let totalSales = 0;
  let totalRepairs = 0;
  let totalReplacements = 0;

  for (const mKey of allModelKeys) {
    const baseMonths = { ...(base.monthlyByModel?.[mKey] ?? {}) };
    // Remove all base months in the delta window (zero overlap!)
    for (const ym of Object.keys(baseMonths)) {
      if (ym >= windowStartYm) delete baseMonths[ym];
    }
    // Insert exact delta months
    for (const ym of deltaYms) {
      const slice = delta.recentSlices[ym]?.[mKey];
      if (!slice) continue;
      baseMonths[ym] = {
        sales: slice.sales,
        repairs: slice.repairs,
        replacements: slice.replacements,
      };
    }
    mergedMonthly[mKey] = baseMonths;

    let mSales = 0;
    let mRepairs = 0;
    let mReplacements = 0;
    for (const bucket of Object.values(baseMonths)) {
      mSales += bucket.sales;
      mRepairs += bucket.repairs;
      mReplacements += bucket.replacements;
    }
    totalSales += mSales;
    totalRepairs += mRepairs;
    totalReplacements += mReplacements;

    // Sample metadata from base row or first delta slice
    let existingRow = rowByKey.get(mKey);
    if (!existingRow) {
      for (const ym of deltaYms) {
        const s = delta.recentSlices[ym]?.[mKey];
        if (s) {
          existingRow = {
            model: s.model,
            product: s.product,
            series: s.series,
            releaseDate: s.releaseDate,
            sales: 0,
            repairs: 0,
            replacements: 0,
            returnRate: null,
            ageMonths: completedMonths(s.releaseDate, today),
          };
          rowByKey.set(mKey, existingRow);
          break;
        }
      }
    }
    if (existingRow) {
      existingRow.sales = mSales;
      existingRow.repairs = mRepairs;
      existingRow.replacements = mReplacements;
      existingRow.returnRate = mSales > 0 ? mRepairs / mSales : null;
      existingRow.ageMonths = completedMonths(existingRow.releaseDate, today);
    }

    // Merge cohort matrices, rankings & details for this model
    const baseSubSlices: ModelRecentMonthSlice[] = [];
    for (const [ym, monthMap] of Object.entries(baseRecentSlices)) {
      if (ym >= windowStartYm && monthMap[mKey]) baseSubSlices.push(monthMap[mKey]);
    }
    const deltaAddSlices: ModelRecentMonthSlice[] = [];
    for (const ym of deltaYms) {
      const s = delta.recentSlices[ym]?.[mKey];
      if (s) deltaAddSlices.push(s);
    }

    const baseBundle = base.modelsByKey[mKey];
    if (baseBundle || deltaAddSlices.length > 0) {
      const ageByMonth = mergeAgeMonthReport(
        baseBundle?.ageByMonth ?? { lastMonth: 1, cohorts: [] },
        baseSubSlices.map((s) => s.ageByMonth),
        deltaAddSlices.map((s) => s.ageByMonth),
      );
      const ageByDistributor = mergeAgeDistributorReport(
        baseBundle?.ageByDistributor ?? { lastMonth: 1, cohorts: [] },
        baseSubSlices.map((s) => s.ageByDistributor),
        deltaAddSlices.map((s) => s.ageByDistributor),
      );
      const problems = mergeRankingList(
        baseBundle?.rankings.problems ?? [],
        baseSubSlices.map((s) => s.problems),
        deltaAddSlices.map((s) => s.problems),
      );
      const parts = mergeRankingList(
        baseBundle?.rankings.parts ?? [],
        baseSubSlices.map((s) => s.parts),
        deltaAddSlices.map((s) => s.parts),
      );

      // Zero-overlap ticket details: keep base details strictly before windowStart + delta details >= windowStart
      const keptBaseDetails = (baseBundle?.details ?? []).filter((r) => {
        const d = detailEffectiveDate(r);
        return d && d < delta.windowStart;
      });
      const seen = new Set(keptBaseDetails.map(detailDedupKey));
      const freshDetails = (delta.detailsByModel[mKey] ?? []).filter((r) => {
        const k = detailDedupKey(r);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
      const details = [...freshDetails, ...keptBaseDetails]
        .sort(
          (a, b) =>
            (b.created_date ?? "").localeCompare(a.created_date ?? "") || b.id - a.id,
        )
        .slice(0, 500);

      modelsByKey[mKey] = {
        ageByMonth,
        ageByDistributor,
        rankings: {
          salesTotal: mSales,
          srTotal: mRepairs,
          problems,
          parts,
        },
        details,
      };
    }
  }

  const rows = [...rowByKey.values()]
    .filter((r) => r.sales > 0 || r.repairs > 0 || r.replacements > 0)
    .sort(
      (a, b) =>
        a.product.localeCompare(b.product) ||
        b.sales - a.sales ||
        a.model.localeCompare(b.model),
    );
  const products = [...new Set(rows.map((r) => r.product))].sort((a, b) => a.localeCompare(b));
  const years = [
    ...new Set(rows.map((r) => (r.releaseDate ? r.releaseDate.slice(0, 4) : "")).filter(Boolean)),
  ].sort((a, b) => b.localeCompare(a));

  return {
    ...base,
    asOfDate: today,
    generatedAt: delta.generatedAt > base.generatedAt ? delta.generatedAt : base.generatedAt,
    counts: {
      ...base.counts,
      sales: totalSales,
      repairs: totalRepairs,
      replacements: totalReplacements,
    },
    modelReport: { asOfDate: today, products, years, rows },
    modelsByKey,
    monthlyByModel: mergedMonthly,
    viewPreferences: delta.viewPreferences ?? base.viewPreferences,
    mergedDelta: {
      fileName: deltaFileName,
      windowStart: delta.windowStart,
      windowEnd: delta.windowEnd,
      generatedAt: delta.generatedAt,
      monthsScanned: delta.monthsScanned,
      mode: "month-replace",
    },
  };
}
