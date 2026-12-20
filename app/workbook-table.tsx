import { useCallback, useEffect, useState } from "react";
import {
  fields,
  slotFields,
  workbookTypes,
  type ImportKind,
  type WorkbookRow,
} from "@/lib/fields";
import { loadLocalDataset, queryLocalWorkbookPage } from "@/lib/local-workbook-store";
import type { RecordFilters } from "@/lib/record-filters";
import { useFirebaseAuth } from "./firebase-provider";

const SALES_TABLE_COLUMNS: readonly [string, string][] = [
  ["serial_no", "SL No"],
  ["product", "Product"],
  ["model", "Model"],
  ["sale_date", "Sale Date"],
  ["distributor_name", "Distributor"],
  ["sales_slot", "Sales Slot"],
  ["repair_slot", "Repair Slot"],
  ["age_slot", "Age Slot"],
];

export function WorkbookTable({
  kind,
  filters,
  revision,
}: {
  kind: ImportKind;
  filters: RecordFilters;
  revision: number;
}) {
  const { user } = useFirebaseAuth();
  const config = workbookTypes[kind];
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<WorkbookRow[]>([]);
  const [nextCursor, setNextCursor] = useState<number | null>(null);
  const [totalMatched, setTotalMatched] = useState(0);
  const [loading, setLoading] = useState(false);
  const [selectedRow, setSelectedRow] = useState<WorkbookRow | null>(null);

  const loadPage = useCallback(
    async (searchTerm: string, before: number | null, append: boolean) => {
      setLoading(true);
      try {
        const dataset = await loadLocalDataset(user.uid);
        const page = queryLocalWorkbookPage(dataset, kind, {
          query: searchTerm,
          before,
          filters,
          limit: 50,
        });
        setRows((prev) => (append ? [...prev, ...page.rows] : page.rows));
        setNextCursor(page.next);
        setTotalMatched(page.totalMatched);
      } finally {
        setLoading(false);
      }
    },
    [user.uid, kind, filters],
  );

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (!cancelled) {
        void loadPage(query, null, false);
      }
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, revision, loadPage]);

  const columns: readonly [string, string][] =
    kind === "sales"
      ? SALES_TABLE_COLUMNS
      : config.visible.map((key) => {
          const match = config.fields.find(([fKey]) => fKey === key);
          return [key, match ? match[1] : key];
        });

  return (
    <div className="workbook-table-block">
      <div className="table-toolbar">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={`Search ${config.name.toLowerCase()} by ${config.searchHint}`}
          aria-label={`Search ${config.name} rows`}
        />
        <span className="muted table-count">
          Showing {rows.length.toLocaleString()} of {totalMatched.toLocaleString()} matching rows
        </span>
      </div>

      {rows.length === 0 ? (
        <p className="muted empty-note">
          {loading
            ? `Loading ${config.name.toLowerCase()} rows...`
            : `No ${config.name.toLowerCase()} rows match the current filter or search.`}
        </p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                {columns.map(([key, label]) => (
                  <th key={key}>{label}</th>
                ))}
                {kind === "sales" ? <th>Matched Repair</th> : null}
                <th>Source</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr
                  key={`${kind}-${row.id}`}
                  className="clickable-row"
                  onClick={() => setSelectedRow(row)}
                >
                  {columns.map(([key]) => {
                    const value = (row as Record<string, unknown>)[key];
                    return <td key={key}>{value ? String(value) : "—"}</td>;
                  })}
                  {kind === "sales" ? (
                    <td>
                      {row.matched_repair
                        ? row.matched_repair.sr_no ||
                          row.matched_repair.barcode ||
                          `#${row.matched_repair.id}`
                        : "—"}
                    </td>
                  ) : null}
                  <td className="muted-cell">
                    {row.source_path.split(/[/\\]/).at(-1)} #{row.source_row}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {nextCursor !== null ? (
        <div className="table-more">
          <button
            type="button"
            className="secondary"
            disabled={loading}
            onClick={() => void loadPage(query, nextCursor, true)}
          >
            {loading ? "Loading..." : "Load more rows"}
          </button>
        </div>
      ) : null}

      {selectedRow ? (
        <div className="modal-backdrop" role="presentation" onClick={() => setSelectedRow(null)}>
          <div
            className="modal-card modal-wide"
            role="dialog"
            aria-modal="true"
            aria-labelledby="row-detail-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-head">
              <h3 id="row-detail-title">
                {config.name} Record #{selectedRow.id}
              </h3>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setSelectedRow(null)}
                aria-label="Close record details"
              >
                ×
              </button>
            </div>
            <p className="muted">
              Source: {selectedRow.source_path} (row {selectedRow.source_row}
              {selectedRow.source_sheet ? `, sheet ${selectedRow.source_sheet}` : ""})
            </p>
            <dl className="detail-grid">
              {config.fields.map(([key, label]) => {
                const value = (selectedRow as Record<string, unknown>)[key];
                return (
                  <div key={key} className="detail-item">
                    <dt>{label}</dt>
                    <dd>{value ? String(value) : "—"}</dd>
                  </div>
                );
              })}
              {kind === "sales"
                ? slotFields.map(([key, label]) => (
                    <div key={key} className="detail-item">
                      <dt>{label}</dt>
                      <dd>{selectedRow[key] || "—"}</dd>
                    </div>
                  ))
                : null}
            </dl>

            {kind === "sales" && selectedRow.matched_repair ? (
              <div className="matched-repair-box">
                <h4>Matched Repair Record (#{selectedRow.matched_repair.id})</h4>
                <dl className="detail-grid">
                  {fields.map(([key, label]) => {
                    const val = selectedRow.matched_repair?.[key];
                    if (!val) return null;
                    return (
                      <div key={key} className="detail-item">
                        <dt>{label}</dt>
                        <dd>{val}</dd>
                      </div>
                    );
                  })}
                </dl>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
