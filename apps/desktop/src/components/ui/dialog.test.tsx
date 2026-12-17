import { render, screen, waitFor, within } from "@testing-library/react";
import i18next from "i18next";
import { page } from "vitest/browser";

import { defaultNamespace } from "@/i18n";
import { Button } from "./button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./dialog";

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
          <DialogClose asChild>
            <Button variant="outline">Cancel</Button>
          </DialogClose>
          <Button>Install</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

describe("Dialog", () => {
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
          <DialogFooter showCloseButton />
        </DialogContent>
      </Dialog>,
    );
    const dialog = await screen.findByRole("dialog", { name: "Shortcuts" });

    expect(within(dialog).getAllByRole("button", { name: "Shut" })).toHaveLength(2);
  });
});
