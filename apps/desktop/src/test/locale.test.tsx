import { describe, expect, it } from "vitest";

import { fallbackSystemPreferences } from "@/features/settings/systemPreferences";

describe("The browser that runs the component tests", () => {
  // Without a Rust to ask, the app writes dates and numbers in the browser's language, which on a
  // developer's machine is that machine's own. Tests expect 26K and 96,120, not 26 χιλ. and 96.120.
  it("is set to English (US), whatever the machine's own regional format is", () => {
    expect(navigator.language).toBe("en-US");
    expect(fallbackSystemPreferences().locale).toBe("en-US");
    expect(new Intl.NumberFormat().format(96120)).toBe("96,120");
  });
});
