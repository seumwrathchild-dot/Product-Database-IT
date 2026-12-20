import type { LocalDataset } from "./local-workbook-store";
import { matchesFilters } from "./local-workbook-store";
import type { RecordFilters } from "./record-filters";
import { normalizeModelLookup } from "./release-dates";
import {
  repairMatchesReturnFilters,
  splitReturnValues,
  type RankingKind,
  type ReturnFilters,
} from "./report-return-filters";

export type ReturnRanking = {
  label: string;
  count: number;
};

export type ReturnRankingsReport = {
  salesTotal: number;
  srTotal: number;
  problems: ReturnRanking[];
  parts: ReturnRanking[];
};

function tallyStrings(
  map: Map<string, { label: string; count: number }>,
  raw: string | null | undefined,
) {
  const tokens = splitReturnValues(raw);
  const seenInRow = new Set<string>();
  for (const token of tokens) {
    const key = token.toLowerCase();
    if (seenInRow.has(key)) continue;
    seenInRow.add(key);
    const existing = map.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      map.set(key, { label: token, count: 1 });
    }
  }
}

function collectModelRankings(
  dataset: LocalDataset,
  workspaceFilters: RecordFilters,
  targetModel: string,
  returnFilters: ReturnFilters,
) {
  const modelKey = normalizeModelLookup(targetModel);
  const problemsMap = new Map<string, { label: string; count: number }>();
  const partsMap = new Map<string, { label: string; count: number }>();
  let salesTotal = 0;
  let srTotal = 0;

  const anyMerged = dataset.sales.some((s) => s.matched_repair !== null);

  for (const s of dataset.sales) {
    if (s.modelKey !== modelKey) continue;
    if (!matchesFilters(s, workspaceFilters)) continue;
    salesTotal += 1;
    if (anyMerged && s.matched_repair) {
      if (!repairMatchesReturnFilters(s.matched_repair, returnFilters)) continue;
      srTotal += 1;
      tallyStrings(
        problemsMap,
        s.matched_repair.problems || s.matched_repair.expert_found_problems,
      );
      tallyStrings(partsMap, s.matched_repair.used_spare_parts);
    }
  }

  if (!anyMerged) {
    for (const r of dataset.repairs) {
      if (r.modelKey !== modelKey) continue;
      if (!matchesFilters({ product: r.product, model: r.model }, workspaceFilters)) continue;
      if (!repairMatchesReturnFilters(r, returnFilters)) continue;
      srTotal += 1;
      tallyStrings(problemsMap, r.problems || r.expert_found_problems);
      tallyStrings(partsMap, r.used_spare_parts);
    }
  }

  const sortRankings = (map: Map<string, { label: string; count: number }>): ReturnRanking[] =>
    [...map.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));

  return {
    salesTotal,
    srTotal,
    allProblems: sortRankings(problemsMap),
    allParts: sortRankings(partsMap),
  };
}

export function buildReturnRankingsReport(
  dataset: LocalDataset,
  workspaceFilters: RecordFilters,
  targetModel: string,
  returnFilters: ReturnFilters,
): ReturnRankingsReport {
  const { salesTotal, srTotal, allProblems, allParts } = collectModelRankings(
    dataset,
    workspaceFilters,
    targetModel,
    returnFilters,
  );
  return {
    salesTotal,
    srTotal,
    problems: allProblems.slice(0, 10),
    parts: allParts.slice(0, 10),
  };
}

export function buildRankingChoices(
  dataset: LocalDataset,
  workspaceFilters: RecordFilters,
  targetModel: string,
  returnFilters: ReturnFilters,
  kind: RankingKind,
  query: string,
): ReturnRanking[] {
  // When picking a Problem, ignore the active problem filter so user can switch; same for Spare Part.
  const relaxedFilters: ReturnFilters =
    kind === "problems"
      ? { problem: "", part: returnFilters.part }
      : { problem: returnFilters.problem, part: "" };
  const { allProblems, allParts } = collectModelRankings(
    dataset,
    workspaceFilters,
    targetModel,
    relaxedFilters,
  );
  const source = kind === "problems" ? allProblems : allParts;
  const term = query.trim().toLowerCase();
  const filtered = term
    ? source.filter((item) => item.label.toLowerCase().includes(term))
    : source;
  return filtered.slice(0, 100);
}
