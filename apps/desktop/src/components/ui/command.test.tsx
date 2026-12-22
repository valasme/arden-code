import { render, screen } from "@testing-library/react";

import { everyTheme, inTheme } from "@/test/colors";

import { Command, CommandInput } from "./command";

import "@/styles/global.css";

describe("The palette's search line (#400)", () => {
  it.each(everyTheme)("has the palette's own color in %s", (theme) => {
    inTheme(theme);
    render(
      <Command search="" onSearchChange={() => {}}>
        <CommandInput placeholder="Search" />
      </Command>,
    );

    const line = screen.getByRole("combobox").closest('[data-slot="input-group"]');
    if (!line) throw new Error("the search line is not on the page");
    expect(getComputedStyle(line).backgroundColor).toBe("rgba(0, 0, 0, 0)");
  });
});
