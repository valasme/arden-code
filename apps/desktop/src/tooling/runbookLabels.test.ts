import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import english from "../i18n/locales/en-US.json";

const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));

function read(file: string): string {
  return readFileSync(`${repoRoot}${file}`, "utf8");
}

/** The uninstaller's checkbox, as the installer's English strings have it. */
function uninstallerCheckbox(): string {
  const strings = read("apps/desktop/src-tauri/installer/English.nsh");
  const label = /^LangString deleteAppData \$\{LANG_ENGLISH\} "(?<label>[^"]+)"$/mu.exec(strings)
    ?.groups?.["label"];
  if (label === undefined) throw new Error("English.nsh has no deleteAppData string");
  return label;
}

const systemTitleBar = english.settings.advanced.nativeTitleBar.label;

describe("The runbooks quote the labels the app ships (F-334)", () => {
  it.each([
    ["docs/title-bar-checklist.md", systemTitleBar],
    ["docs/PLAN.md", systemTitleBar],
    ["docs/PLAN.md", uninstallerCheckbox()],
    ["docs/releasing.md", uninstallerCheckbox()],
    ["PRIVACY.md", uninstallerCheckbox()],
  ])('%s quotes "%s"', (file, label) => {
    expect(read(file)).toContain(`"${label}"`);
  });
});
