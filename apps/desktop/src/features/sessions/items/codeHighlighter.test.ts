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
    const result = await highlight('echo "hello" | grep h', "sh");

    expect(colors(result).size).toBeGreaterThan(1);
  });

  it("loads the grammar of every language it says it knows", async () => {
    const languages = codeHighlighter.getSupportedLanguages();
    const results = await Promise.all(languages.map((language) => highlight("a = 1", language)));

    expect(results.map((result) => result.tokens.length)).toEqual(languages.map(() => 1));
  });
});
