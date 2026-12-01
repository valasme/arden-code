import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useCallback, useState } from "react";

import { type AgentKind, commands, type Project } from "@/ipc/bindings";
import { sessionListQuery } from "@/ipc/queries";
import { showErrorToast } from "@/lib/errorToasts";
import { toAppError } from "@/lib/errors";

import { TrustDialog } from "./TrustDialog";

/** A project that waits for the person to trust it, and how to say what became of it. */
interface Waiting {
  project: Project;
  trusted: (trusted: boolean) => void;
}

/**
 * Claude first works in a folder only once the person trusts it (ADR 0039), and Changes reads it
 * only then (ADR 0070). `ask` shows the trust dialog, which `dialog` draws: Trust saves the trust
 * and answers `true`, Cancel answers `false`. `gate` sends at once, or first asks, for a Claude
 * message in a folder not trusted yet; Cancel answers `false` so the message stays in the box.
 */
export function useTrustGate(): {
  ask: (project: Project) => Promise<boolean>;
  gate: (
    agent: AgentKind,
    project: Project | undefined,
    go: () => boolean | Promise<boolean>,
  ) => boolean | Promise<boolean>;
  dialog: ReactNode;
} {
  const queryClient = useQueryClient();
  const [waiting, setWaiting] = useState<Waiting | null>(null);

  // The same function for every render, so answers that ask with it keep theirs too.
  const ask = useCallback(
    (project: Project) =>
      new Promise<boolean>((trusted) => {
        setWaiting({ project, trusted });
      }),
    [],
  );

  const gate = (
    agent: AgentKind,
    project: Project | undefined,
    go: () => boolean | Promise<boolean>,
  ) => {
    if (agent !== "claude" || project?.kind !== "folder" || project.trusted) return go();
    return ask(project).then((trusted) => (trusted ? go() : false));
  };

  const dialog = waiting ? (
    <TrustDialog
      name={waiting.project.name}
      path={waiting.project.path}
      onAnswer={(trusted) => {
        setWaiting(null);
        if (!trusted) {
          waiting.trusted(false);
          return;
        }
        commands
          .trustProject(waiting.project.id)
          .then(async () => {
            await queryClient.invalidateQueries({ queryKey: sessionListQuery.queryKey });
            waiting.trusted(true);
          })
          .catch((failure: unknown) => {
            showErrorToast(toAppError(failure));
            waiting.trusted(false);
          });
      }}
    />
  ) : null;

  return { ask, gate, dialog };
}
