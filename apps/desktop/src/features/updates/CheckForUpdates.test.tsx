import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { mockIPC } from "@tauri-apps/api/mocks";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";

import { Toaster } from "@/components/Toaster";
import type { CheckResult, UpdateStatus } from "@/ipc/bindings";
import { AboutTab } from "@/features/settings/AboutTab";

import "@/styles/global.css";

function startApp(
  result: CheckResult | "fail",
  { held = false, status = { state: "idle" } }: { held?: boolean; status?: UpdateStatus } = {},
) {
  Object.assign(globalThis, { isTauri: true });
  const calls: string[] = [];
  /** Gives the answer to a check that is held. */
  let answer: (() => void) | undefined;
  mockIPC(
    (command) => {
      calls.push(command);
      if (command === "app_info") {
        return {
          name: "Arden Code",
          version: "0.1.0",
          commit: "abc123def456",
          buildDate: "2026-09-30",
        };
      }
      if (command === "get_system_info")
        return {
          systemName: "Windows",
          system: "Windows 11",
          webEngineName: "WebView2",
          webEngine: "130",
        };
      if (command === "get_update_status") return status;
      if (command === "check_for_updates" && held) {
        return new Promise((resolve) => {
          answer = () => {
            resolve(result);
          };
        });
      }
      if (command === "check_for_updates") {
        if (result === "fail") {
          throw JSON.stringify({
            code: "ARD-APP-001",
            messageKey: "errors.ARD-APP-001",
            details: null,
          });
        }
        return result;
      }
      return null;
    },
    { shouldMockEvents: true },
  );
  return { calls, answer: () => answer?.() };
}

function renderAbout() {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <AboutTab />
      <Toaster />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  toast.dismiss();
  Reflect.deleteProperty(globalThis, "isTauri");
});

describe("About → Check for updates", () => {
  it.each([
    ["upToDate", "Arden Code is up to date."],
    ["ready", "An update is ready. Restart Arden Code to install it."],
    ["unavailable", "Could not check for updates right now. Try again later."],
    ["rejected", "An update was found, but its signature is not valid, so it was not used."],
    ["busy", "Already looking for updates."],
  ] as const)("reports %s", async (result, message) => {
    const { calls } = startApp(result);
    const user = userEvent.setup();
    renderAbout();

    await user.click(await screen.findByRole("button", { name: "Check for updates" }));

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(calls.filter((call) => call === "check_for_updates")).toHaveLength(1);
  });

  it("says it is looking while the check goes on, and can be used again after", async () => {
    const rust = startApp("upToDate", { held: true });
    const user = userEvent.setup();
    renderAbout();

    await user.click(await screen.findByRole("button", { name: "Check for updates" }));

    const looking = await screen.findByRole("button", { name: "Looking for updates…" });
    expect(looking).toBeDisabled();

    rust.answer();
    await screen.findByText("Arden Code is up to date.");
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Check for updates" })).toBeEnabled();
    });
  });

  it("offers to restart into an update that is ready, without the status bar", async () => {
    const { calls } = startApp("upToDate", { status: { state: "ready", version: "0.2.0" } });
    const user = userEvent.setup();
    renderAbout();

    await user.click(await screen.findByRole("button", { name: "Restart to update to 0.2.0" }));

    await waitFor(() => {
      expect(calls).toContain("restart_to_update");
    });
  });

  it("offers the restart in the notice that says an update is ready", async () => {
    const { calls } = startApp("ready");
    const user = userEvent.setup();
    renderAbout();
    await user.click(await screen.findByRole("button", { name: "Check for updates" }));
    await screen.findByText("An update is ready. Restart Arden Code to install it.");

    await user.click(await screen.findByRole("button", { name: "Restart to update" }));

    await waitFor(() => {
      expect(calls).toContain("restart_to_update");
    });
  });

  it("shows the error code when the check itself fails", async () => {
    startApp("fail");
    const user = userEvent.setup();
    renderAbout();

    await user.click(await screen.findByRole("button", { name: "Check for updates" }));

    expect(await screen.findByText("Something went wrong (ARD-APP-001)")).toBeInTheDocument();
  });
});
