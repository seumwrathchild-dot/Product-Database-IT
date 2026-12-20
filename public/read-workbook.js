importScripts("/sheetjs-0.20.3.js");

const normalize = (value) =>
  String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");

const aliases = {
  sr_no: ["SR Number", "Service Request No"],
  barcode: ["IMEI", "Barcode 1", "IMEI 1"],
  created_date: ["Creation Date"],
  serial_no: ["Serial No", "Serial Number", "SL No", "BarCode1", "Barcode"],
  sale_date: ["Sales Date"],
  distributor_code: ["Distributor Code", "Plaza Code"],
  distributor_name: ["Distributor Name", "Plaza Name"],
  grade_fault: ["Garde Fault"],
  new_imei: ["New Barcode", "Replacement IMEI"],
};

function mapColumns(row, fields) {
  const headers = (row ?? []).map((cell) => normalize(cell?.v));
  return fields.map(([key, label]) => {
    const candidates = [label, ...(aliases[key] ?? [])].map(normalize);
    return headers.findIndex((heading) => candidates.includes(heading));
  });
}

function cellText(cell, key, date1904) {
  if (!cell || cell.v == null || cell.t === "e") return null;
  if (typeof cell.v === "number") {
    if (key.endsWith("_date")) {
      const date = XLSX.SSF.parse_date_code(cell.v, { date1904 });
      if (date && date.y >= 1900) {
        const pad = (n) => String(n).padStart(2, "0");
        const day = `${date.y}-${pad(date.m)}-${pad(date.d)}`;
        return date.H || date.M || date.S
          ? `${day} ${pad(date.H)}:${pad(date.M)}:${pad(date.S)}`
          : day;
      }
    }
    if (
      [
        "sr_no",
        "barcode",
        "serial_no",
        "new_imei",
        "customer_mobile",
        "distributor_code",
      ].includes(key) &&
      /^\d+$/.test(cell.w ?? "")
    ) {
      return cell.w;
    }
  }
  const value = String(cell.v).trim();
  return value || null;
}

function findReplacementSheet(workbook, fields) {
  const productIdx = fields.findIndex(([key]) => key === "product");
  const modelIdx = fields.findIndex(([key]) => key === "model");
  const srIdx = fields.findIndex(([key]) => key === "sr_no");
  const barcodeIdx = fields.findIndex(([key]) => key === "barcode");
  const replTypeIdx = fields.findIndex(([key]) => key === "replacement_type");
  const actionDateIdx = fields.findIndex(([key]) => key === "action_date");
  const newImeiIdx = fields.findIndex(([key]) => key === "new_imei");

  for (const name of workbook.SheetNames) {
    const sheet = workbook.Sheets[name];
    if (!sheet?.["!ref"]) continue;
    const cells = sheet["!data"] ?? [];
    for (let row = 0; row < Math.min(80, cells.length); row++) {
      if (!cells[row]?.length) continue;
      const columns = mapColumns(cells[row], fields);
      const hasCore =
        columns[productIdx] >= 0 &&
        columns[modelIdx] >= 0 &&
        columns[srIdx] >= 0 &&
        columns[barcodeIdx] >= 0;
      const hasRepl =
        columns[replTypeIdx] >= 0 ||
        columns[actionDateIdx] >= 0 ||
        columns[newImeiIdx] >= 0;
      if (hasCore && hasRepl) {
        return { name, headerIndex: row, columns, cells };
      }
    }
  }

  throw new Error(
    "No worksheet includes Product, Model, SR No, Barcode, and a replacement field such as Replacement Type, Action Date, or New IMEI.",
  );
}

