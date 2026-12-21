import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { mockIPC } from "@tauri-apps/api/mocks";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { userEvent as pointer } from "vitest/browser";
import { z } from "zod";

import { Toaster } from "@/components/Toaster";
import { animationsDone, holdMotion, menuClosed, moveOf } from "@/test/animations";
import { expectNoAccessibilityViolations } from "@/test/axe";

import { ContextMenuHost } from "./ContextMenuHost";
import { useOwnMenu } from "./ownMenus";

import "@/styles/global.css";

interface Rust {
  written: string[];
  clipboard: { text: string };
  /** Settled by the test: until then, the clipboard has not answered. */
  answer?: Promise<void>;
  /** The clipboard refuses every read and write. */
  broken?: boolean;
  /** How many reads and writes were asked for. */
  asked: number;
}

/** The clipboard, as the clipboard plugin keeps it on the Rust side. */
function startApp(initial = "", options: Pick<Rust, "answer" | "broken"> = {}): Rust {
  Object.assign(globalThis, { isTauri: true });
  const rust: Rust = { written: [], clipboard: { text: initial }, asked: 0, ...options };
  mockIPC(async (command, payload) => {
    const isClipboard = command.startsWith("plugin:clipboard-manager|");
    if (isClipboard) {
      rust.asked += 1;
      await rust.answer;
      if (rust.broken) throw new Error("The clipboard is in use by another program");
    }
    if (command === "plugin:clipboard-manager|write_text") {
      const { text } = z.object({ text: z.string() }).parse(payload);
      rust.written.push(text);
      rust.clipboard.text = text;
      return null;
    }
    if (command === "plugin:clipboard-manager|read_text") return rust.clipboard.text;
    return null;
  });
  return rust;
}

/** A promise the test settles when it chooses. */
function later() {
  const settle: { now?: () => void } = {};
  const promise = new Promise<void>((resolve) => {
    settle.now = resolve;
  });
  return {
    promise,
    settle: () => {
      settle.now?.();
    },
  };
}

function Input({
  label,
  readOnly = false,
  type = "text",
  initial = "hello world",
}: {
  label: string;
  readOnly?: boolean;
  type?: string;
  initial?: string;
}) {
  const [value, setValue] = useState(initial);
  return (
    <input
      aria-label={label}
      type={type}
      readOnly={readOnly}
      value={value}
      onChange={(event) => {
        setValue(event.target.value);
      }}
    />
  );
}

function Field({ readOnly = false, type = "text" }: { readOnly?: boolean; type?: string }) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <Input label="Name" type={type} readOnly={readOnly} />
      <p>Some text that can be selected</p>
      <button type="button">A button</button>
      <ContextMenuHost />
      <Toaster />
    </QueryClientProvider>
  );
}

/** Two fields, for a clipboard that answers after the person has moved on (#318). */
function TwoFields() {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <Input label="First" />
      <Input label="Second" initial="other" />
      <ContextMenuHost />
      <Toaster />
    </QueryClientProvider>
  );
}

const named = (name: string) => {
  const input = screen.getByRole("textbox", { name });
  if (!(input instanceof HTMLInputElement)) throw new Error(`${name} is not a field`);
  return input;
};

const field = () => {
  const input = document.querySelector("input");
  if (!input) throw new Error("the field is not on the page");
  return input;
};

/** Selects the characters from `start` to `end` in the field, as a person would with the mouse. */
function select(start: number, end: number) {
  const input = field();
  input.focus();
  input.setSelectionRange(start, end);
}

/**
 * A right click on an element. The event is sent as the browser sends it, without a mouse press
 * first: pressing would move the caret and clear the selection, which a real right click on
 * selected text does not.
 */
function rightClick(element: Element) {
  act(() => {
    element.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: 60,
        clientY: 40,
      }),
    );
  });
}

const disabled = (name: string) =>
  screen.getByRole("menuitem", { name }).getAttribute("aria-disabled") === "true";

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
  window.getSelection()?.removeAllRanges();
});

