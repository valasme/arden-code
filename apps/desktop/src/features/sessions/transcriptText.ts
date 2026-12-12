import type { Turn } from "@/ipc/bindings";

/** The text of a turn's reply: its text items, in order. */
export function replyOf(turn: Turn): string {
  return turn.items
    .flatMap((item) => (item.type === "text" ? [item.text.trim()] : []))
    .filter((text) => text !== "")
    .join("\n\n");
}

/**
 * The reply `back` from the last of those with text, 1 for the last, for `/copy`: looked for from
 * the end, so only as many turns are read as it takes. None when there are not that many.
 */
export function replyBack(turns: readonly Turn[], back: number): string | undefined {
  let left = back;
  for (let at = turns.length - 1; at >= 0; at -= 1) {
    const reply = replyOf(turns[at]!);
    if (reply === "") continue;
    left -= 1;
    if (left === 0) return reply;
  }
  return undefined;
}

/** What the transcript calls the person, the agent, and background work that finished. */
export interface TranscriptNames {
  you: string;
  agent: string;
  backgroundWork: string;
}

/**
 * A session as text, for `/export` (#214, #335). Each turn opens with what started it: the person's
 * message, or that background work finished, with what each piece of it found (ADR 0077). Then
 * comes the agent's reply, its text only, when it gave one. Thinking, tool calls, file changes and
 * requests are left out.
 */
export function transcriptOf(turns: readonly Turn[], names: TranscriptNames): string {
  return turns
    .map((turn) => {
      const opening =
        turn.origin.kind === "backgroundWork"
          ? [
              turn.origin.summaries.length > 0 ? `${names.backgroundWork}:` : names.backgroundWork,
              ...turn.origin.summaries.map((summary) => `- ${summary}`),
            ].join("\n")
          : `${names.you}: ${turn.prompt}`;
      const reply = replyOf(turn);
      return reply === "" ? `${opening}\n` : `${opening}\n\n${names.agent}: ${reply}\n`;
    })
    .join("\n");
}
