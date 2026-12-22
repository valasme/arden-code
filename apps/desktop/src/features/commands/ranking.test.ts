import { byRank, rank } from "./ranking";

/** Commands as the palette names them, in its order. */
const labels = [
  "New session",
  "Open folder…",
  "New linked session",
  "Copy to linked session",
  "Stop the reply",
  "Rename session",
  "Archive session",
  "Unarchive session",
  "Focus the message box",
  "Command palette",
  "Archived sessions",
  "Settings",
  "Keyboard shortcuts",
  "Toggle sidebar",
  "Toggle inspector",
  "Toggle status bar",
  "Zoom in",
  "Reset zoom",
];

const found = (query: string) => byRank(labels, query, (label) => label);

describe("The command palette's order (#404)", () => {
  // What the palette found and in which order while cmdk ranked its commands.
  it.each([
    ["zoom", ["Zoom in", "Reset zoom"]],
    ["set", ["Settings", "Reset zoom", "Toggle inspector"]],
    ["arch", ["Archive session", "Archived sessions", "Unarchive session"]],
    ["new ses", ["New session", "New linked session"]],
    ["to s", ["Copy to linked session", "Toggle sidebar", "Toggle status bar", "Toggle inspector"]],
    ["bar", ["Toggle status bar", "Toggle sidebar", "Keyboard shortcuts"]],
    ["stop reply", ["Stop the reply"]],
    ["open-folder", ["Open folder…"]],
    ["SETTINGS", ["Settings"]],
    ["side", ["Toggle sidebar"]],
    ["zzzzzz", []],
  ])("finds %s as it did before", (query, expected) => {
    expect(found(query)).toEqual(expected);
  });

  it.each([
    ["two letters swapped", "tsop", "Stop the reply"],
    ["a letter typed twice", "settinngs", "Settings"],
    ["a letter left out", "sttings", "Settings"],
  ])("finds a command with %s", (_, query, expected) => {
    expect(found(query)[0]).toBe(expected);
  });

  it("keeps the order things are in when they match equally well, or when nothing is typed", () => {
    expect(found("session").slice(0, 3)).toEqual([
      "New session",
      "New linked session",
      "Copy to linked session",
    ]);
    expect(found("")).toEqual(labels);
    expect(found("  ")).toEqual(labels);
  });

  it("gives nothing to what does not match", () => {
    expect(rank("Settings", "xyz")).toBe(0);
  });
});
