import { screen, waitFor } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { onTestFinished, TestRunner, vi } from "vitest";
import { cdp } from "vitest/browser";

/** Whether the browser draws what an animation moves. It lets one it does not draw wait, off the screen. */
function isDrawn({ effect }: Animation): boolean {
  const target = effect instanceof KeyframeEffect ? effect.target : null;
  return target?.checkVisibility({ contentVisibilityAuto: true }) ?? true;
}

/**
 * Waits until an element and everything inside it has finished animating, so it can be measured. An
 * animation that never ends, such as a spinner's, turns until its work is done: it is not waited for.
 * An overlay is first drawn where it starts from (`data-starting-style`), a frame before it moves.
 */
export async function animationsDone(element: Element): Promise<void> {
  const test = TestRunner.getCurrentTest()?.context;
  await waitFor(() => {
    const starting = "[data-starting-style]";
    const aboutToMove = element.matches(starting) || element.querySelector(starting) !== null;
    expect(aboutToMove, "about to move").toBe(false);
  });
  await Promise.all(
    element
      .getAnimations({ subtree: true })
      .filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity)
      .filter(isDrawn)
      .map((animation) => animation.finished.catch(() => {})),
  );
  // Nothing stops a test that runs into its limit here: cleaning up the page ends its wait, and it
  // would go on beside the next test, and stop the clock on it (#446).
  test?.signal.throwIfAborted();
}

/**
 * Opens the menu of the button named `name` with a click, and waits until it has opened: drawn in
 * its portal, and its opening animation over, so what is in it can be seen and measured.
 */
export async function openMenu(user: UserEvent, name: string): Promise<HTMLElement> {
  await user.click(screen.getByRole("button", { name }));
  const menu = await screen.findByRole("menu");
  await animationsDone(menu);
  return menu;
}

/** Waits until the browser has drawn a frame with what changed before it. */
export async function frameDrawn(): Promise<void> {
  // A frame's callbacks run before it is drawn, so the next frame's come after it has been.
  await new Promise((resolve) => requestAnimationFrame(resolve));
  await new Promise((resolve) => requestAnimationFrame(resolve));
}

/**
 * The id of the last frame `holdFrames` held. Far above the browser's own, which count up from 1, and
 * never used twice: what asked for a frame may cancel it again long after it came.
 */
let lastHeld = 1_000_000;

/**
 * Holds back every animation frame the page asks for from now on, as a busy window does, until the
 * function it returns lets them come. A frame the page cancels meanwhile never comes.
 */
export function holdFrames(): () => void {
  const held = new Map<number, FrameRequestCallback>();
  const cancel = window.cancelAnimationFrame.bind(window);
  const asked = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    lastHeld += 1;
    held.set(lastHeld, callback);
    return lastHeld;
  });
  const cancelled = vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
    if (!held.delete(id)) cancel(id);
  });
  onTestFinished(() => {
    asked.mockRestore();
    cancelled.mockRestore();
  });
  return () => {
    asked.mockRestore();
    // One frame's callback can still cancel another's.
    for (const [id, callback] of held) {
      held.delete(id);
      callback(performance.now());
    }
    cancelled.mockRestore();
  };
}

const startTime = Object.getOwnPropertyDescriptor(Animation.prototype, "startTime");

/**
 * Has Motion's moves start at once after the page's animation clock was stopped. The clock goes on
 * from where it stopped, so it stays behind `performance.now()` by all the time it stood still since
 * the test file began. Motion starts a move at a `performance.now()` (its `startTime`), and each one
 * would first wait until the clock gets there: for seconds, on a busy machine (#446).
 */
function startMovesByTheClock(): void {
  const behind = performance.now() - Number(document.timeline.currentTime);
  Object.defineProperty(Animation.prototype, "startTime", {
    ...startTime,
    set(this: Animation, time: number | null) {
      startTime?.set?.call(this, time === null ? null : time - behind);
    },
  });
}

