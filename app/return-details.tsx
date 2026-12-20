import { useMemo, useState } from "react";
import type { LocalDataset } from "@/lib/local-workbook-store";
import type { RecordFilters } from "@/lib/record-filters";
import {
  repairMatchesReturnFilters,
  type ReturnFilters,
} from "@/lib/report-return-filters";
import {
  buildReturnDetailsPage,
  returnDetailColumns,
  returnDetailPageSize,
  type ReturnDetailRow,
} from "@/lib/return-details";

export function ReturnDetails({
  model,
  dataset,
  workspaceFilters,
  filters,
  snapshotRows,
}: {
  model: string;
  dataset: LocalDataset | null;
  workspaceFilters: RecordFilters;
  filters: ReturnFilters;
  snapshotRows?: ReturnDetailRow[] | null;
}) {
  const [pageIndex, setPageIndex] = useState(0);

  const page = useMemo(() => {
    if (dataset) {
      return buildReturnDetailsPage(dataset, workspaceFilters, model, filters, pageIndex);
    }
    const base = (snapshotRows ?? []).filter((row) =>
      repairMatchesReturnFilters(
        {
          problems: row.problems,
          expert_found_problems: row.expert_found_problems,
          used_spare_parts: row.used_spare_parts,
        },
        filters,
      ),
    );
    const start = pageIndex * returnDetailPageSize;
    return {
      rows: base.slice(start, start + returnDetailPageSize),
      total: base.length,
      pageIndex,
      hasNext: start + returnDetailPageSize < base.length,
    };
  }, [dataset, workspaceFilters, model, filters, pageIndex, snapshotRows]);

  const firstRow = page.pageIndex * returnDetailPageSize + 1;
  const lastRow = firstRow + page.rows.length - 1;

  return (
    <section
      id="report-return-details"
      className="handset-age-table report-return-details"
      aria-labelledby="report-return-details-title"
    >
      <div className="handset-age-heading">
        <h4 id="report-return-details-title">Repair + Replacement Details</h4>
        <span className="muted small-note">
          {page.total.toLocaleString()} matching ticket{page.total === 1 ? "" : "s"}
        </span>
      </div>

      {page.rows.length === 0 ? (
        <p className="return-details-status muted" role="status">
          No repair or replacement records match this report.
        </p>
      ) : (
        <div
          className="table-wrap return-details-scroll"
          tabIndex={0}
          role="region"
          aria-label={`${model} repair and replacement records`}
        >
          <table aria-label="Repair + Replacement Details">
            <thead>
              <tr>
                {returnDetailColumns.map(([key, label]) => (
                  <th key={key} scope="col">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {page.rows.map((row) => (
                <tr key={`${row.record_type}-${row.id}`}>
                  <th scope="row" className="identifier">
                    {row.sr_no || "—"}
                  </th>
                  {returnDetailColumns.slice(1).map(([key]) => (
                    <td key={key}>{row[key] || "—"}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {page.hasNext || page.pageIndex > 0 ? (
        <div className="handset-age-pages return-details-pages">
          {page.rows.length > 0 ? (
            <span className="muted small-note" role="status">
              Records {firstRow.toLocaleString()}–{lastRow.toLocaleString()} of{" "}
              {page.total.toLocaleString()}
            </span>
          ) : null}
          <button
            type="button"
            className="secondary compact-btn"
            disabled={page.pageIndex === 0}
            onClick={() => setPageIndex((p) => Math.max(0, p - 1))}
          >
            Previous
          </button>
          <button
            type="button"
            className="secondary compact-btn"
            disabled={!page.hasNext}
            onClick={() => setPageIndex((p) => p + 1)}
          >
            Next
          </button>
        </div>
      ) : null}
    </section>
  );
}
