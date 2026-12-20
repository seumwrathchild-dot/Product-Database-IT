import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  CloudDownload,
  CloudUpload,
  Copy,
  Download,
  FolderCog,
  FolderPlus,
  Merge,
  RefreshCw,
  RotateCcw,
  Wrench,
} from "lucide-react";
import { generateNightlyAppsScript } from "@/lib/apps-script-generator";
import { formatFirestoreErrorMessage } from "@/lib/firestore-errors";
import {
  saveDriveLinkToFirestore,
  type WorkspaceDriveLinks,
} from "@/lib/firestore-store";
import {
  createDriveFolder,
  downloadDriveJsonFile,
  DriveAuthError,
  extractDriveFolderId,
  listDriveSnapshotFiles,
  normalizeDriveUrl,
  uploadDriveJsonSnapshot,
  type DriveSnapshotFileMeta,
} from "@/lib/google-drive";
import { loadLocalDataset, type LocalDataset } from "@/lib/local-workbook-store";
import {
  buildModelReport,
  defaultReleaseYears,
  type ModelReportRow,
} from "@/lib/model-report";
import { buildProductAgeReport } from "@/lib/product-age-report";
import type { RecordFilters } from "@/lib/record-filters";
import { normalizeModelLookup, type ReleaseDateRow } from "@/lib/release-dates";
import { downloadSummaryWorkbook } from "@/lib/report-downloads";
import { emptyReturnFilters } from "@/lib/report-return-filters";
import {
  clearCachedActiveSnapshot,
  DEFAULT_RECENT_DELTA_FILENAME,
  DEFAULT_SNAPSHOT_FILENAME,
  DEFAULT_SNAPSHOT_FOLDER_NAME,
  isRecentDeltaSnapshotObject,
  loadCachedActiveSnapshot,
  parseRecentDeltaSnapshotJson,
  parseReportSnapshotJson,
  REPORT_SNAPSHOT_VERSION,
  saveCachedActiveSnapshot,
  serializeReportSnapshot,
  type ActiveDriveSnapshot,
  type ModelSnapshotBundle,
  type ReportSnapshotV1,
} from "@/lib/report-snapshot";
import {
  buildBaseMonthlySlices,
  mergeSnapshotWithRecentDelta,
} from "@/lib/report-snapshot-merge";
import { collectAllReturnDetailRows } from "@/lib/return-details";
import { buildReturnRankingsReport } from "@/lib/return-rankings";
import { useFirebaseAuth } from "./firebase-provider";
import { ProductAgeDetails } from "./product-age-details";
import { ReportDownloadButton } from "./report-download-button";

const numbers = new Intl.NumberFormat("en-US");
const percent = new Intl.NumberFormat("en-US", {
  style: "percent",
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});
const timestampFormat = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
});

type PendingSavePreview = {
  folderId: string;
  folderName: string;
  fileName: string;
  existingFile: DriveSnapshotFileMeta | null;
  snapshot: ReportSnapshotV1;
  jsonContent: string;
};

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "Unknown time";
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso;
  return timestampFormat.format(new Date(parsed));
}

function normalizeProductMergeKey(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

function loadProductMerges(uid: string): Record<string, string> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(`product-db-it:product-merges:v1:${uid}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const clean: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string" && v.trim()) {
        clean[normalizeProductMergeKey(k)] = v.trim();
      }
    }
    return clean;
  } catch {
    return {};
  }
}

function saveProductMerges(uid: string, merges: Record<string, string>): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(`product-db-it:product-merges:v1:${uid}`, JSON.stringify(merges));
  } catch {
    // Ignore storage errors
  }
}

function loadAfterSalesProducts(uid: string): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(`product-db-it:after-sales-products:v1:${uid}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return [
      ...new Set(
        parsed
          .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
          .map((v) => normalizeProductMergeKey(v)),
      ),
    ];
  } catch {
    return [];
  }
}

function saveAfterSalesProducts(uid: string, keys: string[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      `product-db-it:after-sales-products:v1:${uid}`,
      JSON.stringify(keys),
    );
  } catch {
    // Ignore storage errors
  }
}

