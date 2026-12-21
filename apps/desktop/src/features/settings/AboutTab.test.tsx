import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { mockIPC } from "@tauri-apps/api/mocks";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { toast } from "sonner";
import { z } from "zod";

import { Toaster } from "@/components/Toaster";
import { expectNoAccessibilityViolations } from "@/test/axe";

import { AboutTab } from "./AboutTab";
import licenses from "./licenses.gen.json";
import notices from "./notices.gen.json";

import "@/styles/global.css";

function startApp(platform: "windows" | "linux" = "windows", { failSystemInfo = 0 } = {}) {
  Object.assign(globalThis, { isTauri: true });
  let systemInfoFailuresLeft = failSystemInfo;
  const calls: { command: string; payload: unknown }[] = [];
  let clipboard = "";
  mockIPC(
    (command, payload) => {
      calls.push({ command, payload });
      if (command === "app_info") {
        return {
          name: "Arden Code",
          version: "0.1.0",
          commit: "abc123def456",
          buildDate: "2026-09-30",
        };
      }
      if (command === "get_system_info") {
        if (systemInfoFailuresLeft > 0) {
          systemInfoFailuresLeft -= 1;
          throw JSON.stringify({
            code: "ARD-APP-001",
            messageKey: "errors.ARD-APP-001",
            details: "the system could not be read",
          });
        }
        return platform === "linux"
          ? {
              systemName: "Linux",
              system: "Ubuntu 24.04.5 LTS (Linux 6.8.0-45-generic)",
              webEngineName: "WebKitGTK",
              webEngine: "2.52.6",
            }
          : {
              systemName: "Windows",
              system: "Windows 11 24H2 (build 26100.1234)",
              webEngineName: "WebView2",
              webEngine: "130.0.2849.80",
            };
      }
      if (command === "plugin:clipboard-manager|write_text") {
        clipboard = z.object({ text: z.string() }).parse(payload).text;
      }
      return null;
    },
    { shouldMockEvents: true },
  );
  return { calls, clipboard: () => clipboard };
}

