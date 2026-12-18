import { matchesSearch } from "./search";

const zoom = {
  label: "Zoom",
  description: "Makes everything larger or smaller, from 80 to 200 percent.",
};
const theme = { label: "Theme", description: "Light or dark, or the same as the system." };

describe("matchesSearch", () => {
  it("finds a setting by a part of its name, in any case", () => {
    expect(matchesSearch(zoom, "zo")).toBe(true);
    expect(matchesSearch(zoom, "ZOOM")).toBe(true);
    expect(matchesSearch(theme, "zoom")).toBe(false);
  });

  it("finds a setting by a word in its description", () => {
    expect(matchesSearch(theme, "system")).toBe(true);
    expect(matchesSearch(zoom, "larger")).toBe(true);
  });

  it("needs every word, wherever each one is", () => {
    expect(matchesSearch(theme, "dark system")).toBe(true);
    expect(matchesSearch(theme, "dark zoom")).toBe(false);
    expect(matchesSearch(theme, "  theme   light ")).toBe(true);
  });

  it("ignores accents, so a word is found however it is typed", () => {
    expect(matchesSearch({ label: "Café", description: "" }, "cafe")).toBe(true);
    expect(matchesSearch({ label: "Cafe", description: "" }, "café")).toBe(true);
  });

  it("keeps punctuation that is typed on its own, such as a caret (#320, F-248)", () => {
    expect(matchesSearch({ label: "Versions", description: "^1.2.0" }, "^1.2")).toBe(true);
    expect(matchesSearch({ label: "Versions", description: "1.2.0" }, "^1.2")).toBe(false);
    expect(matchesSearch({ label: "Run `make`", description: "" }, "`make`")).toBe(true);
  });

  it("matches letters that only differ in case however they are spelled in that case (#320, F-248)", () => {
    // ß is SS in capitals, and a Greek sigma is ς at the end of a word and σ elsewhere.
    expect(matchesSearch({ label: "Straße", description: "" }, "STRASSE")).toBe(true);
    expect(matchesSearch({ label: "STRASSE", description: "" }, "straße")).toBe(true);
    expect(matchesSearch({ label: "ΟΔΟΣ", description: "" }, "οδος")).toBe(true);
    expect(matchesSearch({ label: "οδος", description: "" }, "ΟΔΟΣ")).toBe(true);
  });

  it("matches everything when nothing has been typed", () => {
    expect(matchesSearch(theme, "")).toBe(true);
    expect(matchesSearch(theme, "   ")).toBe(true);
  });
});
