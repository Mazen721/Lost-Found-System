/**
 * Explicit Africa/Cairo timezone helpers.
 *
 * Dashboard/report day and month boundaries, and future-date validation, must
 * use the university's local calendar (Africa/Cairo), not the server's host
 * timezone. Intl-based offset calculation keeps DST transitions accurate
 * without adding a timezone library.
 */

export const CAIRO_TIMEZONE = 'Africa/Cairo';

interface CairoParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const cairoFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: CAIRO_TIMEZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

function cairoParts(date: Date): CairoParts {
  const parts = cairoFormatter.formatToParts(date);
  const read = (type: Intl.DateTimeFormatPartTypes): number => {
    const part = parts.find((entry) => entry.type === type);
    return Number(part?.value ?? 0);
  };

  return {
    year: read('year'),
    month: read('month'),
    day: read('day'),
    hour: read('hour'),
    minute: read('minute'),
    second: read('second'),
  };
}

/** Zone offset in ms (local wall time minus UTC) at the given instant. */
function cairoOffsetMs(date: Date): number {
  const parts = cairoParts(date);
  const asUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  const truncatedUtc = Math.floor(date.getTime() / 1000) * 1000;
  return asUtc - truncatedUtc;
}

/** Converts a Cairo wall-clock date/time to the corresponding UTC instant. */
function cairoWallTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
  millisecond = 0,
): Date {
  const wallUtc = Date.UTC(year, month - 1, day, hour, minute, second, millisecond);
  let instant = wallUtc - cairoOffsetMs(new Date(wallUtc));
  const adjustedOffset = cairoOffsetMs(new Date(instant));
  const refined = wallUtc - adjustedOffset;
  if (refined !== instant) {
    instant = refined;
  }
  return new Date(instant);
}

export function startOfCairoDay(date: Date): Date {
  const parts = cairoParts(date);
  return cairoWallTimeToUtc(parts.year, parts.month, parts.day, 0, 0, 0, 0);
}

export function addCairoDays(date: Date, days: number): Date {
  const parts = cairoParts(date);
  const shifted = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
  return cairoWallTimeToUtc(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth() + 1,
    shifted.getUTCDate(),
    0,
    0,
    0,
    0,
  );
}

export function startOfNextCairoDay(date: Date): Date {
  return addCairoDays(startOfCairoDay(date), 1);
}

export function startOfCairoMonth(date: Date): Date {
  const parts = cairoParts(date);
  return cairoWallTimeToUtc(parts.year, parts.month, 1, 0, 0, 0, 0);
}

export function addCairoMonths(date: Date, months: number): Date {
  const parts = cairoParts(date);
  const totalMonths = parts.year * 12 + (parts.month - 1) + months;
  const year = Math.floor(totalMonths / 12);
  const month = ((totalMonths % 12) + 12) % 12 + 1;
  return cairoWallTimeToUtc(year, month, 1, 0, 0, 0, 0);
}

export function formatCairoDate(date: Date, format: 'yyyy-MM-dd' | 'yyyy-MM'): string {
  const parts = cairoParts(date);
  const pad = (value: number): string => String(value).padStart(2, '0');
  if (format === 'yyyy-MM') {
    return `${parts.year}-${pad(parts.month)}`;
  }
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`;
}

/** Exclusive upper bound of "today" in Cairo (tomorrow's midnight). */
export function endOfCairoToday(now: Date = new Date()): Date {
  return startOfNextCairoDay(now);
}
