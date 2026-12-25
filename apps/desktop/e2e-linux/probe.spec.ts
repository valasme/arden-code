import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { test, expect } from "@playwright/test";
import { launchApp, follow } from "./fixtures";
for (const animations of [false, true])
  for (const smoothScrolling of [true, false]) {
    test("scroll probe " + animations + " " + smoothScrolling, async () => {
      const dataDir = mkdtempSync(tmpdir() + "/scroll-");
      mkdirSync(dataDir + "/config/gtk-3.0", { recursive: true });
      writeFileSync(
        dataDir + "/config/gtk-3.0/settings.ini",
        "[Settings]\ngtk-enable-animations=" + animations + "\n",
      );
      writeFileSync(
        dataDir + "/config/settings.json",
        JSON.stringify({ version: 1, appearance: { smoothScrolling } }),
      );
      const app = await launchApp({ dataDir, env: { XDG_CONFIG_HOME: dataDir + "/config" } });
      try {
        const { session } = app;
        await follow(session, "/settings/general");
        await follow(session, "/settings/appearance");
        console.log((await app.report()).split("\n").filter((x) => x.includes("PROBE")));
        await session.run(`const area=document.createElement("div"); area.id="probe";area.tabIndex=0;
area.style.cssText="position:fixed;inset:0;overflow:auto;z-index:9999;background:white";
area.innerHTML='<div style="height:6000px">scroll</div>';document.body.append(area);`);
        const id = execFileSync("xdotool", ["search", "--onlyvisible", "--name", "Arden"], {
          encoding: "utf8",
        })
          .trim()
          .split("\n")
          .at(-1)!;
        execFileSync("xdotool", ["windowfocus", id, "mousemove", "--window", id, "300", "300"]);
        const counts = [];
        /* oxlint-disable no-await-in-loop -- one input at a time */
        for (const input of [
          ["click", "5"],
          ["key", "Page_Down"],
        ]) {
          await session.run(`const el=document.querySelector("#probe");el.focus();el.scrollTop=0;window.framesSeen=[];
const start=performance.now();function frame(t){framesSeen.push(el.scrollTop);if(t-start<800)requestAnimationFrame(frame)}requestAnimationFrame(frame);`);
          execFileSync("xdotool", input);
          const frames = await session.runAsync<number[]>(
            "const done=arguments[0];setTimeout(()=>done(framesSeen),900)",
          );
          console.log(animations, smoothScrolling, input, frames.join(","));
          counts.push(new Set(frames.filter((x) => x > 0)).size);
        }
        expect(counts.map((n) => n > 1)).toEqual([smoothScrolling, smoothScrolling]);
      } finally {
        await app.close();
      }
    });
  }
