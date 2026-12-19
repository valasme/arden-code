import type { CodeHighlighterPlugin } from "streamdown";

import { codeHighlighter } from "./codeHighlighter";

const themes = codeHighlighter.getThemes();

type Highlighted = NonNullable<ReturnType<CodeHighlighterPlugin["highlight"]>>;

/** Highlights code the way Streamdown asks for it, and waits for the grammar to load. */
function highlight(code: string, language: string) {
  return new Promise<Highlighted>((resolve) => {
    const result = codeHighlighter.highlight({ code, language, themes }, resolve);
    if (result) resolve(result);
  });
}

/** The colors the tokens of a result are drawn in, in the light theme. */
function colors(result: Highlighted) {
  return new Set(result.tokens.flat().map((token) => token.htmlStyle?.["color"] ?? token.color));
}

describe("The code highlighter of a reply (F-204)", () => {
  it("knows the languages people write with an agent, by their usual names", () => {
    for (const language of [
      "ts",
      "tsx",
      "js",
      "sh",
      "bash",
      "zsh",
      "powershell",
      "py",
      "rs",
      "go",
    ]) {
      expect(codeHighlighter.supportsLanguage(language), language).toBe(true);
    }
    for (const language of ["json", "yaml", "yml", "toml", "html", "css", "sql", "diff", "md"]) {
      expect(codeHighlighter.supportsLanguage(language), language).toBe(true);
    }
  });

  it("ships no grammar for a language outside that set, which is then plain text", () => {
    for (const language of ["emacs-lisp", "elisp", "wolfram", "cobol", "nonsense"]) {
      expect(codeHighlighter.supportsLanguage(language), language).toBe(false);
    }
  });

  it("colors code in a language it knows", async () => {
    // Shiki leaves the rest of a line plain once it has taken 500 ms. The first line in a grammar
    // also compiles its patterns: about 50 ms here, past 500 ms on a busy Windows runner. A line
    // drawn once the grammar is warm is what this test is about.
    await highlight("echo", "sh");
    const result = await highlight('echo "hello" | grep h', "sh");

    expect(colors(result).size).toBeGreaterThan(1);
  });

  it("logs a grammar that did not load, and loads it again for the next code in its language", async () => {
    vi.resetModules();
    const warn = vi.fn<(source: string, message: string) => void>();
    vi.doMock("@/lib/logger", () => ({ logger: { warn } }));
    let failures = 1;
    vi.doMock("@shikijs/langs/lua", async (importOriginal) => {
      if (failures-- > 0) throw new Error("the chunk did not load");
      return importOriginal();
    });
    onTestFinished(() => {
      vi.doUnmock("@shikijs/langs/lua");
      vi.doUnmock("@/lib/logger");
    });
    const { codeHighlighter: fresh } = await import("./codeHighlighter");

    expect(fresh.highlight({ code: "local a = 1", language: "lua", themes }, () => {})).toBeNull();
    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledWith("sessions", expect.stringContaining("lua"));
    });
    const result = await new Promise<Highlighted>((resolve) => {
      fresh.highlight({ code: "local a = 1", language: "lua", themes }, resolve);
    });

    // A result at all is the grammar loaded: without one, Streamdown is never called back.
    expect(result.tokens).toHaveLength(1);
  });

  // Compiling all 36 grammars takes about 2 s here and took over 5 s on a busy Windows runner.
  it("loads the grammar of every language it says it knows", { timeout: 30_000 }, async () => {
    const languages = codeHighlighter.getSupportedLanguages();
    const results = await Promise.all(languages.map((language) => highlight("a = 1", language)));

    expect(results.map((result) => result.tokens.length)).toEqual(languages.map(() => 1));
  });
});