function renderTab() {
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

describe("About", () => {
  it("shows the logo, the version, the build, and the Windows and WebView2 versions", async () => {
    startApp();
    renderTab();

    expect(await screen.findByText("0.1.0")).toBeVisible();
    expect(screen.getByText("abc123def456 (2026-09-30)")).toBeVisible();
    expect(await screen.findByText("Windows 11 24H2 (build 26100.1234)")).toBeVisible();
    expect(screen.getByText("130.0.2849.80")).toBeVisible();
    expect(screen.getByRole("img", { name: "Arden Code" })).toBeVisible();
  });

  it("says it is reading the details while they come", async () => {
    startApp();
    renderTab();

    expect(screen.getByRole("status")).toHaveTextContent("Reading the build and system details…");
    await screen.findByText("130.0.2849.80");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says so when the system details could not be read, and reads them again on request", async () => {
    startApp("windows", { failSystemInfo: 1 });
    const user = userEvent.setup();
    renderTab();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Something unexpected went wrong inside Arden Code.");
    expect(screen.queryByRole("status")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByText("130.0.2849.80")).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("copies the system information as plain text", async () => {
    const app = startApp();
    const user = userEvent.setup();
    renderTab();
    await screen.findByText("130.0.2849.80");

    await user.click(screen.getByRole("button", { name: "Copy system info" }));

    await waitFor(() => {
      expect(app.clipboard()).toBe(
        [
          "Arden Code 0.1.0",
          "Build: abc123def456 (2026-09-30)",
          "Windows: Windows 11 24H2 (build 26100.1234)",
          "WebView2: 130.0.2849.80",
        ].join("\n"),
      );
    });
    expect(await screen.findByText("System information copied")).toBeInTheDocument();
  });

  it("names Linux and WebKitGTK on Linux, in the facts and in the copy", async () => {
    const app = startApp("linux");
    const user = userEvent.setup();
    renderTab();

    expect(await screen.findByText("Ubuntu 24.04.5 LTS (Linux 6.8.0-45-generic)")).toBeVisible();
    expect(screen.getByText("Linux")).toBeVisible();
    expect(screen.getByText("WebKitGTK")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Copy system info" }));

    await waitFor(() => {
      expect(app.clipboard()).toBe(
        [
          "Arden Code 0.1.0",
          "Build: abc123def456 (2026-09-30)",
          "Linux: Ubuntu 24.04.5 LTS (Linux 6.8.0-45-generic)",
          "WebKitGTK: 2.52.6",
        ].join("\n"),
      );
    });
  });

  it("cannot copy before the information is there", () => {
    Object.assign(globalThis, { isTauri: true });
    mockIPC(() => new Promise(() => {}), { shouldMockEvents: true });
    renderTab();

    expect(screen.getByRole("button", { name: "Copy system info" })).toBeDisabled();
  });

  it("asks for a bug report to be opened, on Report a bug", async () => {
    const app = startApp();
    const user = userEvent.setup();
    renderTab();

    await user.click(await screen.findByRole("button", { name: "Report a bug" }));

    await waitFor(() => {
      expect(app.calls.filter((call) => call.command === "open_bug_report")).toHaveLength(1);
    });
  });

  it("opens the release notes and the privacy statement in the browser", async () => {
    const app = startApp();
    const user = userEvent.setup();
    renderTab();

    await user.click(await screen.findByRole("button", { name: "Release notes" }));
    await user.click(screen.getByRole("button", { name: "Read the privacy statement" }));

    await waitFor(() => {
      expect(
        app.calls
          .filter((call) => call.command === "open_project_page")
          .map((call) => call.payload),
      ).toEqual([{ page: "releases" }, { page: "privacy" }]);
    });
  });

  it("says that it collects nothing, that it is MIT licensed, and that it is not affiliated", async () => {
    startApp();
    renderTab();

    expect(await screen.findByText("Arden Code collects nothing.")).toBeVisible();
    expect(screen.getByRole("heading", { name: "MIT license" })).toBeVisible();
    expect(screen.getByText(/^MIT License/)).toBeVisible();
    expect(screen.getByText(/Permission is hereby granted, free of charge/)).toBeVisible();
    expect(
      screen.getByText("Arden Code is not affiliated with Anthropic or OpenAI."),
    ).toBeVisible();
  });
});

/** The texts of the license and notice files, each kept once. */
const texts: Record<string, string> = notices;

/** The texts of a package's license and notice files, from the generated list. */
function noticesOf(name: string, kind: "npm" | "crate") {
  const item = licenses.find((entry) => entry.name === name && entry.kind === kind);
  return (item?.notices ?? []).map(({ text }) => texts[text]);
}

/**
 * Opens the licenses and hands over their search field, once it can take the focus: what a disclosure
 * holds is out of reach until the first frame of its opening has been drawn.
 */
async function openLicenses(user: UserEvent) {
  await user.click(await screen.findByText("Open-source licenses"));
  const search = await screen.findByRole("searchbox", { name: "Search packages" });
  await waitFor(() => {
    search.focus();
    expect(search).toHaveFocus();
  });
  return search;
}

describe("About → open-source licenses", () => {
  it("come with the license and notice files each package ships (F-201)", () => {
    expect(noticesOf("react", "npm").join()).toContain("Permission is hereby granted");
    expect(noticesOf("tauri", "crate").join()).toContain("Apache License");
    for (const item of licenses) {
      expect(item.license, `${item.name} has a license`).not.toBe("");
      expect(item.version).toMatch(/^\d/u);
      for (const { text } of item.notices) expect(Object.hasOwn(texts, text)).toBe(true);
    }
  });

  it("are read the first time they are opened, and then counted (F-371)", async () => {
    startApp();
    const user = userEvent.setup();
    renderTab();
    const summary = await screen.findByText("Open-source licenses");

    expect(screen.queryAllByRole("row", { hidden: true })).toHaveLength(0);
    await user.click(summary);

    expect(
      await screen.findByText(`${licenses.length} open-source packages.`, { exact: false }),
    ).toBeVisible();
    expect(screen.getAllByRole("row")).toHaveLength(100 + 1);
  });

  it("are shown a hundred at a time (F-371)", async () => {
    startApp();
    const user = userEvent.setup();
    renderTab();
    await user.click(await screen.findByText("Open-source licenses"));
    await screen.findAllByRole("row");

    await user.click(screen.getByRole("button", { name: "Show 100 more" }));

    expect(screen.getAllByRole("row")).toHaveLength(200 + 1);
  });

  it("can be searched, and are shown from the start again when the search is cleared", async () => {
    startApp();
    const user = userEvent.setup();
    renderTab();
    const search = await openLicenses(user);

    await user.type(search, "react-dom");
    const [, firstMatch] = screen.getAllByRole("row");
    if (!firstMatch) throw new Error("there is no row for the package");
    expect(within(firstMatch).getByText(/react-dom/u)).toBeVisible();
    expect(screen.queryByRole("button", { name: /^Show \d+ more$/u })).toBeNull();

    await user.clear(search);
    expect(screen.getAllByRole("row")).toHaveLength(100 + 1);
  });

  it("show the license a package ships when it is opened (F-201)", async () => {
    startApp();
    const user = userEvent.setup();
    renderTab();
    await user.type(await openLicenses(user), "react-dom");
    const [, row] = screen.getAllByRole("row");
    if (!row) throw new Error("there is no row for the package");

    await user.click(within(row).getByText("MIT"));

    expect(await within(row).findByText(/Permission is hereby granted/u)).toBeVisible();
    expect(within(row).getByText("LICENSE")).toBeVisible();
  });

  it("say when a package ships no license file of its own", async () => {
    startApp();
    const user = userEvent.setup();
    renderTab();
    await user.type(await openLicenses(user), "webview2-com-sys");
    const [, row] = screen.getAllByRole("row");
    if (!row) throw new Error("there is no row for the package");

    expect(within(row).getByText("The package has no license file.")).toBeVisible();
  });

  it("say so when nothing matches", async () => {
    startApp();
    const user = userEvent.setup();
    renderTab();

    await user.type(await openLicenses(user), "zzzzzzzz");

    expect(await screen.findByText("No package matches.")).toBeVisible();
  });
});

describe("About", () => {
  it("has no accessibility violations, also with the licenses open", async () => {
    startApp();
    const user = userEvent.setup();
    const { container } = renderTab();
    await screen.findByText("130.0.2849.80");
    await expectNoAccessibilityViolations(container);

    await user.click(screen.getByText("Open-source licenses"));
    await screen.findAllByRole("row");

    await expectNoAccessibilityViolations(container);
  });
});