describe("the context menu of a text field", () => {
  it("opens on a right click with cut, copy, paste and select all", async () => {
    startApp();
    render(<Field />);

    rightClick(field());

    const menu = await screen.findByRole("menu");
    await animationsDone(menu);
    expect(menu).toBeVisible();
    for (const name of ["Cut", "Copy", "Paste", "Select all"]) {
      expect(screen.getByRole("menuitem", { name })).toBeVisible();
    }
  });

  it("opens from the keyboard too: Shift+F10 and the Menu key", async () => {
    startApp();
    const user = userEvent.setup();
    render(<Field />);
    field().focus();

    await user.keyboard("{Shift>}{F10}{/Shift}");
    const menu = await screen.findByRole("menu");
    await animationsDone(menu);
    expect(menu).toBeVisible();
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
    expect(field()).toHaveFocus();

    await user.keyboard("{ContextMenu}");
    const again = await screen.findByRole("menu");
    await animationsDone(again);
    expect(again).toBeVisible();
  });

  it("opens at the pointer from a right click, and under the focused field from the keyboard, on its first item", async () => {
    startApp();
    const user = userEvent.setup();
    render(
      <div style={{ position: "fixed", left: 100, top: 100 }}>
        <Field />
      </div>,
    );
    select(0, 5);
    rightClick(field());
    const menu = await screen.findByRole("menu");
    await animationsDone(menu);
    const atPointer = menu.getBoundingClientRect();
    expect(Math.abs(atPointer.left - 60)).toBeLessThanOrEqual(8);
    expect(Math.abs(atPointer.top - 40)).toBeLessThanOrEqual(8);
    await user.keyboard("{Escape}");
    await menuClosed();

    await user.keyboard("{ContextMenu}");

    const again = await screen.findByRole("menu");
    await animationsDone(again);
    const underField = again.getBoundingClientRect();
    const box = field().getBoundingClientRect();
    expect(Math.abs(underField.left - box.left)).toBeLessThanOrEqual(16);
    expect(Math.abs(underField.top - box.bottom)).toBeLessThanOrEqual(8);
    await waitFor(() => {
      expect(screen.getByRole("menuitem", { name: "Cut" })).toHaveFocus();
    });
  });

  it("moves in one right click to what is right-clicked next, with that one's items", async () => {
    startApp();
    render(
      <>
        <Field />
        <input
          aria-label="Email"
          type="email"
          style={{ position: "fixed", left: 200, top: 300, width: 100, height: 20 }}
        />
      </>,
    );
    const right = { button: "right", position: { x: 10, y: 10 } } as const;
    await pointer.click(field(), right);
    await animationsDone(await screen.findByRole("menu"));
    expect(screen.getByRole("menuitem", { name: "Cut" })).toBeVisible();

    // A person's press goes to whatever is under the pointer, so nothing waits for the field.
    await pointer.click(screen.getByLabelText("Email"), { ...right, force: true });

    await waitFor(() => {
      expect(screen.queryByRole("menuitem", { name: "Cut" })).toBeNull();
    });
    const menu = screen.getByRole("menu");
    await animationsDone(menu);
    expect(screen.getByRole("menuitem", { name: "Paste" })).toBeVisible();
    expect(Math.abs(menu.getBoundingClientRect().left - 210)).toBeLessThanOrEqual(8);
    expect(Math.abs(menu.getBoundingClientRect().top - 310)).toBeLessThanOrEqual(8);
  });

  it("keeps its words while it fades out, and cannot be chosen from again", async () => {
    const rust = startApp();
    const user = userEvent.setup();
    render(<Field />);
    select(0, 5);
    rightClick(field());
    const menu = await screen.findByRole("menu");
    await animationsDone(menu);
    const words = menu.textContent;
    await holdMotion();

    await user.click(screen.getByRole("menuitem", { name: "Copy" }));

    const closing = await moveOf(menu);
    // Already copied, for what the person does next.
    await waitFor(() => {
      expect(rust.written).toEqual(["hello"]);
    });
    expect(menu.textContent).toBe(words);
    expect(menu).toHaveAttribute("inert");
    expect(field()).toHaveFocus();
    closing.end();
    await menuClosed();
    expect(rust.written).toEqual(["hello"]);
  });

  it("moves through the items with the arrow keys and runs one with Enter, giving the field its focus back", async () => {
    const rust = startApp();
    const user = userEvent.setup();
    render(<Field />);
    select(0, 5);
    await user.keyboard("{Shift>}{F10}{/Shift}");
    await screen.findByRole("menu");

    // The menu opens on Cut; Copy is the second item.
    await user.keyboard("{ArrowDown}{Enter}");

    await waitFor(() => {
      expect(rust.written).toEqual(["hello"]);
    });
    await waitFor(() => {
      expect(field()).toHaveFocus();
    });
  });

  it("copies the selected text to the clipboard", async () => {
    const rust = startApp();
    const user = userEvent.setup();
    render(<Field />);
    select(6, 11);
    rightClick(field());

    await user.click(await screen.findByRole("menuitem", { name: "Copy" }));

    await waitFor(() => {
      expect(rust.written).toEqual(["world"]);
    });
    expect(field()).toHaveValue("hello world");
  });

  it("cuts the selected text: it goes to the clipboard and out of the field", async () => {
    const rust = startApp();
    const user = userEvent.setup();
    render(<Field />);
    select(5, 11);
    rightClick(field());

    await user.click(await screen.findByRole("menuitem", { name: "Cut" }));

    await waitFor(() => {
      expect(field()).toHaveValue("hello");
    });
    expect(rust.written).toEqual([" world"]);
  });

  it("pastes the clipboard at the caret", async () => {
    startApp("there ");
    const user = userEvent.setup();
    render(<Field />);
    select(6, 6);
    rightClick(field());

    await user.click(await screen.findByRole("menuitem", { name: "Paste" }));

    await waitFor(() => {
      expect(field()).toHaveValue("hello there world");
    });
  });

  it("pastes over the selected text", async () => {
    startApp("everyone");
    const user = userEvent.setup();
    render(<Field />);
    select(6, 11);
    rightClick(field());

    await user.click(await screen.findByRole("menuitem", { name: "Paste" }));

    await waitFor(() => {
      expect(field()).toHaveValue("hello everyone");
    });
  });

  it("selects all of the text", async () => {
    startApp();
    const user = userEvent.setup();
    render(<Field />);
    field().focus();
    rightClick(field());

    await user.click(await screen.findByRole("menuitem", { name: "Select all" }));

    await waitFor(() => {
      expect(field().selectionStart).toBe(0);
      expect(field().selectionEnd).toBe(11);
    });
    await waitFor(() => {
      expect(field()).toHaveFocus();
    });
  });

  it("cannot cut or copy when nothing is selected", async () => {
    startApp();
    render(<Field />);
    select(3, 3);

    rightClick(field());

    await screen.findByRole("menu");
    expect(disabled("Cut")).toBe(true);
    expect(disabled("Copy")).toBe(true);
    expect(disabled("Paste")).toBe(false);
  });

  it("cannot cut or paste in a field that is read-only, but can copy", async () => {
    startApp();
    render(<Field readOnly />);
    select(0, 5);

    rightClick(field());

    await screen.findByRole("menu");
    expect(disabled("Cut")).toBe(true);
    expect(disabled("Paste")).toBe(true);
    expect(disabled("Copy")).toBe(false);
  });

  it("does not copy or cut a password", async () => {
    startApp();
    render(<Field type="password" />);
    select(0, 5);

    rightClick(field());

    await screen.findByRole("menu");
    expect(disabled("Cut")).toBe(true);
    expect(disabled("Copy")).toBe(true);
  });

  it("has no accessibility violations while open", async () => {
    startApp();
    render(<Field />);
    rightClick(field());
    // The menu fades in; its colors are only final once it has finished.
    await animationsDone(await screen.findByRole("menu"));

    await expectNoAccessibilityViolations(document.body);
  });
});

