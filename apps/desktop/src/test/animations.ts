import { screen, waitFor } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { onTestFinished, vi } from "vitest";
import { cdp } from "vitest/browser";

/**
 * Waits until an element and everything inside it has finished animating, so it can be measured. An
 * animation that never ends, such as a spinner's, turns until its work is done: it is not waited for.
 * An overlay is first drawn where it starts from (`data-starting-style`), a frame before it moves.
 */
export async function animationsDone(element: Element): Promise<void> {
  await waitFor(() => {
    const starting = "[data-starting-style]";
    const aboutToMove = element.matches(starting) || element.querySelector(starting) !== null;
    expect(aboutToMove, "about to move").toBe(false);
  });
  await Promise.all(
    element
      .getAnimations({ subtree: true })
      .filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity)
      .map((animation) => animation.finished.catch(() => {})),
  );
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
async function frameDrawn(): Promise<void> {
  // A frame's callbacks run before it is drawn, so the next frame's come after it has been.
  await new Promise((resolve) => requestAnimationFrame(resolve));
  await new Promise((resolve) => requestAnimationFrame(resolve));
}

/**
 * Stops the page's animation clock until the test ends: whatever starts to move stays at its start,
 * so a test can look at it however slow the machine is. Await it before what moves.
 */
export async function holdMotion(): Promise<void> {
  const session = cdp();
  await session.send("Animation.enable");
  await session.send("Animation.setPlaybackRate", { playbackRate: 0 });
  onTestFinished(async () => {
    await session.send("Animation.setPlaybackRate", { playbackRate: 1 });
    await session.send("Animation.disable");
  });
}

/** How an element is drawn at one moment of its move. */
interface Drawn {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
  readonly opacity: number;
}

/** What an element does as it opens or closes, by a CSS animation or by transitions. */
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
      .filter(
        (each) =>
          (each instanceof CSSAnimation || each instanceof CSSTransition) &&
          each.playState !== "finished",
      );
    if (started.length === 0) throw new Error("The element is not moving.");
    return started;
  });
  const timings = parts.map((part) => part.effect?.getComputedTiming());
  // An animation's curve runs between its keyframes, a transition's over all of it.
  const curves = parts.map((part, index) =>
    part instanceof CSSAnimation
      ? getComputedStyle(element).animationTimingFunction
      : timings[index]?.easing,
  );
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
      const matrix = new DOMMatrix(style.transform);
      // A share of its own size centers an element where it rests: only a length moves it.
      const [x = 0, y = 0] = style.translate
        .split(" ")
        .map((part) => (part.endsWith("px") ? Number.parseFloat(part) : 0));
      const scale = style.scale === "none" ? 1 : Number(style.scale);
      return {
        x: matrix.m41 + x,
        y: matrix.m42 + y,
        scale: matrix.a * scale,
        opacity: Number(style.opacity),
      };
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

/** A disclosure's move (ADR 0054): its content's height and visibility, which run together. */
export interface DisclosureMove {
  /** How long the move runs, in milliseconds. */
  readonly duration: number;
  /** Draws the move as it is `ms` in, and waits until that frame has been drawn. */
  drawAt: (ms: number) => Promise<void>;
  /** Ends the move, and waits until its last frame has been drawn. */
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
  // vitest opens its DevTools session on first use, and two calls at once can each open one: the
  // first call is awaited, so the listener joins the session the domain was turned on in.
  await session.send("Animation.enable");
  session.on("Animation.animationStarted", onStarted);
  // A move stays at its start until it is caught, however long that takes.
  await session.send("Animation.setPlaybackRate", { playbackRate: 0 });
  onTestFinished(async () => {
    session.off("Animation.animationStarted", onStarted);
    await session.send("Animation.setPlaybackRate", { playbackRate: 1 });
    await session.send("Animation.disable");
  });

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
 * one it is in (ADR 0054). Motion fades through the browser's `element.animate()`, so the fade is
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
 * Waits until nothing Motion moves inside an element is still on its way (ADR 0054): a row in its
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

/**
 * Waits until no menu is left, once its closing animation is over. Until then, Radix keeps the rest
 * of the page hidden from the accessibility tree; with a live region on the page, it hides the
 * page's parts one by one, so a landmark can be back before the controls in it are.
 */
export async function menuClosed(): Promise<void> {
  await waitFor(() => {
    expect(document.querySelector("[role=menu]")).toBeNull();
  });
}
