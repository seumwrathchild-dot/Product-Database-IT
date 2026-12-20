import {
  fields,
  replacementFields,
  salesFields,
  type Field,
  type ImportKind,
  type MatchedRepair,
  type ReplacementField,
  type SalesField,
  type WorkbookRow,
} from "./fields";
import { resolveRepairCreatedDate, importedCalendarDate } from "./repair-created-date";
import { normalizeModelLookup } from "./release-dates";
import { calculateSlots } from "./slot-calculation";
import type { RecordFilters } from "./record-filters";

export type SourceRowTuple = [number, ...(string | null)[]];

export type LocalMatchedRepair = Omit<
  MatchedRepair,
  "created_date_resolution" | "release_date"
>;

export type LocalRepairRecord = Record<Field, string | null> & {
  seqId: number;
  source_hash: string;
  source_path: string;
  source_row: number;
  filenameLower: string;
  imported_at: string;
  replacement_id: number | null;
  productKey: string;
  modelKey: string;
  barcodeKey: string;
  srNoTrimmed: string;
};

export type LocalSalesRecord = Record<SalesField, string | null> & {
  seqId: number;
  source_hash: string;
  source_path: string;
  source_row: number;
  filenameLower: string;
  imported_at: string;
  productKey: string;
  modelKey: string;
  distributorKey: string;
  serialKey: string;
  matched_repair_id: number | null;
  matched_repair: LocalMatchedRepair | null;
  sales_slot: string | null;
  repair_slot: string | null;
  age_slot: string | null;
};

export type LocalReplacementRecord = Record<ReplacementField, string | null> & {
  seqId: number;
  source_hash: string;
  source_path: string;
  source_sheet: string;
  source_row: number;
  filenameLower: string;
  imported_at: string;
  productKey: string;
  modelKey: string;
  barcodeKey: string;
};

export type LocalDataset = {
  repairs: LocalRepairRecord[];
  sales: LocalSalesRecord[];
  replacements: LocalReplacementRecord[];
  nextRepairSeqId: number;
  nextSalesSeqId: number;
  nextReplacementSeqId: number;
};

const DB_NAME = "product-db-it-workbooks";
const DB_VERSION = 1;
const STORE_CHUNKS = "chunks";
const STORE_META = "meta";
const CHUNK_SIZE = 2000;

const memoryCache = new Map<string, LocalDataset>();

