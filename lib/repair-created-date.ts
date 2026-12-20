export type RepairCreatedDate = {
  effective: string | null;
  source: "created_date" | "qc_end_date" | "missing";
  isoDate: string | null;
};

const pad = (part: string) => part.padStart(2, "0");

const monthNames = [
  "january", "february", "march", "april", "may", "june",
  "july", "august", "september", "october", "november", "december",
];

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() + 1 === month &&
    d.getUTCDate() === day
  );
}

export function importedCalendarDate(value: string | null | undefined): string | null {
  const raw = value?.trim();
  if (!raw) return null;
  const datePart = raw.split(/[ T]/)[0]?.trim() ?? "";

  const iso = datePart.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/);
  if (iso) {
    const y = Number(iso[1]);
    const m = Number(iso[2]);
    const d = Number(iso[3]);
    if (isValidCalendarDate(y, m, d)) {
      return `${iso[1]}-${pad(iso[2])}-${pad(iso[3])}`;
    }
    return null;
  }

  // Day-first numeric dates (DD/MM/YYYY or DD-MM-YYYY), falling back to MM/DD/YYYY if middle > 12.
  const dmy = datePart.match(/^(\d{1,2})([/-])(\d{1,2})\2(\d{4})$/);
  if (dmy) {
    const first = Number(dmy[1]);
    const second = Number(dmy[3]);
    const year = Number(dmy[4]);
    if (second <= 12 && isValidCalendarDate(year, second, first)) {
      return `${dmy[4]}-${pad(dmy[3])}-${pad(dmy[1])}`;
    }
    if (first <= 12 && isValidCalendarDate(year, first, second)) {
      return `${dmy[4]}-${pad(dmy[1])}-${pad(dmy[3])}`;
    }
    return null;
  }

  const named = raw.match(/^(\d{1,2})[- ]([a-z]{3,9})[- ](\d{2}|\d{4})\b/i);
  if (named) {
    const monthIndex = monthNames.findIndex(
      (name) => name === named[2].toLowerCase() || name.slice(0, 3) === named[2].toLowerCase(),
    );
    if (monthIndex >= 0) {
      const year = named[3].length === 2 ? Number(named[3]) + 2000 : Number(named[3]);
      const day = Number(named[1]);
      if (isValidCalendarDate(year, monthIndex + 1, day)) {
        return `${year}-${pad(String(monthIndex + 1))}-${pad(String(day))}`;
      }
    }
  }

  const namedFirst = raw.match(/^([a-z]{3,9})[- ](\d{1,2}),?[- ](\d{4})\b/i);
  if (namedFirst) {
    const monthIndex = monthNames.findIndex(
      (name) =>
        name === namedFirst[1].toLowerCase() ||
        name.slice(0, 3) === namedFirst[1].toLowerCase(),
    );
    if (monthIndex >= 0) {
      const year = Number(namedFirst[3]);
      const day = Number(namedFirst[2]);
      if (isValidCalendarDate(year, monthIndex + 1, day)) {
        return `${year}-${pad(String(monthIndex + 1))}-${pad(String(day))}`;
      }
    }
  }

  return null;
}

export function resolveRepairCreatedDate(
  createdDate: string | null | undefined,
  qcEndDate?: string | null | undefined,
): RepairCreatedDate {
  const createdIso = importedCalendarDate(createdDate);
  if (createdIso) {
    return {
      effective: createdDate?.trim() || createdIso,
      source: "created_date",
      isoDate: createdIso,
    };
  }
  const qcIso = importedCalendarDate(qcEndDate);
  if (qcIso) {
    return {
      effective: qcEndDate?.trim() || qcIso,
      source: "qc_end_date",
      isoDate: qcIso,
    };
  }
  return {
    effective: null,
    source: "missing",
    isoDate: null,
  };
}
