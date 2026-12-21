import "@testing-library/jest-dom/vitest";
import "@/i18n";

import { clearMocks } from "@tauri-apps/api/mocks";
import { cleanup, configure } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach } from "vitest";
import { cdp } from "vitest/browser";

import { useTranscriptViewsStore } from "@/features/sessions/transcriptView";
import { useDraftsStore } from "@/state/drafts";

import { takeUnexpectedCommands } from "./sessions";

// A slow machine, such as a CI runner, may take a while to draw a page in a real browser.
configure({ asyncUtilTimeout: 5000 });

// A notice the last test raised after it ended, such as from an error reported a moment late, would
// show in this one: each test starts with none.
beforeEach(() => {
  toast.dismiss();
});

// The browser's own pointer stays where a test left it, in the next test and the next file, and would
// hover what they draw there: a test that brought it onto the page ends with it off the page.
let pointerOnPage = false;
document.addEventListener("mouseover", (event) => {
  // user-event's pointer is made of events a script sends, and rests nowhere.
  if (event.isTrusted) pointerOnPage = true;
});
afterEach(async () => {
  if (!pointerOnPage) return;
  pointerOnPage = false;
  await cdp().send("Input.dispatchMouseEvent", { type: "mouseMoved", x: -10, y: -10 });
});

afterEach(() => {
  const unexpected = takeUnexpectedCommands();
  cleanup();
  clearMocks();
  // The toast list outlives a test, so a toast from one test would fade in over the next.
  toast.dismiss();
  // A transcript view picked for a session in one test would show in the next (ADR 0051).
  useTranscriptViewsStore.setState(useTranscriptViewsStore.getInitialState());
  // What one test wrote in a message box would be there in the next (ADR 0046).
  useDraftsStore.setState(useDraftsStore.getInitialState());
  // A command the stand-in for Rust's sessions does not know is a test that checks less than it says.
  if (unexpected.length > 0) {
    throw new Error(
      `The page called commands the stand-in for Rust's sessions does not know: ${unexpected.join(", ")}`,
    );
  }
});
