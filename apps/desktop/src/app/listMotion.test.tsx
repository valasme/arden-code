import { createMemoryHistory } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { ChangedFile, InstalledPlugin, PermissionRule, Skill } from "@/ipc/bindings";
import { closing } from "@/lib/motion";
import { useLayoutStore } from "@/state/layout";
import { useOverlayStore } from "@/state/overlays";
import { animationsDone, catchFadeOut, frameDrawn } from "@/test/animations";
import { expectNoAccessibilityViolations } from "@/test/axe";
import { motionByTheFrame } from "@/test/motionByTheFrame";
import { folderProject, sessionNamed, startSessionsRust } from "@/test/sessions";
import { sizeWindow } from "@/test/windowSize";

import { App } from "./App";

import "@/styles/global.css";

type Options = Parameters<typeof startSessionsRust>[0];

/** Opens the app at a page of the main view, with the content the fake Rust has. */
async function openPage(at: string, options: Options) {
  const rust = startSessionsRust({ reduceMotion: "off", ...options });
  const user = userEvent.setup();
  render(<App history={createMemoryHistory({ initialEntries: [at] })} />);
  await screen.findByRole("main");
  return { rust, user };
}

const list = (name: string) => screen.findByRole("list", { name });

/** The row of a list that shows `text`, whether it stays or is on its way out. */
function rowOf(rows: HTMLElement, text: string): HTMLElement {
  const row = [...rows.querySelectorAll<HTMLElement>(":scope > li")].find((each) =>
    each.textContent?.includes(text),
  );
  if (!row) throw new Error(`no row ${text}`);
  return row;
}

/** Where a row is drawn, in pixels under the top of its list. */
const topOf = (row: HTMLElement) =>
  row.getBoundingClientRect().top - (row.parentElement?.getBoundingClientRect().top ?? 0);

/** What `look` sees on each frame until `done`, for `most` milliseconds at most. */
async function eachFrame<T>(look: () => T, done: (seen: T) => boolean, most = 5000): Promise<T[]> {
  const seen: T[] = [];
  const end = performance.now() + most;
  while (performance.now() < end) {
    // oxlint-disable-next-line no-await-in-loop -- one look on each frame
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const now = look();
    seen.push(now);
    if (done(now)) break;
  }
  return seen;
}

/** Notes, from now on, each row of a list that is on its way: Motion draws a move in its style. */
function movesIn(rows: HTMLElement): () => string[] {
  const moved = new Set<string>();
  const observer = new MutationObserver((changes) => {
    for (const { target, oldValue } of changes) {
      if (!(target instanceof HTMLElement) || target.parentElement !== rows) continue;
      if (target.getAttribute("style") !== oldValue)
        moved.add(
          `${target.querySelector("h2, code")?.textContent}: ${oldValue} -> ${target.getAttribute("style")}`,
        );
    }
  });
  observer.observe(rows, { subtree: true, attributeFilter: ["style"], attributeOldValue: true });
  onTestFinished(() => {
    observer.disconnect();
  });
  return () => [...moved];
}

/** Waits until a move that just started would have been drawn. */
async function someFrames() {
  for (let frame = 0; frame < 4; frame += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one frame after the other
    await frameDrawn();
  }
}

/** The rows of a list that stay, each by the name in it. */
const namesIn = (rows: HTMLElement, name = "h2, code") =>
  [...rows.querySelectorAll<HTMLElement>(":scope > li:not([inert])")].map(
    (row) => row.querySelector(name)?.textContent,
  );

beforeEach(async () => {
  await sizeWindow(1280, 800);
  useLayoutStore.setState(useLayoutStore.getInitialState());
  useOverlayStore.setState(useOverlayStore.getInitialState());
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
  document.documentElement.removeAttribute("data-motion");
});

const archived = (id: string, title: string, day: string) => ({
  ...sessionNamed(id, title),
  archivedAt: `2026-10-${day}T12:00:00Z`,
});

