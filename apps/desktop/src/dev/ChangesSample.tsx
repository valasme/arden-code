import { ChangedFileRow } from "@/features/changes/ChangedFileRow";
import type { ChangedFile } from "@/ipc/bindings";

const files: { file: ChangedFile; open?: boolean }[] = [
  {
    file: {
      path: "src/session.rs",
      oldPath: null,
      kind: "modified",
      added: 3,
      removed: 1,
      note: null,
      stagedOnly: false,
      body: {
        body: "lines",
        hunks: [
          {
            header: "@@ -12,5 +12,7 @@ impl Session {",
            lines: [
              { kind: "context", text: "    pub fn title(&self) -> &str {" },
              { kind: "removed", text: "        &self.name" },
              { kind: "added", text: "        self.title" },
              { kind: "added", text: "            .as_deref()" },
              { kind: "added", text: '            .unwrap_or("New session")' },
              { kind: "context", text: "    }" },
            ],
          },
        ],
      },
    },
    open: true,
  },
  {
    file: {
      path: "docs/changes.md",
      oldPath: null,
      kind: "created",
      added: 24,
      removed: 0,
      note: null,
      stagedOnly: false,
      body: { body: "lines", hunks: [] },
    },
  },
  {
    file: {
      path: "notes/today.md",
      oldPath: "notes/draft.md",
      kind: "renamed",
      added: 0,
      removed: 0,
      note: null,
      stagedOnly: false,
      body: { body: "lines", hunks: [] },
    },
  },
  {
    file: {
      path: "assets/old-logo.png",
      oldPath: null,
      kind: "deleted",
      added: 0,
      removed: 0,
      note: null,
      stagedOnly: false,
      body: { body: "binary" },
    },
  },
];

/** Changes as the inspector shows it (ADR 0070): each kind of file, the first opened. */
export function ChangesSample() {
  return (
    <div
      data-changes-sample
      className="w-full max-w-80 border border-border bg-sidebar py-1 text-sidebar-foreground"
    >
      <ul aria-label="Changed files">
        {files.map(({ file, open }) => (
          <li key={file.path}>
            <ChangedFileRow file={file} defaultOpen={open === true} />
          </li>
        ))}
      </ul>
    </div>
  );
}