describe("a clipboard action stays with the field it started in (#318)", () => {
  it("pastes into the field it was chosen in, at its selection, when the clipboard answers after the focus moved", async () => {
    const answer = later();
    startApp("dear ", { answer: answer.promise });
    const user = userEvent.setup();
    render(<TwoFields />);
    const first = named("First");
    first.focus();
    first.setSelectionRange(6, 6);
    rightClick(first);
    await user.click(await screen.findByRole("menuitem", { name: "Paste" }));
    await waitFor(() => {
      expect(first).toHaveFocus();
    });

    await user.click(named("Second"));
    answer.settle();

    await waitFor(() => {
      expect(first).toHaveValue("hello dear world");
    });
    expect(named("Second")).toHaveValue("other");
    // The person stays where they went.
    expect(named("Second")).toHaveFocus();
  });

  it("cuts from the field it was chosen in when the clipboard answers after the focus moved", async () => {
    const answer = later();
    const rust = startApp("", { answer: answer.promise });
    const user = userEvent.setup();
    render(<TwoFields />);
    const first = named("First");
    first.focus();
    first.setSelectionRange(5, 11);
    rightClick(first);
    await user.click(await screen.findByRole("menuitem", { name: "Cut" }));
    await waitFor(() => {
      expect(first).toHaveFocus();
    });

    const second = named("Second");
    await user.click(second);
    second.setSelectionRange(0, 5);
    answer.settle();

    await waitFor(() => {
      expect(first).toHaveValue("hello");
    });
    expect(rust.written).toEqual([" world"]);
    expect(second).toHaveValue("other");
    expect(second).toHaveFocus();
  });

  it("pastes nothing, and says so, when the field changed while the clipboard was read", async () => {
    const answer = later();
    startApp("dear ", { answer: answer.promise });
    const user = userEvent.setup();
    render(<TwoFields />);
    const first = named("First");
    first.focus();
    first.setSelectionRange(6, 6);
    rightClick(first);
    await user.click(await screen.findByRole("menuitem", { name: "Paste" }));
    await waitFor(() => {
      expect(first).toHaveFocus();
    });

    await user.type(first, "!");
    answer.settle();

    expect(
      await screen.findByText("Not pasted: the text changed while the clipboard was read."),
    ).toBeInTheDocument();
    expect(first).toHaveValue("hello world!");
  });

  it("says when the clipboard cannot be written, and a cut keeps the text", async () => {
    startApp("", { broken: true });
    const user = userEvent.setup();
    render(<Field />);
    select(5, 11);
    rightClick(field());

    await user.click(await screen.findByRole("menuitem", { name: "Cut" }));

    expect(
      await screen.findByText("The text could not be put on the clipboard."),
    ).toBeInTheDocument();
    expect(field()).toHaveValue("hello world");
  });

  it("says when the clipboard cannot be read", async () => {
    startApp("", { broken: true });
    const user = userEvent.setup();
    render(<Field />);
    select(6, 6);
    rightClick(field());

    await user.click(await screen.findByRole("menuitem", { name: "Paste" }));

    expect(await screen.findByText("The clipboard could not be read.")).toBeInTheDocument();
    expect(field()).toHaveValue("hello world");
  });

  it("offers only Paste and Select all in a field that has no selection to read, such as an email address", async () => {
    startApp();
    render(<Field type="email" />);
    field().focus();

    rightClick(field());

    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual(["Paste", "Select all"]);
  });
});

