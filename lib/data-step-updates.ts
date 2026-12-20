export type DataStepUpdates = {
  repair: string | null;
  sales: string | null;
  replacement: string | null;
  append: string | null;
  releaseDates: string | null;
};

export function emptyDataStepUpdates(): DataStepUpdates {
  return {
    repair: null,
    sales: null,
    replacement: null,
    append: null,
    releaseDates: null,
  };
}
