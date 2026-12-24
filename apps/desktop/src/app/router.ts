import type { QueryClient } from "@tanstack/react-query";
import { createRouter, type RouterHistory } from "@tanstack/react-router";

import { RouteError } from "@/components/RouteError";
import { countEntries } from "@/lib/lastEntry";

import { routeTree } from "../routeTree.gen";

export interface RouterContext {
  queryClient: QueryClient;
  canRestoreSession: () => boolean;
}

export function createAppRouter(queryClient: QueryClient, history?: RouterHistory) {
  let navigated = false;
  const router = createRouter({
    routeTree,
    context: { queryClient, canRestoreSession: () => !navigated },
    ...(history ? { history } : {}),
    defaultPreload: "intent",
    // Each page has its own boundary, so a failing page leaves the title bar and sidebar working.
    defaultErrorComponent: RouteError,
  });
  countEntries(router.history);
  // Going Back to the welcome page is a choice too. Remember the first move for this launch.
  const stop = router.history.subscribe(() => {
    navigated = true;
    stop();
  });
  return router;
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
