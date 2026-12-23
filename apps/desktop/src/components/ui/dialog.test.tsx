import { render, screen, waitFor, within } from "@testing-library/react";
import i18next from "i18next";
import { useEffect, useRef, useState } from "react";
import { page, userEvent as realInput } from "vitest/browser";

import { defaultNamespace } from "@/i18n";
import { animationsDone, holdFrames, holdMotion, moveOf } from "@/test/animations";
import { settled } from "@/test/settled";
import { Button } from "./button";
import { ContextMenu, ContextMenuContent, type ContextMenuHandle } from "./context-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPresence,
  DialogTitle,
} from "./dialog";
import { DropdownMenuItem } from "./dropdown-menu";
import { Input } from "./input";

import "@/styles/global.css";

/** Sets the zoom setting, as Appearance does, until the test ends. */
function zoomTo(zoom: number) {
  const root = document.documentElement;
  const was = root.style.getPropertyValue("--zoom");
  onTestFinished(() => {
    if (was) root.style.setProperty("--zoom", was);
    else root.style.removeProperty("--zoom");
  });
  root.style.setProperty("--zoom", String(zoom));
}

/** A dialog with more to read than the smallest window holds at 200%. */
function LongDialog() {
  return (
    <Dialog open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Install the plugin</DialogTitle>
          <DialogDescription>Who it is installed for.</DialogDescription>
        </DialogHeader>
        {Array.from({ length: 12 }, (_, index) => (
          <p key={index}>A line of what the plugin does, one of many to read before choosing.</p>
        ))}
        <DialogFooter>
          <Button variant="outline">Cancel</Button>
          <Button>Install</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A page with a dialog that a button opens, and that can take the button away as it closes. */
function PageWithDialog({ buttonGoes = false }: { buttonGoes?: boolean }) {
  const [open, setOpen] = useState(false);
  const [wasOpen, setWasOpen] = useState(false);
  return (
    <main>
      <button type="button">Before</button>
      {buttonGoes && wasOpen ? null : (
        <button
          type="button"
          onClick={() => {
            setOpen(true);
          }}
        >
          Rename
        </button>
      )}
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          setWasOpen(!next);
        }}
      >
        <DialogContent>
          <DialogTitle>Rename the session</DialogTitle>
          <DialogDescription>Its new name shows in the sidebar.</DialogDescription>
          <Input aria-label="Name" />
        </DialogContent>
      </Dialog>
    </main>
  );
}

/** A page that draws its dialog only while it is asked for. */
const drawnWhile = (shown: boolean) => (
  <DialogPresence>
    {shown ? (
      <Dialog open>
        <DialogContent>
          <DialogTitle>Rename the session</DialogTitle>
          <Input aria-label="Name" />
        </DialogContent>
      </Dialog>
    ) : null}
  </DialogPresence>
);

