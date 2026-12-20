export type ReturnFilters = {
  problem: string;
  part: string;
};

export type RankingKind = "problems" | "parts";

export const emptyReturnFilters: ReturnFilters = {
  problem: "",
  part: "",
};

export const rankingFilter: Record<RankingKind, keyof ReturnFilters> = {
  problems: "problem",
  parts: "part",
};

export function splitReturnValues(raw: string | null | undefined): string[] {
  const text = (raw ?? "").trim();
  if (!text) return [];
  return text
    .split(/[,;\n|]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && part.toUpperCase() !== "N/A" && part !== "-");
}

export function repairMatchesReturnFilters(
  repair: {
    problems?: string | null;
    expert_found_problems?: string | null;
    used_spare_parts?: string | null;
  } | null,
  filters: ReturnFilters,
): boolean {
  if (!filters.problem && !filters.part) return true;
  if (!repair) return false;

  if (filters.problem) {
    const target = filters.problem.toLowerCase();
    const probText = repair.problems || repair.expert_found_problems || "";
    const parts = splitReturnValues(probText);
    const matches =
      probText.trim().toLowerCase() === target ||
      parts.some((p) => p.toLowerCase() === target);
    if (!matches) return false;
  }

  if (filters.part) {
    const target = filters.part.toLowerCase();
    const parts = splitReturnValues(repair.used_spare_parts);
    const matches =
      (repair.used_spare_parts ?? "").trim().toLowerCase() === target ||
      parts.some((p) => p.toLowerCase() === target);
    if (!matches) return false;
  }

  return true;
}
