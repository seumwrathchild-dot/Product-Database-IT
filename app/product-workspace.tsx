import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  BarChart3,
  Database,
  FolderOpen,
  HardDrive,
  LogOut,
  Menu,
  SlidersHorizontal,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { emptyDataStepUpdates, type DataStepUpdates } from "@/lib/data-step-updates";
import { workbookTypes, type ImportKind } from "@/lib/fields";
import { formatFirestoreErrorMessage } from "@/lib/firestore-errors";
import {
  clearLoadedWorkspaceData,
  importWorkbookToStore,
  loadWorkspaceBootData,
  saveDriveLinkToFirestore,
  type DatabaseSpaceSummary,
  type DriveLinkKey,
  type WorkspaceDriveLinks,
} from "@/lib/firestore-store";
import {
  downloadDriveWorkbook,
  DriveAuthError,
  listDriveWorkbookFolders,
  type DriveFolderEntry,
} from "@/lib/google-drive";
import {
  canUseNativeFileSystemPicker,
  getSavedLocalLocationsSnapshot,
  getServerLocalLocationsSnapshot,
  groupFileListIntoFolders,
  isFilePickerBlockedError,
  pickNativeFolderWithMemory,
  saveDefaultLocalLocationSync,
  subscribeLocalLocations,
  type LocalLocationTarget,
  type PickedFolderGroup,
} from "@/lib/local-locations";
import { extractDistinctFilterOptions, loadLocalDataset } from "@/lib/local-workbook-store";
import { parseWorkbookFile } from "@/lib/parse-workbook-client";
import {
  emptyFilters,
  type FilterOptions,
  type RecordFilters,
  type WorkflowUpdates,
} from "@/lib/record-filters";
import type { ReleaseDateRow } from "@/lib/release-dates";
import { isRepairWorkbook } from "@/lib/repair-folders";
import { AppendReplacements } from "./append-replacements";
import { DatabaseSpace } from "./database-space";
import { FilterRecords } from "./filter-records";
import { useFirebaseAuth } from "./firebase-provider";
import { FolderPickerDialog } from "./folder-picker-dialog";
import { LocalLocationDialog } from "./local-location-dialog";
import { PWAInstallButton } from "./pwa-controls";
import { QuickLoading } from "./quick-loading";
import { ReleaseDatesManager } from "./release-dates";
import { ReportsWorkspace } from "./reports";
import { SlotsWorkflow } from "./slots";
import { StepUpdated } from "./step-updated";
import { WorkbookTable } from "./workbook-table";

type WorkspaceSection = "reports" | "quick" | "data" | "workflow";

const DRIVE_KEY_FOR_KIND: Record<ImportKind, DriveLinkKey> = {
  repair: "repairDriveUrl",
  sales: "salesDriveUrl",
  replacement: "replacementDriveUrl",
};

const EMPTY_SPACE: DatabaseSpaceSummary = {
  totalRows: 0,
  estimatedBytes: 0,
  repairCount: 0,
  salesCount: 0,
  replacementCount: 0,
  releaseDateCount: 0,
};

const EMPTY_LINKS: WorkspaceDriveLinks = {
  repairDriveUrl: null,
  salesDriveUrl: null,
  replacementDriveUrl: null,
  releaseDatesDriveUrl: null,
  snapshotDriveUrl: null,
};

