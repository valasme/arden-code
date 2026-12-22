import { expect, test, type Page } from "@playwright/test";

const themes = [
  { name: "light", colorScheme: "light", forcedColors: "none", search: "" },
  { name: "dark", colorScheme: "dark", forcedColors: "none", search: "" },
  // Following the system never gives Black, so the page is asked for it, on a light system.
  { name: "black", colorScheme: "light", forcedColors: "none", search: "?theme=black" },
  // Windows contrast themes report forced colors; dark is the more common high contrast palette.
  { name: "high-contrast", colorScheme: "dark", forcedColors: "active", search: "" },
] as const;

async function openDesignSystem(page: Page, search = "") {
  await page.goto(`/dev/design-system${search}`);
  // The first load of a cold dev server compiles the page and may reload it once, which on a slow
  // runner takes longer than a test's usual 5 seconds.
  await expect(page.getByRole("heading", { level: 1, name: "Design system" })).toBeVisible({
    timeout: 30_000,
  });
  await page.evaluate(() => document.fonts.ready);
  // The code sample is colored when its grammar has loaded, a moment after the page.
  await expect(
    page.locator('[data-streamdown="code-block-body"] code span[style]').first(),
  ).toBeVisible();
}

/**
 * What a screenshot of the window would miss, in CSS pixels: nothing, when every value is 0 or
 * less. It looks down and to both sides: a control pushed past the side of the page is cut off as
 * surely as one below the window. Base UI keeps an input of no size in the window's corner for each
 * switch, radio and select, hidden from everyone, so those don't count: their buttons do.
 */
const missedByTheWindow = (page: Page) =>
  page.evaluate(() => {
    const region = document.querySelector("[data-area=session]");
    const content = region?.querySelector("main");
    const statusBar = document.querySelector("[data-area=statusbar]");
    const bounds = region?.getBoundingClientRect();
    const controls = [
      ...(content?.querySelectorAll(
        "button, input:not([aria-hidden=true]), [role=switch], [role=radio], [role=slider], [role=checkbox]",
      ) ?? []),
    ].map((control) => control.getBoundingClientRect());
    return {
      scrolledAway: region ? region.scrollHeight - region.clientHeight : Number.NaN,
      pageBelowTheWindow: (content?.getBoundingClientRect().bottom ?? Number.NaN) - innerHeight,
      frameBelowTheWindow: (statusBar?.getBoundingClientRect().bottom ?? Number.NaN) - innerHeight,
      scrolledSideways: region ? region.scrollWidth - region.clientWidth : Number.NaN,
      windowScrolledSideways: document.documentElement.scrollWidth - innerWidth,
      controlPastTheRight: Math.max(
        ...controls.map(({ right }) => right - (bounds?.right ?? Number.NaN)),
      ),
      controlPastTheLeft: Math.max(
        ...controls.map(({ left }) => (bounds?.left ?? Number.NaN) - left),
      ),
    };
  });

/**
 * Waits until the browser has drawn the window twice. A code block in a reply has Streamdown's
 * content-visibility: auto: off screen it has a stand-in height, and it takes its real one only in
 * a frame after it comes into view, so a measurement taken at once can miss it.
 */
const drawn = (page: Page) =>
  page.evaluate(
    () =>
      new Promise((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(resolve);
        });
      }),
  );

/** The theme's system colors, read from a sample drawn in each in turn. */
const systemColors = (page: Page) =>
  page.evaluate(() => {
    const sample = document.createElement("span");
    document.body.append(sample);
    sample.style.color = "Canvas";
    const canvas = getComputedStyle(sample).color;
    sample.style.color = "LinkText";
    const linkText = getComputedStyle(sample).color;
    sample.style.color = "Highlight";
    const highlight = getComputedStyle(sample).color;
    sample.remove();
    return { canvas, linkText, highlight };
  });

/**
 * Opens the page in a window tall enough to show all of it, so a screenshot sees everything. The
 * app's frame is as tall as the window and the page scrolls inside the session view, so it is the
 * window that has to grow: the frame then lays out as it would in a tall window.
 */
