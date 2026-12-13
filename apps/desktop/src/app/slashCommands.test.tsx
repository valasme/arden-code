import { createMemoryHistory } from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { page } from "vitest/browser";

import type { Catalog, Session, SlashCommand } from "@/ipc/bindings";
import { useLayoutStore } from "@/state/layout";
import { useOverlayStore } from "@/state/overlays";
import { useSessionDialogsStore } from "@/state/sessionDialogs";
import { animationsDone } from "@/test/animations";
import { expectNoAccessibilityViolations } from "@/test/axe";
import { folderProject, sessionNamed, startSessionsRust } from "@/test/sessions";

import { App } from "./App";

import "@/styles/global.css";

function command(name: string, extra: Partial<SlashCommand> = {}): SlashCommand {
  return { name, description: "", argumentHint: "", aliases: [], builtin: false, ...extra };
}

const catalog: Catalog = {
  terminalCommands: ["doctor"],
  models: [
    {
      value: "default",
      displayName: "Default",
      description: "",
      resolvedModel: null,
      efforts: ["low", "medium", "high", "extraHigh", "max"],
    },
    {
      value: "opus",
      displayName: "Opus 5.5",
      description: "",
      resolvedModel: "claude-opus-5-5",
      efforts: ["low", "medium", "high", "extraHigh", "max"],
    },
    {
      value: "claude-opus-4-6",
      displayName: "Opus 4.6",
      description: "",
      resolvedModel: null,
      efforts: ["low", "medium", "high", "max"],
    },
  ],
  commands: [
    command("compact", {
      builtin: true,
      description: "Free up context by summarizing the conversation so far",
      argumentHint: "<optional custom summarization instructions>",
    }),
    command("context", { builtin: true, description: "Show current context usage" }),
    command("doctor", { builtin: true }),
    command("model", { builtin: true, argumentHint: "<model>" }),
    command("mattpocock-skills:tdd", {
      aliases: ["tdd"],
      description: "(mattpocock-skills) Test-driven development.",
    }),
    command("docx", { description: "Work with Word documents." }),
    command("github:create_issue (MCP)", { argumentHint: "<title>" }),
  ],
};

function answered(agent: "claude" | "demo" = "claude"): Session {
  return {
    ...sessionNamed("session-1", "Fix the build", "playground", agent),
    turns: [
      {
        id: "turn-1",
        prompt: "Fix the build",
        origin: { kind: "message" },
        startedAt: "2026-10-03T09:00:00Z",
        status: "done",
        canRewind: false,
        items: [{ type: "text", id: "turn-1-text", text: "Fixed." }],
      },
    ],
  };
}

/** A session of three of Claude's replies, the second to background work, then a question. */
function talkative(): Session {
  const session = answered();
  const turn = session.turns[0]!;
  session.turns.push(
    {
      ...turn,
      id: "turn-2",
      prompt: "",
      origin: {
        kind: "backgroundWork",
        summaries: ["The search found three files.", "The build passed."],
      },
      items: [{ type: "text", id: "turn-2-text", text: "Both are done." }],
    },
    {
      ...turn,
      id: "turn-3",
      prompt: "Ship it",
      items: [{ type: "text", id: "turn-3-text", text: "Shipped." }],
    },
    { ...turn, id: "turn-4", prompt: "Thanks", items: [] },
  );
  return session;
}

async function open(agent: "claude" | "demo" = "claude", session = answered(agent)) {
  const rust = startSessionsRust({ sessions: [session], catalog });
  const user = userEvent.setup();
  render(<App history={createMemoryHistory({ initialEntries: ["/session/session-1"] })} />);
  const box = await screen.findByRole("textbox", { name: "Message" });
  // The list of commands arrives a moment after the page.
  if (agent === "claude") await screen.findByRole("button", { name: /^Model:/ });
  return { rust, user, box };
}

const optionNames = () =>
  screen.queryAllByRole("option").map((item) => item.querySelector("span span")?.textContent);

beforeEach(async () => {
  await page.viewport(1280, 800);
  useLayoutStore.setState(useLayoutStore.getInitialState());
  useOverlayStore.setState(useOverlayStore.getInitialState());
  useSessionDialogsStore.setState(useSessionDialogsStore.getInitialState());
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
});