function DataImportCard({
  kind,
  count,
  updatedAt,
  driveUrl,
  filters,
  revision,
  onDriveUrlSaved,
  onImported,
}: {
  kind: ImportKind;
  count: number;
  updatedAt: string | null;
  driveUrl: string | null;
  filters: RecordFilters;
  revision: number;
  onDriveUrlSaved: (url: string | null) => void;
  onImported: (updatedAt: string, space: DatabaseSpaceSummary) => void;
}) {
  const { user, driveAccessToken, connectGoogleDrive, clearDriveToken } = useFirebaseAuth();
  const config = workbookTypes[kind];
  const localLocations = useSyncExternalStore(
    subscribeLocalLocations,
    getSavedLocalLocationsSnapshot,
    getServerLocalLocationsSnapshot,
  );
  const [driveInput, setDriveInput] = useState(driveUrl ?? "");
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [showLocalDialog, setShowLocalDialog] = useState(false);
  const [status, setStatus] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [pendingPicker, setPendingPicker] = useState<
    | {
        source: "local";
        rootName: string;
        groups: PickedFolderGroup[];
      }
    | {
        source: "drive";
        rootName: string;
        url: string;
        token: string;
        groups: DriveFolderEntry[];
      }
    | null
  >(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  const importFiles = async (entries: { file: File; path: string }[]) => {
    const valid = entries.filter((e) => isRepairWorkbook(e.file));
    if (!valid.length) {
      setStatus({
        kind: "error",
        text: "No supported Excel workbooks (.xlsx, .xlsm, .xlsb, .xls) were found.",
      });
      return;
    }

    setBusy(true);
    setStatus(null);
    let inserted = 0;
    let skipped = 0;
    let excludedNa = 0;
    let lastSpace: DatabaseSpaceSummary | null = null;
    let lastUpdatedAt = new Date().toISOString();

    try {
      for (const entry of valid) {
        const parsed = await parseWorkbookFile(entry.file, kind);
        const res = await importWorkbookToStore(user.uid, kind, {
          hash: parsed.hash,
          path: entry.path,
          sheet: parsed.sheet,
          rows: parsed.rows,
          excluded: parsed.excluded,
        });
        inserted += res.inserted;
        skipped += res.skipped;
        excludedNa += res.excludedNa;
        lastSpace = res.space;
        lastUpdatedAt = res.updatedAt;
      }

      if (lastSpace) {
        onImported(lastUpdatedAt, lastSpace);
      }
      const naNote =
        kind === "sales" && excludedNa > 0
          ? ` · ${excludedNa.toLocaleString()} Sales rows skipped (Product = N/A)`
          : "";
      setStatus({
        kind: "ok",
        text: `Imported ${valid.length} file${valid.length === 1 ? "" : "s"}: ${inserted.toLocaleString()} new rows, ${skipped.toLocaleString()} duplicates skipped${naNote}.`,
      });
    } catch (error) {
      setStatus({
        kind: "error",
        text: formatFirestoreErrorMessage(error, `Could not import ${config.name} workbook.`),
      });
    } finally {
      setBusy(false);
    }
  };

  const handlePickLocalFolder = async () => {
    setStatus(null);
    if (canUseNativeFileSystemPicker()) {
      try {
        const groups = await pickNativeFolderWithMemory(kind);
        if (!groups) return;
        if (groups.length === 0) {
          setStatus({ kind: "error", text: "No Excel workbooks found in that folder." });
          return;
        }
        const rootName = groups[0].path.split("/")[0] || config.name;
        setPendingPicker({ source: "local", rootName, groups });
        return;
      } catch (error) {
        if (!isFilePickerBlockedError(error)) {
          setStatus({
            kind: "error",
            text: formatFirestoreErrorMessage(error, "Could not read local folder."),
          });
          return;
        }
      }
    }
    if (folderInputRef.current) {
      folderInputRef.current.value = "";
      folderInputRef.current.click();
    } else {
      fileInputRef.current?.click();
    }
  };

  const handleSaveDriveLink = async () => {
    setBusy(true);
    setStatus(null);
    try {
      const saved = await saveDriveLinkToFirestore(
        user.uid,
        DRIVE_KEY_FOR_KIND[kind],
        driveInput,
      );
      setDriveInput(saved ?? "");
      onDriveUrlSaved(saved);
      setStatus({
        kind: "ok",
        text: saved
          ? `Saved ${config.name} Google Drive folder link.`
          : `Cleared ${config.name} Google Drive link.`,
      });
    } catch (error) {
      setStatus({
        kind: "error",
        text: formatFirestoreErrorMessage(error, "Could not save Google Drive link."),
      });
    } finally {
      setBusy(false);
    }
  };

  const importDriveFolderGroups = async (
    selectedGroups: DriveFolderEntry[],
    url: string,
    token: string,
  ) => {
    setBusy(true);
    setStatus(null);
    try {
      const driveEntries = selectedGroups.flatMap((f) => f.files);
      const downloaded: { file: File; path: string }[] = [];
      for (const entry of driveEntries) {
        const file = await downloadDriveWorkbook(entry.driveFile, token);
        downloaded.push({ file, path: entry.path });
      }
      if (url !== (driveUrl ?? "")) {
        const saved = await saveDriveLinkToFirestore(
          user.uid,
          DRIVE_KEY_FOR_KIND[kind],
          url,
        );
        onDriveUrlSaved(saved);
      }
      await importFiles(downloaded);
    } catch (error) {
      if (error instanceof DriveAuthError) clearDriveToken();
      setStatus({
        kind: "error",
        text: formatFirestoreErrorMessage(
          error,
          `Could not load ${config.name} workbooks from Google Drive.`,
        ),
      });
      setBusy(false);
    }
  };

  const handleLoadFromDrive = async () => {
    const url = driveInput.trim() || driveUrl || "";
    if (!url) {
      setStatus({
        kind: "error",
        text: `Paste a Google Drive folder link for ${config.name} workbooks first.`,
      });
      return;
    }
    setBusy(true);
    setStatus(null);
    try {
      let token = driveAccessToken;
      if (!token) token = await connectGoogleDrive();
      if (!token) {
        setStatus({ kind: "error", text: "Google Drive sign-in was cancelled." });
        setBusy(false);
        return;
      }
      const { rootName, folders } = await listDriveWorkbookFolders(url, token);
      if (!folders.length) {
        throw new Error("No Excel workbooks or Google Sheets found in that Drive folder.");
      }
      setBusy(false);
      setPendingPicker({
        source: "drive",
        rootName,
        url,
        token,
        groups: folders,
      });
    } catch (error) {
      if (error instanceof DriveAuthError) clearDriveToken();
      setStatus({
        kind: "error",
        text: formatFirestoreErrorMessage(
          error,
          `Could not load ${config.name} workbooks from Google Drive.`,
        ),
      });
      setBusy(false);
    }
  };

  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2>
            {config.name} Workbooks{" "}
            <span className="count-tag">{count.toLocaleString()} rows</span>
          </h2>
          <p className="muted">
            {kind === "sales"
              ? "Imports IT Sales spreadsheets (SL No, Product, Model, Sale Date, Distributor). Rows where Product is N/A are automatically skipped and counted."
              : kind === "replacement"
                ? "Scans multi-sheet IT Replacement workbooks up to 80 header rows for Product, Model, SR No, Barcode, and replacement fields."
                : "Imports IT Repair spreadsheets with filename + row content deduplication."}
          </p>
        </div>
        <StepUpdated label="Last imported" timestamp={updatedAt} />
      </div>

      <div className="drive-link-bar">
        <input
          type="url"
          value={driveInput}
          onChange={(e) => setDriveInput(e.target.value)}
          placeholder={`Google Drive folder URL for ${config.name} workbooks`}
          aria-label={`${config.name} Google Drive folder URL`}
        />
        <button
          type="button"
          className="secondary"
          onClick={() => void handleSaveDriveLink()}
          disabled={busy}
        >
          Save Link
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() => void handleLoadFromDrive()}
          disabled={busy}
        >
          Load from Drive
        </button>
      </div>

      <div className="panel-actions">
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".xlsx,.xlsm,.xlsb,.xls"
          hidden
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = "";
            if (files.length) {
              void importFiles(
                files.map((file) => ({
                  file,
                  path: file.webkitRelativePath || file.name,
                })),
              );
            }
          }}
        />
        <input
          ref={folderInputRef}
          type="file"
          multiple
          hidden
          // @ts-expect-error webkitdirectory is supported by Chromium/WebKit/Gecko
          webkitdirectory=""
          onChange={(e) => {
            const files = e.target.files;
            if (!files || files.length === 0) return;
            const grouped = groupFileListIntoFolders(files);
            e.target.value = "";
            if (grouped.fileCount === 0 || grouped.groups.length === 0) {
              setStatus({
                kind: "error",
                text: `No Excel workbooks found in "${grouped.folderName || "selected folder"}".`,
              });
              return;
            }
            if (grouped.folderName) {
              saveDefaultLocalLocationSync(kind, grouped.folderName);
            }
            setPendingPicker({
              source: "local",
              rootName: grouped.folderName || config.name,
              groups: grouped.groups,
            });
          }}
        />
        <button type="button" onClick={() => fileInputRef.current?.click()} disabled={busy}>
          {busy ? "Importing..." : `Import ${config.name} Files`}
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() => void handlePickLocalFolder()}
          disabled={busy}
        >
          <FolderOpen size={15} aria-hidden="true" />
          <span>
            {localLocations[kind] ? `Folder: ${localLocations[kind]}` : "Import Folder"}
          </span>
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() => setShowLocalDialog(true)}
          disabled={busy}
        >
          Folder Note
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? "Hide Records" : `Inspect Table (${count.toLocaleString()})`}
        </button>
      </div>

      {status ? (
        <p className={`status ${status.kind === "error" ? "error" : "ok"}`}>{status.text}</p>
      ) : null}

      {pendingPicker ? (
        <FolderPickerDialog
          title={
            pendingPicker.source === "drive"
              ? `Choose ${config.name} subfolders from Google Drive`
              : `Choose local ${config.name} subfolders`
          }
          sourceLabel={pendingPicker.rootName}
          description={`Check the ${config.name.toLowerCase()} folders and subfolders you want to import.`}
          folders={pendingPicker.groups.map((g) => ({
            path: g.path,
            fileCount: g.files.length,
          }))}
          confirmLabel="Import selected folders"
          onClose={() => setPendingPicker(null)}
          onConfirm={(selectedPaths) => {
            const selectedSet = new Set(selectedPaths);
            const current = pendingPicker;
            setPendingPicker(null);
            if (current.source === "local") {
              const entries = current.groups
                .filter((g) => selectedSet.has(g.path))
                .flatMap((g) => g.files);
              void importFiles(entries);
            } else {
              const chosen = current.groups.filter((g) => selectedSet.has(g.path));
              void importDriveFolderGroups(chosen, current.url, current.token);
            }
          }}
        />
      ) : null}

      {expanded ? (
        <WorkbookTable kind={kind} filters={filters} revision={revision} />
      ) : null}

      {showLocalDialog ? (
        <LocalLocationDialog
          target={kind as LocalLocationTarget}
          title={`${config.name} Workbooks`}
          currentPath={localLocations[kind]}
          onClose={() => setShowLocalDialog(false)}
        />
      ) : null}
    </section>
  );
}

