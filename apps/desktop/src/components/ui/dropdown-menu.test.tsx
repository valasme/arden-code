import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { page } from "vitest/browser";

import { animationsDone, holdMotion, menuClosed, moveOf, openMenu } from "@/test/animations";

import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "./dropdown-menu";

import "@/styles/global.css";

describe("DropdownMenuContent", () => {
  it("keeps a gap from the window's edge when it is moved to fit", async () => {
    const user = userEvent.setup();
    render(
      <div style={{ position: "fixed", left: 4, top: 4 }}>
        <DropdownMenu>
          <DropdownMenuTrigger>•••</DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-48">
            <DropdownMenuItem onChoose={() => {}}>
              A long enough item to be wider than its button
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>,
    );

    await user.click(screen.getByRole("button", { name: "•••" }));

    const menu = await screen.findByRole("menu");
    await animationsDone(menu);

    expect(menu.getBoundingClientRect().left).toBeGreaterThanOrEqual(8);
  });
});

/** A menu whose only item opens a dialog. */
function Renaming() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger>•••</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem
            onChoose={() => {
              setOpen(true);
            }}
          >
            Rename
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogTitle>Rename session</DialogTitle>
          <DialogDescription>Give the session a name.</DialogDescription>
          <input aria-label="Name" />
        </DialogContent>
      </Dialog>
    </>
  );
}

describe("A menu that closes", () => {
  it("gives the focus back and then does what was chosen, as it starts to close", async () => {
    const user = userEvent.setup();
    const focusedThen: (Element | null)[] = [];
    render(
      <DropdownMenu>
        <DropdownMenuTrigger>•••</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem
            onChoose={() => {
              focusedThen.push(document.activeElement);
            }}
          >
            Rename
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    const menu = await openMenu(user, "•••");
    await holdMotion();

    await user.click(screen.getByRole("menuitem", { name: "Rename" }));

    const closing = await moveOf(menu);
    const trigger = screen.getByRole("button", { name: "•••" });
    expect(focusedThen).toEqual([trigger]);
    // What fades out can no longer be pressed.
    expect(menu).toHaveAttribute("inert");

    closing.end();
    await menuClosed();
    expect(focusedThen).toHaveLength(1);
    expect(trigger).toHaveFocus();
  });

  it("leaves the focus with the dialog that was chosen", async () => {
    const user = userEvent.setup();
    render(<Renaming />);
    await openMenu(user, "•••");

    await user.click(screen.getByRole("menuitem", { name: "Rename" }));

    const dialog = await screen.findByRole("dialog");
    await menuClosed();
    await animationsDone(dialog);
    expect(dialog.contains(document.activeElement)).toBe(true);
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "•••" })).toHaveFocus();
    });
  });

  it("does nothing when it closes with nothing chosen", async () => {
    const user = userEvent.setup();
    const onRename = vi.fn<() => void>();
    render(
      <DropdownMenu>
        <DropdownMenuTrigger>•••</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem onChoose={onRename}>Rename</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    await openMenu(user, "•••");

    await user.keyboard("{Escape}");

    await menuClosed();
    expect(onRename).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "•••" })).toHaveFocus();
  });

  it("leaves the focus where a press outside took it", async () => {
    const user = userEvent.setup();
    render(
      <>
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger>•••</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem onChoose={() => {}}>Rename</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <input aria-label="Name" style={{ position: "fixed", left: 300, top: 300 }} />
      </>,
    );
    await openMenu(user, "•••");

    await user.click(screen.getByRole("textbox", { name: "Name" }));

    await menuClosed();
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveFocus();
  });
});

it("closes on Tab, which goes on to what comes next", async () => {
  const user = userEvent.setup();
  render(
    <>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger>•••</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem onChoose={() => {}}>Rename</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <button type="button">Next</button>
    </>,
  );
  await openMenu(user, "•••");

  await user.tab();

  await menuClosed();
  expect(screen.getByRole("button", { name: "Next" })).toHaveFocus();
});