/** A context menu, open from the start, as from a right click or from the Menu key. */
function OpenMenu({ viaKeyboard = false }: { viaKeyboard?: boolean }) {
  const menu = useRef<ContextMenuHandle>(null);
  useEffect(() => {
    menu.current?.openAt({ x: 20, y: 20 });
  }, []);
  return (
    <ContextMenu ref={menu}>
      <ContextMenuContent onFirstItem={viaKeyboard}>
        <DropdownMenuItem onChoose={() => {}}>Open in the file manager</DropdownMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** A dialog with nothing in it that takes the focus, such as while what it shows is read. */
const dialogWithNoControl = (
  <Dialog open>
    <DialogContent showCloseButton={false}>
      <DialogTitle>Reading the session</DialogTitle>
    </DialogContent>
  </Dialog>
);

const theDialog = () => screen.findByRole("dialog", { name: "Rename the session" });

/** Waits until `element` has the focus: a dialog moves it a moment after it opens or has gone. */
async function expectFocusOn(element: Element) {
  await waitFor(() => {
    expect(element).toHaveFocus();
  });
}

async function expectDialogGone() {
  await waitFor(() => {
    expect(screen.queryByRole("dialog")).toBeNull();
  });
}

describe("Dialog", () => {
  it("takes the focus to its first control as it opens, and gives it back as it closes with Esc", async () => {
    render(<PageWithDialog />);
    const button = screen.getByRole("button", { name: "Rename" });
    await realInput.click(button);
    const dialog = await theDialog();
    await expectFocusOn(within(dialog).getByRole("textbox", { name: "Name" }));

    await realInput.keyboard("{Escape}");

    await expectDialogGone();
    await expectFocusOn(button);
  });

  it("takes the focus itself when it has no control that can", async () => {
    render(
      <Dialog open>
        <DialogContent showCloseButton={false}>
          <DialogTitle>Rename the session</DialogTitle>
          <Input aria-label="Name" disabled />
        </DialogContent>
      </Dialog>,
    );
    await expectFocusOn(await theDialog());
  });

  it.each([
    { overlay: "a context menu", role: "menu", under: <OpenMenu /> },
    { overlay: "a context menu from the keyboard", role: "menu", under: <OpenMenu viaKeyboard /> },
    { overlay: "a dialog with no control", role: "dialog", under: dialogWithNoControl },
  ])("keeps the focus from $overlay opened just before it (#445)", async ({ role, under }) => {
    // The overlay takes the focus in the next frame, which a busy window draws late.
    const letFramesCome = holdFrames();
    const { rerender } = render(under);
    await screen.findByRole(role);

    rerender(
      <>
        {under}
        {drawnWhile(true)}
      </>,
    );
    const dialog = await theDialog();
    letFramesCome();

    await animationsDone(dialog);
    expect(within(dialog).getByRole("textbox", { name: "Name" })).toHaveFocus();
  });

  it("leaves the focus where Tab moved it before the next frame (#445)", async () => {
    const letFramesCome = holdFrames();
    render(drawnWhile(true));
    const dialog = await theDialog();
    expect(within(dialog).getByRole("textbox", { name: "Name" })).toHaveFocus();

    await realInput.tab();
    letFramesCome();

    await animationsDone(dialog);
    expect(within(dialog).getByRole("button", { name: "Close" })).toHaveFocus();
  });

  it("closes with a click outside, and with its close button", async () => {
    render(<PageWithDialog />);
    const button = screen.getByRole("button", { name: "Rename" });
    await realInput.click(button);
    await theDialog();

    const scrim = document.querySelector("[data-slot=dialog-overlay]");
    if (!scrim) throw new Error("the dialog has no scrim");
    await realInput.click(scrim, { position: { x: 5, y: 5 } });
    await expectDialogGone();
    await expectFocusOn(button);

    await realInput.click(button);
    await realInput.click(within(await theDialog()).getByRole("button", { name: "Close" }));
    await expectDialogGone();
    await expectFocusOn(button);
  });

  it("leaves the focus free when what opened it is gone, for the page to place", async () => {
    render(<PageWithDialog buttonGoes />);
    // The focus was on another button before, which must not get it instead.
    await realInput.click(screen.getByRole("button", { name: "Before" }));
    await realInput.click(screen.getByRole("button", { name: "Rename" }));
    await theDialog();

    await realInput.keyboard("{Escape}");

    await expectDialogGone();
    await settled();
    expect(document.body).toHaveFocus();
  });

  it("lets go of the page as it starts to close: the focus is back, and nothing in it answers", async () => {
    render(<PageWithDialog />);
    const button = screen.getByRole("button", { name: "Rename" });
    await realInput.click(button);
    const dialog = await theDialog();
    await expectFocusOn(within(dialog).getByRole("textbox", { name: "Name" }));
    await animationsDone(document.body);
    await holdMotion();

    await realInput.keyboard("{Escape}");

    await expectFocusOn(button);
    // It is still drawn, on its way out.
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveAttribute("inert");
  });

  it("is a new dialog each time its page draws one, also while the last still fades out", async () => {
    const { rerender } = render(drawnWhile(true));
    const last = await theDialog();
    await animationsDone(document.body);
    await realInput.fill(within(last).getByRole("textbox", { name: "Name" }), "Fix the build");
    await holdMotion();

    rerender(drawnWhile(false));
    expect((await moveOf(last)).at(60).opacity).toBeLessThan(1);
    rerender(drawnWhile(true));

    await waitFor(() => {
      expect(document.activeElement).toHaveValue("");
    });
    expect(last).toBeInTheDocument();
    expect(within(last).getByLabelText("Name")).toHaveValue("Fix the build");
  });

  it("keeps Tab inside it while it is open", async () => {
    render(<PageWithDialog />);
    await realInput.click(screen.getByRole("button", { name: "Rename" }));
    const dialog = await theDialog();
    const field = within(dialog).getByRole("textbox", { name: "Name" });
    await expectFocusOn(field);

    await realInput.tab();
    await expectFocusOn(within(dialog).getByRole("button", { name: "Close" }));
    await realInput.tab();
    await expectFocusOn(field);
    await realInput.tab({ shift: true });
    await expectFocusOn(within(dialog).getByRole("button", { name: "Close" }));
  });

  it("lays a flat tint over the page, with nothing behind it blurred", async () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Reset settings?</DialogTitle>
          <DialogDescription>Every setting goes back to its default.</DialogDescription>
        </DialogContent>
      </Dialog>,
    );
    await screen.findByRole("dialog", { name: "Reset settings?" });
    const overlay = document.querySelector("[data-slot=dialog-overlay]");
    if (!overlay) throw new Error("the dialog has no overlay");

    expect(getComputedStyle(overlay).backdropFilter).toBe("none");
    expect(getComputedStyle(overlay).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
  });

  it("stays inside the smallest window at 200%, scrolling what does not fit, with its buttons in view (#324)", async () => {
    await page.viewport(500, 560);
    zoomTo(2);
    render(<LongDialog />);
    const dialog = await screen.findByRole("dialog", { name: "Install the plugin" });

    await waitFor(() => {
      const box = dialog.getBoundingClientRect();
      expect(box.top).toBeGreaterThanOrEqual(0);
      expect(box.bottom).toBeLessThanOrEqual(window.innerHeight);
    });
    expect(dialog.scrollHeight).toBeGreaterThan(dialog.clientHeight);
    // The buttons that answer stay on screen while what is read scrolls under them.
    const install = within(dialog).getByRole("button", { name: "Install" }).getBoundingClientRect();
    expect(install.bottom).toBeLessThanOrEqual(dialog.getBoundingClientRect().bottom);
    expect(install.top).toBeGreaterThanOrEqual(dialog.getBoundingClientRect().top);
  });

  it("names its close button in the person's language (#324)", async () => {
    i18next.addResource("en-US", defaultNamespace, "common.close", "Shut");
    onTestFinished(() => {
      i18next.addResource("en-US", defaultNamespace, "common.close", "Close");
    });
    render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Shortcuts</DialogTitle>
        </DialogContent>
      </Dialog>,
    );
    const dialog = await screen.findByRole("dialog", { name: "Shortcuts" });
    await animationsDone(dialog);

    expect(within(dialog).getByRole("button", { name: "Shut" })).toBeVisible();
  });
});