/**
 * Stops the page's animation clock until the test ends, however it ends: whatever starts to move
 * stays at its start, so a test can look at it however slow the machine is. Await it before what moves.
 */
export async function holdMotion(): Promise<void> {
  // A test that ran into its limit can still get here, once the steps it ends with are over.
  TestRunner.getCurrentTest()?.context.signal.throwIfAborted();
  const session = cdp();
  // Registered before the browser is asked: a test that waits for the answer until its limit gets no
  // further than that.
  onTestFinished(async ({ signal }) => {
    // Sent together, so both come before whatever the next test sends, however late the answers are.
    const running = Promise.all([
      session.send("Animation.setPlaybackRate", { playbackRate: 1 }),
      session.send("Animation.disable"),
    ]).then(startMovesByTheClock);
    // A browser so late that the test ran into its limit must not hold up the next one too.
    if (!signal.aborted) await running;
  });
  await Promise.all([
    session.send("Animation.enable"),
    session.send("Animation.setPlaybackRate", { playbackRate: 0 }),
  ]);
}

/** What an animation of Motion's changes: its keyframes name it. */
function movedByMotion({ effect }: Animation) {
  const keyframes = effect instanceof KeyframeEffect ? effect.getKeyframes() : [];
  const about = new Set(["offset", "computedOffset", "easing", "composite"]);
  return Object.keys(keyframes.at(-1) ?? {})
    .filter((name) => !about.has(name))
    .join(" ");
}

/** What of an element CSS or Motion is changing over time: which property, for how long, and how. */
export function movesOf(element: Element) {
  return element
    .getAnimations()
    .filter((each) => !(each instanceof CSSAnimation))
    .map((each) => ({
      property: each instanceof CSSTransition ? each.transitionProperty : movedByMotion(each),
      duration: each.effect?.getComputedTiming().duration,
      curve: each.effect?.getComputedTiming().easing,
    }));
}

/** How an element is drawn at one moment of its move. */
interface Drawn {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
  readonly opacity: number;
}

/** What an element does as it opens or closes, by its transitions. */
export interface OverlayMove {
  /** How long it runs, in milliseconds. */
  readonly duration: number;
  readonly curve: string;
  /** How the element is drawn `ms` into the move. */
  at: (ms: number) => Drawn;
  /** Ends the move, so the next one starts from where it leads. */
  end: () => void;
}

/** The move an element is making, once it has started. Hold the clock first (`holdMotion`). */
export async function moveOf(element: Element): Promise<OverlayMove> {
  const parts = await waitFor(() => {
    const started = element
      .getAnimations()
      .filter((each) => each instanceof CSSTransition && each.playState !== "finished");
    if (started.length === 0) throw new Error("The element is not moving.");
    return started;
  });
  const timings = parts.map((part) => part.effect?.getComputedTiming());
  const curves = timings.map((timing) => timing?.easing);
  if (new Set(curves).size > 1) throw new Error(`One move on many curves: ${curves.join(", ")}`);
  return {
    duration: Math.max(...timings.map((timing) => Number(timing?.duration))),
    curve: curves[0] ?? "",
    at(ms) {
      for (const part of parts) {
        part.pause();
        part.currentTime = ms;
      }
      const style = getComputedStyle(element);
      // A share of its own size centers an element where it rests: only a length moves it.
      const [x = 0, y = 0] = style.translate
        .split(" ")
        .map((part) => (part.endsWith("px") ? Number.parseFloat(part) : 0));
      const scale = style.scale === "none" ? 1 : Number(style.scale);
      return { x, y, scale, opacity: Number(style.opacity) };
    },
    end() {
      for (const part of parts) part.finish();
    },
  };
}

/**
 * Closes a dialog with Esc, its closing held at its start, and expects it to fade out with what it
 * says still in it, also when what opened it no longer asks for it.
 */
