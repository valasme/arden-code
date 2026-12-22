import { answering, closing, opening, travelling } from "./motion";

import "@/styles/global.css";

/** A token as the page reads it. */
const token = (name: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();

describe("The paces", () => {
  it.each([
    ["an answer", "answer", 100],
    ["opening", "open", 160],
    ["closing", "close", 120],
    ["travelling", "travel", 240],
  ])("%s is a token", (_, pace, milliseconds) => {
    expect(token(`--motion-${pace}-duration`)).toBe(`${milliseconds}ms`);
  });

  it.each([
    ["an answer", "answer", answering],
    ["opening", "open", opening],
    ["closing", "close", closing],
    ["travelling", "travel", travelling],
  ])(
    "%s is the same for what Motion moves as for what CSS moves",
    (_, pace, { duration, ease }) => {
      expect(`${duration * 1000}ms`).toBe(token(`--motion-${pace}-duration`));
      expect(`cubic-bezier(${ease.join(", ")})`).toBe(token(`--motion-${pace}-curve`));
    },
  );
});
