import { frameData, MotionGlobalConfig } from "motion/react";
import { onTestFinished } from "vitest";

/**
 * Moves Motion's clock on by the frame, from now until the test ends: by a sixtieth of a second for
 * each one drawn, however long it took. On the real clock, a busy machine that draws nothing for
 * longer than a move takes shows none of it, and a test that looks at the frames finds it missing.
 * What the browser moves for Motion, such as a fade, keeps the real clock.
 */
export function motionByTheFrame(): void {
  MotionGlobalConfig.useManualTiming = true;
  const step = () => {
    frameData.timestamp += 1000 / 60;
    next = requestAnimationFrame(step);
  };
  let next = requestAnimationFrame(step);
  onTestFinished(() => {
    cancelAnimationFrame(next);
    MotionGlobalConfig.useManualTiming = false;
  });
}
