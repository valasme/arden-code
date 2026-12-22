import { render, screen } from "@testing-library/react";

import { Command, CommandInput } from "./command";

import "@/styles/global.css";

const root = document.documentElement;

afterEach(() => {
  root.classList.remove("dark", "light");
});

describe("The palette's search line (#400)", () => {
  it.each(["light", "dark"])("has the palette's own color in %s", (theme) => {
    root.classList.add(theme);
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
