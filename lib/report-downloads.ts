import {
  productAgeRows,
  productAgeTotals,
  type ProductAgeGrouping,
  type ProductAgeReport,
} from "./product-age-report";
import type { RankingKind, ReturnFilters } from "./report-return-filters";
import { returnDetailColumns, type ReturnDetailRow } from "./return-details";
import type { ReturnRankingsReport } from "./return-rankings";

export type TableValue = string | number | null;

export type DownloadTable = {
  title: string;
  headers: string[];
  rows: TableValue[][];
  percentFrom?: number;
  showTotals?: boolean;
};

export const rankingTitles: Record<RankingKind, string> = {
  problems: "Problems (Top 10)",
  parts: "Spare Parts (Top 10)",
};

export const reportQuantities = new Intl.NumberFormat("en-US");
export const reportPercentages = new Intl.NumberFormat("en-US", {
  style: "percent",
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

export function matrixDownloadTable(
  report: ProductAgeReport,
  grouping: ProductAgeGrouping,
  measure: "quantity" | "cumulative",
): DownloadTable {
  const byDistributor = grouping === "distributor";
  const cumulative = measure === "cumulative";
  const showTotals = !byDistributor;
  const totalKey = cumulative ? "totalRate" : "totalReturns";
  const months = Array.from({ length: report.lastMonth }, (_, index) => index + 1);
  const rows = productAgeRows(report, months);

  const tableRows: TableValue[][] = rows.map((row) => [
    row.label,
    row.sales,
    ...(showTotals ? [row[totalKey]] : []),
    ...row.cells.map((cell) => cell[measure] || null),
  ]);

  if (showTotals) {
    const totals = productAgeTotals(rows, months.length);
    tableRows.unshift([
      "Total",
      totals.sales,
      totals[totalKey],
      ...totals.months.map((cell) => cell[measure]),
    ]);
  }

  return {
    title: `Product Age ${cumulative ? "%" : "Qty"}${byDistributor ? " by Distributor" : ""}`,
    headers: [
      byDistributor ? "Distributor" : "Sales Month",
      byDistributor ? "Distributor Qty" : "Sales Qty",
      ...(showTotals ? ["Total"] : []),
      ...months.map((m) => `${m}m`),
    ],
    rows: tableRows,
    percentFrom: cumulative ? 2 : undefined,
    showTotals,
  };
}

export function rankingDownloadTable(
  report: ReturnRankingsReport,
  kind: RankingKind,
): DownloadTable {
  return {
    title: rankingTitles[kind],
    headers: [kind === "problems" ? "Category" : "Spare part", "SRs", "Sales %", "SR %"],
    rows: report[kind].map(({ label, count }) => [
      label,
      count,
      report.salesTotal ? count / report.salesTotal : null,
      report.srTotal ? count / report.srTotal : null,
    ]),
    percentFrom: 2,
  };
}

export function fullDetailsDownloadTable(rows: ReturnDetailRow[]): DownloadTable {
  return {
    title: "Full Details",
    headers: returnDetailColumns.map(([, label]) => label),
    rows: rows.map((row) => returnDetailColumns.map(([key]) => row[key])),
  };
}

function downloadFile(blob: Blob, prefix: string, title: string, extension: string) {
  const safeName = (name: string) =>
    name.replace(/[^\p{L}\p{N}().% -]+/gu, "-").trim().slice(0, 100);
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${safeName(prefix)} - ${safeName(title)}.${extension}`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function reportSubtitle(model: string, filters: ReturnFilters): string {
  return [
    model,
    filters.problem ? `Problem · ${filters.problem}` : "",
    filters.part ? `Spare part · ${filters.part}` : "",
  ]
    .filter(Boolean)
    .join("   |   ");
}

export async function downloadModelReportWorkbook(
  model: string,
  filters: ReturnFilters,
  tables: DownloadTable[],
): Promise<void> {
  const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
    const worker = new Worker("/write-report-workbook.js");
    worker.onmessage = ({ data }: MessageEvent<{ bytes?: ArrayBuffer; error?: string }>) => {
      worker.terminate();
      if (data.error || !data.bytes) {
        reject(new Error(data.error || "Could not create the Excel workbook."));
      } else {
        resolve(data.bytes);
      }
    };
    worker.onerror = () => {
      worker.terminate();
      reject(new Error("Could not create the Excel workbook."));
    };
    worker.postMessage({ subtitle: reportSubtitle(model, filters), tables });
  });

  downloadFile(
    new Blob([bytes], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }),
    model,
    "Product Age Report",
    "xlsx",
  );
}

export async function downloadSummaryWorkbook(
  subtitle: string,
  filenamePrefix: string,
  tables: DownloadTable[],
): Promise<void> {
  const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
    const worker = new Worker("/write-report-workbook.js");
    worker.onmessage = ({ data }: MessageEvent<{ bytes?: ArrayBuffer; error?: string }>) => {
      worker.terminate();
      if (data.error || !data.bytes) {
        reject(new Error(data.error || "Could not create the Excel workbook."));
      } else {
        resolve(data.bytes);
      }
    };
    worker.onerror = () => {
      worker.terminate();
      reject(new Error("Could not create the Excel workbook."));
    };
    worker.postMessage({ subtitle, tables });
  });

  downloadFile(
    new Blob([bytes], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }),
    filenamePrefix,
    "Model Summary",
    "xlsx",
  );
}

/**
 * Neutral-rate high-DPI PNG export for any IT matrix or ranking table
 * (matches Cellphone's downloadTablePng without yellow/pink threshold cells).
 */
export async function downloadTablePng(
  model: string,
  filters: ReturnFilters,
  table: DownloadTable,
): Promise<void> {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not create the PNG image.");

  const padding = 20;
  const lineHeight = 31;
  const tableTop = 74;

  const displayRows = table.rows.map((row) =>
    row.map((value, index) => {
      if (typeof value !== "number") return value ?? "";
      return (index >= (table.percentFrom ?? Infinity)
        ? reportPercentages
        : reportQuantities
      ).format(value);
    }),
  );

  ctx.font = "14px Segoe UI, sans-serif";
  const widths = table.headers.map((header, i) => {
    let width = ctx.measureText(header).width + 32;
    for (const row of displayRows) {
      width = Math.max(width, ctx.measureText(String(row[i] ?? "")).width + 24);
    }
    return Math.ceil(Math.max(i < 2 ? 104 : 62, Math.min(i === 0 ? 440 : 180, width)));
  });

  const tableWidth = widths.reduce((total, width) => total + width, 0);
  const width = tableWidth + padding * 2;
  const height = tableTop + (displayRows.length + 1) * lineHeight + padding;
  const scale = Math.min(
    2,
    16_384 / width,
    16_384 / height,
    Math.sqrt(32_000_000 / Math.max(1, width * height)),
  );

  canvas.width = Math.floor(width * scale);
  canvas.height = Math.floor(height * scale);
  ctx.scale(scale, scale);
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, height);

  ctx.fillStyle = "#182b35";
  ctx.font = "600 20px Segoe UI, sans-serif";
  ctx.fillText(table.title, padding, 28, tableWidth);

  ctx.font = "14px Segoe UI, sans-serif";
  ctx.fillStyle = "#516974";
  ctx.fillText(reportSubtitle(model, filters), padding, 53, tableWidth);

  [table.headers, ...displayRows].forEach((row, r) => {
    const y = tableTop + r * lineHeight;
    const totalRow = Boolean(table.showTotals && r === 1);
    ctx.fillStyle = totalRow ? "#dceee9" : r === 0 ? "#eaf1f3" : r % 2 ? "#fff" : "#f6f9fa";
    ctx.fillRect(padding, y, tableWidth, lineHeight);
    let x = padding;
    row.forEach((value, c) => {
      const totalColumn = Boolean(table.showTotals && c === 2);
      ctx.font = `${r === 0 || totalRow || totalColumn ? "600 " : ""}14px Segoe UI, sans-serif`;
      if (totalColumn && !totalRow) {
        ctx.fillStyle = "#eef6f3";
        ctx.fillRect(x, y, widths[c], lineHeight);
      }
      ctx.strokeStyle = "#dce5e8";
      ctx.strokeRect(x, y, widths[c], lineHeight);
      ctx.fillStyle = "#182b35";
      ctx.textAlign = c === 0 ? "left" : "right";
      ctx.fillText(
        String(value ?? ""),
        c === 0 ? x + 12 : x + widths[c] - 12,
        y + lineHeight / 2,
        widths[c] - 24,
      );
      x += widths[c];
    });
  });

  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((image) => {
      if (image) resolve(image);
      else reject(new Error("Could not create the PNG image."));
    }, "image/png"),
  );

  downloadFile(blob, model, table.title, "png");
}
