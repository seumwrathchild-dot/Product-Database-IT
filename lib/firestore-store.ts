import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from "firebase/firestore";
import type { User } from "firebase/auth";
import { db } from "./firebase";
import { handleFirestoreError, OperationType } from "./firestore-errors";
import type { DataStepUpdates } from "./data-step-updates";
import type { ImportKind } from "./fields";
import { normalizeDriveUrl } from "./google-drive";
import {
  clearLocalDataset,
  estimateDatasetBytes,
  extractDistinctFilterOptions,
  importWorkbookRowsLocally,
  loadLocalDataset,
  type LocalDataset,
  type SourceRowTuple,
} from "./local-workbook-store";
import {
  emptyFilters,
  normalizeFilter,
  type FilterOptions,
  type RecordFilters,
  type SavedWorkflow,
  type WorkflowUpdates,
} from "./record-filters";
import {
  isIsoCalendarDate,
  normalizeProductCategory,
  releaseDateModelKey,
  releaseDateModelLimit,
  type ReleaseDateImportRow,
  type ReleaseDateRow,
} from "./release-dates";

export type DriveLinkKey =
  | "repairDriveUrl"
  | "salesDriveUrl"
  | "replacementDriveUrl"
  | "releaseDatesDriveUrl"
  | "snapshotDriveUrl";

export type WorkspaceDriveLinks = Record<DriveLinkKey, string | null>;

export type DatabaseSpaceSummary = {
  totalRows: number;
  estimatedBytes: number;
  repairCount: number;
  salesCount: number;
  replacementCount: number;
  releaseDateCount: number;
};

export type WorkspaceBootData = {
  links: WorkspaceDriveLinks;
  workflow: SavedWorkflow;
  stepUpdates: DataStepUpdates;
  filterOptions: FilterOptions;
  releaseDates: ReleaseDateRow[];
  hasReleaseDates: boolean;
  space: DatabaseSpaceSummary;
};

const EMPTY_LINKS: WorkspaceDriveLinks = {
  repairDriveUrl: null,
  salesDriveUrl: null,
  replacementDriveUrl: null,
  releaseDatesDriveUrl: null,
  snapshotDriveUrl: null,
};

function userDocRef(uid: string) {
  return doc(db, "users", uid);
}

function metaDocRef(uid: string) {
  return doc(db, "users", uid, "workspace", "meta");
}

function linksDocRef(uid: string) {
  return doc(db, "users", uid, "workspace", "links");
}

function workflowDocRef(uid: string) {
  return doc(db, "users", uid, "workspace", "workflow");
}

function releaseDatesColRef(uid: string) {
  return collection(db, "users", uid, "releaseDates");
}

function optionalIso(val: unknown): string | null {
  return typeof val === "string" && val.trim() ? val.trim().slice(0, 40) : null;
}

function stringList(val: unknown, max: number): string[] {
  if (!Array.isArray(val)) return [];
  return val
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    .map((v) => v.trim().slice(0, 160))
    .slice(0, max);
}

const inFlightProfiles = new Map<string, Promise<void>>();

/**
 * Ensures /users/{uid} exists FIRST before any subcollection reads/writes,
 * satisfying `hasParentProfile(userId)` in firestore.rules.
 */
