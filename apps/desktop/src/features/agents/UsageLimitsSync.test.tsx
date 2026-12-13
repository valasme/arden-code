import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { emit } from "@tauri-apps/api/event";
import { mockIPC } from "@tauri-apps/api/mocks";
import { render, waitFor } from "@testing-library/react";

import type { UsageLimits } from "@/ipc/bindings";
import { usageLimitsQuery } from "@/ipc/queries";

import { UsageLimitsSync } from "./UsageLimitsSync";

const reported: UsageLimits = {
  report: "reported",
  windows: [{ kind: "fiveHour", percent: 57, resetsAt: null, status: "allowed" }],
};

/** The page with Rust's usage limits `current`, and `failing`, a command that fails. */
function start(current: UsageLimits = { report: "unknown", windows: [] }, failing?: string) {
  Object.assign(globalThis, { isTauri: true });
  const calls: { command: string; payload: unknown }[] = [];
  mockIPC(
    (command, payload) => {
      calls.push({ command, payload });
      if (command === failing) {
        throw JSON.stringify({
          code: "ARD-AGT-010",
          messageKey: "errors.ARD-AGT-010",
          details: null,
        });
      }
      if (command === "usage_limits") return current;
      return null;
    },
    { shouldMockEvents: true },
  );
  const queryClient = new QueryClient();
  render(
    <QueryClientProvider client={queryClient}>
      <UsageLimitsSync />
    </QueryClientProvider>,
  );
  return { calls, queryClient };
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
});

/** Whether the limits as they are were read, which the page does once it listens. */
const readOnceListening = (calls: { command: string; payload: unknown }[]) =>
  calls.some((call) => call.command === "usage_limits");

describe("Keeping the usage limits current", () => {
  it("keeps the usage limits Claude Code reports", async () => {
    const { calls, queryClient } = start();
    await waitFor(() => {
      expect(readOnceListening(calls)).toBe(true);
    });

    await emit("usage-limits-changed", { limits: reported });

    await waitFor(() => {
      expect(queryClient.getQueryData(usageLimitsQuery.queryKey)).toEqual(reported);
    });
  });

  it("reads the limits as they are once it listens, so a change told before is not lost", async () => {
    const { calls, queryClient } = start(reported);

    await waitFor(() => {
      expect(queryClient.getQueryData(usageLimitsQuery.queryKey)).toEqual(reported);
    });
    expect(readOnceListening(calls)).toBe(true);
  });

  it("asks Claude Code again when the window comes back into focus", async () => {
    const { calls } = start();

    globalThis.dispatchEvent(new FocusEvent("focus"));

    await waitFor(() => {
      expect(
        calls.filter((call) => call.command === "refresh_usage_limits").map((c) => c.payload),
      ).toEqual([{ onFocus: true }]);
    });
  });

  it("logs a failed ask on focus, and tells the person nothing", async () => {
    const { calls } = start(reported, "refresh_usage_limits");

    globalThis.dispatchEvent(new FocusEvent("focus"));

    await waitFor(() => {
      expect(
        calls.some(
          (call) =>
            call.command === "log_from_ui" &&
            JSON.stringify(call.payload).includes("usage limits could not be asked for again"),
        ),
      ).toBe(true);
    });
    expect(document.querySelector("[data-sonner-toast]")).toBeNull();
  });
});