async function showWholePage(page: Page, search = "") {
  await openDesignSystem(page, search);
  /* oxlint-disable no-await-in-loop -- each step measures the layout the one before it made */
  for (let step = 0; step < 5; step += 1) {
    await drawn(page);
    const { scrolledAway } = await missedByTheWindow(page);
    if (scrolledAway <= 0) break;
    const { width, height } = page.viewportSize() ?? { width: 1100, height: 900 };
    await page.setViewportSize({ width, height: height + Math.ceil(scrolledAway) });
  }
  /* oxlint-enable no-await-in-loop */
  // A screenshot that would miss part of the page fails here, not by passing quietly.
  await drawn(page);
  const missed = await missedByTheWindow(page);
  expect(Math.max(...Object.values(missed)), JSON.stringify(missed)).toBeLessThanOrEqual(0);
}

for (const { name, colorScheme, forcedColors, search } of themes) {
  test(
    `the design system page looks right in ${name}`,
    { tag: "@screenshot" },
    async ({ page }) => {
      await page.emulateMedia({ colorScheme, forcedColors });
      await showWholePage(page, search);

      // The window is the whole page now; the document itself never scrolls.
      await expect(page).toHaveScreenshot(`${name}.png`);
    },
  );
}

for (const { name, colorScheme, forcedColors, search } of themes) {
  test(`a toast looks right in ${name}`, { tag: "@screenshot" }, async ({ page }) => {
    await page.emulateMedia({ colorScheme, forcedColors });
    await openDesignSystem(page, search);

    // The error toast has every part: icon, title, description, action and close button.
    await page.getByRole("button", { name: "Error", exact: true }).click();

    await expect(page.locator("[data-sonner-toast]")).toHaveScreenshot(`toast-${name}.png`);
  });
}

for (const { name, colorScheme, forcedColors, search } of themes) {
  test(
    `the message box's choices look right in ${name}`,
    { tag: "@screenshot" },
    async ({ page }) => {
      await page.emulateMedia({ colorScheme, forcedColors });
      await openDesignSystem(page, search);

      // The whole page's screenshot is 1% tolerant: this one is of the four menus alone.
      await expect(page.locator("[data-message-choices-sample]")).toHaveScreenshot(
        `choices-${name}.png`,
      );
    },
  );
}

for (const { name, colorScheme, forcedColors, search } of themes) {
  test(
    `an open menu, the keyboard on a row that is not checked, looks right in ${name} (#290)`,
    { tag: "@screenshot" },
    async ({ page }) => {
      await page.emulateMedia({ colorScheme, forcedColors });
      await openDesignSystem(page, search);

      await page.getByRole("button", { name: "Model: Opus" }).focus();
      await page.keyboard.press("Enter");
      const menu = page.getByRole("menu");
      await menu.getByRole("menuitemradio", { name: "Opus" }).focus();
      await page.keyboard.press("ArrowDown");
      await expect(menu.getByRole("menuitemradio", { name: "Sonnet" })).toBeFocused();

      await expect(menu).toHaveScreenshot(`menu-${name}.png`, { animations: "disabled" });
    },
  );
}

for (const { name, colorScheme, forcedColors, search } of themes) {
  test(`Changes looks right in ${name}`, { tag: "@screenshot" }, async ({ page }) => {
    await page.emulateMedia({ colorScheme, forcedColors });
    await openDesignSystem(page, search);

    // Each kind of file, one opened to its tinted, marked lines (ADR 0070).
    await expect(page.locator("[data-changes-sample]")).toHaveScreenshot(`changes-${name}.png`);
  });
}

for (const { name, colorScheme, forcedColors, search } of themes) {
  test(`the rewind dialog looks right in ${name}`, { tag: "@screenshot" }, async ({ page }) => {
    await page.emulateMedia({ colorScheme, forcedColors });
    await openDesignSystem(page, search);

    // The three choices, the turns and files that go, and the two warnings (ADR 0071).
    await page.getByRole("button", { name: "Rewind dialog" }).click();

    await expect(page.getByRole("alertdialog", { name: "Rewind to here?" })).toHaveScreenshot(
      `rewind-${name}.png`,
    );
  });
}