export function ProductWorkspace() {
  const { user, driveAccessToken, connectGoogleDrive, logOut } = useFirebaseAuth();
  const [section, setSection] = useState<WorkspaceSection>("reports");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);
  const [links, setLinks] = useState<WorkspaceDriveLinks>(EMPTY_LINKS);
  const [filters, setFilters] = useState<RecordFilters>(emptyFilters);
  const [workflowUpdates, setWorkflowUpdates] = useState<WorkflowUpdates>({
    filter: null,
    merge: null,
    slots: null,
  });
  const [stepUpdates, setStepUpdates] = useState<DataStepUpdates>(emptyDataStepUpdates);
  const [filterOptions, setFilterOptions] = useState<FilterOptions>({
    products: [],
    models: [],
    distributors: [],
  });
  const [releaseDates, setReleaseDates] = useState<ReleaseDateRow[]>([]);
  const [useFirstSalesDateAsReleaseDate, setUseFirstSalesDateAsReleaseDate] = useState<boolean>(
    () => {
      if (typeof window === "undefined") return false;
      try {
        return window.localStorage.getItem("product-db-it:use-first-sales-date-release:v1") === "1";
      } catch {
        return false;
      }
    },
  );
  const handleUseFirstSalesDateChange = useCallback((nextValue: boolean) => {
    setUseFirstSalesDateAsReleaseDate(nextValue);
    try {
      window.localStorage.setItem(
        "product-db-it:use-first-sales-date-release:v1",
        nextValue ? "1" : "0",
      );
    } catch {
      // Ignore storage errors
    }
  }, []);
  const [space, setSpace] = useState<DatabaseSpaceSummary>(EMPTY_SPACE);
  const [revision, setRevision] = useState(0);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [clearing, setClearing] = useState(false);

  const refreshFilterOptions = useCallback(async () => {
    const dataset = await loadLocalDataset(user.uid);
    const opts = extractDistinctFilterOptions(dataset);
    setFilterOptions((prev) => ({
      products: opts.products.length ? opts.products : prev.products,
      models: opts.models.length ? opts.models : prev.models,
      distributors: opts.distributors.length ? opts.distributors : prev.distributors,
    }));
  }, [user.uid]);

  useEffect(() => {
    let active = true;
    void loadWorkspaceBootData(user.uid)
      .then((boot) => {
        if (!active) return;
        setLinks(boot.links);
        setFilters(boot.workflow.filters);
        setWorkflowUpdates(boot.workflow.updates);
        setStepUpdates(boot.stepUpdates);
        setFilterOptions(boot.filterOptions);
        setReleaseDates(boot.releaseDates);
        setSpace(boot.space);
        setBootError(null);
      })
      .catch((error) => {
        if (!active) return;
        setBootError(formatFirestoreErrorMessage(error, "Could not load workspace data."));
      })
      .finally(() => {
        if (active) setBooting(false);
      });
    return () => {
      active = false;
    };
  }, [user.uid]);

  const handleDriveLinkSaved = (key: DriveLinkKey, url: string | null) => {
    setLinks((prev) => ({ ...prev, [key]: url }));
  };

  const handleDataChanged = (
    patch: Partial<DataStepUpdates>,
    nextSpace: DatabaseSpaceSummary,
  ) => {
    setStepUpdates((prev) => ({ ...prev, ...patch }));
    setSpace(nextSpace);
    setRevision((r) => r + 1);
    void refreshFilterOptions();
  };

  const handleReleaseDatesUpdated = (rows: ReleaseDateRow[], updatedAt: string | null) => {
    setReleaseDates(rows);
    setStepUpdates((prev) => ({ ...prev, releaseDates: updatedAt }));
    setSpace((prev) => ({ ...prev, releaseDateCount: rows.length }));
    setRevision((r) => r + 1);
  };

  const handleClearLoadedData = async () => {
    setClearing(true);
    try {
      const nextSpace = await clearLoadedWorkspaceData(user.uid);
      setSpace(nextSpace);
      setStepUpdates((prev) => ({
        ...prev,
        repair: null,
        sales: null,
        replacement: null,
        append: null,
      }));
      setFilters(emptyFilters());
      setWorkflowUpdates({ filter: null, merge: null, slots: null });
      setFilterOptions({ products: [], models: [], distributors: [] });
      setRevision((r) => r + 1);
      setConfirmClearOpen(false);
    } catch (error) {
      setBootError(formatFirestoreErrorMessage(error, "Could not clear loaded workbook data."));
    } finally {
      setClearing(false);
    }
  };

  const navItems: { id: WorkspaceSection; label: string; icon: typeof BarChart3 }[] = [
    { id: "reports", label: "Reports", icon: BarChart3 },
    { id: "quick", label: "Quick Loading", icon: Zap },
    { id: "data", label: "Data", icon: Database },
    { id: "workflow", label: "Workflow & Filters", icon: SlidersHorizontal },
  ];

  const selectSection = (next: WorkspaceSection) => {
    setSection(next);
    setMobileMenuOpen(false);
  };

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="mobile-menu-btn"
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-label="Toggle navigation menu"
            >
              {mobileMenuOpen ? <X size={18} /> : <Menu size={18} />}
            </button>
            <div className="brand">
              <span className="brand-icon" aria-hidden="true">
                <Database size={18} />
              </span>
              <div className="brand-text">
                <span>Product Database (IT)</span>
                <small>Repair · Sales · Replacement</small>
              </div>
            </div>
          </div>

          <div className="topbar-right">
            <DatabaseSpace space={space} />
            <PWAInstallButton />
            {!driveAccessToken ? (
              <button
                type="button"
                className="header-btn"
                onClick={() => void connectGoogleDrive()}
                title="Authorize Google Drive for this session"
              >
                <HardDrive size={15} aria-hidden="true" />
                <span>Connect Drive</span>
              </button>
            ) : null}
            <span className="account-email" title={user.email ?? ""}>
              {user.email}
            </span>
            <button
              type="button"
              className="header-btn"
              onClick={() => void logOut()}
              title="Sign out"
            >
              <LogOut size={15} aria-hidden="true" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      </header>

      <div className="shell-body">
        <aside className={`sidebar ${mobileMenuOpen ? "open" : ""}`} aria-label="Workspace navigation">
          <nav className="sidebar-nav">
            {navItems.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`nav-item ${section === item.id ? "active" : ""}`}
                  onClick={() => selectSection(item.id)}
                >
                  <Icon size={17} aria-hidden="true" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="sidebar-footer">
            <div className="sidebar-summary">
              <span>Release Dates</span>
              <strong>
                {useFirstSalesDateAsReleaseDate
                  ? "First Sale Date"
                  : `${releaseDates.length.toLocaleString()} models`}
              </strong>
            </div>
            <button
              type="button"
              className="secondary danger-text clear-data-btn"
              disabled={space.totalRows === 0}
              onClick={() => setConfirmClearOpen(true)}
            >
              <Trash2 size={14} aria-hidden="true" />
              <span>Clear Loaded Workbooks</span>
            </button>
          </div>
        </aside>

        {mobileMenuOpen ? (
          <div
            className="mobile-drawer-backdrop"
            role="presentation"
            onClick={() => setMobileMenuOpen(false)}
          />
        ) : null}

        <main className="main-content">
          {bootError ? <p className="status error">{bootError}</p> : null}

          {booting ? (
            <section className="panel">
              <p className="muted">Loading your IT workspace from Firestore and local store...</p>
            </section>
          ) : (
            <>
              {section === "reports" ? (
                <ReportsWorkspace
                  filters={filters}
                  releaseDates={releaseDates}
                  useFirstSalesDateAsReleaseDate={useFirstSalesDateAsReleaseDate}
                  driveLinks={links}
                  slotsUpdatedAt={workflowUpdates.slots}
                  revision={revision}
                  onSnapshotUrlSaved={(url) => handleDriveLinkSaved("snapshotDriveUrl", url)}
                />
              ) : null}

              {section === "quick" ? (
                <QuickLoading
                  links={links}
                  stepUpdates={stepUpdates}
                  workflowFilters={filters}
                  workflowUpdates={workflowUpdates}
                  releaseDates={releaseDates}
                  useFirstSalesDateAsReleaseDate={useFirstSalesDateAsReleaseDate}
                  onUseFirstSalesDateChange={handleUseFirstSalesDateChange}
                  onDriveLinkSaved={handleDriveLinkSaved}
                  onPipelineDataChanged={handleDataChanged}
                  onReleaseDatesUpdated={handleReleaseDatesUpdated}
                  onWorkflowUpdated={(next) => {
                    setWorkflowUpdates(next);
                    setRevision((r) => r + 1);
                  }}
                />
              ) : null}

              {section === "data" ? (
                <div className="section-stack">
                  <DataImportCard
                    kind="repair"
                    count={space.repairCount}
                    updatedAt={stepUpdates.repair}
                    driveUrl={links.repairDriveUrl}
                    filters={filters}
                    revision={revision}
                    onDriveUrlSaved={(url) => handleDriveLinkSaved("repairDriveUrl", url)}
                    onImported={(updatedAt, nextSpace) =>
                      handleDataChanged({ repair: updatedAt }, nextSpace)
                    }
                  />
                  <DataImportCard
                    kind="sales"
                    count={space.salesCount}
                    updatedAt={stepUpdates.sales}
                    driveUrl={links.salesDriveUrl}
                    filters={filters}
                    revision={revision}
                    onDriveUrlSaved={(url) => handleDriveLinkSaved("salesDriveUrl", url)}
                    onImported={(updatedAt, nextSpace) =>
                      handleDataChanged({ sales: updatedAt }, nextSpace)
                    }
                  />
                  <DataImportCard
                    kind="replacement"
                    count={space.replacementCount}
                    updatedAt={stepUpdates.replacement}
                    driveUrl={links.replacementDriveUrl}
                    filters={filters}
                    revision={revision}
                    onDriveUrlSaved={(url) => handleDriveLinkSaved("replacementDriveUrl", url)}
                    onImported={(updatedAt, nextSpace) =>
                      handleDataChanged({ replacement: updatedAt }, nextSpace)
                    }
                  />
                  <ReleaseDatesManager
                    rows={releaseDates}
                    updatedAt={stepUpdates.releaseDates}
                    driveUrl={links.releaseDatesDriveUrl}
                    onDriveUrlSaved={(url) => handleDriveLinkSaved("releaseDatesDriveUrl", url)}
                    onUpdated={handleReleaseDatesUpdated}
                  />
                </div>
              ) : null}

              {section === "workflow" ? (
                <div className="section-stack">
                  <FilterRecords
                    savedFilters={filters}
                    updatedAt={workflowUpdates.filter}
                    options={filterOptions}
                    onSaved={(nextFilters, filterUpdatedAt) => {
                      setFilters(nextFilters);
                      setWorkflowUpdates((prev) => ({ ...prev, filter: filterUpdatedAt }));
                      setRevision((r) => r + 1);
                    }}
                  />
                  <AppendReplacements
                    updatedAt={stepUpdates.append}
                    replacementCount={space.replacementCount}
                    onComplete={(updatedAt, nextSpace) =>
                      handleDataChanged({ append: updatedAt }, nextSpace)
                    }
                  />
                  <SlotsWorkflow
                    filters={filters}
                    updates={workflowUpdates}
                    salesCount={space.salesCount}
                    repairCount={space.repairCount}
                    releaseDates={releaseDates}
                    useFirstSalesDateAsReleaseDate={useFirstSalesDateAsReleaseDate}
                    onWorkflowUpdated={(next) => {
                      setWorkflowUpdates(next);
                      setRevision((r) => r + 1);
                    }}
                  />
                </div>
              ) : null}
            </>
          )}
        </main>
      </div>

      {confirmClearOpen ? (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={() => !clearing && setConfirmClearOpen(false)}
        >
          <div
            className="modal-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="clear-data-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-head">
              <h3 id="clear-data-title">Clear Loaded Workbooks?</h3>
              <button
                type="button"
                className="icon-btn"
                disabled={clearing}
                onClick={() => setConfirmClearOpen(false)}
                aria-label="Close dialog"
              >
                ×
              </button>
            </div>
            <p className="muted">
              This removes all locally stored Repair ({space.repairCount.toLocaleString()}), Sales (
              {space.salesCount.toLocaleString()}), and Replacement (
              {space.replacementCount.toLocaleString()}) rows from this browser and resets workflow
              filters. Your saved Google Drive links and Model Release Dates in Firestore are kept.
            </p>
            <div className="modal-actions">
              <button
                type="button"
                className="secondary"
                disabled={clearing}
                onClick={() => setConfirmClearOpen(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="danger-btn"
                disabled={clearing}
                onClick={() => void handleClearLoadedData()}
              >
                {clearing ? "Clearing..." : "Clear Local Data"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
