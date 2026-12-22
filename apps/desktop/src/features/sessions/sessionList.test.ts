import type { SessionList, SessionSummary } from "@/ipc/bindings";

import { latestProjectId, nextSession, paletteIndex, paletteSessions } from "./sessionList";

const playground = {
  id: "playground",
  kind: "playground",
  name: "Playground",
  path: String.raw`C:\Playground`,
  trusted: true,
} as const;
const arden = {
  id: "arden",
  kind: "folder",
  name: "arden-code",
  path: String.raw`C:\Work\arden-code`,
  trusted: true,
} as const;

function summary(
  id: string,
  title: string | null,
  updatedAt: string,
  projectId = "playground",
): SessionSummary {
  return {
    id,
    projectId,
    agent: "demo",
    title,
    createdAt: updatedAt,
    updatedAt,
    pinned: false,
    archivedAt: null,
    linkedFrom: null,
    model: null,
    turns: 0,
  };
}

const list: SessionList = {
  pinned: [{ ...summary("pinned", "Pinned plan", "2026-10-01T10:00:00Z"), pinned: true }],
  projects: [
    {
      project: playground,
      sessions: [
        summary("p2", "Try a prompt", "2026-10-03T10:00:00Z"),
        summary("p1", null, "2026-09-30T10:00:00Z"),
      ],
    },
    {
      project: arden,
      sessions: [
        summary("a3", "Fix login", "2026-10-04T10:00:00Z", "arden"),
        summary("a2", "Write docs", "2026-10-02T10:00:00Z", "arden"),
        summary("a1", "Old idea", "2026-09-29T10:00:00Z", "arden"),
      ],
    },
  ],
  archived: [
    {
      ...summary("x1", "Archived login fix", "2026-09-28T10:00:00Z", "arden"),
      archivedAt: "2026-10-01T09:00:00Z",
    },
  ],
};

const ids = (sessions: readonly { id: string }[]) => sessions.map((session) => session.id);

const index = paletteIndex(list, "New session");

const next = (from: string | undefined, ...wanted: string[]) =>
  nextSession(list, from, ({ id }) => wanted.includes(id))?.id;

describe("nextSession (#410)", () => {
  it("goes down the sidebar, from Pinned through the projects, and around", () => {
    const wanted = ["a2", "p1", "pinned"];

    expect(next("pinned", ...wanted)).toBe("p1");
    expect(next("p1", ...wanted)).toBe("a2");
    expect(next("a2", ...wanted)).toBe("pinned");
  });

  it("starts at the top with no session on screen, or an archived one", () => {
    expect(next(undefined, "p1", "a2")).toBe("p1");
    expect(next("x1", "p1", "a2")).toBe("p1");
  });

  it("is never the one it starts from, nor an archived one", () => {
    expect(next("p1", "p1")).toBeUndefined();
    expect(next("p1", "x1")).toBeUndefined();
  });
});

describe("paletteSessions", () => {
  it("lists the five sessions used last when nothing is typed, pinned ones too, and no archived one", () => {
    const found = paletteSessions(index, "");

    expect(ids(found.recent)).toEqual(["a3", "p2", "a2", "pinned", "p1"]);
    expect(found.archived).toEqual([]);
  });

  it("finds sessions by their name or their project's name, most recently used first", () => {
    expect(ids(paletteSessions(index, "login").recent)).toEqual(["a3"]);
    expect(ids(paletteSessions(index, "arden").recent)).toEqual(["a3", "a2", "a1"]);
  });

  it("finds an untitled session by the name the sidebar gives it", () => {
    expect(ids(paletteSessions(index, "new sess").recent)).toEqual(["p1"]);
  });

  it("lists matching archived sessions apart, only while something is typed", () => {
    const found = paletteSessions(index, "login");

    expect(ids(found.archived)).toEqual(["x1"]);
  });

  it("names each session and its project", () => {
    const [first] = paletteSessions(index, "").recent;

    expect(first).toEqual({ id: "a3", name: "Fix login", project: "arden-code" });
  });
});

describe("latestProjectId", () => {
  it("is the project of the session used last, pinned ones too and archived ones aside", () => {
    expect(latestProjectId(list)).toBe("arden");
  });

  it("is none for a list with no sessions", () => {
    expect(
      latestProjectId({ ...list, pinned: [], projects: [], archived: list.archived }),
    ).toBeUndefined();
  });
});
