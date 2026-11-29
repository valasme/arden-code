/**
 * PROTOTYPE for #239, throwaway: the three Row detail levels (Title only, Status, Details) on the
 * real sidebar, switchable with `?rowDetail=title|status|details` and the bar at the foot of the
 * window. Stub sessions fill the sidebar so it can be judged without Rust (`pnpm dev:web`).
 */
import { ChevronLeftIcon, ChevronRightIcon, Loader2Icon } from "lucide-react";
import { useEffect, useState } from "react";

import type { SessionList, SessionSummary } from "@/ipc/bindings";

import { agentIcons } from "./agentIcons";

export const rowDetails = ["title", "status", "details"] as const;
export type RowDetail = (typeof rowDetails)[number];
const names: Record<RowDetail, string> = {
  title: "Title only",
  status: "Status",
  details: "Details",
};

function readRowDetail(): RowDetail | null {
  if (!import.meta.env.DEV) return null;
  const value = new URLSearchParams(window.location.search).get("rowDetail");
  return rowDetails.find((detail) => detail === value) ?? null;
}

export function useRowDetail(): RowDetail | null {
  const [detail, setDetail] = useState(readRowDetail);
  useEffect(() => {
    const update = () => {
      setDetail(readRowDetail());
    };
    window.addEventListener("popstate", update);
    window.addEventListener("row-detail", update);
    return () => {
      window.removeEventListener("popstate", update);
      window.removeEventListener("row-detail", update);
    };
  }, []);
  return detail;
}

function setRowDetail(detail: RowDetail) {
  const url = new URL(window.location.href);
  url.searchParams.set("rowDetail", detail);
  window.history.replaceState(window.history.state, "", url);
  window.dispatchEvent(new Event("row-detail"));
}

type Stub = SessionSummary & {
  live?: "replying" | "waiting";
  model?: string;
  turns: number;
};

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const stub = (
  id: string,
  title: string | null,
  minutes: number,
  turns: number,
  extra: Partial<Stub> = {},
): Stub => ({
  id,
  projectId: "p1",
  agent: "claude",
  title,
  createdAt: minutesAgo(minutes + 30),
  updatedAt: minutesAgo(minutes),
  pinned: false,
  archivedAt: null,
  linkedFrom: null,
  turns,
  ...extra,
});

const stubs: Stub[] = [
  stub("s1", "Fix the flaky end-to-end test on Linux", 0, 14, {
    live: "replying",
    model: "Opus 4.5",
    pinned: true,
  }),
  stub("s2", "Settings: how much a session's row in the sidebar shows", 2, 6, {
    live: "waiting",
    model: "Sonnet 4.5",
  }),
  stub("s3", "Refactor the settings store so hand edits reload live without a restart", 45, 31, {
    model: "Opus 4.5",
  }),
  stub("s4", "Linked: write the ADR", 190, 3, { linkedFrom: "s3" }),
  stub("s5", null, 60 * 26, 0),
  stub("s6", "Try the Demo agent", 60 * 24 * 9, 2, { agent: "demo", projectId: "playground" }),
];

export const stubFor = (id: string) => stubs.find((s) => s.id === id);

export const stubList: SessionList = {
  pinned: stubs.filter((s) => s.pinned),
  projects: [
    {
      project: { id: "playground", kind: "playground", name: "Playground", path: "" } as never,
      sessions: stubs.filter((s) => s.projectId === "playground"),
    },
    {
      project: { id: "p1", kind: "folder", name: "arden-code", path: "C:\\Projects\\arden-code" } as never,
      sessions: stubs.filter((s) => s.projectId === "p1" && !s.pinned),
    },
  ],
  archived: [],
};

function lastUsed(iso: string): string {
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto", style: "short" });
  if (minutes < 1) return "now";
  if (minutes < 60) return rtf.format(-minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (hours < 24) return rtf.format(-hours, "hour");
  const days = Math.round(hours / 24);
  if (days < 7) return rtf.format(-days, "day");
  return new Intl.DateTimeFormat("en", { day: "numeric", month: "short" }).format(Date.parse(iso));
}

function Live({ live }: { live: Stub["live"] }) {
  if (live === "replying")
    return (
      <Loader2Icon
        aria-hidden
        className="size-3.5 shrink-0 animate-spin text-muted-foreground group-focus-within/row:invisible group-hover/row:invisible"
        strokeWidth={1.5}
      />
    );
  if (live === "waiting")
    return (
      <span
        aria-hidden
        className="me-1 size-2 shrink-0 rounded-full bg-foreground group-focus-within/row:invisible group-hover/row:invisible forced-colors:bg-[CanvasText]"
      />
    );
  return null;
}

/** What a row shows inside its link, at each level. */
export function PrototypeRowContent({
  detail,
  session,
  title,
}: {
  detail: RowDetail;
  session: SessionSummary;
  title: string;
}) {
  const s = stubFor(session.id);
  if (detail === "title" || !s) return <span className="truncate">{title}</span>;
  const Icon = agentIcons[s.agent];
  const icon = (
    <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} />
  );
  if (detail === "status")
    return (
      <>
        {icon}
        <span className="min-w-0 flex-1 truncate">{title}</span>
        <Live live={s.live} />
      </>
    );
  const facts = [
    s.model,
    lastUsed(s.updatedAt),
    s.turns > 0 ? `${s.turns} ${s.turns === 1 ? "turn" : "turns"}` : undefined,
  ].filter(Boolean);
  return (
    <>
      <span className="self-start pt-0.5">{icon}</span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 flex-1 truncate">{title}</span>
          <Live live={s.live} />
        </span>
        <span className="truncate text-xs text-muted-foreground">{facts.join(" · ")}</span>
      </span>
    </>
  );
}

/** The bar that switches the level. Not part of the design being judged. */
export function RowDetailSwitcher({ current }: { current: RowDetail }) {
  const step = (by: number) => {
    const index = rowDetails.indexOf(current);
    setRowDetail(rowDetails[(index + by + rowDetails.length) % rowDetails.length] ?? "title");
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, [contenteditable]")) return;
      if (event.key === "ArrowLeft") step(-1);
      if (event.key === "ArrowRight") step(1);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  });
  return (
    <div className="fixed bottom-10 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2 rounded-full bg-fuchsia-700 px-3 py-1.5 text-sm text-white shadow-lg">
      <button type="button" aria-label="Previous level" onClick={() => step(-1)}>
        <ChevronLeftIcon className="size-4" />
      </button>
      <span>
        PROTOTYPE · Row detail: {rowDetails.indexOf(current) + 1} ({names[current]})
      </span>
      <button type="button" aria-label="Next level" onClick={() => step(1)}>
        <ChevronRightIcon className="size-4" />
      </button>
    </div>
  );
}
