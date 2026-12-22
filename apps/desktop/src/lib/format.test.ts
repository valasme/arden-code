import { createFormatters, regionalLocales } from "./format";

// A fixed moment, so what is written does not depend on when the test runs.
const day = new Date(Date.UTC(2026, 8, 30, 14, 5, 9));
const now = new Date(Date.UTC(2026, 8, 30, 14, 10, 9));

/** What the system says about its regional formats. */
const system = (locale: string, numberLocale = locale) => ({ locale, numberLocale });

describe("regionalLocales", () => {
  it("are the system's regional formats when the setting follows the system", () => {
    expect(regionalLocales("system", system("el-GR"))).toEqual({
      dates: "el-GR",
      numbers: "el-GR",
    });
    expect(regionalLocales("system", system("en-GB"))).toEqual({
      dates: "en-GB",
      numbers: "en-GB",
    });
  });

  it("keep dates and numbers apart when the system writes them differently (#343, F-267)", () => {
    expect(regionalLocales("system", system("el-GR", "de-DE"))).toEqual({
      dates: "el-GR",
      numbers: "de-DE",
    });
  });

  it("are English (US) when the setting says so, whatever the system uses", () => {
    expect(regionalLocales("english", system("el-GR", "de-DE"))).toEqual({
      dates: "en-US",
      numbers: "en-US",
    });
  });

  it("fall back to English (US) for a tag that does not exist", () => {
    expect(regionalLocales("system", system("not a locale")).dates).toBe("en-US");
    expect(regionalLocales("system", system("")).dates).toBe("en-US");
    expect(regionalLocales("system", system("el-GR", "")).numbers).toBe("en-US");
  });

  it("fall back to English (US) for a tag Rust lets through but Intl refuses (#343, F-328)", () => {
    expect(regionalLocales("system", system("en-a", "de-x")).dates).toBe("en-US");
    expect(regionalLocales("system", system("en-a", "de-x")).numbers).toBe("en-US");
  });
});

describe("dates", () => {
  it("are written the way the regional format writes them, not the way the interface language does", () => {
    expect(createFormatters("en-US").date(day, "UTC")).toBe("9/30/2026");
    expect(createFormatters("en-GB").date(day, "UTC")).toBe("30/09/2026");
    expect(createFormatters("el-GR").date(day, "UTC")).toBe("30/9/2026");
    expect(createFormatters("de-DE").date(day, "UTC")).toBe("30.9.2026");
    expect(createFormatters("ja-JP").date(day, "UTC")).toBe("2026/9/30");
  });

  it("can include the time", () => {
    expect(createFormatters("en-US").dateTime(day, "UTC")).toBe("9/30/2026, 2:05 PM");
    expect(createFormatters("de-DE").dateTime(day, "UTC")).toBe("30.9.2026, 14:05");
  });
});

describe("numbers", () => {
  it("use the regional grouping and decimal marks", () => {
    expect(createFormatters("en-US").number(1234567.891)).toBe("1,234,567.891");
    expect(createFormatters("de-DE").number(1234567.891)).toBe("1.234.567,891");
    expect(createFormatters("fr-FR").number(1234567.891)).toBe("1 234 567,891");
    expect(createFormatters("en-IN").number(1234567.891)).toBe("12,34,567.891");
  });
});

describe("token counts", () => {
  it("are short, as a context window's figures are read at a glance", () => {
    const { tokens } = createFormatters("en-US");
    expect([tokens(950), tokens(26_000), tokens(17_117), tokens(1_000_000)]).toEqual([
      "950",
      "26K",
      "17.1K",
      "1M",
    ]);
  });
});

describe("relative times", () => {
  it("say how long ago, in the regional language", () => {
    const fiveMinutesAgo = new Date(now.getTime() - 5 * 60_000);

    expect(createFormatters("en-US").relativeTime(fiveMinutesAgo, now)).toBe("5 minutes ago");
    expect(createFormatters("de-DE").relativeTime(fiveMinutesAgo, now)).toBe("vor 5 Minuten");
    expect(createFormatters("el-GR").relativeTime(fiveMinutesAgo, now)).toBe("πριν από 5 λεπτά");
  });

  it("choose the unit that fits", () => {
    const formatters = createFormatters("en-US");
    const ago = (ms: number) => formatters.relativeTime(new Date(now.getTime() - ms), now);

    expect(ago(10_000)).toBe("now");
    expect(ago(60_000)).toBe("1 minute ago");
    expect(ago(3 * 3_600_000)).toBe("3 hours ago");
    expect(ago(86_400_000)).toBe("yesterday");
    expect(ago(3 * 86_400_000)).toBe("3 days ago");
    expect(ago(45 * 86_400_000)).toBe("last month");
    expect(ago(800 * 86_400_000)).toBe("2 years ago");
  });

  it("also work for the future", () => {
    const later = new Date(now.getTime() + 2 * 3_600_000);

    expect(createFormatters("en-US").relativeTime(later, now)).toBe("in 2 hours");
  });
});

