/**
 * The look of a tool call, a file change or thinking (ADR 0032): a quiet line along a rule at the
 * start of the reply, not a box. Lines that follow one another share one rule.
 */
export const itemLine = "item-line border-s border-border ps-3 py-1 text-xs";

/**
 * The parts of a reply, one under the other: as far apart as the paragraphs of its text (#409), but
 * for lines that follow one another, whose rule goes on from one to the next.
 */
export const replyItems = "flex flex-col [&>*+*]:mt-4 [&>:has(>.item-line)+:has(>.item-line)]:mt-0";

/**
 * The words of such a line after its icons: on one row, or, in a narrow session view, wrapped onto
 * two (ADR 0106).
 */
export const itemLineWords =
  "flex min-w-0 flex-1 items-center gap-2 narrow:flex-wrap narrow:gap-y-0";
