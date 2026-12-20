export const releaseDateModelLimit = 1000;
export const releaseDateImportLimit = 1000;

export type ReleaseDateRow = {
  modelKey: string;
  model: string;
  releaseDate: string | null;
  product: string | null;
  series: string | null;
};

export type ReleaseDateImportRow = {
  model: string;
  releaseDate: string | null;
  product?: string | null;
  series?: string | null;
};

export function isIsoCalendarDate(value: string | null | undefined): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return (
    value >= "1900-01-01" &&
    Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

/**
 * Normalizes a model name into a deterministic, Firestore-safe document ID
 * matching `^[a-zA-Z0-9_-]+$` (1..128 chars).
 */
export function releaseDateModelKey(model: string): string {
  const trimmed = model.trim().toLowerCase();
  const base = trimmed
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (base && base.length <= 120) {
    return base;
  }
  // Deterministic FNV-1a hash fallback for empty/very long names
  let hash = 2166136261;
  for (let i = 0; i < trimmed.length; i++) {
    hash ^= trimmed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const suffix = (hash >>> 0).toString(16).padStart(8, "0");
  const prefix = base.slice(0, 110) || "model";
  return `${prefix}_${suffix}`;
}

export function normalizeModelLookup(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

export function normalizeProductCategory(value: string | null | undefined): string | null {
  const trimmed = (value ?? "").trim();
  if (!trimmed || trimmed.toUpperCase() === "N/A") return null;
  return trimmed.slice(0, 120);
}
