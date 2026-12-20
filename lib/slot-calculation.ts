import { importedCalendarDate } from "./repair-created-date";
import { isIsoCalendarDate } from "./release-dates";

type CalendarTime = { year: number; month: number; day: number; seconds: number };

const timeSuffix =
  /[ T]([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d(?:\.\d+)?))?(?:\s?(AM|PM|Z|[+-]\d{2}:?\d{2}))?$/i;

function parseDate(value: string | null | undefined): CalendarTime | null {
  const text = value?.trim();
  if (!text) return null;
  const time = text.match(timeSuffix);
  const dateText = time ? text.slice(0, time.index).trim() : text;
  const date = importedCalendarDate(dateText);
  if (!date || !isIsoCalendarDate(date)) return null;
  const [year, month, day] = date.split("-").map(Number);
  if (!time) return { year, month, day, seconds: 0 };
  let hours = Number(time[1]);
  const period = time[4]?.toUpperCase();
  if (period === "AM" || period === "PM") {
    if (hours < 1 || hours > 12) return null;
    hours = (hours % 12) + (period === "PM" ? 12 : 0);
  }
  return {
    year,
    month,
    day,
    seconds: hours * 3600 + Number(time[2]) * 60 + Number(time[3] ?? 0),
  };
}

function compareDates(a: CalendarTime, b: CalendarTime): number {
  return a.year - b.year || a.month - b.month || a.day - b.day || a.seconds - b.seconds;
}

function monthsCeil(start: CalendarTime, end: CalendarTime): number {
  if (compareDates(end, start) < 0) return 1;
  const months = (end.year - start.year) * 12 + end.month - start.month;
  const anniversary = Math.min(
    start.day,
    new Date(Date.UTC(end.year, end.month, 0)).getUTCDate(),
  );
  const pastAnniversary =
    end.day > anniversary || (end.day === anniversary && end.seconds > start.seconds);
  return Math.max(1, months + Number(pastAnniversary));
}

export function calculateSlots(
  releaseDate: string | null | undefined,
  saleDate: string | null | undefined,
  createdDate: string | null | undefined,
) {
  const release = parseDate(releaseDate);
  const sale = parseDate(saleDate);
  const created = parseDate(createdDate);
  return {
    sales_slot: release && sale ? `${monthsCeil(release, sale)}m` : null,
    repair_slot: release && created ? `${monthsCeil(release, created)}m Repair` : null,
    age_slot:
      sale && created && compareDates(created, sale) >= 0
        ? `${monthsCeil(sale, created)}m`
        : null,
  };
}

export function parseSlotMonth(slot: string | null | undefined): number | null {
  if (!slot) return null;
  const match = slot.trim().match(/^(\d+)m\b/i);
  if (!match) return null;
  const month = Number(match[1]);
  return Number.isInteger(month) && month >= 1 && month <= 120 ? month : null;
}
