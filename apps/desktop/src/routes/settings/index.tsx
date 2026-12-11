import { createFileRoute, redirect } from "@tanstack/react-router";

/** /settings opens the General tab. */
export const Route = createFileRoute("/settings/")({
  beforeLoad: () => {
    throw redirect({ to: "/settings/$tab", params: { tab: "general" } });
  },
});
