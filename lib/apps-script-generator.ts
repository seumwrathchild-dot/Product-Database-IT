import { extractDriveFolderId } from "./google-drive";
import type { ReleaseDateRow } from "./release-dates";
import {
  DEFAULT_RECENT_DELTA_FILENAME,
  DEFAULT_SNAPSHOT_FILENAME,
  type ReportSnapshotViewPreferences,
} from "./report-snapshot";

export type AppsScriptConfig = {
  repairDriveUrl: string | null;
  salesDriveUrl: string | null;
  replacementDriveUrl: string | null;
  snapshotDriveUrl: string | null;
  releaseDates: ReleaseDateRow[];
  runHour?: number;
  monthsToScan?: number;
  useFirstSalesDateAsReleaseDate?: boolean;
  viewPreferences?: ReportSnapshotViewPreferences;
};

export function generateNightlyAppsScript(config: AppsScriptConfig): string {
  const repairFolderId = config.repairDriveUrl
    ? extractDriveFolderId(config.repairDriveUrl) ?? ""
    : "";
  const salesFolderId = config.salesDriveUrl
    ? extractDriveFolderId(config.salesDriveUrl) ?? ""
    : "";
  const replacementFolderId = config.replacementDriveUrl
    ? extractDriveFolderId(config.replacementDriveUrl) ?? ""
    : "";
  const snapshotFolderId = config.snapshotDriveUrl
    ? extractDriveFolderId(config.snapshotDriveUrl) ?? ""
    : "";
  const runHour =
    typeof config.runHour === "number" && config.runHour >= 0 && config.runHour <= 23
      ? Math.floor(config.runHour)
      : 2;
  const monthsToScan =
    typeof config.monthsToScan === "number" && config.monthsToScan >= 1 && config.monthsToScan <= 12
      ? Math.floor(config.monthsToScan)
      : 2;

  const releaseDateEntries = config.releaseDates.map((r) => ({
    model: r.model,
    releaseDate: r.releaseDate,
    product: r.product,
    series: r.series,
  }));

  const viewPreferences: ReportSnapshotViewPreferences = config.viewPreferences ?? {
    productMerges: {},
    afterSalesProducts: [],
    selectedProduct: "",
  };

  return `/**
 * Product Database (IT) — Fast Nightly Last-${monthsToScan}-Months Delta Snapshot Builder
 *
 * Matches the Cellphone 2-snapshot architecture so it finishes quickly and NEVER
 * hits Google Apps Script's 6-minute execution limit:
 *   1. Your main full snapshot (${DEFAULT_SNAPSHOT_FILENAME}) is built once in the
 *      web app and is NEVER overwritten by this script.
 *   2. This script scans ONLY the last ${monthsToScan} months of Repair, Sales, and
 *      Replacement files (pruning older monthly/yearly subfolders immediately) and
 *      writes ${DEFAULT_RECENT_DELTA_FILENAME} in your Snapshot folder.
 *   3. When you load or refresh in the web app, it automatically merges BOTH
 *      snapshots with ZERO overlap (months >= windowStart replaced cleanly).
 *
 * Setup:
 * 1. Open https://script.google.com and create a new project.
 * 2. Paste this file as Code.gs (replacing any previous script).
 * 3. (Optional, needed only for .xlsx/.xls/.csv files) Click "Services +" ->
 *    add "Drive API".
 * 4. Run buildItRecentSnapshot() once to authorize & test.
 * 5. Run installNightlyTrigger() once to schedule a daily ${String(runHour).padStart(2, "0")}:00 Asia/Dhaka run.
 */

const CONFIG = {
  REPAIR_FOLDER_ID: ${JSON.stringify(repairFolderId)},
  SALES_FOLDER_ID: ${JSON.stringify(salesFolderId)},
  REPLACEMENT_FOLDER_ID: ${JSON.stringify(replacementFolderId)},
  SNAPSHOT_FOLDER_ID: ${JSON.stringify(snapshotFolderId)},
  DELTA_FILE_NAME: ${JSON.stringify(DEFAULT_RECENT_DELTA_FILENAME)},
  MONTHS_TO_SCAN: ${monthsToScan},
  RUN_HOUR: ${runHour},
  USE_FIRST_SALES_DATE_AS_RELEASE_DATE: ${config.useFirstSalesDateAsReleaseDate ? "true" : "false"},
  MAX_DETAIL_ROWS_PER_MODEL: 500,
  MAX_TOKENS_PER_MONTH: 25,
  MAX_RUNTIME_MS: 270000, // 4.5 min safety guard below Apps Script's 6 min limit
  TIMEZONE: "Asia/Dhaka",
};

const RELEASE_DATES = ${JSON.stringify(releaseDateEntries, null, 2)};

const VIEW_PREFERENCES = ${JSON.stringify(viewPreferences, null, 2)};

const MONTH_NAME_MAP = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

function installNightlyTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    var fn = t.getHandlerFunction();
    if (fn === "buildItRecentSnapshot" || fn === "buildItReportSnapshot") {
      ScriptApp.deleteTrigger(t);
    }
  });
  ScriptApp.newTrigger("buildItRecentSnapshot")
    .timeBased()
    .everyDays(1)
    .atHour(CONFIG.RUN_HOUR)
    .inTimezone(CONFIG.TIMEZONE)
    .create();
  Logger.log("Scheduled nightly buildItRecentSnapshot at " + CONFIG.RUN_HOUR + ":00 " + CONFIG.TIMEZONE + ".");
}

function pad2(n) {
  return n < 10 ? "0" + n : String(n);
}

function buildTargetWindow(todayIso, monthsBack) {
  var parts = todayIso.split("-").map(Number);
  var y = parts[0];
  var m = parts[1];
  var allowedYms = {};
  var allowedYears = {};
  var startDate = new Date(Date.UTC(y, m - 1 - (monthsBack - 1), 1));
  for (var i = 0; i < monthsBack; i++) {
    var d = new Date(Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth() + i, 1));
    var ym = d.getUTCFullYear() + "-" + pad2(d.getUTCMonth() + 1);
    allowedYms[ym] = true;
    allowedYears[String(d.getUTCFullYear())] = true;
  }
  var windowStart = startDate.getUTCFullYear() + "-" + pad2(startDate.getUTCMonth() + 1) + "-01";
  return {
    windowStart: windowStart,
    windowStartYm: windowStart.slice(0, 7),
    windowEnd: todayIso,
    allowedYms: allowedYms,
    allowedYears: allowedYears,
    cutoffTimeMs: startDate.getTime() - 24 * 60 * 60 * 1000,
  };
}

function pushMonthRange(out, year, startMo, endMo) {
  var from = Math.max(1, Math.min(12, startMo));
  var to = Math.max(1, Math.min(12, endMo));
  if (from <= to) {
    for (var mo = from; mo <= to; mo++) {
      out.push(year + "-" + pad2(mo));
    }
  } else {
    for (var mo2 = from; mo2 <= 12; mo2++) out.push(year + "-" + pad2(mo2));
    for (var mo3 = 1; mo3 <= to; mo3++) out.push(year + "-" + pad2(mo3));
  }
}

function extractYearMonthsFromText(text) {
  var s = String(text || "");
  var found = [];
  var monthPattern = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
  var m;

  // Month range with year before: e.g. 2026_Jan_to_Oct, 2026-Jan-Oct
  var reRangeBefore = new RegExp(
    "(?:^|[^0-9])(20\\\\d{2})[^a-z0-9]+(" + monthPattern + ")(?:[^a-z0-9]+(?:to|thru|through)[^a-z0-9]+|[-–—])(" + monthPattern + ")(?:[^a-z0-9]|$)",
    "gi"
  );
  while ((m = reRangeBefore.exec(s)) !== null) {
    var startMo = MONTH_NAME_MAP[m[2].toLowerCase()];
    var endMo = MONTH_NAME_MAP[m[3].toLowerCase()];
    if (startMo && endMo) pushMonthRange(found, m[1], startMo, endMo);
  }

  // Month range with year after: e.g. Jan_to_Oct_2026, Jan-Oct 2026
  var reRangeAfter = new RegExp(
    "(?:^|[^a-z0-9])(" + monthPattern + ")(?:[^a-z0-9]+(?:to|thru|through)[^a-z0-9]+|[-–—])(" + monthPattern + ")[^a-z0-9]+(20\\\\d{2})(?:[^0-9]|$)",
    "gi"
  );
  while ((m = reRangeAfter.exec(s)) !== null) {
    var startMo2 = MONTH_NAME_MAP[m[1].toLowerCase()];
    var endMo2 = MONTH_NAME_MAP[m[2].toLowerCase()];
    if (startMo2 && endMo2) pushMonthRange(found, m[3], startMo2, endMo2);
  }

  // Numeric month range with explicit "to": e.g. 2026_01_to_10
  var reNumRange = /(?:^|[^0-9])(20\\d{2})[-_/. ]+(0?[1-9]|1[0-2])[^a-z0-9]+(?:to|thru|through)[^a-z0-9]+(0?[1-9]|1[0-2])(?:[^0-9]|$)/gi;
  while ((m = reNumRange.exec(s)) !== null) {
    pushMonthRange(found, m[1], Number(m[2]), Number(m[3]));
  }

  // Single numeric year-month: 2026-11, 2026_12, 202612
  var re1 = /(?:^|[^0-9])(20\\d{2})[-_/. ]?(0[1-9]|1[0-2])(?:[^0-9]|$)/g;
  while ((m = re1.exec(s)) !== null) {
    found.push(m[1] + "-" + m[2]);
  }
  // Single numeric month-year: 11-2026, 12_2026
  var re2 = /(?:^|[^0-9])(0[1-9]|1[0-2])[-_/. ](20\\d{2})(?:[^0-9]|$)/g;
  while ((m = re2.exec(s)) !== null) {
    found.push(m[2] + "-" + m[1]);
  }
  // Single month name + year: Nov_2026, Dec 2026
  var re3 = new RegExp("(?:^|[^a-z0-9])(" + monthPattern + ")[^a-z0-9]+(20\\\\d{2})(?:[^0-9]|$)", "gi");
  while ((m = re3.exec(s)) !== null) {
    var mo = MONTH_NAME_MAP[m[1].toLowerCase()];
    if (mo) found.push(m[2] + "-" + pad2(mo));
  }
  // Single year + month name: 2026_dec, 2026_Nov
  var re4 = new RegExp("(?:^|[^0-9])(20\\\\d{2})[^a-z0-9]+(" + monthPattern + ")(?:[^a-z0-9]|$)", "gi");
  while ((m = re4.exec(s)) !== null) {
    var mo2 = MONTH_NAME_MAP[m[2].toLowerCase()];
    if (mo2) found.push(m[1] + "-" + pad2(mo2));
  }
  return found;
}

function extractStandaloneYears(text) {
  var s = String(text || "");
  var found = [];
  var re = /(?:^|[^0-9])(20\\d{2})(?:[^0-9]|$)/g;
  var m;
  while ((m = re.exec(s)) !== null) {
    found.push(m[1]);
  }
  return found;
}

function folderMatchesWindow(folderName, win) {
  var yms = extractYearMonthsFromText(folderName);
  if (yms.length > 0) {
    return yms.some(function (ym) { return Boolean(win.allowedYms[ym]); });
  }
  var years = extractStandaloneYears(folderName);
  if (years.length > 0) {
    return years.some(function (yr) { return Boolean(win.allowedYears[yr]); });
  }
  return true; // Generic folder name -> inspect children
}

function fileMatchesWindow(file, relPath, win) {
  var fullLabel = relPath ? relPath + "/" + file.getName() : file.getName();
  var yms = extractYearMonthsFromText(fullLabel);
  if (yms.length > 0) {
    return yms.some(function (ym) { return Boolean(win.allowedYms[ym]); });
  }
  var years = extractStandaloneYears(fullLabel);
  if (years.length > 0) {
    return years.some(function (yr) { return Boolean(win.allowedYears[yr]); });
  }
  var updated = file.getLastUpdated();
  if (updated && updated.getTime() < win.cutoffTimeMs) {
    return false;
  }
  return true;
}

function normalizeHeader(value) {
  return String(value || "").trim().toLowerCase().replace(/[\\s_\\-/]+/g, "");
}

function normalizeId(value) {
  return String(value || "").trim().toUpperCase();
}

function normalizeModel(value) {
  return String(value || "").trim().toLowerCase().replace(/\\s+/g, " ");
}

function cleanText(value) {
  if (value === null || value === undefined) return null;
  var text = String(value).trim();
  return text.length > 0 ? text : null;
}

function toIsoDate(value) {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date && !isNaN(value.getTime())) {
    return Utilities.formatDate(value, CONFIG.TIMEZONE, "yyyy-MM-dd");
  }
  var text = String(value).trim();
  var iso = text.match(/^(\\d{4})[-/](\\d{1,2})[-/](\\d{1,2})/);
  if (iso) {
    return iso[1] + "-" + pad2(Number(iso[2])) + "-" + pad2(Number(iso[3]));
  }
  var dmy = text.match(/^(\\d{1,2})[-/](\\d{1,2})[-/](\\d{4})/);
  if (dmy) {
    return dmy[3] + "-" + pad2(Number(dmy[2])) + "-" + pad2(Number(dmy[1]));
  }
  return null;
}

function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function monthsCeil(startIso, endIso) {
  if (!startIso || !endIso || endIso < startIso) return 1;
  var s = startIso.split("-").map(Number);
  var e = endIso.split("-").map(Number);
  var months = (e[0] - s[0]) * 12 + (e[1] - s[1]);
  var anniversary = Math.min(s[2], daysInMonth(e[0], e[1]));
  return Math.max(1, months + (e[2] > anniversary ? 1 : 0));
}

function splitReturnValues(raw) {
  var text = raw ? String(raw).trim() : "";
  if (!text) return [];
  return text
    .split(/[,;\\n|]+/)
    .map(function (p) { return p.trim(); })
    .filter(function (p) { return p.length > 0 && p.toUpperCase() !== "N/A" && p !== "-"; });
}

function findColumnIndex(headers, aliases) {
  for (var i = 0; i < aliases.length; i++) {
    var idx = headers.indexOf(aliases[i]);
    if (idx >= 0) return idx;
  }
  return -1;
}

function getCell(row, idx) {
  if (idx < 0 || idx >= row.length) return null;
  return row[idx];
}

function isConvertibleWorkbook(file) {
  var mime = file.getMimeType();
  var name = String(file.getName() || "").toLowerCase();
  if (
    mime === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ||
    mime === "application/vnd.ms-excel" ||
    mime === "text/csv"
  ) {
    return true;
  }
  return /\\.(xlsx|xls|csv)$/i.test(name);
}

function collectRecentFiles(folder, relPath, win, outItems, stats) {
  var files = folder.getFiles();
  while (files.hasNext()) {
    var f = files.next();
    if (f.isTrashed()) continue;
    var mime = f.getMimeType();
    if (mime !== MimeType.GOOGLE_SHEETS && !isConvertibleWorkbook(f)) continue;
    if (fileMatchesWindow(f, relPath, win)) {
      outItems.push({ file: f, relPath: relPath });
    } else {
      stats.filesSkipped += 1;
    }
  }
  var subfolders = folder.getFolders();
  while (subfolders.hasNext()) {
    var sub = subfolders.next();
    if (sub.isTrashed()) continue;
    if (!folderMatchesWindow(sub.getName(), win)) {
      stats.filesSkipped += 1;
      continue;
    }
    collectRecentFiles(sub, relPath ? relPath + "/" + sub.getName() : sub.getName(), win, outItems, stats);
  }
}

function readRecentWorkbooksFromFolder(folderId, label, win, stats, startedAtMs) {
  if (!folderId) return [];
  var root = DriveApp.getFolderById(folderId);
  var items = [];
  collectRecentFiles(root, "", win, items, stats);
  // Process newest files first so time guard favors freshest data
  items.sort(function (a, b) {
    return (b.file.getLastUpdated() ? b.file.getLastUpdated().getTime() : 0) -
           (a.file.getLastUpdated() ? a.file.getLastUpdated().getTime() : 0);
  });
  var results = [];

  for (var i = 0; i < items.length; i++) {
    if (Date.now() - startedAtMs > CONFIG.MAX_RUNTIME_MS) {
      stats.timedOutEarly = true;
      Logger.log("Reached 4.5m safety guard in " + label + "; saving partial delta cleanly.");
      break;
    }
    var file = items[i].file;
    var mime = file.getMimeType();
    var tempId = null;
    var sheetId = null;

    try {
      if (mime === MimeType.GOOGLE_SHEETS) {
        sheetId = file.getId();
      } else if (typeof Drive !== "undefined" && Drive.Files && typeof Drive.Files.copy === "function") {
        var tempName = "__temp_it_2m_" + file.getId();
        var copied;
        try {
          copied = Drive.Files.copy({ name: tempName, mimeType: MimeType.GOOGLE_SHEETS }, file.getId());
        } catch (v3Err) {
          copied = Drive.Files.copy({ title: tempName, mimeType: MimeType.GOOGLE_SHEETS }, file.getId());
        }
        tempId = copied.id;
        sheetId = tempId;
      } else {
        Logger.log("Skipping Excel/CSV '" + file.getName() + "' (enable Drive API under Services +).");
        stats.filesSkipped += 1;
        continue;
      }

      var ss = SpreadsheetApp.openById(sheetId);
      var sheets = ss.getSheets();
      for (var s = 0; s < sheets.length; s++) {
        var values = sheets[s].getDataRange().getValues();
        if (values.length < 2) continue;
        var headerRowIdx = 0;
        for (var r = 0; r < Math.min(5, values.length); r++) {
          var nonEmpty = values[r].filter(function (c) { return String(c || "").trim() !== ""; }).length;
          if (nonEmpty >= 2) {
            headerRowIdx = r;
            break;
          }
        }
        results.push({
          name: file.getName(),
          headers: values[headerRowIdx].map(normalizeHeader),
          rows: values.slice(headerRowIdx + 1),
        });
      }
      stats.filesScanned += 1;
    } catch (err) {
      Logger.log("Error reading '" + file.getName() + "' in " + label + ": " + err.message);
    } finally {
      if (tempId) {
        try {
          DriveApp.getFileById(tempId).setTrashed(true);
        } catch (cleanupErr) {
          Logger.log("Could not trash temp file " + tempId + ": " + cleanupErr.message);
        }
      }
    }
  }
  return results;
}

function tallyTokens(map, raw) {
  var tokens = splitReturnValues(raw);
  var seen = {};
  for (var i = 0; i < tokens.length; i++) {
    var tok = tokens[i];
    var key = tok.toLowerCase();
    if (seen[key]) continue;
    seen[key] = true;
    if (map[key]) map[key].count += 1;
    else map[key] = { label: tok, count: 1 };
  }
}

function trimTokens(map, limit) {
  var entries = Object.keys(map)
    .map(function (k) { return [k, map[k]]; })
    .sort(function (a, b) {
      return b[1].count - a[1].count || a[1].label.localeCompare(b[1].label);
    })
    .slice(0, limit);
  var out = {};
  for (var i = 0; i < entries.length; i++) {
    out[entries[i][0]] = entries[i][1];
  }
  return out;
}

function buildItRecentSnapshot() {
  if (!CONFIG.SNAPSHOT_FOLDER_ID) {
    throw new Error("Set CONFIG.SNAPSHOT_FOLDER_ID before running.");
  }

  var startedAtMs = Date.now();
  var today = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, "yyyy-MM-dd");
  var win = buildTargetWindow(today, CONFIG.MONTHS_TO_SCAN);
  var stats = { filesScanned: 0, filesSkipped: 0, timedOutEarly: false };

  var releaseMap = {};
  RELEASE_DATES.forEach(function (rd) {
    if (rd && rd.model) releaseMap[normalizeModel(rd.model)] = rd;
  });

  var repairs = [];
  var repairsByBarcode = {};
  var seenSrNos = {};
  var nextRepairId = 1;
  var repairCount = 0;
  var replacementCount = 0;

  function addRepair(rec) {
    var srKey = rec.srNo ? normalizeId(rec.srNo) : "";
    if (rec.isReplacement && srKey && seenSrNos[srKey]) return;
    if (srKey) seenSrNos[srKey] = true;
    rec.id = nextRepairId++;
    repairs.push(rec);
    repairCount += 1;
    if (rec.isReplacement) replacementCount += 1;
    if (rec.barcodeKey) {
      if (!repairsByBarcode[rec.barcodeKey]) repairsByBarcode[rec.barcodeKey] = [];
      repairsByBarcode[rec.barcodeKey].push(rec);
    }
  }

  // 1. Read last N months of Repairs
  readRecentWorkbooksFromFolder(CONFIG.REPAIR_FOLDER_ID, "Repair", win, stats, startedAtMs).forEach(function (wb) {
    var h = wb.headers;
    var iService = findColumnIndex(h, ["servicecenter"]);
    var iSr = findColumnIndex(h, ["srno", "serviceno"]);
    var iCreated = findColumnIndex(h, ["createddate"]);
    var iQc = findColumnIndex(h, ["qcenddate"]);
    var iProd = findColumnIndex(h, ["product"]);
    var iModel = findColumnIndex(h, ["model"]);
    var iBc = findColumnIndex(h, ["barcode", "slno", "serialno"]);
    var iWarranty = findColumnIndex(h, ["warrantystatus"]);
    var iSaleDate = findColumnIndex(h, ["salesdate", "saledate"]);
    var iProb = findColumnIndex(h, ["problems", "problem"]);
    var iExpertProb = findColumnIndex(h, ["expertfoundproblems", "expertfound"]);
    var iParts = findColumnIndex(h, ["usedspareparts", "spareparts"]);
    var iSolution = findColumnIndex(h, ["solution"]);

    wb.rows.forEach(function (r) {
      var model = cleanText(getCell(r, iModel));
      var srNo = cleanText(getCell(r, iSr));
      var barcode = cleanText(getCell(r, iBc));
      if (!model && !srNo && !barcode) return;
      var createdIso = toIsoDate(getCell(r, iCreated)) || toIsoDate(getCell(r, iQc));
      if (createdIso && createdIso < win.windowStart) return;
      addRepair({
        isReplacement: false,
        srNo: srNo,
        serviceCenter: cleanText(getCell(r, iService)),
        createdDate: createdIso,
        salesDate: toIsoDate(getCell(r, iSaleDate)),
        product: cleanText(getCell(r, iProd)),
        model: model,
        modelKey: model ? normalizeModel(model) : "",
        barcode: barcode,
        barcodeKey: barcode ? normalizeId(barcode) : "",
        warrantyStatus: cleanText(getCell(r, iWarranty)),
        problems: cleanText(getCell(r, iProb)),
        expertFoundProblems: cleanText(getCell(r, iExpertProb)),
        usedSpareParts: cleanText(getCell(r, iParts)),
        solution: cleanText(getCell(r, iSolution)),
      });
    });
  });

  // 2. Append last N months of Replacements (deduped by SR No)
  readRecentWorkbooksFromFolder(CONFIG.REPLACEMENT_FOLDER_ID, "Replacement", win, stats, startedAtMs).forEach(function (wb) {
    var h = wb.headers;
    var iService = findColumnIndex(h, ["servicecenter"]);
    var iSr = findColumnIndex(h, ["srno"]);
    var iProd = findColumnIndex(h, ["product"]);
    var iModel = findColumnIndex(h, ["model"]);
    var iBc = findColumnIndex(h, ["barcode", "slno", "serialno"]);
    var iWarranty = findColumnIndex(h, ["warrantystatus"]);
    var iSaleDate = findColumnIndex(h, ["salesdate", "saledate"]);
    var iAction = findColumnIndex(h, ["actiondate", "productreceivedate", "approvaldate"]);
    var iProb = findColumnIndex(h, ["problems", "problem"]);
    var iType = findColumnIndex(h, ["replacementtype"]);
    var iRemarks = findColumnIndex(h, ["remarks"]);

    wb.rows.forEach(function (r) {
      var model = cleanText(getCell(r, iModel));
      var srNo = cleanText(getCell(r, iSr));
      var barcode = cleanText(getCell(r, iBc));
      if (!model && !srNo && !barcode) return;
      var actionIso = toIsoDate(getCell(r, iAction));
      if (actionIso && actionIso < win.windowStart) return;
      addRepair({
        isReplacement: true,
        srNo: srNo,
        serviceCenter: cleanText(getCell(r, iService)),
        createdDate: actionIso,
        salesDate: toIsoDate(getCell(r, iSaleDate)),
        product: cleanText(getCell(r, iProd)),
        model: model,
        modelKey: model ? normalizeModel(model) : "",
        barcode: barcode,
        barcodeKey: barcode ? normalizeId(barcode) : "",
        warrantyStatus: cleanText(getCell(r, iWarranty)),
        problems: cleanText(getCell(r, iProb)),
        expertFoundProblems: null,
        usedSpareParts: null,
        solution: cleanText(getCell(r, iType)) || cleanText(getCell(r, iRemarks)),
      });
    });
  });

  Object.keys(repairsByBarcode).forEach(function (bcKey) {
    repairsByBarcode[bcKey].sort(function (a, b) {
      return String(a.createdDate || "9999-12-31").localeCompare(String(b.createdDate || "9999-12-31"));
    });
  });

  // 3. Read last N months of Sales (auto-skipping Product === "N/A")
  var recentSlices = {};
  var detailsByModel = {};
  var seenSerials = {};
  var firstSalesByModel = {};
  var salesCount = 0;

  function ensureSlice(ym, mKey, modelLabel, prodLabel) {
    if (!recentSlices[ym]) recentSlices[ym] = {};
    if (!recentSlices[ym][mKey]) {
      var rd = releaseMap[mKey] || null;
      recentSlices[ym][mKey] = {
        model: rd ? rd.model : modelLabel,
        product: prodLabel || (rd && rd.product) || "Uncategorized",
        series: rd ? rd.series : null,
        releaseDate: CONFIG.USE_FIRST_SALES_DATE_AS_RELEASE_DATE
          ? (firstSalesByModel[mKey] || null)
          : ((rd && rd.releaseDate) || null),
        sales: 0,
        repairs: 0,
        replacements: 0,
        ageByMonth: {},
        ageByDistributor: {},
        problems: {},
        parts: {},
      };
    }
    return recentSlices[ym][mKey];
  }

  readRecentWorkbooksFromFolder(CONFIG.SALES_FOLDER_ID, "Sales", win, stats, startedAtMs).forEach(function (wb) {
    var h = wb.headers;
    var iSl = findColumnIndex(h, ["slno", "serialno", "barcode", "imei"]);
    var iProd = findColumnIndex(h, ["product"]);
    var iModel = findColumnIndex(h, ["model"]);
    var iDate = findColumnIndex(h, ["saledate", "salesdate"]);
    var iDistName = findColumnIndex(h, ["plazadistributorname", "distributorname", "distributor", "plazaname"]);
    var iDistCode = findColumnIndex(h, ["plazadistributorcode", "distributorcode", "plazacode"]);

    wb.rows.forEach(function (r) {
      var prod = cleanText(getCell(r, iProd));
      if (prod && prod.toUpperCase() === "N/A") return; // IT rule: skip Product === "N/A"
      var model = cleanText(getCell(r, iModel));
      if (!model) return;
      var saleIso = toIsoDate(getCell(r, iDate));
      if (!saleIso || saleIso < win.windowStart) return;

      var slNo = cleanText(getCell(r, iSl));
      var slKey = slNo ? normalizeId(slNo) : "";
      if (slKey && seenSerials[slKey]) return;
      if (slKey) seenSerials[slKey] = true;

      var mKey = normalizeModel(model);
      if (!firstSalesByModel[mKey] || saleIso < firstSalesByModel[mKey]) {
        firstSalesByModel[mKey] = saleIso;
      }

      salesCount += 1;
      var ym = saleIso.slice(0, 7);
      var dist = cleanText(getCell(r, iDistName)) || cleanText(getCell(r, iDistCode));
      var slice = ensureSlice(ym, mKey, model, prod || "Uncategorized");
      slice.sales += 1;

      var matched = null;
      var candidates = slKey ? repairsByBarcode[slKey] : null;
      if (candidates && candidates.length) {
        matched = candidates.find(function (c) {
          return c.createdDate && c.createdDate >= saleIso;
        }) || candidates[0];
      }

      var salesMonth = slice.releaseDate ? monthsCeil(slice.releaseDate, saleIso) : null;
      var ageMonth = matched && matched.createdDate && matched.createdDate >= saleIso
        ? monthsCeil(saleIso, matched.createdDate)
        : null;

      if (salesMonth !== null) {
        if (!slice.ageByMonth[salesMonth]) slice.ageByMonth[salesMonth] = { sales: 0, repairs: {} };
        slice.ageByMonth[salesMonth].sales += 1;
        if (matched && ageMonth !== null) {
          slice.ageByMonth[salesMonth].repairs[ageMonth] = (slice.ageByMonth[salesMonth].repairs[ageMonth] || 0) + 1;
        }
      }

      if (dist) {
        var dKey = dist.toLowerCase();
        if (!slice.ageByDistributor[dKey]) {
          slice.ageByDistributor[dKey] = { distributor: dist, sales: 0, repairs: {} };
        }
        slice.ageByDistributor[dKey].sales += 1;
        if (matched && ageMonth !== null) {
          slice.ageByDistributor[dKey].repairs[ageMonth] = (slice.ageByDistributor[dKey].repairs[ageMonth] || 0) + 1;
        }
      }

      if (matched) {
        slice.repairs += 1;
        if (matched.isReplacement) slice.replacements += 1;
        tallyTokens(slice.problems, matched.problems || matched.expertFoundProblems);
        tallyTokens(slice.parts, matched.usedSpareParts);
        if (!detailsByModel[mKey]) detailsByModel[mKey] = [];
        detailsByModel[mKey].push({
          id: matched.id,
          sr_no: matched.srNo,
          record_type: matched.isReplacement ? "Replacement" : "Repair",
          created_date: matched.createdDate,
          sales_date: saleIso,
          barcode: matched.barcode || slNo,
          distributor: dist,
          service_center: matched.serviceCenter,
          warranty_status: matched.warrantyStatus,
          problems: matched.problems,
          expert_found_problems: matched.expertFoundProblems,
          used_spare_parts: matched.usedSpareParts,
          solution: matched.solution,
          age_slot: ageMonth !== null ? ageMonth + "m" : null,
        });
      }
    });
  });

  // Also include recent repair/replacement details not already captured via matched sales
  var includedSr = {};
  Object.keys(detailsByModel).forEach(function (mKey) {
    detailsByModel[mKey].forEach(function (row) {
      if (row.sr_no) includedSr[normalizeId(row.sr_no)] = true;
    });
  });
  repairs.forEach(function (rep) {
    if (!rep.modelKey || !rep.createdDate || rep.createdDate < win.windowStart) return;
    if (rep.srNo && includedSr[normalizeId(rep.srNo)]) return;
    if (!detailsByModel[rep.modelKey]) detailsByModel[rep.modelKey] = [];
    detailsByModel[rep.modelKey].push({
      id: rep.id,
      sr_no: rep.srNo,
      record_type: rep.isReplacement ? "Replacement" : "Repair",
      created_date: rep.createdDate,
      sales_date: rep.salesDate,
      barcode: rep.barcode,
      distributor: null,
      service_center: rep.serviceCenter,
      warranty_status: rep.warrantyStatus,
      problems: rep.problems,
      expert_found_problems: rep.expertFoundProblems,
      used_spare_parts: rep.usedSpareParts,
      solution: rep.solution,
      age_slot: null,
    });
  });

  // Trim token maps and cap detail rows per model
  Object.keys(recentSlices).forEach(function (ym) {
    Object.keys(recentSlices[ym]).forEach(function (mKey) {
      recentSlices[ym][mKey].problems = trimTokens(recentSlices[ym][mKey].problems, CONFIG.MAX_TOKENS_PER_MONTH);
      recentSlices[ym][mKey].parts = trimTokens(recentSlices[ym][mKey].parts, CONFIG.MAX_TOKENS_PER_MONTH);
    });
  });
  Object.keys(detailsByModel).forEach(function (mKey) {
    detailsByModel[mKey].sort(function (a, b) {
      return String(b.created_date || "").localeCompare(String(a.created_date || "")) || b.id - a.id;
    });
    detailsByModel[mKey] = detailsByModel[mKey].slice(0, CONFIG.MAX_DETAIL_ROWS_PER_MODEL);
  });

  var deltaSnapshot = {
    version: 1,
    domain: "product-database-it-delta",
    generatedAt: new Date().toISOString(),
    generatedBy: "google-apps-script",
    asOfDate: today,
    windowStart: win.windowStart,
    windowEnd: win.windowEnd,
    monthsScanned: CONFIG.MONTHS_TO_SCAN,
    counts: {
      repairs: repairCount,
      sales: salesCount,
      replacements: replacementCount,
      releaseDates: RELEASE_DATES.length,
    },
    recentSlices: recentSlices,
    detailsByModel: detailsByModel,
    viewPreferences: VIEW_PREFERENCES,
    scanMeta: stats,
  };

  var outFolder = DriveApp.getFolderById(CONFIG.SNAPSHOT_FOLDER_ID);
  var existing = outFolder.getFilesByName(CONFIG.DELTA_FILE_NAME);
  var jsonText = JSON.stringify(deltaSnapshot);
  if (existing.hasNext()) {
    existing.next().setContent(jsonText);
  } else {
    outFolder.createFile(CONFIG.DELTA_FILE_NAME, jsonText, MimeType.PLAIN_TEXT);
  }

  var elapsedSec = ((Date.now() - startedAtMs) / 1000).toFixed(1);
  Logger.log(
    "Saved " + CONFIG.DELTA_FILE_NAME +
    " in " + elapsedSec + "s (window " + win.windowStart + " to " + win.windowEnd +
    ", scanned " + stats.filesScanned + " files, skipped " + stats.filesSkipped +
    ", " + salesCount + " sales, " + repairCount + " repairs" +
    (stats.timedOutEarly ? ", stopped early at 4.5m guard" : "") + ")."
  );
}
`;
}
