import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { AvailablePlugin, Project } from "@/ipc/bindings";
import { choose } from "@/test/choices";
import { folderProject } from "@/test/sessions";

import { InstallDialog } from "./InstallDialog";

import "@/styles/global.css";

const github: AvailablePlugin = {
  agent: "claude",
  id: "github@claude-plugins-official",
  name: "github",
  marketplace: "claude-plugins-official",
  description: null,
  version: null,
  installs: null,
  source: "./plugins/github",
};

const website = folderProject("site", "website", true);
const billing = folderProject("api", "billing-api", true);

type OnInstall = (scope: "user" | "local" | "project", project: Project | undefined) => void;

function dialog(projects: readonly Project[], onInstall: OnInstall) {
  return (
    <InstallDialog
      plugin={github}
      projects={projects}
      open
      onOpenChange={() => {}}
      onInstall={onInstall}
    />
  );
}

describe("The install dialog's project (ADR 0053)", () => {
  it("asks for another project, and installs in none, when the one chosen is no longer open", async () => {
    const onInstall = vi.fn<OnInstall>();
    const user = userEvent.setup();
    const { rerender } = render(dialog([website, billing], onInstall));
    const asked = await screen.findByRole("dialog", { name: "Install github" });
    await user.click(within(asked).getByRole("radio", { name: /For everyone in this project/ }));
    await choose(user, within(asked).getByRole("combobox", { name: "Project" }), "billing-api");

    // billing-api is closed while the dialog is open.
    rerender(dialog([website], onInstall));

    expect(asked).toHaveTextContent("The project you chose is no longer open. Choose another.");
    expect(within(asked).getByRole("button", { name: "Install" })).toBeDisabled();
    expect(onInstall).not.toHaveBeenCalled();
    const project = within(asked).getByRole("combobox", { name: "Project" });
    expect(project).toHaveTextContent("Choose a project");
    expect(project).toHaveAccessibleDescription(
      "The project you chose is no longer open. Choose another.",
    );

    await choose(user, project, "website");
    await user.click(within(asked).getByRole("button", { name: "Install" }));
    expect(onInstall).toHaveBeenCalledWith("project", website);
  });
});