export async function expectFadesOutWithItsWords(
  user: UserEvent,
  dialog: HTMLElement,
): Promise<void> {
  await animationsDone(document.body);
  const words = dialog.textContent;
  await holdMotion();
  await user.keyboard("{Escape}");

  const closing = await moveOf(dialog);
  expect(closing.at(closing.duration / 2).opacity).toBeLessThan(1);
  expect(dialog.textContent).toBe(words);
  closing.end();
  await waitFor(() => {
    expect(dialog).not.toBeInTheDocument();
  });
}

/** A disclosure's move (ADR 0110): its content's height and visibility, which run together. */
export interface DisclosureMove {
  /** How long the move runs, in milliseconds. */
  readonly duration: number;
  /** Draws the move as it is `ms` in, and waits until that frame has been drawn. */
  drawAt: (ms: number) => Promise<void>;
  /** Ends the move and what moves with it, its chevron, and waits until the last frame has been drawn. */
  end: () => Promise<void>;
}

/**
 * Catches each disclosure move that starts from now on, held at its start, so a test draws the
 * moments of it it chooses, each on a frame of its own, however slowly the machine draws frames.
 * Counting the frames of a real move, or waiting a set time for it to end, fails on a busy machine.
 *
 * The browser keeps the move of a `::details-content` out of `getAnimations()` and sends no
 * `transitionend` for it, so the move is caught as DevTools catches it: its Animation domain stops
 * the page's animation clock until the test ends, says when a transition starts, and hands over the
 * page's own transition.
 */
export async function catchDisclosureMoves(): Promise<{ next: () => Promise<DisclosureMove> }> {
  const session = cdp();
  const started: { id: string; property: string; node: number | undefined }[] = [];
  const onStarted = ({
    animation,
  }: {
    animation: { id: string; name: string; type: string; source?: { backendNodeId?: number } };
  }) => {
    if (animation.type === "CSSTransition") {
      started.push({
        id: animation.id,
        property: animation.name,
        node: animation.source?.backendNodeId,
      });
    }
  };
  session.on("Animation.animationStarted", onStarted);
  onTestFinished(() => {
    session.off("Animation.animationStarted", onStarted);
  });
  // A move stays at its start until it is caught, however long that takes.
  await holdMotion();

  /**
   * The page's own transitions that DevTools knows by these ids, held still where they are. One at a
   * time: DevTools lets go of the transition it handed over last when it hands over the next.
   */
  async function hold(ids: string[]): Promise<CSSTransition[]> {
    const held: CSSTransition[] = [];
    for (const id of ids) {
      // oxlint-disable-next-line no-await-in-loop -- one at a time, as above
      const { remoteObject } = await session.send("Animation.resolveAnimation", {
        animationId: id,
      });
      if (!remoteObject.objectId) throw new Error(`DevTools did not hand over animation ${id}`);
      // oxlint-disable-next-line no-await-in-loop -- one at a time, as above
      await session.send("Runtime.callFunctionOn", {
        objectId: remoteObject.objectId,
        functionDeclaration: "function () { globalThis.caughtTransition = this; }",
      });
      const caught: unknown = Reflect.get(globalThis, "caughtTransition");
      Reflect.deleteProperty(globalThis, "caughtTransition");
      if (!(caught instanceof CSSTransition))
        throw new Error(`animation ${id} is no CSSTransition`);
      caught.pause();
      held.push(caught);
    }
    return held;
  }

  return {
    /** The next move to start, held at its start. */
    async next() {
      // A move is the two transitions of one `::details-content`, which start in the same frame.
      const ids = await waitFor(() => {
        const height = started.find((each) => each.property === "height");
        const parts = started.filter((each) => height && each.node === height.node);
        expect(
          parts.map((each) => each.property).toSorted(),
          "a disclosure starts to move",
        ).toEqual(["content-visibility", "height"]);
        return parts.map((each) => each.id);
      });
      started.splice(0, started.length, ...started.filter((each) => !ids.includes(each.id)));
      const parts = await hold(ids);
      return {
        duration: Math.max(
          ...parts.map((part) => Number(part.effect?.getComputedTiming().duration)),
        ),
        async drawAt(ms) {
          for (const part of parts) part.currentTime = ms;
          await frameDrawn();
        },
        async end() {
          for (const part of parts) part.finish();
          for (const other of document.getAnimations()) {
            if (other instanceof CSSTransition) other.finish();
          }
          await frameDrawn();
        },
      };
    },
  };
}

