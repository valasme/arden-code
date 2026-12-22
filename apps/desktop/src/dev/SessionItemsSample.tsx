import type { Item } from "@/ipc/bindings";
import { ItemView } from "@/features/sessions/items/ItemView";
import { replyItems } from "@/features/sessions/items/itemLine";
import { TranscriptViewContext } from "@/features/sessions/transcriptView";
import { cn } from "@/lib/utils";

const markdown = `## Markdown in a reply

Text with **bold**, *emphasis*, \`inline code\` and a [link](https://example.com). An image is never loaded: ![a diagram](https://example.com/diagram.png)

- A list
- With two items

\`\`\`ts
function greet(name: string): string {
  return \`Hello, \${name}!\`;
}
\`\`\`

| Item | Shown as |
| --- | --- |
| Tool call | A card |
| File change | A card with counts |

> A quotation, such as the message the Demo agent repeats.
`;

/** The file change shown open, so the page shows its lines (ADR 0073). */
const OPENED = "file-modified";

/** The sample's cards answer nothing: their answers are never given. */
const kept = () => Promise.resolve("kept" as const);

/** One of every kind of item, as a reply can hold them. */
const items: readonly Item[] = [
  { type: "status", id: "status", kind: "started" },
  {
    type: "thinking",
    id: "thinking",
    text: "The person asked for a change. I will read the file first, then edit it.",
  },
  {
    type: "toolCall",
    id: "tool-running",
    name: "read_file",
    input: "src/main.ts",
    status: "running",
    output: null,
  },
  {
    type: "toolCall",
    id: "tool-done",
    name: "read_file",
    input: "README.md",
    status: "done",
    output: "42 lines",
  },
  {
    type: "toolCall",
    id: "tool-failed",
    name: "run_command",
    input: "cargo test",
    status: "failed",
    output: "error: could not compile `demo`",
  },
  { type: "text", id: "text", text: markdown },
  {
    type: "fileChange",
    id: "file-created",
    path: "notes/demo.md",
    change: "created",
    added: 2,
    removed: 0,
    body: {
      body: "lines",
      hunks: [
        {
          header: "@@ -0,0 +1,2 @@",
          lines: [
            { kind: "added", text: "# Demo notes" },
            { kind: "added", text: "The Demo agent wrote this file." },
          ],
        },
      ],
    },
  },
  {
    type: "fileChange",
    id: OPENED,
    path: "src/main.ts",
    change: "modified",
    added: 3,
    removed: 1,
    body: {
      body: "lines",
      hunks: [
        {
          header: "@@ -1,3 +1,5 @@",
          lines: [
            { kind: "context", text: 'import { greet } from "./greet";' },
            { kind: "context", text: "" },
            { kind: "removed", text: 'greet("world");' },
            { kind: "added", text: 'const name = process.argv[2] ?? "world";' },
            { kind: "added", text: "greet(name);" },
            { kind: "added", text: 'console.log("Done.");' },
          ],
        },
      ],
    },
  },
  {
    type: "fileChange",
    id: "file-deleted",
    path: "old/notes.txt",
    change: "deleted",
    added: 0,
    removed: 8,
  },
  { type: "error", id: "error", message: "The agent could not finish: the file is read-only." },
  { type: "status", id: "stopped", kind: "stopped" },
];

/**
 * The kinds of item in a reply, for the design system page. Approval requests and questions wait
 * for an answer, so they are shown where they are tested, in the session.
 */
export function SessionItemsSample() {
  return (
    <div className={cn(replyItems, "max-w-2xl rounded-lg border border-border p-4 narrow:p-2")}>
      {items.map((item) => (
        // The Verbose view opens a file change, as the person's click would.
        <TranscriptViewContext key={item.id} value={item.id === OPENED ? "verbose" : "normal"}>
          <ItemView
            item={item}
            streaming={false}
            agent="claude"
            onAnswer={kept}
            onAnswerQuestions={kept}
            onAnswerPlan={kept}
          />
        </TranscriptViewContext>
      ))}
    </div>
  );
}
