import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

/** The debug build reads this file instead of Windows' own settings. */
export const standInVariable = "ARDEN_CODE_SYSTEM_PREFERENCES_FILE";

/**
 * The stand-in for Windows' settings that every launch gets unless a test names its own: the
 * normal text size and English (US). Without it the app follows the machine that runs the tests,
 * and a Greek regional format writes 26 χιλ. where the tests expect 26K.
 */
export function defaultStandIn(folder: string): Record<string, string> {
  mkdirSync(folder, { recursive: true });
  const file = path.join(folder, "system-preferences.json");
  writeFileSync(file, JSON.stringify({ textScalePercent: 100, locale: "en-US" }));
  return { [standInVariable]: file };
}
