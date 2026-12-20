import { isRepairWorkbook } from "./repair-folders";

export type LocalLocationTarget = "repair" | "sales" | "replacement" | "releaseDates";

export type SavedLocalLocations = Record<LocalLocationTarget, string>;

const STORAGE_KEY = "product-db-it:local-locations:v1";
const HANDLE_DB_NAME = "product-db-it-local-handles";
const HANDLE_STORE = "handles";

const EMPTY_LOCATIONS: SavedLocalLocations = {
  repair: "",
  sales: "",
  replacement: "",
  releaseDates: "",
};

const listeners = new Set<() => void>();
let cachedSnapshot: SavedLocalLocations | null = null;

function emitChange() {
  cachedSnapshot = null;
  for (const listener of listeners) listener();
}

export function subscribeLocalLocations(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getServerLocalLocationsSnapshot(): SavedLocalLocations {
  return EMPTY_LOCATIONS;
}

export function getSavedLocalLocationsSnapshot(): SavedLocalLocations {
  if (typeof window === "undefined") return EMPTY_LOCATIONS;
  if (cachedSnapshot) return cachedSnapshot;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      cachedSnapshot = EMPTY_LOCATIONS;
      return cachedSnapshot;
    }
    const parsed = JSON.parse(raw) as Partial<SavedLocalLocations>;
    cachedSnapshot = {
      repair: typeof parsed.repair === "string" ? parsed.repair : "",
      sales: typeof parsed.sales === "string" ? parsed.sales : "",
      replacement: typeof parsed.replacement === "string" ? parsed.replacement : "",
      releaseDates: typeof parsed.releaseDates === "string" ? parsed.releaseDates : "",
    };
    return cachedSnapshot;
  } catch {
    cachedSnapshot = EMPTY_LOCATIONS;
    return cachedSnapshot;
  }
}

export function normalizeLocalPathInput(value: string): string {
  return value.trim().replace(/^["']|["']$/g, "").slice(0, 500);
}

export function saveDefaultLocalLocationSync(target: LocalLocationTarget, pathLabel: string): void {
  if (typeof window === "undefined") return;
  const current = getSavedLocalLocationsSnapshot();
  const next: SavedLocalLocations = {
    ...current,
    [target]: normalizeLocalPathInput(pathLabel),
  };
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors
  }
  emitChange();
}

const sessionPickedFolders = new Map<LocalLocationTarget, PickedFolderGroup[]>();

export async function clearDefaultLocalLocation(target: LocalLocationTarget): Promise<void> {
  sessionPickedFolders.delete(target);
  saveDefaultLocalLocationSync(target, "");
  await deleteHandle(target);
}

function isCrossOriginSubframe(): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (window.self === window.top) return false;
    return window.top?.location.origin !== window.location.origin;
  } catch {
    return true;
  }
}

export function isFilePickerBlockedError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === "SecurityError") return true;
  if (error instanceof Error && /cross origin sub frames|not allowed to show a file picker/i.test(error.message)) {
    return true;
  }
  return false;
}

export function canUseNativeFileSystemPicker(): boolean {
  return (
    typeof window !== "undefined" &&
    !isCrossOriginSubframe() &&
    typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === "function"
  );
}

function openHandleDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(HANDLE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(HANDLE_STORE)) {
        req.result.createObjectStore(HANDLE_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function putHandle(target: LocalLocationTarget, handle: unknown): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  try {
    const db = await openHandleDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(HANDLE_STORE, "readwrite");
      tx.objectStore(HANDLE_STORE).put(handle, target);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Ignore handle storage failures
  }
}

async function getHandle(target: LocalLocationTarget): Promise<unknown | null> {
  if (typeof indexedDB === "undefined") return null;
  try {
    const db = await openHandleDb();
    const result = await new Promise<unknown | null>((resolve, reject) => {
      const tx = db.transaction(HANDLE_STORE, "readonly");
      const req = tx.objectStore(HANDLE_STORE).get(target);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return result;
  } catch {
    return null;
  }
}

async function deleteHandle(target: LocalLocationTarget): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  try {
    const db = await openHandleDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(HANDLE_STORE, "readwrite");
      tx.objectStore(HANDLE_STORE).delete(target);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Ignore
  }
}

type DirectoryHandleLike = {
  kind: "directory";
  name: string;
  entries(): AsyncIterableIterator<[string, DirectoryHandleLike | FileHandleLike]>;
  queryPermission?: (opts: { mode: "read" }) => Promise<string>;
  requestPermission?: (opts: { mode: "read" }) => Promise<string>;
};

type FileHandleLike = {
  kind: "file";
  name: string;
  getFile(): Promise<File>;
};

export type PickedFolderGroup = {
  path: string;
  files: { file: File; path: string }[];
};

export function groupFileListIntoFolders(files: FileList | File[]): {
  folderName: string;
  groups: PickedFolderGroup[];
  fileCount: number;
} {
  const list = Array.from(files);
  const groups = new Map<string, { file: File; path: string }[]>();
  let rootName = "";

  for (const file of list) {
    if (!isRepairWorkbook(file)) continue;
    const rel =
      (file as File & { webkitRelativePath?: string }).webkitRelativePath?.replace(/\\/g, "/") ||
      file.name;
    const parts = rel.split("/").filter(Boolean);
    if (!rootName && parts.length > 1) {
      rootName = parts[0];
    }
    const folderPath = parts.length > 1 ? parts.slice(0, -1).join("/") : "Selected Files";
    const entryList = groups.get(folderPath) ?? [];
    entryList.push({ file, path: rel });
    groups.set(folderPath, entryList);
  }

  const sortedGroups = [...groups.entries()]
    .map(([folderPath, entries]) => ({
      path: folderPath,
      files: entries.sort((a, b) => a.path.localeCompare(b.path)),
    }))
    .sort((a, b) => a.path.localeCompare(b.path));

  const fileCount = sortedGroups.reduce((sum, g) => sum + g.files.length, 0);
  const folderName =
    rootName ||
    (list.length === 1 ? list[0].name : list.length > 1 ? `${list.length} selected files` : "");

  return { folderName, groups: sortedGroups, fileCount };
}

export function rememberSessionFolderGroups(
  target: LocalLocationTarget,
  folderLabel: string,
  groups: PickedFolderGroup[],
): { folderCount: number; fileCount: number } {
  if (groups.length > 0) {
    sessionPickedFolders.set(target, groups);
  } else {
    sessionPickedFolders.delete(target);
  }
  const fileCount = groups.reduce((sum, g) => sum + g.files.length, 0);
  if (folderLabel) {
    saveDefaultLocalLocationSync(target, folderLabel);
  } else {
    emitChange();
  }
  return { folderCount: groups.length, fileCount };
}

export function getSessionFolderGroups(target: LocalLocationTarget): PickedFolderGroup[] | null {
  return sessionPickedFolders.get(target) ?? null;
}

export function rememberSessionPickedFiles(
  target: LocalLocationTarget,
  files: FileList | File[],
): { folderName: string; groups: PickedFolderGroup[]; fileCount: number } {
  const result = groupFileListIntoFolders(files);
  if (result.groups.length > 0) {
    sessionPickedFolders.set(target, result.groups);
  }
  if (result.folderName) {
    saveDefaultLocalLocationSync(target, result.folderName);
  }
  return result;
}

async function walkDirectoryWorkbooks(
  dirHandle: DirectoryHandleLike,
  currentPath: string,
  depth: number,
  groups: Map<string, { file: File; path: string }[]>,
): Promise<void> {
  if (depth > 4) return;
  for await (const [entryName, handle] of dirHandle.entries()) {
    if (handle.kind === "file") {
      const file = await handle.getFile();
      if (!isRepairWorkbook(file)) continue;
      const list = groups.get(currentPath) ?? [];
      list.push({ file, path: `${currentPath}/${entryName}` });
      groups.set(currentPath, list);
    } else if (handle.kind === "directory") {
      await walkDirectoryWorkbooks(handle, `${currentPath}/${entryName}`, depth + 1, groups);
    }
  }
}

async function collectDirectoryWorkbooks(
  dirHandle: DirectoryHandleLike,
): Promise<PickedFolderGroup[]> {
  const groups = new Map<string, { file: File; path: string }[]>();
  const rootName = dirHandle.name || "Selected Folder";
  await walkDirectoryWorkbooks(dirHandle, rootName, 0, groups);

  return [...groups.entries()]
    .map(([folderPath, files]) => ({
      path: folderPath,
      files: files.sort((a, b) => a.path.localeCompare(b.path)),
    }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

export async function pickNativeFolderWithMemory(
  target: LocalLocationTarget,
): Promise<PickedFolderGroup[] | null> {
  if (!canUseNativeFileSystemPicker()) return null;
  const picker = (window as unknown as {
    showDirectoryPicker: (opts?: { id?: string; mode?: string; startIn?: unknown }) => Promise<DirectoryHandleLike>;
  }).showDirectoryPicker;
  const savedHandle = await getHandle(target);
  try {
    const dirHandle = await picker({
      id: `product-db-it-${target}`,
      mode: "read",
      ...(savedHandle ? { startIn: savedHandle } : {}),
    });
    await putHandle(target, dirHandle);
    const groups = await collectDirectoryWorkbooks(dirHandle);
    sessionPickedFolders.set(target, groups);
    saveDefaultLocalLocationSync(target, dirHandle.name);
    return groups;
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") return null;
    throw err;
  }
}

export async function reopenSavedHandleForFolder(
  target: LocalLocationTarget,
): Promise<PickedFolderGroup[] | null> {
  // Prefer explicitly confirmed subfolder selection from this session first
  const sessionGroups = sessionPickedFolders.get(target);
  if (sessionGroups && sessionGroups.length > 0) {
    return sessionGroups;
  }
  if (canUseNativeFileSystemPicker()) {
    try {
      const handle = (await getHandle(target)) as DirectoryHandleLike | null;
      if (handle && handle.kind === "directory") {
        if (handle.queryPermission && handle.requestPermission) {
          const perm = await handle.queryPermission({ mode: "read" });
          if (perm !== "granted") {
            const granted = await handle.requestPermission({ mode: "read" });
            if (granted !== "granted") {
              return null;
            }
          }
        }
        return collectDirectoryWorkbooks(handle);
      }
    } catch {
      // Fall back if handle permission is unavailable
    }
  }
  return null;
}

export function copyPathToClipboardSync(value: string): boolean {
  if (!value || typeof navigator === "undefined" || !navigator.clipboard) return false;
  void navigator.clipboard.writeText(value).catch(() => {});
  return true;
}
