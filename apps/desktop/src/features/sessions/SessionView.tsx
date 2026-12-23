import { useQuery, useQueryClient } from "@tanstack/react-query";
import { defaultRangeExtractor, elementScroll, useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDownIcon, EllipsisIcon, FolderIcon } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { useCommands } from "@/features/commands/CommandsProvider";
import { useSettings } from "@/features/settings/useSettings";
import {
  type Effort,
  type Model,
  type PermissionMode,
  type PlanAnswer,
  type AgentKind,
  type Answer,
  commands,
  type QuestionAnswer,
} from "@/ipc/bindings";
import { backgroundWorkQuery, noSessions, sessionListQuery, sessionQuery } from "@/ipc/queries";
import { showErrorToast } from "@/lib/errorToasts";
import { toAppError } from "@/lib/errors";
import { errorWords } from "@/lib/errorWords";
import { logger } from "@/lib/logger";
import { cn } from "@/lib/utils";
import { useDraftsStore } from "@/state/drafts";
import { useFolderRequestsStore } from "@/state/folderRequests";
import { useRepliesStore } from "@/state/replies";
import { useSessionDialogsStore } from "@/state/sessionDialogs";

import { agentIcons } from "./agentIcons";
import { AgentMenu } from "./AgentMenu";
import { ArchivedBar } from "./ArchivedBar";
import { BackgroundWork } from "./BackgroundWork";
import { MessageBox } from "./MessageBox";
import { EffortMenu } from "./EffortMenu";
import { Figures } from "./Figures";
import { ModelMenu, useModelName } from "./ModelMenu";
import { PermissionModeMenu } from "./PermissionModeMenu";
import { ProjectMenu } from "./ProjectMenu";
import { PLAYGROUND_ID, projectsByUse } from "./sessionList";
import { foldersBlocked, useRemoveFolder } from "./SessionFolders";
import { replyStateOf } from "./replyState";
import { useBackgroundWorkGate } from "./useBackgroundWorkGate";
import { useTrustGate } from "./useTrustGate";
import { effortsFor } from "./claudeCatalog";
import { useClaudeCatalog } from "./useClaudeCatalog";
import { useHandledSlashCommands, useSlashCommands } from "./useHandledSlashCommands";
import { TranscriptViewContext, useTranscriptView } from "./transcriptView";
import { useUltrathink } from "./ultrathink";
import { useArrivingTurn } from "./useArrivingTurn";
import { useUnavailableAgents } from "./useUnavailableAgents";
import { ReplyAnnouncer } from "./ReplyAnnouncer";
import { SessionLinks } from "./SessionLinks";
import { AddedFolders } from "./AddedFolders";
import { SessionMenu } from "./SessionMenu";
import { sessionBlock } from "./rewind/rewindBlock";
import { useRewind } from "./rewind/useRewind";
import { SideQuestionOverlay } from "./SideQuestionOverlay";
import { isSideQuestion } from "./slashCommands";
import { useSideQuestion } from "./useSideQuestion";
import { readEarlierTurns, readEveryTurn } from "./turnPages";
import { turnHeadingId, TurnView } from "./TurnView";
import type { AnswerOutcome } from "./items/useAnswering";
import { useOpenFolder } from "./useOpenFolder";
import { useCopySession } from "./useCopySession";
import { useSendMessage } from "./useSendMessage";
import { waitingRequest } from "./waiting";

/** How close to the end the person must be for new text to keep the end in view. */
const STICK_DISTANCE = 80;
/** The view's edges, before it has held the end or once the person asks for the end again. */
const NOWHERE = { top: 0, bottom: 0 };
/** A guess at the height of a message, until it is drawn and measured. */
const ESTIMATED_HEIGHT = 180;
/** How many messages beyond the visible ones are drawn, so a scroll never shows a gap. */
const OVERSCAN = 6;
/** How close to the top the person must scroll for the earlier turns to be read (ADR 0101). */
const EARLIER_DISTANCE = 400;