describe("when a session was last used (#239)", () => {
  it("is short and relative for a week, then a date", () => {
    const formatters = createFormatters("en-US");
    const ago = (ms: number) => formatters.lastUsed(new Date(now.getTime() - ms), now, "UTC");

    expect(ago(10_000)).toBe("now");
    expect(ago(5 * 60_000)).toBe("5 min. ago");
    expect(ago(3 * 3_600_000)).toBe("3 hr. ago");
    expect(ago(86_400_000)).toBe("yesterday");
    expect(ago(4 * 86_400_000)).toBe("4 days ago");
    expect(ago(6 * 86_400_000)).toBe("6 days ago");
    expect(ago(7 * 86_400_000)).toBe("Sep 23");
    expect(ago(400 * 86_400_000)).toBe("Aug 26, 2025");
  });

  it("follows the regional format", () => {
    const formatters = createFormatters("de-DE");
    const ago = (ms: number) => formatters.lastUsed(new Date(now.getTime() - ms), now, "UTC");

    expect(ago(5 * 60_000)).toBe("vor 5 Min.");
    expect(ago(9 * 86_400_000)).toBe("21. Sept.");
  });
});

/** A message's time in English (US), `now`. */
const sent = (...at: Parameters<typeof Date.UTC>) =>
  createFormatters("en-US").messageTime(new Date(Date.UTC(...at)), now, "UTC");

describe("when a message was sent (#409)", () => {
  it("is the time today, the day before that, and the year once it is another one", () => {
    expect(sent(2026, 8, 30, 9, 5)).toBe("9:05 AM");
    expect(sent(2026, 8, 29, 23, 59)).toBe("Sep 29");
    expect(sent(2025, 11, 31, 12, 0)).toBe("Dec 31, 2025");
  });

  it("follows the regional format", () => {
    const formatters = createFormatters("de-DE");

    expect(formatters.messageTime(new Date(Date.UTC(2026, 8, 30, 14, 5)), now, "UTC")).toBe(
      "14:05",
    );
    expect(formatters.messageTime(new Date(Date.UTC(2026, 8, 29, 9, 5)), now, "UTC")).toBe(
      "29. Sept.",
    );
  });
});

describe("reset times", () => {
  it("are a time when they fall today, and a weekday and a time when they fall later", () => {
    const formatters = createFormatters("en-US");
    const today = new Date(Date.UTC(2026, 8, 30, 15, 10));
    const tuesday = new Date(Date.UTC(2026, 9, 6, 9, 0));

    expect(formatters.resetTime(today, now, "UTC")).toBe("3:10 PM");
    expect(formatters.resetTime(tuesday, now, "UTC")).toBe("Tue 9:00 AM");
  });

  it("follow the regional format", () => {
    const formatters = createFormatters("de-DE");
    const tuesday = new Date(Date.UTC(2026, 9, 6, 9, 0));

    expect(formatters.resetTime(new Date(Date.UTC(2026, 8, 30, 15, 10)), now, "UTC")).toBe("15:10");
    expect(formatters.resetTime(tuesday, now, "UTC")).toBe("Di., 09:00");
  });
});

const secondsAgo = (seconds: number) =>
  createFormatters("en-US").relativeTime(new Date(now.getTime() - seconds * 1000), now);
const secondsAhead = (seconds: number) =>
  createFormatters("en-US").relativeTime(new Date(now.getTime() + seconds * 1000), now);

describe("the edge of a minute (F-247)", () => {
  it.each([44, 45, 59])("calls %i seconds now, as a minute has not passed", (seconds) => {
    expect(secondsAgo(seconds)).toBe("now");
    expect(secondsAhead(seconds)).toBe("now");
  });

  it("calls 60 seconds a minute", () => {
    expect(secondsAgo(60)).toBe("1 minute ago");
    expect(secondsAhead(60)).toBe("in 1 minute");
  });
});

describe("formatters for a date format and a number format apart (#343, F-267)", () => {
  it("write dates and times in the one, and numbers and token counts in the other", () => {
    const formatters = createFormatters("el-GR", "de-DE");

    expect(formatters.date(day, "UTC")).toBe("30/9/2026");
    expect(formatters.number(1234567.891)).toBe("1.234.567,891");
    expect(formatters.tokens(26_000)).toBe(createFormatters("de-DE").tokens(26_000));
    expect(formatters.relativeTime(day, now)).toBe(
      createFormatters("el-GR").relativeTime(day, now),
    );
  });

  it("are made once for each pair", () => {
    expect(createFormatters("el-GR", "de-DE")).toBe(createFormatters("el-GR", "de-DE"));
    expect(createFormatters("el-GR", "de-DE")).not.toBe(createFormatters("el-GR"));
    expect(createFormatters("el-GR")).toBe(createFormatters("el-GR", "el-GR"));
  });
});

describe("formatters, made once (F-220, F-364)", () => {
  it("are the same for a locale, however many rows ask for them", () => {
    expect(createFormatters("el-GR")).toBe(createFormatters("el-GR"));
    expect(createFormatters("el-GR")).not.toBe(createFormatters("en-GB"));
  });

  it("make each date format once, and keep it for the next date", () => {
    const formatters = createFormatters("fr-FR");
    formatters.date(day, "UTC");
    formatters.dateTime(day, "UTC");
    formatters.lastUsed(new Date(Date.UTC(2025, 0, 2)), now, "UTC");
    const made = vi.spyOn(Intl, "DateTimeFormat");

    for (let row = 0; row < 50; row += 1) {
      formatters.date(day, "UTC");
      formatters.dateTime(day, "UTC");
      formatters.lastUsed(new Date(Date.UTC(2025, 0, 2)), now, "UTC");
    }

    expect(made).not.toHaveBeenCalled();
    expect(formatters.date(day, "UTC")).toBe("30/09/2026");
  });
});
