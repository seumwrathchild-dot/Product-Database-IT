const DRIVE_API_BASE = "https://www.googleapis.com/drive/v3/files";
const DRIVE_UPLOAD_BASE = "https://www.googleapis.com/upload/drive/v3/files";
const FOLDER_MIME = "application/vnd.google-apps.folder";
const SHORTCUT_MIME = "application/vnd.google-apps.shortcut";
const GOOGLE_SHEET_MIME = "application/vnd.google-apps.spreadsheet";
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export class DriveAuthError extends Error {
  constructor(
    message = "Google Drive permission expired or is required. Connect Google Drive and try again.",
  ) {
    super(message);
    this.name = "DriveAuthError";
  }
}

export type DriveWorkbookFile = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  modifiedTime: number;
  exportAsXlsx: boolean;
};

export type DriveFolderEntry = {
  path: string;
  files: { driveFile: DriveWorkbookFile; path: string }[];
};

export type DriveSnapshotFileMeta = {
  id: string;
  name: string;
  size: number;
  modifiedTime: string | null;
};

type RawDriveFile = {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  shortcutDetails?: {
    targetId?: string;
    targetMimeType?: string;
  };
};

export function isSupportedDriveWorkbook(
  file: Pick<RawDriveFile, "name" | "mimeType">,
): boolean {
  if (file.mimeType === GOOGLE_SHEET_MIME) return !file.name.startsWith("~$");
  return /\.(xlsx|xlsm|xlsb|xls)$/i.test(file.name) && !file.name.startsWith("~$");
}

export function extractDriveFolderId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (/^[a-zA-Z0-9_-]{10,128}$/.test(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    const host = parsed.hostname.toLowerCase();
    if (host !== "drive.google.com" && host !== "docs.google.com") return null;
    const folderMatch = parsed.pathname.match(/\/folders\/([a-zA-Z0-9_-]+)/);
    if (folderMatch?.[1]) return folderMatch[1];
    const idParam = parsed.searchParams.get("id");
    if (idParam && /^[a-zA-Z0-9_-]{10,128}$/.test(idParam)) return idParam;
    return null;
  } catch {
    return null;
  }
}

export function extractDriveFileOrFolderId(input: string): string | null {
  const folderId = extractDriveFolderId(input);
  if (folderId) return folderId;
  const trimmed = input.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    const host = parsed.hostname.toLowerCase();
    if (host !== "drive.google.com" && host !== "docs.google.com") return null;
    const fileMatch = parsed.pathname.match(/\/(?:file|spreadsheets)\/d\/([a-zA-Z0-9_-]+)/);
    if (fileMatch?.[1]) return fileMatch[1];
    const genericD = parsed.pathname.match(/\/d\/([a-zA-Z0-9_-]+)/);
    if (genericD?.[1]) return genericD[1];
    return null;
  } catch {
    return null;
  }
}

export function normalizeDriveUrl(input: string | null | undefined): string | null {
  const trimmed = (input ?? "").trim();
  if (!trimmed) return null;
  if (/^[a-zA-Z0-9_-]{10,128}$/.test(trimmed)) {
    return `https://drive.google.com/drive/folders/${trimmed}`;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    const host = parsed.hostname.toLowerCase();
    if (host !== "drive.google.com" && host !== "docs.google.com") return null;
    parsed.protocol = "https:";
    const normalized = parsed.toString();
    return normalized.length <= 2000 ? normalized : null;
  } catch {
    return null;
  }
}