describe("Slash commands in the message box (ADR 0042)", () => {
  it("lists Claude Code's commands for a slash, without the ones bound to its terminal", async () => {
    const { user, box } = await open();

    await user.type(box, "/");

    const list = await screen.findByRole("listbox", { name: "Slash commands" });
    // Claude Code's own, then those Arden Code runs itself (#214).
    expect(optionNames().slice(0, 6)).toEqual([
      "/compact",
      "/context",
      "/model",
      "/mattpocock-skills:tdd",
      "/docx",
      "/github:create_issue (MCP)",
    ]);
    expect(optionNames()).not.toContain("/doctor");
    expect(within(list).getByRole("option", { name: /\/compact/ })).toHaveTextContent(
      "Free up context by summarizing the conversation so far",
    );
    expect(within(list).getByRole("option", { name: /\/mattpocock-skills:tdd/ })).toHaveTextContent(
      "mattpocock-skills",
    );
  });

  it("lists a project's own commands in its sessions only, and the Playground's until a project's are heard", async () => {
    const billing = folderProject("billing", "billing-api", true);
    const website = folderProject("website", "website", true);
    const fresh = folderProject("fresh", "fresh", true);
    const deploy = command("deploy-site", { description: "The website's own." });
    startSessionsRust({
      folders: [billing, website, fresh],
      sessions: [
        { ...answered(), id: "in-billing", projectId: billing.id },
        { ...answered(), id: "in-website", projectId: website.id },
        { ...answered(), id: "in-fresh", projectId: fresh.id },
      ],
      catalog: (projectId) =>
        projectId === website.id
          ? { ...catalog, commands: [...catalog.commands, deploy] }
          : projectId === fresh.id
            ? { commands: [], models: [], terminalCommands: [] }
            : catalog,
    });
    const user = userEvent.setup();
    const history = createMemoryHistory({ initialEntries: ["/session/in-website"] });
    render(<App history={history} />);
    const slashIn = async (id: string) => {
      history.push(`/session/${id}`);
      await screen.findByRole("button", { name: /^Model:/ });
      const box = await screen.findByRole("textbox", { name: "Message" });
      await user.clear(box);
      await user.type(box, "/");
      await screen.findByRole("listbox", { name: "Slash commands" });
      const names = optionNames();
      await user.clear(box);
      return names;
    };

    expect(await slashIn("in-website")).toContain("/deploy-site");
    expect(await slashIn("in-billing")).not.toContain("/deploy-site");
    // Nothing heard in the fresh project yet: the Playground's stand in.
    expect(await slashIn("in-fresh")).toContain("/compact");
  });

  it("filters as the person types, by an alias too", async () => {
    const { user, box } = await open();

    await user.type(box, "/tdd");

    expect(optionNames()).toEqual(["/mattpocock-skills:tdd"]);
    expect(box).toHaveAttribute("aria-activedescendant");
  });

  it("says when nothing matches, and sends what was typed", async () => {
    const { rust, user, box } = await open();

    await user.type(box, "/zzz");

    expect((await screen.findAllByText("No slash command matches")).length).toBeGreaterThan(0);
    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(rust.sent()).toHaveLength(1);
    });
    expect(rust.sent()[0]?.payload).toMatchObject({ text: "/zzz" });
  });

  it("moves with the arrow keys and fills in the command with Tab", async () => {
    const { user, box } = await open();

    await user.type(box, "/c");
    // Arden Code's /copy and /cd match by their names too, and /rewind by its alias /checkpoint,
    // before a match by a later word (#214, ADR 0071, ADR 0074).
    expect(optionNames()).toEqual([
      "/compact",
      "/context",
      "/copy",
      "/cd",
      "/rewind",
      "/github:create_issue (MCP)",
    ]);
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("option", { name: /\/context/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await user.keyboard("{Tab}");

    expect(box).toHaveValue("/context ");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("sends a command that takes no arguments with Enter, and fills in one that does", async () => {
    const { rust, user, box } = await open();

    await user.type(box, "/cont{Enter}");
    await waitFor(() => {
      expect(rust.sent()).toHaveLength(1);
    });
    expect(rust.sent()[0]?.payload).toMatchObject({ text: "/context" });
  });

  it("fills in a command that takes arguments instead of sending it", async () => {
    const { rust, user, box } = await open();

    await user.type(box, "/comp{Enter}");

    expect(box).toHaveValue("/compact ");
    expect(rust.sent()).toHaveLength(0);
  });

  it("closes the list with Escape and keeps the text", async () => {
    const { user, box } = await open();

    await user.type(box, "/c");
    await user.keyboard("{Escape}");

    expect(screen.queryByRole("listbox")).toBeNull();
    expect(box).toHaveValue("/c");
  });

  it("takes a command with a click", async () => {
    const { user, box } = await open();

    await user.type(box, "/comp");
    await user.click(await screen.findByRole("option", { name: /\/compact/ }));

    expect(box).toHaveValue("/compact ");
  });

  it("is not there for a Demo agent session", async () => {
    const { user, box } = await open("demo");

    await user.type(box, "/");

    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("has no accessibility violations while it is open", async () => {
    const { user, box } = await open();

    await user.type(box, "/");
    await screen.findByRole("listbox");

    await expectNoAccessibilityViolations(document.body);
  });
});

describe("Slash commands past the first word (ADR 0052)", () => {
  it("lists only skills for a slash after another command, without built-in commands or MCP prompts", async () => {
    const { user, box } = await open();

    await user.type(box, "/tdd /");

    expect(await screen.findByRole("listbox", { name: "Slash commands" })).toBeVisible();
    expect(optionNames()).toEqual(["/mattpocock-skills:tdd", "/docx"]);
  });

  it("lists skills for a slash after plain text, filtered as the first word's list is", async () => {
    const { user, box } = await open();

    await user.type(box, "Write the report with /do");

    expect(optionNames()).toEqual(["/docx"]);
    expect((await screen.findAllByText("1 slash command")).length).toBeGreaterThan(0);
  });

  it("fills in the skill with Enter on a later word, and never sends", async () => {
    const { rust, user, box } = await open();

    await user.type(box, "/tdd /do{Enter}");

    expect(box).toHaveValue("/tdd /docx ");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(rust.sent()).toHaveLength(0);
  });

  it("never sends with Enter while a later word's list is open, even when nothing matches", async () => {
    const { rust, user, box } = await open();

    await user.type(box, "/tdd /zzz");
    expect((await screen.findAllByText("No slash command matches")).length).toBeGreaterThan(0);
    await user.keyboard("{Enter}");

    expect(rust.sent()).toHaveLength(0);
    expect(box).toHaveValue("/tdd /zzz");
  });

  it("fills in only the word under the cursor, after moving back into an earlier word", async () => {
    const { user, box } = await open();

    await user.type(box, "/co /docx now");
    await user.keyboard("{Home}{ArrowRight}{ArrowRight}{ArrowRight}");
    expect(optionNames()).toEqual(["/compact", "/context", "/copy"]);
    await user.keyboard("{ArrowDown}{Tab}");

    expect(box).toHaveValue("/context /docx now");
    expect(box).toHaveProperty("selectionStart", "/context ".length);
  });

  it("sends the stacked skills as typed", async () => {
    const { rust, user, box } = await open();

    await user.type(box, "/tdd /docx{Escape} the parser{Enter}");

    await waitFor(() => {
      expect(rust.sent()).toHaveLength(1);
    });
    expect(rust.sent()[0]?.payload).toMatchObject({ text: "/tdd /docx the parser" });
  });

  it("never opens, fills or closes the list while a character is being composed", async () => {
    const { user, box } = await open();

    fireEvent.compositionStart(box);
    fireEvent.change(box, { target: { value: "/" } });
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.compositionEnd(box);
    fireEvent.change(box, { target: { value: "/" } });
    expect(await screen.findByRole("listbox")).toBeVisible();

    await user.type(box, "do");
    fireEvent.compositionStart(box);
    fireEvent.change(box, { target: { value: "/doc " } });
    fireEvent.keyDown(box, { key: "Enter", isComposing: true });
    // /skill-doctor matches by its word "doctor".
    expect(optionNames()).toEqual(["/docx", "/skill-doctor"]);
    expect(box).toHaveValue("/doc ");
    fireEvent.compositionEnd(box);
  });

  it("has no accessibility violations while a later word's list is open", async () => {
    const { user, box } = await open();

    await user.type(box, "Use /");
    await screen.findByRole("listbox");

    await expectNoAccessibilityViolations(document.body);
  });
});

describe("The slash commands that Arden Code runs itself (ADR 0042)", () => {
  it("/model sets the model like the menu does, and sends nothing", async () => {
    const { rust, user, box } = await open();

    await user.type(box, "/model Opus 4.6{Enter}");

    await waitFor(() => {
      expect(rust.callsTo("set_session_model")).toEqual([
        { id: "session-1", model: "claude-opus-4-6" },
      ]);
    });
    expect(await screen.findByRole("button", { name: "Model: Opus 4.6" })).toBeVisible();
    expect(rust.sent()).toHaveLength(0);
  });

  it("/model with a model Claude Code does not list says so and changes nothing", async () => {
    const { rust, user, box } = await open();

    await user.type(box, "/model gpt{Enter}");

    expect(await screen.findByText(/does not list a model called “gpt”/)).toBeInTheDocument();
    expect(rust.callsTo("set_session_model")).toEqual([]);
    expect(rust.sent()).toHaveLength(0);
  });

  it("/effort sets the effort, and auto leaves it to Claude Code", async () => {
    const { rust, user, box } = await open();

    await user.type(box, "/effort xhigh{Enter}");
    await waitFor(() => {
      expect(rust.callsTo("set_session_effort")).toEqual([
        { id: "session-1", effort: "extraHigh" },
      ]);
    });
    await user.type(box, "/effort auto{Enter}");
    await waitFor(() => {
      expect(rust.callsTo("set_session_effort")).toHaveLength(2);
    });

    expect(rust.callsTo("set_session_effort")[1]).toEqual({ id: "session-1", effort: null });
    expect(rust.sent()).toHaveLength(0);
  });

  it("/rename names the session, and with no name opens the Rename dialog", async () => {
    const { rust, user, box } = await open();

    await user.type(box, "/rename Better name{Enter}");
    await waitFor(() => {
      expect(rust.callsTo("rename_session")).toEqual([{ id: "session-1", name: "Better name" }]);
    });
    await user.type(box, "/rename{Enter}");

    const dialog = await screen.findByRole("dialog", { name: /Rename/ });
    await animationsDone(dialog);
    expect(dialog).toBeVisible();
    expect(rust.sent()).toHaveLength(0);
  });

  it("lists the commands Arden Code runs itself, which Claude Code does not report (#214)", async () => {
    const { user, box } = await open();

    await user.type(box, "/");

    await screen.findByRole("listbox", { name: "Slash commands" });
    expect(optionNames().slice(6)).toEqual([
      "/plan",
      "/plugin",
      "/resume",
      "/status",
      "/keybindings",
      "/theme",
      "/help",
      "/copy",
      "/export",
      "/release-notes",
      "/upgrade",
      "/diff",
      "/rewind",
      "/restart",
      "/privacy-settings",
      "/rate-limit-options",
      "/artifacts",
      "/add-dir",
      "/cd",
      "/btw",
      "/branch",
      "/fork",
      "/subtask",
      "/tasks",
      "/workflows",
      "/memory",
      "/permissions",
      "/hooks",
      "/skills",
      "/skill-doctor",
    ]);
    expect(screen.getByRole("option", { name: /^\/plan/ })).toHaveTextContent("Plan mode");
    expect(screen.getByRole("option", { name: /^\/restart/ })).toHaveTextContent(
      "Restart Claude Code for this session",
    );
    expect(screen.getByRole("option", { name: /^\/memory/ })).toHaveTextContent(
      "Open the memory files Claude Code reads in this project",
    );
    expect(screen.getByRole("option", { name: /^\/skills/ })).toHaveTextContent(
      "Turn the skills Claude Code lists in this project on or off",
    );
    expect(screen.getByRole("option", { name: /^\/skill-doctor/ })).toHaveTextContent(
      "Find the skills that cost the most tokens in this project",
    );
    // What follows /subtask is its task (ADR 0077).
    expect(screen.getByRole("option", { name: /^\/subtask/ })).toHaveTextContent("<task>");
  });

  it("/subtask asks Claude for a forked subagent, and the session shows it as typed (ADR 0077)", async () => {
    const { rust, user, box } = await open();

    await user.type(box, "/subtask draft the tests{Enter}");

    await waitFor(() => {
      expect(rust.sent().map((call) => call.payload)).toEqual([
        expect.objectContaining({
          text: "/subtask draft the tests",
          instruction:
            'Start a forked subagent in the background (the Agent tool with `subagent_type: "fork"` and `run_in_background: true`) to do this task, and don\'t wait for it: draft the tests',
        }),
      ]);
    });
    expect(await screen.findByText("/subtask draft the tests")).toBeVisible();
  });

  it("/subtask with no task fills itself in, and does nothing on Enter (ADR 0077)", async () => {
    const { rust, user, box } = await open();

    await user.type(box, "/subtask{Enter}");
    expect(box).toHaveValue("/subtask ");
    await user.keyboard("{Enter}");

    await waitFor(() => {
      expect(box).toHaveValue("/subtask");
    });
    expect(rust.sent()).toHaveLength(0);
  });

  it.each(["/background", "/bg", "/stop"])(
    "%s, which Arden Code leaves out, is not listed and is sent as typed (ADR 0077)",
    async (typed) => {
      const { rust, user, box } = await open();

      await user.type(box, typed);
      expect((await screen.findAllByText("No slash command matches")).length).toBeGreaterThan(0);
      await user.keyboard("{Enter}");

      await waitFor(() => {
        expect(rust.sent().map((call) => call.payload)).toEqual([
          expect.objectContaining({ text: typed, instruction: null }),
        ]);
      });
    },
  );

  it("/plan switches to Plan mode, then sends what follows as the message (#214)", async () => {
    const { rust, user, box } = await open();

    await user.type(box, "/plan fix the auth bug{Enter}");

    await waitFor(() => {
      expect(rust.callsTo("set_session_permission_mode")).toEqual([
        { id: "session-1", mode: "plan" },
      ]);
    });
    await waitFor(() => {
      expect(rust.sent().map((call) => call.payload)).toEqual([
        expect.objectContaining({ text: "fix the auth bug" }),
      ]);
    });
  });

  it("/plan with nothing after it only switches to Plan mode (#214)", async () => {
    const { rust, user, box } = await open();

    await user.type(box, "/plan{Enter}");

    await waitFor(() => {
      expect(rust.callsTo("set_session_permission_mode")).toHaveLength(1);
    });
    expect(rust.sent()).toHaveLength(0);
  });

  it.each([
    ["/plugin", "Plugins"],
    ["/status", "Agents"],
    ["/keybindings", "Keyboard"],
    ["/theme", "Appearance"],
  ])(
    "%s opens the page of Arden Code that does it, and sends nothing (#214)",
    async (typed, heading) => {
      const { rust, user, box } = await open();

      await user.type(box, `${typed}{Enter}`);

      expect(await screen.findByRole("heading", { level: 1, name: heading })).toBeVisible();
      expect(rust.sent()).toHaveLength(0);
    },
  );

  it("/skill-doctor, which Claude Code would hand to Claude, opens the Claude Code page and is never sent (ADR 0079)", async () => {
    const { rust, user, box } = await open();

    await user.type(box, "/skill-doctor{Enter}");

    expect(await screen.findByRole("heading", { level: 1, name: "Claude Code" })).toBeVisible();
    expect(rust.sent()).toHaveLength(0);
  });

  it("/resume opens the command palette, which lists the sessions (#214)", async () => {
    const { rust, user, box } = await open();

    await user.type(box, "/resume{Enter}");

    const palette = await screen.findByRole("dialog", { name: "Command palette" });
    await animationsDone(palette);
    expect(within(palette).getByRole("group", { name: "Sessions" })).toBeVisible();
    expect(rust.sent()).toHaveLength(0);
  });

  it("/help shows the keyboard shortcuts (#214)", async () => {
    const { rust, user, box } = await open();

    await user.type(box, "/help{Enter}");

    const sheet = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    // It fades in from transparent; seen before that, it would not count as visible.
    await animationsDone(sheet);
    expect(sheet).toBeVisible();
    expect(rust.sent()).toHaveLength(0);
  });

  it.each(["/login", "/logout"])(
    "%s says to run it in a terminal, and sends nothing (#214)",
    async (typed) => {
      const { rust, user, box } = await open();

      await user.type(box, `${typed}{Enter}`);

      expect(
        await screen.findByText(new RegExp(`in a terminal, then ${typed} there`)),
      ).toBeInTheDocument();
      expect(rust.sent()).toHaveLength(0);
    },
  );

  it.each([
    [
      "/sandbox",
      "Claude Code runs /sandbox only in its own terminal: run claude in a terminal, then /sandbox there. Arden Code's sessions use what it saves when their Claude Code next starts, or after /restart.",
    ],
    [
      "/bug",
      "Claude Code runs /bug only in its own terminal: run claude in a terminal, then /bug there. It reports that terminal's session, not this one.",
    ],
    [
      "/install-github-app",
      "Claude Code runs /install-github-app only in its own terminal: run claude in a terminal, then /install-github-app there.",
    ],
    [
      "/tp",
      "Claude Code runs /teleport only in its own terminal: run claude in a terminal, then /teleport there.",
    ],
  ])(
    "%s, typed in full, says to run it in claude in a terminal, and sends nothing (ADR 0072)",
    async (typed, notice) => {
      const { rust, user, box } = await open();

      await user.type(box, `${typed}{Enter}`);

      expect(await screen.findByText(notice)).toBeInTheDocument();
      expect(rust.sent()).toHaveLength(0);
    },
  );

  it("/copy copies Claude's last reply, and /export the whole conversation (#214)", async () => {
    const { rust, user, box } = await open();

    await user.type(box, "/copy{Enter}");
    await waitFor(() => {
      expect(rust.callsTo("plugin:clipboard-manager|write_text")).toEqual([
        expect.objectContaining({ text: "Fixed." }),
      ]);
    });
    await user.type(box, "/export{Enter}");
    await waitFor(() => {
      expect(rust.callsTo("plugin:clipboard-manager|write_text")[1]).toEqual(
        expect.objectContaining({ text: "You: Fix the build\n\nClaude: Fixed.\n" }),
      );
    });
    expect(rust.sent()).toHaveLength(0);
  });

  it("/export says which turns background work started, with what it found (#335)", async () => {
    const { rust, user, box } = await open("claude", talkative());

    await user.type(box, "/export{Enter}");

    await waitFor(() => {
      expect(rust.callsTo("plugin:clipboard-manager|write_text")).toEqual([
        expect.objectContaining({
          text:
            "You: Fix the build\n\nClaude: Fixed.\n\n" +
            "Background work finished:\n- The search found three files.\n- The build passed.\n\n" +
            "Claude: Both are done.\n\n" +
            "You: Ship it\n\nClaude: Shipped.\n\n" +
            "You: Thanks\n",
        }),
      ]);
    });
  });

  it("/copy N copies the Nth reply from the last, passing over turns with none (#335)", async () => {
    const { rust, user, box } = await open("claude", talkative());

    await user.type(box, "/copy 2{Enter}");
    await waitFor(() => {
      expect(rust.callsTo("plugin:clipboard-manager|write_text")).toEqual([
        expect.objectContaining({ text: "Both are done." }),
      ]);
    });
    await user.type(box, "/copy 9{Enter}");
    expect(await screen.findByText("Claude has not given that many replies.")).toBeInTheDocument();
    expect(rust.callsTo("plugin:clipboard-manager|write_text")).toHaveLength(1);
  });

  it.each(["/copy 2x", "/copy 0", "/copy -1", "/copy 1.5", "/copy two"])(
    "%s says how to use /copy, and copies nothing (#335)",
    async (typed) => {
      const { rust, user, box } = await open("claude", talkative());

      await user.type(box, `${typed}{Enter}`);

      expect(
        await screen.findByText(
          "Type /copy for Claude's last reply, or /copy and a number to count back: /copy 2 for the one before.",
        ),
      ).toBeInTheDocument();
      expect(rust.callsTo("plugin:clipboard-manager|write_text")).toHaveLength(0);
      expect(rust.sent()).toHaveLength(0);
    },
  );

  it.each([
    ["/release-notes", "https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md"],
    ["/upgrade", "https://claude.ai/upgrade"],
    ["/privacy-settings", "https://claude.ai/settings/data-privacy-controls"],
    ["/rate-limit-options", "https://claude.ai/settings/usage"],
    ["/artifacts", "https://claude.ai/code/artifacts"],
  ])("%s opens its page in the browser (#214, ADR 0072)", async (typed, url) => {
    const { rust, user, box } = await open();

    await user.type(box, `${typed}{Enter}`);

    await waitFor(() => {
      expect(rust.callsTo("open_link")).toEqual([{ url, confirmed: false }]);
    });
    expect(rust.sent()).toHaveLength(0);
  });

  it.each(["/restart", "/update"])(
    "%s ends the session's Claude Code, which the next message starts again, and sends nothing (ADR 0072)",
    async (typed) => {
      const { rust, user, box } = await open();

      await user.type(box, `${typed}{Enter}`);

      expect(
        await screen.findByText("Claude Code starts again, with any update, at your next message."),
      ).toBeInTheDocument();
      expect(rust.callsTo("restart_agent")).toEqual([{ sessionId: "session-1" }]);
      expect(rust.sent()).toHaveLength(0);
    },
  );

  it("/restart that Claude Code could not be ended for says so, and keeps the command in the box", async () => {
    const rust = startSessionsRust({
      sessions: [answered("claude")],
      catalog,
      failing: { restart_agent: "ARD-AGT-001" },
    });
    const user = userEvent.setup();
    render(<App history={createMemoryHistory({ initialEntries: ["/session/session-1"] })} />);
    const box = await screen.findByRole("textbox", { name: "Message" });
    await screen.findByRole("button", { name: /^Model:/ });

    await user.type(box, "/restart{Enter}");

    expect(await screen.findByText("Something went wrong (ARD-AGT-001)")).toBeInTheDocument();
    expect(rust.callsTo("restart_agent")).toEqual([{ sessionId: "session-1" }]);
    expect(
      screen.queryByText("Claude Code starts again, with any update, at your next message."),
    ).toBeNull();
    expect(box).toHaveValue("/restart");
  });

  it("/restart before there is a session says the same, with nothing to end (ADR 0072)", async () => {
    const rust = startSessionsRust({
      catalog,
      newSession: { agent: "claude", model: null, effort: null, permissionMode: "manual" },
    });
    const user = userEvent.setup();
    render(<App history={createMemoryHistory({ initialEntries: ["/"] })} />);
    const box = await screen.findByRole("textbox", { name: "Message" });
    await screen.findByRole("button", { name: /^Model:/ });

    await user.type(box, "/restart{Enter}");

    expect(
      await screen.findByText("Claude Code starts again, with any update, at your next message."),
    ).toBeInTheDocument();
    expect(rust.callsTo("restart_agent")).toEqual([]);
    expect(rust.callsTo("create_session")).toEqual([]);
  });

  it("/clear starts a new session and sends nothing", async () => {
    const { rust, user, box } = await open();

    await user.type(box, "/clear{Enter}");

    await waitFor(() => {
      expect(rust.callsTo("create_session")).toHaveLength(1);
    });
    expect(rust.sent()).toHaveLength(0);
  });

  it("leaves the Ultrathink switch on for the next message, as a command takes no word", async () => {
    const { rust, user, box } = await open();
    await user.click(screen.getByRole("button", { name: /^Effort/ }));
    const menu = await screen.findByRole("menu");
    await animationsDone(menu);
    await user.click(within(menu).getByRole("menuitemcheckbox", { name: /Ultrathink/ }));
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
    expect(screen.getByRole("button", { name: "Turn off Ultrathink" })).toBeVisible();

    await user.type(box, "/effort max{Enter}");
    await waitFor(() => {
      expect(rust.callsTo("set_session_effort")).toHaveLength(1);
    });
    await user.type(box, "Hello{Enter}");

    await waitFor(() => {
      expect(rust.sent()).toHaveLength(1);
    });
    expect(rust.sent()[0]?.payload).toMatchObject({ text: "Hello ultrathink" });
  });
});
