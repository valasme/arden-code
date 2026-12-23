import { act } from "@testing-library/react";
import { onTestFinished } from "vitest";
import { cdp } from "vitest/browser";

import { frameDrawn } from "./animations";

/**
 * The browser's own mouse, moved to a point of the page and pressed and let go there, for a drag a
 * test follows point by point. Each step waits until the page has drawn what came of it.
 */
export function mouse() {
  let at = { x: 0, y: 0 };
  let pressed = false;

  async function send(type: "mouseMoved" | "mousePressed" | "mouseReleased") {
    // DevTools counts from the corner of the browser's page, which holds the test's in a frame.
    const frame = window.frameElement?.getBoundingClientRect() ?? { left: 0, top: 0 };
    await act(async () => {
      await cdp().send("Input.dispatchMouseEvent", {
        type,
        x: frame.left + at.x,
        y: frame.top + at.y,
        button: pressed || type === "mouseReleased" ? "left" : "none",
        buttons: pressed ? 1 : 0,
        clickCount: type === "mouseMoved" ? 0 : 1,
      });
      await frameDrawn();
    });
  }

  const release = async () => {
    pressed = false;
    await send("mouseReleased");
  };
  // A button a failed test left down would drag in the next one.
  onTestFinished(async () => {
    if (pressed) await release();
  });

  return {
    move: async (x: number, y: number) => {
      at = { x, y };
      await send("mouseMoved");
    },
    press: async () => {
      pressed = true;
      await send("mousePressed");
    },
    release,
  };
}
