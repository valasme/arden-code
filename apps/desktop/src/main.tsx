import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./app/App";
import {
  motionIsReduced,
  paintAppearance,
  paintMotion,
  systemReducesMotion,
} from "./lib/appearance";
import { readFirstFrame } from "./lib/firstFrame";
import { trackFocusSource } from "./lib/focusSource";
import { paintTheme } from "./lib/theme";
import { showWindowWhenPainted } from "./lib/window";
import "./styles/global.css";

// The focus outline shows for the keyboard only, so what moves the focus is followed from the start.
trackFocusSource(document);

const container = document.getElementById("root");
if (!container) {
  throw new Error("index.html is missing the #root element");
}

// The appearance comes from the settings, which are known before the first render, so the first
// frame the user sees is already the right one.
const { settings, systemPreferences } = await readFirstFrame();
// Painted once: following the system, in system mode, is the settings' to do once the app is up.
paintTheme(settings.appearance.theme);
paintAppearance(document.documentElement, settings.appearance, systemPreferences.textScalePercent);
paintMotion(
  document.documentElement,
  motionIsReduced(settings.appearance.reduceMotion, systemReducesMotion()),
);
createRoot(container).render(
  <StrictMode>
    <App initialSettings={settings} initialSystemPreferences={systemPreferences} />
  </StrictMode>,
);
showWindowWhenPainted().catch(() => {
  // If showing fails, the Rust side shows the window after a few seconds anyway.
});
