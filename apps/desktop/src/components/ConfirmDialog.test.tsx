import { render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { userEvent as realInput } from "vitest/browser";

import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { animationsDone, holdMotion } from "@/test/animations";
import { inTheme } from "@/test/colors";
import { settled } from "@/test/settled";

import { ConfirmDialog } from "./ConfirmDialog";

import "@/styles/global.css";

const doNothing = () => {};

/** A page with a button that asks to delete, and what the answer does. */
function PageWithQuestion({
  onConfirm = doNothing,
  children,
}: {
  onConfirm?: () => void | Promise<unknown>;
  children?: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <main>
      <button
        type="button"
        onClick={() => {
          setOpen(true);
        }}
      >
        Delete…
      </button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Delete the session?"
        description="It cannot be brought back."
        confirmLabel="Delete session"
        destructive
        onConfirm={onConfirm}
      >
        {children}
      </ConfirmDialog>
    </main>
  );
}

const theQuestion = () => screen.findByRole("alertdialog", { name: "Delete the session?" });

async function questionGone() {
  await waitFor(() => {
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
}

const opener = () => screen.getByRole("button", { name: "Delete…" });

/** What an open overlay looks like: its scrim, its frame, and its words. */
function look(name: string) {
  const [title] = screen.getAllByText(name);
  const popup = title?.closest("[role=dialog], [role=alertdialog]");
  const scrim = document.querySelector("[data-slot$=dialog-overlay]");
  const description = screen.getByText("It cannot be brought back.");
  if (!title || !popup || !scrim) throw new Error(`nothing is open named ${name}`);
  const frame = getComputedStyle(popup);
  const heading = getComputedStyle(title);
  const words = getComputedStyle(description);
  return {
    scrim: getComputedStyle(scrim).backgroundColor,
    background: frame.backgroundColor,
    corners: frame.borderRadius,
    padding: frame.padding,
    gap: frame.rowGap,
    shadow: frame.boxShadow,
    title: [heading.fontSize, heading.lineHeight, heading.fontWeight],
    words: [words.fontSize, words.lineHeight, words.color],
  };
}

describe("ConfirmDialog", () => {
  it.each(["light", "dark"] as const)("looks like any other dialog in %s", async (theme) => {
    inTheme(theme);
    const dialog = render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Rename the session</DialogTitle>
          <DialogDescription>It cannot be brought back.</DialogDescription>
        </DialogContent>
      </Dialog>,
    );
    await screen.findByRole("dialog");
    const other = look("Rename the session");
    dialog.unmount();
    render(
      <ConfirmDialog
        open
        onOpenChange={() => {}}
        title="Delete the session?"
        description="It cannot be brought back."
        confirmLabel="Delete session"
        onConfirm={() => {}}
      />,
    );
    await theQuestion();

    expect(look("Delete the session?")).toEqual(other);
  });

  it("starts on Cancel, also when what it says has to scroll", async () => {
    render(
      <PageWithQuestion>
        {Array.from({ length: 80 }, (_, index) => (
          <p key={index}>src/file-{index}.ts</p>
        ))}
      </PageWithQuestion>,
    );
    await realInput.click(opener());
    const question = await theQuestion();

    await waitFor(() => {
      expect(within(question).getByRole("button", { name: "Cancel" })).toHaveFocus();
    });
    expect(within(question).getByRole("group", { name: "Delete the session?" })).toHaveAttribute(
      "tabindex",
      "0",
    );
  });

  it("stays open when something outside it is clicked, and Esc cancels", async () => {
    const onConfirm = vi.fn<() => void>();
    render(<PageWithQuestion onConfirm={onConfirm} />);
    await realInput.click(opener());
    const question = await theQuestion();

    await realInput.click(document.documentElement, { position: { x: 5, y: 5 } });
    await settled();
    expect(question).toBeVisible();

    await realInput.keyboard("{Escape}");
    await questionGone();
    await waitFor(() => {
      expect(opener()).toHaveFocus();
    });
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("hears one answer, however often its button is pressed while it closes", async () => {
    const onConfirm = vi.fn<() => void>();
    render(<PageWithQuestion onConfirm={onConfirm} />);
    await realInput.click(opener());
    const confirm = within(await theQuestion()).getByRole("button", { name: "Delete session" });
    await animationsDone(document.body);
    await holdMotion();

    const { x, y, width, height } = confirm.getBoundingClientRect();
    await realInput.click(confirm);
    await realInput.click(document.documentElement, {
      position: { x: x + width / 2, y: y + height / 2 },
    });
    await realInput.keyboard("{Enter}");

    expect(onConfirm).toHaveBeenCalledOnce();
  });

  it("gives the focus back only once what was confirmed has ended", async () => {
    let end = doNothing;
    const work = new Promise<void>((resolve) => {
      end = resolve;
    });
    render(<PageWithQuestion onConfirm={() => work} />);
    await realInput.click(opener());
    await realInput.click(
      within(await theQuestion()).getByRole("button", { name: "Delete session" }),
    );
    await questionGone();
    await settled();
    expect(document.body).toHaveFocus();

    end();

    await waitFor(() => {
      expect(opener()).toHaveFocus();
    });
  });
});