/** The archived sessions "Older plans", "Old work" and "First try", in that order. */
async function openArchived(options: Options = {}) {
  const opened = await openPage("/archived", {
    sessions: [
      archived("session-1", "First try", "01"),
      archived("session-2", "Old work", "02"),
      archived("session-3", "Older plans", "03"),
    ],
    ...options,
  });
  const rows = await list("Archived sessions");
  await animationsDone(document.body);
  return { ...opened, rows };
}

describe("A row that leaves its list (ADR 0110)", () => {
  it("fades and closes in place, inert at once, and what is under it follows", async () => {
    const { user, rows } = await openArchived();
    const leaving = rowOf(rows, "Old work");
    const under = rowOf(rows, "First try");
    const [from, to] = [topOf(under), topOf(leaving)];
    const fades = catchFadeOut(() => (leaving.isConnected ? leaving : null));
    motionByTheFrame();

    await user.click(within(leaving).getByRole("button", { name: "Unarchive" }));

    const fade = await fades.first();
    expect(fade).toMatchObject({
      opacity: [1, 0],
      duration: closing.duration * 1000,
      inert: true,
      hidden: true,
    });
    const tops = await eachFrame(
      () => topOf(under),
      () => !leaving.isConnected,
    );
    expect(
      tops.some((top) => top < from && top > to),
      `on its way from ${from} to ${to}: ${tops.join(", ")}`,
    ).toBe(true);
    await waitFor(() => {
      expect(topOf(under)).toBe(to);
    });
    await expectNoAccessibilityViolations(document.body);
  });

  it("gives the focus to the row that takes its place, before it is gone", async () => {
    const { user, rows } = await openArchived();
    const leaving = rowOf(rows, "Old work");
    const fades = catchFadeOut(() => (leaving.isConnected ? leaving : null));

    await user.click(within(leaving).getByRole("button", { name: "Unarchive" }));

    await fades.first();
    expect(
      within(rowOf(rows, "First try")).getByRole("button", { name: "Unarchive" }),
    ).toHaveFocus();
  });

  it("gives the focus to the row before it when it was the last, and to the title when it was the only one", async () => {
    const { user, rows } = await openArchived();

    await user.click(within(rowOf(rows, "First try")).getByRole("button", { name: "Unarchive" }));
    await waitFor(() => {
      expect(
        within(rowOf(rows, "Old work")).getByRole("button", { name: "Unarchive" }),
      ).toHaveFocus();
    });
    await user.click(within(rowOf(rows, "Older plans")).getByRole("button", { name: "Unarchive" }));
    await user.click(within(rowOf(rows, "Old work")).getByRole("button", { name: "Unarchive" }));

    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
    });
  });

  it("gives the focus on when a question asked about it, which is closing", async () => {
    const { user, rows } = await openArchived();

    await user.click(within(rowOf(rows, "Old work")).getByRole("button", { name: "Delete…" }));
    const question = await screen.findByRole("alertdialog");
    await user.click(within(question).getByRole("button", { name: "Delete session" }));

    await waitFor(() => {
      expect(
        within(rowOf(rows, "First try")).getByRole("button", { name: "Unarchive" }),
      ).toHaveFocus();
    });
    await animationsDone(document.body);
    expect(document.activeElement).not.toBe(document.body);
  });

  it("leaves the focus where it is when it is elsewhere", async () => {
    const { user, rows } = await openArchived();
    await user.click(within(rowOf(rows, "Old work")).getByRole("button", { name: "Unarchive" }));
    const settings = screen.getByRole("link", { name: /^Settings/ });
    settings.focus();

    await waitFor(() => {
      expect(rows.children).toHaveLength(2);
    });
    expect(settings).toHaveFocus();
  });

  it("shows that none is left once the last one has closed", async () => {
    const { user, rows } = await openArchived({
      sessions: [archived("session-1", "Old work", "01")],
    });
    const none = "No archived sessions.";
    await user.click(within(rowOf(rows, "Old work")).getByRole("button", { name: "Unarchive" }));

    const seen = await eachFrame(
      () => ({
        rows: rows.children.length,
        none: screen.queryByText(none)?.checkVisibility() ?? false,
      }),
      (now) => now.none,
    );
    expect(seen.filter((now) => now.rows > 0 && now.none)).toEqual([]);
    expect(seen.at(-1)).toEqual({ rows: 0, none: true });
  });
});