async function driveJson<T>(
  url: string,
  accessToken: string,
  init?: RequestInit,
): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(init?.headers ?? {}),
    },
  });
  if (response.status === 401) {
    throw new DriveAuthError();
  }
  if (!response.ok) {
    let reason = "";
    try {
      const body = (await response.json()) as {
        error?: { message?: string; errors?: { reason?: string }[] };
      };
      reason = body.error?.message ?? "";
      const errorReason = body.error?.errors?.[0]?.reason ?? "";
      if (
        response.status === 403 &&
        (errorReason === "insufficientPermissions" || errorReason === "authError")
      ) {
        throw new DriveAuthError(
          "Google Drive permission was not granted. Please reconnect Google Drive.",
        );
      }
    } catch (inner) {
      if (inner instanceof DriveAuthError) throw inner;
    }
    if (response.status === 404) {
      throw new Error(
        "That Google Drive item could not be found, or your Google account does not have access to it.",
      );
    }
    if (response.status === 403) {
      throw new Error(
        reason || "Your Google account does not have permission to access that Google Drive folder.",
      );
    }
    throw new Error(reason || `Google Drive request failed (${response.status}).`);
  }
  return (await response.json()) as T;
}

async function listDirectChildren(
  folderId: string,
  accessToken: string,
  signal?: AbortSignal,
): Promise<RawDriveFile[]> {
  const escapedId = folderId.replace(/'/g, "\\'");
  const results: RawDriveFile[] = [];
  let pageToken: string | undefined;
  do {
    const params = new URLSearchParams({
      q: `'${escapedId}' in parents and trashed = false`,
      fields:
        "nextPageToken, files(id, name, mimeType, size, modifiedTime, shortcutDetails(targetId, targetMimeType))",
      pageSize: "1000",
      includeItemsFromAllDrives: "true",
      supportsAllDrives: "true",
      orderBy: "name_natural",
    });
    if (pageToken) params.set("pageToken", pageToken);
    const data = await driveJson<{ files?: RawDriveFile[]; nextPageToken?: string }>(
      `${DRIVE_API_BASE}?${params.toString()}`,
      accessToken,
      { signal },
    );
    if (data.files?.length) results.push(...data.files);
    pageToken = data.nextPageToken;
  } while (pageToken);
  return results;
}

function resolveTarget(item: RawDriveFile): { id: string; mimeType: string; name: string } {
  if (
    item.mimeType === SHORTCUT_MIME &&
    item.shortcutDetails?.targetId &&
    item.shortcutDetails?.targetMimeType
  ) {
    return {
      id: item.shortcutDetails.targetId,
      mimeType: item.shortcutDetails.targetMimeType,
      name: item.name,
    };
  }
  return { id: item.id, mimeType: item.mimeType, name: item.name };
}

function toDriveWorkbook(item: RawDriveFile): DriveWorkbookFile | null {
  const resolved = resolveTarget(item);
  if (!isSupportedDriveWorkbook({ name: resolved.name, mimeType: resolved.mimeType })) {
    return null;
  }
  const exportAsXlsx = resolved.mimeType === GOOGLE_SHEET_MIME;
  const displayName =
    exportAsXlsx && !/\.xlsx$/i.test(resolved.name) ? `${resolved.name}.xlsx` : resolved.name;
  const parsedSize = Number(item.size ?? 0);
  const parsedTime = item.modifiedTime ? Date.parse(item.modifiedTime) : 0;
  return {
    id: resolved.id,
    name: displayName,
    mimeType: exportAsXlsx ? XLSX_MIME : resolved.mimeType,
    size: Number.isFinite(parsedSize) && parsedSize >= 0 ? parsedSize : 0,
    modifiedTime: Number.isFinite(parsedTime) ? parsedTime : 0,
    exportAsXlsx,
  };
}

export async function listDriveWorkbookFolders(
  folderUrlOrId: string,
  accessToken: string,
  signal?: AbortSignal,
): Promise<{ rootName: string; folders: DriveFolderEntry[] }> {
  const rawFolderId = extractDriveFolderId(folderUrlOrId);
  if (!rawFolderId) {
    throw new Error(
      "Enter a valid Google Drive folder link (for example https://drive.google.com/drive/folders/...).",
    );
  }
  const rootMetaParams = new URLSearchParams({
    fields: "id, name, mimeType, shortcutDetails(targetId, targetMimeType)",
    supportsAllDrives: "true",
  });
  const rootItem = await driveJson<RawDriveFile>(
    `${DRIVE_API_BASE}/${encodeURIComponent(rawFolderId)}?${rootMetaParams.toString()}`,
    accessToken,
    { signal },
  );
  const root = resolveTarget(rootItem);
  if (root.mimeType !== FOLDER_MIME) {
    throw new Error("The selected Google Drive link is not a folder.");
  }

  const children = await listDirectChildren(root.id, accessToken, signal);
  const folders: DriveFolderEntry[] = [];
  const rootFiles: { driveFile: DriveWorkbookFile; path: string }[] = [];
  const subFolders: { id: string; name: string }[] = [];

  for (const child of children) {
    const resolved = resolveTarget(child);
    if (resolved.mimeType === FOLDER_MIME) {
      subFolders.push({ id: resolved.id, name: resolved.name });
    } else {
      const wb = toDriveWorkbook(child);
      if (wb) rootFiles.push({ driveFile: wb, path: `${root.name}/${wb.name}` });
    }
  }

  if (rootFiles.length) {
    folders.push({ path: root.name, files: rootFiles });
  }

  for (const sub of subFolders) {
    const subChildren = await listDirectChildren(sub.id, accessToken, signal);
    const subFiles: { driveFile: DriveWorkbookFile; path: string }[] = [];
    for (const entry of subChildren) {
      const wb = toDriveWorkbook(entry);
      if (wb) {
        subFiles.push({ driveFile: wb, path: `${root.name}/${sub.name}/${wb.name}` });
      }
    }
    if (subFiles.length) {
      folders.push({ path: `${root.name}/${sub.name}`, files: subFiles });
    }
  }

  return {
    rootName: root.name,
    folders: folders.sort((a, b) => a.path.localeCompare(b.path)),
  };
}

export async function resolveDriveWorkbookSource(
  urlOrId: string,
  accessToken: string,
  signal?: AbortSignal,
): Promise<{ files: { driveFile: DriveWorkbookFile; path: string }[] }> {
  const id = extractDriveFileOrFolderId(urlOrId);
  if (!id) {
    throw new Error("Enter a valid Google Drive file or folder link.");
  }
  const metaParams = new URLSearchParams({
    fields: "id, name, mimeType, size, modifiedTime, shortcutDetails(targetId, targetMimeType)",
    supportsAllDrives: "true",
  });
  const item = await driveJson<RawDriveFile>(
    `${DRIVE_API_BASE}/${encodeURIComponent(id)}?${metaParams.toString()}`,
    accessToken,
    { signal },
  );
  const resolved = resolveTarget(item);
  if (resolved.mimeType === FOLDER_MIME) {
    const { folders } = await listDriveWorkbookFolders(resolved.id, accessToken, signal);
    return { files: folders.flatMap((f) => f.files) };
  }
  const wb = toDriveWorkbook(item);
  if (!wb) {
    throw new Error("That Google Drive file is not a supported Excel workbook or Google Sheet.");
  }
  return { files: [{ driveFile: wb, path: wb.name }] };
}

export async function downloadDriveWorkbook(
  driveFile: DriveWorkbookFile,
  accessToken: string,
  signal?: AbortSignal,
): Promise<File> {
  const url = driveFile.exportAsXlsx
    ? `${DRIVE_API_BASE}/${encodeURIComponent(driveFile.id)}/export?mimeType=${encodeURIComponent(XLSX_MIME)}`
    : `${DRIVE_API_BASE}/${encodeURIComponent(driveFile.id)}?alt=media&supportsAllDrives=true`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal,
  });
  if (response.status === 401) throw new DriveAuthError();
  if (!response.ok) {
    throw new Error(`Could not download ${driveFile.name} from Google Drive (${response.status}).`);
  }
  const blob = await response.blob();
  return new File([blob], driveFile.name, {
    type: driveFile.mimeType || XLSX_MIME,
    lastModified: driveFile.modifiedTime || Date.now(),
  });
}

