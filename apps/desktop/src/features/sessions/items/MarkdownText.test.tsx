import { mockIPC } from "@tauri-apps/api/mocks";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { onTestFinished } from "vitest";
import { z } from "zod";

import { Toaster } from "@/components/Toaster";
import i18n, { changeLanguage } from "i18next";
import { animationsDone } from "@/test/animations";
import { expectNoAccessibilityViolations } from "@/test/axe";

import { MarkdownText } from "./MarkdownText";

import "@/styles/global.css";

function startApp({ failOpen = false }: { failOpen?: boolean } = {}) {
  Object.assign(globalThis, { isTauri: true });
  const opened: { url: string; confirmed: boolean }[] = [];
  mockIPC(
    (command, payload) => {
      if (command === "open_link") {
        const { url, confirmed } = z
          .object({ url: z.string(), confirmed: z.boolean() })
          .parse(payload);
        opened.push({ url, confirmed });
        if (failOpen) {
          throw JSON.stringify({
            code: "ARD-APP-004",
            messageKey: "errors.ARD-APP-004",
            details: null,
          });
        }
      }
      return null;
    },
    { shouldMockEvents: true },
  );
  return opened;
}

function renderText(text: string, streaming = false) {
  return render(
    <>
      <MarkdownText text={text} streaming={streaming} />
      <Toaster />
    </>,
  );
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
});

