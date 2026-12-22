import type { RegionalFormat, SystemPreferences } from "@/ipc/bindings";

const fallbackLocale = "en-US";

/** The language tags dates and numbers are written in, which a system can set apart. */
export interface RegionalLocales {
  /** Dates, times, relative times and durations. */
  dates: string;
  /** Numbers and token counts. */
  numbers: string;
}

/** `tag` as `Intl` writes it, or English (US) when `Intl` refuses it. */
function usableTag(tag: string): string {
  try {
    return Intl.getCanonicalLocales(tag)[0] ?? fallbackLocale;
  } catch {
    return fallbackLocale;
  }
}

/**
 * The language tags that dates and numbers are written in. By default they are the system's regional
 * formats, which Rust reads: the web engine would otherwise use the language of the interface, and
 * English text would come with English dates for a Greek user. Linux can set numbers apart from
 * dates; Windows has one regional format for both. Rust only filters what the system names, so each
 * tag is checked here too.
 */
export function regionalLocales(
  format: RegionalFormat,
  system: Pick<SystemPreferences, "locale" | "numberLocale">,
): RegionalLocales {
  if (format === "english") return { dates: fallbackLocale, numbers: fallbackLocale };
  return { dates: usableTag(system.locale), numbers: usableTag(system.numberLocale) };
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

/** The formatters of each pair of locales, made once and shared by every row that writes in them (F-220). */
const madeFor = new Map<string, ReturnType<typeof makeFormatters>>();

/**
 * Writes dates and times the way `dateLocale` does, and numbers the way `numberLocale` does, which
 * is the same one unless the system sets numbers apart.
 */
export function createFormatters(dateLocale: string, numberLocale: string = dateLocale) {
  const key = `${dateLocale} ${numberLocale}`;
  let formatters = madeFor.get(key);
  if (formatters === undefined) {
    formatters = makeFormatters(dateLocale, numberLocale);
    madeFor.set(key, formatters);
  }
  return formatters;
}

function makeFormatters(locale: string, numberLocale: string) {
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
  const sameDay = (value: Date, now: Date, timeZone?: string) => {
    const dayOf = dateFormat(dateOptions, timeZone);
    return dayOf.format(value) === dayOf.format(now);
  };
  /** The day and month, with the year when it is not this one, such as Sep 23. */
  const shortDay = (value: Date, now: Date, timeZone?: string) => {
    const yearOf = dateFormat({ year: "numeric" }, timeZone);
    const thisYear = yearOf.format(value) === yearOf.format(now);
    return dateFormat(
      { month: "short", day: "numeric", ...(thisYear ? {} : { year: "numeric" }) },
      timeZone,
    ).format(value);
  };
  const number = new Intl.NumberFormat(numberLocale);
  const compact = new Intl.NumberFormat(numberLocale, {
    notation: "compact",
    maximumFractionDigits: 1,
  });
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
      const today = sameDay(value, now, timeZone);
      return dateFormat(
        { ...(today ? {} : { weekday: "short" }), hour: "numeric", minute: "2-digit" },
        timeZone,
      ).format(value);
    },
    /** When a message was sent, short (#409): the time when it was today, else the day. */
    messageTime: (value: Date, now: Date = new Date(), timeZone?: string) =>
      sameDay(value, now, timeZone)
        ? dateFormat({ hour: "numeric", minute: "2-digit" }, timeZone).format(value)
        : shortDay(value, now, timeZone),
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
      return shortDay(value, now, timeZone);
    },
  };
}

export type Formatters = ReturnType<typeof makeFormatters>;
