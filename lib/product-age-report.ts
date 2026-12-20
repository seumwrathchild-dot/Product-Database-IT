import type { LocalDataset } from "./local-workbook-store";
import { matchesFilters } from "./local-workbook-store";
import type { RecordFilters } from "./record-filters";
import { normalizeModelLookup } from "./release-dates";
import {
  repairMatchesReturnFilters,
  type ReturnFilters,
} from "./report-return-filters";
import { parseSlotMonth } from "./slot-calculation";

export type ProductAgeGrouping = "month" | "distributor";

export type ProductAgeCounts = {
  sales: number;
  repairs: Record<number, number>;
};

export type ProductAgeCohort = ProductAgeCounts &
  ({ salesMonth: number } | { distributor: string });

export type ProductAgeReport = {
  lastMonth: number;
  cohorts: ProductAgeCohort[];
};

function returnRate(returns: number, sales: number): number | null {
  return sales > 0 ? returns / sales : null;
}

export function buildProductAgeReport(
  dataset: LocalDataset,
  workspaceFilters: RecordFilters,
  targetModel: string,
  returnFilters: ReturnFilters,
  grouping: ProductAgeGrouping,
): ProductAgeReport {
  const byDistributor = grouping === "distributor";
  const modelKey = normalizeModelLookup(targetModel);
  const cohorts = new Map<number | string, ProductAgeCounts & { group: number | string }>();
  let lastMonth = 1;

  for (const s of dataset.sales) {
    if (s.modelKey !== modelKey) continue;
    if (!matchesFilters(s, workspaceFilters)) continue;

    const ageMonth = s.matched_repair ? parseSlotMonth(s.age_slot) : null;
    if (ageMonth !== null) {
      lastMonth = Math.max(lastMonth, ageMonth);
    }

    const group: number | string | null = byDistributor
      ? (s.distributor_name || s.distributor_code || "").trim() || null
      : parseSlotMonth(s.sales_slot);

    if (group === null || group === "") continue;

    const key = typeof group === "string" ? group.toLowerCase() : group;
    const cohort = cohorts.get(key) ?? { group, sales: 0, repairs: {} };
    cohort.sales += 1;

    if (
      s.matched_repair &&
      ageMonth !== null &&
      repairMatchesReturnFilters(s.matched_repair, returnFilters)
    ) {
      cohort.repairs[ageMonth] = (cohort.repairs[ageMonth] ?? 0) + 1;
      lastMonth = Math.max(lastMonth, ageMonth);
    }
    cohorts.set(key, cohort);
  }

  const rows = [...cohorts.values()];
  if (byDistributor) {
    rows.sort((a, b) => b.sales - a.sales || String(a.group).localeCompare(String(b.group)));
  } else {
    rows.sort((a, b) => Number(a.group) - Number(b.group));
  }

  return {
    lastMonth,
    cohorts: rows.map(({ group, ...counts }) =>
      typeof group === "number"
        ? { salesMonth: group, ...counts }
        : { distributor: group, ...counts },
    ),
  };
}

function productAgeCells(cohort: ProductAgeCounts, months: number[]) {
  let running = Object.entries(cohort.repairs).reduce(
    (total, [month, quantity]) => (Number(month) < months[0] ? total + quantity : total),
    0,
  );
  return months.map((month) => {
    const quantity = cohort.repairs[month] ?? 0;
    running += quantity;
    return {
      quantity,
      cumulativeReturns: running,
      cumulative: quantity ? returnRate(running, cohort.sales) : null,
    };
  });
}

export function productAgeRows(report: ProductAgeReport, months: number[]) {
  return report.cohorts.map((cohort) => {
    const totalReturns = Object.values(cohort.repairs).reduce((sum, count) => sum + count, 0);
    return {
      label: "distributor" in cohort ? cohort.distributor : `${cohort.salesMonth}m`,
      sales: cohort.sales,
      totalReturns,
      totalRate: returnRate(totalReturns, cohort.sales),
      cells: productAgeCells(cohort, months),
    };
  });
}

export function productAgeTotals(
  rows: ReturnType<typeof productAgeRows>,
  monthCount: number,
) {
  let sales = 0;
  let totalReturns = 0;
  const months = Array.from({ length: monthCount }, () => ({
    quantity: 0,
    cumulativeReturns: 0,
  }));

  for (const row of rows) {
    sales += row.sales;
    totalReturns += row.totalReturns;
    row.cells.forEach(({ quantity, cumulativeReturns }, index) => {
      months[index].quantity += quantity;
      months[index].cumulativeReturns += cumulativeReturns;
    });
  }

  return {
    sales,
    totalReturns,
    totalRate: returnRate(totalReturns, sales),
    months: months.map(({ quantity, cumulativeReturns }) => ({
      quantity,
      cumulative: returnRate(cumulativeReturns, sales),
    })),
  };
}
