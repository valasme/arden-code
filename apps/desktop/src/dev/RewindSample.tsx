import { useState } from "react";

import { Button } from "@/components/ui/button";
import { DialogPresence } from "@/components/ui/dialog";
import { RewindDialog } from "@/features/sessions/rewind/RewindDialog";
import type { RewindPreview } from "@/ipc/bindings";

const prompts: Record<string, string> = {
  "turn-2": "Rename the session's title field",
  "turn-3": "Now update the docs to match",
};

/** A dry run whose turns and files can both go, with a file Claude created and one it changed. */
const preview: RewindPreview = {
  turnIds: ["turn-2", "turn-3"],
  turnsRefusal: null,
  files: {
    kind: "rewindable",
    files: ["src/session.rs", "docs/changes.md"],
    insertions: 1,
    deletions: 25,
  },
};

/** The rewind dialog with a dry run's answer, opened by its button (ADR 0071). */
export function RewindSample() {
  const [open, setOpen] = useState(false);

  return (
    <div>
      <Button
        variant="outline"
        onClick={() => {
          setOpen(true);
        }}
      >
        Rewind dialog
      </Button>
      <DialogPresence>
        {open ? (
          <RewindDialog
            message={prompts["turn-2"] ?? ""}
            preview={preview}
            nameOf={(turnId) => prompts[turnId]}
            onRewind={() => Promise.resolve()}
            onClose={() => {
              setOpen(false);
            }}
          />
        ) : null}
      </DialogPresence>
    </div>
  );
}