function normalizeKey(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

function normalizeIdentifier(value: string | null | undefined): string {
  return (value ?? "").trim().toUpperCase();
}

function filenameLowerFromPath(sourcePath: string): string {
  const parts = sourcePath.split(/[/\\]/);
  return (parts.at(-1) ?? sourcePath).trim().toLowerCase();
}

function openWorkbookDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_CHUNKS)) {
        db.createObjectStore(STORE_CHUNKS);
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

type StoredMeta = {
  repairChunks: number;
  salesChunks: number;
  replacementChunks: number;
  nextRepairSeqId: number;
  nextSalesSeqId: number;
  nextReplacementSeqId: number;
};

function emptyDataset(): LocalDataset {
  return {
    repairs: [],
    sales: [],
    replacements: [],
    nextRepairSeqId: 1,
    nextSalesSeqId: 1,
    nextReplacementSeqId: 1,
  };
}

export async function loadLocalDataset(uid: string): Promise<LocalDataset> {
  const cached = memoryCache.get(uid);
  if (cached) return cached;
  if (typeof indexedDB === "undefined") {
    const empty = emptyDataset();
    memoryCache.set(uid, empty);
    return empty;
  }

  const db = await openWorkbookDb();
  try {
    const meta = await new Promise<StoredMeta | null>((resolve, reject) => {
      const tx = db.transaction(STORE_META, "readonly");
      const req = tx.objectStore(STORE_META).get(uid);
      req.onsuccess = () => resolve((req.result as StoredMeta | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });

    if (!meta) {
      const empty = emptyDataset();
      memoryCache.set(uid, empty);
      return empty;
    }

    const readChunks = async <T,>(prefix: string, count: number): Promise<T[]> => {
      if (count <= 0) return [];
      const rows: T[] = [];
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_CHUNKS, "readonly");
        const store = tx.objectStore(STORE_CHUNKS);
        let remaining = count;
        const ordered: T[][] = new Array(count);
        for (let i = 0; i < count; i++) {
          const req = store.get(`${uid}:${prefix}:${i}`);
          req.onsuccess = () => {
            ordered[i] = (req.result as T[] | undefined) ?? [];
            remaining -= 1;
            if (remaining === 0) {
              for (const part of ordered) rows.push(...part);
              resolve();
            }
          };
          req.onerror = () => reject(req.error);
        }
      });
      return rows;
    };

    const [repairs, sales, replacements] = await Promise.all([
      readChunks<LocalRepairRecord>("repair", meta.repairChunks),
      readChunks<LocalSalesRecord>("sales", meta.salesChunks),
      readChunks<LocalReplacementRecord>("replacement", meta.replacementChunks),
    ]);

    const dataset: LocalDataset = {
      repairs,
      sales,
      replacements,
      nextRepairSeqId: Math.max(1, meta.nextRepairSeqId || repairs.length + 1),
      nextSalesSeqId: Math.max(1, meta.nextSalesSeqId || sales.length + 1),
      nextReplacementSeqId: Math.max(
        1,
        meta.nextReplacementSeqId || replacements.length + 1,
      ),
    };
    memoryCache.set(uid, dataset);
    return dataset;
  } finally {
    db.close();
  }
}

