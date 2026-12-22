import { readdirSync, readFileSync } from "node:fs";

/**
 * Everything that moves keeps one of the app's paces (ADR 0110), and says what of it moves: a class
 * that moves every color would move the focus outline too. A component copied from shadcn often
 * brings a transition of its own; this keeps it out without a review remembering to.
 */
const paced = [
  // What moves, by name. With no pace beside it, it is an answer (theme.css).
  /^transition-(?:none|opacity|transform|\[[a-z,_-]+\])$/,
  /^duration-\(--motion-(?:answer|open|close|travel)-duration\)$/,
  /^ease-(?:answer|open|close|travel)$/,
  // A spinner turns wherever something is waited on.
  /^animate-spin$/,
];

/** Utilities that make an element move, or say how. */
const moving =
  /^(?:transition(?:-.+)?|(?:animation-)?(?:duration|delay)-.+|ease-.+|animate-.+|\[(?:transition|animation)[a-z-]*:.+\])$/;

/** The utility a class names, without its variants: `data-open:animate-in` is `animate-in`. */
function utility(name: string) {
  let depth = 0;
  let start = 0;
  for (let index = 0; index < name.length; index += 1) {
    const character = name[index];
    if (character === "[" || character === "(") depth += 1;
    else if (character === "]" || character === ")") depth -= 1;
    else if (character === ":" && depth === 0) start = index + 1;
  }
  return name.slice(start).replace(/^-?!?|!$/g, "");
}

/**
 * A source's lines without its comments, whose words are not classes. A comment's `*` is followed
 * by a space, a `/` or nothing; a class's, as in `**:`, is not.
 */
const code = (text: string) =>
  text
    .split("\n")
    .filter((line) => !/^\s*(?:\/\/|\/\*|\*(?:[\s/]|$))/.test(line))
    .join("\n");

/** The classes in a source that move something at a pace of their own, or move more than they name. */
function strayClasses(text: string) {
  return code(text)
    .split(/[\s"'`]+/)
    .filter((name) => moving.test(utility(name)))
    .filter((name) => !paced.some((allowed) => allowed.test(utility(name))));
}

const src = new URL("../", import.meta.url);

function sources() {
  return readdirSync(src, { recursive: true, encoding: "utf8" })
    .map((path) => path.replaceAll("\\", "/"))
    .filter((path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path));
}

const read = (path: string) => readFileSync(new URL(path, src), "utf8");

describe("Classes that move something", () => {
  it("are not words in a comment", () => {
    expect(
      strayClasses('/**\n * Every transition comes from here.\n */\nclassName="transition-all"'),
    ).toEqual(["transition-all"]);
  });

  it("are found on a line that starts with a descendant variant", () => {
    expect(strayClasses("className={`\n**:data-[slot=kbd]:transition-colors\n`}")).toEqual([
      "**:data-[slot=kbd]:transition-colors",
    ]);
  });

  it("are strays with a pace that is not a token, or when they do not name what moves", () => {
    expect(
      strayClasses(
        'className="flex transition transition-all hover:transition-colors data-open:animate-in duration-150 ease-out! data-open:animation-duration-open delay-75 [transition:opacity_1s] duration-(--mine)"',
      ),
    ).toEqual([
      "transition",
      "transition-all",
      "hover:transition-colors",
      "data-open:animate-in",
      "duration-150",
      "ease-out!",
      "data-open:animation-duration-open",
      "delay-75",
      "[transition:opacity_1s]",
      "duration-(--mine)",
    ]);
  });

  it("are let through at a pace of the app's, and a spinner with them", () => {
    expect(
      strayClasses(
        'className="transition-[translate,opacity] transition-opacity duration-(--motion-open-duration) ease-open data-ending-style:ease-close! animate-spin transition-none"',
      ),
    ).toEqual([]);
  });

  it("keep to the app's paces everywhere", () => {
    const strays = sources().flatMap((path) =>
      strayClasses(read(path)).map((name) => `${path}: ${name}`),
    );

    expect(strays).toEqual([]);
  });
});

/** A duration or a curve written out, rather than taken from a token. */
const writtenPace =
  /(?<![\w.-])\d*\.?\d+m?s\b|\b(?:cubic-bezier|linear|steps)\(|(?<![\w-])(?:ease(?:-in|-out|-in-out)?|linear|step-start|step-end)(?=[\s,;!])/;

/** The declarations of a style sheet that move something at a pace of their own. */
function strayDeclarations(css: string) {
  return css
    .replaceAll(/\/\*[\s\S]*?\*\//g, "")
    .split(/[;{}]/)
    .map((line) => `${line.trim()};`)
    .filter((line) => /^(?:transition|animation|--[\w-]+)[\w-]*\s*:/.test(line))
    .filter((line) => writtenPace.test(line));
}

describe("Style sheets", () => {
  it("are found to move something at a pace of their own", () => {
    expect(
      strayDeclarations(
        "a { transition: opacity 1s; animation-duration: 200ms !important; transition-timing-function: ease-in; /* 160ms */ color: red; } b { transition-duration: var(--motion-open-duration); transition-property: height; --mine: cubic-bezier(0, 0, 1, 1) }",
      ),
    ).toEqual([
      "transition: opacity 1s;",
      "animation-duration: 200ms !important;",
      "transition-timing-function: ease-in;",
      "--mine: cubic-bezier(0, 0, 1, 1);",
    ]);
  });

  it("write a pace only in tokens.css, and to end every move with reduced motion", () => {
    const strays = readdirSync(new URL("styles/", src))
      .filter((name) => name.endsWith(".css") && name !== "tokens.css")
      .flatMap((name) =>
        strayDeclarations(read(`styles/${name}`)).map((line) => `${name}: ${line}`),
      );

    expect(strays).toEqual([
      "motion.css: animation-duration: 0.01ms !important;",
      "motion.css: animation-delay: 0s !important;",
      "motion.css: transition-duration: 0.01ms !important;",
      "motion.css: transition-delay: 0s !important;",
    ]);
  });
});

/**
 * What would make a Motion component keep its own pace: a duration, curve or delay written where it
 * is used, or Motion's `animate()` called by hand, which no `MotionConfig` reaches (ADR 0110).
 */
const ownPace = [
  /\b(?:duration|ease|delay)\s*:/,
  /\btransition=\{\{/,
  /\banimate\b[^;]*from "motion/,
];

function ownMotion(text: string) {
  if (!/from "motion\//.test(text)) return [];
  return text.split("\n").filter((line) => ownPace.some((pattern) => pattern.test(line)));
}

describe("Motion transitions", () => {
  it("are found in a file that uses Motion, and only there", () => {
    expect(
      ownMotion(
        'import * as m from "motion/react-m";\n<m.li transition={{ duration: 0.3 }} />\nconst calm = { ease: "linear" };',
      ),
    ).toEqual(["<m.li transition={{ duration: 0.3 }} />", 'const calm = { ease: "linear" };']);
    expect(ownMotion('import { animate } from "motion/react";')).toEqual([
      'import { animate } from "motion/react";',
    ]);
    expect(ownMotion("toast.error(message, { duration: 12_000 });")).toEqual([]);
  });

  it("are written only in lib/motion.ts", () => {
    const strays = sources()
      .filter((path) => path !== "lib/motion.ts")
      .flatMap((path) => ownMotion(read(path)).map((line) => `${path}: ${line.trim()}`));

    expect(strays).toEqual([]);
  });
});
