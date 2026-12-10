import { QueryClient } from "@tanstack/react-query";

import type { Settings } from "@/ipc/bindings";
import { defaultSettings } from "@/ipc/defaults.gen";
import { settingsQuery } from "@/ipc/queries";

import { beginChange, endChange, previewChange, settingsHeard, whenSaved } from "./changes";

// Rust's settings are the ones that count. The screen shows them with the changes still on their way
// laid over them, so an answer, a failure or a hand edit only ever moves the settings it is about.

const shown = (client: QueryClient) => client.getQueryData<Settings>(settingsQuery.queryKey);

function withRust(settings: Settings = defaultSettings) {
  const client = new QueryClient();
  client.setQueryData(settingsQuery.queryKey, settings);
  return client;
}

const dark = (settings: Settings): Settings => ({
  ...settings,
  appearance: { ...settings.appearance, theme: "dark" },
});
const zoomed = (settings: Settings, zoom: number): Settings => ({
  ...settings,
  appearance: { ...settings.appearance, zoom },
});

describe("changes on their way to Rust", () => {
  it("shows a change at once", () => {
    const client = withRust();

    beginChange(client, { appearanceTheme: "dark" });

    expect(shown(client)).toEqual(dark(defaultSettings));
  });

  it("takes back only the change that failed, not one saved in the meantime", () => {
    const client = withRust();
    const theme = beginChange(client, { appearanceTheme: "dark" });
    const zoom = beginChange(client, { appearanceZoom: 150 });

    endChange(client, zoom, zoomed(defaultSettings, 150));
    endChange(client, theme, undefined);

    expect(shown(client)).toEqual(zoomed(defaultSettings, 150));
  });

  it("keeps a change still on its way when another one fails", () => {
    const client = withRust();
    const theme = beginChange(client, { appearanceTheme: "dark" });
    beginChange(client, { appearanceZoom: 150 });

    endChange(client, theme, undefined);

    expect(shown(client)).toEqual(zoomed(defaultSettings, 150));
  });

  it("keeps a change on its way on top of a hand edit that arrives meanwhile", () => {
    const client = withRust();
    beginChange(client, { appearanceZoom: 150 });

    settingsHeard(client, dark(defaultSettings));

    expect(shown(client)).toEqual(zoomed(dark(defaultSettings), 150));
  });

  it("does not let an answer older than a hand edit undo the hand edit", () => {
    const client = withRust();
    const zoom = beginChange(client, { appearanceZoom: 150 });
    // Rust saved the zoom, then a hand edit changed the theme; the hand edit is heard first.
    settingsHeard(client, zoomed(dark(defaultSettings), 150));

    endChange(client, zoom, zoomed(defaultSettings, 150));

    expect(shown(client)).toEqual(zoomed(dark(defaultSettings), 150));
  });

  it("goes back to what Rust has when a previewed value fails to save", () => {
    const client = withRust(zoomed(defaultSettings, 120));
    const slider = {};
    previewChange(client, slider, { appearanceZoom: 130 });
    previewChange(client, slider, { appearanceZoom: 140 });
    expect(shown(client)).toEqual(zoomed(defaultSettings, 140));

    const zoom = beginChange(client, { appearanceZoom: 150 }, slider);
    expect(shown(client)).toEqual(zoomed(defaultSettings, 150));
    endChange(client, zoom, undefined);

    expect(shown(client)).toEqual(zoomed(defaultSettings, 120));
  });

  it("says when every change on its way has been saved, and whether all were", async () => {
    const client = withRust();
    const theme = beginChange(client, { appearanceTheme: "dark" });
    const zoom = beginChange(client, { appearanceZoom: 150 });
    let saved: boolean | undefined;
    void whenSaved(client).then((answer) => {
      saved = answer;
    });

    endChange(client, theme, dark(defaultSettings));
    await Promise.resolve();
    expect(saved).toBeUndefined();
    endChange(client, zoom, undefined);

    await expect(whenSaved(client)).resolves.toBe(true);
    await vi.waitFor(() => {
      expect(saved).toBe(false);
    });
  });
});
