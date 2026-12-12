import { useState } from "react";

import type { AppError } from "@/ipc/bindings";

/**
 * What became of the person's answer to an approval request, questions or a plan: Rust took it,
 * it was not given after all (`"kept"`, as when the person cancelled the folder's trust dialog), or
 * it failed, with why.
 */
export type AnswerOutcome = "taken" | "kept" | AppError;

/**
 * How a card hands the person's answer on (#292). While it is on its way the card's controls wait,
 * so it is not given twice; once Rust took it they stay so until the card folds. When it was not
 * given they come back, and when it failed `failure` says why, beside them, until the next answer.
 */
export function useAnswering() {
  const [state, setState] = useState<"ready" | "sending" | "taken">("ready");
  const [failure, setFailure] = useState<AppError | null>(null);

  const hand = (answer: () => Promise<AnswerOutcome>) => {
    if (state !== "ready") return;
    setState("sending");
    setFailure(null);
    void answer().then((outcome) => {
      if (outcome === "taken") {
        setState("taken");
        return;
      }
      setState("ready");
      if (outcome !== "kept") setFailure(outcome);
    });
  };

  return { waiting: state !== "ready", failure, hand };
}