/** The end of the transcript fading out, no higher than the space under the last turn. */
const endFade = "pointer-events-none -mt-5 h-5 bg-linear-to-t from-background to-transparent";
/** The same over a band of the page's color, as high as Jump to latest and what is around it. */
const jumpBand = "-mt-19 h-19 bg-linear-to-t from-background from-[3.5rem] to-transparent";
/** Jump to latest and its band, fading in when the end is out of view, and out when it is back. */
const fadesIn = "transition-opacity duration-(--motion-open-duration) ease-open";
const fadesOut =
  "invisible opacity-0 transition-[opacity,visibility] duration-(--motion-close-duration) ease-close";
/** The height of that band and its fade in pixels: 19 of Tailwind's steps, a quarter of a rem each. */
const jumpBandHeight = () =>
  (19 / 4) * Number.parseFloat(getComputedStyle(document.documentElement).fontSize);

/** The view's edges when it is at the end of the transcript, as long as the transcript is now. */
const viewAtEnd = (element: HTMLElement) => ({
  top: element.scrollHeight - element.clientHeight,
  bottom: element.scrollHeight,
});

/** Whether the view is close enough to the end to keep it in view. */
const isNearEnd = (element: HTMLElement) =>
  viewAtEnd(element).top - element.scrollTop < STICK_DISTANCE;

/**
 * Whether the person scrolled up from where the view held the end. Both of its edges have moved up
 * then. When only the view's height changes, one of them stays: the bottom of a view that became
 * taller, as when a sent message leaves the message box, and the top of one that became shorter.
 */
const hasLeftEnd = (element: HTMLElement, heldAt: typeof NOWHERE) =>
  !isNearEnd(element) &&
  element.scrollTop < heldAt.top - STICK_DISTANCE &&
  element.scrollTop + element.clientHeight < heldAt.bottom - STICK_DISTANCE;

/** The most frames the view follows a turn whose place it keeps. */
const HOLD_FRAMES = 60;

/**
 * Keeps the drawn turn `held.id` at `held.top` from the transcript's top, frame by frame, until it
 * has stayed there for two frames: the turns above it are measured as they are drawn, which moves
 * it, and the view moves with it.
 */
function holdPlace(element: HTMLElement, held: { id: string; top: number }) {
  let frames = 0;
  let still = 0;
  const step = () => {
    const turn = element.querySelector(`[data-turn="${CSS.escape(held.id)}"]`);
    if (turn) {
      const drift =
        turn.getBoundingClientRect().top - element.getBoundingClientRect().top - held.top;
      if (Math.abs(drift) >= 1) {
        element.scrollTop += drift;
        still = 0;
      } else {
        still += 1;
      }
    }
    frames += 1;
    if (still < 2 && frames < HOLD_FRAMES) requestAnimationFrame(step);
  };
  step();
}

/**
 * The session view: the session's turns so far, and the message box. Only the messages
 * that are on the screen are drawn, so a session of thousands of messages scrolls as easily as a
 * short one. While a reply streams, the view follows it as long as the person is at the end; once
 * they scroll up it stays where they put it, and "Jump to latest" brings them back.
 */