function readReleaseDates(bytes) {
  const workbook = XLSX.read(bytes, {
    dense: true,
    cellFormula: false,
    cellHTML: false,
    cellStyles: false,
    bookDeps: false,
    bookProps: false,
  });
  const names = [...workbook.SheetNames].sort(
    (a, b) =>
      Number(
        normalize(b) === "releaseddate" ||
          normalize(b) === "releasedate" ||
          normalize(b) === "releasedates",
      ) -
      Number(
        normalize(a) === "releaseddate" ||
          normalize(a) === "releasedate" ||
          normalize(a) === "releasedates",
      ),
  );
  const date1904 = !!workbook.Workbook?.WBProps?.date1904;
  const months = [
    "jan",
    "feb",
    "mar",
    "apr",
    "may",
    "jun",
    "jul",
    "aug",
    "sep",
    "oct",
    "nov",
    "dec",
  ];

  for (const name of names) {
    const cells = workbook.Sheets[name]?.["!data"] ?? [];
    const headerRow = cells.findIndex((row) => row?.some((cell) => normalize(cell?.v)));
    if (headerRow < 0) continue;
    const headers = (cells[headerRow] ?? []).map((cell) => normalize(cell?.v));
    const modelColumn = headers.indexOf("model");
    const dateColumn = headers.findIndex(
      (header) =>
        header === "releasedate" ||
        header === "releaseddate" ||
        header === "launchdate",
    );
    const productColumn = headers.findIndex(
      (header) =>
        header === "product" ||
        header === "productcategory" ||
        header === "category" ||
        header === "type",
    );
    const seriesColumn = headers.findIndex(
      (header) =>
        header === "series" ||
        header === "modelseries" ||
        header === "seriesname",
    );
    if (modelColumn < 0 || dateColumn < 0) continue;

    const rows = [];
    for (let index = headerRow + 1; index < cells.length; index++) {
      const model = String(cells[index]?.[modelColumn]?.v ?? "").trim();
      if (!model) continue;
      const cell = cells[index]?.[dateColumn];
      const value = String(cell?.v ?? "").trim();
      let releaseDate = null;
      if (value) {
        if (typeof cell.v === "number") {
          releaseDate = cellText(cell, "release_date", date1904)?.split(" ")[0] ?? null;
        } else {
          const named = value.match(/^(\d{1,2})[- ]([a-z]{3})[- ](\d{2}|\d{4})$/i);
          if (named) {
            const month = months.indexOf(named[2].toLowerCase()) + 1;
            const year = named[3].length === 2 ? Number(named[3]) + 2000 : Number(named[3]);
            releaseDate = `${year}-${String(month).padStart(2, "0")}-${named[1].padStart(2, "0")}`;
          } else {
            const dmy = value.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
            if (dmy) {
              releaseDate = `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
            } else {
              releaseDate = value.split(/[ T]/)[0];
            }
          }
        }
        const parsed = new Date(`${releaseDate}T00:00:00Z`);
        if (
          !releaseDate ||
          !/^\d{4}-\d{2}-\d{2}$/.test(releaseDate) ||
          releaseDate < "1900-01-01" ||
          !Number.isFinite(parsed.getTime()) ||
          parsed.toISOString().slice(0, 10) !== releaseDate
        ) {
          throw new Error(
            `Row ${index + 1} has an invalid release date. Use an Excel date or YYYY-MM-DD.`,
          );
        }
      }
      const product =
        productColumn >= 0 ? String(cells[index]?.[productColumn]?.v ?? "").trim() : "";
      const series =
        seriesColumn >= 0 ? String(cells[index]?.[seriesColumn]?.v ?? "").trim() : "";
      rows.push({
        model,
        releaseDate,
        product: product && product.toUpperCase() !== "N/A" ? product : null,
        series: series || null,
      });
    }
    if (!rows.length) {
      throw new Error("The release date sheet contains no model rows.");
    }
    return rows;
  }

  throw new Error(
    "No worksheet contains both Model and Release Date columns.",
  );
}

self.onmessage = async ({ data: { file, fields, kind } }) => {
  try {
    const bytes = await file.arrayBuffer();
    if (kind === "releaseDates") {
      const rows = readReleaseDates(bytes);
      self.postMessage({ rows });
      return;
    }

    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const hash = Array.from(new Uint8Array(digest), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");

    const isReplacement = kind === "replacement";
    const workbook = XLSX.read(bytes, {
      ...(isReplacement ? {} : { sheets: 0 }),
      dense: true,
      cellFormula: false,
    });

    const date1904 = !!workbook.Workbook?.WBProps?.date1904;
    const sales = kind === "sales";
    let cells;
    let headerIndex = 0;
    let columns;
    let sheetName = workbook.SheetNames[0] ?? "Sheet1";

    if (isReplacement) {
      const found = findReplacementSheet(workbook, fields);
      sheetName = found.name;
      headerIndex = found.headerIndex;
      columns = found.columns;
      cells = found.cells;
    } else {
      const sheet = workbook.Sheets[sheetName];
      if (!sheet?.["!ref"]) throw new Error("The first worksheet is empty.");
      cells = sheet["!data"] ?? [];
      headerIndex = sales
        ? cells.findIndex((row) => row?.some((cell) => normalize(cell?.v)))
        : 0;
      if (headerIndex < 0) throw new Error("The first worksheet is empty.");
      columns = mapColumns(cells[headerIndex], fields);
      const mapped = new Set(
        fields.filter((_, index) => columns[index] >= 0).map(([key]) => key),
      );
      if (
        sales &&
        !["product", "model", "serial_no", "sale_date"].every((key) =>
          mapped.has(key),
        )
      ) {
        throw new Error(
          "The first worksheet must include Product, Model, SL No, and Sale Date.",
        );
      }
      if (
        (!kind || kind === "repair") &&
        (!mapped.has("product") ||
          !mapped.has("model") ||
          !(mapped.has("sr_no") || mapped.has("barcode")))
      ) {
        throw new Error(
          "Row 1 of the first worksheet must include Product, Model, and either SR No or Barcode.",
        );
      }
    }

    const productColumn = fields.findIndex(([key]) => key === "product");
    const rows = [];
    let excluded = 0;

    for (let index = headerIndex + 1; index < cells.length; index++) {
      const row = cells[index];
      if (!row) continue;
      if (
        sales &&
        String(row[columns[productColumn]]?.v ?? "")
          .trim()
          .toUpperCase() === "N/A"
      ) {
        excluded += 1;
        continue;
      }
      const values = columns.map((col, i) =>
        col < 0 ? null : cellText(row[col], fields[i][0], date1904),
      );
      if (values.some((value) => value !== null)) {
        rows.push([index + 1, ...values]);
      }
    }

    if (!rows.length && !excluded) {
      throw new Error(
        `The worksheet has headers but no ${kind ?? "repair"} rows.`,
      );
    }

    self.postMessage({ hash, rows, excluded, sheet: sheetName });
  } catch (error) {
    self.postMessage({
      error:
        error instanceof Error
          ? error.message
          : "Could not read this Excel file.",
    });
  }
};