export function ReportsWorkspace({
  filters,
  releaseDates,
  useFirstSalesDateAsReleaseDate,
  driveLinks,
  slotsUpdatedAt,
  revision,
  onSnapshotUrlSaved,
}: {
  filters: RecordFilters;
  releaseDates: ReleaseDateRow[];
  useFirstSalesDateAsReleaseDate: boolean;
  driveLinks: WorkspaceDriveLinks;
  slotsUpdatedAt: string | null;
  revision: number;
  onSnapshotUrlSaved: (url: string | null) => void;
}) {
  const { user, driveAccessToken, connectGoogleDrive, clearDriveToken } = useFirebaseAuth();
  const [dataset, setDataset] = useState<LocalDataset | null>(null);
  const [activeSnapshot, setActiveSnapshot] = useState<ActiveDriveSnapshot | null>(() =>
    loadCachedActiveSnapshot(user.uid),
  );
  const [selectedYears, setSelectedYears] = useState<string[]>([...defaultReleaseYears]);
  const [includeNoReleaseDate, setIncludeNoReleaseDate] = useState(true);
  const [selectedProduct, setSelectedProduct] = useState<string>("");
  const [expandedProducts, setExpandedProducts] = useState<Set<string>>(() => new Set());
  const [expandedModel, setExpandedModel] = useState<string | null>(null);
  const [productMerges, setProductMerges] = useState<Record<string, string>>(() =>
    loadProductMerges(user.uid),
  );
  const [mergeDialogOpen, setMergeDialogOpen] = useState(false);
  const [mergeSelection, setMergeSelection] = useState<string[]>([]);
  const [mergeTargetName, setMergeTargetName] = useState("");
  const [afterSalesProducts, setAfterSalesProducts] = useState<string[]>(() =>
    loadAfterSalesProducts(user.uid),
  );
  const [afterSalesDialogOpen, setAfterSalesDialogOpen] = useState(false);
  const [afterSalesDraft, setAfterSalesDraft] = useState<string[]>([]);

  function toggleProductGroup(productName: string) {
    setExpandedProducts((prev) => {
      const next = new Set(prev);
      if (next.has(productName)) next.delete(productName);
      else next.add(productName);
      return next;
    });
  }

  function updateProductMerges(next: Record<string, string>) {
    setProductMerges(next);
    saveProductMerges(user.uid, next);
  }

  function updateAfterSalesProducts(nextKeys: string[]) {
    const unique = [...new Set(nextKeys.map((k) => normalizeProductMergeKey(k)).filter(Boolean))];
    setAfterSalesProducts(unique);
    saveAfterSalesProducts(user.uid, unique);
  }

  const [busyAction, setBusyAction] = useState<
    "" | "save-prepare" | "save-upload" | "load-list" | "load-file" | "refresh" | "folder"
  >("");
  const [snapshotNotice, setSnapshotNotice] = useState("");
  const [snapshotError, setSnapshotError] = useState("");

  // Separate Snapshot Folder dialog
  const [folderDialogOpen, setFolderDialogOpen] = useState(false);
  const [folderDraft, setFolderDraft] = useState(driveLinks.snapshotDriveUrl ?? "");
  const [folderDialogError, setFolderDialogError] = useState("");
  const [afterFolderAction, setAfterFolderAction] = useState<"" | "save" | "load" | "refresh">("");

  // Mandatory confirmation dialog before writing/overwriting Google Drive snapshot
  const [pendingSave, setPendingSave] = useState<PendingSavePreview | null>(null);

  // Choose Snapshot picker dialog
  const [loadDialogOpen, setLoadDialogOpen] = useState(false);
  const [loadFolderName, setLoadFolderName] = useState("");
  const [availableSnapshots, setAvailableSnapshots] = useState<DriveSnapshotFileMeta[]>([]);

  // Nightly Apps Script dialog
  const [scriptDialogOpen, setScriptDialogOpen] = useState(false);
  const [scriptRunHour, setScriptRunHour] = useState(2);
  const [copiedScript, setCopiedScript] = useState(false);

  const yearPickerRef = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    let active = true;
    void loadLocalDataset(user.uid).then((ds) => {
      if (active) setDataset(ds);
    });
    return () => {
      active = false;
    };
  }, [user.uid, revision]);

  useEffect(() => {
    function dismissOutside(event: PointerEvent) {
      const picker = yearPickerRef.current;
      if (picker?.open && event.target instanceof Node && !picker.contains(event.target)) {
        picker.open = false;
      }
    }
    document.addEventListener("pointerdown", dismissOutside);
    return () => document.removeEventListener("pointerdown", dismissOutside);
  }, []);

  const hasLocalData = Boolean(
    dataset && (dataset.sales.length > 0 || dataset.repairs.length > 0),
  );
  const showingSnapshot = Boolean(activeSnapshot);

  const liveModelReport = useMemo(() => {
    if (!dataset) return null;
    return buildModelReport(dataset, releaseDates, filters, useFirstSalesDateAsReleaseDate);
  }, [dataset, releaseDates, filters, useFirstSalesDateAsReleaseDate]);

  const activeModelReport = useMemo(
    () =>
      showingSnapshot
        ? activeSnapshot!.snapshot.modelReport
        : liveModelReport ?? { asOfDate: "", products: [], years: [], rows: [] },
    [showingSnapshot, activeSnapshot, liveModelReport],
  );

  const mergedReport = useMemo(() => {
    const resolveProduct = (raw: string): string => {
      const cleaned = raw.trim().replace(/\s+/g, " ") || "Uncategorized";
      const key = normalizeProductMergeKey(cleaned);
      return productMerges[key] ?? cleaned;
    };
    const canonicalLabels = new Map<string, string>();
    const rows = activeModelReport.rows.map((row) => {
      const mapped = resolveProduct(row.product);
      const key = normalizeProductMergeKey(mapped);
      const existing = canonicalLabels.get(key);
      const display = existing ?? mapped;
      if (!existing) canonicalLabels.set(key, display);
      return display === row.product ? row : { ...row, product: display };
    });
    const products = [...new Set(rows.map((r) => r.product))].sort((a, b) => a.localeCompare(b));
    return {
      ...activeModelReport,
      products,
      rows,
    };
  }, [activeModelReport, productMerges]);

  const allYears = useMemo(() => {
    const merged = new Set<string>([...defaultReleaseYears, ...mergedReport.years]);
    return [...merged].sort().reverse();
  }, [mergedReport.years]);

  const afterSalesSet = useMemo(() => new Set(afterSalesProducts), [afterSalesProducts]);

  const selectableProducts = useMemo(() => {
    if (afterSalesSet.size === 0) return mergedReport.products;
    return mergedReport.products.filter((p) => afterSalesSet.has(normalizeProductMergeKey(p)));
  }, [mergedReport.products, afterSalesSet]);

  const filteredRows = useMemo(() => {
    const yearSet = new Set(selectedYears);
    return mergedReport.rows.filter((row) => {
      const productKey = normalizeProductMergeKey(row.product);
      if (afterSalesSet.size > 0 && !afterSalesSet.has(productKey)) {
        return false;
      }
      if (
        selectedProduct &&
        productKey !== normalizeProductMergeKey(selectedProduct)
      ) {
        return false;
      }
      if (!row.releaseDate) {
        return includeNoReleaseDate;
      }
      if (selectedYears.length === 0) return includeNoReleaseDate;
      return yearSet.has(row.releaseDate.slice(0, 4));
    });
  }, [mergedReport.rows, afterSalesSet, selectedProduct, selectedYears, includeNoReleaseDate]);

  const groupedByProduct = useMemo(() => {
    const map = new Map<string, ModelReportRow[]>();
    for (const row of filteredRows) {
      const list = map.get(row.product) ?? [];
      list.push(row);
      map.set(row.product, list);
    }
    return [...map.entries()]
      .map(([name, list]): [string, ModelReportRow[]] => [
        name,
        [...list].sort((a, b) => b.sales - a.sales || a.model.localeCompare(b.model)),
      ])
      .sort((a, b) => a[0].localeCompare(b[0]));
  }, [filteredRows]);

  const activeMergeGroups = useMemo(() => {
    const byTarget = new Map<string, string[]>();
    for (const [srcKey, target] of Object.entries(productMerges)) {
      const list = byTarget.get(target) ?? [];
      list.push(srcKey);
      byTarget.set(target, list);
    }
    return [...byTarget.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [productMerges]);

  const grandTotals = useMemo(() => {
    let sales = 0;
    let repairs = 0;
    let replacements = 0;
    for (const row of filteredRows) {
      sales += row.sales;
      repairs += row.repairs;
      replacements += row.replacements;
    }
    return {
      sales,
      repairs,
      replacements,
      returnRate: sales > 0 ? repairs / sales : null,
    };
  }, [filteredRows]);

  const sourceFolderIds = useMemo(() => {
    const entries: { label: string; id: string }[] = [];
    const repairId = driveLinks.repairDriveUrl
      ? extractDriveFolderId(driveLinks.repairDriveUrl)
      : null;
    if (repairId) entries.push({ label: "Repair", id: repairId });
    const salesId = driveLinks.salesDriveUrl
      ? extractDriveFolderId(driveLinks.salesDriveUrl)
      : null;
    if (salesId) entries.push({ label: "Sales", id: salesId });
    const replId = driveLinks.replacementDriveUrl
      ? extractDriveFolderId(driveLinks.replacementDriveUrl)
      : null;
    if (replId) entries.push({ label: "Replacement", id: replId });
    return entries;
  }, [driveLinks.repairDriveUrl, driveLinks.salesDriveUrl, driveLinks.replacementDriveUrl]);

  const generatedAppsScript = useMemo(() => {
    return generateNightlyAppsScript({
      repairDriveUrl: driveLinks.repairDriveUrl,
      salesDriveUrl: driveLinks.salesDriveUrl,
      replacementDriveUrl: driveLinks.replacementDriveUrl,
      snapshotDriveUrl: driveLinks.snapshotDriveUrl,
      releaseDates,
      runHour: scriptRunHour,
      useFirstSalesDateAsReleaseDate,
      viewPreferences: {
        productMerges,
        afterSalesProducts,
        selectedProduct,
      },
    });
  }, [
    driveLinks,
    releaseDates,
    scriptRunHour,
    useFirstSalesDateAsReleaseDate,
    productMerges,
    afterSalesProducts,
    selectedProduct,
  ]);

  const withDriveToken = useCallback(
    async <T,>(operation: (token: string) => Promise<T>): Promise<T> => {
      let token = driveAccessToken;
      if (!token) token = await connectGoogleDrive();
      if (!token) {
        throw new Error("Google Drive sign-in was cancelled.");
      }
      try {
        return await operation(token);
      } catch (error) {
        if (error instanceof DriveAuthError) {
          clearDriveToken();
          const refreshed = await connectGoogleDrive();
          if (!refreshed) throw new Error("Google Drive re-authorization was cancelled.");
          return operation(refreshed);
        }
        throw error;
      }
    },
    [driveAccessToken, connectGoogleDrive, clearDriveToken],
  );

  function openFolderDialog(nextAction: "" | "save" | "load" | "refresh" = "") {
    setAfterFolderAction(nextAction);
    setFolderDraft(driveLinks.snapshotDriveUrl ?? "");
    setFolderDialogError("");
    setFolderDialogOpen(true);
  }

  function buildLocalSnapshot(): ReportSnapshotV1 {
    if (!dataset || !liveModelReport) {
      throw new Error("Load local IT workbooks first before building a report snapshot.");
    }
    const modelsByKey: Record<string, ModelSnapshotBundle> = {};
    for (const row of liveModelReport.rows.slice(0, 150)) {
      const key = normalizeModelLookup(row.model);
      modelsByKey[key] = {
        ageByMonth: buildProductAgeReport(dataset, filters, row.model, emptyReturnFilters, "month"),
        ageByDistributor: buildProductAgeReport(
          dataset,
          filters,
          row.model,
          emptyReturnFilters,
          "distributor",
        ),
        rankings: buildReturnRankingsReport(dataset, filters, row.model, emptyReturnFilters),
        details: collectAllReturnDetailRows(dataset, filters, row.model, emptyReturnFilters).slice(
          0,
          500,
        ),
      };
    }

    const { monthlyByModel, recentSlices } = buildBaseMonthlySlices(
      dataset,
      releaseDates,
      filters,
      useFirstSalesDateAsReleaseDate,
      4,
    );

    return {
      version: REPORT_SNAPSHOT_VERSION,
      domain: "product-database-it",
      generatedAt: new Date().toISOString(),
      generatedBy: "web-app",
      asOfDate: liveModelReport.asOfDate,
      slotsUpdatedAt,
      filters,
      counts: {
        repairs: dataset.repairs.length,
        sales: dataset.sales.length,
        replacements: dataset.replacements.length,
        releaseDates: releaseDates.length,
      },
      modelReport: liveModelReport,
      modelsByKey,
      monthlyByModel,
      recentSlices,
      viewPreferences: {
        productMerges,
        afterSalesProducts,
        selectedProduct,
      },
    };
  }

  function applySnapshotViewPreferences(snapshot: ReportSnapshotV1) {
    const prefs = snapshot.viewPreferences;
    if (!prefs) return;
    updateProductMerges(prefs.productMerges);
    updateAfterSalesProducts(prefs.afterSalesProducts);
    setSelectedProduct(prefs.selectedProduct);
  }

  async function prepareSaveSnapshot(targetUrl = driveLinks.snapshotDriveUrl) {
    if (busyAction) return;
    if (!targetUrl) {
      openFolderDialog("save");
      return;
    }
    if (!hasLocalData) {
      setSnapshotError("Load Repair, Sales, or Replacement workbooks before saving a snapshot.");
      return;
    }
    setBusyAction("save-prepare");
    setSnapshotError("");
    setSnapshotNotice("");
    try {
      const snapshot = buildLocalSnapshot();
      const listing = await withDriveToken((token) => listDriveSnapshotFiles(targetUrl, token));
      const existingFile =
        listing.files.find(
          (file) => file.name.toLowerCase() === DEFAULT_SNAPSHOT_FILENAME.toLowerCase(),
        ) ?? null;
      const jsonContent = serializeReportSnapshot(snapshot);
      setPendingSave({
        folderId: listing.folderId,
        folderName: listing.folderName,
        fileName: DEFAULT_SNAPSHOT_FILENAME,
        existingFile,
        snapshot,
        jsonContent,
      });
    } catch (error) {
      setSnapshotError(
        formatFirestoreErrorMessage(error, "Could not prepare report snapshot for Google Drive."),
      );
    } finally {
      setBusyAction("");
    }
  }

  async function confirmUploadSnapshot() {
    if (!pendingSave || busyAction) return;
    setBusyAction("save-upload");
    setSnapshotError("");
    try {
      const uploaded = await withDriveToken((token) =>
        uploadDriveJsonSnapshot({
          folderId: pendingSave.folderId,
          fileName: pendingSave.fileName,
          existingFileId: pendingSave.existingFile?.id ?? null,
          jsonContent: pendingSave.jsonContent,
          accessToken: token,
        }),
      );
      if (activeSnapshot) {
        const refreshed: ActiveDriveSnapshot = {
          fileId: uploaded.id,
          fileName: uploaded.name,
          folderName: pendingSave.folderName,
          modifiedTime: uploaded.modifiedTime,
          snapshot: pendingSave.snapshot,
          source: "drive",
        };
        saveCachedActiveSnapshot(user.uid, refreshed);
        setActiveSnapshot(refreshed);
      }
      setSnapshotNotice(
        `${pendingSave.existingFile ? "Updated" : "Saved"} ${uploaded.name} (${formatFileSize(uploaded.size)}) in folder "${pendingSave.folderName}".`,
      );
      setPendingSave(null);
    } catch (error) {
      setSnapshotError(
        formatFirestoreErrorMessage(error, "Could not upload report snapshot to Google Drive."),
      );
    } finally {
      setBusyAction("");
    }
  }

  async function openLoadSnapshotDialog(targetUrl = driveLinks.snapshotDriveUrl) {
    if (busyAction) return;
    if (!targetUrl) {
      openFolderDialog("load");
      return;
    }
    setBusyAction("load-list");
    setSnapshotError("");
    setSnapshotNotice("");
    try {
      const listing = await withDriveToken((token) => listDriveSnapshotFiles(targetUrl, token));
      setLoadFolderName(listing.folderName);
      setAvailableSnapshots(
        [...listing.files].sort((a, b) =>
          (b.modifiedTime ?? "").localeCompare(a.modifiedTime ?? ""),
        ),
      );
      setLoadDialogOpen(true);
    } catch (error) {
      setSnapshotError(
        formatFirestoreErrorMessage(error, "Could not read your Google Drive snapshot folder."),
      );
    } finally {
      setBusyAction("");
    }
  }

  async function mergeWithDeltaIfPresent(
    baseSnapshot: ReportSnapshotV1,
    files: DriveSnapshotFileMeta[],
    token: string,
    explicitDeltaFile?: DriveSnapshotFileMeta,
  ): Promise<{ merged: ReportSnapshotV1; deltaNotice: string }> {
    const deltaFile =
      explicitDeltaFile ??
      files.find(
        (f) => f.name.toLowerCase() === DEFAULT_RECENT_DELTA_FILENAME.toLowerCase(),
      ) ??
      null;
    if (!deltaFile) {
      return { merged: baseSnapshot, deltaNotice: "" };
    }
    try {
      const deltaRaw = await downloadDriveJsonFile(deltaFile.id, token);
      const delta = parseRecentDeltaSnapshotJson(deltaRaw);
      const merged = mergeSnapshotWithRecentDelta(baseSnapshot, delta, deltaFile.name);
      return {
        merged,
        deltaNotice: ` + nightly ${delta.monthsScanned}m delta (${delta.windowStart} to ${delta.windowEnd}, zero overlap)`,
      };
    } catch {
      return { merged: baseSnapshot, deltaNotice: "" };
    }
  }

  async function loadSelectedSnapshot(file: DriveSnapshotFileMeta) {
    if (busyAction) return;
    setBusyAction("load-file");
    setSnapshotError("");
    try {
      const result = await withDriveToken(async (token) => {
        const rawJson = await downloadDriveJsonFile(file.id, token);
        const rawObj = JSON.parse(rawJson) as unknown;

        // If user picked the 2-month delta file directly, auto-pair it with the base snapshot
        if (isRecentDeltaSnapshotObject(rawObj)) {
          const baseFile = availableSnapshots.find(
            (f) => f.name.toLowerCase() === DEFAULT_SNAPSHOT_FILENAME.toLowerCase(),
          );
          if (!baseFile) {
            throw new Error(
              `Save or keep "${DEFAULT_SNAPSHOT_FILENAME}" in the same folder first so the last-2-months delta can merge with zero overlap.`,
            );
          }
          const baseRaw = await downloadDriveJsonFile(baseFile.id, token);
          const baseParsed = parseReportSnapshotJson(baseRaw);
          const { merged, deltaNotice } = await mergeWithDeltaIfPresent(
            baseParsed,
            availableSnapshots,
            token,
            file,
          );
          return { baseFile, merged, deltaNotice };
        }

        const parsed = parseReportSnapshotJson(rawJson);
        const { merged, deltaNotice } = await mergeWithDeltaIfPresent(
          parsed,
          availableSnapshots,
          token,
        );
        return { baseFile: file, merged, deltaNotice };
      });

      const entry: ActiveDriveSnapshot = {
        fileId: result.baseFile.id,
        fileName: result.baseFile.name,
        folderName: loadFolderName || DEFAULT_SNAPSHOT_FOLDER_NAME,
        modifiedTime: result.baseFile.modifiedTime,
        snapshot: result.merged,
        source: "drive",
      };
      saveCachedActiveSnapshot(user.uid, entry);
      setActiveSnapshot(entry);
      applySnapshotViewPreferences(result.merged);
      setLoadDialogOpen(false);
      setSnapshotNotice(
        `Loaded "${result.baseFile.name}"${result.deltaNotice} (${numbers.format(result.merged.modelReport.rows.length)} models).`,
      );
    } catch (error) {
      setSnapshotError(
        formatFirestoreErrorMessage(error, "Could not load the selected snapshot JSON."),
      );
      setLoadDialogOpen(false);
    } finally {
      setBusyAction("");
    }
  }

  async function refreshSnapshotFromDrive(targetUrl = driveLinks.snapshotDriveUrl) {
    if (busyAction) return;
    if (!targetUrl) {
      openFolderDialog("refresh");
      return;
    }
    setBusyAction("refresh");
    setSnapshotError("");
    setSnapshotNotice("");
    try {
      const listing = await withDriveToken((token) => listDriveSnapshotFiles(targetUrl, token));
      const preferred =
        listing.files.find(
          (f) => f.name.toLowerCase() === DEFAULT_SNAPSHOT_FILENAME.toLowerCase(),
        ) ??
        [...listing.files]
          .filter(
            (f) => f.name.toLowerCase() !== DEFAULT_RECENT_DELTA_FILENAME.toLowerCase(),
          )
          .sort((a, b) => (b.modifiedTime ?? "").localeCompare(a.modifiedTime ?? ""))[0];
      if (!preferred) {
        setSnapshotError(
          `No base snapshot ("${DEFAULT_SNAPSHOT_FILENAME}") was found in "${listing.folderName}".`,
        );
        return;
      }
      const result = await withDriveToken(async (token) => {
        const rawJson = await downloadDriveJsonFile(preferred.id, token);
        const parsed = parseReportSnapshotJson(rawJson);
        return mergeWithDeltaIfPresent(parsed, listing.files, token);
      });
      const entry: ActiveDriveSnapshot = {
        fileId: preferred.id,
        fileName: preferred.name,
        folderName: listing.folderName || DEFAULT_SNAPSHOT_FOLDER_NAME,
        modifiedTime: preferred.modifiedTime,
        snapshot: result.merged,
        source: "drive",
      };
      saveCachedActiveSnapshot(user.uid, entry);
      setActiveSnapshot(entry);
      applySnapshotViewPreferences(result.merged);
      setSnapshotNotice(
        `Refreshed "${preferred.name}"${result.deltaNotice} from "${listing.folderName}" (${numbers.format(result.merged.modelReport.rows.length)} models).`,
      );
    } catch (error) {
      setSnapshotError(
        formatFirestoreErrorMessage(error, "Could not refresh snapshot from Google Drive."),
      );
    } finally {
      setBusyAction("");
    }
  }

  function returnToLiveData() {
    clearCachedActiveSnapshot(user.uid);
    setActiveSnapshot(null);
    setExpandedModel(null);
    setSnapshotNotice("Switched back to live local workbook data.");
    setSnapshotError("");
  }

  async function handleSaveFolderUrl(event: React.FormEvent) {
    event.preventDefault();
    if (busyAction) return;
    const rawTrimmed = folderDraft.trim();
    const candidate = /^[a-zA-Z0-9_-]{10,128}$/.test(rawTrimmed)
      ? `https://drive.google.com/drive/folders/${rawTrimmed}`
      : rawTrimmed;
    const normalized = normalizeDriveUrl(candidate);
    const folderId = normalized ? extractDriveFolderId(normalized) : null;
    if (!normalized || !folderId) {
      setFolderDialogError(
        "Enter a valid Google Drive folder URL (https://drive.google.com/drive/folders/...).",
      );
      return;
    }
    const conflict = sourceFolderIds.find((s) => s.id === folderId);
    if (conflict) {
      setFolderDialogError(
        `The snapshot folder must be separate from your ${conflict.label} folder. Pick or create a dedicated folder.`,
      );
      return;
    }

    setBusyAction("folder");
    setFolderDialogError("");
    try {
      const saved = await saveDriveLinkToFirestore(user.uid, "snapshotDriveUrl", normalized);
      onSnapshotUrlSaved(saved);
      setFolderDraft(saved ?? "");
      const followUp = afterFolderAction;
      setAfterFolderAction("");
      setFolderDialogOpen(false);
      setSnapshotNotice("Separate Google Drive snapshot folder saved.");
      setSnapshotError("");
      setBusyAction("");
      if (saved && followUp === "save") await prepareSaveSnapshot(saved);
      else if (saved && followUp === "load") await openLoadSnapshotDialog(saved);
      else if (saved && followUp === "refresh") await refreshSnapshotFromDrive(saved);
    } catch (error) {
      setFolderDialogError(
        formatFirestoreErrorMessage(error, "Could not save snapshot folder link."),
      );
      setBusyAction("");
    }
  }

  async function handleCreateDedicatedFolder() {
    if (busyAction) return;
    setBusyAction("folder");
    setFolderDialogError("");
    try {
      const created = await withDriveToken((token) =>
        createDriveFolder(DEFAULT_SNAPSHOT_FOLDER_NAME, token),
      );
      const saved = await saveDriveLinkToFirestore(user.uid, "snapshotDriveUrl", created.url);
      onSnapshotUrlSaved(saved);
      setFolderDraft(saved ?? "");
      const followUp = afterFolderAction;
      setAfterFolderAction("");
      setFolderDialogOpen(false);
      setSnapshotNotice(`Created dedicated Google Drive folder "${created.name}".`);
      setBusyAction("");
      if (saved && followUp === "save") await prepareSaveSnapshot(saved);
      else if (saved && followUp === "load") await openLoadSnapshotDialog(saved);
      else if (saved && followUp === "refresh") await refreshSnapshotFromDrive(saved);
    } catch (error) {
      setFolderDialogError(
        formatFirestoreErrorMessage(error, "Could not create a Google Drive folder."),
      );
      setBusyAction("");
    }
  }

  function toggleYear(year: string) {
    setSelectedYears((prev) =>
      prev.includes(year) ? prev.filter((y) => y !== year) : [...prev, year],
    );
  }

  const selectionLabel =
    selectedYears.length > 2
      ? `${selectedYears.length} years selected`
      : [...selectedYears].sort().join(", ") || "Select years";

  function copyAppsScript() {
    void navigator.clipboard?.writeText(generatedAppsScript);
    setCopiedScript(true);
    window.setTimeout(() => setCopiedScript(false), 2200);
  }

  function downloadAppsScriptFile() {
    const blob = new Blob([generatedAppsScript], { type: "text/javascript;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "Code.gs";
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  return (
    <div className="section-stack">
      {/* Snapshot & Nightly Auto-Update Panel (Cellphone parity) */}
      <section className="panel snapshot-panel" aria-labelledby="snapshot-panel-heading">
        <div className="snapshot-panel-top">
          <div>
            <h2 id="snapshot-panel-heading">
              Google Drive Report Snapshot &amp; Nightly Auto-Update
            </h2>
            {activeSnapshot ? (
              <p className="snapshot-active-banner" role="status">
                Viewing Drive snapshot <strong>{activeSnapshot.fileName}</strong>
                {activeSnapshot.snapshot.mergedDelta ? (
                  <>
                    {" "}+ <strong>{activeSnapshot.snapshot.mergedDelta.monthsScanned}m delta</strong>{" "}
                    ({activeSnapshot.snapshot.mergedDelta.windowStart} to{" "}
                    {activeSnapshot.snapshot.mergedDelta.windowEnd}, zero overlap)
                  </>
                ) : null}{" "}
                from folder <strong>{activeSnapshot.folderName}</strong> · updated{" "}
                {formatDateTime(activeSnapshot.snapshot.generatedAt)} ·{" "}
                {numbers.format(activeSnapshot.snapshot.modelReport.rows.length)} models ·{" "}
                {activeSnapshot.source === "cached" ? "Restored from local cache" : "Synced from Drive"}
              </p>
            ) : (
              <p className="muted">
                Save finished IT reports as a fast-loading JSON snapshot in a separate Google Drive
                folder, or schedule Google Apps Script to refresh the snapshot nightly.
              </p>
            )}
          </div>

          <div className="snapshot-actions">
            {activeSnapshot ? (
              <>
                <button
                  type="button"
                  className="compact-btn"
                  disabled={Boolean(busyAction)}
                  onClick={() => void refreshSnapshotFromDrive()}
                >
                  <RefreshCw size={15} aria-hidden="true" />
                  <span>{busyAction === "refresh" ? "Refreshing..." : "Refresh from Drive"}</span>
                </button>
                <button
                  type="button"
                  className="secondary compact-btn"
                  disabled={Boolean(busyAction)}
                  onClick={() => void openLoadSnapshotDialog()}
                >
                  <CloudDownload size={15} aria-hidden="true" />
                  <span>Choose snapshot</span>
                </button>
                <button
                  type="button"
                  className="secondary compact-btn"
                  disabled={Boolean(busyAction) || !hasLocalData}
                  onClick={() => void prepareSaveSnapshot()}
                >
                  <CloudUpload size={15} aria-hidden="true" />
                  <span>Save snapshot</span>
                </button>
                <button
                  type="button"
                  className="secondary compact-btn"
                  disabled={Boolean(busyAction)}
                  onClick={returnToLiveData}
                >
                  <RotateCcw size={15} aria-hidden="true" />
                  <span>Use live local data</span>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="compact-btn"
                  disabled={Boolean(busyAction) || !hasLocalData}
                  onClick={() => void prepareSaveSnapshot()}
                >
                  <CloudUpload size={15} aria-hidden="true" />
                  <span>
                    {busyAction === "save-prepare" ? "Preparing..." : "Save snapshot to Drive"}
                  </span>
                </button>
                <button
                  type="button"
                  className="secondary compact-btn"
                  disabled={Boolean(busyAction)}
                  onClick={() => void openLoadSnapshotDialog()}
                >
                  <CloudDownload size={15} aria-hidden="true" />
                  <span>
                    {busyAction === "load-list" ? "Loading..." : "Load snapshot from Drive"}
                  </span>
                </button>
              </>
            )}

            <button
              type="button"
              className="secondary compact-btn"
              disabled={Boolean(busyAction)}
              onClick={() => openFolderDialog("")}
            >
              <FolderCog size={15} aria-hidden="true" />
              <span>Snapshot folder</span>
            </button>
            <button
              type="button"
              className="secondary compact-btn"
              disabled={Boolean(busyAction)}
              onClick={() => setScriptDialogOpen(true)}
            >
              <Clock size={15} aria-hidden="true" />
              <span>Nightly Apps Script</span>
            </button>
          </div>
        </div>

        {snapshotNotice ? <p className="status ok">{snapshotNotice}</p> : null}
        {snapshotError ? <p className="status error">{snapshotError}</p> : null}
      </section>

      {/* Model Summary Table (Grouped by Product, inline expandable ProductAgeDetails) */}
      <section className="panel" aria-labelledby="model-summary-heading">
        <div className="panel-head">
          <div>
            <h2 id="model-summary-heading">Model Summary</h2>
            <p className="muted">
              Grouped by <strong>Product</strong> category. Click any model row to open its 2D
              Product Age cohort matrices, interactive Problem &amp; Spare Parts filters,
              Distributor breakdown, full ticket details, and PNG / Excel exports.
            </p>
          </div>

          <div className="report-controls-right">
            <details ref={yearPickerRef} className="year-picker">
              <summary className="year-picker-summary">
                <span>Release Years: {selectionLabel}</span>
                <ChevronDown size={15} aria-hidden="true" />
              </summary>
              <div className="year-picker-menu">
                <div className="year-picker-list">
                  {allYears.map((year) => (
                    <label key={year} className="year-option">
                      <input
                        type="checkbox"
                        checked={selectedYears.includes(year)}
                        onChange={() => toggleYear(year)}
                      />
                      <span>{year}</span>
                    </label>
                  ))}
                  <label className="year-option">
                    <input
                      type="checkbox"
                      checked={includeNoReleaseDate}
                      onChange={(e) => setIncludeNoReleaseDate(e.target.checked)}
                    />
                    <span>No release date</span>
                  </label>
                </div>
                <div className="year-picker-actions">
                  <button
                    type="button"
                    className="secondary compact-btn"
                    onClick={() => {
                      setSelectedYears(allYears);
                      setIncludeNoReleaseDate(true);
                    }}
                  >
                    All
                  </button>
                  <button
                    type="button"
                    className="secondary compact-btn"
                    onClick={() => {
                      setSelectedYears([...defaultReleaseYears]);
                      setIncludeNoReleaseDate(true);
                    }}
                  >
                    Default
                  </button>
                </div>
              </div>
            </details>

            <label className="inline-select">
              <span>Product</span>
              <select
                value={selectedProduct}
                onChange={(e) => setSelectedProduct(e.target.value)}
              >
                <option value="">
                  {afterSalesProducts.length > 0 ? "All After-Sales Products" : "All Products"}
                </option>
                {selectableProducts.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </label>

            {mergedReport.products.length > 0 || afterSalesProducts.length > 0 ? (
              <button
                type="button"
                className={`secondary compact-btn ${afterSalesProducts.length > 0 ? "filter-active-btn" : ""}`}
                onClick={() => {
                  const availableKeys = new Set(
                    mergedReport.products.map((p) => normalizeProductMergeKey(p)),
                  );
                  setAfterSalesDraft(afterSalesProducts.filter((k) => availableKeys.has(k)));
                  setAfterSalesDialogOpen(true);
                }}
              >
                <Wrench size={14} aria-hidden="true" />
                <span>
                  {afterSalesProducts.length > 0
                    ? `After-Sales Service (${afterSalesProducts.length})`
                    : "After-Sales Service"}
                </span>
              </button>
            ) : null}

            {mergedReport.products.length >= 2 || activeMergeGroups.length > 0 ? (
              <button
                type="button"
                className={`secondary compact-btn ${activeMergeGroups.length > 0 ? "filter-active-btn" : ""}`}
                onClick={() => {
                  setMergeSelection([]);
                  setMergeTargetName("");
                  setMergeDialogOpen(true);
                }}
              >
                <Merge size={14} aria-hidden="true" />
                <span>
                  {activeMergeGroups.length > 0
                    ? `Merge Products (${activeMergeGroups.length})`
                    : "Merge Products"}
                </span>
              </button>
            ) : null}

            {groupedByProduct.length > 0 ? (
              <button
                type="button"
                className="secondary compact-btn"
                onClick={() => {
                  const allOpen = groupedByProduct.every(([name]) => expandedProducts.has(name));
                  if (allOpen) {
                    setExpandedProducts(new Set());
                  } else {
                    setExpandedProducts(new Set(groupedByProduct.map(([name]) => name)));
                  }
                }}
              >
                {groupedByProduct.every(([name]) => expandedProducts.has(name))
                  ? "Collapse all"
                  : "Expand all"}
              </button>
            ) : null}

            <ReportDownloadButton
              format="excel"
              label="Export Summary Excel"
              disabled={filteredRows.length === 0}
              onDownload={async () => {
                await downloadSummaryWorkbook(
                  `Product Database (IT) Model Summary (${activeModelReport.asOfDate || "report"})`,
                  `IT-Model-Summary-${activeModelReport.asOfDate || "report"}`,
                  [
                    {
                      title: "Model Summary",
                      headers: [
                        "Product",
                        "Model",
                        "Series",
                        "Release Date",
                        "Age (m)",
                        "Sales Qty",
                        "Returns",
                        "Replacements",
                        "Return %",
                      ],
                      rows: [
                        ...filteredRows.map((r) => [
                          r.product,
                          r.model,
                          r.series ?? "",
                          r.releaseDate ?? "",
                          r.ageMonths ?? "",
                          r.sales,
                          r.repairs,
                          r.replacements,
                          r.returnRate ?? 0,
                        ]),
                        [
                          "Total",
                          `${filteredRows.length} models`,
                          "",
                          "",
                          "",
                          grandTotals.sales,
                          grandTotals.repairs,
                          grandTotals.replacements,
                          grandTotals.returnRate ?? 0,
                        ],
                      ],
                      percentFrom: 8,
                    },
                  ],
                );
              }}
            />
          </div>
        </div>

        <div className="summary-kpis">
          <div className="kpi-box">
            <span>Models</span>
            <strong>{numbers.format(filteredRows.length)}</strong>
          </div>
          <div className="kpi-box">
            <span>Total Sales</span>
            <strong>{numbers.format(grandTotals.sales)}</strong>
          </div>
          <div className="kpi-box">
            <span>Total Returns</span>
            <strong>{numbers.format(grandTotals.repairs)}</strong>
          </div>
          <div className="kpi-box">
            <span>Replacements</span>
            <strong>{numbers.format(grandTotals.replacements)}</strong>
          </div>
          <div className="kpi-box">
            <span>Overall Return %</span>
            <strong>
              {grandTotals.returnRate !== null ? percent.format(grandTotals.returnRate) : "—"}
            </strong>
          </div>
        </div>

        {groupedByProduct.length === 0 ? (
          <p className="muted empty-note">
            No report rows match the selected release years and product filter. Import IT Repair,
            Sales, and Replacement workbooks in Data or Quick Loading, or load a Google Drive
            snapshot above.
          </p>
        ) : (
          <div className="product-groups">
            {groupedByProduct.map(([productName, groupRows]) => {
              const isProductOpen = expandedProducts.has(productName);
              const gSales = groupRows.reduce((s, r) => s + r.sales, 0);
              const gRepairs = groupRows.reduce((s, r) => s + r.repairs, 0);
              const gRepl = groupRows.reduce((s, r) => s + r.replacements, 0);
              const gRate = gSales > 0 ? gRepairs / gSales : null;

              return (
                <div
                  key={productName}
                  className={`product-group-card ${isProductOpen ? "is-open" : "is-collapsed"}`}
                >
                  <div className="product-group-head">
                    <button
                      type="button"
                      className="product-group-toggle"
                      aria-expanded={isProductOpen}
                      onClick={() => toggleProductGroup(productName)}
                    >
                      <span className="product-group-title">
                        {isProductOpen ? (
                          <ChevronDown size={16} aria-hidden="true" />
                        ) : (
                          <ChevronRight size={16} aria-hidden="true" />
                        )}
                        <h3>{productName}</h3>
                      </span>
                      <span className="muted small-note">
                        {groupRows.length} model{groupRows.length === 1 ? "" : "s"} ·{" "}
                        {numbers.format(gSales)} sales · {numbers.format(gRepairs)} returns
                        {gRate !== null ? ` · ${percent.format(gRate)}` : ""}
                      </span>
                    </button>
                  </div>

                  {isProductOpen ? (
                    <div className="table-wrap">
                      <table className="model-summary-table">
                        <thead>
                          <tr>
                            <th scope="col">Model</th>
                            <th scope="col">Series</th>
                            <th scope="col">Release Date</th>
                            <th scope="col" className="num">
                              Age
                            </th>
                            <th scope="col" className="num">
                              Sales Qty
                            </th>
                            <th scope="col" className="num">
                              Returns
                            </th>
                            <th scope="col" className="num">
                              Replacements
                            </th>
                            <th scope="col" className="num">
                              Return %
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {groupRows.map((row) => {
                            const isExpanded = expandedModel === row.model;
                            const snapshotBundle = showingSnapshot
                              ? activeSnapshot?.snapshot.modelsByKey[
                                  normalizeModelLookup(row.model)
                                ] ?? null
                              : null;

                            return (
                              <Fragment key={`${productName}-${row.model}`}>
                                <tr
                                  className={`clickable-row ${isExpanded ? "selected-row" : ""}`}
                                  onClick={() =>
                                    setExpandedModel((cur) => (cur === row.model ? null : row.model))
                                  }
                                >
                                  <th scope="row">
                                    <button
                                      type="button"
                                      className="model-expand-btn"
                                      aria-expanded={isExpanded}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setExpandedModel((cur) =>
                                          cur === row.model ? null : row.model,
                                        );
                                      }}
                                    >
                                      {isExpanded ? (
                                        <ChevronDown size={15} aria-hidden="true" />
                                      ) : (
                                        <ChevronRight size={15} aria-hidden="true" />
                                      )}
                                      <span>{row.model}</span>
                                    </button>
                                  </th>
                                  <td>{row.series ?? "—"}</td>
                                  <td>{row.releaseDate ?? "—"}</td>
                                  <td className="num">
                                    {row.ageMonths !== null ? `${row.ageMonths}m` : "—"}
                                  </td>
                                  <td className="num">{numbers.format(row.sales)}</td>
                                  <td className="num">{numbers.format(row.repairs)}</td>
                                  <td className="num">{numbers.format(row.replacements)}</td>
                                  <td className="num">
                                    {row.returnRate !== null ? percent.format(row.returnRate) : "—"}
                                  </td>
                                </tr>
                                {isExpanded ? (
                                  <tr className="expanded-detail-row">
                                    <td colSpan={8}>
                                      <ProductAgeDetails
                                        model={row.model}
                                        dataset={showingSnapshot ? null : dataset}
                                        workspaceFilters={filters}
                                        snapshotBundle={snapshotBundle}
                                      />
                                    </td>
                                  </tr>
                                ) : null}
                              </Fragment>
                            );
                          })}
                        </tbody>
                        <tfoot>
                          <tr>
                            <th colSpan={4}>{productName} Subtotal</th>
                            <th className="num">{numbers.format(gSales)}</th>
                            <th className="num">{numbers.format(gRepairs)}</th>
                            <th className="num">{numbers.format(gRepl)}</th>
                            <th className="num">{gRate !== null ? percent.format(gRate) : "—"}</th>
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Separate Snapshot Folder Dialog */}
      {folderDialogOpen ? (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={() => !busyAction && setFolderDialogOpen(false)}
        >
          <div
            className="modal-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="snapshot-folder-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-head">
              <h3 id="snapshot-folder-title">Separate Google Drive Snapshot Folder</h3>
              <button
                type="button"
                className="icon-btn"
                disabled={Boolean(busyAction)}
                onClick={() => setFolderDialogOpen(false)}
                aria-label="Close dialog"
              >
                ×
              </button>
            </div>
            <p className="muted">
              Choose a dedicated Google Drive folder for JSON report snapshots (kept separate from
              your Repair, Sales, and Replacement workbook folders).
            </p>
            <form onSubmit={(e) => void handleSaveFolderUrl(e)} className="field-stack">
              <label htmlFor="snapshot-folder-url">Google Drive Folder URL or ID</label>
              <input
                id="snapshot-folder-url"
                type="text"
                value={folderDraft}
                onChange={(e) => setFolderDraft(e.target.value)}
                placeholder="https://drive.google.com/drive/folders/..."
              />
              {folderDialogError ? <p className="status error">{folderDialogError}</p> : null}
              <div className="modal-actions">
                <button
                  type="button"
                  className="secondary"
                  disabled={Boolean(busyAction)}
                  onClick={() => void handleCreateDedicatedFolder()}
                >
                  <FolderPlus size={15} aria-hidden="true" />
                  <span>Create New Folder in Drive</span>
                </button>
                <div className="spacer" />
                <button
                  type="button"
                  className="secondary"
                  disabled={Boolean(busyAction)}
                  onClick={() => setFolderDialogOpen(false)}
                >
                  Cancel
                </button>
                <button type="submit" disabled={Boolean(busyAction)}>
                  {busyAction === "folder" ? "Saving..." : "Save Folder"}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {/* Mandatory Explicit Confirmation Dialog Before Writing/Overwriting Drive Snapshot */}
      {pendingSave ? (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={() => !busyAction && setPendingSave(null)}
        >
          <div
            className="modal-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirm-drive-save-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-head">
              <h3 id="confirm-drive-save-title">
                {pendingSave.existingFile
                  ? "Confirm Overwrite on Google Drive"
                  : "Confirm Save Snapshot to Google Drive"}
              </h3>
              <button
                type="button"
                className="icon-btn"
                disabled={Boolean(busyAction)}
                onClick={() => setPendingSave(null)}
                aria-label="Close dialog"
              >
                ×
              </button>
            </div>
            <p className="muted">
              {pendingSave.existingFile
                ? "An existing snapshot file with this name already exists in your Google Drive folder. Proceeding will replace its contents."
                : "This will create a new JSON report snapshot file in your selected Google Drive folder."}
            </p>
            <dl className="confirm-summary">
              <div>
                <dt>Drive Folder</dt>
                <dd>{pendingSave.folderName}</dd>
              </div>
              <div>
                <dt>File Name</dt>
                <dd>{pendingSave.fileName}</dd>
              </div>
              <div>
                <dt>Action</dt>
                <dd>
                  {pendingSave.existingFile
                    ? `Overwrite existing file (last modified ${formatDateTime(pendingSave.existingFile.modifiedTime)})`
                    : "Create new file"}
                </dd>
              </div>
              <div>
                <dt>Snapshot Contents</dt>
                <dd>
                  {numbers.format(pendingSave.snapshot.modelReport.rows.length)} models ·{" "}
                  {numbers.format(pendingSave.snapshot.counts.sales)} sales ·{" "}
                  {numbers.format(pendingSave.snapshot.counts.repairs)} repairs ·{" "}
                  {formatFileSize(pendingSave.jsonContent.length)}
                </dd>
              </div>
              <div>
                <dt>Saved Report Settings</dt>
                <dd>
                  {Object.keys(pendingSave.snapshot.viewPreferences?.productMerges ?? {}).length > 0
                    ? `${activeMergeGroups.length} product merge${activeMergeGroups.length === 1 ? "" : "s"}`
                    : "No product merges"}
                  {" · "}
                  {(pendingSave.snapshot.viewPreferences?.afterSalesProducts.length ?? 0) > 0
                    ? `${pendingSave.snapshot.viewPreferences!.afterSalesProducts.length} after-sales products`
                    : "All products"}
                  {pendingSave.snapshot.viewPreferences?.selectedProduct
                    ? ` · Product filter: ${pendingSave.snapshot.viewPreferences.selectedProduct}`
                    : ""}
                </dd>
              </div>
            </dl>
            <div className="modal-actions">
              <button
                type="button"
                className="secondary"
                disabled={Boolean(busyAction)}
                onClick={() => setPendingSave(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={Boolean(busyAction)}
                onClick={() => void confirmUploadSnapshot()}
              >
                {busyAction === "save-upload"
                  ? "Uploading..."
                  : pendingSave.existingFile
                    ? "Overwrite File on Drive"
                    : "Save File to Drive"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Load Snapshot File Picker Dialog */}
      {loadDialogOpen ? (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={() => !busyAction && setLoadDialogOpen(false)}
        >
          <div
            className="modal-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="choose-snapshot-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-head">
              <h3 id="choose-snapshot-title">Choose Snapshot — {loadFolderName}</h3>
              <button
                type="button"
                className="icon-btn"
                disabled={Boolean(busyAction)}
                onClick={() => setLoadDialogOpen(false)}
                aria-label="Close dialog"
              >
                ×
              </button>
            </div>
            {availableSnapshots.length === 0 ? (
              <p className="muted">
                No `.json` report snapshot files were found in this Google Drive folder.
              </p>
            ) : (
              <ul className="snapshot-file-list">
                {availableSnapshots.map((file) => (
                  <li key={file.id}>
                    <button
                      type="button"
                      className="snapshot-file-btn"
                      disabled={Boolean(busyAction)}
                      onClick={() => void loadSelectedSnapshot(file)}
                    >
                      <span className="snapshot-file-name">{file.name}</span>
                      <span className="muted small-note">
                        {formatDateTime(file.modifiedTime)} · {formatFileSize(file.size)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="modal-actions">
              <button
                type="button"
                className="secondary"
                disabled={Boolean(busyAction)}
                onClick={() => setLoadDialogOpen(false)}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Nightly Apps Script Dialog (right in Reports like Cellphone) */}
      {scriptDialogOpen ? (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={() => setScriptDialogOpen(false)}
        >
          <div
            className="modal-card modal-wide"
            role="dialog"
            aria-modal="true"
            aria-labelledby="reports-apps-script-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-head">
              <h3 id="reports-apps-script-title">IT Nightly Google Apps Script</h3>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setScriptDialogOpen(false)}
                aria-label="Close dialog"
              >
                ×
              </button>
            </div>
            <p className="muted">
              Fast <strong>2-snapshot nightly sync</strong> (same as Cellphone): the script scans{" "}
              <strong>only the last 2 months</strong> of Repair, Sales, and Replacement files so it
              avoids Google Apps Script&apos;s 6-minute execution limit, writes{" "}
              <code>{DEFAULT_RECENT_DELTA_FILENAME}</code>, and never overwrites your full{" "}
              <code>{DEFAULT_SNAPSHOT_FILENAME}</code>. When you load or refresh in Reports, both
              snapshots merge automatically with <strong>zero overlap</strong>.
            </p>
            <div className="confirm-summary" aria-label="Nightly Apps Script setup guide">
              <strong>Step-by-Step Setup Guide</strong>
              <ol className="ios-steps">
                <li>
                  <strong>Save your full base snapshot once:</strong> Use{" "}
                  <strong>Save snapshot to Drive</strong> in Reports to create{" "}
                  <code>{DEFAULT_SNAPSHOT_FILENAME}</code> (this includes monthly slices for exact
                  zero-overlap merging).
                </li>
                <li>
                  <strong>Confirm your Drive folders:</strong> Make sure Repair, Sales, Replacement,
                  and your separate Snapshot folder links are saved in this app.
                </li>
                <li>
                  <strong>Pick your run hour below:</strong> Changing the hour updates{" "}
                  <code>CONFIG.RUN_HOUR</code> inside the generated script automatically.
                </li>
                <li>
                  <strong>Replace your Apps Script code:</strong> Visit{" "}
                  <a href="https://script.google.com" target="_blank" rel="noreferrer">
                    script.google.com
                  </a>{" "}
                  → open your project (or click <strong>New project</strong>) → replace{" "}
                  <code>Code.gs</code> with the script below (or download <code>Code.gs</code>).
                </li>
                <li>
                  <strong>Enable Drive API for Excel/CSV files:</strong> If your folders contain{" "}
                  <code>.xlsx</code>, <code>.xls</code>, or <code>.csv</code> workbooks (not only
                  Google Sheets), click <strong>Services +</strong> on the left → choose{" "}
                  <strong>Drive API</strong> → click <strong>Add</strong>.
                </li>
                <li>
                  <strong>Authorize &amp; test once:</strong> Choose{" "}
                  <code>buildItRecentSnapshot</code> in the top dropdown and click{" "}
                  <strong>Run</strong>. Approve permissions when prompted and check Execution Log for{" "}
                  <code>Saved {DEFAULT_RECENT_DELTA_FILENAME}</code>.
                </li>
                <li>
                  <strong>Schedule nightly runs:</strong> Choose{" "}
                  <code>installNightlyTrigger</code> and click <strong>Run</strong> once to run
                  every night at <strong>{String(scriptRunHour).padStart(2, "0")}:00 GMT+6</strong>{" "}
                  (Asia/Dhaka).
                </li>
                <li>
                  <strong>Refresh in Reports:</strong> Click <strong>Refresh from Drive</strong> (or{" "}
                  <strong>Load snapshot from Drive</strong>) — the app automatically merges your
                  base snapshot with the nightly 2-month delta with zero overlap.
                </li>
              </ol>
              <p className="muted small-note">
                <strong>Embedded in this script:</strong> Last 2 months window ·{" "}
                {sourceFolderIds.length}/3 source folders · Snapshot folder{" "}
                {driveLinks.snapshotDriveUrl ? "set" : "not set"} ·{" "}
                {numbers.format(releaseDates.length)} release dates · First sales date mode:{" "}
                {useFirstSalesDateAsReleaseDate ? "On" : "Off"} · {activeMergeGroups.length} product
                merge{activeMergeGroups.length === 1 ? "" : "s"} ·{" "}
                {afterSalesProducts.length > 0
                  ? `${afterSalesProducts.length} after-sales products`
                  : "All products"}
                {selectedProduct ? ` · Filter: ${selectedProduct}` : ""}
              </p>
              <p className="muted small-note">
                <strong>Zero-overlap protection:</strong> Each run writes only{" "}
                <code>{DEFAULT_RECENT_DELTA_FILENAME}</code> and stops safely at 4.5 minutes if
                needed. Older folders outside the last 2 months are skipped without opening.
              </p>
            </div>
            <div className="report-controls-bar">
              <label className="inline-select">
                <span>Nightly run hour (GMT+6)</span>
                <select
                  value={scriptRunHour}
                  onChange={(e) => setScriptRunHour(Number(e.target.value))}
                >
                  {Array.from({ length: 24 }, (_, hr) => (
                    <option key={hr} value={hr}>
                      {String(hr).padStart(2, "0")}:00
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <textarea
              className="script-output"
              readOnly
              value={generatedAppsScript}
              rows={15}
              aria-label="Generated Google Apps Script code"
            />
            <div className="modal-actions">
              <button type="button" onClick={copyAppsScript}>
                {copiedScript ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
                <span>{copiedScript ? "Copied" : "Copy Script"}</span>
              </button>
              <button type="button" className="secondary" onClick={downloadAppsScriptFile}>
                <Download size={15} aria-hidden="true" />
                <span>Download Code.gs</span>
              </button>
              <div className="spacer" />
              <button
                type="button"
                className="secondary"
                onClick={() => setScriptDialogOpen(false)}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Merge Products Dialog */}
      {mergeDialogOpen ? (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={() => setMergeDialogOpen(false)}
        >
          <div
            className="modal-card folder-picker-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="merge-products-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-head">
              <h3 id="merge-products-title">Merge Product Categories</h3>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setMergeDialogOpen(false)}
                aria-label="Close merge products dialog"
              >
                ×
              </button>
            </div>
            <p className="muted small-note">
              Select two or more product categories to combine into a single group in Model Summary
              and Excel exports.
            </p>

            <ul className="folder-picker-list">
              {mergedReport.products.map((productName) => {
                const isSelected = mergeSelection.includes(productName);
                const modelCount = mergedReport.rows.filter(
                  (r) => r.product === productName,
                ).length;
                return (
                  <li key={productName}>
                    <label className={`folder-picker-item ${isSelected ? "is-checked" : ""}`}>
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => {
                          setMergeSelection((prev) => {
                            const next = prev.includes(productName)
                              ? prev.filter((p) => p !== productName)
                              : [...prev, productName];
                            if (!mergeTargetName || prev.includes(mergeTargetName)) {
                              setMergeTargetName(next[0] ?? "");
                            }
                            return next;
                          });
                        }}
                      />
                      <span className="folder-picker-path">{productName}</span>
                      <span className="folder-picker-count">
                        {modelCount} {modelCount === 1 ? "model" : "models"}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>

            <label className="field-stack">
              <span>Merged product name</span>
              <input
                type="text"
                value={mergeTargetName}
                onChange={(e) => setMergeTargetName(e.target.value)}
                placeholder="Select 2+ products above..."
                disabled={mergeSelection.length < 2}
              />
            </label>

            {activeMergeGroups.length > 0 ? (
              <div className="field-stack">
                <span>Active merges</span>
                <ul className="snapshot-file-list">
                  {activeMergeGroups.map(([target, keys]) => (
                    <li key={target} className="folder-picker-item">
                      <span className="folder-picker-path">
                        {target}{" "}
                        <span className="muted small-note">
                          ({keys.length} merged {keys.length === 1 ? "rule" : "rules"})
                        </span>
                      </span>
                      <button
                        type="button"
                        className="secondary compact-btn"
                        onClick={() => {
                          const next = { ...productMerges };
                          for (const k of keys) delete next[k];
                          updateProductMerges(next);
                        }}
                      >
                        Unmerge
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            <div className="modal-actions">
              <button
                type="button"
                className="secondary"
                onClick={() => setMergeDialogOpen(false)}
              >
                Close
              </button>
              <button
                type="button"
                disabled={mergeSelection.length < 2 || !mergeTargetName.trim()}
                onClick={() => {
                  const target = mergeTargetName.trim();
                  const next = { ...productMerges };
                  const selectedKeys = new Set(
                    mergeSelection.map((name) => normalizeProductMergeKey(name)),
                  );
                  // Re-point any existing aliases that pointed to one of the selected products
                  for (const [srcKey, existingTarget] of Object.entries(next)) {
                    if (selectedKeys.has(normalizeProductMergeKey(existingTarget))) {
                      next[srcKey] = target;
                    }
                  }
                  for (const key of selectedKeys) {
                    next[key] = target;
                  }
                  updateProductMerges(next);
                  if (afterSalesProducts.some((k) => selectedKeys.has(k))) {
                    updateAfterSalesProducts([
                      ...afterSalesProducts.filter((k) => !selectedKeys.has(k)),
                      normalizeProductMergeKey(target),
                    ]);
                  }
                  setSelectedProduct("");
                  setMergeSelection([]);
                  setMergeTargetName("");
                }}
              >
                Merge Selected ({mergeSelection.length})
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* After-Sales Service Products Dialog */}
      {afterSalesDialogOpen ? (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={() => setAfterSalesDialogOpen(false)}
        >
          <div
            className="modal-card folder-picker-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="after-sales-products-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-head">
              <h3 id="after-sales-products-title">Products with After-Sales Service</h3>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setAfterSalesDialogOpen(false)}
                aria-label="Close after-sales products dialog"
              >
                ×
              </button>
            </div>
            <div className="folder-picker-controls">
              <p className="muted small-note">
                Check the product categories that have after-sales service. Leave all unchecked to
                show every product.
              </p>
              <div className="folder-picker-bulk">
                <button
                  type="button"
                  className="secondary compact-btn"
                  onClick={() => {
                    const withReturns = mergedReport.products
                      .filter((productName) =>
                        mergedReport.rows.some(
                          (r) => r.product === productName && r.repairs > 0,
                        ),
                      )
                      .map((p) => normalizeProductMergeKey(p));
                    setAfterSalesDraft(withReturns);
                  }}
                >
                  With returns
                </button>
                <button
                  type="button"
                  className="secondary compact-btn"
                  onClick={() =>
                    setAfterSalesDraft(
                      mergedReport.products.map((p) => normalizeProductMergeKey(p)),
                    )
                  }
                  disabled={afterSalesDraft.length === mergedReport.products.length}
                >
                  Select all
                </button>
                <button
                  type="button"
                  className="secondary compact-btn"
                  onClick={() => setAfterSalesDraft([])}
                  disabled={afterSalesDraft.length === 0}
                >
                  Clear
                </button>
              </div>
            </div>

            <ul className="folder-picker-list">
              {mergedReport.products.map((productName) => {
                const key = normalizeProductMergeKey(productName);
                const isSelected = afterSalesDraft.includes(key);
                const productRows = mergedReport.rows.filter((r) => r.product === productName);
                const totalReturns = productRows.reduce((sum, r) => sum + r.repairs, 0);
                return (
                  <li key={productName}>
                    <label className={`folder-picker-item ${isSelected ? "is-checked" : ""}`}>
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => {
                          setAfterSalesDraft((prev) =>
                            prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key],
                          );
                        }}
                      />
                      <span className="folder-picker-path">{productName}</span>
                      <span className="folder-picker-count">
                        {productRows.length} {productRows.length === 1 ? "model" : "models"} ·{" "}
                        {numbers.format(totalReturns)} returns
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>

            <div className="modal-actions folder-picker-footer">
              <span className="muted small-note">
                {afterSalesDraft.length === 0
                  ? `Showing all ${mergedReport.products.length} products`
                  : `${afterSalesDraft.length} of ${mergedReport.products.length} products selected`}
              </span>
              <div className="spacer" />
              <button
                type="button"
                className="secondary"
                onClick={() => setAfterSalesDialogOpen(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  updateAfterSalesProducts(afterSalesDraft);
                  if (
                    selectedProduct &&
                    afterSalesDraft.length > 0 &&
                    !afterSalesDraft.includes(normalizeProductMergeKey(selectedProduct))
                  ) {
                    setSelectedProduct("");
                  }
                  setAfterSalesDialogOpen(false);
                }}
              >
                Save Selection
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
