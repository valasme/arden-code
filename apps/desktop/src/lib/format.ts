import type { RegionalFormat } from "@/ipc/bindings";

const fallbackLocale = "en-US";

/**
 * The language tag that dates, numbers and relative times are written in. By default it is the
 * regional format chosen in Windows, which Rust reads: the web engine would otherwise use the
 * language of the interface, and English text would come with English dates for a Greek user.
 */
export function regionalLocale(format: RegionalFormat, windowsLocale: string): string {
  if (format === "english") return fallbackLocale;
  try {
    return Intl.getCanonicalLocales(windowsLocale)[0] ?? fallbackLocale;
  } catch {
    return fallbackLocale;
  }
}

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

/** The relative time unit that fits a distance, and how many of it. Whole units, towards zero. */
function unitFor(milliseconds: number): { value: number; unit: Intl.RelativeTimeFormatUnit } {
  const distance = Math.abs(milliseconds);
  // Under a whole minute is now: 59 seconds ago is not yet "1 minute ago" (F-247).
  if (distance < minute) return { value: 0, unit: "second" };
  if (distance < hour) return { value: Math.trunc(milliseconds / minute), unit: "minute" };
  if (distance < day) return { value: Math.trunc(milliseconds / hour), unit: "hour" };
  if (distance < 30 * day) return { value: Math.trunc(milliseconds / day), unit: "day" };
  if (distance < 365 * day) return { value: Math.trunc(milliseconds / (30 * day)), unit: "month" };
  return { value: Math.trunc(milliseconds / (365 * day)), unit: "year" };
}

/** The formatters of each locale, made once and shared by every row that writes in it (F-220). */
const madeFor = new Map<string, ReturnType<typeof makeFormatters>>();

/** Writes dates, numbers and relative times the way one locale does. */
export function createFormatters(locale: string) {
  let formatters = madeFor.get(locale);
  if (formatters === undefined) {
    formatters = makeFormatters(locale);
    madeFor.set(locale, formatters);
  }
  return formatters;
}

function makeFormatters(locale: string) {
  const dateOptions: Intl.DateTimeFormatOptions = {
    year: "numeric",
    month: "numeric",
    day: "numeric",
  };
  // A date format is made once for its options and time zone, and kept for the next date (F-364).
  const dateFormats = new Map<string, Intl.DateTimeFormat>();
  const dateFormat = (options: Intl.DateTimeFormatOptions, timeZone?: string) => {
    const zoned = timeZone ? { ...options, timeZone } : options;
    const key = JSON.stringify(zoned);
    let format = dateFormats.get(key);
    if (format === undefined) {
      format = new Intl.DateTimeFormat(locale, zoned);
      dateFormats.set(key, format);
    }
    return format;
  };
  const number = new Intl.NumberFormat(locale);
  const compact = new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 });
  const narrow = (unit: "second" | "minute" | "hour") =>
    new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "narrow" });
  const seconds = narrow("second");
  const minutes = narrow("minute");
  const hours = narrow("hour");
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const shortRelative = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" });

  return {
    /** A date such as 30/9/2026. `timeZone` is for tests; people see their own. */
    date: (value: Date, timeZone?: string) => dateFormat(dateOptions, timeZone).format(value),
    /** A date and a time, such as 30/9/2026, 14:05. */
    dateTime: (value: Date, timeZone?: string) =>
      dateFormat({ ...dateOptions, hour: "numeric", minute: "2-digit" }, timeZone).format(value),
    number: (value: number) => number.format(value),
    /** A count of tokens, short, such as 26K or 1M (ADR 0044). */
    tokens: (value: number) => compact.format(value),
    /**
     * When a usage limit resets (ADR 0043): the time when it is today, such as 15:10, else the
     * weekday and the time, such as Tue 09:00.
     */
    resetTime: (value: Date, now: Date = new Date(), timeZone?: string) => {
      const dayOf = dateFormat(dateOptions, timeZone);
      const today = dayOf.format(value) === dayOf.format(now);
      return dateFormat(
        { ...(today ? {} : { weekday: "short" }), hour: "numeric", minute: "2-digit" },
        timeZone,
      ).format(value);
    },
    /**
     * How long something has run, short, in its largest whole unit: "45s", "3m", "2h" (ADR 0077).
     */
    runTime: (milliseconds: number) => {
      const elapsed = Math.max(0, milliseconds);
      if (elapsed < minute) return seconds.format(Math.trunc(elapsed / 1000));
      if (elapsed < hour) return minutes.format(Math.trunc(elapsed / minute));
      return hours.format(Math.trunc(elapsed / hour));
    },
    /** How long ago (or how far ahead) `value` is from `now`: "5 minutes ago". */
    relativeTime: (value: Date, now: Date = new Date()) => {
      const { value: amount, unit } = unitFor(value.getTime() - now.getTime());
      return relative.format(amount, unit);
    },
    /**
     * When a session was last used, short (#239): "5 min. ago" or "yesterday" for a week, then the
     * day and month, with the year when it is not this one.
     */
    lastUsed: (value: Date, now: Date = new Date(), timeZone?: string) => {
      const distance = value.getTime() - now.getTime();
      if (Math.abs(distance) < 7 * day) {
        const { value: amount, unit } = unitFor(distance);
        return shortRelative.format(amount, unit);
      }
      const yearOf = dateFormat({ year: "numeric" }, timeZone);
      const thisYear = yearOf.format(value) === yearOf.format(now);
      return dateFormat(
        { month: "short", day: "numeric", ...(thisYear ? {} : { year: "numeric" }) },
        timeZone,
      ).format(value);
    },
  };
}

export type Formatters = ReturnType<typeof makeFormatters>;
