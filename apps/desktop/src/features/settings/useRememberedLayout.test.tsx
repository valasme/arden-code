import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { emit } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";

import type { SettingChange } from "@/ipc/bindings";
import { settingsWith } from "@/test/settings";
import { settled } from "@/test/settled";

import { useRememberedLayout } from "./useRememberedLayout";

/** Rust, as far as closing the window and saving a setting go. `saving` answers each save. */
function startRust(saving: () => Promise<unknown> = () => Promise.resolve(settingsWith())) {
  const calls: { command: string; change?: unknown }[] = [];
  Object.assign(globalThis, { isTauri: true });
  mockWindows("main");
  mockIPC(
    (command, payload) => {
      if (command === "get_settings") return settingsWith();
      if (command === "change_setting") {
        calls.push({
          command,
          change: payload && "change" in payload ? payload.change : undefined,
        });
        return saving();
      }
      calls.push({ command });
      return null;
    },
    { shouldMockEvents: true },
  );
  return calls;
}

function renderLayout() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return renderHook(() => useRememberedLayout(), { wrapper });
}

/** The person closes the window, as its Close button or Alt+F4 does. */
async function closeTheWindow() {
  await act(() => emit("tauri://close-requested"));
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
});

describe("a width still waiting to be saved", () => {
  it("is saved before the window closes", async () => {
    const calls = startRust();
    const { result } = renderLayout();
    // The listener for the close starts once the hook is on screen.
    await settled();

    act(() => {
      result.current.remember("sidebar", 333);
    });
    await closeTheWindow();

    await vi.waitFor(() => {
      expect(calls.map((call) => call.command)).toContain("plugin:window|destroy");
    });
    const width: SettingChange = { layoutSidebarWidth: 333 };
    const saved = calls.findIndex((call) => JSON.stringify(call.change) === JSON.stringify(width));
    const closed = calls.findIndex((call) => call.command === "plugin:window|destroy");
    expect(saved).toBeGreaterThanOrEqual(0);
    expect(saved).toBeLessThan(closed);
  });

  it("does not keep the window open when saving fails", async () => {
    const calls = startRust(() => Promise.reject(new Error("the disk is full")));
    const { result } = renderLayout();
    // The listener for the close starts once the hook is on screen.
    await settled();

    act(() => {
      result.current.remember("inspector", 420);
    });
    await closeTheWindow();

    await vi.waitFor(() => {
      expect(calls.map((call) => call.command)).toContain("plugin:window|destroy");
    });
  });
});

describe("closing with nothing waiting", () => {
  it("closes the window without saving", async () => {
    const calls = startRust();
    renderLayout();
    // The listener for the close starts once the hook is on screen.
    await settled();

    await closeTheWindow();

    await vi.waitFor(() => {
      expect(calls.map((call) => call.command)).toContain("plugin:window|destroy");
    });
    expect(calls.some((call) => call.command === "change_setting")).toBe(false);
  });
});