/** An element's fade out as it started: how, and what it was then. */
export interface FadeOut {
  /** The element that fades: the one watched, or one it is in, which takes it along. */
  readonly element: Element;
  /** The opacity it is drawn at from start to end. */
  readonly opacity: readonly number[];
  /** How long it runs, in milliseconds. */
  readonly duration: number;
  /** Whether the element watched was out of reach (`inert`) as it started. */
  readonly inert: boolean;
  /** Whether the element watched was out of what a screen reader reads (`aria-hidden`) as it started. */
  readonly hidden: boolean;
}

/**
 * Catches, from now on, the fade out of the element `watched` finds: Motion's, of the element or of
 * one it is in (ADR 0110). Motion fades through the browser's `element.animate()`, so the fade is
 * caught as Motion starts it, without a frame drawn. Looking at frames instead misses a 120 ms fade
 * on a busy machine, where one frame can take longer than the whole fade.
 */
export function catchFadeOut(watched: () => Element | null): {
  first: () => Promise<FadeOut>;
  caught: () => readonly FadeOut[];
} {
  const fades: FadeOut[] = [];
  // oxlint-disable-next-line typescript/unbound-method -- called below with its element as `this`
  const animate = Element.prototype.animate;
  const spy = vi.spyOn(Element.prototype, "animate").mockImplementation(function (
    this: Element,
    keyframes,
    options,
  ) {
    const animation = animate.call(this, keyframes, options);
    const { effect } = animation;
    const opacity = (effect instanceof KeyframeEffect ? effect.getKeyframes() : [])
      .map((keyframe) => keyframe.opacity)
      .filter((value) => value !== undefined)
      .map(Number);
    const element = watched();
    if (element && this.contains(element) && opacity.length > 0 && opacity.at(-1) === 0) {
      fades.push({
        element: this,
        opacity,
        duration: Number(effect?.getComputedTiming().duration),
        inert: element.closest("[inert]") !== null,
        hidden: element.closest("[aria-hidden=true]") !== null,
      });
    }
    return animation;
  });
  onTestFinished(() => {
    spy.mockRestore();
  });
  return {
    /** The first fade out caught, once there is one. */
    async first() {
      return waitFor(() => {
        const [fade] = fades;
        if (!fade) throw new Error("No fade out has started.");
        return fade;
      });
    },
    /** Every fade out caught so far. */
    caught: () => fades,
  };
}

/**
 * Waits until nothing Motion moves inside an element is still on its way (ADR 0110): a row in its
 * place and fully drawn, and a row that was leaving gone. Motion draws its moves itself, frame by
 * frame, so the browser's own list of animations does not hold them.
 */
export async function motionDone(element: Element): Promise<void> {
  await waitFor(() => {
    for (const moved of element.querySelectorAll<HTMLElement>(
      "[style*=transform], [style*=opacity]",
    )) {
      const style = getComputedStyle(moved);
      expect(style.transform === "none" && style.opacity === "1", "still moving").toBe(true);
    }
  });
}

/** The same for what only fades: everything Motion fades inside an element is fully drawn. */
export async function fadesDone(element: Element): Promise<void> {
  await waitFor(() => {
    for (const faded of element.querySelectorAll("[style*=opacity]")) {
      expect(getComputedStyle(faded).opacity, "still fading").toBe("1");
    }
  });
}

/**
 * Waits until no menu is left, once its closing animation is over. Until then, the rest
 * of the page can be hidden from the accessibility tree; with a live region on the page, it hides the
 * page's parts one by one, so a landmark can be back before the controls in it are.
 */
export async function menuClosed(): Promise<void> {
  await waitFor(() => {
    expect(document.querySelector("[role=menu]")).toBeNull();
  });
}