const plugin = (name: string): InstalledPlugin => ({
  agent: "claude",
  id: `${name}@acme`,
  name,
  marketplace: "acme",
  scope: "user",
  projectPath: null,
  version: "1.0.0",
  enabled: true,
  errors: [],
});

const market = (name: string) => ({ agent: "claude" as const, name, source: `acme/${name}` });

const allow = (rule: string): PermissionRule => ({
  behavior: "allow",
  rule,
  scope: "user",
  path: "C:\\Users\\me\\.claude\\settings.json",
});

const skill = (name: string, tokens: number | null): Skill => ({
  name,
  source: "personal",
  plugin: null,
  tokens,
  state: tokens === null ? "off" : "on",
  setIn: null,
});

const billing = folderProject("project-1", "billing-api", true);

describe("A row of each list on a page (ADR 0110)", () => {
  it("closes when its plugin is uninstalled, and gives the focus to the next", async () => {
    const installedPlugins = ["deploy", "notes", "superpowers"].map(plugin);
    const { user } = await openPage("/plugins/installed", {
      installedPlugins,
      pluginChange: () => {
        installedPlugins.splice(1, 1);
        return { message: "Uninstalled", sessionsWaiting: false, shownCommand: null };
      },
    });
    const rows = await list("Installed plugins");
    const leaving = rowOf(rows, "notes");
    const fades = catchFadeOut(() => (leaving.isConnected ? leaving : null));

    await user.click(within(leaving).getByRole("button", { name: "Uninstall notes" }));
    const question = await screen.findByRole("alertdialog");
    await user.click(within(question).getByRole("button", { name: "Uninstall" }));

    expect(await fades.first()).toMatchObject({ inert: true, hidden: true });
    await waitFor(() => {
      expect(rows.children).toHaveLength(2);
    });
    expect(rowOf(rows, "superpowers").contains(document.activeElement)).toBe(true);
  });

  it("closes when its marketplace is removed", async () => {
    const marketplaces = ["official", "ours"].map(market);
    const { user } = await openPage("/plugins/marketplaces", {
      marketplaces,
      pluginChange: () => {
        marketplaces.splice(0, 1);
        return { message: "Removed", sessionsWaiting: false, shownCommand: null };
      },
    });
    const rows = await list("Marketplaces");
    const leaving = rowOf(rows, "official");
    const fades = catchFadeOut(() => (leaving.isConnected ? leaving : null));

    await user.click(within(leaving).getByRole("button", { name: "Remove official" }));
    const question = await screen.findByRole("alertdialog");
    await user.click(within(question).getByRole("button", { name: "Remove" }));

    expect(await fades.first()).toMatchObject({ inert: true, hidden: true });
    await waitFor(() => {
      expect(rows.children).toHaveLength(1);
    });
  });

  it("opens in place when a rule is added, also the first of its list", async () => {
    let rules: PermissionRule[] = [];
    const { user } = await openPage(`/claude/permissions?project=${billing.id}`, {
      folders: [billing],
      permissionRules: () => ({ rules, broken: [] }),
      ruleAdded: () => {
        rules = [...rules, allow("Read")];
        return { kind: "added" };
      },
    });
    await screen.findByText("No allow rules.", { exact: false });
    motionByTheFrame();

    await user.type(screen.getByRole("textbox", { name: /Rule/ }), "Read{Enter}");

    const rows = await list("Allow rules");
    const row = rowOf(rows, "Read");
    const heights = await eachFrame(
      () => row.getBoundingClientRect().height,
      () => row.style.height === "auto",
    );
    const whole = heights.at(-1) ?? 0;
    expect(
      heights.some((height) => height > 0 && height < whole),
      `on its way to ${whole}: ${heights.join(", ")}`,
    ).toBe(true);

    rules = [];
    await user.click(within(row).getByRole("button", { name: /^Remove/ }));
    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
    });
  });

  it("slides to its new place when what it costs changes in a list sorted by that", async () => {
    let skills = [skill("tidy", 90), skill("deploy", 50), skill("greet", 10)];
    const { user } = await openPage(`/claude/skills?project=${billing.id}&sort=tokens`, {
      folders: [billing],
      skills: () => ({
        skills,
        listing: { total: 3, included: 3, tokens: 150 },
        broken: [],
      }),
    });
    const rows = await list("Skills");
    await animationsDone(document.body);
    const moving = rowOf(rows, "tidy");
    skills = [skill("tidy", null), skill("deploy", 50), skill("greet", 10)];
    motionByTheFrame();

    await user.click(within(moving).getByRole("radio", { name: "Off" }));

    const last = rowOf(rows, "greet").offsetTop;
    const places = await eachFrame(
      () => ({
        // Where it stands, and how far from there it is drawn.
        top: moving.offsetTop,
        off: new DOMMatrix(getComputedStyle(moving).transform).m42,
      }),
      ({ top, off }) => top >= last && off === 0,
    );
    expect(namesIn(rows)).toEqual(["deploy", "greet", "tidy"]);
    expect(
      places.some(({ top, off }) => top >= last && off < -1),
      `drawn above its new place first: ${JSON.stringify(places)}`,
    ).toBe(true);
  });
});

