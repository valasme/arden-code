import { render, screen, waitFor } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";

import { RadioGroup, RadioGroupButton, RadioGroupItem } from "./radio-group";

import "@/styles/global.css";

const scopes = ["user", "project", "local"] as const;

function renderScopes({
  chosen,
  onChoose = () => {},
  disabled = false,
  without,
}: {
  chosen?: string;
  onChoose?: (value: string) => void;
  disabled?: boolean;
  /** The one option that cannot be chosen. */
  without?: string;
} = {}) {
  return render(
    <>
      <button type="button">Before</button>
      <h2 id="scope">Scope</h2>
      <p id="scope-note">Who the plugin is for.</p>
      <RadioGroup
        aria-labelledby="scope"
        aria-describedby="scope-note"
        defaultValue={chosen ?? ""}
        onValueChange={onChoose}
        disabled={disabled}
      >
        {scopes.map((scope) => (
          <div key={scope}>
            <RadioGroupItem id={`scope-${scope}`} value={scope} disabled={scope === without} />
            <label htmlFor={`scope-${scope}`}>{scope}</label>
          </div>
        ))}
      </RadioGroup>
      <button type="button">After</button>
    </>,
  );
}

const radio = (name: string) => screen.getByRole("radio", { name });

/** Presses an arrow as a finger does, held until the option it leads to has the focus. */
async function arrowTo(user: UserEvent, key: string, name: string) {
  await user.keyboard(`{${key}>}`);
  await waitFor(() => {
    expect(radio(name)).toHaveFocus();
  });
  await user.keyboard(`{/${key}}`);
}

describe("RadioGroup", () => {
  it("is a group named and described by the page, of radios named by their labels", () => {
    renderScopes({ chosen: "project" });

    const group = screen.getByRole("radiogroup", { name: "Scope" });
    expect(group).toHaveAccessibleDescription("Who the plugin is for.");
    expect(screen.getAllByRole("radio")).toHaveLength(3);
    expect(radio("project")).toBeChecked();
    expect(radio("user")).not.toBeChecked();
  });

  it("chooses an option when it or its label is pressed", async () => {
    const user = userEvent.setup();
    const chosen: string[] = [];
    renderScopes({ chosen: "project", onChoose: (value) => chosen.push(value) });

    await user.click(radio("local"));
    await user.click(screen.getByText("user"));

    expect(chosen).toEqual(["local", "user"]);
    expect(radio("user")).toBeChecked();
  });

  it("is one stop for Tab, at the chosen option", async () => {
    const user = userEvent.setup();
    renderScopes({ chosen: "project" });

    await user.click(screen.getByRole("button", { name: "Before" }));
    await user.tab();
    expect(radio("project")).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "After" })).toHaveFocus();
    await user.tab({ shift: true });
    expect(radio("project")).toHaveFocus();
  });

  it("chooses the next and the one before with the arrow keys, and goes round at the ends", async () => {
    const user = userEvent.setup();
    const chosen: string[] = [];
    renderScopes({ chosen: "project", onChoose: (value) => chosen.push(value) });
    await user.click(screen.getByRole("button", { name: "Before" }));
    await user.tab();

    await arrowTo(user, "ArrowDown", "local");
    await arrowTo(user, "ArrowRight", "user");
    await arrowTo(user, "ArrowUp", "local");
    await arrowTo(user, "ArrowLeft", "project");

    expect(chosen).toEqual(["local", "user", "local", "project"]);
  });

  it("chooses with Space, not with Enter, when nothing is chosen yet", async () => {
    const user = userEvent.setup();
    const chosen: string[] = [];
    renderScopes({ onChoose: (value) => chosen.push(value) });

    await user.click(screen.getByRole("button", { name: "Before" }));
    await user.tab();
    expect(radio("user")).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(chosen).toEqual([]);

    await user.keyboard(" ");
    expect(chosen).toEqual(["user"]);
  });

  it("passes over an option that cannot be chosen", async () => {
    const user = userEvent.setup();
    const chosen: string[] = [];
    renderScopes({ chosen: "user", without: "project", onChoose: (value) => chosen.push(value) });
    expect(radio("project")).toBeDisabled();

    await user.click(radio("project"));
    expect(chosen).toEqual([]);

    await user.click(radio("user"));
    await arrowTo(user, "ArrowDown", "local");
    expect(chosen).toEqual(["local"]);
  });

  it("does nothing when all of it is disabled, and Tab passes it", async () => {
    const user = userEvent.setup();
    const chosen: string[] = [];
    renderScopes({ chosen: "user", disabled: true, onChoose: (value) => chosen.push(value) });

    for (const scope of scopes) expect(radio(scope)).toBeDisabled();
    await user.click(radio("local"));
    await user.click(screen.getByRole("button", { name: "Before" }));
    await user.tab();

    expect(screen.getByRole("button", { name: "After" })).toHaveFocus();
    expect(chosen).toEqual([]);
  });

  it("rounds only the ends of a row of joined buttons, and draws one line between two", () => {
    render(
      <RadioGroup aria-label="Theme" className="flex w-auto gap-0" defaultValue="light">
        <RadioGroupButton value="light">Light</RadioGroupButton>
        <RadioGroupButton value="dark">Dark</RadioGroupButton>
        <RadioGroupButton value="system">System</RadioGroupButton>
      </RadioGroup>,
    );

    const look = ["Light", "Dark", "System"].map((name) => {
      const style = getComputedStyle(radio(name));
      return {
        start: style.borderStartStartRadius !== "0px",
        end: style.borderEndEndRadius !== "0px",
        line: style.borderInlineStartWidth,
      };
    });
    expect(look).toEqual([
      { start: true, end: false, line: "1px" },
      { start: false, end: false, line: "0px" },
      { start: false, end: true, line: "0px" },
    ]);
  });
});
