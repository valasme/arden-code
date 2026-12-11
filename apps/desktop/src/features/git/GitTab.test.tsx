import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { mockIPC } from "@tauri-apps/api/mocks";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { Toaster } from "@/components/Toaster";
import type { GitCliDetection } from "@/ipc/bindings";
import { expectNoAccessibilityViolations } from "@/test/axe";

import { GitTab } from "./GitTab";

import "@/styles/global.css";

const git: GitCliDetection = {
  cli: "git",
  installed: true,
  path: String.raw`C:\Program Files\Git\cmd\git.exe`,
  version: "2.56.1",
  signedIn: null,
  installUrl: "https://git-scm.com/downloads",
};

const gh: GitCliDetection = {
  cli: "gh",
  installed: true,
  path: String.raw`C:\Program Files\GitHub CLI\gh.exe`,
  version: "2.106.0",
  signedIn: true,
  installUrl: "https://cli.github.com",
};

const glab: GitCliDetection = {
  cli: "glab",
  installed: false,
  path: null,
  version: null,
  signedIn: null,
  installUrl: "https://gitlab.com/gitlab-org/cli",
};

function startApp(detections: GitCliDetection[] | "fail" = [git, gh, glab]) {
  Object.assign(globalThis, { isTauri: true });
  const calls: { command: string; payload: unknown }[] = [];
  mockIPC((command, payload) => {
    calls.push({ command, payload });
    if (command === "detect_git_clis") {
      if (detections === "fail") {
        throw JSON.stringify({
          code: "ARD-PROC-001",
          messageKey: "errors.ARD-PROC-001",
          details: null,
        });
      }
      return detections;
    }
    return null;
  });
  return calls;
}

function renderTab() {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <GitTab />
      <Toaster />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
});

describe("Settings → Git (#227)", () => {
  it("shows Git with its version and where it is, and nothing about signing in", async () => {
    startApp();
    renderTab();

    const row = await screen.findByRole("region", { name: "Git" });

    expect(within(row).getByText("Installed")).toBeVisible();
    expect(within(row).getByText("2.56.1")).toBeVisible();
    expect(within(row).getByText(String.raw`C:\Program Files\Git\cmd\git.exe`)).toBeVisible();
    expect(within(row).queryByText("Account")).toBeNull();
    expect(within(row).queryByRole("button")).toBeNull();
  });

  it("lists the host CLIs under Code hosts, every one whatever is installed", async () => {
    startApp();
    renderTab();

    const hosts = await screen.findByRole("region", { name: "Code hosts" });

    expect(within(hosts).getByRole("region", { name: "GitHub CLI" })).toBeVisible();
    expect(within(hosts).getByRole("region", { name: "GitLab CLI" })).toBeVisible();
    expect(within(hosts).queryByRole("region", { name: "Git" })).toBeNull();
  });

  it("shows a host CLI that is signed in, with no account name", async () => {
    startApp();
    renderTab();

    const row = await screen.findByRole("region", { name: "GitHub CLI" });

    expect(within(row).getByText("2.106.0")).toBeVisible();
    expect(within(row).getByText("Signed in")).toBeVisible();
    expect(within(row).queryByText(/auth login/u)).toBeNull();
  });

  it.each([
    [gh, "GitHub CLI", "Open a terminal and run gh auth login."],
    [
      { ...glab, installed: true, path: "/usr/bin/glab", version: "1.48.0" },
      "GitLab CLI",
      "Open a terminal and run glab auth login.",
    ],
  ])(
    "says how to sign in when %s is signed out, without a sign-in of its own",
    async (found, name, hint) => {
      startApp([git, { ...found, signedIn: false }]);
      renderTab();

      const row = await screen.findByRole("region", { name });

      expect(within(row).getByText("Not signed in")).toBeVisible();
      expect(within(row).getByText(hint)).toBeVisible();
      expect(within(row).queryByRole("button")).toBeNull();
    },
  );

  it("says nothing about signing in when the host CLI's answer could not be read", async () => {
    startApp([git, { ...gh, signedIn: null }, glab]);
    renderTab();

    const row = await screen.findByRole("region", { name: "GitHub CLI" });

    expect(within(row).queryByText("Account")).toBeNull();
    expect(within(row).queryByText(/auth login/u)).toBeNull();
  });

  it("says when a program is not installed, and offers its page", async () => {
    const calls = startApp();
    const user = userEvent.setup();
    renderTab();
    const row = await screen.findByRole("region", { name: "GitLab CLI" });

    expect(within(row).getByText("Not installed")).toBeVisible();
    expect(
      within(row).getByText("GitLab CLI was not found. Install it, then look again."),
    ).toBeVisible();
    expect(within(row).queryByText("Version")).toBeNull();
    await user.click(within(row).getByRole("button", { name: "How to install GitLab CLI" }));

    await waitFor(() => {
      expect(
        calls.filter((call) => call.command === "open_link").map((call) => call.payload),
      ).toEqual([{ url: "https://gitlab.com/gitlab-org/cli", confirmed: false }]);
    });
  });

  it("looks again when asked, since the person may have installed something", async () => {
    const calls = startApp();
    const user = userEvent.setup();
    renderTab();
    await screen.findByRole("region", { name: "Git" });

    await user.click(screen.getByRole("button", { name: "Look again" }));

    await waitFor(() => {
      expect(
        calls.filter((call) => call.command === "detect_git_clis").map((call) => call.payload),
      ).toEqual([{ fresh: false }, { fresh: true }]);
    });
  });

  it("says why it could not look", async () => {
    startApp("fail");
    renderTab();

    // Said as an alert, so a screen reader announces it.
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("ARD-PROC-001");
    expect(alert).toBeVisible();
    expect(screen.queryByRole("region", { name: "Git" })).toBeNull();
  });

  it("has no accessibility violations", async () => {
    startApp([git, { ...gh, signedIn: false }, glab]);
    const { container } = renderTab();
    await screen.findByRole("region", { name: "Code hosts" });

    await expectNoAccessibilityViolations(container);
  });
});