describe("the context menu elsewhere", () => {
  it("offers Copy for selected text on the page", async () => {
    const rust = startApp();
    const user = userEvent.setup();
    render(<Field />);
    const paragraph = screen.getByText("Some text that can be selected");
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);

    rightClick(paragraph);

    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual(["Copy"]);
    const [copy] = items;
    if (!copy) throw new Error("there is no Copy item");
    await user.click(copy);
    await waitFor(() => {
      expect(rust.written).toEqual(["Some text that can be selected"]);
    });
  });

  it("opens no menu on something that has nothing to offer", async () => {
    startApp();
    render(<Field />);
    window.getSelection()?.removeAllRanges();

    rightClick(screen.getByRole("button", { name: "A button" }));

    expect(screen.queryByRole("menu")).toBeNull();
  });
});

/** A card with its own menu, opened by `onOpen`; with no `onOpen`, it has none. */
function Card({ onOpen }: { onOpen?: () => void }) {
  const ownMenu = useOwnMenu(onOpen);
  return (
    <QueryClientProvider client={new QueryClient()}>
      <div ref={ownMenu}>
        <p>A card</p>
        <button type="button">More</button>
      </div>
      <ContextMenuHost />
    </QueryClientProvider>
  );
}

describe("an element with its own menu (#237)", () => {
  it("opens its own menu on a right click, Shift+F10 or the Menu key, and the app's none", async () => {
    startApp();
    const user = userEvent.setup();
    let opened = 0;
    render(
      <Card
        onOpen={() => {
          opened += 1;
        }}
      />,
    );

    rightClick(screen.getByText("A card"));
    screen.getByRole("button", { name: "More" }).focus();
    await user.keyboard("{Shift>}{F10}{/Shift}");
    await user.keyboard("{ContextMenu}");

    expect(opened).toBe(3);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("has no menu of its own when it is given no way to open one", () => {
    startApp();
    render(<Card />);
    window.getSelection()?.removeAllRanges();

    rightClick(screen.getByText("A card"));

    expect(screen.queryByRole("menu")).toBeNull();
  });
});
