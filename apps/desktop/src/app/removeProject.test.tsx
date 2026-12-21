import { createMemoryHistory } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { page } from "vitest/browser";

import { useDraftsStore } from "@/state/drafts";
import { useLayoutStore } from "@/state/layout";
import { useOverlayStore } from "@/state/overlays";
import { animationsDone, expectFadesOutWithItsWords } from "@/test/animations";
import { expectNoAccessibilityViolations } from "@/test/axe";
import { archivedAt, folderProject, sessionNamed, startSessionsRust } from "@/test/sessions";

import { App } from "./App";

import "@/styles/global.css";

const work = folderProject("work", "arden-code", true);

/** Rust with a Playground session and three in arden-code, one of them archived. */
async function withProject(entry = "/") {
  const rust = startSessionsRust({
    folders: [work],
    sessions: [
      sessionNamed("s1", "Try a prompt"),
      sessionNamed("s2", "Fix login", "work"),
      sessionNamed("s3", "Write the docs", "work"),
      { ...sessionNamed("s4", "Old plan", "work"), archivedAt },
    ],
  });
  const user = userEvent.setup();
  render(<App history={createMemoryHistory({ initialEntries: [entry] })} />);
  await screen.findByRole("link", { name: "Fix login" });
  return { rust, user };
}

const sidebar = () => screen.getByRole("complementary", { name: "Sidebar" });

async function askToRemove(user: ReturnType<typeof userEvent.setup>) {
  await user.click(within(sidebar()).getByRole("button", { name: "Actions for arden-code" }));
  const item = await screen.findByRole("menuitem", { name: "Remove project…" });
  await animationsDone(await screen.findByRole("menu"));
  await user.click(item);
  return screen.findByRole("alertdialog", { name: "Remove “arden-code”?" });
}

beforeEach(async () => {
  await page.viewport(1280, 800);
  useLayoutStore.setState(useLayoutStore.getInitialState());
  useOverlayStore.setState(useOverlayStore.getInitialState());
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
});

describe("Removing a project", () => {
  it("fades out as it closes, with what it says still in it", async () => {
    const { user } = await withProject();

    await expectFadesOutWithItsWords(user, await askToRemove(user));
  });

  it("is offered for a folder project, and not for the Playground", async () => {
    await withProject();

    expect(
      within(sidebar()).getByRole("button", { name: "Actions for arden-code" }),
    ).toBeInTheDocument();
    expect(within(sidebar()).queryByRole("button", { name: "Actions for Playground" })).toBeNull();
  });

  it("asks first, saying how many sessions go, archived ones included", async () => {
    const { rust, user } = await withProject();

    const question = await askToRemove(user);

    expect(question).toHaveTextContent(
      "Its 3 sessions, including 1 archived, will be deleted. Claude Code keeps its own copies of its conversations. The folder itself stays.",
    );
    await waitFor(() => {
      expect(within(question).getByRole("button", { name: "Cancel" })).toHaveFocus();
    });
    await user.click(within(question).getByRole("button", { name: "Cancel" }));
    expect(rust.callsTo("remove_project")).toEqual([]);
  });

  it("removes the project and its sessions once confirmed", async () => {
    const { rust, user } = await withProject();

    const question = await askToRemove(user);
    await user.click(within(question).getByRole("button", { name: "Remove project" }));

    await waitFor(() => {
      expect(rust.callsTo("remove_project")).toEqual([{ projectId: "work" }]);
    });
    await waitFor(() => {
      expect(within(sidebar()).queryByRole("heading", { name: "arden-code" })).toBeNull();
    });
    expect(within(sidebar()).getByRole("link", { name: "Try a prompt" })).toBeVisible();
    expect(await screen.findByText("Project removed")).toBeInTheDocument();
  });

  it("forgets the drafts of its sessions, archived ones included, and keeps the others (#289)", async () => {
    const { user } = await withProject();
    const drafts = useDraftsStore.getState();
    drafts.setText("s1", "Try another");
    drafts.setText("s2", "Fix logout too");
    drafts.setUltrathink("s4", true);

    const question = await askToRemove(user);
    await user.click(within(question).getByRole("button", { name: "Remove project" }));

    expect(await screen.findByText("Project removed")).toBeInTheDocument();
    expect(useDraftsStore.getState().texts).toEqual({ s1: "Try another" });
    expect(useDraftsStore.getState().ultrathink).toEqual({});
  });

  it("goes to the welcome state when the open session was in it", async () => {
    const { user } = await withProject("/session/s2");
    await screen.findByRole("heading", { level: 1, name: "Fix login" });

    const question = await askToRemove(user);
    await user.click(within(question).getByRole("button", { name: "Remove project" }));

    expect(
      await screen.findByRole("heading", { level: 1, name: /What should the Demo agent work on/ }),
    ).toBeVisible();
  });

  it("is in the menu of a right click on the project's name", async () => {
    const { user } = await withProject();

    await user.pointer({
      keys: "[MouseRight]",
      target: within(sidebar()).getByRole("heading", { name: "arden-code" }),
    });

    const item = await screen.findByRole("menuitem", { name: "Remove project…" });
    await waitFor(() => {
      expect(item).toBeVisible();
    });
  });

  it("gives the focus back to the project's … button when cancelled, and to New session once removed", async () => {
    const { user } = await withProject();
    const actions = within(sidebar()).getByRole("button", { name: "Actions for arden-code" });

    let question = await askToRemove(user);
    await user.click(within(question).getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(actions).toHaveFocus();
    });

    question = await askToRemove(user);
    await user.click(within(question).getByRole("button", { name: "Remove project" }));
    await waitFor(() => {
      expect(within(sidebar()).getByRole("button", { name: "New session" })).toHaveFocus();
    });
  });

  it("gives the focus back to the project's … button when the project could not be removed (#324)", async () => {
    const rust = startSessionsRust({
      folders: [work],
      sessions: [sessionNamed("s2", "Fix login", "work")],
      failing: { remove_project: "ARD-AGT-001" },
    });
    const user = userEvent.setup();
    render(<App history={createMemoryHistory({ initialEntries: ["/"] })} />);
    await screen.findByRole("link", { name: "Fix login" });
    const actions = within(sidebar()).getByRole("button", { name: "Actions for arden-code" });

    const question = await askToRemove(user);
    await user.click(within(question).getByRole("button", { name: "Remove project" }));

    expect(await screen.findByText(/ARD-AGT-001/)).toBeInTheDocument();
    expect(rust.callsTo("remove_project")).toHaveLength(1);
    await waitFor(() => {
      expect(actions).toHaveFocus();
    });
  });

  it("has no accessibility violations while it asks", async () => {
    const { user } = await withProject();

    await animationsDone(await askToRemove(user));

    await expectNoAccessibilityViolations(document.body);
  });
});
