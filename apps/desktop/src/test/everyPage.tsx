import { createMemoryHistory } from "@tanstack/react-router";
import { render, screen, waitFor } from "@testing-library/react";
import { page } from "vitest/browser";

import { App } from "@/app/App";
import { claudeCodeTabs } from "@/features/claudeCode/tabs";
import { pluginsTabs } from "@/features/plugins/tabs";
import { settingsTabs } from "@/features/settings/tabs";
import type { ChangeBody, Detection, Item, Session, Settings, Turn } from "@/ipc/bindings";

import { folderProject, sessionNamed, startSessionsRust } from "./sessions";

const arden = folderProject("arden", "arden", true);
const billing = folderProject("billing", "billing-api");
const settingsFile = "C:\\Work\\arden\\.claude\\settings.json";

const body: ChangeBody = {
  body: "lines",
  hunks: [
    {
      header: "@@ -12,2 +12,2 @@",
      lines: [
        { kind: "context", text: "function onKeyDown(event) {" },
        { kind: "removed", text: "  track.focus();" },
        { kind: "added", text: "  thumb.focus();" },
      ],
    },
  ],
};

/** A reply with headings that leave a level out, and code too wide for it, which scrolls. */
const reply = [
  "The handler was on the track.",
  "# What changed",
  "- `slider.tsx` listens on the thumb",
  "### Why",
  "The thumb has the focus.",
  `\`\`\`ts\nexport const names = "${"slider ".repeat(40)}";\n\`\`\``,
  "| Check | Result |\n| --- | --- |\n| Unit tests | Passed |",
].join("\n\n");

const turn = (id: string, items: Item[]): Turn => ({
  id,
  prompt: "Fix the slider's keyboard support",
  origin: { kind: "message" },
  startedAt: "2026-10-02T09:00:00Z",
  status: "done",
  items,
  canRewind: true,
});

/** The same work each time, so each part of a turn is on the page twice. */
const work = (id: string): Item[] => [
  { type: "thinking", id: `${id}-a`, text: "I should look at the slider first." },
  {
    type: "toolCall",
    id: `${id}-b`,
    name: "Bash",
    input: "pnpm vitest run slider",
    status: "done",
    output: "4 passed",
  },
  {
    type: "fileChange",
    id: `${id}-c`,
    path: "src/slider.tsx",
    change: "modified",
    added: 1,
    removed: 1,
    body,
  },
  { type: "text", id: `${id}-d`, text: reply },
];

const session: Session = {
  ...sessionNamed("session-1", "Fix the slider", arden.id, "claude"),
  turns: [turn("turn-1", work("first")), turn("turn-2", work("second"))],
};

const detection = (cli: Detection["cli"]): Detection => ({
  cli,
  installed: true,
  path: `C:\\Tools\\${cli}.exe`,
  version: "2.1.4",
  minimumVersion: "2.0.0",
  tooOld: false,
  signedIn: true,
  installUrl: "https://example.com",
});

const gitProgram = (cli: string) => ({
  cli,
  installed: true,
  path: `C:\\Tools\\${cli}.exe`,
  version: "2.50.0",
  signedIn: null,
  installUrl: "https://example.com",
});

/** The address of every page: each tab, and what a session or an address that is not there gives. */
export const everyPage = [
  "/",
  "/session/session-1",
  "/session/none",
  "/archived",
  "/logs",
  "/no-such-page",
  ...settingsTabs.map((tab) => `/settings/${tab}`),
  ...pluginsTabs.map((tab) => `/plugins/${tab}`),
  ...claudeCodeTabs.map((tab) => `/claude/${tab}`),
];

/** The app with something on every page, opened at `route`. */
export async function openPage(
  route: string,
  {
    theme = "system",
    cornerRadius = "default",
    zoom = 100,
    reduceMotion = "system",
  }: Partial<Pick<Settings["appearance"], "theme" | "cornerRadius" | "zoom" | "reduceMotion">> = {},
) {
  await page.viewport(1280, 800);
  startSessionsRust({
    theme,
    cornerRadius,
    zoom,
    reduceMotion,
    transcriptView: "verbose",
    others: {
      read_logs: { entries: [], unreadable: 0, limited: false },
      detect_git_clis: ["git", "gh", "glab"].map(gitProgram),
      get_system_info: null,
    },
    folders: [arden, billing],
    sessions: [
      session,
      { ...sessionNamed("session-2", "Weekly check", arden.id), pinned: true },
      sessionNamed("session-3", "Old numbers", billing.id),
      { ...sessionNamed("session-4", "Old experiment"), archivedAt: "2026-10-02T09:30:00Z" },
    ],
    detections: [detection("claude"), detection("codex")],
    installedPlugins: [
      {
        agent: "claude",
        id: "docs@official",
        name: "docs",
        marketplace: "official",
        scope: "user",
        projectPath: null,
        version: "1.2.0",
        enabled: true,
        errors: [],
      },
    ],
    pluginCatalog: ["docs", "lint"].map((name) => ({
      agent: "claude",
      id: `${name}@official`,
      name,
      marketplace: "official",
      description: `Adds ${name} commands.`,
      version: "1.0.0",
      installs: 1200,
      source: `github.com/example/${name}`,
    })),
    marketplaces: [{ agent: "claude", name: "official", source: "example/official" }],
    permissionRules: () => ({
      broken: [],
      rules: [
        { behavior: "allow", rule: "Bash(pnpm test:*)", scope: "project", path: settingsFile },
        { behavior: "deny", rule: "Read(.env)", scope: "project", path: settingsFile },
      ],
    }),
    hooks: () => ({
      hooks: ["PreToolUse", "Stop"].map((event) => ({
        event,
        matcher: null,
        handler: { type: "command", command: "fmt" },
        origin: { kind: "settingsFile", scope: "project", path: settingsFile },
        runs: true,
      })),
      broken: [],
      pluginsListed: true,
      stops: [],
    }),
    memory: () => ({
      counted: true,
      autoMemoryFolder: null,
      agentsMd: false,
      files: [{ kind: "project", path: "C:\\Work\\arden\\CLAUDE.md", exists: true, tokens: 1240 }],
    }),
    skills: () => ({
      broken: [],
      listing: { total: 1, included: 1, tokens: 320 },
      skills: [
        { name: "tdd", source: "project", plugin: null, tokens: 320, state: "on", setIn: null },
      ],
    }),
    changes: () => ({
      state: "files",
      files: [
        {
          path: "src/slider.tsx",
          oldPath: null,
          kind: "modified",
          added: 1,
          removed: 1,
          note: null,
          stagedOnly: false,
          body,
        },
      ],
    }),
  });
  render(<App history={createMemoryHistory({ initialEntries: [route] })} />);
  await screen.findByRole("heading", { level: 1 });
  // Read from Rust and drawn, in the sidebar as on the page.
  await waitFor(() => {
    expect(document.querySelector("[aria-busy=true]")).toBeNull();
  });
}
