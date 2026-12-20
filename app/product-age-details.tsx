import { useMemo, useState } from "react";
import type { LocalDataset } from "@/lib/local-workbook-store";
import {
  buildProductAgeReport,
  productAgeRows,
  productAgeTotals,
  type ProductAgeGrouping,
  type ProductAgeReport,
} from "@/lib/product-age-report";
import type { RecordFilters } from "@/lib/record-filters";
import {
  downloadModelReportWorkbook,
  downloadTablePng,
  fullDetailsDownloadTable,
  matrixDownloadTable,
  rankingDownloadTable,
  reportPercentages,
  reportQuantities,
} from "@/lib/report-downloads";
import {
  emptyReturnFilters,
  rankingFilter,
  type RankingKind,
  type ReturnFilters,
} from "@/lib/report-return-filters";
import type { ModelSnapshotBundle } from "@/lib/report-snapshot";
import { collectAllReturnDetailRows } from "@/lib/return-details";
import {
  buildReturnRankingsReport,
  type ReturnRankingsReport,
} from "@/lib/return-rankings";
import { ReportDownloadButton } from "./report-download-button";
import { ReturnDetails } from "./return-details";
import { ReturnRankingPanel } from "./return-rankings";

const MONTHS_PER_PAGE = 24;

type ProductAgeDetailsProps = {
  model: string;
  dataset: LocalDataset | null;
  workspaceFilters: RecordFilters;
  snapshotBundle?: ModelSnapshotBundle | null;
};

export function ProductAgeDetails(props: ProductAgeDetailsProps) {
  const [showDistributors, setShowDistributors] = useState(false);
  const [showFullDetails, setShowFullDetails] = useState(false);
  const [filters, setFilters] = useState<ReturnFilters>(emptyReturnFilters);
  const hasFilters = Boolean(filters.problem || filters.part);

  function selectFilter(kind: RankingKind, label: string) {
    const field = rankingFilter[kind];
    setFilters((current) => ({
      ...current,
      [field]: current[field] === label ? "" : label,
    }));
  }

  return (
    <div className="handset-age-details">
      {hasFilters ? (
        <div className="report-active-filters" aria-label="Active report filters">
          {filters.problem ? <span className="filter-chip">Problem · {filters.problem}</span> : null}
          {filters.part ? <span className="filter-chip">Spare part · {filters.part}</span> : null}
          <button
            type="button"
            className="secondary compact-btn"
            onClick={() => setFilters(emptyReturnFilters)}
          >
            Clear filters
          </button>
        </div>
      ) : null}

      <ProductAgeTables
        {...props}
        grouping="month"
        filters={filters}
        onSelect={selectFilter}
      />

      <div className="handset-age-actions">
        <button
          type="button"
          className="secondary compact-btn"
          aria-expanded={showDistributors}
          aria-controls={showDistributors ? "report-product-age-distributors" : undefined}
          onClick={() => setShowDistributors((current) => !current)}
        >
          {showDistributors
            ? "Hide Product Age by Distributor"
            : "Show Product Age by Distributor"}
        </button>
        <button
          type="button"
          className="secondary compact-btn"
          aria-expanded={showFullDetails}
          aria-controls={showFullDetails ? "report-return-details" : undefined}
          onClick={() => setShowFullDetails((current) => !current)}
        >
          {showFullDetails ? "Hide Full Details" : "Show Full Details"}
        </button>
      </div>

      {showDistributors ? (
        <div id="report-product-age-distributors">
          <ProductAgeTables
            {...props}
            grouping="distributor"
            filters={filters}
            onSelect={selectFilter}
          />
        </div>
      ) : null}

      {showFullDetails ? (
        <ReturnDetails
          key={JSON.stringify([props.model, filters])}
          model={props.model}
          dataset={props.dataset}
          workspaceFilters={props.workspaceFilters}
          filters={filters}
          snapshotRows={props.snapshotBundle?.details ?? null}
        />
      ) : null}
    </div>
  );
}

