import { useRouter } from "@tanstack/react-router";
import { useSyncExternalStore } from "react";

import { lastEntry } from "./lastEntry";

/** Back and forward through the pages the user has visited, for the title bar's buttons. */
export function useNavigationHistory() {
  const { history } = useRouter();

  // The browser does not say whether Forward is possible, so it is worked out from where the current
  // page sits among those opened. The snapshot is a string so that React can compare it by value.
  const position = useSyncExternalStore(
    (onChange) => history.subscribe(onChange),
    () => `${history.location.state.__TSR_index}/${lastEntry(history)}`,
  );
  const [index = 0, last = 0] = position.split("/").map(Number);

  return {
    canGoBack: index > 0,
    canGoForward: index < last,
    onBack: () => {
      history.back();
    },
    onForward: () => {
      history.forward();
    },
  };
}