for (const cornerRadius of ["none", "large"]) {
  test(
    `the design system page looks right with a corner radius of ${cornerRadius} (#407)`,
    { tag: "@screenshot" },
    async ({ page }) => {
      await page.emulateMedia({ colorScheme: "light" });
      await showWholePage(page, `?cornerRadius=${cornerRadius}`);

      await expect(page).toHaveScreenshot(`corners-${cornerRadius}.png`);
    },
  );
}

test(
  "the design system page looks right at 200% zoom",
  { tag: "@screenshot" },
  async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await showWholePage(page, "?zoom=2");

    await expect(page).toHaveScreenshot("zoom-200.png");
  },
);

// The window's minimum width (tauri.conf.json) at 100%, 150% and 200% (#371), and a window twice as
// wide at 200%: the Zoom setting grows every rem, so a wider window at a larger zoom lays out as a
// narrow one.
for (const { width, zoom } of [
  { width: 500, zoom: 1 },
  { width: 500, zoom: 1.5 },
  { width: 500, zoom: 2 },
  { width: 1000, zoom: 2 },
]) {
  test(`at ${zoom * 100}% zoom in a ${width} px window, nothing runs off a side`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await showWholePage(page, `?zoom=${zoom}`);

    const missed = await missedByTheWindow(page);
    expect(
      Math.max(
        missed.scrolledSideways,
        missed.windowScrolledSideways,
        missed.controlPastTheRight,
        missed.controlPastTheLeft,
      ),
      JSON.stringify(missed),
    ).toBeLessThanOrEqual(0);
  });
}

test("the page follows the Windows theme live", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await openDesignSystem(page);
  await expect(page.locator("html")).toHaveClass(/light/);

  await page.emulateMedia({ colorScheme: "dark" });

  await expect(page.locator("html")).toHaveClass(/dark/);
});

test("an explicit theme choice overrides Windows", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await openDesignSystem(page, "?theme=light");

  await expect(page.locator("html")).toHaveClass(/light/);
});

test("keyboard focus shows a 1px outline, and mouse clicks show none", async ({ page }) => {
  await openDesignSystem(page);
  const outline = (selector: string) =>
    page.locator(selector).evaluate((element) => {
      const style = getComputedStyle(element);
      return { width: style.outlineWidth, style: style.outlineStyle, offset: style.outlineOffset };
    });

  const button = page.getByRole("button", { name: "Default" }).first();

  // A mouse click focuses the button but must not draw a ring.
  await button.click();
  await expect(button).toBeFocused();
  expect(await button.evaluate((element) => getComputedStyle(element).outlineStyle)).toBe("none");

  // Tabbing away and back shows the quiet keyboard ring.
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(button).toBeFocused();
  const keyboardRing = await button.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      width: style.outlineWidth,
      style: style.outlineStyle,
      offset: style.outlineOffset,
      shadow: style.boxShadow,
    };
  });
  expect(keyboardRing).toEqual({ width: "1px", style: "solid", offset: "1px", shadow: "none" });
  expect(await outline("#ds-field-filled")).toMatchObject({ style: "none" });
});

test("the text fields are the app's own Input, filled, empty and invalid", async ({ page }) => {
  await openDesignSystem(page);
  const filled = page.getByRole("textbox", { name: "A text field" });
  const empty = page.getByRole("textbox", { name: "An empty field" });
  const invalid = page.getByRole("textbox", { name: "A name that is too long" });

  await Promise.all(
    [filled, empty, invalid].map((field) => expect(field).toHaveAttribute("data-slot", "input")),
  );
  await expect(filled).toHaveValue("A rounded field");
  await expect(empty).toHaveValue("");
  await expect(empty).toHaveAttribute("placeholder", "owner/repo");
  await expect(invalid).toHaveAttribute("aria-invalid", "true");
  const border = (field: typeof filled) =>
    field.evaluate((element) => getComputedStyle(element).borderTopColor);
  expect(await border(invalid)).not.toBe(await border(filled));
});

