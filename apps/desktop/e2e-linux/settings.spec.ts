import { expect, test } from "@playwright/test";

import { launchApp, until } from "./fixtures";
import type { Element, Point, Session } from "./webdriver";

/** Waits for the link to a page, and clicks it. */
async function follow(session: Session, address: string) {
  let link: Element | undefined;
  await until(async () => {
    link = await session.find(`a[href$="${address}"]`);
    return link !== undefined;
  }, `the link to ${address}`);
  await link?.click();
}

/** Opens Settings on the Appearance section, as a person does. */
async function openAppearance(session: Session) {
  await follow(session, "/settings/general");
  await follow(session, "/settings/appearance");
  await until(
    async () => (await session.find('[data-slot="slider-thumb"]')) !== undefined,
    "the Appearance section's sliders",
  );
}

interface SliderState {
  /** The middle of its thumb. */
  thumb: Point;
  /** What the pointer would press there: the thumb, or what lies over it or in its place. */
  under: string;
  value: string | null;
}

/** The slider with this name, brought into view. */
function sliderNamed(session: Session, name: string): Promise<SliderState> {
  return session.run<SliderState>(
    `const thumb = [...document.querySelectorAll('[data-slot="slider-thumb"]')].find((each) => {
       const label = each.querySelector("input").getAttribute("aria-labelledby");
       return document.getElementById(label).textContent === arguments[0];
     });
     thumb.scrollIntoView({ block: "center", behavior: "instant" });
     const { left, top, width, height } = thumb.getBoundingClientRect();
     const [x, y] = [left + width / 2, top + height / 2];
     const under = document.elementFromPoint(x, y);
     return {
       thumb: { x, y },
       under: thumb.contains(under) ? "the thumb" : (under?.outerHTML ?? "nothing").slice(0, 200),
       value: thumb.querySelector("input").getAttribute("aria-valuenow"),
     };`,
    name,
  );
}

/** Waits until the slider's thumb rests, as a page is still coming in when it opens. */
async function sliderAtRest(session: Session, name: string): Promise<SliderState> {
  let last = await sliderNamed(session, name);
  await until(async () => {
    const now = await sliderNamed(session, name);
    const rests = now.thumb.x === last.thumb.x && now.thumb.y === last.thumb.y;
    last = now;
    return rests && now.under === "the thumb";
  }, `the ${name} slider at rest`);
  return last;
}

test.describe("Settings on Linux", () => {
  // WebKitGTK starts to select text where the pointer is pressed, also on a slider, and carries on
  // over the text the pointer then passes. Chromium does not, so only this engine can tell (#431).
  test("dragging a slider selects none of the page's text", async () => {
    const app = await launchApp();
    try {
      const { session } = app;
      await openAppearance(session);

      // Code font size first: a new zoom moves every slider.
      for (const [name, smallest] of [
        ["Code font size", "11"],
        ["Zoom", "80"],
      ] as const) {
        /* oxlint-disable no-await-in-loop -- one pointer, one drag at a time */
        const { x, y } = (await sliderAtRest(session, name)).thumb;
        const path = [1, 2, 3, 4, 5, 6].map((step) => ({ x: x - step * 40, y: y + step * 15 }));
        await session.drag([{ x, y }, ...path], async () => {
          const { value } = await sliderNamed(session, name);
          const selected = await session.run<string>("return String(getSelection());");
          expect({ value, selected }, `the ${name} slider while it is dragged`).toEqual({
            value: smallest,
            selected: "",
          });
        });
        /* oxlint-enable no-await-in-loop */
      }
    } finally {
      await app.close();
    }
  });
});
