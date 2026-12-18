import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";

/** How often a screen reader is given more of a reply that is still streaming. */
export const ANNOUNCE_INTERVAL_MS = 3000;

/** The nodes that hold blocks: what is in them is said one block after the other. */
const BLOCKS = new Set<Nodes["type"]>([
  "root",
  "blockquote",
  "list",
  "listItem",
  "table",
  "tableRow",
  "footnoteDefinition",
]);

/**
 * A mark of Markdown that is still open in a reply that streams, such as the `**` of bold words
 * whose end has not arrived: it stands at the edge of a word, and is not said. Marks inside a word,
 * such as the underscores of `max_retries`, are part of it.
 */
const OPEN_MARK = /(?<![\p{L}\p{N}])[*_~]+|[*_~]+(?![\p{L}\p{N}])/gu;

/** The words of a node: code as it is written, text without its marks, no raw HTML. */
function wordsOf(node: Nodes): string {
  switch (node.type) {
    case "text":
      // A line that wraps inside a paragraph goes on with the same sentence.
      return node.value.replaceAll(OPEN_MARK, "").replaceAll("\n", " ");
    case "inlineCode":
    case "code":
      return node.value;
    case "html":
    case "thematicBreak":
    case "definition":
      return "";
    case "image":
    case "imageReference":
      return node.alt ?? "";
    case "break":
      return " ";
    default: {
      if (!("children" in node)) return "";
      const children: Nodes[] = node.children;
      if (!BLOCKS.has(node.type)) return children.map(wordsOf).join("");
      // Blocks are apart from each other as paragraphs are: the end of one is the end of a thought.
      return children
        .map(wordsOf)
        .filter((words) => words.trim() !== "")
        .join("\n\n");
    }
  }
}

/** Markdown as plain words: parsed, so code keeps its names whole and links read as their words. */
function plainWords(markdown: string): string {
  return wordsOf(
    fromMarkdown(markdown, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }),
  );
}

/** Words as they are said: on one line, without the spaces around them. */
const spoken = (words: string) => words.replaceAll(/\s+/gu, " ").trim();

/** Markdown as it reads aloud: without the marks that only draw it. */
export function readable(markdown: string): string {
  return spoken(plainWords(markdown));
}

/**
 * Cuts the text at the last place a fenced code block is still open: what is in it would be read
 * out letter by letter, and is on the screen for anyone who wants it.
 */
function beforeOpenFence(text: string): string {
  const fences = [...text.matchAll(/^[ \t]{0,3}```/gmu)];
  const last = fences.at(-1);
  return fences.length % 2 === 1 && last?.index !== undefined ? text.slice(0, last.index) : text;
}

/**
 * The words of a reply so far. A reply that ends a paragraph, or went on to a code block, keeps a
 * break at their end, so the last sentence counts as finished.
 */
function wordsSoFar(text: string): string {
  const shown = beforeOpenFence(text);
  const words = plainWords(shown);
  const ended = shown.length < text.length || /\n\s*\n\s*$/u.test(shown);
  return ended ? `${words}\n\n` : words;
}

/**
 * Where the complete sentences in the words end, by the rules of the reply's language (so a
 * Japanese 。 or a Hindi । ends one, and the dot of `main.rs` or 3.14 does not). The last sentence
 * is complete only when something follows it: more words, the end of a paragraph, or (`settled`)
 * something else the reply moved on to, such as a tool. Until then it may still go on: "version 3."
 * may become "version 3.14".
 */
function endOfCompleteSentences(words: string, locale: string, settled: boolean): number {
  if (settled) return words.length;
  const sentences = [...new Intl.Segmenter(locale, { granularity: "sentence" }).segment(words)];
  const last = sentences.at(-1);
  if (last === undefined) return 0;
  return /\n\s*$/u.test(last.segment) ? words.length : last.index;
}

/** How to tell where the sentences of a reply end. */
export interface Sentences {
  /** The language the reply is read in. */
  locale: string;
  /** Whether the reply moved on to something else after these words, such as a tool. */
  settled: boolean;
}

/**
 * What to say next about a reply that is still streaming: the complete sentences since the last
 * time, and where they end in its words. Half a sentence waits for the rest of it, so the screen
 * reader reads whole thoughts, and only the words the person has not heard yet.
 */
export function nextAnnouncement(
  text: string,
  spokenSoFar: number,
  { locale, settled }: Sentences,
): { say: string; spoken: number } {
  const words = wordsSoFar(text);
  const end = endOfCompleteSentences(words, locale, settled);
  if (end <= spokenSoFar) return { say: "", spoken: spokenSoFar };
  const say = spoken(words.slice(spokenSoFar, end));
  return { say, spoken: end };
}

/** What remains to say when the reply is over, including a last sentence with no full stop. */
export function finalAnnouncement(text: string, spokenSoFar: number): string {
  return spoken(wordsSoFar(text).slice(spokenSoFar));
}
