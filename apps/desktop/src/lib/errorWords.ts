import { exists, t } from "i18next";

import type { AppError } from "@/ipc/bindings";

/** The code whose words stand in when this version of the UI has none for a code. */
const fallbackCode = "ARD-APP-001";

/**
 * The words for one part of an error: what happened, why, or what to do. A code this version of the
 * UI has no words for, such as one a newer Rust sends, gets the generic ones, never its raw key.
 */
export function errorWords(code: AppError["code"], part: "what" | "why" | "action"): string {
  const known: string = `errors.${code}.${part}`;
  if (!exists(known)) return t(`errors.${fallbackCode}.${part}`);
  return t(`errors.${code}.${part}` as const);
}