export async function listDriveSnapshotFiles(
  folderUrlOrId: string,
  accessToken: string,
): Promise<{ folderId: string; folderName: string; files: DriveSnapshotFileMeta[] }> {
  const rawFolderId = extractDriveFolderId(folderUrlOrId);
  if (!rawFolderId) {
    throw new Error("Enter a valid Google Drive snapshot folder link.");
  }
  const metaParams = new URLSearchParams({
    fields: "id, name, mimeType, shortcutDetails(targetId, targetMimeType)",
    supportsAllDrives: "true",
  });
  const rootItem = await driveJson<RawDriveFile>(
    `${DRIVE_API_BASE}/${encodeURIComponent(rawFolderId)}?${metaParams.toString()}`,
    accessToken,
  );
  const root = resolveTarget(rootItem);
  if (root.mimeType !== FOLDER_MIME) {
    throw new Error("The snapshot link must point to a Google Drive folder.");
  }
  const children = await listDirectChildren(root.id, accessToken);
  const jsonFiles = children
    .filter((f) => f.name.toLowerCase().endsWith(".json"))
    .map((f): DriveSnapshotFileMeta => ({
      id: f.id,
      name: f.name,
      size: Number(f.size ?? 0) || 0,
      modifiedTime: f.modifiedTime ?? null,
    }));
  return { folderId: root.id, folderName: root.name, files: jsonFiles };
}

