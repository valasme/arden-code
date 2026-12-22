import { useTranslation } from "react-i18next";

import type { SettingDefinition } from "./definitions";
import { SettingRow } from "./SettingRow";
import { useChangeSetting, useResetSetting, useSettings } from "./useSettings";

/** One setting, drawn from its definition, its name a heading of `level`. */
export function SettingItem({
  definition,
  level = 2,
}: {
  definition: SettingDefinition;
  level?: 2 | 3;
}) {
  const { t } = useTranslation();
  const settings = useSettings();
  const change = useChangeSetting();
  const reset = useResetSetting();
  const { Control, Note } = definition;

  return (
    <SettingRow
      id={definition.id}
      label={t(definition.labelKey)}
      description={t(definition.descriptionKey)}
      level={level}
      modified={!definition.isDefault(settings)}
      onReset={() => reset.mutateAsync(definition.key).catch(() => {})}
      note={Note ? <Note id={definition.id} settings={settings} change={change} /> : null}
    >
      <Control id={definition.id} settings={settings} change={change} />
    </SettingRow>
  );
}
