import { interfaceScale } from "@/lib/appearance";

import { useSystemPreferences } from "./systemPreferences";
import { useSettings } from "./useSettings";

/**
 * How much larger than normal the interface is drawn: what every rem is multiplied by. For a size
 * that must be given in pixels, such as a row of a list drawn in part (#343).
 */
export function useInterfaceScale(): number {
  const { appearance } = useSettings();
  const { textScalePercent } = useSystemPreferences();
  return interfaceScale(appearance, textScalePercent);
}
