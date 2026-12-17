import { renderHook, screen } from "@testing-library/react";
import type { ReactNode } from "react";

import { Toaster } from "@/components/Toaster";

import { useTauriListener } from "./useTauriListener";

/** A pretend Tauri listener: it starts when asked, and says how many are still listening. */
function pretendListener() {
  let listening = 0;
  let started = 0;
  let finishStarting: (() => void) | undefined;
  const stop = () => {
    listening -= 1;
  };
  let failuresLeft = 0;
  const listen = (delayed = false) => {
    started += 1;
    if (failuresLeft > 0) {
      failuresLeft -= 1;
      return Promise.reject(new Error("the event system did not answer"));
    }
    if (!delayed) {
      listening += 1;
      return Promise.resolve(stop);
    }
    return new Promise<() => void>((resolve) => {
      finishStarting = () => {
        listening += 1;
        resolve(stop);
      };
    });
  };
  return {
    listen,
    listening: () => listening,
    started: () => started,
    finishStarting: () => finishStarting?.(),
    /** Makes the next starts fail, as when Tauri's event system does not answer. */
    failNext: (times: number) => {
      failuresLeft = times;
    },
  };
}

/** Lets the test, not the clock, say when the waits between tries are over. */
function controlTimers() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
}

/** Renders a hook beside the notices, so what it tells the person can be seen. */
const withToaster = ({ children }: { children: ReactNode }) => (
  <>
    {children}
    <Toaster />
  </>
);

beforeEach(() => {
  Object.assign(globalThis, { isTauri: true });
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
});

describe("useTauriListener", () => {
  it("listens once while the component is on screen, and stops when it goes", async () => {
    const listener = pretendListener();
    const { rerender, unmount } = renderHook(() => {
      useTauriListener(() => listener.listen());
    });
    await vi.waitFor(() => {
      expect(listener.listening()).toBe(1);
    });

    rerender();
    rerender();
    expect(listener.started()).toBe(1);

    unmount();
    expect(listener.listening()).toBe(0);
  });

  it("stops a listener that only finished starting after the component went", async () => {
    const listener = pretendListener();
    const { unmount } = renderHook(() => {
      useTauriListener(() => listener.listen(true));
    });

    unmount();
    listener.finishStarting();

    await vi.waitFor(() => {
      expect(listener.started()).toBe(1);
    });
    await Promise.resolve();
    expect(listener.listening()).toBe(0);
  });

  it("does not listen while it is not enabled, or outside Tauri", () => {
    const listener = pretendListener();
    renderHook(() => {
      useTauriListener(() => listener.listen(), { enabled: false });
    });
    Reflect.deleteProperty(globalThis, "isTauri");
    renderHook(() => {
      useTauriListener(() => listener.listen());
    });

    expect(listener.started()).toBe(0);
  });

  it("tries again when it could not start listening, and listens once it can", async () => {
    const listener = pretendListener();
    listener.failNext(1);
    renderHook(() => {
      useTauriListener(() => listener.listen());
    });

    await vi.waitFor(() => {
      expect(listener.listening()).toBe(1);
    });
    expect(listener.started()).toBe(2);
  });

  it("stops trying after a few times, and says so for a listener the app cannot do without", async () => {
    controlTimers();
    const listener = pretendListener();
    listener.failNext(Number.POSITIVE_INFINITY);
    renderHook(
      () => {
        useTauriListener(() => listener.listen(), { critical: true });
      },
      { wrapper: withToaster },
    );

    await vi.waitFor(() => {
      expect(screen.getByText("Something went wrong (ARD-APP-002)")).toBeInTheDocument();
    });
    const tries = listener.started();
    expect(tries).toBeGreaterThan(1);
    // Every wait the hook could still have set runs out now.
    await vi.runAllTimersAsync();
    expect(listener.started()).toBe(tries);
    expect(listener.listening()).toBe(0);
  });

  it("does not try again once the component has gone", async () => {
    controlTimers();
    const listener = pretendListener();
    listener.failNext(1);
    const { unmount } = renderHook(() => {
      useTauriListener(() => listener.listen());
    });
    await vi.waitFor(() => {
      expect(vi.getTimerCount(), "a try again waits").toBe(1);
    });

    unmount();
    await vi.runAllTimersAsync();

    expect(listener.started()).toBe(1);
  });
});