export async function downloadDriveJsonFile(
  fileId: string,
  accessToken: string,
): Promise<string> {
  const response = await fetch(
    `${DRIVE_API_BASE}/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );
  if (response.status === 401) throw new DriveAuthError();
  if (!response.ok) {
    throw new Error(`Could not download report snapshot (${response.status}).`);
  }
  return response.text();
}

export async function uploadDriveJsonSnapshot(params: {
  folderId: string;
  fileName: string;
  existingFileId?: string | null;
  jsonContent: string;
  accessToken: string;
}): Promise<DriveSnapshotFileMeta> {
  const { folderId, fileName, existingFileId, jsonContent, accessToken } = params;
  const boundary = `product_db_it_${Date.now()}`;
  const metadata = existingFileId
    ? { name: fileName, mimeType: "application/json" }
    : { name: fileName, parents: [folderId], mimeType: "application/json" };
  const body =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: application/json\r\n\r\n` +
    `${jsonContent}\r\n` +
    `--${boundary}--`;

  const url = existingFileId
    ? `${DRIVE_UPLOAD_BASE}/${encodeURIComponent(existingFileId)}?uploadType=multipart&supportsAllDrives=true&fields=id,name,size,modifiedTime`
    : `${DRIVE_UPLOAD_BASE}?uploadType=multipart&supportsAllDrives=true&fields=id,name,size,modifiedTime`;

  const saved = await driveJson<RawDriveFile>(url, accessToken, {
    method: existingFileId ? "PATCH" : "POST",
    headers: {
      "Content-Type": `multipart/related; boundary=${boundary}`,
    },
    body,
  });

  return {
    id: saved.id,
    name: saved.name,
    size: Number(saved.size ?? jsonContent.length) || jsonContent.length,
    modifiedTime: saved.modifiedTime ?? new Date().toISOString(),
  };
}

export async function createDriveFolder(
  folderName: string,
  accessToken: string,
): Promise<{ id: string; name: string; url: string }> {
  const safeName = folderName.trim() || "Product Database IT Snapshots";
  const created = await driveJson<RawDriveFile>(
    `${DRIVE_API_BASE}?fields=id,name`,
    accessToken,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: safeName,
        mimeType: FOLDER_MIME,
      }),
    },
  );
  return {
    id: created.id,
    name: created.name,
    url: `https://drive.google.com/drive/folders/${created.id}`,
  };
}

