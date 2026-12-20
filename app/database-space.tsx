import type { DatabaseSpaceSummary } from "@/lib/firestore-store";

function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 KB";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function DatabaseSpace({ space }: { space: DatabaseSpaceSummary }) {
  return (
    <div
      className="database-space"
      title={`Repairs: ${space.repairCount.toLocaleString()} · Sales: ${space.salesCount.toLocaleString()} · Replacements: ${space.replacementCount.toLocaleString()} · Release Dates: ${space.releaseDateCount.toLocaleString()}`}
    >
      <div className="space-top">
        <strong>{space.totalRows.toLocaleString()}</strong>
        <span>rows · {formatBytes(space.estimatedBytes)}</span>
      </div>
      <div className="space-sub">
        <span>{space.repairCount.toLocaleString()} rep</span>
        <span>·</span>
        <span>{space.salesCount.toLocaleString()} sales</span>
        <span>·</span>
        <span>{space.replacementCount.toLocaleString()} repl</span>
      </div>
    </div>
  );
}