test("a list of choices is the app's own Select, with one chosen and with none", async ({
  page,
}) => {
  await openDesignSystem(page);
  const chosen = page.getByRole("combobox", { name: "A list of choices" });
  await expect(chosen).toHaveText("Newest first");
  await expect(page.getByRole("combobox", { name: "Nothing chosen yet" })).toHaveText(
    "Choose an order",
  );

  await chosen.click();
  await page.getByRole("option", { name: "By name" }).click();

  await expect(chosen).toHaveText("By name");
  await expect(page.getByRole("listbox")).toHaveCount(0);
});

test("in a high contrast theme, borders and the focus outline stay visible", async ({ page }) => {
  await page.emulateMedia({ forcedColors: "active", colorScheme: "dark" });
  await openDesignSystem(page);

  const input = page.getByRole("textbox", { name: "A text field" });
  await input.focus();
  await page.keyboard.press("Shift+Tab");
  await input.focus();

  const look = await input.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      borderWidth: style.borderTopWidth,
      borderStyle: style.borderTopStyle,
      borderColor: style.borderTopColor,
      outlineStyle: style.outlineStyle,
      outlineColor: style.outlineColor,
    };
  });
  const { canvas } = await systemColors(page);

  expect(look.borderStyle).toBe("solid");
  expect(look.borderWidth).toBe("1px");
  expect(look.borderColor).not.toBe(canvas);
  expect(look.outlineStyle).toBe("solid");
  expect(look.outlineColor).not.toBe(canvas);
});

test("in a high contrast theme, a checked radio button keeps its ring and dot (#238)", async ({
  page,
}) => {
  await page.emulateMedia({ forcedColors: "active", colorScheme: "dark" });
  await openDesignSystem(page);

  const look = (name: string) =>
    page.getByRole("radio", { name, exact: true }).evaluate((element) => {
      const dot = element.querySelector("[data-slot=radio-group-indicator] span");
      return {
        ring: getComputedStyle(element).borderTopColor,
        dot: dot ? getComputedStyle(dot).backgroundColor : null,
      };
    });
  const { canvas } = await systemColors(page);
  const checked = await look("Checked");
  const unchecked = await look("Not checked");

  expect(checked.ring).not.toBe(canvas);
  expect(checked.dot).not.toBeNull();
  expect(checked.dot).not.toBe(canvas);
  expect(checked.dot).not.toBe("rgba(0, 0, 0, 0)");
  expect(unchecked.ring).not.toBe(canvas);
  expect(unchecked.dot).toBeNull();
});

/** How a menu row shows the focus and the check: its outline and its underline. */
const rowLook = (row: ReturnType<Page["getByRole"]>) =>
  row.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      outline: style.outlineStyle === "none" ? null : style.outlineColor,
      underline: style.textDecorationLine.includes("underline"),
    };
  });

test("in a high contrast theme, the menu row the keyboard is on has an outline, apart from the checked one (#290)", async ({
  page,
}) => {
  await page.emulateMedia({ forcedColors: "active", colorScheme: "dark" });
  await openDesignSystem(page);

  await page.getByRole("button", { name: "Model: Opus" }).focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu");
  const opus = menu.getByRole("menuitemradio", { name: "Opus" });
  const sonnet = menu.getByRole("menuitemradio", { name: "Sonnet" });
  await expect(opus).toHaveAttribute("aria-checked", "true");
  // The keyboard goes from the checked row to the next one, which is not checked.
  await opus.focus();
  await page.keyboard.press("ArrowDown");
  await expect(sonnet).toBeFocused();
  const { highlight } = await systemColors(page);

  expect(await rowLook(sonnet)).toEqual({ outline: highlight, underline: false });
  expect(await rowLook(opus)).toEqual({ outline: null, underline: true });
});

test("in a high contrast theme, a link in an agent's reply has the theme's link color", async ({
  page,
}) => {
  await page.emulateMedia({ forcedColors: "active", colorScheme: "dark" });
  await openDesignSystem(page);

  const link = page.getByRole("link", { name: "link", exact: true });
  const { canvas, linkText } = await systemColors(page);
  const color = await link.evaluate((element) => getComputedStyle(element).color);

  expect(color).toBe(linkText);
  expect(color).not.toBe(canvas);
});
