import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { mockIPC } from "@tauri-apps/api/mocks";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { Toaster } from "@/components/Toaster";
import { pendingCrashesQuery } from "@/ipc/queries";
import { animationsDone } from "@/test/animations";
import { expectNoAccessibilityViolations } from "@/test/axe";
import { settled } from "@/test/settled";

import { CrashRecovery } from "./CrashRecovery";

import "@/styles/global.css";

function startApp({
  crashes = ["crash-1.json"],
  failAcknowledging = false,
}: { crashes?: string[]; failAcknowledging?: boolean } = {}) {
  Object.assign(globalThis, { isTauri: true });
  const calls: string[] = [];
  mockIPC(
    (command, payload) => {
      calls.push(command);
      if (command === "acknowledge_crashes") {
        acknowledged.push(payload);
        if (failAcknowledging) {
          throw JSON.stringify({
            code: "ARD-LOG-003",
            messageKey: "errors.ARD-LOG-003",
            details: "the folder is read-only",
          });
        }
      }
      if (command === "pending_crashes") return crashes;
      if (command === "export_diagnostics") return "C:\\Users\\Ada\\diagnostics.zip";
      return null;
    },
    { shouldMockEvents: true },
  );
  return calls;
}

function renderRecovery() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <CrashRecovery />
      <Toaster />
    </QueryClientProvider>,
  );
  return client;
}

/** What each acknowledgement said was shown. */
let acknowledged: unknown[] = [];

beforeEach(() => {
  acknowledged = [];
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
});

describe("Crash recovery", () => {
  it("asks nothing when the last run ended well", async () => {
    startApp({ crashes: [] });
    const client = renderRecovery();

    await waitFor(() => {
      expect(client.getQueryState(pendingCrashesQuery.queryKey)?.status).toBe("success");
    });
    await settled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("offers to export diagnostics after a crash, with Not now in front", async () => {
    startApp();
    renderRecovery();

    const dialog = await screen.findByRole("alertdialog", {
      name: "Arden Code closed unexpectedly",
    });
    await animationsDone(dialog);
    expect(within(dialog).getByRole("button", { name: "Not now" })).toHaveFocus();
    await expectNoAccessibilityViolations(document.body);
  });

  it("exports, marks the crash as seen, and says where the file went", async () => {
    const calls = startApp();
    const user = userEvent.setup();
    renderRecovery();
    const dialog = await screen.findByRole("alertdialog");
    await animationsDone(dialog);

    await user.click(within(dialog).getByRole("button", { name: "Export diagnostics" }));

    await screen.findByText(/^Diagnostics exported to C:/);
    // The dialog closing is a second chance to acknowledge: once it is gone, both have had theirs.
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    await settled();
    expect(acknowledged).toEqual([{ shown: ["crash-1.json"] }]);
    expect(calls).toContain("export_diagnostics");
  });

  it("marks the crash as seen on Not now, and exports nothing", async () => {
    const calls = startApp();
    const user = userEvent.setup();
    renderRecovery();
    const dialog = await screen.findByRole("alertdialog");
    await animationsDone(dialog);

    await user.click(within(dialog).getByRole("button", { name: "Not now" }));

    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    await settled();
    expect(acknowledged).toEqual([{ shown: ["crash-1.json"] }]);
    expect(calls).not.toContain("export_diagnostics");
  });

  it("marks the crash as seen on Esc too", async () => {
    startApp();
    const user = userEvent.setup();
    renderRecovery();
    await screen.findByRole("alertdialog");

    await user.keyboard("{Escape}");

    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    await settled();
    expect(acknowledged).toEqual([{ shown: ["crash-1.json"] }]);
  });

  it("says when it cannot remember the crash was seen, and asks no more this run", async () => {
    startApp({ failAcknowledging: true });
    const user = userEvent.setup();
    renderRecovery();
    const dialog = await screen.findByRole("alertdialog", {
      name: "Arden Code closed unexpectedly",
    });
    await animationsDone(dialog);

    await user.click(within(dialog).getByRole("button", { name: "Not now" }));

    await screen.findByText(/ARD-LOG-003/u);
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    expect(screen.getAllByText(/ARD-LOG-003/u)).toHaveLength(1);
  });
});