export function ensureUserProfile(user: User): Promise<void> {
  const existingPromise = inFlightProfiles.get(user.uid);
  if (existingPromise) return existingPromise;

  const task = (async () => {
    const path = `users/${user.uid}`;
    const ref = userDocRef(user.uid);
    const email = (user.email ?? "").slice(0, 320);
    const displayName = (user.displayName ?? user.email ?? "User").slice(0, 200);

    let snap;
    try {
      snap = await getDoc(ref);
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, path);
    }

    if (!snap.exists()) {
      try {
        await setDoc(ref, {
          ownerId: user.uid,
          email,
          displayName,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, path);
      }
      return;
    }

    const existing = snap.data() as { email?: string; displayName?: string };
    if (existing.email !== email || existing.displayName !== displayName) {
      try {
        await updateDoc(ref, {
          email,
          displayName,
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, path);
      }
    }
  })().finally(() => {
    inFlightProfiles.delete(user.uid);
  });

  inFlightProfiles.set(user.uid, task);
  return task;
}

async function ensureMetaDoc(uid: string): Promise<Record<string, unknown>> {
  const path = `users/${uid}/workspace/meta`;
  const ref = metaDocRef(uid);
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) return snap.data();
    const initial = {
      ownerId: uid,
      nextRepairSeqId: 1,
      nextSalesSeqId: 1,
      nextReplacementSeqId: 1,
      estimatedBytes: 0,
      repairCount: 0,
      salesCount: 0,
      replacementCount: 0,
      releaseDateCount: 0,
      repairUpdatedAt: null,
      salesUpdatedAt: null,
      replacementUpdatedAt: null,
      appendUpdatedAt: null,
      releaseDatesUpdatedAt: null,
      hasReleaseDates: false,
      products: [] as string[],
      models: [] as string[],
      distributors: [] as string[],
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    await setDoc(ref, initial);
    return initial;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

async function ensureLinksDoc(uid: string): Promise<WorkspaceDriveLinks> {
  const path = `users/${uid}/workspace/links`;
  const ref = linksDocRef(uid);
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const data = snap.data();
      return {
        repairDriveUrl: normalizeDriveUrl(data.repairDriveUrl as string | null),
        salesDriveUrl: normalizeDriveUrl(data.salesDriveUrl as string | null),
        replacementDriveUrl: normalizeDriveUrl(data.replacementDriveUrl as string | null),
        releaseDatesDriveUrl: normalizeDriveUrl(data.releaseDatesDriveUrl as string | null),
        snapshotDriveUrl: normalizeDriveUrl(data.snapshotDriveUrl as string | null),
      };
    }
    await setDoc(ref, {
      ownerId: uid,
      ...EMPTY_LINKS,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return { ...EMPTY_LINKS };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

async function ensureWorkflowDoc(uid: string): Promise<SavedWorkflow> {
  const path = `users/${uid}/workspace/workflow`;
  const ref = workflowDocRef(uid);
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const data = snap.data();
      return {
        filters: normalizeFilter({
          products: stringList(data.products, 100),
          models: stringList(data.models, 100),
          distributors: stringList(data.distributors, 100),
        }),
        updates: {
          filter: optionalIso(data.filterUpdatedAt),
          merge: optionalIso(data.mergeUpdatedAt),
          slots: optionalIso(data.slotsUpdatedAt),
        },
      };
    }
    await setDoc(ref, {
      ownerId: uid,
      products: [],
      models: [],
      distributors: [],
      filterUpdatedAt: null,
      mergeUpdatedAt: null,
      slotsUpdatedAt: null,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return {
      filters: emptyFilters(),
      updates: { filter: null, merge: null, slots: null },
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function loadReleaseDatesFromFirestore(uid: string): Promise<ReleaseDateRow[]> {
  const path = `users/${uid}/releaseDates`;
  try {
    const q = query(
      releaseDatesColRef(uid),
      where("ownerId", "==", uid),
      limit(releaseDateModelLimit),
    );
    const snap = await getDocs(q);
    const rows: ReleaseDateRow[] = [];
    snap.forEach((docSnap) => {
      const d = docSnap.data();
      if (typeof d.model !== "string" || !d.model.trim()) return;
      rows.push({
        modelKey: docSnap.id,
        model: d.model,
        releaseDate: isIsoCalendarDate(d.releaseDate) ? d.releaseDate : null,
        product: typeof d.product === "string" ? d.product : null,
        series: typeof d.series === "string" ? d.series : null,
      });
    });
    rows.sort((a, b) => a.model.localeCompare(b.model));
    return rows;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function loadWorkspaceBootData(uid: string): Promise<WorkspaceBootData> {
  const [meta, links, workflow, releaseDates, dataset] = await Promise.all([
    ensureMetaDoc(uid),
    ensureLinksDoc(uid),
    ensureWorkflowDoc(uid),
    loadReleaseDatesFromFirestore(uid),
    loadLocalDataset(uid),
  ]);

  const localOpts = extractDistinctFilterOptions(dataset);
  const mergedOptions: FilterOptions = {
    products: localOpts.products.length ? localOpts.products : stringList(meta.products, 200),
    models: localOpts.models.length ? localOpts.models : stringList(meta.models, 1000),
    distributors: localOpts.distributors.length
      ? localOpts.distributors
      : stringList(meta.distributors, 1000),
  };

  const stepUpdates: DataStepUpdates = {
    repair: optionalIso(meta.repairUpdatedAt),
    sales: optionalIso(meta.salesUpdatedAt),
    replacement: optionalIso(meta.replacementUpdatedAt),
    append: optionalIso(meta.appendUpdatedAt),
    releaseDates: optionalIso(meta.releaseDatesUpdatedAt),
  };

  const repairCount = dataset.repairs.length;
  const salesCount = dataset.sales.length;
  const replacementCount = dataset.replacements.length;
  const releaseDateCount = releaseDates.length;

  return {
    links,
    workflow,
    stepUpdates,
    filterOptions: mergedOptions,
    releaseDates,
    hasReleaseDates: releaseDateCount > 0 || Boolean(meta.hasReleaseDates),
    space: {
      totalRows: repairCount + salesCount + replacementCount,
      estimatedBytes: estimateDatasetBytes(dataset),
      repairCount,
      salesCount,
      replacementCount,
      releaseDateCount,
    },
  };
}

export async function saveDriveLinkToFirestore(
  uid: string,
  key: DriveLinkKey,
  rawUrl: string | null,
): Promise<string | null> {
  const path = `users/${uid}/workspace/links`;
  const trimmed = (rawUrl ?? "").trim();
  const normalized = trimmed ? normalizeDriveUrl(trimmed) : null;
  if (trimmed && !normalized) {
    throw new Error(
      "Enter a valid Google Drive or Google Sheets URL (https://drive.google.com/... or https://docs.google.com/...).",
    );
  }
  try {
    await ensureLinksDoc(uid);
    await updateDoc(linksDocRef(uid), {
      [key]: normalized,
      updatedAt: serverTimestamp(),
    });
    return normalized;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function saveWorkflowToFirestore(
  uid: string,
  filters: RecordFilters,
  updates: Partial<WorkflowUpdates>,
): Promise<SavedWorkflow> {
  const path = `users/${uid}/workspace/workflow`;
  const normalized = normalizeFilter(filters);
  try {
    const current = await ensureWorkflowDoc(uid);
    const nextUpdates: WorkflowUpdates = {
      filter: updates.filter !== undefined ? optionalIso(updates.filter) : current.updates.filter,
      merge: updates.merge !== undefined ? optionalIso(updates.merge) : current.updates.merge,
      slots: updates.slots !== undefined ? optionalIso(updates.slots) : current.updates.slots,
    };
    await updateDoc(workflowDocRef(uid), {
      products: normalized.products,
      models: normalized.models,
      distributors: normalized.distributors,
      filterUpdatedAt: nextUpdates.filter,
      mergeUpdatedAt: nextUpdates.merge,
      slotsUpdatedAt: nextUpdates.slots,
      updatedAt: serverTimestamp(),
    });
    return { filters: normalized, updates: nextUpdates };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function syncWorkspaceMetaFromLocal(
  uid: string,
  dataset: LocalDataset,
  stepPatch: Partial<DataStepUpdates>,
  releaseDateCountOverride?: number,
): Promise<DatabaseSpaceSummary> {
  const path = `users/${uid}/workspace/meta`;
  try {
    const existing = await ensureMetaDoc(uid);
    const options = extractDistinctFilterOptions(dataset);
    const estimatedBytes = Math.max(0, Math.round(estimateDatasetBytes(dataset)));
    const releaseDateCount =
      releaseDateCountOverride ??
      (typeof existing.releaseDateCount === "number" ? existing.releaseDateCount : 0);

    await updateDoc(metaDocRef(uid), {
      nextRepairSeqId: Math.max(1, dataset.nextRepairSeqId),
      nextSalesSeqId: Math.max(1, dataset.nextSalesSeqId),
      nextReplacementSeqId: Math.max(1, dataset.nextReplacementSeqId),
      estimatedBytes,
      repairCount: dataset.repairs.length,
      salesCount: dataset.sales.length,
      replacementCount: dataset.replacements.length,
      releaseDateCount,
      repairUpdatedAt:
        stepPatch.repair !== undefined
          ? optionalIso(stepPatch.repair)
          : optionalIso(existing.repairUpdatedAt),
      salesUpdatedAt:
        stepPatch.sales !== undefined
          ? optionalIso(stepPatch.sales)
          : optionalIso(existing.salesUpdatedAt),
      replacementUpdatedAt:
        stepPatch.replacement !== undefined
          ? optionalIso(stepPatch.replacement)
          : optionalIso(existing.replacementUpdatedAt),
      appendUpdatedAt:
        stepPatch.append !== undefined
          ? optionalIso(stepPatch.append)
          : optionalIso(existing.appendUpdatedAt),
      releaseDatesUpdatedAt:
        stepPatch.releaseDates !== undefined
          ? optionalIso(stepPatch.releaseDates)
          : optionalIso(existing.releaseDatesUpdatedAt),
      hasReleaseDates: releaseDateCount > 0,
      products: options.products.slice(0, 200),
      models: options.models.slice(0, 1000),
      distributors: options.distributors.slice(0, 1000),
      updatedAt: serverTimestamp(),
    });

    return {
      totalRows:
        dataset.repairs.length + dataset.sales.length + dataset.replacements.length,
      estimatedBytes,
      repairCount: dataset.repairs.length,
      salesCount: dataset.sales.length,
      replacementCount: dataset.replacements.length,
      releaseDateCount,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function importWorkbookToStore(
  uid: string,
  kind: ImportKind,
  parsed: {
    hash: string;
    path: string;
    sheet?: string;
    rows: SourceRowTuple[];
    excluded?: number;
  },
): Promise<{
  inserted: number;
  skipped: number;
  excludedNa: number;
  updatedAt: string;
  space: DatabaseSpaceSummary;
}> {
  const result = await importWorkbookRowsLocally(uid, kind, parsed);
  const updatedAt = new Date().toISOString();
  const patch: Partial<DataStepUpdates> =
    kind === "repair"
      ? { repair: updatedAt }
      : kind === "sales"
        ? { sales: updatedAt }
        : { replacement: updatedAt };
  const space = await syncWorkspaceMetaFromLocal(uid, result.dataset, patch);
  return {
    inserted: result.inserted,
    skipped: result.skipped,
    excludedNa: result.excludedNa + (parsed.excluded ?? 0),
    updatedAt,
    space,
  };
}

export async function saveReleaseDatesToFirestore(
  uid: string,
  rawRows: ReleaseDateImportRow[],
): Promise<{ rows: ReleaseDateRow[]; updatedAt: string }> {
  const path = `users/${uid}/releaseDates`;
  const deduped = new Map<string, ReleaseDateRow>();
  for (const raw of rawRows) {
    const model = String(raw.model ?? "").trim().slice(0, 160);
    if (!model) continue;
    const modelKey = releaseDateModelKey(model);
    const releaseDate = isIsoCalendarDate(raw.releaseDate) ? raw.releaseDate : null;
    const product = normalizeProductCategory(raw.product);
    const series = raw.series ? String(raw.series).trim().slice(0, 120) || null : null;
    deduped.set(modelKey, { modelKey, model, releaseDate, product, series });
    if (deduped.size >= releaseDateModelLimit) break;
  }

  try {
    const existingSnap = await getDocs(
      query(releaseDatesColRef(uid), where("ownerId", "==", uid), limit(releaseDateModelLimit)),
    );
    const existingIds = new Set<string>();
    existingSnap.forEach((s) => existingIds.add(s.id));

    const ops: (() => void)[] = [];
    const targetRows = [...deduped.values()];

    // Chunked batches (<= 400 writes per batch)
    const BATCH_MAX = 400;
    let batch = writeBatch(db);
    let opCount = 0;

    const flush = async () => {
      if (opCount === 0) return;
      await batch.commit();
      batch = writeBatch(db);
      opCount = 0;
    };

    for (const row of targetRows) {
      const docRef = doc(db, "users", uid, "releaseDates", row.modelKey);
      if (existingIds.has(row.modelKey)) {
        batch.update(docRef, {
          model: row.model,
          releaseDate: row.releaseDate,
          product: row.product,
          series: row.series,
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.set(docRef, {
          ownerId: uid,
          modelKey: row.modelKey,
          model: row.model,
          releaseDate: row.releaseDate,
          product: row.product,
          series: row.series,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      opCount += 1;
      if (opCount >= BATCH_MAX) await flush();
    }

    for (const oldId of existingIds) {
      if (!deduped.has(oldId)) {
        batch.delete(doc(db, "users", uid, "releaseDates", oldId));
        opCount += 1;
        if (opCount >= BATCH_MAX) await flush();
      }
    }

    await flush();
    void ops;

    const updatedAt = new Date().toISOString();
    const dataset = await loadLocalDataset(uid);
    await syncWorkspaceMetaFromLocal(
      uid,
      dataset,
      { releaseDates: updatedAt },
      targetRows.length,
    );

    targetRows.sort((a, b) => a.model.localeCompare(b.model));
    return { rows: targetRows, updatedAt };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function clearReleaseDatesInFirestore(uid: string): Promise<void> {
  const path = `users/${uid}/releaseDates`;
  try {
    const existingSnap = await getDocs(
      query(releaseDatesColRef(uid), where("ownerId", "==", uid), limit(releaseDateModelLimit)),
    );
    const docs = existingSnap.docs;
    for (let i = 0; i < docs.length; i += 400) {
      const batch = writeBatch(db);
      for (const d of docs.slice(i, i + 400)) {
        batch.delete(d.ref);
      }
      await batch.commit();
    }
    const dataset = await loadLocalDataset(uid);
    await syncWorkspaceMetaFromLocal(uid, dataset, { releaseDates: null }, 0);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function deleteSingleReleaseDate(uid: string, modelKey: string): Promise<void> {
  const path = `users/${uid}/releaseDates/${modelKey}`;
  try {
    await deleteDoc(doc(db, "users", uid, "releaseDates", modelKey));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function clearLoadedWorkspaceData(uid: string): Promise<DatabaseSpaceSummary> {
  await clearLocalDataset(uid);
  const emptyDataset = await loadLocalDataset(uid);
  const space = await syncWorkspaceMetaFromLocal(uid, emptyDataset, {
    repair: null,
    sales: null,
    replacement: null,
    append: null,
  });
  await saveWorkflowToFirestore(uid, emptyFilters(), {
    filter: null,
    merge: null,
    slots: null,
  });
  return space;
}