export function SessionView({ id }: { id: string }) {
  const { t } = useTranslation();
  const { run } = useCommands();
  const { data: session, error } = useQuery(sessionQuery(id));
  const { data: list = noSessions } = useQuery(sessionListQuery);
  const queryClient = useQueryClient();
  const send = useSendMessage();
  const copySession = useCopySession();
  const openFolder = useOpenFolder();
  const unavailable = useUnavailableAgents();
  const transcript = useRef<HTMLElement>(null);
  /** The turn whose article has, or is about to take, the focus: it stays drawn (F-038). */
  const focusHeld = useRef<string | null>(null);
  /** The turn whose article takes the focus once it is drawn. */
  const focusNext = useRef<string | null>(null);
  /** The turn whose article is the transcript's stop on the Tab key, the last one until moved. */
  const [current, setCurrent] = useState<string | null>(null);
  /** The turn that was first when Page Up asked for the ones before it. */
  const focusBefore = useRef<string | null>(null);
  const stuck = useRef(true);
  /** Where the view last held the end. Only a scroll up from there is the person leaving the end. */
  const heldAt = useRef(NOWHERE);
  const [atEnd, setAtEnd] = useState(true);
  const [backgroundOpen, setBackgroundOpen] = useState(false);
  const { ask, gate, dialog: trustDialog } = useTrustGate();
  // Background work is not stopped by accident (ADR 0077).
  const { gate: keepWork } = useBackgroundWorkGate(id);
  const askForFolder = useFolderRequestsStore((state) => state.ask);
  const side = useSideQuestion(id);
  const removeFolder = useRemoveFolder();
  const { ultrathink, setUltrathink, carrying } = useUltrathink(id);
  const bypassAllowed = useSettings().agents.allowBypassPermissions;
  const transcriptView = useTranscriptView(id);

  const turns = session?.turns ?? [];
  const count = turns.length;
  const lastTurn = turns.at(-1);
  const { arriving, drawn } = useArrivingTurn(session?.turns);
  const busy = turns.some((turn) => turn.status === "running");
  const firstOnItsWay = useDraftsStore((state) => state.firstMessageFor === id);
  const agent = session?.agent ?? "demo";
  const catalog = useClaudeCatalog(agent === "claude", session?.projectId ?? PLAYGROUND_ID);
  const modelName = useModelName();
  const runHandled = useHandledSlashCommands();
  const slashCommands = useSlashCommands(catalog);
  const waiting = waitingRequest(lastTurn) !== undefined;
  // Rewinding (ADR 0071): only a Claude session's messages offer it, below.
  const rewind = useRewind(session, keepWork);
  const rewindBlocked = session ? sessionBlock(session) : null;

  // The virtualizer's functions cannot be memoized, so the compiler leaves this component alone.
  // oxlint-disable-next-line react/incompatible-library
  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => transcript.current,
    estimateSize: () => ESTIMATED_HEIGHT,
    overscan: OVERSCAN,
    // A turn the keyboard moves to ends over the band, not behind it (#409).
    scrollPaddingEnd: atEnd ? 0 : jumpBandHeight(),
    getItemKey: (index) => turns[index]?.id ?? index,
    // The virtualizer corrects the view as it measures the turns above it: a scroll without a
    // behavior, from the last scroll it heard of, which may be old. While the view follows the end,
    // only followEnd moves it; a person who has just scrolled up is corrected from where they are.
    scrollToFn: (offset, options, instance) => {
      const element = instance.scrollElement;
      if (!element || options.behavior !== undefined || !stuck.current) {
        elementScroll(offset, options, instance);
      } else if (hasLeftEnd(element, heldAt.current)) {
        element.scrollTop += options.adjustments ?? 0;
      }
    },
    // The turn with the focus stays drawn when it scrolls away, so the focus is never lost (F-038).
    rangeExtractor: (range) => {
      const shown = defaultRangeExtractor(range);
      const held = focusHeld.current;
      const at = held === null ? -1 : turns.findIndex((turn) => turn.id === held);
      return at < 0 || shown.includes(at) ? shown : [...shown, at].toSorted((a, b) => a - b);
    },
  });

  // The commands that act on the open session, such as stopping its reply, need to know about it.
  const setReplies = useRepliesStore((state) => state.set);
  useEffect(() => {
    setReplies(id, busy, agent, waiting);
    return () => {
      setReplies(undefined, false);
    };
  }, [id, busy, agent, waiting, setReplies]);

  // The same function for every render, so the turns that did not change are not drawn again. Each
  // says what became of the answer, which its card shows beside its controls (#292).
  const answer = useCallback(
    async (itemId: string, given: Answer): Promise<AnswerOutcome> => {
      try {
        if (given !== "allowAndAddFolder") {
          await commands.answerApproval(id, itemId, given);
          return "taken";
        }
        // The folder is a project, which keeps the trust it asks for first (ADR 0078).
        const held = queryClient.getQueryData(sessionQuery(id).queryKey);
        const folder = held?.turns
          .flatMap((turn) => turn.items)
          .find((item) => item.type === "approval" && item.id === itemId);
        if (held === undefined || folder?.type !== "approval" || !folder.folder) return "kept";
        const project = await commands.resolveFolder(held.projectId, folder.folder);
        if (!project.trusted && !(await ask(project))) return "kept";
        await commands.answerApproval(id, itemId, given);
        await queryClient.invalidateQueries({ queryKey: sessionQuery(id).queryKey });
        await queryClient.invalidateQueries({ queryKey: sessionListQuery.queryKey });
        return "taken";
      } catch (failure: unknown) {
        return toAppError(failure);
      }
    },
    [id, ask, queryClient],
  );
  const answerQuestions = useCallback(
    (itemId: string, given: QuestionAnswer[]): Promise<AnswerOutcome> =>
      commands.answerQuestions(id, itemId, given).then(
        () => "taken" as const,
        (failure: unknown) => toAppError(failure),
      ),
    [id],
  );

  const answerPlan = useCallback(
    (itemId: string, given: PlanAnswer, feedback: string | null): Promise<AnswerOutcome> =>
      commands.answerPlan(id, itemId, given, feedback).then(
        () => "taken" as const,
        (failure: unknown) => toAppError(failure),
      ),
    [id],
  );

  // A long session comes by page (ADR 0101): near the top, the turns before are read, and the
  // turn that was at the top keeps its place on the screen once they are above it.
  const earlier = session?.earlierTurns ?? 0;
  const keepPlace = useRef<{ id: string; top: number } | null>(null);
  const readEarlier = () => {
    const element = transcript.current;
    if (!element || earlier === 0) return;
    // The turn at the top when the earlier ones arrive, wherever the view has gone meanwhile.
    const atTop = () => {
      const row = virtualizer.getVirtualItemForOffset(element.scrollTop);
      const turn = row === undefined ? undefined : turns[row.index];
      if (row && turn) keepPlace.current = { id: turn.id, top: row.start - element.scrollTop };
    };
    readEarlierTurns(queryClient, id, atTop).catch((failure: unknown) => {
      showErrorToast(toAppError(failure));
    });
  };
  const firstTurn = turns[0]?.id;
  useLayoutEffect(() => {
    const held = keepPlace.current;
    const element = transcript.current;
    if (!held || !element) return;
    const at = turns.findIndex((turn) => turn.id === held.id);
    if (at <= 0) return;
    keepPlace.current = null;
    // First to where the turn is guessed to be, so it is drawn; then, as the turns around it are
    // measured and the guesses give way, the view follows it until it stays still.
    const [start] = virtualizer.getOffsetForIndex(at, "start") ?? [0];
    element.scrollTop = start - held.top;
    holdPlace(element, held);
    // Only when turns arrive before the first one.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [firstTurn]);

  // The transcript is a feed (F-038): Page Down and Page Up move the focus from turn to turn, the
  // turn it moves to is drawn first, and Page Up on the first turn reads the ones before it.
  const focusOnceDrawn = (turnId: string) => {
    focusHeld.current = turnId;
    focusNext.current = turnId;
    setCurrent(turnId);
  };
  const focusTurn = (index: number) => {
    const turn = turns[index];
    if (!turn) return;
    focusOnceDrawn(turn.id);
    virtualizer.scrollToIndex(index, { align: "auto" });
  };
  useEffect(() => {
    const wanted = focusNext.current;
    if (wanted === null) return;
    const article = transcript.current?.querySelector(`[data-turn="${CSS.escape(wanted)}"]`);
    if (article instanceof HTMLElement) {
      focusNext.current = null;
      article.focus({ preventScroll: true });
    }
  });
  useEffect(() => {
    const before = focusBefore.current;
    if (before === null) return;
    const at = turns.findIndex((turn) => turn.id === before);
    if (at > 0) {
      focusBefore.current = null;
      focusTurn(at - 1);
    }
    // Only when turns arrive before the first one.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [firstTurn]);
  // The turn with the focus, or with something in it, stays drawn and is the stop on the Tab key.
  const heldWhileFocused = (event: React.FocusEvent<HTMLElement>) => {
    const turnId = event.target.closest<HTMLElement>("[data-turn]")?.dataset["turn"];
    if (turnId === undefined) return;
    focusHeld.current = turnId;
    if (current !== turnId) setCurrent(turnId);
  };
  const moveInFeed = (event: React.KeyboardEvent<HTMLElement>) => {
    if (!(event.target instanceof Element)) return;
    const from = event.target.closest<HTMLElement>("[data-turn]")?.dataset["turn"];
    const at = turns.findIndex((turn) => turn.id === from);
    if (at < 0) return;
    if (event.key === "PageDown") {
      event.preventDefault();
      focusTurn(Math.min(at + 1, count - 1));
    } else if (event.key === "PageUp") {
      event.preventDefault();
      if (at > 0) {
        focusTurn(at - 1);
      } else if (earlier > 0) {
        focusBefore.current = turns[0]?.id ?? null;
        readEarlier();
      }
    } else if (event.key === "End" && event.ctrlKey) {
      // Out of the feed: after it is the message box, before it the transcript itself.
      event.preventDefault();
      run("messageBox.focus");
    } else if (event.key === "Home" && event.ctrlKey) {
      event.preventDefault();
      transcript.current?.focus();
    }
  };

  // A turn that could not be read can be kept, as it is in the file, to report (ADR 0101).
  const saveUnreadable = useCallback(
    (turnId: string) => {
      commands
        .saveUnreadableTurn(id, turnId)
        .then((path) => {
          if (path !== null) toast.success(t("items.error.turnSaved", { path }));
        })
        .catch((failure: unknown) => {
          showErrorToast(toAppError(failure));
        });
    },
    [id, t],
  );

  // Moves the view to the end as it is now, unless the person scrolled up, which the browser may not
  // have reported yet. Not with the virtualizer's scrollToIndex, which keeps going to the last turn
  // for some frames: on a busy machine, that took a person who had scrolled up by then to the end.
  const followEnd = useCallback(() => {
    const element = transcript.current;
    if (!element || !stuck.current || hasLeftEnd(element, heldAt.current)) return;
    element.scrollTop = element.scrollHeight;
    heldAt.current = viewAtEnd(element);
  }, []);
  /** From here on the view follows the end again, wherever the person left it. */
  const followAgain = () => {
    stuck.current = true;
    heldAt.current = NOWHERE;
    setAtEnd(true);
  };
  const scrollToEnd = () => {
    followAgain();
    followEnd();
    // The button goes once the view is at the end: the focus goes to the last turn first (F-169).
    const last = turns.at(-1);
    if (last) focusOnceDrawn(last.id);
  };

  const loaded = session !== undefined;

  // The session opens again at the next start, when the person asked for that (ADR 0036).
  useEffect(() => {
    if (!loaded) return;
    commands.rememberOpenSession(id).catch((failure: unknown) => {
      const { code } = toAppError(failure);
      logger.warn("sessions", "the open session could not be remembered", code);
    });
  }, [id, loaded]);

  // A turn that grows keeps the end in view in the frame it grows (#132): the observer runs after
  // the browser has laid the turn out and before it paints, so a new line is never drawn below the
  // view first and then pulled up.
  const [follower] = useState(() => new ResizeObserver(followEnd));
  useEffect(
    () => () => {
      follower.disconnect();
    },
    [follower],
  );
  // Each turn on the screen is measured for the virtualizer, and followed as it grows. At the end it
  // is measured at once, not a frame later, so the end is where it belongs from the first frame.
  const watchTurn = useCallback(
    (element: HTMLElement) => {
      virtualizer.measureElement(element);
      if (stuck.current) {
        virtualizer.resizeItem(virtualizer.indexFromElement(element), element.offsetHeight);
      }
      follower.observe(element);
      return () => {
        follower.unobserve(element);
        virtualizer.measureElement(null);
      };
    },
    [virtualizer, follower],
  );

  // A session opens at its end, and a new message, or a size the virtualizer measured, keeps the end
  // in view too.
  const total = virtualizer.getTotalSize();
  useEffect(() => {
    if (count > 0) followEnd();
    // The size is not read here: a message that grows is the reason to run.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [count, total, followEnd]);

  if (error) {
    const { code } = toAppError(error);
    return (
      <main className="flex h-full flex-col items-start gap-3 p-6">
        <h1 className="text-xl font-semibold">{errorWords(code, "what")}</h1>
        <p className="text-sm text-muted-foreground">{errorWords(code, "action")}</p>
        <Button
          variant="outline"
          onClick={() => {
            run("session.new");
          }}
        >
          {t("sessions.new")}
        </Button>
      </main>
    );
  }
  // While the session is read, the main area says so, rather than standing empty; the focus stays
  // where it is until there is something to put it in.
  if (!session) {
    return (
      <main aria-busy className="flex h-full items-start p-6">
        <p role="status" className="text-sm text-muted-foreground">
          {t("sessions.opening")}
        </p>
      </main>
    );
  }

  const project = list.projects.find(
    (listing) => listing.project.id === session.projectId,
  )?.project;
  const projectName =
    project === undefined || project.kind === "playground"
      ? t("sessions.playground")
      : project.name;
  const agentName = t(`agents.${agent}.name`);
  /** Makes a change to the session, then reads it again, and the sidebar's list when it moved. */
  const change = (made: Promise<null>, listToo: boolean) => {
    made
      .then(async () => {
        await queryClient.invalidateQueries({ queryKey: sessionQuery(id).queryKey });
        if (listToo) await queryClient.invalidateQueries({ queryKey: sessionListQuery.queryKey });
      })
      .catch((failure: unknown) => {
        showErrorToast(toAppError(failure));
      });
  };
  // While the session has had no message, its agent and project can still change (ADR 0039).
  const chooseAgent = (chosen: AgentKind) => {
    change(commands.setSessionAgent(id, chosen), true);
  };
  const chooseProject = (projectId: string) => {
    change(commands.setSessionProject(id, projectId), true);
  };
  // The model and effort can change between messages, for Claude only (ADR 0041). The sidebar's
  // rows can show the model (#239).
  const chooseModel = (model: Model | null) => {
    change(commands.setSessionModel(id, model), true);
  };
  const chooseEffort = (effort: Effort | null) => {
    change(commands.setSessionEffort(id, effort), false);
  };
  // The permission mode changes at once, also while a reply runs (ADR 0044).
  const chooseMode = (mode: PermissionMode) => {
    change(commands.setSessionPermissionMode(id, mode), false);
  };
  // /rename names the session, and asks for a name when it is given none (ADR 0042).
  const renameTo = (name: string) => {
    if (name === "") {
      useSessionDialogsStore.getState().rename(id);
      return;
    }
    commands
      .renameSession(id, name)
      .then(async () => {
        await queryClient.invalidateQueries({ queryKey: sessionQuery(id).queryKey });
        await queryClient.invalidateQueries({ queryKey: sessionListQuery.queryKey });
      })
      .catch((failure: unknown) => {
        showErrorToast(toAppError(failure));
      });
  };
  // Once the session has a message, its agent and project can no longer change: they are named in
  // the header, and the lower line keeps only what the next message can change (ADR 0044).
  const choices = (
    <>
      {count === 0 ? (
        <>
          <AgentMenu agent={agent} unavailable={unavailable} onChoose={chooseAgent} />
          <ProjectMenu
            projectId={session.projectId}
            projects={projectsByUse(list)}
            onChoose={chooseProject}
            onOpenFolder={() => {
              void openFolder().then((opened) => {
                if (opened) chooseProject(opened.id);
              });
            }}
          />
        </>
      ) : null}
      {agent === "claude" ? (
        <>
          <ModelMenu
            model={session.model ?? null}
            models={catalog.models}
            disabled={busy}
            onChoose={chooseModel}
          />
          <EffortMenu
            effort={session.effort ?? null}
            levels={effortsFor(catalog, session.model ?? null)}
            modelName={session.model ? modelName(session.model, catalog.models) : undefined}
            disabled={busy}
            ultrathink={ultrathink}
            onUltrathink={setUltrathink}
            onChoose={chooseEffort}
          />
          <PermissionModeMenu
            mode={session.permissionMode ?? "manual"}
            bypassAllowed={bypassAllowed}
            onChoose={chooseMode}
          />
        </>
      ) : null}
    </>
  );
  const AgentIcon = agentIcons[agent];

  return (
    <div className="flex h-full flex-col">
      {/* No <header>: outside the main region it would be a second banner, after the title bar. */}
      <section
        aria-label={t("sessions.about")}
        className="@container/about flex h-10 shrink-0 items-center gap-3 border-b border-border px-5"
      >
        <h1 className="min-w-0 truncate text-sm font-semibold">
          {session.title ?? t("sessions.untitled")}
        </h1>
        <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
          <AgentIcon aria-hidden className="size-4" strokeWidth={1.5} />
          {agentName}
        </span>
        {/* In a narrow header the session's own name has the room (#409): the project's is only read
            out, rather than cut to a letter. */}
        <span className="sr-only shrink-0 items-center gap-1.5 text-xs text-muted-foreground @min-[32rem]/about:not-sr-only @min-[32rem]/about:flex @min-[32rem]/about:max-w-1/4">
          <FolderIcon aria-hidden className="size-4 shrink-0" strokeWidth={1.5} />
          <span className="truncate">{projectName}</span>
        </span>
        <AddedFolders
          sessionId={id}
          folders={session.addedFolders ?? []}
          onRemove={(folder) => removeFolder(id, folder)}
          blocked={foldersBlocked(session.archivedAt !== null, replyStateOf(turns.at(-1)))}
        />
        <SessionMenu sessionId={id}>
          <Button
            variant="ghost"
            size="icon-sm"
            className="ms-auto"
            aria-label={t("sessions.menu.open")}
          >
            <EllipsisIcon aria-hidden className="size-4" strokeWidth={1.5} />
          </Button>
        </SessionMenu>
      </section>
      <SessionLinks session={session} />
      <div className="relative min-h-0 flex-1">
        <main
          ref={transcript}
          aria-label={t("sessions.transcript")}
          aria-busy={busy || firstOnItsWay}
          // A region that scrolls must be reachable by keyboard, to scroll it with the arrow keys.
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
          tabIndex={0}
          className={cn("absolute inset-0 overflow-auto px-6", atEnd ? null : "scroll-pb-19")}
          onScroll={(event) => {
            const element = event.currentTarget;
            // A reply can grow between the view moving to the end and the browser reporting that
            // scroll, so the end may already be far away by then. The person has left the end only
            // when the view moved up, away from where it was held.
            stuck.current = stuck.current
              ? !hasLeftEnd(element, heldAt.current)
              : isNearEnd(element);
            if (isNearEnd(element)) heldAt.current = viewAtEnd(element);
            setAtEnd(stuck.current);
            if (element.scrollTop < EARLIER_DISTANCE) readEarlier();
          }}
        >
          {count === 0 ? (
            // Asking for a message is out of place while the first one is on its way.
            firstOnItsWay ? null : (
              <p className="mx-auto max-w-[45rem] py-6 text-sm text-muted-foreground">
                {t(`agents.${agent}.empty`)}
              </p>
            )
          ) : (
            <TranscriptViewContext value={transcriptView}>
              {/* A feed takes Page Up and Page Down for its articles (APG feed pattern, F-038). */}
              {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
              <div
                role="feed"
                aria-label={t("sessions.messages")}
                onKeyDown={moveInFeed}
                onFocus={heldWhileFocused}
                className="relative mx-auto w-full max-w-[45rem]"
                style={{ height: total }}
              >
                {virtualizer.getVirtualItems().map((row) => {
                  const turn = turns[row.index];
                  if (!turn) return null;
                  return (
                    <article
                      key={row.key}
                      ref={watchTurn}
                      data-index={row.index}
                      data-turn={turn.id}
                      aria-labelledby={turnHeadingId(turn.id)}
                      aria-posinset={earlier + row.index + 1}
                      aria-setsize={earlier + count}
                      // A feed's articles take the focus, one of them on the Tab key (F-038).
                      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
                      tabIndex={turn.id === (current ?? lastTurn?.id) ? 0 : -1}
                      className="absolute left-0 w-full"
                      // By its place, not a transform: what sticks in it, code's Copy, knows no other.
                      style={{ top: row.start }}
                    >
                      <TurnView
                        turn={turn}
                        agent={agent}
                        arriving={turn.id === arriving}
                        onDrawn={drawn}
                        onAnswer={answer}
                        onAnswerQuestions={answerQuestions}
                        onAnswerPlan={answerPlan}
                        {...(agent === "claude"
                          ? { rewindBlocked, onRewind: rewind.rewindTo }
                          : {})}
                        onSaveUnreadable={saveUnreadable}
                      />
                    </article>
                  );
                })}
              </div>
              {/* What scrolls under the message box fades out, and words end over Jump to latest,
                  not behind it (#409). Both are in the transcript so the wheel scrolls over them,
                  and take no room there. */}
              <div aria-hidden data-fade className={cn("sticky bottom-0 -mx-6", endFade)} />
              <div
                aria-hidden
                data-band
                className={cn(
                  "sticky bottom-0 -mx-6",
                  jumpBand,
                  atEnd ? cn(fadesOut, "pointer-events-none") : fadesIn,
                )}
              />
            </TranscriptViewContext>
          )}
        </main>
        <div
          inert={atEnd}
          aria-hidden={atEnd || undefined}
          className={cn("absolute bottom-3 left-1/2 -translate-x-1/2", atEnd ? fadesOut : fadesIn)}
        >
          <Button variant="outline" className="bg-background shadow-sm" onClick={scrollToEnd}>
            <ArrowDownIcon aria-hidden className="size-4" strokeWidth={1.5} />
            {t("sessions.jumpToLatest")}
          </Button>
        </div>
      </div>
      <ReplyAnnouncer turn={lastTurn} agent={agent} />
      <SideQuestionOverlay sessionId={id} onClose={side.close} />
      <section aria-label={t("sessions.messageBox.region")} className="shrink-0">
        {session.archivedAt === null ? (
          <MessageBox
            draft={id}
            agent={agent}
            busy={busy}
            waits={firstOnItsWay}
            choices={choices}
            files={{ projectId: session.projectId }}
            figures={
              agent === "claude" ? (
                <>
                  <BackgroundWork
                    sessionId={id}
                    open={backgroundOpen}
                    onOpenChange={setBackgroundOpen}
                  />
                  <Figures contextWindow={session.contextWindow ?? null} />
                </>
              ) : null
            }
            onStop={() => {
              run("reply.stop");
            }}
            {...(agent === "claude"
              ? {
                  stopNote: t("sessions.messageBox.stopNote"),
                  sendsWhileBusy: isSideQuestion,
                  slash: { commands: slashCommands, terminalCommands: catalog.terminalCommands },
                  ultrathink: {
                    on: ultrathink,
                    onTurnOff: () => {
                      setUltrathink(false);
                    },
                  },
                }
              : {})}
            onSend={carrying((text) => {
              const handled =
                agent === "claude" &&
                runHandled(text, {
                  catalog,
                  chooseModel,
                  chooseEffort,
                  rename: renameTo,
                  clear: () => {
                    run("session.new");
                  },
                  plan: () => {
                    chooseMode("plan");
                  },
                  rewind: rewind.openList,
                  restart: () => keepWork(() => commands.restartAgent(id).then(() => true)),
                  // The folder flow asks before it stops background work (ADR 0077).
                  addFolder: (typed) => askForFolder({ sessionId: id, kind: "add", typed }),
                  moveFolder: (typed) => askForFolder({ sessionId: id, kind: "move", typed }),
                  askSide: side.ask,
                  copySession: (options) => copySession(id, options),
                  showBackgroundWork: () => {
                    const work = queryClient.getQueryData(backgroundWorkQuery(id).queryKey);
                    if (!work || (work.running.length === 0 && work.finished.length === 0)) {
                      return false;
                    }
                    setBackgroundOpen(true);
                    return true;
                  },
                  turns: () => readEveryTurn(queryClient, id).then((held) => held?.turns ?? turns),
                  agent,
                  projectId: session.projectId,
                });
              if (handled === true || handled instanceof Promise) return handled;
              // /plan leaves its task to send, as any message is (#214), and /subtask itself, with
              // what Claude is told in its place (ADR 0077).
              const { send: message, instruction } = handled === false ? { send: text } : handled;
              followAgain();
              const sent = () => send(id, message, instruction);
              // After a change of model, effort or Bypass permissions, the message starts Claude Code
              // again, which stops its background work, so it asks first (ADR 0077).
              return gate(agent, project, () =>
                agent === "claude" ? keepWork(sent, true) : sent(),
              );
            })}
          />
        ) : (
          <ArchivedBar sessionId={id} />
        )}
      </section>
      {trustDialog}
      {rewind.dialogs}
    </div>
  );
}
