import i18next, { exists, t } from "i18next";

import type { AppError } from "@/ipc/bindings";

/** The code whose words stand in when this version of the UI has none for a code. */
const fallbackCode = "ARD-APP-001";

/**
 * The words for one part of an error: what happened, why, or what to do. A code this version of the
 * UI has no words for, such as one a newer Rust sends, gets the generic ones, never its raw key.
 * `paths`, the files or folders the error names as they are on this computer, take the place of
 * `{{paths}}`, as a list in the person's language.
 */
export function errorWords(
  code: AppError["code"],
  part: "what" | "why" | "action",
  paths: readonly string[] = [],
): string {
  const known: string = `errors.${code}.${part}`;
  if (!exists(known)) return t(`errors.${fallbackCode}.${part}`);
  const list = new Intl.ListFormat(i18next.language, { style: "long", type: "conjunction" });
  return t(`errors.${code}.${part}` as const, { paths: list.format(paths) });
}

/**
 * What to do about an error that names files or folders, with them in it (F-192), or nothing when
 * it names none: a message that says where something is also says what to do there.
 */
export function actionWithPaths(error: Pick<AppError, "code" | "paths">): string | undefined {
  const paths = error.paths ?? [];
  return paths.length > 0 ? errorWords(error.code, "action", paths) : undefined;
}