const file = (path: string): ChangedFile => ({
  path,
  oldPath: null,
  kind: "modified",
  added: 1,
  removed: 1,
  note: null,
  stagedOnly: false,
  body: { body: "lines", hunks: [] },
});

/** A session in a folder whose changed files are what `changed` holds each time they are read. */
async function openChanges(changed: () => ChangedFile[]) {
  useLayoutStore.getState().show("inspector", true);
  const opened = await openPage("/session/session-1", {
    folders: [billing],
    sessions: [sessionNamed("session-1", "Fix the build", billing.id)],
    changes: () => ({ state: "files", files: changed() }),
  });
  const rows = await list("Changed files");
  await animationsDone(document.body);
  return { ...opened, rows };
}

describe("A changed file (ADR 0110)", () => {
  it("closes when it is no longer changed, and opens in place when it is new, with the focus moved on", async () => {
    let files = ["a.rs", "b.rs", "c.rs"].map(file);
    const { rows } = await openChanges(() => files);
    const leaving = rowOf(rows, "b.rs");
    within(leaving).getByRole("button").focus();
    const fades = catchFadeOut(() => (leaving.isConnected ? leaving : null));
    files = ["a.rs", "c.rs", "d.rs"].map(file);
    motionByTheFrame();

    // As when the person comes back to the window: a click on Refresh would take the focus.
    globalThis.dispatchEvent(new Event("focus"));

    expect(await fades.first()).toMatchObject({ inert: true, hidden: true });
    expect(within(rowOf(rows, "c.rs")).getByRole("button")).toHaveFocus();
    const arriving = rowOf(rows, "d.rs");
    const heights = await eachFrame(
      () => arriving.getBoundingClientRect().height,
      () => arriving.style.height === "auto",
    );
    expect(heights.some((height) => height < (heights.at(-1) ?? 0))).toBe(true);
    await waitFor(() => {
      expect(rows.children).toHaveLength(3);
    });

    files = [];
    within(rowOf(rows, "a.rs")).getByRole("button").focus();
    globalThis.dispatchEvent(new Event("focus"));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Refresh" })).toHaveFocus();
    });
    expect(await screen.findByText("No uncommitted changes.")).toBeInTheDocument();
  });

  it("comes and goes at once among hundreds, and one that is open stays open", async () => {
    const many = Array.from({ length: 300 }, (_, index) => file(`src/file-${index + 100}.rs`));
    let files = many.slice(0, 100);
    const { user, rows } = await openChanges(() => files);
    await user.click(within(rowOf(rows, "file-105.rs")).getByRole("button"));
    files = many;

    globalThis.dispatchEvent(new Event("focus"));
    await waitFor(() => {
      expect(rows.children).toHaveLength(300);
    });
    expect([...rows.children].filter((row) => getComputedStyle(row).opacity !== "1")).toHaveLength(
      0,
    );
    expect(within(rowOf(rows, "file-105.rs")).getAllByRole("button")[0]).toHaveAttribute(
      "aria-expanded",
      "true",
    );

    files = many.slice(1);
    globalThis.dispatchEvent(new Event("focus"));
    await waitFor(() => {
      expect(rows.children).toHaveLength(299);
    });
  });

  it("gives the focus on in a list of hundreds too", async () => {
    let files = Array.from({ length: 300 }, (_, index) => file(`src/file-${index + 100}.rs`));
    const { rows } = await openChanges(() => files);
    within(rowOf(rows, "file-105.rs")).getByRole("button").focus();
    files = files.filter(({ path }) => path !== "src/file-105.rs");

    globalThis.dispatchEvent(new Event("focus"));

    await waitFor(() => {
      expect(rows.children).toHaveLength(299);
    });
    expect(within(rowOf(rows, "file-106.rs")).getByRole("button")).toHaveFocus();
  });
});

