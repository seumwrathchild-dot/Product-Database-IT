export const filterInputLimit = 100;

export type RecordFilters = {
  products: string[];
  models: string[];
  distributors: string[];
};

export type WorkflowUpdates = {
  filter: string | null;
  merge: string | null;
  slots: string | null;
};

export type SavedWorkflow = {
  filters: RecordFilters;
  updates: WorkflowUpdates;
};

export type FilterOptions = {
  products: string[];
  models: string[];
  distributors: string[];
};

export function emptyFilters(): RecordFilters {
  return { products: [], models: [], distributors: [] };
}

export function normalizeFilterList(values: readonly string[] | null | undefined): string[] {
  if (!values?.length) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const trimmed = String(raw ?? "").trim().slice(0, 160);
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
    if (out.length >= filterInputLimit) break;
  }
  return out;
}

export function normalizeFilter(filters: Partial<RecordFilters> | null | undefined): RecordFilters {
  return {
    products: normalizeFilterList(filters?.products),
    models: normalizeFilterList(filters?.models),
    distributors: normalizeFilterList(filters?.distributors),
  };
}

export function hasActiveFilters(filters: RecordFilters): boolean {
  return (
    filters.products.length > 0 ||
    filters.models.length > 0 ||
    filters.distributors.length > 0
  );
}
