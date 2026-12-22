/** How much of a match is left by where its next letter is, when it is not right after the last. */
const atAWord = 0.9;
const insideAWord = 0.17;
/** What two letters typed the wrong way round, or one typed twice, leave of it. */
const mistyped = 0.1;
/** What each thing passed over leaves of it: a word on the way to another, or a letter. */
const passedOver = 0.999;
/** What a letter in the other case leaves of it. */
const otherCase = 0.9999;
/** What a name that goes on after the match leaves of it. */
const goesOn = 0.99;

/** Text as it is compared: in lower case, with a hyphen the same as a space. */
const plain = (text: string) => text.toLowerCase().replaceAll("-", " ");

/**
 * How well a name matches what was typed: 1 is the name itself, 0 no match. The letters have to be
 * in the name in the order they were typed, but anything can be between them. Letters in a row count
 * most, then the first letter of a word, then a letter inside one.
 *
 * These are the rules cmdk ranked the palette's commands by, so the palette's order is the one it
 * always had (#404).
 */
export function rank(name: string, typed: string): number {
  const query = typed.trim();
  if (query === "") return 1;
  const letters = plain(name);
  const wanted = plain(query);
  const known = new Map<number, number>();

  /** The best match of the letters typed from `next` on, in the name from `from` on. */
  function best(from: number, next: number): number {
    if (next === wanted.length) return from === letters.length ? 1 : goesOn;
    const key = from * (wanted.length + 1) + next;
    const before = known.get(key);
    if (before !== undefined) return before;

    let most = 0;
    for (
      let at = letters.indexOf(wanted.charAt(next), from);
      at !== -1;
      at = letters.indexOf(wanted.charAt(next), at + 1)
    ) {
      let score = best(at + 1, next + 1);
      if (score > most) {
        const { place, passed } = reached(letters, from, at);
        score = score * place * passedOver ** passed;
        if (name.charAt(at) !== query.charAt(next)) score *= otherCase;
      }
      const following = wanted.charAt(next + 1);
      const last = at === 0 ? "" : letters.charAt(at - 1);
      const swapped = score < mistyped && last !== "" && last === following;
      const twice = following === wanted.charAt(next) && last !== following;
      if (swapped || twice) score = Math.max(score, best(at + 1, next + 2) * mistyped);
      most = Math.max(most, score);
    }
    known.set(key, most);
    return most;
  }

  return best(0, 0);
}

/**
 * What the place of a letter at `at` leaves of a match, and how many things were passed over on the
 * way there from `from`, which is right after the letter before it. Before the first letter, nothing
 * counts as passed over.
 */
function reached(letters: string, from: number, at: number) {
  if (at === from) return { place: 1, passed: 0 };
  const isWord = letters.charAt(at - 1) === " ";
  const passed = isWord ? letters.slice(from, at - 1).split(" ").length - 1 : at - from;
  return { place: isWord ? atAWord : insideAWord, passed: from === 0 ? 0 : passed };
}

/**
 * The things whose name matches what was typed, the best first. Those that match equally well keep
 * their order, as does everything while nothing is typed.
 */
export function byRank<Thing>(
  things: readonly Thing[],
  typed: string,
  nameOf: (thing: Thing) => string,
): Thing[] {
  return things
    .map((thing) => ({ thing, score: rank(nameOf(thing), typed) }))
    .filter(({ score }) => score > 0)
    .toSorted((a, b) => b.score - a.score)
    .map(({ thing }) => thing);
}