describe("An item that is disabled", () => {
  it("can be reached with the arrow keys, and Enter does nothing and leaves the menu open", async () => {
    const user = userEvent.setup();
    const onRewind = vi.fn<() => void>();
    render(
      <DropdownMenu>
        <DropdownMenuTrigger>•••</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem onChoose={() => {}}>Copy</DropdownMenuItem>
          <DropdownMenuItem disabled onChoose={onRewind}>
            Rewind
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    await user.tab();
    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(screen.getByRole("menuitem", { name: "Copy" })).toHaveFocus();
    });

    await user.keyboard("{ArrowDown}{Enter}");

    const rewind = screen.getByRole("menuitem", { name: "Rewind" });
    expect(rewind).toHaveFocus();
    expect(rewind).toHaveAttribute("aria-disabled", "true");
    expect(rewind).not.toHaveAttribute("inert");
    await user.keyboard("{Escape}");
    await menuClosed();
    expect(onRewind).not.toHaveBeenCalled();
  });
});

// The smallest window, and what is left of it to draw in at 200% zoom.
describe.each([
  ["the smallest window", 500, 560],
  ["the smallest window at 200% zoom", 250, 280],
])("In %s", (_, width, height) => {
  const { innerWidth, innerHeight } = window;
  beforeEach(async () => {
    await page.viewport(width, height);
  });
  afterEach(async () => {
    await page.viewport(innerWidth, innerHeight);
  });

  const expectInside = (element: Element) => {
    const box = element.getBoundingClientRect();
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.top).toBeGreaterThanOrEqual(0);
    expect(box.right).toBeLessThanOrEqual(width);
    expect(box.bottom).toBeLessThanOrEqual(height);
  };

  it.each([
    ["top left", { left: 4, top: 4 }],
    ["top right", { right: 4, top: 4 }],
    ["bottom left", { left: 4, bottom: 4 }],
    ["bottom right", { right: 4, bottom: 4 }],
  ])("a menu and its submenu stay inside it, from its %s corner", async (__, corner) => {
    const user = userEvent.setup();
    render(
      <div style={{ position: "fixed", ...corner }}>
        <DropdownMenu>
          <DropdownMenuTrigger>•••</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>Transcript view</DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <DropdownMenuItem onChoose={() => {}}>Everything it does</DropdownMenuItem>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            {Array.from({ length: 24 }, (___, index) => (
              <DropdownMenuItem key={index} onChoose={() => {}}>
                A project whose name is longer than the window is wide {index}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>,
    );
    const menu = await openMenu(user, "•••");
    expectInside(menu);

    await user.click(screen.getByRole("menuitem", { name: "Transcript view" }));
    const item = await screen.findByRole("menuitem", { name: "Everything it does" });
    await animationsDone(document.body);

    const submenu = item.closest("[role=menu]");
    if (!submenu) throw new Error("the item is in no menu");
    expectInside(submenu);
  });
});

it("draws a submenu's first row level with the row it opens from", async () => {
  const user = userEvent.setup();
  render(
    <DropdownMenu>
      <DropdownMenuTrigger>•••</DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>Transcript view</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuItem onChoose={() => {}}>Normal</DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>,
  );
  await openMenu(user, "•••");
  const parent = screen.getByRole("menuitem", { name: "Transcript view" });

  await user.click(parent);

  const first = await screen.findByRole("menuitem", { name: "Normal" });
  await animationsDone(document.body);
  const apart = first.getBoundingClientRect().top - parent.getBoundingClientRect().top;
  expect(Math.abs(apart)).toBeLessThanOrEqual(1);
});

describe("DropdownMenuSeparator", () => {
  it("leaves a gap between the line and the rows on either side of it (#208)", async () => {
    const user = userEvent.setup();
    render(
      <DropdownMenu>
        <DropdownMenuTrigger>•••</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem onChoose={() => {}}>Archive</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onChoose={() => {}}>Delete</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );

    await user.click(screen.getByRole("button", { name: "•••" }));
    const menu = await screen.findByRole("menu");
    await animationsDone(menu);

    const above = screen.getByRole("menuitem", { name: "Archive" }).getBoundingClientRect();
    const line = screen.getByRole("separator").getBoundingClientRect();
    const below = screen.getByRole("menuitem", { name: "Delete" }).getBoundingClientRect();
    expect(line.top - above.bottom).toBeGreaterThanOrEqual(4);
    expect(below.top - line.bottom).toBeGreaterThanOrEqual(4);
  });
});