function ProductAgeTables({
  model,
  dataset,
  workspaceFilters,
  snapshotBundle,
  grouping,
  filters,
  onSelect,
}: ProductAgeDetailsProps & {
  grouping: ProductAgeGrouping;
  filters: ReturnFilters;
  onSelect: (kind: RankingKind, label: string) => void;
}) {
  const byDistributor = grouping === "distributor";
  const [page, setPage] = useState(0);
  const [picker, setPicker] = useState<RankingKind | null>(null);
  const hasReturnFilters = Boolean(filters.problem || filters.part);

  const report: ProductAgeReport | null = useMemo(() => {
    if (dataset) {
      return buildProductAgeReport(dataset, workspaceFilters, model, filters, grouping);
    }
    if (!snapshotBundle) return null;
    return byDistributor ? snapshotBundle.ageByDistributor : snapshotBundle.ageByMonth;
  }, [dataset, workspaceFilters, model, filters, grouping, snapshotBundle, byDistributor]);

  const rankings: ReturnRankingsReport | null = useMemo(() => {
    if (byDistributor) return null;
    if (dataset) {
      return buildReturnRankingsReport(dataset, workspaceFilters, model, filters);
    }
    return snapshotBundle?.rankings ?? null;
  }, [byDistributor, dataset, workspaceFilters, model, filters, snapshotBundle]);

  const lastMonth = report?.lastMonth ?? 1;
  const hasReport = Boolean(report?.cohorts.length);
  const lastPage = Math.floor((lastMonth - 1) / MONTHS_PER_PAGE);
  const currentPage = Math.min(page, lastPage);
  const start = currentPage * MONTHS_PER_PAGE + 1;
  const end = Math.min(start + MONTHS_PER_PAGE - 1, lastMonth);
  const months = Array.from({ length: end - start + 1 }, (_, offset) => start + offset);
  const rows = report ? productAgeRows(report, months) : [];
  const totals = byDistributor ? null : productAgeTotals(rows, months.length);

  async function downloadExcel() {
    if (!report || !rankings) return;
    const distributorReport = dataset
      ? buildProductAgeReport(dataset, workspaceFilters, model, filters, "distributor")
      : snapshotBundle?.ageByDistributor ?? { lastMonth: 1, cohorts: [] };
    const detailRows = dataset
      ? collectAllReturnDetailRows(dataset, workspaceFilters, model, filters)
      : snapshotBundle?.details ?? [];

    await downloadModelReportWorkbook(model, filters, [
      matrixDownloadTable(report, "month", "quantity"),
      matrixDownloadTable(report, "month", "cumulative"),
      rankingDownloadTable(rankings, "problems"),
      rankingDownloadTable(rankings, "parts"),
      matrixDownloadTable(distributorReport, "distributor", "quantity"),
      matrixDownloadTable(distributorReport, "distributor", "cumulative"),
      fullDetailsDownloadTable(detailRows),
    ]);
  }

  function rankingPanel(kind: RankingKind) {
    return (
      <ReturnRankingPanel
        kind={kind}
        model={model}
        dataset={dataset}
        workspaceFilters={workspaceFilters}
        report={rankings}
        filters={filters}
        pickerOpen={picker === kind}
        onTogglePicker={() => setPicker((current) => (current === kind ? null : kind))}
        onSelect={(label) => {
          setPicker(null);
          onSelect(kind, label);
        }}
      />
    );
  }

  function matrix(measure: "quantity" | "cumulative") {
    const cumulative = measure === "cumulative";
    const totalKey = cumulative ? "totalRate" : "totalReturns";
    const format = cumulative ? reportPercentages : reportQuantities;
    const title = `Product Age ${cumulative ? "%" : "Qty"}${byDistributor ? " by Distributor" : ""}`;
    const totalColumnHint = cumulative
      ? "Total return rate across all product ages"
      : "Total returns across all product ages";
    const formatTotal = (value: number | null) => (value === null ? "—" : format.format(value));

    return (
      <div className="handset-age-table">
        <div className="handset-age-heading">
          <div className="handset-age-heading-title">
            <h4>{title}</h4>
            <ReportDownloadButton
              format="png"
              label={`Download ${title} PNG`}
              disabled={!report}
              onDownload={async () => {
                if (report) {
                  await downloadTablePng(model, filters, matrixDownloadTable(report, grouping, measure));
                }
              }}
            />
          </div>
          {cumulative && !byDistributor ? (
            <span className="muted small-note">Neutral age rates</span>
          ) : null}
        </div>

        <div
          className="table-wrap handset-age-scroll"
          tabIndex={0}
          role="region"
          aria-label={`${model} ${title}`}
        >
          <table
            aria-label={title}
            className={`cohort-matrix-table${totals ? " handset-age-with-totals" : ""}`}
          >
            <thead>
              <tr>
                <th scope="col" className="sticky-col">
                  {byDistributor ? "Distributor" : "Sales Month"}
                </th>
                <th scope="col" className="num">
                  {byDistributor ? "Distributor Qty" : "Sales Qty"}
                </th>
                {totals ? (
                  <th
                    scope="col"
                    className="num handset-age-total-column"
                    title={totalColumnHint}
                  >
                    Total
                  </th>
                ) : null}
                {months.map((month) => (
                  <th key={month} scope="col" className="num">
                    {month}m
                  </th>
                ))}
              </tr>
              {totals ? (
                <tr className="handset-age-total-row">
                  <th scope="row" className="sticky-col">
                    Total
                  </th>
                  <td className="num">{reportQuantities.format(totals.sales)}</td>
                  <td className="num">{formatTotal(totals[totalKey])}</td>
                  {totals.months.map((cell, index) => (
                    <td key={months[index]} className="num">
                      {formatTotal(cell[measure])}
                    </td>
                  ))}
                </tr>
              ) : null}
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.label}>
                  <th scope="row" className="sticky-col">
                    {row.label}
                  </th>
                  <td className="num">{reportQuantities.format(row.sales)}</td>
                  {totals ? (
                    <td className="num handset-age-total-column">
                      {formatTotal(row[totalKey])}
                    </td>
                  ) : null}
                  {row.cells.map((cell, index) => {
                    const month = months[index];
                    const value = cell[measure];
                    const display = value ? format.format(value) : "";
                    return (
                      <td key={month} className="num">
                        {display}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  const quantityTable = !hasReport ? (
    <p className="handset-age-status muted">
      {byDistributor
        ? `No sales with a distributor for ${model}.`
        : `No saved sales slots for ${model}. Import Model Release Dates and run Calculate Slots in Workflow & Filters.`}
    </p>
  ) : (
    matrix("quantity")
  );

  return (
    <div
      className="handset-age-subpanel"
      role="region"
      aria-label={`${model} product age${byDistributor ? " by distributor" : ""}`}
    >
      <div className="handset-age-toolbar">
        <p className="muted small-note">
          {byDistributor
            ? "Distributor Qty counts sales per distributor. Percentages are cumulative."
            : "Rows group sales by month after model release. Columns show product age at repair. Percentages are cumulative."}
          {!dataset && hasReturnFilters
            ? " (Cross-filtering matrices requires local workbook data; snapshot matrices show unfiltered totals.)"
            : ""}
        </p>
        {!byDistributor ? (
          <ReportDownloadButton
            format="excel"
            label={`Download ${model} Excel`}
            disabled={!report || !rankings}
            onDownload={downloadExcel}
          />
        ) : null}
      </div>

      {hasReport && lastPage > 0 ? (
        <div className="handset-age-pages">
          <span className="muted small-note">
            Product months {start}–{end} of {lastMonth}
          </span>
          <button
            type="button"
            className="secondary compact-btn"
            disabled={currentPage === 0}
            onClick={() => setPage(currentPage - 1)}
          >
            Previous months
          </button>
          <button
            type="button"
            className="secondary compact-btn"
            disabled={currentPage === lastPage}
            onClick={() => setPage(currentPage + 1)}
          >
            Next months
          </button>
        </div>
      ) : null}

      {byDistributor ? (
        <>
          {quantityTable}
          {hasReport ? matrix("cumulative") : null}
        </>
      ) : (
        <>
          <div className="handset-age-matrix-layout">
            {rankingPanel("problems")}
            {quantityTable}
          </div>
          <div className="handset-age-matrix-layout">
            {rankingPanel("parts")}
            {hasReport ? matrix("cumulative") : null}
          </div>
        </>
      )}
    </div>
  );
}
