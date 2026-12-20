import { useRef, useState, useSyncExternalStore } from "react";
import { generateNightlyAppsScript } from "@/lib/apps-script-generator";
import type { DataStepUpdates } from "@/lib/data-step-updates";
import type { ImportKind } from "@/lib/fields";
import { formatFirestoreErrorMessage } from "@/lib/firestore-errors";
import {
  importWorkbookToStore,
  saveDriveLinkToFirestore,
  saveReleaseDatesToFirestore,
  saveWorkflowToFirestore,
  syncWorkspaceMetaFromLocal,
  type DatabaseSpaceSummary,
  type DriveLinkKey,
  type WorkspaceDriveLinks,
} from "@/lib/firestore-store";
import {
  downloadDriveWorkbook,
  DriveAuthError,
  listDriveWorkbookFolders,
  resolveDriveWorkbookSource,
  type DriveFolderEntry,
} from "@/lib/google-drive";
import {
  canUseNativeFileSystemPicker,
  getSavedLocalLocationsSnapshot,
  getServerLocalLocationsSnapshot,
  groupFileListIntoFolders,
  isFilePickerBlockedError,
  pickNativeFolderWithMemory,
  rememberSessionFolderGroups,
  reopenSavedHandleForFolder,
  subscribeLocalLocations,
  type LocalLocationTarget,
  type PickedFolderGroup,
} from "@/lib/local-locations";
import {
  appendReplacementsIntoRepairs,
  calculateSalesSlotsLocally,
  extractFirstSalesDatesByModel,
  loadLocalDataset,
  mergeRepairsOntoSales,
} from "@/lib/local-workbook-store";
import { parseReleaseDatesFile, parseWorkbookFile } from "@/lib/parse-workbook-client";
import type { RecordFilters, WorkflowUpdates } from "@/lib/record-filters";
import { normalizeModelLookup, type ReleaseDateRow } from "@/lib/release-dates";
import { useFirebaseAuth } from "./firebase-provider";
import { FolderPickerDialog } from "./folder-picker-dialog";
import { LocalLocationDialog } from "./local-location-dialog";
import { StepUpdated } from "./step-updated";

type PipelineStepState = "idle" | "running" | "done" | "skipped" | "error";

type PipelineStep = {
  id: string;
  label: string;
  state: PipelineStepState;
  detail: string;
};

const INITIAL_STEPS: PipelineStep[] = [
  { id: "repair", label: "Load Repair workbooks", state: "idle", detail: "" },
  { id: "sales", label: "Load Sales workbooks (skipping Product N/A)", state: "idle", detail: "" },
  { id: "replacement", label: "Load Replacement workbooks", state: "idle", detail: "" },
  { id: "releaseDates", label: "Sync Model Release Dates", state: "idle", detail: "" },
  { id: "append", label: "Append Replacements into Repairs", state: "idle", detail: "" },
  { id: "merge", label: "Merge Repairs onto Sales (SL No ↔ Barcode)", state: "idle", detail: "" },
  { id: "slots", label: "Calculate Sales / Repair / Age Slots", state: "idle", detail: "" },
];

