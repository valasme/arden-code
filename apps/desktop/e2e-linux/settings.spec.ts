import { execFileSync } from "node:child_process";

import { expect, test } from "@playwright/test";

import { appProcesses, follow, launchApp, until } from "./fixtures";
import type { Point, Session } from "./webdriver";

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

/** A discrete mouse wheel step (X button 5), or Page Down. WebDriver's synthetic
 * wheel events don't exercise GTK's mouse path. Sample only after layout settles. */
async function scrollFrames(session: Session, windowId: string, input: "wheel" | "key") {
  const point = await session.runAsync<Point>(`
    const done = arguments[0];
    const page = document.querySelector("main");
    page.tabIndex = -1;
    page.focus();
    page.scrollTop = 0;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const {x,y,width,height} = page.getBoundingClientRect();
      done({x: Math.round(x+width/2),y: Math.round(y+height/2)});
    }));`);
  execFileSync("xdotool", [
    "windowfocus",
    windowId,
    "mousemove",
    "--window",
    windowId,
    String(point.x),
    String(point.y),
  ]);
  await session.run(`
    const page = document.querySelector("main");
    const frames = window.scrollFrames = [];
    function sample() {
      frames.push(page.scrollTop);
      window.scrollFrame = requestAnimationFrame(sample);
    }
    sample();`);
  execFileSync("xdotool", input === "wheel" ? ["click", "5"] : ["key", "Page_Down"]);
  return session.runAsync<number[]>(`
    const done = arguments[0];
    setTimeout(() => {
      cancelAnimationFrame(window.scrollFrame);
      done([...new Set(window.scrollFrames.filter(y => y > 0))]);
    }, 500);`);
}

test("Smooth scrolling changes the wheel and Page Down on the open Appearance page", async () => {
  const app = await launchApp();
  const { session } = app;
  try {
    await session.resize(901, 601);
    await openAppearance(session);
    const id = execFileSync(
      "xdotool",
      [
        "search",
        "--onlyvisible",
        "--all",
        "--pid",
        String(appProcesses(app.dataDir)[0]),
        "--name",
        "^Arden Code$",
      ],
      {
        encoding: "utf8",
      },
    )
      .trim()
      .split("\n")
      .at(-1);
    if (!id) throw new Error("No Arden Code window");
    const toggle = '[role="switch"][aria-labelledby="smooth-scrolling-label"]';
    /* oxlint-disable no-await-in-loop -- one window and one input at a time */
    for (const [step, smooth] of [true, false, true].entries()) {
      if (step > 0) await session.run("document.querySelector(arguments[0]).click()", toggle);
      await until(
        () =>
          session.run<boolean>(
            `
        const control = document.querySelector(arguments[0]);
        return control?.getAttribute("aria-checked") === arguments[1] &&
          !document.querySelector('[role="alertdialog"]') &&
          document.querySelector("main").getAnimations({subtree:true}).every(a => a.playState !== "running");`,
            toggle,
            String(smooth),
          ),
        "the saved Smooth scrolling choice",
      );
      for (const input of ["wheel", "key"] as const) {
        const positions = await scrollFrames(session, id, input);
        expect(
          positions.length,
          `${input}, smooth ${smooth}: ${positions.join(", ")}`,
        ).toBeGreaterThan(0);
        expect(positions.length > 1, `${input}, smooth ${smooth}: ${positions.join(", ")}`).toBe(
          smooth,
        );
      }
    }
    /* oxlint-enable no-await-in-loop */
  } finally {
    await app.close();
  }
});