describe("The rows of a list stay still (ADR 0110)", () => {
  it("when the page first shows them", async () => {
    const { rust } = await openPage("/plugins/installed", {
      installedPlugins: ["deploy", "notes"].map(plugin),
      holding: ["installed_plugins"],
    });
    await screen.findByText("Reading the installed plugins…");
    rust.release("installed_plugins");

    const rows = await list("Installed plugins");
    const drawn = await eachFrame(
      () => [...rows.children].map((row) => getComputedStyle(row).opacity),
      () => false,
      200,
    );
    expect(drawn.flat().filter((opacity) => opacity !== "1")).toEqual([]);
  });

  it("while the search hides and shows them", async () => {
    const { user } = await openPage("/plugins/installed", {
      installedPlugins: ["deploy", "notes", "superpowers"].map(plugin),
    });
    const rows = await list("Installed plugins");
    await animationsDone(document.body);
    const moved = movesIn(rows);
    const search = screen.getByRole("searchbox", { name: "Search plugins" });

    await user.type(search, "note");
    expect([...rows.children].map((row) => row.querySelector("h2")?.textContent)).toEqual([
      "notes",
    ]);
    await user.clear(search);
    expect(namesIn(rows)).toEqual(["deploy", "notes", "superpowers"]);

    await someFrames();
    expect(moved()).toEqual([]);
  });

  it("when a read finds the same", async () => {
    const { rust } = await openPage(`/claude/permissions?project=${billing.id}`, {
      folders: [billing],
      permissionRules: () => ({ rules: [allow("Read"), allow("Bash(ls)")], broken: [] }),
    });
    const rows = await list("Allow rules");
    await animationsDone(document.body);
    const moved = movesIn(rows);
    const reads = () => rust.callsTo("claude_permission_rules").length;
    const before = reads();

    globalThis.dispatchEvent(new Event("focus"));

    await waitFor(() => {
      expect(reads()).toBeGreaterThan(before);
    });
    await someFrames();
    expect(moved()).toEqual([]);
  });

  it("with reduced motion, where a row goes at once", async () => {
    const { user, rows } = await openArchived({ reduceMotion: "on" });
    const under = rowOf(rows, "First try");
    const to = topOf(rowOf(rows, "Old work"));

    await user.click(within(rowOf(rows, "Old work")).getByRole("button", { name: "Unarchive" }));

    const tops = await eachFrame(
      () => topOf(under),
      () => rows.children.length === 2,
    );
    expect(new Set(tops).size, tops.join(", ")).toBeLessThanOrEqual(2);
    expect(topOf(under)).toBe(to);
  });
});
