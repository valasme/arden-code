import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";

import { DialogPresence } from "@/components/ui/dialog";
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
 *
 * Every question gets one answer (#324). One asked while another waits answers the other `false`;
 * so does the page going while a question waits, or while its trust is being saved, and a save
 * that ends after that answers nothing.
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
  // The question not answered yet, from the moment it is asked until its trust is saved.
  const active = useRef<Waiting | null>(null);
  // Answers a question, only if it is still the one waiting for its answer.
  const settle = useCallback((question: Waiting, trusted: boolean) => {
    if (active.current !== question) return;
    active.current = null;
    question.trusted(trusted);
  }, []);

  // The same function for every render, so answers that ask with it keep theirs too.
  const ask = useCallback(
    (project: Project) =>
      new Promise<boolean>((resolve) => {
        const previous = active.current;
        if (previous) settle(previous, false);
        const question = { project, trusted: resolve };
        active.current = question;
        setWaiting(question);
      }),
    [settle],
  );

  // A page that goes answers what it was asking.
  useEffect(
    () => () => {
      if (active.current) settle(active.current, false);
    },
    [settle],
  );

  const gate = (
    agent: AgentKind,
    project: Project | undefined,
    go: () => boolean | Promise<boolean>,
  ) => {
    if (agent !== "claude" || project?.kind !== "folder" || project.trusted) return go();
    return ask(project).then((trusted) => (trusted ? go() : false));
  };

  const dialog = (
    <DialogPresence>
      {waiting ? (
        <TrustDialog
          key={waiting.project.id}
          name={waiting.project.name}
          path={waiting.project.path}
          onAnswer={(trusted) => {
            setWaiting((shown) => (shown === waiting ? null : shown));
            if (!trusted) {
              settle(waiting, false);
              return;
            }
            commands
              .trustProject(waiting.project.id)
              .then(async () => {
                await queryClient.invalidateQueries({ queryKey: sessionListQuery.queryKey });
                settle(waiting, true);
              })
              .catch((failure: unknown) => {
                showErrorToast(toAppError(failure));
                settle(waiting, false);
              });
          }}
        />
      ) : null}
    </DialogPresence>
  );

  return { ask, gate, dialog };
}