describe("Markdown in a reply", () => {
  it("leaves no level out of its headings, whatever levels the agent wrote (#400)", async () => {
    startApp();
    renderText("### First\n\n# Second\n\n#### Third\n\n## Fourth\n\n### Fifth");
    await screen.findByRole("heading", { name: "Fifth" });

    const levels = ["First", "Second", "Third", "Fourth", "Fifth"].map((name) =>
      screen.getByRole("heading", { name }).getAttribute("aria-level"),
    );
    expect(levels).toEqual(["4", "4", "5", "5", "6"]);
    expect(screen.getByRole("heading", { name: "Third" })).toHaveClass("text-base");
  });

  it("draws no heading larger than a page's title, and tells the levels apart (#409)", async () => {
    startApp();
    renderText(
      [1, 2, 3, 4, 5, 6].map((level) => `${"#".repeat(level)} Level ${level}`).join("\n\n"),
    );
    await screen.findByRole("heading", { name: "Level 6" });

    const looks = [1, 2, 3, 4, 5, 6].map((level) => {
      const { fontSize, color } = getComputedStyle(
        screen.getByRole("heading", { name: `Level ${level}` }),
      );
      return { size: Number.parseFloat(fontSize), look: `${fontSize} ${color}` };
    });
    const sizes = looks.map(({ size }) => size);
    expect(sizes[0]).toBe(20);
    expect(sizes).toEqual(sizes.toSorted((a, b) => b - a));
    expect(new Set(looks.map(({ look }) => look)).size).toBe(6);
  });

  it.each([
    ["code", "```ts\nconst answer = 42;\n```", '[data-streamdown="code-block"]', "Copy code"],
    [
      "a table",
      "| Check | Result |\n| --- | --- |\n| Unit tests | Passed |",
      '[data-streamdown="table-wrapper"]',
      "Copy table",
    ],
  ])("draws %s in one frame, with its Copy button (#409)", async (_, text, frame, copy) => {
    startApp();
    const user = userEvent.setup();
    const { container } = renderText(text);
    const button = await screen.findByRole("button", { name: copy });

    const box = container.querySelector(frame);
    if (!box) throw new Error("no frame");
    const framed = [box, ...box.querySelectorAll("*")].filter((element) => {
      const { borderLeftWidth, borderTopWidth } = getComputedStyle(element);
      return borderLeftWidth !== "0px" && borderTopWidth !== "0px";
    });
    expect(framed).toEqual([box]);

    await user.tab();
    expect(button).toHaveFocus();
  });

  it("draws headings, emphasis, lists and inline code", async () => {
    startApp();
    renderText("## A heading\n\nSome **bold** and *slanted* text with `code`.\n\n- one\n- two");

    // Below the turn's own headings (F-173): a reply's first is the page's level 4.
    expect(await screen.findByRole("heading", { level: 4, name: "A heading" })).toBeVisible();
    expect(Number(getComputedStyle(screen.getByText("bold")).fontWeight)).toBeGreaterThanOrEqual(
      600,
    );
    expect(getComputedStyle(screen.getByText("slanted")).fontStyle).toBe("italic");
    expect(screen.getByText("code").tagName).toBe("CODE");
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });

  it("drops raw HTML instead of drawing it", async () => {
    startApp();
    const { container } = renderText(
      'Before <script>window.hacked = true</script><b onclick="window.hacked = true">bold?</b> <iframe src="https://example.com"></iframe> after',
    );

    await screen.findByText(/Before/);

    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("iframe")).toBeNull();
    expect(container.querySelector("[onclick]")).toBeNull();
    expect(Reflect.get(window, "hacked")).toBeUndefined();
  });

  it("never loads an image, and says one was left out", async () => {
    startApp();
    const { container } = renderText(
      "![a tracking pixel](https://example.com/pixel.png) and ![](https://example.com/two.png)",
    );

    expect(await screen.findByText("Image not shown: a tracking pixel")).toBeVisible();
    expect(screen.getByText("Image not shown")).toBeVisible();
    expect(container.querySelector("img")).toBeNull();
  });

  it("highlights code and has a button that copies it", async () => {
    startApp();
    const user = userEvent.setup();
    const written: string[] = [];
    vi.spyOn(navigator.clipboard, "writeText").mockImplementation((text) => {
      written.push(text);
      return Promise.resolve();
    });
    const { container } = renderText("```ts\nconst answer: number = 42;\n```");

    // The grammar loads on demand, so the colors arrive a moment after the code.
    await waitFor(() => {
      expect(container.querySelectorAll("code span[style]").length).toBeGreaterThan(2);
    });
    await user.click(await screen.findByRole("button", { name: "Copy code" }));

    await waitFor(() => {
      expect(written).toEqual(["const answer: number = 42;\n"]);
    });
    // The button only swaps its icon; Streamdown says it in words for a screen reader.
    expect(await screen.findByRole("status")).toHaveTextContent("Copied");
    const check = screen.getByRole("button", { name: "Copy code" }).querySelector(".arrives");
    expect(check, "a check that comes in where the copy mark was").not.toBeNull();
  });

  it("lets the keyboard reach code and tables that scroll, and only those (F-290)", async () => {
    startApp();
    const long = `const answer = "${"a very long line of code ".repeat(20)}";`;
    const wide = `| ${Array.from({ length: 30 }, (_, at) => `Column ${at}`).join(" | ")} |`;
    renderText(
      `\`\`\`ts\n${long}\n\`\`\`\n\n\`\`\`rs\nlet a = 1;\n\`\`\`\n\n${wide}\n|${" - |".repeat(30)}\n\n| A | B |\n| - | - |\n| 1 | 2 |`,
    );

    // The blocks are measured again each time their size changes, as the page settles: what is
    // asserted is where they settle.
    await waitFor(() => {
      expect(screen.getByRole("group", { name: "Code (ts)" })).toHaveAttribute("tabindex", "0");
      expect(screen.getByRole("group", { name: "Table" })).toHaveAttribute("tabindex", "0");
      // The short code and the narrow table fit: there is nothing to scroll, and no stop.
      expect(screen.getAllByRole("group", { name: /^(Code|Table)/ })).toHaveLength(2);
      const short = screen.getByText("let").closest('[data-streamdown="code-block-body"]');
      expect(short).not.toHaveAttribute("tabindex");
    });
  });

  it("names a region in the language the app speaks now (F-290)", async () => {
    startApp();
    const long = `const answer = "${"a very long line of code ".repeat(20)}";`;
    renderText(`\`\`\`ts\n${long}\n\`\`\``);
    await screen.findByRole("group", { name: "Code (ts)" });

    i18n.addResource("en-US", "translation", "markdown.codeRegion", "Some code ({{language}})");
    await act(async () => {
      await changeLanguage("en-US");
    });
    onTestFinished(() => {
      i18n.addResource("en-US", "translation", "markdown.codeRegion", "Code ({{language}})");
    });

    expect(await screen.findByRole("group", { name: "Some code (ts)" })).toBeInTheDocument();
  });

  it("takes away only what it added when a region no longer scrolls (F-290)", async () => {
    startApp();
    const long = `const answer = "${"a very long line of code ".repeat(20)}";`;
    const { container } = renderText(`\`\`\`ts\n${long}\n\`\`\``);
    const code = await screen.findByRole("group", { name: "Code (ts)" });
    code.setAttribute("data-theirs", "kept");
    code.title = "Their title";

    // The text gets wide enough for the code: there is nothing left to scroll.
    if (container instanceof HTMLElement) container.style.width = "20000px";

    await waitFor(() => {
      expect(code).not.toHaveAttribute("tabindex");
    });
    expect(code).not.toHaveAttribute("role");
    expect(code).not.toHaveAttribute("aria-label");
    expect(code).toHaveAttribute("data-theirs", "kept");
    expect(code).toHaveAttribute("title", "Their title");
  });

  it("draws a table with a button that copies it", async () => {
    startApp();
    renderText("| Item | Shown as |\n| --- | --- |\n| Tool call | A card |");

    expect(await screen.findByRole("columnheader", { name: "Item" })).toBeVisible();
    expect(screen.getByRole("cell", { name: "A card" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Copy table" })).toBeVisible();
  });

  it("has no accessibility violations, code and all", async () => {
    startApp();
    const { container } = renderText(
      "# Title\n\nText with a [link](https://example.com).\n\n```ts\nconst a = 1;\n```\n\n| A | B |\n| - | - |\n| 1 | 2 |",
    );
    await waitFor(() => {
      expect(container.querySelectorAll("code span[style]").length).toBeGreaterThan(0);
    });

    await expectNoAccessibilityViolations(container);
  });
});

describe("Links in a reply", () => {
  it("opens a web address in the default browser at once, and does not navigate the window", async () => {
    const opened = startApp();
    renderText("Read [the docs](https://example.com/docs).");
    const link = await screen.findByRole("link", { name: "the docs" });

    // A click that would navigate the window is cancelled by the page itself.
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    link.dispatchEvent(click);

    await waitFor(() => {
      expect(opened).toEqual([{ url: "https://example.com/docs", confirmed: false }]);
    });
    expect(click.defaultPrevented).toBe(true);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("does not open a link with the middle button either", async () => {
    const opened = startApp();
    renderText("[the docs](https://example.com/docs)");
    const link = await screen.findByRole("link", { name: "the docs" });

    const event = new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 });
    link.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(opened).toEqual([]);
  });

  it("shows where a link goes", async () => {
    startApp();
    renderText("[the docs](https://example.com/docs)");

    expect(await screen.findByRole("link", { name: "the docs" })).toHaveAttribute(
      "title",
      "https://example.com/docs",
    );
  });

  it("asks before it opens a link that is not a web address, and opens it once told to", async () => {
    const opened = startApp();
    const user = userEvent.setup();
    renderText("[write to us](mailto:hello@example.com)");

    await user.click(await screen.findByRole("link", { name: "write to us" }));

    const dialog = await screen.findByRole("alertdialog", { name: "Open this link?" });
    await animationsDone(dialog);
    expect(within(dialog).getByText(/mailto:hello@example\.com/)).toBeVisible();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    expect(opened).toEqual([]);

    await user.click(within(dialog).getByRole("button", { name: "Open link" }));

    await waitFor(() => {
      expect(opened).toEqual([{ url: "mailto:hello@example.com", confirmed: true }]);
    });
  });

  it("opens nothing when the person cancels the question", async () => {
    const opened = startApp();
    const user = userEvent.setup();
    renderText("[write to us](mailto:hello@example.com)");
    await user.click(await screen.findByRole("link", { name: "write to us" }));
    const dialog = await screen.findByRole("alertdialog");
    await animationsDone(dialog);

    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    expect(opened).toEqual([]);
  });

  it.each([
    ["javascript:alert(1)", "run script"],
    ["file:///C:/Windows/System32/cmd.exe", "run a program"],
    ["data:text/html,hi", "show data"],
  ])("does not make a link of %s", async (address, label) => {
    const opened = startApp();
    const user = userEvent.setup();
    renderText(`[${label}](${address})`);

    const text = await screen.findByText(new RegExp(label, "u"));
    await user.click(text);

    expect(screen.queryByRole("link", { name: new RegExp(label, "u") })).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(opened).toEqual([]);
  });

  it("shows the error code when Windows cannot open a link", async () => {
    startApp({ failOpen: true });
    const user = userEvent.setup();
    renderText("[the docs](https://example.com/docs)");

    await user.click(await screen.findByRole("link", { name: "the docs" }));

    expect(await screen.findByText("Something went wrong (ARD-APP-004)")).toBeInTheDocument();
  });
});

describe("Markdown while a reply streams", () => {
  it("draws a code block that is not closed yet, and finishes it when the rest arrives", async () => {
    startApp();
    const { rerender, container } = renderText("Here is code:\n\n```ts\nconst a = 1;", true);

    await waitFor(() => {
      expect(container.querySelector("code")?.textContent).toContain("const a = 1;");
    });

    rerender(
      <>
        <MarkdownText
          text={"Here is code:\n\n```ts\nconst a = 1;\nconst b = 2;\n```"}
          streaming={false}
        />
        <Toaster />
      </>,
    );

    await waitFor(() => {
      expect(container.querySelector("code")?.textContent).toContain("const b = 2;");
    });
  });
});
