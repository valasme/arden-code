import { useMemo } from "react";

import { createFormatters, regionalLocales, type Formatters } from "@/lib/format";

import { useSystemPreferences } from "./systemPreferences";
import { useSettings } from "./useSettings";

/**
 * Writes dates, numbers and relative times in the regional format: the system's, or English (US)
 * when General → Regional format says so. Use this instead of `toLocaleString`, which would follow
 * the language of the interface.
 */
export function useFormatters(): Formatters {
  const { regionalFormat } = useSettings().general;
  const { dates, numbers } = regionalLocales(regionalFormat, useSystemPreferences());

  return useMemo(() => createFormatters(dates, numbers), [dates, numbers]);
}
