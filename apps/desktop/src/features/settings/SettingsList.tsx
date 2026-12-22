import { Fragment } from "react";
import { useTranslation } from "react-i18next";

import { appearanceGroups, settingDefinitions, type SettingDefinition } from "./definitions";
import { GroupHeading } from "./GroupHeading";
import { SettingItem } from "./SettingItem";
import type { SettingsTab } from "./tabs";

/** A sample of code, so that the code settings can be judged by looking at it. */
function CodePreview() {
  const { t } = useTranslation();
  return (
    <figure className="mb-4 rounded-lg bg-muted p-4">
      <figcaption className="mb-2 text-xs text-muted-foreground">
        {t("settings.appearance.codePreview")}
      </figcaption>
      <pre className="whitespace-pre-wrap [overflow-wrap:anywhere]">
        <code>{"const total = items.filter((item) => item.id !== 0 && item.ok).length;"}</code>
      </pre>
    </figure>
  );
}

/** Settings as the rows of one bordered list (ADR 0032), named by its group or its tab. */
function Rows({
  definitions,
  level = 2,
  ...named
}: {
  definitions: readonly SettingDefinition[];
  level?: 2 | 3;
} & ({ "aria-label": string } | { "aria-labelledby": string })) {
  return (
    <ul {...named} className="rounded-lg border border-border">
      {definitions.map((definition) => (
        <li key={definition.id} className="border-b border-border last:border-b-0">
          <SettingItem definition={definition} level={level} />
        </li>
      ))}
    </ul>
  );
}

/** Appearance has settings of several kinds, so each kind is a group under its heading (#408). */
function AppearanceGroups() {
  const { t } = useTranslation();
  return (
    <div>
      {appearanceGroups.map((group) => (
        <Fragment key={group}>
          <GroupHeading id={`appearance-${group}`}>
            {t(`settings.appearance.groups.${group}`)}
          </GroupHeading>
          {group === "text" ? <CodePreview /> : null}
          <Rows
            aria-labelledby={`appearance-${group}`}
            definitions={settingDefinitions.filter((definition) => definition.group === group)}
            level={3}
          />
        </Fragment>
      ))}
    </div>
  );
}

/** Every setting on one tab. */
export function SettingsList({ tab }: { tab: SettingsTab }) {
  const { t } = useTranslation();
  if (tab === "appearance") return <AppearanceGroups />;
  return (
    <Rows
      aria-label={t(`settings.tabs.${tab}`)}
      definitions={settingDefinitions.filter((definition) => definition.tab === tab)}
    />
  );
}