export function QuickLoading({
  links,
  stepUpdates,
  workflowFilters,
  workflowUpdates,
  releaseDates,
  useFirstSalesDateAsReleaseDate,
  onUseFirstSalesDateChange,
  onDriveLinkSaved,
  onPipelineDataChanged,
  onReleaseDatesUpdated,
  onWorkflowUpdated,
}: {
  links: WorkspaceDriveLinks;
  stepUpdates: DataStepUpdates;
  workflowFilters: RecordFilters;
  workflowUpdates: WorkflowUpdates;
  releaseDates: ReleaseDateRow[];
  useFirstSalesDateAsReleaseDate: boolean;
  onUseFirstSalesDateChange: (value: boolean) => void;
  onDriveLinkSaved: (key: DriveLinkKey, url: string | null) => void;
  onPipelineDataChanged: (patch: Partial<DataStepUpdates>, space: DatabaseSpaceSummary) => void;
  onReleaseDatesUpdated: (rows: ReleaseDateRow[], updatedAt: string | null) => void;
  onWorkflowUpdated: (updates: WorkflowUpdates) => void;
}) {
  const { user, driveAccessToken, connectGoogleDrive, clearDriveToken } = useFirebaseAuth();
  const localLocations = useSyncExternalStore(
    subscribeLocalLocations,
    getSavedLocalLocationsSnapshot,
    getServerLocalLocationsSnapshot,
  );

  const [driveDrafts, setDriveDrafts] = useState<Record<DriveLinkKey, string>>({
    repairDriveUrl: links.repairDriveUrl ?? "",
    salesDriveUrl: links.salesDriveUrl ?? "",
    replacementDriveUrl: links.replacementDriveUrl ?? "",
    releaseDatesDriveUrl: links.releaseDatesDriveUrl ?? "",
    snapshotDriveUrl: links.snapshotDriveUrl ?? "",
  });
  const [steps, setSteps] = useState<PipelineStep[]>(INITIAL_STEPS);
  const [running, setRunning] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [editingLocalTarget, setEditingLocalTarget] = useState<{
    target: LocalLocationTarget;
    title: string;
  } | null>(null);
  const [showAppsScript, setShowAppsScript] = useState(false);
  const [copiedScript, setCopiedScript] = useState(false);
  const [scanningDriveTarget, setScanningDriveTarget] = useState<ImportKind | null>(null);
  const [queuedLocalSummary, setQueuedLocalSummary] = useState<
    Partial<Record<LocalLocationTarget, { folderCount: number; fileCount: number }>>
  >({});
  const [queuedDriveFolders, setQueuedDriveFolders] = useState<
    Partial<Record<ImportKind, DriveFolderEntry[]>>
  >({});
  const [pendingFolderPicker, setPendingFolderPicker] = useState<
    | {
        source: "local";
        target: LocalLocationTarget;
        title: string;
        rootName: string;
        groups: PickedFolderGroup[];
      }
    | {
        source: "drive";
        kind: ImportKind;
        title: string;
        rootName: string;
        groups: DriveFolderEntry[];
      }
    | null
  >(null);
  const abortRef = useRef<AbortController | null>(null);
  const fallbackFolderInputRef = useRef<HTMLInputElement | null>(null);
  const pendingLocalTargetRef = useRef<{
    target: LocalLocationTarget;
    title: string;
  } | null>(null);

  const setStep = (id: string, state: PipelineStepState, detail: string) => {
    setSteps((prev) => prev.map((s) => (s.id === id ? { ...s, state, detail } : s)));
  };

  const saveLink = async (key: DriveLinkKey) => {
    setNotice(null);
    try {
      const saved = await saveDriveLinkToFirestore(user.uid, key, driveDrafts[key]);
      setDriveDrafts((prev) => ({ ...prev, [key]: saved ?? "" }));
      onDriveLinkSaved(key, saved);
      setNotice({
        kind: "ok",
        text: saved ? "Saved Google Drive link." : "Cleared Google Drive link.",
      });
    } catch (error) {
      setNotice({
        kind: "error",
        text: formatFirestoreErrorMessage(error, "Could not save Google Drive link."),
      });
    }
  };

  const runDrivePipeline = async () => {
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    setNotice(null);
    setSteps(INITIAL_STEPS);

    let activeReleaseDates = releaseDates;

    try {
      let token = driveAccessToken;
      if (!token) token = await connectGoogleDrive();
      if (!token) {
        setNotice({ kind: "error", text: "Google Drive sign-in was cancelled." });
        return;
      }

      const importDriveKind = async (kind: ImportKind, url: string | null) => {
        const preselectedFolders = queuedDriveFolders[kind];
        if (!url && (!preselectedFolders || preselectedFolders.length === 0)) {
          setStep(kind, "skipped", "No Drive folder link configured");
          return;
        }
        let files: DriveFolderEntry["files"] = [];
        if (preselectedFolders && preselectedFolders.length > 0) {
          files = preselectedFolders.flatMap((f) => f.files);
          setStep(
            kind,
            "running",
            `Using ${preselectedFolders.length} selected Drive subfolder${preselectedFolders.length === 1 ? "" : "s"} (${files.length} files)...`,
          );
        } else {
          setStep(kind, "running", "Scanning Google Drive folder...");
          const { folders } = await listDriveWorkbookFolders(url!, token!, controller.signal);
          files = folders.flatMap((f) => f.files);
        }
        if (!files.length) {
          setStep(kind, "skipped", "No Excel/Sheets files found in folder");
          return;
        }
        let inserted = 0;
        let skipped = 0;
        let excludedNa = 0;
        let lastSpace: DatabaseSpaceSummary | null = null;
        let lastUpdatedAt = new Date().toISOString();

        for (let i = 0; i < files.length; i++) {
          if (controller.signal.aborted) break;
          const entry = files[i];
          setStep(kind, "running", `Downloading ${i + 1}/${files.length}: ${entry.driveFile.name}`);
          const file = await downloadDriveWorkbook(entry.driveFile, token!, controller.signal);
          const parsed = await parseWorkbookFile(file, kind);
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
          onPipelineDataChanged({ [kind]: lastUpdatedAt }, lastSpace);
        }
        const naPart = kind === "sales" && excludedNa > 0 ? ` · ${excludedNa.toLocaleString()} N/A skipped` : "";
        setStep(
          kind,
          "done",
          `${inserted.toLocaleString()} inserted · ${skipped.toLocaleString()} duplicates${naPart}`,
        );
      };

      await importDriveKind("repair", driveDrafts.repairDriveUrl.trim() || links.repairDriveUrl);
      if (!controller.signal.aborted) {
        await importDriveKind("sales", driveDrafts.salesDriveUrl.trim() || links.salesDriveUrl);
      }
      if (!controller.signal.aborted) {
        await importDriveKind(
          "replacement",
          driveDrafts.replacementDriveUrl.trim() || links.replacementDriveUrl,
        );
      }

      if (!controller.signal.aborted) {
        if (useFirstSalesDateAsReleaseDate) {
          const ds = await loadLocalDataset(user.uid);
          const derived = extractFirstSalesDatesByModel(ds);
          setStep(
            "releaseDates",
            "done",
            `Using first sales date for ${derived.size.toLocaleString()} models`,
          );
        } else {
          const rdUrl = driveDrafts.releaseDatesDriveUrl.trim() || links.releaseDatesDriveUrl;
          if (!rdUrl) {
            setStep("releaseDates", "skipped", "Using existing saved release dates");
          } else {
            setStep("releaseDates", "running", "Downloading release dates workbook...");
            const { files } = await resolveDriveWorkbookSource(rdUrl, token, controller.signal);
            if (!files.length) {
              setStep("releaseDates", "skipped", "No workbook found at Drive link");
            } else {
              const file = await downloadDriveWorkbook(files[0].driveFile, token, controller.signal);
              const parsed = await parseReleaseDatesFile(file);
              const saved = await saveReleaseDatesToFirestore(user.uid, parsed);
              activeReleaseDates = saved.rows;
              onReleaseDatesUpdated(saved.rows, saved.updatedAt);
              setStep("releaseDates", "done", `${saved.rows.length.toLocaleString()} models synced`);
            }
          }
        }
      }

      await runPostImportSteps(controller.signal, activeReleaseDates);
    } catch (error) {
      if (error instanceof DriveAuthError) clearDriveToken();
      setNotice({
        kind: "error",
        text: formatFirestoreErrorMessage(error, "Quick loading from Google Drive stopped due to an error."),
      });
    } finally {
      abortRef.current = null;
      setRunning(false);
    }
  };

  const runLocalPipeline = async () => {
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    setNotice(null);
    setSteps(INITIAL_STEPS);

    try {
      const importLocalKind = async (kind: ImportKind) => {
        setStep(kind, "running", "Checking remembered local folder...");
        const groups = await reopenSavedHandleForFolder(kind);
        if (!groups || !groups.length) {
          setStep(kind, "skipped", "No remembered local folder handle");
          return;
        }
        const files = groups.flatMap((g) => g.files);
        let inserted = 0;
        let skipped = 0;
        let excludedNa = 0;
        let lastSpace: DatabaseSpaceSummary | null = null;
        let lastUpdatedAt = new Date().toISOString();

        for (let i = 0; i < files.length; i++) {
          if (controller.signal.aborted) break;
          const entry = files[i];
          setStep(kind, "running", `Reading ${i + 1}/${files.length}: ${entry.file.name}`);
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
          onPipelineDataChanged({ [kind]: lastUpdatedAt }, lastSpace);
        }
        const naPart = kind === "sales" && excludedNa > 0 ? ` · ${excludedNa.toLocaleString()} N/A skipped` : "";
        setStep(
          kind,
          "done",
          `${inserted.toLocaleString()} inserted · ${skipped.toLocaleString()} duplicates${naPart}`,
        );
      };

      await importLocalKind("repair");
      if (!controller.signal.aborted) await importLocalKind("sales");
      if (!controller.signal.aborted) await importLocalKind("replacement");

      let activeReleaseDates = releaseDates;
      if (!controller.signal.aborted) {
        if (useFirstSalesDateAsReleaseDate) {
          const ds = await loadLocalDataset(user.uid);
          const derived = extractFirstSalesDatesByModel(ds);
          setStep(
            "releaseDates",
            "done",
            `Using first sales date for ${derived.size.toLocaleString()} models`,
          );
        } else {
          const rdGroups = await reopenSavedHandleForFolder("releaseDates");
          const rdFile = rdGroups?.flatMap((g) => g.files)[0]?.file;
          if (rdFile) {
            setStep("releaseDates", "running", `Reading ${rdFile.name}...`);
            const parsed = await parseReleaseDatesFile(rdFile);
            const saved = await saveReleaseDatesToFirestore(user.uid, parsed);
            activeReleaseDates = saved.rows;
            onReleaseDatesUpdated(saved.rows, saved.updatedAt);
            setStep("releaseDates", "done", `${saved.rows.length.toLocaleString()} models synced`);
          } else {
            setStep("releaseDates", "skipped", "Using saved Firestore release dates");
          }
        }
      }

      await runPostImportSteps(controller.signal, activeReleaseDates);
    } catch (error) {
      setNotice({
        kind: "error",
        text: formatFirestoreErrorMessage(error, "Quick loading from local folders failed."),
      });
    } finally {
      abortRef.current = null;
      setRunning(false);
    }
  };

  const runPostImportSteps = async (
    signal: AbortSignal,
    activeReleaseDates: ReleaseDateRow[],
  ) => {
    if (signal.aborted) return;

    setStep("append", "running", "Appending replacements into repairs...");
    const appendRes = await appendReplacementsIntoRepairs(
      user.uid,
      (done, total, appended) => {
        setStep("append", "running", `${done.toLocaleString()}/${total.toLocaleString()} (${appended.toLocaleString()} appended)`);
      },
      signal,
    );
    const appendNow = new Date().toISOString();
    const dsAfterAppend = await loadLocalDataset(user.uid);
    const spaceAfterAppend = await syncWorkspaceMetaFromLocal(user.uid, dsAfterAppend, {
      append: appendNow,
    });
    onPipelineDataChanged({ append: appendNow }, spaceAfterAppend);
    setStep("append", "done", `${appendRes.appended.toLocaleString()} appended`);

    if (signal.aborted) return;
    setStep("merge", "running", "Matching Sales SL No to Repair Barcode...");
    const mergeRes = await mergeRepairsOntoSales(
      user.uid,
      workflowFilters,
      (done, total, matched) => {
        setStep("merge", "running", `${done.toLocaleString()}/${total.toLocaleString()} (${matched.toLocaleString()} matched)`);
      },
      signal,
    );
    const mergeNow = new Date().toISOString();
    const afterMerge = await saveWorkflowToFirestore(user.uid, workflowFilters, {
      merge: mergeNow,
    });
    onWorkflowUpdated(afterMerge.updates);
    setStep("merge", "done", `${mergeRes.matched.toLocaleString()} repairs matched onto sales`);

    if (signal.aborted) return;
    setStep("slots", "running", "Computing Sales, Repair, and Age slots...");
    const releaseMap = new Map<string, string | null>();
    for (const rd of activeReleaseDates) {
      releaseMap.set(normalizeModelLookup(rd.model), rd.releaseDate);
    }
    const slotRes = await calculateSalesSlotsLocally(
      user.uid,
      workflowFilters,
      releaseMap,
      (done, total, calculated) => {
        setStep("slots", "running", `${done.toLocaleString()}/${total.toLocaleString()} (${calculated.toLocaleString()} slotted)`);
      },
      signal,
      { useFirstSalesDateAsReleaseDate },
    );
    const slotNow = new Date().toISOString();
    const afterSlots = await saveWorkflowToFirestore(user.uid, workflowFilters, {
      slots: slotNow,
    });
    onWorkflowUpdated(afterSlots.updates);
    setStep("slots", "done", `${slotRes.calculated.toLocaleString()} rows slotted`);

    setNotice({
      kind: "ok",
      text: "Quick Loading pipeline completed. Reports are ready to inspect or export.",
    });
  };

  const scriptText = showAppsScript
    ? generateNightlyAppsScript({
        repairDriveUrl: driveDrafts.repairDriveUrl || links.repairDriveUrl,
        salesDriveUrl: driveDrafts.salesDriveUrl || links.salesDriveUrl,
        replacementDriveUrl: driveDrafts.replacementDriveUrl || links.replacementDriveUrl,
        snapshotDriveUrl: driveDrafts.snapshotDriveUrl || links.snapshotDriveUrl,
        releaseDates,
        useFirstSalesDateAsReleaseDate,
      })
    : "";

  const handlePickDriveSubfolders = async (kind: ImportKind, label: string, url: string) => {
    if (!url.trim()) {
      setNotice({
        kind: "error",
        text: `Paste a Google Drive folder URL for ${label} first.`,
      });
      return;
    }
    setScanningDriveTarget(kind);
    setNotice(null);
    try {
      let token = driveAccessToken;
      if (!token) token = await connectGoogleDrive();
      if (!token) {
        setNotice({ kind: "error", text: "Google Drive sign-in was cancelled." });
        return;
      }
      const listing = await listDriveWorkbookFolders(url.trim(), token);
      if (!listing.folders.length) {
        setNotice({
          kind: "error",
          text: `No Excel workbooks or Google Sheets found inside "${listing.rootName}".`,
        });
        return;
      }
      setPendingFolderPicker({
        source: "drive",
        kind,
        title: `Choose ${label} subfolders from Google Drive`,
        rootName: listing.rootName,
        groups: listing.folders,
      });
    } catch (error) {
      if (error instanceof DriveAuthError) clearDriveToken();
      setNotice({
        kind: "error",
        text: formatFirestoreErrorMessage(error, `Could not list Drive subfolders for ${label}.`),
      });
    } finally {
      setScanningDriveTarget(null);
    }
  };

  const linkRows: {
    key: DriveLinkKey;
    importKind?: ImportKind;
    localTarget?: LocalLocationTarget;
    label: string;
    placeholder: string;
    updatedAt?: string | null;
  }[] = [
    {
      key: "repairDriveUrl",
      importKind: "repair",
      localTarget: "repair",
      label: "Repair Folder",
      placeholder: "https://drive.google.com/drive/folders/...",
      updatedAt: stepUpdates.repair,
    },
    {
      key: "salesDriveUrl",
      importKind: "sales",
      localTarget: "sales",
      label: "Sales Folder (auto-skips Product = N/A)",
      placeholder: "https://drive.google.com/drive/folders/...",
      updatedAt: stepUpdates.sales,
    },
    {
      key: "replacementDriveUrl",
      importKind: "replacement",
      localTarget: "replacement",
      label: "Replacement Folder",
      placeholder: "https://drive.google.com/drive/folders/...",
      updatedAt: stepUpdates.replacement,
    },
    {
      key: "releaseDatesDriveUrl",
      localTarget: "releaseDates",
      label: "Model Release Dates Workbook / Folder",
      placeholder: "https://docs.google.com/spreadsheets/d/...",
      updatedAt: stepUpdates.releaseDates,
    },
    {
      key: "snapshotDriveUrl",
      label: "Report Snapshot Folder (JSON Sync)",
      placeholder: "https://drive.google.com/drive/folders/...",
    },
  ];

  return (
    <div className="section-stack">
      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>Quick Loading Pipeline</h2>
            <p className="muted">
              Connect your Google Drive folders or remember local device folders once, then run the
              full IT import → append → merge → slot sequence in one click.
            </p>
          </div>
          <div className="step-stack">
            <StepUpdated label="Last merge" timestamp={workflowUpdates.merge} />
            <StepUpdated label="Last slots" timestamp={workflowUpdates.slots} />
          </div>
        </div>

        <div className="quick-links-list">
          {linkRows.map((row) => {
            const isReleaseDatesRow = row.key === "releaseDatesDriveUrl";
            const releaseDateLocked = isReleaseDatesRow && useFirstSalesDateAsReleaseDate;
            const localLabel = row.localTarget ? localLocations[row.localTarget] : "";
            const localQueue = row.localTarget ? queuedLocalSummary[row.localTarget] : undefined;
            const driveQueue = row.importKind ? queuedDriveFolders[row.importKind] : undefined;
            const driveQueueFiles = driveQueue
              ? driveQueue.reduce((sum, folder) => sum + folder.files.length, 0)
              : 0;
            return (
              <div key={row.key} className="quick-link-row">
                <div className="quick-link-meta">
                  <strong>{row.label}</strong>
                  <div className="step-stack">
                    {releaseDateLocked ? (
                      <span className="queued-folder-badge">
                        Using earliest Sale Date per model
                      </span>
                    ) : null}
                    {!releaseDateLocked && localQueue ? (
                      <span className="queued-folder-badge">
                        Local: {localQueue.folderCount} {localQueue.folderCount === 1 ? "folder" : "folders"} ·{" "}
                        {localQueue.fileCount.toLocaleString()} {localQueue.fileCount === 1 ? "file" : "files"}
                      </span>
                    ) : null}
                    {driveQueue && driveQueue.length > 0 ? (
                      <span className="queued-folder-badge">
                        Drive: {driveQueue.length} {driveQueue.length === 1 ? "folder" : "folders"} ·{" "}
                        {driveQueueFiles.toLocaleString()} {driveQueueFiles === 1 ? "file" : "files"}
                      </span>
                    ) : null}
                    {row.updatedAt ? <StepUpdated label="Updated" timestamp={row.updatedAt} /> : null}
                  </div>
                </div>
                <div className="drive-link-bar">
                  <input
                    type="url"
                    value={driveDrafts[row.key]}
                    disabled={running || releaseDateLocked}
                    onChange={(e) => {
                      const val = e.target.value;
                      setDriveDrafts((prev) => ({ ...prev, [row.key]: val }));
                      if (row.importKind) {
                        setQueuedDriveFolders((prev) => {
                          if (!prev[row.importKind!]) return prev;
                          const next = { ...prev };
                          delete next[row.importKind!];
                          return next;
                        });
                      }
                    }}
                    placeholder={row.placeholder}
                    aria-label={row.label}
                  />
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => void saveLink(row.key)}
                    disabled={running || releaseDateLocked}
                  >
                    Save
                  </button>
                  {row.localTarget ? (
                    <button
                      type="button"
                      className="secondary"
                      disabled={running || releaseDateLocked}
                      onClick={async () => {
                        const target = row.localTarget!;
                        setNotice(null);
                        if (canUseNativeFileSystemPicker()) {
                          try {
                            const groups = await pickNativeFolderWithMemory(target);
                            if (groups && groups.length > 0) {
                              const rootName = groups[0].path.split("/")[0] || row.label;
                              setPendingFolderPicker({
                                source: "local",
                                target,
                                title: `Choose local ${row.label} subfolders`,
                                rootName,
                                groups,
                              });
                            } else if (groups) {
                              setNotice({
                                kind: "error",
                                text: `No Excel workbooks found in that folder for ${row.label}.`,
                              });
                            }
                            return;
                          } catch (error) {
                            if (!isFilePickerBlockedError(error)) {
                              setNotice({
                                kind: "error",
                                text: formatFirestoreErrorMessage(
                                  error,
                                  `Could not access local folder for ${row.label}.`,
                                ),
                              });
                              return;
                            }
                          }
                        }
                        pendingLocalTargetRef.current = { target, title: row.label };
                        if (fallbackFolderInputRef.current) {
                          fallbackFolderInputRef.current.value = "";
                          fallbackFolderInputRef.current.click();
                        } else {
                          setEditingLocalTarget({ target, title: row.label });
                        }
                      }}
                    >
                      {localLabel ? `Local: ${localLabel}` : "Pick Local Folder"}
                    </button>
                  ) : null}
                  {row.importKind ? (
                    <button
                      type="button"
                      className="secondary"
                      disabled={running || scanningDriveTarget !== null}
                      onClick={() =>
                        void handlePickDriveSubfolders(
                          row.importKind!,
                          row.label,
                          driveDrafts[row.key] || links[row.key] || "",
                        )
                      }
                    >
                      {scanningDriveTarget === row.importKind
                        ? "Scanning Drive..."
                        : "Pick Drive Folders"}
                    </button>
                  ) : null}
                </div>
                {isReleaseDatesRow ? (
                  <label className="inline-checkbox-row">
                    <input
                      type="checkbox"
                      checked={useFirstSalesDateAsReleaseDate}
                      disabled={running}
                      onChange={(e) => onUseFirstSalesDateChange(e.target.checked)}
                    />
                    <span>Use first sales date as released date</span>
                  </label>
                ) : null}
              </div>
            );
          })}
        </div>

        <input
          ref={fallbackFolderInputRef}
          type="file"
          hidden
          multiple
          // @ts-expect-error webkitdirectory is supported by Chromium/WebKit/Gecko
          webkitdirectory=""
          onChange={(e) => {
            const pending = pendingLocalTargetRef.current;
            pendingLocalTargetRef.current = null;
            const files = e.target.files;
            if (!pending || !files || files.length === 0) return;
            const grouped = groupFileListIntoFolders(files);
            if (grouped.fileCount === 0 || grouped.groups.length === 0) {
              setNotice({
                kind: "error",
                text: `No Excel workbooks found in "${grouped.folderName || "selected folder"}".`,
              });
              return;
            }
            setPendingFolderPicker({
              source: "local",
              target: pending.target,
              title: `Choose local ${pending.title} subfolders`,
              rootName: grouped.folderName || pending.title,
              groups: grouped.groups,
            });
          }}
        />

        <div className="panel-actions">
          <button type="button" onClick={() => void runDrivePipeline()} disabled={running}>
            {running ? "Running Pipeline..." : "Run All from Google Drive"}
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() => void runLocalPipeline()}
            disabled={running}
          >
            Run All from Remembered Local Folders
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() => setShowAppsScript(true)}
            disabled={running}
          >
            Nightly Apps Script
          </button>
          {running ? (
            <button
              type="button"
              className="secondary danger-text"
              onClick={() => abortRef.current?.abort()}
            >
              Stop
            </button>
          ) : null}
        </div>

        {notice ? (
          <p className={`status ${notice.kind === "error" ? "error" : "ok"}`}>{notice.text}</p>
        ) : null}

        <ol className="pipeline-steps">
          {steps.map((step) => (
            <li key={step.id} className={`pipeline-step step-${step.state}`}>
              <span className="step-dot" aria-hidden="true" />
              <span className="step-title">{step.label}</span>
              <span className="step-detail">{step.detail || step.state}</span>
            </li>
          ))}
        </ol>
      </section>

      {pendingFolderPicker ? (
        <FolderPickerDialog
          title={pendingFolderPicker.title}
          sourceLabel={pendingFolderPicker.rootName}
          description="Check the folders and subfolders you want to include in Quick Loading."
          folders={pendingFolderPicker.groups.map((g) => ({
            path: g.path,
            fileCount: g.files.length,
          }))}
          confirmLabel="Queue selected folders"
          onClose={() => setPendingFolderPicker(null)}
          onConfirm={(selectedPaths) => {
            const selectedSet = new Set(selectedPaths);
            if (pendingFolderPicker.source === "local") {
              const chosenGroups = pendingFolderPicker.groups.filter((g) =>
                selectedSet.has(g.path),
              );
              const summary = rememberSessionFolderGroups(
                pendingFolderPicker.target,
                pendingFolderPicker.rootName,
                chosenGroups,
              );
              setQueuedLocalSummary((prev) => ({
                ...prev,
                [pendingFolderPicker.target]: summary,
              }));
              setNotice({
                kind: "ok",
                text: `Queued ${summary.folderCount} local ${summary.folderCount === 1 ? "folder" : "folders"} (${summary.fileCount.toLocaleString()} ${summary.fileCount === 1 ? "workbook" : "workbooks"}) for ${pendingFolderPicker.rootName}. Click "Run All from Remembered Local Folders" to import.`,
              });
            } else {
              const chosenGroups = pendingFolderPicker.groups.filter((g) =>
                selectedSet.has(g.path),
              );
              const fileCount = chosenGroups.reduce((sum, g) => sum + g.files.length, 0);
              setQueuedDriveFolders((prev) => ({
                ...prev,
                [pendingFolderPicker.kind]: chosenGroups,
              }));
              setNotice({
                kind: "ok",
                text: `Queued ${chosenGroups.length} Google Drive ${chosenGroups.length === 1 ? "folder" : "folders"} (${fileCount.toLocaleString()} ${fileCount === 1 ? "workbook" : "workbooks"}) from "${pendingFolderPicker.rootName}". Click "Run All from Google Drive" to import.`,
              });
            }
            setPendingFolderPicker(null);
          }}
        />
      ) : null}

      {editingLocalTarget ? (
        <LocalLocationDialog
          target={editingLocalTarget.target}
          title={editingLocalTarget.title}
          currentPath={localLocations[editingLocalTarget.target]}
          onClose={() => setEditingLocalTarget(null)}
        />
      ) : null}

      {showAppsScript ? (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={() => setShowAppsScript(false)}
        >
          <div
            className="modal-card modal-wide"
            role="dialog"
            aria-modal="true"
            aria-labelledby="apps-script-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-head">
              <h3 id="apps-script-title">IT Nightly Google Apps Script</h3>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setShowAppsScript(false)}
                aria-label="Close Apps Script dialog"
              >
                ×
              </button>
            </div>
            <p className="muted">
              Paste this script into Google Apps Script to scan only the{" "}
              <strong>last 2 months</strong> and write{" "}
              <code>product-db-it-recent-2m-snapshot.json</code> nightly without overwriting your
              full base snapshot (avoiding the 6-minute execution limit). It preserves IT Sales{" "}
              <code>Product = N/A</code> skipping and <code>SL No ↔ Barcode</code> matching, and
              merges with zero overlap when refreshed in Reports.
            </p>
            <textarea
              className="script-output"
              readOnly
              value={scriptText}
              rows={16}
              aria-label="Generated Google Apps Script code"
            />
            <div className="modal-actions">
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(scriptText);
                  setCopiedScript(true);
                  window.setTimeout(() => setCopiedScript(false), 1800);
                }}
              >
                {copiedScript ? "Copied Script" : "Copy Apps Script"}
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => setShowAppsScript(false)}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