export async function saveLocalDatasetKind(
  uid: string,
  kind: ImportKind | "all",
  dataset: LocalDataset,
): Promise<void> {
  memoryCache.set(uid, dataset);
  if (typeof indexedDB === "undefined") return;

  const db = await openWorkbookDb();
  try {
    const prevMeta = await new Promise<StoredMeta | null>((resolve, reject) => {
      const tx = db.transaction(STORE_META, "readonly");
      const req = tx.objectStore(STORE_META).get(uid);
      req.onsuccess = () => resolve((req.result as StoredMeta | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });

    const writeKind = async <T,>(prefix: string, rows: T[], prevCount: number) => {
      const nextCount = Math.ceil(rows.length / CHUNK_SIZE);
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_CHUNKS, "readwrite");
        const store = tx.objectStore(STORE_CHUNKS);
        for (let i = 0; i < nextCount; i++) {
          store.put(
            rows.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE),
            `${uid}:${prefix}:${i}`,
          );
        }
        for (let i = nextCount; i < prevCount; i++) {
          store.delete(`${uid}:${prefix}:${i}`);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      return nextCount;
    };

    const repairChunks =
      kind === "repair" || kind === "all"
        ? await writeKind("repair", dataset.repairs, prevMeta?.repairChunks ?? 0)
        : prevMeta?.repairChunks ?? Math.ceil(dataset.repairs.length / CHUNK_SIZE);
    const salesChunks =
      kind === "sales" || kind === "all"
        ? await writeKind("sales", dataset.sales, prevMeta?.salesChunks ?? 0)
        : prevMeta?.salesChunks ?? Math.ceil(dataset.sales.length / CHUNK_SIZE);
    const replacementChunks =
      kind === "replacement" || kind === "all"
        ? await writeKind(
            "replacement",
            dataset.replacements,
            prevMeta?.replacementChunks ?? 0,
          )
        : prevMeta?.replacementChunks ?? Math.ceil(dataset.replacements.length / CHUNK_SIZE);

    const nextMeta: StoredMeta = {
      repairChunks,
      salesChunks,
      replacementChunks,
      nextRepairSeqId: dataset.nextRepairSeqId,
      nextSalesSeqId: dataset.nextSalesSeqId,
      nextReplacementSeqId: dataset.nextReplacementSeqId,
    };

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_META, "readwrite");
      tx.objectStore(STORE_META).put(nextMeta, uid);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function clearLocalDataset(uid: string): Promise<void> {
  const empty = emptyDataset();
  await saveLocalDatasetKind(uid, "all", empty);
}

export function estimateDatasetBytes(dataset: LocalDataset): number {
  const repairBytes = dataset.repairs.length * 640;
  const salesBytes = dataset.sales.length * 420;
  const replBytes = dataset.replacements.length * 620;
  return repairBytes + salesBytes + replBytes;
}

function rowSignature(filenameLower: string, values: (string | null)[]): string {
  return filenameLower + "\u001f" + values.map((v) => v ?? "\u0000").join("\u001e");
}

export async function importWorkbookRowsLocally(
  uid: string,
  kind: ImportKind,
  params: {
    hash: string;
    path: string;
    sheet?: string;
    rows: SourceRowTuple[];
  },
): Promise<{
  inserted: number;
  skipped: number;
  excludedNa: number;
  dataset: LocalDataset;
}> {
  const dataset = await loadLocalDataset(uid);
  const filenameLower = filenameLowerFromPath(params.path);
  const importedAt = new Date().toISOString();
  let inserted = 0;
  let skipped = 0;
  let excludedNa = 0;

  if (kind === "repair") {
    const existingKeys = new Set<string>();
    for (const r of dataset.repairs) {
      if (r.filenameLower === filenameLower) {
        existingKeys.add(
          rowSignature(
            r.filenameLower,
            fields.map(([k]) => r[k]),
          ),
        );
      }
    }

    for (const tuple of params.rows) {
      const [sourceRow, ...vals] = tuple;
      const normalizedVals = fields.map((_, i) => vals[i] ?? null);
      const sig = rowSignature(filenameLower, normalizedVals);
      if (existingKeys.has(sig)) {
        skipped += 1;
        continue;
      }
      existingKeys.add(sig);

      const rec = {
        seqId: dataset.nextRepairSeqId++,
        source_hash: params.hash,
        source_path: params.path,
        source_row: sourceRow,
        filenameLower,
        imported_at: importedAt,
        replacement_id: null,
      } as LocalRepairRecord;
      fields.forEach(([key], i) => {
        rec[key] = normalizedVals[i];
      });
      rec.productKey = normalizeKey(rec.product);
      rec.modelKey = normalizeModelLookup(rec.model);
      rec.barcodeKey = normalizeIdentifier(rec.barcode);
      rec.srNoTrimmed = normalizeIdentifier(rec.sr_no);
      dataset.repairs.push(rec);
      inserted += 1;
    }
    await saveLocalDatasetKind(uid, "repair", dataset);
  } else if (kind === "sales") {
    const productIndex = salesFields.findIndex(([k]) => k === "product");
    const existingKeys = new Set<string>();
    for (const s of dataset.sales) {
      if (s.filenameLower === filenameLower) {
        existingKeys.add(
          rowSignature(
            s.filenameLower,
            salesFields.map(([k]) => s[k]),
          ),
        );
      }
    }

    for (const tuple of params.rows) {
      const [sourceRow, ...vals] = tuple;
      const normalizedVals = salesFields.map((_, i) => vals[i] ?? null);
      const prodVal = normalizedVals[productIndex];
      if (typeof prodVal === "string" && prodVal.trim().toUpperCase() === "N/A") {
        excludedNa += 1;
        continue;
      }
      const sig = rowSignature(filenameLower, normalizedVals);
      if (existingKeys.has(sig)) {
        skipped += 1;
        continue;
      }
      existingKeys.add(sig);

      const rec = {
        seqId: dataset.nextSalesSeqId++,
        source_hash: params.hash,
        source_path: params.path,
        source_row: sourceRow,
        filenameLower,
        imported_at: importedAt,
        matched_repair_id: null,
        matched_repair: null,
        sales_slot: null,
        repair_slot: null,
        age_slot: null,
      } as LocalSalesRecord;
      salesFields.forEach(([key], i) => {
        rec[key] = normalizedVals[i];
      });
      rec.productKey = normalizeKey(rec.product);
      rec.modelKey = normalizeModelLookup(rec.model);
      rec.distributorKey = normalizeKey(rec.distributor_name || rec.distributor_code);
      rec.serialKey = normalizeIdentifier(rec.serial_no);
      dataset.sales.push(rec);
      inserted += 1;
    }
    await saveLocalDatasetKind(uid, "sales", dataset);
  } else {
    const existingKeys = new Set<string>();
    for (const rep of dataset.replacements) {
      if (rep.filenameLower === filenameLower) {
        existingKeys.add(
          rowSignature(
            rep.filenameLower,
            replacementFields.map(([k]) => rep[k]),
          ),
        );
      }
    }

    for (const tuple of params.rows) {
      const [sourceRow, ...vals] = tuple;
      const normalizedVals = replacementFields.map((_, i) => vals[i] ?? null);
      const sig = rowSignature(filenameLower, normalizedVals);
      if (existingKeys.has(sig)) {
        skipped += 1;
        continue;
      }
      existingKeys.add(sig);

      const rec = {
        seqId: dataset.nextReplacementSeqId++,
        source_hash: params.hash,
        source_path: params.path,
        source_sheet: params.sheet || "Sheet1",
        source_row: sourceRow,
        filenameLower,
        imported_at: importedAt,
      } as LocalReplacementRecord;
      replacementFields.forEach(([key], i) => {
        rec[key] = normalizedVals[i];
      });
      rec.productKey = normalizeKey(rec.product);
      rec.modelKey = normalizeModelLookup(rec.model);
      rec.barcodeKey = normalizeIdentifier(rec.barcode);
      dataset.replacements.push(rec);
      inserted += 1;
    }
    await saveLocalDatasetKind(uid, "replacement", dataset);
  }

  return { inserted, skipped, excludedNa, dataset };
}

export function extractDistinctFilterOptions(dataset: LocalDataset): {
  products: string[];
  models: string[];
  distributors: string[];
} {
  const productMap = new Map<string, string>();
  const modelMap = new Map<string, string>();
  const distributorMap = new Map<string, string>();

  const addProduct = (v: string | null | undefined) => {
    const trimmed = (v ?? "").trim();
    if (!trimmed || trimmed.toUpperCase() === "N/A") return;
    const key = trimmed.toLowerCase();
    if (!productMap.has(key)) productMap.set(key, trimmed);
  };
  const addModel = (v: string | null | undefined) => {
    const trimmed = (v ?? "").trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (!modelMap.has(key)) modelMap.set(key, trimmed);
  };
  const addDistributor = (v: string | null | undefined) => {
    const trimmed = (v ?? "").trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (!distributorMap.has(key)) distributorMap.set(key, trimmed);
  };

  for (const s of dataset.sales) {
    addProduct(s.product);
    addModel(s.model);
    addDistributor(s.distributor_name || s.distributor_code);
  }
  for (const r of dataset.repairs) {
    addProduct(r.product);
    addModel(r.model);
  }
  for (const rp of dataset.replacements) {
    addProduct(rp.product);
    addModel(rp.model);
  }

  const sortAlpha = (m: Map<string, string>, max: number) =>
    [...m.values()].sort((a, b) => a.localeCompare(b)).slice(0, max);

  return {
    products: sortAlpha(productMap, 200),
    models: sortAlpha(modelMap, 1000),
    distributors: sortAlpha(distributorMap, 1000),
  };
}

export function matchesFilters(
  row: { product?: string | null; model?: string | null; distributor_name?: string | null; distributor_code?: string | null },
  filters: RecordFilters,
): boolean {
  if (filters.products.length) {
    const set = new Set(filters.products.map((p) => p.toLowerCase()));
    if (!set.has((row.product ?? "").trim().toLowerCase())) return false;
  }
  if (filters.models.length) {
    const set = new Set(filters.models.map((m) => m.toLowerCase()));
    if (!set.has((row.model ?? "").trim().toLowerCase())) return false;
  }
  if (filters.distributors.length) {
    const set = new Set(filters.distributors.map((d) => d.toLowerCase()));
    const distName = (row.distributor_name ?? "").trim().toLowerCase();
    const distCode = (row.distributor_code ?? "").trim().toLowerCase();
    if (!set.has(distName) && !set.has(distCode)) return false;
  }
  return true;
}

export function queryLocalWorkbookPage(
  dataset: LocalDataset,
  kind: ImportKind,
  options: {
    query: string;
    before: number | null;
    filters: RecordFilters;
    limit?: number;
  },
): { rows: WorkbookRow[]; next: number | null; totalMatched: number } {
  const limit = options.limit ?? 50;
  const term = options.query.trim().toLowerCase();
  const rows: WorkbookRow[] = [];
  let totalMatched = 0;

  if (kind === "repair") {
    for (let i = dataset.repairs.length - 1; i >= 0; i--) {
      const r = dataset.repairs[i];
      if (!matchesFilters({ product: r.product, model: r.model }, options.filters)) continue;
      if (term) {
        const hay = `${r.sr_no ?? ""} ${r.barcode ?? ""} ${r.product ?? ""} ${r.model ?? ""} ${r.problems ?? ""}`.toLowerCase();
        if (!hay.includes(term)) continue;
      }
      totalMatched += 1;
      if (options.before !== null && r.seqId >= options.before) continue;
      if (rows.length < limit + 1) {
        rows.push({
          ...r,
          id: r.seqId,
          created_date_resolution: resolveRepairCreatedDate(r.created_date, r.qc_end_date),
        });
      }
    }
  } else if (kind === "sales") {
    for (let i = dataset.sales.length - 1; i >= 0; i--) {
      const s = dataset.sales[i];
      if (!matchesFilters(s, options.filters)) continue;
      if (term) {
        const hay = `${s.serial_no ?? ""} ${s.product ?? ""} ${s.model ?? ""} ${s.distributor_name ?? ""} ${s.distributor_code ?? ""} ${s.customer_name ?? ""}`.toLowerCase();
        if (!hay.includes(term)) continue;
      }
      totalMatched += 1;
      if (options.before !== null && s.seqId >= options.before) continue;
      if (rows.length < limit + 1) {
        rows.push({
          ...s,
          id: s.seqId,
          matched_repair: s.matched_repair
            ? {
                ...s.matched_repair,
                release_date: null,
                created_date_resolution: resolveRepairCreatedDate(
                  s.matched_repair.created_date,
                  s.matched_repair.qc_end_date,
                ),
              }
            : null,
        });
      }
    }
  } else {
    for (let i = dataset.replacements.length - 1; i >= 0; i--) {
      const rp = dataset.replacements[i];
      if (!matchesFilters({ product: rp.product, model: rp.model }, options.filters)) continue;
      if (term) {
        const hay = `${rp.sr_no ?? ""} ${rp.barcode ?? ""} ${rp.new_imei ?? ""} ${rp.product ?? ""} ${rp.model ?? ""}`.toLowerCase();
        if (!hay.includes(term)) continue;
      }
      totalMatched += 1;
      if (options.before !== null && rp.seqId >= options.before) continue;
      if (rows.length < limit + 1) {
        rows.push({ ...rp, id: rp.seqId });
      }
    }
  }

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  return {
    rows: pageRows,
    next: hasMore ? pageRows[pageRows.length - 1].id : null,
    totalMatched,
  };
}

export async function appendReplacementsIntoRepairs(
  uid: string,
  onProgress?: (processed: number, total: number, appended: number) => void,
  signal?: AbortSignal,
): Promise<{ appended: number; skipped: number; total: number }> {
  const dataset = await loadLocalDataset(uid);
  const existingReplacementIds = new Set<number>();
  const existingSrNos = new Set<string>();
  const existingBarcodes = new Set<string>();

  for (const r of dataset.repairs) {
    if (r.replacement_id !== null) existingReplacementIds.add(r.replacement_id);
    if (r.srNoTrimmed) existingSrNos.add(r.srNoTrimmed);
    if (r.barcodeKey) existingBarcodes.add(r.barcodeKey);
  }

  const total = dataset.replacements.length;
  let appended = 0;
  let skipped = 0;
  const now = new Date().toISOString();

  for (let i = 0; i < total; i++) {
    if (signal?.aborted) break;
    const rep = dataset.replacements[i];
    const srKey = normalizeIdentifier(rep.sr_no);
    const bcKey = normalizeIdentifier(rep.barcode);

    if (
      existingReplacementIds.has(rep.seqId) ||
      (srKey && existingSrNos.has(srKey)) ||
      (!srKey && bcKey && existingBarcodes.has(bcKey))
    ) {
      skipped += 1;
    } else {
      const repairRow: LocalRepairRecord = {
        seqId: dataset.nextRepairSeqId++,
        source_hash: rep.source_hash,
        source_path: rep.source_path,
        source_row: rep.source_row,
        filenameLower: rep.filenameLower,
        imported_at: now,
        replacement_id: rep.seqId,
        service_center: rep.service_center,
        sr_no: rep.sr_no,
        customer_type: null,
        created_date: rep.action_date || rep.product_receive_date || rep.approval_date,
        customer_name: null,
        product: rep.product,
        model: rep.model,
        barcode: rep.barcode,
        warranty_status: rep.warranty_status,
        display_product: rep.item_name,
        production_date: rep.production_date,
        factory_delivery_date: null,
        sales_date: rep.sales_date,
        qc_end_date: rep.action_date,
        technician: rep.service_expert,
        se_name: rep.service_expert,
        used_spare_parts: rep.replacement_type,
        problems: rep.problems || rep.grade_fault,
        expert_found_problems: rep.grade_fault,
        solution: rep.replacement_type || rep.service_status,
        customer_comments: null,
        se_remarks: rep.remarks,
        days_service_to_sale: rep.days_after_activation,
        days_assign_to_qc: null,
        days_delivery_to_service: null,
        productKey: rep.productKey,
        modelKey: rep.modelKey,
        barcodeKey: bcKey,
        srNoTrimmed: srKey,
      };
      dataset.repairs.push(repairRow);
      existingReplacementIds.add(rep.seqId);
      if (srKey) existingSrNos.add(srKey);
      if (bcKey) existingBarcodes.add(bcKey);
      appended += 1;
    }

    if ((i + 1) % 500 === 0 || i + 1 === total) {
      onProgress?.(i + 1, total, appended);
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  await saveLocalDatasetKind(uid, "repair", dataset);
  return { appended, skipped, total };
}

export async function mergeRepairsOntoSales(
  uid: string,
  filters: RecordFilters,
  onProgress?: (processed: number, total: number, matched: number) => void,
  signal?: AbortSignal,
): Promise<{ processed: number; matched: number; total: number }> {
  const dataset = await loadLocalDataset(uid);

  // Index repairs by normalized Barcode -> sorted earliest effective created_date first
  const repairsByBarcode = new Map<string, LocalRepairRecord[]>();
  for (const r of dataset.repairs) {
    if (!r.barcodeKey) continue;
    let bucket = repairsByBarcode.get(r.barcodeKey);
    if (!bucket) {
      bucket = [];
      repairsByBarcode.set(r.barcodeKey, bucket);
    }
    bucket.push(r);
  }

  for (const bucket of repairsByBarcode.values()) {
    bucket.sort((a, b) => {
      const da = resolveRepairCreatedDate(a.created_date, a.qc_end_date).isoDate ?? "9999-12-31";
      const db = resolveRepairCreatedDate(b.created_date, b.qc_end_date).isoDate ?? "9999-12-31";
      return da.localeCompare(db) || a.seqId - b.seqId;
    });
  }

  const total = dataset.sales.length;
  let processed = 0;
  let matched = 0;

  for (let i = 0; i < total; i++) {
    if (signal?.aborted) break;
    const sale = dataset.sales[i];
    if (!matchesFilters(sale, filters)) continue;

    processed += 1;
    const candidates = sale.serialKey ? repairsByBarcode.get(sale.serialKey) : undefined;
    if (!candidates?.length) {
      sale.matched_repair_id = null;
      sale.matched_repair = null;
    } else {
      const saleIso = importedCalendarDate(sale.sale_date);
      let chosen = candidates[0];
      if (saleIso) {
        const afterSale = candidates.find((c) => {
          const rIso = resolveRepairCreatedDate(c.created_date, c.qc_end_date).isoDate;
          return rIso !== null && rIso >= saleIso;
        });
        if (afterSale) chosen = afterSale;
      }
      const matchedObj = {
        id: chosen.seqId,
        source_path: chosen.source_path,
        source_row: chosen.source_row,
        replacement_id: chosen.replacement_id,
      } as LocalMatchedRepair;
      for (const [key] of fields) {
        matchedObj[key] = chosen[key];
      }
      sale.matched_repair_id = chosen.seqId;
      sale.matched_repair = matchedObj;
      matched += 1;
    }

    if ((i + 1) % 1000 === 0 || i + 1 === total) {
      onProgress?.(processed, total, matched);
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  await saveLocalDatasetKind(uid, "sales", dataset);
  return { processed, matched, total };
}

export function extractFirstSalesDatesByModel(dataset: LocalDataset): Map<string, string> {
  const earliest = new Map<string, string>();
  for (const sale of dataset.sales) {
    if (!sale.modelKey) continue;
    const iso = importedCalendarDate(sale.sale_date);
    if (!iso) continue;
    const prev = earliest.get(sale.modelKey);
    if (!prev || iso < prev) {
      earliest.set(sale.modelKey, iso);
    }
  }
  return earliest;
}

export async function calculateSalesSlotsLocally(
  uid: string,
  filters: RecordFilters,
  releaseDateByModel: Map<string, string | null>,
  onProgress?: (processed: number, total: number, calculated: number) => void,
  signal?: AbortSignal,
  options?: { useFirstSalesDateAsReleaseDate?: boolean },
): Promise<{ processed: number; calculated: number; total: number }> {
  const dataset = await loadLocalDataset(uid);
  const firstSalesByModel = options?.useFirstSalesDateAsReleaseDate
    ? extractFirstSalesDatesByModel(dataset)
    : null;
  const total = dataset.sales.length;
  let processed = 0;
  let calculated = 0;

  for (let i = 0; i < total; i++) {
    if (signal?.aborted) break;
    const sale = dataset.sales[i];
    if (!matchesFilters(sale, filters)) continue;

    processed += 1;
    const releaseDate = firstSalesByModel
      ? firstSalesByModel.get(sale.modelKey) ?? null
      : releaseDateByModel.get(sale.modelKey) ?? null;
    const repairCreated = sale.matched_repair
      ? resolveRepairCreatedDate(
          sale.matched_repair.created_date,
          sale.matched_repair.qc_end_date,
        ).effective
      : null;

    const slots = calculateSlots(releaseDate, sale.sale_date, repairCreated);
    sale.sales_slot = slots.sales_slot;
    sale.repair_slot = slots.repair_slot;
    sale.age_slot = slots.age_slot;
    if (slots.sales_slot || slots.repair_slot || slots.age_slot) {
      calculated += 1;
    }

    if ((i + 1) % 1000 === 0 || i + 1 === total) {
      onProgress?.(processed, total, calculated);
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  await saveLocalDatasetKind(uid, "sales", dataset);
  return { processed, calculated, total };
}
