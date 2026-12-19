import {
  createHighlighterCore,
  type HighlighterCore,
  type LanguageRegistration,
  type TokensResult,
} from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import type { CodeHighlighterPlugin } from "streamdown";

import { logger } from "@/lib/logger";

/**
 * The grammars a reply's code is highlighted with: the languages people write with an agent, and
 * no more (F-204). Shiki has some 240, and each one in it is a file of the app. Code in a language
 * not here is shown as plain text. A grammar loads the first time a reply has code in its language.
 */
const grammars = {
  bat: () => import("@shikijs/langs/bat"),
  c: () => import("@shikijs/langs/c"),
  cpp: () => import("@shikijs/langs/cpp"),
  csharp: () => import("@shikijs/langs/csharp"),
  css: () => import("@shikijs/langs/css"),
  diff: () => import("@shikijs/langs/diff"),
  docker: () => import("@shikijs/langs/docker"),
  go: () => import("@shikijs/langs/go"),
  graphql: () => import("@shikijs/langs/graphql"),
  html: () => import("@shikijs/langs/html"),
  ini: () => import("@shikijs/langs/ini"),
  java: () => import("@shikijs/langs/java"),
  javascript: () => import("@shikijs/langs/javascript"),
  json: () => import("@shikijs/langs/json"),
  jsonc: () => import("@shikijs/langs/jsonc"),
  jsx: () => import("@shikijs/langs/jsx"),
  kotlin: () => import("@shikijs/langs/kotlin"),
  lua: () => import("@shikijs/langs/lua"),
  make: () => import("@shikijs/langs/make"),
  markdown: () => import("@shikijs/langs/markdown"),
  php: () => import("@shikijs/langs/php"),
  powershell: () => import("@shikijs/langs/powershell"),
  python: () => import("@shikijs/langs/python"),
  ruby: () => import("@shikijs/langs/ruby"),
  rust: () => import("@shikijs/langs/rust"),
  scss: () => import("@shikijs/langs/scss"),
  shellscript: () => import("@shikijs/langs/shellscript"),
  sql: () => import("@shikijs/langs/sql"),
  svelte: () => import("@shikijs/langs/svelte"),
  swift: () => import("@shikijs/langs/swift"),
  toml: () => import("@shikijs/langs/toml"),
  tsx: () => import("@shikijs/langs/tsx"),
  typescript: () => import("@shikijs/langs/typescript"),
  vue: () => import("@shikijs/langs/vue"),
  xml: () => import("@shikijs/langs/xml"),
  yaml: () => import("@shikijs/langs/yaml"),
} satisfies Record<string, () => Promise<{ default: LanguageRegistration[] }>>;

type Grammar = keyof typeof grammars;

/** Other names a code fence gives these languages. */
const aliases: Record<string, Grammar> = {
  bash: "shellscript",
  sh: "shellscript",
  shell: "shellscript",
  zsh: "shellscript",
  console: "shellscript",
  ps: "powershell",
  ps1: "powershell",
  pwsh: "powershell",
  batch: "bat",
  cmd: "bat",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  md: "markdown",
  yml: "yaml",
  py: "python",
  rs: "rust",
  kt: "kotlin",
  kts: "kotlin",
  "c++": "cpp",
  cc: "cpp",
  h: "c",
  hpp: "cpp",
  cs: "csharp",
  "c#": "csharp",
  rb: "ruby",
  dockerfile: "docker",
  makefile: "make",
  patch: "diff",
  properties: "ini",
  gql: "graphql",
  svg: "xml",
};

const themes: [string, string] = ["github-light", "github-dark"];

function isGrammar(name: string): name is Grammar {
  return Object.hasOwn(grammars, name);
}

function grammarOf(language: string): Grammar | undefined {
  const name = language.trim().toLowerCase();
  return isGrammar(name) ? name : aliases[name];
}

let highlighter: Promise<HighlighterCore> | undefined;
const loading = new Map<Grammar, Promise<void>>();

function highlighterWith(grammar: Grammar) {
  highlighter ??= createHighlighterCore({
    themes: [import("@shikijs/themes/github-light"), import("@shikijs/themes/github-dark")],
    langs: [],
    engine: createJavaScriptRegexEngine({ forgiving: true }),
  });
  const ready = highlighter;
  let loaded = loading.get(grammar);
  if (!loaded) {
    loaded = ready.then((core) => core.loadLanguage(grammars[grammar]()));
    // A grammar that did not load is asked for again with the next code in its language.
    loaded.catch(() => loading.delete(grammar));
    loading.set(grammar, loaded);
  }
  return loaded.then(() => ready);
}

/** Results already worked out, so code drawn again (scrolled back into view) is not drawn plain first. */
const results = new Map<string, TokensResult>();
const resultsKept = 200;

function keep(key: string, result: TokensResult) {
  results.set(key, result);
  if (results.size > resultsKept) {
    const oldest = results.keys().next();
    if (!oldest.done) results.delete(oldest.value);
  }
}

/** Streamdown's code plugin, with only {@link grammars} in it. */
export const codeHighlighter: CodeHighlighterPlugin = {
  name: "shiki",
  type: "code-highlighter",
  supportsLanguage: (language) => grammarOf(language) !== undefined,
  getSupportedLanguages: () => Object.keys(grammars),
  getThemes: () => themes,
  highlight({ code, language }, callback) {
    const grammar = grammarOf(language);
    if (!grammar) return null;
    const key = `${grammar}:${code}`;
    const known = results.get(key);
    if (known) return known;

    highlighterWith(grammar)
      .then((core) => {
        const result = core.codeToTokens(code, {
          lang: grammar,
          themes: { light: themes[0], dark: themes[1] },
        });
        keep(key, result);
        callback?.(result);
      })
      .catch((error: unknown) => {
        const reason = error instanceof Error ? error.message : String(error);
        logger.warn("sessions", `A reply's ${grammar} code could not be highlighted: ${reason}`);
      });
    return null;
  },
};
